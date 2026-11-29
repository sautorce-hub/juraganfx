import { Router } from 'express';
import { and, desc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  appSettings,
  economicEvents,
  marketAlerts,
  marketInstruments,
  marketScannerResults,
  rewardRedemptions,
  tradingJournalEntries,
} from '../../db/schema.ts';
import {
  AuthenticatedRequest,
  requireFeatureGate,
  requireUserAuth,
  requireVerifiedIb,
  resolveFeatureAccess,
} from '../middleware/auth.ts';
import {
  generateJournalAiReview,
  generateMarketOutlook,
  logPipelineEvent,
  MarketInstrumentInput,
} from '../services/aiAnalysis.ts';
import {
  createExpiringCommunityInvite,
  getCommunitiesForUser,
} from '../services/community.ts';
import {
  cancelAndRefundRedemption,
  completeArticleReading,
  submitEducationalQuiz,
} from '../services/gamification.ts';
import { getLatestScannerOverview } from '../services/marketScanner.ts';
import { getMarketOverviewQuotes } from '../services/marketData.ts';
import {
  fetchAndSyncPublicMacroCalendar,
  fetchOfficialCentralBankNews,
  getNewsAnalyzerOverview,
  NewsRangeFilter,
} from '../services/newsAnalyzer.ts';
import { computeIndicatorSeries, computeIndicatorSnapshot } from '../services/indicators.ts';
import {
  fetchCandlesFromProvider,
  getMarketFeedHealth,
  getStoredCandles,
  persistMarketCandles,
  SupportedTimeframe,
} from '../services/ohlcvProvider.ts';
import { analyzeMultiIndicatorSetup } from '../services/signalEngine.ts';
import {
  acknowledgeRiskAlert,
  createJournalEntry,
  getAndEvaluateRiskGuardian,
  getUserJournalDashboard,
  parseAndImportJournalFile,
  updateRiskSettings,
} from '../services/tradingJournal.ts';
import {
  deleteVipChatMessage,
  getVipChatRoomsForUser,
  getVipRoomMessages,
  postVipChatMessage,
} from '../services/vipChat.ts';

export const vipIntelligenceRouter = Router();

