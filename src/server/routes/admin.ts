import crypto from 'node:crypto';
import { SIGNAL_EXIT_POLICY, SIGNAL_TP1_PARTIAL_FRACTION } from '../../lib/signalPolicy.ts';
import { Router } from 'express';
import { and, count, desc, eq, ilike, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { sanitizeBillingPeriods } from '../../lib/vipPricing.ts';
import { db } from '../../db/index.ts';
import {
  adminUsers,
  appSettings,
  articles,
  auditLogs,
  brokerAccountTypes,
  brokerCommissions,
  brokerIntegrations,
  brokers,
  cashbackRules,
  cashbackTransactions,
  economicEvents,
  importJobs,
  ledgerEntries,
  memberships,
  missions,
  notifications,
  paymentMethods,
  promotions,
  referralRewards,
  rewardPointTransactions,
  rewardRedemptions,
  rewardStoreItems,
  signalHistory,
  supportMessages,
  supportTickets,
  synchronizationJobs,
  synchronizationLogs,
  tradingAccounts,
  tradingSignals,
  userPaymentAccounts,
  users,
  wallets,
  withdrawals,
} from '../../db/schema.ts';
import { AdminRequest, requireAdminAuth, requireAdminRole } from '../middleware/auth.ts';
import { commitPartnerReportImport, previewPartnerReport } from '../services/brokers/importService.ts';
import { syncUserVipTier } from '../services/gamification.ts';
import {
  adminReviewTradingAccount,
  adminSettleRevokedUserBalance,
  getAdminIbVerificationQueue,
  getFeatureGatesConfig,
  runPeriodicIbAffiliationAudit,
  saveFeatureGatesConfig,
} from '../services/ibVerification.ts';
import { runJobByKey } from '../services/jobs.ts';
import { adminAdjustWalletBalance, transitionWithdrawalStatus } from '../services/ledger.ts';
import { dispatchTelegramNotification } from '../services/telegram.ts';
import {
  generateTotpSecret,
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifyTotpCode,
} from '../utils/crypto.ts';
import { formatDec, parseDec } from '../utils/decimal.ts';
import { buildSpreadsheetExportBuffer } from '../utils/spreadsheet.ts';
import {
  getEffectivePayoutBounds,
  getRebateSystemConfig,
  saveRebateSystemConfig,
  updateRebateConfigSchema,
} from '../services/rebateConfig.ts';
import {
  getSignalMaxDurationMs,
  isSignalPairAllowed,
  isSignalTimeframeAllowed,
  SIGNAL_OPEN_STATUSES,
} from '../services/signalEngine.ts';
import { adminVipRouter } from './adminVip.ts';

export const adminRouter = Router();
adminRouter.use(adminVipRouter);

// Admin auth status & first-run bootstrap claim
adminRouter.get('/auth/status', async (_req, res, next) => {
  try {
    const [{ value }] = await db.select({ value: count() }).from(adminUsers);
    res.json({
      needsSetup: value === 0,
      requiresBootstrapPasscode: Boolean(process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim()),
    });
  } catch (err) {
    next(err);
  }
});

const adminSetupSchema = z.object({
  email: z.string().email(),
  name: z.string().min(2).max(80),
  password: z.string().min(10).max(128),
  bootstrapPasscode: z.string().optional(),
});

adminRouter.post('/auth/setup', async (req, res, next) => {
  try {
    const [{ value }] = await db.select({ value: count() }).from(adminUsers);
    if (value > 0) {
      return res.status(403).json({ error: 'Initial administrator has already been claimed' });
    }

    const input = adminSetupSchema.parse(req.body);
    const expectedPasscode = process.env.ADMIN_BOOTSTRAP_PASSCODE?.trim();
    if (!expectedPasscode) {
      return res.status(403).json({ error: 'Bootstrap passcode is not configured on the server' });
    }
    if (input.bootstrapPasscode !== expectedPasscode) {
      return res.status(403).json({ error: 'Invalid bootstrap passcode' });
    }

    const mfaSecret = generateTotpSecret();
    const [created] = await db
      .insert(adminUsers)
      .values({
        email: input.email.trim().toLowerCase(),
        name: input.name.trim(),
        passwordHash: hashPassword(input.password),
        mfaSecret,
        mfaEnabled: false,
        roleSlug: 'super_admin',
        isActive: true,
        lastLoginAt: new Date(),
      })
      .returning();

    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(created.id),
      action: 'admin_bootstrap_claimed',
      resourceType: 'admin_user',
      resourceId: String(created.id),
      ipAddress: req.ip || null,
    });

    const token = signSessionToken({ kind: 'admin', adminId: created.id, role: created.roleSlug }, 86400);
    res.status(201).json({
      token,
      admin: {
        id: created.id,
        email: created.email,
        name: created.name,
        roleSlug: created.roleSlug,
        mfaEnabled: created.mfaEnabled,
      },
      mfaProvisioningSecret: mfaSecret,
    });
  } catch (err) {
    next(err);
  }
});

const adminLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  mfaCode: z.string().optional(),
});

