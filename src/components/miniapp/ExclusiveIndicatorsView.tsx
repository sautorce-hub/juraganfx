import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Gem,
  Layers,
  Minus,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { LineSeriesOverlay, PriceLineOverlay, TradingChart } from '../TradingChart.tsx';
import { LockedFeatureView } from './MembershipGateUi.tsx';
import {
  FeatureGateStatusDto,
  IndicatorOverlaySeriesDto,
  MarketFeedHealth,
  MiniAppView,
} from './types.ts';

interface QuantMatrixRow {
  symbol: string;
  timeframe: string;
  price?: string | null;
  direction: string;
  signalDecision?: string;
  confluenceScore: number;
  rsi14: number | null;
  adx: number | null;
  adx14?: { adx: number; plusDi: number; minusDi: number; trendStrength: string } | null;
  atr: number | null;
  atrPct?: number | null;
  ema20?: number | null;
  ema50?: number | null;
  ema200?: number | null;
  macd?: { line: number; signal: number; histogram: number; crossover: string } | null;
  bollinger?: { upper: number; middle: number; lower: number; bandwidthPct: number; percentB: number } | null;
  stochastic?: { k: number; d: number; zone: string } | null;
  supportLevels?: number[];
  resistanceLevels?: number[];
  volumeAnalysis?: {
    available: boolean;
    currentVolume: number | null;
    avgVolume20: number | null;
    volumeRatio: number | null;
    volumeTrend: string;
  } | null;
  strengthAnalysis?: {
    bullishPct: number;
    bearishPct: number;
    dominant: string;
    trendLabel: string;
    emaAlignment: string;
    summary: string;
  } | null;
  trend?: string;
  isStale?: boolean;
  lastCandleAt?: string | null;
  setupType: string | null;
  scannedAt: string;
}

interface IndicatorChartPayload {
  available: boolean;
  symbol: string;
  timeframe: string;
  decimals: number;
  source: string;
  isStale: boolean;
  ageMinutes?: number | null;
  reason?: string | null;
  lastCandleAt?: string | null;
  candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>;
  overlays: IndicatorOverlaySeriesDto | null;
  snapshot: {
    lastClose: number;
    prevClose: number;
    lastCandleTime: number;
    ema20: number | null;
    ema50: number | null;
    ema200: number | null;
    rsi14: number | null;
    macd: { line: number; signal: number; histogram: number; prevHistogram: number; crossover: string } | null;
    atr14: number | null;
    atrPct: number | null;
    bollinger: { upper: number; middle: number; lower: number; bandwidthPct: number; percentB: number } | null;
    adx14: { adx: number; plusDi: number; minusDi: number; trendStrength: string } | null;
    stochastic: { k: number; d: number; zone: string } | null;
    supportLevels: number[];
    resistanceLevels: number[];
    marketStructure: { trend: string; structureLabel: string };
    volumeAnalysis: {
      available: boolean;
      currentVolume: number | null;
      avgVolume20: number | null;
      volumeRatio: number | null;
      volumeTrend: string;
    };
    strengthAnalysis: {
      bullishPct: number;
      bearishPct: number;
      dominant: 'bullish' | 'bearish' | 'neutral';
      trendLabel: string;
      emaAlignment: string;
      summary: string;
    };
  } | null;
  analysis: {
    symbol: string;
    timeframe: string;
    decision: 'BUY' | 'SELL' | 'WAIT';
    confidenceScore: number;
    entryMin: number | null;
    entryMax: number | null;
    stopLoss: number | null;
    tp1: number | null;
    tp2: number | null;
    tp3: number | null;
    riskReward: number | null;
    trendDirection: string;
    marketStructure: string;
    bullishPct: number;
    bearishPct: number;
    reasons: string[];
    waitReasons: string[];
    invalidationConditions: string;
  } | null;
  marketHealth?: MarketFeedHealth;
}

function fmtPrice(val: number | null | undefined, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toFixed(decimals);
}

function fmtNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toFixed(digits);
}

