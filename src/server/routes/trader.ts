import crypto from 'node:crypto';
import { Request, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { and, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  aiAnalysisRecords,
  appSettings,
  articleCategories,
  articles,
  bookmarks,
  brokerAccountTypes,
  brokers,
  cashbackRules,
  cashbackTransactions,
  economicEvents,
  ledgerEntries,
  marketInstruments,
  marketWatchlists,
  memberships,
  notificationReads,
  notifications,
  paymentMethods,
  promotions,
  referralRewards,
  referrals,
  signalHistory,
  supportMessages,
  supportTickets,
  tradingAccounts,
  tradingSignals,
  userPaymentAccounts,
  userPreferences,
  userRiskSettings,
  users,
  wallets,
  withdrawals,
} from '../../db/schema.ts';
import {
  AuthenticatedRequest,
  requireFeatureGate,
  requireUserAuth,
  requireVerifiedIb,
  resolveFeatureAccess,
} from '../middleware/auth.ts';
import {
  claimMissionReward,
  getRewardsOverview,
  getTierRank,
  getUserEffectiveTier,
  getUserVipSummary,
  hasActiveVipSignalAccess,
  performDailyCheckin,
  redeemStoreItem,
  trackShareMission,
} from '../services/gamification.ts';
import { submitUserTradingAccount } from '../services/ibVerification.ts';
import { ensureWalletTx, submitWithdrawalRequest, transitionWithdrawalStatus } from '../services/ledger.ts';
import {
  getLatestUsdToIdrRate,
  getMarketChartHistory,
  getMarketOverviewQuotes,
  getXauLive,
} from '../services/marketData.ts';
import {
  getAiSignalValidationEvaluation,
  getOrRefreshPairAiMarketSummary,
  runPublicChatbotTurn,
  SignalAiMetadata,
} from '../services/aiAnalysis.ts';
import { computeIndicatorSeries } from '../services/indicators.ts';
import { getLatestScannerOverview } from '../services/marketScanner.ts';
import {
  fetchCandlesFromProvider,
  getMarketFeedHealth,
  getStoredCandles,
  isMarketSessionOpen,
  SupportedTimeframe,
} from '../services/ohlcvProvider.ts';
import {
  computeSignalLiveMetrics,
  evaluateSignalLifecycleTick,
  formatSignalDisplayStatus,
  getRealTimeQuotesForSymbols,
  getRecentSignalMilestoneEvents,
  getSignalMaxDurationMinutes,
  getSignalPerformanceMetrics,
  getWibDayBounds,
  getSignalPipUnit,
} from '../services/signalMonitor.ts';
import {
  formatSignalDateTimeWib,
  SIGNAL_TIMEFRAME_ORDER,
} from '../../lib/signalMetrics.ts';
import {
  getLastSignalScannerTelemetry,
  isSignalPairAllowed,
  isSignalTimeframeAllowed,
  SIGNAL_ALLOWED_PAIRS,
  SIGNAL_ALLOWED_TIMEFRAMES,
  SIGNAL_OPEN_STATUSES,
} from '../services/signalEngine.ts';
import { dispatchTelegramNotification } from '../services/telegram.ts';
import { getLatestSignalLearningStatus } from '../services/aiSignalLearning.ts';
import { stripWinRateFields } from '../services/memberPayload.ts';
import { parseDec, formatDec } from '../utils/decimal.ts';
import { getRebateSystemConfig } from '../services/rebateConfig.ts';
import { getUserVipUpgradeState } from '../services/vipQris.ts';
import { vipIntelligenceRouter } from './vipIntelligence.ts';

export const traderRouter = Router();

// Member/public payloads: Exness + XAU only, no QRIS fields.
function sanitizeRebateConfig<T>(cfg: T): T {
  const c = cfg as unknown as Record<string, unknown>;
  if (!c || typeof c !== 'object') return cfg;
  const out: Record<string, unknown> = { ...c };
  if (Array.isArray(c.brokers)) {
    out.brokers = (c.brokers as Array<Record<string, unknown>>)
      .filter((b) => String(b.code || '').toLowerCase() !== 'hfm')
      .map((b) => ({
        ...b,
        accountTypes: Array.isArray(b.accountTypes)
          ? (b.accountTypes as Array<Record<string, unknown>>).map((t) => ({
              ...t,
              rules: Array.isArray(t.rules)
                ? (t.rules as Array<Record<string, unknown>>).filter((r) => String(r.symbol || '').toUpperCase().startsWith('XAU'))
                : t.rules,
            }))
          : b.accountTypes,
      }));
  }
  if (Array.isArray(c.accounts)) {
    out.accounts = (c.accounts as Array<Record<string, unknown>>)
      .filter((a) => String(a.brokerCode || '').toLowerCase() !== 'hfm')
      .map((a) => {
        const fixed = a.fixedPartnerUsdPerLot as Record<string, unknown> | undefined;
        return fixed
          ? { ...a, fixedPartnerUsdPerLot: Object.fromEntries(Object.entries(fixed).filter(([k]) => k.toUpperCase().startsWith('XAU'))) }
          : a;
      });
  }
  if (Array.isArray(c.symbols)) {
    out.symbols = (c.symbols as Array<Record<string, unknown>>).filter((s) =>
      String(s.symbol || s.code || '').toUpperCase().startsWith('XAU')
    );
  }
  return out as T;
}
function sanitizeMembership<T extends Record<string, unknown>>(m: T) {
  const { qrisPriceIdr: _q, qrisEnabled: _e, monthlyPriceIdr: _m, yearlyPriceIdr: _y, ...rest } = m;
  return rest;
}
function stripQrisDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripQrisDeep);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/qris|qrDataUrl|monthlyPriceIdr|yearlyPriceIdr/i.test(k)) continue;
      out[k] = stripQrisDeep(v);
    }
    return out;
  }
  return value;
}
traderRouter.use(vipIntelligenceRouter);

let publicTickerCache: { fetchedAt: number; payload: unknown } | null = null;
const publicXauChartCache = new Map<string, { fetchedAt: number; payload: unknown }>();

const publicChatLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan chat AI. Silakan coba lagi dalam beberapa menit.' },
});

// Public non-sensitive landing & catalog endpoint
traderRouter.get('/public/landing', async (_req, res, next) => {
  try {
    const activeBrokers = await db
      .select()
      .from(brokers)
      .where(eq(brokers.isActive, true))
      .orderBy(brokers.sortOrder);

    const acctTypes = await db.select().from(brokerAccountTypes).where(eq(brokerAccountTypes.isActive, true));
    const tiers = await db.select().from(memberships).where(eq(memberships.isActive, true)).orderBy(memberships.rank);
    const featuredArticles = await db
      .select()
      .from(articles)
      .where(eq(articles.status, 'published'))
      .orderBy(desc(articles.isFeatured), desc(articles.publishedAt))
      .limit(3);
    const activePromos = await db
      .select()
      .from(promotions)
      .where(eq(promotions.isActive, true))
      .orderBy(desc(promotions.createdAt))
      .limit(4);

    const [cbAgg] = await db
      .select({
        totalCashbackUsd: sql<string>`COALESCE(SUM(CASE WHEN ${cashbackTransactions.status} != 'reversed' THEN ${cashbackTransactions.cashbackUsd}::numeric ELSE 0 END), 0)`,
        totalTransactions: sql<number>`COUNT(*)::int`,
      })
      .from(cashbackTransactions);

    const [pmAgg] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(paymentMethods)
      .where(eq(paymentMethods.isActive, true));

    const botUsername = (process.env.TELEGRAM_BOT_USERNAME?.trim() || 'juraganfxvip_bot').replace(/^@+/, '');
    const appShortName = process.env.TELEGRAM_MINI_APP_SHORT_NAME?.trim() || 'app';
    const telegramMiniAppUrl = `https://t.me/${botUsername}/${appShortName}`;

    const rateInfo = await getLatestUsdToIdrRate();
    const rebateConfig = await getRebateSystemConfig();

    res.json({
      brokers: activeBrokers.filter((b) => b.code.toLowerCase() !== 'hfm').map((b) => ({
        ...b,
        accountTypes: acctTypes.filter((t) => t.brokerId === b.id),
      })),
      memberships: tiers.map((t) => sanitizeMembership(t as unknown as Record<string, unknown>)),
      articles: featuredArticles,
      promotions: activePromos,
      rebateConfig: sanitizeRebateConfig(rebateConfig),
      telegramMiniAppUrl,
      telegramBotUrl: telegramMiniAppUrl,
      exchangeRate: rateInfo,
      stats: {
        totalCashbackUsd: Number(cbAgg?.totalCashbackUsd || 0),
        totalCashbackTransactions: Number(cbAgg?.totalTransactions || 0),
        activePaymentChannels: Number(pmAgg?.count || 0),
      },
    });
  } catch (err) {
    next(err);
  }
});

traderRouter.get('/public/ticker', async (_req, res) => {
  try {
    if (publicTickerCache && Date.now() - publicTickerCache.fetchedAt < 15_000) {
      return res.json(publicTickerCache.payload);
    }
    const overview = await Promise.race([
      getMarketOverviewQuotes(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
    ]);
    if (!overview) {
      return res.json({ quotes: [], providerConfigured: false });
    }
    const picks = overview.quotes.filter((q) =>
      ['XAU/USD'].includes(q.symbol)
    );
    const payload = { quotes: picks, providerConfigured: overview.providerConfigured };
    publicTickerCache = { fetchedAt: Date.now(), payload };
    return res.json(payload);
  } catch {
    return res.json({ quotes: [], providerConfigured: false });
  }
});

// Public signal track record: settled-signal outcomes only. No entry, SL, or TP
// levels are exposed, so the public page proves results without leaking VIP content.
// Public replay: one settled signal drawn on its own candles. Live signals
// never appear here (only settled rows qualify), so no active entry/SL/TP
// is ever exposed.
traderRouter.get('/public/signal-results/:id/replay', async (req, res) => {
  try {
    const signalId = Number(req.params.id);
    if (!Number.isFinite(signalId)) return res.status(404).json({ error: 'Signal not found' });
    const settledStatuses = ['tp1_reached', 'tp2_reached', 'tp3_reached', 'sl_reached', 'break_even', 'closed'];
    const [sig] = await db
      .select({
        id: tradingSignals.id,
        instrument: tradingSignals.instrument,
        direction: tradingSignals.direction,
        timeframe: tradingSignals.timeframe,
        status: tradingSignals.status,
        realizedPips: tradingSignals.realizedPips,
        realizedR: tradingSignals.realizedR,
        indicatorsJson: tradingSignals.indicatorsJson,
        publishedAt: tradingSignals.publishedAt,
        closedAt: tradingSignals.closedAt,
        entryMin: tradingSignals.entryMin,
        entryMax: tradingSignals.entryMax,
        stopLossNum: tradingSignals.stopLossNum,
        tp1Num: tradingSignals.tp1Num,
        tp2Num: tradingSignals.tp2Num,
        tp3Num: tradingSignals.tp3Num,
        exitPrice: tradingSignals.exitPrice,
      })
      .from(tradingSignals)
      .where(
        and(
          eq(tradingSignals.id, signalId),
          eq(tradingSignals.approvalStatus, 'approved'),
          eq(tradingSignals.instrument, 'XAU/USD'),
          inArray(tradingSignals.timeframe, ['M5', 'M15']),
          inArray(tradingSignals.status, settledStatuses),
          isNotNull(tradingSignals.closedAt)
        )
      )
      .limit(1);
    if (!sig || !sig.closedAt) return res.status(404).json({ error: 'Signal not found' });
    const tfMs =
      sig.timeframe === 'M5' ? 5 * 60_000 : sig.timeframe === 'M15' ? 15 * 60_000 : sig.timeframe === 'M30' ? 30 * 60_000 : 60 * 60_000;
    const candleRes = await getStoredCandles(sig.instrument, sig.timeframe as SupportedTimeframe, 220);
    const closedMs = sig.closedAt.getTime();
    const windowBars = candleRes.bars.filter((b) => b.time * 1000 <= closedMs + tfMs).slice(-60);
    const num = (v: unknown): number | null => {
      const n = v === null || v === undefined ? NaN : Number(v);
      return Number.isFinite(n) ? n : null;
    };
    return res.json({
      signal: {
        id: sig.id,
        instrument: sig.instrument,
        direction: sig.direction,
        timeframe: sig.timeframe,
        status: sig.status,
        realizedPips: sig.realizedPips === null ? null : Number(sig.realizedPips),
        publishedAt: sig.publishedAt.toISOString(),
        closedAt: sig.closedAt.toISOString(),
        entryMin: num(sig.entryMin),
        entryMax: num(sig.entryMax),
        stopLoss: num(sig.stopLossNum),
        tp1: num(sig.tp1Num),
        tp2: num(sig.tp2Num),
        tp3: num(sig.tp3Num),
        exitPrice: num(sig.exitPrice),
      },
      candles: windowBars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })),
      source: candleRes.source,
    });
  } catch {
    return res.status(500).json({ error: 'Replay unavailable' });
  }
});

