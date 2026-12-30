import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, BellRing, Clock, RefreshCw, Sparkles, Wifi, WifiOff, X } from 'lucide-react';
import { apiRequest, getUserSessionToken } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { formatSignalPnlText, formatSignalTimeWib } from '../../lib/signalMetrics.ts';
import {
  AiRejectedSetupItem,
  IndicatorOverlaySeriesDto,
  MarketFeedHealth,
  MiniAppView,
  PairAiMarketSummaryDto,
  ScannerTelemetryDto,
  SignalMilestoneEventDto,
  TradingSignalItem,
} from './types.ts';
import { ActiveSignalCard } from './signals/ActiveSignalCard.tsx';
import { SignalAnalyticsView } from './signals/SignalAnalyticsView.tsx';
import { SignalDetailModal } from './signals/SignalDetailModal.tsx';
import { SignalFilterBar } from './signals/SignalFilterBar.tsx';
import { SignalHistoryList } from './signals/SignalHistoryList.tsx';
import { SignalSummaryCards } from './signals/SignalSummaryCards.tsx';
import {
  formatSignalDateTimeWib,
  isSignalOpenState,
  PerformanceStatsPayload,
  SIGNAL_TIMEFRAME_ORDER,
  SignalDetailState,
  SignalFilterTab,
  sortSignalTimeframes,
  WaitSetupItem,
} from './signals/signalTypes.ts';

interface Props {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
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
    // ignore storage errors
  }
}

function formatMilestoneToast(ev: SignalMilestoneEventDto, lang: Lang): {
  title: string;
  body: string;
  cls: string;
} {
  const pnlTxt =
    ev.pips !== null && ev.pips !== undefined
      ? `${formatSignalPnlText(ev.pips, ev.instrument, 'pips')}${
          ev.pnlPct !== null && ev.pnlPct !== undefined
            ? ` (${ev.pnlPct >= 0 ? '+' : ''}${ev.pnlPct.toFixed(2)}%)`
            : ''
        }`
      : null;

  switch (ev.milestoneKey) {
    case 'TP3_HIT':
    case 'TP2_HIT':
    case 'TP1_HIT': {
      const tpTag = ev.milestoneKey.replace('_HIT', '');
      return {
        title: `${ev.instrument} ${ev.direction} · ${ev.partialTp1 && ev.milestoneKey === 'TP1_HIT' ? 'TP1 PARSIAL' : `${tpTag} HIT`}`,
        body: [ev.levelPrice ? `Target ${ev.levelPrice}` : null, pnlTxt].filter(Boolean).join(' · '),
        cls: 'border-[#10B981]/50 bg-[#14100C]/95 text-[#10B981]',
      };
    }
    case 'BE_ACTIVE':
      return {
        title: `${ev.instrument} ${ev.direction} · BE ACTIVE`,
        body: ev.beLevel
          ? `${lang === 'id' ? 'SL digeser ke entry' : 'SL moved to entry'} ${ev.beLevel}`
          : lang === 'id'
          ? 'Break Even aktif'
          : 'Break Even protected',
        cls: 'border-orange-400/50 bg-[#14100C]/95 text-orange-300',
      };
    case 'BE_CLOSED':
      return {
        title: `${ev.instrument} ${ev.direction} · ${ev.partialTp1 ? 'TP1 PARSIAL · BE' : 'BE CLOSED'}`,
        body: pnlTxt || formatSignalPnlText(0, ev.instrument, 'pips'),
        cls: 'border-orange-400/50 bg-[#14100C]/95 text-orange-300',
      };
    case 'SL_HIT':
      return {
        title: `${ev.instrument} ${ev.direction} · SL HIT`,
        body: [ev.levelPrice ? `SL ${ev.levelPrice}` : null, pnlTxt].filter(Boolean).join(' · '),
        cls: 'border-[#EF4444]/50 bg-[#14100C]/95 text-[#EF4444]',
      };
    default:
      return {
        title: `${ev.instrument} ${ev.direction} · EXPIRED`,
        body: lang === 'id' ? 'Setup melewati batas waktu.' : 'Setup exceeded validity window.',
        cls: 'border-[#3A2E22] bg-[#14100C]/95 text-[#D6C9BB]',
      };
  }
}

