import { Router } from 'express';
import { count, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  achievements,
  aiAnalysisRecords,
  aiUsageLogs,
  appSettings,
  auditLogs,
  backtestRuns,
  backtestTrades,
  communityAccessRecords,
  educationalQuizzes,
  marketInstruments,
  membershipHistory,
  memberships,
  notificationQueue,
  signalHistory,
  signalStrategies,
  synchronizationJobs,
  synchronizationLogs,
  telegramCommunities,
  tradingSignals,
  users,
} from '../../db/schema.ts';
import { AdminRequest, requireAdminAuth, requireAdminRole } from '../middleware/auth.ts';
import { runAndPersistBacktest, getBacktestHistory } from '../services/backtester.ts';
import { revokeUserCommunityAccess, syncAllCommunityAccess } from '../services/community.ts';
import { cancelAndRefundRedemption, getUserVipSummary } from '../services/gamification.ts';
import { runJobByKey } from '../services/jobs.ts';
import { getSignalMaxDurationMs } from '../services/signalEngine.ts';
import { enqueueNotification, formatSignalTelegramMessage } from '../services/telegram.ts';
import {
  adminReviewVipQrisOrder,
  getVipQrisMerchantConfig,
  listAdminVipQrisOrders,
  saveVipQrisMerchantConfig,
} from '../services/vipQris.ts';

export const adminVipRouter = Router();

// 1. VIP Tier Config, Membership History, and Manual Assignment
adminVipRouter.get('/vip/overview', requireAdminAuth, async (_req, res, next) => {
  try {
    const tiers = await db.select().from(memberships).orderBy(memberships.rank);
    const history = await db
      .select()
      .from(membershipHistory)
      .orderBy(desc(membershipHistory.createdAt))
      .limit(50);
    const communities = await db.select().from(telegramCommunities).orderBy(telegramCommunities.id);
    const communityAccess = await db
      .select()
      .from(communityAccessRecords)
      .orderBy(desc(communityAccessRecords.lastCheckedAt))
      .limit(100);
    const achievementList = await db.select().from(achievements);
    const quizList = await db.select().from(educationalQuizzes);

    res.json({
      memberships: tiers,
      membershipHistory: history,
      communities,
      communityAccess,
      achievements: achievementList,
      quizzes: quizList,
    });
  } catch (err) {
    next(err);
  }
});