adminRouter.post('/auth/login', async (req, res, next) => {
  try {
    const input = adminLoginSchema.parse(req.body);
    const [admin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, input.email.trim().toLowerCase()));

    if (!admin || !admin.isActive || !verifyPassword(input.password, admin.passwordHash)) {
      return res.status(401).json({ error: 'Invalid administrator credentials' });
    }

    if (admin.mfaEnabled && !admin.mfaSecret) {
      // Broken MFA state (flag on, no secret): silently skipping MFA
      // would be a security hole, and blocking login would lock the
      // admin out. Self-heal by disabling the flag, audit it, and
      // require re-enrolment from the dashboard.
      await db
        .update(adminUsers)
        .set({ mfaEnabled: false })
        .where(eq(adminUsers.id, admin.id));
      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(admin.id),
        action: 'admin_mfa_state_repaired',
        resourceType: 'admin_user',
        resourceId: String(admin.id),
        detailsJson: { reason: 'mfaEnabled without mfaSecret; flag cleared, re-enrolment required' },
      });
      admin.mfaEnabled = false;
    }

    if (admin.mfaEnabled && admin.mfaSecret) {
      if (!input.mfaCode) {
        return res.status(200).json({ mfaRequired: true });
      }
      if (!verifyTotpCode(admin.mfaSecret, input.mfaCode)) {
        return res.status(401).json({ error: 'Invalid MFA verification code' });
      }
    }

    await db
      .update(adminUsers)
      .set({ lastLoginAt: new Date() })
      .where(eq(adminUsers.id, admin.id));

    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(admin.id),
      action: 'admin_login',
      resourceType: 'admin_user',
      resourceId: String(admin.id),
      ipAddress: req.ip || null,
    });

    const token = signSessionToken({ kind: 'admin', adminId: admin.id, role: admin.roleSlug }, 86400);
    res.json({
      token,
      admin: {
        id: admin.id,
        email: admin.email,
        name: admin.name,
        roleSlug: admin.roleSlug,
        mfaEnabled: admin.mfaEnabled,
      },
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/auth/mfa/enable', requireAdminAuth, async (req: AdminRequest, res, next) => {
  try {
    const { code } = z.object({ code: z.string().length(6) }).parse(req.body);
    const admin = req.admin!;
    const secret = admin.mfaSecret || generateTotpSecret();
    if (!verifyTotpCode(secret, code)) {
      return res.status(400).json({ error: 'Invalid 6-digit TOTP verification code' });
    }
    await db
      .update(adminUsers)
      .set({ mfaSecret: secret, mfaEnabled: true })
      .where(eq(adminUsers.id, admin.id));
    res.json({ ok: true, mfaEnabled: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/auth/logout-all', requireAdminAuth, async (req: AdminRequest, res, next) => {
  try {
    await db
      .update(adminUsers)
      .set({ tokensValidAfter: new Date() })
      .where(eq(adminUsers.id, req.admin!.id));
    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(req.admin!.id),
      action: 'admin_logout_all',
      resourceType: 'admin_user',
      resourceId: String(req.admin!.id),
      ipAddress: req.ip || null,
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/auth/me', requireAdminAuth, async (req: AdminRequest, res) => {
  const a = req.admin!;
  res.json({
    admin: {
      id: a.id,
      email: a.email,
      name: a.name,
      roleSlug: a.roleSlug,
      mfaEnabled: a.mfaEnabled,
      // mfaSecret is never returned: it is only shown once at enrollment.
    },
  });
});

// Admin Overview KPIs
adminRouter.get('/overview', requireAdminAuth, async (_req, res, next) => {
  try {
    const [{ value: totalUsers }] = await db.select({ value: count() }).from(users);
    const [{ value: verifiedAccounts }] = await db
      .select({ value: count() })
      .from(tradingAccounts)
      .where(eq(tradingAccounts.status, 'verified'));

    const allBrokers = await db.select().from(brokers);
    const exness = allBrokers.find((b) => b.code === 'exness');
    const hfm = allBrokers.find((b) => b.code === 'hfm');

    const [{ value: exnessClients }] = exness
      ? await db
          .select({ value: count() })
          .from(tradingAccounts)
          .where(eq(tradingAccounts.brokerId, exness.id))
      : [{ value: 0 }];

    const [{ value: hfmClients }] = hfm
      ? await db
          .select({ value: count() })
          .from(tradingAccounts)
          .where(eq(tradingAccounts.brokerId, hfm.id))
      : [{ value: 0 }];

    const [cbAgg] = await db
      .select({
        totalLots: sql<string>`COALESCE(SUM(${cashbackTransactions.volumeLots}), 0)`,
        totalCommission: sql<string>`COALESCE(SUM(${cashbackTransactions.commissionUsd}), 0)`,
        totalCashback: sql<string>`COALESCE(SUM(${cashbackTransactions.cashbackUsd}), 0)`,
        netRevenue: sql<string>`COALESCE(SUM(${cashbackTransactions.platformRevenueUsd}), 0)`,
      })
      .from(cashbackTransactions)
      .where(eq(cashbackTransactions.status, 'available'));

    const [pendingCbAgg] = await db
      .select({ total: sql<string>`COALESCE(SUM(${cashbackTransactions.cashbackUsd}), 0)` })
      .from(cashbackTransactions)
      .where(eq(cashbackTransactions.status, 'pending'));

    const [wdPendingAgg] = await db
      .select({
        cnt: count(),
        total: sql<string>`COALESCE(SUM(${withdrawals.amountUsd}), 0)`,
      })
      .from(withdrawals)
      .where(eq(withdrawals.status, 'pending'));

    const [wdCompletedAgg] = await db
      .select({
        cnt: count(),
        total: sql<string>`COALESCE(SUM(${withdrawals.amountUsd}), 0)`,
      })
      .from(withdrawals)
      .where(eq(withdrawals.status, 'completed'));

    const [refAgg] = await db
      .select({ total: sql<string>`COALESCE(SUM(${referralRewards.rewardUsd}), 0)` })
      .from(referralRewards)
      .where(eq(referralRewards.status, 'credited'));

    const integrations = await db.select().from(brokerIntegrations);
    const jobs = await db.select().from(synchronizationJobs);

    res.json({
      kpis: {
        totalUsers,
        verifiedTradingAccounts: verifiedAccounts,
        exnessClients,
        hfmClients,
        confirmedVolumeLots: Number(cbAgg?.totalLots || 0).toFixed(2),
        totalIbCommissionUsd: Number(cbAgg?.totalCommission || 0).toFixed(2),
        totalCashbackDistributedUsd: Number(cbAgg?.totalCashback || 0).toFixed(2),
        pendingCashbackUsd: Number(pendingCbAgg?.total || 0).toFixed(2),
        pendingWithdrawalsCount: wdPendingAgg?.cnt || 0,
        pendingWithdrawalsUsd: Number(wdPendingAgg?.total || 0).toFixed(2),
        completedWithdrawalsCount: wdCompletedAgg?.cnt || 0,
        completedWithdrawalsUsd: Number(wdCompletedAgg?.total || 0).toFixed(2),
        referralExpensesUsd: Number(refAgg?.total || 0).toFixed(2),
        netRevenueUsd: Number(cbAgg?.netRevenue || 0).toFixed(2),
      },
      integrations,
      jobs,
    });
  } catch (err) {
    next(err);
  }
});

// Users Management
adminRouter.get('/users', requireAdminAuth, async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const rows = search
      ? await db
          .select()
          .from(users)
          .where(ilike(users.firstName, `%${search}%`))
          .orderBy(desc(users.createdAt))
          .limit(100)
      : await db.select().from(users).orderBy(desc(users.createdAt)).limit(100);
    const activeTiers = await db
      .select()
      .from(memberships)
      .where(eq(memberships.isActive, true))
      .orderBy(memberships.rank);
    const allWallets = await db.select().from(wallets);
    const walletMap = new Map(allWallets.map((w) => [w.userId, w]));
    const allAccts = await db.select().from(tradingAccounts);
    const acctCountMap = new Map<number, number>();
    for (const acct of allAccts) {
      if (acct.status === 'verified' && acct.partnerNetworkVerified) {
        acctCountMap.set(acct.userId, (acctCountMap.get(acct.userId) || 0) + 1);
      }
    }

    res.json({
      users: rows.map((u) => {
        const w = walletMap.get(u.id);
        return {
          ...u,
          passwordHash: undefined,
          verifiedAccountsCount: acctCountMap.get(u.id) || 0,
          walletAvailableBalance: w?.availableBalance || '0.000000',
          walletReservedBalance: w?.reservedBalance || '0.000000',
        };
      }),
      memberships: activeTiers,
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/users/:id', requireAdminAuth, requireAdminRole(['support_admin', 'finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const input = z
      .object({
        membershipId: z.number().int().positive().optional(),
        vipOverrideManual: z.boolean().optional(),
        kycStatus: z.enum(['unverified', 'pending', 'verified']).optional(),
        isBanned: z.boolean().optional(),
      })
      .parse(req.body);

    const [existingUser] = await db.select().from(users).where(eq(users.id, id));
    if (!existingUser) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (input.membershipId !== undefined && existingUser.ibStatus !== 'verified') {
      return res.status(400).json({
        error: 'Pengguna belum terverifikasi IB Juragan FX. Verifikasi akun trading terlebih dahulu sebelum mengubah tier membership.',
      });
    }

    const patch: Partial<typeof users.$inferInsert> = {
      ...input,
      updatedAt: new Date(),
    };
    if (input.membershipId !== undefined && input.vipOverrideManual === undefined) {
      patch.vipOverrideManual = true;
    }

    const [updated] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, id))
      .returning();

    if (!updated) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (input.vipOverrideManual === false) {
      await syncUserVipTier(db, id);
    }

    const [finalUser] = await db.select().from(users).where(eq(users.id, id));

    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(req.admin!.id),
      action: 'admin_update_user',
      resourceType: 'user',
      resourceId: String(id),
      detailsJson: input,
    });

    res.json({ user: { ...finalUser, passwordHash: undefined } });
  } catch (err) {
    next(err);
  }
});