traderRouter.get('/public/signal-results', async (_req, res) => {
  try {
    const settledStatuses = ['tp1_reached', 'tp2_reached', 'tp3_reached', 'sl_reached', 'break_even', 'closed'];
    const results = await db
      .select({
        id: tradingSignals.id,
        instrument: tradingSignals.instrument,
        direction: tradingSignals.direction,
        timeframe: tradingSignals.timeframe,
        status: tradingSignals.status,
        realizedPips: tradingSignals.realizedPips,
        realizedR: tradingSignals.realizedR,
        indicatorsJson: tradingSignals.indicatorsJson,
        publishedAt: tradingSignals.publishedAt,
        closedAt: tradingSignals.closedAt,
      })
      .from(tradingSignals)
      .where(
        and(
          eq(tradingSignals.approvalStatus, 'approved'),
          eq(tradingSignals.instrument, 'XAU/USD'),
          inArray(tradingSignals.timeframe, ['M5', 'M15']),
          inArray(tradingSignals.status, settledStatuses),
          isNotNull(tradingSignals.closedAt)
        )
      )
      .orderBy(desc(tradingSignals.closedAt))
      .limit(30);
    const curveRows = await db
      .select({
        realizedPips: tradingSignals.realizedPips,
        closedAt: tradingSignals.closedAt,
      })
      .from(tradingSignals)
      .where(
        and(
          eq(tradingSignals.approvalStatus, 'approved'),
          eq(tradingSignals.instrument, 'XAU/USD'),
          inArray(tradingSignals.timeframe, ['M5', 'M15']),
          inArray(tradingSignals.status, settledStatuses),
          isNotNull(tradingSignals.closedAt)
        )
      )
      .orderBy(tradingSignals.closedAt);
    let runningTotal = 0;
    const equityCurve = curveRows
      .filter((r) => r.closedAt !== null)
      .map((r) => {
        runningTotal += r.realizedPips === null ? 0 : Number(r.realizedPips);
        return { closedAt: (r.closedAt as Date).toISOString(), cumulativePips: Number(runningTotal.toFixed(1)) };
      });
    const [countsRow] = await db
      .select({
        wins: sql<number>`COUNT(*) FILTER (WHERE ${tradingSignals.status} IN ('tp1_reached', 'tp2_reached', 'tp3_reached') OR (${tradingSignals.status} = 'closed' AND ${tradingSignals.realizedR} > 0))::int`,
        losses: sql<number>`COUNT(*) FILTER (WHERE ${tradingSignals.status} = 'sl_reached' OR (${tradingSignals.status} = 'closed' AND ${tradingSignals.realizedR} < 0))::int`,
        breakEvens: sql<number>`COUNT(*) FILTER (WHERE ${tradingSignals.status} = 'break_even' OR (${tradingSignals.status} = 'closed' AND COALESCE(${tradingSignals.realizedR}, 0) = 0))::int`,
        totalPips: sql<string>`COALESCE(SUM(${tradingSignals.realizedPips}), 0)`,
      })
      .from(tradingSignals)
      .where(
        and(
          eq(tradingSignals.approvalStatus, 'approved'),
          eq(tradingSignals.instrument, 'XAU/USD'),
          inArray(tradingSignals.timeframe, ['M5', 'M15']),
          inArray(tradingSignals.status, settledStatuses),
          isNotNull(tradingSignals.closedAt)
        )
      );
    const wins = countsRow?.wins ?? 0;
    const losses = countsRow?.losses ?? 0;
    const breakEvens = countsRow?.breakEvens ?? 0;
    const total = wins + losses + breakEvens;
    const { dayStart, dayEnd } = getWibDayBounds(new Date(), 7);
    const dailyPips = curveRows
      .filter((r) => r.closedAt !== null && r.closedAt >= dayStart && r.closedAt < dayEnd)
      .reduce((sum, r) => sum + (r.realizedPips === null ? 0 : Number(r.realizedPips)), 0);
    return res.json({
      results: results.map((r) => ({
        id: r.id,
        instrument: r.instrument,
        direction: r.direction,
        timeframe: r.timeframe,
        status: r.status,
        realizedPips: r.realizedPips === null ? null : Number(r.realizedPips),
        realizedR: r.realizedR === null ? null : Number(r.realizedR),
        partialTp1: ['tp1_partial_50_tp2_final','tp_ladder_1r2r3r_240m','tp_ladder_1r18r25r_240m','tp_ladder_08r18r25r_240m','tp_ladder_08r16r22r_240m','tp_ladder_1r16r2r_240m'].includes(String(((r.indicatorsJson || {}) as Record<string, unknown>).exitPolicy || '')),
        publishedAt: r.publishedAt ? r.publishedAt.toISOString() : null,
        closedAt: r.closedAt ? r.closedAt.toISOString() : null,
      })),
      equityCurve,
      summary: {
        total,
        wins,
        losses,
        breakEvens,
        dailyPips: Number(dailyPips.toFixed(1)),
        totalPips: Number(Number(countsRow?.totalPips ?? 0).toFixed(1)),
      },
    });
  } catch {
    return res.status(503).json({
      error: 'Hasil sinyal sementara tidak tersedia.',
      results: [],
      equityCurve: [],
      summary: { total: 0, wins: 0, losses: 0, breakEvens: 0, dailyPips: 0, totalPips: 0 },
    });
  }
});

const ALLOWED_TIMEFRAMES: SupportedTimeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

traderRouter.get('/public/xau-chart', async (req, res) => {
  try {
    const rawTf = typeof req.query.timeframe === 'string' ? req.query.timeframe.toUpperCase() : 'M15';
    const timeframe: SupportedTimeframe = ALLOWED_TIMEFRAMES.includes(rawTf as SupportedTimeframe)
      ? (rawTf as SupportedTimeframe)
      : 'M15';

    const cached = publicXauChartCache.get(timeframe);
    if (cached && Date.now() - cached.fetchedAt < 8_000) {
      return res.json(cached.payload);
    }

    const [candleRes, spotRes] = await Promise.all([
      fetchCandlesFromProvider('XAU/USD', timeframe, 120),
      fetch('https://biquote.io/api/XAUUSD', {
        signal: AbortSignal.timeout(4500),
      })
        .then(async (r) => (r.ok ? ((await r.json()) as Record<string, number>) : null))
        .catch(() => null),
    ]);

    const bars = candleRes.bars || [];
    const lastBar = bars[bars.length - 1];
    const price = spotRes?.mid
      ? Number(spotRes.mid).toFixed(3)
      : lastBar
      ? lastBar.close.toFixed(3)
      : null;

    const payload = {
      symbol: 'XAU/USD',
      timeframe,
      available: candleRes.available && bars.length > 0,
      source: candleRes.source,
      reason: candleRes.reason,
      price,
      changePct24h: spotRes?.dayDiffPercent !== undefined ? Number(spotRes.dayDiffPercent).toFixed(2) : null,
      high24h: spotRes?.high ? Number(spotRes.high).toFixed(3) : null,
      low24h: spotRes?.low ? Number(spotRes.low).toFixed(3) : null,
      updatedAt: new Date().toISOString(),
      candles: bars.map((b) => ({
        time: b.time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      })),
    };

    if (payload.available) {
      publicXauChartCache.set(timeframe, { fetchedAt: Date.now(), payload });
    }
    return res.json(payload);
  } catch (err) {
    return res.json({
      symbol: 'XAU/USD',
      timeframe: 'M15',
      available: false,
      source: 'unavailable',
      reason: err instanceof Error ? err.message : 'Gagal memuat chart XAU/USD real-time',
      price: null,
      changePct24h: null,
      high24h: null,
      low24h: null,
      updatedAt: new Date().toISOString(),
      candles: [],
    });
  }
});

const publicChatSchema = z.object({
  language: z.enum(['id', 'en']).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().trim().min(1).max(1000),
      })
    )
    .min(1)
    .max(12),
});

