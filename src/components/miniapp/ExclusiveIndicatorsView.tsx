import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart2,
  CheckCircle2,
  Clock,
  Compass,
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
  decimals?: number;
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
  pivots?: { p: number; r1: number; r2: number; s1: number; s2: number } | null;
  fibonacci?: { high: number; low: number; level382: number; level500: number; level618: number } | null;
  candlestickPatterns?: string[];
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
    pivots?: { p: number; r1: number; r2: number; s1: number; s2: number } | null;
    fibonacci?: { high: number; low: number; level382: number; level500: number; level618: number } | null;
    candlestickPatterns?: string[];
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
  return val.toFixed(Math.min(Math.max(decimals, 2), 6));
}

function fmtNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toFixed(Math.min(digits, 2));
}

function fmtMacdVal(val: number | null | undefined, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toFixed(decimals <= 2 ? 2 : 4);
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
  const [showVolume, setShowVolume] = useState(true);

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
      out.push({ id: 'ema20', label: 'EMA 20', color: '#FB923C', lineWidth: 2, data: chartData.overlays.ema20 });
    }
    if (showEma50 && chartData.overlays.ema50.length > 0) {
      out.push({ id: 'ema50', label: 'EMA 50', color: '#F59E0B', lineWidth: 2, data: chartData.overlays.ema50 });
    }
    if (showEma200 && chartData.overlays.ema200.length > 0) {
      out.push({ id: 'ema200', label: 'EMA 200', color: '#F97316', lineWidth: 2, data: chartData.overlays.ema200 });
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
    if (!showLevels || !chartData?.snapshot) return [];
    const out: PriceLineOverlay[] = [];
    const an = chartData.analysis;
    if (an && an.decision !== 'WAIT' && an.entryMin && an.entryMax) {
      out.push({
        price: (an.entryMin + an.entryMax) / 2,
        color: '#F97316',
        title: `Entry ${an.decision}`,
      });
      if (an.stopLoss) out.push({ price: an.stopLoss, color: '#EF4444', title: 'SL', dashed: true });
      if (an.tp1) out.push({ price: an.tp1, color: '#10B981', title: 'TP1', dashed: true });
      if (an.tp2) out.push({ price: an.tp2, color: '#34D399', title: 'TP2', dashed: true });
      if (an.tp3) out.push({ price: an.tp3, color: '#FB923C', title: 'TP3', dashed: true });
    } else {
      const sup = chartData.snapshot.supportLevels[chartData.snapshot.supportLevels.length - 1];
      const res = chartData.snapshot.resistanceLevels[chartData.snapshot.resistanceLevels.length - 1];
      if (sup) out.push({ price: sup, color: '#10B981', title: 'Support', dashed: true });
      if (res) out.push({ price: res, color: '#EF4444', title: 'Resistance', dashed: true });
    }
    return out;
  }, [chartData, showLevels]);

  if (loadingMatrix) {
    return (
      <div className="space-y-4">
        <div className="h-24 rounded-2xl bg-[#0D0B09] border border-[#241C15] animate-pulse" />
        <div className="h-72 rounded-2xl bg-[#0D0B09] border border-[#241C15] animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-28 rounded-xl bg-[#0D0B09] border border-[#241C15] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (errorCode === 'MEMBERSHIP_TIER_REQUIRED' || (gate && !gate.allowed)) {
    return (
      <LockedFeatureView
        lang={lang}
        gate={gate}
        onOpenUpgradeModal={onOpenUpgradeModal}
        onNavigate={onNavigate}
      />
    );
  }

  if (errorCode || !matrixData) {
    return (
      <div className="rounded-2xl bg-[#0D0B09] border border-[#241C15] p-6 text-center space-y-3">
        <AlertTriangle className="w-7 h-7 text-amber-400 mx-auto" />
        <div className="text-sm font-bold text-[#FFF8F0]">
          {lang === 'id' ? 'Data Indikator Sedang Tidak Tersedia' : 'Indicator Feed Temporarily Unavailable'}
        </div>
        <p className="text-xs text-[#B8A99A]">
          {lang === 'id'
            ? 'Gagal memuat matriks indikator pasar. Silakan muat ulang untuk mengambil data candle terbaru.'
            : 'Unable to load the live market indicator matrix. Refresh to reconnect to market data.'}
        </p>
        <button
          type="button"
          onClick={() => {
            setLoadingMatrix(true);
            void loadMatrix();
          }}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#F97316]/15 border border-[#F97316]/40 text-xs font-bold text-[#FFB25E]"
        >
          {lang === 'id' ? 'Muat Ulang Data' : 'Reload Market Data'}
        </button>
      </div>
    );
  }

  const snap = chartData?.snapshot || null;
  const analysis = chartData?.analysis || null;
  const dec = chartData?.decimals ?? 2;
  const health = chartData?.marketHealth || matrixData.marketHealth;
  const symbols = (matrixData.availableSymbols?.length ? matrixData.availableSymbols : ['XAU/USD']).filter((x) => x === 'XAU/USD');
  const rsiPct = snap?.rsi14 !== null && snap?.rsi14 !== undefined ? Math.max(0, Math.min(100, snap.rsi14)) : 50;

  return (
    <div className="space-y-4">
      {/* Workstation Header */}
      <div className="rounded-2xl bg-[#0D0B09] border border-[#241C15] p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-orange-500/10 border border-orange-400/25 flex items-center justify-center shrink-0">
              <Gem className="w-5 h-5 text-orange-400" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-[#FFF8F0] tracking-tight">
                {lang === 'id' ? 'Indikator Eksklusif & Analisis Kuantitatif' : 'Exclusive Institutional Indicators'}
              </h2>
              <p className="text-xs text-[#B8A99A]">
                {lang === 'id'
                  ? 'Perhitungan teknikal murni dari candle OHLCV tervalidasi. Tanpa angka dummy.'
                  : 'Pure OHLCV multi-indicator computation from verified candles. Zero fabricated data.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-num tabular-nums">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#050505] border border-[#241C15] text-[#EDE4D8]">
              {health?.connectionStatus === 'connected' ? (
                <>
                  <span className="w-2 h-2 rounded-sm bg-[#10B981]" />
                  <Wifi className="w-3.5 h-3.5 text-[#10B981]" />
                  <span className="text-[#10B981] font-semibold">CONNECTED</span>
                </>
              ) : health?.connectionStatus === 'degraded' ? (
                <>
                  <span className="w-2 h-2 rounded-sm bg-amber-400" />
                  <Wifi className="w-3.5 h-3.5 text-amber-400" />
                  <span className="text-amber-300 font-semibold">DEGRADED</span>
                </>
              ) : (
                <>
                  <span className="w-2 h-2 rounded-sm bg-[#EF4444]" />
                  <WifiOff className="w-3.5 h-3.5 text-[#EF4444]" />
                  <span className="text-[#EF4444] font-semibold">OFFLINE</span>
                </>
              )}
            </div>
            {chartData?.lastCandleAt && (
              <div className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#050505] border border-[#241C15] text-[#B8A99A]">
                <Clock className="w-3 h-3 text-orange-400" />
                <span>
                  {new Date(chartData.lastCandleAt).toLocaleString([], {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            )}
            <button
              onClick={() => {
                loadMatrix();
                loadChart(selectedSymbol, selectedTf);
              }}
              className="min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg bg-[#171310] border border-[#3A2E22] hover:border-orange-400/50 text-[#FFF8F0] inline-flex items-center gap-1.5 font-sans font-semibold transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingChart ? 'animate-spin text-orange-400' : ''}`} />
              <span>{lang === 'id' ? 'Segarkan' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Pair & Timeframe Selectors */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-[#241C15]/80">
          <div className="flex flex-wrap gap-1.5">
            {symbols.map((sym) => (
              <button
                key={sym}
                onClick={() => setSelectedSymbol(sym)}
                className={`min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg text-xs font-bold transition-colors border ${
                  selectedSymbol === sym
                    ? 'bg-[#F97316]/15 border-[#F97316] text-[#FFB25E]'
                    : 'bg-[#050505] border-[#241C15] text-[#B8A99A] hover:text-[#FFF8F0] hover:border-[#3A2E22]'
                }`}
              >
                {sym}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            {(['M15', 'H1', 'H4', 'D1'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setSelectedTf(tf)}
                className={`min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg text-xs font-mono-num font-bold transition-colors border ${
                  selectedTf === tf
                    ? 'bg-orange-500/15 border-orange-400 text-orange-300'
                    : 'bg-[#050505] border-[#241C15] text-[#B8A99A] hover:text-[#FFF8F0] hover:border-[#3A2E22]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {/* Overlay Toggles */}
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-[#8A7B6B] font-semibold flex items-center gap-1 mr-1">
            <Layers className="w-3.5 h-3.5" /> Overlays:
          </span>
          {[
            { label: 'EMA 20', active: showEma20, toggle: () => setShowEma20((v) => !v), color: '#FB923C' },
            { label: 'EMA 50', active: showEma50, toggle: () => setShowEma50((v) => !v), color: '#F59E0B' },
            { label: 'EMA 200', active: showEma200, toggle: () => setShowEma200((v) => !v), color: '#F97316' },
            { label: 'BB (20,2)', active: showBb, toggle: () => setShowBb((v) => !v), color: '#B8A99A' },
            { label: 'Entry / SL / TP', active: showLevels, toggle: () => setShowLevels((v) => !v), color: '#10B981' },
            { label: 'Volume', active: showVolume, toggle: () => setShowVolume((v) => !v), color: '#F97316' },
          ].map((btn) => (
            <button
              key={btn.label}
              onClick={btn.toggle}
              className={`min-h-[36px] px-2.5 py-1 rounded-md border font-mono-num transition-colors ${
                btn.active
                  ? 'bg-[#171310] border-[#57493A] text-[#FFF8F0]'
                  : 'bg-[#050505] border-[#241C15]/80 text-[#8A7B6B]'
              }`}
            >
              <span
                className="inline-block w-2 h-2 rounded-xs mr-1.5"
                style={{ backgroundColor: btn.active ? btn.color : '#3A2E22' }}
              />
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      {/* Stale or Missing OHLCV Alert */}
      {chartData && (!chartData.available || chartData.isStale) && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-400/35 p-3.5 flex items-start gap-2.5 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold">
              {!chartData.available
                ? lang === 'id'
                  ? 'Data Market Tidak Tersedia'
                  : 'Market Candle Data Unavailable'
                : lang === 'id'
                ? 'Feed Candle Terlambat / Stale'
                : 'Stale Market Feed Detected'}
            </div>
            <p className="text-amber-200/80 mt-0.5">
              {chartData.reason || 'Indikator tidak akan dibuat dengan angka palsu saat feed market belum sinkron.'}
            </p>
          </div>
        </div>
      )}

      {/* Interactive Candlestick + Volume Chart */}
      <TradingChart
        symbol={`${selectedSymbol} · ${selectedTf}`}
        decimals={dec}
        candles={chartData?.candles || []}
        lineOverlays={lineOverlays}
        priceLines={priceLines}
        showVolume={showVolume}
        available={Boolean(chartData?.available && chartData.candles.length >= 30)}
        source={chartData?.source || 'Verified OHLCV'}
        reason={chartData?.reason || undefined}
        lastUpdatedAt={chartData?.lastCandleAt || null}
        height={320}
      />

      {/* Trade Verdict + Trend & Bull/Bear Strength Panel */}
      {snap && analysis && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          {/* Left: Signal Verdict & Confidence */}
          <div className="lg:col-span-2 rounded-2xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={`px-3.5 py-2 rounded-lg font-extrabold text-sm inline-flex items-center gap-1.5 border ${
                    analysis.decision === 'BUY'
                      ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#10B981]'
                      : analysis.decision === 'SELL'
                      ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                      : 'bg-amber-500/10 border-amber-400/30 text-[#FFB25E]'
                  }`}
                >
                  {analysis.decision === 'BUY' ? (
                    <ArrowUpRight className="w-4 h-4" />
                  ) : analysis.decision === 'SELL' ? (
                    <ArrowDownRight className="w-4 h-4" />
                  ) : (
                    <Minus className="w-4 h-4" />
                  )}
                  <span>{analysis.decision === 'WAIT' ? 'WAIT / NO TRADE' : analysis.decision}</span>
                </div>
                <div>
                  <div className="text-xs text-[#B8A99A]">
                    {selectedSymbol} · {selectedTf} · Spot{' '}
                    <strong className="text-[#FFF8F0] font-mono-num tabular-nums">{fmtPrice(snap.lastClose, dec)}</strong>
                  </div>
                  <div className="text-[11px] text-[#8A7B6B]">{snap.strengthAnalysis.summary}</div>
                </div>
              </div>

              <div className="text-right font-mono-num tabular-nums">
                <div className="text-[11px] text-[#B8A99A] uppercase">Confidence</div>
                <div className="text-xl font-extrabold text-[#FFB25E]">{analysis.confidenceScore}/100</div>
              </div>
            </div>

            {/* Confidence Bar & Bull/Bear Strength */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono-num tabular-nums">
                  <span className="text-[#B8A99A]">Confluence Score</span>
                  <span className="text-[#FFB25E] font-bold">{analysis.confidenceScore}%</span>
                </div>
                <div className="h-2 rounded-sm bg-[#241C15] overflow-hidden">
                  <div
                    className={`h-full ${
                      analysis.confidenceScore >= 75
                        ? 'bg-[#10B981]'
                        : analysis.confidenceScore >= 58
                        ? 'bg-[#F97316]'
                        : 'bg-[#8A7B6B]'
                    }`}
                    style={{ width: `${Math.min(100, analysis.confidenceScore)}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono-num tabular-nums">
                  <span className="text-[#10B981] font-bold">Bullish {analysis.bullishPct}%</span>
                  <span className="text-[#EF4444] font-bold">Bearish {analysis.bearishPct}%</span>
                </div>
                <div className="h-2 rounded-sm bg-[#EF4444]/60 overflow-hidden flex">
                  <div className="h-full bg-[#10B981]" style={{ width: `${analysis.bullishPct}%` }} />
                </div>
              </div>
            </div>

            {/* Entry / SL / TP Levels (strictly separated grid) */}
            {analysis.decision !== 'WAIT' && analysis.entryMin && analysis.entryMax ? (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 font-mono-num tabular-nums text-xs">
                <div className="rounded-lg bg-[#050505] border border-[#241C15] p-2.5">
                  <div className="text-[10px] text-[#8A7B6B]">Entry Zone</div>
                  <div className="font-bold text-[#FFF8F0] mt-0.5">
                    {fmtPrice(analysis.entryMin, dec)} – {fmtPrice(analysis.entryMax, dec)}
                  </div>
                </div>
                <div className="rounded-lg bg-[#050505] border border-[#241C15] p-2.5">
                  <div className="text-[10px] text-[#8A7B6B]">Stop Loss</div>
                  <div className="font-bold text-[#EF4444] mt-0.5">{fmtPrice(analysis.stopLoss, dec)}</div>
                </div>
                <div className="rounded-lg bg-[#050505] border border-[#241C15] p-2.5">
                  <div className="text-[10px] text-[#8A7B6B]">TP 1</div>
                  <div className="font-bold text-[#10B981] mt-0.5">{fmtPrice(analysis.tp1, dec)}</div>
                </div>
                <div className="rounded-lg bg-[#050505] border border-[#241C15] p-2.5">
                  <div className="text-[10px] text-[#8A7B6B]">TP 2 / TP 3</div>
                  <div className="font-bold text-[#34D399] mt-0.5">
                    {fmtPrice(analysis.tp2, dec)} / {fmtPrice(analysis.tp3, dec)}
                  </div>
                </div>
                <div className="rounded-lg bg-[#050505] border border-[#241C15] p-2.5">
                  <div className="text-[10px] text-[#8A7B6B]">Risk : Reward</div>
                  <div className="font-bold text-[#F97316] mt-0.5">1 : {fmtNum(analysis.riskReward, 2)}</div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-[#050505] border border-[#241C15] p-3 text-xs text-[#B8A99A] flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-[#FFB25E]">
                    {lang === 'id' ? 'Sinyal Ditahan (WAIT / NO TRADE): ' : 'Setup Paused (WAIT / NO TRADE): '}
                  </span>
                  {analysis.invalidationConditions}
                </div>
              </div>
            )}
          </div>

          {/* Right: Technical Rationale */}
          <div className="rounded-2xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-3">
            <div className="flex items-center justify-between text-xs font-bold text-[#FFF8F0]">
              <span>
                {analysis.decision === 'WAIT'
                  ? lang === 'id'
                    ? 'Alasan Filter & Observasi'
                    : 'Filter & Wait Diagnostics'
                  : lang === 'id'
                  ? 'Alasan Teknikal'
                  : 'Technical Rationale'}
              </span>
              <Compass className="w-4 h-4 text-orange-400" />
            </div>
            <ul className="space-y-2 text-xs text-[#EDE4D8]">
              {(analysis.decision === 'WAIT' && analysis.waitReasons.length > 0
                ? analysis.waitReasons
                : analysis.reasons
              ).map((reason, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <CheckCircle2
                    className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                      analysis.decision === 'WAIT' ? 'text-amber-400' : 'text-[#10B981]'
                    }`}
                  />
                  <span className="leading-relaxed">{reason}</span>
                </li>
              ))}
            </ul>
            <div className="pt-2 border-t border-[#241C15]/80 text-[11px] text-[#B8A99A]">
              <strong className="text-[#EDE4D8]">Structure:</strong> {snap.marketStructure.structureLabel}
            </div>
          </div>
        </div>
      )}

      {/* Separated Quantitative Indicators Grid (zero overlapping numbers) */}
      {snap && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          {/* 1. RSI (14) */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold">RSI (14)</span>
              <span
                className={`font-bold uppercase text-[11px] ${
                  (snap.rsi14 ?? 50) >= 70
                    ? 'text-[#EF4444]'
                    : (snap.rsi14 ?? 50) <= 30
                    ? 'text-[#10B981]'
                    : 'text-[#EDE4D8]'
                }`}
              >
                {(snap.rsi14 ?? 50) >= 70 ? 'Overbought' : (snap.rsi14 ?? 50) <= 30 ? 'Oversold' : 'Neutral'}
              </span>
            </div>
            <div className="text-2xl font-extrabold font-mono-num tabular-nums text-[#FFF8F0]">
              {fmtNum(snap.rsi14, 2)}
            </div>
            <div className="h-1.5 rounded-sm bg-[#241C15] overflow-hidden">
              <div
                className={`h-full ${
                  rsiPct >= 70 ? 'bg-[#EF4444]' : rsiPct <= 30 ? 'bg-[#10B981]' : 'bg-orange-400'
                }`}
                style={{ width: `${rsiPct}%` }}
              />
            </div>
            <div className="flex justify-between text-[10px] font-mono-num text-[#8A7B6B]">
              <span>0 Oversold (30)</span>
              <span>Overbought (70) 100</span>
            </div>
          </div>

          {/* 2. MACD (12, 26, 9) */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold">MACD (12, 26, 9)</span>
              <span
                className={`font-bold uppercase text-[11px] ${
                  (snap.macd?.histogram ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                {snap.macd?.crossover !== 'none'
                  ? `${snap.macd?.crossover} cross`
                  : (snap.macd?.histogram ?? 0) >= 0
                  ? 'Bullish'
                  : 'Bearish'}
              </span>
            </div>
            <div className="space-y-1.5 font-mono-num tabular-nums text-[12px]">
              <div className="flex justify-between">
                <span className="text-[#8A7B6B]">MACD Line</span>
                <span className="font-bold text-[#FFF8F0]">{fmtMacdVal(snap.macd?.line, dec)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8A7B6B]">Signal Line</span>
                <span className="text-[#EDE4D8] font-semibold">{fmtMacdVal(snap.macd?.signal, dec)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8A7B6B]">Histogram</span>
                <span
                  className={`font-bold ${
                    (snap.macd?.histogram ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                  }`}
                >
                  {snap.macd ? (snap.macd.histogram >= 0 ? '+' : '') + fmtMacdVal(snap.macd.histogram, dec) : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* 3. ADX (14) & DI+/DI- */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold">ADX (14) & DI</span>
              <span className="text-[11px] uppercase font-bold text-[#F97316]">
                {snap.adx14?.trendStrength?.replace('_', ' ') || '—'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2 font-mono-num tabular-nums pt-0.5">
              <div className="p-2 rounded-lg bg-[#050505] border border-[#241C15]/80">
                <span className="text-[10px] text-[#8A7B6B] block">ADX</span>
                <span className="text-base font-extrabold text-[#FFF8F0]">{fmtNum(snap.adx14?.adx, 2)}</span>
              </div>
              <div className="p-2 rounded-lg bg-[#050505] border border-[#241C15]/80">
                <span className="text-[10px] text-[#8A7B6B] block">+DI</span>
                <span className="text-base font-extrabold text-[#10B981]">{fmtNum(snap.adx14?.plusDi, 2)}</span>
              </div>
              <div className="p-2 rounded-lg bg-[#050505] border border-[#241C15]/80">
                <span className="text-[10px] text-[#8A7B6B] block">-DI</span>
                <span className="text-base font-extrabold text-[#EF4444]">{fmtNum(snap.adx14?.minusDi, 2)}</span>
              </div>
            </div>
          </div>

          {/* 4. ATR (14) */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold">ATR (14)</span>
              <span className="text-[11px] font-mono-num tabular-nums text-orange-300 font-semibold">
                {fmtNum(snap.atrPct, 2)}% Range
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 font-mono-num tabular-nums pt-0.5">
              <div>
                <span className="text-[10px] text-[#8A7B6B] block">ATR Price</span>
                <span className="text-xl font-extrabold text-[#FFF8F0]">{fmtPrice(snap.atr14, dec)}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#8A7B6B] block">Suggested SL (1.4x)</span>
                <span className="text-xl font-extrabold text-[#F97316]">
                  {snap.atr14 ? fmtPrice(snap.atr14 * 1.4, dec) : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* 5. EMA 20 / 50 / 200 */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold">EMA (20 / 50 / 200)</span>
              <span className="text-[10px] text-[#8A7B6B]">vs Spot</span>
            </div>
            <div className="space-y-1.5 font-mono-num tabular-nums text-[12px]">
              {[
                { label: 'EMA 20', val: snap.ema20, cls: 'text-orange-400' },
                { label: 'EMA 50', val: snap.ema50, cls: 'text-amber-400' },
                { label: 'EMA 200', val: snap.ema200, cls: 'text-orange-400' },
              ].map((item) => {
                const dist =
                  item.val && snap.lastClose ? ((snap.lastClose - item.val) / item.val) * 100 : null;
                return (
                  <div key={item.label} className="flex items-center justify-between gap-2">
                    <span className={item.cls}>{item.label}</span>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-[#FFF8F0]">{fmtPrice(item.val, dec)}</span>
                      <span
                        className={`text-[10px] ${
                          dist === null ? 'text-[#8A7B6B]' : dist >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                        }`}
                      >
                        {dist !== null ? `${dist >= 0 ? '+' : ''}${dist.toFixed(2)}%` : 'Warmup'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 6. Bollinger Bands (20,2) */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold">Bollinger (20, 2)</span>
              <span className="text-[11px] font-mono-num tabular-nums text-[#EDE4D8]">
                W {fmtNum(snap.bollinger?.bandwidthPct, 2)}% · %B {fmtNum((snap.bollinger?.percentB ?? 0) * 100, 2)}%
              </span>
            </div>
            <div className="space-y-1.5 font-mono-num tabular-nums text-[12px]">
              <div className="flex justify-between">
                <span className="text-[#8A7B6B]">Upper Band</span>
                <span className="text-[#FFF8F0] font-bold">{fmtPrice(snap.bollinger?.upper, dec)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8A7B6B]">Middle SMA (20)</span>
                <span className="text-[#EDE4D8]">{fmtPrice(snap.bollinger?.middle, dec)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8A7B6B]">Lower Band</span>
                <span className="text-[#FFF8F0] font-bold">{fmtPrice(snap.bollinger?.lower, dec)}</span>
              </div>
            </div>
          </div>

          {/* 7. Stochastic (14,3) */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold">Stochastic (14, 3)</span>
              <span
                className={`text-[11px] uppercase font-bold ${
                  snap.stochastic?.zone === 'overbought'
                    ? 'text-[#EF4444]'
                    : snap.stochastic?.zone === 'oversold'
                    ? 'text-[#10B981]'
                    : 'text-orange-300'
                }`}
              >
                {snap.stochastic?.zone || 'neutral'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 font-mono-num tabular-nums pt-0.5">
              <div className="p-2 rounded-lg bg-[#050505] border border-[#241C15]/80">
                <span className="text-[10px] text-[#8A7B6B] block">%K Fast</span>
                <span className="text-xl font-extrabold text-[#FFF8F0]">{fmtNum(snap.stochastic?.k, 2)}</span>
              </div>
              <div className="p-2 rounded-lg bg-[#050505] border border-[#241C15]/80">
                <span className="text-[10px] text-[#8A7B6B] block">%D Slow</span>
                <span className="text-xl font-extrabold text-[#EDE4D8]">{fmtNum(snap.stochastic?.d, 2)}</span>
              </div>
            </div>
          </div>

          {/* 8. Support, Resistance & Pivot Points */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold">S/R & Pivot Points</span>
              <span className="text-[11px] font-mono-num text-[#F97316]">
                P {fmtPrice(snap.pivots?.p, dec)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 font-mono-num tabular-nums text-[12px]">
              <div className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#EF4444]">Res 1</span>
                  <span className="text-[#FFF8F0] font-bold">
                    {snap.resistanceLevels.length > 0
                      ? fmtPrice(snap.resistanceLevels[snap.resistanceLevels.length - 1], dec)
                      : fmtPrice(snap.pivots?.r1, dec)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#EF4444]/80">R1 / R2</span>
                  <span className="text-[#EDE4D8]">
                    {fmtPrice(snap.pivots?.r1, dec)} / {fmtPrice(snap.pivots?.r2, dec)}
                  </span>
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#10B981]">Sup 1</span>
                  <span className="text-[#FFF8F0] font-bold">
                    {snap.supportLevels.length > 0
                      ? fmtPrice(snap.supportLevels[snap.supportLevels.length - 1], dec)
                      : fmtPrice(snap.pivots?.s1, dec)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#10B981]/80">S1 / S2</span>
                  <span className="text-[#EDE4D8]">
                    {fmtPrice(snap.pivots?.s1, dec)} / {fmtPrice(snap.pivots?.s2, dec)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* 9. Volume Analysis, Fibonacci & Candle Patterns */}
          <div className="rounded-xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A] font-semibold flex items-center gap-1.5">
                <BarChart2 className="w-3.5 h-3.5 text-[#F97316]" />
                Volume & Fib (40-Bar)
              </span>
              <span className="text-[11px] font-mono-num text-[#F97316]">
                {snap.volumeAnalysis.available && snap.volumeAnalysis.volumeRatio !== null
                  ? `${snap.volumeAnalysis.volumeRatio.toFixed(2)}x`
                  : 'Vol N/A'}
              </span>
            </div>
            <div className="space-y-1 font-mono-num tabular-nums text-[12px]">
              <div className="flex justify-between">
                <span className="text-[#8A7B6B]">Fib 38.2% / 50%</span>
                <span className="text-[#EDE4D8]">
                  {fmtPrice(snap.fibonacci?.level382, dec)} / {fmtPrice(snap.fibonacci?.level500, dec)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8A7B6B]">Golden 61.8%</span>
                <span className="text-[#FFB25E] font-bold">{fmtPrice(snap.fibonacci?.level618, dec)}</span>
              </div>
              <div className="flex justify-between text-[11px] pt-0.5">
                <span className="text-[#8A7B6B]">Candle Pattern</span>
                <span className="text-orange-300 font-sans font-semibold truncate max-w-[145px]">
                  {snap.candlestickPatterns && snap.candlestickPatterns.length > 0
                    ? snap.candlestickPatterns.join(', ')
                    : 'No reversal pattern'}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Deduplicated Multi-Pair Quant Matrix */}
      <div className="rounded-2xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-orange-400" />
            <h3 className="text-sm font-bold text-[#FFF8F0]">
              {lang === 'id' ? 'Matriks Multi-Pair & Timeframe' : 'Deduplicated Multi-Pair Quant Matrix'}
            </h3>
          </div>
          <span className="text-[11px] text-[#B8A99A] font-mono-num tabular-nums">
            {matrixData.quantMatrix.length} {lang === 'id' ? 'snapshot unik' : 'unique snapshots'}
          </span>
        </div>

        {matrixData.quantMatrix.length === 0 ? (
          <p className="text-xs text-[#B8A99A] py-4 text-center">
            {lang === 'id'
              ? 'Belum ada snapshot scanner tersimpan. Pilih pair dan timeframe di atas untuk analisis langsung.'
              : 'No scanner snapshots stored yet. Select any pair and timeframe above for real-time analysis.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {matrixData.quantMatrix.map((row) => {
              const isSelected = row.symbol === selectedSymbol && row.timeframe === selectedTf;
              const decBadge = row.signalDecision || 'WAIT';
              const rowDec = row.decimals ?? 2;
              return (
                <button
                  key={`${row.symbol}:${row.timeframe}`}
                  onClick={() => {
                    setSelectedSymbol(row.symbol);
                    if (['M15', 'H1', 'H4', 'D1'].includes(row.timeframe)) {
                      setSelectedTf(row.timeframe as 'M15' | 'H1' | 'H4' | 'D1');
                    }
                  }}
                  className={`min-h-[44px] text-left rounded-xl p-3.5 border transition-colors space-y-2.5 ${
                    isSelected
                      ? 'bg-[#1A1510] border-orange-400/60'
                      : 'bg-[#0A0908]/90 border-[#241C15] hover:border-[#57493A]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-xs text-[#FFF8F0]">
                      {row.symbol} · <span className="text-orange-300 font-mono-num">{row.timeframe}</span>
                    </div>
                    <div className="flex items-center gap-2 font-mono-num tabular-nums text-[11px]">
                      <span
                        className={`font-extrabold ${
                          decBadge === 'BUY'
                            ? 'text-[#10B981]'
                            : decBadge === 'SELL'
                            ? 'text-[#EF4444]'
                            : 'text-[#FFB25E]'
                        }`}
                      >
                        {decBadge}
                      </span>
                      <span className="text-[#B8A99A]">Score {row.confluenceScore}</span>
                    </div>
                  </div>

                  {/* Strictly separated numeric cells so RSI/ADX/ATR never touch or overlap */}
                  <div className="grid grid-cols-4 gap-2 font-mono-num tabular-nums text-[11px] pt-2 border-t border-[#241C15]/80">
                    <div>
                      <span className="text-[#8A7B6B] block text-[10px]">RSI</span>
                      <span className="text-[#FFF8F0] font-semibold">{fmtNum(row.rsi14, 2)}</span>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block text-[10px]">ADX</span>
                      <span className="text-[#FFF8F0] font-semibold">{fmtNum(row.adx, 2)}</span>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block text-[10px]">ATR</span>
                      <span className="text-[#FFF8F0] font-semibold">{fmtPrice(row.atr, rowDec)}</span>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block text-[10px]">Trend</span>
                      <span
                        className={`font-semibold uppercase inline-flex items-center gap-0.5 ${
                          row.direction === 'BULLISH'
                            ? 'text-[#10B981]'
                            : row.direction === 'BEARISH'
                            ? 'text-[#EF4444]'
                            : 'text-[#B8A99A]'
                        }`}
                      >
                        {row.direction === 'BULLISH' ? (
                          <>
                            <TrendingUp className="w-3 h-3" /> BULL
                          </>
                        ) : row.direction === 'BEARISH' ? (
                          <>
                            <TrendingDown className="w-3 h-3" /> BEAR
                          </>
                        ) : (
                          'FLAT'
                        )}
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
