import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, RefreshCw, Wifi, WifiOff, X } from 'lucide-react';
import { apiRequest, getUserSessionToken } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { formatSignalPnlText } from '../../lib/signalMetrics.ts';
import {
  AiRejectedSetupItem,
  IndicatorOverlaySeriesDto,
  MarketFeedHealth,
  MiniAppView,
  PairAiMarketSummaryDto,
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
  isSignalOpenState,
  PerformanceStatsPayload,
  SignalDetailState,
  SignalFilterTab,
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
      ? `${formatSignalPnlText(ev.pips, ev.instrument, ev.pipUnit)}${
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
        title: `${ev.instrument} ${ev.direction} · ${tpTag} HIT`,
        body: [ev.levelPrice ? `Target ${ev.levelPrice}` : null, pnlTxt].filter(Boolean).join(' · '),
        cls: 'border-[#10B981]/50 bg-[#0E1522]/95 text-[#10B981]',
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
        cls: 'border-sky-400/50 bg-[#0E1522]/95 text-sky-300',
      };
    case 'BE_CLOSED':
      return {
        title: `${ev.instrument} ${ev.direction} · BE CLOSED`,
        body: pnlTxt || formatSignalPnlText(0, ev.instrument, ev.pipUnit),
        cls: 'border-sky-400/50 bg-[#0E1522]/95 text-sky-300',
      };
    case 'SL_HIT':
      return {
        title: `${ev.instrument} ${ev.direction} · SL HIT`,
        body: [ev.levelPrice ? `SL ${ev.levelPrice}` : null, pnlTxt].filter(Boolean).join(' · '),
        cls: 'border-[#EF4444]/50 bg-[#0E1522]/95 text-[#EF4444]',
      };
    default:
      return {
        title: `${ev.instrument} ${ev.direction} · EXPIRED`,
        body: lang === 'id' ? 'Setup melewati batas waktu.' : 'Setup exceeded validity window.',
        cls: 'border-slate-700 bg-[#0E1522]/95 text-slate-300',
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
  const [availableInstruments, setAvailableInstruments] = useState<string[]>([
    'XAU/USD',
    'BTC/USD',
  ]);
  const [marketHealth, setMarketHealth] = useState<MarketFeedHealth | null>(null);
  const [waitSetups, setWaitSetups] = useState<WaitSetupItem[]>([]);
  const [aiRejectedSetups, setAiRejectedSetups] = useState<AiRejectedSetupItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [perfLoading, setPerfLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [aiPair, setAiPair] = useState<'XAU/USD' | 'BTC/USD'>('XAU/USD');
  const [aiSummary, setAiSummary] = useState<PairAiMarketSummaryDto | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiRefreshing, setAiRefreshing] = useState(false);

  const [detailSignal, setDetailSignal] = useState<SignalDetailState | null>(null);
  const [toastEvents, setToastEvents] = useState<SignalMilestoneEventDto[]>([]);

  const seenEventsRef = useRef<Set<number>>(loadSeenEventIds());
  const eventBaselineInitializedRef = useRef(false);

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

        const [sigRes, perfRes] = await Promise.all([
          apiRequest<{
            signals: TradingSignalItem[];
            marketHealth?: MarketFeedHealth;
            availableInstruments?: string[];
            waitSetups?: WaitSetupItem[];
            aiRejectedSetups?: AiRejectedSetupItem[];
            recentEvents?: SignalMilestoneEventDto[];
          }>(`/api/signals?${sigParams.toString()}`),
          apiRequest<PerformanceStatsPayload>(
            `/api/signals/performance${perfParams.toString() ? `?${perfParams.toString()}` : ''}`
          ),
        ]);

        setSignals(sigRes.signals || []);
        if (sigRes.marketHealth) setMarketHealth(sigRes.marketHealth);
        if (sigRes.availableInstruments?.length) {
          setAvailableInstruments(sigRes.availableInstruments);
        }
        setWaitSetups(sigRes.waitSetups || []);
        setAiRejectedSetups(sigRes.aiRejectedSetups || []);
        setPerf(perfRes);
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
    async (pair: 'XAU/USD' | 'BTC/USD', forceRefresh = false) => {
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
      } catch {
        // Keep clean fallback state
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

  useEffect(() => {
    const timer = window.setInterval(() => {
      loadSignalsAndStats(false);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [loadSignalsAndStats]);

  useEffect(() => {
    if (viewMode === 'analytics') {
      loadAiMarketSummary(aiPair, false);
    }
  }, [viewMode, aiPair, loadAiMarketSummary]);

  const openSignalDetail = async (sig: TradingSignalItem) => {
    if (sig.locked) return;
    // Open modal immediately with clean loading skeleton for TradingChart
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

    setDetailSignal({
      signal: {
        ...sig,
        ...(chartRes.signal || {}),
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

  const { activeSignals, historySignals } = useMemo(() => {
    const active: TradingSignalItem[] = [];
    const history: TradingSignalItem[] = [];
    for (const s of signals) {
      if (isSignalOpenState(s)) active.push(s);
      else history.push(s);
    }
    return { activeSignals: active, historySignals: history };
  }, [signals]);

  const showActiveSection = filterTab === 'all' || filterTab === 'active';
  const showHistorySection = filterTab !== 'active';

  const feedHealthy = marketHealth?.connectionStatus === 'connected';
  const activeCountFallback = activeSignals.length;

  return (
    <div className="space-y-5">
      {/* Milestone Toasts */}
      {toastEvents.length > 0 && (
        <div className="fixed top-16 right-3 left-3 sm:left-auto sm:w-96 z-[70] space-y-2 pointer-events-none">
          {toastEvents.map((ev) => {
            const styled = formatMilestoneToast(ev, lang);
            return (
              <div
                key={ev.id}
                className={`pointer-events-auto rounded-xl border px-3.5 py-2.5 shadow-xl backdrop-blur-md flex items-start justify-between gap-2.5 ${styled.cls}`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <BellRing className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{styled.title}</div>
                    {styled.body && (
                      <div className="text-[11px] font-mono-num text-slate-200 mt-0.5">
                        {styled.body}
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setToastEvents((prev) => prev.filter((x) => x.id !== ev.id))}
                  className="text-slate-400 hover:text-white p-0.5 shrink-0"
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
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#F8FAFC]">Signal</h1>
            {marketHealth && (
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-mono-num ${
                  feedHealthy ? 'text-[#10B981]' : 'text-amber-400'
                }`}
              >
                {feedHealthy ? (
                  <Wifi className="w-3.5 h-3.5" />
                ) : (
                  <WifiOff className="w-3.5 h-3.5" />
                )}
                <span>{feedHealthy ? 'Live' : 'Delayed'}</span>
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            {lang === 'id'
              ? 'Setup trading terverifikasi dengan eksekusi & statistik real-time.'
              : 'Verified trading setups with real-time execution & statistics.'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-[#111927] border border-slate-800 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('signals')}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                viewMode === 'signals'
                  ? 'bg-[#D4AF37] text-[#0B111C]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {lang === 'id' ? 'Feed' : 'Feed'}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('analytics')}
              className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                viewMode === 'analytics'
                  ? 'bg-[#D4AF37] text-[#0B111C]'
                  : 'text-slate-300 hover:text-white'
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
            className="min-h-[40px] px-3 rounded-xl bg-[#111927] border border-slate-800 hover:border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#D4AF37] ${refreshing ? 'animate-spin' : ''}`}
            />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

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
          waitSetups={waitSetups}
          aiRejectedSetups={aiRejectedSetups}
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
                  className="h-40 rounded-2xl bg-[#111927] border border-slate-800/80 animate-pulse"
                />
              ))}
            </div>
          ) : (
            <div className="space-y-6">
              {/* D. Active Signals */}
              {showActiveSection && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      {lang === 'id' ? 'Signal Aktif' : 'Active Signals'} ({activeSignals.length})
                    </h2>
                  </div>

                  {activeSignals.length === 0 ? (
                    <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-6 text-center space-y-1">
                      <p className="text-sm font-medium text-slate-200">
                        {lang === 'id'
                          ? 'Belum ada posisi signal aktif saat ini.'
                          : 'No active signals running right now.'}
                      </p>
                      <p className="text-xs text-slate-400">
                        {lang === 'id'
                          ? 'Sistem memantau konfluensi setup secara otomatis dan real-time.'
                          : 'System monitors market structure setups automatically in real time.'}
                      </p>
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

              {/* E. Signal History */}
              {showHistorySection && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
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

      {/* F. Signal Detail Modal */}
      {detailSignal && (
        <SignalDetailModal
          detail={detailSignal}
          lang={lang}
          onClose={() => setDetailSignal(null)}
        />
      )}
    </div>
  );
}