// 1. Market Scanner & Custom Watchlist Alerts (dynamic minTier from PostgreSQL)
vipIntelligenceRouter.get(
  '/scanner',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('market_scanner'),
  async (req, res, next) => {
    try {
      const symbol = typeof req.query.instrument === 'string' ? req.query.instrument : undefined;
      const timeframe = typeof req.query.timeframe === 'string' ? req.query.timeframe : undefined;
      const [rows, marketHealth] = await Promise.all([
        getLatestScannerOverview({ symbol, timeframe }),
        getMarketFeedHealth(),
      ]);
      const results = rows.map((r) => {
        const ind = (r.indicatorsJson || {}) as Record<string, unknown>;
        const supports = Array.isArray(ind.supportLevels) ? (ind.supportLevels as number[]) : [];
        const resistances = Array.isArray(ind.resistanceLevels) ? (ind.resistanceLevels as number[]) : [];
        return {
          id: r.id,
          instrument: r.symbol,
          timeframe: r.timeframe,
          price: r.price,
          trendState: String(ind.trend || r.direction.toLowerCase()),
          setupType: r.setupType,
          bias: r.direction.toLowerCase(),
          signalDecision: String(ind.signalDecision || 'WAIT'),
          confluenceScore: r.strengthScore,
          rsiValue: ind.rsi14 !== undefined && ind.rsi14 !== null ? Number(ind.rsi14).toFixed(2) : null,
          adxValue: ind.adx !== undefined && ind.adx !== null ? Number(ind.adx).toFixed(2) : null,
          atrValue: ind.atr !== undefined && ind.atr !== null ? Number(ind.atr).toFixed(2) : null,
          volatilityState: r.setupType.includes('volatility') ? r.setupType : 'normal',
          nearestSupport: supports.length > 0 ? String(supports[supports.length - 1]) : null,
          nearestResistance: resistances.length > 0 ? String(resistances[resistances.length - 1]) : null,
          reasons: Array.isArray(ind.reasons) ? ind.reasons : [],
          isStale: Boolean(ind.isStale),
          lastCandleAt: ind.lastCandleAt || null,
          summary: r.summary,
          scannedAt: r.scannedAt,
        };
      });
      res.json({ results, marketHealth });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.get(
  '/alerts',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('market_scanner'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const rows = await db
        .select()
        .from(marketAlerts)
        .where(eq(marketAlerts.userId, req.user!.id))
        .orderBy(desc(marketAlerts.createdAt))
        .limit(50);
      res.json({
        alerts: rows.map((a) => ({
          id: a.id,
          instrument: a.symbol,
          timeframe: 'H1',
          conditionType: a.conditionType,
          thresholdValue: a.targetValue || '0',
          isActive: a.isActive,
          lastTriggeredAt: a.triggeredAt,
        })),
      });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/alerts',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('market_scanner'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot create live alerts.' });
      }
      const input = z
        .object({
          instrument: z.string().min(3).max(20),
          timeframe: z.string().min(2).max(10).default('H1'),
          conditionType: z.enum([
            'price_above',
            'price_below',
            'rsi_overbought',
            'rsi_oversold',
            'breakout',
            'rsi_extreme',
            'scanner_setup',
          ]),
          thresholdValue: z.string().regex(/^\d+(\.\d{1,6})?$/),
        })
        .parse(req.body);

      const normalizedCondition =
        input.conditionType === 'rsi_overbought' || input.conditionType === 'rsi_oversold'
          ? 'rsi_extreme'
          : input.conditionType === 'breakout'
          ? 'scanner_setup'
          : input.conditionType;

      const [created] = await db
        .insert(marketAlerts)
        .values({
          userId: req.user!.id,
          symbol: input.instrument.toUpperCase(),
          conditionType: normalizedCondition,
          targetValue: input.thresholdValue,
          isActive: true,
        })
        .returning();
      res.status(201).json({
        alert: {
          id: created.id,
          instrument: created.symbol,
          timeframe: input.timeframe,
          conditionType: created.conditionType,
          thresholdValue: created.targetValue || '0',
          isActive: created.isActive,
          lastTriggeredAt: created.triggeredAt,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.delete(
  '/alerts/:id',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('market_scanner'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      await db
        .delete(marketAlerts)
        .where(and(eq(marketAlerts.id, id), eq(marketAlerts.userId, req.user!.id)));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 2. AI Market Analysis & News Analyzer
async function buildAndRunMarketOutlook(
  userId: number,
  instrument?: string,
  timeframe: SupportedTimeframe = 'H4',
  endpoint = '/api/ai-analysis/outlook'
) {
  const startMs = Date.now();
  const isDefaultTestEnv =
    process.env.TEST_USE_MEMORY_DB === 'true' && process.env.ENABLE_LIVE_FEEDS_IN_TEST !== 'true';

  const insts = await db.select().from(marketInstruments).where(eq(marketInstruments.isEnabled, true));
  const filteredInsts = instrument
    ? insts.filter((i) => i.symbol.toUpperCase() === instrument.toUpperCase())
    : insts.slice(0, 8);

  const scannerRows = await db
    .select()
    .from(marketScannerResults)
    .orderBy(desc(marketScannerResults.scannedAt))
    .limit(60);

  const instrumentsSummary: MarketInstrumentInput[] = [];
  for (const inst of filteredInsts) {
    let { bars, source, fetchedAt } = await getStoredCandles(inst.symbol, timeframe, 120);
    if (bars.length < 30 && !isDefaultTestEnv && ['XAU/USD', 'BTC/USD', 'ETH/USD'].includes(inst.symbol)) {
      try {
        const fetched = await fetchCandlesFromProvider(inst.symbol, timeframe, 120);
        if (fetched.available && fetched.bars.length >= 30) {
          await persistMarketCandles(inst.symbol, timeframe, fetched.bars, fetched.source);
          bars = fetched.bars;
          source = fetched.source;
          fetchedAt = new Date().toISOString();
        }
      } catch {
        // Proceed with DB fallback
      }
    }

    const snap = bars.length >= 30 ? computeIndicatorSnapshot(bars) : null;
    const exactMatch = scannerRows.find((r) => r.symbol === inst.symbol && r.timeframe === timeframe);
    const anyMatch = exactMatch || scannerRows.find((r) => r.symbol === inst.symbol);
    const ind = (anyMatch?.indicatorsJson || {}) as Record<string, unknown>;

    const price = snap
      ? snap.lastClose.toFixed(inst.decimals)
      : inst.lastPrice || (anyMatch?.price ? String(anyMatch.price) : null);

    instrumentsSummary.push({
      symbol: inst.symbol,
      price,
      trend: snap
        ? snap.marketStructure.trend
        : anyMatch
        ? anyMatch.direction.toLowerCase()
        : undefined,
      rsi14:
        snap?.rsi14 !== null && snap?.rsi14 !== undefined
          ? Number(snap.rsi14.toFixed(2))
          : ind.rsi14 !== undefined && ind.rsi14 !== null
          ? Number(ind.rsi14)
          : null,
      adx14:
        snap?.adx14
          ? Number(snap.adx14.adx.toFixed(2))
          : ind.adx14 !== undefined && ind.adx14 !== null
          ? Number(ind.adx14)
          : null,
      atr14:
        snap?.atr14 !== null && snap?.atr14 !== undefined
          ? Number(snap.atr14.toFixed(inst.decimals))
          : ind.atr14 !== undefined && ind.atr14 !== null
          ? Number(ind.atr14)
          : null,
      atrPct:
        snap?.atrPct !== null && snap?.atrPct !== undefined
          ? Number(snap.atrPct.toFixed(2))
          : null,
      ema20: snap?.ema20 !== null && snap?.ema20 !== undefined ? Number(snap.ema20.toFixed(inst.decimals)) : null,
      ema50: snap?.ema50 !== null && snap?.ema50 !== undefined ? Number(snap.ema50.toFixed(inst.decimals)) : null,
      ema200: snap?.ema200 !== null && snap?.ema200 !== undefined ? Number(snap.ema200.toFixed(inst.decimals)) : null,
      support: snap?.supportLevels[0] ? Number(snap.supportLevels[0].toFixed(inst.decimals)) : null,
      resistance: snap?.resistanceLevels[0] ? Number(snap.resistanceLevels[0].toFixed(inst.decimals)) : null,
      candlesCount: bars.length,
      setupSummary: snap?.strengthAnalysis.summary || anyMatch?.summary,
      source: bars.length > 0 ? source : inst.source,
      timestamp: fetchedAt || (inst.lastFetchedAt ? inst.lastFetchedAt.toISOString() : null),
    });
  }

  // Hydrate missing spot prices from verified public/configured quote feeds if needed
  const missingQuotes = instrumentsSummary.every((i) => i.price === null);
  if (missingQuotes && instrumentsSummary.length > 0 && !isDefaultTestEnv) {
    try {
      const overview = await getMarketOverviewQuotes();
      for (const item of instrumentsSummary) {
        const q = overview.quotes.find((m) => m.symbol === item.symbol);
        if (q?.price) {
          item.price = q.price;
          item.source = q.source;
          item.timestamp = q.timestamp;
        }
      }
    } catch {
      // Leave null if external feed unreachable
    }
  }

  const [, cbNews] = await Promise.all([
    fetchAndSyncPublicMacroCalendar({ forceRefresh: false }),
    fetchOfficialCentralBankNews({ forceRefresh: false }),
  ]);

  const events = await db
    .select()
    .from(economicEvents)
    .where(gte(economicEvents.eventTime, new Date(Date.now() - 12 * 3600 * 1000)))
    .orderBy(economicEvents.eventTime)
    .limit(10);

  const upcomingEvents = events.map((e) => ({
    title: e.title,
    currency: e.currency,
    impact: e.impact,
    eventTime: e.eventTime.toISOString(),
  }));

  const activeMarketCount = instrumentsSummary.filter(
    (i) => i.price !== null || (i.candlesCount ?? 0) > 0
  ).length;

  const saved = await generateMarketOutlook({
    userId,
    language: 'id',
    timeframe,
    instrument: instrument || undefined,
    instrumentsSummary,
    upcomingEvents,
    newsHighlights: cbNews.items.slice(0, 5).map((n) => ({
      source: n.source,
      currency: n.currency,
      title: n.title,
      publishedAt: n.publishedAt,
    })),
  });

  logPipelineEvent(saved.aiStatus === 'success' ? 'info' : 'warn', {
    endpoint,
    status: saved.marketDataAvailable ? 'ok' : 'no_market_data',
    marketDataCount: activeMarketCount,
    eventsCount: upcomingEvents.length,
    newsCount: cbNews.items.length,
    aiProvider: saved.configuredProvider,
    aiModel: saved.configuredModel,
    aiKeyPresent: saved.aiKeyPresent,
    aiStatus: saved.aiStatus,
    latencyMs: Date.now() - startMs,
    errorMessage: saved.aiError,
  });

  return {
    id: saved.id,
    mode: saved.isAiGenerated ? 'ai' : 'deterministic_fallback',
    isAiGenerated: saved.isAiGenerated,
    fallbackRuleBased: saved.fallbackRuleBased,
    provider: saved.provider,
    model: saved.model,
    configuredProvider: saved.configuredProvider,
    configuredModel: saved.configuredModel,
    aiStatus: saved.aiStatus,
    aiError: saved.aiError,
    aiKeyPresent: saved.aiKeyPresent,
    marketDataAvailable: saved.marketDataAvailable,
    marketDataCount: activeMarketCount,
    eventsCount: upcomingEvents.length,
    instrument: instrument || 'ALL',
    timeframe,
    title: saved.title,
    summary: saved.summary,
    structuredJson: saved.structuredJson,
    marketSnapshot: instrumentsSummary,
    upcomingEvents,
    disclaimer: saved.riskDisclosure,
    createdAt: saved.createdAt,
  };
}

vipIntelligenceRouter.get(
  '/ai-analysis/outlook',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('ai_outlook'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const instrument = typeof req.query.instrument === 'string' && req.query.instrument.trim()
        ? req.query.instrument.trim()
        : undefined;
      const rawTf = typeof req.query.timeframe === 'string' ? req.query.timeframe.toUpperCase() : 'H4';
      const timeframe = (['M5', 'M15', 'M30', 'H1', 'H4', 'D1'].includes(rawTf) ? rawTf : 'H4') as SupportedTimeframe;
      const result = await buildAndRunMarketOutlook(req.user!.id, instrument, timeframe, 'GET /api/ai-analysis/outlook');
      res.json(result);
    } catch (err) {
      logPipelineEvent('error', {
        endpoint: 'GET /api/ai-analysis/outlook',
        status: 'error',
        errorMessage: err instanceof Error ? err.message : 'AI outlook error',
      });
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/ai-analysis/outlook',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('ai_outlook'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const input = z
        .object({
          instrument: z.string().min(3).max(20).optional(),
          timeframe: z.enum(['M5', 'M15', 'M30', 'H1', 'H4', 'D1']).default('H4'),
        })
        .parse(req.body || {});
      const result = await buildAndRunMarketOutlook(
        req.user!.id,
        input.instrument,
        input.timeframe,
        'POST /api/ai-analysis/outlook'
      );
      res.status(201).json(result);
    } catch (err) {
      logPipelineEvent('error', {
        endpoint: 'POST /api/ai-analysis/outlook',
        status: 'error',
        errorMessage: err instanceof Error ? err.message : 'AI outlook post error',
      });
      next(err);
    }
  }
);

vipIntelligenceRouter.get(
  '/news-analyzer',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('news_analyzer'),
  async (req: AuthenticatedRequest, res, next) => {
    const startMs = Date.now();
    try {
      const currency = typeof req.query.currency === 'string' && req.query.currency.trim()
        ? req.query.currency.trim().toUpperCase()
        : undefined;
      const impact = typeof req.query.impact === 'string' && req.query.impact.trim()
        ? req.query.impact.trim().toLowerCase()
        : undefined;
      const rawRange = typeof req.query.range === 'string' ? req.query.range.toLowerCase() : 'week';
      const range: NewsRangeFilter =
        rawRange === 'today' || rawRange === 'all' ? rawRange : 'week';

      const overview = await getNewsAnalyzerOverview(req.user!.id, 'id', {
        currency,
        impact,
        range,
      });

      logPipelineEvent(overview.calendarStatus === 'fetch_failed' ? 'warn' : 'info', {
        endpoint: 'GET /api/news-analyzer',
        status: overview.calendarStatus,
        marketDataCount: overview.marketContext.filter((m) => m.price !== null).length,
        eventsCount: overview.factualEvents.length,
        newsCount: overview.centralBankNews.length,
        aiProvider: overview.briefing.configuredProvider,
        aiModel: overview.briefing.configuredModel,
        aiKeyPresent: overview.briefing.aiKeyPresent,
        aiStatus: overview.briefing.aiStatus,
        latencyMs: Date.now() - startMs,
        errorMessage: overview.calendarError || overview.newsError || overview.briefing.aiError,
      });

      res.json({
        providerConfigured: overview.briefing.aiKeyPresent,
        mode: overview.briefing.isAiGenerated ? 'ai' : 'deterministic_fallback',
        isAiGenerated: overview.briefing.isAiGenerated,
        aiStatus: overview.briefing.aiStatus,
        aiError: overview.briefing.aiError,
        calendarStatus: overview.calendarStatus,
        calendarError: overview.calendarError,
        newsStatus: overview.newsStatus,
        newsError: overview.newsError,
        range: overview.range,
        events: overview.factualEvents,
        centralBankNews: overview.centralBankNews,
        marketContext: overview.marketContext,
        latestBriefing: overview.briefing,
        sourceDisclosure: overview.sourceDisclosure,
        disclaimer: overview.disclaimer,
      });
    } catch (err) {
      logPipelineEvent('error', {
        endpoint: 'GET /api/news-analyzer',
        status: 'error',
        latencyMs: Date.now() - startMs,
        errorMessage: err instanceof Error ? err.message : 'News analyzer error',
      });
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/news-analyzer/briefing',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('news_analyzer'),
  requireFeatureGate('ai_outlook'),
  async (req: AuthenticatedRequest, res, next) => {
    const startMs = Date.now();
    try {
      const { currency, impact, range } = z
        .object({
          currency: z.string().max(10).optional(),
          impact: z.string().max(10).optional(),
          range: z.enum(['today', 'week', 'all']).optional(),
        })
        .parse(req.body || {});

      const overview = await getNewsAnalyzerOverview(req.user!.id, 'id', {
        currency,
        impact,
        range: range || 'week',
      });

      logPipelineEvent(overview.briefing.aiStatus === 'success' ? 'info' : 'warn', {
        endpoint: 'POST /api/news-analyzer/briefing',
        status: overview.calendarStatus,
        marketDataCount: overview.marketContext.filter((m) => m.price !== null).length,
        eventsCount: overview.factualEvents.length,
        newsCount: overview.centralBankNews.length,
        aiProvider: overview.briefing.configuredProvider,
        aiModel: overview.briefing.configuredModel,
        aiKeyPresent: overview.briefing.aiKeyPresent,
        aiStatus: overview.briefing.aiStatus,
        latencyMs: Date.now() - startMs,
        errorMessage: overview.briefing.aiError || overview.calendarError,
      });

      res.status(201).json({
        briefing: overview.briefing,
        eventsCount: overview.factualEvents.length,
        newsCount: overview.centralBankNews.length,
        calendarStatus: overview.calendarStatus,
        calendarError: overview.calendarError,
        newsStatus: overview.newsStatus,
        newsError: overview.newsError,
        aiStatus: overview.briefing.aiStatus,
        aiError: overview.briefing.aiError,
      });
    } catch (err) {
      logPipelineEvent('error', {
        endpoint: 'POST /api/news-analyzer/briefing',
        status: 'error',
        latencyMs: Date.now() - startMs,
        errorMessage: err instanceof Error ? err.message : 'News briefing error',
      });
      next(err);
    }
  }
);

// 3. Smart Trading Journal & File Import (dynamic minTier or Journal Trial Voucher)
vipIntelligenceRouter.get(
  '/journal',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('trading_journal'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.json({
          entries: [],
          imports: [],
          analytics: {
            totalTrades: 0,
            winningTrades: 0,
            losingTrades: 0,
            winRatePct: 0,
            profitFactor: 0,
            netPnlUsd: 0,
            grossProfitUsd: 0,
            grossLossUsd: 0,
            avgWinUsd: 0,
            avgLossUsd: 0,
            avgRMultiple: 0,
            maxDrawdownUsd: 0,
            avgHoldMinutes: 0,
            planAdherencePct: 100,
            byInstrument: [],
            bySession: [],
            byStrategy: [],
            byWeekday: [],
            equityCurve: [],
          },
        });
      }
      const data = await getUserJournalDashboard(req.user!.id);
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/journal',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('trading_journal'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot create journal entries.' });
      }
      if ('password' in req.body || 'investorPassword' in req.body || 'tradingPassword' in req.body) {
        return res.status(400).json({ error: 'Never submit MT4/MT5 passwords' });
      }
      const input = z
        .object({
          symbol: z.string().trim().min(3).max(20).optional(),
          instrument: z.string().trim().min(3).max(20).optional(),
          direction: z.enum(['BUY', 'SELL']),
          lotSize: z.number().positive().max(1000),
          entryPrice: z.number().positive().optional(),
          openPrice: z.number().positive().optional(),
          exitPrice: z.number().positive().optional(),
          closePrice: z.number().positive().optional(),
          stopLoss: z.number().positive().optional(),
          takeProfit: z.number().positive().optional(),
          pnlUsd: z.number().optional(),
          netPnlUsd: z.number().optional(),
          openTime: z.string().optional(),
          openedAt: z.string().optional(),
          closeTime: z.string().optional(),
          closedAt: z.string().optional(),
          strategyTag: z.string().max(60).optional(),
          setupTag: z.string().max(60).optional(),
          sessionTag: z.string().max(40).optional(),
          emotionsTag: z.string().max(40).optional(),
          emotionTag: z.string().max(40).optional(),
          notes: z.string().max(2000).optional(),
          lessonsLearned: z.string().max(1000).optional(),
          followedPlan: z.boolean().optional(),
        })
        .parse(req.body);

      const sym = input.symbol || input.instrument;
      const entryP = input.entryPrice ?? input.openPrice;
      if (!sym || !entryP) {
        return res.status(400).json({ error: 'Instrument symbol and entryPrice are required' });
      }

      const entry = await createJournalEntry(req.user!.id, {
        symbol: sym,
        direction: input.direction,
        lotSize: input.lotSize,
        entryPrice: entryP,
        exitPrice: input.exitPrice ?? input.closePrice ?? null,
        stopLoss: input.stopLoss ?? null,
        takeProfit: input.takeProfit ?? null,
        pnlUsd: input.pnlUsd ?? input.netPnlUsd ?? 0,
        openTime: input.openTime || input.openedAt,
        closeTime: input.closeTime || input.closedAt || null,
        strategyTag: input.strategyTag || input.setupTag,
        sessionTag: input.sessionTag,
        emotionsTag: input.emotionsTag || input.emotionTag,
        notes: input.notes,
        lessonsLearned: input.lessonsLearned,
        followedPlan: input.followedPlan,
      });

      res.status(201).json({ entry });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/journal/import',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('trading_journal'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot import trade histories.' });
      }
      if ('password' in req.body || 'investorPassword' in req.body || 'tradingPassword' in req.body) {
        return res.status(400).json({ error: 'Never submit MT4/MT5 passwords' });
      }
      const input = z
        .object({
          fileName: z.string().min(3).max(200),
          fileBase64: z.string().min(4).max(6_000_000),
        })
        .parse(req.body);

      const buf = Buffer.from(input.fileBase64, 'base64');
      if (buf.length > 4 * 1024 * 1024) {
        return res.status(400).json({ error: 'Import file exceeds 4MB safety limit' });
      }

      const importRecord = await parseAndImportJournalFile(req.user!.id, input.fileName, buf);
      res.status(201).json({ importRecord });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/journal/ai-review',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('trading_journal'),
  requireFeatureGate('ai_outlook'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot generate personal AI journal reviews.' });
      }
      const dashboard = await getUserJournalDashboard(req.user!.id);
      if (dashboard.analytics.totalTrades === 0) {
        return res.status(400).json({ error: 'Log or import closed trades first before requesting an AI review.' });
      }
      const review = await generateJournalAiReview({
        userId: req.user!.id,
        language: 'id',
        stats: dashboard.analytics as unknown as Record<string, unknown>,
        recentEntries: dashboard.entries.slice(0, 20),
      });
      res.status(201).json({ review });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.delete(
  '/journal/:id',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('trading_journal'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      await db
        .delete(tradingJournalEntries)
        .where(and(eq(tradingJournalEntries.id, id), eq(tradingJournalEntries.userId, req.user!.id)));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 4. Risk Guardian
vipIntelligenceRouter.get(
  '/risk-guardian',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('risk_guardian'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const data = await getAndEvaluateRiskGuardian(req.user!.id);
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.put(
  '/risk-guardian',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('risk_guardian'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot update risk settings.' });
      }
      const input = z
        .object({
          accountEquityUsd: z.number().min(10).max(10_000_000).optional(),
          maxRiskPerTradePct: z.number().min(0.1).max(20).optional(),
          maxDailyLossPct: z.number().min(0.2).max(50).optional(),
          maxWeeklyLossPct: z.number().min(0.5).max(80).optional(),
          maxDailyTrades: z.number().int().min(1).max(100).optional(),
          pauseOnLossStreak: z.number().int().min(1).max(30).optional(),
          avoidHighImpactNews: z.boolean().optional(),
        })
        .parse(req.body);

      await updateRiskSettings(req.user!.id, input);
      const evaluated = await getAndEvaluateRiskGuardian(req.user!.id);
      res.json(evaluated);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/risk-guardian/alerts/:id/ack',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('risk_guardian'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = Number(req.params.id);
      await acknowledgeRiskAlert(req.user!.id, id);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 5. VIP Telegram Communities
vipIntelligenceRouter.get(
  '/community',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('vip_community'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const data = await getCommunitiesForUser(req.user!.id);
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/community/:id/invite',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('vip_community'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot generate real Telegram invite links.' });
      }
      const id = Number(req.params.id);
      const result = await createExpiringCommunityInvite(req.user!.id, id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// 6. Expanded JFX Loyalty Quizzes, Article Read Rewards, and Redemption Cancellation
vipIntelligenceRouter.post(
  '/rewards/quizzes/:id/submit',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('rewards_loyalty'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot submit quizzes for JFX Points.' });
      }
      const quizId = Number(req.params.id);
      const { answers } = z.object({ answers: z.array(z.number().int().min(0)).min(1) }).parse(req.body);
      const result = await submitEducationalQuiz(req.user!.id, quizId, answers);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/rewards/articles/:id/complete',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('rewards_loyalty'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot earn article reading points.' });
      }
      const articleId = Number(req.params.id);
      const result = await completeArticleReading(req.user!.id, articleId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/rewards/redemptions/:id/cancel',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('rewards_loyalty'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot modify reward redemptions.' });
      }
      const id = Number(req.params.id);
      const [existing] = await db
        .select()
        .from(rewardRedemptions)
        .where(and(eq(rewardRedemptions.id, id), eq(rewardRedemptions.userId, req.user!.id)));
      if (!existing) {
        return res.status(404).json({ error: 'Redemption not found' });
      }
      if (existing.status === 'fulfilled' || existing.status === 'used') {
        return res.status(400).json({ error: 'Completed or used redemptions cannot be cancelled by user' });
      }
      const result = await cancelAndRefundRedemption(id, 'Cancelled by member');
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// 7. Exclusive VIP Member Discussion Chat
vipIntelligenceRouter.get(
  '/vip-chat/rooms',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('vip_chat'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const data = await getVipChatRoomsForUser(req.user!.id);
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.get(
  '/vip-chat/rooms/:roomCode/messages',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('vip_chat'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const roomCode = String(req.params.roomCode || '').trim();
      const limit = Number(req.query.limit || 60);
      const beforeId = req.query.beforeId ? Number(req.query.beforeId) : undefined;
      const data = await getVipRoomMessages(req.user!.id, roomCode, limit, beforeId);
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/vip-chat/rooms/:roomCode/messages',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('vip_chat'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({
          error: 'Preview mode cannot send live VIP chat messages. Please use an authenticated VIP member account.',
        });
      }
      const roomCode = String(req.params.roomCode || '').trim();
      const input = z
        .object({
          message: z.string().trim().min(1).max(1000),
          instrumentTag: z.string().max(20).nullable().optional(),
          replyToMessageId: z.number().int().positive().nullable().optional(),
          clientNonce: z.string().max(80).nullable().optional(),
        })
        .parse(req.body);

      const created = await postVipChatMessage(req.user!.id, roomCode, input);
      res.status(201).json({ message: created });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.delete(
  '/vip-chat/messages/:id',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('vip_chat'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot delete messages.' });
      }
      const messageId = Number(req.params.id);
      if (!Number.isInteger(messageId) || messageId <= 0) {
        return res.status(400).json({ error: 'Invalid message ID' });
      }
      const snapshot = await resolveFeatureAccess(req);
      const asAdmin = !req.isDevPreview && snapshot.isVipSuperAdmin;
      const result = await deleteVipChatMessage(req.user!.id, messageId, asAdmin);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// 8. Exclusive Institutional Indicators & Priority Concierge (Diamond default, admin-configurable)
vipIntelligenceRouter.get(
  '/exclusive-indicators',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('exclusive_indicators'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const symbolFilter = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : undefined;
      const tfFilter = typeof req.query.timeframe === 'string' ? req.query.timeframe.trim().toUpperCase() : undefined;

      const [snapshot, scannerRows, instruments, marketHealth] = await Promise.all([
        resolveFeatureAccess(req),
        getLatestScannerOverview({ symbol: symbolFilter, timeframe: tfFilter }),
        db
          .select()
          .from(marketInstruments)
          .where(and(eq(marketInstruments.isEnabled, true), eq(marketInstruments.providerSupported, true))),
        getMarketFeedHealth(),
      ]);

      const decimalsMap = new Map(instruments.map((i) => [i.symbol, i.decimals]));
      const quantMatrix = scannerRows.map((r) => {
        const ind = (r.indicatorsJson || {}) as Record<string, unknown>;
        const adx14 = (ind.adx14 || null) as Record<string, unknown> | null;
        return {
          symbol: r.symbol,
          timeframe: r.timeframe,
          decimals: typeof ind.decimals === 'number' ? ind.decimals : (decimalsMap.get(r.symbol) ?? 2),
          price: r.price,
          direction: r.direction,
          signalDecision: String(ind.signalDecision || 'WAIT'),
          confluenceScore: r.strengthScore,
          rsi14: ind.rsi14 ?? null,
          adx: ind.adx ?? adx14?.adx ?? null,
          adx14,
          atr: ind.atr ?? ind.atr14 ?? null,
          atrPct: ind.atrPct ?? null,
          emaFast: ind.ema20 ?? ind.emaFast ?? null,
          emaSlow: ind.ema50 ?? ind.emaSlow ?? null,
          ema20: ind.ema20 ?? ind.emaFast ?? null,
          ema50: ind.ema50 ?? ind.emaSlow ?? null,
          ema200: ind.ema200 ?? null,
          macd: ind.macd ?? null,
          bollinger: ind.bollinger ?? null,
          stochastic: ind.stochastic ?? null,
          supportLevels: Array.isArray(ind.supportLevels) ? ind.supportLevels : [],
          resistanceLevels: Array.isArray(ind.resistanceLevels) ? ind.resistanceLevels : [],
          pivots: ind.pivots ?? null,
          fibonacci: ind.fibonacci ?? null,
          candlestickPatterns: Array.isArray(ind.candlestickPatterns) ? ind.candlestickPatterns : [],
          volumeAnalysis: ind.volumeAnalysis ?? null,
          strengthAnalysis: ind.strengthAnalysis ?? null,
          marketStructure: ind.marketStructure ?? null,
          trend: ind.trend ?? r.direction.toLowerCase(),
          entryMin: ind.entryMin ?? null,
          entryMax: ind.entryMax ?? null,
          stopLoss: ind.stopLoss ?? null,
          tp1: ind.tp1 ?? null,
          tp2: ind.tp2 ?? null,
          tp3: ind.tp3 ?? null,
          riskReward: ind.riskReward ?? null,
          reasons: Array.isArray(ind.reasons) ? ind.reasons : [],
          waitReasons: Array.isArray(ind.waitReasons) ? ind.waitReasons : [],
          lastCandleAt: ind.lastCandleAt ?? null,
          isStale: Boolean(ind.isStale),
          dataSource: ind.dataSource ?? null,
          setupType: r.setupType,
          scannedAt: r.scannedAt,
        };
      });

      res.json({
        tier: snapshot.currentTier,
        instrumentsCount: instruments.length,
        availableSymbols: instruments.map((i) => i.symbol),
        marketHealth,
        quantMatrix,
      });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.get(
  '/exclusive-indicators/chart',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('exclusive_indicators'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const symbol = typeof req.query.symbol === 'string' && req.query.symbol.trim()
        ? req.query.symbol.trim().toUpperCase()
        : 'XAU/USD';
      const rawTf = typeof req.query.timeframe === 'string' ? req.query.timeframe.trim().toUpperCase() : 'H4';
      const allowedTfs: SupportedTimeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
      const timeframe: SupportedTimeframe = allowedTfs.includes(rawTf as SupportedTimeframe)
        ? (rawTf as SupportedTimeframe)
        : 'H4';

      const [inst] = await db
        .select()
        .from(marketInstruments)
        .where(eq(marketInstruments.symbol, symbol));

      if (!inst) {
        return res.status(404).json({ error: `Instrument ${symbol} is not registered.` });
      }

      let candleData = await getStoredCandles(inst.symbol, timeframe, 220);

      // If no stored bars yet and not in test isolation, attempt one live sync from configured/built-in provider
      if (candleData.bars.length < 30 && process.env.NODE_ENV !== 'test' && process.env.TEST_USE_MEMORY_DB !== 'true') {
        const fetched = await fetchCandlesFromProvider(inst.symbol, timeframe, 220);
        if (fetched.available && fetched.bars.length >= 30) {
          await persistMarketCandles(inst.symbol, timeframe, fetched.bars, fetched.source);
          candleData = await getStoredCandles(inst.symbol, timeframe, 220);
        }
      }

      const marketHealth = await getMarketFeedHealth();
      if (candleData.bars.length < 30) {
        return res.json({
          available: false,
          symbol: inst.symbol,
          timeframe,
          decimals: inst.decimals,
          source: candleData.source,
          isStale: true,
          reason:
            candleData.validation.reason ||
            `No valid OHLCV bars available for ${inst.symbol} ${timeframe}.`,
          lastCandleAt: candleData.validation.lastCandleAt,
          candles: [],
          overlays: null,
          snapshot: null,
          analysis: null,
          marketHealth,
        });
      }

      const snap = computeIndicatorSnapshot(candleData.bars);
      if (!snap) {
        return res.json({
          available: false,
          symbol: inst.symbol,
          timeframe,
          decimals: inst.decimals,
          source: candleData.source,
          isStale: true,
          reason: `Insufficient valid candles to compute technical indicators for ${inst.symbol} ${timeframe}.`,
          lastCandleAt: candleData.validation.lastCandleAt,
          candles: [],
          overlays: null,
          snapshot: null,
          analysis: null,
          marketHealth,
        });
      }

      const overlays = computeIndicatorSeries(candleData.bars);
      const htfTf: SupportedTimeframe = timeframe === 'D1' ? 'D1' : timeframe === 'H4' ? 'D1' : 'H4';
      const htfData = await getStoredCandles(inst.symbol, htfTf, 100);
      const htfSnap = htfData.bars.length >= 30 ? computeIndicatorSnapshot(htfData.bars) : null;
      const analysis = analyzeMultiIndicatorSetup({
        symbol: inst.symbol,
        timeframe,
        bars: candleData.bars,
        snap,
        htfTrend: htfSnap?.marketStructure.trend ?? null,
        decimals: inst.decimals,
        minRiskReward: 1.5,
        isStale: candleData.validation.isStale,
      });

      res.json({
        available: true,
        symbol: inst.symbol,
        timeframe,
        decimals: inst.decimals,
        source: candleData.source,
        isStale: candleData.validation.isStale,
        ageMinutes: candleData.validation.ageMinutes,
        reason: candleData.validation.reason,
        lastCandleAt: candleData.validation.lastCandleAt,
        candles: candleData.bars.map((b) => ({
          time: b.time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume ?? 0,
        })),
        overlays,
        snapshot: snap,
        analysis,
        marketHealth,
      });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.get(
  '/concierge',
  requireUserAuth,
  requireVerifiedIb({ allowVipSuperAdmin: true }),
  requireFeatureGate('priority_concierge'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const snapshot = await resolveFeatureAccess(req);
      const [supportSetting] = await db
        .select()
        .from(appSettings)
        .where(eq(appSettings.key, 'telegram_support_handle'));
      res.json({
        tier: snapshot.currentTier,
        aiDailyQuota: snapshot.aiDailyQuota,
        verifiedLots: snapshot.verifiedLots,
        conciergeHandle: supportSetting?.value || '@JuraganFXSupport',
        withdrawalSla: 'Priority Diamond (< 15 menit jam operasional)',
        dedicatedPerks: snapshot.gates.priority_concierge.benefits,
      });
    } catch (err) {
      next(err);
    }
  }
);

