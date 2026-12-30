import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { resolveSymbolMarketSpec } from '../../lib/signalMetrics.ts';
import {
  BREAKOUT_MOMENTUM_XAU,
  ENSEMBLE_XAU,
  isSignalGenerationLondonPause,
  MTF_PULLBACK_XAU,
  SIGNAL_EXIT_POLICY,
  SIGNAL_EXIT_POLICY_BREAKOUT,
  SIGNAL_EXIT_POLICY_SNIPER_CEPAT,
  SIGNAL_EXIT_POLICY_TP_LADDER,
  SIGNAL_EXIT_POLICY_TP_LADDER_08,
  SIGNAL_EXIT_POLICY_TP_LADDER_10_16_20,
  SIGNAL_FORMATION_LOGIC,
  SIGNAL_FORMATION_PAUSED,
  SIGNAL_GENERATION_DISABLED_STRATEGIES,
  SIGNAL_GENERATION_DISABLED_TIMEFRAMES,
  SIGNAL_TP1_PARTIAL_FRACTION,
  SIGNAL_ZERO_NOTE_ID,
  SNIPER_CEPAT_XAU,
} from '../../lib/signalPolicy.ts';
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
import {
  getAiRateLimitStatus,
  linkAiValidationRecordToSignal,
  SignalAiMetadata,
  validateTradingSignalWithAi,
} from './aiAnalysis.ts';

export interface SignalScannerTelemetry {
  lastScanAt: string | null;
  lastPriceUpdateAt: string | null;
  pairsChecked: string[];
  timeframesChecked: string[];
  setupsEvaluated: number;
  signalsGenerated: number;
  signalsUpdated: number;
  formationPaused: boolean;
  waitFilteredReasons: Array<{
    symbol: string;
    timeframe: string;
    strategy: string;
    reasons: string[];
  }>;
  pairErrors: Array<{ symbol: string; message: string }>;
  aiRateLimit: ReturnType<typeof getAiRateLimitStatus>;
}

const SCANNER_TELEMETRY_SETTING_KEY = 'signal_scanner_telemetry_v1';
let lastScannerTelemetry: Omit<SignalScannerTelemetry, 'aiRateLimit'> | null = null;

export async function getLastSignalScannerTelemetry(): Promise<SignalScannerTelemetry> {
  const aiRateLimit = getAiRateLimitStatus();
  if (lastScannerTelemetry) {
    return {
      ...lastScannerTelemetry,
      formationPaused: lastScannerTelemetry.formationPaused ?? SIGNAL_FORMATION_PAUSED,
      aiRateLimit,
    };
  }
  const [row] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, SCANNER_TELEMETRY_SETTING_KEY))
    .limit(1);
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value) as Omit<SignalScannerTelemetry, 'aiRateLimit'>;
      lastScannerTelemetry = parsed;
      return {
        ...parsed,
        formationPaused: parsed.formationPaused ?? SIGNAL_FORMATION_PAUSED,
        aiRateLimit,
      };
    } catch {
      // ignore malformed json
    }
  }
  return {
    lastScanAt: null,
    lastPriceUpdateAt: null,
    pairsChecked: [],
    timeframesChecked: ['M5', 'M15'],
    setupsEvaluated: 0,
    signalsGenerated: 0,
    signalsUpdated: 0,
    formationPaused: SIGNAL_FORMATION_PAUSED,
    waitFilteredReasons: [],
    pairErrors: [],
    aiRateLimit,
  };
}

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
  scoreBreakdown?: {
    trendScore: number;
    momentumScore: number;
    structureScore: number;
    volatilityScore: number;
    candlestickScore: number;
  };
}

// Keputusan user 16 Des 2026 malam: tes live logic mtf_pullback khusus
// XAU/USD saja; BTC/USD dimatikan dari signal (ETH sudah mati sebelumnya).
// Riwayat/statistik BTC/ETH lama tetap utuh; konstanta ini hanya mengatur
// pembentukan signal baru.
export const SIGNAL_ALLOWED_PAIRS = ['XAU/USD'] as const;
export const SIGNAL_ALLOWED_TIMEFRAMES: SupportedTimeframe[] = ['M5', 'M15'];

export const SIGNAL_MAX_DURATION_MS: Record<string, number> = {
  'XAU/USD': 4 * 60 * 60 * 1000,
  'BTC/USD': 6 * 60 * 60 * 1000,
  'ETH/USD': 6 * 60 * 60 * 1000,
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

// EMA seeded with the first value, matching pandas ewm(span, adjust=False)
// used in the research backtest.
function emaLastResearch(values: number[], period: number): number | null {
  if (values.length === 0) return null;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) ema = values[i] * k + ema * (1 - k);
  return ema;
}

// ATR14 with ewm(alpha=1/14, adjust=False) smoothing, matching the research.
function atrLastResearch(bars: OhlcvBar[], period = 14): number | null {
  if (bars.length === 0) return null;
  let atr: number | null = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const pc = i > 0 ? bars[i - 1].close : null;
    const tr =
      pc === null
        ? b.high - b.low
        : Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    atr = atr === null ? tr : tr / period + atr * (1 - 1 / period);
  }
  return atr;
}

// Full ATR14 series with the same ewm(alpha=1/14, adjust=False) smoothing,
// needed for the M15 volatility filter (ATR vs its 96-bar median).
function atrSeriesResearch(bars: OhlcvBar[], period = 14): number[] {
  const out: number[] = [];
  let atr: number | null = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const pc = i > 0 ? bars[i - 1].close : null;
    const tr =
      pc === null
        ? b.high - b.low
        : Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    atr = atr === null ? tr : tr / period + atr * (1 - 1 / period);
    out.push(atr);
  }
  return out;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface MtfPullbackEvaluation {
  decision: 'BUY' | 'SELL' | 'NO_TRADE';
  candidate: StrategyCandidate | null;
  reasons: string[];
  atr: number | null;
  ema63: number | null;
  m15Bias: number;
}

/**
 * mtf_pullback XAU logic exactly as backtested in the high-frequency
 * research (see MTF_PULLBACK_XAU in signalPolicy). Input bars must be
 * CLOSED bars only; the last M5 bar is the signal bar. Entry is the signal
 * bar close (research entered at next bar open; live scan publishes right
 * after the M5 close, so this is the closest live equivalent).
 */
export function evaluateMtfPullbackXau(params: {
  m5Bars: OhlcvBar[];
  m15Bars: OhlcvBar[];
  now?: Date;
  decimals?: number;
}): MtfPullbackEvaluation {
  const now = params.now ?? new Date();
  const dec = params.decimals ?? 3;
  const noTrade = (reasons: string[], extra?: Partial<MtfPullbackEvaluation>): MtfPullbackEvaluation => ({
    decision: 'NO_TRADE',
    candidate: null,
    reasons,
    atr: extra?.atr ?? null,
    ema63: extra?.ema63 ?? null,
    m15Bias: extra?.m15Bias ?? 0,
  });

  const dow = now.getUTCDay();
  const hour = now.getUTCHours();
  const weekendFreeze =
    (dow === 5 && hour >= 20) || dow === 6 || (dow === 0 && hour < 22);
  if (weekendFreeze) {
    return noTrade(['Freeze weekend XAU: tidak ada entry Jumat 20:00 UTC - Minggu 22:00 UTC.']);
  }
  if (hour < MTF_PULLBACK_XAU.activeStartHourUtc || hour >= MTF_PULLBACK_XAU.activeEndHourUtc) {
    return noTrade([
      `Di luar jam aktif logic mtf_pullback 07:00-21:00 UTC (sekarang ${String(hour).padStart(2, '0')}:00 UTC).`,
    ]);
  }
  if (params.m5Bars.length < 70 || params.m15Bars.length < 55) {
    return noTrade([
      `Data candle tertutup kurang untuk mtf_pullback (M5 ${params.m5Bars.length}/70, M15 ${params.m15Bars.length}/55).`,
    ]);
  }

  const m15Closes = params.m15Bars.map((b) => b.close);
  const m15Ema50 = emaLastResearch(m15Closes, MTF_PULLBACK_XAU.m15EmaPeriod);
  const m15Bias =
    m15Ema50 === null ? 0 : Math.sign(m15Closes[m15Closes.length - 1] - m15Ema50);
  const m5 = params.m5Bars;
  const last = m5[m5.length - 1];
  const prev = m5[m5.length - 2];
  const ema63 = emaLastResearch(m5.map((b) => b.close), MTF_PULLBACK_XAU.m5EmaPeriod);
  const atr = atrLastResearch(m5, MTF_PULLBACK_XAU.atrPeriod);
  if (ema63 === null || atr === null || !(atr > 0) || m15Bias === 0) {
    return noTrade(['Bias M15 netral atau indikator M5 belum valid.'], { atr, ema63, m15Bias });
  }

  const near =
    last.low <= ema63 + MTF_PULLBACK_XAU.nearEmaAtrMultiple * atr &&
    last.high >= ema63 - MTF_PULLBACK_XAU.nearEmaAtrMultiple * atr;
  const buy = m15Bias > 0 && near && last.close > prev.high;
  const sell = m15Bias < 0 && near && last.close < prev.low;
  if (!buy && !sell) {
    return noTrade(
      [
        `Belum ada setup mtf_pullback: bias M15 ${m15Bias > 0 ? 'bullish' : 'bearish'}, ` +
          `pullback ke EMA63 ${near ? 'terpenuhi' : 'belum'}, trigger close melewati bar M5 sebelumnya belum terjadi.`,
      ],
      { atr, ema63, m15Bias }
    );
  }

  const slDist = MTF_PULLBACK_XAU.slAtrMultiple * atr;
  if (slDist < MTF_PULLBACK_XAU.slMinUsd || slDist > MTF_PULLBACK_XAU.slMaxUsd) {
    return noTrade(
      [
        `Jarak SL mtf_pullback $${slDist.toFixed(2)} di luar batas riset $${MTF_PULLBACK_XAU.slMinUsd}-$${MTF_PULLBACK_XAU.slMaxUsd}; signal dilewati.`,
      ],
      { atr, ema63, m15Bias }
    );
  }

  const direction: 'BUY' | 'SELL' = buy ? 'BUY' : 'SELL';
  const sign = buy ? 1 : -1;
  const entry = roundPrice(last.close, dec);
  const candidate: StrategyCandidate = {
    strategyCode: 'mtf_pullback',
    decision: direction,
    entryMin: entry,
    entryMax: entry,
    stopLoss: roundPrice(entry - sign * slDist, dec),
    tp1: roundPrice(entry + sign * slDist, dec),
    tp2: roundPrice(entry + sign * 1.5 * slDist, dec),
    tp3: roundPrice(entry + sign * 2 * slDist, dec),
    riskReward: 1.5,
    rawReasons: [
      `Bias M15 ${buy ? 'bullish' : 'bearish'} (close M15 vs EMA50)`,
      `Pullback M5 ke EMA63 (${ema63.toFixed(dec)}) dalam 0,3xATR`,
      `Trigger close M5 melewati ${buy ? 'high' : 'low'} bar sebelumnya`,
      `SL 1,2xATR14 M5 = $${slDist.toFixed(2)}; TP1 1R parsial 50%, TP2 1,5R final`,
    ],
    scoreBreakdown: {
      trendScore: 0,
      momentumScore: 0,
      structureScore: 0,
      volatilityScore: 0,
      candlestickScore: 0,
    },
    invalidationConditions: `Close M5 kembali melewati EMA63 berlawanan arah ${direction} membatalkan setup pullback.`,
  };
  return { decision: direction, candidate, reasons: candidate.rawReasons, atr, ema63, m15Bias };
}

export interface BreakoutMomentumEvaluation {
  decision: 'BUY' | 'SELL' | 'NO_TRADE';
  candidate: StrategyCandidate | null;
  reasons: string[];
  atr: number | null;
  m15Atr: number | null;
  m15AtrMedian96: number | null;
}

/**
 * breakout_momentum XAU logic exactly as backtested in the >10/day research
 * (see BREAKOUT_MOMENTUM_XAU in signalPolicy; OOS 11.84/day, PF 0.780,
 * -13,490 pips — unproven, live-tested at the user's explicit choice).
 * Input bars must be CLOSED bars only; the last M5 bar is the signal bar.
 * Entry is the signal bar close (research entered at next bar open; live
 * scan publishes right after the M5 close, the closest live equivalent,
 * same convention as the previous pullback logic).
 */
