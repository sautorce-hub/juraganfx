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
  brokerCommissions,
  brokers,
  memberships,
  rewardStoreItems,
  tradingAccounts,
  tradingSignals,
  users,
  wallets,
} from '../db/schema.ts';
import { eq } from 'drizzle-orm';
import { createExpressApp } from '../server/app.ts';
import { commitPartnerReportImport } from '../server/services/brokers/importService.ts';
import { processVerifiedBrokerCommission } from '../server/services/cashbackEngine.ts';
import {
  claimMissionReward,
  getActiveCashbackBoosterPct,
  getRewardsOverview,
  getUserVipSummary,
  hasActiveVipSignalAccess,
  performDailyCheckin,
  redeemStoreItem,
  syncUserVipTier,
  trackShareMission,
} from '../server/services/gamification.ts';
import { submitWithdrawalRequest, transitionWithdrawalStatus } from '../server/services/ledger.ts';
import { upsertTelegramUser, verifyTelegramInitData } from '../server/services/telegram.ts';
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

    // u2 should have received 75% of $20 = $15.00
    const [w2] = await db.select().from(wallets).where(eq(wallets.userId, u2.id));
    expect(Number(w2.availableBalance)).toBeCloseTo(15.0, 4);

    // u1 (referrer) should have received 20% of platform revenue ($5.00 * 20% = $1.00)
    const [w1] = await db.select().from(wallets).where(eq(wallets.userId, u1.id));
    expect(Number(w1.availableBalance)).toBeCloseTo(1.0, 4);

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
    // Base 75% + 3% booster = $78.00 cashback
    const [walletAfterBoost] = await db.select().from(wallets).where(eq(wallets.userId, gamer.id));
    expect(Number(walletAfterBoost.availableBalance)).toBeCloseTo(78.0, 4);

    // Redeem $2 USD wallet voucher -> $78 + $2 = $80.00
    await redeemStoreItem(gamer.id, usd2.id);
    const [walletAfterUsd] = await db.select().from(wallets).where(eq(wallets.userId, gamer.id));
    expect(Number(walletAfterUsd.availableBalance)).toBeCloseTo(80.0, 4);

    const rewardsState = await getRewardsOverview(db, gamer.id);
    expect(rewardsState.activeBoosters.length).toBeGreaterThanOrEqual(2);
    expect(rewardsState.recentRedemptions.length).toBe(3);
  });

  afterAll(async () => {
    await closeDatabase();
  });
});
