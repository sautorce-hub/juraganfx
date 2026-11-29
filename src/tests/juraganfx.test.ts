import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test_session_secret_min_32_characters_long';
process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_BOT_TOKEN_FOR_VERIFICATION';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import {
  aiUsageLogs,
  appSettings,
  articles,
  brokerCommissions,
  brokers,
  educationalQuizzes,
  marketCandles,
  membershipHistory,
  memberships,
  notificationQueue,
  rewardStoreItems,
  telegramCommunities,
  tradingAccounts,
  tradingSignals,
  users,
  wallets,
} from '../db/schema.ts';
import { eq } from 'drizzle-orm';
import { createExpressApp } from '../server/app.ts';
import { generateMarketOutlook, generateNewsBriefingAnalysis } from '../server/services/aiAnalysis.ts';
import { simulateStrategyBacktest } from '../server/services/backtester.ts';
import { commitPartnerReportImport } from '../server/services/brokers/importService.ts';
import { processVerifiedBrokerCommission } from '../server/services/cashbackEngine.ts';
import { getCommunitiesForUser } from '../server/services/community.ts';
import {
  cancelAndRefundRedemption,
  claimMissionReward,
  completeArticleReading,
  getActiveCashbackBoosterPct,
  getRewardsOverview,
  getUserVipSummary,
  hasActiveVipSignalAccess,
  performDailyCheckin,
  redeemStoreItem,
  runMembershipAndRewardLifecycle,
  submitEducationalQuiz,
  syncUserVipTier,
  trackShareMission,
} from '../server/services/gamification.ts';
import { computeIndicatorSnapshot, OhlcvBar } from '../server/services/indicators.ts';
import { submitWithdrawalRequest, transitionWithdrawalStatus } from '../server/services/ledger.ts';
import { evaluateStrategyModule, validateSignalCandidate } from '../server/services/signalEngine.ts';
import { evaluateSignalLifecycleTick } from '../server/services/signalMonitor.ts';
import { enqueueNotification, processNotificationQueue, upsertTelegramUser, verifyTelegramInitData } from '../server/services/telegram.ts';
import {
  createJournalEntry,
  getAndEvaluateRiskGuardian,
  getUserJournalDashboard,
  parseAndImportJournalFile,
} from '../server/services/tradingJournal.ts';
import {
  deleteVipChatMessage,
  getVipChatRoomsForUser,
  getVipRoomMessages,
  postVipChatMessage,
} from '../server/services/vipChat.ts';
import {
  DEFAULT_REBATE_CONFIG,
  calculateRebateEstimate,
  findAccountCommissionRule,
  getDefaultPartnerRateUsdPerLot,
} from '../lib/rebateCatalog.ts';
import { getRebateSystemConfig, saveRebateSystemConfig } from '../server/services/rebateConfig.ts';
import { addDec, cmpDec, pctDec, subDec } from '../server/utils/decimal.ts';