// Broker & Cashback Rules Management
adminRouter.get('/brokers', requireAdminAuth, async (_req, res, next) => {
  try {
    const list = await db.select().from(brokers).orderBy(brokers.sortOrder);
    const types = await db.select().from(brokerAccountTypes);
    const rules = await db.select().from(cashbackRules).orderBy(desc(cashbackRules.version));
    const rebateConfig = await getRebateSystemConfig();
    res.json({ brokers: list, accountTypes: types, cashbackRules: rules, rebateConfig });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/rebate-config', requireAdminAuth, async (_req, res, next) => {
  try {
    const rebateConfig = await getRebateSystemConfig();
    res.json({ rebateConfig });
  } catch (err) {
    next(err);
  }
});

adminRouter.put(
  '/rebate-config',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const input = updateRebateConfigSchema.parse(req.body);
      const rebateConfig = await saveRebateSystemConfig(input, req.admin!.id);

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_update_rebate_config',
        resourceType: 'app_settings',
        resourceId: 'rebate_system_config_json',
        detailsJson: {
          baseMemberSharePct: rebateConfig.baseMemberSharePct,
          maxTotalPayoutPct: rebateConfig.maxTotalPayoutPct,
          vipTiers: rebateConfig.vipTiers,
          accountsCount: rebateConfig.accounts.length,
        },
      });

      res.json({ rebateConfig });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.patch('/brokers/:id', requireAdminAuth, requireAdminRole(['super_admin', 'finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const input = z
      .object({
        ibLink: z.string().max(500).optional(),
        officialUrl: z.string().url().optional(),
        descriptionId: z.string().optional(),
        descriptionEn: z.string().optional(),
        licensingInfo: z.string().optional(),
        termsText: z.string().optional(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);

    const [updated] = await db
      .update(brokers)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(brokers.id, id))
      .returning();

    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(req.admin!.id),
      action: 'admin_update_broker',
      resourceType: 'broker',
      resourceId: String(id),
      detailsJson: input,
    });

    res.json({ broker: updated });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/brokers/:id/rules', requireAdminAuth, requireAdminRole(['finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const brokerId = Number(req.params.id);
    const input = z
      .object({
        accountTypeId: z.number().int().positive().nullable().optional(),
        membershipTier: z.string().nullable().optional(),
        instrument: z.string().nullable().optional(),
        model: z.enum(['commission_percentage', 'fixed_per_lot']),
        rateValue: z.string().regex(/^\d+(\.\d{1,6})?$/),
      })
      .parse(req.body);

    const bounds = await getEffectivePayoutBounds();
    const maxPct = Math.min(100, Number(bounds.maxTotalPayoutPct));
    if (input.model === 'commission_percentage' && Number(input.rateValue) > maxPct) {
      res.status(400).json({ error: `Maksimal rebate persentase adalah ${maxPct}% agar tidak melebihi batas payout.` });
      return;
    }

    const existing = await db
      .select()
      .from(cashbackRules)
      .where(eq(cashbackRules.brokerId, brokerId))
      .orderBy(desc(cashbackRules.version));
    const nextVersion = (existing[0]?.version || 0) + 1;

    const [created] = await db
      .insert(cashbackRules)
      .values({
        brokerId,
        accountTypeId: input.accountTypeId ?? null,
        membershipTier: input.membershipTier ?? null,
        instrument: input.instrument ?? null,
        model: input.model,
        rateValue: formatDec(parseDec(input.rateValue)),
        version: nextVersion,
        isActive: true,
      })
      .returning();

    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(req.admin!.id),
      action: 'create_cashback_rule',
      resourceType: 'cashback_rule',
      resourceId: String(created.id),
      detailsJson: input,
    });

    res.status(201).json({ rule: created });
  } catch (err) {
    next(err);
  }
});

