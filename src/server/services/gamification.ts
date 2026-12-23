import crypto from 'node:crypto';
import { and, asc, desc, eq, gt, gte, like, ne, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  achievements,
  appSettings,
  articles,
  auditLogs,
  bookmarks,
  cashbackTransactions,
  dailyCheckins,
  educationalQuizzes,
  membershipHistory,
  memberships,
  missions,
  notifications,
  referrals,
  rewardPointTransactions,
  rewardRedemptions,
  rewardStoreItems,
  tradingAccounts,
  tradingJournalEntries,
  userAchievements,
  userMissionProgress,
  userQuizAttempts,
  userRiskSettings,
  users,
  vipUpgradeOrders,
  wallets,
} from '../../db/schema.ts';
import { resolveMembershipPricingSpec } from '../../lib/vipPricing.ts';
import { formatDec, parseDec } from '../utils/decimal.ts';
import { isUserVipSuperAdmin } from '../utils/superAdmin.ts';
import { creditWalletAvailableTx, DbOrTx, ensureWalletTx, LedgerError } from './ledger.ts';

export const VIP_SUPER_ADMIN_ALL_FEATURES: Record<string, boolean> = {
  selectedSignals: true,
  premiumSignals: true,
  vipSignals: true,
  marketScanner: true,
  aiAnalysis: true,
  smartJournal: true,
  riskMonitor: true,
  riskGuardian: true,
  vipCommunity: true,
  exclusiveIndicators: true,
  prioritySupport: true,
};

export const DAILY_CHECKIN_SCHEDULE = [15, 20, 25, 35, 50, 75, 200] as const;

// Keep in sync with TIER_RANK_MAP in src/lib/featureGates.ts: both must
// rank bronze=1 .. diamond=5 and unknown=0, or tier gates disagree.
export const TIER_RANK_ORDER: Record<string, number> = {
  bronze: 1,
  silver: 2,
  gold: 3,
  platinum: 4,
  diamond: 5,
};

export function getTierRank(tier: string | null | undefined): number {
  if (!tier) return 0;
  return TIER_RANK_ORDER[tier.toLowerCase()] ?? 0;
}

export async function assertIbVerifiedTx(tx: DbOrTx, userId: number) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new LedgerError('User not found', 404);
  const verifiedAccts = await tx
    .select()
    .from(tradingAccounts)
    .where(
      and(
        eq(tradingAccounts.userId, userId),
        eq(tradingAccounts.status, 'verified'),
        eq(tradingAccounts.partnerNetworkVerified, true)
      )
    );
  if (user.ibStatus !== 'verified' || verifiedAccts.length === 0) {
    throw new LedgerError(
      'Verifikasi akun trading Exness di bawah IB Juragan FX diperlukan untuk mengakses fitur ini.',
      403
    );
  }
  return user;
}

export async function assertVipOrIbAccessTx(tx: DbOrTx, userId: number) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new LedgerError('User not found', 404);
  const eff = await getUserEffectiveTier(tx, userId);
  if (eff.isVipSuperAdmin || eff.rank >= 1) {
    return user;
  }
  throw new LedgerError(
    eff.membershipStatus === 'expired'
      ? 'Membership VIP Anda telah kedaluwarsa. Hubungkan akun broker IB Juragan FX dan capai volume lot yang disyaratkan.'
      : 'Membership Juragan FX belum aktif. Daftar lewat link IB dan hubungkan akun broker untuk mengakses fitur ini.',
    403
  );
}

