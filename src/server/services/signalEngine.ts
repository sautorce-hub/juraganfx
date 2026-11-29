import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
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
import {
  getStoredCandles,
  isMarketSessionOpen,
  SupportedTimeframe,
  TIMEFRAME_MS,
  validateOhlcvBars,
} from './ohlcvProvider.ts';
import { evaluateSignalLifecycleTick } from './signalMonitor.ts';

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

export interface MultiIndicatorSetupAnalysis {
  symbol: string;
  timeframe: SupportedTimeframe;
  decision: 'BUY' | 'SELL' | 'WAIT';
  confidenceScore: number;
  entryMin: number | null;
  entryMax: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  riskReward: number | null;
  trendDirection: 'bullish' | 'bearish' | 'ranging';
  marketStructure: string;
  bullishPct: number;
  bearishPct: number;
  reasons: string[];
  waitReasons: string[];
  candleTime: number;
  invalidationConditions: string;
}

export const SIGNAL_ALLOWED_PAIRS = ['XAU/USD', 'BTC/USD'] as const;
export const SIGNAL_ALLOWED_TIMEFRAMES: SupportedTimeframe[] = ['M5', 'M15', 'M30', 'H1'];

export const SIGNAL_MAX_DURATION_MS: Record<string, number> = {
  'XAU/USD': 4 * 60 * 60 * 1000,
  'BTC/USD': 6 * 60 * 60 * 1000,
};

export const SIGNAL_OPEN_STATUSES = [
  'pending_entry',
  'active',
  'be_active',
  'tp1_reached',
  'tp2_reached',
] as const;

export function isSignalPairAllowed(symbol: string): boolean {
  const norm = symbol.trim().toUpperCase();
  return (SIGNAL_ALLOWED_PAIRS as readonly string[]).includes(norm);
}

export function isSignalTimeframeAllowed(timeframe: string): boolean {
  const norm = timeframe.trim().toUpperCase();
  return (SIGNAL_ALLOWED_TIMEFRAMES as readonly string[]).includes(norm);
}

export function getSignalMaxDurationMs(instrument: string): number {
  const norm = instrument.trim().toUpperCase();
  return SIGNAL_MAX_DURATION_MS[norm] ?? 4 * 60 * 60 * 1000;
}

export function buildSignalKey(
  instrument: string,
  timeframe: string,
  direction: string,
  strategyCode = 'multi_indicator'
): string {
  return `${instrument.toUpperCase()}:${timeframe.toUpperCase()}:${direction.toUpperCase()}:${strategyCode.toLowerCase()}`;
}

