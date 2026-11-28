import crypto from 'node:crypto';
import { and, asc, desc, eq, gt, gte, ne } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  cashbackTransactions,
  dailyCheckins,
  memberships,
  missions,
  notifications,
  referrals,
  rewardPointTransactions,
  rewardRedemptions,
  rewardStoreItems,
  tradingAccounts,
  userMissionProgress,
  users,
  wallets,
} from '../../db/schema.ts';
import { formatDec, parseDec } from '../utils/decimal.ts';
import { creditWalletAvailableTx, DbOrTx, ensureWalletTx, LedgerError } from './ledger.ts';

export const DAILY_CHECKIN_SCHEDULE = [15, 20, 25, 35, 50, 75, 200] as const;

export function getWibTimeContext(now = new Date()) {
  const wibMs = now.getTime() + 7 * 3600 * 1000;
  const wib = new Date(wibMs);
  const year = wib.getUTCFullYear();
  const month = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const day = String(wib.getUTCDate()).padStart(2, '0');
  const todayStr = `${year}-${month}-${day}`;

  const yesterday = new Date(wibMs - 24 * 3600 * 1000);
  const yYear = yesterday.getUTCFullYear();
  const yMonth = String(yesterday.getUTCMonth() + 1).padStart(2, '0');
  const yDay = String(yesterday.getUTCDate()).padStart(2, '0');
  const yesterdayStr = `${yYear}-${yMonth}-${yDay}`;

  // ISO week calculation in WIB
  const tmp = new Date(Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((tmp.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  const weekKey = `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  const monthKey = `${year}-${month}`;

  // Start of current Monday (00:00 WIB -> UTC)
  const wibDay = wib.getUTCDay() || 7; // 1=Mon .. 7=Sun
  const mondayWibUtcMs = Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate() - (wibDay - 1)) - 7 * 3600 * 1000;
  const monthStartUtcMs = Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), 1) - 7 * 3600 * 1000;

  return {
    todayStr,
    yesterdayStr,
    weekKey,
    monthKey,
    weekStart: new Date(mondayWibUtcMs),
    monthStart: new Date(monthStartUtcMs),
  };
}

export async function getUserTradingMetrics(tx: DbOrTx, userId: number) {
  await ensureWalletTx(tx, userId);
  const [wallet] = await tx.select().from(wallets).where(eq(wallets.userId, userId));
  const cbRows = await tx
    .select()
    .from(cashbackTransactions)
    .where(and(eq(cashbackTransactions.userId, userId), ne(cashbackTransactions.status, 'reversed')));

  let totalLotsUnits = 0n;
  for (const row of cbRows) {
    totalLotsUnits += parseDec(row.volumeLots);
  }
  const verifiedLotsNum = Number(formatDec(totalLotsUnits));
  const lifetimeCashbackNum = Number(wallet?.lifetimeCashback || '0');

  return {
    verifiedLotsStr: verifiedLotsNum.toFixed(2),
    verifiedLotsNum,
    lifetimeCashbackStr: lifetimeCashbackNum.toFixed(2),
    lifetimeCashbackNum,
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

  if (user.vipOverrideManual && user.membershipId) {
    const manualTier = activeTiers.find((t) => t.id === user.membershipId) || activeTiers[0];
    return { tier: manualTier, upgraded: false, metrics, activeTiers };
  }

  // Evaluate highest tier earned by EITHER verified lot volume OR lifetime cashback
  let qualifiedTier = activeTiers[0];
  for (const tier of activeTiers) {
    const minLots = Number(tier.minVolumeLots || 0);
    const minCb = Number(tier.minLifetimeCashbackUsd || 0);
    if (metrics.verifiedLotsNum >= minLots || metrics.lifetimeCashbackNum >= minCb) {
      qualifiedTier = tier;
    }
  }

  const prevTier = activeTiers.find((t) => t.id === user.membershipId);
  let upgraded = false;

  if (user.membershipId !== qualifiedTier.id) {
    await tx
      .update(users)
      .set({ membershipId: qualifiedTier.id, updatedAt: new Date() })
      .where(eq(users.id, userId));

    if (!prevTier || qualifiedTier.rank > prevTier.rank) {
      upgraded = true;
      await tx.insert(notifications).values({
        userId,
        title: `Selamat! Naik Level VIP ${qualifiedTier.name}`,
        body: `Anda resmi mencapai tier ${qualifiedTier.name} (+${Number(qualifiedTier.cashbackBonusPct).toFixed(1)}% ekstra rebate cashback).`,
        category: 'announcement',
      });
    }
  }

  return { tier: qualifiedTier, upgraded, metrics, activeTiers };
}

export async function getUserVipSummary(tx: DbOrTx, userId: number) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new LedgerError('User not found', 404);

  const syncRes = await syncUserVipTier(tx, userId);
  const activeTiers = syncRes?.activeTiers || (await tx.select().from(memberships).where(eq(memberships.isActive, true)).orderBy(asc(memberships.rank)));
  const currentTier = syncRes?.tier || activeTiers[0];
  const metrics = syncRes?.metrics || (await getUserTradingMetrics(tx, userId));

  const nextTier = activeTiers.find((t) => t.rank > (currentTier?.rank || 0)) || null;

  let lotsProgressPct = 100;
  let lotsRemainingToNext = '0.00';
  let cashbackProgressPct = 100;
  let cashbackRemainingToNext = '0.00';
  let overallProgressPct = 100;

  if (nextTier) {
    const targetLots = Math.max(0.01, Number(nextTier.minVolumeLots || 0));
    const targetCb = Math.max(0.01, Number(nextTier.minLifetimeCashbackUsd || 0));

    lotsProgressPct = Math.min(100, Math.round((metrics.verifiedLotsNum / targetLots) * 100));
    lotsRemainingToNext = Math.max(0, targetLots - metrics.verifiedLotsNum).toFixed(2);

    cashbackProgressPct = Math.min(100, Math.round((metrics.lifetimeCashbackNum / targetCb) * 100));
    cashbackRemainingToNext = Math.max(0, targetCb - metrics.lifetimeCashbackNum).toFixed(2);

    overallProgressPct = Math.max(lotsProgressPct, cashbackProgressPct);
  }

  return {
    currentTier,
    nextTier,
    allTiers: activeTiers,
    vipOverrideManual: user.vipOverrideManual,
    verifiedLots: metrics.verifiedLotsStr,
    lifetimeCashbackUsd: metrics.lifetimeCashbackStr,
    lotsProgressPct,
    lotsRemainingToNext,
    cashbackProgressPct,
    cashbackRemainingToNext,
    overallProgressPct,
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
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) return false;

  if (user.membershipId) {
    const [tier] = await tx.select().from(memberships).where(eq(memberships.id, user.membershipId));
    if (tier?.vipSignalsAccess) return true;
  }

  const now = new Date();
  const activeVouchers = await tx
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

  return activeVouchers.length > 0;
}

export async function awardRewardPointsTx(
  tx: DbOrTx,
  params: {
    userId: number;
    points: number;
    category: 'daily_checkin' | 'mission_claim' | 'vip_bonus' | 'admin_adjustment';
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
      rewardPointsLifetime: lockedUser.rewardPointsLifetime + params.points,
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
  } else if (mission.missionType === 'trading_volume') {
    const since = mission.periodType === 'weekly' ? ctx.weekStart : mission.periodType === 'monthly' ? ctx.monthStart : null;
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
    .limit(10);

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

  const storeItems = await tx
    .select()
    .from(rewardStoreItems)
    .where(eq(rewardStoreItems.isActive, true))
    .orderBy(asc(rewardStoreItems.sortOrder));

  const now = new Date();
  const redemptions = await tx
    .select()
    .from(rewardRedemptions)
    .where(eq(rewardRedemptions.userId, userId))
    .orderBy(desc(rewardRedemptions.createdAt))
    .limit(20);

  const activeBoosters = redemptions.filter(
    (r) =>
      r.status === 'active' &&
      r.expiresAt &&
      r.expiresAt > now &&
      (r.rewardType === 'cashback_booster' || r.rewardType === 'vip_signal_voucher')
  );

  const pointHistory = await tx
    .select()
    .from(rewardPointTransactions)
    .where(eq(rewardPointTransactions.userId, userId))
    .orderBy(desc(rewardPointTransactions.createdAt))
    .limit(30);

  const claimableMissionsCount = missionCards.filter((m) => m.canClaim).length;
  const claimableCount = (!todayRow ? 1 : 0) + claimableMissionsCount;

  return {
    pointsBalance: user.rewardPointsBalance,
    pointsLifetime: user.rewardPointsLifetime,
    claimableCount,
    checkin: {
      todayDate: ctx.todayStr,
      todayClaimed: Boolean(todayRow),
      currentStreakDay,
      nextClaimDay,
      schedule: streakSchedule,
    },
    missions: missionCards,
    storeItems,
    activeBoosters,
    recentRedemptions: redemptions,
    pointHistory,
  };
}

export async function performDailyCheckin(userId: number) {
  return db.transaction(async (tx) => {
    const [lockedUser] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!lockedUser) throw new LedgerError('User not found', 404);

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

    return {
      checkin,
      overview: await getRewardsOverview(tx, userId),
    };
  });
}

export async function trackShareMission(userId: number, code = 'share_mini_app') {
  return db.transaction(async (tx) => {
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

    return {
      claimedPoints: mission.rewardPoints,
      overview: await getRewardsOverview(tx, userId),
    };
  });
}

export async function redeemStoreItem(userId: number, itemId: number) {
  return db.transaction(async (tx) => {
    const [lockedUser] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!lockedUser) throw new LedgerError('User not found', 404);

    const [item] = await tx.select().from(rewardStoreItems).where(eq(rewardStoreItems.id, itemId));
    if (!item || !item.isActive) {
      throw new LedgerError('Item reward tidak tersedia', 404);
    }

    if (lockedUser.rewardPointsBalance < item.pointsCost) {
      throw new LedgerError(`Poin tidak cukup (butuh ${item.pointsCost} poin)`, 409);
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