export function getWibTimeContext(now = new Date(), tzOffsetHours = 7) {
  const localMs = now.getTime() + tzOffsetHours * 3600 * 1000;
  const local = new Date(localMs);
  const year = local.getUTCFullYear();
  const month = String(local.getUTCMonth() + 1).padStart(2, '0');
  const day = String(local.getUTCDate()).padStart(2, '0');
  const todayStr = `${year}-${month}-${day}`;

  const yesterday = new Date(localMs - 24 * 3600 * 1000);
  const yYear = yesterday.getUTCFullYear();
  const yMonth = String(yesterday.getUTCMonth() + 1).padStart(2, '0');
  const yDay = String(yesterday.getUTCDate()).padStart(2, '0');
  const yesterdayStr = `${yYear}-${yMonth}-${yDay}`;

  const tmp = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((tmp.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  const weekKey = `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  const monthKey = `${year}-${month}`;

  const localDay = local.getUTCDay() || 7;
  const mondayLocalUtcMs =
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - (localDay - 1)) -
    tzOffsetHours * 3600 * 1000;
  const monthStartUtcMs =
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - tzOffsetHours * 3600 * 1000;

  return {
    todayStr,
    yesterdayStr,
    weekKey,
    monthKey,
    dayOfMonth: local.getUTCDate(),
    daysInMonth: new Date(Date.UTC(year, local.getUTCMonth() + 1, 0)).getUTCDate(),
    weekStart: new Date(mondayLocalUtcMs),
    monthStart: new Date(monthStartUtcMs),
  };
}

export async function getUserTradingMetrics(tx: DbOrTx, userId: number) {
  await ensureWalletTx(tx, userId);
  const [wallet] = await tx.select().from(wallets).where(eq(wallets.userId, userId));
  const cbRows = await tx
    .select()
    .from(cashbackTransactions)
    .where(and(eq(cashbackTransactions.userId, userId), eq(cashbackTransactions.status, 'available')));

  let totalLotsUnits = 0n;
  for (const row of cbRows) {
    totalLotsUnits += parseDec(row.volumeLots);
  }
  const verifiedLotsNum = Number(formatDec(totalLotsUnits));
  const lifetimeCashbackNum = Number(wallet?.lifetimeCashback || '0');

  const accts = await tx.select().from(tradingAccounts).where(eq(tradingAccounts.userId, userId));
  const verifiedAccountsCount = accts.filter(
    (a) => a.status === 'verified' && a.partnerNetworkVerified
  ).length;

  const [userRow] = await tx.select().from(users).where(eq(users.id, userId));
  const tenureDays = userRow
    ? Math.max(0, Math.floor((Date.now() - new Date(userRow.createdAt).getTime()) / 86400000))
    : 0;

  return {
    verifiedLotsStr: verifiedLotsNum.toFixed(2),
    verifiedLotsNum,
    lifetimeCashbackStr: lifetimeCashbackNum.toFixed(2),
    lifetimeCashbackNum,
    verifiedAccountsCount,
    tenureDays,
  };
}

export async function syncUserVipTier(tx: DbOrTx, userId: number) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new LedgerError('User not found', 404);

  const activeTiers = await tx
    .select()
    .from(memberships)
    .where(eq(memberships.isActive, true))
    .orderBy(asc(memberships.rank));

  if (activeTiers.length === 0) return null;

  const metrics = await getUserTradingMetrics(tx, userId);
  const now = new Date();
  const isIbVerified = user.ibStatus === 'verified' && metrics.verifiedAccountsCount >= 1;
  const brokerConnected = metrics.verifiedAccountsCount >= 1;
  const isVipSuperAdmin = await isUserVipSuperAdmin(tx, user);

  if (isVipSuperAdmin) {
    const diamondTier = activeTiers.find((t) => t.tier === 'diamond') || activeTiers[activeTiers.length - 1];
    await evaluateUserAchievementsTx(tx, userId, diamondTier.tier);
    return {
      tier: diamondTier,
      upgraded: false,
      metrics,
      activeTiers,
      ibVerified: isIbVerified,
      brokerConnected,
      hasActiveMembership: true,
      membershipStatus: 'active' as const,
      isVipSuperAdmin: true,
    };
  }

  // Evaluate admin manual VIP grant (no paid purchase path) independently of IB connection
  const hasPaidManualEntry = Boolean(user.vipOverrideManual && user.membershipId);
  const paidManualActive = Boolean(
    hasPaidManualEntry && (!user.membershipExpiresAt || user.membershipExpiresAt > now)
  );
  const paidManualExpired = Boolean(
    hasPaidManualEntry && user.membershipExpiresAt && user.membershipExpiresAt <= now
  );

  if (!isIbVerified) {
    if (paidManualActive) {
      let paidTier = activeTiers.find((t) => t.id === user.membershipId) || activeTiers[0];
      const activeTempVouchers = await tx
        .select()
        .from(rewardRedemptions)
        .where(
          and(
            eq(rewardRedemptions.userId, userId),
            eq(rewardRedemptions.rewardType, 'temporary_vip'),
            eq(rewardRedemptions.status, 'active'),
            gt(rewardRedemptions.expiresAt, now)
          )
        );
      for (const v of activeTempVouchers) {
        const rawRank = Number(v.valueNumeric);
        if (!Number.isFinite(rawRank) || rawRank <= 0) continue;
        const targetRank = Math.round(rawRank);
        const voucherTier = activeTiers.find((t) => t.rank === targetRank);
        if (voucherTier && voucherTier.rank > paidTier.rank) {
          paidTier = voucherTier;
        }
      }
      await evaluateUserAchievementsTx(tx, userId, paidTier.tier);
      return {
        tier: paidTier,
        upgraded: false,
        metrics,
        activeTiers,
        ibVerified: false,
        brokerConnected,
        hasActiveMembership: true,
        membershipStatus: 'active' as const,
        isVipSuperAdmin: false,
      };
    }

    if (paidManualExpired) {
      const prevTier = activeTiers.find((t) => t.id === user.membershipId);
      await tx
        .update(users)
        .set({
          membershipId: null,
          vipOverrideManual: false,
          updatedAt: now,
        })
        .where(eq(users.id, userId));
      if (prevTier) {
        await tx.insert(membershipHistory).values({
          userId,
          previousMembershipId: prevTier.id,
          newMembershipId: prevTier.id,
          previousTier: prevTier.tier,
          newTier: 'expired',
          reason: `Masa aktif membership ${prevTier.name} telah kedaluwarsa.`,
          source: 'manual_expired',
          expiresAt: user.membershipExpiresAt,
        });
      }
      return {
        tier: null,
        upgraded: false,
        metrics,
        activeTiers,
        ibVerified: false,
        brokerConnected,
        hasActiveMembership: false,
        membershipStatus: 'expired' as const,
        isVipSuperAdmin: false,
      };
    }

    if (user.membershipId || user.vipOverrideManual) {
      await tx
        .update(users)
        .set({
          membershipId: null,
          membershipActivatedAt: null,
          membershipExpiresAt: null,
          membershipBillingPeriod: null,
          vipOverrideManual: false,
          updatedAt: now,
        })
        .where(eq(users.id, userId));
    }

    const isPreviouslyExpired = Boolean(user.membershipExpiresAt && user.membershipExpiresAt <= now);
    return {
      tier: null,
      upgraded: false,
      metrics,
      activeTiers,
      ibVerified: false,
      brokerConnected,
      hasActiveMembership: false,
      membershipStatus: isPreviouslyExpired ? ('expired' as const) : ('inactive' as const),
      isVipSuperAdmin: false,
    };
  }

  // Evaluate highest qualified tier strictly from verified broker volume lots (Bronze unlocked on IB verification)
  let qualifiedTier = activeTiers[0];
  for (const tier of activeTiers) {
    if (tier.rank === 1) {
      qualifiedTier = tier;
      continue;
    }

    const rules = (tier.eligibilityRulesJson || {}) as {
      requireVerifiedAccount?: boolean;
      minVerifiedAccounts?: number;
      minTenureDays?: number;
      minVolumeLots?: number;
      minLifetimeCashbackUsd?: number;
      autoUpgrade?: boolean;
      manualOnly?: boolean;
    };

    if (rules.manualOnly || rules.autoUpgrade === false) continue;

    const minLots = Number(tier.minVolumeLots ?? rules.minVolumeLots ?? 0);
    const minCb = Number(tier.minLifetimeCashbackUsd ?? rules.minLifetimeCashbackUsd ?? 0);
    const minAccts = Math.max(1, Number(tier.minVerifiedAccounts ?? rules.minVerifiedAccounts ?? 1));

    if (metrics.verifiedAccountsCount < minAccts) continue;

    // Upgrade strictly based on real broker-verified volume lots (never account-count shortcut or dummy volume)
    // Both requirements apply when both are set: volume alone must not
    // qualify a tier that also demands lifetime cashback, and vice versa.
    const hasRequirement = minLots > 0 || minCb > 0;
    const meetsLots =
      hasRequirement &&
      (minLots <= 0 || metrics.verifiedLotsNum >= minLots) &&
      (minCb <= 0 || metrics.lifetimeCashbackNum >= minCb);

    const minTenure = Number(rules.minTenureDays ?? 0);
    const meetsTenure = minTenure <= 0 || metrics.tenureDays >= minTenure;

    if (meetsLots && meetsTenure) {
      qualifiedTier = tier;
    }
  }

  // Check temporary VIP voucher boost from Reward Store
  const activeTempVouchers = await tx
    .select()
    .from(rewardRedemptions)
    .where(
      and(
        eq(rewardRedemptions.userId, userId),
        eq(rewardRedemptions.rewardType, 'temporary_vip'),
        eq(rewardRedemptions.status, 'active'),
        gt(rewardRedemptions.expiresAt, now)
      )
    );
  for (const v of activeTempVouchers) {
    const rawRank = Number(v.valueNumeric);
    if (!Number.isFinite(rawRank) || rawRank <= 0) continue;
    const targetRank = Math.round(rawRank);
    const voucherTier = activeTiers.find((t) => t.rank === targetRank);
    if (voucherTier && voucherTier.rank > qualifiedTier.rank) {
      qualifiedTier = voucherTier;
    }
  }

  // Check admin manual override or unexpired assignment.
  // Preserve admin-granted tier when it is >= lot-qualified tier; if verified lots surpass it, auto-upgrade via lot rules.
  let manualOverrideExpiredOrSuperseded = false;
  if (user.vipOverrideManual && user.membershipId) {
    if (!user.membershipExpiresAt || user.membershipExpiresAt > now) {
      const manualTier = activeTiers.find((t) => t.id === user.membershipId) || activeTiers[0];
      if (manualTier.rank >= qualifiedTier.rank) {
        return {
          tier: manualTier,
          upgraded: false,
          metrics,
          activeTiers,
          ibVerified: true,
          brokerConnected,
          hasActiveMembership: true,
          membershipStatus: 'active' as const,
          isVipSuperAdmin: false,
        };
      }
      manualOverrideExpiredOrSuperseded = true;
    } else {
      manualOverrideExpiredOrSuperseded = true;
      await tx
        .update(users)
        .set({
          vipOverrideManual: false,
          membershipExpiresAt: null,
          membershipBillingPeriod: null,
          updatedAt: now,
        })
        .where(eq(users.id, userId));
    }
  }

  const prevTier = activeTiers.find((t) => t.id === user.membershipId);
  let upgraded = false;

  if (user.membershipId !== qualifiedTier.id) {
    const expiresAt =
      qualifiedTier.durationDays > 0
        ? new Date(now.getTime() + qualifiedTier.durationDays * 86400000)
        : null;

    await tx
      .update(users)
      .set({
        membershipId: qualifiedTier.id,
        vipOverrideManual: manualOverrideExpiredOrSuperseded ? false : user.vipOverrideManual,
        membershipActivatedAt: now,
        membershipExpiresAt: expiresAt,
        membershipBillingPeriod: null,
        updatedAt: now,
      })
      .where(eq(users.id, userId));

    await tx.insert(membershipHistory).values({
      userId,
      previousMembershipId: prevTier?.id ?? null,
      newMembershipId: qualifiedTier.id,
      previousTier: prevTier?.tier ?? null,
      newTier: qualifiedTier.tier,
      reason:
        !prevTier || qualifiedTier.rank > prevTier.rank
          ? `Eligible rules satisfied for ${qualifiedTier.name}`
          : `Re-evaluated membership tier to ${qualifiedTier.name}`,
      source: 'auto_rule',
      expiresAt,
    });

    if (!prevTier || qualifiedTier.rank > prevTier.rank) {
      upgraded = true;
      await tx.insert(notifications).values({
        userId,
        title: `Selamat! Keanggotaan ${qualifiedTier.name} Aktif`,
        body: `Anda resmi mencapai tier ${qualifiedTier.name} (+${Number(qualifiedTier.cashbackBonusPct).toFixed(1)}% ekstra rebate cashback & fitur VIP terbuka).`,
        category: 'announcement',
      });
    }
  } else if (!user.membershipActivatedAt) {
    await tx
      .update(users)
      .set({ membershipActivatedAt: user.createdAt || now })
      .where(eq(users.id, userId));
  }

  await evaluateUserAchievementsTx(tx, userId, qualifiedTier.tier);

  return {
    tier: qualifiedTier,
    upgraded,
    metrics,
    activeTiers,
    ibVerified: true,
    brokerConnected,
    hasActiveMembership: true,
    membershipStatus: 'active' as const,
    isVipSuperAdmin: false,
  };
}

export async function getUserVipSummary(tx: DbOrTx, userId: number) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new LedgerError('User not found', 404);

  const syncRes = await syncUserVipTier(tx, userId);
  const activeTiers =
    syncRes?.activeTiers ||
    (await tx.select().from(memberships).where(eq(memberships.isActive, true)).orderBy(asc(memberships.rank)));
  const ibVerified = Boolean(syncRes?.ibVerified);
  const isVipSuperAdmin = Boolean(syncRes?.isVipSuperAdmin);
  const currentTier = isVipSuperAdmin
    ? syncRes?.tier || activeTiers[activeTiers.length - 1]
    : syncRes?.tier || null;
  const hasVipAccess = Boolean(currentTier) || isVipSuperAdmin;
  const metrics = syncRes?.metrics || (await getUserTradingMetrics(tx, userId));
  const brokerConnected = metrics.verifiedAccountsCount > 0;
  const membershipStatus: 'active' | 'inactive' | 'expired' = isVipSuperAdmin || hasVipAccess
    ? 'active'
    : (syncRes?.membershipStatus ?? 'inactive');

  const nextTier = hasVipAccess
    ? activeTiers.find((t) => t.rank > (currentTier?.rank || 0)) || null
    : activeTiers[0] || null;

  let lotsProgressPct = hasVipAccess ? 100 : 0;
  let lotsRemainingToNext = '0.00';
  let cashbackProgressPct = hasVipAccess ? 100 : 0;
  let cashbackRemainingToNext = '0.00';
  let overallProgressPct = hasVipAccess ? 100 : 0;

  if (nextTier && !isVipSuperAdmin) {
    const targetLots = Number(nextTier.minVolumeLots || 0);
    const targetCb = Number(nextTier.minLifetimeCashbackUsd || 0);

    lotsProgressPct =
      targetLots <= 0
        ? ibVerified
          ? 100
          : 0
        : Math.min(100, Math.round((metrics.verifiedLotsNum / targetLots) * 100));
    lotsRemainingToNext = Math.max(0, targetLots - metrics.verifiedLotsNum).toFixed(2);

    cashbackProgressPct =
      targetCb <= 0
        ? ibVerified
          ? 100
          : 0
        : Math.min(100, Math.round((metrics.lifetimeCashbackNum / targetCb) * 100));
    cashbackRemainingToNext = Math.max(0, targetCb - metrics.lifetimeCashbackNum).toFixed(2);

    overallProgressPct = ibVerified ? lotsProgressPct : 0;
  }

  const history = await tx
    .select()
    .from(membershipHistory)
    .where(eq(membershipHistory.userId, userId))
    .orderBy(desc(membershipHistory.createdAt))
    .limit(10);

  const [freshUser] = await tx.select().from(users).where(eq(users.id, userId));
  const [latestOrder] = await tx
    .select()
    .from(vipUpgradeOrders)
    .where(eq(vipUpgradeOrders.userId, userId))
    .orderBy(desc(vipUpgradeOrders.createdAt))
    .limit(1);

  const resolvedFeatures = isVipSuperAdmin
    ? { ...VIP_SUPER_ADMIN_ALL_FEATURES }
    : ((currentTier?.featuresJson || {}) as Record<string, boolean>);

  const enrichedAllTiers = activeTiers.map((t) => {
    const spec = resolveMembershipPricingSpec(t);
    return {
      ...t,
      monthlyPriceIdr: spec.monthlyPriceIdr,
      yearlyPriceIdr: spec.yearlyPriceIdr,
      monthlyDurationDays: spec.monthlyDurationDays,
      yearlyDurationDays: spec.yearlyDurationDays,
      availableBillingPeriods: spec.availableBillingPeriods,
      annualSavingsIdr: spec.annualSavingsIdr,
      equivalentFreeMonths: spec.equivalentFreeMonths,
    };
  });

  const startDate = freshUser?.membershipActivatedAt
    ? freshUser.membershipActivatedAt.toISOString()
    : null;
  const expirationDate = freshUser?.membershipExpiresAt
    ? freshUser.membershipExpiresAt.toISOString()
    : null;

  const isPaidMembership = Boolean(
    (freshUser?.vipOverrideManual ?? user.vipOverrideManual) &&
      (freshUser?.membershipExpiresAt !== null || latestOrder?.status === 'paid_verified')
  );



  const billingPeriod: 'monthly' | 'yearly' | 'volume_lots' | 'admin_grant' | null =
    isVipSuperAdmin
      ? 'admin_grant'
      : freshUser?.membershipBillingPeriod === 'monthly' || freshUser?.membershipBillingPeriod === 'yearly'
      ? freshUser.membershipBillingPeriod
      : isPaidMembership
      ? ((latestOrder?.status === 'paid_verified' &&
        (latestOrder.billingPeriod === 'monthly' || latestOrder.billingPeriod === 'yearly')
          ? latestOrder.billingPeriod
          : 'monthly') as 'monthly' | 'yearly')
      : ibVerified && hasVipAccess
      ? 'volume_lots'
      : null;

  const renewalStatus: 'manual' | 'auto_volume' | 'none' =
    isPaidMembership || membershipStatus === 'expired'
      ? 'manual'
      : ibVerified && hasVipAccess
      ? 'auto_volume'
      : 'none';

  const now = new Date();
  const paymentStatus: string =
    latestOrder && latestOrder.status === 'pending_payment' && latestOrder.expiresAt > now
      ? 'pending_payment'
      : latestOrder && latestOrder.status === 'awaiting_verification'
      ? 'awaiting_verification'
      : isPaidMembership && membershipStatus === 'active'
      ? 'paid_verified'
      : membershipStatus === 'expired'
      ? 'expired'
      : ibVerified && hasVipAccess
      ? 'volume_unlocked'
      : latestOrder?.status || 'unpaid';

  // Kejar Lot evaluation target: next tier with minVolumeLots > verifiedLotsNum
  const nextLotTier =
    enrichedAllTiers.find((t) => Number(t.minVolumeLots || 0) > metrics.verifiedLotsNum) ||
    enrichedAllTiers[enrichedAllTiers.length - 1] ||
    null;
  const kejarTargetLots = nextLotTier ? Number(nextLotTier.minVolumeLots || 0) : 0;
  const kejarRemainingLots = Math.max(0, kejarTargetLots - metrics.verifiedLotsNum);
  const kejarProgressPct =
    kejarTargetLots <= 0
      ? ibVerified
        ? 100
        : 0
      : Math.min(100, Math.round((metrics.verifiedLotsNum / kejarTargetLots) * 100));

  return {
    ibVerified,
    brokerConnected,
    hasActiveMembership: hasVipAccess,
    membershipStatus,
    isVipSuperAdmin,
    vipAccess: hasVipAccess,
    ibStatus: freshUser?.ibStatus || user.ibStatus,
    ibStatusReason: freshUser?.ibStatusReason || user.ibStatusReason || null,
    currentTier: currentTier
      ? enrichedAllTiers.find((t) => t.id === currentTier.id) || currentTier
      : null,
    effectiveTier: currentTier
      ? enrichedAllTiers.find((t) => t.id === currentTier.id) || currentTier
      : null,
    nextTier: nextTier ? enrichedAllTiers.find((t) => t.id === nextTier.id) || nextTier : null,
    allTiers: enrichedAllTiers,
    vipOverrideManual: isVipSuperAdmin ? true : (freshUser?.vipOverrideManual ?? user.vipOverrideManual),
    membershipActivatedAt: startDate,
    membershipExpiresAt: expirationDate,
    startDate,
    expirationDate,
    billingPeriod,
    renewalStatus,
    autoRenewalSupported: false,
    paymentStatus,
    aiDailyQuota: isVipSuperAdmin
      ? Math.max(999, currentTier?.aiDailyQuota ?? 999)
      : (currentTier?.aiDailyQuota ?? 0),
    features: resolvedFeatures,
    verifiedAccountsCount: metrics.verifiedAccountsCount,
    tenureDays: metrics.tenureDays,
    verifiedLots: metrics.verifiedLotsStr,
    lifetimeCashbackUsd: metrics.lifetimeCashbackStr,
    lotsProgressPct,
    lotsRemainingToNext,
    cashbackProgressPct,
    cashbackRemainingToNext,
    overallProgressPct,
    kejarLot: {
      verifiedLots: metrics.verifiedLotsNum,
      verifiedLotsStr: metrics.verifiedLotsStr,
      requiredLots: kejarTargetLots,
      remainingLots: Number(kejarRemainingLots.toFixed(2)),
      targetTier: nextLotTier?.tier ?? null,
      targetTierName: nextLotTier?.name ?? null,
      progressPct: kejarProgressPct,
      eligibilityPeriodDays: null,
      eligibilityLabelId: 'Evaluasi real-time akun IB terverifikasi',
      eligibilityLabelEn: 'Real-time verified IB account evaluation',
      qualifiedWithoutPurchase: ibVerified && kejarRemainingLots <= 0,
      rebateEligibleViaPaidVip: false,
    },
    history,
  };
}

export async function getActiveCashbackBoosterPct(tx: DbOrTx, userId: number): Promise<string> {
  const now = new Date();
  const activeBoosters = await tx
    .select()
    .from(rewardRedemptions)
    .where(
      and(
        eq(rewardRedemptions.userId, userId),
        eq(rewardRedemptions.rewardType, 'cashback_booster'),
        eq(rewardRedemptions.status, 'active'),
        gt(rewardRedemptions.expiresAt, now)
      )
    );

  let totalPct = 0;
  for (const b of activeBoosters) {
    totalPct += Number(b.valueNumeric || 0);
  }
  return totalPct.toFixed(4);
}

export async function hasActiveVipSignalAccess(tx: DbOrTx, userId: number): Promise<boolean> {
  const eff = await getUserEffectiveTier(tx, userId);
  if (eff.isVipSuperAdmin) return true;
  if (eff.rank === 0) return false;
  if (eff.membership?.vipSignalsAccess || eff.features.premiumSignals) return true;
  return false;
}

export async function getUserEffectiveTier(tx: DbOrTx, userId: number) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) {
    return {
      ibVerified: false,
      brokerConnected: false,
      hasActiveMembership: false,
      membershipStatus: 'inactive' as 'active' | 'inactive' | 'expired',
      isVipSuperAdmin: false,
      ibStatus: 'unverified',
      tier: 'unverified',
      rank: 0,
      membership: null,
      aiDailyQuota: 0,
      features: {} as Record<string, boolean>,
    };
  }

  const verifiedAccts = await tx
    .select()
    .from(tradingAccounts)
    .where(
      and(
        eq(tradingAccounts.userId, userId),
        eq(tradingAccounts.status, 'verified'),
        eq(tradingAccounts.partnerNetworkVerified, true)
      )
    );

  const brokerConnected = verifiedAccts.length > 0;
  const realIbVerified = user.ibStatus === 'verified' && brokerConnected;
  const isVipSuperAdmin = await isUserVipSuperAdmin(tx, user);

  if (isVipSuperAdmin) {
    const allTiers = await tx.select().from(memberships).where(eq(memberships.isActive, true)).orderBy(asc(memberships.rank));
    const diamondTier = allTiers.find((t) => t.tier === 'diamond') || allTiers[allTiers.length - 1] || null;
    return {
      ibVerified: realIbVerified,
      brokerConnected,
      hasActiveMembership: true,
      membershipStatus: 'active' as const,
      isVipSuperAdmin: true,
      ibStatus: user.ibStatus || 'unverified',
      tier: diamondTier?.tier || 'diamond',
      rank: Math.max(5, diamondTier?.rank ?? 5),
      membership: diamondTier,
      aiDailyQuota: Math.max(999, diamondTier?.aiDailyQuota ?? 999),
      features: { ...VIP_SUPER_ADMIN_ALL_FEATURES },
    };
  }

  const now = new Date();
  const hasUnexpiredPaidMembership = Boolean(
    user.vipOverrideManual &&
      user.membershipId &&
      (!user.membershipExpiresAt || user.membershipExpiresAt > now)
  );

  if (!realIbVerified && !hasUnexpiredPaidMembership) {
    const membershipStatus =
      user.membershipExpiresAt && user.membershipExpiresAt <= now ? ('expired' as const) : ('inactive' as const);
    return {
      ibVerified: false,
      brokerConnected,
      hasActiveMembership: false,
      membershipStatus,
      isVipSuperAdmin: false,
      ibStatus: user.ibStatus || 'unverified',
      tier: 'unverified',
      rank: 0,
      membership: null,
      aiDailyQuota: 0,
      features: {} as Record<string, boolean>,
    };
  }

  const allTiers = await tx.select().from(memberships).where(eq(memberships.isActive, true)).orderBy(asc(memberships.rank));
  const membershipUnexpired = !user.membershipExpiresAt || user.membershipExpiresAt > now;
  let matched =
    (user.membershipId && membershipUnexpired ? allTiers.find((t) => t.id === user.membershipId) : undefined) ||
    (realIbVerified ? allTiers[0] : undefined);

  if (!matched) {
    const membershipStatus =
      user.membershipExpiresAt && user.membershipExpiresAt <= now ? ('expired' as const) : ('inactive' as const);
    return {
      ibVerified: realIbVerified,
      brokerConnected,
      hasActiveMembership: false,
      membershipStatus,
      isVipSuperAdmin: false,
      ibStatus: user.ibStatus || 'unverified',
      tier: 'unverified',
      rank: 0,
      membership: null,
      aiDailyQuota: 0,
      features: {} as Record<string, boolean>,
    };
  }

  const activeTempVouchers = await tx
    .select()
    .from(rewardRedemptions)
    .where(
      and(
        eq(rewardRedemptions.userId, userId),
        eq(rewardRedemptions.rewardType, 'temporary_vip'),
        eq(rewardRedemptions.status, 'active'),
        gt(rewardRedemptions.expiresAt, now)
      )
    );
  for (const v of activeTempVouchers) {
    const rawRank = Number(v.valueNumeric);
    if (!Number.isFinite(rawRank) || rawRank <= 0) continue;
    const tRank = Math.round(rawRank);
    const found = allTiers.find((t) => t.rank === tRank);
    if (found && (!matched || found.rank > matched.rank)) {
      matched = found;
    }
  }

  const features = { ...((matched?.featuresJson || {}) as Record<string, boolean>) };
  if (matched?.vipSignalsAccess) {
    features.premiumSignals = true;
  } else {
    const activeVipVouchers = await tx
      .select()
      .from(rewardRedemptions)
      .where(
        and(
          eq(rewardRedemptions.userId, userId),
          eq(rewardRedemptions.rewardType, 'vip_signal_voucher'),
          eq(rewardRedemptions.status, 'active'),
          gt(rewardRedemptions.expiresAt, now)
        )
      );
    if (activeVipVouchers.length > 0) {
      features.premiumSignals = true;
    }
  }

  const journalVouchers = await tx
    .select()
    .from(rewardRedemptions)
    .where(
      and(
        eq(rewardRedemptions.userId, userId),
        eq(rewardRedemptions.rewardType, 'journal_upgrade'),
        eq(rewardRedemptions.status, 'active'),
        gt(rewardRedemptions.expiresAt, now)
      )
    );
  if (journalVouchers.length > 0) {
    features.smartJournal = true;
  }

  return {
    ibVerified: realIbVerified,
    brokerConnected,
    hasActiveMembership: true,
    membershipStatus: 'active' as const,
    isVipSuperAdmin: false,
    ibStatus: user.ibStatus || 'unverified',
    tier: matched?.tier || 'bronze',
    rank: matched?.rank || 1,
    membership: matched || null,
    aiDailyQuota: Math.max(1, matched?.aiDailyQuota ?? 5),
    features,
  };
}

export async function awardRewardPointsTx(
  tx: DbOrTx,
  params: {
    userId: number;
    points: number;
    category:
      | 'daily_checkin'
      | 'mission_claim'
      | 'vip_bonus'
      | 'admin_adjustment'
      | 'quiz_pass'
      | 'article_read'
      | 'achievement'
      | 'birthday_bonus'
      | 'anniversary_bonus'
      | 'refund';
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    description: string;
  }
) {
  if (!Number.isInteger(params.points) || params.points <= 0) {
    throw new LedgerError('Points must be a positive integer', 400);
  }

  const dup = await tx
    .select()
    .from(rewardPointTransactions)
    .where(eq(rewardPointTransactions.idempotencyKey, params.idempotencyKey));
  if (dup.length > 0) {
    const [user] = await tx.select().from(users).where(eq(users.id, params.userId));
    return { user, entry: dup[0], duplicate: true };
  }

  const [lockedUser] = await tx
    .select()
    .from(users)
    .where(eq(users.id, params.userId))
    .for('update');
  if (!lockedUser) throw new LedgerError('User not found', 404);

  const before = lockedUser.rewardPointsBalance;
  const after = before + params.points;

  const [updatedUser] = await tx
    .update(users)
    .set({
      rewardPointsBalance: after,
      rewardPointsLifetime:
        params.category === 'refund'
          ? lockedUser.rewardPointsLifetime
          : lockedUser.rewardPointsLifetime + params.points,
      updatedAt: new Date(),
    })
    .where(eq(users.id, lockedUser.id))
    .returning();

  const [entry] = await tx
    .insert(rewardPointTransactions)
    .values({
      userId: lockedUser.id,
      direction: 'credit',
      points: params.points,
      balanceBefore: before,
      balanceAfter: after,
      category: params.category,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      idempotencyKey: params.idempotencyKey,
      description: params.description,
    })
    .returning();

  return { user: updatedUser, entry, duplicate: false };
}

export async function spendRewardPointsTx(
  tx: DbOrTx,
  params: {
    userId: number;
    points: number;
    category: 'store_redeem' | 'admin_adjustment';
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    description: string;
  }
) {
  if (!Number.isInteger(params.points) || params.points <= 0) {
    throw new LedgerError('Points must be a positive integer', 400);
  }

  const dup = await tx
    .select()
    .from(rewardPointTransactions)
    .where(eq(rewardPointTransactions.idempotencyKey, params.idempotencyKey));
  if (dup.length > 0) {
    const [user] = await tx.select().from(users).where(eq(users.id, params.userId));
    return { user, entry: dup[0], duplicate: true };
  }

  const [lockedUser] = await tx
    .select()
    .from(users)
    .where(eq(users.id, params.userId))
    .for('update');
  if (!lockedUser) throw new LedgerError('User not found', 404);

  const before = lockedUser.rewardPointsBalance;
  if (before < params.points) {
    throw new LedgerError('Poin reward tidak mencukupi untuk penukaran ini', 409);
  }
  const after = before - params.points;

  const [updatedUser] = await tx
    .update(users)
    .set({
      rewardPointsBalance: after,
      updatedAt: new Date(),
    })
    .where(eq(users.id, lockedUser.id))
    .returning();

  const [entry] = await tx
    .insert(rewardPointTransactions)
    .values({
      userId: lockedUser.id,
      direction: 'debit',
      points: params.points,
      balanceBefore: before,
      balanceAfter: after,
      category: params.category,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      idempotencyKey: params.idempotencyKey,
      description: params.description,
    })
    .returning();

  return { user: updatedUser, entry, duplicate: false };
}

export async function evaluateUserAchievementsTx(tx: DbOrTx, userId: number, currentTier?: string) {
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  if (!u) return [];
  const isVipSuperAdmin = await isUserVipSuperAdmin(tx, u);
  const metrics = await getUserTradingMetrics(tx, userId);
  const hasPaidMembership = Boolean(
    u.vipOverrideManual && u.membershipId && (!u.membershipExpiresAt || u.membershipExpiresAt > new Date())
  );
  if (!isVipSuperAdmin && !hasPaidMembership && (u.ibStatus !== 'verified' || metrics.verifiedAccountsCount === 0)) {
    return [];
  }

  const activeAch = await tx
    .select()
    .from(achievements)
    .where(eq(achievements.isActive, true))
    .orderBy(asc(achievements.sortOrder));

  const existing = await tx
    .select()
    .from(userAchievements)
    .where(eq(userAchievements.userId, userId));
  const unlockedIds = new Set(existing.map((e) => e.achievementId));

  const passedQuizzes = await tx
    .select()
    .from(userQuizAttempts)
    .where(and(eq(userQuizAttempts.userId, userId), eq(userQuizAttempts.passed, true)));
  const journalRows = await tx
    .select()
    .from(tradingJournalEntries)
    .where(eq(tradingJournalEntries.userId, userId));
  const checkins = await tx
    .select()
    .from(dailyCheckins)
    .where(eq(dailyCheckins.userId, userId))
    .orderBy(desc(dailyCheckins.streakDay))
    .limit(5);
  const refs = await tx.select().from(referrals).where(eq(referrals.referrerUserId, userId));
  const [riskCfg] = await tx.select().from(userRiskSettings).where(eq(userRiskSettings.userId, userId));

  let tierSlug = currentTier;
  if (!tierSlug) {
    const eff = await getUserEffectiveTier(tx, userId);
    tierSlug = eff.tier;
  }
  const userRank = getTierRank(tierSlug);

  const newlyUnlocked: Array<typeof achievements.$inferSelect> = [];

  for (const ach of activeAch) {
    if (unlockedIds.has(ach.id)) continue;
    const crit = (ach.criteriaJson || {}) as Record<string, unknown>;
    let earned = false;

    if (typeof crit.minVerifiedAccounts === 'number' && metrics.verifiedAccountsCount >= crit.minVerifiedAccounts) {
      earned = true;
    } else if (typeof crit.minQuizzesPassed === 'number' && passedQuizzes.length >= crit.minQuizzesPassed) {
      earned = true;
    } else if (crit.riskConfigured && riskCfg && passedQuizzes.length >= 1) {
      earned = true;
    } else if (typeof crit.minJournalEntries === 'number' && journalRows.length >= crit.minJournalEntries) {
      earned = true;
    } else if (
      typeof crit.minCheckinStreak === 'number' &&
      checkins.some((c) => c.streakDay >= Number(crit.minCheckinStreak))
    ) {
      earned = true;
    } else if (typeof crit.minReferrals === 'number' && refs.length >= crit.minReferrals) {
      earned = true;
    } else if (typeof crit.tier === 'string' && userRank >= getTierRank(crit.tier)) {
      earned = true;
    }

    if (earned) {
      await tx
        .insert(userAchievements)
        .values({ userId, achievementId: ach.id })
        .onConflictDoNothing();
      if (ach.pointsReward > 0) {
        await awardRewardPointsTx(tx, {
          userId,
          points: ach.pointsReward,
          category: 'achievement',
          referenceType: 'achievement',
          referenceId: ach.code,
          idempotencyKey: `ach:${userId}:${ach.id}`,
          description: `Badge Terbuka: ${ach.titleId}`,
        });
      }
      await tx.insert(notifications).values({
        userId,
        title: `Badge Baru Terbuka: ${ach.titleId}`,
        body: `${ach.descriptionId} (+${ach.pointsReward} JFX Points)`,
        category: 'announcement',
      });
      newlyUnlocked.push(ach);
    }
  }

  return newlyUnlocked;
}

function getPeriodKeyForMission(periodType: string, ctx: ReturnType<typeof getWibTimeContext>) {
  if (periodType === 'weekly') return ctx.weekKey;
  if (periodType === 'monthly') return ctx.monthKey;
  return 'once';
}

async function computeMissionProgress(
  tx: DbOrTx,
  userId: number,
  mission: typeof missions.$inferSelect,
  ctx: ReturnType<typeof getWibTimeContext>,
  storedRow?: typeof userMissionProgress.$inferSelect
) {
  let current = 0;
  if (mission.missionType === 'link_first_account') {
    const accts = await tx.select().from(tradingAccounts).where(eq(tradingAccounts.userId, userId));
    current = accts.length;
  } else if (mission.missionType === 'complete_profile') {
    const [u] = await tx.select().from(users).where(eq(users.id, userId));
    current = u && (u.email || u.phone) ? 1 : 0;
  } else if (mission.missionType === 'complete_quiz') {
    const attempts = await tx
      .select()
      .from(userQuizAttempts)
      .where(and(eq(userQuizAttempts.userId, userId), eq(userQuizAttempts.passed, true)));
    current = attempts.length;
  } else if (mission.missionType === 'journal_entries') {
    const entries = await tx
      .select()
      .from(tradingJournalEntries)
      .where(eq(tradingJournalEntries.userId, userId));
    current = entries.length;
  } else if (mission.missionType === 'trading_volume') {
    const since =
      mission.periodType === 'weekly'
        ? ctx.weekStart
        : mission.periodType === 'monthly'
        ? ctx.monthStart
        : null;
    const cbRows = await tx
      .select()
      .from(cashbackTransactions)
      .where(
        since
          ? and(
              eq(cashbackTransactions.userId, userId),
              ne(cashbackTransactions.status, 'reversed'),
              gte(cashbackTransactions.createdAt, since)
            )
          : and(eq(cashbackTransactions.userId, userId), ne(cashbackTransactions.status, 'reversed'))
      );
    let lotUnits = 0n;
    for (const r of cbRows) lotUnits += parseDec(r.volumeLots);
    current = Number(formatDec(lotUnits));
  } else if (mission.missionType === 'invite_referral') {
    const refs = await tx.select().from(referrals).where(eq(referrals.referrerUserId, userId));
    current = refs.length;
  } else if (mission.missionType === 'share_app') {
    current = Number(storedRow?.progressValue || 0);
  }

  const target = Math.max(0.0001, Number(mission.targetValue || 1));
  const clamped = Math.min(target, current);
  const progressPct = Math.min(100, Math.round((current / target) * 100));
  const claimed = Boolean(storedRow?.claimedAt);
  const canClaim = !claimed && current >= target;

  return {
    currentValue: current,
    clampedValue: clamped,
    targetValue: target,
    progressPct,
    claimed,
    canClaim,
  };
}

export async function getRewardsOverview(tx: DbOrTx, userId: number) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new LedgerError('User not found', 404);

  const ctx = getWibTimeContext();
  const checkins = await tx
    .select()
    .from(dailyCheckins)
    .where(eq(dailyCheckins.userId, userId))
    .orderBy(desc(dailyCheckins.checkinDate))
    .limit(35);

  const monthlyCheckins = await tx
    .select()
    .from(dailyCheckins)
    .where(and(eq(dailyCheckins.userId, userId), like(dailyCheckins.checkinDate, `${ctx.monthKey}-%`)));

  const todayRow = checkins.find((c) => c.checkinDate === ctx.todayStr);
  const yesterdayRow = checkins.find((c) => c.checkinDate === ctx.yesterdayStr);

  let currentStreakDay = 0;
  let nextClaimDay = 1;
  if (todayRow) {
    currentStreakDay = todayRow.streakDay;
    nextClaimDay = todayRow.streakDay < 7 ? todayRow.streakDay + 1 : 1;
  } else if (yesterdayRow) {
    currentStreakDay = yesterdayRow.streakDay === 7 ? 0 : yesterdayRow.streakDay;
    nextClaimDay = yesterdayRow.streakDay < 7 ? yesterdayRow.streakDay + 1 : 1;
  }

  const streakSchedule = DAILY_CHECKIN_SCHEDULE.map((points, index) => {
    const day = index + 1;
    let status: 'claimed' | 'available' | 'locked' = 'locked';
    if (todayRow) {
      status = day <= todayRow.streakDay ? 'claimed' : 'locked';
    } else if (day < nextClaimDay) {
      status = 'claimed';
    } else if (day === nextClaimDay) {
      status = 'available';
    }
    return {
      day,
      points,
      isMegaBonus: day === 7,
      status,
    };
  });

  const claimedDateSet = new Set(monthlyCheckins.map((c) => c.checkinDate));
  const monthlyCalendar = Array.from({ length: ctx.daysInMonth }, (_, i) => {
    const dayNum = i + 1;
    const dateStr = `${ctx.monthKey}-${String(dayNum).padStart(2, '0')}`;
    const row = monthlyCheckins.find((c) => c.checkinDate === dateStr);
    return {
      day: dayNum,
      date: dateStr,
      claimed: claimedDateSet.has(dateStr),
      isToday: dateStr === ctx.todayStr,
      pointsAwarded: row?.pointsAwarded ?? 0,
    };
  });

  const activeMissions = await tx
    .select()
    .from(missions)
    .where(eq(missions.isActive, true))
    .orderBy(asc(missions.sortOrder));

  const progressRows = await tx
    .select()
    .from(userMissionProgress)
    .where(eq(userMissionProgress.userId, userId));

  const missionCards = [];
  for (const m of activeMissions) {
    const periodKey = getPeriodKeyForMission(m.periodType, ctx);
    const stored = progressRows.find((p) => p.missionId === m.id && p.periodKey === periodKey);
    const calc = await computeMissionProgress(tx, userId, m, ctx, stored);
    missionCards.push({
      id: m.id,
      code: m.code,
      titleId: m.titleId,
      titleEn: m.titleEn,
      descriptionId: m.descriptionId,
      descriptionEn: m.descriptionEn,
      missionType: m.missionType,
      periodType: m.periodType,
      periodKey,
      rewardPoints: m.rewardPoints,
      currentValue: calc.currentValue,
      targetValue: calc.targetValue,
      progressPct: calc.progressPct,
      claimed: calc.claimed,
      canClaim: calc.canClaim,
    });
  }

  const [cashConvSetting] = await tx
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'enable_points_cash_conversion'));
  const cashConversionEnabled = cashConvSetting?.value === 'true';

  const allStoreItems = await tx
    .select()
    .from(rewardStoreItems)
    .where(eq(rewardStoreItems.isActive, true))
    .orderBy(asc(rewardStoreItems.sortOrder));

  const storeItems = allStoreItems.filter(
    (item) => item.rewardType !== 'wallet_usd' || cashConversionEnabled
  );

  const now = new Date();
  const redemptions = await tx
    .select()
    .from(rewardRedemptions)
    .where(eq(rewardRedemptions.userId, userId))
    .orderBy(desc(rewardRedemptions.createdAt))
    .limit(25);

  const activeBoosters = redemptions.filter(
    (r) =>
      r.status === 'active' &&
      r.expiresAt &&
      r.expiresAt > now &&
      (r.rewardType === 'cashback_booster' ||
        r.rewardType === 'vip_signal_voucher' ||
        r.rewardType === 'temporary_vip' ||
        r.rewardType === 'journal_upgrade')
  );

  const pointHistory = await tx
    .select()
    .from(rewardPointTransactions)
    .where(eq(rewardPointTransactions.userId, userId))
    .orderBy(desc(rewardPointTransactions.createdAt))
    .limit(30);

  const allAch = await tx
    .select()
    .from(achievements)
    .where(eq(achievements.isActive, true))
    .orderBy(asc(achievements.sortOrder));
  const userAch = await tx
    .select()
    .from(userAchievements)
    .where(eq(userAchievements.userId, userId));
  const achMap = new Map(userAch.map((u) => [u.achievementId, u.unlockedAt]));

  const achievementBadges = allAch.map((a) => ({
    ...a,
    unlocked: achMap.has(a.id),
    unlockedAt: achMap.get(a.id)?.toISOString() ?? null,
  }));

  const quizzesList = await tx
    .select()
    .from(educationalQuizzes)
    .where(eq(educationalQuizzes.isActive, true));
  const quizAttempts = await tx
    .select()
    .from(userQuizAttempts)
    .where(eq(userQuizAttempts.userId, userId))
    .orderBy(desc(userQuizAttempts.createdAt));

  const quizzes = quizzesList.map((q) => {
    const attemptsForQuiz = quizAttempts.filter((a) => a.quizId === q.id);
    const passed = attemptsForQuiz.some((a) => a.passed);
    const bestScore = attemptsForQuiz.reduce((max, a) => Math.max(max, a.scorePct), 0);
    return {
      id: q.id,
      slug: q.slug,
      titleId: q.titleId,
      titleEn: q.titleEn,
      passingScorePct: q.passingScorePct,
      rewardPoints: q.rewardPoints,
      minMembershipTier: q.minMembershipTier,
      questionCount: q.questionsJson.length,
      questions: q.questionsJson.map((qq) => ({
        id: qq.id,
        questionId: qq.questionId,
        questionEn: qq.questionEn,
        optionsId: qq.optionsId,
        optionsEn: qq.optionsEn,
      })),
      passed,
      bestScore,
    };
  });

  const claimableMissionsCount = missionCards.filter((m) => m.canClaim).length;
  const claimableCount = (!todayRow ? 1 : 0) + claimableMissionsCount;

  return {
    pointsBalance: user.rewardPointsBalance,
    pointsLifetime: user.rewardPointsLifetime,
    cashConversionEnabled,
    claimableCount,
    checkin: {
      todayDate: ctx.todayStr,
      monthKey: ctx.monthKey,
      todayClaimed: Boolean(todayRow),
      currentStreakDay,
      nextClaimDay,
      schedule: streakSchedule,
      monthlyCalendar,
    },
    missions: missionCards,
    storeItems,
    activeBoosters,
    recentRedemptions: redemptions,
    pointHistory,
    achievements: achievementBadges,
    quizzes,
  };
}

export async function performDailyCheckin(userId: number) {
  return db.transaction(async (tx) => {
    const [lockedUser] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!lockedUser) throw new LedgerError('User not found', 404);
    await assertVipOrIbAccessTx(tx, userId);

    const ctx = getWibTimeContext();
    const existing = await tx
      .select()
      .from(dailyCheckins)
      .where(and(eq(dailyCheckins.userId, userId), eq(dailyCheckins.checkinDate, ctx.todayStr)));
    if (existing.length > 0) {
      throw new LedgerError('Check-in harian hari ini sudah diklaim', 409);
    }

    const [yesterdayRow] = await tx
      .select()
      .from(dailyCheckins)
      .where(and(eq(dailyCheckins.userId, userId), eq(dailyCheckins.checkinDate, ctx.yesterdayStr)));

    const streakDay = yesterdayRow ? (yesterdayRow.streakDay < 7 ? yesterdayRow.streakDay + 1 : 1) : 1;
    const pointsAwarded = DAILY_CHECKIN_SCHEDULE[streakDay - 1] ?? 15;

    const [checkin] = await tx
      .insert(dailyCheckins)
      .values({
        userId,
        checkinDate: ctx.todayStr,
        streakDay,
        pointsAwarded,
      })
      .returning();

    await awardRewardPointsTx(tx, {
      userId,
      points: pointsAwarded,
      category: 'daily_checkin',
      referenceType: 'daily_checkin',
      referenceId: String(checkin.id),
      idempotencyKey: `checkin:${userId}:${ctx.todayStr}`,
      description: `Daily Check-In Streak Hari ke-${streakDay} (${ctx.todayStr})`,
    });

    await evaluateUserAchievementsTx(tx, userId);

    return {
      checkin,
      overview: await getRewardsOverview(tx, userId),
    };
  });
}

export async function trackShareMission(userId: number, code = 'share_mini_app') {
  return db.transaction(async (tx) => {
    await assertVipOrIbAccessTx(tx, userId);
    const [mission] = await tx
      .select()
      .from(missions)
      .where(and(eq(missions.code, code), eq(missions.isActive, true)));
    if (!mission || mission.missionType !== 'share_app') {
      throw new LedgerError('Share mission not found', 404);
    }

    const ctx = getWibTimeContext();
    const periodKey = getPeriodKeyForMission(mission.periodType, ctx);

    const existing = await tx
      .select()
      .from(userMissionProgress)
      .where(
        and(
          eq(userMissionProgress.userId, userId),
          eq(userMissionProgress.missionId, mission.id),
          eq(userMissionProgress.periodKey, periodKey)
        )
      );

    if (existing.length === 0) {
      await tx.insert(userMissionProgress).values({
        userId,
        missionId: mission.id,
        periodKey,
        progressValue: '1.000000',
      });
    } else if (Number(existing[0].progressValue) < Number(mission.targetValue)) {
      await tx
        .update(userMissionProgress)
        .set({ progressValue: mission.targetValue, updatedAt: new Date() })
        .where(eq(userMissionProgress.id, existing[0].id));
    }

    return getRewardsOverview(tx, userId);
  });
}

export async function claimMissionReward(userId: number, code: string) {
  return db.transaction(async (tx) => {
    const [lockedUser] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!lockedUser) throw new LedgerError('User not found', 404);
    await assertVipOrIbAccessTx(tx, userId);

    const [mission] = await tx
      .select()
      .from(missions)
      .where(and(eq(missions.code, code), eq(missions.isActive, true)));
    if (!mission) throw new LedgerError('Misi tidak ditemukan', 404);

    const ctx = getWibTimeContext();
    const periodKey = getPeriodKeyForMission(mission.periodType, ctx);

    const [stored] = await tx
      .select()
      .from(userMissionProgress)
      .where(
        and(
          eq(userMissionProgress.userId, userId),
          eq(userMissionProgress.missionId, mission.id),
          eq(userMissionProgress.periodKey, periodKey)
        )
      )
      .for('update');

    if (stored?.claimedAt) {
      throw new LedgerError('Hadiah misi ini sudah diklaim', 409);
    }

    const calc = await computeMissionProgress(tx, userId, mission, ctx, stored);
    if (!calc.canClaim) {
      throw new LedgerError('Target misi belum tercapai', 400);
    }

    if (stored) {
      await tx
        .update(userMissionProgress)
        .set({
          progressValue: mission.targetValue,
          claimedAt: new Date(),
          pointsAwarded: mission.rewardPoints,
          updatedAt: new Date(),
        })
        .where(eq(userMissionProgress.id, stored.id));
    } else {
      await tx.insert(userMissionProgress).values({
        userId,
        missionId: mission.id,
        periodKey,
        progressValue: mission.targetValue,
        claimedAt: new Date(),
        pointsAwarded: mission.rewardPoints,
      });
    }

    await awardRewardPointsTx(tx, {
      userId,
      points: mission.rewardPoints,
      category: 'mission_claim',
      referenceType: 'mission',
      referenceId: `${mission.code}:${periodKey}`,
      idempotencyKey: `mission_claim:${userId}:${mission.id}:${periodKey}`,
      description: `Klaim Misi: ${mission.titleId}`,
    });

    await evaluateUserAchievementsTx(tx, userId);

    return {
      claimedPoints: mission.rewardPoints,
      overview: await getRewardsOverview(tx, userId),
    };
  });
}

export async function submitEducationalQuiz(userId: number, quizId: number, answers: number[]) {
  return db.transaction(async (tx) => {
    const [lockedUser] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!lockedUser) throw new LedgerError('User not found', 404);
    await assertVipOrIbAccessTx(tx, userId);

    const [quiz] = await tx
      .select()
      .from(educationalQuizzes)
      .where(and(eq(educationalQuizzes.id, quizId), eq(educationalQuizzes.isActive, true)));
    if (!quiz) throw new LedgerError('Quiz not found', 404);

    const questions = quiz.questionsJson || [];
    if (questions.length === 0) throw new LedgerError('Quiz has no questions configured', 400);

    let correctCount = 0;
    for (let i = 0; i < questions.length; i++) {
      if (answers[i] === questions[i].correctIndex) correctCount++;
    }
    const scorePct = Math.round((correctCount / questions.length) * 100);
    const passed = scorePct >= quiz.passingScorePct;

    const priorPassed = await tx
      .select()
      .from(userQuizAttempts)
      .where(
        and(
          eq(userQuizAttempts.userId, userId),
          eq(userQuizAttempts.quizId, quizId),
          eq(userQuizAttempts.passed, true)
        )
      );

    let pointsAwarded = 0;
    if (passed && priorPassed.length === 0) {
      pointsAwarded = quiz.rewardPoints;
      await awardRewardPointsTx(tx, {
        userId,
        points: pointsAwarded,
        category: 'quiz_pass',
        referenceType: 'quiz',
        referenceId: quiz.slug,
        idempotencyKey: `quiz_pass:${userId}:${quiz.id}`,
        description: `Lulus Kuis Edukasi: ${quiz.titleId}`,
      });
    }

    const [attempt] = await tx
      .insert(userQuizAttempts)
      .values({
        userId,
        quizId,
        scorePct,
        passed,
        pointsAwarded,
        answersJson: answers,
      })
      .returning();

    await evaluateUserAchievementsTx(tx, userId);

    return {
      attempt,
      correctCount,
      totalQuestions: questions.length,
      overview: await getRewardsOverview(tx, userId),
    };
  });
}

export async function completeArticleReading(userId: number, articleId: number) {
  return db.transaction(async (tx) => {
    await assertVipOrIbAccessTx(tx, userId);
    const [article] = await tx.select().from(articles).where(eq(articles.id, articleId));
    if (!article || article.status !== 'published') {
      throw new LedgerError('Artikel tidak ditemukan', 404);
    }
    const existing = await tx
      .select()
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, userId), eq(bookmarks.articleId, articleId)));

    if (existing.length > 0 && existing[0].progressPct >= 100) {
      return { alreadyCompleted: true, pointsAwarded: 0 };
    }

    if (existing.length > 0) {
      await tx
        .update(bookmarks)
        .set({ progressPct: 100, updatedAt: new Date() })
        .where(eq(bookmarks.id, existing[0].id));
    } else {
      await tx.insert(bookmarks).values({
        userId,
        articleId,
        progressPct: 100,
      });
    }

    const res = await awardRewardPointsTx(tx, {
      userId,
      points: 20,
      category: 'article_read',
      referenceType: 'article',
      referenceId: String(articleId),
      idempotencyKey: `article_read:${userId}:${articleId}`,
      description: `Menyelesaikan bacaan edukasi Akademi #${articleId}`,
    });

    return { alreadyCompleted: false, pointsAwarded: res.duplicate ? 0 : 20 };
  });
}

