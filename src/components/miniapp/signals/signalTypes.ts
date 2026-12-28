import { Lang } from '../../../lib/i18n.ts';
import {
  formatSignalDateTimeWib,
  formatSignalDuration,
  formatSignalTimeWib,
  isCanonicalSignalTimeframe,
  SIGNAL_TIMEFRAME_ORDER,
  sortSignalTimeframes,
} from '../../../lib/signalMetrics.ts';
import {
  AiSignalValidationEvaluationDto,
  IndicatorOverlaySeriesDto,
  MarketFeedHealth,
  ScannerTelemetryDto,
  TradingSignalItem,
} from '../types.ts';

export {
  SIGNAL_TIMEFRAME_ORDER,
  isCanonicalSignalTimeframe,
  sortSignalTimeframes,
  formatSignalDateTimeWib,
  formatSignalTimeWib,
  formatSignalDuration,
};

export type SignalFilterTab = 'all' | 'active' | 'history' | 'win' | 'loss' | 'be';

export interface UnitPnlSummary {
  unit: 'points' | 'pips';
  label: string;
  value: number | null;
  available?: boolean;
  pairs: string[];
}

export interface PairPerformanceRow {
  pair: string;
  total: number;
  closed: number;
  active: number;
  wins: number;
  losses: number;
  breakEvens?: number;
  weeklyWins?: number;
  weeklyLosses?: number;
  weeklyBreakEvens?: number;
  weeklyRealizedPips?: number | null;
  dailyRealizedPips?: number | null;
  totalRealizedPips?: number | null;
  dailyWins?: number;
  dailyLosses?: number;
  dailyBreakEvens?: number;
  netR: number;
  avgR: number;
  netRealizedPips?: number | null;
  pipUnit?: 'points' | 'pips';
  profitFactor: number;
}

export interface TimeframePerformanceRow {
  timeframe: string;
  total: number;
  closed: number;
  active: number;
  wins: number;
  losses: number;
  breakEvens?: number;
  netR: number;
  avgR: number;
  netPips?: number;
  expectancyPips?: number;
  profitFactor: number;
}

export interface PerformanceStatsPayload {
  weeklyWinsCount?: number;
  weeklyLossesCount?: number;
  weeklyBreakEvenCount?: number;
  dailyWinsCount?: number;
  dailyLossesCount?: number;
  dailyBreakEvenCount?: number;
  dailyRealizedPips?: number;
  totalRealizedPips?: number;
  dayStartIso?: string;
  dayEndIso?: string;
  weeklyByUnit?: UnitPnlSummary[];
  totalByUnit?: UnitPnlSummary[];
  weekStartIso?: string;
  weekEndIso?: string;
  expectancyPips?: number;
  maxDrawdownPips?: number;
  scannerTelemetry?: ScannerTelemetryDto;
  marketHealth?: MarketFeedHealth;
  summary: {
    totalSignals: number;
    closedCount: number;
    activeCount: number;
    wins: number;
    losses: number;
    breakEvenCount?: number;
    weeklyWins?: number;
    weeklyLosses?: number;
    weeklyBreakEvenCount?: number;
    weeklyTotalClosed?: number;
    dailyWins?: number;
    dailyLosses?: number;
    dailyBreakEvenCount?: number;
    dailyTotalClosed?: number;
    dailyRealizedPips?: number;
    totalRealizedPips?: number;
    dayStartIso?: string;
    dayEndIso?: string;
    weeklyByUnit?: UnitPnlSummary[];
    totalByUnit?: UnitPnlSummary[];
    weekStartIso?: string;
    weekEndIso?: string;
    expiredCount?: number;
    uncertainCount: number;
    tp1Hits?: number;
    tp2Hits?: number;
    tp3Hits?: number;
    tp1HitRatePct: number;
    tp2HitRatePct: number;
    tp3HitRatePct: number;
    avgRealizedR: number;
    avgRiskReward?: number;
    expectancyR: number;
    expectancyPips?: number;
    profitFactor: number;
    netHypotheticalR?: number;
    maxDrawdownR: number;
    maxDrawdownPips?: number;
  };
  byPair?: PairPerformanceRow[];
  byTimeframe?: TimeframePerformanceRow[];
  signals: TradingSignalItem[];
  aiEvaluation?: AiSignalValidationEvaluationDto;
  methodologyNote?: string;
}