adminVipRouter.post(
  '/users/:id/membership',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin', 'support_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const userId = Number(req.params.id);
      const input = z
        .object({
          tier: z.enum(['bronze', 'silver', 'gold', 'platinum', 'diamond']),
          vipOverrideManual: z.boolean().default(true),
          durationDays: z.number().int().min(0).max(3650).nullable().optional(),
          reason: z.string().min(3).max(300).default('Assigned by administrator'),
        })
        .parse(req.body);

      const [user] = await db.select().from(users).where(eq(users.id, userId));
      if (!user) return res.status(404).json({ error: 'User not found' });
      if (user.ibStatus !== 'verified') {
        return res.status(400).json({
          error: 'Pengguna belum terverifikasi IB Juragan FX. Verifikasi akun trading IB terlebih dahulu.',
        });
      }

      const [targetTier] = await db.select().from(memberships).where(eq(memberships.tier, input.tier));
      if (!targetTier) return res.status(404).json({ error: 'Membership tier not found' });

      const [prevTier] = user.membershipId
        ? await db.select().from(memberships).where(eq(memberships.id, user.membershipId))
        : [];

      const now = new Date();
      const expiresAt =
        input.durationDays && input.durationDays > 0
          ? new Date(now.getTime() + input.durationDays * 86_400_000)
          : null;

      await db
        .update(users)
        .set({
          membershipId: targetTier.id,
          vipOverrideManual: input.vipOverrideManual,
          membershipActivatedAt: now,
          membershipExpiresAt: expiresAt,
          updatedAt: now,
        })
        .where(eq(users.id, userId));

      await db.insert(membershipHistory).values({
        userId,
        previousMembershipId: prevTier?.id ?? null,
        newMembershipId: targetTier.id,
        previousTier: prevTier?.tier ?? null,
        newTier: targetTier.tier,
        source: 'admin_manual',
        reason: input.reason,
        changedByAdminId: req.admin!.id,
        expiresAt,
      });

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_assign_membership',
        resourceType: 'user',
        resourceId: String(userId),
        detailsJson: input,
      });

      if (prevTier && targetTier.rank < prevTier.rank) {
        await revokeUserCommunityAccess(userId, `Tier downgraded to ${targetTier.name}`);
      }

      const summary = await getUserVipSummary(db, userId);
      res.json({ vip: summary });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.get('/vip/qris-config', requireAdminAuth, async (_req, res, next) => {
  try {
    const config = await getVipQrisMerchantConfig();
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

adminVipRouter.put(
  '/vip/qris-config',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const input = z
        .object({
          merchantName: z.string().trim().min(2).max(100).optional(),
          qrisStaticString: z.string().trim().max(1500).optional(),
          qrisImageUrl: z.string().trim().max(350_000).optional(),
          durationDays: z.number().int().min(0).max(3650).optional(),
          instructionsId: z.string().trim().max(800).optional(),
          instructionsEn: z.string().trim().max(800).optional(),
        })
        .parse(req.body);

      const config = await saveVipQrisMerchantConfig(input, req.admin!.id);
      res.json({ config });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.get('/vip/qris-orders', requireAdminAuth, async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
    const orders = await listAdminVipQrisOrders(status || undefined);
    res.json({ orders });
  } catch (err) {
    next(err);
  }
});

adminVipRouter.post(
  '/vip/qris-orders/:id/verify',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const orderId = Number(req.params.id);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        return res.status(400).json({ error: 'Invalid QRIS order ID' });
      }
      const input = z
        .object({
          action: z.enum(['approve', 'reject']),
          note: z.string().trim().max(400).optional(),
          verifiedAmountIdr: z.number().int().positive().optional(),
        })
        .parse(req.body);

      const result = await adminReviewVipQrisOrder(orderId, req.admin!.id, input);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// 2. Signal Engine Overview, Instruments, Strategies, Approval Queue & Backtester
adminVipRouter.get('/signal-engine/overview', requireAdminAuth, async (_req, res, next) => {
  try {
    const instruments = await db.select().from(marketInstruments).orderBy(marketInstruments.id);
    const strategies = await db.select().from(signalStrategies).orderBy(signalStrategies.id);
    const signals = await db
      .select()
      .from(tradingSignals)
      .orderBy(desc(tradingSignals.publishedAt))
      .limit(100);
    const settings = await db.select().from(appSettings);
    const backtests = await getBacktestHistory();

    res.json({
      instruments,
      strategies,
      signals,
      backtests,
      settings: settings.filter((s) => !s.isSecret),
      providerStatus: {
        provider: process.env.MARKET_DATA_PROVIDER || 'none',
        marketDataApiConfigured: Boolean(process.env.MARKET_DATA_API_KEY?.trim()),
      },
    });
  } catch (err) {
    next(err);
  }
});

adminVipRouter.patch(
  '/signal-engine/instruments/:id',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const input = z
        .object({
          isEnabled: z.boolean().optional(),
          spreadTypicalPips: z.string().regex(/^\d+(\.\d{1,4})?$/).optional(),
          providerSymbol: z.string().max(40).optional(),
        })
        .parse(req.body);

      const [updated] = await db
        .update(marketInstruments)
        .set(input)
        .where(eq(marketInstruments.id, id))
        .returning();
      if (!updated) return res.status(404).json({ error: 'Instrument not found' });

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_update_instrument',
        resourceType: 'market_instrument',
        resourceId: String(id),
        detailsJson: input,
      });

      res.json({ instrument: updated });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.patch(
  '/signal-engine/strategies/:id',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const input = z
        .object({
          isEnabled: z.boolean().optional(),
          minConfluenceScore: z.number().int().min(30).max(95).optional(),
          minRiskReward: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
        })
        .parse(req.body);

      const [updated] = await db
        .update(signalStrategies)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(signalStrategies.id, id))
        .returning();
      if (!updated) return res.status(404).json({ error: 'Strategy not found' });

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_update_strategy',
        resourceType: 'signal_strategy',
        resourceId: String(id),
        detailsJson: input,
      });

      res.json({ strategy: updated });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.post(
  '/signal-engine/scan',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (_req, res, next) => {
    try {
      const syncRes = await runJobByKey('market_data_sync', true);
      const scanRes = await runJobByKey('signal_engine_scan', true);
      res.json({ sync: syncRes, scan: scanRes });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.post(
  '/signal-engine/monitor',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (_req, res, next) => {
    try {
      const result = await runJobByKey('signal_monitor', true);
      res.json({ result });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.post(
  '/signal-engine/signals/:id/approve',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const [existing] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, id));
      if (!existing) return res.status(404).json({ error: 'Signal not found' });

      const now = new Date();
      const expiresAt = new Date(now.getTime() + getSignalMaxDurationMs(existing.instrument));
      const [updated] = await db
        .update(tradingSignals)
        .set({
          approvalStatus: 'approved',
          approvedByAdminId: req.admin!.id,
          approvedAt: now,
          status:
            existing.status === 'pending' || existing.status === 'pending_entry'
              ? 'active'
              : existing.status,
          publishedAt: now,
          expiresAt,
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, id))
        .returning();

      await db.insert(signalHistory).values({
        signalId: id,
        changedByAdminId: req.admin!.id,
        previousStatus: existing.status,
        newStatus: updated.status,
        changeNote: 'Signal approved by administrator',
        snapshotJson: { approvalStatus: 'approved' },
      });

      // Queue Telegram notification for configured VIP groups matching minMembershipTier
      const communities = await db
        .select()
        .from(telegramCommunities)
        .where(eq(telegramCommunities.isActive, true));
      for (const comm of communities) {
        if (comm.chatId && comm.minMembershipTier === (updated.minMembershipTier || 'gold')) {
          await enqueueNotification({
            chatId: comm.chatId,
            category: 'signal',
            title: `VIP Signal ${updated.instrument} ${updated.direction}`,
            body: formatSignalTelegramMessage(updated),
            payloadJson: { signalId: updated.id },
          });
        }
      }

      res.json({ signal: updated });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.post(
  '/signal-engine/signals/:id/reject',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const { note } = z.object({ note: z.string().max(300).optional() }).parse(req.body || {});
      const [existing] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, id));
      if (!existing) return res.status(404).json({ error: 'Signal not found' });

      const now = new Date();
      const [updated] = await db
        .update(tradingSignals)
        .set({
          approvalStatus: 'rejected',
          status: 'cancelled',
          closedAt: existing.closedAt ?? now,
          evaluationNotes: note || 'Rejected during manual review',
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, id))
        .returning();

      await db.insert(signalHistory).values({
        signalId: id,
        changedByAdminId: req.admin!.id,
        previousStatus: existing.status,
        newStatus: 'cancelled',
        changeNote: note || 'Rejected by administrator',
        snapshotJson: { approvalStatus: 'rejected' },
      });

      res.json({ signal: updated });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.get('/backtests', requireAdminAuth, async (_req, res, next) => {
  try {
    const runs = await getBacktestHistory();
    res.json({ runs });
  } catch (err) {
    next(err);
  }
});

adminVipRouter.get('/backtests/:id', requireAdminAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const [run] = await db.select().from(backtestRuns).where(eq(backtestRuns.id, id));
    if (!run) return res.status(404).json({ error: 'Backtest run not found' });
    const trades = await db
      .select()
      .from(backtestTrades)
      .where(eq(backtestTrades.backtestRunId, id))
      .orderBy(backtestTrades.tradeIndex);
    res.json({ run, trades });
  } catch (err) {
    next(err);
  }
});

adminVipRouter.post(
  '/backtests/run',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'content_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const input = z
        .object({
          strategyCode: z.string().min(2).max(60),
          symbol: z.string().min(3).max(20).optional(),
          instrument: z.string().min(3).max(20).optional(),
          timeframe: z.enum(['M5', 'M15', 'M30', 'H1', 'H4', 'D1']),
          initialCapital: z.number().min(100).max(1_000_000).optional(),
          initialBalanceUsd: z.number().min(100).max(1_000_000).optional(),
          riskPerTradePct: z.number().min(0.1).max(10).default(1),
          spreadPips: z.number().min(0).max(50).optional(),
          commissionPerLot: z.number().min(0).max(50).optional(),
          commissionPerLotUsd: z.number().min(0).max(50).optional(),
          slippagePips: z.number().min(0).max(20).optional(),
          inSampleRatioPct: z.number().min(40).max(90).optional(),
        })
        .parse(req.body);

      const result = await runAndPersistBacktest({
        strategyCode: input.strategyCode,
        symbol: input.symbol || input.instrument || 'XAU/USD',
        timeframe: input.timeframe,
        initialCapital: input.initialCapital ?? input.initialBalanceUsd ?? 10000,
        riskPerTradePct: input.riskPerTradePct,
        spreadPips: input.spreadPips,
        commissionPerLot: input.commissionPerLot ?? input.commissionPerLotUsd,
        slippagePips: input.slippagePips,
        inSampleRatioPct: input.inSampleRatioPct,
        adminId: req.admin!.id,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
);

// 3. AI Configuration & Usage Logs (never exposes API keys)
adminVipRouter.get('/ai/overview', requireAdminAuth, async (_req, res, next) => {
  try {
    const settings = await db.select().from(appSettings);
    const aiSettings = settings.filter(
      (s) =>
        !s.isSecret &&
        ['ai_provider', 'ai_model', 'ai_daily_limit_per_user', 'enable_ai_analysis'].includes(s.key)
    );
    const records = await db
      .select()
      .from(aiAnalysisRecords)
      .orderBy(desc(aiAnalysisRecords.createdAt))
      .limit(25);
    const usageLogs = await db
      .select()
      .from(aiUsageLogs)
      .orderBy(desc(aiUsageLogs.createdAt))
      .limit(50);

    res.json({
      settings: aiSettings,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      openaiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
      records,
      usageLogs,
    });
  } catch (err) {
    next(err);
  }
});

// 4. Telegram VIP Communities & Access Control
adminVipRouter.get('/communities', requireAdminAuth, async (_req, res, next) => {
  try {
    const communities = await db.select().from(telegramCommunities).orderBy(telegramCommunities.id);
    const accessRecords = await db
      .select()
      .from(communityAccessRecords)
      .orderBy(desc(communityAccessRecords.lastCheckedAt))
      .limit(100);
    res.json({
      communities,
      accessRecords,
      botConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
    });
  } catch (err) {
    next(err);
  }
});

adminVipRouter.patch(
  '/communities/:id',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'support_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const input = z
        .object({
          name: z.string().min(2).max(120).optional(),
          descriptionId: z.string().max(400).optional(),
          descriptionEn: z.string().max(400).optional(),
          chatId: z.string().max(80).nullable().optional(),
          minMembershipTier: z.enum(['bronze', 'silver', 'gold', 'platinum', 'diamond']).optional(),
          isActive: z.boolean().optional(),
        })
        .parse(req.body);

      const updatePayload: Partial<typeof telegramCommunities.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (input.name !== undefined) updatePayload.name = input.name;
      if (input.descriptionId !== undefined) updatePayload.descriptionId = input.descriptionId;
      if (input.descriptionEn !== undefined) updatePayload.descriptionEn = input.descriptionEn;
      if (input.chatId !== undefined) updatePayload.chatId = input.chatId ?? '';
      if (input.minMembershipTier !== undefined) updatePayload.minMembershipTier = input.minMembershipTier;
      if (input.isActive !== undefined) updatePayload.isActive = input.isActive;

      const [updated] = await db
        .update(telegramCommunities)
        .set(updatePayload)
        .where(eq(telegramCommunities.id, id))
        .returning();
      if (!updated) return res.status(404).json({ error: 'Community not found' });

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_update_community',
        resourceType: 'telegram_community',
        resourceId: String(id),
        detailsJson: input,
      });

      res.json({ community: updated });
    } catch (err) {
      next(err);
    }
  }
);