function roundPrice(val: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

interface StructuredSlAndTargetsResult {
  valid: boolean;
  reason?: string;
  entryMin: number;
  entryMax: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskReward: number;
  slDist: number;
}

export function computeStructuredSlAndRTargets(params: {
  symbol?: string;
  direction: 'BUY' | 'SELL';
  price: number;
  atr: number;
  bars: OhlcvBar[];
  snap: IndicatorSnapshot;
  decimals: number;
  spreadPrice?: number;
  minRiskReward?: number;
}): StructuredSlAndTargetsResult {
  const { direction, price, atr, bars, snap, decimals } = params;
  const spreadPrice = params.spreadPrice ?? 0;
  const recentBars = bars.slice(-6);
  const swingLow = recentBars.length > 0 ? Math.min(...recentBars.map((b) => b.low)) : price - atr * 1.4;
  const swingHigh = recentBars.length > 0 ? Math.max(...recentBars.map((b) => b.high)) : price + atr * 1.4;

  const nearestSup =
    snap.supportLevels
      .filter((s) => s < price && price - s <= atr * 2.25)
      .sort((a, b) => b - a)[0] ?? swingLow;
  const nearestRes =
    snap.resistanceLevels
      .filter((r) => r > price && r - price <= atr * 2.25)
      .sort((a, b) => a - b)[0] ?? swingHigh;

  const structureRef =
    direction === 'BUY'
      ? Math.max(swingLow, nearestSup < price ? nearestSup : swingLow)
      : Math.min(swingHigh, nearestRes > price ? nearestRes : swingHigh);

  const rawStructDist =
    direction === 'BUY' ? price - (structureRef - atr * 0.25) : structureRef + atr * 0.25 - price;

  const minFloorDist = Math.max(atr * 1.15, spreadPrice * 3, price * 0.0008);
  const maxAtrSlDist = atr * 2.5;
  const normSym = (params.symbol || '').toUpperCase();
  const maxPctCap = normSym.includes('BTC') ? 0.032 : normSym.includes('XAU') ? 0.018 : 0.025;

  let slDist = rawStructDist > 0 ? rawStructDist : atr * 1.4;
  if (slDist < minFloorDist) {
    slDist = Math.max(atr * 1.3, minFloorDist);
  }

  if (slDist > maxAtrSlDist || (price > 0 && slDist / price > maxPctCap)) {
    return {
      valid: false,
      reason: `Stop Loss (${((slDist / Math.max(price, 1)) * 100).toFixed(2)}%) too wide relative to ATR/structure; signal rejected.`,
      entryMin: price,
      entryMax: price,
      stopLoss: price,
      tp1: price,
      tp2: price,
      tp3: price,
      riskReward: 0,
      slDist,
    };
  }

  const tp1Dist = slDist * 1.0; // +1R
  const tp2Dist = slDist * 1.5; // +1.5R
  const tp3Dist = slDist * 2.0; // +2R
  const entryPad = Math.min(atr * 0.12, slDist * 0.1);

  const entryMin = roundPrice(price - entryPad, decimals);
  const entryMax = roundPrice(price + entryPad, decimals);
  const entryMid = (entryMin + entryMax) / 2;

  const stopLoss = roundPrice(direction === 'BUY' ? entryMid - slDist : entryMid + slDist, decimals);
  const tp1 = roundPrice(direction === 'BUY' ? entryMid + tp1Dist : entryMid - tp1Dist, decimals);
  const tp2 = roundPrice(direction === 'BUY' ? entryMid + tp2Dist : entryMid - tp2Dist, decimals);
  const tp3 = roundPrice(direction === 'BUY' ? entryMid + tp3Dist : entryMid - tp3Dist, decimals);

  const actualRisk = Math.abs(entryMid - stopLoss);
  const maxRr = actualRisk > 0 ? Number((Math.abs(tp3 - entryMid) / actualRisk).toFixed(2)) : 2.0;

  const reqRr = params.minRiskReward ?? 1.5;
  if (maxRr < Math.min(reqRr, 1.95)) {
    return {
      valid: false,
      reason: `Risk:Reward 1:${maxRr.toFixed(2)} below viable threshold`,
      entryMin,
      entryMax,
      stopLoss,
      tp1,
      tp2,
      tp3,
      riskReward: maxRr,
      slDist: actualRisk,
    };
  }

  return {
    valid: true,
    entryMin,
    entryMax,
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskReward: maxRr,
    slDist: actualRisk,
  };
}

export function analyzeMultiIndicatorSetup(params: {
  symbol: string;
  timeframe: SupportedTimeframe;
  bars: OhlcvBar[];
  snap: IndicatorSnapshot;
  htfTrend: 'bullish' | 'bearish' | 'ranging' | null;
  decimals: number;
  minRiskReward?: number;
  isStale?: boolean;
  upcomingHighImpactEventTitle?: string | null;
  now?: Date;
}): MultiIndicatorSetupAnalysis {
  const { symbol, timeframe, bars, snap, htfTrend, decimals } = params;
  const minRr = params.minRiskReward ?? 1.5;
  const price = snap.lastClose;
  const atr = snap.atr14 ?? Math.abs(bars[bars.length - 1].high - bars[bars.length - 1].low);
  const reasons: string[] = [];
  const waitReasons: string[] = [];

  if (params.isStale) {
    waitReasons.push('Market candle feed is stale; signal paused to prevent unreliable entries.');
  }
  if (params.upcomingHighImpactEventTitle) {
    waitReasons.push(`High-impact economic blackout active (${params.upcomingHighImpactEventTitle}).`);
  }

  let bullPoints = 0;
  let bearPoints = 0;

  // 1. EMA 20/50/200 alignment
  if (snap.ema20 !== null && snap.ema50 !== null) {
    if (price > snap.ema20 && snap.ema20 > snap.ema50) {
      bullPoints += 22;
      reasons.push(`Price (${price.toFixed(decimals)}) above bullish EMA 20 > EMA 50 stack`);
    } else if (price < snap.ema20 && snap.ema20 < snap.ema50) {
      bearPoints += 22;
      reasons.push(`Price (${price.toFixed(decimals)}) below bearish EMA 20 < EMA 50 stack`);
    } else {
      waitReasons.push('EMA 20 & EMA 50 are overlapping or transitioning without clean separation');
    }
  }
  if (snap.ema200 !== null) {
    if (price > snap.ema200) {
      bullPoints += 12;
      reasons.push(`Macro trend filter positive above EMA 200 (${snap.ema200.toFixed(decimals)})`);
    } else {
      bearPoints += 12;
      reasons.push(`Macro trend filter negative below EMA 200 (${snap.ema200.toFixed(decimals)})`);
    }
  }

  // 2. RSI(14) momentum & exhaustion check
  if (snap.rsi14 !== null) {
    if (snap.rsi14 >= 53 && snap.rsi14 <= 70) {
      bullPoints += 16;
      reasons.push(`RSI(14) bullish momentum zone at ${snap.rsi14.toFixed(2)}`);
    } else if (snap.rsi14 <= 47 && snap.rsi14 >= 30) {
      bearPoints += 16;
      reasons.push(`RSI(14) bearish momentum zone at ${snap.rsi14.toFixed(2)}`);
    } else if (snap.rsi14 > 75) {
      waitReasons.push(`RSI(14) overbought at ${snap.rsi14.toFixed(2)} (high chasing risk)`);
    } else if (snap.rsi14 < 25) {
      waitReasons.push(`RSI(14) oversold at ${snap.rsi14.toFixed(2)} (bounce/reversal risk)`);
    } else {
      waitReasons.push(`RSI(14) neutral at ${snap.rsi14.toFixed(2)}`);
    }
  }

  // 3. MACD(12,26,9)
  if (snap.macd) {
    if (snap.macd.line > snap.macd.signal && snap.macd.histogram > 0) {
      bullPoints += snap.macd.crossover === 'bullish' ? 18 : 14;
      reasons.push(
        snap.macd.crossover === 'bullish'
          ? 'Fresh bullish MACD histogram cross above signal line'
          : 'MACD bullish histogram expansion above zero'
      );
    } else if (snap.macd.line < snap.macd.signal && snap.macd.histogram < 0) {
      bearPoints += snap.macd.crossover === 'bearish' ? 18 : 14;
      reasons.push(
        snap.macd.crossover === 'bearish'
          ? 'Fresh bearish MACD histogram cross below signal line'
          : 'MACD bearish histogram expansion below zero'
      );
    }
  }

  // 4. ADX(14) + DI+/DI-
  if (snap.adx14) {
    if (snap.adx14.adx >= 20) {
      if (snap.adx14.plusDi > snap.adx14.minusDi) {
        bullPoints += snap.adx14.adx >= 25 ? 16 : 11;
        reasons.push(
          `ADX(14) ${snap.adx14.adx.toFixed(2)} confirms trend with +DI (${snap.adx14.plusDi.toFixed(1)}) > -DI (${snap.adx14.minusDi.toFixed(1)})`
        );
      } else {
        bearPoints += snap.adx14.adx >= 25 ? 16 : 11;
        reasons.push(
          `ADX(14) ${snap.adx14.adx.toFixed(2)} confirms downtrend with -DI (${snap.adx14.minusDi.toFixed(1)}) > +DI (${snap.adx14.plusDi.toFixed(1)})`
        );
      }
    } else {
      waitReasons.push(`ADX(14) weak at ${snap.adx14.adx.toFixed(2)} (< 20 ranging regime)`);
    }
  }

  // 5. Market Structure & Higher Timeframe alignment
  if (snap.marketStructure.trend === 'bullish') {
    bullPoints += 12;
    reasons.push(`Market structure: ${snap.marketStructure.structureLabel}`);
  } else if (snap.marketStructure.trend === 'bearish') {
    bearPoints += 12;
    reasons.push(`Market structure: ${snap.marketStructure.structureLabel}`);
  } else {
    waitReasons.push(`Market structure in ${snap.marketStructure.structureLabel}`);
  }

  if (htfTrend === 'bullish') bullPoints += 8;
  else if (htfTrend === 'bearish') bearPoints += 8;

  // 6. Stochastic & Bollinger confirmation
  if (snap.stochastic) {
    if (snap.stochastic.k > snap.stochastic.d && snap.stochastic.k < 80) {
      bullPoints += 6;
    } else if (snap.stochastic.k < snap.stochastic.d && snap.stochastic.k > 20) {
      bearPoints += 6;
    }
  }
  if (snap.bollinger) {
    if (price > snap.bollinger.middle && price < snap.bollinger.upper) {
      bullPoints += 4;
    } else if (price < snap.bollinger.middle && price > snap.bollinger.lower) {
      bearPoints += 4;
    }
  }
  if (snap.volumeAnalysis.available && snap.volumeAnalysis.volumeRatio !== null && snap.volumeAnalysis.volumeRatio >= 1.15) {
    if (bullPoints > bearPoints) {
      bullPoints += 4;
      reasons.push(`Volume confirmation (${snap.volumeAnalysis.volumeRatio.toFixed(2)}x 20-bar average)`);
    } else if (bearPoints > bullPoints) {
      bearPoints += 4;
      reasons.push(`Volume confirmation (${snap.volumeAnalysis.volumeRatio.toFixed(2)}x 20-bar average)`);
    }
  }

  const netDiff = Math.abs(bullPoints - bearPoints);
  const maxSide = Math.max(bullPoints, bearPoints);
  const confidenceScore = Math.min(100, Math.round(maxSide));

  let decision: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  if (!params.isStale && !params.upcomingHighImpactEventTitle && netDiff >= 24 && confidenceScore >= 58) {
    decision = bullPoints > bearPoints ? 'BUY' : 'SELL';
  } else {
    if (netDiff < 24) {
      waitReasons.push('Directional bias conflicted across trend and momentum oscillators');
    }
    if (confidenceScore < 58) {
      waitReasons.push(`Confluence confidence ${confidenceScore}/100 below institutional 58/100 floor`);
    }
  }

  const expectedHtf = decision === 'BUY' ? 'bullish' : decision === 'SELL' ? 'bearish' : null;
  if (decision !== 'WAIT' && timeframe === 'M5') {
    const adxVal = snap.adx14?.adx ?? 0;
    if (confidenceScore < 74 || adxVal < 25 || (htfTrend && expectedHtf && htfTrend !== expectedHtf)) {
      decision = 'WAIT';
      waitReasons.push(
        `M5 entry requires high confidence (>= 74%), ADX >= 25, and higher-timeframe trend alignment (conf=${confidenceScore}%, ADX=${adxVal.toFixed(1)}).`
      );
    }
  }

  if (decision === 'WAIT') {
    return {
      symbol,
      timeframe,
      decision: 'WAIT',
      confidenceScore,
      entryMin: null,
      entryMax: null,
      stopLoss: null,
      tp1: null,
      tp2: null,
      tp3: null,
      riskReward: null,
      trendDirection: snap.marketStructure.trend,
      marketStructure: snap.marketStructure.structureLabel,
      bullishPct: snap.strengthAnalysis.bullishPct,
      bearishPct: snap.strengthAnalysis.bearishPct,
      reasons: [...waitReasons, ...reasons.slice(0, 3)],
      waitReasons,
      candleTime: snap.lastCandleTime,
      invalidationConditions: 'WAIT / NO TRADE — wait for clean ADX >= 20 trend alignment or clear S/R breakout.',
    };
  }

  const levels = computeStructuredSlAndRTargets({
    symbol,
    direction: decision,
    price,
    atr,
    bars,
    snap,
    decimals,
    minRiskReward: minRr,
  });

  if (!levels.valid) {
    const rejReasons = [levels.reason || 'Risk/Reward or SL structure unsuitable.', ...waitReasons];
    return {
      symbol,
      timeframe,
      decision: 'WAIT',
      confidenceScore,
      entryMin: null,
      entryMax: null,
      stopLoss: null,
      tp1: null,
      tp2: null,
      tp3: null,
      riskReward: null,
      trendDirection: snap.marketStructure.trend,
      marketStructure: snap.marketStructure.structureLabel,
      bullishPct: snap.strengthAnalysis.bullishPct,
      bearishPct: snap.strengthAnalysis.bearishPct,
      reasons: [...rejReasons, ...reasons.slice(0, 2)],
      waitReasons: rejReasons,
      candleTime: snap.lastCandleTime,
      invalidationConditions: levels.reason || 'WAIT / NO TRADE — Stop Loss distance too wide or R:R insufficient.',
    };
  }

  const { entryMin, entryMax, stopLoss, tp1, tp2, tp3, riskReward } = levels;

  return {
    symbol,
    timeframe,
    decision,
    confidenceScore,
    entryMin,
    entryMax,
    stopLoss,
    tp1,
    tp2,
    tp3,
    riskReward,
    trendDirection: snap.marketStructure.trend,
    marketStructure: snap.marketStructure.structureLabel,
    bullishPct: snap.strengthAnalysis.bullishPct,
    bearishPct: snap.strengthAnalysis.bearishPct,
    reasons: reasons.slice(0, 6),
    waitReasons: [],
    candleTime: snap.lastCandleTime,
    invalidationConditions:
      decision === 'BUY'
        ? `Invalidated on candle close below SL ${stopLoss.toFixed(decimals)} or bearish EMA 20/50 crossover.`
        : `Invalidated on candle close above SL ${stopLoss.toFixed(decimals)} or bullish EMA 20/50 crossover.`,
  };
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
    const nearEma20 = Math.abs(price - snap.ema20) <= atr * 0.85;
    if (
      snap.ema20 > snap.ema50 &&
      price > snap.ema50 &&
      nearEma20 &&
      snap.rsi14 >= Number(params.rsiLow ?? 40) &&
      snap.rsi14 <= 64 &&
      price > snap.prevClose
    ) {
      dir = 'BUY';
      reasons.push('Bullish pullback bounce from EMA 20 zone inside higher EMA 50 uptrend');
    } else if (
      snap.ema20 < snap.ema50 &&
      price < snap.ema50 &&
      nearEma20 &&
      snap.rsi14 >= 36 &&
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
      Math.abs(price - nearestSup) <= atr * 1.15 &&
      snap.rsi14 <= Number(params.rsiOversold ?? 36) &&
      price > snap.prevClose
    ) {
      dir = 'BUY';
      reasons.push(`Support bounce near ${nearestSup.toFixed(decimals)} with oversold RSI (${snap.rsi14.toFixed(1)})`);
    } else if (
      nearestRes &&
      Math.abs(price - nearestRes) <= atr * 1.15 &&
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
      snap.rsi14 > 50 &&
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
      snap.rsi14 < 50 &&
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
      snap.rsi14 < 72
    ) {
      dir = 'BUY';
      reasons.push('Multi-timeframe bullish structure alignment confirmed');
    } else if (
      htfTrend === 'bearish' &&
      snap.marketStructure.trend === 'bearish' &&
      price < snap.ema20 &&
      snap.rsi14 < 52 &&
      snap.rsi14 > 28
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

  const levels = computeStructuredSlAndRTargets({
    symbol: typeof params.symbol === 'string' ? params.symbol : undefined,
    direction: dir,
    price,
    atr,
    bars,
    snap,
    decimals,
  });
  if (!levels.valid) {
    return {
      ...noTrade,
      rawReasons: [levels.reason || 'Stop Loss too wide relative to structure/ATR'],
    };
  }
  const { entryMin, entryMax, stopLoss, tp1, tp2, tp3, riskReward } = levels;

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
  if ((dir === 'BUY' && snap.rsi14 >= 45 && snap.rsi14 <= 72) || (dir === 'SELL' && snap.rsi14 >= 28 && snap.rsi14 <= 55)) {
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
  instrument?: string;
  candidate: StrategyCandidate;
  snap: IndicatorSnapshot;
  bars: OhlcvBar[];
  timeframe: SupportedTimeframe;
  htfTrend?: 'bullish' | 'bearish' | 'ranging' | null;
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

  if (params.instrument && !isSignalPairAllowed(params.instrument)) {
    reasons.push(`Instrument ${params.instrument} is not enabled; only XAU/USD and BTC/USD signals are active`);
  }

  if (!isSignalTimeframeAllowed(params.timeframe)) {
    reasons.push(`Timeframe ${params.timeframe} above H1 is prohibited for signal entries`);
  }

  if (params.candidate.decision === 'NO_TRADE') {
    return { passed: false, reasons: ['Strategy returned NO TRADE'], confluenceScore: 0 };
  }

  const lastBar = params.bars[params.bars.length - 1];
  if (!lastBar || lastBar.isClosed === false) {
    reasons.push('Last candle is not closed');
  }

  const ageMs = now.getTime() - lastBar.time * 1000;
  const maxAgeMs = Math.max(TIMEFRAME_MS[params.timeframe] * 4, 48 * 3600 * 1000);
  if (ageMs > maxAgeMs) {
    reasons.push('Market data timestamp is stale beyond freshness threshold');
  }

  if (!isMarketSessionOpen(params.sessionRule, now)) {
    reasons.push('Market session is closed for this instrument');
  }

  if (params.snap.atrPct !== null && params.snap.atrPct > params.maxVolatilityAtrPct) {
    reasons.push(`Volatility ATR% (${params.snap.atrPct.toFixed(2)}%) exceeds max limit`);
  }

  const entryMid = (params.candidate.entryMin + params.candidate.entryMax) / 2;
  const slDist = Math.abs(entryMid - params.candidate.stopLoss);
  const spreadPrice = params.spreadTypicalPips * params.pipSize;
  if (spreadPrice > 0 && slDist <= spreadPrice * 2.5) {
    reasons.push('Stop Loss distance too narrow relative to typical spread');
  }
  const atr = params.snap.atr14 ?? slDist;
  if (atr > 0 && slDist > atr * 2.6) {
    reasons.push('Stop Loss distance too wide relative to ATR and market structure');
  }

  const tp1R = slDist > 0 ? Math.abs(params.candidate.tp1 - entryMid) / slDist : 0;
  const tp2R = slDist > 0 ? Math.abs(params.candidate.tp2 - entryMid) / slDist : 0;
  const tp3R = slDist > 0 ? Math.abs(params.candidate.tp3 - entryMid) / slDist : 0;
  if (tp1R < 0.95 || tp2R < 1.45 || tp3R < Math.max(params.minRiskReward, 1.9)) {
    reasons.push(`Take Profit R-units (${tp1R.toFixed(2)}R/${tp2R.toFixed(2)}R/${tp3R.toFixed(2)}R) or Risk:Reward below required 1R/1.5R/2R`);
  }

  if (params.candidate.riskReward < params.minRiskReward) {
    reasons.push(`Risk:Reward ${params.candidate.riskReward} below minimum ${params.minRiskReward}`);
  }

  if (params.upcomingHighImpactEventTitle) {
    reasons.push(`High-impact economic event imminent: ${params.upcomingHighImpactEventTitle}`);
  }

  if (params.hasActiveDuplicate) {
    reasons.push('An active or pending signal already exists for this pair (strict 1 active signal per pair)');
  }

  const sb = params.candidate.scoreBreakdown;
  const confluenceScore = Math.min(
    100,
    sb.trendScore + sb.momentumScore + sb.structureScore + sb.volatilityScore + sb.candlestickScore
  );
  const minConf = params.timeframe === 'M5' ? Math.max(params.minConfluenceScore, 74) : params.minConfluenceScore;
  if (confluenceScore < minConf) {
    reasons.push(`Confluence score ${confluenceScore} below minimum ${minConf}`);
  }

  if (params.timeframe === 'M5') {
    const adx = params.snap.adx14?.adx ?? 0;
    const expHtf = params.candidate.decision === 'BUY' ? 'bullish' : 'bearish';
    if (adx < 25) {
      reasons.push(`M5 requires strong trend (ADX ${adx.toFixed(1)} < 25)`);
    }
    if (params.htfTrend && params.htfTrend !== expHtf) {
      reasons.push(`M5 direction conflicts with higher-timeframe trend (${params.htfTrend})`);
    }
  }

  return {
    passed: reasons.length === 0,
    reasons,
    confluenceScore,
  };
}

function buildDetailedSignalIndicatorsJson(
  snap: IndicatorSnapshot,
  candidate: StrategyCandidate,
  decimals: number,
  existingIndicators?: Record<string, unknown> | null
) {
  const entryMid = (candidate.entryMin + candidate.entryMax) / 2;
  const preservedBe = existingIndicators
    ? {
        beActive: Boolean(existingIndicators.beActive),
        beActivatedAt: existingIndicators.beActivatedAt ?? null,
        bePrice: existingIndicators.bePrice ?? entryMid,
        initialStopLoss: existingIndicators.initialStopLoss ?? candidate.stopLoss,
        effectiveStopLoss: existingIndicators.effectiveStopLoss ?? candidate.stopLoss,
      }
    : {
        beActive: false,
        beActivatedAt: null,
        bePrice: entryMid,
        initialStopLoss: candidate.stopLoss,
        effectiveStopLoss: candidate.stopLoss,
      };

  return {
    decimals,
    ...preservedBe,
    tp1R: 1.0,
    tp2R: 1.5,
    tp3R: 2.0,
    conservativeRiskRangePct: '0.50-1.00',
    ema20: snap.ema20,
    ema50: snap.ema50,
    ema200: snap.ema200,
    rsi14: snap.rsi14,
    macd: snap.macd,
    atr14: snap.atr14,
    atrPct: snap.atrPct,
    adx14: snap.adx14,
    bollinger: snap.bollinger,
    stochastic: snap.stochastic,
    pivots: snap.pivots,
    fibonacci: snap.fibonacci,
    supportLevels: snap.supportLevels,
    resistanceLevels: snap.resistanceLevels,
    candlestickPatterns: snap.candlestickPatterns,
    volumeAnalysis: snap.volumeAnalysis,
    strengthAnalysis: snap.strengthAnalysis,
    scoreBreakdown: candidate.scoreBreakdown,
  };
}

let automatedScanMutex: Promise<void> = Promise.resolve();

async function upsertOrInsertSignalTx(params: {
  instrument: string;
  timeframe: SupportedTimeframe;
  decimals: number;
  candidate: StrategyCandidate;
  confluenceScore: number;
  snap: IndicatorSnapshot;
  candleTime: Date;
  expiresAt: Date;
  publicationMode: string;
  approvalStatus: string;
  signalStatus: string;
  strategyName: string;
  now: Date;
}): Promise<'created' | 'updated' | 'skipped'> {
  if (!isSignalPairAllowed(params.instrument) || !isSignalTimeframeAllowed(params.timeframe)) {
    return 'skipped';
  }

  const { candidate, snap, decimals: dec, now } = params;
  const key = buildSignalKey(params.instrument, params.timeframe, candidate.decision, candidate.strategyCode);

  try {
    return await db.transaction(async (tx) => {
      // Strict 1 active signal per pair across ALL timeframes & directions
      const activeForPair = await tx
        .select()
        .from(tradingSignals)
        .where(
          and(
            eq(tradingSignals.instrument, params.instrument),
            inArray(tradingSignals.status, [...SIGNAL_OPEN_STATUSES]),
            sql`${tradingSignals.closedAt} IS NULL`
          )
        )
        .limit(1);

      const existingActive = activeForPair[0];
      const reasons = candidate.rawReasons;
      const analysisText = `${params.strategyName}: ${reasons.join(' | ')}. Market structure: ${snap.marketStructure.structureLabel}. Confidence Score: ${params.confluenceScore}/100.`;

      if (existingActive) {
        // Only update telemetry in-place if BOTH direction and timeframe match the active signal
        if (
          existingActive.direction === candidate.decision &&
          existingActive.timeframe.toUpperCase() === params.timeframe.toUpperCase()
        ) {
          const existingInd = (existingActive.indicatorsJson || null) as Record<string, unknown> | null;
          await tx
            .update(tradingSignals)
            .set({
              signalKey: existingActive.signalKey || key,
              confluenceScore: params.confluenceScore,
              marketTrend: snap.marketStructure.trend,
              indicatorsJson: buildDetailedSignalIndicatorsJson(snap, candidate, dec, existingInd),
              marketStructureJson: snap.marketStructure,
              supportingLevelsJson: {
                supports: snap.supportLevels,
                resistances: snap.resistanceLevels,
                pivots: snap.pivots,
                fibonacci: snap.fibonacci,
              },
              confidenceReasonsJson: reasons,
              trendStrengthJson: snap.strengthAnalysis,
              marketDataAt: params.candleTime,
              candleTime: params.candleTime,
              analysis: analysisText,
              updatedAt: now,
            })
            .where(eq(tradingSignals.id, existingActive.id));
          return 'updated';
        }
        // Opposite direction OR different timeframe while pair already has an active trade -> block strictly
        return 'skipped';
      }

      // Check if an exact signal was already created on this exact candle bar
      const sameCandle = await tx
        .select({ id: tradingSignals.id })
        .from(tradingSignals)
        .where(
          and(
            eq(tradingSignals.instrument, params.instrument),
            eq(tradingSignals.timeframe, params.timeframe),
            eq(tradingSignals.direction, candidate.decision),
            eq(tradingSignals.candleTime, params.candleTime)
          )
        )
        .limit(1);
      if (sameCandle.length > 0) {
        return 'skipped';
      }

      const [created] = await tx
        .insert(tradingSignals)
        .values({
          signalKey: key,
          instrument: params.instrument,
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
          timeframe: params.timeframe,
          strategyCode: candidate.strategyCode,
          confluenceScore: params.confluenceScore,
          marketTrend: snap.marketStructure.trend,
          indicatorsJson: buildDetailedSignalIndicatorsJson(snap, candidate, dec),
          marketStructureJson: snap.marketStructure,
          supportingLevelsJson: {
            supports: snap.supportLevels,
            resistances: snap.resistanceLevels,
            pivots: snap.pivots,
            fibonacci: snap.fibonacci,
          },
          confidenceReasonsJson: reasons,
          trendStrengthJson: snap.strengthAnalysis,
          marketDataAt: params.candleTime,
          candleTime: params.candleTime,
          publishedAt: now,
          expiresAt: params.expiresAt,
          invalidationConditions: candidate.invalidationConditions,
          analysis: analysisText,
          vipOnly: true,
          minMembershipTier: 'gold',
          publicationMode: params.publicationMode,
          approvalStatus: params.approvalStatus,
          status: params.signalStatus,
        })
        .returning();

      await tx.insert(signalHistory).values({
        signalId: created.id,
        previousStatus: null,
        newStatus: params.signalStatus,
        changeNote: `Generated by ${candidate.strategyCode} (${params.publicationMode})`,
        snapshotJson: { confluenceScore: params.confluenceScore, riskReward: candidate.riskReward },
      });

      return 'created';
    });
  } catch (err) {
    const pgCode = (err as { code?: string; cause?: { code?: string } } | null)?.code
      ?? (err as { cause?: { code?: string } } | null)?.cause?.code;
    if (pgCode === '23505' || String(err).includes('trading_signals_active_instrument_uniq')) {
      return 'skipped';
    }
    throw err;
  }
}

const TIMEFRAME_PRIORITY_BONUS: Record<string, number> = {
  H1: 3,
  M30: 2,
  M15: 1,
  M5: 0,
};

export async function runAutomatedSignalScan(options?: {
  timeframe?: SupportedTimeframe;
  timeframes?: SupportedTimeframe[];
  symbols?: string[];
}): Promise<{
  scannedInstruments: number;
  signalsGenerated: number;
  signalsUpdated: number;
  rejectedReasons: Array<{ symbol: string; timeframe: string; strategy: string; reasons: string[] }>;
}> {
  if (process.env.ENABLE_SIGNAL_ENGINE === 'false') {
    return { scannedInstruments: 0, signalsGenerated: 0, signalsUpdated: 0, rejectedReasons: [] };
  }

  // Serialize concurrent scanner ticks cleanly to eliminate race duplicates
  const previousLock = automatedScanMutex;
  let releaseLock!: () => void;
  automatedScanMutex = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  await previousLock;

  try {
    // Expire overdue open signals or update active lifecycles before scanning new entries
    await evaluateSignalLifecycleTick().catch(() => null);

    const requestedTimeframes: SupportedTimeframe[] = options?.timeframes?.length
      ? options.timeframes
      : options?.timeframe
      ? [options.timeframe]
      : ['H1', 'M30', 'M15', 'M5'];

    const rejectedReasons: Array<{ symbol: string; timeframe: string; strategy: string; reasons: string[] }> = [];
    const allowedTimeframes: SupportedTimeframe[] = [];
    for (const tf of requestedTimeframes) {
      if (isSignalTimeframeAllowed(tf)) {
        if (!allowedTimeframes.includes(tf)) allowedTimeframes.push(tf);
      } else {
        rejectedReasons.push({
          symbol: options?.symbols?.[0] || 'ALL',
          timeframe: tf,
          strategy: 'timeframe_policy',
          reasons: [`Timeframe ${tf} above H1 is prohibited for signal entries (allowed: M5, M15, M30, H1).`],
        });
      }
    }

    if (options?.symbols?.length) {
      for (const sym of options.symbols) {
        if (!isSignalPairAllowed(sym)) {
          rejectedReasons.push({
            symbol: sym,
            timeframe: allowedTimeframes[0] || 'H1',
            strategy: 'pair_policy',
            reasons: [`Pair ${sym} is disabled; only XAU/USD and BTC/USD are active for signals.`],
          });
        }
      }
    }

    const instruments = await db
      .select()
      .from(marketInstruments)
      .where(and(eq(marketInstruments.isEnabled, true), eq(marketInstruments.providerSupported, true)));

    const filteredInsts = instruments.filter((i) => {
      if (!isSignalPairAllowed(i.symbol)) return false;
      if (options?.symbols?.length) {
        return options.symbols.some((s) => s.trim().toUpperCase() === i.symbol.toUpperCase());
      }
      return true;
    });

    if (filteredInsts.length === 0 || allowedTimeframes.length === 0) {
      return {
        scannedInstruments: filteredInsts.length,
        signalsGenerated: 0,
        signalsUpdated: 0,
        rejectedReasons,
      };
    }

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
    let signalsUpdated = 0;

    for (const inst of filteredInsts) {
      const matchingEvent = highImpactEvents.find((ev) =>
        inst.symbol.toUpperCase().includes(ev.currency.toUpperCase())
      );

      // Strict 1 active signal per pair across ALL timeframes
      const activeForPair = await db
        .select()
        .from(tradingSignals)
        .where(
          and(
            eq(tradingSignals.instrument, inst.symbol),
            inArray(tradingSignals.status, [...SIGNAL_OPEN_STATUSES]),
            sql`${tradingSignals.closedAt} IS NULL`
          )
        );
      const existingActive = activeForPair[0] ?? null;

      // If pair already has an active signal, only refresh telemetry for its own timeframe
      const candidateTimeframes = existingActive
        ? allowedTimeframes.filter((tf) => tf === existingActive.timeframe)
        : allowedTimeframes;

      if (existingActive && candidateTimeframes.length === 0) {
        rejectedReasons.push({
          symbol: inst.symbol,
          timeframe: allowedTimeframes[0],
          strategy: 'single_active_pair_guard',
          reasons: [
            `Active ${existingActive.direction} (${existingActive.timeframe}) signal already open for ${inst.symbol}; skipping new entry.`,
          ],
        });
        continue;
      }

      const approvalStatus = publicationMode === 'manual' ? 'pending_approval' : 'approved';
      const signalStatus = approvalStatus === 'approved' ? 'active' : 'pending_entry';
      const expiresAt = new Date(now.getTime() + getSignalMaxDurationMs(inst.symbol));

      // Load HTF H4 context strictly as read-only macro filter (never an entry timeframe)
      const htfData = await getStoredCandles(inst.symbol, 'H4', 100);
      const htfSnap = htfData.bars.length >= 30 ? computeIndicatorSnapshot(htfData.bars) : null;
      const h4Trend = htfSnap?.marketStructure.trend ?? null;

      const bestByPair: Array<{
        timeframe: SupportedTimeframe;
        candidate: StrategyCandidate;
        confluenceScore: number;
        rankScore: number;
        strategyName: string;
        snap: IndicatorSnapshot;
        candleDate: Date;
      }> = [];

      for (const tf of candidateTimeframes) {
        const { bars, validation: barHealth } = await getStoredCandles(inst.symbol, tf, 220);
        const closedBars = bars.filter((b) => b.isClosed !== false);
        if (closedBars.length < 35) continue;

        const snap = computeIndicatorSnapshot(closedBars);
        if (!snap) continue;

        const htfTrend =
          tf === 'M5' || tf === 'M15'
            ? (await (async () => {
                const h1Data = await getStoredCandles(inst.symbol, 'H1', 100);
                const h1Snap = h1Data.bars.length >= 30 ? computeIndicatorSnapshot(h1Data.bars) : null;
                return h1Snap?.marketStructure.trend ?? h4Trend;
              })())
            : h4Trend;

        const candleDate = new Date(closedBars[closedBars.length - 1].time * 1000);
        const scoredCandidates: Array<{
          candidate: StrategyCandidate;
          confluenceScore: number;
          strategyName: string;
        }> = [];

        for (const strat of strategies) {
          const candidate = evaluateStrategyModule(
            strat.code,
            closedBars,
            snap,
            htfTrend,
            inst.decimals,
            { ...((strat.configJson || {}) as Record<string, unknown>), symbol: inst.symbol }
          );
          if (candidate.decision === 'NO_TRADE') continue;

          const isSameDirUpdate =
            existingActive !== null &&
            existingActive.timeframe === tf &&
            existingActive.direction === candidate.decision;

          const validation = validateSignalCandidate({
            instrument: inst.symbol,
            candidate,
            snap,
            bars: closedBars,
            timeframe: tf,
            htfTrend,
            sessionRule: inst.sessionRule,
            spreadTypicalPips: Number(inst.spreadTypicalPips),
            pipSize: Number(inst.pipSize),
            minRiskReward: Number(strat.minRiskReward),
            minConfluenceScore: strat.minConfluenceScore,
            maxVolatilityAtrPct: Number(strat.maxVolatilityAtrPct),
            hasActiveDuplicate: existingActive !== null && !isSameDirUpdate,
            upcomingHighImpactEventTitle: matchingEvent?.title || null,
            now,
          });

          if (!validation.passed) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: tf,
              strategy: strat.code,
              reasons: validation.reasons,
            });
            continue;
          }

          scoredCandidates.push({
            candidate,
            confluenceScore: validation.confluenceScore,
            strategyName: strat.name,
          });
        }

        // Evaluate unified multi-indicator consensus
        if (!barHealth.isStale && isMarketSessionOpen(inst.sessionRule, now) && !matchingEvent) {
          const multi = analyzeMultiIndicatorSetup({
            symbol: inst.symbol,
            timeframe: tf,
            bars: closedBars,
            snap,
            htfTrend,
            decimals: inst.decimals,
            minRiskReward: 1.5,
            isStale: barHealth.isStale,
            upcomingHighImpactEventTitle: null,
            now,
          });

          if (
            multi.decision !== 'WAIT' &&
            multi.entryMin !== null &&
            multi.entryMax !== null &&
            multi.stopLoss !== null &&
            multi.tp1 !== null &&
            multi.tp2 !== null &&
            multi.tp3 !== null &&
            multi.riskReward !== null
          ) {
            const consensusCandidate: StrategyCandidate = {
              strategyCode: 'multi_indicator',
              decision: multi.decision,
              entryMin: multi.entryMin,
              entryMax: multi.entryMax,
              stopLoss: multi.stopLoss,
              tp1: multi.tp1,
              tp2: multi.tp2,
              tp3: multi.tp3,
              riskReward: multi.riskReward,
              rawReasons: multi.reasons,
              scoreBreakdown: {
                trendScore: Math.round(multi.confidenceScore * 0.35),
                momentumScore: Math.round(multi.confidenceScore * 0.25),
                structureScore: Math.round(multi.confidenceScore * 0.2),
                volatilityScore: Math.round(multi.confidenceScore * 0.1),
                candlestickScore: Math.round(multi.confidenceScore * 0.1),
              },
              invalidationConditions: multi.invalidationConditions,
            };

            const isSameDirUpdate =
              existingActive !== null &&
              existingActive.timeframe === tf &&
              existingActive.direction === consensusCandidate.decision;

            const multiValidation = validateSignalCandidate({
              instrument: inst.symbol,
              candidate: consensusCandidate,
              snap,
              bars: closedBars,
              timeframe: tf,
              htfTrend,
              sessionRule: inst.sessionRule,
              spreadTypicalPips: Number(inst.spreadTypicalPips),
              pipSize: Number(inst.pipSize),
              minRiskReward: 1.5,
              minConfluenceScore: tf === 'M5' ? 74 : 58,
              maxVolatilityAtrPct: 4.5,
              hasActiveDuplicate: existingActive !== null && !isSameDirUpdate,
              upcomingHighImpactEventTitle: null,
              now,
            });

            if (multiValidation.passed) {
              scoredCandidates.push({
                candidate: consensusCandidate,
                confluenceScore: multi.confidenceScore,
                strategyName: 'Multi-Indicator Quant Confluence',
              });
            } else {
              rejectedReasons.push({
                symbol: inst.symbol,
                timeframe: tf,
                strategy: 'multi_indicator',
                reasons: multiValidation.reasons,
              });
            }
          }
        }

        if (scoredCandidates.length > 0) {
          scoredCandidates.sort((a, b) => b.confluenceScore - a.confluenceScore);
          const best = scoredCandidates[0];
          bestByPair.push({
            timeframe: tf,
            candidate: best.candidate,
            confluenceScore: best.confluenceScore,
            rankScore: best.confluenceScore + (TIMEFRAME_PRIORITY_BONUS[tf] ?? 0),
            strategyName: best.strategyName,
            snap,
            candleDate,
          });
        }
      }

      if (bestByPair.length > 0) {
        bestByPair.sort((a, b) => b.rankScore - a.rankScore);
        const chosen = bestByPair[0];
        const action = await upsertOrInsertSignalTx({
          instrument: inst.symbol,
          timeframe: chosen.timeframe,
          decimals: inst.decimals,
          candidate: chosen.candidate,
          confluenceScore: chosen.confluenceScore,
          snap: chosen.snap,
          candleTime: chosen.candleDate,
          expiresAt,
          publicationMode,
          approvalStatus,
          signalStatus,
          strategyName: chosen.strategyName,
          now,
        });
        if (action === 'created') signalsGenerated++;
        else if (action === 'updated') signalsUpdated++;
      }
    }

    return {
      scannedInstruments: filteredInsts.length,
      signalsGenerated,
      signalsUpdated,
      rejectedReasons,
    };
  } finally {
    releaseLock();
  }
}