export function evaluateBreakoutMomentumXau(params: {
  m5Bars: OhlcvBar[];
  m15Bars: OhlcvBar[];
  now?: Date;
  decimals?: number;
}): BreakoutMomentumEvaluation {
  const now = params.now ?? new Date();
  const dec = params.decimals ?? 3;
  const cfg = BREAKOUT_MOMENTUM_XAU;
  const noTrade = (
    reasons: string[],
    extra?: Partial<BreakoutMomentumEvaluation>
  ): BreakoutMomentumEvaluation => ({
    decision: 'NO_TRADE',
    candidate: null,
    reasons,
    atr: extra?.atr ?? null,
    m15Atr: extra?.m15Atr ?? null,
    m15AtrMedian96: extra?.m15AtrMedian96 ?? null,
  });

  const dow = now.getUTCDay();
  const hour = now.getUTCHours();
  const weekendFreeze =
    (dow === 5 && hour >= 20) || dow === 6 || (dow === 0 && hour < 22);
  if (weekendFreeze) {
    return noTrade(['Freeze weekend XAU: tidak ada entry Jumat 20:00 UTC - Minggu 22:00 UTC.']);
  }
  if (hour < cfg.activeStartHourUtc || hour >= cfg.activeEndHourUtc) {
    return noTrade([
      `Di luar jam aktif breakout 07:00-21:00 UTC (sekarang ${String(hour).padStart(2, '0')}:00 UTC).`,
    ]);
  }
  const minM5 = cfg.donchianBars + cfg.atrPeriod + 1;
  if (params.m5Bars.length < minM5 || params.m15Bars.length < cfg.m15AtrMedianBars) {
    return noTrade([
      `Data candle tertutup kurang untuk breakout (M5 ${params.m5Bars.length}/${minM5}, M15 ${params.m15Bars.length}/${cfg.m15AtrMedianBars}).`,
    ]);
  }

  const m5 = params.m5Bars;
  const last = m5[m5.length - 1];
  const prior = m5.slice(-1 - cfg.donchianBars, -1);
  const donHigh = Math.max(...prior.map((b) => b.high));
  const donLow = Math.min(...prior.map((b) => b.low));
  const range = last.high - last.low;
  const bodyRatio = range > 0 ? Math.abs(last.close - last.open) / range : 0;
  const atr = atrLastResearch(m5, cfg.atrPeriod);
  const m15AtrSeries = atrSeriesResearch(params.m15Bars, cfg.atrPeriod);
  const m15Atr = m15AtrSeries[m15AtrSeries.length - 1] ?? null;
  const m15AtrMedian96 = median(m15AtrSeries.slice(-cfg.m15AtrMedianBars));
  if (atr === null || !(atr > 0) || m15Atr === null || m15AtrMedian96 === null) {
    return noTrade(['Indikator ATR M5/M15 belum valid untuk breakout.'], {
      atr,
      m15Atr,
      m15AtrMedian96,
    });
  }

  const volOk = m15Atr >= m15AtrMedian96;
  const buy = last.close > donHigh && bodyRatio >= cfg.minBodyRatio && last.close > last.open && volOk;
  const sell = last.close < donLow && bodyRatio >= cfg.minBodyRatio && last.close < last.open && volOk;
  if (!buy && !sell) {
    const brokeUp = last.close > donHigh;
    const brokeDown = last.close < donLow;
    return noTrade(
      [
        `Belum ada setup breakout: close M5 ${brokeUp ? 'menembus high' : brokeDown ? 'menembus low' : 'belum menembus'} ` +
          `${cfg.donchianBars} bar sebelumnya, body ${(bodyRatio * 100).toFixed(0)}% range (syarat >=${cfg.minBodyRatio * 100}%), ` +
          `volatilitas M15 ${volOk ? 'terpenuhi' : 'di bawah median 96 bar'}.`,
      ],
      { atr, m15Atr, m15AtrMedian96 }
    );
  }

  const slDist = cfg.slAtrMultiple * atr;
  if (slDist < cfg.slMinUsd || slDist > cfg.slMaxUsd) {
    return noTrade(
      [
        `Jarak SL breakout $${slDist.toFixed(2)} di luar batas riset $${cfg.slMinUsd}-$${cfg.slMaxUsd}; signal dilewati.`,
      ],
      { atr, m15Atr, m15AtrMedian96 }
    );
  }

  const direction: 'BUY' | 'SELL' = buy ? 'BUY' : 'SELL';
  const sign = buy ? 1 : -1;
  const entry = roundPrice(last.close, dec);
  const tp = roundPrice(entry + sign * slDist, dec);
  const candidate: StrategyCandidate = {
    strategyCode: 'breakout_momentum',
    decision: direction,
    entryMin: entry,
    entryMax: entry,
    stopLoss: roundPrice(entry - sign * slDist, dec),
    // TP = 1R full close; tp2/tp3 mirror the single target so no surface
    // can present a farther target than the tested 1:1 exit.
    tp1: tp,
    tp2: tp,
    tp3: tp,
    riskReward: 1,
    rawReasons: [
      `Breakout M5: close menembus ${buy ? 'high' : 'low'} ${cfg.donchianBars} bar sebelumnya (${(buy ? donHigh : donLow).toFixed(dec)})`,
      `Body candle ${(bodyRatio * 100).toFixed(0)}% range (>=${cfg.minBodyRatio * 100}%) searah breakout`,
      `Volatilitas M15 terpenuhi: ATR14 M15 ${m15Atr.toFixed(2)} >= median 96 bar ${m15AtrMedian96.toFixed(2)}`,
      `SL 0,9xATR14 M5 = $${slDist.toFixed(2)}; TP 1R tutup penuh (1:1), maks 90 menit`,
      'Breakout M5/M15',
    ],
    scoreBreakdown: {
      trendScore: 0,
      momentumScore: 0,
      structureScore: 0,
      volatilityScore: 0,
      candlestickScore: 0,
    },
    invalidationConditions: `Close M5 kembali ke dalam range ${cfg.donchianBars} bar berlawanan arah ${direction} membatalkan setup breakout.`,
  };
  return { decision: direction, candidate, reasons: candidate.rawReasons, atr, m15Atr, m15AtrMedian96 };
}

export interface SniperCepatEvaluation {
  decision: 'BUY' | 'SELL' | 'NO_TRADE';
  candidate: StrategyCandidate | null;
  reasons: string[];
  atr: number | null;
}

/**
 * sniper_cepat XAU logic exactly as backtested in the sniper cepat research
 * (see SNIPER_CEPAT_XAU in signalPolicy; OOS 7.19/day, PF 0.949, -43.7R
 * after costs — unproven, live-tested at the user's explicit choice).
 * Input bars must be CLOSED bars only; the last M5 bar is the signal bar.
 * Entry is the signal bar close (research entered at next bar open; live
 * scan publishes right after the M5 close, the closest live equivalent,
 * same convention as the previous breakout logic).
 */
export function evaluateSniperCepatXau(params: {
  m5Bars: OhlcvBar[];
  now?: Date;
  decimals?: number;
}): SniperCepatEvaluation {
  const now = params.now ?? new Date();
  const dec = params.decimals ?? 3;
  const cfg = SNIPER_CEPAT_XAU;
  const noTrade = (reasons: string[], extra?: Partial<SniperCepatEvaluation>): SniperCepatEvaluation => ({
    decision: 'NO_TRADE',
    candidate: null,
    reasons,
    atr: extra?.atr ?? null,
  });

  const dow = now.getUTCDay();
  const hour = now.getUTCHours();
  const weekendFreeze =
    (dow === 5 && hour >= 20) || dow === 6 || (dow === 0 && hour < 22);
  if (weekendFreeze) {
    return noTrade(['Freeze weekend XAU: tidak ada entry Jumat 20:00 UTC - Minggu 22:00 UTC.']);
  }
  if (hour < cfg.activeStartHourUtc || hour >= cfg.activeEndHourUtc) {
    return noTrade([
      `Di luar jam aktif sniper cepat 07:00-21:00 UTC (sekarang ${String(hour).padStart(2, '0')}:00 UTC).`,
    ]);
  }
  const minM5 = cfg.donchianBars + cfg.atrPeriod + 1;
  if (params.m5Bars.length < minM5) {
    return noTrade([
      `Data candle tertutup kurang untuk sniper cepat (M5 ${params.m5Bars.length}/${minM5}).`,
    ]);
  }

  const m5 = params.m5Bars;
  const last = m5[m5.length - 1];
  const prior = m5.slice(-1 - cfg.donchianBars, -1);
  const donHigh = Math.max(...prior.map((b) => b.high));
  const donLow = Math.min(...prior.map((b) => b.low));
  const range = last.high - last.low;
  const bodyRatio = range > 0 ? Math.abs(last.close - last.open) / range : 0;
  const atr = atrLastResearch(m5, cfg.atrPeriod);
  if (atr === null || !(atr > 0)) {
    return noTrade(['Indikator ATR M5 belum valid untuk sniper cepat.'], { atr });
  }

  const sell =
    last.high > donHigh && last.close < donHigh && last.close < last.open && bodyRatio >= cfg.minBodyRatio;
  const buy =
    last.low < donLow && last.close > donLow && last.close > last.open && bodyRatio >= cfg.minBodyRatio;
  if (!buy && !sell) {
    const sweptUp = last.high > donHigh;
    const sweptDown = last.low < donLow;
    return noTrade(
      [
        `Belum ada setup sniper cepat: wick M5 ${sweptUp ? 'menyapu high' : sweptDown ? 'menyapu low' : 'belum menyapu'} ` +
          `${cfg.donchianBars} bar sebelumnya, body ${(bodyRatio * 100).toFixed(0)}% range (syarat >=${cfg.minBodyRatio * 100}%) ` +
          `dan close balik masuk range dengan rejection searah belum terpenuhi.`,
      ],
      { atr }
    );
  }

  const direction: 'BUY' | 'SELL' = buy ? 'BUY' : 'SELL';
  const sign = buy ? 1 : -1;
  const entry = roundPrice(last.close, dec);
  const stopLoss = roundPrice(
    buy ? last.low - cfg.slWickBufferAtrMultiple * atr : last.high + cfg.slWickBufferAtrMultiple * atr,
    dec
  );
  const risk = Math.abs(entry - stopLoss);
  if (risk < cfg.slMinUsd || risk > cfg.slMaxUsd) {
    return noTrade(
      [
        `Jarak SL sniper cepat $${risk.toFixed(2)} di luar batas riset $${cfg.slMinUsd}-$${cfg.slMaxUsd}; signal dilewati.`,
      ],
      { atr }
    );
  }

  const candidate: StrategyCandidate = {
    strategyCode: 'sniper_cepat',
    decision: direction,
    entryMin: entry,
    entryMax: entry,
    stopLoss,
    // TP ladder (user order 28 Dec 2026, distance D from real-XAU backtest):
    // TP1 = 1R (same distance as SL), TP2 = 1.8R, TP3 = 2.5R.
    tp1: roundPrice(entry + sign * risk, dec),
    tp2: roundPrice(entry + sign * 1.8 * risk, dec),
    tp3: roundPrice(entry + sign * 2.5 * risk, dec),
    riskReward: 1.54,
    rawReasons: [
      `Sweep ${buy ? 'low' : 'high'} ${cfg.donchianBars} bar M5 sebelumnya (${(buy ? donLow : donHigh).toFixed(dec)}), close balik masuk range`,
      `Rejection body ${(bodyRatio * 100).toFixed(0)}% range (>=${cfg.minBodyRatio * 100}%) berlawanan arah sweep`,
      `SL di luar wick sweep + 0,1xATR14 M5 = $${risk.toFixed(2)}; TP1 1R tutup 50% SL pindah entry, TP2 1,8R tutup 30% SL pindah TP1, TP3 2,5R tutup sisa 20%, maks 240 menit`,
      'Sniper cepat M5',
    ],
    scoreBreakdown: {
      trendScore: 0,
      momentumScore: 0,
      structureScore: 0,
      volatilityScore: 0,
      candlestickScore: 0,
    },
    invalidationConditions: `Close M5 menembus kembali ${buy ? 'low' : 'high'} sweep berlawanan arah ${direction} membatalkan setup sniper cepat.`,
  };
  return { decision: direction, candidate, reasons: candidate.rawReasons, atr };
}


export interface EnsembleXauEvaluation {
  decision: 'BUY' | 'SELL' | 'NO_TRADE';
  candidate: StrategyCandidate | null;
  reasons: string[];
  atr: number | null;
  component: string | null;
}

/**
 * Logic XAU adaptif per sesi 24 jam persis backtest final kandidat
 * (backtest_logic24jam.py gen_final, LOGIC_24JAM.md; user 30 Dec 2026
 * 19:38 WIB). Sesi dari jam WIB bar signal: Asia 06-14 range fade
 * Donchian24 > VWAP MR rolling 48 bar z>=1,5 > sweep; London 14-19
 * dan NY 19-00 ensemble trap > sweep > VWAP sesi > breakout momentum
 * (inti logic sebelumnya); malam 00-06 hanya VWAP ekstrem rolling
 * z>=2,0 body >=0,5. Arah berlawanan di bar sama dibuang semua, arah
 * sama ambil prioritas tertinggi beserta SL/batas risk komponen itu
 * (tanpa fallback). Weekend freeze Jumat 20:00 UTC - Minggu 22:00
 * UTC. Entry = close bar signal (backtest: open bar berikutnya; scan
 * live terbit tepat setelah close M5, konvensi live yang sama seperti
 * logic sebelumnya). Exit TP ladder 1,0R/50%/SL entry, 1,6R/30%/SL
 * TP1, 2,0R/20%, maks 240 menit, SL x1,5 minimum 40 cap 60 pips.
 */
