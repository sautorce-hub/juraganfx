import { NextFunction, Response, Router } from 'express';
import { and, desc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  economicEvents,
  marketAlerts,
  marketInstruments,
  marketScannerResults,
  rewardRedemptions,
  tradingJournalEntries,
} from '../../db/schema.ts';
import {
  AuthenticatedRequest,
  requireMembershipFeature,
  requireMembershipTier,
  requireUserAuth,
} from '../middleware/auth.ts';
import {
  generateJournalAiReview,
  generateMarketOutlook,
  generateNewsBriefingAnalysis,
} from '../services/aiAnalysis.ts';
import {
  createExpiringCommunityInvite,
  getCommunitiesForUser,
} from '../services/community.ts';
import {
  cancelAndRefundRedemption,
  completeArticleReading,
  getUserEffectiveTier,
  submitEducationalQuiz,
} from '../services/gamification.ts';
import { getLatestScannerOverview } from '../services/marketScanner.ts';
import { getNewsAnalyzerOverview } from '../services/newsAnalyzer.ts';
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

async function hasSmartJournalAccess(userId: number): Promise<boolean> {
  const eff = await getUserEffectiveTier(db, userId);
  return Boolean(eff.features.smartJournal);
}

async function requireJournalAccess(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    const allowed = await hasSmartJournalAccess(req.user.id);
    if (!allowed) {
      return res.status(403).json({
        error: 'Smart Trading Journal requires Platinum/Diamond VIP or an active Journal Trial voucher',
        requiredFeature: 'smartJournal',
      });
    }
    next();
  } catch (err) {
    next(err);
  }
}