export async function redeemStoreItem(userId: number, itemId: number) {
  return db.transaction(async (tx) => {
    const [lockedUser] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!lockedUser) throw new LedgerError('User not found', 404);
    await assertVipOrIbAccessTx(tx, userId);

    const [item] = await tx
      .select()
      .from(rewardStoreItems)
      .where(eq(rewardStoreItems.id, itemId))
      .for('update');

    if (!item || !item.isActive) {
      throw new LedgerError('Item reward tidak tersedia', 404);
    }

    if (item.rewardType === 'wallet_usd') {
      // Wallet cash conversion is a financial transaction and always requires real IB verification
      await assertIbVerifiedTx(tx, userId);
      const [cashSetting] = await tx
        .select()
        .from(appSettings)
        .where(eq(appSettings.key, 'enable_points_cash_conversion'));
      if (cashSetting?.value !== 'true') {
        throw new LedgerError('Konversi JFX Points ke saldo tunai dinonaktifkan oleh administrator', 403);
      }
    }

    const effTier = await getUserEffectiveTier(tx, userId);
    if (effTier.rank < getTierRank(item.minMembershipTier)) {
      throw new LedgerError(
        `Reward ini memerlukan minimal membership tier ${item.minMembershipTier.toUpperCase()}`,
        403
      );
    }

    if (item.stockRemaining !== null && item.stockRemaining <= 0) {
      throw new LedgerError('Stok item reward ini telah habis', 409);
    }

    if (lockedUser.rewardPointsBalance < item.pointsCost) {
      throw new LedgerError(`Poin tidak cukup (butuh ${item.pointsCost} poin)`, 409);
    }

    // Atomic stock decrement when limited
    if (item.stockRemaining !== null) {
      const updatedStock = await tx
        .update(rewardStoreItems)
        .set({ stockRemaining: sql`${rewardStoreItems.stockRemaining} - 1` })
        .where(and(eq(rewardStoreItems.id, item.id), gt(rewardStoreItems.stockRemaining, 0)))
        .returning();
      if (updatedStock.length === 0) {
        throw new LedgerError('Stok item reward tidak mencukupi', 409);
      }
    }

    const redeemUuid = crypto.randomUUID();
    const expiresAt =
      item.durationDays > 0 ? new Date(Date.now() + item.durationDays * 86400 * 1000) : null;

    const [redemption] = await tx
      .insert(rewardRedemptions)
      .values({
        userId,
        itemId: item.id,
        pointsSpent: item.pointsCost,
        rewardType: item.rewardType,
        valueNumeric: item.valueNumeric,
        status: item.rewardType === 'wallet_usd' ? 'applied' : 'active',
        expiresAt,
      })
      .returning();

    await spendRewardPointsTx(tx, {
      userId,
      points: item.pointsCost,
      category: 'store_redeem',
      referenceType: 'reward_redemption',
      referenceId: String(redemption.id),
      idempotencyKey: `redeem:${userId}:${redemption.id}:${redeemUuid}`,
      description: `Penukaran Reward Store: ${item.titleId}`,
    });

    if (item.rewardType === 'wallet_usd') {
      const creditRes = await creditWalletAvailableTx(tx, {
        userId,
        amountUsd: item.valueNumeric,
        category: 'reward_redemption',
        referenceType: 'reward_redemption',
        referenceId: String(redemption.id),
        idempotencyKey: `ledger_redeem:${redemption.id}`,
        description: `Konversi ${item.pointsCost} poin reward ke saldo Dompet ($${Number(item.valueNumeric).toFixed(2)})`,
        countAsLifetime: false,
      });

      await tx
        .update(rewardRedemptions)
        .set({ ledgerEntryId: creditRes.entry.id })
        .where(eq(rewardRedemptions.id, redemption.id));
    } else if (item.rewardType === 'temporary_vip') {
      await syncUserVipTier(tx, userId);
    }

    await tx.insert(notifications).values({
      userId,
      title: 'Penukaran Poin Berhasil',
      body: `${item.titleId} telah aktif menggunakan ${item.pointsCost} poin reward.`,
      category: 'announcement',
    });

    await tx.insert(auditLogs).values({
      actorType: 'user',
      actorId: String(userId),
      action: 'reward_store_redeem',
      resourceType: 'reward_redemption',
      resourceId: String(redemption.id),
      detailsJson: {
        itemCode: item.code,
        pointsSpent: item.pointsCost,
        rewardType: item.rewardType,
        valueNumeric: item.valueNumeric,
      },
    });

    return {
      redemption,
      overview: await getRewardsOverview(tx, userId),
    };
  });
}