export function evaluateEnsembleXau(params: {
  m5Bars: OhlcvBar[];
  m15Bars: OhlcvBar[];
  now?: Date;
  decimals?: number;
}): EnsembleXauEvaluation {
  const dec = params.decimals ?? 3;
  const cfg = ENSEMBLE_XAU;
  const noTrade = (
    reasons: string[],
    extra?: Partial<EnsembleXauEvaluation>
  ): EnsembleXauEvaluation => ({
    decision: 'NO_TRADE',
    candidate: null,
    reasons,
    atr: extra?.atr ?? null,
    component: extra?.component ?? null,
  });

  const m5 = params.m5Bars;
  // Backtest menilai bar mulai indeks 60 (warmup indikator); rolling
  // VWAP 48 bar dan Donchian24 butuh riwayat itu.
  if (m5.length < 61) {
    return noTrade([
      `Data candle tertutup kurang untuk logic 24 jam (M5 ${m5.length}/61).`,
    ]);
  }
  const last = m5[m5.length - 1];
  const prev = m5[m5.length - 2];
  const barDate = new Date(last.time * 1000);
  const dow = barDate.getUTCDay();
  const hour = barDate.getUTCHours();
  const weekendFreeze =
    (dow === 5 && hour >= 20) || dow === 6 || (dow === 0 && hour < 22);
  if (weekendFreeze) {
    return noTrade(['Freeze weekend XAU: tidak ada entry Jumat 20:00 UTC - Minggu 22:00 UTC.']);
  }
  // Sesi dari jam WIB bar signal (UTC+7), sama seperti sesi() backtest.
  const wibHour = (hour + 7) % 24;
  const session: 'asia' | 'london' | 'ny' | 'malam' =
    wibHour >= 6 && wibHour < 14 ? 'asia'
    : wibHour >= 14 && wibHour < 19 ? 'london'
    : wibHour >= 19 ? 'ny'
    : 'malam';
  const sessionLabel =
    session === 'asia' ? 'Asia 06-14 WIB'
    : session === 'london' ? 'London 14-19 WIB'
    : session === 'ny' ? 'NY 19-00 WIB'
    : 'Malam 00-06 WIB';
  const ensembleSession = session === 'london' || session === 'ny';

  const atr = atrLastResearch(m5, cfg.atrPeriod);
  if (atr === null || !(atr > 0)) {
    return noTrade(['Indikator ATR M5 belum valid untuk ensemble.']);
  }
  const prior = m5.slice(-1 - cfg.donchianBars, -1);
  const donHigh = Math.max(...prior.map((b) => b.high));
  const donLow = Math.min(...prior.map((b) => b.low));
  const prevPrior = m5.slice(-2 - cfg.donchianBars, -2);
  const prevDonHigh = Math.max(...prevPrior.map((b) => b.high));
  const prevDonLow = Math.min(...prevPrior.map((b) => b.low));
  const range = Math.max(last.high - last.low, 1e-9);
  const bodyRatio = Math.abs(last.close - last.open) / range;

  interface EnsembleComponent {
    priority: number;
    code: string;
    label: string;
    direction: 'BUY' | 'SELL';
    stopLoss: number | null; // null = 0,9xATR dari entry (trap/momentum)
    riskMin: number;
    riskMax: number;
    detail: string;
  }
  const fired: EnsembleComponent[] = [];

  // 1) failed_breakout_trap (London/NY saja, prioritas tertinggi)
  if (ensembleSession && bodyRatio >= cfg.trapMinBodyRatio) {
    if (prev.close > prevDonHigh && last.close < donHigh && last.close < last.open) {
      fired.push({
        priority: 0, code: 'failed_breakout_trap', label: 'Failed breakout trap',
        direction: 'SELL', stopLoss: null, riskMin: 1.2, riskMax: 9,
        detail: `Close bar lalu tembus high ${cfg.donchianBars} bar, bar ini close kembali ke dalam (${donHigh.toFixed(dec)}) body ${(bodyRatio * 100).toFixed(0)}% berlawanan -> fade SELL`,
      });
    } else if (prev.close < prevDonLow && last.close > donLow && last.close > last.open) {
      fired.push({
        priority: 0, code: 'failed_breakout_trap', label: 'Failed breakout trap',
        direction: 'BUY', stopLoss: null, riskMin: 1.2, riskMax: 9,
        detail: `Close bar lalu tembus low ${cfg.donchianBars} bar, bar ini close kembali ke dalam (${donLow.toFixed(dec)}) body ${(bodyRatio * 100).toFixed(0)}% berlawanan -> fade BUY`,
      });
    }
  }

  // 2) sweep_longgar (Asia/London/NY; di Asia prioritas di bawah
  //    range fade dan VWAP MR, di London/NY di bawah trap)
  if (session !== 'malam' && bodyRatio >= cfg.sweepMinBodyRatio) {
    if (last.high > donHigh && last.close < donHigh && last.close < last.open) {
      fired.push({
        priority: session === 'asia' ? 2 : 1, code: 'sweep_longgar', label: 'Sweep longgar',
        direction: 'SELL',
        stopLoss: last.high + cfg.sweepSlWickBufferAtrMultiple * atr,
        riskMin: 0.8, riskMax: 9,
        detail: `Wick menyapu high ${cfg.donchianBars} bar (${donHigh.toFixed(dec)}), close balik masuk range, rejection body ${(bodyRatio * 100).toFixed(0)}%`,
      });
    } else if (last.low < donLow && last.close > donLow && last.close > last.open) {
      fired.push({
        priority: session === 'asia' ? 2 : 1, code: 'sweep_longgar', label: 'Sweep longgar',
        direction: 'BUY',
        stopLoss: last.low - cfg.sweepSlWickBufferAtrMultiple * atr,
        riskMin: 0.8, riskMax: 9,
        detail: `Wick menyapu low ${cfg.donchianBars} bar (${donLow.toFixed(dec)}), close balik masuk range, rejection body ${(bodyRatio * 100).toFixed(0)}%`,
      });
    }
  }

  // 3) vwap_mr_longgar (London/NY saja): VWAP sesi dari 07:00 UTC
  //    tanggal bar signal, termasuk bar signal, bobot tick volume
  //    (min 1e-6 seperti backtest).
  if (ensembleSession) {
    const dayStartUtc = Date.UTC(
      barDate.getUTCFullYear(), barDate.getUTCMonth(), barDate.getUTCDate(),
      cfg.activeStartHourUtc
    ) / 1000;
    let pv = 0, vv = 0, p2v = 0;
    for (const b of m5) {
      if (b.time < dayStartUtc || b.time > last.time) continue;
      const tp = (b.high + b.low + b.close) / 3;
      const w = Math.max(b.volume ?? 0, 1e-6);
      pv += tp * w; vv += w; p2v += tp * tp * w;
    }
    if (vv > 0) {
      const vwap = pv / vv;
      const sd = Math.sqrt(Math.max(p2v / vv - vwap * vwap, 1e-9));
      const z = (last.close - vwap) / sd;
      const extreme = m5.slice(-cfg.vwapSlExtremeBars);
      if (sd >= cfg.vwapMinSdUsd && bodyRatio >= cfg.vwapMinBodyRatio) {
        if (z < -cfg.vwapZThreshold && last.close > last.open && last.close > last.low + 0.5 * range) {
          fired.push({
            priority: 2, code: 'vwap_mr_longgar', label: 'VWAP mean-reversion longgar',
            direction: 'BUY',
            stopLoss: Math.min(...extreme.map((b) => b.low)) - cfg.vwapSlBufferAtrMultiple * atr,
            riskMin: 0.8, riskMax: 12,
            detail: `Harga ${Math.abs(z).toFixed(2)} sd di bawah VWAP sesi (${vwap.toFixed(dec)}), candle berbalik naik body ${(bodyRatio * 100).toFixed(0)}% close melewati tengah range`,
          });
        } else if (z > cfg.vwapZThreshold && last.close < last.open && last.close < last.high - 0.5 * range) {
          fired.push({
            priority: 2, code: 'vwap_mr_longgar', label: 'VWAP mean-reversion longgar',
            direction: 'SELL',
            stopLoss: Math.max(...extreme.map((b) => b.high)) + cfg.vwapSlBufferAtrMultiple * atr,
            riskMin: 0.8, riskMax: 12,
            detail: `Harga ${z.toFixed(2)} sd di atas VWAP sesi (${vwap.toFixed(dec)}), candle berbalik turun body ${(bodyRatio * 100).toFixed(0)}% close melewati tengah range`,
          });
        }
      }
    }
  }

  // 4) breakout_momentum (London/NY saja): ATR M15 tertutup terakhir
  //    yang tutupnya tidak melewati tutup bar signal, vs median 96
  //    nilai ATR M15 terakhir.
  if (ensembleSession && bodyRatio >= cfg.momentumMinBodyRatio) {
    const m5CloseSec = last.time + 300;
    const m15Closed = params.m15Bars.filter((b) => b.time + 900 <= m5CloseSec);
    let volOk = false;
    if (m15Closed.length >= cfg.m15AtrMedianBars) {
      const series = atrSeriesResearch(m15Closed, cfg.atrPeriod);
      const med = median(series.slice(-cfg.m15AtrMedianBars));
      volOk = med !== null && series[series.length - 1] >= med;
    }
    if (volOk && last.close > donHigh && last.close > last.open) {
      fired.push({
        priority: 3, code: 'breakout_momentum', label: 'Breakout momentum',
        direction: 'BUY', stopLoss: null, riskMin: 1.2, riskMax: 9,
        detail: `Close menembus high ${cfg.donchianBars} bar (${donHigh.toFixed(dec)}) body ${(bodyRatio * 100).toFixed(0)}% searah, volatilitas M15 di atas median 96`,
      });
    } else if (volOk && last.close < donLow && last.close < last.open) {
      fired.push({
        priority: 3, code: 'breakout_momentum', label: 'Breakout momentum',
        direction: 'SELL', stopLoss: null, riskMin: 1.2, riskMax: 9,
        detail: `Close menembus low ${cfg.donchianBars} bar (${donLow.toFixed(dec)}) body ${(bodyRatio * 100).toFixed(0)}% searah, volatilitas M15 di atas median 96`,
      });
    }
  }

  // 5) range_fade (Asia saja, prioritas tertinggi di Asia): tepi
  //    Donchian24 disentuh/ditembus wick, close balik ke dalam range
  //    sempit (lebar < 4,5xATR), body berlawanan >=0,35. SL luar wick
  //    + 0,1xATR, risk $0,80-$9.
  if (session === 'asia' && bodyRatio >= cfg.rangeFadeMinBodyRatio) {
    const prior24 = m5.slice(-1 - cfg.rangeDonchianBars, -1);
    const don24High = Math.max(...prior24.map((b) => b.high));
    const don24Low = Math.min(...prior24.map((b) => b.low));
    if (don24High - don24Low < cfg.rangeMaxWidthAtrMultiple * atr) {
      if (last.high >= don24High && last.close < don24High && last.close < last.open) {
        fired.push({
          priority: 0, code: 'range_fade', label: 'Range fade Asia',
          direction: 'SELL',
          stopLoss: last.high + cfg.sweepSlWickBufferAtrMultiple * atr,
          riskMin: 0.8, riskMax: 9,
          detail: `Wick menyentuh tepi atas range ${cfg.rangeDonchianBars} bar (${don24High.toFixed(dec)}), close balik ke dalam, body ${(bodyRatio * 100).toFixed(0)}% berlawanan -> fade SELL sesi Asia`,
        });
      } else if (last.low <= don24Low && last.close > don24Low && last.close > last.open) {
        fired.push({
          priority: 0, code: 'range_fade', label: 'Range fade Asia',
          direction: 'BUY',
          stopLoss: last.low - cfg.sweepSlWickBufferAtrMultiple * atr,
          riskMin: 0.8, riskMax: 9,
          detail: `Wick menyentuh tepi bawah range ${cfg.rangeDonchianBars} bar (${don24Low.toFixed(dec)}), close balik ke dalam, body ${(bodyRatio * 100).toFixed(0)}% berlawanan -> fade BUY sesi Asia`,
        });
      }
    }
  }

  // 6) VWAP rolling 48 bar (Asia z>=1,5 body >=0,35 + close melewati
  //    tengah range; malam z>=2,0 body >=0,5 tanpa syarat tengah
  //    range, satu-satunya komponen malam). SL ekstrem 4 bar terakhir
  //    + 0,15xATR, risk $0,80-$12.
  if (session === 'asia' || session === 'malam') {
    const window = m5.slice(-cfg.rollingVwapBars);
    let pv = 0, vv = 0, p2v = 0;
    for (const b of window) {
      const tp = (b.high + b.low + b.close) / 3;
      const w = Math.max(b.volume ?? 0, 1e-6);
      pv += tp * w; vv += w; p2v += tp * tp * w;
    }
    const vwap = pv / vv;
    const sd = Math.sqrt(Math.max(p2v / vv - vwap * vwap, 1e-9));
    const z = (last.close - vwap) / sd;
    const extreme = m5.slice(-cfg.vwapSlExtremeBars);
    const zThreshold = session === 'asia' ? cfg.asiaVwapZThreshold : cfg.nightVwapZThreshold;
    const minBody = session === 'asia' ? cfg.vwapMinBodyRatio : cfg.nightMinBodyRatio;
    const code = session === 'asia' ? 'vwap_mr_asia' : 'vwap_ekstrem_malam';
    const label = session === 'asia' ? 'VWAP mean-reversion Asia' : 'VWAP ekstrem malam';
    if (sd >= cfg.vwapMinSdUsd && bodyRatio >= minBody) {
      if (
        z < -zThreshold && last.close > last.open &&
        (session === 'malam' || last.close > last.low + 0.5 * range)
      ) {
        fired.push({
          priority: session === 'asia' ? 1 : 0, code, label,
          direction: 'BUY',
          stopLoss: Math.min(...extreme.map((b) => b.low)) - cfg.vwapSlBufferAtrMultiple * atr,
          riskMin: 0.8, riskMax: 12,
          detail: `Harga ${Math.abs(z).toFixed(2)} sd di bawah VWAP rolling ${cfg.rollingVwapBars} bar (${vwap.toFixed(dec)}), candle berbalik naik body ${(bodyRatio * 100).toFixed(0)}% sesi ${sessionLabel}`,
        });
      } else if (
        z > zThreshold && last.close < last.open &&
        (session === 'malam' || last.close < last.high - 0.5 * range)
      ) {
        fired.push({
          priority: session === 'asia' ? 1 : 0, code, label,
          direction: 'SELL',
          stopLoss: Math.max(...extreme.map((b) => b.high)) + cfg.vwapSlBufferAtrMultiple * atr,
          riskMin: 0.8, riskMax: 12,
          detail: `Harga ${z.toFixed(2)} sd di atas VWAP rolling ${cfg.rollingVwapBars} bar (${vwap.toFixed(dec)}), candle berbalik turun body ${(bodyRatio * 100).toFixed(0)}% sesi ${sessionLabel}`,
        });
      }
    }
  }

  if (fired.length === 0) {
    return noTrade(
      [
        `Belum ada setup logic 24 jam sesi ${sessionLabel} di bar M5 ini (body ${(bodyRatio * 100).toFixed(0)}% range, Donchian${cfg.donchianBars} ${donLow.toFixed(dec)}-${donHigh.toFixed(dec)}).`,
      ],
      { atr }
    );
  }
  const directions = new Set(fired.map((f) => f.direction));
  if (directions.size > 1) {
    return noTrade(
      [
        `Setup logic 24 jam dibuang: komponen berlawanan arah di bar yang sama (${fired.map((f) => `${f.label} ${f.direction}`).join(', ')}).`,
      ],
      { atr }
    );
  }

  const chosen = [...fired].sort((a, b) => a.priority - b.priority)[0];
  const buy = chosen.direction === 'BUY';
  const sign = buy ? 1 : -1;
  const entry = roundPrice(last.close, dec);
  const stopLossAwal = roundPrice(
    chosen.stopLoss ?? entry - sign * cfg.atrSlMultiple * atr,
    dec
  );
  const riskAwal = Math.abs(entry - stopLossAwal);
  if (riskAwal < chosen.riskMin || riskAwal > chosen.riskMax) {
    return noTrade(
      [
        `Jarak SL (${chosen.label}) $${riskAwal.toFixed(2)} di luar batas riset $${chosen.riskMin}-$${chosen.riskMax}; signal dilewati.`,
      ],
      { atr, component: chosen.code }
    );
  }
  // SL x1,5 cap 60 pips (user 29 Dec 2026 15:38 WIB, SL_WAJAR.md) +
  // minimum 40 pips (user 30 Dec 2026 19:24 WIB, SL_MINIMUM.md):
  // risk akhir = max($4,00, risk awal, min(1,5 x risk awal, $6,00));
  // cap membatasi pelebaran, lantai mencegah jarak kekecilan (26 pips).
  const risk = Math.max(4, riskAwal, Math.min(1.5 * riskAwal, 6));
  const stopLoss = roundPrice(entry - sign * risk, dec);

  const candidate: StrategyCandidate = {
    strategyCode: 'ensemble_xau',
    decision: chosen.direction,
    entryMin: entry,
    entryMax: entry,
    stopLoss,
    // TP ladder TP1 1,0R, TP2 1,6R, TP3 2,0R (user 30 Dec 2026
    // 17:33 WIB, JARAK_SEMUA.md), partial 50/30/20.
    tp1: roundPrice(entry + sign * 1.0 * risk, dec),
    tp2: roundPrice(entry + sign * 1.6 * risk, dec),
    tp3: roundPrice(entry + sign * 2.0 * risk, dec),
    riskReward: 1.38,
    rawReasons: [
      `Sesi ${sessionLabel}; komponen terpicu: ${fired.map((f) => f.label).join(' + ')}; dipakai ${chosen.label} (prioritas tertinggi sesi ini)`,
      chosen.detail,
      `SL $${risk.toFixed(2)} (1R, x1,5 minimum 40 cap 60 pips dari $${riskAwal.toFixed(2)}); TP1 1,0R tutup 50% SL pindah entry, TP2 1,6R tutup 30% SL pindah TP1, TP3 2,0R tutup sisa 20%, maks 240 menit`,
      'Signal XAU adaptif per sesi 24 jam',
      SIGNAL_ZERO_NOTE_ID,
    ],
    scoreBreakdown: {
      trendScore: 0,
      momentumScore: 0,
      structureScore: 0,
      volatilityScore: 0,
      candlestickScore: 0,
    },
    invalidationConditions: `SL ${stopLoss.toFixed(dec)} tertembus membatalkan setup ${chosen.label} ${chosen.direction}; setelah TP1 SL sisa di entry, setelah TP2 SL sisa di TP1.`,
  };
  return {
    decision: chosen.direction,
    candidate,
    reasons: candidate.rawReasons,
    atr,
    component: chosen.code,
  };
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

export function getSnapshotDirectionalBias(snap: IndicatorSnapshot | null): 'bullish' | 'bearish' | 'ranging' {
  if (!snap) return 'ranging';
  if (snap.ema20 !== null && snap.ema50 !== null) {
    if (
      snap.lastClose > snap.ema20 &&
      snap.ema20 > snap.ema50 &&
      (snap.ema200 === null || snap.lastClose > snap.ema200 || snap.marketStructure.trend !== 'bearish')
    ) {
      return 'bullish';
    }
    if (
      snap.lastClose < snap.ema20 &&
      snap.ema20 < snap.ema50 &&
      (snap.ema200 === null || snap.lastClose < snap.ema200 || snap.marketStructure.trend !== 'bullish')
    ) {
      return 'bearish';
    }
  }
  return snap.marketStructure.trend;
}

export function evaluateMtfHierarchyAlignment(params: {
  entryTimeframe: SupportedTimeframe;
  mtfMap: Partial<Record<'M5' | 'M15', { snap: IndicatorSnapshot | null }>>;
}): {
  htfTrend: 'bullish' | 'bearish' | 'ranging' | null;
  hasConflict: boolean;
  conflictReason: string | null;
} {
  // M5/M15 only (22 Dec 2026): M15 is the higher timeframe / trend bias.
  const m15Bias = params.mtfMap.M15?.snap
    ? getSnapshotDirectionalBias(params.mtfMap.M15.snap)
    : null;
  return { htfTrend: m15Bias, hasConflict: false, conflictReason: null };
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
  checkSrClearance?: boolean;
  isBreakout?: boolean;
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

  const minFloorDist = Math.max(atr * 1.25, spreadPrice * 3, price * 0.0008);
  const maxAtrSlDist = atr * 2.5;
  const normSym = (params.symbol || '').toUpperCase();
  const maxPctCap = normSym.includes('BTC') ? 0.032 : normSym.includes('XAU') ? 0.018 : 0.025;

  let slDist = rawStructDist > 0 ? rawStructDist : atr * 1.45;
  if (slDist < minFloorDist) {
    slDist = Math.max(atr * 1.35, minFloorDist);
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

  if (params.checkSrClearance !== false) {
    const oppRes = snap.resistanceLevels
      .filter((r) => r > entryMid)
      .sort((a, b) => a - b)[0];
    const oppSup = snap.supportLevels
      .filter((s) => s < entryMid)
      .sort((a, b) => b - a)[0];
    const roomToSr =
      direction === 'BUY'
        ? oppRes !== undefined
          ? oppRes - entryMid
          : Infinity
        : oppSup !== undefined
        ? entryMid - oppSup
        : Infinity;
    const minSrRatio = params.isBreakout
      ? 0.42
      : normSym.includes('XAU')
      ? 0.48
      : 0.45;
    if (actualRisk > 0 && Number.isFinite(roomToSr) && roomToSr < actualRisk * minSrRatio) {
      const levelStr = direction === 'BUY' ? oppRes?.toFixed(decimals) : oppSup?.toFixed(decimals);
      return {
        valid: false,
        reason: `TP1 obstructed by nearby ${direction === 'BUY' ? 'resistance' : 'support'} (${levelStr}, room ${(roomToSr / actualRisk).toFixed(2)}R < ${minSrRatio.toFixed(2)}R minimum).`,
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
  }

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
  mtfConflict?: boolean;
  mtfConflictReason?: string | null;
  decimals: number;
  minRiskReward?: number;
  isStale?: boolean;
  upcomingHighImpactEventTitle?: string | null;
  now?: Date;
}): MultiIndicatorSetupAnalysis {
  const { symbol, timeframe, bars, snap, htfTrend, decimals } = params;
  const minRr = params.minRiskReward ?? 1.5;
  const price = snap.lastClose;
  const lastBar = bars[bars.length - 1];
  const atr =
    snap.atr14 && snap.atr14 > 0
      ? snap.atr14
      : Math.abs(lastBar.high - lastBar.low);
  const reasons: string[] = [];
  const waitReasons: string[] = [];

  if (params.isStale) {
    waitReasons.push('Market candle feed is stale; signal paused to prevent unreliable entries.');
  }
  if (!lastBar || lastBar.isClosed === false) {
    waitReasons.push('Latest candle is not closed yet; waiting for candle close confirmation.');
  }
  if (params.upcomingHighImpactEventTitle) {
    waitReasons.push(`High-impact economic blackout active (${params.upcomingHighImpactEventTitle}).`);
  }
  if (!atr || atr <= 0 || !Number.isFinite(price) || price <= 0) {
    waitReasons.push('Incomplete price or ATR volatility data; setup cannot be verified.');
  }
  if (snap.atrPct !== null && snap.atrPct < 0.05) {
    waitReasons.push(`Volatility too low (ATR ${snap.atrPct.toFixed(3)}% < 0.05%); insufficient movement for spread clearance.`);
  }
  if (params.mtfConflict) {
    waitReasons.push(params.mtfConflictReason || 'Multi-timeframe trend conflict across M5–M15; waiting for alignment.');
  }

  let bullTrend = 0;
  let bearTrend = 0;
  let bullMomentum = 0;
  let bearMomentum = 0;
  let bullStructure = 0;
  let bearStructure = 0;
  let volatilityPts = 0;
  let bullCandle = 0;
  let bearCandle = 0;

  // 1. EMA 20/50/200 alignment (max 32 trend points)
  if (snap.ema20 !== null && snap.ema50 !== null) {
    if (price > snap.ema20 && snap.ema20 > snap.ema50) {
      bullTrend += 14;
      reasons.push(`Price (${price.toFixed(decimals)}) above bullish EMA 20 > EMA 50 stack`);
    } else if (price < snap.ema20 && snap.ema20 < snap.ema50) {
      bearTrend += 14;
      reasons.push(`Price (${price.toFixed(decimals)}) below bearish EMA 20 < EMA 50 stack`);
    } else {
      waitReasons.push('EMA 20 & EMA 50 are overlapping or transitioning without clean separation');
    }
  }
  if (snap.ema200 !== null) {
    if (price > snap.ema200) {
      bullTrend += 10;
      reasons.push(`Macro trend filter positive above EMA 200 (${snap.ema200.toFixed(decimals)})`);
    } else if (price < snap.ema200) {
      bearTrend += 10;
      reasons.push(`Macro trend filter negative below EMA 200 (${snap.ema200.toFixed(decimals)})`);
    }
  }
  if (htfTrend === 'bullish') bullTrend += 8;
  else if (htfTrend === 'bearish') bearTrend += 8;

  // 2. RSI(14) & MACD(12,26,9) momentum (max 24 momentum points)
  if (snap.rsi14 !== null) {
    if (snap.rsi14 >= 51 && snap.rsi14 <= 70) {
      bullMomentum += 12;
      reasons.push(`RSI(14) bullish momentum zone at ${snap.rsi14.toFixed(2)}`);
    } else if (snap.rsi14 <= 49 && snap.rsi14 >= 30) {
      bearMomentum += 12;
      reasons.push(`RSI(14) bearish momentum zone at ${snap.rsi14.toFixed(2)}`);
    } else if (snap.rsi14 > 75) {
      bullMomentum += 4;
      waitReasons.push(`RSI(14) overbought at ${snap.rsi14.toFixed(2)} (extended buying risk)`);
    } else if (snap.rsi14 < 25) {
      bearMomentum += 4;
      waitReasons.push(`RSI(14) oversold at ${snap.rsi14.toFixed(2)} (extended selling risk)`);
    } else {
      waitReasons.push(`RSI(14) neutral at ${snap.rsi14.toFixed(2)}`);
    }
  }

  if (snap.macd) {
    if (snap.macd.line > snap.macd.signal && snap.macd.histogram > 0) {
      bullMomentum += snap.macd.crossover === 'bullish' ? 12 : 10;
      reasons.push(
        snap.macd.crossover === 'bullish'
          ? 'Fresh bullish MACD histogram cross above signal line'
          : 'MACD bullish histogram expansion above zero'
      );
    } else if (snap.macd.line < snap.macd.signal && snap.macd.histogram < 0) {
      bearMomentum += snap.macd.crossover === 'bearish' ? 12 : 10;
      reasons.push(
        snap.macd.crossover === 'bearish'
          ? 'Fresh bearish MACD histogram cross below signal line'
          : 'MACD bearish histogram expansion below zero'
      );
    }
  }

  // 3. Market Structure & ADX(14) + DI+/DI- (max 22 structure points)
  if (snap.marketStructure.trend === 'bullish') {
    bullStructure += 10;
    reasons.push(`Market structure: ${snap.marketStructure.structureLabel}`);
  } else if (snap.marketStructure.trend === 'bearish') {
    bearStructure += 10;
    reasons.push(`Market structure: ${snap.marketStructure.structureLabel}`);
  } else {
    waitReasons.push(`Market structure in ${snap.marketStructure.structureLabel}`);
  }

  const adxVal = snap.adx14?.adx ?? 0;
  const diSpread = snap.adx14 ? snap.adx14.plusDi - snap.adx14.minusDi : 0;
  if (snap.adx14) {
    if (adxVal >= 20) {
      if (diSpread >= 2) {
        bullStructure += adxVal >= 25 ? 12 : 9;
        reasons.push(
          `ADX(14) ${adxVal.toFixed(2)} confirms trend with +DI (${snap.adx14.plusDi.toFixed(1)}) > -DI (${snap.adx14.minusDi.toFixed(1)})`
        );
      } else if (diSpread <= -2) {
        bearStructure += adxVal >= 25 ? 12 : 9;
        reasons.push(
          `ADX(14) ${adxVal.toFixed(2)} confirms downtrend with -DI (${snap.adx14.minusDi.toFixed(1)}) > +DI (${snap.adx14.plusDi.toFixed(1)})`
        );
      } else {
        waitReasons.push(`DI+/DI- spread too narrow (${Math.abs(diSpread).toFixed(1)} < 2.0 directional conviction)`);
      }
    } else {
      waitReasons.push(`ADX(14) weak at ${adxVal.toFixed(2)} (< 20 sideways/ranging regime)`);
    }
  }

  // 4. Volatility & entry proximity (max 12 volatility points)
  const distEma20Atr = snap.ema20 && atr > 0 ? Math.abs(price - snap.ema20) / atr : 0;
  if (snap.atrPct !== null && snap.atrPct >= 0.04 && snap.atrPct <= 3.8) {
    volatilityPts += 6;
  }
  if (distEma20Atr <= 1.55) {
    volatilityPts += 6;
  } else if (distEma20Atr <= 1.9) {
    volatilityPts += 3;
  } else {
    waitReasons.push(`Price extended ${distEma20Atr.toFixed(2)} ATR from EMA 20 (late entry chasing risk)`);
  }

  // 5. Candlestick, Stochastic & Volume confirmation (max 10 candlestick points)
  const patJoin = snap.candlestickPatterns.join(' ');
  const barRange = Math.max(lastBar.high - lastBar.low, 1e-9);
  // Strict close comparisons: a doji (close === open) scored BOTH
  // directions (+4 bull and +4 bear), inflating confidence for an
  // indecisive candle. A doji earns a directional point only via a
  // decisive one-sided rejection wick.
  const bullishCandleClose = lastBar.close > lastBar.open || (Math.min(lastBar.open, lastBar.close) - lastBar.low) / barRange >= 0.45;
  const bearishCandleClose = lastBar.close < lastBar.open || (lastBar.high - Math.max(lastBar.open, lastBar.close)) / barRange >= 0.45;

  if (bullishCandleClose) bullCandle += 4;
  if (bearishCandleClose) bearCandle += 4;
  if (patJoin.includes('Bullish') || patJoin.includes('Hammer')) bullCandle += 3;
  if (patJoin.includes('Bearish') || patJoin.includes('Shooting')) bearCandle += 3;
  if (snap.stochastic) {
    if (snap.stochastic.k > snap.stochastic.d && snap.stochastic.k < 82) bullCandle += 2;
    else if (snap.stochastic.k < snap.stochastic.d && snap.stochastic.k > 18) bearCandle += 2;
  }
  if (snap.volumeAnalysis.available && snap.volumeAnalysis.volumeRatio !== null && snap.volumeAnalysis.volumeRatio >= 1.1) {
    if (bullTrend + bullMomentum > bearTrend + bearMomentum) {
      bullCandle += 2;
      reasons.push(`Volume confirmation (${snap.volumeAnalysis.volumeRatio.toFixed(2)}x 20-bar average)`);
    } else if (bearTrend + bearMomentum > bullTrend + bullMomentum) {
      bearCandle += 2;
      reasons.push(`Volume confirmation (${snap.volumeAnalysis.volumeRatio.toFixed(2)}x 20-bar average)`);
    }
  }
  bullCandle = Math.min(10, bullCandle);
  bearCandle = Math.min(10, bearCandle);

  const bullTotal = bullTrend + bullMomentum + bullStructure + volatilityPts + bullCandle;
  const bearTotal = bearTrend + bearMomentum + bearStructure + volatilityPts + bearCandle;
  const netDiff = Math.abs(bullTotal - bearTotal);
  const isBullLead = bullTotal >= bearTotal;
  const confidenceScore = Math.min(100, Math.round(isBullLead ? bullTotal : bearTotal));

  const scoreBreakdown = {
    trendScore: isBullLead ? bullTrend : bearTrend,
    momentumScore: isBullLead ? bullMomentum : bearMomentum,
    structureScore: isBullLead ? bullStructure : bearStructure,
    volatilityScore: volatilityPts,
    candlestickScore: isBullLead ? bullCandle : bearCandle,
  };

  let decision: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  // Unified with validateSignalCandidate (M5 75 / others 70): the strategy
  // gate must not emit setups the engine gate then rejects.
  const minRequiredConf = timeframe === 'M5' ? 75 : 70;

  if (!params.isStale && !params.upcomingHighImpactEventTitle && !params.mtfConflict && atr > 0 && netDiff >= 20 && confidenceScore >= minRequiredConf) {
    decision = bullTotal > bearTotal ? 'BUY' : 'SELL';
  } else {
    if (netDiff < 20) {
      waitReasons.push('Directional bias conflicted across trend and momentum oscillators');
    }
    if (confidenceScore < minRequiredConf) {
      waitReasons.push(`Confluence confidence ${confidenceScore}/100 below ${minRequiredConf}/100 quality threshold`);
    }
  }

  // Regime, trend, structure, false-breakout & anti-chasing hard guards
  if (decision !== 'WAIT') {
    const candidateDir = decision;
    const minAdx = timeframe === 'M5' ? 22 : 20;
    const isBreakoutDir =
      (candidateDir === 'BUY' && Boolean(snap.breakout?.bullishBreakout)) ||
      (candidateDir === 'SELL' && Boolean(snap.breakout?.bearishBreakout));
    const oppStructure = candidateDir === 'BUY' ? 'bearish' : 'bullish';
    const expectedHtf = candidateDir === 'BUY' ? 'bullish' : 'bearish';
    const counterEma200 =
      snap.ema200 !== null &&
      ((candidateDir === 'BUY' && price < snap.ema200) || (candidateDir === 'SELL' && price > snap.ema200));

    if (snap.atrPct !== null && snap.atrPct < 0.05) {
      decision = 'WAIT';
      waitReasons.push(`Volatility ATR% (${snap.atrPct.toFixed(3)}%) too low to cover spread/slippage.`);
    } else if (adxVal < minAdx) {
      decision = 'WAIT';
      waitReasons.push(`ADX(14) ${adxVal.toFixed(1)} below ${minAdx} trend threshold (sideways chop protection).`);
    } else if (candidateDir === 'BUY' && diSpread < 1.8) {
      decision = 'WAIT';
      waitReasons.push(`+DI/-DI spread (${diSpread.toFixed(1)}) insufficient for BUY trend conviction.`);
    } else if (candidateDir === 'SELL' && diSpread > -1.8) {
      decision = 'WAIT';
      waitReasons.push(`-DI/+DI spread (${Math.abs(diSpread).toFixed(1)}) insufficient for SELL trend conviction.`);
    } else if (
      counterEma200 &&
      (snap.marketStructure.trend !== expectedHtf || adxVal < 23 || htfTrend === (candidateDir === 'BUY' ? 'bearish' : 'bullish'))
    ) {
      decision = 'WAIT';
      waitReasons.push(`Price is on wrong side of macro EMA 200 (${snap.ema200!.toFixed(decimals)}) without strong ADX reversal confirmation.`);
    } else if (snap.marketStructure.trend === oppStructure) {
      decision = 'WAIT';
      waitReasons.push(`Candidate ${candidateDir} opposes ${timeframe} market structure (${snap.marketStructure.structureLabel}).`);
    } else if (htfTrend === (candidateDir === 'BUY' ? 'bearish' : 'bullish')) {
      decision = 'WAIT';
      waitReasons.push(`Candidate ${candidateDir} conflicts with higher-timeframe ${htfTrend} trend.`);
    } else if (
      timeframe === 'M5' &&
      htfTrend !== expectedHtf &&
      snap.marketStructure.trend !== expectedHtf
    ) {
      decision = 'WAIT';
      waitReasons.push(`Scalp M5 ${candidateDir} lacks higher-timeframe ${expectedHtf} confirmation.`);
    } else if (distEma20Atr > 1.85) {
      decision = 'WAIT';
      waitReasons.push(`Price extended ${distEma20Atr.toFixed(2)} ATR from EMA 20 (> 1.85 ATR chasing limit).`);
    } else if (snap.bollinger && ((decision === 'BUY' && snap.bollinger.percentB > 0.92) || (decision === 'SELL' && snap.bollinger.percentB < 0.08))) {
      decision = 'WAIT';
      waitReasons.push(`Price stretched at Bollinger Band edge (%B ${(snap.bollinger.percentB * 100).toFixed(0)}%); waiting for pullback.`);
    } else if (snap.rsi14 !== null && ((decision === 'BUY' && snap.rsi14 > 71) || (decision === 'SELL' && snap.rsi14 < 29))) {
      decision = 'WAIT';
      waitReasons.push(`RSI(14) at ${snap.rsi14.toFixed(1)} shows momentum exhaustion; waiting for healthier pullback.`);
    } else if (isBreakoutDir && snap.breakout?.falseBreakoutRisk) {
      decision = 'WAIT';
      waitReasons.push('Breakout candle lacks strong close or sufficient ATR penetration (false breakout guard).');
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
      invalidationConditions: 'WAIT / NO TRADE — wait for clean ADX >= 20 trend alignment, HTF confirmation, or non-extended entry zone.',
      scoreBreakdown,
    };
  }

  const isBreakoutDir =
    (decision === 'BUY' && Boolean(snap.breakout?.bullishBreakout)) ||
    (decision === 'SELL' && Boolean(snap.breakout?.bearishBreakout));
  const levels = computeStructuredSlAndRTargets({
    symbol,
    direction: decision,
    price,
    atr,
    bars,
    snap,
    decimals,
    minRiskReward: minRr,
    checkSrClearance: true,
    isBreakout: isBreakoutDir,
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
      scoreBreakdown,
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
    scoreBreakdown,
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
  const adxVal = snap.adx14?.adx ?? 0;
  const diSpread = snap.adx14 ? snap.adx14.plusDi - snap.adx14.minusDi : 0;
  const distEma20Atr = Math.abs(price - snap.ema20) / atr;
  const lastBar = bars[bars.length - 1];
  const barRange = Math.max((lastBar?.high ?? price) - (lastBar?.low ?? price), 1e-9);
  const bullConfirm = lastBar
    ? lastBar.close >= lastBar.open || (Math.min(lastBar.open, lastBar.close) - lastBar.low) / barRange >= 0.45
    : true;
  const bearConfirm = lastBar
    ? lastBar.close <= lastBar.open || (lastBar.high - Math.max(lastBar.open, lastBar.close)) / barRange >= 0.45
    : true;

  let dir: 'BUY' | 'SELL' | null = null;
  const reasons: string[] = [];

  const pctB = snap.bollinger?.percentB ?? 0.5;
  const notStretchedBull = pctB <= 0.92 && snap.rsi14 <= 69;
  const notStretchedBear = pctB >= 0.08 && snap.rsi14 >= 31;
  const lowVolBlock = snap.atrPct !== null && snap.atrPct < 0.05;
  if (lowVolBlock) {
    return {
      ...noTrade,
      rawReasons: ['Insufficient market volatility (ATR% < 0.05%)'],
    };
  }

  if (strategyCode === 'multi_indicator') {
    const tf = (typeof params.timeframe === 'string' ? params.timeframe.toUpperCase() : 'M5') as SupportedTimeframe;
    const multi = analyzeMultiIndicatorSetup({
      symbol: typeof params.symbol === 'string' ? params.symbol : 'XAU/USD',
      timeframe: tf,
      bars,
      snap,
      htfTrend,
      decimals,
      minRiskReward: Number(params.minRiskReward ?? 1.5),
      isStale: false,
    });
    if (
      multi.decision === 'WAIT' ||
      multi.entryMin === null ||
      multi.entryMax === null ||
      multi.stopLoss === null ||
      multi.tp1 === null ||
      multi.tp2 === null ||
      multi.tp3 === null ||
      multi.riskReward === null
    ) {
      return {
        ...noTrade,
        rawReasons: multi.waitReasons.length > 0 ? multi.waitReasons : multi.reasons,
      };
    }
    return {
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
      scoreBreakdown: multi.scoreBreakdown ?? noTrade.scoreBreakdown,
      invalidationConditions: multi.invalidationConditions,
    };
  }

  if (strategyCode === 'trend_following') {
    const adxMin = Math.max(21, Number(params.adxThreshold ?? 21));
    const htfBullOk = htfTrend === 'bullish' || ((htfTrend === 'ranging' || htfTrend === null) && adxVal >= 24);
    const htfBearOk = htfTrend === 'bearish' || ((htfTrend === 'ranging' || htfTrend === null) && adxVal >= 24);
    if (
      snap.adx14 &&
      adxVal >= adxMin &&
      diSpread >= 2.5 &&
      price > snap.ema20 &&
      snap.ema20 > snap.ema50 &&
      price > ema200 &&
      snap.marketStructure.trend !== 'bearish' &&
      snap.rsi14 > 51 &&
      snap.rsi14 < 69 &&
      notStretchedBull &&
      (!snap.macd || (snap.macd.histogram > 0 && snap.macd.line > snap.macd.signal)) &&
      htfBullOk &&
      bullConfirm &&
      distEma20Atr <= 1.75
    ) {
      dir = 'BUY';
      reasons.push(`EMA 20 > EMA 50 > EMA 200 alignment with ADX ${adxVal.toFixed(1)} (+DI > -DI)`);
    } else if (
      snap.adx14 &&
      adxVal >= adxMin &&
      diSpread <= -2.5 &&
      price < snap.ema20 &&
      snap.ema20 < snap.ema50 &&
      price < ema200 &&
      snap.marketStructure.trend !== 'bullish' &&
      snap.rsi14 < 49 &&
      snap.rsi14 > 31 &&
      notStretchedBear &&
      (!snap.macd || (snap.macd.histogram < 0 && snap.macd.line < snap.macd.signal)) &&
      htfBearOk &&
      bearConfirm &&
      distEma20Atr <= 1.75
    ) {
      dir = 'SELL';
      reasons.push(`Bearish EMA 20 < EMA 50 < EMA 200 alignment with ADX ${adxVal.toFixed(1)} (-DI > +DI)`);
    }
  } else if (strategyCode === 'breakout') {
    const volOk = !snap.volumeAnalysis.available || (snap.volumeAnalysis.volumeRatio ?? 0) >= 1.15;
    if (
      snap.breakout?.bullishBreakout &&
      !snap.breakout.falseBreakoutRisk &&
      (snap.breakout.penetrationAtr ?? 0) >= 0.08 &&
      adxVal >= 22 &&
      diSpread >= 2.5 &&
      snap.ema20 > snap.ema50 &&
      price >= ema200 &&
      snap.marketStructure.trend !== 'bearish' &&
      snap.rsi14 > 54 &&
      snap.rsi14 < 69 &&
      pctB <= 0.96 &&
      (!snap.macd || snap.macd.histogram > 0) &&
      htfTrend !== 'bearish' &&
      distEma20Atr <= 1.85 &&
      volOk &&
      lastBar.close > lastBar.open &&
      (lastBar.close - lastBar.low) / barRange >= 0.65
    ) {
      dir = 'BUY';
      reasons.push(`Confirmed candle breakout above 20-bar high (${snap.breakout.rangeHigh.toFixed(decimals)})`);
    } else if (
      snap.breakout?.bearishBreakout &&
      !snap.breakout.falseBreakoutRisk &&
      (snap.breakout.penetrationAtr ?? 0) >= 0.08 &&
      adxVal >= 22 &&
      diSpread <= -2.5 &&
      snap.ema20 < snap.ema50 &&
      price <= ema200 &&
      snap.marketStructure.trend !== 'bullish' &&
      snap.rsi14 < 46 &&
      snap.rsi14 > 31 &&
      pctB >= 0.04 &&
      (!snap.macd || snap.macd.histogram < 0) &&
      htfTrend !== 'bullish' &&
      distEma20Atr <= 1.85 &&
      volOk &&
      lastBar.close < lastBar.open &&
      (lastBar.high - lastBar.close) / barRange >= 0.65
    ) {
      dir = 'SELL';
      reasons.push(`Confirmed candle breakdown below 20-bar low (${snap.breakout.rangeLow.toFixed(decimals)})`);
    }
  } else if (strategyCode === 'pullback') {
    const nearEma20 = Math.abs(price - snap.ema20) <= atr * 0.8;
    const macdTurnBull = !snap.macd || (snap.macd.histogram > snap.macd.prevHistogram && snap.macd.line >= snap.macd.signal);
    const macdTurnBear = !snap.macd || (snap.macd.histogram < snap.macd.prevHistogram && snap.macd.line <= snap.macd.signal);
    if (
      adxVal >= 22 &&
      diSpread >= 3 &&
      snap.ema20 > snap.ema50 &&
      price > snap.ema50 &&
      price >= ema200 &&
      snap.marketStructure.trend !== 'bearish' &&
      nearEma20 &&
      snap.rsi14 >= Number(params.rsiLow ?? 48) &&
      snap.rsi14 <= 64 &&
      notStretchedBull &&
      price > snap.prevClose &&
      macdTurnBull &&
      (htfTrend === 'bullish' || htfTrend === null) &&
      bullConfirm
    ) {
      dir = 'BUY';
      reasons.push('Bullish pullback bounce from EMA 20 zone inside higher EMA 50 uptrend');
    } else if (
      adxVal >= 22 &&
      diSpread <= -3 &&
      snap.ema20 < snap.ema50 &&
      price < snap.ema50 &&
      price <= ema200 &&
      snap.marketStructure.trend !== 'bullish' &&
      nearEma20 &&
      snap.rsi14 >= 36 &&
      snap.rsi14 <= Number(params.rsiHigh ?? 52) &&
      notStretchedBear &&
      price < snap.prevClose &&
      macdTurnBear &&
      (htfTrend === 'bearish' || htfTrend === null) &&
      bearConfirm
    ) {
      dir = 'SELL';
      reasons.push('Bearish pullback rejection at EMA 20 zone inside EMA 50 downtrend');
    }
  } else if (strategyCode === 'sr_reversal') {
    const nearestSup = snap.supportLevels[snap.supportLevels.length - 1];
    const nearestRes = snap.resistanceLevels[snap.resistanceLevels.length - 1];
    if (
      adxVal < 23 &&
      nearestSup &&
      Math.abs(price - nearestSup) <= atr * 0.9 &&
      price >= ema200 &&
      snap.rsi14 <= Number(params.rsiOversold ?? 35) &&
      (!snap.stochastic || (snap.stochastic.k < 35 && snap.stochastic.k > snap.stochastic.d)) &&
      price > snap.prevClose &&
      bullConfirm &&
      htfTrend !== 'bearish'
    ) {
      dir = 'BUY';
      reasons.push(`Macro-aligned support bounce near ${nearestSup.toFixed(decimals)} with oversold RSI (${snap.rsi14.toFixed(1)})`);
    } else if (
      adxVal < 23 &&
      nearestRes &&
      Math.abs(price - nearestRes) <= atr * 0.9 &&
      price <= ema200 &&
      snap.rsi14 >= Number(params.rsiOverbought ?? 65) &&
      (!snap.stochastic || (snap.stochastic.k > 65 && snap.stochastic.k < snap.stochastic.d)) &&
      price < snap.prevClose &&
      bearConfirm &&
      htfTrend !== 'bullish'
    ) {
      dir = 'SELL';
      reasons.push(`Macro-aligned resistance rejection near ${nearestRes.toFixed(decimals)} with overbought RSI (${snap.rsi14.toFixed(1)})`);
    }
  } else if (strategyCode === 'momentum') {
    if (
      adxVal >= 21 &&
      diSpread >= 2.5 &&
      snap.macd &&
      snap.macd.histogram > 0 &&
      snap.macd.prevHistogram <= 0 &&
      snap.ema9 !== null &&
      snap.ema9 > snap.ema20 &&
      snap.ema20 > snap.ema50 &&
      price >= ema200 &&
      snap.marketStructure.trend !== 'bearish' &&
      snap.rsi14 > 51 &&
      snap.rsi14 < 69 &&
      notStretchedBull &&
      htfTrend !== 'bearish' &&
      distEma20Atr <= 1.75
    ) {
      dir = 'BUY';
      reasons.push('Bullish MACD histogram cross above zero with EMA 9 > EMA 20 > EMA 50 momentum');
    } else if (
      adxVal >= 21 &&
      diSpread <= -2.5 &&
      snap.macd &&
      snap.macd.histogram < 0 &&
      snap.macd.prevHistogram >= 0 &&
      snap.ema9 !== null &&
      snap.ema9 < snap.ema20 &&
      snap.ema20 < snap.ema50 &&
      price <= ema200 &&
      snap.marketStructure.trend !== 'bullish' &&
      snap.rsi14 < 49 &&
      snap.rsi14 > 31 &&
      notStretchedBear &&
      htfTrend !== 'bullish' &&
      distEma20Atr <= 1.75
    ) {
      dir = 'SELL';
      reasons.push('Bearish MACD histogram cross below zero with EMA 9 < EMA 20 < EMA 50 momentum');
    }
  } else if (strategyCode === 'mtf_confirmation') {
    if (
      htfTrend === 'bullish' &&
      snap.marketStructure.trend === 'bullish' &&
      adxVal >= 21 &&
      diSpread >= 2.5 &&
      price > snap.ema20 &&
      snap.ema20 > snap.ema50 &&
      (!snap.macd || snap.macd.histogram > 0) &&
      snap.rsi14 > 50 &&
      snap.rsi14 < 69 &&
      notStretchedBull &&
      distEma20Atr <= 1.75
    ) {
      dir = 'BUY';
      reasons.push('Multi-timeframe bullish structure alignment confirmed with ADX & MACD');
    } else if (
      htfTrend === 'bearish' &&
      snap.marketStructure.trend === 'bearish' &&
      adxVal >= 21 &&
      diSpread <= -2.5 &&
      price < snap.ema20 &&
      snap.ema20 < snap.ema50 &&
      (!snap.macd || snap.macd.histogram < 0) &&
      snap.rsi14 < 50 &&
      snap.rsi14 > 31 &&
      notStretchedBear &&
      distEma20Atr <= 1.75
    ) {
      dir = 'SELL';
      reasons.push('Multi-timeframe bearish structure alignment confirmed with ADX & MACD');
    }
  } else if (strategyCode === 'volatility_expansion') {
    if (
      snap.bollinger &&
      snap.bollinger.bandwidthPct > snap.bollinger.prevBandwidthPct * 1.08 &&
      price > snap.bollinger.upper &&
      snap.ema20 > snap.ema50 &&
      price >= ema200 &&
      adxVal >= 24 &&
      diSpread >= 4 &&
      (!snap.macd || snap.macd.histogram > 0) &&
      snap.rsi14 > 55 &&
      snap.rsi14 < 72 &&
      htfTrend !== 'bearish' &&
      distEma20Atr <= 2.1 &&
      lastBar.close > lastBar.open &&
      (lastBar.close - lastBar.low) / barRange >= 0.6
    ) {
      dir = 'BUY';
      reasons.push('Confirmed Bollinger Band upward expansion backed by ADX >= 24 & MACD');
    } else if (
      snap.bollinger &&
      snap.bollinger.bandwidthPct > snap.bollinger.prevBandwidthPct * 1.08 &&
      price < snap.bollinger.lower &&
      snap.ema20 < snap.ema50 &&
      price <= ema200 &&
      adxVal >= 24 &&
      diSpread <= -4 &&
      (!snap.macd || snap.macd.histogram < 0) &&
      snap.rsi14 < 45 &&
      snap.rsi14 > 28 &&
      htfTrend !== 'bullish' &&
      distEma20Atr <= 2.1 &&
      lastBar.close < lastBar.open &&
      (lastBar.high - lastBar.close) / barRange >= 0.6
    ) {
      dir = 'SELL';
      reasons.push('Confirmed Bollinger Band downward expansion backed by ADX >= 24 & MACD');
    }
  } else if (strategyCode === 'range_trading') {
    // Audited & disabled: sideways range fading caused severe historical losses (23%-33% WR)
    return {
      ...noTrade,
      rawReasons: ['Sideways range_trading disabled (NO_TRADE in low-ADX chop regime).'],
    };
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
    checkSrClearance: true,
    isBreakout: strategyCode === 'breakout' || strategyCode === 'volatility_expansion',
  });
  if (!levels.valid) {
    return {
      ...noTrade,
      rawReasons: [levels.reason || 'Stop Loss or S/R clearance unsuitable'],
    };
  }
  const { entryMin, entryMax, stopLoss, tp1, tp2, tp3, riskReward } = levels;

  let trendScore = 0;
  if ((dir === 'BUY' && price > snap.ema50) || (dir === 'SELL' && price < snap.ema50)) trendScore += 12;
  if ((dir === 'BUY' && snap.ema20 > snap.ema50) || (dir === 'SELL' && snap.ema20 < snap.ema50)) trendScore += 10;
  if ((dir === 'BUY' && price > ema200) || (dir === 'SELL' && price < ema200)) trendScore += 6;
  if (htfTrend === (dir === 'BUY' ? 'bullish' : 'bearish')) trendScore += 8;

  let momentumScore = 0;
  if (
    snap.macd &&
    ((dir === 'BUY' && snap.macd.histogram > 0) || (dir === 'SELL' && snap.macd.histogram < 0))
  ) {
    momentumScore += 14;
  }
  if ((dir === 'BUY' && snap.rsi14 >= 50 && snap.rsi14 <= 70) || (dir === 'SELL' && snap.rsi14 >= 30 && snap.rsi14 <= 50)) {
    momentumScore += 10;
  }

  let structureScore = 6;
  if (
    (dir === 'BUY' && snap.marketStructure.trend === 'bullish') ||
    (dir === 'SELL' && snap.marketStructure.trend === 'bearish')
  ) {
    structureScore += 8;
  }
  if (adxVal >= 20) structureScore += adxVal >= 25 ? 8 : 5;

  let volatilityScore = 4;
  if (snap.atrPct !== null && snap.atrPct >= 0.04 && snap.atrPct <= 3.8) volatilityScore += 4;
  if (distEma20Atr <= 1.75) volatilityScore += 4;

  let candlestickScore = 0;
  if ((dir === 'BUY' && bullConfirm) || (dir === 'SELL' && bearConfirm)) candlestickScore += 5;
  const patJoin = snap.candlestickPatterns.join(' ');
  if (
    (dir === 'BUY' && (patJoin.includes('Bullish') || patJoin.includes('Hammer'))) ||
    (dir === 'SELL' && (patJoin.includes('Bearish') || patJoin.includes('Shooting')))
  ) {
    candlestickScore += 5;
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
    reasons.push(`Instrument ${params.instrument} is not enabled; only ${SIGNAL_ALLOWED_PAIRS.join(', ')} signals are active`);
  }

  if (!isSignalTimeframeAllowed(params.timeframe)) {
    reasons.push(`Timeframe ${params.timeframe} is prohibited for signal entries (M5/M15 only)`);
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
  const minConf = params.timeframe === 'M5' ? Math.max(params.minConfluenceScore, 75) : Math.max(params.minConfluenceScore, 70);
  if (confluenceScore < minConf) {
    reasons.push(`Confluence score ${confluenceScore} below minimum ${minConf}`);
  }

  const expectedDirTrend = params.candidate.decision === 'BUY' ? 'bullish' : 'bearish';
  const oppositeDirTrend = params.candidate.decision === 'BUY' ? 'bearish' : 'bullish';
  if (params.timeframe === 'M5') {
    const adx = params.snap.adx14?.adx ?? 0;
    if (adx < 22) {
      reasons.push(`M5 requires strong trend (ADX ${adx.toFixed(1)} < 22)`);
    }
    if (params.htfTrend === oppositeDirTrend) {
      reasons.push(`M5 direction conflicts with higher-timeframe trend (${params.htfTrend})`);
    }
  } else if (params.timeframe === 'M15') {
    const adx = params.snap.adx14?.adx ?? 0;
    if (adx < 20) {
      reasons.push(`${params.timeframe} requires established momentum (ADX ${adx.toFixed(1)} < 20)`);
    }
    if (params.htfTrend === oppositeDirTrend) {
      reasons.push(`${params.timeframe} direction conflicts with higher-timeframe trend (${params.htfTrend})`);
    }
  } else if (params.htfTrend === oppositeDirTrend && params.snap.marketStructure.trend !== expectedDirTrend) {
    reasons.push(`Direction lacks structure alignment against opposing M15 bias`);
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
  existingIndicators?: Record<string, unknown> | null,
  aiMeta?: SignalAiMetadata | null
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

  const resolvedAiMeta = aiMeta !== undefined ? aiMeta : (existingIndicators?.aiMeta ?? null);
  const isBreakoutCandidate = candidate.strategyCode === 'breakout_momentum';
  const isSniperCepatCandidate =
    candidate.strategyCode === 'sniper_cepat' || candidate.strategyCode === 'ensemble_xau';
  const exitPolicyFields = existingIndicators
    ? existingIndicators.exitPolicy
      ? {
          exitPolicy: existingIndicators.exitPolicy,
          partialTp1Fraction: existingIndicators.partialTp1Fraction ?? SIGNAL_TP1_PARTIAL_FRACTION,
          partialTp1RealizedR: existingIndicators.partialTp1RealizedR ?? null,
          finalTarget: existingIndicators.finalTarget ?? 'TP2',
        }
      : {}
    : isBreakoutCandidate
    ? {
        exitPolicy: SIGNAL_EXIT_POLICY_BREAKOUT,
        partialTp1Fraction: 0,
        partialTp1RealizedR: null,
        finalTarget: 'TP',
      }
    : isSniperCepatCandidate
    ? {
        exitPolicy:
          candidate.strategyCode === 'ensemble_xau'
            ? SIGNAL_EXIT_POLICY_TP_LADDER_10_16_20
            : SIGNAL_EXIT_POLICY_TP_LADDER,
        partialTp1Fraction: 0.5,
        partialTp1RealizedR: null,
        finalTarget: 'TP3',
      }
    : {
        exitPolicy: SIGNAL_EXIT_POLICY,
        partialTp1Fraction: SIGNAL_TP1_PARTIAL_FRACTION,
        partialTp1RealizedR: null,
        finalTarget: 'TP2',
      };

  return {
    decimals,
    ...preservedBe,
    ...exitPolicyFields,
    tp1R: candidate.strategyCode === 'ensemble_xau' ? 1.0 : 1.0,
    tp2R: candidate.strategyCode === 'ensemble_xau' ? 1.6 : isSniperCepatCandidate ? 1.8 : isBreakoutCandidate ? 1.0 : 1.5,
    tp3R: candidate.strategyCode === 'ensemble_xau' ? 2.0 : isSniperCepatCandidate ? 2.5 : isBreakoutCandidate ? 1.0 : 2.0,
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
    aiMeta: resolvedAiMeta,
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
  aiMeta?: SignalAiMetadata | null;
}): Promise<{ action: 'created' | 'updated' | 'skipped'; signalId?: number }> {
  if (!isSignalPairAllowed(params.instrument) || !isSignalTimeframeAllowed(params.timeframe)) {
    return { action: 'skipped' };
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
          return { action: 'updated', signalId: existingActive.id };
        }
        // Opposite direction OR different timeframe while pair already has an active trade -> block strictly
        return { action: 'skipped' };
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
        return { action: 'skipped' };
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
          indicatorsJson: buildDetailedSignalIndicatorsJson(snap, candidate, dec, null, params.aiMeta ?? null),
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
        snapshotJson: {
          confluenceScore: params.confluenceScore,
          riskReward: candidate.riskReward,
          aiValidation: params.aiMeta?.aiValidation ?? 'UNAVAILABLE',
        },
      });

      return { action: 'created', signalId: created.id };
    });
  } catch (err) {
    const pgCode = (err as { code?: string; cause?: { code?: string } } | null)?.code
      ?? (err as { cause?: { code?: string } } | null)?.cause?.code;
    if (pgCode === '23505' || String(err).includes('trading_signals_active_instrument_uniq')) {
      return { action: 'skipped' };
    }
    throw err;
  }
}

const TIMEFRAME_PRIORITY_BONUS: Record<string, number> = {
  M15: 1,
  M5: 0,
};

export async function runAutomatedSignalScan(options?: {
  timeframe?: SupportedTimeframe;
  timeframes?: SupportedTimeframe[];
  symbols?: string[];
  now?: Date;
  // Explicit override for tests; production callers omit it and the
  // SIGNAL_FORMATION_PAUSED policy constant decides.
  formationPaused?: boolean;
  // Explicit override for tests; production uses SIGNAL_FORMATION_LOGIC.
  // The memory-DB test harness defaults to the legacy confluence path so
  // its long-standing AI-validation scenarios keep exercising that code.
  logic?: 'ensemble_xau' | 'sniper_cepat_xau' | 'breakout_momentum_xau' | 'mtf_pullback_xau' | 'legacy_confluence';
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
      : ['M15', 'M5'];

    const rejectedReasons: Array<{ symbol: string; timeframe: string; strategy: string; reasons: string[] }> = [];
    const allowedTimeframes: SupportedTimeframe[] = [];
    for (const tf of requestedTimeframes) {
      if (SIGNAL_GENERATION_DISABLED_TIMEFRAMES.has(tf.toUpperCase())) {
        rejectedReasons.push({
          symbol: options?.symbols?.[0] || 'ALL',
          timeframe: tf,
          strategy: 'timeframe_policy',
          reasons: [`Timeframe ${tf} dinonaktifkan sementara untuk pembentukan signal baru berdasarkan diagnosis 15 Des 2026.`],
        });
      } else if (isSignalTimeframeAllowed(tf)) {
        if (!allowedTimeframes.includes(tf)) allowedTimeframes.push(tf);
      } else {
        rejectedReasons.push({
          symbol: options?.symbols?.[0] || 'ALL',
          timeframe: tf,
          strategy: 'timeframe_policy',
          reasons: [`Timeframe ${tf} is prohibited for signal entries (allowed: M5, M15 only).`],
        });
      }
    }

    if (options?.symbols?.length) {
      for (const sym of options.symbols) {
        if (!isSignalPairAllowed(sym)) {
          rejectedReasons.push({
            symbol: sym,
            timeframe: allowedTimeframes[0] || 'M5',
            strategy: 'pair_policy',
            reasons: [`Pair ${sym} is disabled; only ${SIGNAL_ALLOWED_PAIRS.join(', ')} are active for signals.`],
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

    const strategies = (await db
      .select()
      .from(signalStrategies)
      .where(eq(signalStrategies.isEnabled, true))).filter(
      (s) => !SIGNAL_GENERATION_DISABLED_STRATEGIES.has(s.code)
    );

    const [pubModeSetting] = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'signal_publication_mode'));
    const publicationMode = pubModeSetting?.value || 'auto_approval';

    const now = options?.now ?? new Date();
    const formationLogic =
      options?.logic ??
      (process.env.TEST_USE_MEMORY_DB === 'true' ? 'legacy_confluence' : SIGNAL_FORMATION_LOGIC);
    if (formationLogic === 'ensemble_xau' || formationLogic === 'sniper_cepat_xau' || formationLogic === 'breakout_momentum_xau' || formationLogic === 'mtf_pullback_xau') {
      // M5 entry + M15 context only (22 Dec 2026); scanner evaluates
      // exactly these two timeframes, nothing else.
      allowedTimeframes.length = 0;
      allowedTimeframes.push('M5', 'M15');
    }
    const londonPause =
      formationLogic === 'legacy_confluence' &&
      (options?.now !== undefined || process.env.TEST_USE_MEMORY_DB !== 'true') &&
      isSignalGenerationLondonPause(now);
    // Formation pause (16 Dec 2026): scanning/evaluation and telemetry keep
    // running, but no new signal is published. In the memory-DB test harness
    // the pause only applies when explicitly requested, mirroring the London
    // pause handling above.
    const formationPaused =
      options?.formationPaused ??
      (SIGNAL_FORMATION_PAUSED && process.env.TEST_USE_MEMORY_DB !== 'true');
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
    let setupsEvaluated = 0;
    const pairErrors: Array<{ symbol: string; message: string }> = [];

    for (const inst of filteredInsts) {
      try {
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

        if (londonPause && !existingActive) {
          rejectedReasons.push({
            symbol: inst.symbol,
            timeframe: allowedTimeframes[0] || 'M5',
            strategy: 'session_policy',
            reasons: ['Pembentukan signal baru dijeda pada sesi London 14:00-20:00 WIB berdasarkan diagnosis 15 Des 2026; lifecycle signal aktif tetap berjalan.'],
          });
          continue;
        }

        const approvalStatus = publicationMode === 'manual' ? 'pending_approval' : 'approved';
        const signalStatus = approvalStatus === 'approved' ? 'active' : 'pending_entry';
        const expiresAt = new Date(
          now.getTime() +
            (formationLogic === 'ensemble_xau'
              ? ENSEMBLE_XAU.maxDurationMinutes * 60 * 1000
              : formationLogic === 'sniper_cepat_xau'
              ? SNIPER_CEPAT_XAU.maxDurationMinutes * 60 * 1000
              : formationLogic === 'breakout_momentum_xau'
              ? BREAKOUT_MOMENTUM_XAU.maxDurationMinutes * 60 * 1000
              : getSignalMaxDurationMs(inst.symbol))
        );

        // Load strictly M5+M15 context (only signal timeframes since 22 Dec 2026)
        const mtfSnapshotMap: Partial<
          Record<'M5' | 'M15', { snap: IndicatorSnapshot | null; isStale: boolean; lastCandleAt: string | null; closedBars: OhlcvBar[] }>
        > = {};

        for (const ctxTf of ['M5', 'M15'] as const) {
          const stored = await getStoredCandles(inst.symbol, ctxTf, 220);
          const closed = stored.bars.filter((b) => b.isClosed !== false);
          mtfSnapshotMap[ctxTf] = {
            snap: closed.length >= 30 ? computeIndicatorSnapshot(closed) : null,
            isStale: stored.validation.isStale,
            lastCandleAt: stored.validation.lastCandleAt,
            closedBars: closed,
          };
        }

        if (formationLogic === 'ensemble_xau' || formationLogic === 'sniper_cepat_xau' || formationLogic === 'breakout_momentum_xau' || formationLogic === 'mtf_pullback_xau') {
          const isEnsemble = formationLogic === 'ensemble_xau';
          const isSniperCepat = formationLogic === 'sniper_cepat_xau';
          const isBreakout = formationLogic === 'breakout_momentum_xau';
          const strategyCode = isEnsemble ? 'ensemble_xau' : isSniperCepat ? 'sniper_cepat' : isBreakout ? 'breakout_momentum' : 'mtf_pullback';
          setupsEvaluated++;
          const m5Ctx = mtfSnapshotMap.M5;
          const m15Ctx = mtfSnapshotMap.M15;
          if (!m5Ctx?.snap || m5Ctx.isStale) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: 'M5',
              strategy: strategyCode,
              reasons: [`Data candle M5 stale atau belum ter-update untuk logic ${strategyCode}.`],
            });
            continue;
          }
          const evaluation = isEnsemble
            ? evaluateEnsembleXau({
                m5Bars: m5Ctx.closedBars,
                m15Bars: m15Ctx?.closedBars ?? [],
                now,
                decimals: inst.decimals,
              })
            : isSniperCepat
            ? evaluateSniperCepatXau({
                m5Bars: m5Ctx.closedBars,
                now,
                decimals: inst.decimals,
              })
            : isBreakout
            ? evaluateBreakoutMomentumXau({
                m5Bars: m5Ctx.closedBars,
                m15Bars: m15Ctx?.closedBars ?? [],
                now,
                decimals: inst.decimals,
              })
            : evaluateMtfPullbackXau({
                m5Bars: m5Ctx.closedBars,
                m15Bars: m15Ctx?.closedBars ?? [],
                now,
                decimals: inst.decimals,
              });
          if (!evaluation.candidate) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: 'M5',
              strategy: strategyCode,
              reasons: evaluation.reasons,
            });
            continue;
          }
          if (formationPaused && !existingActive) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: 'M5',
              strategy: 'formation_pause',
              reasons: [
                `Pembentukan signal dijeda (SIGNAL_FORMATION_PAUSED); setup ${strategyCode} lolos tetapi tidak diterbitkan.`,
              ],
            });
            continue;
          }
          // No AI validation gate: the research logic has none, and adding
          // one would change its frequency/character from the backtest.
          const candleDate = new Date(m5Ctx.closedBars[m5Ctx.closedBars.length - 1].time * 1000);
          const txRes = await upsertOrInsertSignalTx({
            instrument: inst.symbol,
            timeframe: 'M5',
            decimals: inst.decimals,
            candidate: evaluation.candidate,
            confluenceScore: 0,
            snap: m5Ctx.snap,
            candleTime: candleDate,
            expiresAt,
            publicationMode,
            approvalStatus,
            signalStatus,
            strategyName: isEnsemble ? 'Signal XAU Adaptif Sesi 24 Jam' : isSniperCepat ? 'Sniper Cepat XAU' : isBreakout ? 'Breakout Momentum XAU' : 'MTF Pullback XAU',
            now,
            aiMeta: null,
          });
          if (txRes.action === 'created') signalsGenerated++;
          else if (txRes.action === 'updated') signalsUpdated++;
          else {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: 'M5',
              strategy: 'single_active_pair_guard',
              reasons: [
                `Signal aktif ${existingActive?.direction ?? ''} sudah terbuka untuk ${inst.symbol}; setup ${strategyCode} baru dilewati (satu posisi aktif).`,
              ],
            });
          }
          continue;
        }

        const bestByPair: Array<{
          timeframe: SupportedTimeframe;
          candidate: StrategyCandidate;
          confluenceScore: number;
          rankScore: number;
          strategyName: string;
          snap: IndicatorSnapshot;
          candleDate: Date;
          isStale: boolean;
          htfTrend: 'bullish' | 'bearish' | 'ranging' | null;
        }> = [];

        for (const tf of candidateTimeframes) {
          const tfKey = tf as 'M5' | 'M15';
          const cachedEntry = mtfSnapshotMap[tfKey];
          const closedBars = cachedEntry?.closedBars ?? [];
          if (closedBars.length < 35) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: tf,
              strategy: 'market_data',
              reasons: [`Data candle tertutup ${tf} kurang dari 35 bar (${closedBars.length} bar).`],
            });
            continue;
          }

          const snap = cachedEntry?.snap ?? computeIndicatorSnapshot(closedBars);
          if (!snap) continue;
          const barHealthIsStale = cachedEntry?.isStale ?? false;

          const mtfEval = evaluateMtfHierarchyAlignment({
            entryTimeframe: tf,
            mtfMap: mtfSnapshotMap,
          });
          const htfTrend = mtfEval.htfTrend;

          const candleDate = new Date(closedBars[closedBars.length - 1].time * 1000);
          const scoredCandidates: Array<{
            candidate: StrategyCandidate;
            confluenceScore: number;
            strategyName: string;
          }> = [];

          for (const strat of strategies) {
            setupsEvaluated++;
            if (mtfEval.hasConflict) {
              rejectedReasons.push({
                symbol: inst.symbol,
                timeframe: tf,
                strategy: strat.code,
                reasons: [mtfEval.conflictReason || 'Multi-timeframe M5–M15 conflict (WAIT / NO TRADE)'],
              });
              continue;
            }

            const candidate = evaluateStrategyModule(
              strat.code,
              closedBars,
              snap,
              htfTrend,
              inst.decimals,
              { ...((strat.configJson || {}) as Record<string, unknown>), symbol: inst.symbol, timeframe: tf }
            );
            if (candidate.decision === 'NO_TRADE') continue;

            const isSameDirUpdate =
              existingActive !== null &&
              existingActive.timeframe === tf &&
              existingActive.direction === candidate.decision;

            const resolvedSpec = resolveSymbolMarketSpec(inst.symbol, inst);
            const spreadUnitStep = resolvedSpec.pipSize;
            const validation = validateSignalCandidate({
              instrument: inst.symbol,
              candidate,
              snap,
              bars: closedBars,
              timeframe: tf,
              htfTrend,
              sessionRule: inst.sessionRule,
              spreadTypicalPips: Number(inst.spreadTypicalPips),
              pipSize: spreadUnitStep,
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
          setupsEvaluated++;
          if (barHealthIsStale) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: tf,
              strategy: 'multi_indicator',
              reasons: ['Data candle OHLCV stale atau belum ter-update untuk timeframe ini.'],
            });
          } else if (!isMarketSessionOpen(inst.sessionRule, now)) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: tf,
              strategy: 'session_filter',
              reasons: [`Sesi market ${inst.sessionRule} sedang tutup saat ini.`],
            });
          } else if (matchingEvent) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: tf,
              strategy: 'news_blackout',
              reasons: [`Jeda berita high-impact aktif: ${matchingEvent.title}`],
            });
          } else {
            const multi = analyzeMultiIndicatorSetup({
              symbol: inst.symbol,
              timeframe: tf,
              bars: closedBars,
              snap,
              htfTrend,
              mtfConflict: mtfEval.hasConflict,
              mtfConflictReason: mtfEval.conflictReason,
              decimals: inst.decimals,
              minRiskReward: 1.5,
              isStale: barHealthIsStale,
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
                scoreBreakdown: multi.scoreBreakdown ?? {
                  trendScore: Math.round(multi.confidenceScore * 0.32),
                  momentumScore: Math.round(multi.confidenceScore * 0.24),
                  structureScore: Math.round(multi.confidenceScore * 0.22),
                  volatilityScore: Math.round(multi.confidenceScore * 0.12),
                  candlestickScore: Math.round(multi.confidenceScore * 0.1),
                },
                invalidationConditions: multi.invalidationConditions,
              };

              const isSameDirUpdate =
                existingActive !== null &&
                existingActive.timeframe === tf &&
                existingActive.direction === consensusCandidate.decision;

              const resolvedMultiSpec = resolveSymbolMarketSpec(inst.symbol, inst);
              const multiSpreadUnitStep = resolvedMultiSpec.pipSize;
              const multiValidation = validateSignalCandidate({
                instrument: inst.symbol,
                candidate: consensusCandidate,
                snap,
                bars: closedBars,
                timeframe: tf,
                htfTrend,
                sessionRule: inst.sessionRule,
                spreadTypicalPips: Number(inst.spreadTypicalPips),
                pipSize: multiSpreadUnitStep,
                minRiskReward: 1.5,
                minConfluenceScore: tf === 'M5' ? 75 : 70,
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
            } else if (multi.waitReasons.length > 0) {
              rejectedReasons.push({
                symbol: inst.symbol,
                timeframe: tf,
                strategy: 'multi_indicator',
                reasons: multi.waitReasons,
              });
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
              isStale: barHealthIsStale,
              htfTrend,
            });
          }
        }

        if (bestByPair.length > 0) {
          bestByPair.sort((a, b) => b.rankScore - a.rankScore);
          const chosen = bestByPair[0];
          const isSameDirUpdate =
            existingActive !== null &&
            existingActive.timeframe.toUpperCase() === chosen.timeframe.toUpperCase() &&
            existingActive.direction === chosen.candidate.decision;

          if (formationPaused && !isSameDirUpdate) {
            rejectedReasons.push({
              symbol: inst.symbol,
              timeframe: chosen.timeframe,
              strategy: 'formation_pause',
              reasons: [
                'Pembentukan signal baru dijeda sementara: analisis entry dalam riset/backtest. Setup lolos validasi tetapi tidak diterbitkan; lifecycle signal aktif tetap berjalan.',
              ],
            });
            continue;
          }

          let aiMetaToPersist: SignalAiMetadata | null = null;
          let aiRecordId: number | null = null;

          if (!isSameDirUpdate) {
            const upcomingEvents = highImpactEvents
              .filter((ev) => inst.symbol.toUpperCase().includes(ev.currency.toUpperCase()) || ev.currency === 'USD')
              .map((ev) => ({
                title: ev.title,
                currency: ev.currency,
                impact: ev.impact,
                eventTime: ev.eventTime.toISOString(),
              }));

            const mtfValidationPayload: Partial<
              Record<'M5' | 'M15', { snap: IndicatorSnapshot | null; isStale: boolean; lastCandleAt: string | null }>
            > = {
              M5: mtfSnapshotMap.M5 ? { snap: mtfSnapshotMap.M5.snap, isStale: mtfSnapshotMap.M5.isStale, lastCandleAt: mtfSnapshotMap.M5.lastCandleAt } : undefined,
              M15: mtfSnapshotMap.M15 ? { snap: mtfSnapshotMap.M15.snap, isStale: mtfSnapshotMap.M15.isStale, lastCandleAt: mtfSnapshotMap.M15.lastCandleAt } : undefined,
            };

            const aiValidationRes = await validateTradingSignalWithAi({
              instrument: inst.symbol,
              timeframe: chosen.timeframe,
              direction: chosen.candidate.decision as 'BUY' | 'SELL',
              strategyCode: chosen.candidate.strategyCode,
              decimals: inst.decimals,
              candleTime: chosen.candleDate,
              entryMin: chosen.candidate.entryMin,
              entryMax: chosen.candidate.entryMax,
              stopLoss: chosen.candidate.stopLoss,
              tp1: chosen.candidate.tp1,
              tp2: chosen.candidate.tp2,
              tp3: chosen.candidate.tp3,
              riskReward: chosen.candidate.riskReward,
              confluenceScore: chosen.confluenceScore,
              scoreBreakdown: chosen.candidate.scoreBreakdown,
              technicalReasons: chosen.candidate.rawReasons,
              invalidationConditions: chosen.candidate.invalidationConditions,
              snap: chosen.snap,
              isStale: chosen.isStale,
              multiTimeframeSnapshots: mtfValidationPayload,
              upcomingEvents,
            });

            aiMetaToPersist = aiValidationRes.meta;
            aiRecordId = aiValidationRes.recordId;

            if (aiMetaToPersist.aiValidation !== 'APPROVED') {
              rejectedReasons.push({
                symbol: inst.symbol,
                timeframe: chosen.timeframe,
                strategy: chosen.candidate.strategyCode,
                reasons: [
                  `AI ${aiMetaToPersist.aiValidation}: ${aiMetaToPersist.rejectionReason || aiMetaToPersist.aiSummary}`,
                ],
              });
              continue;
            }
          }

          const txRes = await upsertOrInsertSignalTx({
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
            aiMeta: aiMetaToPersist,
          });
          if (txRes.action === 'created') {
            signalsGenerated++;
            if (txRes.signalId && aiRecordId) {
              await linkAiValidationRecordToSignal(aiRecordId, txRes.signalId);
            }
          } else if (txRes.action === 'updated') {
            signalsUpdated++;
          }
        }
      } catch (pairErr) {
        const msg = pairErr instanceof Error ? pairErr.message : 'Instrument scan failed';
        pairErrors.push({ symbol: inst.symbol, message: msg });
        rejectedReasons.push({
          symbol: inst.symbol,
          timeframe: allowedTimeframes[0] || 'M5',
          strategy: 'scanner_error',
          reasons: [`Scan ${inst.symbol} error (pair lain tetap diproses): ${msg}`],
        });
      }
    }

    const latestPriceTs = filteredInsts
      .map((i) => (i.lastFetchedAt ? new Date(i.lastFetchedAt).getTime() : 0))
      .reduce((max, ts) => Math.max(max, ts), 0);

    const tfOrderList = ['M5', 'M15'].filter((tf) =>
      allowedTimeframes.includes(tf as SupportedTimeframe)
    );
    const telemetrySnapshot: Omit<SignalScannerTelemetry, 'aiRateLimit'> = {
      lastScanAt: new Date().toISOString(),
      lastPriceUpdateAt: latestPriceTs > 0 ? new Date(latestPriceTs).toISOString() : null,
      pairsChecked: filteredInsts.map((i) => i.symbol),
      timeframesChecked: tfOrderList.length > 0 ? tfOrderList : ['M5', 'M15'],
      setupsEvaluated,
      signalsGenerated,
      signalsUpdated,
      formationPaused,
      waitFilteredReasons: rejectedReasons.slice(0, 12),
      pairErrors,
    };
    lastScannerTelemetry = telemetrySnapshot;
    await db
      .insert(appSettings)
      .values({
        key: SCANNER_TELEMETRY_SETTING_KEY,
        value: JSON.stringify(telemetrySnapshot),
      })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: JSON.stringify(telemetrySnapshot), updatedAt: new Date() },
      })
      .catch(() => null);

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
  // Historical replay inserts unvalidated backtest-style signals into the
  // live signal history and pollutes the displayed Win Rate. It must only
  // run when explicitly opted in (e.g. seeding a demo database).
  if (process.env.ENABLE_SIGNAL_REPLAY !== 'true') {
    return 0;
  }
  if (SIGNAL_FORMATION_PAUSED || SIGNAL_FORMATION_LOGIC === 'ensemble_xau' || SIGNAL_FORMATION_LOGIC === 'sniper_cepat_xau' || SIGNAL_FORMATION_LOGIC === 'breakout_momentum_xau') {
    return 0;
  }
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
  const replayTfs: SupportedTimeframe[] = ['M15', 'M5'];

  for (const inst of allowedInstruments) {
    const maxDurationMs = getSignalMaxDurationMs(inst.symbol);
    const h1Stored = await getStoredCandles(inst.symbol, 'M15', 220);
    const h1Valid = validateOhlcvBars(h1Stored.bars, 'M15').validBars.filter((b) => b.isClosed !== false);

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

        const curTime = valid[i].time;
        let htfTrend: 'bullish' | 'bearish' | 'ranging' | null = getSnapshotDirectionalBias(snap);
        if (tf !== 'M15' && h1Valid.length >= 35) {
          const h1Slice = h1Valid.filter((b) => b.time <= curTime).slice(-220);
          if (h1Slice.length >= 35) {
            const h1Snap = computeIndicatorSnapshot(h1Slice);
            if (h1Snap) htfTrend = getSnapshotDirectionalBias(h1Snap);
          }
        }

        const setup = analyzeMultiIndicatorSetup({
          symbol: inst.symbol,
          timeframe: tf,
          bars: windowBars,
          snap,
          htfTrend,
          decimals: inst.decimals,
          minRiskReward: 1.5,
          isStale: false,
          now: new Date(curTime * 1000),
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

          const hitInitialSl = setup.decision === 'BUY' ? bar.low <= setup.stopLoss : bar.high >= setup.stopLoss;
          const hitEntryBe = setup.decision === 'BUY' ? bar.low <= entryMid : bar.high >= entryMid;
          const hitTp1 = setup.decision === 'BUY' ? bar.high >= setup.tp1 : bar.low <= setup.tp1;
          const hitTp2 = setup.decision === 'BUY' ? bar.high >= setup.tp2 : bar.low <= setup.tp2;
          const hitTp3 = setup.decision === 'BUY' ? bar.high >= setup.tp3 : bar.low <= setup.tp3;
          if (!beActive && hitTp1) {
            beActive = true;
          }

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
              realizedR = Number((0.5 * (Math.abs(setup.tp1 - entryMid) / risk) + 0.5 * (Math.abs(setup.tp2 - entryMid) / risk)).toFixed(2));
              finalStatus = 'tp2_reached';
              evalNote = `TP1 partial 50% + TP2 final (+${realizedR}R)`;
            } else if (finalStatus === 'tp1_reached') {
              realizedR = Number((0.5 * (Math.abs(setup.tp1 - entryMid) / risk)).toFixed(2));
              finalStatus = 'closed';
              evalNote = `TP1 partial 50% realized; remainder break-even (+${realizedR}R)`;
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

          if (hitTp2 || hitTp3) {
            finalStatus = 'tp2_reached';
            realizedR = Number((0.5 * (Math.abs(setup.tp1 - entryMid) / risk) + 0.5 * (Math.abs(setup.tp2 - entryMid) / risk)).toFixed(2));
            evalNote = `TP1 partial 50% + TP2 final (+${realizedR}R)`;
            closedAt = barDate;
            openLockUntilIdx = k;
            break;
          } else if (hitTp1 && (finalStatus === 'active' || finalStatus === 'be_active')) {
            finalStatus = 'tp1_reached';
            realizedR = Number((0.5 * (Math.abs(setup.tp1 - entryMid) / risk)).toFixed(2));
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
              exitPolicy: SIGNAL_EXIT_POLICY,
              partialTp1Fraction: SIGNAL_TP1_PARTIAL_FRACTION,
              partialTp1RealizedR: mfeR >= 1 ? 0.5 : null,
              finalTarget: 'TP2',
              tp1Hit: mfeR >= 1,
              tp2Hit: finalStatus === 'tp2_reached',
              tp3Hit: false,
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