export function ExclusiveIndicatorsView({
  lang,
  gate,
  onNavigate,
  onOpenUpgradeModal,
}: {
  lang: Lang;
  gate?: FeatureGateStatusDto;
  onNavigate: (view: MiniAppView) => void;
  onOpenUpgradeModal: (gate: FeatureGateStatusDto) => void;
}) {
  const [matrixData, setMatrixData] = useState<{
    tier: string;
    instrumentsCount: number;
    availableSymbols: string[];
    marketHealth?: MarketFeedHealth;
    quantMatrix: QuantMatrixRow[];
  } | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('XAU/USD');
  const [selectedTf, setSelectedTf] = useState<'M15' | 'H1' | 'H4' | 'D1'>('H4');
  const [chartData, setChartData] = useState<IndicatorChartPayload | null>(null);

  const [showEma20, setShowEma20] = useState(true);
  const [showEma50, setShowEma50] = useState(true);
  const [showEma200, setShowEma200] = useState(true);
  const [showBb, setShowBb] = useState(true);
  const [showLevels, setShowLevels] = useState(true);

  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [loadingMatrix, setLoadingMatrix] = useState(true);
  const [loadingChart, setLoadingChart] = useState(true);

  const loadMatrix = async () => {
    try {
      const res = await apiRequest<NonNullable<typeof matrixData>>('/api/exclusive-indicators');
      setMatrixData(res);
      if (res.availableSymbols?.length && !res.availableSymbols.includes(selectedSymbol)) {
        setSelectedSymbol(res.availableSymbols[0]);
      }
      setErrorCode(null);
    } catch (err) {
      const apiErr = err as ApiError;
      setErrorCode(apiErr.code || 'MEMBERSHIP_TIER_REQUIRED');
    } finally {
      setLoadingMatrix(false);
    }
  };

  const loadChart = async (sym: string, tf: string) => {
    setLoadingChart(true);
    try {
      const res = await apiRequest<IndicatorChartPayload>(
        `/api/exclusive-indicators/chart?symbol=${encodeURIComponent(sym)}&timeframe=${encodeURIComponent(tf)}`
      );
      setChartData(res);
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'MEMBERSHIP_TIER_REQUIRED' || apiErr.code === 'IB_VERIFICATION_REQUIRED') {
        setErrorCode(apiErr.code);
      } else {
        setChartData(null);
      }
    } finally {
      setLoadingChart(false);
    }
  };

  useEffect(() => {
    loadMatrix();
  }, []);

  useEffect(() => {
    if (!errorCode) {
      loadChart(selectedSymbol, selectedTf);
    }
  }, [selectedSymbol, selectedTf, errorCode]);

  const lineOverlays = useMemo<LineSeriesOverlay[]>(() => {
    if (!chartData?.overlays) return [];
    const out: LineSeriesOverlay[] = [];
    if (showEma20 && chartData.overlays.ema20.length > 0) {
      out.push({ id: 'ema20', label: 'EMA 20', color: '#38BDF8', lineWidth: 2, data: chartData.overlays.ema20 });
    }
    if (showEma50 && chartData.overlays.ema50.length > 0) {
      out.push({ id: 'ema50', label: 'EMA 50', color: '#F59E0B', lineWidth: 2, data: chartData.overlays.ema50 });
    }
    if (showEma200 && chartData.overlays.ema200.length > 0) {
      out.push({ id: 'ema200', label: 'EMA 200', color: '#A855F7', lineWidth: 2, data: chartData.overlays.ema200 });
    }
    if (showBb && chartData.overlays.bbUpper.length > 0) {
      out.push({
        id: 'bbUpper',
        label: 'BB Upper',
        color: 'rgba(148, 163, 184, 0.55)',
        lineWidth: 1,
        dashed: true,
        data: chartData.overlays.bbUpper,
      });
      out.push({
        id: 'bbLower',
        label: 'BB Lower',
        color: 'rgba(148, 163, 184, 0.55)',
        lineWidth: 1,
        dashed: true,
        data: chartData.overlays.bbLower,
      });
    }
    return out;
  }, [chartData, showEma20, showEma50, showEma200, showBb]);

  const priceLines = useMemo<PriceLineOverlay[]>(() => {
    if (!showLevels || !chartData) return [];
    const lines: PriceLineOverlay[] = [];
    const a = chartData.analysis;
    if (a && a.decision !== 'WAIT' && a.entryMin && a.stopLoss && a.tp1) {
      const entryMid = a.entryMax ? (a.entryMin + a.entryMax) / 2 : a.entryMin;
      lines.push({ price: entryMid, color: '#D4AF37', title: `ENTRY (${a.decision})` });
      lines.push({ price: a.stopLoss, color: '#EF4444', title: 'SL' });
      lines.push({ price: a.tp1, color: '#10B981', title: 'TP1' });
      if (a.tp2) lines.push({ price: a.tp2, color: '#34D399', title: 'TP2', dashed: true });
      if (a.tp3) lines.push({ price: a.tp3, color: '#6EE7B7', title: 'TP3', dashed: true });
    } else if (chartData.snapshot) {
      const sup = chartData.snapshot.supportLevels.slice(-1)[0];
      const res = chartData.snapshot.resistanceLevels.slice(-1)[0];
      if (sup) lines.push({ price: sup, color: '#10B981', title: 'Support', dashed: true });
      if (res) lines.push({ price: res, color: '#EF4444', title: 'Resistance', dashed: true });
    }
    return lines;
  }, [chartData, showLevels]);

  if (loadingMatrix) {
    return (
      <div className="space-y-4">
        <div className="h-32 rounded-2xl jfx-skeleton" />
        <div className="h-72 rounded-2xl jfx-skeleton" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl jfx-skeleton" />
          ))}
        </div>
      </div>
    );
  }

  if (errorCode || !matrixData) {
    return (
      <LockedFeatureView
        gate={gate}
        lang={lang}
        onNavigate={onNavigate}
        onOpenUpgradeModal={onOpenUpgradeModal}
      />
    );
  }

  const symbols =
    matrixData.availableSymbols?.length > 0
      ? matrixData.availableSymbols
      : ['XAU/USD', 'BTC/USD', 'ETH/USD'];
  const health = chartData?.marketHealth || matrixData.marketHealth;
  const snap = chartData?.snapshot;
  const analysis = chartData?.analysis;
  const dec = chartData?.decimals ?? (selectedSymbol.includes('JPY') ? 3 : 2);

  return (
    <div className="space-y-4">
      {/* Workstation Header & Connection Telemetry */}
      <div className="rounded-2xl bg-[#0B111C] border border-sky-500/25 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gem className="w-4 h-4 text-sky-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-sky-300">
              DIAMOND QUANT ENGINE · {matrixData.tier.toUpperCase()}
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-mono-num tabular-nums">
            <span
              className={`inline-flex items-center gap-1.5 font-semibold ${
                health?.connectionStatus === 'connected'
                  ? 'text-[#10B981]'
                  : health?.connectionStatus === 'degraded'
                  ? 'text-[#F59E0B]'
                  : 'text-[#EF4444]'
              }`}
            >
              {health?.connectionStatus === 'unavailable' ? (
                <WifiOff className="w-3.5 h-3.5" />
              ) : (
                <Wifi className="w-3.5 h-3.5" />
              )}
              <span>
                {health?.connectionStatus === 'connected'
                  ? 'Feed Connected'
                  : health?.connectionStatus === 'degraded'
                  ? 'Feed Delayed'
                  : 'Feed Offline'}
              </span>
            </span>
            {health?.lastUpdatedAt && (
              <span className="text-[#94A3B8] inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                {new Date(health.lastUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
            <button
              onClick={() => {
                loadMatrix();
                loadChart(selectedSymbol, selectedTf);
              }}
              className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-[#162032] border border-slate-700 text-[#F8FAFC] hover:border-sky-400/50 inline-flex items-center gap-1"
              aria-label="Refresh quantitative data"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingChart ? 'animate-spin' : ''}`} />
              <span>{lang === 'id' ? 'Segarkan' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
          {/* Instrument Selector */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {symbols.map((sym) => (
              <button
                key={sym}
                onClick={() => setSelectedSymbol(sym)}
                className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-colors ${
                  selectedSymbol === sym
                    ? 'bg-[#D4AF37] text-[#080D15]'
                    : 'bg-[#131C2B] border border-slate-800 text-[#CBD5E1] hover:border-slate-600'
                }`}
              >
                {sym}
              </button>
            ))}
          </div>

          {/* Timeframe Selector */}
          <div className="flex items-center gap-1 p-1 rounded-xl bg-[#131C2B] border border-slate-800">
            {(['M15', 'H1', 'H4', 'D1'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setSelectedTf(tf)}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-mono-num font-bold transition-colors ${
                  selectedTf === tf ? 'bg-sky-400 text-[#080D15]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {/* Chart Overlay Toggles */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-[#64748B] mr-1 inline-flex items-center gap-1">
            <Layers className="w-3.5 h-3.5" />
            Overlays:
          </span>
          {[
            { label: 'EMA 20', active: showEma20, toggle: () => setShowEma20((v) => !v), dot: '#38BDF8' },
            { label: 'EMA 50', active: showEma50, toggle: () => setShowEma50((v) => !v), dot: '#F59E0B' },
            { label: 'EMA 200', active: showEma200, toggle: () => setShowEma200((v) => !v), dot: '#A855F7' },
            { label: 'Bollinger (20,2)', active: showBb, toggle: () => setShowBb((v) => !v), dot: '#94A3B8' },
            { label: 'Entry / SL / TP', active: showLevels, toggle: () => setShowLevels((v) => !v), dot: '#10B981' },
          ].map((btn) => (
            <button
              key={btn.label}
              onClick={btn.toggle}
              className={`px-2.5 py-1 rounded-lg border font-medium inline-flex items-center gap-1.5 transition-colors ${
                btn.active
                  ? 'bg-[#162235] border-slate-600 text-[#F8FAFC]'
                  : 'bg-transparent border-slate-800 text-[#64748B]'
              }`}
            >
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: btn.dot }} />
              <span>{btn.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Candlestick Chart */}
      {loadingChart ? (
        <div className="h-[300px] rounded-2xl jfx-skeleton" />
      ) : (
        <TradingChart
          symbol={`${selectedSymbol} (${selectedTf})`}
          candles={chartData?.candles || []}
          lineOverlays={lineOverlays}
          priceLines={priceLines}
          available={Boolean(chartData?.available && (chartData?.candles?.length || 0) > 0)}
          source={chartData?.source || 'Unavailable'}
          reason={chartData?.reason || undefined}
          lastUpdatedAt={chartData?.lastCandleAt || null}
          height={310}
        />
      )}

      {/* Stale or Missing Data Warning */}
      {chartData && (!chartData.available || chartData.isStale) && (
        <div className="rounded-xl bg-amber-950/30 border border-amber-500/40 p-3.5 flex items-start gap-2.5 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold">
              {!chartData.available
                ? lang === 'id'
                  ? 'Data OHLCV Tidak Tersedia'
                  : 'OHLCV Data Unavailable'
                : lang === 'id'
                ? 'Peringatan Data Stale'
                : 'Stale Feed Warning'}
            </div>
            <p className="text-amber-200/80 mt-0.5">
              {chartData.reason ||
                (lang === 'id'
                  ? 'Menunggu data candle valid dari penyedia pasar. Angka indikator tidak direkayasa.'
                  : 'Waiting for verified candle feed. Indicator values are never fabricated.')}
            </p>
          </div>
        </div>
      )}

      {/* Trend Analysis, Bullish/Bearish Strength, & BUY/SELL/WAIT Engine Decision */}
      {snap && analysis && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          {/* Signal Decision & Confidence */}
          <div className="lg:col-span-2 rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                {analysis.decision === 'BUY' ? (
                  <span className="px-3 py-1 rounded-lg bg-[#10B981]/15 border border-[#10B981]/50 text-[#10B981] text-xs font-extrabold inline-flex items-center gap-1">
                    <ArrowUpRight className="w-4 h-4" /> BUY SIGNAL
                  </span>
                ) : analysis.decision === 'SELL' ? (
                  <span className="px-3 py-1 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#EF4444] text-xs font-extrabold inline-flex items-center gap-1">
                    <ArrowDownRight className="w-4 h-4" /> SELL SIGNAL
                  </span>
                ) : (
                  <span className="px-3 py-1 rounded-lg bg-slate-800 border border-slate-700 text-[#F3D97E] text-xs font-extrabold inline-flex items-center gap-1">
                    <Minus className="w-4 h-4" /> WAIT / NO TRADE
                  </span>
                )}
                <span className="text-xs text-[#94A3B8] font-mono-num">
                  Spot: <strong className="text-[#F8FAFC]">{fmtPrice(snap.lastClose, dec)}</strong>
                </span>
              </div>

              <div className="text-right font-mono-num tabular-nums">
                <div className="text-[10px] uppercase tracking-wider text-[#94A3B8]">Confidence Meter</div>
                <div className="text-base font-extrabold text-[#F3D97E]">{analysis.confidenceScore} / 100</div>
              </div>
            </div>

            {/* Confidence Bar */}
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  analysis.decision === 'BUY'
                    ? 'bg-[#10B981]'
                    : analysis.decision === 'SELL'
                    ? 'bg-[#EF4444]'
                    : 'bg-[#D4AF37]'
                }`}
                style={{ width: `${Math.min(100, Math.max(4, analysis.confidenceScore))}%` }}
              />
            </div>

            {/* Trade Levels (Only when BUY or SELL is triggered) */}
            {analysis.decision !== 'WAIT' && analysis.entryMin && analysis.stopLoss && analysis.tp1 ? (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-1 font-mono-num tabular-nums text-xs">
                <div>
                  <span className="text-[10px] text-[#94A3B8] block">Entry Zone</span>
                  <span className="font-bold text-[#F8FAFC]">
                    {fmtPrice(analysis.entryMin, dec)}–{fmtPrice(analysis.entryMax, dec)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#94A3B8] block">Stop Loss</span>
                  <span className="font-bold text-[#EF4444]">{fmtPrice(analysis.stopLoss, dec)}</span>
                </div>
                <div>
                  <span className="text-[10px] text-[#94A3B8] block">TP 1</span>
                  <span className="font-bold text-[#10B981]">{fmtPrice(analysis.tp1, dec)}</span>
                </div>
                <div>
                  <span className="text-[10px] text-[#94A3B8] block">TP 2 / TP 3</span>
                  <span className="font-bold text-[#34D399]">
                    {fmtPrice(analysis.tp2, dec)} / {fmtPrice(analysis.tp3, dec)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-[#94A3B8] block">Risk : Reward</span>
                  <span className="font-bold text-[#D4AF37]">1 : {fmtNum(analysis.riskReward, 2)}</span>
                </div>
              </div>
            ) : (
              <div className="text-xs text-[#94A3B8] flex items-center gap-2 pt-1">
                <ShieldAlert className="w-4 h-4 text-[#F3D97E] shrink-0" />
                <span>{analysis.invalidationConditions}</span>
              </div>
            )}

            {/* Technical Reasoning List */}
            <div className="pt-2 border-t border-slate-800/80 space-y-1.5 text-xs">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                {lang === 'id' ? 'Alasan Teknis Multi-Indikator' : 'Multi-Indicator Technical Rationale'}
              </div>
              <ul className="space-y-1">
                {analysis.reasons.map((r, i) => (
                  <li key={i} className="flex items-start gap-2 text-[#CBD5E1]">
                    <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Trend Analysis & Bullish / Bearish Strength Panel */}
          <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3.5 flex flex-col justify-between">
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                {lang === 'id' ? 'Kekuatan Bullish vs Bearish' : 'Bullish vs Bearish Strength'}
              </div>
              <div className="flex items-center justify-between text-xs font-mono-num tabular-nums">
                <span className="text-[#10B981] font-bold flex items-center gap-1">
                  <TrendingUp className="w-3.5 h-3.5" />
                  Bullish {snap.strengthAnalysis.bullishPct}%
                </span>
                <span className="text-[#EF4444] font-bold flex items-center gap-1">
                  {snap.strengthAnalysis.bearishPct}% Bearish
                  <TrendingDown className="w-3.5 h-3.5" />
                </span>
              </div>
              <div className="h-3 rounded-full bg-[#EF4444]/80 overflow-hidden flex">
                <div
                  className="h-full bg-[#10B981] transition-all"
                  style={{ width: `${snap.strengthAnalysis.bullishPct}%` }}
                />
              </div>
            </div>

            <div className="space-y-2 text-xs pt-2 border-t border-slate-800/80">
              <div>
                <span className="text-[10px] text-[#94A3B8] block">Trend Regime</span>
                <span className="font-bold text-[#F8FAFC]">{snap.strengthAnalysis.trendLabel}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#94A3B8] block">EMA Alignment</span>
                <span className="text-[#CBD5E1]">{snap.strengthAnalysis.emaAlignment}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#94A3B8] block">Market Structure</span>
                <span className="text-sky-300 font-medium">{snap.marketStructure.structureLabel}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Separated 8-Card Technical Indicator Suite */}
      {snap && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {/* 1. RSI (14) */}
          <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8] font-semibold">RSI (14)</span>
              <span className="text-[11px] font-semibold text-sky-300">
                {snap.rsi14 === null
                  ? '—'
                  : snap.rsi14 >= 70
                  ? 'Overbought'
                  : snap.rsi14 <= 30
                  ? 'Oversold'
                  : snap.rsi14 >= 50
                  ? 'Bullish Mom.'
                  : 'Bearish Mom.'}
              </span>
            </div>
            <div className="text-2xl font-extrabold font-mono-num tabular-nums text-[#F8FAFC]">
              {fmtNum(snap.rsi14, 2)}
            </div>
            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full ${
                  (snap.rsi14 ?? 50) >= 70
                    ? 'bg-[#EF4444]'
                    : (snap.rsi14 ?? 50) <= 30
                    ? 'bg-[#10B981]'
                    : 'bg-sky-400'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, snap.rsi14 ?? 50))}%` }}
              />
            </div>
          </div>

          {/* 2. MACD (12, 26, 9) */}
          <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8] font-semibold">MACD (12,26,9)</span>
              <span
                className={`text-[11px] font-semibold ${
                  (snap.macd?.histogram ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                {snap.macd?.crossover === 'bullish'
                  ? 'Bull Cross'
                  : snap.macd?.crossover === 'bearish'
                  ? 'Bear Cross'
                  : (snap.macd?.histogram ?? 0) >= 0
                  ? 'Positive Hist'
                  : 'Negative Hist'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 font-mono-num tabular-nums pt-1">
              <div>
                <span className="text-[10px] text-[#64748B] block">Line</span>
                <span className="font-bold text-[#F8FAFC]">{fmtNum(snap.macd?.line, 2)}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#64748B] block">Signal</span>
                <span className="font-bold text-[#CBD5E1]">{fmtNum(snap.macd?.signal, 2)}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#64748B] block">Hist</span>
                <span
                  className={`font-bold ${
                    (snap.macd?.histogram ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                  }`}
                >
                  {fmtNum(snap.macd?.histogram, 2)}
                </span>
              </div>
            </div>
          </div>

          {/* 3. ADX (14) & DI+ / DI- */}
          <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8] font-semibold">ADX (14)</span>
              <span className="text-[11px] font-semibold text-[#F3D97E]">
                {snap.adx14?.trendStrength === 'strong_trend'
                  ? 'Strong Trend'
                  : snap.adx14?.trendStrength === 'moderate_trend'
                  ? 'Trending'
                  : 'Ranging'}
              </span>
            </div>
            <div className="flex items-baseline justify-between font-mono-num tabular-nums">
              <span className="text-2xl font-extrabold text-[#F8FAFC]">{fmtNum(snap.adx14?.adx, 2)}</span>
              <div className="text-[11px] space-x-2">
                <span className="text-[#10B981]">+DI {fmtNum(snap.adx14?.plusDi, 1)}</span>
                <span className="text-[#EF4444]">-DI {fmtNum(snap.adx14?.minusDi, 1)}</span>
              </div>
            </div>
          </div>

          {/* 4. ATR (14) */}
          <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8] font-semibold">ATR (14)</span>
              <span className="text-[11px] font-mono-num text-[#CBD5E1]">{fmtNum(snap.atrPct, 2)}% Vol</span>
            </div>
            <div className="text-2xl font-extrabold font-mono-num tabular-nums text-[#F8FAFC]">
              {fmtPrice(snap.atr14, dec)}
            </div>
            <div className="text-[11px] text-[#64748B]">
              {lang === 'id' ? 'Volatilitas rata-rata 14 bar' : '14-period Average True Range'}
            </div>
          </div>

          {/* 5. EMA 20 / 50 / 200 */}
          <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-4 space-y-2">
            <span className="text-[#94A3B8] font-semibold block">EMA (20 / 50 / 200)</span>
            <div className="space-y-1 font-mono-num tabular-nums text-[12px]">
              <div className="flex justify-between">
                <span className="text-sky-400">EMA 20</span>
                <span className="font-bold text-[#F8FAFC]">{fmtPrice(snap.ema20, dec)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-amber-400">EMA 50</span>
                <span className="font-bold text-[#F8FAFC]">{fmtPrice(snap.ema50, dec)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-purple-400">EMA 200</span>
                <span className="font-bold text-[#F8FAFC]">{fmtPrice(snap.ema200, dec)}</span>
              </div>
            </div>
          </div>

          {/* 6. Bollinger Bands (20,2) */}
          <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8] font-semibold">Bollinger (20,2)</span>
              <span className="text-[11px] font-mono-num text-[#CBD5E1]">
                W {fmtNum(snap.bollinger?.bandwidthPct, 2)}%
              </span>
            </div>
            <div className="space-y-1 font-mono-num tabular-nums text-[12px]">
              <div className="flex justify-between">
                <span className="text-[#64748B]">Upper</span>
                <span className="text-[#F8FAFC] font-semibold">{fmtPrice(snap.bollinger?.upper, dec)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Middle</span>
                <span className="text-[#CBD5E1]">{fmtPrice(snap.bollinger?.middle, dec)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Lower</span>
                <span className="text-[#F8FAFC] font-semibold">{fmtPrice(snap.bollinger?.lower, dec)}</span>
              </div>
            </div>
          </div>

          {/* 7. Stochastic (14,3) */}
          <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8] font-semibold">Stochastic (14,3)</span>
              <span className="text-[11px] uppercase font-semibold text-sky-300">
                {snap.stochastic?.zone || 'neutral'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 font-mono-num tabular-nums pt-1">
              <div>
                <span className="text-[10px] text-[#64748B] block">%K Fast</span>
                <span className="text-xl font-extrabold text-[#F8FAFC]">{fmtNum(snap.stochastic?.k, 2)}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#64748B] block">%D Slow</span>
                <span className="text-xl font-extrabold text-[#CBD5E1]">{fmtNum(snap.stochastic?.d, 2)}</span>
              </div>
            </div>
          </div>

          {/* 8. Support, Resistance & Volume */}
          <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8] font-semibold">S/R & Volume</span>
              <span className="text-[11px] font-mono-num text-[#D4AF37]">
                {snap.volumeAnalysis.available && snap.volumeAnalysis.volumeRatio !== null
                  ? `${snap.volumeAnalysis.volumeRatio.toFixed(2)}x Vol`
                  : 'Vol N/A'}
              </span>
            </div>
            <div className="space-y-1 font-mono-num tabular-nums text-[12px]">
              <div className="flex justify-between">
                <span className="text-[#EF4444]">Resistance</span>
                <span className="text-[#F8FAFC] font-semibold">
                  {snap.resistanceLevels.length > 0
                    ? fmtPrice(snap.resistanceLevels[snap.resistanceLevels.length - 1], dec)
                    : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#10B981]">Support</span>
                <span className="text-[#F8FAFC] font-semibold">
                  {snap.supportLevels.length > 0
                    ? fmtPrice(snap.supportLevels[snap.supportLevels.length - 1], dec)
                    : '—'}
                </span>
              </div>
              <div className="flex justify-between text-[11px] text-[#64748B]">
                <span>20-Avg Vol</span>
                <span>
                  {snap.volumeAnalysis.available && snap.volumeAnalysis.avgVolume20 !== null
                    ? Math.round(snap.volumeAnalysis.avgVolume20).toLocaleString()
                    : 'Unavailable'}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Deduplicated Multi-Pair Quant Matrix */}
      <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Matriks Multi-Pair & Timeframe' : 'Deduplicated Multi-Pair Quant Matrix'}
            </h3>
          </div>
          <span className="text-[11px] text-[#94A3B8] font-mono-num tabular-nums">
            {matrixData.quantMatrix.length} {lang === 'id' ? 'snapshot unik' : 'unique snapshots'}
          </span>
        </div>

        {matrixData.quantMatrix.length === 0 ? (
          <p className="text-xs text-[#94A3B8] py-4 text-center">
            {lang === 'id'
              ? 'Belum ada snapshot scanner tersimpan. Pilih pair dan timeframe di atas untuk analisis langsung.'
              : 'No scanner snapshots stored yet. Select any pair and timeframe above for real-time analysis.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {matrixData.quantMatrix.map((row) => {
              const isSelected = row.symbol === selectedSymbol && row.timeframe === selectedTf;
              const decBadge = row.signalDecision || 'WAIT';
              return (
                <button
                  key={`${row.symbol}:${row.timeframe}`}
                  onClick={() => {
                    setSelectedSymbol(row.symbol);
                    if (['M15', 'H1', 'H4', 'D1'].includes(row.timeframe)) {
                      setSelectedTf(row.timeframe as 'M15' | 'H1' | 'H4' | 'D1');
                    }
                  }}
                  className={`text-left rounded-xl p-3.5 border transition-colors space-y-2.5 ${
                    isSelected
                      ? 'bg-[#131F33] border-sky-400/60'
                      : 'bg-[#080D15]/90 border-slate-800 hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-xs text-[#F8FAFC]">
                      {row.symbol} · <span className="text-sky-300 font-mono-num">{row.timeframe}</span>
                    </div>
                    <div className="flex items-center gap-2 font-mono-num tabular-nums text-[11px]">
                      <span
                        className={`font-extrabold ${
                          decBadge === 'BUY'
                            ? 'text-[#10B981]'
                            : decBadge === 'SELL'
                            ? 'text-[#EF4444]'
                            : 'text-[#F3D97E]'
                        }`}
                      >
                        {decBadge}
                      </span>
                      <span className="text-[#94A3B8]">Score {row.confluenceScore}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-2 font-mono-num tabular-nums text-[11px] pt-1 border-t border-slate-800/80">
                    <div>
                      <span className="text-[#64748B] block text-[10px]">RSI</span>
                      <span className="text-[#F8FAFC] font-semibold">{fmtNum(row.rsi14, 1)}</span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block text-[10px]">ADX</span>
                      <span className="text-[#F8FAFC] font-semibold">{fmtNum(row.adx, 1)}</span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block text-[10px]">ATR</span>
                      <span className="text-[#F8FAFC] font-semibold">{fmtNum(row.atr, 2)}</span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block text-[10px]">Trend</span>
                      <span
                        className={`font-semibold uppercase ${
                          row.direction === 'BULLISH'
                            ? 'text-[#10B981]'
                            : row.direction === 'BEARISH'
                            ? 'text-[#EF4444]'
                            : 'text-[#94A3B8]'
                        }`}
                      >
                        {row.direction === 'BULLISH' ? 'BULL' : row.direction === 'BEARISH' ? 'BEAR' : 'FLAT'}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
