import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bot, Clock, Maximize2, Minimize2, ShieldCheck, X } from 'lucide-react';
import { Lang } from '../../../lib/i18n.ts';
import { apiRequest } from '../../../lib/api.ts';
import { LineSeriesOverlay, PriceLineOverlay, TradingChart } from '../../TradingChart.tsx';
import { SignalAiMetadata } from '../types.ts';
import {
  formatDurationWindow,
  formatSignalDateTimeWib,
  formatStrategyName,
  isSignalOpenState,
  SignalDetailState,
} from './signalTypes.ts';
import { SignalPnlDisplay } from './SignalPnlDisplay.tsx';
import { SignalConfluenceBreakdown } from './SignalConfluenceBreakdown.tsx';
import { SignalTimeline } from './SignalTimeline.tsx';
import { SignalStatusBadge } from './SignalStatusBadge.tsx';

interface Props {
  detail: SignalDetailState;
  lang: Lang;
  onClose: () => void;
}

function getAiValidationBadgeStyle(decision: SignalAiMetadata['aiValidation']): {
  label: string;
  cls: string;
} {
  switch (decision) {
    case 'APPROVED':
      return { label: 'AI APPROVED', cls: 'bg-[#10B981]/15 border-[#10B981]/35 text-[#10B981]' };
    case 'REJECTED':
      return { label: 'AI REJECTED', cls: 'bg-[#EF4444]/15 border-[#EF4444]/35 text-[#EF4444]' };
    case 'WAITING':
      return { label: 'AI WAITING', cls: 'bg-amber-500/15 border-amber-400/35 text-amber-300' };
    default:
      return { label: 'AI UNAVAILABLE', cls: 'bg-slate-800 border-slate-700 text-slate-400' };
  }
}