traderRouter.post('/public/chat', publicChatLimiter, async (req, res, next) => {
  try {
    const { messages, language } = publicChatSchema.parse(req.body);
    const [rateInfo, xauLive, ticker] = await Promise.all([
      getLatestUsdToIdrRate().catch(() => null),
      getXauLive('M5').catch(() => null),
      publicTickerCache && Date.now() - publicTickerCache.fetchedAt < 60_000
        ? Promise.resolve(publicTickerCache.payload as { quotes?: Array<{ symbol: string; price: string | null }> })
        : Promise.resolve(null),
    ]);
    const tickerXauPrice = ticker?.quotes?.find((q) => q.symbol === 'XAU/USD')?.price ?? null;
    const xauPrice =
      xauLive && xauLive.available && xauLive.price > 0 ? xauLive.price.toFixed(2) : tickerXauPrice;
    const out = await runPublicChatbotTurn({
      messages,
      language,
      liveContext: {
        xauPrice,
        xauSource: xauLive && xauLive.available ? xauLive.source : tickerXauPrice ? 'ticker publik Juragan FX' : null,
        xauTimestamp: xauLive && xauLive.available ? xauLive.timestamp : null,
        xauChangePct24h: xauLive && xauLive.available ? xauLive.changePct24h : null,
        xauFetchedAt: xauLive && xauLive.available ? xauLive.fetchedAt : null,
        usdIdrRate: rateInfo?.rate ?? null,
        usdIdrSource: rateInfo?.source ?? null,
        usdIdrFetchedAt: rateInfo?.fetchedAt ?? null,
      },
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

// Authenticated Dashboard Summary
traderRouter.get('/dashboard', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const userId = req.user!.id;
    await ensureWalletTx(db, userId);

    const [wallet] = await db.select().from(wallets).where(eq(wallets.userId, userId));
    const [prefs] = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
    const accounts = await db.select().from(tradingAccounts).where(eq(tradingAccounts.userId, userId));
    const userRefs = await db.select().from(referrals).where(eq(referrals.referrerUserId, userId));
    const cbTxs = await db
      .select()
      .from(cashbackTransactions)
      .where(eq(cashbackTransactions.userId, userId))
      .orderBy(desc(cashbackTransactions.createdAt))
      .limit(100);

    // Aggregate real verified trading volume from cashback transactions (never random)
    let totalVerifiedLotsUnits = 0n;
    const dailyMap = new Map<string, number>();
    for (const tx of cbTxs) {
      if (tx.status !== 'reversed') {
        totalVerifiedLotsUnits += parseDec(tx.volumeLots);
        const day = tx.createdAt.toISOString().slice(0, 10);
        dailyMap.set(day, (dailyMap.get(day) || 0) + Number(tx.cashbackUsd));
      }
    }

    const cashbackSeries = Array.from(dailyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-14)
      .map(([date, amount]) => ({ date, amount: Number(amount.toFixed(2)) }));

    await evaluateSignalLifecycleTick().catch(() => null);
    const activeBrokers = await db.select().from(brokers).where(eq(brokers.isActive, true)).orderBy(brokers.sortOrder);
    const acctTypes = await db.select().from(brokerAccountTypes).where(eq(brokerAccountTypes.isActive, true));
    const latestSignals = await db
      .select()
      .from(tradingSignals)
      .where(
        and(
          eq(tradingSignals.approvalStatus, 'approved'),
          inArray(tradingSignals.timeframe, [...SIGNAL_ALLOWED_TIMEFRAMES])
        )
      )
      .orderBy(desc(tradingSignals.publishedAt))
      .limit(4);

    // Outcome-only teaser for the home page: the most recent settled signal.
    // No entry/SL/TP levels are exposed, so non-members see proof, not tradeable content.
    const [teaserRow] = await db
      .select({
        instrument: tradingSignals.instrument,
        direction: tradingSignals.direction,
        timeframe: tradingSignals.timeframe,
        status: tradingSignals.status,
        realizedPips: tradingSignals.realizedPips,
        closedAt: tradingSignals.closedAt,
      })
      .from(tradingSignals)
      .where(
        and(
          eq(tradingSignals.approvalStatus, 'approved'),
          inArray(tradingSignals.status, ['tp1_reached', 'tp2_reached', 'tp3_reached', 'sl_reached', 'break_even', 'closed']),
          isNotNull(tradingSignals.closedAt)
        )
      )
      .orderBy(desc(tradingSignals.closedAt))
      .limit(1);
    const signalTeaser = teaserRow
      ? {
          instrument: teaserRow.instrument,
          direction: teaserRow.direction,
          timeframe: teaserRow.timeframe,
          status: teaserRow.status,
          realizedPips: teaserRow.realizedPips === null ? null : Number(teaserRow.realizedPips),
          closedAt: teaserRow.closedAt ? teaserRow.closedAt.toISOString() : null,
        }
      : null;
    // Platform-wide totals for honest social proof on the home page.
    const [totalsRow] = await db
      .select({ total: sql<string>`COALESCE(SUM(${wallets.lifetimeCashback}), 0)` })
      .from(wallets);
    const [memberCountRow] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(users);
    const platformTotals = {
      totalLifetimeCashbackUsd: Number(totalsRow?.total ?? 0),
      totalMembers: memberCountRow?.count ?? 0,
    };
    const upcomingEvents = await db
      .select()
      .from(economicEvents)
      .where(gte(economicEvents.eventTime, new Date()))
      .orderBy(economicEvents.eventTime)
      .limit(4);
    const recentNotifications = await db
      .select()
      .from(notifications)
      .where(or(eq(notifications.userId, userId), isNull(notifications.userId)))
      .orderBy(desc(notifications.createdAt))
      .limit(10);

    const readBroadcast = await db.select().from(notificationReads).where(eq(notificationReads.userId, userId));
    const readBroadcastIds = new Set(readBroadcast.map((r) => r.notificationId));
    const unreadCount = recentNotifications.filter((n) => !n.isRead && !readBroadcastIds.has(n.id)).length;
    const rateInfo = await getLatestUsdToIdrRate();

    const featureAccess = await resolveFeatureAccess(req);
    const hasMembershipAccess = featureAccess.hasActiveMembership || featureAccess.isVipSuperAdmin;
    const vipSummary = await getUserVipSummary(db, userId);
    const effTier = await getUserEffectiveTier(db, userId);
    const rewardsOverview = await getRewardsOverview(db, userId);
    const vipSignalAccess = hasMembershipAccess
      ? await hasActiveVipSignalAccess(db, userId)
      : false;
    const userTierRank = effTier.rank;
    const vipSignalsMinRank = getTierRank(featureAccess.gates.signals_vip.minTier);
    const exclusiveIndAllowed =
      featureAccess.gates.exclusive_indicators.allowed || featureAccess.isVipSuperAdmin;

    const formattedSignals = vipSignalAccess
      ? latestSignals.map((sig) => {
          const baseReqTier = sig.minMembershipTier || (sig.vipOnly ? 'gold' : 'bronze');
          const baseRank = getTierRank(baseReqTier);
          const effectiveMinRank = Math.max(baseRank, vipSignalsMinRank, getTierRank('gold'));
          const tierAllowed =
            featureAccess.isVipSuperAdmin ||
            userTierRank >= effectiveMinRank;
          const indJson = (sig.indicatorsJson || null) as Record<string, unknown> | null;
          const beActive =
            Boolean(indJson?.beActive) ||
            ['be_active', 'tp1_reached', 'tp2_reached', 'break_even'].includes(sig.status);
          const tp3Hit = sig.status === 'tp3_reached' || Boolean(indJson?.tp3Hit);
          const tp2Hit = tp3Hit || sig.status === 'tp2_reached' || Boolean(indJson?.tp2Hit);
          const tp1Hit = tp2Hit || sig.status === 'tp1_reached' || Boolean(indJson?.tp1Hit);
          const displayStatus = formatSignalDisplayStatus(sig, beActive);
          const pipUnit = getSignalPipUnit(sig.instrument);

          return !tierAllowed
            ? {
                ...sig,
                displayStatus,
                pipUnit,
                realizedPips: null,
                realizedPoints: null,
                beActive: false,
                tp1Hit: false,
                tp2Hit: false,
                tp3Hit: false,
                locked: true,
                entryRange: 'VIP ONLY',
                entryMin: null,
                entryMax: null,
                stopLoss: '••••',
                stopLossNum: null,
                tp1: '••••',
                tp1Num: null,
                tp2: null,
                tp2Num: null,
                tp3: null,
                tp3Num: null,
                indicatorsJson: null,
                marketStructureJson: null,
                supportingLevelsJson: null,
                analysis: 'Sinyal XAU khusus member VIP Gold ke atas.',
              }
            : {
                ...sig,
                displayStatus,
                pipUnit,
                beActive,
                tp1Hit,
                tp2Hit,
                tp3Hit,
                locked: false,
                indicatorsJson: exclusiveIndAllowed ? sig.indicatorsJson : null,
                marketStructureJson: exclusiveIndAllowed ? sig.marketStructureJson : null,
              };
        })
      : [];

    const isDevPreview = Boolean(req.isDevPreview);
    const safeWallet = isDevPreview
      ? {
          id: wallet?.id || 0,
          availableBalance: '0.000000',
          pendingBalance: '0.000000',
          reservedBalance: '0.000000',
          lifetimeCashback: '0.000000',
          totalWithdrawn: '0.000000',
        }
      : wallet;

    const rebateConfig = await getRebateSystemConfig();

    res.json({
      isDevPreview,
      featureAccess,
      user: {
        id: req.user!.id,
        telegramId: req.user!.telegramId,
        firstName: req.user!.firstName,
        lastName: req.user!.lastName,
        username: req.user!.username,
        photoUrl: req.user!.photoUrl,
        email: req.user!.email,
        phone: req.user!.phone,
        referralCode: req.user!.referralCode,
        ibStatus: featureAccess.ibStatus,
        ibVerified: featureAccess.ibVerified,
        brokerConnected: featureAccess.brokerConnected,
        hasActiveMembership: featureAccess.hasActiveMembership,
        membershipStatus: featureAccess.membershipStatus,
        membershipExpiresAt: featureAccess.membershipExpiresAt,
        isVipSuperAdmin: featureAccess.isVipSuperAdmin,
        ibStatusReason: featureAccess.ibStatusReason,
        membershipTier: featureAccess.isVipSuperAdmin
          ? 'Diamond'
          : hasMembershipAccess
          ? vipSummary.currentTier?.name || 'Bronze'
          : featureAccess.membershipStatus === 'expired'
          ? 'Expired'
          : 'Unverified',
      },
      preferences: prefs,
      wallet: safeWallet,
      stats: isDevPreview
        ? {
            verifiedVolumeLots: '0.000000',
            totalTradingAccounts: 0,
            verifiedTradingAccounts: 0,
            totalReferrals: 0,
          }
        : {
            verifiedVolumeLots: formatDec(totalVerifiedLotsUnits),
            totalTradingAccounts: accounts.length,
            verifiedTradingAccounts: accounts.filter(
              (a) => a.status === 'verified' && a.partnerNetworkVerified
            ).length,
            totalReferrals: featureAccess.ibVerified || featureAccess.isVipSuperAdmin ? userRefs.length : 0,
          },
      vip: {
        ...vipSummary,
        vipSignalAccess,
      },
      rewardPoints: {
        balance: rewardsOverview.pointsBalance,
        lifetime: rewardsOverview.pointsLifetime,
        claimableCount: hasMembershipAccess ? rewardsOverview.claimableCount : 0,
        todayCheckinClaimed: rewardsOverview.checkin.todayClaimed,
        streakDay: rewardsOverview.checkin.currentStreakDay,
        activeBoosters: rewardsOverview.activeBoosters,
        unlockedBadgesCount: rewardsOverview.achievements.filter((a) => a.unlocked).length,
      },
      cashbackSeries:
        isDevPreview || !(featureAccess.ibVerified || featureAccess.isVipSuperAdmin)
          ? []
          : cashbackSeries,
      brokers: activeBrokers.filter((b) => b.code.toLowerCase() !== 'hfm').map((b) => ({
        ...b,
        accountTypes: acctTypes.filter((t) => t.brokerId === b.id),
      })),
      rebateConfig: sanitizeRebateConfig(rebateConfig),
      latestSignals: formattedSignals,
      signalTeaser,
      platformTotals,
      upcomingEvents: hasMembershipAccess ? upcomingEvents : [],
      announcements: recentNotifications.filter((n) => n.userId === null || n.category === 'announcement').slice(0, 3),
      unreadNotifications: unreadCount,
      exchangeRate: rateInfo,
    });
  } catch (err) {
    next(err);
  }
});

// Brokers catalog
traderRouter.get('/brokers', requireUserAuth, async (_req, res, next) => {
  try {
    const list = await db.select().from(brokers).where(eq(brokers.isActive, true)).orderBy(brokers.sortOrder);
    const types = await db.select().from(brokerAccountTypes).where(eq(brokerAccountTypes.isActive, true));
    const rules = await db.select().from(cashbackRules).where(eq(cashbackRules.isActive, true));
    const rebateConfig = await getRebateSystemConfig();
    res.json({
      brokers: list.filter((b) => b.code.toLowerCase() !== 'hfm').map((b) => ({
        ...b,
        accountTypes: types.filter((t) => t.brokerId === b.id),
        cashbackRules: rules.filter((r) => r.brokerId === b.id),
      })),
      rebateConfig: sanitizeRebateConfig(rebateConfig),
    });
  } catch (err) {
    next(err);
  }
});

// IB Onboarding & Status endpoint (accessible to unverified/pending/rejected/revoked users)
traderRouter.get('/ib/onboarding', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const featureAccess = await resolveFeatureAccess(req);
    const activeBrokers = await db.select().from(brokers).where(eq(brokers.isActive, true)).orderBy(brokers.sortOrder);
    const types = await db.select().from(brokerAccountTypes).where(eq(brokerAccountTypes.isActive, true));
    const userAccounts = req.isDevPreview
      ? []
      : await db
          .select()
          .from(tradingAccounts)
          .where(eq(tradingAccounts.userId, req.user!.id))
          .orderBy(desc(tradingAccounts.updatedAt));
    const [supportHandle] = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'telegram_support_handle'));
    const brokerMap = new Map(activeBrokers.map((b) => [b.id, b]));

    res.json({
      featureAccess,
      ibStatus: featureAccess.ibStatus,
      ibVerified: featureAccess.ibVerified,
      ibStatusReason: featureAccess.ibStatusReason,
      ibVerifiedAt: featureAccess.ibVerifiedAt,
      hasEarnedBalance: featureAccess.hasEarnedBalance,
      availableBalanceUsd: featureAccess.availableBalanceUsd,
      reservedBalanceUsd: featureAccess.reservedBalanceUsd,
      telegramSupportHandle: supportHandle?.value || '@JuraganFXSupport',
      brokers: activeBrokers.filter((b) => b.code.toLowerCase() !== 'hfm').map((b) => ({
        ...b,
        accountTypes: types.filter((t) => t.brokerId === b.id),
      })),
      accounts: userAccounts
        .filter((a) => (brokerMap.get(a.brokerId)?.code || '').toLowerCase() !== 'hfm')
        .map((a) => {
          const { verificationProof: _vp, ...rest } = a;
          return {
            ...rest,
            brokerCode: brokerMap.get(a.brokerId)?.code || '',
            brokerName: brokerMap.get(a.brokerId)?.name || '',
          };
        }),
    });
  } catch (err) {
    next(err);
  }
});

