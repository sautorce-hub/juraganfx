import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  appSettings,
  economicEvents,
  marketInstruments,
  signalHistory,
  signalStrategies,
  tradingSignals,
} from '../../db/schema.ts';
import { computeIndicatorSnapshot, IndicatorSnapshot, OhlcvBar } from './indicators.ts';
import { getStoredCandles, isMarketSessionOpen, SupportedTimeframe, TIMEFRAME_MS } from './ohlcvProvider.ts';

export interface StrategyCandidate {
  strategyCode: string;
  decision: 'BUY' | 'SELL' | 'NO_TRADE';
  entryMin: number;
  entryMax: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskReward: number;
  rawReasons: string[];
  scoreBreakdown: {
    trendScore: number;
    momentumScore: number;
    structureScore: number;
    volatilityScore: number;
    candlestickScore: number;
  };
  invalidationConditions: string;
}

export interface SignalValidationResult {
  passed: boolean;
  reasons: string[];
  confluenceScore: number;
}

function roundPrice(val: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

export function evaluateStrategyModule(
  strategyCode: string,
  bars: OhlcvBar[],
  snap: IndicatorSnapshot,
  htfTrend: 'bullish' | 'bearish' | 'ranging' | null,
  decimals = 5,
  params: Record<string, unknown> = {}
): StrategyCandidate {
  const noTrade: StrategyCandidate = {
    strategyCode,
    decision: 'NO_TRADE',
    entryMin: 0,
    entryMax: 0,
    stopLoss: 0,
    tp1: 0,
    tp2: 0,
    tp3: 0,
    riskReward: 0,
    rawReasons: ['Setup conditions not satisfied'],
    scoreBreakdown: { trendScore: 0, momentumScore: 0, structureScore: 0, volatilityScore: 0, candlestickScore: 0 },
    invalidationConditions: 'N/A',
  };

  if (!snap.atr14 || snap.atr14 <= 0 || !snap.ema20 || !snap.ema50 || snap.rsi14 === null) {
    return noTrade;
  }

  const price = snap.lastClose;
  const atr = snap.atr14;
  const ema200 = snap.ema200 ?? snap.ema100 ?? snap.ema50;
  const atrSlMult = Number(params.atrSlMult ?? 1.4);
  const atrTp1Mult = Number(params.atrTp1Mult ?? 2.2);

  let dir: 'BUY' | 'SELL' | null = null;
  const reasons: string[] = [];

  if (strategyCode === 'trend_following') {
    const adxMin = Number(params.adxThreshold ?? 20);
    if (
      snap.adx14 &&
      snap.adx14.adx >= adxMin &&
      price > snap.ema20 &&
      snap.ema20 > snap.ema50 &&
      snap.ema50 >= ema200 * 0.998 &&
      snap.adx14.plusDi > snap.adx14.minusDi &&
      snap.rsi14 > 50 &&
      snap.rsi14 < 72
    ) {
      dir = 'BUY';
      reasons.push(`EMA 20 > EMA 50 alignment with ADX ${snap.adx14.adx.toFixed(1)} (+DI > -DI)`);
    } else if (
      snap.adx14 &&
      snap.adx14.adx >= adxMin &&
      price < snap.ema20 &&
      snap.ema20 < snap.ema50 &&
      snap.ema50 <= ema200 * 1.002 &&
      snap.adx14.minusDi > snap.adx14.plusDi &&
      snap.rsi14 < 50 &&
      snap.rsi14 > 28
    ) {
      dir = 'SELL';
      reasons.push(`Bearish EMA 20 < EMA 50 alignment with ADX ${snap.adx14.adx.toFixed(1)} (-DI > +DI)`);
    }
  } else if (strategyCode === 'breakout') {
    if (snap.breakout?.bullishBreakout && snap.rsi14 > 52 && snap.rsi14 < 78) {
      dir = 'BUY';
      reasons.push(`Closed candle breakout above 20-bar high (${snap.breakout.rangeHigh.toFixed(decimals)})`);
    } else if (snap.breakout?.bearishBreakout && snap.rsi14 < 48 && snap.rsi14 > 22) {
      dir = 'SELL';
      reasons.push(`Closed candle breakdown below 20-bar low (${snap.breakout.rangeLow.toFixed(decimals)})`);
    }
  } else if (strategyCode === 'pullback') {
    const nearEma20 = Math.abs(price - snap.ema20) <= atr * 0.8;
    if (
      snap.ema20 > snap.ema50 &&
      price > snap.ema50 &&
      nearEma20 &&
      snap.rsi14 >= Number(params.rsiLow ?? 40) &&
      snap.rsi14 <= 62 &&
      price > snap.prevClose
    ) {
      dir = 'BUY';
      reasons.push('Bullish pullback bounce from EMA 20 zone inside higher EMA 50 uptrend');
    } else if (
      snap.ema20 < snap.ema50 &&
      price < snap.ema50 &&
      nearEma20 &&
      snap.rsi14 >= 38 &&
      snap.rsi14 <= Number(params.rsiHigh ?? 60) &&
      price < snap.prevClose
    ) {
      dir = 'SELL';
      reasons.push('Bearish pullback rejection at EMA 20 zone inside EMA 50 downtrend');
    }
  } else if (strategyCode === 'sr_reversal') {
    const nearestSup = snap.supportLevels[snap.supportLevels.length - 1];
    const nearestRes = snap.resistanceLevels[snap.resistanceLevels.length - 1];
    if (
      nearestSup &&
      Math.abs(price - nearestSup) <= atr * 1.1 &&
      snap.rsi14 <= Number(params.rsiOversold ?? 36) &&
      price > snap.prevClose
    ) {
      dir = 'BUY';
      reasons.push(`Support bounce near ${nearestSup.toFixed(decimals)} with oversold RSI (${snap.rsi14.toFixed(1)})`);
    } else if (
      nearestRes &&
      Math.abs(price - nearestRes) <= atr * 1.1 &&
      snap.rsi14 >= Number(params.rsiOverbought ?? 64) &&
      price < snap.prevClose
    ) {
      dir = 'SELL';
      reasons.push(`Resistance rejection near ${nearestRes.toFixed(decimals)} with overbought RSI (${snap.rsi14.toFixed(1)})`);
    }
  } else if (strategyCode === 'momentum') {
    if (
      snap.macd &&
      snap.macd.histogram > 0 &&
      snap.macd.prevHistogram <= 0 &&
      snap.ema9 !== null &&
      snap.ema9 > snap.ema20 &&
      snap.rsi14 > 52 &&
      snap.rsi14 < 74
    ) {
      dir = 'BUY';
      reasons.push('Bullish MACD histogram cross above zero with EMA 9 > EMA 20 momentum');
    } else if (
      snap.macd &&
      snap.macd.histogram < 0 &&
      snap.macd.prevHistogram >= 0 &&
      snap.ema9 !== null &&
      snap.ema9 < snap.ema20 &&
      snap.rsi14 < 48 &&
      snap.rsi14 > 26
    ) {
      dir = 'SELL';
      reasons.push('Bearish MACD histogram cross below zero with EMA 9 < EMA 20 momentum');
    }
  } else if (strategyCode === 'mtf_confirmation') {
    if (
      htfTrend === 'bullish' &&
      snap.marketStructure.trend === 'bullish' &&
      price > snap.ema20 &&
      snap.rsi14 > 48 &&
      snap.rsi14 < 70
    ) {
      dir = 'BUY';
      reasons.push('Multi-timeframe bullish structure alignment confirmed');
    } else if (
      htfTrend === 'bearish' &&
      snap.marketStructure.trend === 'bearish' &&
      price < snap.ema20 &&
      snap.rsi14 < 52 &&
      snap.rsi14 > 30
    ) {
      dir = 'SELL';
      reasons.push('Multi-timeframe bearish structure alignment confirmed');
    }
  } else if (strategyCode === 'volatility_expansion') {
    if (
      snap.bollinger &&
      snap.bollinger.bandwidthPct > snap.bollinger.prevBandwidthPct * 1.05 &&
      price > snap.bollinger.upper &&
      snap.rsi14 > 55 &&
      snap.rsi14 < 80
    ) {
      dir = 'BUY';
      reasons.push('Bollinger Band upward volatility expansion above upper band');
    } else if (
      snap.bollinger &&
      snap.bollinger.bandwidthPct > snap.bollinger.prevBandwidthPct * 1.05 &&
      price < snap.bollinger.lower &&
      snap.rsi14 < 45 &&
      snap.rsi14 > 20
    ) {
      dir = 'SELL';
      reasons.push('Bollinger Band downward volatility expansion below lower band');
    }
  } else if (strategyCode === 'range_trading') {
    const adxMax = Number(params.adxMax ?? 23);
    if (
      snap.adx14 &&
      snap.adx14.adx <= adxMax &&
      snap.bollinger &&
      price <= snap.bollinger.lower * 1.001 &&
      snap.stochastic &&
      snap.stochastic.k < 30
    ) {
      dir = 'BUY';
      reasons.push(`Range mean-reversion long near lower Bollinger (${snap.bollinger.lower.toFixed(decimals)})`);
    } else if (
      snap.adx14 &&
      snap.adx14.adx <= adxMax &&
      snap.bollinger &&
      price >= snap.bollinger.upper * 0.999 &&
      snap.stochastic &&
      snap.stochastic.k > 70
    ) {
      dir = 'SELL';
      reasons.push(`Range mean-reversion short near upper Bollinger (${snap.bollinger.upper.toFixed(decimals)})`);
    }
  }

  if (!dir) return noTrade;

  const entryZonePad = atr * 0.15;
  const entryMin = roundPrice(price - entryZonePad, decimals);
  const entryMax = roundPrice(price + entryZonePad, decimals);

  const slDist = atr * atrSlMult;
  const tp1Dist = atr * atrTp1Mult;
  const tp2Dist = atr * (atrTp1Mult * 1.5);
  const tp3Dist = atr * (atrTp1Mult * 2.1);

  const stopLoss = roundPrice(dir === 'BUY' ? price - slDist : price + slDist, decimals);
  const tp1 = roundPrice(dir === 'BUY' ? price + tp1Dist : price - tp1Dist, decimals);
  const tp2 = roundPrice(dir === 'BUY' ? price + tp2Dist : price - tp2Dist, decimals);
  const tp3 = roundPrice(dir === 'BUY' ? price + tp3Dist : price - tp3Dist, decimals);
  const riskReward = Number((tp1Dist / Math.max(slDist, 1e-9)).toFixed(2));

  // Weighted technical confluence score (0-100) — never represented as probability of winning
  let trendScore = 0;
  if ((dir === 'BUY' && price > snap.ema50) || (dir === 'SELL' && price < snap.ema50)) trendScore += 15;
  if ((dir === 'BUY' && snap.ema20 > snap.ema50) || (dir === 'SELL' && snap.ema20 < snap.ema50)) trendScore += 10;
  if (htfTrend === (dir === 'BUY' ? 'bullish' : 'bearish')) trendScore += 10;

  let momentumScore = 0;
  if (
    snap.macd &&
    ((dir === 'BUY' && snap.macd.histogram > 0) || (dir === 'SELL' && snap.macd.histogram < 0))
  ) {
    momentumScore += 15;
  }
  if ((dir === 'BUY' && snap.rsi14 >= 45 && snap.rsi14 <= 70) || (dir === 'SELL' && snap.rsi14 >= 30 && snap.rsi14 <= 55)) {
    momentumScore += 10;
  }

  let structureScore = 10;
  if (
    (dir === 'BUY' && snap.marketStructure.trend === 'bullish') ||
    (dir === 'SELL' && snap.marketStructure.trend === 'bearish')
  ) {
    structureScore += 10;
  }
  if (snap.adx14 && snap.adx14.adx >= 18) structureScore += 5;

  let volatilityScore = 10;
  if (snap.atrPct !== null && snap.atrPct >= 0.05 && snap.atrPct <= 3.5) volatilityScore += 5;

  let candlestickScore = 0;
  const patJoin = snap.candlestickPatterns.join(' ');
  if (
    (dir === 'BUY' && (patJoin.includes('Bullish') || patJoin.includes('Hammer'))) ||
    (dir === 'SELL' && (patJoin.includes('Bearish') || patJoin.includes('Shooting')))
  ) {
    candlestickScore += 10;
    reasons.push(`Candlestick pattern: ${snap.candlestickPatterns.join(', ')}`);
  }

  return {
    strategyCode,
    decision: dir,
    entryMin,
    entryMax,
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskReward,
    rawReasons: reasons,
    scoreBreakdown: { trendScore, momentumScore, structureScore, volatilityScore, candlestickScore },
    invalidationConditions:
      dir === 'BUY'
        ? `Invalidated if candle closes below SL ${stopLoss.toFixed(decimals)} or EMA 50 breaks bearish before entry.`
        : `Invalidated if candle closes above SL ${stopLoss.toFixed(decimals)} or EMA 50 breaks bullish before entry.`,
  };
}

export function validateSignalCandidate(params: {
  candidate: StrategyCandidate;
  snap: IndicatorSnapshot;
  bars: OhlcvBar[];
  timeframe: SupportedTimeframe;
  sessionRule: string;
  spreadTypicalPips: number;
  pipSize: number;
  minRiskReward: number;
  minConfluenceScore: number;
  maxVolatilityAtrPct: number;
  hasActiveDuplicate: boolean;
  upcomingHighImpactEventTitle: string | null;
  now?: Date;
}): SignalValidationResult {
  const reasons: string[] = [];
  const now = params.now || new Date();

  if (params.candidate.decision === 'NO_TRADE') {
    return { passed: false, reasons: ['Strategy returned NO TRADE'], confluenceScore: 0 };
  }

  // 1. Closed candle confirmation
  const lastBar = params.bars[params.bars.length - 1];
  if (!lastBar || lastBar.isClosed === false) {
    reasons.push('Last candle is not closed');
  }

  // 2. Data freshness check (within 4x timeframe duration)
  const ageMs = now.getTime() - lastBar.time * 1000;
  const maxAgeMs = Math.max(TIMEFRAME_MS[params.timeframe] * 4, 48 * 3600 * 1000);
  if (ageMs > maxAgeMs) {
    reasons.push('Market data timestamp is stale beyond freshness threshold');
  }

  // 3. Market session availability
  if (!isMarketSessionOpen(params.sessionRule, now)) {
    reasons.push('Market session is closed for this instrument');
  }

  // 4. Volatility threshold check
  if (params.snap.atrPct !== null && params.snap.atrPct > params.maxVolatilityAtrPct) {
    reasons.push(`Volatility ATR% (${params.snap.atrPct.toFixed(2)}%) exceeds max limit`);
  }

  // 5. Spread & distance feasibility
  const slDist = Math.abs(params.snap.lastClose - params.candidate.stopLoss);
  const spreadPrice = params.spreadTypicalPips * params.pipSize;
  if (spreadPrice > 0 && slDist <= spreadPrice * 2.5) {
    reasons.push('Stop Loss distance too narrow relative to typical spread');
  }

  // 6. Minimum Risk-to-Reward check
  if (params.candidate.riskReward < params.minRiskReward) {
    reasons.push(`Risk:Reward ${params.candidate.riskReward} below minimum ${params.minRiskReward}`);
  }

  // 7. High-impact economic news blackout window check
  if (params.upcomingHighImpactEventTitle) {
    reasons.push(`High-impact economic event imminent: ${params.upcomingHighImpactEventTitle}`);
  }

  // 8. Duplicate / active signal suppression
  if (params.hasActiveDuplicate) {
    reasons.push('An active or pending signal already exists for this instrument and timeframe');
  }

  // 9. Confluence score threshold
  const sb = params.candidate.scoreBreakdown;
  const confluenceScore = Math.min(
    100,
    sb.trendScore + sb.momentumScore + sb.structureScore + sb.volatilityScore + sb.candlestickScore
  );
  if (confluenceScore < params.minConfluenceScore) {
    reasons.push(`Confluence score ${confluenceScore} below minimum ${params.minConfluenceScore}`);
  }

  return {
    passed: reasons.length === 0,
    reasons,
    confluenceScore,
  };
}

export async function runAutomatedSignalScan(options?: {
  timeframe?: SupportedTimeframe;
  symbols?: string[];
}): Promise<{
  scannedInstruments: number;
  signalsGenerated: number;
  rejectedReasons: Array<{ symbol: string; strategy: string; reasons: string[] }>;
}> {
  if (process.env.ENABLE_SIGNAL_ENGINE === 'false') {
    return { scannedInstruments: 0, signalsGenerated: 0, rejectedReasons: [] };
  }

  const tf: SupportedTimeframe = options?.timeframe || 'H4';
  const instruments = await db
    .select()
    .from(marketInstruments)
    .where(and(eq(marketInstruments.isEnabled, true), eq(marketInstruments.providerSupported, true)));

  const filteredInsts = options?.symbols?.length
    ? instruments.filter((i) => options.symbols!.includes(i.symbol))
    : instruments;

  const strategies = await db
    .select()
    .from(signalStrategies)
    .where(eq(signalStrategies.isEnabled, true));

  const [pubModeSetting] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'signal_publication_mode'));
  const publicationMode = pubModeSetting?.value || 'auto_approval';

  const now = new Date();
  const windowStart = new Date(now.getTime() - 45 * 60 * 1000);
  const windowEnd = new Date(now.getTime() + 90 * 60 * 1000);
  const highImpactEvents = await db
    .select()
    .from(economicEvents)
    .where(
      and(
        eq(economicEvents.impact, 'high'),
        gte(economicEvents.eventTime, windowStart),
        lte(economicEvents.eventTime, windowEnd)
      )
    );

  let signalsGenerated = 0;
  const rejectedReasons: Array<{ symbol: string; strategy: string; reasons: string[] }> = [];

  for (const inst of filteredInsts) {
    const { bars } = await getStoredCandles(inst.symbol, tf, 220);
    if (bars.length < 35) continue;

    const snap = computeIndicatorSnapshot(bars);
    if (!snap) continue;

    const htfTf: SupportedTimeframe = tf === 'H4' ? 'D1' : 'H4';
    const htfData = await getStoredCandles(inst.symbol, htfTf, 100);
    const htfSnap = htfData.bars.length >= 30 ? computeIndicatorSnapshot(htfData.bars) : null;
    const htfTrend = htfSnap?.marketStructure.trend ?? null;

    const activeExisting = await db
      .select()
      .from(tradingSignals)
      .where(
        and(
          eq(tradingSignals.instrument, inst.symbol),
          eq(tradingSignals.timeframe, tf),
          inArray(tradingSignals.status, ['pending_entry', 'active', 'tp1_reached', 'tp2_reached'])
        )
      );

    const matchingEvent = highImpactEvents.find((ev) =>
      inst.symbol.toUpperCase().includes(ev.currency.toUpperCase())
    );

    for (const strat of strategies) {
      const candidate = evaluateStrategyModule(
        strat.code,
        bars,
        snap,
        htfTrend,
        inst.decimals,
        (strat.configJson || {}) as Record<string, unknown>
      );
      if (candidate.decision === 'NO_TRADE') continue;

      const validation = validateSignalCandidate({
        candidate,
        snap,
        bars,
        timeframe: tf,
        sessionRule: inst.sessionRule,
        spreadTypicalPips: Number(inst.spreadTypicalPips),
        pipSize: Number(inst.pipSize),
        minRiskReward: Number(strat.minRiskReward),
        minConfluenceScore: strat.minConfluenceScore,
        maxVolatilityAtrPct: Number(strat.maxVolatilityAtrPct),
        hasActiveDuplicate: activeExisting.length > 0,
        upcomingHighImpactEventTitle: matchingEvent?.title || null,
        now,
      });

      if (!validation.passed) {
        rejectedReasons.push({ symbol: inst.symbol, strategy: strat.code, reasons: validation.reasons });
        continue;
      }

      const approvalStatus =
        publicationMode === 'auto_publish'
          ? 'approved'
          : publicationMode === 'auto_approval'
          ? 'pending_approval'
          : 'pending_approval';

      const signalStatus = approvalStatus === 'approved' ? 'active' : 'pending_entry';
      const expiresAt = new Date(now.getTime() + Math.max(TIMEFRAME_MS[tf] * 12, 24 * 3600 * 1000));
      const dec = inst.decimals;

      const [created] = await db
        .insert(tradingSignals)
        .values({
          instrument: inst.symbol,
          direction: candidate.decision,
          entryRange: `${candidate.entryMin.toFixed(dec)} - ${candidate.entryMax.toFixed(dec)}`,
          entryMin: candidate.entryMin.toFixed(6),
          entryMax: candidate.entryMax.toFixed(6),
          stopLoss: candidate.stopLoss.toFixed(dec),
          stopLossNum: candidate.stopLoss.toFixed(6),
          tp1: candidate.tp1.toFixed(dec),
          tp1Num: candidate.tp1.toFixed(6),
          tp2: candidate.tp2.toFixed(dec),
          tp2Num: candidate.tp2.toFixed(6),
          tp3: candidate.tp3.toFixed(dec),
          tp3Num: candidate.tp3.toFixed(6),
          riskReward: `1:${candidate.riskReward.toFixed(2)}`,
          timeframe: tf,
          strategyCode: strat.code,
          confluenceScore: validation.confluenceScore,
          marketTrend: snap.marketStructure.trend,
          indicatorsJson: {
            ema20: snap.ema20,
            ema50: snap.ema50,
            ema200: snap.ema200,
            rsi14: snap.rsi14,
            macd: snap.macd,
            atr14: snap.atr14,
            adx14: snap.adx14,
            scoreBreakdown: candidate.scoreBreakdown,
          },
          marketStructureJson: snap.marketStructure,
          supportingLevelsJson: {
            supports: snap.supportLevels,
            resistances: snap.resistanceLevels,
          },
          marketDataAt: new Date(bars[bars.length - 1].time * 1000),
          expiresAt,
          invalidationConditions: candidate.invalidationConditions,
          analysis: `${strat.name}: ${candidate.rawReasons.join(' | ')}. Market structure: ${snap.marketStructure.structureLabel}. Confluence Score: ${validation.confluenceScore}/100 (indicator metric only — not a win probability guarantee).`,
          vipOnly: true,
          minMembershipTier: 'gold',
          publicationMode,
          approvalStatus,
          status: signalStatus,
        })
        .returning();

      await db.insert(signalHistory).values({
        signalId: created.id,
        previousStatus: null,
        newStatus: signalStatus,
        changeNote: `Generated by ${strat.code} (${publicationMode})`,
        snapshotJson: { confluenceScore: validation.confluenceScore, riskReward: candidate.riskReward },
      });

      signalsGenerated++;
      break; // one signal per instrument per scan pass
    }
  }

  return {
    scannedInstruments: filteredInsts.length,
    signalsGenerated,
    rejectedReasons,
  };
}