export interface WaitSetupItem {
  symbol: string;
  timeframe: string;
  decimals?: number;
  decision: string;
  confidenceScore: number;
  price: string | null;
  trend: string;
  reasons: string[];
  waitReasons: string[];
  invalidationConditions?: string;
  idealEntryZone?: string;
  scannedAt: string;
}

export interface SignalDetailState {
  signal: TradingSignalItem;
  decimals: number;
  loading: boolean;
  candles: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
  }>;
  overlays: IndicatorOverlaySeriesDto | null;
  source: string;
  reason?: string;
  history: Array<{ id: number; newStatus: string; changeNote: string; createdAt: string }>;
}

const STRATEGY_LABELS: Record<string, { id: string; en: string }> = {
  trend_following: { id: 'Trend Following', en: 'Trend Following' },
  trend_pullback: { id: 'EMA Pullback', en: 'EMA Pullback' },
  breakout: { id: 'Structure Breakout', en: 'Structure Breakout' },
  liquidity_sweep: { id: 'Liquidity Sweep', en: 'Liquidity Sweep' },
  mean_reversion: { id: 'Mean Reversion', en: 'Mean Reversion' },
  multi_indicator: { id: 'Multi-Indicator Quant', en: 'Multi-Indicator Quant' },
  mtf_pullback: { id: 'MTF Pullback XAU', en: 'MTF Pullback XAU' },
  breakout_momentum: { id: 'Breakout Momentum XAU (live-test)', en: 'Breakout Momentum XAU (live test)' },
  sniper_cepat: { id: 'Sniper Cepat XAU (live-test)', en: 'Fast Sniper XAU (live test)' },
  ensemble_xau: { id: 'Ensemble XAU >10/hari (live-test)', en: 'Ensemble XAU >10/day (live test)' },
  manual: { id: 'Analyst Desk', en: 'Analyst Desk' },
};

export function formatStrategyName(code?: string | null, lang: Lang = 'id'): string {
  if (!code) return lang === 'id' ? 'Desk Analis' : 'Analyst Desk';
  const found = STRATEGY_LABELS[code];
  if (found) return found[lang];
  return code
    .split('_')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

export function isSignalOpenState(sig: Pick<TradingSignalItem, 'status' | 'closedAt'>): boolean {
  if (sig.closedAt) return false;
  return ['pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached'].includes(sig.status);
}

export function formatRelativeTime(iso: string, lang: Lang = 'id'): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  const diffMin = Math.max(0, Math.round((Date.now() - dt.getTime()) / 60000));
  if (diffMin < 1) return lang === 'id' ? 'Baru saja' : 'Just now';
  if (diffMin < 60) return `${diffMin}m`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs}${lang === 'id' ? 'j' : 'h'}`;
  return dt.toLocaleDateString(lang === 'id' ? 'id-ID' : 'en-US', {
    day: '2-digit',
    month: 'short',
  });
}

export function formatDurationWindow(
  durationMinutes?: number | null,
  maxDurationMinutes?: number | null,
  lang: Lang = 'id'
): string {
  const mins = Math.max(0, Math.round(durationMinutes ?? 0));
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  const elapsedStr = hrs > 0 ? `${hrs}${lang === 'id' ? 'j' : 'h'} ${rem}m` : `${rem}m`;
  if (!maxDurationMinutes) return elapsedStr;
  const maxHrs = Math.round(maxDurationMinutes / 60);
  return `${elapsedStr} / ${maxHrs}${lang === 'id' ? 'j' : 'h'}`;
}