// 1. Market Scanner & Custom Watchlist Alerts (Gold+)
vipIntelligenceRouter.get(
  '/scanner',
  requireUserAuth,
  requireMembershipFeature('marketScanner'),
  async (req, res, next) => {
    try {
      const symbol = typeof req.query.instrument === 'string' ? req.query.instrument : undefined;
      const timeframe = typeof req.query.timeframe === 'string' ? req.query.timeframe : undefined;
      const rows = await getLatestScannerOverview({ symbol, timeframe });
      const results = rows.map((r) => {
        const ind = (r.indicatorsJson || {}) as Record<string, unknown>;
        return {
          id: r.id,
          instrument: r.symbol,
          timeframe: r.timeframe,
          trendState: String(ind.trend || r.direction.toLowerCase()),
          setupType: r.setupType,
          bias: r.direction.toLowerCase(),
          confluenceScore: r.strengthScore,
          rsiValue: ind.rsi14 !== undefined && ind.rsi14 !== null ? Number(ind.rsi14).toFixed(1) : null,
          adxValue: ind.adx !== undefined && ind.adx !== null ? Number(ind.adx).toFixed(1) : null,
          volatilityState: r.setupType.includes('volatility') ? r.setupType : 'normal',
          nearestSupport: null,
          nearestResistance: null,
          summary: r.summary,
          scannedAt: r.scannedAt,
        };
      });
      res.json({ results });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.get(
  '/alerts',
  requireUserAuth,
  requireMembershipFeature('marketScanner'),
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
  requireMembershipFeature('marketScanner'),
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
  requireMembershipFeature('marketScanner'),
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
async function buildAndRunMarketOutlook(userId: number, instrument?: string) {
  const insts = await db.select().from(marketInstruments).where(eq(marketInstruments.isEnabled, true));
  const filteredInsts = instrument
    ? insts.filter((i) => i.symbol.toUpperCase() === instrument.toUpperCase())
    : insts.slice(0, 8);

  const scannerRows = await db
    .select()
    .from(marketScannerResults)
    .orderBy(desc(marketScannerResults.scannedAt))
    .limit(40);

  const instrumentsSummary = filteredInsts.map((i) => {
    const match = scannerRows.find((r) => r.symbol === i.symbol);
    const ind = (match?.indicatorsJson || {}) as Record<string, unknown>;
    return {
      symbol: i.symbol,
      price: i.lastPrice,
      trend: match ? match.direction.toLowerCase() : undefined,
      rsi14: ind.rsi14 !== undefined ? Number(ind.rsi14) : null,
      setupSummary: match?.summary,
    };
  });

  const events = await db
    .select()
    .from(economicEvents)
    .where(gte(economicEvents.eventTime, new Date()))
    .orderBy(economicEvents.eventTime)
    .limit(8);

  const saved = await generateMarketOutlook({
    userId,
    language: 'id',
    instrumentsSummary,
    upcomingEvents: events.map((e) => ({
      title: e.title,
      currency: e.currency,
      impact: e.impact,
      eventTime: e.eventTime.toISOString(),
    })),
  });

  return {
    id: saved.id,
    mode: saved.isAiGenerated ? 'ai' : 'deterministic_fallback',
    provider: saved.provider,
    model: saved.model,
    title: saved.title,
    summary: saved.summary,
    structuredJson: saved.structuredJson,
    disclaimer: saved.riskDisclosure,
    createdAt: saved.createdAt,
  };
}

vipIntelligenceRouter.get(
  '/ai-analysis/outlook',
  requireUserAuth,
  requireMembershipFeature('aiAnalysis'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const instrument = typeof req.query.instrument === 'string' ? req.query.instrument : undefined;
      const result = await buildAndRunMarketOutlook(req.user!.id, instrument);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/ai-analysis/outlook',
  requireUserAuth,
  requireMembershipFeature('aiAnalysis'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const input = z
        .object({
          instrument: z.string().min(3).max(20).optional(),
          timeframe: z.enum(['M5', 'M15', 'M30', 'H1', 'H4', 'D1']).default('H4'),
        })
        .parse(req.body || {});
      const result = await buildAndRunMarketOutlook(req.user!.id, input.instrument);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.get(
  '/news-analyzer',
  requireUserAuth,
  requireMembershipTier('silver'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const currency = typeof req.query.currency === 'string' ? req.query.currency.toUpperCase() : undefined;
      const impact = typeof req.query.impact === 'string' ? req.query.impact.toLowerCase() : undefined;
      const overview = await getNewsAnalyzerOverview(req.user!.id, 'id');
      const filteredEvents = overview.factualEvents.filter((e) => {
        if (currency && e.currency.toUpperCase() !== currency) return false;
        if (impact && e.impact.toLowerCase() !== impact) return false;
        return true;
      });
      res.json({
        providerConfigured: Boolean(process.env.ECONOMIC_CALENDAR_API_KEY?.trim()),
        events: filteredEvents,
        latestBriefing: overview.briefing,
        disclaimer: overview.disclaimer,
      });
    } catch (err) {
      next(err);
    }
  }
);

vipIntelligenceRouter.post(
  '/news-analyzer/briefing',
  requireUserAuth,
  requireMembershipFeature('aiAnalysis'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const { currency } = z.object({ currency: z.string().max(10).optional() }).parse(req.body || {});
      const since = new Date(Date.now() - 24 * 3600 * 1000);
      const events = await db
        .select()
        .from(economicEvents)
        .where(gte(economicEvents.eventTime, since))
        .limit(20);
      const filtered = events
        .filter((e) => !currency || e.currency.toUpperCase() === currency.toUpperCase())
        .slice(0, 10)
        .map((e) => ({
          title: e.title,
          currency: e.currency,
          impact: e.impact,
          eventTime: e.eventTime.toISOString(),
          forecastValue: e.forecastValue,
          previousValue: e.previousValue,
          actualValue: e.actualValue,
        }));

      const result = await generateNewsBriefingAnalysis({
        userId: req.user!.id,
        language: 'id',
        events: filtered,
      });
      res.status(201).json({ briefing: result });
    } catch (err) {
      next(err);
    }
  }
);

// 3. Smart Trading Journal & File Import (Platinum+ or Journal Trial Voucher)
vipIntelligenceRouter.get(
  '/journal',
  requireUserAuth,
  requireJournalAccess,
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
  requireJournalAccess,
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
  requireJournalAccess,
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
  requireJournalAccess,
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
  requireJournalAccess,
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

// 4. Risk Guardian (Platinum+)
vipIntelligenceRouter.get(
  '/risk-guardian',
  requireUserAuth,
  requireMembershipFeature('riskGuardian'),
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
  requireMembershipFeature('riskGuardian'),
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
  requireMembershipFeature('riskGuardian'),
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
vipIntelligenceRouter.get('/community', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const data = await getCommunitiesForUser(req.user!.id);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

vipIntelligenceRouter.post('/community/:id/invite', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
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
});

// 6. Expanded JFX Loyalty Quizzes, Article Read Rewards, and Redemption Cancellation
vipIntelligenceRouter.post('/rewards/quizzes/:id/submit', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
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
});

vipIntelligenceRouter.post('/rewards/articles/:id/complete', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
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
});

vipIntelligenceRouter.post('/rewards/redemptions/:id/cancel', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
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
});

// 7. Exclusive VIP Member Discussion Chat
vipIntelligenceRouter.get('/vip-chat/rooms', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const data = await getVipChatRoomsForUser(req.user!.id);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

vipIntelligenceRouter.get(
  '/vip-chat/rooms/:roomCode/messages',
  requireUserAuth,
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
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.isDevPreview) {
        return res.status(403).json({ error: 'Preview mode cannot delete messages.' });
      }
      const messageId = Number(req.params.id);
      if (!Number.isInteger(messageId) || messageId <= 0) {
        return res.status(400).json({ error: 'Invalid message ID' });
      }
      const result = await deleteVipChatMessage(req.user!.id, messageId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