// Trading Accounts
traderRouter.get('/trading-accounts', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.isDevPreview) {
      return res.json({ accounts: [] });
    }
    const rows = await db
      .select()
      .from(tradingAccounts)
      .where(eq(tradingAccounts.userId, req.user!.id))
      .orderBy(desc(tradingAccounts.createdAt));
    const allBrokers = await db.select().from(brokers);
    const brokerMap = new Map(allBrokers.map((b) => [b.id, b]));
    res.json({
      accounts: rows
        .filter((r) => (brokerMap.get(r.brokerId)?.code || '').toLowerCase() !== 'hfm')
        .map((r) => {
          const { verificationProof: _vp, ...rest } = r;
          return {
            ...rest,
            brokerCode: brokerMap.get(r.brokerId)?.code || '',
            brokerName: brokerMap.get(r.brokerId)?.name || '',
          };
        }),
    });
  } catch (err) {
    next(err);
  }
});

const registerAccountSchema = z.object({
  brokerId: z.number().int().positive(),
  accountNumber: z.string().trim().min(4).max(32).regex(/^[A-Za-z0-9_-]+$/),
  platform: z.enum(['MT4', 'MT5']),
  accountTypeId: z.number().int().positive().optional(),
  accountTypeName: z.string().trim().min(1).max(60),
  accountCurrency: z.enum(['USD', 'EUR', 'USC', 'IDR']).default('USD'),
});

traderRouter.post('/trading-accounts', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.isDevPreview) {
      return res.status(403).json({
        error: 'Preview mode cannot access or create real trading account records. Open in Telegram to link accounts.',
      });
    }
    // Reject any attempt to send trading/investor passwords
    if ('password' in req.body || 'investorPassword' in req.body || 'tradingPassword' in req.body) {
      return res.status(400).json({ error: 'Never submit MT4/MT5 trading or investor passwords' });
    }

    const input = registerAccountSchema.parse(req.body);
    const result = await submitUserTradingAccount({
      userId: req.user!.id,
      brokerId: input.brokerId,
      accountNumber: input.accountNumber,
      platform: input.platform,
      accountTypeId: input.accountTypeId,
      accountTypeName: input.accountTypeName,
      accountCurrency: input.accountCurrency,
    });

    res.status(201).json({
      account: result.account,
      ibStatus: result.ibState.ibStatus,
      membershipTier: result.ibState.membershipTier,
    });
  } catch (err) {
    next(err);
  }
});

// Wallet, Ledger, Cashback History (earned balance remains withdrawable even on revocation/downgrade)
traderRouter.get(
  '/wallet',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  requireFeatureGate('withdrawals', { allowEarnedBalance: true }),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        const rateInfo = await getLatestUsdToIdrRate();
        return res.json({
          wallet: {
            id: 0,
            availableBalance: '0.000000',
            pendingBalance: '0.000000',
            reservedBalance: '0.000000',
            lifetimeCashback: '0.000000',
            totalWithdrawn: '0.000000',
          },
          exchangeRate: rateInfo,
        });
      }
      await ensureWalletTx(db, req.user!.id);
      const [wallet] = await db.select().from(wallets).where(eq(wallets.userId, req.user!.id));
      const rateInfo = await getLatestUsdToIdrRate();
      res.json({ wallet, exchangeRate: rateInfo });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get(
  '/wallet/ledger',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.isDevPreview) {
      return res.json({ entries: [], page: 1, limit: 25 });
    }
    const category = typeof req.query.category === 'string' ? req.query.category : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from : '';
    const to = typeof req.query.to === 'string' ? req.query.to : '';
    const format = typeof req.query.format === 'string' ? req.query.format : 'json';
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));

    const conditions = [eq(ledgerEntries.userId, req.user!.id)];
    if (category && category !== 'all') {
      conditions.push(eq(ledgerEntries.category, category));
    }
    if (search) {
      conditions.push(ilike(ledgerEntries.description, `%${search}%`));
    }
    if (from) {
      conditions.push(gte(ledgerEntries.createdAt, new Date(from)));
    }
    if (to) {
      conditions.push(lte(ledgerEntries.createdAt, new Date(to)));
    }

    const rows = await db
      .select()
      .from(ledgerEntries)
      .where(and(...conditions))
      .orderBy(desc(ledgerEntries.createdAt))
      .limit(format === 'csv' ? 1000 : limit)
      .offset(format === 'csv' ? 0 : (page - 1) * limit);

    if (format === 'csv') {
      const header = 'ID,Date,Category,Direction,AmountUSD,BalanceBefore,BalanceAfter,Description';
      const lines = rows.map(
        (r) =>
          `${r.id},${r.createdAt.toISOString()},${r.category},${r.direction},${r.amountUsd},${r.balanceBefore},${r.balanceAfter},"${r.description.replace(/"/g, '""')}"`
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="juraganfx-statement.csv"');
      return res.send([header, ...lines].join('\n'));
    }

    res.json({ entries: rows, page, limit });
  } catch (err) {
    next(err);
  }
});

traderRouter.get(
  '/wallet/cashback-history',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true, allowEarnedBalance: true }),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.json({ transactions: [] });
      }
      const txs = await db
        .select()
        .from(cashbackTransactions)
        .where(eq(cashbackTransactions.userId, req.user!.id))
        .orderBy(desc(cashbackTransactions.createdAt))
        .limit(100);
      res.json({ transactions: txs });
    } catch (err) {
      next(err);
    }
  }
);

// Payment Methods & Payout Accounts & Withdrawals
traderRouter.get(
  '/payment-methods',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  async (_req, res, next) => {
    try {
      const methods = await db
        .select()
        .from(paymentMethods)
        .where(eq(paymentMethods.isActive, true))
        .orderBy(paymentMethods.sortOrder);
      const rateInfo = await getLatestUsdToIdrRate();
      res.json({ paymentMethods: methods, exchangeRate: rateInfo });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get(
  '/payout-accounts',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.json({ accounts: [] });
      }
      const accounts = await db
        .select()
        .from(userPaymentAccounts)
        .where(eq(userPaymentAccounts.userId, req.user!.id))
        .orderBy(desc(userPaymentAccounts.createdAt));
      res.json({ accounts });
    } catch (err) {
      next(err);
    }
  }
);

const payoutAccountSchema = z.object({
  paymentMethodId: z.number().int().positive(),
  accountHolderName: z.string().trim().min(2).max(100),
  accountNumber: z.string().trim().min(4).max(120),
  bankOrNetwork: z.string().trim().min(2).max(60),
});

traderRouter.post(
  '/payout-accounts',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot modify payout accounts.' });
      }
      const input = payoutAccountSchema.parse(req.body);
      const [method] = await db
        .select()
        .from(paymentMethods)
        .where(eq(paymentMethods.id, input.paymentMethodId));
      if (!method || !method.isActive) {
        return res.status(404).json({ error: 'Payment method not found' });
      }
      const [created] = await db
        .insert(userPaymentAccounts)
        .values({
          userId: req.user!.id,
          paymentMethodId: input.paymentMethodId,
          accountHolderName: input.accountHolderName,
          accountNumber: input.accountNumber,
          bankOrNetwork: input.bankOrNetwork,
          // Manual admin verification required before first use: a
          // self-added account must never be treated as verified.
          isVerified: false,
        })
        .returning();
      res.status(201).json({ account: created });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.delete(
  '/payout-accounts/:id',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot modify payout accounts.' });
      }
      const id = Number(req.params.id);
      await db
        .delete(userPaymentAccounts)
        .where(and(eq(userPaymentAccounts.id, id), eq(userPaymentAccounts.userId, req.user!.id)));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get(
  '/withdrawals',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  requireFeatureGate('withdrawals', { allowEarnedBalance: true }),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.json({ withdrawals: [] });
      }
      const rows = await db
        .select()
        .from(withdrawals)
        .where(eq(withdrawals.userId, req.user!.id))
        .orderBy(desc(withdrawals.createdAt))
        .limit(50);
      res.json({ withdrawals: rows });
    } catch (err) {
      next(err);
    }
  }
);

const submitWithdrawalSchema = z.object({
  paymentMethodId: z.number().int().positive(),
  userPaymentAccountId: z.number().int().positive().optional(),
  accountHolderName: z.string().trim().min(2).max(100),
  accountNumber: z.string().trim().min(4).max(120),
  bankOrNetwork: z.string().trim().min(2).max(60),
  amountUsd: z.string().regex(/^\d+(\.\d{1,6})?$/),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

traderRouter.post(
  '/withdrawals',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  requireFeatureGate('withdrawals', { allowEarnedBalance: true }),
  async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.isDevPreview) {
      return res.status(403).json({
        error: 'Real withdrawal requests are disabled in AI Studio Development Preview Mode.',
      });
    }
    const input = submitWithdrawalSchema.parse(req.body);
    const rateInfo = await getLatestUsdToIdrRate();

    const [method] = await db
      .select()
      .from(paymentMethods)
      .where(eq(paymentMethods.id, input.paymentMethodId));
    if (!method) return res.status(404).json({ error: 'Payment method not found' });

    if (method.currency === 'IDR' && !rateInfo.available) {
      return res.status(503).json({ error: 'Verified USD/IDR exchange rate is temporarily unavailable' });
    }

    const [thresholdSetting] = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'high_risk_withdrawal_threshold_usd'));

    const amountDec = formatDec(parseDec(input.amountUsd));
    const idemKey = input.idempotencyKey || `wd_${req.user!.id}_${crypto.randomUUID()}`;

    const result = await submitWithdrawalRequest({
      userId: req.user!.id,
      paymentMethodId: input.paymentMethodId,
      userPaymentAccountId: input.userPaymentAccountId,
      accountHolderName: input.accountHolderName,
      accountNumber: input.accountNumber,
      bankOrNetwork: input.bankOrNetwork,
      amountUsd: amountDec,
      usdToIdrRate: rateInfo.rate || '1.000000',
      highRiskThresholdUsd: thresholdSetting?.value || '1000.000000',
      idempotencyKey: idemKey,
    });

    if (!result.duplicate) {
      await dispatchTelegramNotification({
        userId: req.user!.id,
        category: 'withdrawal',
        title: 'Pengajuan Penarikan Dana Diterima',
        body: `Penarikan #${result.withdrawal.id} sebesar $${result.withdrawal.amountUsd} (${method.name}) telah diajukan dan dana direservasi.`,
      });
    }

    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (err) {
    next(err);
  }
});