export function SignalDetailModal({ detail, lang, onClose }: Props) {
  const sig = detail.signal;
  const dec = detail.decimals ?? 2;
  const isBuy = sig.direction === 'BUY';
  const isOpen = isSignalOpenState(sig);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [chartTf, setChartTf] = useState<string>(sig.timeframe);
  const [chartExpanded, setChartExpanded] = useState(false);
  const [chartOverride, setChartOverride] = useState<null | {
    candles: SignalDetailState['candles'];
    overlays: SignalDetailState['overlays'];
    source: string;
    reason?: string;
    loading: boolean;
  }>(null);

  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    setChartTf(sig.timeframe);
    setChartOverride(null);
    setChartExpanded(false);
  }, [sig.id]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const activeOverlays = chartOverride ? chartOverride.overlays : detail.overlays;
  const activeCandles = chartOverride ? chartOverride.candles : detail.candles;
  const activeSource = chartOverride ? chartOverride.source : detail.source;
  const activeReason = chartOverride ? chartOverride.reason : detail.reason;

  const detailLineOverlays = useMemo<LineSeriesOverlay[]>(() => {
    if (!activeOverlays) return [];
    const ov = activeOverlays;
    const out: LineSeriesOverlay[] = [];
    if (ov.ema20?.length) {
      out.push({ id: 'ema20', label: 'EMA 20', color: '#38BDF8', lineWidth: 2, data: ov.ema20 });
    }
    if (ov.ema50?.length) {
      out.push({ id: 'ema50', label: 'EMA 50', color: '#F59E0B', lineWidth: 2, data: ov.ema50 });
    }
    if (ov.ema200?.length) {
      out.push({ id: 'ema200', label: 'EMA 200', color: '#A855F7', lineWidth: 1, data: ov.ema200 });
    }
    if (ov.bbUpper?.length) {
      out.push({
        id: 'bbU',
        label: 'BB Upper',
        color: 'rgba(148,163,184,0.5)',
        lineWidth: 1,
        dashed: true,
        data: ov.bbUpper,
      });
      out.push({
        id: 'bbL',
        label: 'BB Lower',
        color: 'rgba(148,163,184,0.5)',
        lineWidth: 1,
        dashed: true,
        data: ov.bbLower,
      });
    }
    return out;
  }, [activeOverlays]);

  const loadChartTf = async (tf: string) => {
    setChartTf(tf);
    if (tf === sig.timeframe) {
      setChartOverride(null);
      return;
    }
    setChartOverride({ candles: [], overlays: null, source: detail.source, loading: true });
    try {
      const res = await apiRequest<{
        decimals?: number;
        timeframe?: string;
        source?: string;
        reason?: string;
        overlays?: SignalDetailState['overlays'];
        candles: SignalDetailState['candles'];
      }>(`/api/signals/${sig.id}/chart?timeframe=${tf}`);
      setChartOverride({
        candles: res.candles || [],
        overlays: res.overlays || null,
        source: res.source || detail.source,
        reason: res.reason,
        loading: false,
      });
    } catch {
      setChartOverride(null);
    }
  };

  const detailPriceLines = useMemo<PriceLineOverlay[]>(() => {
    const lines: PriceLineOverlay[] = [];
    const entryMin = sig.entryMin ? Number(sig.entryMin) : null;
    const entryMax = sig.entryMax ? Number(sig.entryMax) : null;
    if (entryMin && Number.isFinite(entryMin)) {
      lines.push({
        price: entryMax && Number.isFinite(entryMax) ? (entryMin + entryMax) / 2 : entryMin,
        color: '#D4AF37',
        title: 'ENTRY',
      });
    }
    if (sig.stopLossNum && Number.isFinite(Number(sig.stopLossNum))) {
      lines.push({ price: Number(sig.stopLossNum), color: '#EF4444', title: 'SL' });
    }
    if (sig.tp1Num && Number.isFinite(Number(sig.tp1Num))) {
      lines.push({ price: Number(sig.tp1Num), color: '#10B981', title: 'TP1' });
    }
    if (sig.tp2Num && Number.isFinite(Number(sig.tp2Num))) {
      lines.push({ price: Number(sig.tp2Num), color: '#34D399', title: 'TP2', dashed: true });
    }
    if (sig.tp3Num && Number.isFinite(Number(sig.tp3Num))) {
      lines.push({ price: Number(sig.tp3Num), color: '#38BDF8', title: 'TP3', dashed: true });
    }
    return lines;
  }, [sig]);

  const ind = (sig.indicatorsJson || {}) as Record<string, unknown>;
  const detAi = (sig.aiMeta || (ind.aiMeta as SignalAiMetadata | undefined) || null) as SignalAiMetadata | null;
  const adxObj = ind.adx14 as { adx?: number; plusDi?: number; minusDi?: number } | undefined;
  const macdObj = ind.macd as { line?: number; signal?: number; histogram?: number } | undefined;
  const stochObj = ind.stochastic as { k?: number; d?: number } | undefined;

  const entryTimeIso =
    sig.entryTriggeredAt ||
    (typeof ind.entryTriggeredAt === 'string' && ind.entryTriggeredAt ? ind.entryTriggeredAt : null) ||
    sig.candleTime ||
    sig.publishedAt;

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${sig.instrument} ${sig.direction} ${sig.timeframe}`}
      className="fixed inset-0 z-[80] bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-3xl max-h-[94dvh] sm:max-h-[90dvh] rounded-t-2xl sm:rounded-2xl bg-[#0E1522] border border-slate-800 flex flex-col overflow-hidden shadow-2xl">
        {/* Sticky Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800/80 bg-[#0E1522] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base sm:text-lg font-bold text-[#F8FAFC]">{sig.instrument}</h3>
              <span
                className={`text-xs font-bold uppercase ${
                  isBuy ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                {sig.direction}
              </span>
              <span className="text-xs font-mono-num text-slate-300">{sig.timeframe}</span>
              <SignalStatusBadge
                status={sig.status}
                displayStatus={sig.displayStatus}
                closedAt={sig.closedAt}
                beActive={sig.beActive}
                realizedR={sig.realizedR}
                compact
              />
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 truncate font-mono-num tabular-nums">
              {formatStrategyName(sig.strategyCode, lang)} · {formatSignalDateTimeWib(sig.publishedAt)}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={lang === 'id' ? 'Tutup detail' : 'Close detail'}
            className="min-h-[44px] min-w-[44px] rounded-xl border border-slate-800 bg-[#111927] text-slate-300 hover:text-white hover:border-slate-700 flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Single-Column Scrollable Content */}
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* P/L & Price Overview Strip */}
          <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 sm:p-4 flex items-center justify-between gap-4 flex-wrap">
            <div className="space-y-1 min-w-0">
              <div className="text-[11px] text-slate-400 tracking-wide">
                {isOpen
                  ? lang === 'id'
                    ? 'Entry → Harga Sekarang'
                    : 'Entry → Spot Price'
                  : 'Entry → Exit'}
              </div>
              <div className="text-sm sm:text-base font-bold font-mono-num tabular-nums text-[#F8FAFC]">
                {sig.entryRange}
                {isOpen
                  ? sig.currentPrice
                    ? ` → ${sig.currentPrice}`
                    : ''
                  : sig.exitPriceUsed !== null && sig.exitPriceUsed !== undefined
                  ? ` → ${Number(sig.exitPriceUsed).toFixed(dec)}`
                  : ''}
              </div>
            </div>

            <div className="text-right">
              <div className="text-[11px] text-slate-400 tracking-wide">
                {isOpen
                  ? lang === 'id'
                    ? 'P/L Berjalan'
                    : 'Running P/L'
                  : `${lang === 'id' ? 'Hasil Realisasi' : 'Realized P/L'}${
                      sig.realizedTargetLabel ? ` (${sig.realizedTargetLabel})` : ''
                    }`}
              </div>
              <div className="mt-0.5">
                {isOpen ? (
                  <SignalPnlDisplay
                    value={sig.runningPips}
                    instrument={sig.instrument}
                    pipUnit="pips"
                    pct={sig.runningPnlPct}
                    size="lg"
                    unavailableLabel="Unavailable"
                  />
                ) : (
                  <SignalPnlDisplay
                    value={sig.realizedPips}
                    instrument={sig.instrument}
                    pipUnit="pips"
                    pct={sig.realizedPnlPct}
                    size="lg"
                    unavailableLabel={sig.status === 'expired' ? '—' : 'Unavailable'}
                  />
                )}
              </div>
            </div>
          </div>

          {/* Complete Timestamp Breakdown (Always visible immediately) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono-num tabular-nums">
            <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
              <span className="text-slate-400 block text-[10px]">
                {lang === 'id' ? 'Waktu Dibuat' : 'Created'}
              </span>
              <span className="text-slate-200 font-semibold mt-0.5 block">
                {formatSignalDateTimeWib(sig.publishedAt)}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
              <span className="text-slate-400 block text-[10px]">
                {lang === 'id' ? 'Waktu Entry' : 'Entry Time'}
              </span>
              <span className="text-slate-200 font-semibold mt-0.5 block">
                {formatSignalDateTimeWib(entryTimeIso)}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
              <span className="text-slate-400 block text-[10px]">
                {lang === 'id' ? 'Waktu Ditutup' : 'Closed Time'}
              </span>
              <span className="text-slate-200 font-semibold mt-0.5 block">
                {sig.closedAt
                  ? formatSignalDateTimeWib(sig.closedAt)
                  : isOpen
                  ? lang === 'id'
                    ? 'Masih Berjalan'
                    : 'Running'
                  : '—'}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
              <span className="text-slate-400 block text-[10px]">
                {lang === 'id' ? 'Durasi' : 'Duration'}
              </span>
              <span className="text-slate-200 font-semibold mt-0.5 inline-flex items-center gap-1">
                <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                <span>{formatDurationWindow(sig.durationMinutes, sig.maxDurationMinutes, lang)}</span>
              </span>
            </div>
          </div>

          <SignalTimeline signal={sig} history={detail.history} lang={lang} />

          {/* Chart */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1" role="tablist" aria-label="Chart timeframe">
              {['M5', 'M15', 'M30', 'H1'].map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => void loadChartTf(tf)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold font-mono-num border transition-colors ${
                    chartTf === tf
                      ? 'bg-[#D4AF37]/15 border-[#D4AF37]/50 text-[#F3D97E]'
                      : 'bg-[#0B111C] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setChartExpanded((v) => !v)}
              aria-label={chartExpanded ? 'Tutup layar penuh' : 'Buka chart layar penuh'}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-800 bg-[#0B111C] text-[11px] font-semibold text-slate-300 hover:text-white"
            >
              {chartExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              {chartExpanded ? (lang === 'id' ? 'Kecilkan' : 'Minimize') : (lang === 'id' ? 'Layar penuh' : 'Fullscreen')}
            </button>
          </div>
          <div className={chartExpanded ? 'fixed inset-0 z-[80] bg-[#070B12] p-3 overflow-y-auto space-y-3' : ''}>
            {chartExpanded && (
              <div className="flex items-center justify-between gap-2 sticky top-0 bg-[#070B12] py-1 z-10">
                <span className="text-xs font-bold text-[#F8FAFC] font-mono-num">
                  {sig.instrument} ({chartTf})
                </span>
                <button
                  type="button"
                  onClick={() => setChartExpanded(false)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-700 text-[11px] font-semibold text-slate-200"
                >
                  <X className="w-3.5 h-3.5" /> {lang === 'id' ? 'Tutup' : 'Close'}
                </button>
              </div>
            )}
          {detail.loading || chartOverride?.loading ? (
            <div className="h-[280px] rounded-xl bg-[#0B111C] border border-slate-800 flex flex-col items-center justify-center gap-2">
              <div className="w-7 h-7 rounded-full border-2 border-[#D4AF37]/30 border-t-[#D4AF37] animate-spin" />
              <span className="text-xs text-slate-400">
                {lang === 'id' ? 'Memuat chart & level...' : 'Loading chart & levels...'}
              </span>
            </div>
          ) : (
            <TradingChart
              key={sig.id + chartTf}
              symbol={`${sig.instrument} (${chartTf})`}
              decimals={dec}
              candles={activeCandles}
              lineOverlays={detailLineOverlays}
              showVolume={true}
              available={activeCandles.length > 0}
              source={activeSource}
              reason={activeReason}
              height={chartExpanded ? 520 : 280}
              priceLines={detailPriceLines}
            />
          )}
          </div>

          <SignalConfluenceBreakdown signal={sig} lang={lang} />

          {/* Key Levels Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono-num tabular-nums">
            <div className="p-3 rounded-xl bg-[#111927] border border-slate-800/80">
              <div className="text-slate-400 text-[10px]">Entry Zone</div>
              <div className="text-[#F8FAFC] font-bold mt-0.5">{sig.entryRange}</div>
            </div>
            <div className="p-3 rounded-xl bg-[#111927] border border-slate-800/80">
              <div className="text-slate-400 text-[10px]">Stop Loss &amp; BE</div>
              <div className="text-[#EF4444] font-bold mt-0.5">{sig.stopLoss}</div>
              {sig.beActive && sig.effectiveStopLoss !== null && sig.effectiveStopLoss !== undefined ? (
                <div className="text-[10px] text-sky-300 font-semibold mt-0.5 flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3 shrink-0" />
                  <span>BE: {Number(sig.effectiveStopLoss).toFixed(dec)}</span>
                </div>
              ) : sig.beTriggerPrice !== null && sig.beTriggerPrice !== undefined ? (
                <div className="text-[10px] text-slate-400 mt-0.5">
                  Auto BE @ {Number(sig.beTriggerPrice).toFixed(dec)}
                </div>
              ) : null}
            </div>
            <div className="p-3 rounded-xl bg-[#111927] border border-slate-800/80">
              <div className="text-slate-400 text-[10px]">TP1 / TP2 / TP3</div>
              <div className="text-[#10B981] font-bold mt-0.5">
                {sig.tp1}
                {sig.tp2 ? ` / ${sig.tp2}` : ''}
                {sig.tp3 ? ` / ${sig.tp3}` : ''}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#111927] border border-slate-800/80">
              <div className="text-slate-400 text-[10px]">MFE / MAE / R:R</div>
              <div className="text-[#D4AF37] font-bold mt-0.5">
                +{Number(sig.mfeR || 0).toFixed(2)}R / -{Number(sig.maeR || 0).toFixed(2)}R ·{' '}
                {sig.riskReward}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#111927] border border-slate-800/80">
              <div className="text-slate-400 text-[10px]">
                {lang === 'id' ? 'Lot Konservatif' : 'Conservative Lot'}
              </div>
              <div className="text-[#F8FAFC] font-semibold text-[11px] mt-0.5">
                {sig.lotBasis || 'Estimasi (0.5%–1.0% Risk)'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#111927] border border-slate-800/80">
              <div className="text-slate-400 text-[10px]">
                {lang === 'id' ? 'Hasil Realisasi (R)' : 'Realized Return (R)'}
              </div>
              <div className="text-[#F8FAFC] font-bold mt-0.5">
                {sig.realizedR !== null && sig.realizedR !== undefined
                  ? `${Number(sig.realizedR) >= 0 ? '+' : ''}${Number(sig.realizedR).toFixed(2)}R`
                  : isOpen
                  ? lang === 'id'
                    ? 'Berjalan'
                    : 'Running'
                  : '—'}
              </div>
            </div>
          </div>

          {/* Technical Indicators */}
          {sig.indicatorsJson && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono-num tabular-nums">
              <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
                <span className="text-slate-400 block text-[10px]">RSI (14)</span>
                <span className="font-bold text-[#F8FAFC]">
                  {typeof ind.rsi14 === 'number' ? ind.rsi14.toFixed(2) : '—'}
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
                <span className="text-slate-400 block text-[10px]">ADX (14)</span>
                <span className="font-bold text-[#F8FAFC]">
                  {adxObj?.adx !== undefined ? Number(adxObj.adx).toFixed(2) : '—'}
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
                <span className="text-slate-400 block text-[10px]">ATR (14)</span>
                <span className="font-bold text-[#F8FAFC]">
                  {typeof ind.atr14 === 'number' ? ind.atr14.toFixed(dec) : '—'}
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
                <span className="text-slate-400 block text-[10px]">EMA 20 / EMA 50</span>
                <span className="font-bold text-[#F8FAFC]">
                  {typeof ind.ema20 === 'number' ? ind.ema20.toFixed(dec) : '—'} /{' '}
                  {typeof ind.ema50 === 'number' ? ind.ema50.toFixed(dec) : '—'}
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
                <span className="text-slate-400 block text-[10px]">MACD Hist</span>
                <span
                  className={`font-bold ${
                    (macdObj?.histogram ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                  }`}
                >
                  {macdObj?.histogram !== undefined
                    ? Number(macdObj.histogram).toFixed(dec <= 2 ? 2 : 4)
                    : '—'}
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#111927] border border-slate-800/80">
                <span className="text-slate-400 block text-[10px]">Stochastic (%K / %D)</span>
                <span className="font-bold text-[#F8FAFC]">
                  {stochObj?.k !== undefined ? Number(stochObj.k).toFixed(1) : '—'} /{' '}
                  {stochObj?.d !== undefined ? Number(stochObj.d).toFixed(1) : '—'}
                </span>
              </div>
            </div>
          )}

          {/* AI Audit */}
          {detAi && (
            <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-[#F8FAFC]">
                  <Bot className="w-4 h-4 text-[#D4AF37]" />
                  <span>{lang === 'id' ? 'Audit Validasi AI' : 'AI Validation Audit'}</span>
                  <span
                    className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                      getAiValidationBadgeStyle(detAi.aiValidation).cls
                    }`}
                  >
                    {getAiValidationBadgeStyle(detAi.aiValidation).label}
                  </span>
                </div>
                {(detAi.aiConfidenceScore !== null || (detAi.isAiGenerated && detAi.model)) && (
                  <span className="font-mono-num text-[11px] text-[#F3D97E]">
                    {detAi.isAiGenerated && detAi.model ? `${detAi.model}${detAi.aiConfidenceScore !== null ? ' · ' : ''}` : ''}
                    {detAi.aiConfidenceScore !== null ? `Confidence ${detAi.aiConfidenceScore}/100` : ''}
                  </span>
                )}
              </div>
              <p className="text-slate-300 leading-relaxed">{detAi.aiSummary}</p>
            </div>
          )}

          {/* Rationale */}
          <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 space-y-1.5 text-xs">
            <div className="font-semibold text-[#F8FAFC]">
              {lang === 'id' ? 'Analisis & Alasan Setup' : 'Trade Rationale'}
            </div>
            <p className="text-slate-300 leading-relaxed">{sig.analysis}</p>
            {sig.invalidationConditions && (
              <p className="text-[11px] text-[#EF4444]">
                {lang === 'id' ? 'Invalidasi: ' : 'Invalidation: '}
                {sig.invalidationConditions}
              </p>
            )}
          </div>

          {/* Lifecycle Audit Log */}
          {detail.history.length > 0 && (
            <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 space-y-2">
              <div className="text-xs font-semibold text-[#F8FAFC]">
                {lang === 'id' ? 'Riwayat Status' : 'Lifecycle Log'}
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto text-[11px]">
                {detail.history.map((h) => (
                  <div
                    key={h.id}
                    className="flex items-start justify-between gap-3 py-1 border-b border-slate-800/60 last:border-b-0"
                  >
                    <div className="min-w-0">
                      <span className="font-mono-num text-[#D4AF37] font-semibold uppercase mr-2">
                        {h.newStatus}
                      </span>
                      <span className="text-slate-300">{h.changeNote}</span>
                    </div>
                    <span className="text-slate-400 font-mono-num tabular-nums shrink-0">
                      {formatSignalDateTimeWib(h.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