// Trading Accounts Verification
adminRouter.get('/trading-accounts', requireAdminAuth, async (_req, res, next) => {
  try {
    const list = await db
      .select()
      .from(tradingAccounts)
      .orderBy(desc(tradingAccounts.createdAt))
      .limit(200);
    const allBrokers = await db.select().from(brokers);
    const brokerMap = new Map(allBrokers.map((b) => [b.id, b]));
    res.json({
      accounts: list.map((a) => ({
        ...a,
        brokerCode: brokerMap.get(a.brokerId)?.code || '',
        brokerName: brokerMap.get(a.brokerId)?.name || '',
      })),
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch(
  '/trading-accounts/:id/verify',
  requireAdminAuth,
  requireAdminRole(['support_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const input = z
        .object({
          status: z.enum(['pending', 'verified', 'rejected', 'revoked', 'suspended', 'disconnected']),
          partnerNetworkVerified: z.boolean(),
          verificationSource: z.enum(['api', 'admin_manual', 'csv_import']).optional(),
          verificationProof: z.string().max(500).optional(),
          verificationNote: z.string().max(400).optional(),
          overrideBrokerCheck: z.boolean().optional(),
        })
        .parse(req.body);

      if (input.status === 'verified' && !input.partnerNetworkVerified) {
        return res.status(400).json({
          error: 'Trading account must be confirmed under Juragan FX partner network before marking verified',
        });
      }

      if (input.status === 'suspended' || input.status === 'disconnected') {
        const outcome = await adminReviewTradingAccount({
          accountId: id,
          adminId: req.admin!.id,
          status: 'revoked',
          verificationSource: input.verificationSource,
          verificationProof: input.verificationProof,
          note: input.verificationNote || `Status diubah menjadi ${input.status}`,
          partnerNetworkVerified: false,
        });
        return res.json({ account: outcome.account, ibStatus: outcome.ibSync.ibStatus });
      }

      const outcome = await adminReviewTradingAccount({
        accountId: id,
        adminId: req.admin!.id,
        status: input.status,
        verificationSource: input.verificationSource,
        verificationProof: input.verificationProof,
        note: input.verificationNote,
        partnerNetworkVerified: input.partnerNetworkVerified,
        overrideBrokerCheck: input.overrideBrokerCheck,
      });

      res.json({ account: outcome.account, ibStatus: outcome.ibSync.ibStatus });
    } catch (err) {
      next(err);
    }
  }
);

// Dedicated IB Verification Queue, Manual Proof Review, Periodic Audit & Revoked Balance Settlement
adminRouter.get('/ib-verifications', requireAdminAuth, async (_req, res, next) => {
  try {
    const queue = await getAdminIbVerificationQueue();
    res.json(queue);
  } catch (err) {
    next(err);
  }
});

adminRouter.post(
  '/trading-accounts/:id/verify-ib',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'support_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const input = z
        .object({
          status: z.enum(['verified', 'rejected', 'revoked', 'pending']),
          verificationSource: z.enum(['api', 'admin_manual', 'csv_import']).optional(),
          verificationProof: z.string().max(500).optional(),
          note: z.string().max(500).optional(),
          partnerNetworkVerified: z.boolean().optional(),
          overrideBrokerCheck: z.boolean().optional(),
        })
        .parse(req.body);

      const outcome = await adminReviewTradingAccount({
        accountId: id,
        adminId: req.admin!.id,
        status: input.status,
        verificationSource: input.verificationSource,
        verificationProof: input.verificationProof,
        note: input.note,
        partnerNetworkVerified: input.partnerNetworkVerified,
        overrideBrokerCheck: input.overrideBrokerCheck,
      });

      res.json({ account: outcome.account, ibStatus: outcome.ibSync.ibStatus });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post(
  '/ib-audit/run',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin', 'support_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const result = await runPeriodicIbAffiliationAudit();
      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_run_ib_affiliation_audit',
        resourceType: 'ib_verification',
        resourceId: 'manual_trigger',
        detailsJson: result,
      });
      res.json({ result });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post(
  '/users/:id/settle-balance',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const userId = Number(req.params.id);
      const input = z
        .object({
          settlementMethod: z.string().trim().min(2).max(80),
          txReference: z.string().trim().min(3).max(160),
          note: z.string().max(400).optional(),
          amountUsd: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
        })
        .parse(req.body);

      const adj = await adminSettleRevokedUserBalance({
        userId,
        adminId: req.admin!.id,
        settlementMethod: input.settlementMethod,
        txReference: input.txReference,
        note: input.note,
        amountUsd: input.amountUsd,
      });

      res.status(201).json(adj);
    } catch (err) {
      next(err);
    }
  }
);

// Dynamic Feature Gate Matrix (stored in PostgreSQL app_settings)
adminRouter.get('/feature-gates', requireAdminAuth, async (_req, res, next) => {
  try {
    const config = await getFeatureGatesConfig(db);
    const tiers = await db
      .select()
      .from(memberships)
      .where(eq(memberships.isActive, true))
      .orderBy(memberships.rank);
    res.json({ config, memberships: tiers });
  } catch (err) {
    next(err);
  }
});

adminRouter.put(
  '/feature-gates',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const config = await saveFeatureGatesConfig(req.body, req.admin!.id);
      res.json({ config });
    } catch (err) {
      next(err);
    }
  }
);

// Integrations & Sync
adminRouter.get('/integrations', requireAdminAuth, async (_req, res, next) => {
  try {
    const integrations = await db.select().from(brokerIntegrations);
    const logs = await db
      .select()
      .from(synchronizationLogs)
      .orderBy(desc(synchronizationLogs.startedAt))
      .limit(50);
    const jobs = await db.select().from(synchronizationJobs);
    res.json({ integrations, logs, jobs });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/integrations/:brokerCode/sync', requireAdminAuth, requireAdminRole(['finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const code = req.params.brokerCode;
    const jobKey = code === 'exness' ? 'exness_sync' : code === 'hfm' ? 'hfm_sync' : '';
    if (!jobKey) return res.status(404).json({ error: 'Unknown broker integration' });

    const result = await runJobByKey(jobKey, true);
    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(req.admin!.id),
      action: 'manual_broker_sync',
      resourceType: 'broker_integration',
      resourceId: code,
      detailsJson: result as Record<string, unknown>,
    });
    res.json({ result });
  } catch (err) {
    next(err);
  }
});

// CSV / XLSX Partner Report Import Wizard
const previewImportSchema = z.object({
  fileName: z.string().min(3),
  fileBase64: z.string().min(4),
});

adminRouter.post('/imports/preview', requireAdminAuth, requireAdminRole(['finance_admin']), async (req, res, next) => {
  try {
    const input = previewImportSchema.parse(req.body);
    const buf = Buffer.from(input.fileBase64, 'base64');
    const preview = await previewPartnerReport(buf, input.fileName);
    res.json(preview);
  } catch (err) {
    next(err);
  }
});

const commitImportSchema = z.object({
  brokerCode: z.enum(['exness', 'hfm']),
  fileName: z.string().min(3),
  fileBase64: z.string().min(4),
  mapping: z.object({
    accountNumber: z.string().min(1),
    externalTxId: z.string().min(1),
    symbol: z.string().optional(),
    volumeLots: z.string().min(1),
    commissionUsd: z.string().min(1),
    periodDate: z.string().optional(),
    status: z.string().optional(),
  }),
});