export async function cancelAndRefundRedemption(
  redemptionId: number,
  reason: string,
  adminId?: number
) {
  return db.transaction(async (tx) => {
    const [red] = await tx
      .select()
      .from(rewardRedemptions)
      .where(eq(rewardRedemptions.id, redemptionId))
      .for('update');

    if (!red) throw new LedgerError('Redemption not found', 404);
    if (red.status === 'cancelled' || red.status === 'refunded' || red.refundedPoints > 0) {
      throw new LedgerError('Penukaran ini sudah dibatalkan/direfund sebelumnya', 409);
    }
    if (!adminId && red.status !== 'active' && red.status !== 'pending') {
      throw new LedgerError('Penukaran yang sudah dipakai/selesai tidak bisa dibatalkan', 409);
    }
    if (!adminId && red.expiresAt && red.expiresAt <= new Date()) {
      throw new LedgerError('Penukaran sudah kedaluwarsa dan tidak bisa direfund', 409);
    }
    if (red.rewardType === 'wallet_usd') {
      throw new LedgerError('Wallet USD credit conversions cannot be refunded automatically via points', 400);
    }

    await awardRewardPointsTx(tx, {
      userId: red.userId,
      points: red.pointsSpent,
      category: 'refund',
      referenceType: 'reward_redemption_refund',
      referenceId: String(red.id),
      idempotencyKey: `redeem_refund:${red.id}`,
      description: `Pengembalian poin pembatalan reward #${red.id}: ${reason}`,
    });

    // Restore limited stock if applicable
    await tx
      .update(rewardStoreItems)
      .set({ stockRemaining: sql`${rewardStoreItems.stockRemaining} + 1` })
      .where(and(eq(rewardStoreItems.id, red.itemId), gt(rewardStoreItems.stockTotal, 0)));

    const [updated] = await tx
      .update(rewardRedemptions)
      .set({
        status: 'refunded',
        cancelledAt: new Date(),
        refundedPoints: red.pointsSpent,
        notes: reason,
      })
      .where(eq(rewardRedemptions.id, red.id))
      .returning();

    await tx.insert(auditLogs).values({
      actorType: adminId ? 'admin' : 'system',
      actorId: String(adminId ?? 'system'),
      action: 'reward_redemption_refunded',
      resourceType: 'reward_redemption',
      resourceId: String(red.id),
      detailsJson: { reason, refundedPoints: red.pointsSpent },
    });

    return updated;
  });
}