traderRouter.post(
  '/withdrawals/:id/cancel',
  requireUserAuth,
  requireVerifiedIb({ allowEarnedBalance: true, allowVipSuperAdmin: true }),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({
          error: 'Real withdrawal actions are disabled in AI Studio Development Preview Mode.',
        });
      }
      const id = Number(req.params.id);
      const updated = await transitionWithdrawalStatus({
        withdrawalId: id,
        toStatus: 'cancelled',
        actorUserId: req.user!.id,
        note: 'Cancelled by user',
      });
      res.json({ withdrawal: updated });
    } catch (err) {
      next(err);
    }
  }
);

// Referrals
traderRouter.get(
  '/referrals',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('referral'),
  async (req: AuthenticatedRequest, res, next) => {
  try {
    const userId = req.user!.id;
    const botUsername = (process.env.TELEGRAM_BOT_USERNAME?.trim() || 'juraganfxvip_bot').replace(/^@+/, '');
    const shortName = process.env.TELEGRAM_MINI_APP_SHORT_NAME?.trim() || 'app';
    const referralUrl = `https://t.me/${botUsername}/${shortName}?startapp=ref_${req.user!.referralCode}`;
    const qrDataUrl = await QRCode.toDataURL(referralUrl, {
      color: { dark: '#D4AF37', light: '#080D15' },
      margin: 2,
      width: 240,
    });

    if (req.isDevPreview) {
      return res.json({
        referralCode: req.user!.referralCode,
        referralUrl,
        telegramConfigured: Boolean(process.env.TELEGRAM_BOT_USERNAME?.trim()),
        qrDataUrl,
        stats: {
          totalReferred: 0,
          verifiedReferred: 0,
          totalRewardUsd: '0.00',
        },
        referrals: [],
        rewards: [],
      });
    }

    const refs = await db
      .select()
      .from(referrals)
      .where(eq(referrals.referrerUserId, userId))
      .orderBy(desc(referrals.createdAt));

    const rewards = await db
      .select()
      .from(referralRewards)
      .where(eq(referralRewards.referrerUserId, userId))
      .orderBy(desc(referralRewards.createdAt));

    const totalRewardUsd = rewards.reduce(
      (sum, r) => (r.status === 'credited' ? sum + Number(r.rewardUsd) : sum),
      0
    );

    res.json({
      referralCode: req.user!.referralCode,
      referralUrl,
      telegramConfigured: Boolean(process.env.TELEGRAM_BOT_USERNAME?.trim()),
      qrDataUrl,
      stats: {
        totalReferred: refs.length,
        verifiedReferred: refs.filter((r) => r.status === 'verified').length,
        totalRewardUsd: totalRewardUsd.toFixed(2),
      },
      referrals: refs,
      rewards,
    });
  } catch (err) {
    next(err);
  }
});

