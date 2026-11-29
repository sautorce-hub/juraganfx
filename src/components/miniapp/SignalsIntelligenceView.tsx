import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Download,
  Lock,
  Minus,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { apiRequest, getUserSessionToken } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { LineSeriesOverlay, PriceLineOverlay, TradingChart } from '../TradingChart.tsx';
import {
  IndicatorOverlaySeriesDto,
  MarketFeedHealth,
  MiniAppView,
  TradingSignalItem,
} from './types.ts';

interface PerformanceStatsPayload {
  summary: {
    totalSignals: number;
    closedCount: number;
    activeCount: number;
    wins: number;
    losses: number;
    breakEvenCount?: number;
    expiredCount?: number;
    uncertainCount: number;
    winRatePct: number;
    tp1Hits?: number;
    tp2Hits?: number;
    tp3Hits?: number;
    tp1HitRatePct: number;
    tp2HitRatePct: number;
    tp3HitRatePct: number;
    avgRealizedR: number;
    avgRiskReward?: number;
    expectancyR: number;
    profitFactor: number;
    netHypotheticalR?: number;
    maxDrawdownR: number;
  };
  byPair?: Array<{
    pair: string;
    total: number;
    closed: number;
    active: number;
    wins: number;
    losses: number;
    breakEvens?: number;
    winRatePct: number;
    netR: number;
    avgR: number;
    profitFactor: number;
  }>;
  byTimeframe?: Array<{
    timeframe: string;
    total: number;
    closed: number;
    active: number;
    wins: number;
    losses: number;
    breakEvens?: number;
    winRatePct: number;
    netR: number;
    avgR: number;
    profitFactor: number;
  }>;
  signals: TradingSignalItem[];
  methodologyNote?: string;
}

interface WaitSetupItem {
  symbol: string;
  timeframe: string;
  decision: string;
  confidenceScore: number;
  price: string | null;
  trend: string;
  reasons: string[];
  waitReasons: string[];
  scannedAt: string;
}

function fmtStatusLabel(
  status: string,
  opts?: { displayStatus?: string | null; closedAt?: string | null; beActive?: boolean }
): { label: string; cls: string } {
  const resolved = (opts?.displayStatus || '').toUpperCase();
  if (resolved) {
    if (resolved === 'TP HIT') return { label: 'TP HIT', cls: 'text-[#10B981]' };
    if (resolved === 'SL HIT') return { label: 'SL HIT', cls: 'text-[#EF4444]' };
    if (resolved === 'BE CLOSED') return { label: 'BE CLOSED', cls: 'text-sky-300' };
    if (resolved === 'EXPIRED') return { label: 'EXPIRED', cls: 'text-[#94A3B8]' };
    if (resolved === 'BE ACTIVE') return { label: 'BE ACTIVE', cls: 'text-sky-300' };
    if (resolved === 'TP1') return { label: 'TP1', cls: 'text-[#34D399]' };
    if (resolved === 'TP2') return { label: 'TP2', cls: 'text-[#10B981]' };
    if (resolved === 'RUNNING') return { label: 'RUNNING', cls: 'text-[#D4AF37]' };
  }

  if (opts?.closedAt && ['active', 'pending_entry', 'be_active'].includes(status)) {
    return { label: 'CLOSED', cls: 'text-sky-300' };
  }

  switch (status) {
    case 'tp3_reached':
      return { label: 'TP HIT', cls: 'text-[#10B981]' };
    case 'tp2_reached':
      return { label: opts?.closedAt ? 'TP HIT' : 'TP2', cls: 'text-[#34D399]' };
    case 'tp1_reached':
      return { label: opts?.closedAt ? 'TP HIT' : 'TP1', cls: 'text-[#6EE7B7]' };
    case 'be_active':
      return { label: 'BE ACTIVE', cls: 'text-sky-300' };
    case 'break_even':
      return { label: 'BE CLOSED', cls: 'text-sky-300' };
    case 'sl_reached':
      return { label: 'SL HIT', cls: 'text-[#EF4444]' };
    case 'expired':
      return { label: 'EXPIRED', cls: 'text-[#94A3B8]' };
    case 'closed':
      return { label: 'CLOSED', cls: 'text-sky-300' };
    case 'outcome_uncertain':
      return { label: 'UNCERTAIN', cls: 'text-amber-400' };
    case 'pending_entry':
      return { label: 'PENDING', cls: 'text-[#F3D97E]' };
    case 'active':
      return opts?.beActive
        ? { label: 'BE ACTIVE', cls: 'text-sky-300' }
        : { label: 'RUNNING', cls: 'text-[#D4AF37]' };
    default:
      return { label: status.toUpperCase(), cls: 'text-[#D4AF37]' };
  }
}

function fmtSignedPips(val?: number | null, instrument?: string | null): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const unit = instrument && instrument.toUpperCase().includes('BTC') ? 'pts' : 'pips';
  return `${val >= 0 ? '+' : ''}${val.toFixed(1)} ${unit}`;
}

function fmtSignedPct(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function fmtSignedUsd(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val).toFixed(2);
  return `${val >= 0 ? '+' : '-'}$${abs}`;
}

function fmtDurationWindow(durationMinutes?: number | null, maxDurationMinutes?: number | null, lang: Lang = 'id'): string {
  const mins = Math.max(0, Math.round(durationMinutes ?? 0));
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  const elapsedStr = hrs > 0 ? `${hrs}${lang === 'id' ? 'j' : 'h'} ${rem}m` : `${rem}m`;
  if (!maxDurationMinutes) return elapsedStr;
  const maxHrs = Math.round(maxDurationMinutes / 60);
  return `${elapsedStr} / ${maxHrs}${lang === 'id' ? 'j' : 'h'}`;
}