export async function runMembershipAndRewardLifecycle(): Promise<{
  expiredOverrides: number;
  expiredRedemptions: number;
  anniversariesAwarded: number;
}> {
  const now = new Date();
  let expiredOverrides = 0;
  let expiredRedemptions = 0;
  let anniversariesAwarded = 0;

  // 1. Re-evaluate expired temporary/manual VIP memberships
  const expiringUsers = await db
    .select()
    .from(users)
    .where(
      and(
        gt(users.id, 0),
        sql`${users.membershipExpiresAt} IS NOT NULL AND ${users.membershipExpiresAt} <= ${now} AND (${users.membershipId} IS NOT NULL OR ${users.vipOverrideManual} = true)`
      )
    );

  for (const u of expiringUsers) {
    await db.transaction(async (tx) => {
      await syncUserVipTier(tx, u.id);
      expiredOverrides++;
    });
  }

  // 2. Expire reward store redemptions
  const expiredReds = await db
    .update(rewardRedemptions)
    .set({ status: 'expired' })
    .where(
      and(
        eq(rewardRedemptions.status, 'active'),
        sql`${rewardRedemptions.expiresAt} IS NOT NULL AND ${rewardRedemptions.expiresAt} <= ${now}`
      )
    )
    .returning();
  expiredRedemptions = expiredReds.length;

  // Re-sync users whose temporary_vip expired
  const tempVipUsers = [...new Set(expiredReds.filter((r) => r.rewardType === 'temporary_vip').map((r) => r.userId))];
  for (const uid of tempVipUsers) {
    await db.transaction(async (tx) => {
      await syncUserVipTier(tx, uid);
    });
  }

  // 3. Anniversary & Birthday rewards check (idempotent per year)
  const year = now.getUTCFullYear();
  const mmdd = `${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
  const allUsers = await db.select().from(users).where(eq(users.isBanned, false)).limit(200);
  const allTiers = await db.select().from(memberships);
  const tierMap = new Map(allTiers.map((t) => [t.id, t]));

  for (const u of allUsers) {
    if (!u.membershipId) continue;
    if (u.membershipExpiresAt && u.membershipExpiresAt <= now) continue;
    const created = new Date(u.createdAt);
    const createdMmDd = `${String(created.getUTCMonth() + 1).padStart(2, '0')}-${String(created.getUTCDate()).padStart(2, '0')}`;
    const tier = u.membershipId ? tierMap.get(u.membershipId) : undefined;
    const bonusPts = Math.max(50, tier?.monthlyBonusPoints ?? 50);

    if (created.getUTCFullYear() < year && createdMmDd === mmdd) {
      await db.transaction(async (tx) => {
        const res = await awardRewardPointsTx(tx, {
          userId: u.id,
          points: bonusPts,
          category: 'anniversary_bonus',
          referenceType: 'anniversary',
          referenceId: String(year),
          idempotencyKey: `anniversary:${u.id}:${year}`,
          description: `Bonus Anniversary Juragan FX Tahun ${year}`,
        });
        if (!res.duplicate) anniversariesAwarded++;
      });
    }

    if (u.birthDate && u.birthDate.endsWith(mmdd) && tier && tier.birthdayBonusPoints > 0) {
      await db.transaction(async (tx) => {
        await awardRewardPointsTx(tx, {
          userId: u.id,
          points: tier.birthdayBonusPoints,
          category: 'birthday_bonus',
          referenceType: 'birthday',
          referenceId: String(year),
          idempotencyKey: `birthday:${u.id}:${year}`,
          description: `Hadiah Ulang Tahun VIP ${tier.name} (${year})`,
        });
      });
    }
  }

  return { expiredOverrides, expiredRedemptions, anniversariesAwarded };
}