// XAU live (harga asli) untuk Beranda/Terminal Mini App
traderRouter.get('/market/xau-live', requireUserAuth, async (req, res, next) => {
  try {
    const tf = String(req.query.tf || 'M5').toUpperCase();
    const data = await getXauLive(tf === 'M15' ? 'M15' : 'M5');
    res.set('Cache-Control', 'no-store');
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// Market Overview & Watchlists
traderRouter.get(
  '/market/overview',
  requireUserAuth,
  requireFeatureGate('signals_basic'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const overview = await getMarketOverviewQuotes();
      const watchlist = await db
        .select()
        .from(marketWatchlists)
        .where(eq(marketWatchlists.userId, req.user!.id));
      res.json({
        ...overview,
        favorites: watchlist.map((w) => w.symbol),
      });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get(
  '/market/candles',
  requireUserAuth,
  requireFeatureGate('signals_basic'),
  async (req, res, next) => {
    try {
      const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : 'EUR/USD';
      const data = await getMarketChartHistory(symbol);
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.post(
  '/market/watchlist/toggle',
  requireUserAuth,
  requireFeatureGate('signals_basic'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const { symbol } = z.object({ symbol: z.string().min(3).max(20) }).parse(req.body);
      const existing = await db
        .select()
        .from(marketWatchlists)
        .where(and(eq(marketWatchlists.userId, req.user!.id), eq(marketWatchlists.symbol, symbol)));
      if (existing.length > 0) {
        await db.delete(marketWatchlists).where(eq(marketWatchlists.id, existing[0].id));
        return res.json({ favorited: false, symbol });
      }
      await db.insert(marketWatchlists).values({ userId: req.user!.id, symbol });
      res.json({ favorited: true, symbol });
    } catch (err) {
      next(err);
    }
  }
);

// Signals & Quantitative Performance
traderRouter.get(
  '/signals',
  requireUserAuth,
  requireFeatureGate('signals_vip'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const snapshot = await resolveFeatureAccess(req);
      const effTier = await getUserEffectiveTier(db, req.user!.id);
      const vipSignalAccess = await hasActiveVipSignalAccess(db, req.user!.id);
      const userRank = effTier.rank;
      const vipSignalsMinRank = getTierRank(snapshot.gates.signals_vip.minTier);
      const exclusiveIndAllowed =
        snapshot.gates.exclusive_indicators.allowed || snapshot.isVipSuperAdmin;

      const instrument = typeof req.query.instrument === 'string' ? req.query.instrument.trim() : '';
      const timeframe = typeof req.query.timeframe === 'string' ? req.query.timeframe.trim().toUpperCase() : '';
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const rawBucket =
        typeof req.query.outcome === 'string' && req.query.outcome.trim()
          ? req.query.outcome.trim().toLowerCase()
          : typeof req.query.bucket === 'string'
          ? req.query.bucket.trim().toLowerCase()
          : 'all';
      const bucket = rawBucket;
      const reqLimit = Number(req.query.limit);
      const queryLimit =
        Number.isFinite(reqLimit) && reqLimit > 0
          ? Math.min(200, Math.round(reqLimit))
          : bucket === 'recent'
          ? 20
          : 100;

      await evaluateSignalLifecycleTick().catch(() => null);

      const conditions = [
        eq(tradingSignals.approvalStatus, 'approved'),
        eq(tradingSignals.instrument, 'XAU/USD'),
        inArray(tradingSignals.timeframe, [...SIGNAL_ALLOWED_TIMEFRAMES]),
      ];
      if (instrument) conditions.push(eq(tradingSignals.instrument, instrument));
      if (timeframe) conditions.push(eq(tradingSignals.timeframe, timeframe));
      if (status) {
        if (status === 'be_active') {
          conditions.push(inArray(tradingSignals.status, ['be_active', 'tp1_reached', 'tp2_reached']));
          conditions.push(isNull(tradingSignals.closedAt));
          conditions.push(inArray(tradingSignals.timeframe, [...SIGNAL_ALLOWED_TIMEFRAMES]));
        } else {
          conditions.push(eq(tradingSignals.status, status));
          if (status === 'active' || status === 'pending_entry') {
            conditions.push(isNull(tradingSignals.closedAt));
            conditions.push(inArray(tradingSignals.timeframe, [...SIGNAL_ALLOWED_TIMEFRAMES]));
          }
        }
      } else if (bucket === 'active') {
        conditions.push(inArray(tradingSignals.status, [...SIGNAL_OPEN_STATUSES]));
        conditions.push(isNull(tradingSignals.closedAt));
        conditions.push(inArray(tradingSignals.timeframe, [...SIGNAL_ALLOWED_TIMEFRAMES]));
      } else if (bucket === 'closed' || bucket === 'history') {
        conditions.push(
          or(
            isNotNull(tradingSignals.closedAt),
            inArray(tradingSignals.status, [
              'tp3_reached',
              'sl_reached',
              'break_even',
              'expired',
              'closed',
              'outcome_uncertain',
              'invalidated',
              'cancelled',
            ])
          )!
        );
      } else if (bucket === 'win') {
        conditions.push(
          or(
            eq(tradingSignals.status, 'tp3_reached'),
            and(
              inArray(tradingSignals.status, ['tp1_reached', 'tp2_reached']),
              isNotNull(tradingSignals.closedAt)
            ),
            and(eq(tradingSignals.status, 'closed'), gt(tradingSignals.realizedR, '0'))
          )!
        );
      } else if (bucket === 'loss') {
        conditions.push(
          or(
            eq(tradingSignals.status, 'sl_reached'),
            and(eq(tradingSignals.status, 'closed'), lt(tradingSignals.realizedR, '0'))
          )!
        );
      } else if (bucket === 'be') {
        conditions.push(
          or(
            eq(tradingSignals.status, 'break_even'),
            and(eq(tradingSignals.status, 'closed'), eq(tradingSignals.realizedR, '0'))
          )!
        );
      }

      const [list, marketHealth, scannerRows, allInstSpecs, riskSettingsRows, milestoneEvents, aiValRows, scannerTelemetry] = await Promise.all([
        db
          .select()
          .from(tradingSignals)
          .where(and(...conditions))
          .orderBy(desc(tradingSignals.publishedAt))
          .limit(queryLimit),
        getMarketFeedHealth(),
        getLatestScannerOverview({
          symbol: instrument || undefined,
          timeframe: timeframe || undefined,
        }),
        db
          .select({
            symbol: marketInstruments.symbol,
            decimals: marketInstruments.decimals,
            pointSize: marketInstruments.pointSize,
            tickSize: marketInstruments.tickSize,
            pipSize: marketInstruments.pipSize,
            contractSize: marketInstruments.contractSize,
            isEnabled: marketInstruments.isEnabled,
            providerSupported: marketInstruments.providerSupported,
            lastFetchedAt: marketInstruments.lastFetchedAt,
          })
          .from(marketInstruments),
        req.isDevPreview
          ? Promise.resolve([])
          : db
              .select()
              .from(userRiskSettings)
              .where(eq(userRiskSettings.userId, req.user!.id))
              .limit(1),
        getRecentSignalMilestoneEvents({ limit: 25, sinceHours: 48 }),
        db
          .select()
          .from(aiAnalysisRecords)
          .where(
            and(
              eq(aiAnalysisRecords.scope, 'signal_validation'),
              gte(aiAnalysisRecords.createdAt, new Date(Date.now() - 12 * 3600 * 1000))
            )
          )
          .orderBy(desc(aiAnalysisRecords.createdAt))
          .limit(40),
        getLastSignalScannerTelemetry(),
      ]);

      const riskRow = riskSettingsRows[0];
      const riskContext = riskRow
        ? {
            accountEquityUsd: Number(riskRow.accountEquityUsd),
            maxRiskPerTradePct: Number(riskRow.maxRiskPerTradePct),
          }
        : null;

      const enabledInsts = allInstSpecs.filter(
        (i) => i.isEnabled && i.providerSupported && isSignalPairAllowed(i.symbol)
      );
      const instDecimalsMap = new Map(allInstSpecs.map((i) => [i.symbol.toUpperCase(), i.decimals]));
      const instSpecMap = new Map(allInstSpecs.map((i) => [i.symbol.toUpperCase(), i]));

      const signalSymbols = Array.from(new Set(list.map((s) => s.instrument)));
      const liveQuotes =
        signalSymbols.length > 0
          ? await getRealTimeQuotesForSymbols(signalSymbols, { maxCacheAgeMs: 5_000 })
          : new Map();

      const tfSortRank = new Map<string, number>(SIGNAL_TIMEFRAME_ORDER.map((tf, i) => [tf, i]));
      const waitSetups = scannerRows
        .filter((r) => isSignalPairAllowed(r.symbol) && isSignalTimeframeAllowed(r.timeframe))
        .map((r) => {
          const ind = (r.indicatorsJson || {}) as Record<string, unknown>;
          return {
            symbol: r.symbol,
            timeframe: r.timeframe,
            decimals: typeof ind.decimals === 'number' ? ind.decimals : (instDecimalsMap.get(r.symbol.toUpperCase()) ?? 2),
            decision: String(ind.signalDecision || 'WAIT'),
            confidenceScore: r.strengthScore,
            price: r.price,
            trend: String(ind.trend || r.direction.toLowerCase()),
            reasons: Array.isArray(ind.reasons) ? (ind.reasons as string[]) : [],
            waitReasons: Array.isArray(ind.waitReasons) ? (ind.waitReasons as string[]) : [],
            invalidationConditions:
              typeof ind.invalidationConditions === 'string' ? ind.invalidationConditions : undefined,
            idealEntryZone: typeof ind.idealEntryZone === 'string' ? ind.idealEntryZone : undefined,
            scannedAt: r.scannedAt,
          };
        })
        .filter((item) => item.decision === 'WAIT')
        .sort((a, b) => {
          const ra = tfSortRank.get(a.timeframe.toUpperCase()) ?? 99;
          const rb = tfSortRank.get(b.timeframe.toUpperCase()) ?? 99;
          if (a.symbol !== b.symbol) return a.symbol.localeCompare(b.symbol);
          return ra - rb;
        });

      const latestInstFetchMs = enabledInsts
        .map((i) => (i.lastFetchedAt ? new Date(i.lastFetchedAt).getTime() : 0))
        .reduce((max, t) => Math.max(max, t), 0);
      const effectiveScannerTelemetry = {
        ...scannerTelemetry,
        lastPriceUpdateAt:
          scannerTelemetry.lastPriceUpdateAt ||
          (latestInstFetchMs > 0 ? new Date(latestInstFetchMs).toISOString() : null) ||
          marketHealth.lastUpdatedAt,
      };

      const recentEvents = milestoneEvents
        .filter((ev) => {
          const reqTier = ev.minMembershipTier || 'gold';
          const effectiveMinRank = Math.max(getTierRank(reqTier), vipSignalsMinRank, getTierRank('gold'));
          return (
            snapshot.isVipSuperAdmin ||
            userRank >= effectiveMinRank
          );
        })
        .map(({ minMembershipTier: _m, vipOnly: _v, ...rest }) => rest);

      const seenAiRejected = new Set<string>();
      const aiRejectedSetups = aiValRows
        .map((rec) => {
          const sj = (rec.structuredJson || {}) as Record<string, unknown>;
          const aiVal = String(sj.aiValidation || '').toUpperCase();
          const sym = typeof sj.instrument === 'string' ? sj.instrument : '';
          const tf = typeof sj.timeframe === 'string' ? sj.timeframe : '';
          const dir = typeof sj.direction === 'string' ? sj.direction : '';
          return {
            recordId: rec.id,
            symbol: sym,
            timeframe: tf,
            direction: dir,
            strategyCode: typeof sj.strategyCode === 'string' ? sj.strategyCode : 'multi_indicator',
            aiValidation: aiVal,
            aiMarketBias: typeof sj.aiMarketBias === 'string' ? sj.aiMarketBias : 'Neutral',
            aiConfidenceScore:
              typeof sj.aiConfidenceScore === 'number' ? sj.aiConfidenceScore : null,
            aiConfidenceFactors: Array.isArray(sj.aiConfidenceFactors) ? sj.aiConfidenceFactors : [],
            idealEntryZone: typeof sj.idealEntryZone === 'string' ? sj.idealEntryZone : null,
            supportingFactors: Array.isArray(sj.supportingFactors) ? (sj.supportingFactors as string[]) : [],
            invalidationConditions:
              typeof sj.invalidationConditions === 'string' ? sj.invalidationConditions : null,
            rejectionReason:
              typeof sj.rejectionReason === 'string' && sj.rejectionReason
                ? sj.rejectionReason
                : rec.summary,
            aiSummary: typeof sj.aiSummary === 'string' ? sj.aiSummary : rec.summary,
            mainRisks: Array.isArray(sj.mainRisks) ? (sj.mainRisks as string[]) : [],
            analyzedAt: rec.createdAt.toISOString(),
          };
        })
        .filter((item) => {
          if (!['REJECTED', 'WAITING', 'UNAVAILABLE'].includes(item.aiValidation)) return false;
          if (instrument && item.symbol.toUpperCase() !== instrument.toUpperCase()) return false;
          if (timeframe && item.timeframe.toUpperCase() !== timeframe.toUpperCase()) return false;
          const dedupKey = `${item.symbol}:${item.timeframe}:${item.direction}:${item.aiValidation}`;
          if (seenAiRejected.has(dedupKey)) return false;
          seenAiRejected.add(dedupKey);
          return Boolean(item.symbol);
        })
        .slice(0, 8);

      res.json({
        vipSignalAccess,
        effectiveTier: effTier.tier,
        marketHealth,
        scannerTelemetry: effectiveScannerTelemetry,
        availableInstruments:
          enabledInsts.length > 0 ? enabledInsts.map((i) => i.symbol) : [...SIGNAL_ALLOWED_PAIRS],
        waitSetups,
        aiRejectedSetups,
        recentEvents,
        signals: list.map((sig) => {
          const reqTier = sig.minMembershipTier || 'gold';
          const effectiveMinRank = Math.max(getTierRank(reqTier), vipSignalsMinRank, getTierRank('gold'));
          const unlocked =
            snapshot.isVipSuperAdmin ||
            userRank >= effectiveMinRank;
          const upperSym = sig.instrument.toUpperCase();
          const decimals = instDecimalsMap.get(upperSym) ?? 2;
          const sigInd = (sig.indicatorsJson || {}) as Record<string, unknown>;
          const aiMeta = (sigInd.aiMeta as SignalAiMetadata | undefined) ?? null;

          if (!unlocked) {
            return {
              ...sig,
              decimals,
              locked: true,
              entryRange: 'VIP ONLY',
              entryMin: null,
              entryMax: null,
              stopLoss: '••••',
              stopLossNum: null,
              tp1: '••••',
              tp1Num: null,
              tp2: null,
              tp2Num: null,
              tp3: null,
              tp3Num: null,
              indicatorsJson: null,
              marketStructureJson: null,
              supportingLevelsJson: null,
              confidenceReasonsJson: null,
              trendStrengthJson: null,
              aiMeta: null,
              entryPriceUsed: null,
              currentPrice: null,
              currentPriceSource: null,
              currentPriceAt: null,
              pipUnit: getSignalPipUnit(sig.instrument),
              runningPips: null,
              runningPnlPct: null,
              realizedPips: null,
              realizedPnlPct: null,
              realizedTargetLabel: null,
              tp1Hit: false,
              tp2Hit: false,
              tp3Hit: false,
              beActive: false,
              bePrice: null,
              beTriggerPrice: null,
              effectiveStopLoss: null,
              recommendedLot: null,
              lotRiskPct: 0.75,
              isLotEstimated: true,
              lotBasis: 'Estimasi (VIP terkunci)',
              durationMinutes: sig.durationMinutes ?? 0,
              maxDurationMinutes: getSignalMaxDurationMinutes(
                sig.instrument,
                typeof sigInd.exitPolicy === 'string' ? sigInd.exitPolicy : null
              ),
              displayStatus: formatSignalDisplayStatus(sig, false),
              analysis: 'Sinyal XAU khusus member VIP Gold ke atas.',
            };
          }

          const liveMetrics = computeSignalLiveMetrics(
            sig,
            liveQuotes.get(upperSym) ?? null,
            instSpecMap.get(upperSym) ?? null,
            riskContext
          );

          const entryTriggeredAt =
            typeof sigInd.entryTriggeredAt === 'string' && sigInd.entryTriggeredAt
              ? sigInd.entryTriggeredAt
              : sig.candleTime
              ? sig.candleTime.toISOString()
              : sig.publishedAt.toISOString();

          return {
            ...sig,
            decimals,
            locked: false,
            aiMeta,
            entryTriggeredAt,
            indicatorsJson: exclusiveIndAllowed ? sig.indicatorsJson : null,
            marketStructureJson: exclusiveIndAllowed ? sig.marketStructureJson : null,
            ...liveMetrics,
          };
        }),
      });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get('/public/signal-learning', async (_req, res) => {
  try {
    const status = await getLatestSignalLearningStatus();
    return res.json({ learning: status });
  } catch {
    return res.status(500).json({ error: 'Signal learning unavailable' });
  }
});

traderRouter.get(
  '/signals/performance',
  requireUserAuth,
  requireFeatureGate('signals_vip'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      await evaluateSignalLifecycleTick().catch(() => null);

      const instrument = 'XAU/USD';
      const timeframe =
        typeof req.query.timeframe === 'string' && ['M5', 'M15'].includes(req.query.timeframe.toUpperCase())
          ? req.query.timeframe.toUpperCase()
          : undefined;
      const strategyCode = typeof req.query.strategyCode === 'string' ? req.query.strategyCode : undefined;
      const format = typeof req.query.format === 'string' ? req.query.format : 'json';
      const perfSnapshot = await resolveFeatureAccess(req);
      const perfTier = await getUserEffectiveTier(db, req.user!.id);
      const perfVipMinRank = getTierRank(perfSnapshot.gates.signals_vip.minTier);
      const signalUnlocked = (sig: { vipOnly?: boolean | null; minMembershipTier?: string | null }) => {
        const reqTier = sig.minMembershipTier || 'gold';
        const minRank = Math.max(getTierRank(reqTier), perfVipMinRank, getTierRank('gold'));
        return perfSnapshot.isVipSuperAdmin || perfTier.rank >= minRank;
      };

      const [stats, aiEvaluation, instSpecs, riskRows] = await Promise.all([
        getSignalPerformanceMetrics({ instrument, timeframe, strategyCode }),
        getAiSignalValidationEvaluation({ instrument, timeframe }),
        db
          .select({
            symbol: marketInstruments.symbol,
            decimals: marketInstruments.decimals,
            pointSize: marketInstruments.pointSize,
            tickSize: marketInstruments.tickSize,
            pipSize: marketInstruments.pipSize,
            contractSize: marketInstruments.contractSize,
            sessionRule: marketInstruments.sessionRule,
          })
          .from(marketInstruments),
        req.isDevPreview
          ? Promise.resolve([])
          : db
              .select()
              .from(userRiskSettings)
              .where(eq(userRiskSettings.userId, req.user!.id))
              .limit(1),
      ]);

      const specMap = new Map(instSpecs.map((i) => [i.symbol.toUpperCase(), i]));

      if (format === 'csv') {
        const header = 'ID,Instrument,Direction,Timeframe,Strategy,Status,Entry,SL,TP1,TP2,TP3,ExitPrice,RealizedPnl,PnlUnit,RealizedR,MFE_R,MAE_R,DurationMin,PublishedAtWIB,EntryAtWIB,ClosedAtWIB';
        const rows = stats.signals.map((s) => {
          if (!signalUnlocked(s)) {
            return `${s.id},${s.instrument},${s.direction},${s.timeframe},${s.strategyCode || 'manual'},${s.status},"VIP ONLY",,,,,,,,,,,${s.durationMinutes ?? ''},"${formatSignalDateTimeWib(s.publishedAt)}","","${s.closedAt ? formatSignalDateTimeWib(s.closedAt) : ''}"`;
          }
          const m = computeSignalLiveMetrics(s, null, specMap.get(s.instrument.toUpperCase()) ?? null, null);
          const ind = (s.indicatorsJson || {}) as Record<string, unknown>;
          const entryAtIso =
            typeof ind.entryTriggeredAt === 'string'
              ? ind.entryTriggeredAt
              : s.candleTime
              ? s.candleTime.toISOString()
              : s.publishedAt.toISOString();
          return `${s.id},${s.instrument},${s.direction},${s.timeframe},${s.strategyCode || 'manual'},${s.status},"${s.entryRange}",${s.stopLoss},${s.tp1},${s.tp2 ?? ''},${s.tp3 ?? ''},${m.exitPriceUsed ?? ''},${m.realizedPips ?? ''},pips,${s.realizedR ?? ''},${s.mfeR ?? ''},${s.maeR ?? ''},${s.durationMinutes ?? ''},"${formatSignalDateTimeWib(s.publishedAt)}","${formatSignalDateTimeWib(entryAtIso)}","${s.closedAt ? formatSignalDateTimeWib(s.closedAt) : ''}"`;
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="juraganfx-signal-performance.csv"');
        return res.send([header, ...rows].join('\n'));
      }

      const riskRow = riskRows[0];
      const riskContext = riskRow
        ? {
            accountEquityUsd: Number(riskRow.accountEquityUsd),
            maxRiskPerTradePct: Number(riskRow.maxRiskPerTradePct),
          }
        : null;
      const syms = Array.from(new Set(stats.signals.map((s) => s.instrument)));
      const [quotes, scannerTelemetry, marketHealth] = await Promise.all([
        syms.length > 0
          ? getRealTimeQuotesForSymbols(syms, { maxCacheAgeMs: 5_000 })
          : Promise.resolve(new Map()),
        getLastSignalScannerTelemetry(),
        getMarketFeedHealth(),
      ]);

      const enrichedSignals = stats.signals.map((sig) => {
        if (!signalUnlocked(sig)) {
          return {
            ...sig,
            locked: true,
            entryRange: 'VIP ONLY',
            entryMin: null, entryMax: null,
            stopLoss: '••••', tp1: '••••', tp2: null, tp3: null,
            indicatorsJson: null, marketStructureJson: null,
            supportingLevelsJson: null, confidenceReasonsJson: null, trendStrengthJson: null,
            aiMeta: null, entryTriggeredAt: sig.publishedAt.toISOString(),
          };
        }
        const upperSym = sig.instrument.toUpperCase();
        const sigInd = (sig.indicatorsJson || {}) as Record<string, unknown>;
        const aiMeta = (sigInd.aiMeta as SignalAiMetadata | undefined) ?? null;
        const metrics = computeSignalLiveMetrics(
          sig,
          quotes.get(upperSym) ?? null,
          specMap.get(upperSym) ?? null,
          riskContext
        );
        const entryTriggeredAt =
          typeof sigInd.entryTriggeredAt === 'string' && sigInd.entryTriggeredAt
            ? sigInd.entryTriggeredAt
            : sig.candleTime
            ? sig.candleTime.toISOString()
            : sig.publishedAt.toISOString();
        return {
          ...sig,
          aiMeta,
          entryTriggeredAt,
          ...metrics,
        };
      });

      const sessionStatus: Record<string, { open: boolean; rule: string }> = {};
      for (const row of instSpecs) {
        const rule = row.sessionRule || '24_7';
        sessionStatus[row.symbol.toUpperCase()] = { open: isMarketSessionOpen(rule), rule };
      }

      res.json({
        ...stripWinRateFields(stats),
        aiEvaluation: stripWinRateFields(aiEvaluation),
        scannerTelemetry,
        marketHealth,
        sessionStatus,
        signals: enrichedSignals,
      });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get(
  '/signals/ai-summary',
  requireUserAuth,
  requireFeatureGate('signals_vip'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const rawInst = typeof req.query.instrument === 'string' ? req.query.instrument.trim().toUpperCase() : 'XAU/USD';
      const instrument = 'XAU/USD'; void rawInst;
      const language = req.query.lang === 'en' ? 'en' : 'id';
      const summary = await getOrRefreshPairAiMarketSummary({
        userId: req.user!.id,
        instrument,
        language,
        forceRefresh: false,
      });
      res.json(summary);
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.post(
  '/signals/ai-summary/refresh',
  requireUserAuth,
  requireFeatureGate('signals_vip'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Mode preview tidak dapat memicu analisis AI manual.' });
      }
      const input = z
        .object({
          instrument: z.enum(['XAU/USD']).default('XAU/USD'),
          language: z.enum(['id', 'en']).default('id'),
        })
        .parse(req.body || {});
      const summary = await getOrRefreshPairAiMarketSummary({
        userId: req.user!.id,
        instrument: input.instrument,
        language: input.language,
        forceRefresh: true,
      });
      res.json(summary);
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get(
  '/signals/ai-evaluation',
  requireUserAuth,
  requireFeatureGate('signals_vip'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const instrument =
        typeof req.query.instrument === 'string' && req.query.instrument.trim()
          ? req.query.instrument.trim()
          : undefined;
      const timeframe =
        typeof req.query.timeframe === 'string' && req.query.timeframe.trim()
          ? req.query.timeframe.trim().toUpperCase()
          : undefined;
      const evaluation = await getAiSignalValidationEvaluation({ instrument, timeframe });
      res.json(stripWinRateFields(evaluation));
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get(
  '/signals/:id/chart',
  requireUserAuth,
  requireFeatureGate('signals_vip'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const signalId = Number(req.params.id);
      const [sig] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, signalId));
      if (!sig || sig.approvalStatus !== 'approved') {
        return res.status(404).json({ error: 'Signal not found' });
      }

      const snapshot = await resolveFeatureAccess(req);
      const effTier = await getUserEffectiveTier(db, req.user!.id);
      const reqTier = sig.minMembershipTier || 'gold';
      const effectiveMinRank = Math.max(
        getTierRank(reqTier),
        getTierRank(snapshot.gates.signals_vip.minTier),
        getTierRank('gold')
      );
      const unlocked =
        snapshot.isVipSuperAdmin ||
        effTier.rank >= effectiveMinRank;

      if (!unlocked) {
        return res.status(403).json({
          error: `Signal chart requires ${reqTier.toUpperCase()} VIP membership.`,
          code: 'MEMBERSHIP_TIER_REQUIRED',
          minTier: reqTier,
          currentTier: effTier.tier,
        });
      }

      const [instRow] = await db
        .select({
          symbol: marketInstruments.symbol,
          decimals: marketInstruments.decimals,
          pointSize: marketInstruments.pointSize,
          tickSize: marketInstruments.tickSize,
          pipSize: marketInstruments.pipSize,
          contractSize: marketInstruments.contractSize,
        })
        .from(marketInstruments)
        .where(eq(marketInstruments.symbol, sig.instrument))
        .limit(1);
      const requestedTf = typeof req.query.timeframe === 'string' ? req.query.timeframe.toUpperCase() : '';
      const chartTf = (['M5', 'M15'].includes(requestedTf) ? requestedTf : ['M5','M15'].includes(sig.timeframe) ? sig.timeframe : 'M5') as SupportedTimeframe;
      const [candleRes, liveQuoteMap, riskRows] = await Promise.all([
        getStoredCandles(sig.instrument, chartTf, 200),
        getRealTimeQuotesForSymbols([sig.instrument], { maxCacheAgeMs: 5_000 }),
        req.isDevPreview
          ? Promise.resolve([])
          : db
              .select()
              .from(userRiskSettings)
              .where(eq(userRiskSettings.userId, req.user!.id))
              .limit(1),
      ]);
      const overlays = candleRes.bars.length >= 20 ? computeIndicatorSeries(candleRes.bars) : null;
      const sigInd = (sig.indicatorsJson || {}) as Record<string, unknown>;
      const riskRow = riskRows[0];
      const riskCtx = riskRow
        ? {
            accountEquityUsd: Number(riskRow.accountEquityUsd),
            maxRiskPerTradePct: Number(riskRow.maxRiskPerTradePct),
          }
        : null;
      const liveMetrics = computeSignalLiveMetrics(
        sig,
        liveQuoteMap.get(sig.instrument.toUpperCase()) ?? null,
        instRow ?? null,
        riskCtx
      );
      const entryTriggeredAt =
        typeof sigInd.entryTriggeredAt === 'string' && sigInd.entryTriggeredAt
          ? sigInd.entryTriggeredAt
          : sig.candleTime
          ? sig.candleTime.toISOString()
          : sig.publishedAt.toISOString();
      res.json({
        signal: {
          ...sig,
          decimals: instRow?.decimals ?? 2,
          locked: false,
          aiMeta: (sigInd.aiMeta as SignalAiMetadata | undefined) ?? null,
          entryTriggeredAt,
          ...liveMetrics,
        },
        decimals: instRow?.decimals ?? 2,
        timeframe: chartTf,
        source: candleRes.source,
        isStale: candleRes.validation.isStale,
        lastCandleAt: candleRes.validation.lastCandleAt,
        reason: candleRes.validation.reason,
        overlays,
        candles: candleRes.bars.map((b) => ({
          time: b.time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume ?? 0,
        })),
      });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.get(
  '/signals/:id/history',
  requireUserAuth,
  requireFeatureGate('signals_vip'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const signalId = Number(req.params.id);
      const [sig] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, signalId));
      if (!sig || sig.approvalStatus !== 'approved') {
        return res.status(404).json({ error: 'Signal not found' });
      }
      const snapshot = await resolveFeatureAccess(req);
      const effTier = await getUserEffectiveTier(db, req.user!.id);
      const reqTier = sig.minMembershipTier || 'gold';
      const minRank = Math.max(
        getTierRank(reqTier),
        getTierRank(snapshot.gates.signals_vip.minTier),
        getTierRank('gold')
      );
      const unlocked = snapshot.isVipSuperAdmin || effTier.rank >= minRank;
      if (!unlocked) {
        return res.status(403).json({ error: 'Riwayat sinyal ini khusus member VIP tier lebih tinggi.' });
      }
      const history = await db
        .select()
        .from(signalHistory)
        .where(eq(signalHistory.signalId, signalId))
        .orderBy(desc(signalHistory.createdAt));
      res.json({ history });
    } catch (err) {
      next(err);
    }
  }
);

// Economic Calendar
traderRouter.get('/economic-calendar', requireUserAuth, requireFeatureGate('news_analyzer'), async (_req, res, next) => {
  try {
    const events = await db
      .select()
      .from(economicEvents)
      .orderBy(economicEvents.eventTime)
      .limit(100);
    res.json({
      events,
      providerConfigured: true,
      widgetProvider: 'tradingview',
      requiresApiKey: false,
    });
  } catch (err) {
    next(err);
  }
});

// Academy
traderRouter.get('/academy', requireUserAuth, requireFeatureGate('vip_community'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const cats = await db.select().from(articleCategories).orderBy(articleCategories.sortOrder);
    const arts = await db
      .select()
      .from(articles)
      .where(eq(articles.status, 'published'))
      .orderBy(desc(articles.isFeatured), desc(articles.publishedAt));
    const userBookmarks = await db
      .select()
      .from(bookmarks)
      .where(eq(bookmarks.userId, req.user!.id));
    res.json({ categories: cats, articles: arts, bookmarks: userBookmarks });
  } catch (err) {
    next(err);
  }
});

traderRouter.post('/academy/articles/:id/bookmark', requireUserAuth, requireFeatureGate('vip_community'), async (req: AuthenticatedRequest, res, next) => {
  try {
    const articleId = Number(req.params.id);
    const { progressPct } = z.object({ progressPct: z.number().int().min(0).max(100).optional() }).parse(req.body || {});
    const existing = await db
      .select()
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, req.user!.id), eq(bookmarks.articleId, articleId)));

    if (existing.length > 0 && progressPct === undefined) {
      await db.delete(bookmarks).where(eq(bookmarks.id, existing[0].id));
      return res.json({ bookmarked: false });
    }
    if (existing.length > 0) {
      const [updated] = await db
        .update(bookmarks)
        .set({ progressPct: progressPct ?? existing[0].progressPct, updatedAt: new Date() })
        .where(eq(bookmarks.id, existing[0].id))
        .returning();
      return res.json({ bookmarked: true, bookmark: updated });
    }
    const [created] = await db
      .insert(bookmarks)
      .values({ userId: req.user!.id, articleId, progressPct: progressPct ?? 0 })
      .returning();
    res.json({ bookmarked: true, bookmark: created });
  } catch (err) {
    next(err);
  }
});

// Promotions, Memberships, Leaderboard
traderRouter.get('/promotions', requireUserAuth, async (_req, res, next) => {
  try {
    const rows = await db
      .select()
      .from(promotions)
      .where(eq(promotions.isActive, true))
      .orderBy(desc(promotions.createdAt));
    const now = new Date();
    const list = rows.filter((p) => !p.expiresAt || p.expiresAt > now);
    res.json({ promotions: list });
  } catch (err) {
    next(err);
  }
});

traderRouter.get('/memberships', requireUserAuth, async (_req, res, next) => {
  try {
    const list = await db.select().from(memberships).where(eq(memberships.isActive, true)).orderBy(memberships.rank);
    res.json({ memberships: list.map((t) => sanitizeMembership(t as unknown as Record<string, unknown>)) });
  } catch (err) {
    next(err);
  }
});

traderRouter.get(
  '/leaderboard',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('cashback'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.json({ leaderboard: [] });
      }
    // Verified leaderboard aggregated strictly from real cashback_transactions
    const rows = await db
      .select({
        userId: cashbackTransactions.userId,
        totalLots: sql<string>`COALESCE(SUM(${cashbackTransactions.volumeLots}), 0)`,
        totalCashback: sql<string>`COALESCE(SUM(${cashbackTransactions.cashbackUsd}), 0)`,
      })
      .from(cashbackTransactions)
      .where(eq(cashbackTransactions.status, 'available'))
      .groupBy(cashbackTransactions.userId)
      .orderBy(desc(sql`SUM(${cashbackTransactions.cashbackUsd})`))
      .limit(20);

    const allUsers = await db.select().from(users);
    const userMap = new Map(allUsers.map((u) => [u.id, u]));

    const entries = rows.map((r, idx) => {
      const u = userMap.get(r.userId);
      const maskedName = u
        ? `${u.firstName.slice(0, 2)}***${u.lastName ? u.lastName.slice(0, 1) : ''}`
        : `Trader #${r.userId}`;
      return {
        rank: idx + 1,
        displayName: maskedName,
        totalLots: Number(r.totalLots).toFixed(2),
        totalCashbackUsd: Number(r.totalCashback).toFixed(2),
      };
    });

    res.json({ leaderboard: entries });
  } catch (err) {
    next(err);
  }
});

// Notifications
traderRouter.get('/notifications', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(notifications)
      .where(or(eq(notifications.userId, req.user!.id), isNull(notifications.userId)))
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    const reads = await db.select().from(notificationReads).where(eq(notificationReads.userId, req.user!.id));
    const readIds = new Set(reads.map((r) => r.notificationId));
    res.json({ notifications: rows.map((n) => ({ ...n, isRead: n.isRead || readIds.has(n.id) })) });
  } catch (err) {
    next(err);
  }
});

traderRouter.post('/notifications/:id/read', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const [row] = await db.select().from(notifications).where(eq(notifications.id, id));
    if (!row || (row.userId !== null && row.userId !== req.user!.id)) {
      return res.status(404).json({ error: 'Notifikasi tidak ditemukan' });
    }
    if (row.userId === null) {
      await db.insert(notificationReads)
        .values({ userId: req.user!.id, notificationId: id })
        .onConflictDoNothing();
    } else {
      await db
        .update(notifications)
        .set({ isRead: true })
        .where(and(eq(notifications.id, id), eq(notifications.userId, req.user!.id)));
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Support Tickets
traderRouter.get('/support/tickets', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const tickets = await db
      .select()
      .from(supportTickets)
      .where(eq(supportTickets.userId, req.user!.id))
      .orderBy(desc(supportTickets.updatedAt));
    const [supportHandle] = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'telegram_support_handle'));
    res.json({ tickets, telegramSupportHandle: supportHandle?.value || '@JuraganFXSupport' });
  } catch (err) {
    next(err);
  }
});

const createTicketSchema = z.object({
  category: z.string().trim().min(2).max(50),
  subject: z.string().trim().min(3).max(140),
  message: z.string().trim().min(3).max(4000),
  attachmentUrl: z
    .string()
    .max(1_500_000)
    .refine(
      (v) => !v || /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
      'Attachment must be a valid PNG, JPEG, or WebP image'
    )
    .optional(),
});

traderRouter.post('/support/tickets', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = createTicketSchema.parse(req.body);
    const created = await db.transaction(async (tx) => {
      const [ticket] = await tx
        .insert(supportTickets)
        .values({
          userId: req.user!.id,
          category: input.category,
          subject: input.subject,
          status: 'open',
        })
        .returning();

      await tx.insert(supportMessages).values({
        ticketId: ticket.id,
        senderType: 'user',
        senderId: req.user!.id,
        message: input.message,
        attachmentUrl: input.attachmentUrl || null,
      });

      return ticket;
    });
    res.status(201).json({ ticket: created });
  } catch (err) {
    next(err);
  }
});

traderRouter.get('/support/tickets/:id', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const [ticket] = await db.select().from(supportTickets).where(eq(supportTickets.id, id));
    if (!ticket || ticket.userId !== req.user!.id) {
      return res.status(404).json({ error: 'Support ticket not found' });
    }
    const messages = await db
      .select()
      .from(supportMessages)
      .where(eq(supportMessages.ticketId, id))
      .orderBy(supportMessages.createdAt);
    res.json({ ticket, messages });
  } catch (err) {
    next(err);
  }
});

traderRouter.post('/support/tickets/:id/messages', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const id = Number(req.params.id);
    const [ticket] = await db.select().from(supportTickets).where(eq(supportTickets.id, id));
    if (!ticket || ticket.userId !== req.user!.id) {
      return res.status(404).json({ error: 'Support ticket not found' });
    }
    const input = z
      .object({
        message: z.string().trim().min(1).max(4000),
        attachmentUrl: z
          .string()
          .max(1_500_000)
          .refine(
            (v) => !v || /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
            'Invalid image attachment'
          )
          .optional(),
      })
      .parse(req.body);

    const [msg] = await db
      .insert(supportMessages)
      .values({
        ticketId: id,
        senderType: 'user',
        senderId: req.user!.id,
        message: input.message,
        attachmentUrl: input.attachmentUrl || null,
      })
      .returning();

    await db
      .update(supportTickets)
      .set({ status: 'open', updatedAt: new Date() })
      .where(eq(supportTickets.id, id));

    res.status(201).json({ message: msg });
  } catch (err) {
    next(err);
  }
});