function buildSignedInitData(userObj: Record<string, unknown>, botToken: string, authDateOffsetSec = 0, startParam?: string) {
  const authDate = Math.floor(Date.now() / 1000) + authDateOffsetSec;
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('user', JSON.stringify(userObj));
  if (startParam) params.set('start_param', startParam);

  const pairs: string[] = [];
  params.forEach((v, k) => pairs.push(`${k}=${v}`));
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

describe('Juragan FX End-to-End Financial, Auth & Integration Tests', () => {
  beforeAll(async () => {
    await bootstrapDatabase();
  });

  it('verifies valid Telegram initData signature and rejects tampered or expired payloads', () => {
    const token = process.env.TELEGRAM_BOT_TOKEN!;
    const validRaw = buildSignedInitData(
      { id: 99001122, first_name: 'Budi', username: 'budi_fx' },
      token
    );
    const verified = verifyTelegramInitData(validRaw, token);
    expect(verified.user.id).toBe('99001122');
    expect(verified.user.first_name).toBe('Budi');

    // Tampered
    const tampered = validRaw.replace('Budi', 'Hacker');
    expect(() => verifyTelegramInitData(tampered, token)).toThrow();

    // Expired (> 24h)
    const expiredRaw = buildSignedInitData(
      { id: 99001122, first_name: 'Budi' },
      token,
      -90000
    );
    expect(() => verifyTelegramInitData(expiredRaw, token)).toThrow();
  });

  it('registers Telegram users with zero wallet, syncs profile updates, enforces single-level referral attribution, and blocks duplicate accounts/self-referral', async () => {
    const { user: referrer, isNew: refIsNew } = await upsertTelegramUser({
      id: '100001',
      first_name: 'Referrer',
      username: 'ref_one',
    });
    expect(refIsNew).toBe(true);
    const [refWallet] = await db.select().from(wallets).where(eq(wallets.userId, referrer.id));
    expect(Number(refWallet.availableBalance)).toBe(0);

    // Self-referral ignored on existing user
    const { user: selfAttempt, isNew: selfIsNew } = await upsertTelegramUser(
      { id: '100001', first_name: 'Referrer Updated', last_name: 'Pro', username: 'ref_one_new', photo_url: 'https://t.me/i/userpic/320/ref.jpg' },
      `ref_${referrer.referralCode}`
    );
    expect(selfIsNew).toBe(false);
    expect(selfAttempt.id).toBe(referrer.id);
    expect(selfAttempt.referredByUserId).toBeNull();
    expect(selfAttempt.firstName).toBe('Referrer Updated');
    expect(selfAttempt.lastName).toBe('Pro');
    expect(selfAttempt.username).toBe('ref_one_new');
    expect(selfAttempt.photoUrl).toBe('https://t.me/i/userpic/320/ref.jpg');

    // Valid referred user via start_param
    const { user: invited, isNew: invIsNew } = await upsertTelegramUser(
      { id: '100002', first_name: 'Invited', username: 'invited_two' },
      `ref_${referrer.referralCode}`
    );
    expect(invIsNew).toBe(true);
    expect(invited.referredByUserId).toBe(referrer.id);

    // Re-login with different start_param must not overwrite original referral attribution
    const { user: invitedAgain, isNew: invAgainIsNew } = await upsertTelegramUser(
      { id: '100002', first_name: 'Invited Synced', username: 'invited_two' },
      'ref_OTHERCODE'
    );
    expect(invAgainIsNew).toBe(false);
    expect(invitedAgain.id).toBe(invited.id);
    expect(invitedAgain.referredByUserId).toBe(referrer.id);
  });

  it('enforces exact BigInt fixed-point decimal math without floating point errors', () => {
    expect(addDec('0.100000', '0.200000')).toBe('0.300000');
    expect(subDec('100.000000', '33.333333')).toBe('66.666667');
    expect(pctDec('100.000000', '75.000000')).toBe('75.000000');
    expect(cmpDec('10.000001', '10.000000')).toBe(1);
  });

  it('prevents duplicate trading account claims across users and handles CSV/XLSX import + cashback + referral + reversal', async () => {
    const [u1] = await db.select().from(users).where(eq(users.telegramId, '100001'));
    const [u2] = await db.select().from(users).where(eq(users.telegramId, '100002'));
    const [hfm] = await db.select().from(brokers).where(eq(brokers.code, 'hfm'));

    // Register verified account for invited user u2
    const [acct] = await db
      .insert(tradingAccounts)
      .values({
        userId: u2.id,
        brokerId: hfm.id,
        accountNumber: 'HFM88001234',
        platform: 'MT5',
        accountTypeName: 'Premium',
        accountCurrency: 'USD',
        status: 'verified',
        partnerNetworkVerified: true,
      })
      .returning();

    // Duplicate claim by u1 must fail unique constraint
    await expect(
      db.insert(tradingAccounts).values({
        userId: u1.id,
        brokerId: hfm.id,
        accountNumber: 'HFM88001234',
        platform: 'MT5',
        accountTypeName: 'Premium',
        accountCurrency: 'USD',
      })
    ).rejects.toThrow();

    // Build CSV report with 1 valid row, 1 duplicate row, 1 unverified account row
    const ws = XLSX.utils.json_to_sheet([
      { Account: 'HFM88001234', Ticket: 'TX-HFM-1001', Symbol: 'XAU/USD', Lots: '2.00', Commission: '20.00', Date: '2026-11-28' },
      { Account: 'HFM88001234', Ticket: 'TX-HFM-1001', Symbol: 'XAU/USD', Lots: '2.00', Commission: '20.00', Date: '2026-11-28' },
      { Account: 'UNVERIFIED999', Ticket: 'TX-HFM-1002', Symbol: 'EUR/USD', Lots: '1.00', Commission: '10.00', Date: '2026-11-28' },
    ]);
    const csvBuf = Buffer.from(XLSX.utils.sheet_to_csv(ws), 'utf8');

    const job = await commitPartnerReportImport({
      brokerCode: 'hfm',
      fileName: 'hfm-report.csv',
      buffer: csvBuf,
      mapping: {
        accountNumber: 'Account',
        externalTxId: 'Ticket',
        symbol: 'Symbol',
        volumeLots: 'Lots',
        commissionUsd: 'Commission',
        periodDate: 'Date',
      },
      adminId: 1,
    });

    expect(job.processedRows).toBe(1);
    expect(job.skippedRows).toBe(1);
    expect(job.failedRows).toBe(1);

    // u2 (Bronze) should have received 50% of $20 = $10.00
    const [w2] = await db.select().from(wallets).where(eq(wallets.userId, u2.id));
    expect(Number(w2.availableBalance)).toBeCloseTo(10.0, 4);

    // u1 (referrer) should have received 20% of platform revenue ($10.00 * 20% = $2.00)
    const [w1] = await db.select().from(wallets).where(eq(wallets.userId, u1.id));
    expect(Number(w1.availableBalance)).toBeCloseTo(2.0, 4);

    // Test commission reversal
    const [comm] = await db
      .select()
      .from(brokerCommissions)
      .where(eq(brokerCommissions.externalTxId, 'TX-HFM-1001'));
    await db
      .update(brokerCommissions)
      .set({ status: 'reversed' })
      .where(eq(brokerCommissions.id, comm.id));
    const revRes = await processVerifiedBrokerCommission(comm.id);
    expect(revRes.reversed).toBe(true);

    const [w2AfterRev] = await db.select().from(wallets).where(eq(wallets.userId, u2.id));
    expect(Number(w2AfterRev.availableBalance)).toBeCloseTo(0.0, 4);
    expect(acct.id).toBeGreaterThan(0);
  });

  it('prevents concurrent withdrawal double-spend, releases funds on rejection, and enforces TX reference on completion', async () => {
    const { user: trader } = await upsertTelegramUser({
      id: '100003',
      first_name: 'Withdrawer',
    });
    await db
      .update(wallets)
      .set({ availableBalance: '50.000000', lifetimeCashback: '50.000000' })
      .where(eq(wallets.userId, trader.id));

    // Concurrent two $40 withdrawal requests against $50 balance
    const p1 = submitWithdrawalRequest({
      userId: trader.id,
      paymentMethodId: 1,
      accountHolderName: 'Withdrawer',
      accountNumber: '1234567890',
      bankOrNetwork: 'Bank BCA',
      amountUsd: '40.000000',
      usdToIdrRate: '16000.000000',
      highRiskThresholdUsd: '1000.000000',
      idempotencyKey: 'wd_conc_1',
    });
    const p2 = submitWithdrawalRequest({
      userId: trader.id,
      paymentMethodId: 1,
      accountHolderName: 'Withdrawer',
      accountNumber: '1234567890',
      bankOrNetwork: 'Bank BCA',
      amountUsd: '40.000000',
      usdToIdrRate: '16000.000000',
      highRiskThresholdUsd: '1000.000000',
      idempotencyKey: 'wd_conc_2',
    });

    const settled = await Promise.allSettled([p1, p2]);
    const fulfilled = settled.filter((s) => s.status === 'fulfilled');
    const rejected = settled.filter((s) => s.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);

    const createdWd = (fulfilled[0] as PromiseFulfilledResult<{ withdrawal: { id: number } }>).value.withdrawal;

    // Completing without txReference must fail
    await expect(
      transitionWithdrawalStatus({
        withdrawalId: createdWd.id,
        toStatus: 'completed',
        adminId: 1,
      })
    ).rejects.toThrow();

    // Rejecting must release $40 back to availableBalance
    const rejectedWd = await transitionWithdrawalStatus({
      withdrawalId: createdWd.id,
      toStatus: 'rejected',
      adminId: 1,
      note: 'Test release',
    });
    expect(rejectedWd.status).toBe('rejected');

    const [walletAfter] = await db.select().from(wallets).where(eq(wallets.userId, trader.id));
    expect(Number(walletAfter.availableBalance)).toBeCloseTo(50.0, 4);
    expect(Number(walletAfter.reservedBalance)).toBeCloseTo(0.0, 4);
  });

  it('rejects unauthenticated requests, removes member email/password auth, supports Telegram auto-auth & optional contacts, and isolates dev preview', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);

      // Public auth config must expose non-secret fields and never expose TELEGRAM_BOT_TOKEN
      const cfgRes = await fetch(`${baseUrl}/api/auth/config`);
      expect(cfgRes.status).toBe(200);
      const cfgText = await cfgRes.text();
      expect(cfgText).not.toContain(process.env.TELEGRAM_BOT_TOKEN!);
      const cfgJson = JSON.parse(cfgText) as { devPreviewEnabled: boolean };
      expect(cfgJson.devPreviewEnabled).toBe(true);

      // Legacy manual browser auth endpoints must be removed
      const legacyReg = await fetch(`${baseUrl}/api/auth/browser/register`, { method: 'POST' });
      expect(legacyReg.status).toBe(404);
      const legacyLogin = await fetch(`${baseUrl}/api/auth/browser/login`, { method: 'POST' });
      expect(legacyLogin.status).toBe(404);

      const unauthWallet = await fetch(`${baseUrl}/api/wallet`);
      expect(unauthWallet.status).toBe(401);

      const unauthAdmin = await fetch(`${baseUrl}/api/admin/overview`);
      expect(unauthAdmin.status).toBe(401);

      const token = process.env.TELEGRAM_BOT_TOKEN!;
      const validRaw = buildSignedInitData(
        { id: 77889900, first_name: 'ApiTrader', last_name: 'FX', username: 'api_trader' },
        token
      );
      const authRes = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initData: validRaw }),
      });
      expect(authRes.status).toBe(200);
      const authData = (await authRes.json()) as { token: string; user: { telegramId: string; email: string | null; phone: string | null } };
      expect(authData.token).toBeTruthy();
      expect(authData.user.telegramId).toBe('77889900');

      const authedWallet = await fetch(`${baseUrl}/api/wallet`, {
        headers: { Authorization: `Bearer ${authData.token}` },
      });
      expect(authedWallet.status).toBe(200);

      // Optional email & phone can be updated later in Profile settings
      const contactRes = await fetch(`${baseUrl}/api/profile/contact`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authData.token}`,
        },
        body: JSON.stringify({ email: 'apitrader@example.com', phone: '+628123456789' }),
      });
      expect(contactRes.status).toBe(200);
      const contactJson = (await contactRes.json()) as { user: { email: string; phone: string } };
      expect(contactJson.user.email).toBe('apitrader@example.com');
      expect(contactJson.user.phone).toBe('+628123456789');

      // Development preview works in non-prod and blocks financial mutations
      const previewRes = await fetch(`${baseUrl}/api/auth/dev-preview`, { method: 'POST' });
      expect(previewRes.status).toBe(200);
      const previewData = (await previewRes.json()) as { token: string; isDevPreview: boolean };
      expect(previewData.isDevPreview).toBe(true);

      const previewDash = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { Authorization: `Bearer ${previewData.token}` },
      });
      expect(previewDash.status).toBe(200);
      const previewDashJson = (await previewDash.json()) as { isDevPreview: boolean; wallet: { availableBalance: string } };
      expect(previewDashJson.isDevPreview).toBe(true);
      expect(Number(previewDashJson.wallet.availableBalance)).toBe(0);

      const previewWithdraw = await fetch(`${baseUrl}/api/withdrawals`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${previewData.token}`,
        },
        body: JSON.stringify({
          paymentMethodId: 1,
          accountHolderName: 'Preview',
          accountNumber: '12345',
          bankOrNetwork: 'BCA',
          amountUsd: '10.00',
        }),
      });
      expect(previewWithdraw.status).toBe(403);

      // Dev preview must be strictly disabled when NODE_ENV === 'production'
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const prodPreview = await fetch(`${baseUrl}/api/auth/dev-preview`, { method: 'POST' });
        expect(prodPreview.status).toBe(403);
        const prodDash = await fetch(`${baseUrl}/api/dashboard`, {
          headers: { Authorization: `Bearer ${previewData.token}` },
        });
        expect(prodDash.status).toBe(401);
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('auto-upgrades VIP across 4 tiers (Bronze -> Silver -> Gold -> Platinum) and respects manual admin override', async () => {
    const activeTiers = await db.select().from(memberships).where(eq(memberships.isActive, true));
    expect(activeTiers.map((t) => t.tier).sort()).toEqual(['bronze', 'gold', 'platinum', 'silver']);

    const { user: vipTrader } = await upsertTelegramUser({
      id: '200001',
      first_name: 'VipTrader',
      username: 'vip_trader',
    });

    const initialVip = await getUserVipSummary(db, vipTrader.id);
    expect(initialVip.currentTier.tier).toBe('bronze');
    expect(initialVip.nextTier?.tier).toBe('silver');

    const [exness] = await db.select().from(brokers).where(eq(brokers.code, 'exness'));
    const [acct] = await db
      .insert(tradingAccounts)
      .values({
        userId: vipTrader.id,
        brokerId: exness.id,
        accountNumber: 'EXN99001122',
        platform: 'MT5',
        accountTypeName: 'Standard',
        accountCurrency: 'USD',
        status: 'verified',
        partnerNetworkVerified: true,
      })
      .returning();

    // Credit a verified 12-lot commission -> qualifies for Silver (>= 10 lots)
    const [commSilver] = await db
      .insert(brokerCommissions)
      .values({
        brokerId: exness.id,
        externalTxId: 'VIP-LOT-SILVER-1',
        accountNumber: acct.accountNumber,
        tradingAccountId: acct.id,
        symbol: 'XAU/USD',
        volumeLots: '12.000000',
        commissionUsd: '40.000000',
        status: 'confirmed',
        periodDate: '2026-11-28',
        sourceType: 'api',
      })
      .returning();

    await processVerifiedBrokerCommission(commSilver.id);
    const silverVip = await getUserVipSummary(db, vipTrader.id);
    expect(silverVip.currentTier.tier).toBe('silver');
    expect(Number(silverVip.verifiedLots)).toBeCloseTo(12.0, 2);

    // Credit 40 more lots (total 52 lots) -> qualifies for Gold (>= 50 lots) & VIP Signal access
    const [commGold] = await db
      .insert(brokerCommissions)
      .values({
        brokerId: exness.id,
        externalTxId: 'VIP-LOT-GOLD-1',
        accountNumber: acct.accountNumber,
        tradingAccountId: acct.id,
        symbol: 'EUR/USD',
        volumeLots: '40.000000',
        commissionUsd: '100.000000',
        status: 'confirmed',
        periodDate: '2026-11-28',
        sourceType: 'api',
      })
      .returning();

    await processVerifiedBrokerCommission(commGold.id);
    const goldVip = await getUserVipSummary(db, vipTrader.id);
    expect(goldVip.currentTier.tier).toBe('gold');
    expect(await hasActiveVipSignalAccess(db, vipTrader.id)).toBe(true);

    // Manual override to Platinum
    const platinumTier = activeTiers.find((t) => t.tier === 'platinum')!;
    await db
      .update(users)
      .set({ membershipId: platinumTier.id, vipOverrideManual: true })
      .where(eq(users.id, vipTrader.id));

    const manualSync = await syncUserVipTier(db, vipTrader.id);
    expect(manualSync?.tier.tier).toBe('platinum');

    // Disable manual override -> reverts automatically to Gold based on 52 lots
    await db.update(users).set({ vipOverrideManual: false }).where(eq(users.id, vipTrader.id));
    const autoRevert = await syncUserVipTier(db, vipTrader.id);
    expect(autoRevert?.tier.tier).toBe('gold');
  });

  it('handles 7-day check-in streak, interactive missions, VIP signal gating, cashback booster, and wallet USD redemption', async () => {
    const { user: gamer } = await upsertTelegramUser({
      id: '200002',
      first_name: 'RewardGamer',
      username: 'reward_gamer',
    });

    // 1. Daily check-in Day 1 awards 15 pts and blocks duplicate check-in same day
    const checkinRes = await performDailyCheckin(gamer.id);
    expect(checkinRes.checkin.streakDay).toBe(1);
    expect(checkinRes.checkin.pointsAwarded).toBe(15);
    expect(checkinRes.overview.checkin.todayClaimed).toBe(true);
    await expect(performDailyCheckin(gamer.id)).rejects.toThrow();

    // 2. Track & Claim share_mini_app mission (+75 pts)
    await trackShareMission(gamer.id, 'share_mini_app');
    const claimShare = await claimMissionReward(gamer.id, 'share_mini_app');
    expect(claimShare.claimedPoints).toBe(75);
    expect(claimShare.overview.pointsBalance).toBe(90);
    await expect(claimMissionReward(gamer.id, 'share_mini_app')).rejects.toThrow();

    // 3. Grant user sufficient points to test all Reward Store redemptions (VIP voucher, Booster, Wallet USD)
    await db.update(users).set({ rewardPointsBalance: 2000, rewardPointsLifetime: 2000 }).where(eq(users.id, gamer.id));

    // Seed a VIP-only signal and verify gating before and after voucher redemption
    await db.insert(tradingSignals).values({
      instrument: 'XAU/USD',
      direction: 'BUY',
      entryRange: '2640.00 - 2642.00',
      stopLoss: '2632.00',
      tp1: '2655.00',
      analysis: 'VIP institutional demand zone',
      status: 'active',
      vipOnly: true,
    });

    expect(await hasActiveVipSignalAccess(db, gamer.id)).toBe(false);

    const storeItems = await db.select().from(rewardStoreItems);
    const vipVoucher = storeItems.find((i) => i.code === 'vip_signal_7d')!;
    const booster3 = storeItems.find((i) => i.code === 'booster_3_3d')!;
    const usd2 = storeItems.find((i) => i.code === 'wallet_usd_2')!;

    await redeemStoreItem(gamer.id, vipVoucher.id);
    expect(await hasActiveVipSignalAccess(db, gamer.id)).toBe(true);

    // Check /api/signals over HTTP unlocks vipOnly signal entryRange for gamer
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const rawInit = buildSignedInitData(
        { id: 200002, first_name: 'RewardGamer', username: 'reward_gamer' },
        process.env.TELEGRAM_BOT_TOKEN!
      );
      const authRes = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initData: rawInit }),
      });
      const { token } = (await authRes.json()) as { token: string };

      const sigRes = await fetch(`${baseUrl}/api/signals`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(sigRes.status).toBe(200);
      const sigJson = (await sigRes.json()) as { vipSignalAccess: boolean; signals: Array<{ vipOnly: boolean; locked?: boolean; entryRange: string }> };
      expect(sigJson.vipSignalAccess).toBe(true);
      const vipSig = sigJson.signals.find((s) => s.vipOnly);
      expect(vipSig?.locked).toBe(false);
      expect(vipSig?.entryRange).toBe('2640.00 - 2642.00');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }

    // Redeem Cashback Booster (+3%) & verify active booster applies to commission
    await redeemStoreItem(gamer.id, booster3.id);
    expect(Number(await getActiveCashbackBoosterPct(db, gamer.id))).toBeCloseTo(3.0, 2);

    const [hfm] = await db.select().from(brokers).where(eq(brokers.code, 'hfm'));
    const [gamerAcct] = await db
      .insert(tradingAccounts)
      .values({
        userId: gamer.id,
        brokerId: hfm.id,
        accountNumber: 'HFM77009911',
        platform: 'MT5',
        accountTypeName: 'Standard',
        accountCurrency: 'USD',
        status: 'verified',
        partnerNetworkVerified: true,
      })
      .returning();

    const [commBoost] = await db
      .insert(brokerCommissions)
      .values({
        brokerId: hfm.id,
        externalTxId: 'BOOST-TX-1',
        accountNumber: gamerAcct.accountNumber,
        tradingAccountId: gamerAcct.id,
        symbol: 'XAU/USD',
        volumeLots: '1.000000',
        commissionUsd: '100.000000',
        status: 'confirmed',
        periodDate: '2026-11-28',
        sourceType: 'api',
      })
      .returning();

    await processVerifiedBrokerCommission(commBoost.id);
    // Bronze base 50% + 3% booster = $53.00 cashback (under Bronze max 65%)
    const [walletAfterBoost] = await db.select().from(wallets).where(eq(wallets.userId, gamer.id));
    expect(Number(walletAfterBoost.availableBalance)).toBeCloseTo(53.0, 4);

    // Cash conversion item must be rejected by default when enable_points_cash_conversion is false
    await expect(redeemStoreItem(gamer.id, usd2.id)).rejects.toThrow();

    // Explicitly enable cash conversion setting & store item as administrator + meet minMembershipTier (Gold) -> redeems $2 to wallet
    const [goldTier] = await db.select().from(memberships).where(eq(memberships.tier, 'gold'));
    await db.update(users).set({ membershipId: goldTier.id, vipOverrideManual: true }).where(eq(users.id, gamer.id));
    await db
      .update(appSettings)
      .set({ value: 'true' })
      .where(eq(appSettings.key, 'enable_points_cash_conversion'));
    await db
      .update(rewardStoreItems)
      .set({ isActive: true })
      .where(eq(rewardStoreItems.id, usd2.id));

    await redeemStoreItem(gamer.id, usd2.id);
    const [walletAfterUsd] = await db.select().from(wallets).where(eq(wallets.userId, gamer.id));
    expect(Number(walletAfterUsd.availableBalance)).toBeCloseTo(55.0, 4);

    // Restore non-cash default for subsequent tests
    await db
      .update(appSettings)
      .set({ value: 'false' })
      .where(eq(appSettings.key, 'enable_points_cash_conversion'));
    await db
      .update(rewardStoreItems)
      .set({ isActive: false })
      .where(eq(rewardStoreItems.id, usd2.id));

    const rewardsState = await getRewardsOverview(db, gamer.id);
    expect(rewardsState.activeBoosters.length).toBeGreaterThanOrEqual(2);
    expect(rewardsState.recentRedemptions.length).toBe(3);
  });

  it('enforces Platinum VIP rules, membership expiration downgrade, membership_history, and backend 403 permission gates', async () => {
    const { user: bronzeUser } = await upsertTelegramUser({
      id: '300001',
      first_name: 'BronzeGate',
      username: 'bronze_gate',
    });
    const { user: platinumUser } = await upsertTelegramUser({
      id: '300002',
      first_name: 'PlatinumVip',
      username: 'platinum_vip',
    });

    const [platinumTier] = await db.select().from(memberships).where(eq(memberships.tier, 'platinum'));
    const [bronzeTier] = await db.select().from(memberships).where(eq(memberships.tier, 'bronze'));
    expect(platinumTier).toBeTruthy();

    // Grant expired temporary Platinum override -> runMembershipAndRewardLifecycle downgrades to Bronze & logs membership_history
    await db
      .update(users)
      .set({
        membershipId: platinumTier.id,
        vipOverrideManual: true,
        membershipExpiresAt: new Date(Date.now() - 60_000),
      })
      .where(eq(users.id, bronzeUser.id));

    await runMembershipAndRewardLifecycle();
    const [afterExp] = await db.select().from(users).where(eq(users.id, bronzeUser.id));
    expect(afterExp.membershipId).toBe(bronzeTier.id);

    const histRows = await db.select().from(membershipHistory).where(eq(membershipHistory.userId, bronzeUser.id));
    expect(histRows.length).toBeGreaterThanOrEqual(1);

    // Grant permanent Platinum override to platinumUser
    await db
      .update(users)
      .set({
        membershipId: platinumTier.id,
        vipOverrideManual: true,
        membershipExpiresAt: null,
      })
      .where(eq(users.id, platinumUser.id));

    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const bronzeAuth = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 300001, first_name: 'BronzeGate', username: 'bronze_gate' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);

      const platinumAuth = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 300002, first_name: 'PlatinumVip', username: 'platinum_vip' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);

      // Bronze user must receive HTTP 403 on Gold+ scanner and Platinum Smart Journal
      const bronzeScanner = await fetch(`${baseUrl}/api/scanner`, {
        headers: { Authorization: `Bearer ${bronzeAuth.token}` },
      });
      expect(bronzeScanner.status).toBe(403);

      const bronzeJournal = await fetch(`${baseUrl}/api/journal`, {
        headers: { Authorization: `Bearer ${bronzeAuth.token}` },
      });
      expect(bronzeJournal.status).toBe(403);

      // Platinum VIP user gets 200 on both scanner and Smart Journal
      const platinumScanner = await fetch(`${baseUrl}/api/scanner`, {
        headers: { Authorization: `Bearer ${platinumAuth.token}` },
      });
      expect(platinumScanner.status).toBe(200);

      const platinumJournal = await fetch(`${baseUrl}/api/journal`, {
        headers: { Authorization: `Bearer ${platinumAuth.token}` },
      });
      expect(platinumJournal.status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('computes technical indicators, enforces NO_TRADE when invalid, evaluates lifecycle MFE/MAE & outcome_uncertain, and exports performance CSV', async () => {
    // Insufficient bars -> null snapshot
    expect(computeIndicatorSnapshot([])).toBeNull();

    // Generate trending synthetic bars for mathematical validation
    const baseTime = Math.floor(Date.now() / 1000) - 250 * 3600;
    const trendingBars: OhlcvBar[] = Array.from({ length: 220 }, (_, i) => {
      const open = 2000 + i * 1.4 + Math.sin(i * 0.25) * 0.8;
      const close = open + 1.1;
      return {
        time: baseTime + i * 3600,
        open,
        high: close + 0.9,
        low: open - 0.7,
        close,
        volume: 1000 + i * 5,
      };
    });

    const snap = computeIndicatorSnapshot(trendingBars)!;
    expect(snap).not.toBeNull();
    expect(snap.ema9!).toBeGreaterThan(snap.ema20!);
    expect(snap.ema20!).toBeGreaterThan(snap.ema50!);
    expect(snap.rsi14!).toBeGreaterThan(50);
    expect(snap.atr14!).toBeGreaterThan(0);

    // Strict NO_TRADE when market is flat/ranging
    const flatBars: OhlcvBar[] = Array.from({ length: 80 }, (_, i) => ({
      time: baseTime + i * 3600,
      open: 1.1,
      high: 1.1002,
      low: 1.0998,
      close: 1.1,
      volume: 100,
    }));
    const flatSnap = computeIndicatorSnapshot(flatBars)!;
    const flatEval = evaluateStrategyModule('trend_following', flatBars, flatSnap, null, 5);
    expect(flatEval.decision).toBe('NO_TRADE');

    // Validation catches high-impact news blackout
    const candidate = evaluateStrategyModule('trend_following', trendingBars, snap, 'bullish', 2);
    const blocked = validateSignalCandidate({
      candidate: candidate.decision === 'NO_TRADE' ? {
        ...candidate,
        decision: 'BUY',
        entryMin: 2300,
        entryMax: 2302,
        stopLoss: 2290,
        tp1: 2325,
        tp2: 2340,
        tp3: 2360,
        riskReward: 2.5,
        scoreBreakdown: { trendScore: 25, momentumScore: 20, structureScore: 20, volatilityScore: 10, candlestickScore: 5 },
      } : candidate,
      snap,
      bars: trendingBars,
      timeframe: 'H1',
      sessionRule: '24_7',
      spreadTypicalPips: 1.5,
      pipSize: 0.01,
      minRiskReward: 1.5,
      minConfluenceScore: 60,
      maxVolatilityAtrPct: 5,
      hasActiveDuplicate: false,
      upcomingHighImpactEventTitle: 'US Non-Farm Payrolls',
      now: new Date(trendingBars[trendingBars.length - 1].time * 1000 + 60_000),
    });
    expect(blocked.passed).toBe(false);
    expect(blocked.reasons.some((r) => r.includes('High-impact'))).toBe(true);

    // Lifecycle monitor: outcome_uncertain when both SL & TP1 hit in a single OHLC bar
    const sigTime = new Date(Date.now() - 3600_000);
    const [ambigSignal] = await db
      .insert(tradingSignals)
      .values({
        instrument: 'EUR/USD',
        direction: 'BUY',
        timeframe: 'M15',
        entryRange: '1.10000 - 1.10050',
        entryMin: '1.100000',
        entryMax: '1.100500',
        stopLoss: '1.09500',
        stopLossNum: '1.095000',
        tp1: '1.10500',
        tp1Num: '1.105000',
        analysis: 'Lifecycle ambiguity verification',
        status: 'active',
        approvalStatus: 'approved',
        publishedAt: sigTime,
      })
      .returning();

    await db.insert(marketCandles).values({
      symbol: 'EUR/USD',
      timeframe: 'M15',
      openTime: new Date(sigTime.getTime() + 60_000),
      open: '1.100200',
      high: '1.107000',
      low: '1.093000',
      close: '1.101000',
      isClosed: true,
      source: 'test_fixture',
    });

    await evaluateSignalLifecycleTick();
    const [updatedAmbig] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, ambigSignal.id));
    expect(updatedAmbig.status).toBe('outcome_uncertain');

    // Verify CSV performance export endpoint
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const authRes = await fetch(`http://127.0.0.1:${addr.port}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 300002, first_name: 'PlatinumVip', username: 'platinum_vip' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);

      const csvRes = await fetch(`http://127.0.0.1:${addr.port}/api/signals/performance?format=csv`, {
        headers: { Authorization: `Bearer ${authRes.token}` },
      });
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers.get('content-type')).toContain('text/csv');
      const csvText = await csvRes.text();
      expect(csvText).toContain('Instrument');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('runs zero-lookahead walk-forward backtester applying spread, commission, and slippage costs', () => {
    const startSec = Math.floor(Date.now() / 1000) - 180 * 3600;
    const bars: OhlcvBar[] = Array.from({ length: 160 }, (_, i) => {
      const wave = i < 90 ? 1.1 + i * 0.0007 : 1.163 - (i - 90) * 0.0005;
      return {
        time: startSec + i * 3600,
        open: wave,
        high: wave + 0.0018,
        low: wave - 0.0012,
        close: wave + 0.0005,
        volume: 500,
      };
    });

    const res = simulateStrategyBacktest({
      bars,
      strategyCode: 'trend_following',
      decimals: 5,
      pipSize: 0.0001,
      contractSize: 100000,
      initialCapital: 10000,
      riskPerTradePct: 1,
      spreadPips: 1.5,
      commissionPerLot: 7,
      slippagePips: 0.3,
      inSampleRatioPct: 70,
    });

    expect(res.metrics.initialCapital).toBe(10000);
    expect(res.metrics.inSample).toBeDefined();
    expect(res.metrics.outOfSample).toBeDefined();
    expect(res.metrics.disclaimer).toContain('does not guarantee');
    expect(res.equityCurve.length).toBeGreaterThanOrEqual(1);
  });

  it('falls back deterministically for AI analysis with risk disclosure and logs ai_usage_logs', async () => {
    const prevGem = process.env.GEMINI_API_KEY;
    const prevOpen = process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;

    try {
      const outlook = await generateMarketOutlook({
        userId: null,
        language: 'en',
        instrumentsSummary: [
          { symbol: 'XAU/USD', price: '2650.00', trend: 'bullish', rsi14: 61.5 },
        ],
        upcomingEvents: [
          { title: 'US CPI YoY', currency: 'USD', impact: 'high', eventTime: new Date().toISOString() },
        ],
      });

      expect(outlook.isAiGenerated).toBe(false);
      expect(outlook.fallbackRuleBased).toBe(true);
      expect(outlook.provider).toBe('rule_based');
      expect(outlook.riskDisclosure).toContain('Risk Disclosure');

      const newsBrief = await generateNewsBriefingAnalysis({
        userId: null,
        language: 'id',
        events: [
          {
            title: 'FOMC Rate Decision',
            currency: 'USD',
            impact: 'high',
            eventTime: new Date().toISOString(),
            forecastValue: '4.50%',
            previousValue: '4.75%',
            actualValue: null,
          },
        ],
      });
      expect(newsBrief.fallbackRuleBased).toBe(true);
      expect(newsBrief.riskDisclosure).toContain('Catatan Kepatuhan');

      const logs = await db.select().from(aiUsageLogs);
      expect(logs.some((l) => l.status === 'fallback')).toBe(true);
    } finally {
      if (prevGem) process.env.GEMINI_API_KEY = prevGem;
      if (prevOpen) process.env.OPENAI_API_KEY = prevOpen;
    }
  });

  it('supports Smart Journal creation, CSV/MT4 import with ticket deduplication, and Risk Guardian breach warnings', async () => {
    const { user: jTrader } = await upsertTelegramUser({
      id: '300003',
      first_name: 'JournalPro',
      username: 'journal_pro',
    });

    await createJournalEntry(jTrader.id, {
      symbol: 'XAU/USD',
      direction: 'BUY',
      lotSize: 0.2,
      entryPrice: 2640,
      exitPrice: 2630,
      stopLoss: 2630,
      takeProfit: 2660,
      pnlUsd: -200,
      sessionTag: 'New York',
      emotionsTag: 'Revenge',
      followedPlan: false,
    });

    const mtCsv = [
      'Ticket,Symbol,Type,Volume,Open Price,Close Price,Profit,Commission,Swap',
      'MT-9001,EUR/USD,buy,0.10,1.08000,1.08400,40.00,-0.70,0.00',
      'MT-9002,GBP/USD,sell,0.10,1.26000,1.26500,-50.00,-0.70,0.00',
    ].join('\n');

    const imp1 = await parseAndImportJournalFile(jTrader.id, 'mt5-statement.csv', Buffer.from(mtCsv, 'utf8'));
    expect(imp1.importedRows).toBe(2);
    expect(imp1.skippedDuplicates).toBe(0);

    // Re-importing same file deduplicates all rows by ticket
    const imp2 = await parseAndImportJournalFile(jTrader.id, 'mt5-statement.csv', Buffer.from(mtCsv, 'utf8'));
    expect(imp2.importedRows).toBe(0);
    expect(imp2.skippedDuplicates).toBe(2);

    const dash = await getUserJournalDashboard(jTrader.id);
    expect(dash.entries.length).toBe(3);

    // Equity is default $1000; net daily loss exceeds 5% ($210 lost today -> 21% drawdown)
    const guardian = await getAndEvaluateRiskGuardian(jTrader.id);
    expect(guardian.activeWarnings.some((w) => w.ruleCode === 'daily_loss_limit')).toBe(true);
    expect(guardian.unavailableChecks.length).toBeGreaterThanOrEqual(1);
  });

  it('awards educational quiz & article points, decrements stock atomically, and enforces single-refund cancellation', async () => {
    const { user: student } = await upsertTelegramUser({
      id: '300004',
      first_name: 'QuizLearner',
      username: 'quiz_learner',
    });

    const [quiz] = await db.select().from(educationalQuizzes).limit(1);
    expect(quiz).toBeTruthy();
    const correctAnswers = quiz.questionsJson.map((q) => q.correctIndex);

    const quizRes = await submitEducationalQuiz(student.id, quiz.id, correctAnswers);
    expect(quizRes.attempt.passed).toBe(true);
    expect(quizRes.attempt.pointsAwarded).toBe(quiz.rewardPoints);

    // Re-submitting passed quiz does not double-award points
    const retryRes = await submitEducationalQuiz(student.id, quiz.id, correctAnswers);
    expect(retryRes.attempt.pointsAwarded).toBe(0);

    const [art] = await db.select().from(articles).limit(1);
    const artRes1 = await completeArticleReading(student.id, art.id);
    expect(artRes1.pointsAwarded).toBe(20);
    const artRes2 = await completeArticleReading(student.id, art.id);
    expect(artRes2.alreadyCompleted).toBe(true);

    // Create a limited-stock Bronze reward item and test redeem -> stock decrement -> single refund
    const [limitedItem] = await db
      .insert(rewardStoreItems)
      .values({
        code: 'test_limited_ebook',
        category: 'education',
        titleId: 'Ebook Terbatas Test',
        titleEn: 'Limited Test Ebook',
        descriptionId: 'Panduan terbatas',
        descriptionEn: 'Limited guide',
        rewardType: 'educational_resource',
        pointsCost: 50,
        valueNumeric: '1',
        durationDays: 0,
        stockTotal: 2,
        stockRemaining: 2,
        minMembershipTier: 'bronze',
        isActive: true,
        sortOrder: 99,
      })
      .returning();

    await db
      .update(users)
      .set({ rewardPointsBalance: 300, rewardPointsLifetime: 300 })
      .where(eq(users.id, student.id));

    const red = await redeemStoreItem(student.id, limitedItem.id);
    const [itemAfterRedeem] = await db.select().from(rewardStoreItems).where(eq(rewardStoreItems.id, limitedItem.id));
    expect(itemAfterRedeem.stockRemaining).toBe(1);

    // Admin refunds redemption -> points & stock restored; second refund attempt rejected
    const refunded = await cancelAndRefundRedemption(red.redemption.id, 'Unit test cancellation', 1);
    expect(refunded.status).toBe('refunded');

    const [userAfterRefund] = await db.select().from(users).where(eq(users.id, student.id));
    expect(userAfterRefund.rewardPointsBalance).toBe(300);

    const [itemAfterRefund] = await db.select().from(rewardStoreItems).where(eq(rewardStoreItems.id, limitedItem.id));
    expect(itemAfterRefund.stockRemaining).toBe(2);

    await expect(cancelAndRefundRedemption(red.redemption.id, 'Duplicate refund')).rejects.toThrow();
  });

  it('evaluates Telegram community eligibility by tier and processes notification queue safely', async () => {
    const { user: commUser } = await upsertTelegramUser({
      id: '300005',
      first_name: 'CommunityCheck',
      username: 'comm_check',
    });

    const comms = await getCommunitiesForUser(commUser.id);
    expect(comms.communities.length).toBeGreaterThanOrEqual(4);
    const publicGroup = comms.communities.find((c) => c.minMembershipTier === 'bronze');
    const platinumGroup = comms.communities.find((c) => c.minMembershipTier === 'platinum');
    expect(publicGroup?.eligible).toBe(true);
    expect(platinumGroup?.eligible).toBe(false);

    // Enqueue in-app notification & verify queue delivery
    const queued = await enqueueNotification({
      userId: commUser.id,
      channel: 'in_app',
      category: 'announcement',
      title: 'Test Queue Delivery',
      body: 'Queued delivery verification',
    });
    expect(queued.status).toBe('pending');

    const procRes = await processNotificationQueue(10);
    expect(procRes.sent).toBeGreaterThanOrEqual(1);

    const [doneRow] = await db.select().from(notificationQueue).where(eq(notificationQueue.id, queued.id));
    expect(doneRow.status).toBe('sent');
    expect(telegramCommunities).toBeDefined();
  });

  it('enforces VIP tier gating, idempotency, replies, and ownership deletion in VIP member discussion chat', async () => {
    const { user: bronzeTrader } = await upsertTelegramUser({
      id: '300010',
      first_name: 'BronzeUser',
      username: 'bronze_user',
    });
    const { user: silverTrader } = await upsertTelegramUser({
      id: '300011',
      first_name: 'SilverVip',
      username: 'silver_vip',
    });
    const { user: goldTrader } = await upsertTelegramUser({
      id: '300012',
      first_name: 'GoldVip',
      username: 'gold_vip',
    });

    const [silverTier] = await db.select().from(memberships).where(eq(memberships.tier, 'silver'));
    const [goldTier] = await db.select().from(memberships).where(eq(memberships.tier, 'gold'));

    await db
      .update(users)
      .set({ membershipId: silverTier.id, vipOverrideManual: true })
      .where(eq(users.id, silverTrader.id));
    await db
      .update(users)
      .set({ membershipId: goldTier.id, vipOverrideManual: true })
      .where(eq(users.id, goldTrader.id));

    // Bronze user is locked out of all VIP rooms
    const bronzeRooms = await getVipChatRoomsForUser(bronzeTrader.id);
    expect(bronzeRooms.isVipMember).toBe(false);
    expect(bronzeRooms.rooms.every((r) => !r.eligible)).toBe(true);
    await expect(getVipRoomMessages(bronzeTrader.id, 'vip-lounge')).rejects.toThrow(/SILVER VIP/i);
    await expect(
      postVipChatMessage(bronzeTrader.id, 'vip-lounge', { message: 'Should be blocked' })
    ).rejects.toThrow(/SILVER VIP/i);

    // Silver user can access vip-lounge, blocked from gold-desk
    const silverRooms = await getVipChatRoomsForUser(silverTrader.id);
    expect(silverRooms.isVipMember).toBe(true);
    expect(silverRooms.rooms.find((r) => r.code === 'vip-lounge')?.eligible).toBe(true);
    expect(silverRooms.rooms.find((r) => r.code === 'gold-desk')?.eligible).toBe(false);
    await expect(getVipRoomMessages(silverTrader.id, 'gold-desk')).rejects.toThrow(/GOLD VIP/i);

    // Post with clientNonce idempotency
    const msg1 = await postVipChatMessage(silverTrader.id, 'vip-lounge', {
      message: 'XAU/USD konsolidasi jelang sesi London',
      instrumentTag: 'XAU/USD',
      clientNonce: 'nonce-silver-1',
    });
    const msg1Dup = await postVipChatMessage(silverTrader.id, 'vip-lounge', {
      message: 'XAU/USD konsolidasi jelang sesi London',
      instrumentTag: 'XAU/USD',
      clientNonce: 'nonce-silver-1',
    });
    expect(msg1Dup.id).toBe(msg1.id);
    expect(msg1.instrumentTag).toBe('XAU/USD');

    // Gold user replies in vip-lounge and also posts in gold-desk
    const replyMsg = await postVipChatMessage(goldTrader.id, 'vip-lounge', {
      message: 'Setuju, pantau area demand H1 dulu.',
      replyToMessageId: msg1.id,
    });
    expect(replyMsg.replyTo?.id).toBe(msg1.id);
    expect(replyMsg.replyTo?.authorName).toContain('SilverVip');

    const goldDeskMsg = await postVipChatMessage(goldTrader.id, 'gold-desk', {
      message: 'Confluence Gold H4 bullish intact.',
      instrumentTag: 'XAU/USD',
    });
    expect(goldDeskMsg.roomCode).toBe('gold-desk');

    // Silver user cannot delete Gold user's message, Gold user can delete own message
    await expect(deleteVipChatMessage(silverTrader.id, replyMsg.id)).rejects.toThrow();
    const delRes = await deleteVipChatMessage(goldTrader.id, replyMsg.id);
    expect(delRes.ok).toBe(true);

    const loungeFeed = await getVipRoomMessages(silverTrader.id, 'vip-lounge');
    expect(loungeFeed.messages.some((m) => m.id === msg1.id)).toBe(true);
    expect(loungeFeed.messages.some((m) => m.id === replyMsg.id)).toBe(false);
  });

  it('supports dual-scheme rebate calculations (fixed $/lot vs spread %) and enforces admin-configured payout cap without exceeding partner commission', async () => {
    // 1. Verify initial fixed-per-lot partner figures per symbol & account type
    const exRaw = findAccountCommissionRule(DEFAULT_REBATE_CONFIG, 'exness', 'Raw Spread');
    const exZero = findAccountCommissionRule(DEFAULT_REBATE_CONFIG, 'exness', 'Zero');
    const hfmPrem = findAccountCommissionRule(DEFAULT_REBATE_CONFIG, 'hfm', 'Premium');
    const hfmPro = findAccountCommissionRule(DEFAULT_REBATE_CONFIG, 'hfm', 'Pro');

    expect(exRaw.defaultScheme).toBe('fixed_per_lot');
    expect(getDefaultPartnerRateUsdPerLot(exRaw, 'XAUUSD')).toBeCloseTo(1.5, 4);
    expect(getDefaultPartnerRateUsdPerLot(exRaw, 'EURUSD')).toBeCloseTo(0.43, 4);
    expect(getDefaultPartnerRateUsdPerLot(exZero, 'XAUUSD')).toBeCloseTo(1.5, 4);
    expect(getDefaultPartnerRateUsdPerLot(exZero, 'EURUSD')).toBeCloseTo(0.43, 4);

    expect(getDefaultPartnerRateUsdPerLot(hfmPrem, 'XAUUSD')).toBeCloseTo(5.0, 4);
    expect(getDefaultPartnerRateUsdPerLot(hfmPrem, 'EURUSD')).toBeCloseTo(4.0, 4);
    expect(getDefaultPartnerRateUsdPerLot(hfmPro, 'XAUUSDR')).toBeCloseTo(1.0, 4);
    expect(getDefaultPartnerRateUsdPerLot(hfmPro, 'EURUSDR')).toBeCloseTo(0.5, 4);

    // 2. Verify spread-share scheme defaults: 20% Standard/Cent, 17% Pro
    const exStd = findAccountCommissionRule(DEFAULT_REBATE_CONFIG, 'exness', 'Standard');
    const hfmCent = findAccountCommissionRule(DEFAULT_REBATE_CONFIG, 'hfm', 'Cent');
    const exPro = findAccountCommissionRule(DEFAULT_REBATE_CONFIG, 'exness', 'Pro');

    expect(exStd.defaultScheme).toBe('spread_share');
    expect(exStd.partnerSpreadSharePct).toBe(20);
    expect(hfmCent.partnerSpreadSharePct).toBe(20);
    expect(exPro.partnerSpreadSharePct).toBe(17);

    // Spread-share math: 2.0 pips * $10 pip value = $20 spread cost/lot * 20% = $4 partner comm/lot * 50% Bronze base = $2.00/lot
    const spreadSim = calculateRebateEstimate({
      scheme: 'spread_share',
      lots: 10,
      fixedPartnerRateUsdPerLot: 0,
      typicalSpreadPips: 2.0,
      pipValueUsdPerLot: 10,
      partnerSpreadSharePct: 20,
      baseMemberSharePct: 50,
      vipBonusPct: 0,
      maxTotalPayoutPct: 65,
      usdIdrRate: 16200,
    });
    expect(spreadSim.spreadCostPerLotUsd).toBeCloseTo(20, 4);
    expect(spreadSim.partnerCommissionPerLotUsd).toBeCloseTo(4.0, 4);
    expect(spreadSim.memberCashbackPerLotUsd).toBeCloseTo(2.0, 4);
    expect(spreadSim.memberCashbackTotalUsd).toBeCloseTo(20.0, 4);

    // 3. Payout cap guarantee per VIP tier: Bronze 50% base + 20% Booster = 70% -> strictly capped at Bronze 65%
    const bronzeCappedSim = calculateRebateEstimate({
      scheme: 'fixed_per_lot',
      lots: 2,
      fixedPartnerRateUsdPerLot: 5.0,
      typicalSpreadPips: 0,
      pipValueUsdPerLot: 10,
      partnerSpreadSharePct: 0,
      baseMemberSharePct: 50,
      vipBonusPct: 0,
      boosterPct: 20,
      maxTotalPayoutPct: 65,
      usdIdrRate: 16200,
    });
    expect(bronzeCappedSim.uncappedMemberSharePct).toBe(70);
    expect(bronzeCappedSim.effectiveMemberSharePct).toBe(65);
    expect(bronzeCappedSim.wasCapped).toBe(true);
    expect(bronzeCappedSim.memberCashbackTotalUsd).toBeCloseTo(6.5, 4); // 65% of $10 partner commission

    // Platinum 80% base + 15% Booster = 95% -> strictly capped at Platinum 90%
    const platinumCappedSim = calculateRebateEstimate({
      scheme: 'fixed_per_lot',
      lots: 2,
      fixedPartnerRateUsdPerLot: 5.0,
      typicalSpreadPips: 0,
      pipValueUsdPerLot: 10,
      partnerSpreadSharePct: 0,
      baseMemberSharePct: 80,
      vipBonusPct: 0,
      boosterPct: 15,
      maxTotalPayoutPct: 90,
      usdIdrRate: 16200,
    });
    expect(platinumCappedSim.uncappedMemberSharePct).toBe(95);
    expect(platinumCappedSim.effectiveMemberSharePct).toBe(90);
    expect(platinumCappedSim.wasCapped).toBe(true);
    expect(platinumCappedSim.memberCashbackTotalUsd).toBeCloseTo(9.0, 4);

    // 4. Admin config persistence & 4-tier VIP cap enforcement in cashbackEngine
    const saved = await saveRebateSystemConfig(
      {
        baseMemberSharePct: 50,
        maxTotalPayoutPct: 90,
        vipTiers: DEFAULT_REBATE_CONFIG.vipTiers,
        accounts: DEFAULT_REBATE_CONFIG.accounts.map((a) =>
          a.brokerCode === 'exness' && a.accountTypeKey === 'raw spread'
            ? {
                ...a,
                fixedPartnerUsdPerLot: {
                  ...a.fixedPartnerUsdPerLot,
                  XAUUSD: 2.25,
                },
              }
            : a
        ),
      },
      1
    );
    expect(saved.baseMemberSharePct).toBe(50);
    expect(saved.maxTotalPayoutPct).toBe(90);
    expect(saved.vipTiers.map((t) => [t.tier, t.baseRebatePct, t.maxWithBoosterPct])).toEqual([
      ['bronze', 50, 65],
      ['silver', 60, 75],
      ['gold', 70, 85],
      ['platinum', 80, 90],
    ]);
    const reloaded = await getRebateSystemConfig();
    expect(
      getDefaultPartnerRateUsdPerLot(
        findAccountCommissionRule(reloaded, 'exness', 'Raw Spread'),
        'XAUUSD'
      )
    ).toBeCloseTo(2.25, 4);

    // Engine respects Platinum 80% base + Cashback Boosters -> capped strictly at 90% ($9.00 on $10.00)
    const { user: capUser } = await upsertTelegramUser({
      id: '300020',
      first_name: 'CapTester',
      username: 'cap_tester',
    });
    const [platinumTier] = await db.select().from(memberships).where(eq(memberships.tier, 'platinum'));
    await db
      .update(users)
      .set({ membershipId: platinumTier.id, vipOverrideManual: true, rewardPointsBalance: 5000 })
      .where(eq(users.id, capUser.id));

    const storeItems = await db.select().from(rewardStoreItems);
    const booster3 = storeItems.find((i) => i.code === 'booster_3_3d')!;
    const booster5 = storeItems.find((i) => i.code === 'booster_5_7d') || booster3;
    // Stack boosters so uncapped = 80% (Platinum) + 3% + 5% + 5% = 93% > 90% cap
    await redeemStoreItem(capUser.id, booster3.id);
    await redeemStoreItem(capUser.id, booster5.id);
    await redeemStoreItem(capUser.id, booster5.id);

    const [exness] = await db.select().from(brokers).where(eq(brokers.code, 'exness'));
    const [capAcct] = await db
      .insert(tradingAccounts)
      .values({
        userId: capUser.id,
        brokerId: exness.id,
        accountNumber: 'EXNCAP7788',
        platform: 'MT5',
        accountTypeName: 'Standard',
        accountCurrency: 'USD',
        status: 'verified',
        partnerNetworkVerified: true,
      })
      .returning();

    const [capComm] = await db
      .insert(brokerCommissions)
      .values({
        brokerId: exness.id,
        externalTxId: 'CAP-TEST-TX-1',
        accountNumber: capAcct.accountNumber,
        tradingAccountId: capAcct.id,
        symbol: 'XAUUSD',
        volumeLots: '1.000000',
        commissionUsd: '10.000000',
        status: 'confirmed',
        periodDate: '2026-11-28',
        sourceType: 'api',
      })
      .returning();

    const cbRes = await processVerifiedBrokerCommission(capComm.id);
    expect(cbRes.processed).toBe(true);
    const [capWallet] = await db.select().from(wallets).where(eq(wallets.userId, capUser.id));
    expect(Number(capWallet.availableBalance)).toBeCloseTo(9.0, 4); // Capped strictly at Platinum 90% of $10.00
    expect(Number(capWallet.availableBalance)).toBeLessThanOrEqual(10);

    // Restore default 50% / 90% 4-tier rebate config
    await saveRebateSystemConfig(
      {
        baseMemberSharePct: 50,
        maxTotalPayoutPct: 90,
        vipTiers: DEFAULT_REBATE_CONFIG.vipTiers,
        accounts: DEFAULT_REBATE_CONFIG.accounts,
      },
      1
    );
  });

  afterAll(async () => {
    await closeDatabase();
  });
});
