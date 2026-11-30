import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  BellRing,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  Lock,
  Minus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { apiRequest, getUserSessionToken } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { LineSeriesOverlay, PriceLineOverlay, TradingChart } from '../TradingChart.tsx';
import {
  AiRejectedSetupItem,
  AiSignalValidationEvaluationDto,
  IndicatorOverlaySeriesDto,
  MarketFeedHealth,
  MiniAppView,
  PairAiMarketSummaryDto,
  SignalAiMetadata,
  SignalMilestoneEventDto,
  TradingSignalItem,
} from './types.ts';

interface UnitPnlSummary {
  unit: 'pips' | 'pts';
  label: string;
  value: number | null;
  available?: boolean;
  pairs: string[];
}

interface PerformanceStatsPayload {
  weeklyWinsCount?: number;
  weeklyLossesCount?: number;
  weeklyBreakEvenCount?: number;
  weeklyByUnit?: UnitPnlSummary[];
  totalByUnit?: UnitPnlSummary[];
  weekStartIso?: string;
  weekEndIso?: string;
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
    weeklyByUnit?: UnitPnlSummary[];
    totalByUnit?: UnitPnlSummary[];
    weekStartIso?: string;
    weekEndIso?: string;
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
    weeklyWins?: number;
    weeklyLosses?: number;
    weeklyBreakEvens?: number;
    weeklyRealizedPips?: number | null;
    totalRealizedPips?: number | null;
    winRatePct: number;
    netR: number;
    avgR: number;
    netRealizedPips?: number | null;
    pipUnit?: 'pips' | 'pts';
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
  aiEvaluation?: AiSignalValidationEvaluationDto;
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
  invalidationConditions?: string;
  idealEntryZone?: string;
  scannedAt: string;
}

const SEEN_SIGNAL_EVENTS_STORAGE_KEY = 'jfx_seen_signal_events_v1';

function loadSeenEventIds(): Set<number> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return new Set();
    const raw = window.localStorage.getItem(SEEN_SIGNAL_EVENTS_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.map((x) => Number(x)).filter((n) => Number.isFinite(n)));
  } catch {
    return new Set();
  }
}

function saveSeenEventIds(ids: Set<number>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const trimmed = Array.from(ids).slice(-200);
    window.localStorage.setItem(SEEN_SIGNAL_EVENTS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota failures
  }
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

function fmtSignedPips(
  val?: number | null,
  instrument?: string | null,
  explicitUnit?: 'pips' | 'pts' | null
): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const unit =
    explicitUnit || (instrument && instrument.toUpperCase().includes('BTC') ? 'pts' : 'pips');
  const sign = val > 0 ? '+' : val < 0 ? '' : '';
  return `${sign}${val.toFixed(1)} ${unit}`;
}

