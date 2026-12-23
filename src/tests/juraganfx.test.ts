import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { WebSocket } from 'ws';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test_session_secret_min_32_characters_long';
process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_BOT_TOKEN_FOR_VERIFICATION';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import {
  adminUsers,
  aiAnalysisRecords,
  aiUsageLogs,
  appSettings,
  articles,
  auditLogs,
  brokerClients,
  brokerCommissions,
  brokers,
  economicEvents,
  educationalQuizzes,
  ledgerEntries,
  marketCandles,
  marketInstruments,
  marketScannerResults,
  membershipHistory,
  memberships,
  notificationQueue,
  paymentMethods,
  rewardStoreItems,
  signalHistory,
  telegramCommunities,
  tradingAccounts,
  tradingSignals,
  userSessions,
  userPaymentAccounts,
  users,
  vipUpgradeOrders,
  wallets,
} from '../db/schema.ts';
import { and, eq, isNull } from 'drizzle-orm';
import { DEFAULT_FEATURE_GATES_CONFIG } from '../lib/featureGates.ts';
import {
  PROPOSED_VIP_TIER_DEFAULTS,
  calculateProratedUpgradeQuote,
  computeAnnualSavings,
} from '../lib/vipPricing.ts';
import { createExpressApp } from '../server/app.ts';
import {
  generateMarketOutlook,
  generateNewsBriefingAnalysis,
  getAiRuntimeConfig,
  getAiSignalValidationEvaluation,
  getOrRefreshPairAiMarketSummary,
  redactSecrets,
  validateTradingSignalWithAi,
} from '../server/services/aiAnalysis.ts';
import {
  extractMacroTags,
  fetchAndSyncPublicMacroCalendar,
  fetchOfficialCentralBankNews,
  getNewsAnalyzerOverview,
  parseRssItems,
  resetNewsAnalyzerCachesForTest,
} from '../server/services/newsAnalyzer.ts';
import { simulateStrategyBacktest } from '../server/services/backtester.ts';
import { commitPartnerReportImport } from '../server/services/brokers/importService.ts';
import { buildSpreadsheetExportBuffer, parseSpreadsheetBuffer } from '../server/utils/spreadsheet.ts';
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
import {
  adminReviewTradingAccount,
  getFeatureGatesConfig,
  getUserFeatureAccessSnapshot,
  runPeriodicIbAffiliationAudit,
  saveFeatureGatesConfig,
  submitUserTradingAccount,
} from '../server/services/ibVerification.ts';
import { computeIndicatorSeries, computeIndicatorSnapshot, OhlcvBar } from '../server/services/indicators.ts';
import { submitWithdrawalRequest, transitionWithdrawalStatus } from '../server/services/ledger.ts';
import { getLatestScannerOverview, runMarketScannerPass } from '../server/services/marketScanner.ts';
import { candleSyncMinAgeMs, closedSessionMillis, persistMarketCandles, validateOhlcvBars } from '../server/services/ohlcvProvider.ts';
import {
  analyzeMultiIndicatorSetup,
  computeStructuredSlAndRTargets,
  evaluateBreakoutMomentumXau,
  evaluateMtfPullbackXau,
  evaluateStrategyModule,
  isSignalPairAllowed,
  isSignalTimeframeAllowed,
  runAutomatedSignalScan,
  SIGNAL_ALLOWED_PAIRS,
  validateSignalCandidate,
} from '../server/services/signalEngine.ts';
import {
  BREAKOUT_MOMENTUM_XAU,
  isSignalGenerationLondonPause,
  SIGNAL_EXIT_POLICY,
  SIGNAL_EXIT_POLICY_BREAKOUT,
  SIGNAL_FORMATION_LOGIC,
  SIGNAL_FORMATION_PAUSED,
  SIGNAL_GENERATION_DISABLED_STRATEGIES,
  SIGNAL_GENERATION_DISABLED_TIMEFRAMES,
} from '../lib/signalPolicy.ts';
import {
  calculateSignalPriceMovement,
  getDefaultSymbolMarketSpec,
} from '../lib/signalMetrics.ts';
import {
  computeConservativePositionLot,
  computeSignalLiveMetrics,
  evaluateSignalLifecycleTick,
  getRealTimeQuotesForSymbols,
  getRecentSignalMilestoneEvents,
  getSignalPerformanceMetrics,
  hasFreeRealtimeQuoteFeed,
} from '../server/services/signalMonitor.ts';
import { enqueueNotification, processNotificationQueue, upsertTelegramUser, verifyTelegramInitData } from '../server/services/telegram.ts';
import {
  computeCrc16Ccitt,
} from '../server/services/vipQris.ts';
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
import { attachVipChatWebSocketServer } from '../server/services/vipChatWs.ts';
import {
  DEFAULT_REBATE_CONFIG,
  calculateRebateEstimate,
  findAccountCommissionRule,
  getDefaultPartnerRateUsdPerLot,
} from '../lib/rebateCatalog.ts';
import { buildTradingViewCalendarUrl } from '../components/miniapp/EconomicCalendarView.tsx';
import { getRebateSystemConfig, saveRebateSystemConfig } from '../server/services/rebateConfig.ts';
import { hashPassword, hashToken, signSessionToken } from '../server/utils/crypto.ts';
import { addDec, cmpDec, pctDec, subDec } from '../server/utils/decimal.ts';

async function verifyUserTradingAccountForTest(
  userId: number,
  brokerCode: 'exness' | 'hfm',
  accountNumber: string
) {
  const [broker] = await db.select().from(brokers).where(eq(brokers.code, brokerCode));
  if (!broker) throw new Error(`Broker ${brokerCode} not seeded`);

  await db
    .insert(brokerClients)
    .values({
      brokerId: broker.id,
      externalClientId: `ext_${accountNumber}`,
      accountNumber,
      country: 'ID',
      rawPayload: { under_ib: true, status: 'active' },
    })
    .onConflictDoNothing();

  const { account } = await submitUserTradingAccount({
    userId,
    brokerId: broker.id,
    accountNumber,
    platform: 'MT5',
    accountTypeName: 'Standard',
    accountCurrency: 'USD',
  });

  return { broker, account };
}

