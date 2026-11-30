import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { marketAlerts, marketInstruments, marketScannerResults, notifications } from '../../db/schema.ts';
import { computeIndicatorSnapshot } from './indicators.ts';
import { getStoredCandles, SupportedTimeframe } from './ohlcvProvider.ts';
import { analyzeMultiIndicatorSetup, evaluateMtfHierarchyAlignment } from './signalEngine.ts';

export async function runMarketScannerPass(
  timeframesInput?: SupportedTimeframe | SupportedTimeframe[]
): Promise<{
  scanned: number;
  opportunitiesDetected: number;
  alertsTriggered: number;
}> {
  if (process.env.ENABLE_MARKET_SCANNER === 'false') {
    return { scanned: 0, opportunitiesDetected: 0, alertsTriggered: 0 };
  }

  const timeframes: SupportedTimeframe[] = Array.isArray(timeframesInput)
    ? timeframesInput
    : timeframesInput
    ? [timeframesInput]
    : ['M5', 'M15', 'M30', 'H1'];

  const instruments = await db
    .select()
    .from(marketInstruments)
    .where(and(eq(marketInstruments.isEnabled, true), eq(marketInstruments.providerSupported, true)));

  let scanned = 0;
  let opportunitiesDetected = 0;
  let alertsTriggered = 0;
  const now = new Date();

  for (const inst of instruments) {
    const needsHigherAboveH1 = timeframes.some((t) => t === 'H4' || t === 'D1');
    const d1Snap = needsHigherAboveH1
      ? (() => {
          return null as ReturnType<typeof computeIndicatorSnapshot> | null;
        })()
      : null;

    let loadedD1Snap = d1Snap;
    if (needsHigherAboveH1) {
      const d1Res = await getStoredCandles(inst.symbol, 'D1', 120);
      loadedD1Snap = d1Res.bars.length >= 30 ? computeIndicatorSnapshot(d1Res.bars) : null;
    }

    // Load strictly M5..H1 context for M5..H1 signals
    const mtfMap: Partial<Record<'M5' | 'M15' | 'M30' | 'H1', { snap: ReturnType<typeof computeIndicatorSnapshot> }>> = {};
    for (const mtf of ['M5', 'M15', 'M30', 'H1'] as const) {
      const mtfRes = await getStoredCandles(inst.symbol, mtf, 220);
      mtfMap[mtf] = { snap: mtfRes.bars.length >= 30 ? computeIndicatorSnapshot(mtfRes.bars) : null };
    }

    let latestRefSnap = mtfMap.H1?.snap ?? mtfMap.M30?.snap ?? null;
    let detectedAlertsSetup = false;
    let firstSummary = '';

    for (const tf of timeframes) {
      const { bars, source, validation } = await getStoredCandles(inst.symbol, tf, 220);
      if (bars.length < 30) continue;

      const snap = computeIndicatorSnapshot(bars);
      if (!snap) continue;
      scanned++;

      if (!latestRefSnap || tf === 'H1' || tf === 'H4') {
        latestRefSnap = snap;
      }

      let htfTrend: 'bullish' | 'bearish' | 'ranging' | null = null;
      let mtfConflict = false;
      let mtfConflictReason: string | null = null;

      if (tf === 'D1' || tf === 'H4') {
        htfTrend = loadedD1Snap?.marketStructure.trend ?? null;
      } else {
        const align = evaluateMtfHierarchyAlignment({
          entryTimeframe: tf,
          mtfMap,
        });
        htfTrend = align.htfTrend;
        mtfConflict = align.hasConflict;
        mtfConflictReason = align.conflictReason;
      }

      const analysis = analyzeMultiIndicatorSetup({
        symbol: inst.symbol,
        timeframe: tf,
        bars,
        snap,
        htfTrend,
        mtfConflict,
        mtfConflictReason,
        decimals: inst.decimals,
        minRiskReward: 1.5,
        isStale: validation.isStale,
        now,
      });

      let setupType = 'multi_indicator_consolidation';
      if (snap.breakout?.bullishBreakout || snap.breakout?.bearishBreakout) {
        setupType = 'sr_breakout';
      } else if (snap.bollinger && snap.bollinger.bandwidthPct > snap.bollinger.prevBandwidthPct * 1.12) {
        setupType = 'volatility_expansion';
      } else if (snap.bollinger && snap.bollinger.bandwidthPct < 0.8) {
        setupType = 'volatility_compression';
      } else if (snap.rsi14 !== null && (snap.rsi14 >= 70 || snap.rsi14 <= 30)) {
        setupType = snap.rsi14 >= 70 ? 'rsi_overbought' : 'rsi_oversold';
      } else if (snap.adx14 && snap.adx14.adx >= 20 && snap.ema20 && snap.ema50) {
        setupType = 'trend_alignment';
      } else if (snap.candlestickPatterns.length > 0) {
        setupType = 'candlestick_pattern';
      }

      const direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
        analysis.decision === 'BUY'
          ? 'BULLISH'
          : analysis.decision === 'SELL'
          ? 'BEARISH'
          : snap.strengthAnalysis.dominant === 'bullish'
          ? 'BULLISH'
          : snap.strengthAnalysis.dominant === 'bearish'
          ? 'BEARISH'
          : 'NEUTRAL';

      const reasonsText = analysis.reasons.slice(0, 2).join(' · ') || snap.strengthAnalysis.summary;
      const summary = `${inst.symbol} ${tf} [${analysis.decision}]: ${reasonsText}`;
      if (!firstSummary) firstSummary = summary;
      if (analysis.decision !== 'WAIT') detectedAlertsSetup = true;

      const atrVal = snap.atr14 ?? 0;
      const ema20Val = snap.ema20 ?? snap.lastClose;
      const idealEntryZone =
        atrVal > 0
          ? `${(ema20Val - atrVal * 0.25).toFixed(inst.decimals)} – ${(ema20Val + atrVal * 0.25).toFixed(inst.decimals)}`
          : snap.lastClose.toFixed(inst.decimals);

      const scannerKey = `${inst.symbol}:${tf}`;
      const payloadJson = {
        decimals: inst.decimals,
        rsi14: snap.rsi14 !== null ? Number(snap.rsi14.toFixed(2)) : null,
        ema20: snap.ema20 !== null ? Number(snap.ema20.toFixed(inst.decimals)) : null,
        ema50: snap.ema50 !== null ? Number(snap.ema50.toFixed(inst.decimals)) : null,
        ema200: snap.ema200 !== null ? Number(snap.ema200.toFixed(inst.decimals)) : null,
        macd: snap.macd
          ? {
              line: Number(snap.macd.line.toFixed(inst.decimals <= 2 ? 2 : 4)),
              signal: Number(snap.macd.signal.toFixed(inst.decimals <= 2 ? 2 : 4)),
              histogram: Number(snap.macd.histogram.toFixed(inst.decimals <= 2 ? 2 : 4)),
              crossover: snap.macd.crossover,
            }
          : null,
        adx: snap.adx14 ? Number(snap.adx14.adx.toFixed(2)) : null,
        adx14: snap.adx14
          ? {
              adx: Number(snap.adx14.adx.toFixed(2)),
              plusDi: Number(snap.adx14.plusDi.toFixed(2)),
              minusDi: Number(snap.adx14.minusDi.toFixed(2)),
              trendStrength: snap.adx14.trendStrength,
            }
          : null,
        atr: snap.atr14 !== null ? Number(snap.atr14.toFixed(inst.decimals)) : null,
        atr14: snap.atr14 !== null ? Number(snap.atr14.toFixed(inst.decimals)) : null,
        atrPct: snap.atrPct !== null ? Number(snap.atrPct.toFixed(2)) : null,
        bollinger: snap.bollinger
          ? {
              upper: Number(snap.bollinger.upper.toFixed(inst.decimals)),
              middle: Number(snap.bollinger.middle.toFixed(inst.decimals)),
              lower: Number(snap.bollinger.lower.toFixed(inst.decimals)),
              bandwidthPct: Number(snap.bollinger.bandwidthPct.toFixed(2)),
              percentB: Number(snap.bollinger.percentB.toFixed(2)),
            }
          : null,
        stochastic: snap.stochastic
          ? {
              k: Number(snap.stochastic.k.toFixed(2)),
              d: Number(snap.stochastic.d.toFixed(2)),
              zone: snap.stochastic.zone,
            }
          : null,
        supportLevels: snap.supportLevels.map((v) => Number(v.toFixed(inst.decimals))),
        resistanceLevels: snap.resistanceLevels.map((v) => Number(v.toFixed(inst.decimals))),
        pivots: snap.pivots,
        fibonacci: snap.fibonacci,
        volumeAnalysis: snap.volumeAnalysis,
        strengthAnalysis: snap.strengthAnalysis,
        trend: snap.marketStructure.trend,
        marketStructure: snap.marketStructure.structureLabel,
        candlestickPatterns: snap.candlestickPatterns,
        signalDecision: analysis.decision,
        confidenceScore: analysis.confidenceScore,
        entryMin: analysis.entryMin,
        entryMax: analysis.entryMax,
        stopLoss: analysis.stopLoss,
        tp1: analysis.tp1,
        tp2: analysis.tp2,
        tp3: analysis.tp3,
        riskReward: analysis.riskReward,
        reasons: analysis.reasons,
        waitReasons: analysis.waitReasons,
        invalidationConditions: analysis.invalidationConditions,
        idealEntryZone,
        lastCandleAt: validation.lastCandleAt,
        isStale: validation.isStale,
        dataSource: source,
      };

      await db.transaction(async (tx) => {
        await tx
          .insert(marketScannerResults)
          .values({
            scannerKey,
            symbol: inst.symbol,
            timeframe: tf,
            setupType,
            direction,
            strengthScore: analysis.confidenceScore,
            price: snap.lastClose.toFixed(inst.decimals),
            summary,
            indicatorsJson: payloadJson,
            scannedAt: now,
          })
          .onConflictDoUpdate({
            target: marketScannerResults.scannerKey,
            set: {
              symbol: inst.symbol,
              timeframe: tf,
              setupType,
              direction,
              strengthScore: analysis.confidenceScore,
              price: snap.lastClose.toFixed(inst.decimals),
              summary,
              indicatorsJson: payloadJson,
              scannedAt: now,
            },
          });
      });

      opportunitiesDetected++;
    }

    if (latestRefSnap) {
      const activeAlerts = await db
        .select()
        .from(marketAlerts)
        .where(and(eq(marketAlerts.symbol, inst.symbol), eq(marketAlerts.isActive, true)));

      for (const al of activeAlerts) {
        const target = al.targetValue ? Number(al.targetValue) : null;
        let fired = false;
        let msg = '';
        if (al.conditionType === 'price_above' && target !== null && latestRefSnap.lastClose >= target) {
          fired = true;
          msg = `${inst.symbol} reached ${latestRefSnap.lastClose.toFixed(inst.decimals)} (above ${target})`;
        } else if (al.conditionType === 'price_below' && target !== null && latestRefSnap.lastClose <= target) {
          fired = true;
          msg = `${inst.symbol} reached ${latestRefSnap.lastClose.toFixed(inst.decimals)} (below ${target})`;
        } else if (
          al.conditionType === 'rsi_extreme' &&
          latestRefSnap.rsi14 !== null &&
          (latestRefSnap.rsi14 >= 70 || latestRefSnap.rsi14 <= 30)
        ) {
          fired = true;
          msg = `${inst.symbol} RSI extreme: ${latestRefSnap.rsi14.toFixed(1)}`;
        } else if (al.conditionType === 'scanner_setup' && detectedAlertsSetup) {
          fired = true;
          msg = firstSummary;
        }

        if (fired) {
          await db
            .update(marketAlerts)
            .set({ isActive: false, triggeredAt: now })
            .where(eq(marketAlerts.id, al.id));
          await db.insert(notifications).values({
            userId: al.userId,
            title: `Market Alert: ${inst.symbol}`,
            body: msg,
            category: 'signal',
          });
          alertsTriggered++;
        }
      }
    }
  }

  return { scanned, opportunitiesDetected, alertsTriggered };
}

export async function getLatestScannerOverview(filters?: { symbol?: string; timeframe?: string }) {
  const rows = await db
    .select()
    .from(marketScannerResults)
    .orderBy(desc(marketScannerResults.scannedAt))
    .limit(200);

  const deduped = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (filters?.symbol && r.symbol !== filters.symbol) continue;
    if (filters?.timeframe && r.timeframe !== filters.timeframe) continue;
    const key = r.scannerKey || `${r.symbol}:${r.timeframe}`;
    if (!deduped.has(key)) {
      deduped.set(key, r);
    }
  }

  return Array.from(deduped.values());
}