/**
 * Populates historical verified signals sequentially (zero-lookahead) when trading_signals
 * has zero rows in live dev/prod runtime using real synced OHLCV bars from PostgreSQL.
 */
export async function replayRecentHistoricalSignalsIfEmpty(): Promise<number> {
  if (process.env.NODE_ENV === 'test' || process.env.TEST_USE_MEMORY_DB === 'true') {
    return 0;
  }

  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(tradingSignals);
  if (count > 0) return 0;

  const instruments = await db
    .select()
    .from(marketInstruments)
    .where(and(eq(marketInstruments.isEnabled, true), eq(marketInstruments.providerSupported, true)));

  const allowedInstruments = instruments.filter((i) => isSignalPairAllowed(i.symbol));

  let inserted = 0;
  const replayTfs: SupportedTimeframe[] = ['H1', 'M30', 'M15'];

  for (const inst of allowedInstruments) {
    const maxDurationMs = getSignalMaxDurationMs(inst.symbol);
    for (const tf of replayTfs) {
      const { bars } = await getStoredCandles(inst.symbol, tf, 220);
      const valid = validateOhlcvBars(bars, tf).validBars.filter((b) => b.isClosed !== false);
      if (valid.length < 70) continue;

      const startIdx = Math.max(55, valid.length - 75);
      let openLockUntilIdx = -1;

      for (let i = startIdx; i < valid.length - 2; i += 3) {
        if (i <= openLockUntilIdx) continue;
        const windowBars = valid.slice(0, i + 1);
        const snap = computeIndicatorSnapshot(windowBars);
        if (!snap) continue;

        const setup = analyzeMultiIndicatorSetup({
          symbol: inst.symbol,
          timeframe: tf,
          bars: windowBars,
          snap,
          htfTrend: snap.marketStructure.trend,
          decimals: inst.decimals,
          minRiskReward: 1.5,
          isStale: false,
          now: new Date(windowBars[windowBars.length - 1].time * 1000),
        });

        if (
          setup.decision === 'WAIT' ||
          setup.entryMin === null ||
          setup.entryMax === null ||
          setup.stopLoss === null ||
          setup.tp1 === null ||
          setup.tp2 === null ||
          setup.tp3 === null ||
          setup.riskReward === null
        ) {
          continue;
        }

        const entryMid = (setup.entryMin + setup.entryMax) / 2;
        const risk = Math.abs(entryMid - setup.stopLoss);
        if (risk <= 0) continue;

        let finalStatus = 'active';
        let realizedR: number | null = null;
        let evalNote: string | null = null;
        let mfeR = 0;
        let maeR = 0;
        let beActive = false;
        let closedAt: Date | null = null;
        let durationMinutes: number | null = null;
        const pubDate = new Date(valid[i].time * 1000);
        const expiresAt = new Date(pubDate.getTime() + maxDurationMs);

        for (let k = i + 1; k < valid.length; k++) {
          const bar = valid[k];
          const barDate = new Date(bar.time * 1000);
          if (barDate >= expiresAt) {
            finalStatus = 'expired';
            realizedR = realizedR ?? 0;
            evalNote = `Signal expired after max duration (${Math.round(maxDurationMs / 3600000)}h).`;
            closedAt = expiresAt;
            openLockUntilIdx = k;
            break;
          }

          const fav = setup.decision === 'BUY' ? (bar.high - entryMid) / risk : (entryMid - bar.low) / risk;
          const adv = setup.decision === 'BUY' ? (entryMid - bar.low) / risk : (bar.high - entryMid) / risk;
          if (fav > mfeR) mfeR = fav;
          if (adv > maeR) maeR = adv;

          if (!beActive && fav >= 0.5) {
            beActive = true;
          }

          const hitInitialSl = setup.decision === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
          const hitEntryBe = setup.decision === 'BUY' ? bar.low <= entryMid : bar.high >= entryMid;
          const hitTp1 = setup.decision === 'BUY' ? bar.high >= setup.tp1 : bar.low <= setup.tp1;
          const hitTp2 = setup.decision === 'BUY' ? bar.high >= setup.tp2 : bar.low <= setup.tp2;
          const hitTp3 = setup.decision === 'BUY' ? bar.high >= setup.tp3 : bar.low <= setup.tp3;

          if (hitInitialSl && (hitTp1 || hitTp2 || hitTp3) && finalStatus === 'active') {
            finalStatus = 'outcome_uncertain';
            evalNote = 'Both SL and TP touched in same candle.';
            closedAt = barDate;
            openLockUntilIdx = k;
            break;
          }

          if (finalStatus === 'be_active' && hitEntryBe) {
            realizedR = 0;
            finalStatus = 'break_even';
            evalNote = 'Price returned to entry while Break Even active — BE CLOSED (0R).';
            closedAt = barDate;
            openLockUntilIdx = k;
            break;
          }

          if (hitInitialSl) {
            if (finalStatus === 'tp2_reached') {
              realizedR = Number((Math.abs(setup.tp2 - entryMid) / risk).toFixed(2));
              finalStatus = 'closed';
              evalNote = `TP2 banked before trailing SL (+${realizedR}R)`;
            } else if (finalStatus === 'tp1_reached') {
              realizedR = 0.5;
              finalStatus = 'closed';
              evalNote = 'TP1 banked before trailing SL (+0.50R)';
            } else if (beActive) {
              realizedR = 0;
              finalStatus = 'break_even';
              evalNote = 'Break Even protected entry (0R).';
            } else {
              realizedR = -1;
              finalStatus = 'sl_reached';
              evalNote = 'Stop Loss hit (-1.00R)';
            }
            closedAt = barDate;
            openLockUntilIdx = k;
            break;
          }

          if (hitTp3) {
            finalStatus = 'tp3_reached';
            realizedR = Number((Math.abs(setup.tp3 - entryMid) / risk).toFixed(2));
            evalNote = `TP3 reached (+${realizedR}R)`;
            closedAt = barDate;
            openLockUntilIdx = k;
            break;
          } else if (hitTp2 && finalStatus !== 'tp2_reached') {
            finalStatus = 'tp2_reached';
            realizedR = Number((Math.abs(setup.tp2 - entryMid) / risk).toFixed(2));
          } else if (hitTp1 && (finalStatus === 'active' || finalStatus === 'be_active')) {
            finalStatus = 'tp1_reached';
            realizedR = Number((Math.abs(setup.tp1 - entryMid) / risk).toFixed(2));
          } else if (beActive && finalStatus === 'active') {
            finalStatus = 'be_active';
          }
        }

        if (closedAt) {
          durationMinutes = Math.max(5, Math.round((closedAt.getTime() - pubDate.getTime()) / 60000));
        } else if (new Date() >= expiresAt) {
          finalStatus = 'expired';
          realizedR = 0;
          closedAt = expiresAt;
          durationMinutes = Math.round(maxDurationMs / 60000);
          evalNote = `Signal expired after max duration (${Math.round(maxDurationMs / 3600000)}h).`;
        }

        // Strict 1 active signal per pair across ALL timeframes if not settled
        if (!closedAt) {
          const existingOpen = await db
            .select({ id: tradingSignals.id })
            .from(tradingSignals)
            .where(
              and(
                eq(tradingSignals.instrument, inst.symbol),
                inArray(tradingSignals.status, [...SIGNAL_OPEN_STATUSES]),
                sql`${tradingSignals.closedAt} IS NULL`
              )
            )
            .limit(1);
          if (existingOpen.length > 0) continue;
        }

        const dec = inst.decimals;
        const [created] = await db
          .insert(tradingSignals)
          .values({
            signalKey: buildSignalKey(inst.symbol, tf, setup.decision, 'multi_indicator'),
            instrument: inst.symbol,
            direction: setup.decision,
            entryRange: `${setup.entryMin.toFixed(dec)} - ${setup.entryMax.toFixed(dec)}`,
            entryMin: setup.entryMin.toFixed(6),
            entryMax: setup.entryMax.toFixed(6),
            stopLoss: setup.stopLoss.toFixed(dec),
            stopLossNum: setup.stopLoss.toFixed(6),
            tp1: setup.tp1.toFixed(dec),
            tp1Num: setup.tp1.toFixed(6),
            tp2: setup.tp2.toFixed(dec),
            tp2Num: setup.tp2.toFixed(6),
            tp3: setup.tp3.toFixed(dec),
            tp3Num: setup.tp3.toFixed(6),
            riskReward: `1:${setup.riskReward.toFixed(2)}`,
            timeframe: tf,
            strategyCode: 'multi_indicator',
            confluenceScore: setup.confidenceScore,
            marketTrend: setup.trendDirection,
            indicatorsJson: {
              decimals: dec,
              beActive,
              bePrice: entryMid,
              initialStopLoss: setup.stopLoss,
              effectiveStopLoss: beActive ? entryMid : setup.stopLoss,
              tp1R: 1.0,
              tp2R: 1.5,
              tp3R: 2.0,
              ema20: snap.ema20,
              ema50: snap.ema50,
              ema200: snap.ema200,
              rsi14: snap.rsi14,
              macd: snap.macd,
              atr14: snap.atr14,
              atrPct: snap.atrPct,
              adx14: snap.adx14,
              bollinger: snap.bollinger,
              stochastic: snap.stochastic,
              pivots: snap.pivots,
              fibonacci: snap.fibonacci,
              supportLevels: snap.supportLevels,
              resistanceLevels: snap.resistanceLevels,
              candlestickPatterns: snap.candlestickPatterns,
              volumeAnalysis: snap.volumeAnalysis,
              strengthAnalysis: snap.strengthAnalysis,
            },
            marketStructureJson: snap.marketStructure,
            supportingLevelsJson: {
              supports: snap.supportLevels,
              resistances: snap.resistanceLevels,
              pivots: snap.pivots,
              fibonacci: snap.fibonacci,
            },
            confidenceReasonsJson: setup.reasons,
            trendStrengthJson: snap.strengthAnalysis,
            marketDataAt: pubDate,
            candleTime: pubDate,
            publishedAt: pubDate,
            closedAt,
            expiresAt,
            mfeR: mfeR.toFixed(4),
            maeR: maeR.toFixed(4),
            realizedR: realizedR !== null ? realizedR.toFixed(4) : null,
            durationMinutes,
            evaluationNotes: evalNote,
            invalidationConditions: setup.invalidationConditions,
            analysis: `Multi-Indicator Quant Confluence: ${setup.reasons.join(' | ')}. Structure: ${setup.marketStructure}. Confidence: ${setup.confidenceScore}/100.`,
            vipOnly: true,
            minMembershipTier: 'gold',
            publicationMode: 'auto_approval',
            approvalStatus: 'approved',
            status: finalStatus,
          })
          .returning();

        await db.insert(signalHistory).values({
          signalId: created.id,
          previousStatus: null,
          newStatus: finalStatus,
          changeNote: closedAt
            ? evalNote || `Historical walk-forward evaluation (${finalStatus}, ${realizedR ?? 0}R)`
            : 'Walk-forward active setup from verified market candles',
          snapshotJson: { confluenceScore: setup.confidenceScore, realizedR },
        });
        inserted++;
      }
    }
  }

  return inserted;
}