async function createTestSuperAdminToken() {
  const email = 'audit_admin@juraganfx.test';
  let [admin] = await db.select().from(adminUsers).where(eq(adminUsers.email, email));
  if (!admin) {
    const [inserted] = await db
      .insert(adminUsers)
      .values({
        email,
        name: 'Audit Super Admin',
        passwordHash: hashPassword('TestAdminPass!123'),
        roleSlug: 'super_admin',
        isActive: true,
      })
      .returning();
    admin = inserted;
  }
  const token = signSessionToken({ kind: 'admin', adminId: admin.id, role: admin.roleSlug });
  return { admin, token };
}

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
    const csvBuf = await buildSpreadsheetExportBuffer({
      sheetName: 'PartnerReport',
      headers: ['Account', 'Ticket', 'Symbol', 'Lots', 'Commission', 'Date'],
      rows: [
        { Account: 'HFM88001234', Ticket: 'TX-HFM-1001', Symbol: 'XAU/USD', Lots: '2.00', Commission: '20.00', Date: '2026-11-28' },
        { Account: 'HFM88001234', Ticket: 'TX-HFM-1001', Symbol: 'XAU/USD', Lots: '2.00', Commission: '20.00', Date: '2026-11-28' },
        { Account: 'UNVERIFIED999', Ticket: 'TX-HFM-1002', Symbol: 'EUR/USD', Lots: '1.00', Commission: '10.00', Date: '2026-11-28' },
      ],
      format: 'csv',
    });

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

    // u2 (Bronze) should have received 40% of $20 = $8.00
    const [w2] = await db.select().from(wallets).where(eq(wallets.userId, u2.id));
    expect(Number(w2.availableBalance)).toBeCloseTo(8.0, 4);

    // u1 (referrer) should have received 20% of platform revenue ($12.00 * 20% = $2.40)
    const [w1] = await db.select().from(wallets).where(eq(wallets.userId, u1.id));
    expect(Number(w1.availableBalance)).toBeCloseTo(2.4, 4);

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

    // Verified payout account required by the manual-verification gate
    const [verifiedAcct] = await db
      .insert(userPaymentAccounts)
      .values({
        userId: trader.id,
        paymentMethodId: 1,
        accountHolderName: 'Withdrawer',
        accountNumber: '1234567890',
        bankOrNetwork: 'Bank BCA',
        isVerified: true,
      })
      .returning();

    // Concurrent two $40 withdrawal requests against $50 balance
    const p1 = submitWithdrawalRequest({
      userId: trader.id,
      paymentMethodId: 1,
      userPaymentAccountId: verifiedAcct.id,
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
      userPaymentAccountId: verifiedAcct.id,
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
      const authData = (await authRes.json()) as {
        token: string;
        user: { id: number; telegramId: string; email: string | null; phone: string | null; ibStatus?: string };
      };
      expect(authData.token).toBeTruthy();
      expect(authData.user.telegramId).toBe('77889900');

      // New Telegram user starts Unverified and is blocked (403) from protected wallet/member routes
      const unverifiedWallet = await fetch(`${baseUrl}/api/wallet`, {
        headers: { Authorization: `Bearer ${authData.token}` },
      });
      expect(unverifiedWallet.status).toBe(403);

      // Onboarding & broker guides remain accessible
      const onboardingRes = await fetch(`${baseUrl}/api/ib/onboarding`, {
        headers: { Authorization: `Bearer ${authData.token}` },
      });
      expect(onboardingRes.status).toBe(200);

      // Optional email & phone can be updated later in Profile settings even before IB verification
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

      // Once an IB account is server-verified, wallet returns 200
      await verifyUserTradingAccountForTest(authData.user.id, 'exness', 'EXN77889900');
      const authedWallet = await fetch(`${baseUrl}/api/wallet`, {
        headers: { Authorization: `Bearer ${authData.token}` },
      });
      expect(authedWallet.status).toBe(200);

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

  it('auto-upgrades VIP across 5 tiers (Bronze -> Silver -> Gold -> Platinum -> Diamond) and respects manual admin override', async () => {
    const activeTiers = await db.select().from(memberships).where(eq(memberships.isActive, true));
    expect(activeTiers.map((t) => t.tier).sort()).toEqual(['bronze', 'diamond', 'gold', 'platinum', 'silver']);

    const { user: vipTrader } = await upsertTelegramUser({
      id: '200001',
      first_name: 'VipTrader',
      username: 'vip_trader',
    });

    // Unverified new user must have null membership (never Bronze)
    const unverifiedVip = await getUserVipSummary(db, vipTrader.id);
    expect(unverifiedVip.ibStatus).toBe('unverified');
    expect(unverifiedVip.currentTier).toBeNull();

    // Link & verify Exness IB account -> unlocks Bronze starter tier
    const { broker: exness, account: acct } = await verifyUserTradingAccountForTest(
      vipTrader.id,
      'exness',
      'EXN99001122'
    );

    const initialVip = await getUserVipSummary(db, vipTrader.id);
    expect(initialVip.currentTier?.tier).toBe('bronze');
    expect(initialVip.nextTier?.tier).toBe('silver');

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
        commissionUsd: '130.000000',
        status: 'confirmed',
        periodDate: '2026-11-28',
        sourceType: 'api',
      })
      .returning();

    await processVerifiedBrokerCommission(commSilver.id);
    const silverVip = await getUserVipSummary(db, vipTrader.id);
    expect(silverVip.currentTier?.tier).toBe('silver');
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
        commissionUsd: '400.000000',
        status: 'confirmed',
        periodDate: '2026-11-28',
        sourceType: 'api',
      })
      .returning();

    await processVerifiedBrokerCommission(commGold.id);
    const goldVip = await getUserVipSummary(db, vipTrader.id);
    expect(goldVip.currentTier?.tier).toBe('gold');
    expect(await hasActiveVipSignalAccess(db, vipTrader.id)).toBe(true);

    // Credit 150 more lots (total 202 lots) -> Platinum (>= 200 lots)
    const [commPlat] = await db
      .insert(brokerCommissions)
      .values({
        brokerId: exness.id,
        externalTxId: 'VIP-LOT-PLAT-1',
        accountNumber: acct.accountNumber,
        tradingAccountId: acct.id,
        symbol: 'EUR/USD',
        volumeLots: '150.000000',
        commissionUsd: '1300.000000',
        status: 'confirmed',
        periodDate: '2026-11-28',
        sourceType: 'api',
      })
      .returning();
    await processVerifiedBrokerCommission(commPlat.id);
    const platVip = await getUserVipSummary(db, vipTrader.id);
    expect(platVip.currentTier?.tier).toBe('platinum');

    // Manual override to Diamond
    const diamondTier = activeTiers.find((t) => t.tier === 'diamond')!;
    await db
      .update(users)
      .set({ membershipId: diamondTier.id, vipOverrideManual: true })
      .where(eq(users.id, vipTrader.id));

    const manualSync = await syncUserVipTier(db, vipTrader.id);
    expect(manualSync?.tier?.tier).toBe('diamond');

    // Disable manual override -> reverts automatically to Platinum based on 202 lots
    await db.update(users).set({ vipOverrideManual: false }).where(eq(users.id, vipTrader.id));
    const autoRevert = await syncUserVipTier(db, vipTrader.id);
    expect(autoRevert?.tier?.tier).toBe('platinum');

    // Credit 300 more lots (total 502 lots) -> qualifies for Diamond (>= 500 lots)
    const [commDia] = await db
      .insert(brokerCommissions)
      .values({
        brokerId: exness.id,
        externalTxId: 'VIP-LOT-DIA-1',
        accountNumber: acct.accountNumber,
        tradingAccountId: acct.id,
        symbol: 'XAU/USD',
        volumeLots: '300.000000',
        commissionUsd: '2300.000000',
        status: 'confirmed',
        periodDate: '2026-11-28',
        sourceType: 'api',
      })
      .returning();
    await processVerifiedBrokerCommission(commDia.id);
    const diaVip = await getUserVipSummary(db, vipTrader.id);
    expect(diaVip.currentTier?.tier).toBe('diamond');
    expect(diaVip.nextTier).toBeNull();
  });

  it('handles 7-day check-in streak, interactive missions, VIP signal gating, cashback booster, and wallet USD redemption', async () => {
    const { user: gamer } = await upsertTelegramUser({
      id: '200002',
      first_name: 'RewardGamer',
      username: 'reward_gamer',
    });
    // HFM IB verification is paused (no Partner API yet), so gamification
    // fixtures use Exness; the broker itself is incidental to this test.
    const { broker, account: gamerAcct } = await verifyUserTradingAccountForTest(
      gamer.id,
      'exness',
      'EXN77009911'
    );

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
    // Includes 100 pts unlocked from verified_trader achievement when account was verified + 15 check-in + 75 share
    expect(claimShare.overview.pointsBalance).toBe(190);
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

    const [commBoost] = await db
      .insert(brokerCommissions)
      .values({
        brokerId: broker.id,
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
    // Bronze base 40% + 3% booster = $43.00 cashback (under Bronze max 50%)
    const [walletAfterBoost] = await db.select().from(wallets).where(eq(wallets.userId, gamer.id));
    expect(Number(walletAfterBoost.availableBalance)).toBeCloseTo(43.0, 4);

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
    expect(Number(walletAfterUsd.availableBalance)).toBeCloseTo(45.0, 4); // $43 booster cashback + $2 redemption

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

    await verifyUserTradingAccountForTest(bronzeUser.id, 'exness', 'EXN300001');
    await verifyUserTradingAccountForTest(platinumUser.id, 'exness', 'EXN300002');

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
      timeframe: 'M15',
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
    await verifyUserTradingAccountForTest(student.id, 'exness', 'EXN300004');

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

    // Unverified user must be ineligible for all communities
    const unverifiedComms = await getCommunitiesForUser(commUser.id);
    expect(unverifiedComms.communities.every((c) => !c.eligible)).toBe(true);

    // Bronze verified user is still gated by vip_community (default Silver+)
    await verifyUserTradingAccountForTest(commUser.id, 'exness', 'EXN300005');
    const bronzeComms = await getCommunitiesForUser(commUser.id);
    expect(bronzeComms.gate.minTier).toBe('silver');
    expect(bronzeComms.communities.every((c) => !c.eligible)).toBe(true);

    // Upgrade to Silver -> public (bronze) & education (silver) become eligible while Platinum stays locked
    const [silverTier] = await db.select().from(memberships).where(eq(memberships.tier, 'silver'));
    await db
      .update(users)
      .set({ membershipId: silverTier.id, vipOverrideManual: true })
      .where(eq(users.id, commUser.id));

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

    await verifyUserTradingAccountForTest(bronzeTrader.id, 'exness', 'EXN300010');
    await verifyUserTradingAccountForTest(silverTrader.id, 'exness', 'EXN300011');
    await verifyUserTradingAccountForTest(goldTrader.id, 'exness', 'EXN300012');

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
        baseMemberSharePct: 40,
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
    expect(saved.baseMemberSharePct).toBe(40);
    expect(saved.maxTotalPayoutPct).toBe(90);
    expect(saved.vipTiers.map((t) => [t.tier, t.baseRebatePct, t.maxWithBoosterPct])).toEqual([
      ['bronze', 40, 50],
      ['silver', 50, 60],
      ['gold', 60, 70],
      ['platinum', 65, 75],
      ['diamond', 70, 80],
    ]);
    const reloaded = await getRebateSystemConfig();
    expect(
      getDefaultPartnerRateUsdPerLot(
        findAccountCommissionRule(reloaded, 'exness', 'Raw Spread'),
        'XAUUSD'
      )
    ).toBeCloseTo(2.25, 4);

    // Engine respects Platinum 65% base + Cashback Boosters -> capped strictly at 75% ($7.50 on $10.00)
    const { user: capUser } = await upsertTelegramUser({
      id: '300020',
      first_name: 'CapTester',
      username: 'cap_tester',
    });
    const { broker: exness, account: capAcct } = await verifyUserTradingAccountForTest(
      capUser.id,
      'exness',
      'EXNCAP7788'
    );
    const [platinumTier] = await db.select().from(memberships).where(eq(memberships.tier, 'platinum'));
    await db
      .update(users)
      .set({ membershipId: platinumTier.id, vipOverrideManual: true, rewardPointsBalance: 5000 })
      .where(eq(users.id, capUser.id));

    const storeItems = await db.select().from(rewardStoreItems);
    const booster3 = storeItems.find((i) => i.code === 'booster_3_3d')!;
    const booster5 = storeItems.find((i) => i.code === 'booster_5_7d') || booster3;
    // Stack boosters so uncapped = 65% (Platinum) + 3% + 5% + 5% = 78% > 75% cap
    await redeemStoreItem(capUser.id, booster3.id);
    await redeemStoreItem(capUser.id, booster5.id);
    await redeemStoreItem(capUser.id, booster5.id);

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
    expect(Number(capWallet.availableBalance)).toBeCloseTo(7.5, 4); // Capped strictly at Platinum 75% of $10.00
    expect(Number(capWallet.availableBalance)).toBeLessThanOrEqual(10);

    // Restore default 40% / 90% 5-tier rebate config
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

  it('locks all protected member endpoints with HTTP 403 for unverified/pending/rejected users, prevents duplicate claims, and activates Bronze only after valid IB verification', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const { token: adminToken } = await createTestSuperAdminToken();

      const authA = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400001, first_name: 'UnverifiedA', username: 'unverified_a' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number; ibStatus: string; membershipId: number | null; rewardPointsBalance: number } }>);

      const authB = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400002, first_name: 'ClaimantB', username: 'claimant_b' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

      expect(authA.user.ibStatus).toBe('unverified');
      expect(authA.user.membershipId).toBeNull();
      const [dbUserA] = await db.select().from(users).where(eq(users.id, authA.user.id));
      expect(dbUserA.rewardPointsBalance).toBe(0);

      // Onboarding, brokers, and profile contact remain open
      for (const path of ['/api/ib/onboarding', '/api/brokers', '/api/trading-accounts']) {
        const res = await fetch(`${baseUrl}${path}`, {
          headers: { Authorization: `Bearer ${authA.token}` },
        });
        expect(res.status).toBe(200);
      }

      const dashUnverified = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { Authorization: `Bearer ${authA.token}` },
      }).then((r) => r.json() as Promise<{ featureAccess: { ibVerified: boolean }; latestSignals: unknown[] }>);
      expect(dashUnverified.featureAccess.ibVerified).toBe(false);
      expect(dashUnverified.latestSignals).toEqual([]);

      // /api/vip must be accessible (200) so users can browse tiers; VIP is earned via IB, not QRIS purchase
      const vipInitRes = await fetch(`${baseUrl}/api/vip`, {
        headers: { Authorization: `Bearer ${authA.token}` },
      });
      expect(vipInitRes.status).toBe(200);
      const vipInitJson = (await vipInitRes.json()) as {
        membershipStatus?: string;
        brokerConnected?: boolean;
      };
      expect(vipInitJson.membershipStatus).toBe('inactive');
      expect(vipInitJson.brokerConnected).toBe(false);

      // Broker/financial endpoints MUST return HTTP 403 IB_VERIFICATION_REQUIRED
      const brokerLockedEndpoints = ['/api/wallet', '/api/referrals', '/api/withdrawals', '/api/member/leaderboard-weekly'];
      for (const ep of brokerLockedEndpoints) {
        const res = await fetch(`${baseUrl}${ep}`, {
          headers: { Authorization: `Bearer ${authA.token}` },
        });
        expect(res.status).toBe(403);
        const body = (await res.json()) as { code?: string };
        expect(body.code).toBe('IB_VERIFICATION_REQUIRED');
      }

      // Membership-gated endpoints MUST return HTTP 403 MEMBERSHIP_REQUIRED until VIP or IB is activated
      const membershipLockedEndpoints = [
        '/api/signals',
        '/api/scanner',
        '/api/news-analyzer',
        '/api/ai-analysis/outlook',
        '/api/journal',
        '/api/risk-guardian',
        '/api/rewards',
        '/api/vip-chat/rooms',
        '/api/community',
        '/api/exclusive-indicators',
        '/api/concierge',
        '/api/economic-calendar',
        '/api/academy',
        '/api/member/alerts',
        '/api/member/journal',
        '/api/member/missions',
        '/api/member/tier-challenge',
        '/api/member/poll',
        '/api/member/paper',
        '/api/member/chart-analysis',
      ];
      for (const ep of membershipLockedEndpoints) {
        const res = await fetch(`${baseUrl}${ep}`, {
          headers: { Authorization: `Bearer ${authA.token}` },
        });
        expect(res.status).toBe(403);
        const body = (await res.json()) as { code?: string };
        expect(body.code).toBe('MEMBERSHIP_REQUIRED');
      }

      // Seed partner broker_clients: one under Admin IB, one outside IB
      const [exness] = await db.select().from(brokers).where(eq(brokers.code, 'exness'));
      await db.insert(brokerClients).values([
        {
          brokerId: exness.id,
          externalClientId: 'exn_ok_4001',
          accountNumber: 'EXN-IB-OK1',
          rawPayload: { under_ib: true, status: 'active' },
        },
        {
          brokerId: exness.id,
          externalClientId: 'exn_no_4001',
          accountNumber: 'EXN-NO-IB1',
          rawPayload: { under_ib: false, status: 'not_under_ib' },
        },
      ]);

      // 1. Unknown account number -> Pending (never auto-approved just because user typed an account number)
      const pendRes = await fetch(`${baseUrl}/api/trading-accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authA.token}` },
        body: JSON.stringify({
          brokerId: exness.id,
          accountNumber: 'EXN-PEND-1',
          platform: 'MT5',
          accountTypeName: 'Standard',
        }),
      });
      expect(pendRes.status).toBe(201);
      const pendJson = (await pendRes.json()) as { account: { status: string }; ibStatus: string };
      expect(pendJson.account.status).toBe('pending');
      expect(pendJson.ibStatus).toBe('pending');
      expect(
        (await fetch(`${baseUrl}/api/signals`, { headers: { Authorization: `Bearer ${authA.token}` } })).status
      ).toBe(403);

      // 2. Non-IB account -> Rejected via API check
      const rejRes = await fetch(`${baseUrl}/api/trading-accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authA.token}` },
        body: JSON.stringify({
          brokerId: exness.id,
          accountNumber: 'EXN-NO-IB1',
          platform: 'MT5',
          accountTypeName: 'Standard',
        }),
      });
      expect(rejRes.status).toBe(201);
      const rejJson = (await rejRes.json()) as { account: { status: string; verificationSource: string } };
      expect(rejJson.account.status).toBe('rejected');
      expect(rejJson.account.verificationSource).toBe('api');
      expect(
        (await fetch(`${baseUrl}/api/signals`, { headers: { Authorization: `Bearer ${authA.token}` } })).status
      ).toBe(403);

      // 3. Valid under-IB account -> Auto-verified via API and unlocks Bronze
      const okRes = await fetch(`${baseUrl}/api/trading-accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authA.token}` },
        body: JSON.stringify({
          brokerId: exness.id,
          accountNumber: 'EXN-IB-OK1',
          platform: 'MT5',
          accountTypeName: 'Standard',
        }),
      });
      expect(okRes.status).toBe(201);
      const okJson = (await okRes.json()) as {
        account: { status: string; verificationSource: string };
        ibStatus: string;
        membershipTier: string;
      };
      expect(okJson.account.status).toBe('verified');
      expect(okJson.account.verificationSource).toBe('api');
      expect(okJson.ibStatus).toBe('verified');
      expect(okJson.membershipTier).toBe('bronze');

      expect(
        (await fetch(`${baseUrl}/api/signals`, { headers: { Authorization: `Bearer ${authA.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseUrl}/api/vip`, { headers: { Authorization: `Bearer ${authA.token}` } })).status
      ).toBe(200);

      // 4. Duplicate account claim by User B must fail with HTTP 409
      const dupRes = await fetch(`${baseUrl}/api/trading-accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authB.token}` },
        body: JSON.stringify({
          brokerId: exness.id,
          accountNumber: 'EXN-IB-OK1',
          platform: 'MT5',
          accountTypeName: 'Standard',
        }),
      });
      expect(dupRes.status).toBe(409);

      // 5. Admin manual approval requires proof/note (400 if empty, 200 with valid proof)
      const pendBRes = await fetch(`${baseUrl}/api/trading-accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authB.token}` },
        body: JSON.stringify({
          brokerId: exness.id,
          accountNumber: 'EXN-PEND-2',
          platform: 'MT4',
          accountTypeName: 'Standard',
        }),
      }).then((r) => r.json() as Promise<{ account: { id: number } }>);

      const noProofRes = await fetch(`${baseUrl}/api/admin/trading-accounts/${pendBRes.account.id}/verify-ib`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ status: 'verified', verificationSource: 'admin_manual' }),
      });
      expect(noProofRes.status).toBe(400);

      const withProofRes = await fetch(`${baseUrl}/api/admin/trading-accounts/${pendBRes.account.id}/verify-ib`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          status: 'verified',
          verificationSource: 'admin_manual',
          verificationProof: 'partner-portal-screenshot-ref-4002',
          note: 'Confirmed under partner code phupbd8jd8',
        }),
      });
      expect(withProofRes.status).toBe(200);
      const withProofJson = (await withProofRes.json()) as { account: { status: string; verificationSource: string }; ibStatus: string };
      expect(withProofJson.account.status).toBe('verified');
      expect(withProofJson.account.verificationSource).toBe('admin_manual');
      expect(withProofJson.ibStatus).toBe('verified');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('audits legacy Bronze users without verified IB accounts during bootstrap without wiping wallet balances', async () => {
    const [bronzeTier] = await db.select().from(memberships).where(eq(memberships.tier, 'bronze'));
    const { user: legacyUser } = await upsertTelegramUser({
      id: '400003',
      first_name: 'LegacyBronze',
      username: 'legacy_bronze',
    });

    await db
      .update(users)
      .set({ membershipId: bronzeTier.id, ibStatus: 'unverified', vipOverrideManual: false })
      .where(eq(users.id, legacyUser.id));
    await db
      .update(wallets)
      .set({ availableBalance: '42.500000', lifetimeCashback: '42.500000' })
      .where(eq(wallets.userId, legacyUser.id));

    await db.delete(appSettings).where(eq(appSettings.key, 'legacy_ib_audit_v1_done'));
    await bootstrapDatabase();

    const [auditedUser] = await db.select().from(users).where(eq(users.id, legacyUser.id));
    expect(auditedUser.membershipId).toBeNull();
    expect(auditedUser.ibStatus).toBe('unverified');

    const [preservedWallet] = await db.select().from(wallets).where(eq(wallets.userId, legacyUser.id));
    expect(Number(preservedWallet.availableBalance)).toBeCloseTo(42.5, 4);
  });

  it('enforces Diamond exclusivity, dynamic PostgreSQL feature gates config, upgrade progress payload, and AI daily quota (429)', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const prevEnableAi = process.env.ENABLE_AI_ANALYSIS;
    process.env.ENABLE_AI_ANALYSIS = 'true';

    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const { token: adminToken } = await createTestSuperAdminToken();

      const authRes = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400004, first_name: 'DiamondClimber', username: 'diamond_climber' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

      const { broker: exness, account: acct } = await verifyUserTradingAccountForTest(
        authRes.user.id,
        'exness',
        'EXN-DIA-4004'
      );

      // Reach Platinum via 200 real verified broker commission lots (never dummy user input)
      const [commPlat] = await db
        .insert(brokerCommissions)
        .values({
          brokerId: exness.id,
          externalTxId: 'DIA-GATE-PLAT-1',
          accountNumber: acct.accountNumber,
          tradingAccountId: acct.id,
          symbol: 'XAU/USD',
          volumeLots: '200.000000',
          commissionUsd: '2600.000000',
          status: 'confirmed',
          periodDate: '2026-11-28',
          sourceType: 'api',
        })
        .returning();
      await processVerifiedBrokerCommission(commPlat.id);

      // Platinum CANNOT access Diamond-exclusive features by default
      const platIndRes = await fetch(`${baseUrl}/api/exclusive-indicators`, {
        headers: { Authorization: `Bearer ${authRes.token}` },
      });
      expect(platIndRes.status).toBe(403);
      const platIndBody = (await platIndRes.json()) as {
        code: string;
        minTier: string;
        missingLots: number;
        benefits: string[];
      };
      expect(platIndBody.code).toBe('MEMBERSHIP_TIER_REQUIRED');
      expect(platIndBody.minTier).toBe('diamond');
      expect(platIndBody.missingLots).toBeCloseTo(300, 1);
      expect(platIndBody.benefits.length).toBeGreaterThan(0);

      expect(
        (await fetch(`${baseUrl}/api/concierge`, { headers: { Authorization: `Bearer ${authRes.token}` } })).status
      ).toBe(403);

      // Admin dynamically lowers exclusive_indicators minTier to 'platinum' via PostgreSQL config -> immediately 200
      const currentGates = await getFeatureGatesConfig(db);
      const updateGateRes = await fetch(`${baseUrl}/api/admin/feature-gates`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          gates: {
            ...currentGates.gates,
            exclusive_indicators: { ...currentGates.gates.exclusive_indicators, minTier: 'platinum' },
          },
        }),
      });
      expect(updateGateRes.status).toBe(200);
      expect(
        (await fetch(`${baseUrl}/api/exclusive-indicators`, { headers: { Authorization: `Bearer ${authRes.token}` } })).status
      ).toBe(200);

      // Restore exclusive_indicators minTier back to 'diamond' -> immediately 403 again
      await saveFeatureGatesConfig(DEFAULT_FEATURE_GATES_CONFIG, 1);
      expect(
        (await fetch(`${baseUrl}/api/exclusive-indicators`, { headers: { Authorization: `Bearer ${authRes.token}` } })).status
      ).toBe(403);

      // Add 300 more verified lots (total 500) -> auto-upgrades to Diamond -> both Diamond endpoints return 200
      const [commDia] = await db
        .insert(brokerCommissions)
        .values({
          brokerId: exness.id,
          externalTxId: 'DIA-GATE-DIA-1',
          accountNumber: acct.accountNumber,
          tradingAccountId: acct.id,
          symbol: 'EUR/USD',
          volumeLots: '300.000000',
          commissionUsd: '2300.000000',
          status: 'confirmed',
          periodDate: '2026-11-28',
          sourceType: 'api',
        })
        .returning();
      await processVerifiedBrokerCommission(commDia.id);

      expect(
        (await fetch(`${baseUrl}/api/exclusive-indicators`, { headers: { Authorization: `Bearer ${authRes.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseUrl}/api/concierge`, { headers: { Authorization: `Bearer ${authRes.token}` } })).status
      ).toBe(200);

      // AI daily quota enforcement (HTTP 429 when today's usage reaches tier aiDailyQuota)
      const snap = await getUserFeatureAccessSnapshot(db, authRes.user.id);
      const logsNeeded = Math.max(1, snap.aiDailyQuota);
      await db.insert(aiUsageLogs).values(
        Array.from({ length: logsNeeded }, () => ({
          userId: authRes.user.id,
          scope: 'market_outlook',
          provider: 'gemini',
          model: 'gemini-4-hydrogen',
          status: 'success',
        }))
      );
      const quotaRes = await fetch(`${baseUrl}/api/ai-analysis/outlook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authRes.token}` },
        body: JSON.stringify({ timeframe: 'H4' }),
      });
      expect(quotaRes.status).toBe(429);
    } finally {
      if (prevEnableAi === undefined) delete process.env.ENABLE_AI_ANALYSIS;
      else process.env.ENABLE_AI_ANALYSIS = prevEnableAi;
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('blocks unverified & Bronze users from /ws/vip-chat with HTTP 403 and evicts live WebSocket with code 4003 on IB revocation', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const wss = attachVipChatWebSocketServer(server);
    try {
      const addr = server.address() as { port: number };
      const baseHttp = `http://127.0.0.1:${addr.port}`;
      const baseWs = `ws://127.0.0.1:${addr.port}/ws/vip-chat`;
      const { admin } = await createTestSuperAdminToken();

      const authBronze = await fetch(`${baseHttp}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400005, first_name: 'WsBronze', username: 'ws_bronze' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

      const authSilver = await fetch(`${baseHttp}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400006, first_name: 'WsSilver', username: 'ws_silver' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

      const expectWsRejected = (wsUrl: string) =>
        new Promise<void>((resolve, reject) => {
          const sock = new WebSocket(wsUrl);
          sock.on('open', () => {
            sock.close();
            reject(new Error('Expected WebSocket handshake to be rejected'));
          });
          sock.on('unexpected-response', (_req, res) => {
            expect(res.statusCode).toBe(403);
            res.resume();
            resolve();
          });
          sock.on('error', () => resolve());
        });

      // Unverified user rejected on WS upgrade (403)
      await expectWsRejected(`${baseWs}?token=${encodeURIComponent(authBronze.token)}`);

      // Verified Bronze user still rejected on WS upgrade (403, needs Silver+)
      await verifyUserTradingAccountForTest(authBronze.user.id, 'exness', 'EXN-WS-BRZ');
      await expectWsRejected(`${baseWs}?token=${encodeURIComponent(authBronze.token)}`);

      // Verified Silver user connects cleanly
      const { account: silverAcct } = await verifyUserTradingAccountForTest(
        authSilver.user.id,
        'exness',
        'EXN-WS-SLV'
      );
      const [silverTier] = await db.select().from(memberships).where(eq(memberships.tier, 'silver'));
      await db
        .update(users)
        .set({ membershipId: silverTier.id, vipOverrideManual: true })
        .where(eq(users.id, authSilver.user.id));

      const connectedSock = await new Promise<WebSocket>((resolve, reject) => {
        const sock = new WebSocket(`${baseWs}?token=${encodeURIComponent(authSilver.token)}`);
        sock.once('message', (data) => {
          const msg = JSON.parse(data.toString()) as { type: string };
          expect(msg.type).toBe('connected');
          resolve(sock);
        });
        sock.once('error', reject);
      });

      const closePromise = new Promise<number>((resolve) => {
        connectedSock.on('close', (code) => resolve(code));
      });

      // Revoking Silver user's IB status immediately evicts active WebSocket with close code 4003
      await adminReviewTradingAccount({
        accountId: silverAcct.id,
        adminId: admin.id,
        status: 'revoked',
        note: 'Detached from IB partner link',
      });

      const closeCode = await closePromise;
      expect(closeCode).toBe(4003);

      // Reconnecting after revocation is blocked with 403
      await expectWsRejected(`${baseWs}?token=${encodeURIComponent(authSilver.token)}`);
    } finally {
      wss.close();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });

  it('admin override verifies an account the broker reports as LEFT, requires proof and note, and survives the periodic audit', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const { admin } = await createTestSuperAdminToken();

      const authOv = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400009, first_name: 'OverrideTrader', username: 'override_trader' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

      const [broker] = await db.select().from(brokers).where(eq(brokers.code, 'exness'));
      await db.insert(brokerClients).values({
        brokerId: broker.id,
        externalClientId: 'ext_EXN-OVERRIDE-4009',
        accountNumber: 'EXN-OVERRIDE-4009',
        country: 'ID',
        rawPayload: { under_ib: false, status: 'left', client_status: 'left' },
      });

      const { account: rejectedAcct } = await submitUserTradingAccount({
        userId: authOv.user.id,
        brokerId: broker.id,
        accountNumber: 'EXN-OVERRIDE-4009',
        platform: 'MT5',
        accountTypeName: 'Standard',
        accountCurrency: 'USD',
      });
      expect(rejectedAcct.status).toBe('rejected');
      expect(rejectedAcct.rejectedReason).toContain('LEFT');
      expect(rejectedAcct.rejectedReason).toContain('ganti IB kembali');

      // An account that was never under the IB keeps the generic reason.
      await db.insert(brokerClients).values({
        brokerId: broker.id,
        externalClientId: 'ext_EXN-OVERRIDE-4010',
        accountNumber: 'EXN-OVERRIDE-4010',
        country: 'ID',
        rawPayload: { under_ib: false, status: 'active' },
      });
      const { account: neverUnderAcct } = await submitUserTradingAccount({
        userId: authOv.user.id,
        brokerId: broker.id,
        accountNumber: 'EXN-OVERRIDE-4010',
        platform: 'MT5',
        accountTypeName: 'Standard',
        accountCurrency: 'USD',
      });
      expect(neverUnderAcct.status).toBe('rejected');
      expect(neverUnderAcct.rejectedReason).toContain('tidak berada di bawah jaringan IB');
      expect(neverUnderAcct.rejectedReason).not.toContain('LEFT');

      const baseParams = {
        accountId: rejectedAcct.id,
        adminId: admin.id,
        status: 'verified' as const,
        verificationSource: 'admin_manual' as const,
        verificationProof: 'Exness Partner Portal #client_id 56f754f7',
        note: 'Klien terkonfirmasi di Partner Portal sebagai klien aktif IB.',
      };

      await expect(adminReviewTradingAccount({ ...baseParams })).rejects.toThrow(
        'Tidak dapat memverifikasi akun'
      );
      await expect(
        adminReviewTradingAccount({ ...baseParams, overrideBrokerCheck: true, note: '' })
      ).rejects.toThrow('Override verifikasi IB wajib');
      await expect(
        adminReviewTradingAccount({ ...baseParams, overrideBrokerCheck: true, verificationProof: '' })
      ).rejects.toThrow('Override verifikasi IB wajib');

      const outcome = await adminReviewTradingAccount({ ...baseParams, overrideBrokerCheck: true });
      expect(outcome.account.status).toBe('verified');
      expect(outcome.account.partnerNetworkVerified).toBe(true);
      expect(outcome.account.brokerCheckOverridden).toBe(true);
      expect(outcome.account.verificationSource).toBe('admin_manual');
      expect(outcome.ibSync.ibStatus).toBe('verified');

      const auditRows = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.resourceId, String(rejectedAcct.id)));
      const verifyLog = auditRows.find((r) => r.action === 'trading_account_ib_verified');
      expect(verifyLog).toBeDefined();
      expect((verifyLog!.detailsJson as Record<string, unknown>).brokerCheckOverridden).toBe(true);

      await db
        .update(brokerClients)
        .set({ rawPayload: { under_ib: false, status: 'detached', client_status: 'left' } })
        .where(eq(brokerClients.accountNumber, 'EXN-OVERRIDE-4009'));

      await runPeriodicIbAffiliationAudit();
      const [afterAudit] = await db
        .select()
        .from(tradingAccounts)
        .where(eq(tradingAccounts.id, rejectedAcct.id));
      expect(afterAudit.status).toBe('verified');
      expect(afterAudit.partnerNetworkVerified).toBe(true);
      expect(afterAudit.brokerCheckOverridden).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('blocks HFM IB verification until the broker API is connected', async () => {
    const { admin } = await createTestSuperAdminToken();
    const [hfmUser] = await db
      .insert(users)
      .values({
        telegramId: '400010',
        firstName: 'HfmTrader',
        username: 'hfm_trader',
        referralCode: 'HFM40010',
      })
      .returning();
    const [hfm] = await db.select().from(brokers).where(eq(brokers.code, 'hfm'));

    const { account } = await submitUserTradingAccount({
      userId: hfmUser.id,
      brokerId: hfm.id,
      accountNumber: 'HFM-BLOCKED-1',
      platform: 'MT5',
      accountTypeName: 'Standard',
      accountCurrency: 'USD',
    });
    expect(account.status).toBe('rejected');
    expect(account.rejectedReason).toContain('HFM');
    expect(account.rejectedReason).toContain('API broker belum terhubung');

    await expect(
      adminReviewTradingAccount({
        accountId: account.id,
        adminId: admin.id,
        status: 'verified',
        verificationSource: 'admin_manual',
        verificationProof: 'Partner Portal screenshot',
        note: 'Manual check',
        overrideBrokerCheck: true,
      })
    ).rejects.toThrow('API broker belum terhubung');
  });

  it('revokes detached IB accounts during periodic audit, preserves earned balances for withdrawal & admin settlement, and protects withdrawals on tier downgrade', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const { token: adminToken } = await createTestSuperAdminToken();

      const authRev = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400007, first_name: 'AuditTrader', username: 'audit_trader' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

      const { broker: exness, account: revAcct } = await verifyUserTradingAccountForTest(
        authRev.user.id,
        'exness',
        'EXN-AUDIT-4007'
      );

      // Credit legitimate cashback earned while under IB ($60.00)
      const [comm] = await db
        .insert(brokerCommissions)
        .values({
          brokerId: exness.id,
          externalTxId: 'AUDIT-EARN-1',
          accountNumber: revAcct.accountNumber,
          tradingAccountId: revAcct.id,
          symbol: 'XAU/USD',
          volumeLots: '3.000000',
          commissionUsd: '150.000000',
          status: 'confirmed',
          periodDate: '2026-11-28',
          sourceType: 'api',
        })
        .returning();
      await processVerifiedBrokerCommission(comm.id);

      const [walletBeforeRev] = await db.select().from(wallets).where(eq(wallets.userId, authRev.user.id));
      expect(Number(walletBeforeRev.availableBalance)).toBeCloseTo(60.0, 4);

      // Broker API feed marks account as detached from IB Admin
      await db
        .update(brokerClients)
        .set({ rawPayload: { under_ib: false, status: 'detached' } })
        .where(
          and(
            eq(brokerClients.brokerId, exness.id),
            eq(brokerClients.accountNumber, revAcct.accountNumber)
          )
        );

      const auditRes = await fetch(`${baseUrl}/api/admin/ib-audit/run`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(auditRes.status).toBe(200);
      const auditBody = (await auditRes.json()) as { result: { revokedAccounts: number } };
      expect(auditBody.result.revokedAccounts).toBeGreaterThanOrEqual(1);

      // Member features locked with 403 & membership cleared, while earned balance ($60) is preserved
      expect(
        (await fetch(`${baseUrl}/api/signals`, { headers: { Authorization: `Bearer ${authRev.token}` } })).status
      ).toBe(403);

      const [userAfterRev] = await db.select().from(users).where(eq(users.id, authRev.user.id));
      expect(userAfterRev.ibStatus).toBe('revoked');
      expect(userAfterRev.membershipId).toBeNull();

      // Revoked user retains right to withdraw legitimately earned balance via /api/withdrawals
      const wdListRes = await fetch(`${baseUrl}/api/withdrawals`, {
        headers: { Authorization: `Bearer ${authRev.token}` },
      });
      expect(wdListRes.status).toBe(200);

      // Use USDT (payment method in USD so no external IDR exchange rate call is needed)
      const [usdtMethod] = await db.select().from(paymentMethods).where(eq(paymentMethods.code, 'usdt_trc20'));
      // Withdrawals require a manually verified payout account: create one and approve it as finance admin.
      const revAcctRes = await fetch(`${baseUrl}/api/payout-accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authRev.token}` },
        body: JSON.stringify({
          paymentMethodId: usdtMethod.id,
          accountHolderName: 'AuditTrader',
          accountNumber: 'TTestWalletAddr12345',
          bankOrNetwork: 'USDT TRC20',
        }),
      });
      expect(revAcctRes.status).toBe(201);
      const revAcctJson = (await revAcctRes.json()) as { account: { id: number; isVerified: boolean } };
      expect(revAcctJson.account.isVerified).toBe(false);
      const approveRes = await fetch(`${baseUrl}/api/admin/payout-accounts/${revAcctJson.account.id}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(approveRes.status).toBe(200);
      const wdRes = await fetch(`${baseUrl}/api/withdrawals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authRev.token}` },
        body: JSON.stringify({
          paymentMethodId: usdtMethod.id,
          userPaymentAccountId: revAcctJson.account.id,
          accountHolderName: 'AuditTrader',
          accountNumber: 'TTestWalletAddr12345',
          bankOrNetwork: 'USDT TRC20',
          amountUsd: '25.000000',
          idempotencyKey: 'wd_revoked_earned_4007',
        }),
      });
      expect(wdRes.status).toBe(201);

      // Admin settles remaining $50.00 balance via /api/admin/users/:id/settle-balance
      const settleRes = await fetch(`${baseUrl}/api/admin/users/${authRev.user.id}/settle-balance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          settlementMethod: 'USDT TRC20 Manual',
          txReference: 'TX-SETTLE-4007',
          note: 'Final IB revocation settlement',
        }),
      });
      expect(settleRes.status).toBe(201);

      const [walletSettled] = await db.select().from(wallets).where(eq(wallets.userId, authRev.user.id));
      expect(Number(walletSettled.availableBalance)).toBeCloseTo(0, 4);
      expect(Number(walletSettled.reservedBalance)).toBeCloseTo(25.0, 4);

      const settleAudit = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'revoked_user_balance_settled'));
      expect(settleAudit.some((l) => l.resourceId === String(authRev.user.id))).toBe(true);
      const ledgerRows = await db.select().from(ledgerEntries).where(eq(ledgerEntries.userId, authRev.user.id));
      expect(ledgerRows.length).toBeGreaterThanOrEqual(2);

      // Verify tier downgrade (Platinum -> Bronze) blocks Platinum journal (403) but still allows earned balance withdrawal (201)
      const authDown = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400008, first_name: 'DowngradedVip', username: 'downgraded_vip' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

      await verifyUserTradingAccountForTest(authDown.user.id, 'exness', 'EXN-DOWN-4008');
      const [platinumTier] = await db.select().from(memberships).where(eq(memberships.tier, 'platinum'));
      await db
        .update(users)
        .set({
          membershipId: platinumTier.id,
          vipOverrideManual: true,
          membershipExpiresAt: new Date(Date.now() - 30_000),
        })
        .where(eq(users.id, authDown.user.id));
      await db
        .update(wallets)
        .set({ availableBalance: '30.000000', lifetimeCashback: '30.000000' })
        .where(eq(wallets.userId, authDown.user.id));

      await runMembershipAndRewardLifecycle();
      expect(
        (await fetch(`${baseUrl}/api/journal`, { headers: { Authorization: `Bearer ${authDown.token}` } })).status
      ).toBe(403);

      const downAcctRes = await fetch(`${baseUrl}/api/payout-accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authDown.token}` },
        body: JSON.stringify({
          paymentMethodId: usdtMethod.id,
          accountHolderName: 'DowngradedVip',
          accountNumber: 'TDowngradeWallet1234',
          bankOrNetwork: 'USDT TRC20',
        }),
      });
      expect(downAcctRes.status).toBe(201);
      const downAcctJson = (await downAcctRes.json()) as { account: { id: number } };
      expect(
        (
          await fetch(`${baseUrl}/api/admin/payout-accounts/${downAcctJson.account.id}/approve`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        ).status
      ).toBe(200);
      const downWdRes = await fetch(`${baseUrl}/api/withdrawals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authDown.token}` },
        body: JSON.stringify({
          paymentMethodId: usdtMethod.id,
          userPaymentAccountId: downAcctJson.account.id,
          accountHolderName: 'DowngradedVip',
          accountNumber: 'TDowngradeWallet1234',
          bankOrNetwork: 'USDT TRC20',
          amountUsd: '20.000000',
          idempotencyKey: 'wd_downgraded_4008',
        }),
      });
      expect(downWdRes.status).toBe(201);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  }, 25_000);

  it('supports ExcelJS .xlsx/.csv round-trip import/export, blocks prototype-pollution keys, and neutralizes formula injection', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['Account', 'Ticket', 'Symbol', 'Lots', 'Commission', '__proto__', 'constructor']);
    ws.addRow(['HFM88001234', 'TX-XLSX-9001', 'XAU/USD', 1.5, 15.25, 'polluted', 'bad']);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const parsed = await parseSpreadsheetBuffer(xlsxBuf, 'partner-report.xlsx');
    expect(parsed.headers).toEqual(['Account', 'Ticket', 'Symbol', 'Lots', 'Commission']);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].Account).toBe('HFM88001234');
    expect(parsed.rows[0].Commission).toBe('15.25');
    expect(Object.prototype.hasOwnProperty.call(parsed.rows[0], 'constructor')).toBe(false);

    // Export sanitization: formula injection neutralized, negative numeric strings preserved
    const exportCsv = await buildSpreadsheetExportBuffer({
      sheetName: 'FinancialLedger',
      headers: ['ID', 'AmountUSD', 'Description'],
      rows: [
        { ID: 1, AmountUSD: '-25.500000', Description: "=CMD|'/C calc'!A0" },
        { ID: 2, AmountUSD: '10.000000', Description: '+SUM(A1:A2)' },
      ],
      format: 'csv',
    });
    const csvText = exportCsv.toString('utf8');
    expect(csvText).toContain('-25.500000');
    expect(csvText).toContain("'=CMD");
    expect(csvText).toContain("'+SUM(A1:A2)");

    const exportXlsx = await buildSpreadsheetExportBuffer({
      sheetName: 'FinancialLedger',
      headers: ['ID', 'AmountUSD', 'Description'],
      rows: [{ ID: 1, AmountUSD: '10.000000', Description: 'Safe row' }],
      format: 'xlsx',
    });
    expect(exportXlsx.subarray(0, 2).toString('utf8')).toBe('PK');

    // Legacy binary OLE2 .xls signature must be rejected safely
    const ole2Fake = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
    await expect(parseSpreadsheetBuffer(ole2Fake, 'legacy.xls')).rejects.toThrow(/Legacy binary \.xls/i);
  });

  it('grants @kenz_saa full Diamond VIP access across HTTP and WebSocket via verified Telegram ID while blocking username spoofing and preserving financial security', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const wss = attachVipChatWebSocketServer(server);
    const prevKenzId = process.env.TELEGRAM_ADMIN_KENZ_SAA_ID;
    const prevSuperIds = process.env.TELEGRAM_SUPER_ADMIN_IDS;
    const prevEnableAi = process.env.ENABLE_AI_ANALYSIS;
    const KENZ_NUMERIC_ID = 5336448628;

    try {
      const addr = server.address() as { port: number };
      const baseHttp = `http://127.0.0.1:${addr.port}`;
      const baseWs = `ws://127.0.0.1:${addr.port}/ws/vip-chat`;
      const { admin, token: adminToken } = await createTestSuperAdminToken();

      // 1. Admin settings rejects mutable username entries for telegram_super_admin_ids
      const badSettingRes = await fetch(`${baseHttp}/api/admin/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ key: 'telegram_super_admin_ids', value: '@kenz_saa' }),
      });
      expect(badSettingRes.status).toBe(400);

      // Built-in numeric ID 5336448628 works even without env overrides
      delete process.env.TELEGRAM_ADMIN_KENZ_SAA_ID;
      delete process.env.TELEGRAM_SUPER_ADMIN_IDS;
      process.env.ENABLE_AI_ANALYSIS = 'true';

      const settingsGetRes = await fetch(`${baseHttp}/api/admin/settings`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(settingsGetRes.status).toBe(200);
      const settingsJson = (await settingsGetRes.json()) as {
        integrationFlags: { kenzSaaAdminConfigured: boolean };
      };
      expect(settingsJson.integrationFlags.kenzSaaAdminConfigured).toBe(true);

      // Seed a Diamond-only approved signal with indicator/structure payload (ensure no prior open XAU/USD signal blocks partial unique index)
      await db.delete(tradingSignals).where(eq(tradingSignals.instrument, 'XAU/USD'));
      const [diamondSig] = await db
        .insert(tradingSignals)
        .values({
          instrument: 'XAU/USD',
          direction: 'BUY',
          timeframe: 'M15',
          entryRange: '2640.00 - 2642.00',
          stopLoss: '2632.00',
          tp1: '2655.00',
          tp2: '2668.00',
          tp3: '2685.00',
          confluenceScore: 92,
          analysis: 'Institutional Diamond liquidity sweep setup',
          vipOnly: true,
          minMembershipTier: 'diamond',
          approvalStatus: 'approved',
          status: 'active',
          indicatorsJson: { rsi14: 44.2, adx: 31.5, ema20: 2639.5 },
          marketStructureJson: { regime: 'bullish_trend', bias: 'long' },
        })
        .returning();

      // 2. Authenticate real @kenz_saa by verified Telegram User ID (unverified IB, 0 lots, 0 trading accounts)
      const kenzAuth = await fetch(`${baseHttp}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: KENZ_NUMERIC_ID, first_name: 'Kenz', username: 'kenz_saa' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number; ibStatus: string; isVipSuperAdmin: boolean } }>);

      expect(kenzAuth.user.ibStatus).toBe('unverified');
      expect(kenzAuth.user.isVipSuperAdmin).toBe(true);

      const meRes = await fetch(`${baseHttp}/api/auth/me`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      }).then((r) => r.json() as Promise<{ user: { isVipSuperAdmin: boolean; ibStatus: string } }>);
      expect(meRes.user.isVipSuperAdmin).toBe(true);
      expect(meRes.user.ibStatus).toBe('unverified');

      const dashRes = await fetch(`${baseHttp}/api/dashboard`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(dashRes.status).toBe(200);
      const dashJson = (await dashRes.json()) as {
        user: { ibStatus: string; isVipSuperAdmin: boolean };
        featureAccess: {
          isVipSuperAdmin: boolean;
          currentTier: string;
          currentRank: number;
          gates: Record<string, { allowed: boolean; reason: string }>;
        };
      };
      expect(dashJson.user.ibStatus).toBe('unverified');
      expect(dashJson.user.isVipSuperAdmin).toBe(true);
      expect(dashJson.featureAccess.isVipSuperAdmin).toBe(true);
      expect(dashJson.featureAccess.currentTier).toBe('diamond');
      expect(dashJson.featureAccess.currentRank).toBeGreaterThanOrEqual(5);

      const gateEntries = Object.entries(dashJson.featureAccess.gates);
      expect(gateEntries.length).toBe(16);
      for (const [, gate] of gateEntries) {
        expect(gate.allowed).toBe(true);
        expect(gate.reason).toBe('ok');
      }

      const vipRes = await fetch(`${baseHttp}/api/vip`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(vipRes.status).toBe(200);
      const vipJson = (await vipRes.json()) as {
        isVipSuperAdmin: boolean;
        vipSignalAccess: boolean;
        currentTier: { tier: string; rank: number };
      };
      expect(vipJson.isVipSuperAdmin).toBe(true);
      expect(vipJson.vipSignalAccess).toBe(true);
      expect(vipJson.currentTier.tier).toBe('diamond');

      // 3. Verify all VIP HTTP endpoints unlock for unverified @kenz_saa
      const signalsRes = await fetch(`${baseHttp}/api/signals`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(signalsRes.status).toBe(200);
      const signalsJson = (await signalsRes.json()) as {
        signals: Array<{ id: number; locked: boolean; indicatorsJson: unknown }>;
      };
      const unlockedDiamondSig = signalsJson.signals.find((s) => s.id === diamondSig.id);
      expect(unlockedDiamondSig).toBeDefined();
      expect(unlockedDiamondSig?.locked).toBe(false);
      expect(unlockedDiamondSig?.indicatorsJson).toBeTruthy();

      expect(
        (await fetch(`${baseHttp}/api/signals/${diamondSig.id}/chart`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/scanner`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/alerts`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/ai-analysis/outlook`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kenzAuth.token}` },
          body: JSON.stringify({ timeframe: 'H4' }),
        })).status
      ).toBe(201);
      expect(
        (await fetch(`${baseHttp}/api/news-analyzer`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/news-analyzer/briefing`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kenzAuth.token}` },
          body: JSON.stringify({ currency: 'USD' }),
        })).status
      ).toBe(201);

      expect(
        (await fetch(`${baseHttp}/api/journal`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kenzAuth.token}` },
          body: JSON.stringify({
            symbol: 'XAU/USD',
            direction: 'BUY',
            lotSize: 0.5,
            entryPrice: 2641.5,
            exitPrice: 2652.5,
            pnlUsd: 550,
            followedPlan: true,
          }),
        })).status
      ).toBe(201);
      expect(
        (await fetch(`${baseHttp}/api/journal`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/journal/ai-review`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        })).status
      ).toBe(201);
      expect(
        (await fetch(`${baseHttp}/api/risk-guardian`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);

      const commRes = await fetch(`${baseHttp}/api/community`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(commRes.status).toBe(200);
      const commJson = (await commRes.json()) as {
        communities: Array<{ eligible: boolean }>;
      };
      expect(commJson.communities.length).toBeGreaterThan(0);
      expect(commJson.communities.every((c) => c.eligible)).toBe(true);

      const roomsRes = await fetch(`${baseHttp}/api/vip-chat/rooms`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(roomsRes.status).toBe(200);
      const roomsJson = (await roomsRes.json()) as {
        isVipSuperAdmin?: boolean;
        rooms: Array<{ roomCode: string; eligible: boolean }>;
      };
      expect(roomsJson.isVipSuperAdmin).toBe(true);
      expect(roomsJson.rooms.length).toBe(4);
      expect(roomsJson.rooms.every((r) => r.eligible)).toBe(true);

      // Post into diamond-vault over HTTP
      const chatPostRes = await fetch(`${baseHttp}/api/vip-chat/rooms/diamond-vault/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kenzAuth.token}` },
        body: JSON.stringify({ message: 'Admin Super Bypass Diamond Room Check', instrumentTag: 'XAU/USD' }),
      });
      expect(chatPostRes.status).toBe(201);

      // Moderation delete: create a Diamond user message and verify @kenz_saa can moderate-delete it
      const { user: diamondSender } = await upsertTelegramUser({
        id: '999888111',
        first_name: 'MemberDia',
        username: 'member_dia_test',
      });
      await verifyUserTradingAccountForTest(diamondSender.id, 'exness', 'EXN-KENZ-MOD-1');
      const [diaTier] = await db.select().from(memberships).where(eq(memberships.tier, 'diamond'));
      await db
        .update(users)
        .set({ membershipId: diaTier.id, vipOverrideManual: true })
        .where(eq(users.id, diamondSender.id));
      const memberMsg = await postVipChatMessage(diamondSender.id, 'diamond-vault', {
        message: 'Member message to moderate',
      });
      const modDelRes = await fetch(`${baseHttp}/api/vip-chat/messages/${memberMsg.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(modDelRes.status).toBe(200);

      expect(
        (await fetch(`${baseHttp}/api/exclusive-indicators`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/concierge`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/rewards`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/rewards/checkin`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        })).status
      ).toBe(201);

      // 4. WebSocket /ws/vip-chat connects, joins diamond-vault, and sends message cleanly for unverified @kenz_saa
      const kenzWs = await new Promise<WebSocket>((resolve, reject) => {
        const sock = new WebSocket(`${baseWs}?token=${encodeURIComponent(kenzAuth.token)}`);
        sock.once('message', (data) => {
          const msg = JSON.parse(data.toString()) as { type: string };
          expect(msg.type).toBe('connected');
          resolve(sock);
        });
        sock.once('error', reject);
      });

      const wsJoinedPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for room:joined and chat:message')), 4000);
        let sawJoined = false;
        let sawMessage = false;
        kenzWs.on('message', (raw) => {
          const payload = JSON.parse(raw.toString()) as { type: string; roomCode?: string };
          if (payload.type === 'room:joined' && payload.roomCode === 'diamond-vault') {
            sawJoined = true;
            kenzWs.send(JSON.stringify({ type: 'chat:send', roomCode: 'diamond-vault', message: 'WS Diamond Ping' }));
          } else if (payload.type === 'chat:message' && payload.roomCode === 'diamond-vault') {
            sawMessage = true;
          }
          if (sawJoined && sawMessage) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      kenzWs.send(JSON.stringify({ type: 'room:join', roomCode: 'diamond-vault' }));
      await wsJoinedPromise;
      kenzWs.close();

      // 5. All 4 previously-locked Diamond features (Referral, Cashback Center, Leaderboard, Wallet) unlock for verified ID 5336448628
      const refRes = await fetch(`${baseHttp}/api/referrals`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(refRes.status).toBe(200);
      const refJson = (await refRes.json()) as { referralCode: string; referralUrl: string };
      expect(refJson.referralCode).toBeTruthy();

      const cbRes = await fetch(`${baseHttp}/api/wallet/cashback-history`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(cbRes.status).toBe(200);

      const lbRes = await fetch(`${baseHttp}/api/leaderboard`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(lbRes.status).toBe(200);

      const walletRes = await fetch(`${baseHttp}/api/wallet`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(walletRes.status).toBe(200);
      const walletJson = (await walletRes.json()) as {
        wallet: { availableBalance: string; pendingBalance: string; lifetimeCashback: string };
      };
      // Balances must never be fabricated or modified
      expect(Number(walletJson.wallet.availableBalance)).toBe(0);
      expect(Number(walletJson.wallet.pendingBalance)).toBe(0);
      expect(Number(walletJson.wallet.lifetimeCashback)).toBe(0);

      expect(
        (await fetch(`${baseHttp}/api/wallet/ledger`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/payment-methods`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/payout-accounts`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${baseHttp}/api/withdrawals`, { headers: { Authorization: `Bearer ${kenzAuth.token}` } })).status
      ).toBe(200);

      // Attempting a withdrawal with $0 balance is still rejected safely by ledger balance checks
      const [pmRow] = await db.select().from(paymentMethods).limit(1);
      if (pmRow) {
        const unbackedWdRes = await fetch(`${baseHttp}/api/withdrawals`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kenzAuth.token}` },
          body: JSON.stringify({
            paymentMethodId: pmRow.id,
            accountHolderName: 'Kenz Test',
            accountNumber: '1234567890',
            bankOrNetwork: pmRow.name,
            amountUsd: '50.00',
          }),
        });
        expect(unbackedWdRes.status).toBeGreaterThanOrEqual(400);
      }

      // 6. Username spoofing MUST FAIL: another Telegram User ID claiming username='kenz_saa'
      const spoofAuth = await fetch(`${baseHttp}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 777666555, first_name: 'Spoofer', username: 'kenz_saa' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number; isVipSuperAdmin: boolean } }>);

      expect(spoofAuth.user.isVipSuperAdmin).toBe(false);
      expect(
        (await fetch(`${baseHttp}/api/signals`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/scanner`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/vip-chat/rooms`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/exclusive-indicators`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/concierge`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/referrals`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/wallet`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/wallet/cashback-history`, {
          headers: { Authorization: `Bearer ${spoofAuth.token}` },
        })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/leaderboard`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/withdrawals`, { headers: { Authorization: `Bearer ${spoofAuth.token}` } })).status
      ).toBe(403);

      // Spoofer rejected on WebSocket upgrade
      await new Promise<void>((resolve, reject) => {
        const sock = new WebSocket(`${baseWs}?token=${encodeURIComponent(spoofAuth.token)}`);
        sock.on('open', () => {
          sock.close();
          reject(new Error('Expected spoofed user WebSocket handshake to be rejected'));
        });
        sock.on('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(403);
          res.resume();
          resolve();
        });
        sock.on('error', () => resolve());
      });

      // Dev preview sandbox gets isVipSuperAdmin=false and cannot access VIP routes or super-admin features
      const previewAuth = await fetch(`${baseHttp}/api/auth/dev-preview`, { method: 'POST' })
        .then((r) => r.json() as Promise<{ token: string; isDevPreview: boolean }>);
      expect(previewAuth.isDevPreview).toBe(true);
      const previewMe = await fetch(`${baseHttp}/api/auth/me`, {
        headers: { Authorization: `Bearer ${previewAuth.token}` },
      }).then((r) => r.json() as Promise<{ user: { isVipSuperAdmin: boolean } }>);
      expect(previewMe.user.isVipSuperAdmin).toBe(false);
      expect(
        (await fetch(`${baseHttp}/api/exclusive-indicators`, { headers: { Authorization: `Bearer ${previewAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/referrals`, { headers: { Authorization: `Bearer ${previewAuth.token}` } })).status
      ).toBe(403);
      expect(
        (await fetch(`${baseHttp}/api/wallet`, { headers: { Authorization: `Bearer ${previewAuth.token}` } })).status
      ).toBe(403);

      // 7. Points-to-USD wallet minting remains strictly IB-verified even for @kenz_saa

      const storeItems = await db.select().from(rewardStoreItems);
      const usd2 = storeItems.find((i) => i.code === 'wallet_usd_2')!;
      await db
        .update(users)
        .set({ rewardPointsBalance: 10000 })
        .where(eq(users.id, kenzAuth.user.id));
      await db
        .insert(appSettings)
        .values({ key: 'enable_points_cash_conversion', value: 'true', updatedByAdminId: admin.id })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: { value: 'true', updatedByAdminId: admin.id },
        });
      await db
        .update(rewardStoreItems)
        .set({ isActive: true })
        .where(eq(rewardStoreItems.id, usd2.id));

      await expect(redeemStoreItem(kenzAuth.user.id, usd2.id)).rejects.toThrow(/IB/i);
      const usdRedeemHttp = await fetch(`${baseHttp}/api/rewards/store/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${kenzAuth.token}` },
        body: JSON.stringify({ itemId: usd2.id }),
      });
      expect(usdRedeemHttp.status).toBe(403);

      await db
        .update(appSettings)
        .set({ value: 'false' })
        .where(eq(appSettings.key, 'enable_points_cash_conversion'));
      await db
        .update(rewardStoreItems)
        .set({ isActive: false })
        .where(eq(rewardStoreItems.id, usd2.id));
    } finally {
      if (prevKenzId === undefined) delete process.env.TELEGRAM_ADMIN_KENZ_SAA_ID;
      else process.env.TELEGRAM_ADMIN_KENZ_SAA_ID = prevKenzId;
      if (prevSuperIds === undefined) delete process.env.TELEGRAM_SUPER_ADMIN_IDS;
      else process.env.TELEGRAM_SUPER_ADMIN_IDS = prevSuperIds;
      if (prevEnableAi === undefined) delete process.env.ENABLE_AI_ANALYSIS;
      else process.env.ENABLE_AI_ANALYSIS = prevEnableAi;
      wss.close();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  }, 30_000);

  it('computes accurate indicators, blocks stale/invalid OHLCV, prevents duplicate ETH/USD H4 or signal cards, and computes settled-only Diamond analytics', async () => {
    // 1. Validate OHLCV sanitization & stale handling (never fabricate numbers)
    const nowSec = Math.floor(Date.now() / 1000);
    const badAndGoodBars: OhlcvBar[] = [
      { time: nowSec - 10000, open: 3000, high: 2990, low: 3010, close: 3000, volume: 100, isClosed: true }, // invalid high < low
      { time: nowSec - 9000, open: -10, high: 10, low: 5, close: 8, volume: 100, isClosed: true }, // invalid negative
    ];
    let badGoodClose = 3000;
    const bullCyclePattern = [0.9, 0.8, -1.3, -1.2, -0.7, 0.8, 1.0, 0.9, -0.2, 0.35];
    for (let i = 0; i < 220; i++) {
      // Realistic uptrend with rhythmic pullbacks (RSI ~61, ADX ~23, healthy EMA stack, MACD > 0)
      const delta = bullCyclePattern[i % bullCyclePattern.length] * 2.5;
      const open = badGoodClose;
      badGoodClose = open + delta;
      const high = Math.max(open, badGoodClose) + 2.2;
      const low = Math.min(open, badGoodClose) - 2.2;
      badAndGoodBars.push({
        time: nowSec - (220 - i) * 4 * 3600,
        open: Number(open.toFixed(2)),
        high: Number(high.toFixed(2)),
        low: Number(low.toFixed(2)),
        close: Number(badGoodClose.toFixed(2)),
        volume: 1200 + i * 15 + (delta > 0 ? 400 : 0),
        isClosed: true,
      });
    }
    const validation = validateOhlcvBars(badAndGoodBars, 'H4');
    expect(validation.rejectedCount).toBe(2);
    expect(validation.validBars.length).toBe(220);
    expect(validation.isValid).toBe(true);
    expect(validation.isStale).toBe(false);

    const staleReport = validateOhlcvBars(
      validation.validBars.map((b) => ({ ...b, time: b.time - 20 * 24 * 3600 })),
      'H4'
    );
    expect(staleReport.isStale).toBe(true);

    // 2. Compute complete indicator snapshot & overlay series
    const snap = computeIndicatorSnapshot(validation.validBars)!;
    expect(snap).not.toBeNull();
    expect(snap.rsi14).not.toBeNull();
    expect(snap.macd).not.toBeNull();
    expect(snap.adx14).not.toBeNull();
    expect(snap.adx14!.plusDi).toBeGreaterThan(snap.adx14!.minusDi);
    expect(snap.atr14).toBeGreaterThan(0);
    expect(snap.ema20).toBeGreaterThan(snap.ema50!);
    expect(snap.ema50).toBeGreaterThan(snap.ema200!);
    expect(snap.bollinger).not.toBeNull();
    expect(snap.stochastic).not.toBeNull();
    expect(snap.volumeAnalysis.available).toBe(true);
    expect(snap.strengthAnalysis.bullishPct).toBeGreaterThan(55);

    const series = computeIndicatorSeries(validation.validBars);
    expect(series.ema20.length).toBeGreaterThan(150);
    expect(series.ema50.length).toBeGreaterThan(150);
    expect(series.ema200.length).toBeGreaterThan(10);
    expect(series.bbUpper.length).toBeGreaterThan(150);

    // 3. Multi-indicator setup produces BUY on strong trend, SELL on downtrend, and WAIT when stale or choppy
    const buySetup = analyzeMultiIndicatorSetup({
      symbol: 'ETH/USD',
      timeframe: 'H4',
      bars: validation.validBars,
      snap,
      htfTrend: 'bullish',
      decimals: 2,
      minRiskReward: 1.5,
      isStale: false,
    });
    expect(buySetup.decision).toBe('BUY');
    expect(buySetup.confidenceScore).toBeGreaterThanOrEqual(58);
    expect(buySetup.stopLoss).toBeLessThan(buySetup.entryMin!);
    expect(buySetup.tp1).toBeGreaterThan(buySetup.entryMax!);
    expect(buySetup.reasons.length).toBeGreaterThan(0);

    const staleWaitSetup = analyzeMultiIndicatorSetup({
      symbol: 'ETH/USD',
      timeframe: 'H4',
      bars: validation.validBars,
      snap,
      htfTrend: 'bullish',
      decimals: 2,
      isStale: true,
    });
    expect(staleWaitSetup.decision).toBe('WAIT');

    let downClose = 3800;
    const bearCyclePattern = [1.0, 0.9, -1.1, -1.0, -0.5, 0.8, 1.0, 0.9, -0.15, 0.45];
    const downBars: OhlcvBar[] = Array.from({ length: 220 }, (_, i) => {
      const delta = -bearCyclePattern[i % bearCyclePattern.length] * 3.0;
      const open = downClose;
      downClose = open + delta;
      return {
        time: nowSec - (220 - i) * 4 * 3600,
        open: Number(open.toFixed(2)),
        high: Number((Math.max(open, downClose) + 2.2).toFixed(2)),
        low: Number((Math.min(open, downClose) - 2.2).toFixed(2)),
        close: Number(downClose.toFixed(2)),
        volume: 1500 + i * 10 + (delta < 0 ? 400 : 0),
        isClosed: true,
      };
    });
    const downSnap = computeIndicatorSnapshot(downBars)!;
    const sellSetup = analyzeMultiIndicatorSetup({
      symbol: 'BTC/USD',
      timeframe: 'H4',
      bars: downBars,
      snap: downSnap,
      htfTrend: 'bearish',
      decimals: 2,
      minRiskReward: 1.5,
      isStale: false,
    });
    expect(sellSetup.decision).toBe('SELL');
    expect(sellSetup.stopLoss).toBeGreaterThan(sellSetup.entryMax!);
    expect(sellSetup.tp1).toBeLessThan(sellSetup.entryMin!);

    // 4. Scanner deduplication + policy checks: XAU/USD, BTC/USD & ETH/USD allowed on M5..H1; H4/D1 rejected for signal entry
    let h1XauClose = 2650;
    const h1XauBars: OhlcvBar[] = Array.from({ length: 220 }, (_, i) => {
      const delta = bullCyclePattern[i % bullCyclePattern.length] * 1.4;
      const open = h1XauClose;
      h1XauClose = open + delta;
      return {
        time: nowSec - (220 - i) * 3600,
        open: Number(open.toFixed(2)),
        high: Number((Math.max(open, h1XauClose) + 1.2).toFixed(2)),
        low: Number((Math.min(open, h1XauClose) - 1.2).toFixed(2)),
        close: Number(h1XauClose.toFixed(2)),
        volume: 1400 + i * 12 + (delta > 0 ? 400 : 0),
        isClosed: true,
      };
    });
    let h1BtcClose = 88000;
    const h1BtcBars: OhlcvBar[] = Array.from({ length: 220 }, (_, i) => {
      const delta = -bullCyclePattern[i % bullCyclePattern.length] * 45;
      const open = h1BtcClose;
      h1BtcClose = open + delta;
      return {
        time: nowSec - (220 - i) * 3600,
        open: Number(open.toFixed(2)),
        high: Number((Math.max(open, h1BtcClose) + 40).toFixed(2)),
        low: Number((Math.min(open, h1BtcClose) - 40).toFixed(2)),
        close: Number(h1BtcClose.toFixed(2)),
        volume: 2200 + i * 15 + (delta < 0 ? 500 : 0),
        isClosed: true,
      };
    });

    await persistMarketCandles('ETH/USD', 'H4', validation.validBars, 'test_ohlcv');
    await persistMarketCandles('XAU/USD', 'H4', validation.validBars, 'test_ohlcv');
    await persistMarketCandles('XAU/USD', 'M15', h1XauBars.map((b, idx) => ({ ...b, time: nowSec - (220 - idx) * 900 })), 'test_ohlcv');
    await persistMarketCandles('BTC/USD', 'H4', downBars, 'test_ohlcv');
    await persistMarketCandles('BTC/USD', 'M15', h1BtcBars, 'test_ohlcv');
    await db.update(marketInstruments).set({ isEnabled: true, providerSupported: true }).where(eq(marketInstruments.symbol, 'ETH/USD'));
    await db.update(marketInstruments).set({ isEnabled: true, providerSupported: true }).where(eq(marketInstruments.symbol, 'XAU/USD'));
    await db.update(marketInstruments).set({ isEnabled: true, providerSupported: true }).where(eq(marketInstruments.symbol, 'BTC/USD'));

    await runMarketScannerPass(['H4']);
    await runMarketScannerPass(['H4']);
    const ethScannerRows = await db
      .select()
      .from(marketScannerResults)
      .where(and(eq(marketScannerResults.symbol, 'ETH/USD'), eq(marketScannerResults.timeframe, 'H4')));
    expect(ethScannerRows.length).toBe(1);
    const overview = await getLatestScannerOverview({ symbol: 'ETH/USD', timeframe: 'H4' });
    expect(overview.length).toBe(1);

    // 5. Signal pair/timeframe enforcement, AI UNAVAILABLE blocking, concurrency lock, DB unique guard & settled-only analytics
    await db.delete(tradingSignals);
    await db.delete(aiAnalysisRecords);
    const prevEngineEnv = process.env.ENABLE_SIGNAL_ENGINE;
    const prevGemKeySignal = process.env.GEMINI_API_KEY;
    const origFetchSignal = globalThis.fetch;
    process.env.ENABLE_SIGNAL_ENGINE = 'true';
    try {
      // H4 & D1 MUST be rejected for automated signal entry; ETH/USD removed by user decision 16 Dec 2026
      const rejectedH4Scan = await runAutomatedSignalScan({ timeframes: ['H4', 'D1'], symbols: ['XAU/USD'] });
      expect(rejectedH4Scan.signalsGenerated).toBe(0);
      expect(rejectedH4Scan.rejectedReasons.some((r) => r.strategy === 'timeframe_policy')).toBe(true);

      expect(isSignalPairAllowed('ETH/USD')).toBe(false);
      expect(isSignalPairAllowed('EUR/USD')).toBe(false);
      expect(isSignalTimeframeAllowed('H4')).toBe(false);
      expect(isSignalTimeframeAllowed('H1')).toBe(false); // M5/M15 only since 22 Dec 2026
      expect(isSignalTimeframeAllowed('M15')).toBe(true);
      expect(isSignalTimeframeAllowed('M30')).toBe(false);

      // Missing GEMINI_API_KEY (AI UNAVAILABLE) MUST block automated publication
      delete process.env.GEMINI_API_KEY;
      const unavailScan = await runAutomatedSignalScan({ timeframes: ['M15'], symbols: ['XAU/USD'] });
      expect(unavailScan.signalsGenerated).toBe(0);
      expect(
        unavailScan.rejectedReasons.some((r) =>
          r.reasons.some((msg) => msg.includes('UNAVAILABLE') || msg.includes('AI'))
        )
      ).toBe(true);

      // With AI APPROVE active, concurrent scan on XAU/USD M15 must yield strictly 1 active signal (never duplicates)
      await db.delete(aiAnalysisRecords);
      process.env.GEMINI_API_KEY = 'AIzaSyTestFakeKeyConcurrency123456';
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('generativelanguage.googleapis.com')) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      {
                        text: JSON.stringify({
                          aiMarketBias: 'Bullish',
                          decision: 'APPROVE',
                          aiConfidenceScore: 81,
                          aiSummary: 'H1 dan M15 selaras bullish dengan jarak SL/TP proporsional.',
                          idealEntryZone: 'Pullback area EMA20',
                          supportingFactors: ['EMA20 > EMA50 > EMA200', 'M15-H1 selaras'],
                          mainRisks: ['Perhatikan reaksi pada resistance terdekat'],
                          invalidationConditions: 'Close H1 di bawah EMA50',
                          rejectionReason: null,
                        }),
                      },
                    ],
                  },
                  finishReason: 'STOP',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return origFetchSignal(input, init);
      }) as typeof fetch;

      const [scan1, scan2] = await Promise.all([
        runAutomatedSignalScan({ timeframes: ['M15'], symbols: ['XAU/USD'] }),
        runAutomatedSignalScan({ timeframes: ['M15'], symbols: ['XAU/USD'] }),
      ]);
      expect(scan1.signalsGenerated + scan2.signalsGenerated).toBe(1);

      // Cross-timeframe attempt on XAU/USD (e.g. M5 while M15 is open) must be blocked strictly
      const crossTfScan = await runAutomatedSignalScan({ timeframes: ['M5'], symbols: ['XAU/USD'] });
      expect(crossTfScan.signalsGenerated).toBe(0);
      expect(crossTfScan.rejectedReasons.some((r) => r.strategy === 'single_active_pair_guard')).toBe(true);

      const activeXau = await db
        .select()
        .from(tradingSignals)
        .where(eq(tradingSignals.instrument, 'XAU/USD'));
      expect(activeXau.length).toBe(1);
      expect(activeXau[0].approvalStatus).toBe('approved');
      expect(activeXau[0].status).toBe('active');

      // PostgreSQL partial unique index must also reject opposite SELL insertion for XAU/USD
      await expect(
        db.insert(tradingSignals).values({
          instrument: 'XAU/USD',
          direction: 'SELL',
          timeframe: 'M15',
          entryRange: '2950.00 - 2951.00',
          entryMin: '2950.000000',
          entryMax: '2951.000000',
          stopLoss: '2960.00',
          stopLossNum: '2960.000000',
          tp1: '2940.00',
          tp1Num: '2940.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 80,
          status: 'active',
          approvalStatus: 'approved',
          analysis: 'Conflicting opposite direction test',
        })
      ).rejects.toThrow();

      // With ONLY 1 active signal and 0 closed signals, Win Rate must strictly be 0% (active excluded!)
      const activeOnlyPerf = await getSignalPerformanceMetrics();
      expect(activeOnlyPerf.summary.totalSignals).toBe(1);
      expect(activeOnlyPerf.summary.activeCount).toBe(1);
      expect(activeOnlyPerf.summary.closedCount).toBe(0);
      expect(activeOnlyPerf.summary.winRatePct).toBe(0);

      // Insert 2 settled trades (1 TP3 win +2.0R, 1 SL loss -1R) and confirm active trade still excluded
      await db.insert(tradingSignals).values([
        {
          instrument: 'XAU/USD',
          direction: 'BUY',
          timeframe: 'M15',
          entryRange: '2650.00 - 2652.00',
          entryMin: '2650.000000',
          entryMax: '2652.000000',
          stopLoss: '2640.00',
          stopLossNum: '2640.000000',
          tp1: '2662.00',
          tp1Num: '2662.000000',
          tp2: '2667.50',
          tp2Num: '2667.500000',
          tp3: '2673.00',
          tp3Num: '2673.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 84,
          realizedR: '2.0000',
          status: 'tp3_reached',
          approvalStatus: 'approved',
          closedAt: new Date(),
          analysis: 'Settled TP3 winner',
        },
        {
          instrument: 'BTC/USD',
          direction: 'SELL',
          timeframe: 'M15',
          entryRange: '85000.00 - 85100.00',
          entryMin: '85000.000000',
          entryMax: '85100.000000',
          stopLoss: '85500.00',
          stopLossNum: '85500.000000',
          tp1: '84600.00',
          tp1Num: '84600.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 71,
          realizedR: '-1.0000',
          status: 'sl_reached',
          approvalStatus: 'approved',
          closedAt: new Date(),
          analysis: 'Settled SL loss',
        },
      ]);

      const settledPerf = await getSignalPerformanceMetrics();
      expect(settledPerf.summary.totalSignals).toBe(3);
      expect(settledPerf.summary.activeCount).toBe(1);
      expect(settledPerf.summary.closedCount).toBe(2);
      expect(settledPerf.summary.wins).toBe(1);
      expect(settledPerf.summary.losses).toBe(1);
      expect(settledPerf.summary.winRatePct).toBe(50);
      expect(settledPerf.summary.profitFactor).toBe(2);
      expect(settledPerf.summary.expectancyR).toBe(0.5);
      expect(settledPerf.byPair.some((p) => p.pair === 'XAU/USD' && p.winRatePct === 100)).toBe(true);
      expect(settledPerf.byTimeframe.some((t) => t.timeframe === 'M15' && t.wins === 1)).toBe(true);

      // 6. Verify HTTP endpoints for Super Admin 5336448628
      const prevKenzId = process.env.TELEGRAM_ADMIN_KENZ_SAA_ID;
      process.env.TELEGRAM_ADMIN_KENZ_SAA_ID = '5336448628';
      const app = createExpressApp();
      const server = await new Promise<import('node:http').Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const addr = server.address() as { port: number };
        const baseHttp = `http://127.0.0.1:${addr.port}`;
        const kenzAuth = await fetch(`${baseHttp}/api/auth/telegram`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            initData: buildSignedInitData(
              { id: 5336448628, first_name: 'Kenz', username: 'kenz_saa' },
              process.env.TELEGRAM_BOT_TOKEN!
            ),
          }),
        }).then((r) => r.json() as Promise<{ token: string }>);

        const sigHttp = await fetch(`${baseHttp}/api/signals?bucket=active`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        }).then((r) => r.json() as Promise<{ signals: Array<{ id: number; instrument: string; timeframe: string }> }>);
        expect(sigHttp.signals.length).toBe(1);
        expect(sigHttp.signals[0].instrument).toBe('XAU/USD');
        expect(sigHttp.signals[0].timeframe).toBe('M15');

        const chartHttp = await fetch(`${baseHttp}/api/signals/${sigHttp.signals[0].id}/chart`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        }).then((r) => r.json() as Promise<{ candles: unknown[]; overlays: { ema20: unknown[] } | null }>);
        expect(chartHttp.candles.length).toBeGreaterThan(30);
        expect(chartHttp.overlays?.ema20?.length).toBeGreaterThan(30);

        const indHttp = await fetch(`${baseHttp}/api/exclusive-indicators`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        }).then((r) => r.json() as Promise<{ quantMatrix: Array<{ symbol: string; timeframe: string }> }>);
        const ethH4Entries = indHttp.quantMatrix.filter((r) => r.symbol === 'ETH/USD' && r.timeframe === 'H4');
        expect(ethH4Entries.length).toBe(1);

        const indChartHttp = await fetch(`${baseHttp}/api/exclusive-indicators/chart?symbol=ETH/USD&timeframe=H4`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        }).then((r) => r.json() as Promise<{ available: boolean; snapshot: { rsi14: number }; analysis: { decision: string } }>);
        expect(indChartHttp.available).toBe(true);
        expect(indChartHttp.snapshot.rsi14).toBeGreaterThan(0);
        expect(indChartHttp.analysis.decision).toBe('BUY');

        // Graceful unavailability when instrument has 0 candles (no fabricated values)
        const emptyChartHttp = await fetch(`${baseHttp}/api/exclusive-indicators/chart?symbol=GBP/USD&timeframe=H4`, {
          headers: { Authorization: `Bearer ${kenzAuth.token}` },
        }).then((r) => r.json() as Promise<{ available: boolean; candles: unknown[]; snapshot: unknown }>);
        expect(emptyChartHttp.available).toBe(false);
        expect(emptyChartHttp.candles.length).toBe(0);
        expect(emptyChartHttp.snapshot).toBeNull();
      } finally {
        if (prevKenzId === undefined) delete process.env.TELEGRAM_ADMIN_KENZ_SAA_ID;
        else process.env.TELEGRAM_ADMIN_KENZ_SAA_ID = prevKenzId;
        await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
      }
    } finally {
      globalThis.fetch = origFetchSignal;
      if (prevGemKeySignal === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemKeySignal;
      if (prevEngineEnv === undefined) delete process.env.ENABLE_SIGNAL_ENGINE;
      else process.env.ENABLE_SIGNAL_ENGINE = prevEngineEnv;
    }
  }, 30_000);

  it('tracks trailing TP1->SL lifecycle accurately, excludes active TP1 from settled Win Rate, blocks choppy/future OHLCV, and preserves responsive UI contracts', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const nowSec = Math.floor(Date.now() / 1000);

    // 1. Insufficient (<30) & far-future OHLCV rejection
    expect(computeIndicatorSnapshot([])).toBeNull();
    const shortBars: OhlcvBar[] = Array.from({ length: 20 }, (_, i) => ({
      time: nowSec - (20 - i) * 3600,
      open: 100,
      high: 102,
      low: 98,
      close: 101,
      volume: 100,
      isClosed: true,
    }));
    expect(computeIndicatorSnapshot(shortBars)).toBeNull();

    const futureValidation = validateOhlcvBars(
      [
        ...shortBars,
        { time: nowSec + 10 * 24 * 3600, open: 100, high: 105, low: 95, close: 102, volume: 100, isClosed: true },
      ],
      'H1'
    );
    expect(futureValidation.rejectedCount).toBe(1);

    // 2. Choppy ranging candles + missing volume + economic event blackout => strict WAIT / NO TRADE
    const choppyBars: OhlcvBar[] = Array.from({ length: 80 }, (_, i) => {
      const osc = Math.sin(i * 1.1) * 8;
      const c = 2650 + osc;
      return {
        time: nowSec - (80 - i) * 3600,
        open: c - 2,
        high: c + 5,
        low: c - 5,
        close: c + (i % 2 === 0 ? 1 : -1),
        volume: null,
        isClosed: true,
      };
    });
    const choppySnap = computeIndicatorSnapshot(choppyBars)!;
    expect(choppySnap).not.toBeNull();
    expect(choppySnap.pivots).not.toBeNull();
    expect(choppySnap.fibonacci).not.toBeNull();
    expect(choppySnap.volumeAnalysis.available).toBe(false);
    expect(choppySnap.volumeAnalysis.volumeTrend).toBe('unavailable');

    const choppyDecision = analyzeMultiIndicatorSetup({
      symbol: 'XAU/USD',
      timeframe: 'M15',
      bars: choppyBars,
      snap: choppySnap,
      htfTrend: 'ranging',
      decimals: 2,
      isStale: false,
    });
    expect(choppyDecision.decision).toBe('WAIT');

    const newsWait = analyzeMultiIndicatorSetup({
      symbol: 'XAU/USD',
      timeframe: 'M15',
      bars: choppyBars,
      snap: choppySnap,
      htfTrend: 'bullish',
      decimals: 2,
      upcomingHighImpactEventTitle: 'US Non-Farm Payrolls',
    });
    expect(newsWait.decision).toBe('WAIT');

    // 3. Lifecycle monitor: active tp1_reached must NOT count as settled win; TP1 -> trailing SL closes as 'closed' +0.50R
    await db.delete(tradingSignals);
    const pubAt = new Date(Date.now() - 4 * 3600 * 1000);
    const [activeTp1Sig] = await db
      .insert(tradingSignals)
      .values({
        signalKey: 'XAU/USD:M15:BUY:test_active_tp1',
        instrument: 'XAU/USD',
        direction: 'BUY',
        timeframe: 'M15',
        entryRange: '2650.00 - 2652.00',
        entryMin: '2650.000000',
        entryMax: '2652.000000',
        stopLoss: '2640.00',
        stopLossNum: '2640.000000',
        tp1: '2665.00',
        tp1Num: '2665.000000',
        tp2: '2680.00',
        tp2Num: '2680.000000',
        tp3: '2695.00',
        tp3Num: '2695.000000',
        riskReward: '1:1.50',
        strategyCode: 'multi_indicator',
        confluenceScore: 78,
        status: 'tp1_reached',
        approvalStatus: 'approved',
        publishedAt: pubAt,
        closedAt: null,
        analysis: 'Still open after TP1',
      })
      .returning();

    const activeTp1Perf = await getSignalPerformanceMetrics();
    expect(activeTp1Perf.summary.activeCount).toBe(1);
    expect(activeTp1Perf.summary.wins).toBe(0);
    expect(activeTp1Perf.summary.winRatePct).toBe(0);

    // Seed an active ETH/USD H1 signal where candle 1 hits TP1 and candle 2 reverses through SL
    await db.delete(tradingSignals);
    await db.delete(marketCandles);
    const t0 = Math.floor(Date.now() / 1000) - 3 * 3600;
    const [trailingSig] = await db
      .insert(tradingSignals)
      .values({
        signalKey: 'ETH/USD:M15:BUY:test_trailing',
        instrument: 'ETH/USD',
        direction: 'BUY',
        timeframe: 'M15',
        entryRange: '3000.00 - 3000.00',
        entryMin: '3000.000000',
        entryMax: '3000.000000',
        stopLoss: '2950.00',
        stopLossNum: '2950.000000',
        tp1: '3075.00',
        tp1Num: '3075.000000',
        tp2: '3120.00',
        tp2Num: '3120.000000',
        tp3: '3180.00',
        tp3Num: '3180.000000',
        riskReward: '1:1.50',
        strategyCode: 'multi_indicator',
        confluenceScore: 81,
        status: 'active',
        approvalStatus: 'approved',
        publishedAt: new Date(t0 * 1000),
        analysis: 'Trailing TP1->SL test',
      })
      .returning();

    await persistMarketCandles(
      'ETH/USD',
      'M15',
      [
        { time: t0 + 3600, open: 3005, high: 3085, low: 2995, close: 3078, volume: 1000, isClosed: true },
        { time: t0 + 7200, open: 3075, high: 3080, low: 2940, close: 2945, volume: 1200, isClosed: true },
      ],
      'test_ohlcv'
    );

    await evaluateSignalLifecycleTick();
    const [settledTrailing] = await db
      .select()
      .from(tradingSignals)
      .where(eq(tradingSignals.id, trailingSig.id));
    // Explicit no-partial-credit policy: returning to entry after TP1 is a
    // break-even exit (0R), excluded from Win Rate — no 0.5R win is credited.
    expect(settledTrailing.status).toBe('break_even');
    expect(Number(settledTrailing.realizedR)).toBe(0);
    expect(settledTrailing.closedAt).not.toBeNull();

    const settledTrailingPerf = await getSignalPerformanceMetrics();
    expect(settledTrailingPerf.summary.wins).toBe(0);
    expect(settledTrailingPerf.summary.winRatePct).toBe(0);
    expect(settledTrailingPerf.summary.tp1Hits).toBe(0);

    // 4. Frontend responsive & clean numeric layout checks (mobile breakpoints + separated indicator cards)
    const indViewSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/miniapp/ExclusiveIndicatorsView.tsx'),
      'utf8'
    );
    const sigDir = path.resolve(process.cwd(), 'src/components/miniapp/signals');
    const sigViewSrc = [
      fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/SignalsIntelligenceView.tsx'),
        'utf8'
      ),
      fs.readFileSync(path.join(sigDir, 'SignalSummaryCards.tsx'), 'utf8'),
      fs.readFileSync(path.join(sigDir, 'ActiveSignalCard.tsx'), 'utf8'),
      fs.readFileSync(path.join(sigDir, 'SignalHistoryList.tsx'), 'utf8'),
    ].join('\n');
    expect(indViewSrc).toContain('min-h-[44px]');
    expect(indViewSrc).toContain('grid-cols-1 sm:grid-cols-2 lg:grid-cols-3');
    expect(indViewSrc).toContain('Pivot Points');
    expect(indViewSrc).toContain('Volume & Fib');
    expect(sigViewSrc).toContain('grid-cols-2 lg:grid-cols-4 gap-3');
    expect(sigViewSrc).toContain('Active Signals');
    expect(activeTp1Sig.id).toBeGreaterThan(0);
  }, 20_000);

  it('enforces 4h/6h expiry (excluded from WIN/LOSS), TP1-armed Break Even -> 0R close, TP1/TP2/TP3 (+1R/+1.5R/+2R), SL, wide-SL rejection, conservative lot, and 5-tier VIP card styling', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');

    // 1. Verify R-unit targets (+1R, +1.5R, +2R) & wide-SL rejection
    const nowSec = Math.floor(Date.now() / 1000);
    const cleanTrendBars: OhlcvBar[] = Array.from({ length: 40 }, (_, i) => {
      const p = 2640 + i * 0.4;
      return {
        time: nowSec - (40 - i) * 3600,
        open: p - 0.5,
        high: p + 1.5,
        low: p - 1.5,
        close: p + 0.5,
        volume: 1000,
        isClosed: true,
      };
    });
    const cleanSnap = computeIndicatorSnapshot(cleanTrendBars)!;
    const rTargets = computeStructuredSlAndRTargets({
      symbol: 'XAU/USD',
      direction: 'BUY',
      price: 2660,
      atr: 4,
      bars: cleanTrendBars,
      snap: cleanSnap,
      decimals: 2,
    });
    expect(rTargets.valid).toBe(true);
    const entryMidR = (rTargets.entryMin + rTargets.entryMax) / 2;
    const riskR = Math.abs(entryMidR - rTargets.stopLoss);
    expect(Number(((rTargets.tp1 - entryMidR) / riskR).toFixed(2))).toBeCloseTo(1.0, 1);
    expect(Number(((rTargets.tp2 - entryMidR) / riskR).toFixed(2))).toBeCloseTo(1.5, 1);
    expect(Number(((rTargets.tp3 - entryMidR) / riskR).toFixed(2))).toBeCloseTo(2.0, 1);

    // Wide SL spike (>2.5 ATR / maxPctCap) must be rejected
    const spikeBars: OhlcvBar[] = [
      ...cleanTrendBars.slice(0, -1),
      { time: nowSec - 60, open: 2660, high: 2662, low: 2540, close: 2660, volume: 1000, isClosed: true },
    ];
    const wideReject = computeStructuredSlAndRTargets({
      symbol: 'XAU/USD',
      direction: 'BUY',
      price: 2660,
      atr: 4,
      bars: spikeBars,
      snap: cleanSnap,
      decimals: 2,
    });
    expect(wideReject.valid).toBe(false);

    // 2. Verify Break Even (arms only at TP1, effectiveSL == entry after TP1 -> return to entry -> break_even 0R), TP3, SL, and Expiry
    await db.delete(tradingSignals);
    await db.delete(marketCandles);
    await db.update(marketInstruments).set({ lastPrice: null, lastFetchedAt: null });

    const tStart = Math.floor(Date.now() / 1000) - 2 * 3600;
    // (a) XAU/USD BUY Break Even scenario: Entry 2650, SL 2640 (risk=10), TP1=2660, TP2=2665, TP3=2670
    const [beSignal] = await db
      .insert(tradingSignals)
      .values({
        signalKey: 'XAU/USD:M15:BUY:be_test',
        instrument: 'XAU/USD',
        direction: 'BUY',
        timeframe: 'M15',
        entryRange: '2650.00 - 2650.00',
        entryMin: '2650.000000',
        entryMax: '2650.000000',
        stopLoss: '2640.00',
        stopLossNum: '2640.000000',
        tp1: '2660.00',
        tp1Num: '2660.000000',
        tp2: '2665.00',
        tp2Num: '2665.000000',
        tp3: '2670.00',
        tp3Num: '2670.000000',
        riskReward: '1:2.00',
        strategyCode: 'multi_indicator',
        confluenceScore: 80,
        status: 'active',
        approvalStatus: 'approved',
        publishedAt: new Date(tStart * 1000),
        expiresAt: new Date((tStart + 4 * 3600) * 1000),
        analysis: 'BE TP1-armed lifecycle test',
      })
      .returning();

    // Candle drifts +0.6R (high 2656) without hitting TP1 (2660) -> BE must NOT arm; SL stays at 2640.
    await persistMarketCandles(
      'XAU/USD',
      'M15',
      [{ time: tStart + 900, open: 2651, high: 2656, low: 2649.5, close: 2654, volume: 500, isClosed: true }],
      'test_ohlcv'
    );
    await evaluateSignalLifecycleTick();
    const [preTp1Row] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, beSignal.id));
    expect(preTp1Row.status).toBe('active');
    expect(preTp1Row.closedAt).toBeNull();
    const preTp1Metrics = computeSignalLiveMetrics(preTp1Row, null);
    expect(preTp1Metrics.beActive).toBe(false);
    expect(preTp1Metrics.effectiveStopLoss).toBe(2640);
    expect(preTp1Metrics.displayStatus).toBe('RUNNING');

    // Candle hits TP1 (high 2661) -> BE arms, tracked SL moves to entry.
    await persistMarketCandles(
      'XAU/USD',
      'M15',
      [{ time: tStart + 1800, open: 2655, high: 2661, low: 2651, close: 2658, volume: 500, isClosed: true }],
      'test_ohlcv'
    );
    await evaluateSignalLifecycleTick();
    const [beActiveRow] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, beSignal.id));
    expect(beActiveRow.status).toBe('tp1_reached');
    expect(beActiveRow.closedAt).toBeNull();
    const beMetrics = computeSignalLiveMetrics(beActiveRow, null);
    expect(beMetrics.beActive).toBe(true);
    expect(beMetrics.effectiveStopLoss).toBe(2650);

    // Subsequent candle returns to entry (low 2649 <= 2650) -> closes as break_even (0R), NOT SL and NOT WIN/LOSS
    await persistMarketCandles(
      'XAU/USD',
      'M15',
      [{ time: tStart + 2700, open: 2658, high: 2659, low: 2649, close: 2649.5, volume: 500, isClosed: true }],
      'test_ohlcv'
    );
    await evaluateSignalLifecycleTick();
    const [beClosedRow] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, beSignal.id));
    expect(beClosedRow.status).toBe('break_even');
    expect(Number(beClosedRow.realizedR)).toBe(0);
    expect(beClosedRow.closedAt).not.toBeNull();
    expect(computeSignalLiveMetrics(beClosedRow, null).displayStatus).toBe('BE CLOSED');

    // (b) Expired XAU/USD (> 4 hours) & Expired BTC/USD (> 6 hours)
    await db.delete(marketCandles); // isolate expiry from BE-test M15 candles
    const fiveHoursAgo = new Date(Date.now() - 5 * 3600 * 1000);
    const sevenHoursAgo = new Date(Date.now() - 7 * 3600 * 1000);
    const [expXau, expBtc, tp3Win, slLoss] = await db
      .insert(tradingSignals)
      .values([
        {
          signalKey: 'XAU/USD:M15:SELL:exp_test',
          instrument: 'XAU/USD',
          direction: 'SELL',
          timeframe: 'M15',
          entryRange: '2660.00 - 2660.00',
          entryMin: '2660.000000',
          entryMax: '2660.000000',
          stopLoss: '2670.00',
          stopLossNum: '2670.000000',
          tp1: '2650.00',
          tp1Num: '2650.000000',
          tp2: '2645.00',
          tp2Num: '2645.000000',
          tp3: '2640.00',
          tp3Num: '2640.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 76,
          status: 'active',
          approvalStatus: 'approved',
          publishedAt: fiveHoursAgo,
          expiresAt: new Date(fiveHoursAgo.getTime() + 4 * 3600 * 1000),
          analysis: 'XAU 4h expiry test',
        },
        {
          signalKey: 'BTC/USD:M15:BUY:exp_test',
          instrument: 'BTC/USD',
          direction: 'BUY',
          timeframe: 'M15',
          entryRange: '90000.00 - 90000.00',
          entryMin: '90000.000000',
          entryMax: '90000.000000',
          stopLoss: '89500.00',
          stopLossNum: '89500.000000',
          tp1: '90500.00',
          tp1Num: '90500.000000',
          tp2: '90750.00',
          tp2Num: '90750.000000',
          tp3: '91000.00',
          tp3Num: '91000.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 78,
          status: 'active',
          approvalStatus: 'approved',
          publishedAt: sevenHoursAgo,
          expiresAt: new Date(sevenHoursAgo.getTime() + 6 * 3600 * 1000),
          analysis: 'BTC 6h expiry test',
        },
        {
          signalKey: 'XAU/USD:M15:BUY:tp3_test',
          instrument: 'XAU/USD',
          direction: 'BUY',
          timeframe: 'M15',
          entryRange: '2620.00 - 2620.00',
          entryMin: '2620.000000',
          entryMax: '2620.000000',
          stopLoss: '2610.00',
          stopLossNum: '2610.000000',
          tp1: '2630.00',
          tp1Num: '2630.000000',
          tp2: '2635.00',
          tp2Num: '2635.000000',
          tp3: '2640.00',
          tp3Num: '2640.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 85,
          realizedR: '2.0000',
          status: 'tp3_reached',
          approvalStatus: 'approved',
          publishedAt: new Date(tStart * 1000),
          closedAt: new Date(),
          analysis: 'TP3 settled test',
        },
        {
          signalKey: 'BTC/USD:M15:SELL:sl_test',
          instrument: 'BTC/USD',
          direction: 'SELL',
          timeframe: 'M15',
          entryRange: '92000.00 - 92000.00',
          entryMin: '92000.000000',
          entryMax: '92000.000000',
          stopLoss: '92500.00',
          stopLossNum: '92500.000000',
          tp1: '91500.00',
          tp1Num: '91500.000000',
          tp2: '91250.00',
          tp2Num: '91250.000000',
          tp3: '91000.00',
          tp3Num: '91000.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 70,
          realizedR: '-1.0000',
          status: 'sl_reached',
          approvalStatus: 'approved',
          publishedAt: new Date(tStart * 1000),
          closedAt: new Date(),
          analysis: 'SL settled test',
        },
      ])
      .returning();

    await evaluateSignalLifecycleTick();
    const [expXauAfter] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, expXau.id));
    const [expBtcAfter] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, expBtc.id));
    expect(expXauAfter.status).toBe('expired');
    expect(expXauAfter.closedAt).not.toBeNull();
    expect(Number(expXauAfter.realizedR)).toBe(0);
    expect(expBtcAfter.status).toBe('expired');
    expect(expBtcAfter.closedAt).not.toBeNull();
    expect(Number(expBtcAfter.realizedR)).toBe(0);

    // Performance metrics: ONLY tp3Win and slLoss count in WIN/LOSS (1W/1L = 50%); BE (0R) & EXPIRED excluded!
    const perfCheck = await getSignalPerformanceMetrics();
    expect(perfCheck.summary.wins).toBe(1);
    expect(perfCheck.summary.losses).toBe(1);
    expect(perfCheck.summary.breakEvenCount).toBe(1);
    expect(perfCheck.summary.expiredCount).toBe(2);
    expect(perfCheck.summary.winRatePct).toBe(50);
    expect(tp3Win.id).toBeGreaterThan(0);
    expect(slLoss.id).toBeGreaterThan(0);

    // 3. Conservative Lot Sizing (0.5% - 1.0%): exact vs Estimasi fallback
    const exactLot = computeConservativePositionLot({
      instrument: 'XAU/USD',
      entryPrice: 2650,
      stopLossPrice: 2640, // $10 * 100 contractSize = $1000 per 1.0 lot
      contractSize: 100,
      hasContractSpec: true,
      riskContext: { accountEquityUsd: 10000, maxRiskPerTradePct: 1.0 }, // $100 budget -> 0.10 lot
    });
    expect(exactLot.isLotEstimated).toBe(false);
    expect(exactLot.recommendedLot).toBe(0.1);
    expect(exactLot.lotBasis).toContain('0.10 lot');

    const estLot = computeConservativePositionLot({
      instrument: 'XAU/USD',
      entryPrice: 2650,
      stopLossPrice: 2640,
      contractSize: 100,
      hasContractSpec: false,
      riskContext: null,
    });
    expect(estLot.isLotEstimated).toBe(true);
    expect(estLot.lotBasis).toContain('Estimasi');

    // 4. Verify all 5 VIP card tiers exist in VipMembershipCard.tsx & index.css
    const vipCardSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/miniapp/VipMembershipCard.tsx'),
      'utf8'
    );
    const indexCssSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
    for (const tierKey of ['bronze', 'silver', 'gold', 'platinum', 'diamond']) {
      expect(vipCardSrc).toContain(`jfx-vip-${tierKey}`);
      expect(vipCardSrc).toContain(`jfx-emboss-${tierKey}`);
      expect(indexCssSrc).toContain(`.jfx-vip-${tierKey}`);
      expect(indexCssSrc).toContain(`.jfx-emboss-${tierKey}`);
    }
  }, 20_000);

  it('embeds free TradingView Economic Calendar over HTTPS in WIB timezone without paid API keys or horizontal overflow', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');

    const primaryUrl = new URL(
      buildTradingViewCalendarUrl({
        baseIndex: 0,
        lang: 'id',
        importanceFilter: '1',
        currencyFilter: 'USD,EUR',
        countryFilter: 'us,eu',
      })
    );
    expect(primaryUrl.protocol).toBe('https:');
    expect(primaryUrl.hostname).toBe('www.tradingview-widget.com');
    expect(primaryUrl.searchParams.get('locale')).toBe('id');
    const primaryHash = JSON.parse(decodeURIComponent(primaryUrl.hash.slice(1))) as Record<string, unknown>;
    expect(primaryHash.colorTheme).toBe('dark');
    expect(primaryHash.isTransparent).toBe(true);
    expect(primaryHash.timezone).toBe('Asia/Jakarta');
    expect(primaryHash.importanceFilter).toBe('1');
    expect(primaryHash.currencyFilter).toBe('USD,EUR');
    expect(primaryHash.countryFilter).toBe('us,eu');

    const fallbackUrl = new URL(
      buildTradingViewCalendarUrl({
        baseIndex: 1,
        lang: 'en',
        importanceFilter: '-1,0,1',
        currencyFilter: 'USD',
        countryFilter: 'us',
      })
    );
    expect(fallbackUrl.protocol).toBe('https:');
    expect(fallbackUrl.hostname).toBe('s.tradingview.com');

    const calSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/miniapp/EconomicCalendarView.tsx'),
      'utf8'
    );
    expect(calSrc).toContain('Economic Calendar');
    expect(calSrc).toContain('Pantau event ekonomi global dan pergerakan pasar');
    expect(calSrc).toContain('loading="lazy"');
    expect(calSrc).toContain('overflow-x-hidden');
    expect(calSrc).toContain('Coba Lagi');
    expect(calSrc).not.toContain('ECONOMIC_CALENDAR_API_KEY');

    // Verify /api/economic-calendar returns key-free TradingView status for verified Diamond user
    const prevKenzId = process.env.TELEGRAM_ADMIN_KENZ_SAA_ID;
    process.env.TELEGRAM_ADMIN_KENZ_SAA_ID = '5336448628';
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseHttp = `http://127.0.0.1:${addr.port}`;
      const kenzAuth = await fetch(`${baseHttp}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 5336448628, first_name: 'Kenz', username: 'kenz_saa' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);

      const calRes = await fetch(`${baseHttp}/api/economic-calendar`, {
        headers: { Authorization: `Bearer ${kenzAuth.token}` },
      });
      expect(calRes.status).toBe(200);
      const calJson = (await calRes.json()) as {
        providerConfigured: boolean;
        widgetProvider: string;
        requiresApiKey: boolean;
      };
      expect(calJson.providerConfigured).toBe(true);
      expect(calJson.widgetProvider).toBe('tradingview');
      expect(calJson.requiresApiKey).toBe(false);
    } finally {
      if (prevKenzId === undefined) delete process.env.TELEGRAM_ADMIN_KENZ_SAA_ID;
      else process.env.TELEGRAM_ADMIN_KENZ_SAA_ID = prevKenzId;
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  }, 20_000);

  it('validates AI Market Outlook config/errors/fallback and News Analyzer public RSS/calendar/scenarios cleanly', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');

    // 1. Secret redaction verification
    const rawSecretText = 'Error connecting with AIzaSyDummySecretKey1234567890123 and Bearer super_secret_token_999';
    const redacted = redactSecrets(rawSecretText);
    expect(redacted).not.toContain('AIzaSyDummySecretKey');
    expect(redacted).not.toContain('super_secret_token_999');

    // 2. Runtime config honors AI_DEFAULT_PROVIDER, AI_DEFAULT_MODEL, AI_DEFAULT_MODE & normalizes legacy Gemini models
    const prevProvider = process.env.AI_PROVIDER;
    const prevModel = process.env.AI_MODEL;
    const prevDefProvider = process.env.AI_DEFAULT_PROVIDER;
    const prevDefModel = process.env.AI_DEFAULT_MODEL;
    const prevDefMode = process.env.AI_DEFAULT_MODE;
    const prevGemKey = process.env.GEMINI_API_KEY;
    const prevOpenKey = process.env.OPENAI_API_KEY;

    try {
      delete process.env.AI_PROVIDER;
      delete process.env.AI_MODEL;
      process.env.AI_DEFAULT_PROVIDER = 'gemini';
      process.env.AI_DEFAULT_MODEL = 'gemini-2.0-flash';
      process.env.AI_DEFAULT_MODE = 'auto';
      delete process.env.GEMINI_API_KEY;
      delete process.env.OPENAI_API_KEY;

      const cfg = await getAiRuntimeConfig();
      expect(cfg.provider).toBe('gemini');
      expect(cfg.model).toBe('gemini-flash-lite-latest');
      expect(cfg.keyPresentForProvider).toBe(false);

      // 3. AI Market Outlook with missing market data returns honest no_market_data (never fabricates prices)
      const noMkt = await generateMarketOutlook({
        userId: null,
        language: 'id',
        timeframe: 'H4',
        instrumentsSummary: [{ symbol: 'XAU/USD', price: null, candlesCount: 0 }],
        upcomingEvents: [],
      });
      expect(noMkt.marketDataAvailable).toBe(false);
      expect(noMkt.aiStatus).toBe('no_market_data');
      expect(noMkt.summary).toContain('Data market tidak tersedia');

      // 4. AI Market Outlook with valid market data but missing API key returns explicit missing_api_key fallback
      const missingKeyOutlook = await generateMarketOutlook({
        userId: null,
        language: 'id',
        timeframe: 'M15',
        instrumentsSummary: [
          {
            symbol: 'XAU/USD',
            price: '2688.50',
            trend: 'bullish',
            rsi14: 63.4,
            adx14: 29.1,
            support: 2665,
            resistance: 2705,
            candlesCount: 120,
          },
        ],
        upcomingEvents: [
          { title: 'FOMC Rate Decision', currency: 'USD', impact: 'high', eventTime: new Date().toISOString() },
        ],
      });
      expect(missingKeyOutlook.marketDataAvailable).toBe(true);
      expect(missingKeyOutlook.isAiGenerated).toBe(false);
      expect(missingKeyOutlook.aiStatus).toBe('missing_api_key');
      expect(missingKeyOutlook.aiError).toContain('GEMINI_API_KEY');
      const mktStruct = missingKeyOutlook.structuredJson as {
        bullishBias?: string[];
        focusInstruments?: string[];
      };
      expect(mktStruct.bullishBias?.some((b) => b.includes('XAU/USD'))).toBe(true);
      expect(mktStruct.focusInstruments).toContain('XAU/USD');

      // 5. OpenAI provider failure / timeout returns explicit provider_error without leaking token
      await db.update(appSettings).set({ value: 'openai' }).where(eq(appSettings.key, 'ai_provider'));
      process.env.OPENAI_API_KEY = 'sk-test-dummy-secret-token-should-never-leak';
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch;
      try {
        const failedOpenAi = await generateMarketOutlook({
          userId: null,
          language: 'id',
          timeframe: 'H4',
          instrumentsSummary: [{ symbol: 'EUR/USD', price: '1.08420', trend: 'bearish', rsi14: 41.2 }],
          upcomingEvents: [],
        });
        expect(failedOpenAi.isAiGenerated).toBe(false);
        expect(failedOpenAi.aiStatus).toBe('provider_error');
        expect(failedOpenAi.aiError).toContain('401');
        expect(failedOpenAi.aiError).not.toContain('sk-test-dummy');
      } finally {
        globalThis.fetch = origFetch;
        await db.update(appSettings).set({ value: 'gemini' }).where(eq(appSettings.key, 'ai_provider'));
      }

      // 6. News Analyzer with 0 events & 0 news does NOT emit "0 agenda ekonomi" or fake scenarios
      const emptyNewsBrief = await generateNewsBriefingAnalysis({
        userId: null,
        language: 'id',
        events: [],
        centralBankNews: [],
        calendarFetchFailed: false,
      });
      expect(emptyNewsBrief.summary).not.toContain('0 agenda ekonomi');
      expect(emptyNewsBrief.summary).toContain('Tidak ada event ekonomi pada rentang waktu yang dipilih');
      const emptyStruct = emptyNewsBrief.structuredJson as { scenarios?: unknown[] };
      expect(emptyStruct.scenarios).toEqual([]);

      // 7. News Analyzer with macro events produces Bullish/Bearish/Neutral scenarios for XAU/USD, EUR/USD, GBP/USD
      const richNewsBrief = await generateNewsBriefingAnalysis({
        userId: null,
        language: 'id',
        events: [
          {
            title: 'Federal Reserve FOMC Interest Rate Decision & CPI Preview',
            currency: 'USD',
            impact: 'high',
            eventTime: new Date().toISOString(),
            forecastValue: '4.50%',
            previousValue: '4.75%',
            actualValue: null,
            categoryTags: extractMacroTags('Federal Reserve FOMC Interest Rate Decision & CPI Preview'),
          },
          {
            title: 'US Non-Farm Payrolls (NFP) & ISM Manufacturing PMI',
            currency: 'USD',
            impact: 'high',
            eventTime: new Date().toISOString(),
            forecastValue: '185K',
            previousValue: '170K',
            actualValue: null,
            categoryTags: extractMacroTags('US Non-Farm Payrolls (NFP) & ISM Manufacturing PMI'),
          },
        ],
      });
      const richStruct = richNewsBrief.structuredJson as {
        keyThemes?: string[];
        volatilityWindowRisk?: string;
        scenarios?: Array<{
          event: string;
          bullishCase: string;
          bearishCase: string;
          neutralCase?: string;
          affectedPairs?: string[];
        }>;
      };
      expect(richStruct.keyThemes?.length).toBeGreaterThanOrEqual(2);
      expect(richStruct.volatilityWindowRisk).toContain('volatil');
      expect(richStruct.scenarios?.length).toBe(2);
      expect(richStruct.scenarios?.[0].affectedPairs).toEqual(
        expect.arrayContaining(['XAU/USD', 'EUR/USD', 'GBP/USD'])
      );
      expect(richStruct.scenarios?.[0].neutralCase).toBeTruthy();

      // 8. Official RSS XML parsing + FairEconomy JSON feed + HTTP 429 honest error handling
      const sampleXml = `<?xml version="1.0"?><rss><channel><item><title>Federal Reserve issues FOMC statement on interest rates</title><link>https://www.federalreserve.gov/newsevents/pressreleases/monetary.htm</link><pubDate>Thu, 28 Nov 2026 19:00:00 GMT</pubDate><description>FOMC maintains target range while monitoring CPI inflation.</description></item></channel></rss>`;
      const parsedRss = parseRssItems(sampleXml, 'Federal Reserve (Official RSS)', 'USD');
      expect(parsedRss.length).toBe(1);
      expect(parsedRss[0].topicTags).toContain('FOMC / Fed');

      resetNewsAnalyzerCachesForTest();
      await db.delete(economicEvents);
      const origFetch2 = globalThis.fetch;
      globalThis.fetch = (async (url: string | URL) => {
        const s = String(url);
        if (s.includes('faireconomy.media')) {
          return new Response('Rate limited', { status: 429 });
        }
        return new Response(sampleXml, { status: 200, headers: { 'Content-Type': 'text/xml' } });
      }) as unknown as typeof fetch;
      try {
        const rateLimitSync = await fetchAndSyncPublicMacroCalendar({ forceRefresh: true });
        expect(rateLimitSync.status).toBe('fetch_failed');
        expect(rateLimitSync.error).toContain('429');

        const rssRes = await fetchOfficialCentralBankNews({ forceRefresh: true });
        expect(rssRes.status).toBe('ok');
        expect(rssRes.items.length).toBeGreaterThanOrEqual(1);
      } finally {
        globalThis.fetch = origFetch2;
      }

      // Now test successful FairEconomy JSON calendar sync + persistence into economic_events + overview query
      resetNewsAnalyzerCachesForTest();
      const sampleCalendarJson = [
        {
          title: 'US CPI YoY & Core Inflation',
          country: 'USD',
          date: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
          impact: 'High',
          forecast: '2.6%',
          previous: '2.7%',
        },
        {
          title: 'Eurozone Manufacturing PMI',
          country: 'EUR',
          date: new Date(Date.now() + 5 * 3600 * 1000).toISOString(),
          impact: 'Medium',
          forecast: '48.2',
          previous: '47.9',
        },
      ];
      globalThis.fetch = (async (url: string | URL) => {
        const s = String(url);
        if (s.includes('faireconomy.media')) {
          return new Response(JSON.stringify(sampleCalendarJson), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(sampleXml, { status: 200, headers: { 'Content-Type': 'text/xml' } });
      }) as unknown as typeof fetch;
      try {
        const { user: newsUser } = await upsertTelegramUser({
          id: '700991',
          first_name: 'MacroTester',
          username: 'macro_tester',
        });
        await verifyUserTradingAccountForTest(newsUser.id, 'exness', 'EXN-MACRO-700991');
        const overview = await getNewsAnalyzerOverview(newsUser.id, 'id', {
          range: 'week',
          currency: 'USD',
          forceRefresh: true,
        });
        expect(overview.calendarStatus).toBe('ok');
        expect(overview.factualEvents.length).toBe(1);
        expect(overview.factualEvents[0].currency).toBe('USD');
        expect(overview.factualEvents[0].categoryTags).toContain('CPI / Inflation');
        expect(overview.centralBankNews.length).toBeGreaterThanOrEqual(1);
        expect(overview.sourceDisclosure).toContain('TradingView');
      } finally {
        globalThis.fetch = origFetch2;
      }

      // 9. Frontend responsive & honest UI status strings check
      const uiSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/ScannerAndAiView.tsx'),
        'utf8'
      );
      expect(uiSrc).toContain('Memuat analisis...');
      expect(uiSrc).toContain('Analisis berhasil diperbarui.');
      expect(uiSrc).toContain('Data market tidak tersedia.');
      expect(uiSrc).toContain('AI provider gagal.');
      expect(uiSrc).toContain('Tidak ada event ekonomi pada rentang waktu yang dipilih.');
      expect(uiSrc).toContain('Data berita belum tersedia.');
      expect(uiSrc).toContain('overflow-x-hidden');
      expect(uiSrc).toContain('min-h-[44px]');
    } finally {
      if (prevProvider === undefined) delete process.env.AI_PROVIDER;
      else process.env.AI_PROVIDER = prevProvider;
      if (prevModel === undefined) delete process.env.AI_MODEL;
      else process.env.AI_MODEL = prevModel;
      if (prevDefProvider === undefined) delete process.env.AI_DEFAULT_PROVIDER;
      else process.env.AI_DEFAULT_PROVIDER = prevDefProvider;
      if (prevDefModel === undefined) delete process.env.AI_DEFAULT_MODEL;
      else process.env.AI_DEFAULT_MODEL = prevDefModel;
      if (prevDefMode === undefined) delete process.env.AI_DEFAULT_MODE;
      else process.env.AI_DEFAULT_MODE = prevDefMode;
      if (prevGemKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemKey;
      if (prevOpenKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenKey;
    }
  }, 20_000);

  it('syncs Telegram Mini App referral links, validates account linking errors, supports Lot VIP upgrades (paid QRIS removed) & real-time signal P/L monitoring', async () => {
    const http = await import('node:http');
    const fs = await import('node:fs');
    const path = await import('node:path');

    // Create test admin & test user + HTTP session tokens
    const [existingAdmin] = await db.select().from(adminUsers).limit(1);
    const adminRow =
      existingAdmin ||
      (
        await db
          .insert(adminUsers)
          .values({
            email: 'vip-qris-admin@juraganfx.test',
            name: 'VIP Admin',
            roleSlug: 'super_admin',
            passwordHash: hashPassword('TestAdminPass123!'),
            isActive: true,
          })
          .returning()
      )[0];

    const adminToken = signSessionToken({
      kind: 'admin',
      adminId: adminRow.id,
      role: adminRow.roleSlug,
    });

    const { user: trader } = await upsertTelegramUser({
      id: '88112233',
      first_name: 'UpgradeTester',
      username: 'upgrade_tester',
    });
    await verifyUserTradingAccountForTest(trader.id, 'exness', 'EXN-UPG-881122');

    const userToken = signSessionToken({
      kind: 'user',
      userId: trader.id,
      telegramId: '88112233',
    });
    await db.insert(userSessions).values({
      userId: trader.id,
      tokenHash: hashToken(userToken),
      authSource: 'telegram',
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const app = createExpressApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    try {
      // 1. Referral link & QR sync with @juraganfxvip_bot/app
      const refRes = await fetch(`${baseUrl}/api/referrals`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      expect(refRes.status).toBe(200);
      const refBody = (await refRes.json()) as {
        referralCode: string;
        referralUrl: string;
        qrDataUrl: string;
      };
      expect(refBody.referralUrl).toBe(
        `https://t.me/juraganfxvip_bot/app?startapp=ref_${refBody.referralCode}`
      );
      expect(refBody.qrDataUrl).toContain('data:image/');

      const refUiSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/WalletAndReferral.tsx'),
        'utf8'
      );
      expect(refUiSrc).toContain('https://t.me/juraganfxvip_bot/app?startapp=ref_');

      // 2. Trading account validation returns clean error JSON (modal stays open on failure)
      const badAccRes = await fetch(`${baseUrl}/api/trading-accounts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${userToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          brokerId: 1,
          accountNumber: '12',
          platform: 'MT5',
          accountTypeName: 'Standard',
        }),
      });
      expect(badAccRes.status).toBe(400);
      const badAccJson = (await badAccRes.json()) as { error?: string };
      expect(badAccJson.error).toBeTruthy();

      const acctUiSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/BrokersAndAccounts.tsx'),
        'utf8'
      );
      expect(acctUiSrc).toContain('setError(');
      expect(acctUiSrc).toContain('role="alert"');

      // 3. Paid VIP purchase via QRIS is removed: endpoints return 410, upgrade options show no QRIS eligibility
      const [silverTier] = await db.select().from(memberships).where(eq(memberships.tier, 'silver'));
      const qrisOrderRes = await fetch(`${baseUrl}/api/vip/qris-orders`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${userToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetTier: 'gold', billingPeriod: 'monthly' }),
      });
      expect(qrisOrderRes.status).toBe(410);
      const qrisCfgRes = await fetch(`${baseUrl}/api/admin/vip/qris-config`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(qrisCfgRes.status).toBe(410);
      const upgradeOptsRes = await fetch(`${baseUrl}/api/vip/upgrade-options`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      expect(upgradeOptsRes.status).toBe(200);
      const upgradeOpts = (await upgradeOptsRes.json()) as {
        qrisConfigured: boolean;
        tiers: Array<{ eligibleForQris: boolean }>;
      };
      expect(upgradeOpts.qrisConfigured).toBe(false);
      expect(upgradeOpts.tiers.every((tier) => tier.eligibleForQris === false)).toBe(true);

      // Higher verified trading lot volume promotes automatically past the IB-verified base tier
      const [acctRow] = await db
        .select()
        .from(tradingAccounts)
        .where(eq(tradingAccounts.userId, trader.id));
      const [exnessBroker] = await db.select().from(brokers).where(eq(brokers.code, 'exness'));
      const [commPlat] = await db
        .insert(brokerCommissions)
        .values({
          brokerId: exnessBroker.id,
          tradingAccountId: acctRow.id,
          accountNumber: acctRow.accountNumber,
          externalTxId: `TEST-LOT-PROMO-${Date.now()}`,
          symbol: 'XAU/USD',
          volumeLots: '220.000000',
          commissionUsd: '2600.000000',
          status: 'confirmed',
          periodDate: '2026-11-29',
          sourceType: 'api',
        })
        .returning();
      await processVerifiedBrokerCommission(commPlat.id);
      const vipAfterLots = await getUserVipSummary(db, trader.id);
      expect(vipAfterLots.effectiveTier?.tier).toBe('platinum');

      // Signed QRIS webhook is removed: returns 410 without processing
      const whRes = await fetch(`${baseUrl}/api/vip/qris-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderCode: 'GONE', amountIdr: 1, status: 'PAID', paymentReference: 'X' }),
      });
      expect(whRes.status).toBe(410);

      // Check chatbot is embedded inside MiniApp
      const miniAppSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/MiniApp.tsx'), 'utf8');
      expect(miniAppSrc).toContain('<PublicAiChatbot');
      const sigUiSrc = [
        fs.readFileSync(path.resolve(process.cwd(), 'src/components/miniapp/SignalsIntelligenceView.tsx'), 'utf8'),
        fs.readFileSync(path.resolve(process.cwd(), 'src/components/miniapp/signals/SignalStatusBadge.tsx'), 'utf8'),
        fs.readFileSync(path.resolve(process.cwd(), 'src/components/miniapp/signals/SignalSummaryCards.tsx'), 'utf8'),
        fs.readFileSync(path.resolve(process.cwd(), 'src/components/miniapp/signals/ActiveSignalCard.tsx'), 'utf8'),
        fs.readFileSync(path.resolve(process.cwd(), 'src/components/miniapp/signals/SignalAnalyticsView.tsx'), 'utf8'),
        fs.readFileSync(path.resolve(process.cwd(), 'src/lib/signalMetrics.ts'), 'utf8'),
      ].join('\n');
      expect(sigUiSrc).toContain('RUNNING');
      expect(sigUiSrc).toContain('P/L Berjalan');

      // 4. Real-Time Signal Monitoring & Pip/USD Calculation
      const now = new Date();
      const [liveXauSig] = await db
        .insert(tradingSignals)
        .values({
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '2650.00 - 2650.00',
          entryMin: '2650.00',
          entryMax: '2650.00',
          stopLoss: '2640.00',
          stopLossNum: '2640.00',
          tp1: '2660.00',
          tp1Num: '2660.00',
          tp2: '2675.00',
          tp2Num: '2675.00',
          riskReward: '1:2.5',
          timeframe: 'M15',
          strategyCode: 'trend_pullback',
          confluenceScore: 84,
          approvalStatus: 'approved',
          status: 'active',
          minMembershipTier: 'bronze',
          analysis: 'Live spot signal monitor check',
          publishedAt: now,
        })
        .returning();

      const calcCheck = computeSignalLiveMetrics(
        liveXauSig,
        {
          symbol: 'XAU/USD',
          price: 2655.0,
          source: 'Gold-API Spot Live',
          fetchedAt: now.toISOString(),
          status: 'live',
        },
        { decimals: 2, pointSize: '0.01', tickSize: '0.01', pipSize: '0.10', contractSize: '100' }
      );
      expect(calcCheck.runningPips).toBe(50);
      expect(calcCheck.runningPipsEquivalent).toBeNull();
      expect(calcCheck.pipUnit).toBe('pips');
      expect(calcCheck.runningPnlPct).toBeCloseTo(0.19, 2);
      expect('runningUsd' in calcCheck).toBe(false);
      expect('realizedUsd' in calcCheck).toBe(false);

      // Fresh spot quote triggers TP1 HIT transition automatically
      await db
        .update(marketInstruments)
        .set({
          lastPrice: '2662.000000',
          lastFetchedAt: new Date(),
          source: 'Gold-API Spot Live',
        })
        .where(eq(marketInstruments.symbol, 'XAU/USD'));

      const sigFeedRes = await fetch(`${baseUrl}/api/signals`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      expect(sigFeedRes.status).toBe(200);
      const sigFeedJson = (await sigFeedRes.json()) as {
        recentEvents?: Array<{
          id: number;
          signalId: number;
          milestoneKey: string;
          pipUnit: string;
          pips: number | null;
        }>;
        signals: Array<{
          id: number;
          status: string;
          currentPrice: string | null;
          pipUnit?: string;
          runningPips: number | null;
          realizedPips: number | null;
          realizedTargetLabel: string | null;
          tp1Hit?: boolean;
          tp2Hit?: boolean;
          tp3Hit?: boolean;
          beActive?: boolean;
        }>;
      };
      const tracked = sigFeedJson.signals.find((s) => s.id === liveXauSig.id);
      expect(tracked).toBeTruthy();
      expect(tracked?.status).toBe('tp1_reached');
      expect(tracked?.currentPrice).toBe('2662.000');
      expect(tracked?.pipUnit).toBe('pips');
      expect(tracked?.runningPips).toBe(120);
      expect(tracked?.realizedTargetLabel).toBe('TP1');
      expect(tracked?.realizedPips).toBe(100);
      expect(tracked?.tp1Hit).toBe(true);
      expect(tracked?.beActive).toBe(true);
      expect(Array.isArray(sigFeedJson.recentEvents)).toBe(true);
      expect(sigFeedJson.recentEvents?.some((ev) => ev.signalId === liveXauSig.id && ev.milestoneKey === 'TP1_HIT')).toBe(true);

      // Polling /api/signals again must NOT emit duplicate TP1_HIT milestone events
      await fetch(`${baseUrl}/api/signals`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      await evaluateSignalLifecycleTick();
      const allMilestoneHist = await db
        .select()
        .from(signalHistory)
        .where(eq(signalHistory.signalId, liveXauSig.id));
      const tp1MilestoneRows = allMilestoneHist.filter(
        (r) => (r.snapshotJson as Record<string, unknown> | null)?.milestoneKey === 'TP1_HIT'
      );
      expect(tp1MilestoneRows.length).toBe(1);

      // UI Verification: no USD P/L helpers, floating z-[70] toast container, TP/BE progress & pts unit
      expect(sigUiSrc).not.toContain('fmtSignedUsd');
      expect(sigUiSrc).not.toContain('runningUsd');
      expect(sigUiSrc).not.toContain('realizedUsd');
      expect(sigUiSrc).toContain('z-[70]');
      expect(sigUiSrc).toContain('TP1');
      expect(sigUiSrc).toContain('TP2');
      expect(sigUiSrc).toContain('TP3');
      expect(sigUiSrc).toContain('BE ACTIVE');
      expect(sigUiSrc).toContain('pips');

      expect(silverTier?.id).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 25_000);

  it('quotes XAU/USD with three decimals like Exness without changing pip size', async () => {
    const spec = getDefaultSymbolMarketSpec('XAU/USD');
    expect(spec.decimals).toBe(3);
    expect(spec.pipSize).toBe(0.1);
    expect(spec.pointSize).toBe(0.01);
    // The TP3 signal: $34.96 move must still be 349.6 pips / 3496 points.
    const mv = calculateSignalPriceMovement({ direction: 'SELL', entryPrice: 3721.17, exitPrice: 3686.21, spec });
    expect(mv?.pips).toBe(349.6);
    expect(mv?.points).toBe(3496);
  });

  it('reserves TwelveData quota: free-feed symbols skip TwelveData quotes and sync less often', async () => {
    expect(hasFreeRealtimeQuoteFeed('XAU/USD')).toBe(true);
    expect(hasFreeRealtimeQuoteFeed('btc/usd')).toBe(true);
    expect(hasFreeRealtimeQuoteFeed('EUR/USD')).toBe(true);
    expect(hasFreeRealtimeQuoteFeed('XAG/USD')).toBe(false);
    expect(candleSyncMinAgeMs('XAU/USD', 'M5')).toBe(5 * 60 * 1000);
    expect(candleSyncMinAgeMs('BTC/USD', 'H1')).toBe(60 * 60 * 1000);
    expect(candleSyncMinAgeMs('XAG/USD', 'M5')).toBe(15 * 60 * 1000);
    expect(candleSyncMinAgeMs('EUR/USD', 'M15')).toBe(45 * 60 * 1000);
  });

  it('serves XAU/BTC quotes from Binance/PAXG without calling TwelveData', async () => {
    const calls: string[] = [];
    const stubFetch = async (url: unknown) => {
      const u = String(url);
      calls.push(u);
      const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
      if (u.includes('PAXGUSDT')) return okJson({ price: '3760.00' });
      if (u.includes('BTCUSDT')) return okJson({ price: '47500' });
      if (u.includes('twelvedata.com/price')) {
        const sym = new URL(u).searchParams.get('symbol') || '';
        return okJson({ price: sym.includes('XAG') ? '45.25' : '99999' });
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    // The test file forces TEST_USE_MEMORY_DB=true, which makes the quote
    // function return DB snapshots. Opt into live feeds for this test only
    // so the stubbed fetch path is exercised, then restore the flag.
    const prevLiveFeeds = process.env.ENABLE_LIVE_FEEDS_IN_TEST;
    process.env.ENABLE_LIVE_FEEDS_IN_TEST = 'true';
    // The test env does not load the VPS .env key, so the TwelveData branch
    // would be skipped entirely. A dummy key is enough: fetch is stubbed.
    const prevApiKey = process.env.MARKET_DATA_API_KEY;
    process.env.MARKET_DATA_API_KEY = 'test-twelve-data-key';
    vi.stubGlobal('fetch', stubFetch);
    try {
      const quotes = await getRealTimeQuotesForSymbols(['XAU/USD', 'BTC/USD', 'XAG/USD'], { forceRefresh: true });
      expect(quotes.get('XAU/USD')?.price).toBe(3760);
      expect(quotes.get('XAU/USD')?.source).toContain('PAXG');
      expect(quotes.get('BTC/USD')?.price).toBe(47500);
      expect(quotes.get('XAG/USD')?.price).toBe(45.25);
      const tdCalls = calls.filter((u) => u.includes('twelvedata.com/price'));
      expect(tdCalls.length).toBe(1);
      expect(tdCalls[0]).toContain('XAG');
    } finally {
      vi.unstubAllGlobals();
      if (prevLiveFeeds === undefined) delete process.env.ENABLE_LIVE_FEEDS_IN_TEST;
      else process.env.ENABLE_LIVE_FEEDS_IN_TEST = prevLiveFeeds;
      if (prevApiKey === undefined) delete process.env.MARKET_DATA_API_KEY;
      else process.env.MARKET_DATA_API_KEY = prevApiKey;
    }
  }, 20_000);

  it('honours a short display cache TTL so live views refresh without burning TwelveData', async () => {
    let fetchCalls = 0;
    const stubFetch = async (url: unknown) => {
      const u = String(url);
      fetchCalls += 1;
      const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
      if (u.includes('PAXGUSDT')) return okJson({ price: '3760.00' });
      if (u.includes('BTCUSDT')) return okJson({ price: '47500' });
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const prevLiveFeeds = process.env.ENABLE_LIVE_FEEDS_IN_TEST;
    process.env.ENABLE_LIVE_FEEDS_IN_TEST = 'true';
    const prevApiKey = process.env.MARKET_DATA_API_KEY;
    process.env.MARKET_DATA_API_KEY = 'test-twelve-data-key';
    vi.stubGlobal('fetch', stubFetch);
    try {
      await getRealTimeQuotesForSymbols(['XAU/USD', 'BTC/USD'], { forceRefresh: true });
      const afterFirst = fetchCalls;
      expect(afterFirst).toBeGreaterThan(0);
      // Default 60s TTL: cache hit, no new fetch.
      await getRealTimeQuotesForSymbols(['XAU/USD', 'BTC/USD']);
      expect(fetchCalls).toBe(afterFirst);
      // 1ms display TTL, older than the 10ms sleep: must refetch.
      await new Promise((r) => setTimeout(r, 10));
      await getRealTimeQuotesForSymbols(['XAU/USD', 'BTC/USD'], { maxCacheAgeMs: 1 });
      expect(fetchCalls).toBeGreaterThan(afterFirst);
      // A generous TTL serves the fresh cache again.
      const afterRefetch = fetchCalls;
      await getRealTimeQuotesForSymbols(['XAU/USD', 'BTC/USD'], { maxCacheAgeMs: 60_000 });
      expect(fetchCalls).toBe(afterRefetch);
    } finally {
      vi.unstubAllGlobals();
      if (prevLiveFeeds === undefined) delete process.env.ENABLE_LIVE_FEEDS_IN_TEST;
      else process.env.ENABLE_LIVE_FEEDS_IN_TEST = prevLiveFeeds;
      if (prevApiKey === undefined) delete process.env.MARKET_DATA_API_KEY;
      else process.env.MARKET_DATA_API_KEY = prevApiKey;
    }
  }, 20_000);

  it('freezes XAU lifecycle evaluation while the 24_5 session is closed and resumes on Monday', async () => {
    // Pure helper boundaries: 24_5 closes Saturday 00:00 UTC to Sunday
    // 22:00 UTC; 24_7 never closes.
    const h = 3600_000;
    expect(closedSessionMillis('24_7', Date.UTC(2026, 11, 12, 1), Date.UTC(2026, 11, 13, 1))).toBe(0);
    expect(closedSessionMillis('24_5', Date.UTC(2026, 11, 14, 10), Date.UTC(2026, 11, 15, 10))).toBe(0);
    expect(closedSessionMillis('24_5', Date.UTC(2026, 11, 12, 1), Date.UTC(2026, 11, 13, 22))).toBe(45 * h);
    expect(closedSessionMillis('24_5', Date.UTC(2026, 11, 11, 21), Date.UTC(2026, 11, 14, 1))).toBe(48 * h);
    expect(closedSessionMillis('24_5', Date.UTC(2026, 11, 12, 6), Date.UTC(2026, 11, 12, 6))).toBe(0);

    // The live XAU row must carry the 24_5 rule for the freeze to apply.
    await db.update(marketInstruments).set({ sessionRule: '24_5' }).where(eq(marketInstruments.symbol, 'XAU/USD'));
    const [xauRow] = await db.select().from(marketInstruments).where(eq(marketInstruments.symbol, 'XAU/USD'));
    expect(xauRow.sessionRule).toBe('24_5');

    // Close any leftover open signals so this test's ticks only see its own.
    await db.update(tradingSignals).set({ status: 'closed', closedAt: new Date() }).where(isNull(tradingSignals.closedAt));

    const saturday = new Date('2026-12-12T01:00:00.000Z');
    const [frozen] = await db
      .insert(tradingSignals)
      .values({
        instrument: 'XAU/USD',
        direction: 'SELL',
        entryRange: '3700.00 - 3700.00',
        entryMin: '3700.00',
        entryMax: '3700.00',
        stopLoss: '3710.00',
        stopLossNum: '3710.00',
        tp1: '3690.00',
        tp1Num: '3690.00',
        tp2: '3685.00',
        tp2Num: '3685.00',
        tp3: '3680.00',
        tp3Num: '3680.00',
        riskReward: '1:2.0',
        timeframe: 'M5',
        strategyCode: 'trend_pullback',
        confluenceScore: 85,
        approvalStatus: 'approved',
        status: 'active',
        minMembershipTier: 'bronze',
        analysis: 'Weekend freeze check',
        publishedAt: saturday,
        expiresAt: new Date(saturday.getTime() + 4 * 3600_000),
      })
      .returning();

    // Saturday 06:00 UTC: session closed. A quote through TP3 must NOT move it.
    const saturdayQuotes = new Map([
      [
        'XAU/USD',
        {
          symbol: 'XAU/USD',
          price: 3679,
          source: 'Binance Spot Live',
          fetchedAt: new Date('2026-12-12T06:00:00.000Z').toISOString(),
          status: 'live' as const,
        },
      ],
    ]);
    await evaluateSignalLifecycleTick({ liveQuotes: saturdayQuotes, now: new Date('2026-12-12T06:00:00.000Z') });
    const [frozenAfter] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, frozen.id));
    expect(frozenAfter.status).toBe('active');
    const frozenHistory = await db.select().from(signalHistory).where(eq(signalHistory.signalId, frozen.id));
    expect(frozenHistory.length).toBe(0);

    // Monday 01:00 UTC: session open again. The same quote now evaluates,
    // and the paused duration clock keeps the signal inside its window.
    const mondayQuotes = new Map([
      [
        'XAU/USD',
        {
          symbol: 'XAU/USD',
          price: 3679,
          source: 'Binance Spot Live',
          fetchedAt: new Date('2026-12-14T01:00:00.000Z').toISOString(),
          status: 'live' as const,
        },
      ],
    ]);
    await evaluateSignalLifecycleTick({ liveQuotes: mondayQuotes, now: new Date('2026-12-14T01:00:00.000Z') });
    const [resumedAfter] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, frozen.id));
    expect(resumedAfter.status).toBe('tp3_reached');
  }, 20_000);

  it('computes realistic pips/points, configurable XAU pipSize, handles invalid quotes gracefully, auto-closes legacy H4 active signals, and emits milestones strictly once', async () => {
    const now = new Date();

    // 1. BTC/USD points (pts) & SELL direction accuracy
    const btcSig = {
      id: 9001,
      signalKey: null,
      instrument: 'BTC/USD',
      direction: 'SELL',
      entryRange: '95000.00 - 95000.00',
      entryMin: '95000.000000',
      entryMax: '95000.000000',
      stopLoss: '95500.00',
      stopLossNum: '95500.000000',
      tp1: '94500.00',
      tp1Num: '94500.000000',
      tp2: '94250.00',
      tp2Num: '94250.000000',
      tp3: '94000.00',
      tp3Num: '94000.000000',
      riskReward: '1:2.0',
      timeframe: 'M15',
      strategyCode: 'trend_pullback',
      confluenceScore: 86,
      marketTrend: 'bearish',
      indicatorsJson: { beActive: true, tp1Hit: true },
      marketStructureJson: null,
      supportingLevelsJson: null,
      confidenceReasonsJson: [],
      trendStrengthJson: null,
      invalidationConditions: null,
      approvalStatus: 'approved',
      approvedAt: now,
      approvedByAdminId: null,
      chartImageUrl: null,
      marketDataAt: now,
      publicationMode: 'auto',
      vipOnly: false,
      minMembershipTier: 'bronze',
      mfeR: '1.2',
      maeR: '0.1',
      realizedR: '1.0',
      durationMinutes: 30,
      closedAt: null,
      expiresAt: new Date(now.getTime() + 3600_000),
      candleTime: null,
      analysis: 'BTC points check',
      status: 'tp1_reached',
      createdByAdminId: null,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
      evaluationNotes: null,
      realizedPips: null,
      realizedPoints: null,
      pnlUnit: null,
      exitPrice: null,
    } as typeof tradingSignals.$inferSelect;

    const btcLive = computeSignalLiveMetrics(
      btcSig,
      {
        symbol: 'BTC/USD',
        price: 94350,
        source: 'Binance Spot Live',
        fetchedAt: now.toISOString(),
        status: 'live',
      },
      { decimals: 2, pipSize: '1.000000', contractSize: '1.000000' }
    );
    expect(btcLive.pipUnit).toBe('pips');
    expect(btcLive.runningPips).toBe(650);
    expect(btcLive.realizedPips).toBe(500);
    expect(btcLive.tp1Hit).toBe(true);
    expect(btcLive.beActive).toBe(true);

    // 2. Configurable XAU/USD pip size (0.10) & invalid quote => Unavailable (null)
    const prevEnvPip = process.env.SIGNAL_XAU_PIP_SIZE;
    process.env.SIGNAL_XAU_PIP_SIZE = '0.1';
    try {
      const xauCfg = computeSignalLiveMetrics(
        {
          ...btcSig,
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '2650.00 - 2650.00',
          entryMin: '2650.00',
          entryMax: '2650.00',
          stopLoss: '2640.00',
          stopLossNum: '2640.00',
          tp1: '2660.00',
          tp1Num: '2660.00',
          tp2: '2665.00',
          tp2Num: '2665.00',
          tp3: '2670.00',
          tp3Num: '2670.00',
          status: 'active',
          indicatorsJson: {},
        },
        {
          symbol: 'XAU/USD',
          price: 2653.5,
          source: 'Gold-API Spot Live',
          fetchedAt: now.toISOString(),
          status: 'live',
        },
        null
      );
      expect(xauCfg.pipUnit).toBe('pips');
      expect(xauCfg.runningPips).toBe(35);
      expect(xauCfg.runningPipsEquivalent).toBeNull();

      const invalidPrice = computeSignalLiveMetrics(
        {
          ...btcSig,
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '2650.00 - 2650.00',
          entryMin: '2650.00',
          entryMax: '2650.00',
          stopLoss: '2640.00',
          stopLossNum: '2640.00',
          tp1: '2660.00',
          tp1Num: '2660.00',
          status: 'active',
          indicatorsJson: {},
        },
        {
          symbol: 'XAU/USD',
          price: NaN,
          source: 'Broken',
          fetchedAt: now.toISOString(),
          status: 'live',
        },
        null
      );
      expect(invalidPrice.currentPrice).toBeNull();
      expect(invalidPrice.runningPips).toBeNull();
    } finally {
      if (prevEnvPip === undefined) delete process.env.SIGNAL_XAU_PIP_SIZE;
      else process.env.SIGNAL_XAU_PIP_SIZE = prevEnvPip;
    }

    // 3. Forex JPY vs Major pip accuracy + Break Even closed = 0 pips
    const eurLive = computeSignalLiveMetrics(
      {
        ...btcSig,
        instrument: 'EUR/USD',
        direction: 'BUY',
        entryRange: '1.10000 - 1.10000',
        entryMin: '1.10000',
        entryMax: '1.10000',
        stopLoss: '1.09500',
        stopLossNum: '1.09500',
        tp1: '1.10500',
        tp1Num: '1.10500',
        status: 'break_even',
        realizedR: '0.0000',
        closedAt: now,
        indicatorsJson: { beActive: true },
      },
      null,
      null
    );
    expect(eurLive.realizedTargetLabel).toBe('BE');
    expect(eurLive.realizedPips).toBe(0);
    expect(eurLive.realizedPnlPct).toBe(0);

    // 4. Legacy active H4 signal is automatically closed by evaluateSignalLifecycleTick and BE_ACTIVE -> BE_CLOSED fires once
    await db
      .update(tradingSignals)
      .set({ status: 'closed', closedAt: now })
      .where(isNull(tradingSignals.closedAt));

    const [legacyH4] = await db
      .insert(tradingSignals)
      .values({
        instrument: 'XAU/USD',
        direction: 'SELL',
        entryRange: '2680.00 - 2680.00',
        entryMin: '2680.00',
        entryMax: '2680.00',
        stopLoss: '2695.00',
        stopLossNum: '2695.00',
        tp1: '2665.00',
        tp1Num: '2665.00',
        riskReward: '1:1.0',
        timeframe: 'H4',
        strategyCode: 'trend_pullback',
        confluenceScore: 80,
        approvalStatus: 'approved',
        status: 'active',
        minMembershipTier: 'bronze',
        analysis: 'Legacy H4 signal cleanup check',
        publishedAt: new Date(now.getTime() - 120_000),
      })
      .returning();

    const [beBtc] = await db
      .insert(tradingSignals)
      .values({
        instrument: 'BTC/USD',
        direction: 'BUY',
        entryRange: '90000.00 - 90000.00',
        entryMin: '90000.00',
        entryMax: '90000.00',
        stopLoss: '89000.00',
        stopLossNum: '89000.00',
        tp1: '91000.00',
        tp1Num: '91000.00',
        tp2: '91500.00',
        tp2Num: '91500.00',
        tp3: '92000.00',
        tp3Num: '92000.00',
        riskReward: '1:2.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 88,
        approvalStatus: 'approved',
        status: 'active',
        minMembershipTier: 'bronze',
        analysis: 'BTC BE single-fire test',
        publishedAt: now,
        expiresAt: new Date(now.getTime() + 6 * 3600_000),
      })
      .returning();

    const quoteMapBe = new Map([
      [
        'BTC/USD',
        {
          symbol: 'BTC/USD',
          price: 91050,
          source: 'Binance Spot Live',
          fetchedAt: now.toISOString(),
          status: 'live' as const,
        },
      ],
    ]);

    await evaluateSignalLifecycleTick({ liveQuotes: quoteMapBe });
    await evaluateSignalLifecycleTick({ liveQuotes: quoteMapBe });

    const [legacyAfter] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, legacyH4.id));
    expect(legacyAfter.status).toBe('cancelled');
    expect(legacyAfter.closedAt).toBeTruthy();

    // TP1 hit arms Break Even: exactly one TP1_HIT milestone, carrying the entry level as beLevel.
    const beEvents = await getRecentSignalMilestoneEvents({ limit: 30, sinceHours: 24 });
    const btcTp1Events = beEvents.filter((e) => e.signalId === beBtc.id && e.milestoneKey === 'TP1_HIT');
    expect(btcTp1Events.length).toBe(1);
    expect(btcTp1Events[0].beLevel).toBe('90000.00');
    expect(btcTp1Events[0].pipUnit).toBe('pips');

    // Return price back to entry -> triggers BE_CLOSED strictly with 0R / 0 pts once
    const quoteMapBeClose = new Map([
      [
        'BTC/USD',
        {
          symbol: 'BTC/USD',
          price: 89990,
          source: 'Binance Spot Live',
          fetchedAt: new Date().toISOString(),
          status: 'live' as const,
        },
      ],
    ]);
    await evaluateSignalLifecycleTick({ liveQuotes: quoteMapBeClose });
    await evaluateSignalLifecycleTick({ liveQuotes: quoteMapBeClose });

    const [beBtcClosed] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, beBtc.id));
    expect(beBtcClosed.status).toBe('break_even');
    expect(Number(beBtcClosed.realizedR)).toBe(0);
    const beClosedMetrics = computeSignalLiveMetrics(beBtcClosed, null, null);
    expect(beClosedMetrics.realizedPips).toBe(0);
    expect(beClosedMetrics.realizedPnlPct).toBe(0);

    const beEventsAfter = await getRecentSignalMilestoneEvents({ limit: 30, sinceHours: 24 });
    expect(beEventsAfter.filter((e) => e.signalId === beBtc.id && e.milestoneKey === 'BE_CLOSED').length).toBe(1);
  }, 20_000);

  it('rejects paid QRIS VIP purchase, keeps Rewards/Signals/Community and broker financial gates locked for non-IB users', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const { token: adminToken } = await createTestSuperAdminToken();

      const authRes = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 400099, first_name: 'QrisOnlyUser', username: 'qris_only_user' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string; user: { id: number } }>);

      // Paid QRIS purchase is removed: order creation, config, and webhook all return 410
      const qrisOrderRes = await fetch(`${baseUrl}/api/vip/qris-orders`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authRes.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetTier: 'gold' }),
      });
      expect(qrisOrderRes.status).toBe(410);
      const qrisCfgRes = await fetch(`${baseUrl}/api/admin/vip/qris-config`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(qrisCfgRes.status).toBe(410);
      const qrisWebhookRes = await fetch(`${baseUrl}/api/vip/qris-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderCode: 'GONE', amountIdr: 1, status: 'PAID', paymentReference: 'X' }),
      });
      expect(qrisWebhookRes.status).toBe(410);

      // Without IB verification, dashboard shows no active membership and rewards stay locked
      const dashAfter = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { Authorization: `Bearer ${authRes.token}` },
      }).then(
        (r) =>
          r.json() as Promise<{
            featureAccess: {
              ibVerified: boolean;
              brokerConnected: boolean;
              hasActiveMembership: boolean;
              membershipStatus: string;
            };
          }>
      );
      expect(dashAfter.featureAccess.hasActiveMembership).toBe(false);
      expect(dashAfter.featureAccess.brokerConnected).toBe(false);
      expect(dashAfter.featureAccess.ibVerified).toBe(false);

      const rewardsRes = await fetch(`${baseUrl}/api/rewards`, {
        headers: { Authorization: `Bearer ${authRes.token}` },
      });
      expect(rewardsRes.status).toBe(403);

      // Broker-only financial endpoints remain strictly 403 IB_VERIFICATION_REQUIRED
      for (const finEp of ['/api/wallet', '/api/withdrawals', '/api/referrals']) {
        const r = await fetch(`${baseUrl}${finEp}`, {
          headers: { Authorization: `Bearer ${authRes.token}` },
        });
        expect(r.status).toBe(403);
        expect(((await r.json()) as { code: string }).code).toBe('IB_VERIFICATION_REQUIRED');
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 25_000);

  it('computes Weekly P/L Pips (Monday-Sunday WIB) and Total P/L Pips from settled trades only, separating pips and points cleanly', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const sigDir = path.join(process.cwd(), 'src/components/miniapp/signals');
    const sigUiSrc = [
      fs.readFileSync(path.join(process.cwd(), 'src/components/miniapp/SignalsIntelligenceView.tsx'), 'utf8'),
      fs.readFileSync(path.join(sigDir, 'SignalSummaryCards.tsx'), 'utf8'),
      fs.readFileSync(path.join(sigDir, 'SignalAnalyticsView.tsx'), 'utf8'),
      fs.readFileSync(path.join(sigDir, 'SignalPnlDisplay.tsx'), 'utf8'),
      fs.readFileSync(path.join(process.cwd(), 'src/lib/signalMetrics.ts'), 'utf8'),
    ].join('\n');

    // Clear existing signals for an isolated weekly vs total check
    await db.delete(tradingSignals);

    // Compute a safe current-week timestamp inside current Monday-Sunday WIB window
    const now = new Date();
    const wibMs = now.getTime() + 7 * 3600_000;
    const wibNow = new Date(wibMs);
    const dayIdx = (wibNow.getUTCDay() + 6) % 7; // Mon=0..Sun=6
    const wibMondayMs = Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate() - dayIdx, 2, 0, 0) - 7 * 3600_000;
    const thisWeekClosedAt = new Date(wibMondayMs + 3600_000); // Inside current week (Mon 03:00 WIB)
    const prevWeekClosedAt = new Date(wibMondayMs - 3 * 24 * 3600_000); // Previous week (Fri before)

    await db.insert(tradingSignals).values([
      // 1. Previous week XAU WIN (+50.0 pips) -> included in Total P/L only, NOT Weekly P/L
      {
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '2650.00 - 2650.00',
        entryMin: '2650.00',
        entryMax: '2650.00',
        stopLoss: '2645.00',
        stopLossNum: '2645.00',
        tp1: '2655.00',
        tp1Num: '2655.00',
        riskReward: '1:1.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 84,
        approvalStatus: 'approved',
        status: 'tp1_reached',
        realizedR: '1.0000',
        minMembershipTier: 'bronze',
        analysis: 'Prior week XAU WIN',
        publishedAt: new Date(prevWeekClosedAt.getTime() - 1800_000),
        closedAt: prevWeekClosedAt,
      },
      // 2. Current week XAU WIN (+60.0 pips)
      {
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '2660.00 - 2660.00',
        entryMin: '2660.00',
        entryMax: '2660.00',
        stopLoss: '2654.00',
        stopLossNum: '2654.00',
        tp1: '2666.00',
        tp1Num: '2666.00',
        riskReward: '1:1.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 85,
        approvalStatus: 'approved',
        status: 'tp1_reached',
        realizedR: '1.0000',
        minMembershipTier: 'bronze',
        analysis: 'Current week XAU WIN',
        publishedAt: new Date(thisWeekClosedAt.getTime() - 1800_000),
        closedAt: thisWeekClosedAt,
      },
      // 3. Current week XAU LOSS (-25.0 pips)
      {
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '2670.00 - 2670.00',
        entryMin: '2670.00',
        entryMax: '2670.00',
        stopLoss: '2667.50',
        stopLossNum: '2667.50',
        tp1: '2675.00',
        tp1Num: '2675.00',
        riskReward: '1:2.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 82,
        approvalStatus: 'approved',
        status: 'sl_reached',
        realizedR: '-1.0000',
        minMembershipTier: 'bronze',
        analysis: 'Current week XAU LOSS',
        publishedAt: new Date(thisWeekClosedAt.getTime() - 1200_000),
        closedAt: thisWeekClosedAt,
      },
      // 4. Current week XAU BREAK EVEN (0 pips)
      {
        instrument: 'XAU/USD',
        direction: 'SELL',
        entryRange: '2680.00 - 2680.00',
        entryMin: '2680.00',
        entryMax: '2680.00',
        stopLoss: '2685.00',
        stopLossNum: '2685.00',
        tp1: '2675.00',
        tp1Num: '2675.00',
        riskReward: '1:1.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 80,
        approvalStatus: 'approved',
        status: 'break_even',
        realizedR: '0.0000',
        minMembershipTier: 'bronze',
        analysis: 'Current week XAU BE',
        publishedAt: new Date(thisWeekClosedAt.getTime() - 900_000),
        closedAt: thisWeekClosedAt,
      },
      // 5. Current week XAU EXPIRED (0 pips, excluded from W/L)
      {
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '2690.00 - 2690.00',
        entryMin: '2690.00',
        entryMax: '2690.00',
        stopLoss: '2685.00',
        stopLossNum: '2685.00',
        tp1: '2695.00',
        tp1Num: '2695.00',
        riskReward: '1:1.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 79,
        approvalStatus: 'approved',
        status: 'expired',
        realizedR: '0.0000',
        minMembershipTier: 'bronze',
        analysis: 'Current week XAU Expired',
        publishedAt: new Date(thisWeekClosedAt.getTime() - 600_000),
        closedAt: thisWeekClosedAt,
      },
      // 6. Open RUNNING XAU signal (closedAt = null) -> MUST NOT count in Weekly or Total P/L
      {
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '2700.00 - 2700.00',
        entryMin: '2700.00',
        entryMax: '2700.00',
        stopLoss: '2690.00',
        stopLossNum: '2690.00',
        tp1: '2710.00',
        tp1Num: '2710.00',
        riskReward: '1:1.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 88,
        approvalStatus: 'approved',
        status: 'tp1_reached',
        realizedR: '1.0000',
        minMembershipTier: 'bronze',
        analysis: 'Open RUNNING signal excluded from settled P/L',
        publishedAt: now,
        closedAt: null,
      },
      // 7. Current week BTC/USD WIN (+500.0 points)
      {
        instrument: 'BTC/USD',
        direction: 'BUY',
        entryRange: '92000.00 - 92000.00',
        entryMin: '92000.00',
        entryMax: '92000.00',
        stopLoss: '91500.00',
        stopLossNum: '91500.00',
        tp1: '92500.00',
        tp1Num: '92500.00',
        riskReward: '1:1.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 89,
        approvalStatus: 'approved',
        status: 'tp1_reached',
        realizedR: '1.0000',
        minMembershipTier: 'bronze',
        analysis: 'Current week BTC WIN',
        publishedAt: new Date(thisWeekClosedAt.getTime() - 300_000),
        closedAt: thisWeekClosedAt,
      },
    ]);

    const [xauInst] = await db
      .select()
      .from(marketInstruments)
      .where(eq(marketInstruments.symbol, 'XAU/USD'));
    const xauPip = Number(xauInst?.pipSize || 0.1);
    const expectedWkXau = Number((3.5 / xauPip).toFixed(1));
    const expectedTotXau = Number((8.5 / xauPip).toFixed(1));

    const metrics = await getSignalPerformanceMetrics();

    expect(metrics.summary.weeklyWins).toBe(2); // XAU +35.0 pips, BTC +500 points
    expect(metrics.summary.weeklyLosses).toBe(1); // XAU -25.0 pips
    expect(metrics.summary.weeklyBreakEvenCount).toBe(1);
    expect(metrics.summary.wins).toBe(3); // includes prior week XAU +50.0 pips
    expect(metrics.summary.losses).toBe(1);
    expect(metrics.summary.activeCount).toBe(1);

    const xauRow = metrics.byPair.find((r) => r.pair === 'XAU/USD');
    const btcRow = metrics.byPair.find((r) => r.pair === 'BTC/USD');
    expect(xauRow).toBeTruthy();
    expect(btcRow).toBeTruthy();

    expect(xauRow!.pipUnit).toBe('pips');
    expect(xauRow!.weeklyRealizedPips).toBeCloseTo(expectedWkXau, 1);
    expect(xauRow!.totalRealizedPips).toBeCloseTo(expectedTotXau, 1);
    expect(btcRow!.pipUnit).toBe('pips');
    expect(btcRow!.weeklyRealizedPips).toBeCloseTo(500, 1);
    expect(btcRow!.totalRealizedPips).toBeCloseTo(500, 1);

    const wkPips = metrics.weeklyByUnit.find((u) => u.unit === 'pips');
    const totPips = metrics.totalByUnit.find((u) => u.unit === 'pips');
    expect(wkPips?.value).toBeCloseTo(expectedWkXau + 500, 1);
    expect(totPips?.value).toBeCloseTo(expectedTotXau + 500, 1);

    // Performance UI assertions
    expect(sigUiSrc).toContain('Weekly P/L');
    expect(sigUiSrc).toContain('Total P/L');
    expect(sigUiSrc).toContain('Weekly W / L / BE');
    expect(sigUiSrc).toContain('Total W / L / BE');
    expect(sigUiSrc).toContain('W / L / BE');
    expect(sigUiSrc).toContain('pips');
  }, 20_000);

  it('rejects paid QRIS VIP purchase for users without broker/IB, keeps Rewards locked, and still allows admin direct membership assignment', async () => {
    const http = await import('node:http');
    const fs = await import('node:fs');
    const path = await import('node:path');

    const { token: adminToken } = await createTestSuperAdminToken();

    const { user: noBrokerUser } = await upsertTelegramUser({
      id: '99110022',
      first_name: 'NoBrokerVip',
      username: 'nobroker_vip',
    });
    const userToken = signSessionToken({
      kind: 'user',
      userId: noBrokerUser.id,
      telegramId: '99110022',
    });
    await db.insert(userSessions).values({
      userId: noBrokerUser.id,
      tokenHash: hashToken(userToken),
      authSource: 'telegram',
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const app = createExpressApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    try {
      // 1. Without IB: Rewards requires membership (403); upgrade options show no QRIS eligibility
      const preRewardsRes = await fetch(`${baseUrl}/api/rewards`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      expect(preRewardsRes.status).toBe(403);

      const optsRes = await fetch(`${baseUrl}/api/vip/upgrade-options`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      expect(optsRes.status).toBe(200);
      const optsBody = (await optsRes.json()) as {
        ibVerified: boolean;
        brokerConnected: boolean;
        qrisConfigured: boolean;
        tiers: Array<{
          tier: string;
          qrisPriceIdr: number | null;
          qrisEnabled: boolean;
          eligibleForQris: boolean;
        }>;
      };
      expect(optsBody.ibVerified).toBe(false);
      expect(optsBody.brokerConnected).toBe(false);
      expect(optsBody.qrisConfigured).toBe(false);
      const silverOpt = optsBody.tiers.find((t) => t.tier === 'silver');
      expect(silverOpt).toBeTruthy();
      expect(silverOpt!.eligibleForQris).toBe(false);

      // 2. Paid QRIS order creation is removed: returns 410 and membership stays locked
      const orderRes = await fetch(`${baseUrl}/api/vip/qris-orders`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${userToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetTier: 'silver' }),
      });
      expect(orderRes.status).toBe(410);
      const stillLocked = await fetch(`${baseUrl}/api/rewards`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      expect(stillLocked.status).toBe(403);

      // Broker-only endpoints remain 403 for brokerless user
      for (const brokerEp of ['/api/withdrawals', '/api/referrals']) {
        const resBrokerGate = await fetch(`${baseUrl}${brokerEp}`, {
          headers: { Authorization: `Bearer ${userToken}` },
        });
        expect(resBrokerGate.status).toBe(403);
      }

      const { user: secondUser } = await upsertTelegramUser({
        id: '99110033',
        first_name: 'DupRefTester',
        username: 'dupref_tester',
      });

      // 7. Admin direct membership assignment succeeds for unverified IB user (no broker gate)
      const adminAssignRes = await fetch(`${baseUrl}/api/admin/users/${secondUser.id}/membership`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tier: 'gold',
          durationDays: 30,
          reason: 'Direct VIP grant without IB',
        }),
      });
      expect(adminAssignRes.status).toBe(200);
      const secondSummary = await getUserVipSummary(db, secondUser.id);
      expect(secondSummary.effectiveTier?.tier).toBe('gold');

      // 8. UI guards: old blocking copy removed from Rewards/Onboarding views
      const rewardsUiSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/RewardsCenterView.tsx'),
        'utf8'
      );
      const ibUiSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/IbOnboardingView.tsx'),
        'utf8'
      );
      expect(rewardsUiSrc).not.toContain('Hubungkan akun trading untuk mengaktifkan keanggotaan');
      expect(ibUiSrc).not.toContain('Hubungkan akun trading untuk mengaktifkan keanggotaan');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 25_000);

  it('persists signed realizedPips without double-negating stored losses, returns null for unavailable outcomes, and aggregates >500 closed historical signals', async () => {
    await db.delete(tradingSignals);

    const now = new Date();
    const wibMs = now.getTime() + 7 * 3600_000;
    const wibNow = new Date(wibMs);
    const dayIdx = (wibNow.getUTCDay() + 6) % 7;
    const wibMondayMs =
      Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate() - dayIdx, 2, 0, 0) -
      7 * 3600_000;
    const thisWeekClosedAt = new Date(wibMondayMs + 3600_000);
    const oldClosedAt = new Date(wibMondayMs - 14 * 24 * 3600_000);

    // 1. Stored signed negative loss (-32.5) must NOT be double-negated, plus Break Even custom stored outcome (+2.5)
    await db.insert(tradingSignals).values([
      {
        instrument: 'EUR/USD',
        direction: 'BUY',
        entryRange: '1.1000 - 1.1000',
        entryMin: '1.1000',
        entryMax: '1.1000',
        stopLoss: '1.0950',
        stopLossNum: '1.0950',
        tp1: '1.1100',
        tp1Num: '1.1100',
        riskReward: '1:2.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 84,
        approvalStatus: 'approved',
        status: 'sl_reached',
        realizedR: '-1.0000',
        realizedPips: '-32.50',
        minMembershipTier: 'bronze',
        analysis: 'Signed negative realizedPips loss',
        publishedAt: new Date(thisWeekClosedAt.getTime() - 1800_000),
        closedAt: thisWeekClosedAt,
      },
      {
        instrument: 'EUR/USD',
        direction: 'BUY',
        entryRange: '1.1020 - 1.1020',
        entryMin: '1.1020',
        entryMax: '1.1020',
        stopLoss: '1.0980',
        stopLossNum: '1.0980',
        tp1: '1.1100',
        tp1Num: '1.1100',
        riskReward: '1:2.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 82,
        approvalStatus: 'approved',
        status: 'break_even',
        realizedR: '0.0000',
        realizedPips: '2.50',
        minMembershipTier: 'bronze',
        analysis: 'Break Even with custom positive slippage stored pips',
        publishedAt: new Date(thisWeekClosedAt.getTime() - 900_000),
        closedAt: thisWeekClosedAt,
      },
      // 2. Settled WIN missing valid price data AND missing stored realizedPips -> Unavailable (null)
      {
        instrument: 'GBP/USD',
        direction: 'BUY',
        entryRange: 'INVALID',
        entryMin: null,
        entryMax: null,
        stopLoss: 'INVALID',
        stopLossNum: null,
        tp1: 'INVALID',
        tp1Num: null,
        riskReward: '1:2.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 80,
        approvalStatus: 'approved',
        status: 'tp1_reached',
        realizedR: '1.0000',
        realizedPips: null,
        minMembershipTier: 'bronze',
        analysis: 'Missing entry/exit prices and realizedPips',
        publishedAt: new Date(thisWeekClosedAt.getTime() - 600_000),
        closedAt: thisWeekClosedAt,
      },
    ]);

    // 3. Insert >500 historical settled XAU/USD signals (+10.0 pips each) to ensure no 500-row truncation
    const bulkHistory = Array.from({ length: 520 }, (_, idx) => ({
      instrument: 'XAU/USD',
      direction: 'BUY' as const,
      entryRange: '2600.00 - 2600.00',
      entryMin: '2600.00',
      entryMax: '2600.00',
      stopLoss: '2595.00',
      stopLossNum: '2595.00',
      tp1: '2601.00',
      tp1Num: '2601.00',
      riskReward: '1:1.0',
      timeframe: 'M15',
      strategyCode: 'trend_pullback',
      confluenceScore: 85,
      approvalStatus: 'approved',
      status: 'tp1_reached',
      realizedR: '1.0000',
      realizedPips: '10.00',
      minMembershipTier: 'bronze',
      analysis: `Historical signal #${idx + 1}`,
      publishedAt: new Date(oldClosedAt.getTime() - (idx + 1) * 60_000),
      closedAt: new Date(oldClosedAt.getTime() - idx * 60_000),
    }));
    await db.insert(tradingSignals).values(bulkHistory);

    const metrics = await getSignalPerformanceMetrics();

    const eurRow = metrics.byPair.find((r) => r.pair === 'EUR/USD');
    expect(eurRow).toBeTruthy();
    expect(eurRow!.weeklyRealizedPips).toBeCloseTo(-30.0, 1); // -32.5 + 2.5
    expect(eurRow!.totalRealizedPips).toBeCloseTo(-30.0, 1);

    const gbpRow = metrics.byPair.find((r) => r.pair === 'GBP/USD');
    expect(gbpRow).toBeTruthy();
    expect(gbpRow!.weeklyRealizedPips).toBeNull();
    expect(gbpRow!.totalRealizedPips).toBeNull();

    const xauRow = metrics.byPair.find((r) => r.pair === 'XAU/USD');
    expect(xauRow).toBeTruthy();
    expect(xauRow!.wins).toBe(520);
    expect(xauRow!.totalRealizedPips).toBeCloseTo(5200.0, 1);
    expect(metrics.summary.wins).toBe(521); // 520 XAU + 1 GBP
    expect(metrics.summary.losses).toBe(1); // 1 EUR

    // Since GBP/USD (pips unit) has null outcome, pips summary unit flags available: false & value: null
    const wkPipsUnit = metrics.weeklyByUnit.find((u) => u.unit === 'pips');
    expect(wkPipsUnit?.available).toBe(false);
    expect(wkPipsUnit?.value).toBeNull();
  }, 25_000);

  it('validates signals with Gemini AI (APPROVED/REJECTED/WAITING/UNAVAILABLE), caches M5-H1 AI Market Summary with 429 quota, and computes AI evaluation stats without WR manipulation', async () => {
    const http = await import('node:http');
    const prevGemKey = process.env.GEMINI_API_KEY;
    const origFetch = globalThis.fetch;

    await db.delete(aiAnalysisRecords);
    await db.delete(aiUsageLogs);
    await db.delete(tradingSignals);
    await db.delete(marketCandles);
    await db.delete(signalHistory);
    await db.update(appSettings).set({ value: 'true' }).where(eq(appSettings.key, 'enable_ai_analysis'));
    await db.update(appSettings).set({ value: 'gemini' }).where(eq(appSettings.key, 'ai_provider'));

    // Build realistic multi-timeframe uptrend OHLCV candles for XAU/USD (H4, H1, M30, M15, M5)
    const nowSec = Math.floor(Date.now() / 1000);
    const makeBullTrendBars = (tfSec: number, count: number, base: number, step: number): OhlcvBar[] => {
      let c = base;
      const pattern = [0.9, 0.8, -1.3, -1.2, -0.7, 0.8, 1.0, 0.9, -0.2, 0.35];
      return Array.from({ length: count }, (_, idx) => {
        const delta = pattern[idx % pattern.length] * (step * 2.0);
        const open = c;
        c = open + delta;
        return {
          time: nowSec - (count - idx) * tfSec,
          open: Number(open.toFixed(2)),
          high: Number((Math.max(open, c) + step * 1.7).toFixed(2)),
          low: Number((Math.min(open, c) - step * 1.7).toFixed(2)),
          close: Number(c.toFixed(2)),
          volume: 900 + idx * 5 + (delta > 0 ? 350 : 0),
          isClosed: true,
        };
      });
    };

    for (const [tf, sec, cnt] of [
      ['H4', 14400, 140],
      ['H1', 3600, 140],
      ['M30', 1800, 140],
      ['M15', 900, 140],
      ['M5', 300, 140],
    ] as const) {
      await persistMarketCandles('XAU/USD', tf, makeBullTrendBars(sec, cnt, 2600, 0.7), 'test_ohlcv');
    }

    const h1Stored = await db
      .select()
      .from(marketCandles)
      .where(and(eq(marketCandles.symbol, 'XAU/USD'), eq(marketCandles.timeframe, 'H1')));
    expect(h1Stored.length).toBeGreaterThanOrEqual(100);

    const h1Bars = makeBullTrendBars(3600, 140, 2600, 0.7);
    const snap = computeIndicatorSnapshot(h1Bars)!;
    const candleDt = new Date(h1Bars[h1Bars.length - 1].time * 1000);

    // 1. Missing GEMINI_API_KEY MUST return UNAVAILABLE (never auto-approve!)
    delete process.env.GEMINI_API_KEY;
    const unavailRes = await validateTradingSignalWithAi({
      instrument: 'XAU/USD',
      timeframe: 'M15',
      direction: 'BUY',
      strategyCode: 'trend_following',
      decimals: 2,
      candleTime: candleDt,
      entryMin: snap.lastClose - 0.5,
      entryMax: snap.lastClose + 0.5,
      stopLoss: snap.lastClose - 6,
      tp1: snap.lastClose + 6,
      tp2: snap.lastClose + 9,
      tp3: snap.lastClose + 12,
      riskReward: 2,
      confluenceScore: 78,
      scoreBreakdown: { trend: 25, momentum: 18, structure: 18, volatility: 10, levelRoom: 7 },
      technicalReasons: ['EMA20 > EMA50 > EMA200 aligned bullish', 'ADX above 25 confirms trend'],
      invalidationConditions: 'Close H1 below EMA50',
      snap,
      isStale: false,
    });
    expect(unavailRes.meta.aiValidation).toBe('UNAVAILABLE');
    expect(unavailRes.meta.aiConfidenceScore).toBeNull();
    expect(unavailRes.meta.isAiGenerated).toBe(false);
    expect(unavailRes.meta.aiSummary).toContain('AI Unavailable');

    // Non-refresh Market Summary read when key is missing returns honest aiAvailable=false without calling Gemini
    const noKeySummary = await getOrRefreshPairAiMarketSummary({
      userId: null,
      instrument: 'XAU/USD',
      language: 'id',
      forceRefresh: false,
    });
    expect(noKeySummary.aiAvailable).toBe(false);
    expect(noKeySummary.timeframes.map((t) => t.timeframe)).toEqual(['M5', 'M15']);
    expect(noKeySummary.supportLevels.length).toBeGreaterThan(0);

    // 2. Test secret redaction utility on simulated leaked key errors
    expect(redactSecrets('Failed with AIzaSyDUMMYKEY1234567890abcdef')).not.toContain('AIzaSyDUMMYKEY');

    // 3. Test AI Gate REJECT, WAIT, and APPROVE decisions + Market Summary caching via mocked Gemini HTTP endpoint
    await db.delete(aiAnalysisRecords);
    process.env.GEMINI_API_KEY = 'AIzaSyTestFakeKeyDoNotLeak123456789';

    let geminiCallCount = 0;
    let nextAiDecision: 'APPROVE' | 'REJECT' | 'WAIT' = 'REJECT';
    let nextSummaryMode = false;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCallCount++;
        const payload = nextSummaryMode
          ? {
              aiMarketBias: 'Bullish',
              timeframeAlignmentSummary: '4/4 timeframe (M5–H1) selaras bullish dengan EMA20 > EMA50.',
              summary: 'Struktur bullish konsisten pada M5 hingga H1 tanpa tekanan bearish mayor.',
              breakoutRiskNote: 'ADX > 25 mendukung kelanjutan breakout bersih di atas resistance.',
              entryZoneNote: 'Ideal entry pada pullback menuju area EMA 20; hindari mengejar candle extended.',
              mainRisks: ['Waspadai pelebaran spread menjelang rilis data USD high-impact.'],
            }
          : {
              aiMarketBias: 'Bullish',
              decision: nextAiDecision,
              aiConfidenceScore: nextAiDecision === 'APPROVE' ? 84 : nextAiDecision === 'WAIT' ? 52 : 34,
              aiSummary:
                nextAiDecision === 'APPROVE'
                  ? 'Konfirmasi M5-H1 searah bullish dengan ruang TP1 yang bersih.'
                  : nextAiDecision === 'WAIT'
                  ? 'Momentum mengarah naik namun harga masih agak jauh dari area entry ideal.'
                  : 'Risiko false breakout tinggi mendekati area resistance major.',
              supportingFactors: ['Trend H1/H4 searah bullish', 'Momentum MACD positif'],
              mainRisks: ['Pantau reaksi di level resistance terdekat'],
              invalidationConditions: 'Close M15/H1 di bawah EMA 50 membatalkan bias.',
              rejectionReason:
                nextAiDecision === 'APPROVE'
                  ? null
                  : nextAiDecision === 'WAIT'
                  ? 'Tunggu pullback ke EMA20 untuk R:R optimal.'
                  : 'Ditolak AI: false breakout risk tinggi.',
            };
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: JSON.stringify(payload) }],
                },
                finishReason: 'STOP',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      // (a) Run automated scan with AI decision = REJECT -> MUST block signal publication & record rejection
      nextSummaryMode = false;
      nextAiDecision = 'REJECT';
      const rejectedScan = await runAutomatedSignalScan({ symbols: ['XAU/USD'] });
      const signalsAfterReject = await db.select().from(tradingSignals);
      expect(signalsAfterReject.length).toBe(0);
      expect(rejectedScan.signalsGenerated).toBe(0);
      const valRecsAfterRej = await db
        .select()
        .from(aiAnalysisRecords)
        .where(eq(aiAnalysisRecords.scope, 'signal_validation'));
      expect(valRecsAfterRej.length).toBeGreaterThan(0);

      // (b) Clear deduplicated signal_validation records, test WAIT -> MUST block publication
      await db.delete(aiAnalysisRecords).where(eq(aiAnalysisRecords.scope, 'signal_validation'));
      nextAiDecision = 'WAIT';
      const waitScan = await runAutomatedSignalScan({ symbols: ['XAU/USD'] });
      const signalsAfterWait = await db.select().from(tradingSignals);
      expect(signalsAfterWait.length).toBe(0);
      expect(waitScan.signalsGenerated).toBe(0);

      // (b2) Formation pause: same passing setup + AI APPROVE, but formation
      // paused -> MUST NOT publish, and the pause must be the recorded reason.
      nextAiDecision = 'APPROVE';
      const pausedScan = await runAutomatedSignalScan({
        symbols: ['XAU/USD'],
        formationPaused: true,
      });
      const signalsAfterPause = await db.select().from(tradingSignals);
      expect(pausedScan.signalsGenerated).toBe(0);
      expect(signalsAfterPause.length).toBe(0);
      expect(pausedScan.rejectedReasons.some((r) => r.strategy === 'formation_pause')).toBe(true);

      // (c) Clear deduplicated signal_validation records, test APPROVE -> MUST publish 1 active signal with aiMeta
      await db.delete(aiAnalysisRecords).where(eq(aiAnalysisRecords.scope, 'signal_validation'));
      nextAiDecision = 'APPROVE';
      const approveScan = await runAutomatedSignalScan({ symbols: ['XAU/USD'] });
      const signalsAfterApprove = await db.select().from(tradingSignals);
      expect(approveScan.signalsGenerated).toBe(1);
      expect(signalsAfterApprove.length).toBe(1);
      const approvedInd = (signalsAfterApprove[0].indicatorsJson || {}) as {
        aiMeta?: { aiValidation?: string; aiMarketBias?: string; aiConfidenceScore?: number | null };
      };
      expect(approvedInd.aiMeta?.aiValidation).toBe('APPROVED');
      expect(approvedInd.aiMeta?.aiMarketBias).toBe('Bullish');
      expect(approvedInd.aiMeta?.aiConfidenceScore).toBe(84);

      // (c2) Formation pause must not disturb an already-active signal:
      // a paused scan generates nothing new and leaves the active row alone
      // (lifecycle evaluation is not gated by the pause).
      const pausedScanActive = await runAutomatedSignalScan({
        symbols: ['XAU/USD'],
        formationPaused: true,
      });
      expect(pausedScanActive.signalsGenerated).toBe(0);
      const signalsAfterPausedActive = await db.select().from(tradingSignals);
      expect(signalsAfterPausedActive.length).toBe(1);
      expect(signalsAfterPausedActive[0].status).toBe('active');

      // (d) Create VIP Platinum user session via real Telegram initData auth (membership active, NO broker needed)
      const [platRow] = await db.select().from(memberships).where(eq(memberships.tier, 'platinum')).limit(1);
      expect(platRow).toBeTruthy();
      const app = createExpressApp();
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const baseUrl = `http://127.0.0.1:${port}`;

      const initDataRaw = buildSignedInitData(
        { id: 999900011, first_name: 'AiTester', username: 'ai_tester_99' },
        process.env.TELEGRAM_BOT_TOKEN!
      );
      const loginHttp = await origFetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initData: initDataRaw }),
      });
      expect(loginHttp.status).toBe(200);
      const loginJson = (await loginHttp.json()) as { token: string; user: { id: number } };
      const sessionTok = loginJson.token;
      const [aiTestUser] = await db
        .update(users)
        .set({
          ibStatus: 'unverified',
          membershipId: platRow.id,
          vipOverrideManual: true,
          membershipActivatedAt: new Date(),
          membershipExpiresAt: new Date(Date.now() + 30 * 86400 * 1000),
        })
        .where(eq(users.id, loginJson.user.id))
        .returning();

      try {
        // Non-refresh GET /api/signals/ai-summary BEFORE refresh must NOT call Gemini
        nextSummaryMode = true;
        const callsBeforeGet = geminiCallCount;
        const sumGetBefore = await origFetch(`${baseUrl}/api/signals/ai-summary?instrument=XAU/USD&lang=id`, {
          headers: { Authorization: `Bearer ${sessionTok}` },
        });
        expect(sumGetBefore.status).toBe(200);
        const sumBeforeJson = (await sumGetBefore.json()) as { aiAvailable: boolean; aiStatus: string };
        expect(sumBeforeJson.aiAvailable).toBe(false);
        expect(geminiCallCount).toBe(callsBeforeGet);

        // Manual refresh #1 -> calls Gemini once & caches
        const refreshRes1 = await origFetch(`${baseUrl}/api/signals/ai-summary/refresh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionTok}`,
          },
          body: JSON.stringify({ instrument: 'XAU/USD', language: 'id' }),
        });
        expect(refreshRes1.status).toBe(200);
        const refreshJson1 = (await refreshRes1.json()) as {
          aiAvailable: boolean;
          aiMarketBias: string;
          cached: boolean;
        };
        expect(refreshJson1.aiAvailable).toBe(true);
        expect(refreshJson1.aiMarketBias).toBe('Bullish');
        expect(geminiCallCount).toBe(callsBeforeGet + 1);

        // Subsequent GET /api/signals/ai-summary returns cached entry WITHOUT calling Gemini
        const sumGetAfter = await origFetch(`${baseUrl}/api/signals/ai-summary?instrument=XAU/USD&lang=id`, {
          headers: { Authorization: `Bearer ${sessionTok}` },
        });
        const sumAfterJson = (await sumGetAfter.json()) as { cached: boolean; aiAvailable: boolean };
        expect(sumAfterJson.cached).toBe(true);
        expect(sumAfterJson.aiAvailable).toBe(true);
        expect(geminiCallCount).toBe(callsBeforeGet + 1);

        // Exhaust tier daily quota and confirm manual refresh returns 429
        const tierQuota = Math.max(1, platRow.aiDailyQuota || 5);
        await db.insert(aiUsageLogs).values(
          Array.from({ length: tierQuota }, () => ({
            userId: aiTestUser.id,
            scope: 'signal_market_summary',
            provider: 'gemini',
            model: 'gemini-4-hydrogen',
            status: 'success',
          }))
        );
        const quotaExceededRes = await origFetch(`${baseUrl}/api/signals/ai-summary/refresh`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionTok}`,
          },
          body: JSON.stringify({ instrument: 'BTC/USD', language: 'id' }),
        });
        expect(quotaExceededRes.status).toBe(429);

        // Seed settled signals (1 AI Approved WIN, 1 Unvalidated LOSS, 1 BE) and verify Evaluation endpoint
        const closedNow = new Date();
        await db.insert(tradingSignals).values([
          {
            instrument: 'XAU/USD',
            direction: 'BUY',
            timeframe: 'M15',
            entryRange: '2640.00 - 2640.00',
            entryMin: '2640.00',
            entryMax: '2640.00',
            stopLoss: '2630.00',
            stopLossNum: '2630.00',
            tp1: '2650.00',
            tp1Num: '2650.00',
            riskReward: '1:1.5',
            strategyCode: 'trend_following',
            confluenceScore: 82,
            approvalStatus: 'approved',
            status: 'tp1_reached',
            realizedR: '1.0000',
            indicatorsJson: {
              aiMeta: {
                aiValidation: 'APPROVED',
                aiMarketBias: 'Bullish',
                aiConfidenceScore: 86,
              },
            },
            analysis: 'AI Approved WIN',
            publishedAt: new Date(closedNow.getTime() - 7200_000),
            closedAt: closedNow,
          },
          {
            instrument: 'XAU/USD',
            direction: 'SELL',
            timeframe: 'M15',
            entryRange: '2650.00 - 2650.00',
            entryMin: '2650.00',
            entryMax: '2650.00',
            stopLoss: '2660.00',
            stopLossNum: '2660.00',
            tp1: '2640.00',
            tp1Num: '2640.00',
            riskReward: '1:1.5',
            strategyCode: 'breakout',
            confluenceScore: 68,
            approvalStatus: 'approved',
            status: 'sl_reached',
            realizedR: '-1.0000',
            analysis: 'Legacy/Unvalidated LOSS',
            publishedAt: new Date(closedNow.getTime() - 7200_000),
            closedAt: closedNow,
          },
          {
            instrument: 'XAU/USD',
            direction: 'BUY',
            timeframe: 'M15',
            entryRange: '2645.00 - 2645.00',
            entryMin: '2645.00',
            entryMax: '2645.00',
            stopLoss: '2635.00',
            stopLossNum: '2635.00',
            tp1: '2655.00',
            tp1Num: '2655.00',
            riskReward: '1:1.5',
            strategyCode: 'pullback',
            confluenceScore: 76,
            approvalStatus: 'approved',
            status: 'break_even',
            realizedR: '0.0000',
            indicatorsJson: { aiMeta: { aiValidation: 'APPROVED', aiMarketBias: 'Bullish', aiConfidenceScore: 75 } },
            analysis: 'AI Approved BE (excluded from WR denominator)',
            publishedAt: new Date(closedNow.getTime() - 7200_000),
            closedAt: closedNow,
          },
        ]);

        const evalData = await getAiSignalValidationEvaluation();
        expect(evalData.withAiValidation.wins).toBe(1);
        expect(evalData.withAiValidation.losses).toBe(0);
        expect(evalData.withAiValidation.breakEvens).toBe(1);
        expect(evalData.withAiValidation.winRatePct).toBe(100);
        expect(evalData.withoutAiValidation.wins).toBe(0);
        expect(evalData.withoutAiValidation.losses).toBe(1);
        expect(evalData.withoutAiValidation.winRatePct).toBe(0);
        expect(evalData.approvedCount).toBeGreaterThanOrEqual(1);

        const perfHttp = await origFetch(`${baseUrl}/api/signals/performance`, {
          headers: { Authorization: `Bearer ${sessionTok}` },
        });
        expect(perfHttp.status).toBe(200);
        const perfJson = (await perfHttp.json()) as {
          aiEvaluation?: { withAiValidation: { wins: number }; withoutAiValidation: { losses: number } };
          summary: {
            wins: number;
            losses: number;
            breakEvenCount: number;
            dailyRealizedPips: number;
            totalRealizedPips: number;
          };
        };
        expect(perfJson.summary.wins).toBe(1);
        expect(perfJson.summary.losses).toBe(1);
        expect(perfJson.summary.breakEvenCount).toBe(1);
        // Member payload is pips-only: no win-rate fields anywhere.
        expect(JSON.stringify(perfJson)).not.toMatch(/win_?rate/i);
        expect(typeof perfJson.summary.dailyRealizedPips).toBe('number');
        expect(typeof perfJson.summary.totalRealizedPips).toBe('number');
        expect(perfJson.aiEvaluation?.withAiValidation.wins).toBe(1);
        expect(perfJson.aiEvaluation?.withoutAiValidation.losses).toBe(1);

        const evalHttp = await origFetch(`${baseUrl}/api/signals/ai-evaluation`, {
          headers: { Authorization: `Bearer ${sessionTok}` },
        });
        expect(evalHttp.status).toBe(200);

        const sigHttp = await origFetch(`${baseUrl}/api/signals`, {
          headers: { Authorization: `Bearer ${sessionTok}` },
        });
        expect(sigHttp.status).toBe(200);
        const sigHttpJson = (await sigHttp.json()) as {
          signals: Array<{
            aiMeta?: {
              aiValidation?: string;
              aiConfidenceFactors?: Array<{ factor: string; impact: string; detail: string }>;
            } | null;
          }>;
          aiRejectedSetups?: Array<{ aiValidation: string; rejectionReason: string }>;
        };
        expect(sigHttpJson.signals.some((s) => s.aiMeta?.aiValidation === 'APPROVED')).toBe(true);
        const approvedSig = sigHttpJson.signals.find((s) => s.aiMeta?.aiValidation === 'APPROVED');
        expect((approvedSig?.aiMeta?.aiConfidenceFactors?.length ?? 0)).toBeGreaterThan(0);

        // Verify AI Market Summary includes explainable confidence score & factors, and strictly M5..H1
        const cachedSumHttp = await origFetch(`${baseUrl}/api/signals/ai-summary?instrument=XAU/USD&lang=id`, {
          headers: { Authorization: `Bearer ${sessionTok}` },
        });
        const cachedSumData = (await cachedSumHttp.json()) as {
          aiConfidenceScore: number | null;
          aiConfidenceFactors: Array<{ factor: string; impact: string; detail: string }>;
          timeframes: Array<{ timeframe: string }>;
        };
        expect(cachedSumData.timeframes.map((t) => t.timeframe)).toEqual(['M5', 'M15']);
        expect(cachedSumData.aiConfidenceScore).not.toBeNull();
        expect(cachedSumData.aiConfidenceFactors.length).toBeGreaterThan(0);

        // Verify anti-chasing filter rejects extended overbought setup (RSI > 72 / %B > 0.95)
        const stretchedBars: OhlcvBar[] = Array.from({ length: 140 }, (_, idx) => {
          const jump = idx > 128 ? (idx - 128) * 11 : 0;
          const base = 2600 + idx * 0.8 + jump;
          return {
            time: nowSec - (140 - idx) * 3600,
            open: base - 0.5,
            high: base + 2.0,
            low: base - 1.0,
            close: base + 1.5,
            volume: 1000 + idx * 10,
            isClosed: true,
          };
        });
        const stretchedSnap = computeIndicatorSnapshot(stretchedBars)!;
        const stretchedCheck = analyzeMultiIndicatorSetup({
          symbol: 'XAU/USD',
          timeframe: 'M15',
          bars: stretchedBars,
          snap: stretchedSnap,
          htfTrend: 'bullish',
          decimals: 2,
          isStale: false,
        });
        expect(stretchedCheck.decision).toBe('WAIT');

        // Verify multi_indicator zero-lookahead IS/OOS backtest + spread/slippage works cleanly
        const longBacktestBars = makeBullTrendBars(900, 260, 2500, 0.7);
        const btRes = simulateStrategyBacktest({
          bars: longBacktestBars,
          higherTfBars: h1Bars,
          strategyCode: 'multi_indicator',
          decimals: 2,
          pipSize: 0.1,
          contractSize: 100,
          initialCapital: 10000,
          riskPerTradePct: 1,
          spreadPips: 0.35,
          commissionPerLot: 7,
          slippagePips: 0.1,
          inSampleRatioPct: 70,
          strategyParams: { symbol: 'XAU/USD', timeframe: 'M15' },
        });
        expect(btRes.metrics.totalTrades).toBeGreaterThanOrEqual(0);
        expect(btRes.metrics.inSample).toBeTruthy();
        expect(btRes.metrics.outOfSample).toBeTruthy();
        expect(btRes.metrics.disclaimer).toContain('spread/commission/slippage');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      globalThis.fetch = origFetch;
      if (prevGemKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemKey;
    }
  }, 30_000);

  it('supports Bronze-Diamond lot thresholds and Kejar Lot activation via IB volume, rejects paid QRIS orders, and keeps pricing helpers as pure functions', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');

    // Reset all tiers to proposed defaults cleanly (earlier tests mutated Gold QRIS price)
    for (const [slug, def] of Object.entries(PROPOSED_VIP_TIER_DEFAULTS)) {
      await db
        .update(memberships)
        .set({
          minVolumeLots: def.minVolumeLots.toFixed(2),
          monthlyPriceIdr: def.monthlyPriceIdr,
          yearlyPriceIdr: def.yearlyPriceIdr,
          qrisPriceIdr: def.monthlyPriceIdr,
          monthlyDurationDays: def.monthlyDurationDays,
          yearlyDurationDays: def.yearlyDurationDays,
          durationDays: def.monthlyDurationDays,
          availableBillingPeriodsJson: ['monthly', 'yearly'],
          qrisEnabled: true,
          isActive: true,
        })
        .where(eq(memberships.tier, slug));
    }

    // 1. Annual savings calculation audit (Diamond monthly Rp1.999.000, yearly Rp19.990.000 -> saves Rp3.998.000)
    const diamondSavings = computeAnnualSavings(1_999_000, 19_990_000);
    expect(diamondSavings.twelveMonthTotalIdr).toBe(23_988_000);
    expect(diamondSavings.savingsIdr).toBe(3_998_000);
    expect(diamondSavings.equivalentFreeMonths).toBe(2);

    const directQuote = calculateProratedUpgradeQuote({
      now: new Date(),
      targetTierRank: 3,
      targetPeriod: 'monthly',
      targetUnitPriceIdr: 499_000,
      targetDurationDays: 30,
      currentMembership: null,
    });
    expect(directQuote.finalAmountIdr).toBe(499_000);
    expect(directQuote.durationDays).toBe(30);

    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const { token: adminToken } = await createTestSuperAdminToken();

      const registerTrader = async (tgId: number, firstName: string, username: string) => {
        const res = await fetch(`${baseUrl}/api/auth/telegram`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            initData: buildSignedInitData(
              { id: tgId, first_name: firstName, username },
              process.env.TELEGRAM_BOT_TOKEN!
            ),
          }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as { token: string; user: { id: number } };
      };

      const buyerMonthly = await registerTrader(710001, 'MonthlyBuyer', 'monthly_buyer');
      const buyerYearly = await registerTrader(710002, 'YearlyBuyer', 'yearly_buyer');
      const kejarTrader = await registerTrader(710003, 'KejarLotTrader', 'kejar_lot_trader');

      // 2. Verify proposed prices & min lots returned from server (Silver 10, Gold 50, Platinum 200, Diamond 500)
      const upgOptsRes = await fetch(`${baseUrl}/api/vip/upgrade-options`, {
        headers: { Authorization: `Bearer ${buyerMonthly.token}` },
      });
      expect(upgOptsRes.status).toBe(200);
      const upgOpts = (await upgOptsRes.json()) as {
        autoRenewalSupported: boolean;
        tiers: Array<{
          id: number;
          tier: string;
          minVolumeLots: string;
          monthlyPriceIdr: number;
          yearlyPriceIdr: number;
          monthlyDurationDays: number;
          yearlyDurationDays: number;
          annualSavingsIdr: number;
        }>;
      };
      expect(upgOpts.autoRenewalSupported).toBe(false);
      const byTier = Object.fromEntries(upgOpts.tiers.map((t) => [t.tier, t]));
      expect(byTier.bronze.monthlyPriceIdr).toBe(99_000);
      expect(byTier.bronze.yearlyPriceIdr).toBe(990_000);
      expect(Number(byTier.silver.minVolumeLots)).toBe(10);
      expect(byTier.silver.monthlyPriceIdr).toBe(199_000);
      expect(byTier.silver.yearlyPriceIdr).toBe(1_990_000);
      expect(Number(byTier.gold.minVolumeLots)).toBe(50);
      expect(byTier.gold.monthlyPriceIdr).toBe(499_000);
      expect(byTier.gold.yearlyPriceIdr).toBe(4_990_000);
      expect(Number(byTier.platinum.minVolumeLots)).toBe(200);
      expect(byTier.platinum.monthlyPriceIdr).toBe(999_000);
      expect(byTier.platinum.yearlyPriceIdr).toBe(9_990_000);
      expect(Number(byTier.diamond.minVolumeLots)).toBe(500);
      expect(byTier.diamond.monthlyPriceIdr).toBe(1_999_000);
      expect(byTier.diamond.yearlyPriceIdr).toBe(19_990_000);
      expect(byTier.diamond.annualSavingsIdr).toBe(3_998_000);
      expect(byTier.diamond.monthlyDurationDays).toBe(30);
      expect(byTier.diamond.yearlyDurationDays).toBe(365);

      // 3. Paid QRIS order creation is removed for all buyers and periods: 410
      for (const buyer of [buyerMonthly, buyerYearly]) {
        const goneRes = await fetch(`${baseUrl}/api/vip/qris-orders`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${buyer.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ targetTier: 'silver', billingPeriod: 'monthly' }),
        });
        expect(goneRes.status).toBe(410);
      }
      const goneWebhook = await fetch(`${baseUrl}/api/vip/qris-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderCode: 'GONE', amountIdr: 1, status: 'PAID', paymentReference: 'X' }),
      });
      expect(goneWebhook.status).toBe(410);

      // 8. Kejar Lot activation (IB-verified trader reaching 50 lots unlocks Gold free without QRIS purchase)
      const { account: kejarAcct } = await verifyUserTradingAccountForTest(
        kejarTrader.user.id,
        'exness',
        '77889950'
      );
      const [commGold] = await db
        .insert(brokerCommissions)
        .values({
          brokerId: kejarAcct.brokerId,
          tradingAccountId: kejarAcct.id,
          accountNumber: kejarAcct.accountNumber,
          externalTxId: 'KEJAR-LOT-52',
          volumeLots: '52.000000',
          commissionUsd: '650.000000',
          status: 'confirmed',
          periodDate: '2026-11-30',
          sourceType: 'api',
        })
        .returning();
      await processVerifiedBrokerCommission(commGold.id);
      await syncUserVipTier(db, kejarTrader.user.id);
      const kejarVip = await fetch(`${baseUrl}/api/vip`, {
        headers: { Authorization: `Bearer ${kejarTrader.token}` },
      }).then(
        (r) =>
          r.json() as Promise<{
            currentTier: { tier: string };
            billingPeriod: string;
            renewalStatus: string;
            kejarLot: {
              verifiedLots: number;
              requiredLots: number;
              remainingLots: number;
              targetTier: string;
              rebateEligibleViaPaidVip: boolean;
            };
          }>
      );
      expect(kejarVip.currentTier.tier).toBe('gold');
      expect(kejarVip.billingPeriod).toBe('volume_lots');
      expect(kejarVip.renewalStatus).toBe('auto_volume');
      expect(kejarVip.kejarLot.verifiedLots).toBe(52);
      expect(kejarVip.kejarLot.targetTier).toBe('platinum');
      expect(kejarVip.kejarLot.requiredLots).toBe(200);
      expect(kejarVip.kejarLot.remainingLots).toBe(148);
      expect(kejarVip.kejarLot.rebateEligibleViaPaidVip).toBe(false);

      // 9. UI checks: no QRIS purchase UI remains; VIP is earned via IB lot volume
      const vipClubSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/miniapp/VipClubView.tsx'), 'utf8');
      const vipCardSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/miniapp/VipMembershipCard.tsx'), 'utf8');
      expect(vipClubSrc).toContain('Volume Lot');
      expect(vipClubSrc).toContain('Daftar IB');
      expect(vipClubSrc).not.toContain('Bayar QRIS');
      expect(vipClubSrc).not.toContain('data-billing-period');
      expect(vipClubSrc).not.toContain('countdownText');
      expect(vipClubSrc.toLowerCase()).not.toContain('lifetime vip');
      expect(vipClubSrc.toLowerCase()).not.toContain('lifetime membership');
      expect(vipClubSrc.toLowerCase()).not.toContain('seumur hidup');
      expect(vipClubSrc.toLowerCase()).not.toContain('unlimited');
      expect(vipCardSrc).toContain('Via Volume Lot IB');
      expect(vipCardSrc).toContain('Manual Renewal');
      expect(vipCardSrc.toLowerCase()).not.toContain('lifetime vip');
      expect(vipCardSrc.toLowerCase()).not.toContain('lifetime membership');
      expect(vipCardSrc.toLowerCase()).not.toContain('seumur hidup');
      expect(vipCardSrc.toLowerCase()).not.toContain('unlimited');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 35_000);

  it('realizes 50% at TP1, closes remainder at BE/TP2 with blended R/pips, and applies generation policy', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    await db.delete(tradingSignals);
    await db.delete(marketCandles);
    await db.update(marketInstruments).set({ lastPrice: null, lastFetchedAt: null });

    const tStart = Math.floor(Date.now() / 1000) - 2 * 3600;
    const policyIndicators = {
      exitPolicy: SIGNAL_EXIT_POLICY,
      partialTp1Fraction: 0.5,
      partialTp1RealizedR: null,
      finalTarget: 'TP2',
      beActive: false,
      tp1Hit: false,
      tp2Hit: false,
      tp3Hit: false,
    };
    const [partialBe] = await db
      .insert(tradingSignals)
      .values([
        {
          signalKey: 'XAU/USD:M15:BUY:partial_be_test',
          instrument: 'XAU/USD',
          direction: 'BUY',
          timeframe: 'M15',
          entryRange: '2650.00 - 2650.00',
          entryMin: '2650.000000',
          entryMax: '2650.000000',
          stopLoss: '2640.00',
          stopLossNum: '2640.000000',
          tp1: '2660.00',
          tp1Num: '2660.000000',
          tp2: '2665.00',
          tp2Num: '2665.000000',
          tp3: '2670.00',
          tp3Num: '2670.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 80,
          status: 'active',
          approvalStatus: 'approved',
          indicatorsJson: policyIndicators,
          publishedAt: new Date(tStart * 1000),
          expiresAt: new Date((tStart + 4 * 3600) * 1000),
          analysis: 'Partial TP1 then BE test',
        }
      ])
      .returning();

    await persistMarketCandles(
      'XAU/USD',
      'M15',
      [{ time: tStart + 900, open: 2655, high: 2661, low: 2651, close: 2658, volume: 500, isClosed: true }],
      'test_ohlcv'
    );
    await evaluateSignalLifecycleTick();
    const [tp1Open] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, partialBe.id));
    expect(tp1Open.status).toBe('tp1_reached');
    expect(tp1Open.closedAt).toBeNull();
    expect(Number(tp1Open.realizedR)).toBeCloseTo(0.5, 4);
    const tp1Metrics = computeSignalLiveMetrics(tp1Open, null);
    expect(tp1Metrics.displayStatus).toBe('TP1 PARSIAL');
    expect(tp1Metrics.realizedPips).toBe(50);
    expect(tp1Metrics.partialTp1Pips).toBe(50);
    expect(tp1Metrics.beActive).toBe(true);
    expect(tp1Metrics.effectiveStopLoss).toBe(2650);

    await persistMarketCandles(
      'XAU/USD',
      'M15',
      [{ time: tStart + 1800, open: 2658, high: 2659, low: 2649, close: 2649.5, volume: 500, isClosed: true }],
      'test_ohlcv'
    );
    await persistMarketCandles(
      'XAU/USD',
      'M15',
      [{ time: tStart + 3600, open: 2605, high: 2621, low: 2601, close: 2618, volume: 500, isClosed: true }],
      'test_ohlcv'
    );
    await evaluateSignalLifecycleTick();

    const [partialTp2] = await db
      .insert(tradingSignals)
      .values([
        {
          signalKey: 'XAU/USD:M15:BUY:partial_tp2_test',
          instrument: 'XAU/USD',
          direction: 'BUY',
          timeframe: 'M15',
          entryRange: '2600.00 - 2600.00',
          entryMin: '2600.000000',
          entryMax: '2600.000000',
          stopLoss: '2590.00',
          stopLossNum: '2590.000000',
          tp1: '2610.00',
          tp1Num: '2610.000000',
          tp2: '2615.00',
          tp2Num: '2615.000000',
          tp3: '2620.00',
          tp3Num: '2620.000000',
          riskReward: '1:2.00',
          strategyCode: 'multi_indicator',
          confluenceScore: 80,
          status: 'active',
          approvalStatus: 'approved',
          indicatorsJson: policyIndicators,
          publishedAt: new Date(tStart * 1000),
          expiresAt: new Date((tStart + 4 * 3600) * 1000),
          analysis: 'Partial TP1 then TP2 test',
        },
      ])
      .returning();

    await evaluateSignalLifecycleTick();

    const [beClosed] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, partialBe.id));
    expect(beClosed.status).toBe('closed');
    expect(Number(beClosed.realizedR)).toBeCloseTo(0.5, 4);
    expect(Number(beClosed.realizedPips)).toBe(50);
    expect(Number(beClosed.exitPrice)).toBe(2655);
    expect(computeSignalLiveMetrics(beClosed, null).displayStatus).toBe('TP1 PARSIAL');
    expect(computeSignalLiveMetrics(beClosed, null).realizedPips).toBe(50);

    const [tp2Closed] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, partialTp2.id));
    expect(tp2Closed.status).toBe('tp2_reached');
    expect(tp2Closed.closedAt).not.toBeNull();
    expect(Number(tp2Closed.realizedR)).toBeCloseTo(1.25, 4);
    expect(Number(tp2Closed.realizedPips)).toBe(125);
    expect(Number(tp2Closed.exitPrice)).toBe(2612.5);
    expect(computeSignalLiveMetrics(tp2Closed, null).displayStatus).toBe('TP2 HIT');
    expect(computeSignalLiveMetrics(tp2Closed, null).realizedPips).toBe(125);

    await db.insert(tradingSignals).values([
      {
        signalKey: 'XAU/USD:M15:BUY:partial_stats_sl',
        instrument: 'XAU/USD',
        direction: 'BUY',
        timeframe: 'M15',
        entryRange: '2500.00 - 2500.00',
        entryMin: '2500.000000',
        entryMax: '2500.000000',
        stopLoss: '2490.00',
        stopLossNum: '2490.000000',
        tp1: '2510.00',
        tp1Num: '2510.000000',
        tp2: '2515.00',
        tp2Num: '2515.000000',
        tp3: '2520.00',
        tp3Num: '2520.000000',
        riskReward: '1:2.00',
        strategyCode: 'multi_indicator',
        confluenceScore: 80,
        realizedR: '-1.0000',
        realizedPips: '-100.00',
        status: 'sl_reached',
        approvalStatus: 'approved',
        publishedAt: new Date(tStart * 1000),
        closedAt: new Date(),
        analysis: 'Partial stats SL',
      },
      {
        signalKey: 'XAU/USD:M15:BUY:partial_stats_be',
        instrument: 'XAU/USD',
        direction: 'BUY',
        timeframe: 'M15',
        entryRange: '2400.00 - 2400.00',
        entryMin: '2400.000000',
        entryMax: '2400.000000',
        stopLoss: '2390.00',
        stopLossNum: '2390.000000',
        tp1: '2410.00',
        tp1Num: '2410.000000',
        tp2: '2415.00',
        tp2Num: '2415.000000',
        tp3: '2420.00',
        tp3Num: '2420.000000',
        riskReward: '1:2.00',
        strategyCode: 'multi_indicator',
        confluenceScore: 80,
        realizedR: '0.0000',
        realizedPips: '0.00',
        status: 'break_even',
        approvalStatus: 'approved',
        publishedAt: new Date(tStart * 1000),
        closedAt: new Date(),
        analysis: 'Partial stats BE',
      },
    ]);
    const stats = await getSignalPerformanceMetrics();
    expect(stats.winsCount).toBe(2);
    expect(stats.lossesCount).toBe(1);
    expect(stats.breakEvenCount).toBe(1);
    expect(stats.winRatePct).toBeCloseTo(66.7, 1);
    expect(stats.profitFactor).toBeCloseTo(1.75, 2);
    expect(stats.netHypotheticalR).toBe(0.75);

    expect(SIGNAL_GENERATION_DISABLED_TIMEFRAMES.has('M30')).toBe(true);
    expect(SIGNAL_GENERATION_DISABLED_STRATEGIES.has('mtf_confirmation')).toBe(true);
    expect(isSignalGenerationLondonPause(new Date(Date.UTC(2026, 11, 16, 7, 0)))).toBe(true); // 14:00 WIB
    expect(isSignalGenerationLondonPause(new Date(Date.UTC(2026, 11, 16, 13, 0)))).toBe(false); // 20:00 WIB
    expect([...SIGNAL_ALLOWED_PAIRS]).toEqual(['XAU/USD']);
    expect(isSignalPairAllowed('BTC/USD')).toBe(false);
    expect(isSignalPairAllowed('ETH/USD')).toBe(false);
    expect(SIGNAL_FORMATION_PAUSED).toBe(false); // re-enabled 22 Dec 2026 at user order, M5/M15 only

    // mtf_pullback XAU live-test logic (research parameters, see signalPolicy)
    const mtfNow = new Date(Date.UTC(2026, 11, 16, 10, 0)); // Wed 10:00 UTC, active window
    const h1Up = Array.from({ length: 60 }, (_, i) => {
      const close = 2000 + i * 2;
      return { time: 1700000000 + i * 3600, open: close - 1, high: close + 1, low: close - 2, close, volume: 1, isClosed: true };
    });
    const m5Flat = Array.from({ length: 80 }, (_, i) => ({
      time: 1700000000 + i * 300, open: 2100, high: 2102, low: 2098, close: 2100, volume: 1, isClosed: true,
    }));
    m5Flat[79] = { ...m5Flat[79], open: 2100, high: 2103, low: 2098, close: 2102.5 };
    const mtfBuy = evaluateMtfPullbackXau({ m5Bars: m5Flat, m15Bars: h1Up, now: mtfNow, decimals: 3 });
    expect(mtfBuy.decision).toBe('BUY');
    expect(mtfBuy.candidate?.strategyCode).toBe('mtf_pullback');
    expect(mtfBuy.candidate!.entryMin).toBeCloseTo(2102.5, 3);
    const mtfRisk = mtfBuy.candidate!.entryMin - mtfBuy.candidate!.stopLoss;
    expect(mtfRisk).toBeGreaterThanOrEqual(1.5);
    expect(mtfRisk).toBeLessThanOrEqual(12);
    expect(mtfBuy.candidate!.tp1 - mtfBuy.candidate!.entryMin).toBeCloseTo(mtfRisk, 2);
    expect(mtfBuy.candidate!.tp2 - mtfBuy.candidate!.entryMin).toBeCloseTo(1.5 * mtfRisk, 2);
    // Outside active hours -> no trade
    const mtfNight = evaluateMtfPullbackXau({
      m5Bars: m5Flat, m15Bars: h1Up, now: new Date(Date.UTC(2026, 11, 16, 22, 0)), decimals: 3,
    });
    expect(mtfNight.decision).toBe('NO_TRADE');
    // Weekend freeze -> no trade
    const mtfWeekend = evaluateMtfPullbackXau({
      m5Bars: m5Flat, m15Bars: h1Up, now: new Date(Date.UTC(2026, 11, 19, 10, 0)), decimals: 3,
    });
    expect(mtfWeekend.decision).toBe('NO_TRADE');
    // SL below research minimum -> skipped
    const m5Tiny = m5Flat.map((b) => ({ ...b, high: b.close + 0.1, low: b.close - 0.1 }));
    m5Tiny[79] = { ...m5Tiny[79], high: 2102.6, low: 2102.4, close: 2102.5 };
    m5Tiny[78] = { ...m5Tiny[78], high: 2100.1, low: 2099.9, close: 2100 };
    const mtfTiny = evaluateMtfPullbackXau({ m5Bars: m5Tiny, m15Bars: h1Up, now: mtfNow, decimals: 3 });
    expect(mtfTiny.decision).toBe('NO_TRADE');

    // breakout_momentum live-test logic (23 Dec 2026, exact research params)
    expect(SIGNAL_FORMATION_LOGIC).toBe('breakout_momentum_xau');
    expect(BREAKOUT_MOMENTUM_XAU.maxDurationMinutes).toBe(90);
    const m15Flat = Array.from({ length: 120 }, (_, i) => ({
      time: 1700000000 + i * 900, open: 2100, high: 2103, low: 2097, close: 2100, volume: 1, isClosed: true,
    }));
    const m5Break = Array.from({ length: 80 }, (_, i) => ({
      time: 1700000000 + i * 300, open: 2100, high: 2102, low: 2098, close: 2100, volume: 1, isClosed: true,
    }));
    m5Break[79] = { ...m5Break[79], open: 2100, high: 2105, low: 2099.5, close: 2104 };
    const brkBuy = evaluateBreakoutMomentumXau({ m5Bars: m5Break, m15Bars: m15Flat, now: mtfNow, decimals: 3 });
    expect(brkBuy.decision).toBe('BUY');
    expect(brkBuy.candidate?.strategyCode).toBe('breakout_momentum');
    const brkRisk = brkBuy.candidate!.entryMin - brkBuy.candidate!.stopLoss;
    expect(brkRisk).toBeGreaterThanOrEqual(1.2);
    expect(brkRisk).toBeLessThanOrEqual(9);
    expect(brkBuy.candidate!.tp1 - brkBuy.candidate!.entryMin).toBeCloseTo(brkRisk, 2); // TP = 1R
    expect(brkBuy.candidate!.tp2).toBe(brkBuy.candidate!.tp1);
    expect(brkBuy.candidate!.tp3).toBe(brkBuy.candidate!.tp1);
    expect(brkBuy.candidate!.riskReward).toBe(1);
    // Body too small -> no trade even though close breaks the 6-bar high
    const m5WeakBody = m5Break.map((b) => ({ ...b }));
    m5WeakBody[79] = { ...m5WeakBody[79], open: 2102.4, high: 2103, low: 2098, close: 2102.5 };
    expect(
      evaluateBreakoutMomentumXau({ m5Bars: m5WeakBody, m15Bars: m15Flat, now: mtfNow, decimals: 3 }).decision
    ).toBe('NO_TRADE');
    // Volatility filter: M15 ATR below its 96-bar median -> no trade
    const m15Calming = Array.from({ length: 120 }, (_, i) => {
      const half = i < 96 ? 5 : 0.5;
      return { time: 1700000000 + i * 900, open: 2100, high: 2100 + half, low: 2100 - half, close: 2100, volume: 1, isClosed: true };
    });
    const brkCalm = evaluateBreakoutMomentumXau({ m5Bars: m5Break, m15Bars: m15Calming, now: mtfNow, decimals: 3 });
    expect(brkCalm.decision).toBe('NO_TRADE');
    expect(brkCalm.reasons.join(' ')).toContain('volatilitas M15');
    // Outside active hours / weekend freeze -> no trade
    expect(
      evaluateBreakoutMomentumXau({ m5Bars: m5Break, m15Bars: m15Flat, now: new Date(Date.UTC(2026, 11, 16, 22, 0)), decimals: 3 }).decision
    ).toBe('NO_TRADE');
    expect(
      evaluateBreakoutMomentumXau({ m5Bars: m5Break, m15Bars: m15Flat, now: new Date(Date.UTC(2026, 11, 19, 10, 0)), decimals: 3 }).decision
    ).toBe('NO_TRADE');
    // Not enough closed M15 bars for the 96-bar median -> no trade
    expect(
      evaluateBreakoutMomentumXau({ m5Bars: m5Break, m15Bars: m15Flat.slice(0, 60), now: mtfNow, decimals: 3 }).decision
    ).toBe('NO_TRADE');

    // Breakout lifecycle: TP 1R closes fully (no partial/BE), 90m window
    const brkNow = new Date(Date.UTC(2026, 11, 23, 8, 0));
    const [brkSignal] = await db
      .insert(tradingSignals)
      .values([
        {
          signalKey: 'XAU/USD:M5:BUY:breakout_momentum_test',
          instrument: 'XAU/USD',
          direction: 'BUY',
          timeframe: 'M5',
          entryRange: '2700.00 - 2700.00',
          entryMin: '2700.000000',
          entryMax: '2700.000000',
          stopLoss: '2696.00',
          stopLossNum: '2696.000000',
          tp1: '2704.00',
          tp1Num: '2704.000000',
          tp2: '2704.00',
          tp2Num: '2704.000000',
          tp3: '2704.00',
          tp3Num: '2704.000000',
          riskReward: '1:1.00',
          strategyCode: 'breakout_momentum',
          confluenceScore: 0,
          status: 'active',
          approvalStatus: 'approved',
          indicatorsJson: {
            exitPolicy: SIGNAL_EXIT_POLICY_BREAKOUT,
            partialTp1Fraction: 0,
            partialTp1RealizedR: null,
            finalTarget: 'TP',
            beActive: false,
            tp1Hit: false,
            tp2Hit: false,
            tp3Hit: false,
          },
          publishedAt: new Date(brkNow.getTime() - 10 * 60_000),
          expiresAt: new Date(brkNow.getTime() + 80 * 60_000),
          analysis: 'Breakout 1R full-close test',
        },
      ])
      .returning();
    await evaluateSignalLifecycleTick({
      liveQuotes: new Map([
        [
          'XAU/USD',
          {
            symbol: 'XAU/USD',
            price: 2704.5,
            source: 'test',
            fetchedAt: brkNow.toISOString(),
            status: 'live' as const,
          },
        ],
      ]),
      now: brkNow,
    });
    const [brkClosed] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, brkSignal.id));
    expect(brkClosed.status).toBe('tp1_reached');
    expect(brkClosed.closedAt).not.toBeNull();
    expect(Number(brkClosed.realizedR)).toBeCloseTo(1, 4);
    expect(Number(brkClosed.realizedPips)).toBe(40);
    const brkMetrics = computeSignalLiveMetrics(brkClosed, null);
    expect(brkMetrics.displayStatus).toBe('TP HIT');
    expect(brkMetrics.beActive).toBe(false);
    expect(brkMetrics.maxDurationMinutes).toBe(90);
    expect(brkMetrics.partialTp1Pips).toBeNull();

    const m30Scan = await runAutomatedSignalScan({
      timeframes: ['M30'],
      symbols: ['BTC/USD'],
      now: new Date(Date.UTC(2026, 11, 16, 8, 0)),
    });
    expect(m30Scan.signalsGenerated).toBe(0);
    expect(m30Scan.rejectedReasons.some((r) => r.strategy === 'timeframe_policy')).toBe(true);

    const jobsSrc = fs.readFileSync(path.join(process.cwd(), 'src/server/services/jobs.ts'), 'utf8');
    expect(jobsSrc).toContain('symbols: [...SIGNAL_ALLOWED_PAIRS]');
    expect(jobsSrc).not.toContain("symbols: ['XAU/USD', 'BTC/USD']");
    const engineSrc = fs.readFileSync(path.join(process.cwd(), 'src/server/services/signalEngine.ts'), 'utf8');
    expect(engineSrc).toContain('SIGNAL_GENERATION_DISABLED_STRATEGIES.has(s.code)');
    expect(engineSrc).toContain('londonPause && !existingActive');
    expect(engineSrc).toContain('formationPaused && !isSameDirUpdate');
    expect(engineSrc).toContain('await evaluateSignalLifecycleTick().catch(() => null);');
  }, 35_000);


  afterAll(async () => {
    await closeDatabase();
  }, 25_000);
});