export function SignalsIntelligenceView({ lang, onNavigate }: Props) {
  const [viewMode, setViewMode] = useState<'signals' | 'analytics'>('signals');
  const [filterTab, setFilterTab] = useState<SignalFilterTab>('all');
  const [instrumentFilter, setInstrumentFilter] = useState('');
  const [timeframeFilter, setTimeframeFilter] = useState('');

  const [signals, setSignals] = useState<TradingSignalItem[]>([]);
  const [perf, setPerf] = useState<PerformanceStatsPayload | null>(null);
  const [availableInstruments, setAvailableInstruments] = useState<string[]>(['XAU/USD']);
  const [marketHealth, setMarketHealth] = useState<MarketFeedHealth | null>(null);
  const [scannerTelemetry, setScannerTelemetry] = useState<ScannerTelemetryDto | null>(null);
  const [sessionStatus, setSessionStatus] = useState<Record<string, { open: boolean; rule: string }> | null>(null);
  const [calendarEvents, setCalendarEvents] = useState<
    Array<{ title: string; currency: string; impact: string; eventTime: string }>
  >([]);
  const [waitSetups, setWaitSetups] = useState<WaitSetupItem[]>([]);
  const [aiRejectedSetups, setAiRejectedSetups] = useState<AiRejectedSetupItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [perfLoading, setPerfLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [aiPair, setAiPair] = useState<'XAU/USD'>('XAU/USD');
  const [aiSummary, setAiSummary] = useState<PairAiMarketSummaryDto | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiRefreshing, setAiRefreshing] = useState(false);

  const [detailSignal, setDetailSignal] = useState<SignalDetailState | null>(null);
  const [signalAlertOn, setSignalAlertOn] = useState<boolean | null>(null);
  const [signalAlertBusy, setSignalAlertBusy] = useState(false);
  const [signalAlertMsg, setSignalAlertMsg] = useState<string | null>(null);
  const [aiLearning, setAiLearning] = useState<{ lessonDate: string; summary: string } | null>(null);

  useEffect(() => {
    apiRequest<{ learning: { lessonDate: string; summary: string } | null }>('/api/public/signal-learning')
      .then((r) => setAiLearning(r.learning))
      .catch(() => setAiLearning(null));
  }, []);

  useEffect(() => {
    apiRequest<{ prefs: { signalAlertOptIn?: boolean } }>('/api/member/notif-prefs')
      .then((r) => setSignalAlertOn(Boolean(r.prefs?.signalAlertOptIn)))
      .catch(() => setSignalAlertOn(false));
  }, []);

  const toggleSignalAlert = async () => {
    if (signalAlertBusy || signalAlertOn === null) return;
    const next = !signalAlertOn;
    setSignalAlertBusy(true);
    setSignalAlertMsg(null);
    try {
      const r = await apiRequest<{ prefs: { signalAlertOptIn?: boolean } }>('/api/member/notif-prefs', {
        method: 'PATCH',
        body: JSON.stringify({ signalAlertOptIn: next }),
      });
      setSignalAlertOn(Boolean(r.prefs?.signalAlertOptIn));
      setSignalAlertMsg(next
        ? (lang === 'id' ? 'Alert aktif. Sinyal baru + update TP/SL dikirim ke bot Telegram.' : 'Alert on. New signals + TP/SL updates go to the Telegram bot.')
        : (lang === 'id' ? 'Alert dimatikan.' : 'Alert off.'));
    } catch {
      setSignalAlertMsg(lang === 'id' ? 'Gagal mengubah alert. Alert khusus VIP Gold ke atas.' : 'Could not change alert. Gold+ only.');
    } finally {
      setSignalAlertBusy(false);
    }
  };
  const [toastEvents, setToastEvents] = useState<SignalMilestoneEventDto[]>([]);

  const seenEventsRef = useRef<Set<number>>(loadSeenEventIds());
  const pollInFlightRef = useRef(false);
  const eventBaselineInitializedRef = useRef(false);
  const detailRequestIdRef = useRef(0);

  const nextNews = useMemo(() => {
    const now = Date.now();
    const upcoming = calendarEvents
      .filter((e) => e.impact === 'high' && Number.isFinite(new Date(e.eventTime).getTime()) && new Date(e.eventTime).getTime() > now)
      .sort((a, b) => new Date(a.eventTime).getTime() - new Date(b.eventTime).getTime());
    return upcoming[0] ?? null;
  }, [calendarEvents]);

  const newsCountdown = nextNews
    ? (() => {
        const mins = Math.max(0, Math.round((new Date(nextNews.eventTime).getTime() - Date.now()) / 60000));
        if (mins < 60) return `${lang === 'id' ? 'dalam' : 'in'} ${mins}m`;
        if (mins < 1440) return `${lang === 'id' ? 'dalam' : 'in'} ${Math.floor(mins / 60)}j ${mins % 60}m`;
        return formatSignalDateTimeWib(nextNews.eventTime);
      })()
    : null;

  const loadSignalsAndStats = useCallback(
    async (isManualRefresh = false) => {
      if (isManualRefresh) setRefreshing(true);
      try {
        const sigParams = new URLSearchParams();
        sigParams.set('bucket', filterTab);
        if (instrumentFilter) sigParams.set('instrument', instrumentFilter);
        if (timeframeFilter) sigParams.set('timeframe', timeframeFilter);

        const perfParams = new URLSearchParams();
        if (instrumentFilter) perfParams.set('instrument', instrumentFilter);
        if (timeframeFilter) perfParams.set('timeframe', timeframeFilter);

        const [sigSettled, perfSettled, calRes] = await Promise.allSettled([
          apiRequest<{
            signals: TradingSignalItem[];
            marketHealth?: MarketFeedHealth;
            scannerTelemetry?: ScannerTelemetryDto;
            sessionStatus?: Record<string, { open: boolean; rule: string }>;
            availableInstruments?: string[];
            waitSetups?: WaitSetupItem[];
            aiRejectedSetups?: AiRejectedSetupItem[];
            recentEvents?: SignalMilestoneEventDto[];
          }>(`/api/signals?${sigParams.toString()}`),
          apiRequest<PerformanceStatsPayload>(
            `/api/signals/performance${perfParams.toString() ? `?${perfParams.toString()}` : ''}`
          ),
          apiRequest<{
            events: Array<{ title: string; currency: string; impact: string; eventTime: string }>;
          }>('/api/economic-calendar').catch(() => null),
        ]);

        if (sigSettled.status === 'rejected') throw sigSettled.reason;
        const sigRes = sigSettled.value;
        const perfRes = perfSettled.status === 'fulfilled' ? perfSettled.value : null;
        setSignals(sigRes.signals || []);
        if (sigRes.marketHealth) setMarketHealth(sigRes.marketHealth);
        else if (perfRes?.marketHealth) setMarketHealth(perfRes.marketHealth);
        if (sigRes.scannerTelemetry) setScannerTelemetry(sigRes.scannerTelemetry);
        else if (perfRes?.scannerTelemetry) setScannerTelemetry(perfRes.scannerTelemetry);
        if (sigRes.sessionStatus) setSessionStatus(sigRes.sessionStatus);
        if (calRes.status === 'fulfilled' && calRes.value?.events) setCalendarEvents(calRes.value.events);
        if (sigRes.availableInstruments?.length) {
          setAvailableInstruments(sigRes.availableInstruments);
        }
        setWaitSetups(sigRes.waitSetups || []);
        setAiRejectedSetups(sigRes.aiRejectedSetups || []);
        if (perfRes) setPerf(perfRes);
        setErrorMsg(null);

        const incomingEvents = sigRes.recentEvents || [];
        if (!eventBaselineInitializedRef.current) {
          for (const ev of incomingEvents) seenEventsRef.current.add(ev.id);
          saveSeenEventIds(seenEventsRef.current);
          eventBaselineInitializedRef.current = true;
        } else {
          const fresh = incomingEvents.filter((ev) => !seenEventsRef.current.has(ev.id));
          if (fresh.length > 0) {
            for (const ev of fresh) seenEventsRef.current.add(ev.id);
            saveSeenEventIds(seenEventsRef.current);
            setToastEvents((prev) => [...fresh.slice(0, 3), ...prev].slice(0, 4));
          }
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : lang === 'id'
            ? 'Gagal memuat data signal.'
            : 'Failed to load signals.'
        );
      } finally {
        setLoading(false);
        setPerfLoading(false);
        setRefreshing(false);
      }
    },
    [filterTab, instrumentFilter, timeframeFilter, lang]
  );

  const loadAiMarketSummary = useCallback(
    async (pair: 'XAU/USD', forceRefresh = false) => {
      if (forceRefresh) setAiRefreshing(true);
      else setAiLoading(true);
      try {
        const res = forceRefresh
          ? await apiRequest<PairAiMarketSummaryDto>('/api/signals/ai-summary/refresh', {
              method: 'POST',
              body: JSON.stringify({ instrument: pair, language: lang }),
            })
          : await apiRequest<PairAiMarketSummaryDto>(
              `/api/signals/ai-summary?instrument=${encodeURIComponent(pair)}&lang=${lang}`
            );
        setAiSummary(res);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Ringkasan AI gagal dimuat.');
      } finally {
        setAiLoading(false);
        setAiRefreshing(false);
      }
    },
    [lang]
  );

  useEffect(() => {
    setLoading(true);
    loadSignalsAndStats(false);
  }, [loadSignalsAndStats]);

  // Live view: re-fetch every 5s so spot price, running P/L and TP
  // progress keep moving without a manual refresh. Polls pause while the
  // tab is hidden and fire once immediately when it becomes visible again;
  // a slow request never stacks overlapping polls.
  useEffect(() => {
    const tick = () => {
      if (document.hidden || pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      loadSignalsAndStats(false).finally(() => {
        pollInFlightRef.current = false;
      });
    };
    const timer = window.setInterval(tick, 5_000);
    const onVisibility = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadSignalsAndStats]);

  useEffect(() => {
    if (viewMode === 'analytics') {
      loadAiMarketSummary(aiPair, false);
    }
  }, [viewMode, aiPair, loadAiMarketSummary]);

  const openSignalDetail = useCallback(async (sig: TradingSignalItem) => {
    if (sig.locked) return;
    const reqId = ++detailRequestIdRef.current;

    // Immediately open modal centered in viewport with exact clicked signal data
    setDetailSignal({
      signal: sig,
      decimals: sig.decimals ?? 2,
      loading: true,
      candles: [],
      overlays: null,
      source: 'Verified OHLCV',
      history: [],
    });

    const [chartRes, histRes] = await Promise.all([
      apiRequest<{
        signal: TradingSignalItem;
        decimals?: number;
        source?: string;
        reason?: string;
        overlays?: IndicatorOverlaySeriesDto | null;
        candles: Array<{
          time: number;
          open: number;
          high: number;
          low: number;
          close: number;
          volume?: number;
        }>;
      }>(`/api/signals/${sig.id}/chart`).catch(() => ({
        signal: sig,
        decimals: sig.decimals ?? 2,
        source: 'Stored OHLCV',
        reason: undefined,
        overlays: null,
        candles: [],
      })),
      apiRequest<{ history: Array<{ id: number; newStatus: string; changeNote: string; createdAt: string }> }>(
        `/api/signals/${sig.id}/history`
      ).catch(() => ({ history: [] })),
    ]);

    // Guard against rapid-click stale async resolution showing another signal's chart/details
    if (detailRequestIdRef.current !== reqId) return;

    setDetailSignal({
      signal: {
        ...sig,
        ...(chartRes.signal || {}),
        id: sig.id,
        aiMeta: chartRes.signal?.aiMeta ?? sig.aiMeta ?? null,
      },
      decimals: chartRes.decimals ?? sig.decimals ?? 2,
      loading: false,
      candles: chartRes.candles || [],
      overlays: chartRes.overlays || null,
      source: chartRes.source || 'Verified OHLCV',
      reason: chartRes.reason,
      history: histRes.history || [],
    });
  }, []);

  const closeSignalDetail = useCallback(() => {
    detailRequestIdRef.current += 1;
    setDetailSignal(null);
  }, []);

  const exportCsv = async () => {
    const token = getUserSessionToken();
    const params = new URLSearchParams({ format: 'csv' });
    if (timeframeFilter) params.set('timeframe', timeframeFilter);
    const res = await fetch(`/api/signals/performance?${params.toString()}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      setErrorMsg(lang === 'id' ? 'Export CSV gagal, coba lagi.' : 'CSV export failed.');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'juraganfx-signal-performance.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const { activeSignals, historySignals } = useMemo(() => {
    const active: TradingSignalItem[] = [];
    const history: TradingSignalItem[] = [];
    for (const s of signals) {
      if (isSignalOpenState(s)) active.push(s);
      else history.push(s);
    }
    return { activeSignals: active, historySignals: history };
  }, [signals]);

  const sortedWaitSetups = useMemo(() => sortSignalTimeframes(waitSetups), [waitSetups]);

  const showActiveSection = filterTab === 'all' || filterTab === 'active';
  const showHistorySection = filterTab !== 'active';

  const feedHealthy = marketHealth?.connectionStatus === 'connected';
  const activeCountFallback = activeSignals.length;
  const aiRateLimit = scannerTelemetry?.aiRateLimit;
  const lastScanText = scannerTelemetry?.lastScanAt
    ? formatSignalDateTimeWib(scannerTelemetry.lastScanAt)
    : '—';
  const lastPriceText =
    scannerTelemetry?.lastPriceUpdateAt || marketHealth?.lastUpdatedAt
      ? formatSignalDateTimeWib(scannerTelemetry?.lastPriceUpdateAt || marketHealth?.lastUpdatedAt)
      : '—';

  return (
    <div className="space-y-5 pb-24 sm:pb-10">
      {/* Milestone Toasts */}
      {toastEvents.length > 0 && (
        <div className="fixed top-16 right-3 left-3 sm:left-auto sm:w-96 z-[70] space-y-2 pointer-events-none">
          {toastEvents.map((ev) => {
            const styled = formatMilestoneToast(ev, lang);
            return (
              <div
                key={ev.id}
                className={`pointer-events-auto rounded-xl border px-3.5 py-2.5 shadow-xl flex items-start justify-between gap-2.5 ${styled.cls}`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <BellRing className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{styled.title}</div>
                    {styled.body && (
                      <div className="text-[11px] font-mono-num text-[#EDE4D8] mt-0.5">
                        {styled.body}
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setToastEvents((prev) => prev.filter((x) => x.id !== ev.id))}
                  className="text-[#B8A99A] hover:text-white p-1 shrink-0"
                  aria-label="Dismiss notification"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* A. Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#FFF8F0]">Signal</h1>
            {marketHealth && (
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-mono-num ${
                  feedHealthy ? 'text-[#10B981]' : 'text-amber-400'
                }`}
              >
                {feedHealthy ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                <span>{feedHealthy ? 'LIVE' : 'DELAYED'}</span>
              </span>
            )}
          </div>
          <p className="text-xs text-[#B8A99A] mt-0.5">
            {lang === 'id'
              ? 'Setup trading terverifikasi · Eksekusi & statistik real-time (WIB · pips).'
              : 'Verified trading setups · Real-time execution & statistics (WIB · pips).'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-[#14110E] border border-[#241C15] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('signals')}
              className={`min-h-[40px] px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'signals'
                  ? 'bg-[#F97316] text-[#0D0B09]'
                  : 'text-[#D6C9BB] hover:text-white'
              }`}
            >
              Feed
            </button>
            <button
              type="button"
              onClick={() => setViewMode('analytics')}
              className={`min-h-[40px] px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'analytics'
                  ? 'bg-[#F97316] text-[#0D0B09]'
                  : 'text-[#D6C9BB] hover:text-white'
              }`}
            >
              {lang === 'id' ? 'Analitik' : 'Analytics'}
            </button>
          </div>

          <button
            type="button"
            onClick={() => loadSignalsAndStats(true)}
            disabled={refreshing}
            aria-label={lang === 'id' ? 'Refresh signal' : 'Refresh signals'}
            className="min-h-[44px] px-3 rounded-xl bg-[#14110E] border border-[#241C15] hover:border-[#3A2E22] text-xs font-medium text-[#EDE4D8] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#F97316] ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Scanner Diagnostics & Live Feed Telemetry Strip */}
      <div className="rounded-2xl bg-[#14110E] border border-[#241C15]/80 px-4 py-3 grid grid-cols-2 lg:grid-cols-4 gap-3 text-[11px] font-mono-num tabular-nums">
        <div className="min-w-0">
          <span className="text-[#B8A99A] block">
            {lang === 'id' ? 'Scan Terakhir' : 'Last Scan'}
          </span>
          <span className="text-[#F7F1E8] font-semibold mt-0.5 inline-flex items-center gap-1 truncate">
            <Clock className="w-3 h-3 text-[#F97316] shrink-0" />
            <span className="truncate">{lastScanText}</span>
          </span>
        </div>
        <div className="min-w-0">
          <span className="text-[#B8A99A] block">
            {lang === 'id' ? 'Update Harga' : 'Price Update'}
          </span>
          <span className="text-[#F7F1E8] font-semibold mt-0.5 block truncate">{lastPriceText}</span>
        </div>
        <div className="min-w-0">
          <span className="text-[#B8A99A] block">Pair &amp; TF</span>
          <span className="text-[#F7F1E8] font-semibold mt-0.5 block truncate">
            {(scannerTelemetry?.pairsChecked?.length
              ? scannerTelemetry.pairsChecked
              : availableInstruments
            ).join(', ')}{' '}
            · {SIGNAL_TIMEFRAME_ORDER.join('–')}
          </span>
        </div>
        <div className="min-w-0">
          <span className="text-[#B8A99A] block">
            {lang === 'id' ? 'Evaluasi Setup' : 'Setups Evaluated'}
          </span>
          <span className="text-[#F7F1E8] font-semibold mt-0.5 block truncate">
            {scannerTelemetry?.setupsEvaluated ?? sortedWaitSetups.length}{' '}
            {lang === 'id' ? 'diperiksa' : 'checked'} · {sortedWaitSetups.length} WAIT
          </span>
        </div>
      </div>

      {/* Gemini 429 Cooldown Banner (never silent, scanner continues across pairs) */}
      {aiRateLimit?.isRateLimited && (
        <div
          role="status"
          className="rounded-xl bg-amber-500/10 border border-amber-400/35 px-4 py-3 text-xs text-amber-200 flex items-start gap-2.5"
        >
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0 space-y-0.5">
            <div className="font-semibold">
              {lang === 'id'
                ? `Validasi AI Gemini sedang cooldown (${aiRateLimit.retryAfterSeconds}d)`
                : `Gemini AI Validation in cooldown (${aiRateLimit.retryAfterSeconds}s)`}
            </div>
            <p className="text-[11px] text-amber-100/80">
              {aiRateLimit.message ||
                (lang === 'id'
                  ? 'Scanner kuantitatif tetap berjalan normal untuk semua pair sembari menunggu kuota API Gemini pulih.'
                  : 'Quantitative scanner continues across all pairs while waiting for Gemini API quota recovery.')}
            </p>
          </div>
        </div>
      )}

      {/* Error State */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30 px-4 py-3 text-xs text-[#FCA5A5] flex items-center justify-between gap-3"
        >
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => loadSignalsAndStats(true)}
            className="text-xs font-semibold text-white underline shrink-0"
          >
            {lang === 'id' ? 'Coba lagi' : 'Retry'}
          </button>
        </div>
      )}

      {/* B. Summary Cards */}
      <SignalSummaryCards
        perf={perf}
        activeCountFallback={activeCountFallback}
        loading={perfLoading}
        lang={lang}
      />

      {/* Ensemble signal summary */}
      <div className="rounded-2xl bg-amber-500/10 border border-amber-400/25 px-3.5 py-2.5 text-[11px] text-amber-200 inline-flex items-center gap-1.5">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>
          {lang === 'id'
            ? 'Ensemble XAU >10 sinyal/hari M5/M15, TP bertingkat 1,0R/1,6R/2,0R. Backtest seminggu terakhir biaya Zero: 13,0/hari, TP1 HIT 60%, BE 20%, PF 1,494 +920 pips, SL x1,5 cap 60 pips. Disarankan akun Zero Exness (komisi XAUUSD $5,50/lot/sisi, spread bisa tidak nol).'
            : 'Ensemble XAU >10 signals/day M5/M15, tiered TP 1.0R/1.6R/2.0R. Last-week Zero-account cost backtest: 13.0/day, TP1 hit 60%, BE 20%, PF 1.494 +920 pips, SL x1.5 capped at 60 pips. Exness Zero account recommended (XAUUSD commission $5.50/lot/side, spread may be non-zero).'}
        </span>
      </div>

      {/* Alert sinyal ke bot Telegram (opt-in, Gold+) */}
      <div className="rounded-2xl bg-[#12100D] border border-amber-400/25 px-3.5 py-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-bold text-white inline-flex items-center gap-1.5">
            <BellRing className="w-4 h-4 text-amber-400 shrink-0" />
            {lang === 'id' ? 'Alert Sinyal ke Bot Telegram' : 'Signal Alerts to Telegram Bot'}
          </div>
          <div className="text-[11px] text-[#B8A99A] mt-0.5">
            {signalAlertMsg || (lang === 'id'
              ? 'Sinyal baru + update TP/SL dikirim ke @juraganfxvip_bot. Khusus VIP Gold ke atas.'
              : 'New signals + TP/SL updates sent to @juraganfxvip_bot. VIP Gold and above.')}
          </div>
        </div>
        <button
          type="button"
          onClick={toggleSignalAlert}
          disabled={signalAlertBusy || signalAlertOn === null}
          aria-pressed={Boolean(signalAlertOn)}
          className={`shrink-0 rounded-full px-3.5 py-2 text-[11px] font-extrabold transition ${signalAlertOn ? 'bg-gradient-to-r from-amber-400 to-orange-500 text-black' : 'bg-white/[0.06] border border-white/15 text-[#D6C9BB]'} disabled:opacity-50`}
        >
          {signalAlertOn === null ? '…' : signalAlertOn ? (lang === 'id' ? 'AKTIF' : 'ON') : (lang === 'id' ? 'AKTIFKAN' : 'TURN ON')}
        </button>
      </div>

      {/* AI belajar harian dari hasil sinyal */}
      <div className="rounded-2xl bg-[#12100D] border border-amber-400/25 px-3.5 py-3">
        <div className="text-xs font-bold text-white inline-flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
          {lang === 'id' ? 'AI Belajar Harian' : 'AI Daily Learning'}
        </div>
        <div className="text-[11px] text-[#B8A99A] mt-0.5">
          {aiLearning
            ? (lang === 'id'
              ? `Terakhir belajar dari sinyal ${aiLearning.lessonDate}: ${aiLearning.summary}`
              : `Last learned from ${aiLearning.lessonDate} signals: ${aiLearning.summary}`)
            : (lang === 'id'
              ? 'AI menganalisis hasil sinyal tiap hari dan menyimpan pelajarannya sebagai memori untuk chat AI.'
              : 'The AI reviews signal results daily and stores the lessons as memory for the AI chat.')}
        </div>
      </div>

      {/* B2. Market Regime Strip */}
      <div className="rounded-2xl bg-[#12100D] border border-white/[0.07] px-3.5 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]">
        <span className="inline-flex items-center gap-1.5 text-[#D6C9BB]">
          {marketHealth?.connectionStatus === 'connected' ? (
            <Wifi className="w-3.5 h-3.5 text-[#10B981]" />
          ) : (
            <WifiOff className="w-3.5 h-3.5 text-amber-400" />
          )}
          <span>
            {lang === 'id' ? 'Feed' : 'Feed'}{' '}
            {marketHealth?.connectionStatus === 'connected'
              ? lang === 'id'
                ? 'terhubung'
                : 'connected'
              : marketHealth?.connectionStatus === 'degraded'
                ? lang === 'id'
                  ? 'terlambat'
                  : 'degraded'
                : lang === 'id'
                  ? 'tidak tersedia'
                  : 'unavailable'}
          </span>
        </span>
        {scannerTelemetry?.lastScanAt && (
          <span className="inline-flex items-center gap-1.5 text-[#D6C9BB]">
            <Clock className="w-3.5 h-3.5 text-[#F97316]" />
            <span>
              {lang === 'id' ? 'Scan' : 'Scan'} {formatSignalTimeWib(scannerTelemetry.lastScanAt)} ·{' '}
              {scannerTelemetry.pairsChecked?.length ?? 0} pair · {scannerTelemetry.setupsEvaluated ?? 0}{' '}
              {lang === 'id' ? 'setup diperiksa' : 'setups checked'}
            </span>
          </span>
        )}
        {scannerTelemetry?.formationPaused && (
          <span className="inline-flex items-center gap-1.5 text-amber-300">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
            <span>
              {lang === 'id'
                ? 'Pembentukan sinyal dijeda sementara'
                : 'Signal formation paused'}
            </span>
          </span>
        )}
        {sessionStatus &&
          ['XAU/USD'].map((sym) => {
            const st = sessionStatus[sym];
            if (!st) return null;
            return (
              <span key={sym} className="inline-flex items-center gap-1.5 text-[#D6C9BB] font-mono-num">
                <span className={`w-1.5 h-1.5 rounded-full ${st.open ? 'bg-[#10B981]' : 'bg-[#EF4444]'}`} />
                <span>
                  {sym} {st.open ? (lang === 'id' ? 'Buka' : 'Open') : lang === 'id' ? 'Tutup' : 'Closed'}
                </span>
              </span>
            );
          })}
        {nextNews && (
          <span className="inline-flex items-center gap-1.5 text-[#D6C9BB] min-w-0">
            <BellRing className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="truncate">
              {nextNews.title} ({nextNews.currency}) · {newsCountdown}
            </span>
          </span>
        )}
      </div>

      {viewMode === 'analytics' ? (
        <SignalAnalyticsView
          perf={perf}
          perfLoading={perfLoading}
          aiPair={aiPair}
          onAiPairChange={setAiPair}
          aiSummary={aiSummary}
          aiLoading={aiLoading}
          aiRefreshing={aiRefreshing}
          onRefreshAiSummary={() => loadAiMarketSummary(aiPair, true)}
          waitSetups={sortedWaitSetups}
          aiRejectedSetups={aiRejectedSetups}
          scannerTelemetry={scannerTelemetry}
          onExportCsv={exportCsv}
          lang={lang}
        />
      ) : (
        <>
          {/* C. Filters & Tabs */}
          <SignalFilterBar
            activeTab={filterTab}
            onTabChange={setFilterTab}
            instrumentFilter={instrumentFilter}
            onInstrumentChange={setInstrumentFilter}
            timeframeFilter={timeframeFilter}
            onTimeframeChange={setTimeframeFilter}
            availableInstruments={availableInstruments}
            lang={lang}
          />

          {/* Loading Skeleton */}
          {loading ? (
            <div className="space-y-3">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="h-40 rounded-2xl bg-[#14110E] border border-[#241C15]/80 animate-pulse"
                />
              ))}
            </div>
          ) : (
            <div className="space-y-6">
              {/* D. Active Signals */}
              {showActiveSection && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-[#B8A99A]">
                      {lang === 'id' ? 'Signal Aktif' : 'Active Signals'} ({activeSignals.length})
                    </h2>
                  </div>

                  {activeSignals.length === 0 ? (
                    <div className="rounded-2xl bg-[#14110E] border border-[#241C15]/80 p-5 text-center space-y-2">
                      <p className="text-sm font-medium text-[#EDE4D8]">
                        {lang === 'id'
                          ? 'Belum ada posisi signal aktif saat ini.'
                          : 'No active signals running right now.'}
                      </p>
                      <p className="text-xs text-[#B8A99A]">
                        {sortedWaitSetups.length > 0
                          ? lang === 'id'
                            ? `Scanner aktif memeriksa ${sortedWaitSetups.length} kondisi WAIT pada M5–M15.`
                            : `Scanner actively tracking ${sortedWaitSetups.length} WAIT setups across M5–M15.`
                          : lang === 'id'
                          ? 'Sistem memantau konfluensi setup secara otomatis dan real-time.'
                          : 'System monitors market structure setups automatically in real time.'}
                      </p>
                      {sortedWaitSetups.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setViewMode('analytics')}
                          className="min-h-[40px] px-3.5 rounded-xl bg-[#0D0B09] border border-[#241C15] text-xs font-semibold text-[#F97316] inline-flex items-center gap-1.5"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>
                            {lang === 'id'
                              ? 'Lihat Alasan WAIT / Filtered'
                              : 'Inspect WAIT / Filtered Reasons'}
                          </span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                      {activeSignals.map((sig) => (
                        <ActiveSignalCard
                          key={sig.id}
                          signal={sig}
                          lang={lang}
                          onSelect={openSignalDetail}
                          onUnlockRequest={() => onNavigate?.('vip')}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* E. Watchlist WAIT / Filtered Compact Strip */}
              {sortedWaitSetups.length > 0 && (
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-[#B8A99A]">
                      {lang === 'id'
                        ? `Setup WAIT / Filtered (${sortedWaitSetups.length})`
                        : `WAIT / Filtered Setups (${sortedWaitSetups.length})`}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setViewMode('analytics')}
                      className="text-[11px] font-semibold text-[#F97316] hover:underline"
                    >
                      {lang === 'id' ? 'Detail Analitik →' : 'Full Analytics →'}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {sortedWaitSetups.slice(0, 4).map((w) => (
                      <div
                        key={`feed-wait-${w.symbol}-${w.timeframe}`}
                        className="rounded-xl bg-[#14110E] border border-[#241C15]/80 px-3.5 py-2.5 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between font-mono-num tabular-nums">
                          <span className="font-bold text-[#FFF8F0]">
                            {w.symbol} · {w.timeframe}
                          </span>
                          <span className="text-[#B8A99A]">Conf {w.confidenceScore}%</span>
                        </div>
                        <p className="text-[11px] text-[#D6C9BB] line-clamp-2">
                          {w.waitReasons[0] || w.reasons[0] || 'Menunggu konfirmasi struktur.'}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* F. Signal History */}
              {showHistorySection && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-[#B8A99A]">
                      {filterTab === 'win'
                        ? `WIN (${historySignals.length})`
                        : filterTab === 'loss'
                        ? `LOSS (${historySignals.length})`
                        : filterTab === 'be'
                        ? `BE (${historySignals.length})`
                        : `${lang === 'id' ? 'Riwayat Signal' : 'Signal History'} (${historySignals.length})`}
                    </h2>
                  </div>

                  <SignalHistoryList
                    signals={historySignals}
                    lang={lang}
                    onSelect={openSignalDetail}
                    onUnlockRequest={() => onNavigate?.('vip')}
                  />
                </section>
              )}
            </div>
          )}
        </>
      )}

      {/* G. Signal Detail Modal (Portal to document.body) */}
      {detailSignal && (
        <SignalDetailModal
          detail={detailSignal}
          lang={lang}
          onClose={closeSignalDetail}
        />
      )}
    </div>
  );
}