function fmtPerfUnitPips(
  val?: number | null,
  instrument?: string | null,
  explicitUnit?: 'pips' | 'pts' | null
): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'Unavailable';
  const isPoints =
    explicitUnit === 'pts' || (!explicitUnit && instrument && instrument.toUpperCase().includes('BTC'));
  const unitLabel = isPoints ? 'points' : 'pips';
  if (Math.abs(val) < 0.05) return `0.0 ${unitLabel}`;
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(1)} ${unitLabel}`;
}

function perfValColorClass(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'text-[#94A3B8]';
  if (val > 0.04) return 'text-[#10B981]';
  if (val < -0.04) return 'text-[#EF4444]';
  return 'text-[#94A3B8]';
}

function fmtSignedPct(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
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

function getAiValidationBadgeStyle(decision?: string | null): {
  label: string;
  cls: string;
} {
  const d = String(decision || 'UNAVAILABLE').toUpperCase();
  if (d === 'APPROVED') {
    return {
      label: 'AI Approved',
      cls: 'bg-[#10B981]/15 border-[#10B981]/45 text-[#6EE7B7]',
    };
  }
  if (d === 'REJECTED') {
    return {
      label: 'AI Rejected',
      cls: 'bg-[#EF4444]/15 border-[#EF4444]/45 text-red-300',
    };
  }
  if (d === 'WAITING') {
    return {
      label: 'AI Waiting',
      cls: 'bg-amber-500/15 border-amber-400/45 text-amber-300',
    };
  }
  return {
    label: 'AI Unavailable',
    cls: 'bg-slate-800 border-slate-700 text-[#94A3B8]',
  };
}

function getAiBiasColor(bias?: string | null): string {
  const b = String(bias || '').toLowerCase();
  if (b === 'bullish') return 'text-[#10B981]';
  if (b === 'bearish') return 'text-[#EF4444]';
  return 'text-[#F3D97E]';
}

function getMilestonePresentation(ev: SignalMilestoneEventDto, lang: Lang): {
  title: string;
  subtitle: string;
  detailLine: string | null;
  containerCls: string;
  badgeCls: string;
  accentIcon: React.ReactNode;
} {
  const pipsStr =
    ev.pips !== null
      ? `${fmtSignedPips(ev.pips, ev.instrument, ev.pipUnit)}${
          ev.pnlPct !== null ? ` (${fmtSignedPct(ev.pnlPct)})` : ''
        }`
      : null;

  switch (ev.milestoneKey) {
    case 'TP1_HIT':
      return {
        title: `🎯 ${ev.instrument} — TP1 HIT`,
        subtitle: lang === 'id' ? 'Target pertama berhasil tercapai' : 'First target reached',
        detailLine: pipsStr ? `Profit: ${pipsStr}` : ev.levelPrice ? `Level TP1: ${ev.levelPrice}` : null,
        containerCls: 'bg-[#071A14]/95 border-[#10B981]/65 text-[#ECFDF5]',
        badgeCls: 'bg-[#10B981]/20 text-[#6EE7B7] border-[#10B981]/40',
        accentIcon: <Target className="w-5 h-5 text-[#10B981] shrink-0" />,
      };
    case 'TP2_HIT':
      return {
        title: `🎯 ${ev.instrument} — TP2 HIT`,
        subtitle: lang === 'id' ? 'Target kedua berhasil tercapai' : 'Second target reached',
        detailLine: pipsStr ? `Profit: ${pipsStr}` : ev.levelPrice ? `Level TP2: ${ev.levelPrice}` : null,
        containerCls: 'bg-[#071A14]/95 border-[#10B981]/75 text-[#ECFDF5]',
        badgeCls: 'bg-[#10B981]/25 text-[#34D399] border-[#10B981]/50',
        accentIcon: <Target className="w-5 h-5 text-[#34D399] shrink-0" />,
      };
    case 'TP3_HIT':
      return {
        title: `🎯 ${ev.instrument} — TP3 HIT`,
        subtitle: lang === 'id' ? 'Target ketiga berhasil tercapai' : 'Third target reached',
        detailLine: pipsStr ? `Profit: ${pipsStr}` : ev.levelPrice ? `Level TP3: ${ev.levelPrice}` : null,
        containerCls: 'bg-[#071A14]/95 border-[#10B981] text-[#ECFDF5]',
        badgeCls: 'bg-[#10B981]/30 text-[#10B981] border-[#10B981]/60',
        accentIcon: <Target className="w-5 h-5 text-[#10B981] shrink-0" />,
      };
    case 'BE_ACTIVE':
      return {
        title: `🛡️ ${ev.instrument} — BREAK EVEN ACTIVE`,
        subtitle: lang === 'id' ? 'Harga mencapai +0.5R' : 'Price reached +0.5R',
        detailLine: `Level BE: ${ev.beLevel || ev.entryPrice || '—'} · ${
          lang === 'id' ? 'Status: Risiko dipantau sistem' : 'Status: System-monitored risk'
        }`,
        containerCls: 'bg-[#081624]/95 border-sky-400/70 text-sky-50',
        badgeCls: 'bg-sky-500/20 text-sky-300 border-sky-400/40',
        accentIcon: <ShieldCheck className="w-5 h-5 text-sky-400 shrink-0" />,
      };
    case 'BE_CLOSED':
      return {
        title: `🛡️ ${ev.instrument} — BE CLOSED`,
        subtitle:
          lang === 'id'
            ? 'Harga kembali ke entry setelah BE aktif (0R)'
            : 'Price returned to entry under BE (0R)',
        detailLine: `${lang === 'id' ? 'Hasil Realisasi' : 'Realized'}: 0.0 ${ev.pipUnit} (0.00%) · Level BE: ${
          ev.beLevel || ev.entryPrice || '—'
        }`,
        containerCls: 'bg-[#081624]/95 border-sky-400/65 text-sky-50',
        badgeCls: 'bg-sky-500/20 text-sky-300 border-sky-400/40',
        accentIcon: <ShieldCheck className="w-5 h-5 text-sky-300 shrink-0" />,
      };
    case 'SL_HIT':
      return {
        title: `🛑 ${ev.instrument} — SL HIT`,
        subtitle:
          lang === 'id'
            ? 'Stop Loss tersentuh sesuai batas risiko'
            : 'Stop Loss level triggered',
        detailLine: pipsStr ? `Hasil: ${pipsStr}` : ev.levelPrice ? `Level SL: ${ev.levelPrice}` : null,
        containerCls: 'bg-[#1F0B10]/95 border-[#EF4444]/70 text-red-50',
        badgeCls: 'bg-[#EF4444]/20 text-red-300 border-[#EF4444]/40',
        accentIcon: <ShieldAlert className="w-5 h-5 text-[#EF4444] shrink-0" />,
      };
    case 'EXPIRED':
    default:
      return {
        title: `⏱️ ${ev.instrument} — EXPIRED`,
        subtitle:
          lang === 'id'
            ? 'Melewati batas durasi tanpa menyentuh TP/SL'
            : 'Exceeded max duration window',
        detailLine: lang === 'id' ? 'Tidak dihitung sebagai WIN/LOSS' : 'Excluded from WIN/LOSS stats',
        containerCls: 'bg-[#0F172A]/95 border-slate-500/70 text-slate-100',
        badgeCls: 'bg-slate-600/30 text-slate-300 border-slate-500/50',
        accentIcon: <Clock className="w-5 h-5 text-slate-400 shrink-0" />,
      };
  }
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
  const [recentEvents, setRecentEvents] = useState<SignalMilestoneEventDto[]>([]);
  const [toastEvents, setToastEvents] = useState<SignalMilestoneEventDto[]>([]);
  const [showAlertsPanel, setShowAlertsPanel] = useState(true);
  const seenEventIdsRef = useRef<Set<number>>(loadSeenEventIds());
  const [waitSetups, setWaitSetups] = useState<WaitSetupItem[]>([]);
  const [aiRejectedSetups, setAiRejectedSetups] = useState<AiRejectedSetupItem[]>([]);
  const [aiSummaryPair, setAiSummaryPair] = useState<'XAU/USD' | 'BTC/USD'>('XAU/USD');
  const [aiMarketSummary, setAiMarketSummary] = useState<PairAiMarketSummaryDto | null>(null);
  const [loadingAiSummary, setLoadingAiSummary] = useState(false);
  const [aiSummaryError, setAiSummaryError] = useState<string | null>(null);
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

  const dismissToast = (eventId: number) => {
    setToastEvents((prev) => prev.filter((item) => item.id !== eventId));
  };

  useEffect(() => {
    if (toastEvents.length === 0) return;
    const timer = setTimeout(() => {
      setToastEvents((prev) => prev.slice(1));
    }, 10_000);
    return () => clearTimeout(timer);
  }, [toastEvents]);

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
          aiRejectedSetups?: AiRejectedSetupItem[];
          recentEvents?: SignalMilestoneEventDto[];
          marketHealth?: MarketFeedHealth;
          availableInstruments?: string[];
          vipSignalAccess: boolean;
          effectiveTier?: string;
        }>(`/api/signals?${params.toString()}`),
        apiRequest<PerformanceStatsPayload>(`/api/signals/performance?${params.toString()}`).catch(() => null),
      ]);

      setSignals(res.signals || []);
      setWaitSetups(res.waitSetups || []);
      setAiRejectedSetups(res.aiRejectedSetups || []);
      setMarketHealth(res.marketHealth || null);
      if (res.availableInstruments?.length) setAvailableInstruments(res.availableInstruments);
      setVipSignalAccess(Boolean(res.vipSignalAccess));
      setEffectiveTier(res.effectiveTier || 'bronze');
      if (perfRes) setPerf(perfRes);

      const incomingEvents = Array.isArray(res.recentEvents) ? res.recentEvents : [];
      setRecentEvents(incomingEvents);

      if (incomingEvents.length > 0) {
        const seen = seenEventIdsRef.current;
        const freshUnseen = incomingEvents.filter((ev) => !seen.has(ev.id));
        if (freshUnseen.length > 0) {
          freshUnseen.forEach((ev) => seen.add(ev.id));
          saveSeenEventIds(seen);
          // Only trigger popup toasts for recent milestones (last 6h) so stale history doesn't spam on first open
          const sixHoursAgoMs = Date.now() - 6 * 3600 * 1000;
          const toastEligible = freshUnseen
            .filter((ev) => {
              const t = Date.parse(ev.createdAt);
              return Number.isFinite(t) ? t >= sixHoursAgoMs : true;
            })
            .slice(0, 3);
          if (toastEligible.length > 0) {
            setToastEvents((prev) => {
              const existingIds = new Set(prev.map((x) => x.id));
              const merged = [...toastEligible.filter((x) => !existingIds.has(x.id)), ...prev];
              return merged.slice(0, 4);
            });
          }
        }
      }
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

  const loadAiMarketSummary = async (pair: 'XAU/USD' | 'BTC/USD' = aiSummaryPair) => {
    setAiSummaryError(null);
    try {
      const res = await apiRequest<PairAiMarketSummaryDto>(
        `/api/signals/ai-summary?instrument=${encodeURIComponent(pair)}&lang=${lang}`
      );
      setAiMarketSummary(res);
    } catch {
      // Cached summary failure stays non-blocking on signals feed
    }
  };

  const handleManualAiRefresh = async () => {
    setLoadingAiSummary(true);
    setAiSummaryError(null);
    try {
      const res = await apiRequest<PairAiMarketSummaryDto>('/api/signals/ai-summary/refresh', {
        method: 'POST',
        body: JSON.stringify({
          instrument: aiSummaryPair,
          language: lang,
        }),
      });
      setAiMarketSummary(res);
    } catch (err) {
      setAiSummaryError(
        err instanceof Error
          ? err.message
          : lang === 'id'
          ? 'Gagal memperbarui analisis AI.'
          : 'Failed to refresh AI analysis.'
      );
    } finally {
      setLoadingAiSummary(false);
    }
  };

  useEffect(() => {
    if (instrumentFilter === 'XAU/USD' || instrumentFilter === 'BTC/USD') {
      setAiSummaryPair(instrumentFilter);
    }
  }, [instrumentFilter]);

  useEffect(() => {
    if (subTab === 'feed') {
      loadAiMarketSummary(aiSummaryPair);
    }
  }, [subTab, aiSummaryPair, lang]);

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
    const resolvedSignal: TradingSignalItem = {
      ...(chartRes.signal || sig),
      aiMeta: chartRes.signal?.aiMeta ?? sig.aiMeta ?? null,
    };
    setDetailSignal({
      signal: resolvedSignal,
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
      {/* Floating Top-Center Toast Notification Stack (z-[70]: never covered by chart, modal, AI chat, or bottom nav) */}
      {toastEvents.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-[calc(58px+var(--jfx-inset-top,0px))] left-1/2 -translate-x-1/2 w-[calc(100%-1.5rem)] max-w-lg z-[70] pointer-events-none space-y-2"
        >
          {toastEvents.map((ev) => {
            const ui = getMilestonePresentation(ev, lang);
            return (
              <div
                key={ev.id}
                className={`pointer-events-auto rounded-2xl border p-3.5 shadow-2xl backdrop-blur-md transition-all ${ui.containerCls}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="mt-0.5">{ui.accentIcon}</div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs sm:text-sm font-extrabold tracking-tight">{ui.title}</div>
                      <div className="text-[11px] opacity-90">{ui.subtitle}</div>
                      {ui.detailLine && (
                        <div className="text-[11px] font-mono-num font-bold pt-0.5">{ui.detailLine}</div>
                      )}
                      <div className="text-[10px] font-mono-num opacity-80 pt-0.5">
                        Signal: {ev.direction} · {ev.timeframe}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => dismissToast(ev.id)}
                    aria-label="Tutup notifikasi"
                    className="p-1 rounded-lg hover:bg-white/10 text-current opacity-80 hover:opacity-100 shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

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
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                onClick={() => onNavigate('vip')}
                className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold"
              >
                {lang === 'id' ? 'Beli Membership VIP' : 'Buy VIP Membership'}
              </button>
              <button
                onClick={() => onNavigate('onboarding')}
                className="px-4 py-2 rounded-xl bg-[#131C2B] border border-slate-700 text-[#CBD5E1] font-semibold"
              >
                {lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
              </button>
            </div>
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
                <div className="text-[10px] text-[#64748B] font-sans">Total Terealisasi</div>
                <div className="text-[11px] font-bold text-[#F8FAFC] space-y-0.5 mt-0.5">
                  {perf.byPair && perf.byPair.length > 0 ? (
                    perf.byPair.slice(0, 2).map((p) => {
                      const pipsVal = p.netRealizedPips ?? null;
                      return (
                        <div key={p.pair} className="flex items-center justify-between gap-2">
                          <span className="text-[#94A3B8]">{p.pair}:</span>
                          <span className={perfValColorClass(pipsVal)}>
                            {fmtPerfUnitPips(pipsVal, p.pair, p.pipUnit)}
                          </span>
                        </div>
                      );
                    })
                  ) : (
                    <span className="text-[#94A3B8]">
                      {(perf.summary.netHypotheticalR ?? 0) >= 0 ? '+' : ''}
                      {(perf.summary.netHypotheticalR ?? 0).toFixed(2)}R
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* AI Market Analysis (Multi-Timeframe M5–H1 Summary) */}
          <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4 text-[#D4AF37]" />
                </div>
                <div>
                  <div className="font-bold text-[#F8FAFC] flex items-center gap-2">
                    <span>{lang === 'id' ? 'Ringkasan Market AI (M5–H1)' : 'AI Market Summary (M5–H1)'}</span>
                    {aiMarketSummary && (
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                          aiMarketSummary.aiAvailable
                            ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#6EE7B7]'
                            : aiMarketSummary.aiStatus === 'pending_refresh'
                            ? 'bg-sky-500/15 border-sky-400/40 text-sky-300'
                            : 'bg-slate-800 border-slate-700 text-[#94A3B8]'
                        }`}
                      >
                        {aiMarketSummary.aiAvailable
                          ? 'Gemini AI'
                          : aiMarketSummary.aiStatus === 'pending_refresh'
                          ? lang === 'id'
                            ? 'Siap Dianalisis'
                            : 'Ready'
                          : 'AI Unavailable'}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#94A3B8]">
                    {aiMarketSummary?.timeframeAlignmentSummary ||
                      (lang === 'id'
                        ? 'Konsistensi trend & struktur multi-timeframe XAU/USD & BTC/USD'
                        : 'Multi-timeframe trend alignment & S/R synthesis')}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {(['XAU/USD', 'BTC/USD'] as const).map((pair) => (
                  <button
                    key={pair}
                    type="button"
                    onClick={() => setAiSummaryPair(pair)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold font-mono-num transition-colors ${
                      aiSummaryPair === pair
                        ? 'bg-[#D4AF37] text-[#080D15]'
                        : 'bg-[#080D15] border border-slate-800 text-[#94A3B8] hover:text-[#F8FAFC]'
                    }`}
                  >
                    {pair}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleManualAiRefresh}
                  disabled={loadingAiSummary}
                  className="px-3 py-1.5 rounded-lg bg-[#131C2B] border border-[#D4AF37]/40 text-[#F3D97E] hover:bg-[#1A2538] text-[11px] font-bold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAiSummary ? 'animate-spin' : ''}`} />
                  <span>{lang === 'id' ? 'Perbarui Analisis AI' : 'Refresh AI'}</span>
                </button>
              </div>
            </div>

            {aiSummaryError && (
              <div className="rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 px-3 py-2 text-[11px] text-red-200">
                {aiSummaryError}
              </div>
            )}

            {aiMarketSummary && (
              <div className="space-y-3">
                <div className="rounded-xl bg-[#080D15] border border-slate-800/90 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3 font-mono-num">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-[#64748B] font-sans">AI Market Bias:</span>
                        <span className={`font-extrabold text-xs ${getAiBiasColor(aiMarketSummary.aiMarketBias)}`}>
                          {aiMarketSummary.aiMarketBias.toUpperCase()}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-[#64748B] font-sans">AI Confidence:</span>
                        <span className="font-extrabold text-xs text-[#F3D97E]">
                          {aiMarketSummary.aiConfidenceScore !== null ? `${aiMarketSummary.aiConfidenceScore}/100` : '—'}
                        </span>
                      </div>
                    </div>
                    <div className="text-[10px] font-mono-num text-[#64748B]">
                      {aiMarketSummary.model} · {new Date(aiMarketSummary.analyzedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      {aiMarketSummary.cached ? ' (cached)' : ''}
                    </div>
                  </div>
                  <p className="text-[11.5px] text-[#E2E8F0] leading-relaxed">{aiMarketSummary.summary}</p>
                  {Array.isArray(aiMarketSummary.aiConfidenceFactors) && aiMarketSummary.aiConfidenceFactors.length > 0 && (
                    <div className="pt-2 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {aiMarketSummary.aiConfidenceFactors.slice(0, 6).map((cf, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg bg-[#0B111C] border border-slate-800/80 px-2.5 py-1.5 flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-[10px] font-semibold text-[#F8FAFC] truncate">{cf.factor}</div>
                            <div className="text-[10px] text-[#94A3B8] leading-snug">{cf.detail}</div>
                          </div>
                          <span
                            className={`text-[9px] font-mono-num font-bold uppercase shrink-0 ${
                              cf.impact === 'positive'
                                ? 'text-[#10B981]'
                                : cf.impact === 'negative'
                                ? 'text-[#EF4444]'
                                : 'text-[#94A3B8]'
                            }`}
                          >
                            {cf.impact}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Multi-Timeframe Grid M5 / M15 / M30 / H1 */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 font-mono-num tabular-nums">
                  {aiMarketSummary.timeframes.map((tf) => {
                    const emaAligned =
                      tf.ema20 !== null && tf.ema50 !== null
                        ? tf.ema20 > tf.ema50
                          ? 'EMA20>50'
                          : 'EMA20<50'
                        : '—';
                    return (
                      <div
                        key={tf.timeframe}
                        className="rounded-xl bg-[#080D15] border border-slate-800/90 p-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-sky-300">{tf.timeframe}</span>
                          <span className={`text-[10px] font-extrabold ${getAiBiasColor(tf.bias)}`}>
                            {tf.bias.toUpperCase()}
                          </span>
                        </div>
                        <div className="text-[10px] text-[#CBD5E1] flex justify-between">
                          <span>RSI: {tf.rsi14 !== null ? tf.rsi14.toFixed(1) : '—'}</span>
                          <span>ADX: {tf.adx14 !== null ? tf.adx14.toFixed(1) : '—'}</span>
                        </div>
                        <div className="text-[10px] text-[#94A3B8] flex justify-between">
                          <span>{emaAligned}</span>
                          <span className={tf.isStale ? 'text-amber-400' : 'text-[#10B981]'}>
                            {tf.isStale ? 'Stale' : 'Fresh'}
                          </span>
                        </div>
                        {(tf.support !== null || tf.resistance !== null) && (
                          <div className="text-[10px] text-[#64748B] truncate">
                            S:{tf.support ?? '—'} · R:{tf.resistance ?? '—'}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* S/R, Breakout Risk & Ideal Entry vs Chasing */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px]">
                  <div className="rounded-xl bg-[#080D15] border border-slate-800/90 p-2.5 space-y-1">
                    <div className="font-semibold text-[#F8FAFC]">
                      {lang === 'id' ? 'Zona Entry & Risiko Mengejar Harga' : 'Entry Zone & Chasing Risk'}
                    </div>
                    <p className="text-[#94A3B8] leading-relaxed">
                      {aiMarketSummary.entryZoneNote || '—'}
                    </p>
                    <div className="font-mono-num text-[10px] text-[#CBD5E1] pt-0.5">
                      S: {aiMarketSummary.supportLevels.length ? aiMarketSummary.supportLevels.join(', ') : '—'} · R:{' '}
                      {aiMarketSummary.resistanceLevels.length ? aiMarketSummary.resistanceLevels.join(', ') : '—'}
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#080D15] border border-slate-800/90 p-2.5 space-y-1">
                    <div className="font-semibold text-[#F8FAFC]">
                      {lang === 'id' ? 'Risiko Breakout / False Breakout & Agenda' : 'Breakout Risk & Key Events'}
                    </div>
                    <p className="text-[#94A3B8] leading-relaxed">
                      {aiMarketSummary.breakoutRiskNote || '—'}
                    </p>
                    {aiMarketSummary.upcomingHighImpactEvents.length > 0 && (
                      <div className="flex items-center gap-1.5 text-[10px] text-amber-300 pt-0.5">
                        <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {aiMarketSummary.upcomingHighImpactEvents[0].currency}:{' '}
                          {aiMarketSummary.upcomingHighImpactEvents[0].title}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {aiMarketSummary.mainRisks.length > 0 && (
                  <div className="text-[10px] text-[#94A3B8] flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-semibold text-amber-300">
                      {lang === 'id' ? 'Risiko Utama:' : 'Key Risks:'}
                    </span>
                    {aiMarketSummary.mainRisks.slice(0, 3).map((r, i) => (
                      <span key={i}>• {r}</span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Prominent Recent Target & Break Even Notification Center */}
          {recentEvents.length > 0 && showAlertsPanel && (
            <div className="rounded-2xl bg-[#0B111C] border border-slate-700/80 p-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-[#F8FAFC]">
                  <BellRing className="w-4 h-4 text-[#D4AF37]" />
                  <span>
                    {lang === 'id'
                      ? 'Notifikasi Target & Break Even Terbaru'
                      : 'Recent Target & Break Even Alerts'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAlertsPanel(false)}
                  className="text-[11px] text-[#94A3B8] hover:text-[#F8FAFC]"
                >
                  {lang === 'id' ? 'Sembunyikan' : 'Hide'}
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {recentEvents.slice(0, 4).map((ev) => {
                  const ui = getMilestonePresentation(ev, lang);
                  return (
                    <div
                      key={ev.id}
                      className={`rounded-xl border p-3 flex items-start justify-between gap-2.5 ${ui.containerCls}`}
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <div className="mt-0.5">{ui.accentIcon}</div>
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-extrabold text-xs truncate">{ui.title}</div>
                          <div className="text-[11px] opacity-90">{ui.subtitle}</div>
                          {ui.detailLine && (
                            <div className="text-[11px] font-mono-num font-bold">{ui.detailLine}</div>
                          )}
                          <div className="text-[10px] font-mono-num opacity-75">
                            Signal: {ev.direction} · {ev.timeframe} ·{' '}
                            {new Date(ev.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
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
                const indRecord = (s.indicatorsJson || {}) as Record<string, unknown>;
                const aiMeta = (s.aiMeta || (indRecord.aiMeta as SignalAiMetadata | undefined) || null) as SignalAiMetadata | null;
                const aiBadge = aiMeta ? getAiValidationBadgeStyle(aiMeta.aiValidation) : null;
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

                      <div className="flex items-center gap-2 flex-wrap font-mono-num tabular-nums">
                        {aiBadge && !s.locked && (
                          <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${aiBadge.cls}`}>
                            {aiBadge.label}
                          </span>
                        )}
                        {s.tp3Hit && (
                          <span className="px-2 py-0.5 rounded-md bg-[#10B981]/20 border border-[#10B981]/50 text-[#10B981] text-[10px] font-extrabold">
                            🎯 TP3 HIT
                          </span>
                        )}
                        {!s.tp3Hit && s.tp2Hit && (
                          <span className="px-2 py-0.5 rounded-md bg-[#10B981]/20 border border-[#10B981]/45 text-[#34D399] text-[10px] font-extrabold">
                            🎯 TP2 HIT
                          </span>
                        )}
                        {!s.tp2Hit && s.tp1Hit && (
                          <span className="px-2 py-0.5 rounded-md bg-[#10B981]/20 border border-[#10B981]/40 text-[#6EE7B7] text-[10px] font-extrabold">
                            🎯 TP1 HIT
                          </span>
                        )}
                        {s.beActive && s.status !== 'break_even' && (
                          <span className="px-2 py-0.5 rounded-md bg-sky-500/20 border border-sky-400/45 text-sky-300 text-[10px] font-extrabold">
                            🛡️ BE ACTIVE
                          </span>
                        )}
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
                        {/* Live Market Price & Pip/Point Running / Realized P/L Telemetry Strip (Zero USD/USDT) */}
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
                                Unavailable
                              </span>
                            )}
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px] font-sans">
                              {lang === 'id' ? 'P/L Berjalan' : 'Running P/L'}
                            </span>
                            {isRunningOpen && s.runningPips !== null && s.runningPips !== undefined ? (
                              <div className={s.runningPips >= 0 ? 'text-[#10B981] font-bold' : 'text-[#EF4444] font-bold'}>
                                <span>{fmtSignedPips(s.runningPips, s.instrument, s.pipUnit)}</span>
                                <span className="block text-[11px]">({fmtSignedPct(s.runningPnlPct)})</span>
                              </div>
                            ) : (
                              <span className="text-[#64748B] text-[11px] font-sans">
                                {isRunningOpen ? 'Unavailable' : '—'}
                              </span>
                            )}
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10px] font-sans">
                              {s.realizedTargetLabel
                                ? `Hasil Realisasi (${s.realizedTargetLabel})`
                                : lang === 'id'
                                ? 'Hasil Realisasi'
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
                                <span>{fmtSignedPips(s.realizedPips, s.instrument, s.pipUnit)}</span>
                                <span className="block text-[11px]">
                                  ({fmtSignedPct(s.realizedPnlPct)}) ·{' '}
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

                        {/* Visual Target Progress Bar (BE, TP1, TP2, TP3) directly on every signal card */}
                        <div className="grid grid-cols-4 gap-1.5 font-mono-num tabular-nums">
                          <div
                            className={`rounded-lg border px-2 py-1.5 text-[10px] flex items-center justify-between gap-1 ${
                              s.beActive
                                ? 'bg-sky-500/15 border-sky-400/50 text-sky-200'
                                : 'bg-[#080D15] border-slate-800 text-[#64748B]'
                            }`}
                          >
                            <span className="font-bold">BE</span>
                            <span className="font-semibold">{s.beActive ? 'Active' : 'Inactive'}</span>
                          </div>
                          <div
                            className={`rounded-lg border px-2 py-1.5 text-[10px] flex items-center justify-between gap-1 ${
                              s.tp1Hit
                                ? 'bg-[#10B981]/15 border-[#10B981]/50 text-[#6EE7B7]'
                                : 'bg-[#080D15] border-slate-800 text-[#64748B]'
                            }`}
                          >
                            <span className="font-bold">TP1</span>
                            <span className="font-semibold">{s.tp1Hit ? 'Hit' : 'Pending'}</span>
                          </div>
                          <div
                            className={`rounded-lg border px-2 py-1.5 text-[10px] flex items-center justify-between gap-1 ${
                              s.tp2Hit
                                ? 'bg-[#10B981]/15 border-[#10B981]/55 text-[#34D399]'
                                : 'bg-[#080D15] border-slate-800 text-[#64748B]'
                            }`}
                          >
                            <span className="font-bold">TP2</span>
                            <span className="font-semibold">
                              {s.tp2 ? (s.tp2Hit ? 'Hit' : 'Pending') : '—'}
                            </span>
                          </div>
                          <div
                            className={`rounded-lg border px-2 py-1.5 text-[10px] flex items-center justify-between gap-1 ${
                              s.tp3Hit
                                ? 'bg-[#10B981]/20 border-[#10B981]/70 text-[#10B981]'
                                : 'bg-[#080D15] border-slate-800 text-[#64748B]'
                            }`}
                          >
                            <span className="font-bold">TP3</span>
                            <span className="font-semibold">
                              {s.tp3 ? (s.tp3Hit ? 'Hit' : 'Pending') : '—'}
                            </span>
                          </div>
                        </div>

                        {/* Break-Even & System Monitoring Status Banner */}
                        {s.beActive && s.bePrice !== null && s.bePrice !== undefined ? (
                          <div className="rounded-lg bg-sky-500/10 border border-sky-400/35 px-3 py-2 text-[11px] text-sky-200 flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">
                              🛡️ BE ACTIVE @ <span className="font-mono-num">{Number(s.bePrice).toFixed(dec)}</span> (+0.5R tercapai)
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

                        {aiMeta && (
                          <div className="rounded-xl bg-[#080D15] border border-slate-800/90 p-2.5 space-y-1.5 text-[11px]">
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num">
                              <div className="flex items-center gap-2">
                                <Bot className="w-3.5 h-3.5 text-[#D4AF37]" />
                                <span className="font-sans text-[#94A3B8]">AI Bias:</span>
                                <span className={`font-bold ${getAiBiasColor(aiMeta.aiMarketBias)}`}>
                                  {aiMeta.aiMarketBias.toUpperCase()}
                                </span>
                                {aiBadge && (
                                  <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${aiBadge.cls}`}>
                                    {aiBadge.label}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="text-[#94A3B8] font-sans">AI Conf:</span>
                                <span className="font-bold text-[#F3D97E]">
                                  {aiMeta.aiConfidenceScore !== null ? `${aiMeta.aiConfidenceScore}%` : '—'}
                                </span>
                              </div>
                            </div>
                            <p className="text-[#CBD5E1] leading-relaxed">{aiMeta.aiSummary}</p>
                            {aiMeta.idealEntryZone && (
                              <div className="text-[10px] font-mono-num text-sky-300">
                                {lang === 'id' ? 'Area Entry Ideal:' : 'Ideal Entry Zone:'} {aiMeta.idealEntryZone}
                              </div>
                            )}
                            {Array.isArray(aiMeta.aiConfidenceFactors) && aiMeta.aiConfidenceFactors.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 pt-0.5">
                                {aiMeta.aiConfidenceFactors.slice(0, 4).map((cf, idx) => (
                                  <div key={idx} className="text-[10px] text-[#94A3B8] truncate">
                                    <span
                                      className={`font-semibold ${
                                        cf.impact === 'positive'
                                          ? 'text-[#10B981]'
                                          : cf.impact === 'negative'
                                          ? 'text-[#EF4444]'
                                          : 'text-[#CBD5E1]'
                                      }`}
                                    >
                                      [{cf.impact === 'positive' ? '+' : cf.impact === 'negative' ? '−' : '•'} {cf.factor}]
                                    </span>{' '}
                                    {cf.detail}
                                  </div>
                                ))}
                              </div>
                            )}
                            {(aiMeta.mainRisks.length > 0 || aiMeta.invalidationConditions || aiMeta.rejectionReason) && (
                              <div className="space-y-0.5 pt-0.5 text-[10px]">
                                {aiMeta.rejectionReason && (
                                  <div className="text-red-300 font-semibold">
                                    {lang === 'id' ? 'Alasan AI:' : 'AI Hold/Reject:'} {aiMeta.rejectionReason}
                                  </div>
                                )}
                                {aiMeta.mainRisks.length > 0 && (
                                  <div className="text-amber-300/90">
                                    {lang === 'id' ? 'Risiko:' : 'Risk:'} {aiMeta.mainRisks[0]}
                                  </div>
                                )}
                                {(aiMeta.invalidationConditions || s.invalidationConditions) && (
                                  <div className="text-[#EF4444]/90">
                                    {lang === 'id' ? 'Invalidasi:' : 'Invalidation:'}{' '}
                                    {aiMeta.invalidationConditions || s.invalidationConditions}
                                  </div>
                                )}
                              </div>
                            )}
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

          {/* Transparent WAIT / NO_TRADE & AI Rejected Scanner Watch */}
          {(waitSetups.length > 0 || aiRejectedSetups.length > 0) && (
            <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-bold text-[#F8FAFC]">
                  <Minus className="w-4 h-4 text-[#F3D97E]" />
                  <span>
                    {lang === 'id'
                      ? 'Pemantauan Pasar: WAIT / NO TRADE & Filter AI'
                      : 'Market Regime Watch: WAIT / NO TRADE & AI Filter'}
                  </span>
                </div>
                <span className="text-[11px] font-mono-num text-[#94A3B8]">
                  {waitSetups.length + aiRejectedSetups.length} setups
                </span>
              </div>

              {aiRejectedSetups.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    {lang === 'id' ? 'Setup Ditahan / Ditolak oleh Validasi AI' : 'Blocked by AI Signal Gate'}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {aiRejectedSetups.slice(0, 6).map((rej) => {
                      const badge = getAiValidationBadgeStyle(rej.aiValidation);
                      return (
                        <div
                          key={rej.recordId}
                          className="rounded-xl bg-[#080D15] border border-amber-500/25 p-3 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 font-mono-num">
                            <span className="font-bold text-[#F8FAFC]">
                              {rej.symbol} {rej.direction} · <span className="text-sky-300">{rej.timeframe}</span>
                            </span>
                            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${badge.cls}`}>
                              {badge.label}
                              {rej.aiConfidenceScore !== null ? ` · ${rej.aiConfidenceScore}%` : ''}
                            </span>
                          </div>
                          <div className="text-[10px] text-[#64748B] flex items-center justify-between">
                            <span>
                              AI Bias: <strong className={getAiBiasColor(rej.aiMarketBias)}>{rej.aiMarketBias}</strong> · {rej.strategyCode}
                            </span>
                            <span>{new Date(rej.analyzedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>
                          <p className="text-[11px] text-[#CBD5E1]">{rej.rejectionReason}</p>
                          {rej.idealEntryZone && (
                            <div className="text-[10px] font-mono-num text-sky-300">
                              {lang === 'id' ? 'Area Entry Ideal:' : 'Ideal Entry:'} {rej.idealEntryZone}
                            </div>
                          )}
                          {rej.mainRisks && rej.mainRisks.length > 0 && (
                            <div className="text-[10px] text-amber-300/90">
                              {lang === 'id' ? 'Risiko:' : 'Risk:'} {rej.mainRisks[0]}
                            </div>
                          )}
                          {rej.invalidationConditions && (
                            <div className="text-[10px] text-[#EF4444]/90">
                              {lang === 'id' ? 'Invalidasi:' : 'Invalidation:'} {rej.invalidationConditions}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {waitSetups.length > 0 && (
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
                          {w.decision || 'WAIT'} · Conf {w.confidenceScore}%
                        </span>
                      </div>
                      <p className="text-[11px] text-[#94A3B8]">
                        {w.waitReasons[0] || w.reasons[0] || 'Menunggu konfluensi indikator lebih kuat.'}
                      </p>
                      {w.idealEntryZone && (
                        <div className="text-[10px] font-mono-num text-sky-300">
                          {lang === 'id' ? 'Area Pantauan:' : 'Watch Zone:'} {w.idealEntryZone}
                        </div>
                      )}
                      {w.invalidationConditions && (
                        <div className="text-[10px] text-[#EF4444]/90">
                          {lang === 'id' ? 'Invalidasi:' : 'Invalidation:'} {w.invalidationConditions}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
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

          {/* Weekly & Total Realized P/L Pips/Points Summary Strip (Strictly separated by unit) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                <span className="font-semibold">Weekly P/L</span>
                <span className="text-[10px] text-[#64748B]">Sen–Min WIB</span>
              </div>
              {(perf.summary.weeklyByUnit || perf.weeklyByUnit || []).length > 0 ? (
                <div className="space-y-1">
                  {(perf.summary.weeklyByUnit || perf.weeklyByUnit || []).map((u) => (
                    <div key={`wk-${u.unit}`} className="flex items-baseline justify-between gap-2">
                      <span className="text-[10px] text-[#94A3B8] truncate">{u.pairs.join(', ')}</span>
                      <span className={`text-base font-extrabold font-mono-num ${perfValColorClass(u.value)}`}>
                        {fmtPerfUnitPips(u.value, null, u.unit)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-lg font-extrabold font-mono-num text-[#94A3B8]">0.0 pips</div>
              )}
              <div className="text-[10px] text-[#64748B]">
                {lang === 'id' ? 'Reset tiap Senin 00:00 WIB' : 'Resets every Mon 00:00 WIB'}
              </div>
            </div>

            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                <span className="font-semibold">Total P/L</span>
                <span className="text-[10px] text-[#64748B]">All-Time</span>
              </div>
              {(perf.summary.totalByUnit || perf.totalByUnit || []).length > 0 ? (
                <div className="space-y-1">
                  {(perf.summary.totalByUnit || perf.totalByUnit || []).map((u) => (
                    <div key={`tot-${u.unit}`} className="flex items-baseline justify-between gap-2">
                      <span className="text-[10px] text-[#94A3B8] truncate">{u.pairs.join(', ')}</span>
                      <span className={`text-base font-extrabold font-mono-num ${perfValColorClass(u.value)}`}>
                        {fmtPerfUnitPips(u.value, null, u.unit)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-lg font-extrabold font-mono-num text-[#94A3B8]">0.0 pips</div>
              )}
              <div className="text-[10px] text-[#64748B]">
                {lang === 'id' ? 'Akumulasi seluruh sinyal selesai' : 'Cumulative all settled trades'}
              </div>
            </div>

            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5 space-y-1">
              <div className="text-[11px] text-[#94A3B8] font-semibold">Weekly Wins / Losses</div>
              <div className="text-xl font-extrabold font-mono-num text-[#F8FAFC] mt-1">
                <span className="text-[#10B981]">{perf.summary.weeklyWins ?? perf.weeklyWinsCount ?? 0}W</span>
                {' / '}
                <span className="text-[#EF4444]">{perf.summary.weeklyLosses ?? perf.weeklyLossesCount ?? 0}L</span>
              </div>
              <div className="text-[10px] text-[#64748B]">
                BE: {perf.summary.weeklyBreakEvenCount ?? perf.weeklyBreakEvenCount ?? 0} ·{' '}
                {lang === 'id' ? 'Hanya transaksi selesai' : 'Settled trades only'}
              </div>
            </div>

            <div className="rounded-xl bg-[#0B111C] border border-slate-800 p-3.5 space-y-1">
              <div className="text-[11px] text-[#94A3B8] font-semibold">Total Wins / Losses</div>
              <div className="text-xl font-extrabold font-mono-num text-[#F8FAFC] mt-1">
                <span className="text-[#10B981]">{perf.summary.wins}W</span>
                {' / '}
                <span className="text-[#EF4444]">{perf.summary.losses}L</span>
              </div>
              <div className="text-[10px] text-[#64748B]">
                BE: {perf.summary.breakEvenCount ?? 0} · Exp: {perf.summary.expiredCount ?? 0}
              </div>
            </div>
          </div>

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
                      <th className="py-2 px-2 text-right">W / L / BE</th>
                      <th className="py-2 px-2 text-right">Win Rate</th>
                      <th className="py-2 px-2 text-right">Weekly P/L</th>
                      <th className="py-2 pl-2 text-right">Total P/L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {perf.byPair.map((row) => {
                      const weeklyVal = row.weeklyRealizedPips ?? null;
                      const totalVal = row.totalRealizedPips ?? row.netRealizedPips ?? null;
                      return (
                        <tr key={row.pair}>
                          <td className="py-2 pr-2 font-sans font-semibold text-[#F8FAFC]">{row.pair}</td>
                          <td className="py-2 px-2 text-right text-[#CBD5E1]">
                            {row.wins} / {row.losses} / {row.breakEvens ?? 0}
                          </td>
                          <td className="py-2 px-2 text-right text-[#10B981] font-bold">
                            {row.winRatePct.toFixed(2)}%
                          </td>
                          <td className={`py-2 px-2 text-right font-bold ${perfValColorClass(weeklyVal)}`}>
                            {fmtPerfUnitPips(weeklyVal, row.pair, row.pipUnit)}
                          </td>
                          <td className={`py-2 pl-2 text-right font-bold ${perfValColorClass(totalVal)}`}>
                            {fmtPerfUnitPips(totalVal, row.pair, row.pipUnit)}
                          </td>
                        </tr>
                      );
                    })}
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

          {/* Evaluasi Validasi AI: Performa Sinyal Dengan AI vs Tanpa AI / Fallback */}
          {perf.aiEvaluation && (
            <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-[#F8FAFC]">
                  <Bot className="w-4 h-4 text-[#D4AF37]" />
                  <span>{lang === 'id' ? 'Evaluasi Validasi AI' : 'AI Signal Validation Evaluation'}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11px]">
                  <span className="text-[#94A3B8]">Dievaluasi: <strong className="text-[#F8FAFC]">{perf.aiEvaluation.totalEvaluated}</strong></span>
                  <span className="text-[#10B981]">Approved: <strong>{perf.aiEvaluation.approvedCount}</strong></span>
                  <span className="text-[#EF4444]">Rejected: <strong>{perf.aiEvaluation.rejectedCount}</strong></span>
                  <span className="text-amber-300">Waiting: <strong>{perf.aiEvaluation.waitingCount}</strong></span>
                  <span className="text-[#94A3B8]">Unavailable: <strong>{perf.aiEvaluation.unavailableCount}</strong></span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono-num tabular-nums">
                <div className="rounded-xl bg-[#080D15] border border-[#10B981]/30 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-sans font-bold text-[#6EE7B7]">
                      {lang === 'id' ? 'Dengan Validasi AI (APPROVED)' : 'AI Approved Cohort'}
                    </span>
                    <span className="text-[#10B981] font-extrabold text-sm">
                      {perf.aiEvaluation.withAiValidation.winRatePct.toFixed(2)}% WR
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-[11px]">
                    <div>
                      <span className="text-[#64748B] block font-sans text-[10px]">W / L (BE/Exp)</span>
                      <span className="text-[#F8FAFC] font-bold">
                        {perf.aiEvaluation.withAiValidation.wins}W / {perf.aiEvaluation.withAiValidation.losses}L
                      </span>
                      <span className="block text-[10px] text-[#94A3B8]">
                        {perf.aiEvaluation.withAiValidation.breakEvens} BE · {perf.aiEvaluation.withAiValidation.expiredCount} Exp
                      </span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block font-sans text-[10px]">Profit Factor</span>
                      <span className="text-[#D4AF37] font-bold">
                        {perf.aiEvaluation.withAiValidation.profitFactor.toFixed(2)}
                      </span>
                      <span className="block text-[10px] text-[#94A3B8]">
                        Aktif: {perf.aiEvaluation.withAiValidation.activeCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block font-sans text-[10px]">Expectancy / Net</span>
                      <span className={perf.aiEvaluation.withAiValidation.expectancyR >= 0 ? 'text-[#10B981] font-bold' : 'text-[#EF4444] font-bold'}>
                        {perf.aiEvaluation.withAiValidation.expectancyR >= 0 ? '+' : ''}
                        {perf.aiEvaluation.withAiValidation.expectancyR.toFixed(2)}R
                      </span>
                      <span className="block text-[10px] text-[#94A3B8]">
                        Net {perf.aiEvaluation.withAiValidation.netR >= 0 ? '+' : ''}{perf.aiEvaluation.withAiValidation.netR.toFixed(2)}R
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl bg-[#080D15] border border-slate-800 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-sans font-bold text-[#CBD5E1]">
                      {lang === 'id' ? 'Tanpa AI / Fallback / Legacy' : 'Unvalidated / Fallback Cohort'}
                    </span>
                    <span className="text-sky-300 font-extrabold text-sm">
                      {perf.aiEvaluation.withoutAiValidation.winRatePct.toFixed(2)}% WR
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-[11px]">
                    <div>
                      <span className="text-[#64748B] block font-sans text-[10px]">W / L (BE/Exp)</span>
                      <span className="text-[#F8FAFC] font-bold">
                        {perf.aiEvaluation.withoutAiValidation.wins}W / {perf.aiEvaluation.withoutAiValidation.losses}L
                      </span>
                      <span className="block text-[10px] text-[#94A3B8]">
                        {perf.aiEvaluation.withoutAiValidation.breakEvens} BE · {perf.aiEvaluation.withoutAiValidation.expiredCount} Exp
                      </span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block font-sans text-[10px]">Profit Factor</span>
                      <span className="text-[#D4AF37] font-bold">
                        {perf.aiEvaluation.withoutAiValidation.profitFactor.toFixed(2)}
                      </span>
                      <span className="block text-[10px] text-[#94A3B8]">
                        Aktif: {perf.aiEvaluation.withoutAiValidation.activeCount}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block font-sans text-[10px]">Expectancy / Net</span>
                      <span className={perf.aiEvaluation.withoutAiValidation.expectancyR >= 0 ? 'text-[#10B981] font-bold' : 'text-[#EF4444] font-bold'}>
                        {perf.aiEvaluation.withoutAiValidation.expectancyR >= 0 ? '+' : ''}
                        {perf.aiEvaluation.withoutAiValidation.expectancyR.toFixed(2)}R
                      </span>
                      <span className="block text-[10px] text-[#94A3B8]">
                        Net {perf.aiEvaluation.withoutAiValidation.netR >= 0 ? '+' : ''}{perf.aiEvaluation.withoutAiValidation.netR.toFixed(2)}R
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {(perf.aiEvaluation.byPair.length > 0 || perf.aiEvaluation.byTimeframe.length > 0) && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse tabular-nums font-mono-num text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-800 text-[10px] uppercase text-[#64748B]">
                        <th className="py-1.5 pr-2">Segment</th>
                        <th className="py-1.5 px-2 text-right">App / Rej / Wait / Unavail</th>
                        <th className="py-1.5 px-2 text-right">AI Approved WR</th>
                        <th className="py-1.5 pl-2 text-right">Non-AI WR</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {perf.aiEvaluation.byPair.map((row) => (
                        <tr key={`ai-pair-${row.pair}`}>
                          <td className="py-1.5 pr-2 font-sans font-semibold text-[#F8FAFC]">{row.pair}</td>
                          <td className="py-1.5 px-2 text-right text-[#CBD5E1]">
                            {row.approvedCount} / {row.rejectedCount} / {row.waitingCount} / {row.unavailableCount}
                          </td>
                          <td className="py-1.5 px-2 text-right text-[#10B981] font-bold">
                            {row.approvedWinRatePct.toFixed(1)}% ({row.approvedWins}W/{row.approvedLosses}L)
                          </td>
                          <td className="py-1.5 pl-2 text-right text-sky-300">
                            {row.unvalidatedWinRatePct.toFixed(1)}% ({row.unvalidatedWins}W/{row.unvalidatedLosses}L)
                          </td>
                        </tr>
                      ))}
                      {perf.aiEvaluation.byTimeframe.map((row) => (
                        <tr key={`ai-tf-${row.timeframe}`}>
                          <td className="py-1.5 pr-2 font-bold text-sky-300">{row.timeframe}</td>
                          <td className="py-1.5 px-2 text-right text-[#CBD5E1]">
                            {row.approvedCount} / {row.rejectedCount} / {row.waitingCount} / {row.unavailableCount}
                          </td>
                          <td className="py-1.5 px-2 text-right text-[#10B981] font-bold">
                            {row.approvedWinRatePct.toFixed(1)}% ({row.approvedWins}W/{row.approvedLosses}L)
                          </td>
                          <td className="py-1.5 pl-2 text-right text-sky-300">
                            {row.unvalidatedWinRatePct.toFixed(1)}% ({row.unvalidatedWins}W/{row.unvalidatedLosses}L)
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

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
                    {fmtSignedPips(detailSignal.signal.runningPips, detailSignal.signal.instrument, detailSignal.signal.pipUnit)} ({fmtSignedPct(detailSignal.signal.runningPnlPct)})
                  </div>
                </div>
              )}
              {detailSignal.signal.realizedPips !== null && detailSignal.signal.realizedPips !== undefined && (
                <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800">
                  <div className="text-[#64748B] text-[10px]">
                    Hasil Realisasi ({detailSignal.signal.realizedTargetLabel || 'HIT'})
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
                    {fmtSignedPips(detailSignal.signal.realizedPips, detailSignal.signal.instrument, detailSignal.signal.pipUnit)} ({fmtSignedPct(detailSignal.signal.realizedPnlPct)})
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

            {(() => {
              const detInd = (detailSignal.signal.indicatorsJson || {}) as Record<string, unknown>;
              const detAi = (detailSignal.signal.aiMeta ||
                (detInd.aiMeta as SignalAiMetadata | undefined) ||
                null) as SignalAiMetadata | null;
              if (!detAi) return null;
              const badge = getAiValidationBadgeStyle(detAi.aiValidation);
              return (
                <div className="rounded-xl bg-[#080D15] border border-slate-800 p-3.5 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-bold text-[#F8FAFC]">
                      <Bot className="w-4 h-4 text-[#D4AF37]" />
                      <span>{lang === 'id' ? 'Audit Validasi Sinyal AI' : 'AI Signal Validation Audit'}</span>
                      <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 font-mono-num text-[11px]">
                      <span>
                        Bias: <strong className={getAiBiasColor(detAi.aiMarketBias)}>{detAi.aiMarketBias}</strong>
                      </span>
                      <span>
                        AI Confidence:{' '}
                        <strong className="text-[#F3D97E]">
                          {detAi.aiConfidenceScore !== null ? `${detAi.aiConfidenceScore}/100` : '—'}
                        </strong>
                      </span>
                    </div>
                  </div>
                  <p className="text-[#CBD5E1] leading-relaxed">{detAi.aiSummary}</p>
                  {detAi.idealEntryZone && (
                    <div className="rounded-lg bg-[#0B111C] border border-slate-800 px-2.5 py-1.5 text-[11px] font-mono-num text-sky-300">
                      {lang === 'id' ? 'Area Entry Ideal:' : 'Ideal Entry Zone:'} {detAi.idealEntryZone}
                    </div>
                  )}
                  {Array.isArray(detAi.aiConfidenceFactors) && detAi.aiConfidenceFactors.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-bold uppercase text-[#F3D97E]">
                        {lang === 'id' ? 'Breakdown Faktor Confidence AI' : 'Explainable AI Confidence Factors'}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {detAi.aiConfidenceFactors.map((cf, idx) => (
                          <div
                            key={idx}
                            className="rounded-lg bg-[#0B111C] border border-slate-800 px-2.5 py-1.5 flex items-start justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-[10px] font-semibold text-[#F8FAFC]">{cf.factor}</div>
                              <div className="text-[10px] text-[#94A3B8]">{cf.detail}</div>
                            </div>
                            <span
                              className={`text-[9px] font-mono-num font-bold uppercase shrink-0 ${
                                cf.impact === 'positive'
                                  ? 'text-[#10B981]'
                                  : cf.impact === 'negative'
                                  ? 'text-[#EF4444]'
                                  : 'text-[#94A3B8]'
                              }`}
                            >
                              {cf.impact}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {detAi.rejectionReason && (
                    <div className="text-[11px] text-red-300 font-semibold">
                      {lang === 'id' ? 'Alasan Hold / Penolakan:' : 'Hold / Rejection Reason:'} {detAi.rejectionReason}
                    </div>
                  )}
                  {detAi.supportingFactors.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-bold uppercase text-[#10B981]">
                        {lang === 'id' ? 'Faktor Pendukung AI' : 'AI Supporting Factors'}
                      </div>
                      <ul className="space-y-0.5 text-[11px] text-[#CBD5E1]">
                        {detAi.supportingFactors.map((f, idx) => (
                          <li key={idx}>• {f}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {detAi.mainRisks.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-bold uppercase text-amber-300">
                        {lang === 'id' ? 'Risiko Utama' : 'Main Risks'}
                      </div>
                      <ul className="space-y-0.5 text-[11px] text-amber-200/90">
                        {detAi.mainRisks.map((r, idx) => (
                          <li key={idx}>• {r}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {detAi.invalidationConditions && (
                    <div className="text-[11px] text-[#EF4444]/90">
                      <strong className="uppercase text-[10px]">
                        {lang === 'id' ? 'Kondisi Invalidasi: ' : 'Invalidation: '}
                      </strong>
                      {detAi.invalidationConditions}
                    </div>
                  )}
                  <div className="text-[10px] font-mono-num text-[#64748B]">
                    Model: {detAi.model} · {new Date(detAi.analyzedAt).toLocaleString()}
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