// Profile & Preferences
const prefSchema = z.object({
  language: z.enum(['id', 'en']).optional(),
  currency: z.enum(['USD', 'IDR']).optional(),
  hideBalances: z.boolean().optional(),
  notifyRebate: z.boolean().optional(),
  notifyWithdrawal: z.boolean().optional(),
  notifyReferral: z.boolean().optional(),
  notifySignals: z.boolean().optional(),
  notifyAnnouncements: z.boolean().optional(),
  notifyEconomic: z.boolean().optional(),
  signalAlertOptIn: z.boolean().optional(),
});

traderRouter.patch('/profile/preferences', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = prefSchema.parse(req.body);
    if (input.signalAlertOptIn === true && !(await hasActiveVipSignalAccess(db, req.user!.id))) {
      return res.status(403).json({ error: 'Alert sinyal khusus VIP Gold ke atas' });
    }
    const [updated] = await db
      .insert(userPreferences)
      .values({ userId: req.user!.id, ...input, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: { ...input, updatedAt: new Date() },
      })
      .returning();
    res.json({ preferences: updated });
  } catch (err) {
    next(err);
  }
});

const contactSchema = z.object({
  email: z.string().trim().email().max(160).optional().or(z.literal('')),
  phone: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{6,24}$/, 'Format nomor telepon tidak valid')
    .optional()
    .or(z.literal('')),
});

