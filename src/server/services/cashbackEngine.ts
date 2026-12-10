import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  appSettings,
  brokerCommissions,
  cashbackRules,
  cashbackTransactions,
  memberships,
  notifications,
  referralRewards,
  referrals,
  tradingAccounts,
  users,
} from '../../db/schema.ts';
import { addDec, cmpDec, mulDec, pctDec, subDec } from '../utils/decimal.ts';
import {
  creditWalletAvailableTx,
  creditWalletPendingTx,
  DbOrTx,
  promotePendingCashbackTx,
  reverseAvailableCashbackTx,
  reversePendingCashbackTx,
} from './ledger.ts';
import { getActiveCashbackBoosterPct, syncUserVipTier } from './gamification.ts';
import { getVipTierRebateBoundsTx } from './rebateConfig.ts';
import { normalizeSymbolKey } from '../../lib/rebateCatalog.ts';

export async function selectMatchingCashbackRule(
  tx: DbOrTx,
  params: {
    brokerId: number;
    accountTypeId: number | null;
    membershipTier: string | null;
    symbol: string;
  }
) {
  const rules = await tx
    .select()
    .from(cashbackRules)
    .where(and(eq(cashbackRules.brokerId, params.brokerId), eq(cashbackRules.isActive, true)))
    .orderBy(desc(cashbackRules.version), desc(cashbackRules.id));

  // Score specificity: instrument (+4), membershipTier (+2), accountTypeId (+1)
  let best: (typeof rules)[number] | null = null;
  let bestScore = -1;

  for (const r of rules) {
    if (r.instrument && normalizeSymbolKey(r.instrument) !== normalizeSymbolKey(params.symbol)) continue;
    if (r.membershipTier && r.membershipTier !== params.membershipTier) continue;
    if (r.accountTypeId && r.accountTypeId !== params.accountTypeId) continue;

    const score = (r.instrument ? 4 : 0) + (r.membershipTier ? 2 : 0) + (r.accountTypeId ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }

  return best;
}

export async function processVerifiedBrokerCommission(commissionId: number) {
  return db.transaction(async (tx) => {
    const [commission] = await tx
      .select()
      .from(brokerCommissions)
      .where(eq(brokerCommissions.id, commissionId))
      .for('update');

    if (!commission) {
      return { processed: false, reason: 'commission_not_found' };
    }

    // Handle commission reversal. Referral rewards already credited are
    // intentionally NOT clawed back from the referrer: they were funded
    // from platform revenue at credit time and the referrer did nothing
    // wrong. The platform absorbs reversal losses; the member's own
    // cashback is reversed below (including any shortfall handling).
    if (commission.status === 'reversed') {
      const existingTx = await tx
        .select()
        .from(cashbackTransactions)
        .where(eq(cashbackTransactions.brokerCommissionId, commission.id));
      if (existingTx.length === 0 || existingTx[0].status === 'reversed') {
        return { processed: false, reason: 'already_reversed_or_uncredited' };
      }
      const cb = existingTx[0];
      if (cb.status === 'pending') {
        await reversePendingCashbackTx(tx, {
          userId: cb.userId,
          amountUsd: cb.cashbackUsd,
          referenceType: 'cashback_transaction',
          referenceId: String(cb.id),
          idempotencyKey: `cb_rev_pend:${cb.id}`,
          description: `Pending cashback reversed for broker commission #${commission.externalTxId}`,
        });
        await tx
          .update(cashbackTransactions)
          .set({ status: 'reversed', reversedReason: 'Broker commission reversed' })
          .where(eq(cashbackTransactions.id, cb.id));
        return { processed: true, reversed: true, cashbackTransactionId: cb.id };
      }
      await reverseAvailableCashbackTx(tx, {
        userId: cb.userId,
        amountUsd: cb.cashbackUsd,
        referenceType: 'cashback_transaction',
        referenceId: String(cb.id),
        idempotencyKey: `cb_rev:${cb.id}`,
        description: `Cashback reversed for broker commission #${commission.externalTxId}`,
      });
      await tx
        .update(cashbackTransactions)
        .set({ status: 'reversed', reversedReason: 'Broker commission reversed' })
        .where(eq(cashbackTransactions.id, cb.id));
      return { processed: true, reversed: true, cashbackTransactionId: cb.id };
    }

    // Prevent duplicate cashback
    const idempotencyKey = `cb_comm:${commission.id}`;
    const existingCb = await tx
      .select()
      .from(cashbackTransactions)
      .where(eq(cashbackTransactions.idempotencyKey, idempotencyKey));
    if (existingCb.length > 0) {
      const cb = existingCb[0];
      // A commission first seen as pending must promote its cashback to
      // available once the broker confirms it; otherwise the money is
      // stuck in pending forever (no other code ever promotes it).
      if (cb.status === 'pending' && commission.status !== 'pending' && commission.status !== 'reversed') {
        await promotePendingCashbackTx(tx, {
          userId: cb.userId,
          amountUsd: cb.cashbackUsd,
          referenceType: 'cashback_transaction',
          referenceId: String(cb.id),
          idempotencyKey: `ledger_cb_prom:${cb.id}`,
          description: `Cashback confirmed for commission #${commission.externalTxId}`,
        });
        const [promoted] = await tx
          .update(cashbackTransactions)
          .set({ status: 'available', confirmedAt: new Date() })
          .where(eq(cashbackTransactions.id, cb.id))
          .returning();
        // A commission first seen as pending never ran the referral block
        // at creation time, so create the referral reward now from the
        // stored platform revenue, exactly as the available-at-creation
        // path does. Idempotent: skipped if the reward already exists.
        const [promoUser] = await tx.select().from(users).where(eq(users.id, cb.userId));
        if (promoUser?.referredByUserId && promoUser.referredByUserId !== promoUser.id) {
          const [promoRefRow] = await tx
            .select()
            .from(referrals)
            .where(eq(referrals.referredUserId, promoUser.id));
          const promoRevenue = cb.platformRevenueUsd ?? '0.000000';
          if (promoRefRow && promoRefRow.status !== 'flagged' && cmpDec(promoRevenue, '0') > 0) {
            const [promoSetting] = await tx
              .select()
              .from(appSettings)
              .where(eq(appSettings.key, 'referral_reward_pct_of_platform_rev'));
            const promoReward = pctDec(promoRevenue, promoSetting?.value || '20');
            if (cmpDec(promoReward, '0') > 0) {
              const [existingReward] = await tx
                .select()
                .from(referralRewards)
                .where(eq(referralRewards.idempotencyKey, `ref_reward:${cb.id}`));
              if (!existingReward) {
                const [promoRefReward] = await tx
                  .insert(referralRewards)
                  .values({
                    referralId: promoRefRow.id,
                    referrerUserId: promoRefRow.referrerUserId,
                    referredUserId: promoUser.id,
                    cashbackTransactionId: cb.id,
                    rewardUsd: promoReward,
                    status: 'credited',
                    idempotencyKey: `ref_reward:${cb.id}`,
                  })
                  .returning();
                await creditWalletAvailableTx(tx, {
                  userId: promoRefRow.referrerUserId,
                  amountUsd: promoReward,
                  category: 'referral_reward',
                  referenceType: 'referral_reward',
                  referenceId: String(promoRefReward.id),
                  idempotencyKey: `ledger_ref:${promoRefReward.id}`,
                  description: `Referral reward from partner trader #${promoUser.id} (confirmed commission)`,
                  countAsLifetime: false,
                });
              }
            }
          }
        }
        await tx.insert(notifications).values({
          userId: cb.userId,
          title: 'Rebate Cashback Credited',
          body: `+$${cb.cashbackUsd} credited from confirmed commission #${commission.externalTxId}.`,
          category: 'rebate',
        });
        await syncUserVipTier(tx, cb.userId);
        return { processed: true, promoted: true, cashbackTransaction: promoted };
      }
      return { processed: false, reason: 'duplicate_cashback', cashbackTransaction: cb };
    }

    if (cmpDec(commission.commissionUsd, '0') <= 0) {
      return { processed: false, reason: 'non_positive_commission' };
    }

    // Find verified trading account belonging to partner network
    const acctRows = await tx
      .select()
      .from(tradingAccounts)
      .where(
        and(
          eq(tradingAccounts.brokerId, commission.brokerId),
          eq(tradingAccounts.accountNumber, commission.accountNumber)
        )
      );
    const account = acctRows[0];
    if (!account || account.status !== 'verified' || !account.partnerNetworkVerified) {
      return { processed: false, reason: 'unverified_or_ineligible_account' };
    }

    // Link tradingAccountId on commission if missing
    if (!commission.tradingAccountId) {
      await tx
        .update(brokerCommissions)
        .set({ tradingAccountId: account.id })
        .where(eq(brokerCommissions.id, commission.id));
    }

    const [user] = await tx.select().from(users).where(eq(users.id, account.userId));
    if (!user || user.isBanned) {
      return { processed: false, reason: 'user_ineligible' };
    }

    let membershipTier: string | null = null;
    let membershipBonusPct = '0.0000';
    if (user.membershipId) {
      const [mem] = await tx.select().from(memberships).where(eq(memberships.id, user.membershipId));
      if (mem) {
        membershipTier = mem.tier;
        membershipBonusPct = mem.cashbackBonusPct;
      }
    }

    const rule = await selectMatchingCashbackRule(tx, {
      brokerId: commission.brokerId,
      accountTypeId: account.accountTypeId,
      membershipTier,
      symbol: commission.symbol,
    });

    const tierBounds = await getVipTierRebateBoundsTx(tx, membershipTier);
    const modelApplied = rule?.model ?? 'commission_percentage';
    const hasExplicitOverrideRule = Boolean(
      rule && (rule.membershipTier || rule.instrument)
    );
    const baseRate =
      modelApplied === 'fixed_per_lot'
        ? rule?.rateValue ?? tierBounds.baseRebatePct
        : hasExplicitOverrideRule
        ? rule!.rateValue
        : tierBounds.baseRebatePct;

    let cashbackUsd = '0.000000';
    let effectiveRate = baseRate;

    const activeBoosterPct = await getActiveCashbackBoosterPct(tx, user.id);
    const tierMaxCapPct = tierBounds.maxWithBoosterPct;
    const maxCommissionCap = pctDec(commission.commissionUsd, tierMaxCapPct);

    if (modelApplied === 'fixed_per_lot') {
      const baseCashback = mulDec(commission.volumeLots, baseRate);
      const totalBonusPct = addDec(membershipBonusPct, activeBoosterPct);
      cashbackUsd =
        cmpDec(totalBonusPct, '0') > 0
          ? addDec(baseCashback, pctDec(baseCashback, totalBonusPct))
          : baseCashback;
      if (cmpDec(cashbackUsd, maxCommissionCap) > 0) {
        cashbackUsd = maxCommissionCap;
      }
    } else {
      // An explicit per-tier/instrument rule's rateValue IS the total
      // member share: the tier bonus must not stack on top of it, or a
      // rule set to 70% would silently pay 70% + bonus (e.g. 90% for
      // Gold). Only the promo booster stacks, capped at the tier max.
      // (The fixed-per-lot path below is different: its rate is $/lot,
      // so the tier bonus is a genuine multiplier there, not a
      // double-counted percentage.)
      effectiveRate = addDec(baseRate, activeBoosterPct);
      if (cmpDec(effectiveRate, tierMaxCapPct) > 0) {
        effectiveRate = tierMaxCapPct;
      }
      if (cmpDec(effectiveRate, '100.000000') > 0) {
        effectiveRate = '100.000000';
      }
      cashbackUsd = pctDec(commission.commissionUsd, effectiveRate);
    }

    // Hard guarantee: total member payout never exceeds received partner commission
    if (cmpDec(cashbackUsd, commission.commissionUsd) > 0) {
      cashbackUsd = commission.commissionUsd;
    }

    if (cmpDec(cashbackUsd, '0') <= 0) {
      return { processed: false, reason: 'zero_cashback' };
    }

    let platformRevenueUsd = subDec(commission.commissionUsd, cashbackUsd);

    // Single-level referral reward funded strictly from verified platform revenue
    let referralRewardUsd = '0.000000';
    let activeReferral: (typeof referrals.$inferSelect) | undefined;

    if (user.referredByUserId && user.referredByUserId !== user.id) {
      const [refRow] = await tx
        .select()
        .from(referrals)
        .where(eq(referrals.referredUserId, user.id));
      if (refRow && refRow.status !== 'flagged' && cmpDec(platformRevenueUsd, '0') > 0) {
        const [refSetting] = await tx
          .select()
          .from(appSettings)
          .where(eq(appSettings.key, 'referral_reward_pct_of_platform_rev'));
        const refPct = refSetting?.value || '20';
        const candidateReward = pctDec(platformRevenueUsd, refPct);
        if (cmpDec(candidateReward, '0') > 0 && cmpDec(platformRevenueUsd, candidateReward) >= 0) {
          referralRewardUsd = candidateReward;
          platformRevenueUsd = subDec(platformRevenueUsd, referralRewardUsd);
          activeReferral = refRow;
        }
      }
    }

    const cbStatus = commission.status === 'pending' ? 'pending' : 'available';

    const [createdCb] = await tx
      .insert(cashbackTransactions)
      .values({
        userId: user.id,
        tradingAccountId: account.id,
        brokerCommissionId: commission.id,
        cashbackRuleId: rule?.id ?? null,
        ruleVersion: rule?.version ?? 1,
        modelApplied,
        rateApplied: effectiveRate,
        volumeLots: commission.volumeLots,
        commissionUsd: commission.commissionUsd,
        cashbackUsd,
        platformRevenueUsd,
        status: cbStatus,
        idempotencyKey,
        confirmedAt: cbStatus === 'available' ? new Date() : null,
      })
      .returning();

    if (cbStatus === 'pending') {
      await creditWalletPendingTx(tx, {
        userId: user.id,
        amountUsd: cashbackUsd,
        referenceType: 'cashback_transaction',
        referenceId: String(createdCb.id),
        idempotencyKey: `ledger_cb_pend:${createdCb.id}`,
        description: `Pending cashback for ${account.accountNumber} (${commission.symbol} ${commission.volumeLots} lots)`,
      });
    } else {
      await creditWalletAvailableTx(tx, {
        userId: user.id,
        amountUsd: cashbackUsd,
        category: 'cashback_credit',
        referenceType: 'cashback_transaction',
        referenceId: String(createdCb.id),
        idempotencyKey: `ledger_cb_avail:${createdCb.id}`,
        description: `Cashback credited for ${account.accountNumber} (${commission.symbol}, ${commission.volumeLots} lots)`,
        countAsLifetime: true,
      });

      await tx.insert(notifications).values({
        userId: user.id,
        title: 'Rebate Cashback Credited',
        body: `+$${cashbackUsd} credited from account ${account.accountNumber} (${commission.symbol}).`,
        category: 'rebate',
      });

      if (activeReferral && cmpDec(referralRewardUsd, '0') > 0) {
        const [refReward] = await tx
          .insert(referralRewards)
          .values({
            referralId: activeReferral.id,
            referrerUserId: activeReferral.referrerUserId,
            referredUserId: user.id,
            cashbackTransactionId: createdCb.id,
            rewardUsd: referralRewardUsd,
            status: 'credited',
            idempotencyKey: `ref_reward:${createdCb.id}`,
          })
          .returning();

        await creditWalletAvailableTx(tx, {
          userId: activeReferral.referrerUserId,
          amountUsd: referralRewardUsd,
          category: 'referral_reward',
          referenceType: 'referral_reward',
          referenceId: String(refReward.id),
          idempotencyKey: `ledger_ref:${refReward.id}`,
          description: `Referral reward from partner trader #${user.id}`,
          countAsLifetime: false,
        });

        await tx
          .update(referrals)
          .set({ status: 'verified' })
          .where(eq(referrals.id, activeReferral.id));

        await tx.insert(notifications).values({
          userId: activeReferral.referrerUserId,
          title: 'Referral Reward Credited',
          body: `+$${referralRewardUsd} referral reward earned from verified partner trading activity.`,
          category: 'referral',
        });
      }

      // Automatically evaluate & upgrade VIP tier based on updated verified volume / lifetime cashback
      await syncUserVipTier(tx, user.id);
    }

    return { processed: true, cashbackTransaction: createdCb };
  });
}