export function SignalsIntelligenceView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [subTab, setSubTab] = useState<'feed' | 'performance'>('feed');
  const [feedBucket, setFeedBucket] = useState<'all' | 'active' | 'recent' | 'closed'>('all');
  const [signals, setSignals] = useState<TradingSignalItem[]>([]);
  const [waitSetups, setWaitSetups] = useState<WaitSetupItem[]>([]);
  const [marketHealth, setMarketHealth] = useState<MarketFeedHealth | null>(null);
  const [availableInstruments, setAvailableInstruments] = useState<string[]>([]);
  const [vipSignalAccess, setVipSignalAccess] = useState(false);
  const [effectiveTier, setEffectiveTier] = useState('bronze');
  const [statusFilter, setStatusFilter] = useState('all');
  const [instrumentFilter, setInstrumentFilter] = useState('all');
  const [timeframeFilter, setTimeframeFilter] = useState('all');
  const [loadingFeed, setLoadingFeed] = useState(false);

  const [perf, setPerf] = useState<PerformanceStatsPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [detailSignal, setDetailSignal] = useState<{
    signal: TradingSignalItem;
    decimals: number;
    candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume?: number }>;
    overlays: IndicatorOverlaySeriesDto | null;
    source: string;
    history: Array<{ id: number; newStatus: string; changeNote: string; createdAt: string }>;
  } | null>(null);

  const loadSignals = async () => {
    setLoadingFeed(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (instrumentFilter !== 'all') params.set('instrument', instrumentFilter);
      if (timeframeFilter !== 'all') params.set('timeframe', timeframeFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (feedBucket !== 'all' && statusFilter === 'all') params.set('bucket', feedBucket);

      const [res, perfRes] = await Promise.all([
        apiRequest<{
          signals: TradingSignalItem[];
          waitSetups?: WaitSetupItem[];
          marketHealth?: MarketFeedHealth;
          availableInstruments?: string[];
          vipSignalAccess: boolean;
          effectiveTier?: string;
        }>(`/api/signals?${params.toString()}`),
        apiRequest<PerformanceStatsPayload>(`/api/signals/performance?${params.toString()}`).catch(() => null),
      ]);

      setSignals(res.signals || []);
      setWaitSetups(res.waitSetups || []);
      setMarketHealth(res.marketHealth || null);
      if (res.availableInstruments?.length) setAvailableInstruments(res.availableInstruments);
      setVipSignalAccess(Boolean(res.vipSignalAccess));
      setEffectiveTier(res.effectiveTier || 'bronze');
      if (perfRes) setPerf(perfRes);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Signals locked');
    } finally {
      setLoadingFeed(false);
    }
  };

  const loadPerformance = async () => {
    setErrorMsg(null);
    const params = new URLSearchParams();
    if (instrumentFilter !== 'all') params.set('instrument', instrumentFilter);
    if (timeframeFilter !== 'all') params.set('timeframe', timeframeFilter);
    const res = await apiRequest<PerformanceStatsPayload>(`/api/signals/performance?${params.toString()}`);
    setPerf(res);
  };

  useEffect(() => {
    loadSignals();
  }, [instrumentFilter, timeframeFilter, statusFilter, feedBucket]);

  useEffect(() => {
    if (subTab !== 'feed') return;
    const timer = setInterval(() => {
      loadSignals();
    }, 15_000);
    return () => clearInterval(timer);
  }, [subTab, instrumentFilter, timeframeFilter, statusFilter, feedBucket]);

  useEffect(() => {
    if (subTab === 'performance') {
      loadPerformance().catch((err) => {
        setErrorMsg(err instanceof Error ? err.message : 'Performance locked');
      });
    }
  }, [subTab, instrumentFilter, timeframeFilter]);

  const openSignalDetail = async (sig: TradingSignalItem) => {
    if (sig.locked) return;
    const [chartRes, histRes] = await Promise.all([
      apiRequest<{
        signal: TradingSignalItem;
        decimals?: number;
        source?: string;
        overlays?: IndicatorOverlaySeriesDto | null;
        candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume?: number }>;
      }>(`/api/signals/${sig.id}/chart`).catch(() => ({
        signal: sig,
        decimals: sig.decimals ?? 2,
        source: 'Stored OHLCV',
        overlays: null,
        candles: [],
      })),
      apiRequest<{ history: Array<{ id: number; newStatus: string; changeNote: string; createdAt: string }> }>(
        `/api/signals/${sig.id}/history`
      ).catch(() => ({ history: [] })),
    ]);
    const indDec =
      typeof (chartRes.signal?.indicatorsJson as { decimals?: unknown } | null)?.decimals === 'number'
        ? Number((chartRes.signal?.indicatorsJson as { decimals: number }).decimals)
        : undefined;
    setDetailSignal({
      signal: chartRes.signal || sig,
      decimals: chartRes.decimals ?? sig.decimals ?? indDec ?? 2,
      candles: chartRes.candles || [],
      overlays: chartRes.overlays || null,
      source: chartRes.source || 'Verified OHLCV',
      history: histRes.history || [],
    });
  };

  const exportCsv = async () => {
    const token = getUserSessionToken();
    const res = await fetch('/api/signals/performance?format=csv', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'juraganfx-signal-performance.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const detailLineOverlays = useMemo<LineSeriesOverlay[]>(() => {
    if (!detailSignal?.overlays) return [];
    const ov = detailSignal.overlays;
    const out: LineSeriesOverlay[] = [];
    if (ov.ema20?.length) out.push({ id: 'ema20', label: 'EMA 20', color: '#38BDF8', lineWidth: 2, data: ov.ema20 });
    if (ov.ema50?.length) out.push({ id: 'ema50', label: 'EMA 50', color: '#F59E0B', lineWidth: 2, data: ov.ema50 });
    if (ov.ema200?.length) out.push({ id: 'ema200', label: 'EMA 200', color: '#A855F7', lineWidth: 1, data: ov.ema200 });
    if (ov.bbUpper?.length) {
      out.push({ id: 'bbU', label: 'BB Upper', color: 'rgba(148,163,184,0.5)', lineWidth: 1, dashed: true, data: ov.bbUpper });
      out.push({ id: 'bbL', label: 'BB Lower', color: 'rgba(148,163,184,0.5)', lineWidth: 1, dashed: true, data: ov.bbLower });
    }
    return out;
  }, [detailSignal]);

  const detailPriceLines = useMemo<PriceLineOverlay[]>(() => {
    if (!detailSignal) return [];
    const sig = detailSignal.signal;
    const lines: PriceLineOverlay[] = [];
    const entryMin = sig.entryMin ? Number(sig.entryMin) : null;
    const entryMax = sig.entryMax ? Number(sig.entryMax) : null;
    if (entryMin) {
      lines.push({
        price: entryMax ? (entryMin + entryMax) / 2 : entryMin,
        color: '#D4AF37',
        title: `ENTRY`,
      });
    }
    if (sig.stopLossNum) lines.push({ price: Number(sig.stopLossNum), color: '#EF4444', title: 'SL' });
    if (sig.tp1Num) lines.push({ price: Number(sig.tp1Num), color: '#10B981', title: 'TP1' });
    if (sig.tp2Num) lines.push({ price: Number(sig.tp2Num), color: '#34D399', title: 'TP2', dashed: true });
    if (sig.tp3Num) lines.push({ price: Number(sig.tp3Num), color: '#38BDF8', title: 'TP3', dashed: true });
    const lvls = (sig.supportingLevelsJson || {}) as { supports?: number[]; resistances?: number[] };
    if (Array.isArray(lvls.supports) && lvls.supports.length > 0) {
      lines.push({ price: lvls.supports[lvls.supports.length - 1], color: 'rgba(16,185,129,0.55)', title: 'SUP', dashed: true });
    }
    if (Array.isArray(lvls.resistances) && lvls.resistances.length > 0) {
      lines.push({ price: lvls.resistances[lvls.resistances.length - 1], color: 'rgba(239,68,68,0.55)', title: 'RES', dashed: true });
    }
    return lines;
  }, [detailSignal]);

  const instruments = [
    'all',
    ...(availableInstruments.length > 0 ? availableInstruments : ['XAU/USD', 'BTC/USD']),
  ];
  const timeframes = ['all', 'M5', 'M15', 'M30', 'H1'];

  return (
    <div className="space-y-4">
      {/* Compliance Disclaimer & Real-Time Market Connection Strip */}
      <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5 text-xs flex flex-wrap items-center justify-between gap-2.5">
        <span className="text-[#94A3B8] leading-relaxed max-w-xl">
          {lang === 'id'
            ? 'Sinyal kuantitatif berbasis data OHLCV tervalidasi (riset & edukasi, bukan saran finansial). Tidak ada sinyal dipaksakan saat kondisi WAIT.'
            : 'Quantitative signals derived strictly from validated OHLCV data (educational research only). No trades forced during WAIT regimes.'}
        </span>
        <div className="flex items-center gap-3 font-mono-num tabular-nums">
          {marketHealth && (
            <span
              className={`inline-flex items-center gap-1 font-semibold ${
                marketHealth.connectionStatus === 'connected'
                  ? 'text-[#10B981]'
                  : marketHealth.connectionStatus === 'degraded'
                  ? 'text-[#F59E0B]'
                  : 'text-[#EF4444]'
              }`}
            >
              {marketHealth.connectionStatus === 'unavailable' ? (
                <WifiOff className="w-3.5 h-3.5" />
              ) : (
                <Wifi className="w-3.5 h-3.5" />
              )}
              <span>
                {marketHealth.connectionStatus === 'connected'
                  ? 'Feed Live'
                  : marketHealth.connectionStatus === 'degraded'
                  ? 'Feed Delayed'
                  : 'Feed Offline'}
              </span>
            </span>
          )}
          {marketHealth?.lastUpdatedAt && (
            <span className="text-[#94A3B8] inline-flex items-center gap-1 text-[11px]">
              <Clock className="w-3 h-3" />
              {new Date(marketHealth.lastUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
          <span className="font-bold text-[#F3D97E] uppercase">
            {effectiveTier} {vipSignalAccess ? '· VIP' : ''}
          </span>
        </div>
      </div>

      {/* Primary View Switcher */}
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#0B111C] border border-slate-800">
        <button
          onClick={() => setSubTab('feed')}
          className={`min-h-[42px] py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            subTab === 'feed' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
          }`}
        >
          <TrendingUp className="w-4 h-4" />
          <span>{lang === 'id' ? 'Feed Sinyal Profesional' : 'Professional Signal Feed'}</span>
        </button>
        <button
          onClick={() => setSubTab('performance')}
          className={`min-h-[42px] py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
            subTab === 'performance' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          <span>{lang === 'id' ? 'Performa & Riwayat (VIP Analytics)' : 'Performance & Analytics'}</span>
        </button>
      </div>

      {/* Pair & Timeframe Filter Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {instruments.map((inst) => (
            <button
              key={inst}
              onClick={() => setInstrumentFilter(inst)}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                instrumentFilter === inst
                  ? 'bg-[#D4AF37] text-[#080D15]'
                  : 'bg-[#131C2B] border border-slate-800 text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              {inst === 'all' ? (lang === 'id' ? 'Semua Pair' : 'All Pairs') : inst}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          {timeframes.map((tf) => (
            <button
              key={tf}
              onClick={() => setTimeframeFilter(tf)}
              className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-mono-num font-bold transition-colors ${
                timeframeFilter === tf
                  ? 'bg-sky-400 text-[#080D15]'
                  : 'bg-[#0B111C] border border-slate-800 text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              {tf === 'all' ? 'ALL TF' : tf}
            </button>
          ))}
          <button
            onClick={() => (subTab === 'feed' ? loadSignals() : loadPerformance())}
            className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#0B111C] border border-slate-800 text-[#94A3B8] hover:text-[#F8FAFC]"
            aria-label="Refresh signals"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingFeed ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-6 text-center space-y-2.5 text-xs">
          <Lock className="w-5 h-5 text-[#D4AF37] mx-auto" />
          <div className="font-bold text-[#F8FAFC]">{lang === 'id' ? 'Sinyal Terkunci' : 'Signals Locked'}</div>
          <p className="text-[#94A3B8]">{errorMsg}</p>
          {onNavigate && (
            <button
              onClick={() => onNavigate('onboarding')}
              className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold"
            >
              {lang === 'id' ? 'Aktivasi Keanggotaan IB' : 'Activate IB Membership'}
            </button>
          )}
        </div>
      )}

      {!errorMsg && subTab === 'feed' && (
        <>
          {/* Bucket Tabs: Active / Recent / Closed / History (All) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              {[
                { key: 'all', label: lang === 'id' ? 'Semua Riwayat' : 'Signal History' },
                { key: 'active', label: lang === 'id' ? 'Sinyal Aktif' : 'Active Signals' },
                { key: 'recent', label: lang === 'id' ? 'Terbaru' : 'Recent Signals' },
                { key: 'closed', label: lang === 'id' ? 'Sinyal Selesai' : 'Closed Signals' },
              ].map((b) => (
                <button
                  key={b.key}
                  onClick={() => {
                    setFeedBucket(b.key as typeof feedBucket);
                    setStatusFilter('all');
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                    feedBucket === b.key && statusFilter === 'all'
                      ? 'bg-slate-200 text-[#080D15]'
                      : 'bg-[#0B111C] border border-slate-800 text-[#94A3B8] hover:text-[#F8FAFC]'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg bg-[#0B111C] border border-slate-800 px-2.5 py-1.5 text-xs text-[#CBD5E1]"
              aria-label="Filter by outcome status"
            >
              <option value="all">{lang === 'id' ? 'Semua Status' : 'All Statuses'}</option>
              <option value="active">RUNNING</option>
              <option value="be_active">BE ACTIVE</option>
              <option value="tp1_reached">TP1</option>
              <option value="tp2_reached">TP2</option>
              <option value="tp3_reached">TP HIT</option>
              <option value="sl_reached">SL HIT</option>
              <option value="break_even">BE CLOSED</option>
              <option value="expired">EXPIRED</option>
            </select>
          </div>

          {perf && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono-num tabular-nums">
              <div className="rounded-xl bg-[#0B111C] border border-slate-800 px-3 py-2">
                <div className="text-[10px] text-[#64748B] font-sans">Win Rate (Settled)</div>
                <div className="text-sm font-extrabold text-[#10B981]">
                  {perf.summary.winRatePct.toFixed(1)}%
                </div>
              </div>
              <div className="rounded-xl bg-[#0B111C] border border-slate-800 px-3 py-2">
                <div className="text-[10px] text-[#64748B] font-sans">W / L · BE / Exp</div>
                <div className="text-sm font-extrabold text-[#F8FAFC]">
                  {perf.summary.wins}W / {perf.summary.losses}L · {perf.summary.breakEvenCount ?? 0} BE · {perf.summary.expiredCount ?? 0} Exp
                </div>
              </div>
              <div className="rounded-xl bg-[#0B111C] border border-slate-800 px-3 py-2">
                <div className="text-[10px] text-[#64748B] font-sans">Sinyal Running</div>
                <div className="text-sm font-extrabold text-[#D4AF37]">
                  {perf.summary.activeCount} Aktif
                </div>
              </div>
              <div className="rounded-xl bg-[#0B111C] border border-slate-800 px-3 py-2">
                <div className="text-[10px] text-[#64748B] font-sans">Net Realized R</div>
                <div
                  className={`text-sm font-extrabold ${
                    (perf.summary.netHypotheticalR ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                  }`}
                >
                  {(perf.summary.netHypotheticalR ?? 0) >= 0 ? '+' : ''}
                  {(perf.summary.netHypotheticalR ?? 0).toFixed(2)}R
                </div>
              </div>
            </div>
          )}

          {signals.length === 0 ? (
            <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-8 text-center space-y-2 text-xs text-[#94A3B8]">
              <ShieldAlert className="w-6 h-6 text-[#D4AF37] mx-auto" />
              <div className="font-bold text-[#F8FAFC]">
                {lang === 'id' ? 'Belum Ada Sinyal Aktif di Filter Ini' : 'No Matching Signals'}
              </div>
              <p className="max-w-md mx-auto">
                {lang === 'id'
                  ? 'Engine menerapkan filter konfluensi ketat dan menampilkan WAIT / NO TRADE saat struktur pasar belum memenuhi syarat.'
                  : 'Signal engine enforces strict multi-indicator confluence and flags WAIT / NO TRADE when market alignment is weak.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {signals.map((s) => {
                const stMeta = fmtStatusLabel(s.status, {
                  displayStatus: s.displayStatus,
                  closedAt: s.closedAt,
                  beActive: s.beActive,
                });
                const strength = s.trendStrengthJson;
                const reasons = Array.isArray(s.confidenceReasonsJson) ? s.confidenceReasonsJson : [];
                const dec = s.decimals ?? 2;
                const isRunningOpen =
                  !s.closedAt &&
                  ['active', 'be_active', 'tp1_reached', 'tp2_reached'].includes(s.status);
                return (
                  <div
                    key={s.id}
                    onClick={() => openSignalDetail(s)}
                    className={`rounded-2xl p-4 space-y-3 text-xs transition-colors border ${
                      s.locked
                        ? 'bg-[#0B111C] border-slate-800'
                        : 'bg-[#0B111C] border-slate-700/80 hover:border-[#D4AF37]/70 cursor-pointer'
                    }`}
                  >
                    {/* Top Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-bold text-[#F8FAFC] flex items-center gap-2 flex-wrap">
                        <span>{s.instrument}</span>
                        <span
                          className={`inline-flex items-center gap-0.5 font-extrabold ${
                            s.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'
                          }`}
                        >
                          {s.direction === 'BUY' ? (
                            <ArrowUpRight className="w-4 h-4" />
                          ) : (
                            <ArrowDownRight className="w-4 h-4" />
                          )}
                          {s.direction}
                        </span>
                        <span className="text-xs font-mono-num text-sky-300">{s.timeframe}</span>
                        {s.strategyCode && (
                          <span className="text-[11px] font-normal text-[#94A3B8]">· {s.strategyCode}</span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 font-mono-num tabular-nums">
                        <span className={`font-extrabold ${stMeta.cls}`}>{stMeta.label}</span>
                        {s.confluenceScore ? (
                          <span className="text-[#F8FAFC] font-bold">
                            Conf <span className="text-[#F3D97E]">{s.confluenceScore}%</span>
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {s.locked ? (
                      <div className="rounded-xl bg-[#080D15] border border-[#D4AF37]/40 p-3.5 space-y-2.5">
                        <div className="flex items-center gap-2 text-[#F3D97E] font-semibold">
                          <Lock className="w-4 h-4 shrink-0" />
                          <span>
                            {lang === 'id'
                              ? `Membutuhkan ${(s.minMembershipTier || 'gold').toUpperCase()} VIP`
                              : `Requires ${(s.minMembershipTier || 'gold').toUpperCase()} VIP`}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#94A3B8]">{s.analysis}</p>
                        {onNavigate && (
                          <div className="flex gap-2">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onNavigate('vip');
                              }}
                              className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#080D15] text-[11px] font-bold"
                            >
                              {lang === 'id' ? 'Lihat Tier VIP' : 'View VIP Tiers'}
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onNavigate('rewards');
                              }}
                              className="px-3 py-1.5 rounded-lg bg-[#17212F] border border-[#D4AF37]/40 text-[#F3D97E] text-[11px] font-semibold"
                            >
                              {lang === 'id' ? 'Tukar Voucher' : 'Redeem Pass'}
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        {/* Live Market Price & Running / Realized P/L Telemetry Strip */}
                        <div className="rounded-xl bg-[#080D15] border border-slate-800/90 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono-num tabular-nums">
                          <div>
                            <span className="text-[#64748B] block text-[10px] font-sans">
                              {lang === 'id' ? 'Harga Entry' : 'Entry Price'}
                            </span>
                            <span className="text-[#F8FAFC] font-bold">
                              {s.entryRange}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px] font-sans">
                              {lang === 'id' ? 'Harga Sekarang (Market)' : 'Current Market Price'}
                            </span>
                            {s.currentPrice ? (
                              <div>
                                <span className="text-sky-300 font-bold">{s.currentPrice}</span>
                                {s.currentPriceSource && (
                                  <span className="block text-[9px] text-[#64748B] font-sans truncate">
                                    {s.currentPriceSource}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-[#94A3B8] text-[11px] font-sans">
                                {lang === 'id' ? 'Feed belum tersedia' : 'Unavailable'}
                              </span>
                            )}
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px] font-sans">
                              {lang === 'id' ? 'P/L Berjalan (1.00 lot)' : 'Running P/L (1.00 lot)'}
                            </span>
                            {isRunningOpen && s.runningPips !== null && s.runningPips !== undefined ? (
                              <div className={s.runningPips >= 0 ? 'text-[#10B981] font-bold' : 'text-[#EF4444] font-bold'}>
                                <span>
                                  {fmtSignedPips(s.runningPips, s.instrument)} ({fmtSignedPct(s.runningPnlPct)})
                                </span>
                                <span className="block text-[11px]">{fmtSignedUsd(s.runningUsd)}</span>
                              </div>
                            ) : (
                              <span className="text-[#64748B] text-[11px] font-sans">
                                {isRunningOpen
                                  ? lang === 'id'
                                    ? 'Menunggu quote live'
                                    : 'Awaiting quote'
                                  : '—'}
                              </span>
                            )}
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px] font-sans">
                              {s.realizedTargetLabel
                                ? `Hasil (${s.realizedTargetLabel})`
                                : lang === 'id'
                                ? 'Hasil Terealisasi'
                                : 'Realized Outcome'}
                            </span>
                            {s.realizedPips !== null && s.realizedPips !== undefined ? (
                              <div
                                className={
                                  s.realizedPips > 0
                                    ? 'text-[#10B981] font-bold'
                                    : s.realizedPips < 0
                                    ? 'text-[#EF4444] font-bold'
                                    : 'text-sky-300 font-bold'
                                }
                              >
                                <span>
                                  {fmtSignedPips(s.realizedPips, s.instrument)} ({fmtSignedPct(s.realizedPnlPct)})
                                </span>
                                <span className="block text-[11px]">
                                  {fmtSignedUsd(s.realizedUsd)} ·{' '}
                                  {s.realizedR !== null && s.realizedR !== undefined
                                    ? `${Number(s.realizedR).toFixed(2)}R`
                                    : '0.00R'}
                                </span>
                              </div>
                            ) : (
                              <span className="text-[#CBD5E1] text-[11px] font-sans">
                                {isRunningOpen
                                  ? lang === 'id'
                                    ? 'Berjalan'
                                    : 'Running'
                                  : stMeta.label}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Break-Even & System Monitoring Status Banner */}
                        {s.beActive && s.bePrice !== null && s.bePrice !== undefined ? (
                          <div className="rounded-lg bg-sky-500/10 border border-sky-400/30 px-3 py-2 text-[11px] text-sky-200 flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">
                              BE ACTIVE @ <span className="font-mono-num">{Number(s.bePrice).toFixed(dec)}</span> (+0.5R tercapai)
                            </span>
                            <span className="text-[10px] text-sky-300/85">
                              {lang === 'id'
                                ? 'Level BE dipantau sistem (bukan eksekusi otomatis API broker)'
                                : 'System-monitored BE level (not moved on broker API)'}
                            </span>
                          </div>
                        ) : isRunningOpen && s.beTriggerPrice !== null && s.beTriggerPrice !== undefined ? (
                          <div className="rounded-lg bg-[#080D15] border border-slate-800 px-3 py-1.5 text-[11px] text-[#94A3B8] flex flex-wrap items-center justify-between gap-2">
                            <span>
                              Auto BE @ Entry{' '}
                              <span className="font-mono-num text-[#CBD5E1]">
                                {s.entryPriceUsed !== null && s.entryPriceUsed !== undefined
                                  ? Number(s.entryPriceUsed).toFixed(dec)
                                  : s.entryRange}
                              </span>{' '}
                              {lang === 'id' ? 'saat +0.5R' : 'at +0.5R'} (
                              <span className="font-mono-num text-sky-300">
                                {Number(s.beTriggerPrice).toFixed(dec)}
                              </span>
                              )
                            </span>
                            <span className="text-[10px] text-[#64748B]">
                              {lang === 'id'
                                ? 'Pantauan sistem (non-eksekusi broker)'
                                : 'System-monitored (no broker execution)'}
                            </span>
                          </div>
                        ) : null}

                        {/* Entry / SL / TP1 / TP2 / TP3 / R:R / Lot / Duration */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 pt-1 font-mono-num tabular-nums">
                          <div>
                            <span className="text-[#64748B] block text-[10px]">Stop Loss</span>
                            <span className="text-[#EF4444] font-bold">
                              {s.stopLoss}
                              {s.beActive && s.effectiveStopLoss !== null && s.effectiveStopLoss !== undefined && (
                                <span className="block text-[10px] text-sky-300 font-semibold">
                                  BE: {Number(s.effectiveStopLoss).toFixed(dec)}
                                </span>
                              )}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px]">TP 1 (+1R)</span>
                            <span className="text-[#10B981] font-bold">{s.tp1}</span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px]">TP 2 (+1.5R)</span>
                            <span className="text-[#34D399] font-semibold">{s.tp2 || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px]">TP 3 (+2R)</span>
                            <span className="text-sky-300 font-semibold">{s.tp3 || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px]">R:R Ratio</span>
                            <span className="text-[#D4AF37] font-bold">{s.riskReward}</span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px]">
                              {lang === 'id' ? 'Lot Konservatif' : 'Position Lot'}
                            </span>
                            <span className="text-[#F8FAFC] font-semibold text-[11px]">
                              {s.lotBasis || 'Estimasi'}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px]">
                              {lang === 'id' ? 'Durasi' : 'Duration'}
                            </span>
                            <span className="text-[#CBD5E1] font-semibold text-[11px]">
                              {fmtDurationWindow(s.durationMinutes, s.maxDurationMinutes, lang)}
                            </span>
                          </div>
                        </div>

                        {/* Confidence & Bullish/Bearish Strength Bar */}
                        {strength && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                            <div className="space-y-1">
                              <div className="flex justify-between text-[10px] font-mono-num text-[#94A3B8]">
                                <span>Confidence Meter</span>
                                <span className="text-[#F3D97E] font-bold">{s.confluenceScore ?? 0}%</span>
                              </div>
                              <div className="h-1.5 rounded-sm bg-slate-800 overflow-hidden">
                                <div
                                  className="h-full bg-[#D4AF37]"
                                  style={{ width: `${Math.min(100, s.confluenceScore ?? 0)}%` }}
                                />
                              </div>
                            </div>
                            <div className="space-y-1">
                              <div className="flex justify-between text-[10px] font-mono-num">
                                <span className="text-[#10B981]">Bull {strength.bullishPct}%</span>
                                <span className="text-[#94A3B8] truncate px-2">{strength.trendLabel}</span>
                                <span className="text-[#EF4444]">Bear {strength.bearishPct}%</span>
                              </div>
                              <div className="h-1.5 rounded-sm bg-[#EF4444]/80 overflow-hidden flex">
                                <div className="h-full bg-[#10B981]" style={{ width: `${strength.bullishPct}%` }} />
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Separated Snapshot Indicator Mini-Cells (RSI / ADX / ATR never touching) */}
                        {s.indicatorsJson && (
                          <div className="grid grid-cols-3 gap-2 pt-1 font-mono-num tabular-nums">
                            {(() => {
                              const ind = s.indicatorsJson as Record<string, unknown>;
                              const cardDec =
                                typeof ind.decimals === 'number' ? ind.decimals : (s.decimals ?? 2);
                              const adxVal =
                                (ind.adx14 as { adx?: number } | undefined)?.adx ??
                                (typeof ind.adx === 'number' ? ind.adx : null);
                              const rsiVal = typeof ind.rsi14 === 'number' ? ind.rsi14 : null;
                              const atrVal = typeof ind.atr14 === 'number' ? ind.atr14 : null;
                              return (
                                <>
                                  <div className="rounded-lg bg-[#080D15] border border-slate-800/80 px-2.5 py-1.5">
                                    <span className="text-[10px] text-[#64748B] block">RSI (14)</span>
                                    <span className="text-[12px] font-bold text-[#F8FAFC]">
                                      {rsiVal !== null ? rsiVal.toFixed(2) : '—'}
                                    </span>
                                  </div>
                                  <div className="rounded-lg bg-[#080D15] border border-slate-800/80 px-2.5 py-1.5">
                                    <span className="text-[10px] text-[#64748B] block">ADX (14)</span>
                                    <span className="text-[12px] font-bold text-[#F8FAFC]">
                                      {adxVal !== null ? Number(adxVal).toFixed(2) : '—'}
                                    </span>
                                  </div>
                                  <div className="rounded-lg bg-[#080D15] border border-slate-800/80 px-2.5 py-1.5">
                                    <span className="text-[10px] text-[#64748B] block">ATR (14)</span>
                                    <span className="text-[12px] font-bold text-[#F8FAFC]">
                                      {atrVal !== null ? atrVal.toFixed(cardDec) : '—'}
                                    </span>
                                  </div>
                                </>
                              );
                            })()}
                          </div>
                        )}

                        {reasons.length > 0 ? (
                          <ul className="space-y-1 text-[11px] text-[#CBD5E1] pt-1">
                            {reasons.slice(0, 3).map((r, i) => (
                              <li key={i} className="flex items-start gap-1.5">
                                <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                                <span>{r}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[#94A3B8] leading-relaxed">{s.analysis}</p>
                        )}

                        <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 text-[11px] text-[#94A3B8]">
                          <span className="font-mono-num tabular-nums">
                            {new Date(s.publishedAt).toLocaleString()} · Trend: {(s.marketTrend || '—').toUpperCase()}
                          </span>
                          <span className="text-[#D4AF37] font-semibold">
                            {lang === 'id' ? 'Lihat Chart & Indikator →' : 'Open Chart & Analysis →'}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Transparent WAIT / NO_TRADE Scanner Watch */}
          {waitSetups.length > 0 && (
            <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-[#F8FAFC]">
                  <Minus className="w-4 h-4 text-[#F3D97E]" />
                  <span>
                    {lang === 'id'
                      ? 'Pemantauan Pasar: WAIT / NO TRADE (Tidak Memaksakan Sinyal)'
                      : 'Market Regime Watch: WAIT / NO TRADE'}
                  </span>
                </div>
                <span className="text-[11px] font-mono-num text-[#94A3B8]">{waitSetups.length} setups</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {waitSetups.slice(0, 6).map((w) => (
                  <div
                    key={`${w.symbol}:${w.timeframe}`}
                    className="rounded-xl bg-[#080D15] border border-slate-800/90 p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between font-mono-num">
                      <span className="font-bold text-[#F8FAFC]">
                        {w.symbol} · <span className="text-sky-300">{w.timeframe}</span>
                      </span>
                      <span className="text-[11px] text-[#F3D97E] font-bold">
                        WAIT · Conf {w.confidenceScore}%
                      </span>
                    </div>
                    <p className="text-[11px] text-[#94A3B8]">
                      {w.waitReasons[0] || w.reasons[0] || 'Menunggu konfluensi indikator lebih kuat.'}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Diamond VIP Analytics & Performance Dashboard */}
      {!errorMsg && subTab === 'performance' && perf && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#F8FAFC]">
                {lang === 'id' ? 'Diamond VIP Signal Analytics' : 'Diamond VIP Signal Analytics'}
              </h3>
              <p className="text-[11px] text-[#94A3B8]">
                {perf.methodologyNote}
              </p>
            </div>
            <button
              onClick={exportCsv}
              className="px-3 py-1.5 rounded-lg bg-[#131C2B] border border-slate-700 text-xs font-semibold text-[#D4AF37] inline-flex items-center gap-1.5 shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          </div>

          {perf.summary.closedCount === 0 && perf.summary.activeCount > 0 && (
            <div className="rounded-xl bg-[#0B111C] border border-sky-400/30 p-3.5 text-xs text-[#CBD5E1] flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold text-[#F8FAFC]">
                  {lang === 'id'
                    ? `${perf.summary.activeCount} Sinyal Masih Aktif — Menunggu Penyelesaian`
                    : `${perf.summary.activeCount} Active Signal(s) Pending Settlement`}
                </div>
                <p className="text-[#94A3B8] mt-0.5">
                  {lang === 'id'
                    ? 'Win Rate, Profit Factor, dan Expectancy tetap 0.00% sampai ada sinyal yang benar-benar menyentuh TP atau SL secara valid.'
                    : 'Win Rate, Profit Factor, and Expectancy strictly remain 0.00% until signals reach valid TP or SL outcomes.'}
                </p>
              </div>
            </div>
          )}

          {/* Primary KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 tabular-nums">
            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Win Rate</div>
              <div className="text-xl font-extrabold font-mono-num text-[#10B981] mt-1">
                {perf.summary.winRatePct.toFixed(2)}%
              </div>
              <div className="text-[10px] text-[#64748B]">
                {perf.summary.wins}W / {perf.summary.losses}L · {perf.summary.breakEvenCount ?? 0} BE
              </div>
            </div>

            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Total Signals</div>
              <div className="text-xl font-extrabold font-mono-num text-[#F8FAFC] mt-1">
                {perf.summary.totalSignals}
              </div>
              <div className="text-[10px] text-[#64748B]">
                Active: {perf.summary.activeCount} · BE: {perf.summary.breakEvenCount ?? 0} · Exp: {perf.summary.expiredCount ?? 0}
              </div>
            </div>

            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Profit Factor</div>
              <div className="text-xl font-extrabold font-mono-num text-[#D4AF37] mt-1">
                {perf.summary.profitFactor.toFixed(2)}
              </div>
              <div className="text-[10px] text-[#64748B]">
                Net: {(perf.summary.netHypotheticalR ?? 0).toFixed(2)}R
              </div>
            </div>

            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Average R:R</div>
              <div className="text-xl font-extrabold font-mono-num text-sky-300 mt-1">
                1:{(perf.summary.avgRiskReward ?? 0).toFixed(2)}
              </div>
              <div className="text-[10px] text-[#64748B]">
                Avg Realized: {perf.summary.avgRealizedR.toFixed(2)}R
              </div>
            </div>

            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Expectancy</div>
              <div
                className={`text-xl font-extrabold font-mono-num mt-1 ${
                  perf.summary.expectancyR >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                {perf.summary.expectancyR >= 0 ? '+' : ''}
                {perf.summary.expectancyR.toFixed(2)}R
              </div>
              <div className="text-[10px] text-[#64748B]">Per settled trade</div>
            </div>

            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Max Drawdown</div>
              <div className="text-xl font-extrabold font-mono-num text-[#EF4444] mt-1">
                -{perf.summary.maxDrawdownR.toFixed(2)}R
              </div>
              <div className="text-[10px] text-[#64748B]">
                Uncertain: {perf.summary.uncertainCount}
              </div>
            </div>
          </div>

          {/* TP1 / TP2 / TP3 Achievement Bars */}
          <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3 text-xs">
            <div className="font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Pencapaian Target TP1 / TP2 / TP3' : 'Take Profit Achievement Breakdown'}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 font-mono-num tabular-nums">
              {[
                { label: 'TP1 Hit Rate', pct: perf.summary.tp1HitRatePct, hits: perf.summary.tp1Hits ?? 0, color: 'bg-[#10B981]' },
                { label: 'TP2 Hit Rate', pct: perf.summary.tp2HitRatePct, hits: perf.summary.tp2Hits ?? 0, color: 'bg-[#34D399]' },
                { label: 'TP3 Hit Rate', pct: perf.summary.tp3HitRatePct, hits: perf.summary.tp3Hits ?? 0, color: 'bg-sky-400' },
              ].map((row) => (
                <div key={row.label} className="space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[#94A3B8]">{row.label}</span>
                    <span className="font-bold text-[#F8FAFC]">
                      {row.pct.toFixed(2)}% ({row.hits})
                    </span>
                  </div>
                  <div className="h-2 rounded-sm bg-slate-800 overflow-hidden">
                    <div className={`h-full ${row.color}`} style={{ width: `${Math.min(100, row.pct)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Breakdown by Pair and by Timeframe */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
            <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-2.5 overflow-x-auto">
              <div className="font-bold text-[#F8FAFC]">
                {lang === 'id' ? 'Performa Berdasarkan Pair' : 'Performance by Pair'}
              </div>
              {perf.byPair && perf.byPair.length > 0 ? (
                <table className="w-full text-left border-collapse tabular-nums font-mono-num">
                  <thead>
                    <tr className="border-b border-slate-800 text-[10px] uppercase text-[#64748B]">
                      <th className="py-2 pr-2">Pair</th>
                      <th className="py-2 px-2 text-right">W / L</th>
                      <th className="py-2 px-2 text-right">Win %</th>
                      <th className="py-2 px-2 text-right">PF</th>
                      <th className="py-2 pl-2 text-right">Net R</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {perf.byPair.map((row) => (
                      <tr key={row.pair}>
                        <td className="py-2 pr-2 font-sans font-semibold text-[#F8FAFC]">{row.pair}</td>
                        <td className="py-2 px-2 text-right text-[#CBD5E1]">
                          {row.wins}W / {row.losses}L
                        </td>
                        <td className="py-2 px-2 text-right text-[#10B981] font-bold">{row.winRatePct.toFixed(2)}%</td>
                        <td className="py-2 px-2 text-right text-[#D4AF37]">{row.profitFactor.toFixed(2)}</td>
                        <td
                          className={`py-2 pl-2 text-right font-bold ${
                            row.netR >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                          }`}
                        >
                          {row.netR >= 0 ? '+' : ''}
                          {row.netR.toFixed(2)}R
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-[#64748B] py-3">No pair breakdown data yet.</p>
              )}
            </div>

            <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-2.5 overflow-x-auto">
              <div className="font-bold text-[#F8FAFC]">
                {lang === 'id' ? 'Performa Berdasarkan Timeframe' : 'Performance by Timeframe'}
              </div>
              {perf.byTimeframe && perf.byTimeframe.length > 0 ? (
                <table className="w-full text-left border-collapse tabular-nums font-mono-num">
                  <thead>
                    <tr className="border-b border-slate-800 text-[10px] uppercase text-[#64748B]">
                      <th className="py-2 pr-2">TF</th>
                      <th className="py-2 px-2 text-right">W / L</th>
                      <th className="py-2 px-2 text-right">Win %</th>
                      <th className="py-2 px-2 text-right">PF</th>
                      <th className="py-2 pl-2 text-right">Net R</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {perf.byTimeframe.map((row) => (
                      <tr key={row.timeframe}>
                        <td className="py-2 pr-2 font-bold text-sky-300">{row.timeframe}</td>
                        <td className="py-2 px-2 text-right text-[#CBD5E1]">
                          {row.wins}W / {row.losses}L
                        </td>
                        <td className="py-2 px-2 text-right text-[#10B981] font-bold">{row.winRatePct.toFixed(2)}%</td>
                        <td className="py-2 px-2 text-right text-[#D4AF37]">{row.profitFactor.toFixed(2)}</td>
                        <td
                          className={`py-2 pl-2 text-right font-bold ${
                            row.netR >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                          }`}
                        >
                          {row.netR >= 0 ? '+' : ''}
                          {row.netR.toFixed(2)}R
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-[#64748B] py-3">No timeframe breakdown data yet.</p>
              )}
            </div>
          </div>

          {/* Historical Execution Ledger */}
          <div className="rounded-2xl bg-[#0B111C] border border-slate-800 divide-y divide-slate-800/80 text-xs">
            <div className="px-4 py-3 font-bold text-[#F8FAFC] flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#D4AF37]" />
              <span>{lang === 'id' ? 'Riwayat Eksekusi Sinyal' : 'Signal Execution History'}</span>
            </div>
            {perf.signals.length === 0 ? (
              <p className="p-6 text-center text-[#94A3B8]">
                {lang === 'id' ? 'Belum ada riwayat sinyal untuk dihitung.' : 'No signal history recorded yet.'}
              </p>
            ) : (
              perf.signals.slice(0, 40).map((s) => {
                const stMeta = fmtStatusLabel(s.status, {
                  displayStatus: s.displayStatus,
                  closedAt: s.closedAt,
                  beActive: s.beActive,
                });
                return (
                  <div
                    key={s.id}
                    onClick={() => openSignalDetail(s)}
                    className="p-3.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-[#131C2B]/60 transition-colors"
                  >
                    <div>
                      <div className="font-semibold text-[#F8FAFC]">
                        {s.instrument} ·{' '}
                        <span className={s.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                          {s.direction}
                        </span>{' '}
                        · <span className="font-mono-num text-sky-300">{s.timeframe}</span>
                      </div>
                      <div className="text-[11px] text-[#94A3B8]">
                        {s.strategyCode || 'multi_indicator'} · {new Date(s.publishedAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="text-right font-mono-num tabular-nums">
                      <div className={`font-bold ${stMeta.cls}`}>{stMeta.label}</div>
                      <div className="text-[11px] text-[#94A3B8]">
                        {s.realizedPips !== null && s.realizedPips !== undefined
                          ? `${fmtSignedPips(s.realizedPips, s.instrument)} (${fmtSignedPct(s.realizedPnlPct)})`
                          : !s.closedAt && s.runningPips !== null && s.runningPips !== undefined
                          ? `${fmtSignedPips(s.runningPips, s.instrument)} (${fmtSignedPct(s.runningPnlPct)})`
                          : s.realizedR !== null && s.realizedR !== undefined
                          ? `R: ${Number(s.realizedR).toFixed(2)}R`
                          : s.closedAt
                          ? stMeta.label
                          : 'Running'}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Signal Detail & Candlestick Chart Modal */}
      {detailSignal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-3xl rounded-2xl bg-[#0E1522] border border-slate-700 p-5 space-y-4 max-h-[92dvh] overflow-y-auto">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#F8FAFC] flex items-center gap-2">
                  <span>{detailSignal.signal.instrument}</span>
                  <span
                    className={
                      detailSignal.signal.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'
                    }
                  >
                    {detailSignal.signal.direction}
                  </span>
                  <span className="font-mono-num text-sky-300">({detailSignal.signal.timeframe})</span>
                </h3>
                <div className="text-xs text-[#94A3B8]">
                  Strategy: {detailSignal.signal.strategyCode || 'multi_indicator'} · Confidence:{' '}
                  <strong className="text-[#F3D97E]">{detailSignal.signal.confluenceScore ?? '—'}/100</strong> ·
                  Trend: {(detailSignal.signal.marketTrend || '—').toUpperCase()}
                </div>
              </div>
              <button
                onClick={() => setDetailSignal(null)}
                className="p-2 rounded-lg text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <TradingChart
              symbol={`${detailSignal.signal.instrument} (${detailSignal.signal.timeframe})`}
              decimals={detailSignal.decimals}
              candles={detailSignal.candles}
              lineOverlays={detailLineOverlays}
              showVolume={true}
              available={detailSignal.candles.length > 0}
              source={detailSignal.source}
              height={300}
              priceLines={detailPriceLines}
            />

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono-num tabular-nums">
              <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#64748B] text-[10px]">Entry Zone</div>
                <div className="text-[#F8FAFC] font-bold">{detailSignal.signal.entryRange}</div>
              </div>
              <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#64748B] text-[10px]">Stop Loss &amp; BE</div>
                <div className="text-[#EF4444] font-bold">{detailSignal.signal.stopLoss}</div>
                {detailSignal.signal.beActive && detailSignal.signal.effectiveStopLoss !== null && detailSignal.signal.effectiveStopLoss !== undefined ? (
                  <div className="text-[10px] text-sky-300 font-semibold mt-0.5">
                    BE ACTIVE: {Number(detailSignal.signal.effectiveStopLoss).toFixed(detailSignal.decimals)} (Sistem)
                  </div>
                ) : detailSignal.signal.beTriggerPrice !== null && detailSignal.signal.beTriggerPrice !== undefined ? (
                  <div className="text-[10px] text-[#94A3B8] mt-0.5">
                    Auto BE @ +0.5R ({Number(detailSignal.signal.beTriggerPrice).toFixed(detailSignal.decimals)})
                  </div>
                ) : null}
              </div>
              <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#64748B] text-[10px]">Targets (TP1 / TP2 / TP3)</div>
                <div className="text-[#10B981] font-bold">
                  {detailSignal.signal.tp1}
                  {detailSignal.signal.tp2 ? ` / ${detailSignal.signal.tp2}` : ''}
                  {detailSignal.signal.tp3 ? ` / ${detailSignal.signal.tp3}` : ''}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#64748B] text-[10px]">MFE / MAE / R:R</div>
                <div className="text-[#D4AF37] font-bold">
                  +{Number(detailSignal.signal.mfeR || 0).toFixed(2)}R / -
                  {Number(detailSignal.signal.maeR || 0).toFixed(2)}R · {detailSignal.signal.riskReward}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#64748B] text-[10px]">
                  {lang === 'id' ? 'Lot Konservatif' : 'Conservative Lot'}
                </div>
                <div className="text-[#F8FAFC] font-bold text-[11px]">
                  {detailSignal.signal.lotBasis || 'Estimasi (0.5%–1.0% Risk)'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#64748B] text-[10px]">
                  {lang === 'id' ? 'Durasi / Batas' : 'Duration / Max'}
                </div>
                <div className="text-[#CBD5E1] font-bold">
                  {fmtDurationWindow(detailSignal.signal.durationMinutes, detailSignal.signal.maxDurationMinutes, lang)}
                </div>
              </div>
              {detailSignal.signal.currentPrice && (
                <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                  <div className="text-[#64748B] text-[10px]">Harga Sekarang</div>
                  <div className="text-sky-300 font-bold">{detailSignal.signal.currentPrice}</div>
                </div>
              )}
              {detailSignal.signal.runningPips !== null && detailSignal.signal.runningPips !== undefined && (
                <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                  <div className="text-[#64748B] text-[10px]">P/L Berjalan</div>
                  <div
                    className={
                      detailSignal.signal.runningPips >= 0 ? 'text-[#10B981] font-bold' : 'text-[#EF4444] font-bold'
                    }
                  >
                    {fmtSignedPips(detailSignal.signal.runningPips, detailSignal.signal.instrument)} ({fmtSignedUsd(detailSignal.signal.runningUsd)})
                  </div>
                </div>
              )}
              {detailSignal.signal.realizedPips !== null && detailSignal.signal.realizedPips !== undefined && (
                <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                  <div className="text-[#64748B] text-[10px]">
                    Hasil ({detailSignal.signal.realizedTargetLabel || 'HIT'})
                  </div>
                  <div
                    className={
                      detailSignal.signal.realizedPips > 0
                        ? 'text-[#10B981] font-bold'
                        : detailSignal.signal.realizedPips < 0
                        ? 'text-[#EF4444] font-bold'
                        : 'text-sky-300 font-bold'
                    }
                  >
                    {fmtSignedPips(detailSignal.signal.realizedPips, detailSignal.signal.instrument)} ({fmtSignedUsd(detailSignal.signal.realizedUsd)})
                  </div>
                </div>
              )}
            </div>

            {detailSignal.signal.indicatorsJson && (() => {
              const ind = detailSignal.signal.indicatorsJson as Record<string, unknown>;
              const sigDec = detailSignal.decimals ?? 2;
              const adxObj = ind.adx14 as { adx?: number; plusDi?: number; minusDi?: number } | undefined;
              const macdObj = ind.macd as { line?: number; signal?: number; histogram?: number } | undefined;
              const stochObj = ind.stochastic as { k?: number; d?: number; zone?: string } | undefined;
              return (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono-num tabular-nums">
                  <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                    <span className="text-[#64748B] block text-[10px]">RSI (14)</span>
                    <span className="font-bold text-[#F8FAFC]">
                      {typeof ind.rsi14 === 'number' ? ind.rsi14.toFixed(2) : '—'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                    <span className="text-[#64748B] block text-[10px]">ADX (14) · +DI / -DI</span>
                    <span className="font-bold text-[#F8FAFC]">
                      {adxObj?.adx !== undefined ? Number(adxObj.adx).toFixed(2) : '—'}
                      {adxObj?.plusDi !== undefined && adxObj?.minusDi !== undefined
                        ? ` (${Number(adxObj.plusDi).toFixed(1)} / ${Number(adxObj.minusDi).toFixed(1)})`
                        : ''}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                    <span className="text-[#64748B] block text-[10px]">ATR (14)</span>
                    <span className="font-bold text-[#F8FAFC]">
                      {typeof ind.atr14 === 'number' ? ind.atr14.toFixed(sigDec) : '—'}
                      {typeof ind.atrPct === 'number' ? ` (${ind.atrPct.toFixed(2)}%)` : ''}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                    <span className="text-[#64748B] block text-[10px]">EMA 20 / EMA 50</span>
                    <span className="font-bold text-[#F8FAFC]">
                      {typeof ind.ema20 === 'number' ? ind.ema20.toFixed(sigDec) : '—'} /{' '}
                      {typeof ind.ema50 === 'number' ? ind.ema50.toFixed(sigDec) : '—'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                    <span className="text-[#64748B] block text-[10px]">MACD Histogram</span>
                    <span
                      className={`font-bold ${
                        (macdObj?.histogram ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                      }`}
                    >
                      {macdObj?.histogram !== undefined
                        ? Number(macdObj.histogram).toFixed(sigDec <= 2 ? 2 : 4)
                        : '—'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                    <span className="text-[#64748B] block text-[10px]">Stochastic (%K / %D)</span>
                    <span className="font-bold text-[#F8FAFC]">
                      {stochObj?.k !== undefined ? Number(stochObj.k).toFixed(2) : '—'} /{' '}
                      {stochObj?.d !== undefined ? Number(stochObj.d).toFixed(2) : '—'}
                    </span>
                  </div>
                </div>
              );
            })()}

            <div className="space-y-1.5 text-xs">
              <div className="font-semibold text-[#F8FAFC]">Technical Rationale</div>
              {Array.isArray(detailSignal.signal.confidenceReasonsJson) &&
              detailSignal.signal.confidenceReasonsJson.length > 0 ? (
                <ul className="space-y-1 text-[#CBD5E1]">
                  {detailSignal.signal.confidenceReasonsJson.map((r, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                      <span>{r}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[#94A3B8] leading-relaxed">{detailSignal.signal.analysis}</p>
              )}
              {detailSignal.signal.invalidationConditions && (
                <p className="text-[#EF4444]/90 pt-1">
                  Invalidation: {detailSignal.signal.invalidationConditions}
                </p>
              )}
            </div>

            {detailSignal.history.length > 0 && (
              <div className="space-y-1.5 text-xs pt-2 border-t border-slate-800">
                <div className="font-semibold text-[#F8FAFC]">Lifecycle Audit Log</div>
                {detailSignal.history.map((h) => (
                  <div key={h.id} className="flex justify-between gap-2 text-[#94A3B8]">
                    <span>
                      <strong className="text-[#D4AF37] uppercase">{h.newStatus}</strong> — {h.changeNote}
                    </span>
                    <span className="shrink-0 font-mono-num">{new Date(h.createdAt).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