traderRouter.patch('/profile/contact', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.isDevPreview) {
      return res.status(403).json({ error: 'Preview mode cannot persist account contact changes.' });
    }
    const input = contactSchema.parse(req.body);
    const nextEmail = input.email ? input.email.trim().toLowerCase() : null;
    const nextPhone = input.phone ? input.phone.trim() : null;

    if (nextEmail) {
      const existing = await db.select().from(users).where(eq(users.email, nextEmail));
      if (existing.some((u) => u.id !== req.user!.id)) {
        return res.status(409).json({ error: 'Email sudah digunakan oleh akun lain' });
      }
    }

    const [updated] = await db
      .update(users)
      .set({
        email: nextEmail,
        phone: nextPhone,
        updatedAt: new Date(),
      })
      .where(eq(users.id, req.user!.id))
      .returning();

    res.json({
      user: {
        id: updated.id,
        email: updated.email,
        phone: updated.phone,
      },
    });
  } catch (err) {
    next(err);
  }
});

traderRouter.post('/profile/deletion-request', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    await db
      .update(users)
      .set({ deletionRequestedAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, req.user!.id));
    res.json({ ok: true, message: 'Account deletion request recorded for compliance review.' });
  } catch (err) {
    next(err);
  }
});

// VIP Membership & Gamification Rewards Center (IB verification only; paid QRIS purchase removed)
traderRouter.get('/vip', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const featureAccess = await resolveFeatureAccess(req);
    const summary = await getUserVipSummary(db, req.user!.id);
    const vipSignalAccess = await hasActiveVipSignalAccess(db, req.user!.id);
    res.json({ ...summary, vipSignalAccess, featureAccess });
  } catch (err) {
    next(err);
  }
});

traderRouter.get(
  '/vip/upgrade-options',
  requireUserAuth,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const data = await getUserVipUpgradeState(req.user!.id);
      res.json(stripQrisDeep(data));
    } catch (err) {
      next(err);
    }
  }
);

const PAID_VIP_REMOVED =
  'Pembelian VIP berbayar sudah dihapus. VIP didapat lewat pendaftaran IB dan verifikasi akun broker.';
traderRouter.post('/vip/qris-orders', requireUserAuth, (_req, res) => {
  res.status(410).json({ error: PAID_VIP_REMOVED });
});
traderRouter.post('/vip/qris-orders/:id/confirm', requireUserAuth, (_req, res) => {
  res.status(410).json({ error: PAID_VIP_REMOVED });
});
traderRouter.post('/vip/qris-orders/:id/cancel', requireUserAuth, (_req, res) => {
  res.status(410).json({ error: PAID_VIP_REMOVED });
});
traderRouter.post('/vip/qris-webhook', (_req, res) => {
  res.status(410).json({ error: PAID_VIP_REMOVED });
});

traderRouter.get(
  '/rewards',
  requireUserAuth,
  requireFeatureGate('rewards_loyalty'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const overview = await getRewardsOverview(db, req.user!.id);
      res.json(overview);
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.post(
  '/rewards/checkin',
  requireUserAuth,
  requireFeatureGate('rewards_loyalty'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot modify reward balances.' });
      }
      const result = await performDailyCheckin(req.user!.id);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.post(
  '/rewards/missions/:code/track-share',
  requireUserAuth,
  requireFeatureGate('rewards_loyalty'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot modify mission progress.' });
      }
      const overview = await trackShareMission(req.user!.id, String(req.params.code));
      res.json({ overview });
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.post(
  '/rewards/missions/:code/claim',
  requireUserAuth,
  requireFeatureGate('rewards_loyalty'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot claim rewards.' });
      }
      const result = await claimMissionReward(req.user!.id, String(req.params.code));
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

traderRouter.post(
  '/rewards/store/redeem',
  requireUserAuth,
  requireFeatureGate('rewards_loyalty'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot redeem rewards or credit USD balance.' });
      }
      const { itemId } = z.object({ itemId: z.number().int().positive() }).parse(req.body);
      const result = await redeemStoreItem(req.user!.id, itemId);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
);