adminVipRouter.post(
  '/communities/sync',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'support_admin']),
  async (_req, res, next) => {
    try {
      const result = await syncAllCommunityAccess();
      res.json({ result });
    } catch (err) {
      next(err);
    }
  }
);

// 5. Reward Redemption Refund
adminVipRouter.post(
  '/reward-redemptions/:id/refund',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      const { reason } = z
        .object({ reason: z.string().min(3).max(300).default('Cancelled & refunded by administrator') })
        .parse(req.body || {});
      const result = await cancelAndRefundRedemption(id, reason, req.admin!.id);

      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_refund_reward_redemption',
        resourceType: 'reward_redemption',
        resourceId: String(id),
        detailsJson: { reason },
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// 6. System Monitoring Console & Manual Job Triggers
adminVipRouter.get('/monitoring', requireAdminAuth, async (_req, res, next) => {
  try {
    const jobs = await db.select().from(synchronizationJobs).orderBy(synchronizationJobs.id);
    const logs = await db
      .select()
      .from(synchronizationLogs)
      .orderBy(desc(synchronizationLogs.startedAt))
      .limit(40);
    const queue = await db
      .select()
      .from(notificationQueue)
      .orderBy(desc(notificationQueue.createdAt))
      .limit(40);
    const [{ value: pendingQueueCount }] = await db
      .select({ value: count() })
      .from(notificationQueue)
      .where(eq(notificationQueue.status, 'pending'));
    const aiErrors = await db
      .select()
      .from(aiUsageLogs)
      .where(eq(aiUsageLogs.status, 'error'))
      .orderBy(desc(aiUsageLogs.createdAt))
      .limit(20);
    const instruments = await db.select().from(marketInstruments);

    res.json({
      jobs,
      logs,
      notificationQueue: queue,
      pendingQueueCount,
      aiErrors,
      instrumentsSummary: {
        total: instruments.length,
        enabled: instruments.filter((i) => i.isEnabled).length,
        providerSupported: instruments.filter((i) => i.providerSupported).length,
      },
      health: {
        telegramBotConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
        marketDataApiConfigured: Boolean(process.env.MARKET_DATA_API_KEY?.trim()),
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        openaiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
      },
    });
  } catch (err) {
    next(err);
  }
});

adminVipRouter.post(
  '/jobs/:jobKey/run',
  requireAdminAuth,
  requireAdminRole(['super_admin', 'finance_admin', 'content_admin']),
  async (req: AdminRequest, res, next) => {
    try {
      const jobKey = String(req.params.jobKey);
      const result = await runJobByKey(jobKey, true);
      await db.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(req.admin!.id),
        action: 'admin_run_background_job',
        resourceType: 'synchronization_job',
        resourceId: jobKey,
        detailsJson: result as Record<string, unknown>,
      });
      res.json({ jobKey, result });
    } catch (err) {
      next(err);
    }
  }
);