adminRouter.post('/imports/commit', requireAdminAuth, requireAdminRole(['finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const input = commitImportSchema.parse(req.body);
    const buf = Buffer.from(input.fileBase64, 'base64');
    const job = await commitPartnerReportImport({
      brokerCode: input.brokerCode,
      fileName: input.fileName,
      buffer: buf,
      mapping: input.mapping,
      adminId: req.admin!.id,
    });
    res.status(201).json({ importJob: job });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/imports', requireAdminAuth, async (_req, res, next) => {
  try {
    const jobs = await db.select().from(importJobs).orderBy(desc(importJobs.createdAt)).limit(50);
    const commissions = await db
      .select()
      .from(brokerCommissions)
      .orderBy(desc(brokerCommissions.createdAt))
      .limit(100);
    res.json({ importJobs: jobs, recentCommissions: commissions });
  } catch (err) {
    next(err);
  }
});

// Withdrawals Management
adminRouter.get('/withdrawals', requireAdminAuth, async (_req, res, next) => {
  try {
    const rows = await db
      .select()
      .from(withdrawals)
      .orderBy(desc(withdrawals.createdAt))
      .limit(200);
    const methods = await db.select().from(paymentMethods);
    res.json({ withdrawals: rows, paymentMethods: methods });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/withdrawals/:id/transition', requireAdminAuth, requireAdminRole(['finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const input = z
      .object({
        toStatus: z.enum(['under_review', 'approved', 'processing', 'completed', 'rejected', 'failed']),
        txReference: z.string().max(160).optional(),
        note: z.string().max(500).optional(),
      })
      .parse(req.body);

    const updated = await transitionWithdrawalStatus({
      withdrawalId: id,
      toStatus: input.toStatus,
      adminId: req.admin!.id,
      txReference: input.txReference,
      note: input.note,
    });

    await dispatchTelegramNotification({
      userId: updated.userId,
      category: 'withdrawal',
      title: `Update Penarikan #${updated.id}: ${updated.status.toUpperCase()}`,
      body: `Penarikan $${updated.amountUsd} kini berstatus ${updated.status}.${updated.txReference ? ` Ref: ${updated.txReference}` : ''}`,
    });

    res.json({ withdrawal: updated });
  } catch (err) {
    next(err);
  }
});

// Manual payout-account verification (finance admin only).
// New accounts start unverified; withdrawals require a verified one.
adminRouter.get('/payout-accounts', requireAdminAuth, requireAdminRole(['finance_admin']), async (req, res, next) => {
  try {
    const filter = String(req.query.verified || 'pending');
    const rows = await db
      .select({
        id: userPaymentAccounts.id,
        userId: userPaymentAccounts.userId,
        paymentMethodId: userPaymentAccounts.paymentMethodId,
        accountHolderName: userPaymentAccounts.accountHolderName,
        accountNumber: userPaymentAccounts.accountNumber,
        bankOrNetwork: userPaymentAccounts.bankOrNetwork,
        isVerified: userPaymentAccounts.isVerified,
        createdAt: userPaymentAccounts.createdAt,
        telegramId: users.telegramId,
        username: users.username,
        firstName: users.firstName,
      })
      .from(userPaymentAccounts)
      .innerJoin(users, eq(users.id, userPaymentAccounts.userId))
      .where(
        filter === 'verified'
          ? eq(userPaymentAccounts.isVerified, true)
          : filter === 'all'
            ? undefined
            : eq(userPaymentAccounts.isVerified, false)
      )
      .orderBy(desc(userPaymentAccounts.createdAt))
      .limit(100);
    res.json({ accounts: rows });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/payout-accounts/:id/approve', requireAdminAuth, requireAdminRole(['finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const [account] = await db
      .update(userPaymentAccounts)
      .set({ isVerified: true })
      .where(eq(userPaymentAccounts.id, id))
      .returning();
    if (!account) return res.status(404).json({ error: 'Payout account not found' });
    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(req.admin!.id),
      action: 'payout_account_approved',
      resourceType: 'user_payment_account',
      resourceId: String(id),
      detailsJson: { userId: account.userId, accountNumber: account.accountNumber },
    });
    res.json({ account });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/payout-accounts/:id/reject', requireAdminAuth, requireAdminRole(['finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const reason = z.object({ reason: z.string().trim().max(300).optional() }).parse(req.body).reason;
    const [account] = await db
      .delete(userPaymentAccounts)
      .where(eq(userPaymentAccounts.id, id))
      .returning();
    if (!account) return res.status(404).json({ error: 'Payout account not found' });
    await db.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(req.admin!.id),
      action: 'payout_account_rejected',
      resourceType: 'user_payment_account',
      resourceId: String(id),
      detailsJson: { userId: account.userId, accountNumber: account.accountNumber, reason: reason || null },
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Financial Ledger & Export
adminRouter.get('/ledger', requireAdminAuth, async (_req, res, next) => {
  try {
    const entries = await db
      .select()
      .from(ledgerEntries)
      .orderBy(desc(ledgerEntries.createdAt))
      .limit(200);
    res.json({ entries });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/ledger/adjust', requireAdminAuth, requireAdminRole(['finance_admin']), async (req: AdminRequest, res, next) => {
  try {
    const input = z
      .object({
        userId: z.number().int().positive(),
        direction: z.enum(['credit', 'debit']),
        amountUsd: z.string().regex(/^\d+(\.\d{1,6})?$/),
        reason: z.string().min(5).max(300),
      })
      .parse(req.body);

    const result = await adminAdjustWalletBalance({
      userId: input.userId,
      direction: input.direction,
      amountUsd: formatDec(parseDec(input.amountUsd)),
      reason: input.reason,
      adminId: req.admin!.id,
      idempotencyKey: `adm_adj_${req.admin!.id}_${crypto.randomUUID()}`,
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/reports/export', requireAdminAuth, async (req, res, next) => {
  try {
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const entries = await db
      .select()
      .from(ledgerEntries)
      .orderBy(desc(ledgerEntries.createdAt))
      .limit(2000);

    const rows = entries.map((e) => ({
      ID: e.id,
      DateUTC: e.createdAt.toISOString(),
      UserID: e.userId,
      Account: e.ledgerAccountCode,
      Category: e.category,
      Direction: e.direction,
      AmountUSD: e.amountUsd,
      BalanceBefore: e.balanceBefore,
      BalanceAfter: e.balanceAfter,
      ReferenceType: e.referenceType,
      ReferenceID: e.referenceId,
      Description: e.description,
    }));

    const headers = [
      'ID',
      'DateUTC',
      'UserID',
      'Account',
      'Category',
      'Direction',
      'AmountUSD',
      'BalanceBefore',
      'BalanceAfter',
      'ReferenceType',
      'ReferenceID',
      'Description',
    ];

    const buf = await buildSpreadsheetExportBuffer({
      sheetName: 'FinancialLedger',
      headers,
      rows,
      format,
    });

    if (format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="juraganfx-ledger.xlsx"');
      return res.send(buf);
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="juraganfx-ledger.csv"');
    res.send(buf.toString('utf8'));
  } catch (err) {
    next(err);
  }
});

// Signals Publishing
adminRouter.post('/signals', requireAdminAuth, requireAdminRole(['content_admin']), async (req: AdminRequest, res, next) => {
  try {
    const input = z
      .object({
        instrument: z.string().min(3).max(20),
        direction: z.enum(['BUY', 'SELL']),
        entryRange: z.string().min(1).max(60),
        stopLoss: z.string().min(1).max(40),
        tp1: z.string().min(1).max(40),
        tp2: z.string().max(40).optional(),
        tp3: z.string().max(40).optional(),
        riskReward: z.string().max(20).default('1:2'),
        timeframe: z.string().max(10).default('H1'),
        analysis: z.string().min(5).max(4000),
        vipOnly: z.boolean().default(false),
      })
      .parse(req.body);

    const instrument = input.instrument.trim().toUpperCase();
    const timeframe = input.timeframe.trim().toUpperCase();

    if (!isSignalPairAllowed(instrument)) {
      return res.status(400).json({
        error: 'Hanya pair XAU/USD, BTC/USD, dan ETH/USD yang diaktifkan untuk signal.',
      });
    }
    if (!isSignalTimeframeAllowed(timeframe)) {
      return res.status(400).json({
        error: 'Timeframe signal hanya diizinkan pada M5, M15, M30, atau H1. Timeframe H4/D1 ke atas ditolak.',
      });
    }

    const openForPair = await db
      .select({ id: tradingSignals.id, direction: tradingSignals.direction, timeframe: tradingSignals.timeframe })
      .from(tradingSignals)
      .where(
        and(
          eq(tradingSignals.instrument, instrument),
          inArray(tradingSignals.status, [...SIGNAL_OPEN_STATUSES]),
          isNull(tradingSignals.closedAt)
        )
      )
      .limit(1);

    if (openForPair.length > 0) {
      return res.status(409).json({
        error: `Pair ${instrument} sudah memiliki signal aktif (${openForPair[0].direction} ${openForPair[0].timeframe}). Tunggu signal selesai sebelum membuat signal baru atau berlawanan.`,
      });
    }

    const entryParts = input.entryRange.split('-').map((x) => Number(x.trim()));
    const entryMin = Number.isFinite(entryParts[0]) ? entryParts[0] : null;
    const entryMax = Number.isFinite(entryParts[1]) ? entryParts[1] : entryMin;
    const stopLossNum = Number(input.stopLoss);
    const tp1Num = Number(input.tp1);
    const tp2Num = input.tp2 ? Number(input.tp2) : null;
    const tp3Num = input.tp3 ? Number(input.tp3) : null;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + getSignalMaxDurationMs(instrument));

    const [created] = await db
      .insert(tradingSignals)
      .values({
        ...input,
        instrument,
        timeframe,
        entryMin: entryMin !== null ? entryMin.toFixed(6) : null,
        entryMax: entryMax !== null ? entryMax.toFixed(6) : null,
        stopLossNum: Number.isFinite(stopLossNum) ? stopLossNum.toFixed(6) : null,
        tp1Num: Number.isFinite(tp1Num) ? tp1Num.toFixed(6) : null,
        tp2Num: tp2Num !== null && Number.isFinite(tp2Num) ? tp2Num.toFixed(6) : null,
        tp3Num: tp3Num !== null && Number.isFinite(tp3Num) ? tp3Num.toFixed(6) : null,
        status: 'active',
        indicatorsJson: {
          exitPolicy: SIGNAL_EXIT_POLICY,
          partialTp1Fraction: SIGNAL_TP1_PARTIAL_FRACTION,
          partialTp1RealizedR: null,
          finalTarget: 'TP2',
          beActive: false,
          tp1Hit: false,
          tp2Hit: false,
          tp3Hit: false,
        },
        publishedAt: now,
        expiresAt,
        createdByAdminId: req.admin!.id,
      })
      .returning();

    await db.insert(signalHistory).values({
      signalId: created.id,
      changedByAdminId: req.admin!.id,
      previousStatus: null,
      newStatus: 'active',
      changeNote: 'Initial signal publication',
      snapshotJson: input,
    });

    res.status(201).json({ signal: created });
  } catch (err) {
    const pgCode =
      (err as { code?: string; cause?: { code?: string } } | null)?.code ??
      (err as { cause?: { code?: string } } | null)?.cause?.code;
    if (pgCode === '23505' || String(err).includes('trading_signals_active_instrument_uniq')) {
      return res.status(409).json({
        error: 'Pair ini sudah memiliki signal aktif. Tidak dapat membuat signal duplikat atau berlawanan.',
      });
    }
    next(err);
  }
});

adminRouter.patch('/signals/:id', requireAdminAuth, requireAdminRole(['content_admin']), async (req: AdminRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const [existing] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, id));
    if (!existing) return res.status(404).json({ error: 'Signal not found' });

    const input = z
      .object({
        status: z
          .enum([
            'active',
            'be_active',
            'pending',
            'tp1_reached',
            'tp2_reached',
            'tp3_reached',
            'sl_reached',
            'break_even',
            'expired',
            'cancelled',
            'closed',
          ])
          .optional(),
        analysis: z.string().optional(),
        changeNote: z.string().max(300).optional(),
      })
      .parse(req.body);

    const terminalStatuses = ['tp3_reached', 'sl_reached', 'break_even', 'expired', 'cancelled', 'closed'];
    const nextStatus = input.status ?? existing.status;
    const isTerminal = terminalStatuses.includes(nextStatus);
    const now = new Date();

    const [updated] = await db
      .update(tradingSignals)
      .set({
        status: nextStatus,
        analysis: input.analysis ?? existing.analysis,
        closedAt: isTerminal ? existing.closedAt ?? now : existing.closedAt,
        updatedAt: now,
      })
      .where(eq(tradingSignals.id, id))
      .returning();

    await db.insert(signalHistory).values({
      signalId: id,
      changedByAdminId: req.admin!.id,
      previousStatus: existing.status,
      newStatus: updated.status,
      changeNote: input.changeNote || 'Updated by administrator',
      snapshotJson: updated as unknown as Record<string, unknown>,
    });

    res.json({ signal: updated });
  } catch (err) {
    next(err);
  }
});

// Economic Events, Academy, Promotions, Announcements
adminRouter.post('/economic-events', requireAdminAuth, requireAdminRole(['content_admin']), async (req, res, next) => {
  try {
    const input = z
      .object({
        title: z.string().min(3).max(160),
        country: z.string().min(2).max(60),
        currency: z.string().min(3).max(10),
        impact: z.enum(['high', 'medium', 'low']),
        eventTime: z.string(),
        previousValue: z.string().optional(),
        forecastValue: z.string().optional(),
        actualValue: z.string().optional(),
      })
      .parse(req.body);

    const [created] = await db
      .insert(economicEvents)
      .values({
        ...input,
        eventTime: new Date(input.eventTime),
        source: 'admin',
      })
      .returning();
    res.status(201).json({ event: created });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/articles', requireAdminAuth, requireAdminRole(['content_admin']), async (req: AdminRequest, res, next) => {
  try {
    const input = z
      .object({
        categoryId: z.number().int().positive(),
        slug: z.string().min(3).max(120),
        titleId: z.string().min(3).max(200),
        titleEn: z.string().min(3).max(200),
        summaryId: z.string().min(5).max(500),
        summaryEn: z.string().min(5).max(500),
        contentId: z.string().min(10),
        contentEn: z.string().min(10),
        readMinutes: z.number().int().min(1).max(60).default(5),
        isFeatured: z.boolean().default(false),
        status: z.enum(['draft', 'published', 'archived']).default('published'),
      })
      .parse(req.body);

    const [created] = await db
      .insert(articles)
      .values({ ...input, createdByAdminId: req.admin!.id })
      .returning();
    res.status(201).json({ article: created });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/promotions', requireAdminAuth, requireAdminRole(['content_admin']), async (req, res, next) => {
  try {
    const input = z
      .object({
        titleId: z.string().min(3).max(180),
        titleEn: z.string().min(3).max(180),
        descriptionId: z.string().min(5),
        descriptionEn: z.string().min(5),
        eligibilityRules: z.string().min(5),
        termsText: z.string().min(5),
        expiresAt: z.string().optional(),
      })
      .parse(req.body);

    const [created] = await db
      .insert(promotions)
      .values({
        ...input,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        isActive: true,
      })
      .returning();
    res.status(201).json({ promotion: created });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/announcements', requireAdminAuth, requireAdminRole(['content_admin']), async (req, res, next) => {
  try {
    const input = z
      .object({
        title: z.string().min(3).max(160),
        body: z.string().min(5).max(2000),
      })
      .parse(req.body);
    const [created] = await db
      .insert(notifications)
      .values({
        userId: null,
        title: input.title,
        body: input.body,
        category: 'announcement',
      })
      .returning();
    res.status(201).json({ announcement: created });
  } catch (err) {
    next(err);
  }
});

// Support Tickets Management
adminRouter.get('/support/tickets', requireAdminAuth, async (_req, res, next) => {
  try {
    const tickets = await db
      .select()
      .from(supportTickets)
      .orderBy(desc(supportTickets.updatedAt))
      .limit(100);
    const messages = await db.select().from(supportMessages).orderBy(supportMessages.createdAt);
    res.json({ tickets, messages });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/support/tickets/:id/reply', requireAdminAuth, requireAdminRole(['support_admin']), async (req: AdminRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const input = z
      .object({
        message: z.string().min(1).max(4000),
        status: z.enum(['open', 'in_progress', 'waiting_for_user', 'resolved', 'closed']).default('waiting_for_user'),
      })
      .parse(req.body);

    const [ticket] = await db.select().from(supportTickets).where(eq(supportTickets.id, id));
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });

    const [msg] = await db
      .insert(supportMessages)
      .values({
        ticketId: id,
        senderType: 'admin',
        senderId: req.admin!.id,
        message: input.message,
      })
      .returning();

    await db
      .update(supportTickets)
      .set({ status: input.status, assignedAdminId: req.admin!.id, updatedAt: new Date() })
      .where(eq(supportTickets.id, id));

    await dispatchTelegramNotification({
      userId: ticket.userId,
      category: 'announcement',
      title: `Balasan Tiket Support #${ticket.id}`,
      body: input.message.slice(0, 200),
    });

    res.status(201).json({ message: msg });
  } catch (err) {
    next(err);
  }
});

// Audit Logs & Settings & Memberships & Payment Methods
adminRouter.get('/audit-logs', requireAdminAuth, async (_req, res, next) => {
  try {
    const logs = await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(200);
    res.json({ auditLogs: logs });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/settings', requireAdminAuth, async (_req, res, next) => {
  try {
    const settings = await db.select().from(appSettings);
    const methods = await db.select().from(paymentMethods).orderBy(paymentMethods.sortOrder);
    const tiers = await db.select().from(memberships).orderBy(memberships.rank);
    const { getConfiguredSuperAdminTelegramIds } = await import('../utils/superAdmin.ts');
    const configuredSuperAdmins = await getConfiguredSuperAdminTelegramIds();
    res.json({
      settings: settings.filter((s) => !s.isSecret),
      paymentMethods: methods,
      memberships: tiers,
      integrationFlags: {
        telegramBotConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
        kenzSaaAdminConfigured: configuredSuperAdmins.size > 0,
        exnessApiConfigured: Boolean(process.env.EXNESS_API_KEY?.trim() && process.env.EXNESS_SECRET_KEY?.trim()),
        hfmApiConfigured: Boolean(process.env.HFM_API_KEY?.trim() && process.env.HFM_API_SECRET?.trim()),
        marketDataApiConfigured: Boolean(process.env.MARKET_DATA_API_KEY?.trim()),
        geminiApiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        openaiApiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
        enableExnessTransfers: process.env.ENABLE_EXNESS_TRANSFERS === 'true',
        enableHfmTransfers: process.env.ENABLE_HFM_TRANSFERS === 'true',
        enableAutomaticPayouts: process.env.ENABLE_AUTOMATIC_PAYOUTS === 'true',
      },
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/settings', requireAdminAuth, requireAdminRole(['super_admin']), async (req: AdminRequest, res, next) => {
  try {
    const input = z
      .object({
        key: z.string().min(2).max(80),
        value: z.string().max(1000),
      })
      .parse(req.body);

    let normalizedValue = input.value;
    if (input.key === 'telegram_super_admin_ids') {
      const tokens = input.value
        .split(/[\s,;]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      if (tokens.some((t) => !/^\d{5,20}$/.test(t))) {
        return res.status(400).json({
          error: 'telegram_super_admin_ids must contain only numeric Telegram User IDs (5-20 digits, comma-separated). Usernames are not allowed.',
        });
      }
      normalizedValue = Array.from(new Set(tokens)).join(',');
    }

    await db
      .insert(appSettings)
      .values({ key: input.key, value: normalizedValue, updatedByAdminId: req.admin!.id, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: normalizedValue, updatedByAdminId: req.admin!.id, updatedAt: new Date() },
      });

    if (input.key === 'telegram_super_admin_ids') {
      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'telegram_super_admin_ids_updated',
        resourceType: 'app_settings',
        resourceId: input.key,
        detailsJson: { count: normalizedValue ? normalizedValue.split(',').length : 0 },
      });
    }

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// VIP Tiers, Missions, Reward Store & Claim Logs Management
adminRouter.get('/gamification', requireAdminAuth, async (_req, res, next) => {
  try {
    const tiers = await db
      .select()
      .from(memberships)
      .where(ne(memberships.tier, 'vip'))
      .orderBy(memberships.rank);
    const missionRows = await db.select().from(missions).orderBy(missions.sortOrder);
    const storeRows = await db.select().from(rewardStoreItems).orderBy(rewardStoreItems.sortOrder);
    const redemptions = await db
      .select()
      .from(rewardRedemptions)
      .orderBy(desc(rewardRedemptions.createdAt))
      .limit(100);
    const pointTxs = await db
      .select()
      .from(rewardPointTransactions)
      .orderBy(desc(rewardPointTransactions.createdAt))
      .limit(100);

    res.json({
      memberships: tiers,
      missions: missionRows,
      storeItems: storeRows,
      redemptions,
      pointTransactions: pointTxs,
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch(
  '/memberships/:id',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const input = z
        .object({
          name: z.string().min(2).max(60).optional(),
          icon: z.string().min(1).max(60).optional(),
          color: z.string().min(3).max(40).optional(),
          badgeStyle: z.string().min(2).max(40).optional(),
          descriptionId: z.string().max(400).optional(),
          descriptionEn: z.string().max(400).optional(),
          durationDays: z.number().int().min(0).max(3650).optional(),
          monthlyDurationDays: z.number().int().min(1).max(3650).optional(),
          yearlyDurationDays: z.number().int().min(1).max(3650).optional(),
          availableBillingPeriodsJson: z.array(z.enum(['monthly', 'yearly'])).min(1).optional(),
          isSubscriptionRequired: z.boolean().optional(),
          isActive: z.boolean().optional(),
          cashbackBonusPct: z.string().regex(/^\d+(\.\d{1,4})?$/).optional(),
          minVolumeLots: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
          minLifetimeCashbackUsd: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
          vipSignalsAccess: z.boolean().optional(),
          withdrawalPriority: z
            .enum(['standard', 'fast', 'priority', 'priority_diamond', 'instant_vip'])
            .optional(),
          aiDailyQuota: z.number().int().min(1).max(2000).optional(),
          birthdayBonusPoints: z.number().int().min(0).optional(),
          monthlyBonusPoints: z.number().int().min(0).optional(),
          featuresJson: z.record(z.string(), z.unknown()).optional(),
          eligibilityRulesJson: z.record(z.string(), z.unknown()).optional(),
          benefitsJson: z.array(z.string()).optional(),
        })
        .parse(req.body);

      const [existing] = await db.select().from(memberships).where(eq(memberships.id, id));
      if (!existing) return res.status(404).json({ error: 'VIP tier not found' });

      const finalBillingPeriods = input.availableBillingPeriodsJson
        ? sanitizeBillingPeriods(input.availableBillingPeriodsJson)
        : sanitizeBillingPeriods(existing.availableBillingPeriodsJson);

      const updatePayload: Partial<typeof memberships.$inferInsert> = {
        ...input,
        ...(input.availableBillingPeriodsJson ? { availableBillingPeriodsJson: finalBillingPeriods } : {}),
      };

      const [updated] = await db
        .update(memberships)
        .set(updatePayload)
        .where(eq(memberships.id, id))
        .returning();
      if (!updated) return res.status(404).json({ error: 'VIP tier not found' });

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_update_vip_tier',
        resourceType: 'membership',
        resourceId: String(id),
        detailsJson: updatePayload,
      });

      res.json({ membership: updated });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.patch(
  '/missions/:id',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const input = z
        .object({
          titleId: z.string().min(3).max(160).optional(),
          titleEn: z.string().min(3).max(160).optional(),
          targetValue: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
          rewardPoints: z.number().int().min(1).optional(),
          isActive: z.boolean().optional(),
        })
        .parse(req.body);

      const [updated] = await db.update(missions).set(input).where(eq(missions.id, id)).returning();
      if (!updated) return res.status(404).json({ error: 'Mission not found' });

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_update_mission',
        resourceType: 'mission',
        resourceId: String(id),
        detailsJson: input,
      });

      res.json({ mission: updated });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post(
  '/missions',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const input = z
        .object({
          code: z.string().min(3).max(60).regex(/^[a-z0-9_]+$/),
          titleId: z.string().min(3).max(160),
          titleEn: z.string().min(3).max(160),
          descriptionId: z.string().min(5).max(500),
          descriptionEn: z.string().min(5).max(500),
          missionType: z.enum(['link_first_account', 'trading_volume', 'invite_referral', 'share_app']),
          targetValue: z.string().regex(/^\d+(\.\d{1,6})?$/),
          rewardPoints: z.number().int().min(1),
          periodType: z.enum(['once', 'weekly', 'monthly']),
        })
        .parse(req.body);

      const [created] = await db.insert(missions).values({ ...input, isActive: true, sortOrder: 10 }).returning();
      res.status(201).json({ mission: created });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.patch(
  '/reward-store/:id',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const input = z
        .object({
          titleId: z.string().min(3).max(160).optional(),
          titleEn: z.string().min(3).max(160).optional(),
          category: z.string().min(2).max(40).optional(),
          pointsCost: z.number().int().min(1).optional(),
          valueNumeric: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
          durationDays: z.number().int().min(0).optional(),
          stockTotal: z.number().int().min(0).nullable().optional(),
          stockRemaining: z.number().int().min(0).nullable().optional(),
          minMembershipTier: z.enum(['bronze', 'silver', 'gold', 'platinum', 'diamond']).optional(),
          termsText: z.string().max(400).optional(),
          isActive: z.boolean().optional(),
        })
        .parse(req.body);

      const [updated] = await db
        .update(rewardStoreItems)
        .set(input)
        .where(eq(rewardStoreItems.id, id))
        .returning();
      if (!updated) return res.status(404).json({ error: 'Reward store item not found' });

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_update_reward_store_item',
        resourceType: 'reward_store_item',
        resourceId: String(id),
        detailsJson: input,
      });

      res.json({ item: updated });
    } catch (err) {
      next(err);
    }
  }
);

