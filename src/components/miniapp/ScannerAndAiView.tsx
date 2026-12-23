import React, { useEffect, useState } from 'react';
import { Bell, Bot, Lock, Newspaper, Plus, Radar, RefreshCw, Trash2 } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { MiniAppView } from './types.ts';

export function MarketScannerView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [results, setResults] = useState<
    Array<{
      id: number;
      instrument: string;
      timeframe: string;
      price?: string | null;
      trendState: string;
      setupType: string;
      bias: string;
      signalDecision?: string;
      confluenceScore: number;
      rsiValue: string | null;
      adxValue: string | null;
      atrValue?: string | null;
      volatilityState: string;
      nearestSupport: string | null;
      nearestResistance: string | null;
      summary: string;
      scannedAt: string;
    }>
  >([]);
  const [tfFilter, setTfFilter] = useState<'ALL' | 'M5' | 'M15'>('ALL');
  const [alerts, setAlerts] = useState<
    Array<{
      id: number;
      instrument: string;
      timeframe: string;
      conditionType: string;
      thresholdValue: string;
      isActive: boolean;
      lastTriggeredAt: string | null;
    }>
  >([]);
  const [lockedError, setLockedError] = useState('');
  const [newInst, setNewInst] = useState('XAU/USD');
  const [newTf, setNewTf] = useState('M15');
  const [newCond, setNewCond] = useState<'price_above' | 'price_below' | 'rsi_overbought' | 'rsi_oversold' | 'breakout'>('price_above');
  const [newThresh, setNewThresh] = useState('2700');

  const load = async (tf = tfFilter) => {
    try {
      const q = tf !== 'ALL' ? `?timeframe=${tf}` : '';
      const [sc, al] = await Promise.all([
        apiRequest<{ results: typeof results }>(`/api/scanner${q}`),
        apiRequest<{ alerts: typeof alerts }>('/api/alerts'),
      ]);
      setResults(sc.results || []);
      setAlerts(al.alerts || []);
      setLockedError('');
    } catch (err) {
      setLockedError(err instanceof Error ? err.message : 'Market Scanner unavailable');
    }
  };

  useEffect(() => {
    load(tfFilter);
  }, [tfFilter]);

  const createAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
    await apiRequest('/api/alerts', {
      method: 'POST',
      body: JSON.stringify({
        instrument: newInst,
        timeframe: newTf,
        conditionType: newCond,
        thresholdValue: newThresh,
      }),
    });
    load();
    } catch (err) {
      setLockedError(err instanceof Error ? err.message : 'Gagal membuat alert.');
    }
  };

  const deleteAlert = async (id: number) => {
    try {
      await apiRequest(`/api/alerts/${id}`, { method: 'DELETE' });
      load();
    } catch (err) {
      setLockedError(err instanceof Error ? err.message : 'Gagal menghapus alert.');
    }
  };

  if (lockedError) {
    return (
      <div className="rounded-2xl jfx-glass p-6 text-center space-y-3">
        <Lock className="w-8 h-8 text-[#F97316] mx-auto" />
        <h3 className="text-sm font-bold text-[#FFF8F0]">
          {lang === 'id' ? 'Market Scanner Khusus VIP Gold+' : 'Market Scanner Requires Gold+ VIP'}
        </h3>
        <p className="text-xs text-[#B8A99A]">{lockedError}</p>
        {onNavigate && (
          <button
            onClick={() => onNavigate('vip')}
            className="px-4 py-2 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold"
          >
            {lang === 'id' ? 'Lihat VIP Center' : 'Open VIP Center'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="rounded-2xl bg-[#0D0B09] border border-[#241C15] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radar className="w-4 h-4 text-[#F97316]" />
            <h3 className="text-sm font-bold text-[#FFF8F0]">
              {lang === 'id' ? 'Pemindai Peluang Multi-Timeframe' : 'Multi-Timeframe Opportunity Scanner'}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            {(['ALL', 'M5', 'M15'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setTfFilter(tf)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-mono-num font-bold ${
                  tfFilter === tf ? 'bg-orange-400 text-[#0A0908]' : 'bg-[#1A1510] text-[#B8A99A]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {results.length === 0 ? (
          <p className="text-xs text-[#B8A99A] py-4 text-center">
            {lang === 'id'
              ? 'Belum ada hasil scanner. Jalankan sinkronisasi data OHLCV & scan dari worker atau Admin Console.'
              : 'No scanner results yet. Trigger OHLCV market sync & scanner pass first.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {results.map((r) => {
              const sigDec = r.signalDecision || 'WAIT';
              return (
                <div
                  key={`${r.instrument}:${r.timeframe}`}
                  className="rounded-xl bg-[#0A0908] border border-[#241C15]/90 p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-[#FFF8F0]">
                      {r.instrument} · <span className="font-mono-num text-orange-300">{r.timeframe}</span>{' '}
                      <span
                        className={
                          sigDec === 'BUY'
                            ? 'text-[#10B981]'
                            : sigDec === 'SELL'
                            ? 'text-[#EF4444]'
                            : 'text-[#FFB25E]'
                        }
                      >
                        · {sigDec}
                      </span>
                    </div>
                    <span className="font-mono-num tabular-nums text-[#F97316] font-bold">
                      Score {r.confluenceScore}
                    </span>
                  </div>
                  <div className="text-[#B8A99A] leading-relaxed">{r.summary}</div>
                  <div className="grid grid-cols-4 gap-2 pt-2 border-t border-[#241C15]/80 font-mono-num tabular-nums text-[11px]">
                    <div>
                      <span className="text-[#8A7B6B] block text-[10px]">RSI(14)</span>
                      <span className="text-[#FFF8F0] font-semibold">{r.rsiValue || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block text-[10px]">ADX(14)</span>
                      <span className="text-[#FFF8F0] font-semibold">{r.adxValue || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block text-[10px]">Support</span>
                      <span className="text-[#10B981] font-semibold">{r.nearestSupport || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block text-[10px]">Resistance</span>
                      <span className="text-[#EF4444] font-semibold">{r.nearestResistance || '—'}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Custom Watchlist Alerts */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3 text-xs">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-[#F97316]" />
          <h3 className="text-sm font-bold text-[#FFF8F0]">
            {lang === 'id' ? 'Alert Harga & RSI Kustom' : 'Custom Price & RSI Alerts'}
          </h3>
        </div>

        <form onSubmit={createAlert} className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <select
            value={newInst}
            onChange={(e) => setNewInst(e.target.value)}
            className="rounded-xl bg-[#0A0908] border border-[#3A2E22] px-2.5 py-2 text-[#FFF8F0]"
          >
            {['XAU/USD'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            value={newTf}
            onChange={(e) => setNewTf(e.target.value)}
            className="rounded-xl bg-[#0A0908] border border-[#3A2E22] px-2.5 py-2 text-[#FFF8F0]"
          >
            {['M5', 'M15'].map((tf) => (
              <option key={tf} value={tf}>
                {tf}
              </option>
            ))}
          </select>
          <select
            value={newCond}
            onChange={(e) => setNewCond(e.target.value as typeof newCond)}
            className="rounded-xl bg-[#0A0908] border border-[#3A2E22] px-2.5 py-2 text-[#FFF8F0]"
          >
            <option value="price_above">Price Above</option>
            <option value="price_below">Price Below</option>
            <option value="rsi_overbought">RSI Overbought (&gt;)</option>
            <option value="rsi_oversold">RSI Oversold (&lt;)</option>
            <option value="breakout">Breakout</option>
          </select>
          <input
            type="number"
            step="0.0001"
            required
            value={newThresh}
            onChange={(e) => setNewThresh(e.target.value)}
            className="rounded-xl bg-[#0A0908] border border-[#3A2E22] px-2.5 py-2 font-mono-num text-[#FFF8F0]"
          />
          <button
            type="submit"
            className="rounded-xl bg-[#F97316] text-[#0A0908] font-bold px-3 py-2 flex items-center justify-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{lang === 'id' ? 'Tambah' : 'Add'}</span>
          </button>
        </form>

        <div className="divide-y divide-[#241C15]/80">
          {alerts.map((a) => (
            <div key={a.id} className="py-2.5 flex items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-[#FFF8F0]">
                  {a.instrument} ({a.timeframe})
                </span>{' '}
                · <span className="text-[#F97316]">{a.conditionType}</span>{' '}
                <span className="font-mono-num text-[#FFF8F0]">{a.thresholdValue}</span>
                {a.lastTriggeredAt && (
                  <span className="text-[#10B981] ml-2">
                    Triggered {new Date(a.lastTriggeredAt).toLocaleDateString()}
                  </span>
                )}
              </div>
              <button onClick={() => deleteAlert(a.id)} className="p-1 text-[#EF4444]">
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

interface AiOutlookResponse {
  mode: 'ai' | 'deterministic_fallback';
  isAiGenerated?: boolean;
  fallbackRuleBased?: boolean;
  provider: string;
  model: string;
  configuredProvider?: string;
  configuredModel?: string;
  aiStatus?: string;
  aiError?: string | null;
  aiKeyPresent?: boolean;
  marketDataAvailable?: boolean;
  marketDataCount?: number;
  eventsCount?: number;
  instrument?: string;
  timeframe?: string;
  title?: string;
  summary: string;
  structuredJson?: {
    title?: string;
    summary?: string;
    marketSentiment?: string;
    bullishBias?: string[];
    bearishBias?: string[];
    neutralPairs?: string[];
    keyRisks?: string[];
    focusInstruments?: string[];
    technicalNotes?: string;
  };
  marketSnapshot?: Array<{
    symbol: string;
    price: string | null;
    trend?: string;
    rsi14?: number | null;
    adx14?: number | null;
    atr14?: number | null;
    support?: number | null;
    resistance?: number | null;
    source?: string;
  }>;
  disclaimer: string;
  createdAt?: string;
}

interface NewsScenarioItem {
  event: string;
  currency: string;
  impact?: string;
  bullishCase: string;
  bearishCase: string;
  neutralCase?: string;
  affectedPairs?: string[];
  volatilityRisk?: string;
  uncertaintyNote?: string;
}

interface NewsAnalyzerResponse {
  providerConfigured: boolean;
  mode?: 'ai' | 'deterministic_fallback';
  isAiGenerated?: boolean;
  aiStatus?: string;
  aiError?: string | null;
  calendarStatus?: 'ok' | 'empty' | 'fetch_failed';
  calendarError?: string | null;
  newsStatus?: 'ok' | 'empty' | 'fetch_failed';
  newsError?: string | null;
  range?: 'today' | 'week' | 'all';
  events: Array<{
    id: number | string;
    title: string;
    currency: string;
    impact: string;
    eventTime: string;
    previousValue: string | null;
    forecastValue: string | null;
    actualValue: string | null;
    source?: string;
    categoryTags?: string[];
  }>;
  centralBankNews?: Array<{
    id: string;
    source: string;
    currency: string;
    title: string;
    summary: string;
    publishedAt: string;
    link: string;
    topicTags: string[];
  }>;
  latestBriefing: {
    title?: string;
    summary: string;
    provider: string;
    model: string;
    isAiGenerated?: boolean;
    aiStatus?: string;
    aiError?: string | null;
    structuredJson?: {
      title?: string;
      summary?: string;
      keyThemes?: string[];
      newsSummary?: string[];
      volatilityWindowRisk?: string;
      scenarios?: NewsScenarioItem[];
    };
  } | null;
  sourceDisclosure?: string;
  disclaimer?: string;
}

function formatWibDateTime(iso: string): string {
  try {
    return (
      new Date(iso).toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }) + ' WIB'
    );
  } catch {
    return iso;
  }
}

export function AiOutlookAndNewsView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [tab, setTab] = useState<'outlook' | 'news'>('outlook');
  const [instrument, setInstrument] = useState('');
  const [timeframe, setTimeframe] = useState<'M5' | 'M15'>('M15');
  const [outlook, setOutlook] = useState<AiOutlookResponse | null>(null);
  const [outlookErr, setOutlookErr] = useState('');
  const [outlookNotice, setOutlookNotice] = useState('');
  const [loadingAi, setLoadingAi] = useState(false);

  const [newsRange, setNewsRange] = useState<'today' | 'week' | 'all'>('week');
  const [newsCurrency, setNewsCurrency] = useState('');
  const [newsImpact, setNewsImpact] = useState('');
  const [newsData, setNewsData] = useState<NewsAnalyzerResponse | null>(null);
  const [newsErr, setNewsErr] = useState('');
  const [newsNotice, setNewsNotice] = useState('');
  const [loadingNews, setLoadingNews] = useState(false);

  const fetchOutlook = async (forcePost = false, showSuccessNotice = false) => {
    setLoadingAi(true);
    setOutlookErr('');
    if (!showSuccessNotice) setOutlookNotice('');
    try {
      const res = forcePost
        ? await apiRequest<AiOutlookResponse>('/api/ai-analysis/outlook', {
            method: 'POST',
            body: JSON.stringify({ instrument: instrument || undefined, timeframe }),
          })
        : await apiRequest<AiOutlookResponse>(
            `/api/ai-analysis/outlook?timeframe=${timeframe}${instrument ? `&instrument=${encodeURIComponent(instrument)}` : ''}`
          );
      setOutlook(res);
      if (showSuccessNotice) {
        setOutlookNotice(
          res.isAiGenerated || res.mode === 'ai'
            ? lang === 'id'
              ? 'Analisis berhasil diperbarui.'
              : 'Analysis refreshed successfully.'
            : ''
        );
      }
    } catch (err) {
      setOutlookErr(err instanceof Error ? err.message : 'AI Market Analysis unavailable');
    } finally {
      setLoadingAi(false);
    }
  };

  const fetchNews = async (showSuccessNotice = false) => {
    setLoadingNews(true);
    setNewsErr('');
    if (!showSuccessNotice) setNewsNotice('');
    try {
      const params = new URLSearchParams();
      params.set('range', newsRange);
      if (newsCurrency) params.set('currency', newsCurrency);
      if (newsImpact) params.set('impact', newsImpact);
      const res = await apiRequest<NewsAnalyzerResponse>(`/api/news-analyzer?${params.toString()}`);
      setNewsData(res);
      if (showSuccessNotice) {
        setNewsNotice(lang === 'id' ? 'Analisis berhasil diperbarui.' : 'Analysis refreshed successfully.');
      }
    } catch (err) {
      setNewsErr(err instanceof Error ? err.message : 'News Analyzer requires Silver+ VIP');
    } finally {
      setLoadingNews(false);
    }
  };

  useEffect(() => {
    if (tab === 'outlook') {
      fetchOutlook(false, false);
    }
  }, [tab, instrument, timeframe]);

  useEffect(() => {
    if (tab === 'news') {
      fetchNews(false);
    }
  }, [tab, newsRange, newsCurrency, newsImpact]);

  const generateNewsBriefing = async () => {
    setLoadingNews(true);
    setNewsErr('');
    setNewsNotice('');
    try {
      await apiRequest('/api/news-analyzer/briefing', {
        method: 'POST',
        body: JSON.stringify({
          range: newsRange,
          currency: newsCurrency || undefined,
          impact: newsImpact || undefined,
        }),
      });
      await fetchNews(true);
    } catch (err) {
      setNewsErr(err instanceof Error ? err.message : 'Briefing failed');
    } finally {
      setLoadingNews(false);
    }
  };

  const isAiSuccess = Boolean(outlook && (outlook.isAiGenerated || outlook.mode === 'ai'));
  const hasMarketData = outlook ? outlook.marketDataAvailable !== false : true;
  const structuredOutlook = outlook?.structuredJson;
  const briefingStruct = newsData?.latestBriefing?.structuredJson;
  const scenarios = briefingStruct?.scenarios || [];
  const cbNews = newsData?.centralBankNews || [];

  return (
    <div className="space-y-4 overflow-x-hidden">
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#0D0B09] border border-[#241C15]">
        <button
          onClick={() => setTab('outlook')}
          className={`min-h-[44px] py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            tab === 'outlook' ? 'bg-[#F97316] text-[#0A0908]' : 'text-[#B8A99A] hover:text-[#FFF8F0]'
          }`}
        >
          <Bot className="w-4 h-4 shrink-0" />
          <span>AI Market Outlook</span>
        </button>
        <button
          onClick={() => setTab('news')}
          className={`min-h-[44px] py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
            tab === 'news' ? 'bg-[#F97316] text-[#0A0908]' : 'text-[#B8A99A] hover:text-[#FFF8F0]'
          }`}
        >
          <Newspaper className="w-4 h-4 shrink-0" />
          <span>News Analyzer</span>
        </button>
      </div>

      {tab === 'outlook' && (
        <div className="space-y-3">
          {outlookErr ? (
            <div className="rounded-2xl jfx-glass p-6 text-center space-y-3">
              <Lock className="w-7 h-7 text-[#F97316] mx-auto" />
              <div className="text-xs text-[#B8A99A]">{outlookErr}</div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  onClick={() => fetchOutlook(false, false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#1A1510] border border-[#3A2E22] text-[#FFF8F0] text-xs font-semibold"
                >
                  {lang === 'id' ? 'Coba Lagi' : 'Retry'}
                </button>
                {onNavigate && (
                  <button
                    onClick={() => onNavigate('vip')}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold"
                  >
                    {lang === 'id' ? 'Cek Akses VIP Platinum+' : 'Check Platinum+ Access'}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl jfx-glass p-4 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Pilih Instrumen Outlook"
                    value={instrument}
                    onChange={(e) => setInstrument(e.target.value)}
                    className="min-h-[44px] rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-[#FFF8F0] text-xs"
                  >
                    <option value="">Multi-Market Overview</option>
                    {['XAU/USD'].map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Pilih Timeframe Outlook"
                    value={timeframe}
                    onChange={(e) => setTimeframe(e.target.value as typeof timeframe)}
                    className="min-h-[44px] rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-[#FFF8F0] text-xs font-mono-num"
                  >
                    {['M5', 'M15'].map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  onClick={() => fetchOutlook(true, true)}
                  disabled={loadingAi}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#F97316] text-[#0A0908] font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAi ? 'animate-spin' : ''}`} />
                  <span>{loadingAi ? 'Memuat analisis...' : lang === 'id' ? 'Perbarui Analisis' : 'Refresh Analysis'}</span>
                </button>
              </div>

              {loadingAi && !outlook && (
                <div className="p-4 rounded-xl bg-[#0A0908] border border-[#241C15] text-center text-[#B8A99A]">
                  Memuat analisis...
                </div>
              )}

              {outlookNotice && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs">
                  {outlookNotice}
                </div>
              )}

              {outlook && !hasMarketData && (
                <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 space-y-1">
                  <div className="font-bold">Data market tidak tersedia.</div>
                  <div className="text-[11px] text-rose-200/80">
                    {outlook.aiError || 'Harga dan data candle OHLCV terbaru belum tersedia dari penyedia market.'}
                  </div>
                </div>
              )}

              {outlook && hasMarketData && !isAiSuccess && (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 space-y-1">
                  <div className="font-bold">
                    AI provider gagal. Menampilkan analisis kuantitatif fallback berbasis data market aktual.
                  </div>
                  <div className="text-[11px] text-amber-100/80">
                    Detail status ({outlook.aiStatus || 'fallback'}):{' '}
                    {outlook.aiError || 'Layanan LLM tidak tersedia atau belum dikonfigurasi pada server.'}
                  </div>
                </div>
              )}

              {outlook && (
                <div className="space-y-4 pt-2 border-t border-[#241C15]">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 rounded-xl bg-[#0A0908] border border-[#241C15]/90 text-[11px]">
                    <div>
                      <span className="text-[#8A7B6B] block">Engine</span>
                      <strong className={isAiSuccess ? 'text-[#10B981]' : 'text-[#FFB25E]'}>
                        {isAiSuccess ? 'AI Generated' : 'Fallback Kuantitatif'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block">Provider / Model</span>
                      <span className="font-mono-num text-[#FFF8F0]">
                        {outlook.configuredProvider || outlook.provider} / {isAiSuccess ? outlook.model : (outlook.configuredModel || outlook.model)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block">Cakupan & Timeframe</span>
                      <span className="font-mono-num text-[#F97316]">
                        {outlook.instrument || 'ALL'} · {outlook.timeframe || timeframe}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#8A7B6B] block">Data Terverifikasi</span>
                      <span className="font-mono-num text-[#FFF8F0]">
                        {outlook.marketDataCount ?? 0} Pair · {outlook.eventsCount ?? 0} Event
                      </span>
                    </div>
                  </div>

                  {outlook.title && (
                    <h3 className="text-sm font-bold text-[#FFF8F0]">{outlook.title}</h3>
                  )}

                  <div className="whitespace-pre-line text-[#FFF8F0]/90 leading-relaxed">
                    {outlook.summary}
                  </div>

                  {outlook.marketSnapshot && outlook.marketSnapshot.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#B8A99A]">
                        Snapshot Harga & Indikator Market
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {outlook.marketSnapshot.slice(0, 6).map((m) => (
                          <div
                            key={m.symbol}
                            className="rounded-xl bg-[#0A0908] border border-[#241C15] p-3 flex items-center justify-between gap-2"
                          >
                            <div>
                              <div className="font-bold text-[#FFF8F0]">{m.symbol}</div>
                              <div className="text-[11px] text-[#B8A99A] capitalize">
                                Trend: {m.trend || 'neutral'}
                                {m.rsi14 !== null && m.rsi14 !== undefined ? ` · RSI ${m.rsi14}` : ''}
                                {m.adx14 !== null && m.adx14 !== undefined ? ` · ADX ${m.adx14}` : ''}
                              </div>
                            </div>
                            <div className="text-right font-mono-num tabular-nums">
                              <div className="font-bold text-[#F97316]">{m.price || 'N/A'}</div>
                              {m.support && m.resistance && (
                                <div className="text-[10px] text-[#8A7B6B]">
                                  S {m.support} · R {m.resistance}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {structuredOutlook && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="rounded-xl bg-[#0A0908] border border-emerald-500/20 p-3 space-y-1.5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[#10B981]">
                          Bullish Bias
                        </div>
                        {structuredOutlook.bullishBias && structuredOutlook.bullishBias.length > 0 ? (
                          <ul className="space-y-1 text-[#FFF8F0]/90 list-disc list-inside">
                            {structuredOutlook.bullishBias.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        ) : (
                          <div className="text-[#8A7B6B]">Belum ada bias bullish dominan.</div>
                        )}
                      </div>

                      <div className="rounded-xl bg-[#0A0908] border border-rose-500/20 p-3 space-y-1.5">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[#EF4444]">
                          Bearish Bias
                        </div>
                        {structuredOutlook.bearishBias && structuredOutlook.bearishBias.length > 0 ? (
                          <ul className="space-y-1 text-[#FFF8F0]/90 list-disc list-inside">
                            {structuredOutlook.bearishBias.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        ) : (
                          <div className="text-[#8A7B6B]">Belum ada tekanan bearish dominan.</div>
                        )}
                      </div>

                      {structuredOutlook.keyRisks && structuredOutlook.keyRisks.length > 0 && (
                        <div className="rounded-xl bg-[#0A0908] border border-amber-500/20 p-3 space-y-1.5 sm:col-span-2">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-[#F97316]">
                            Risiko Utama & Agenda Ekonomi
                          </div>
                          <ul className="space-y-1 text-[#FFF8F0]/90 list-disc list-inside">
                            {structuredOutlook.keyRisks.map((risk, idx) => (
                              <li key={idx}>{risk}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {structuredOutlook.focusInstruments && structuredOutlook.focusInstruments.length > 0 && (
                        <div className="rounded-xl bg-[#0A0908] border border-[#241C15] p-3 space-y-1 sm:col-span-2">
                          <div className="text-[11px] font-semibold text-[#B8A99A]">
                            Instrumen Fokus:{' '}
                            <span className="text-[#F97316] font-mono-num">
                              {structuredOutlook.focusInstruments.join(' · ')}
                            </span>
                          </div>
                          {structuredOutlook.technicalNotes && (
                            <div className="text-[11px] text-[#B8A99A]">{structuredOutlook.technicalNotes}</div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="p-3 rounded-xl bg-[#0A0908] border border-[#241C15] text-[11px] text-[#B8A99A]">
                    {outlook.disclaimer}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'news' && (
        <div className="space-y-3">
          {newsErr ? (
            <div className="rounded-2xl jfx-glass p-6 text-center space-y-3 text-xs">
              <Lock className="w-7 h-7 text-[#F97316] mx-auto" />
              <div className="text-[#B8A99A]">{newsErr}</div>
              <button
                onClick={() => fetchNews(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#F97316] text-[#0A0908] font-bold"
              >
                {lang === 'id' ? 'Muat Ulang' : 'Retry'}
              </button>
            </div>
          ) : (
            <>
              <div className="rounded-2xl jfx-glass p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className="text-sm font-bold text-[#FFF8F0]">
                      {lang === 'id'
                        ? 'News Analyzer & Skenario Dampak Makro'
                        : 'News Analyzer & Macro Impact Scenarios'}
                    </h3>
                    <p className="text-[11px] text-[#B8A99A]">
                      {newsData?.sourceDisclosure ||
                        'Menggabungkan jadwal makro publik legal, RSS resmi bank sentral (Fed, ECB, BoE), dan konteks volatilitas market.'}
                    </p>
                  </div>
                  <button
                    onClick={generateNewsBriefing}
                    disabled={loadingNews}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[#F97316] text-[#0A0908] font-bold shrink-0 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingNews ? 'animate-spin' : ''}`} />
                    <span>{loadingNews ? 'Memuat analisis...' : lang === 'id' ? 'Analisis Dampak' : 'Analyze Impact'}</span>
                  </button>
                </div>

                {/* Filters */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                  <select
                    aria-label="Rentang Waktu Berita"
                    value={newsRange}
                    onChange={(e) => setNewsRange(e.target.value as typeof newsRange)}
                    className="min-h-[44px] rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-[#FFF8F0]"
                  >
                    <option value="today">Hari Ini (WIB)</option>
                    <option value="week">Minggu Ini</option>
                    <option value="all">Semua Agenda Tersimpan</option>
                  </select>
                  <select
                    aria-label="Filter Mata Uang"
                    value={newsCurrency}
                    onChange={(e) => setNewsCurrency(e.target.value)}
                    className="min-h-[44px] rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-[#FFF8F0]"
                  >
                    <option value="">Semua Mata Uang</option>
                    {['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD'].map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter Dampak Event"
                    value={newsImpact}
                    onChange={(e) => setNewsImpact(e.target.value)}
                    className="min-h-[44px] rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-[#FFF8F0]"
                  >
                    <option value="">Semua Tingkat Dampak</option>
                    <option value="high">High Impact</option>
                    <option value="medium">Medium Impact</option>
                    <option value="low">Low Impact</option>
                  </select>
                </div>

                {loadingNews && !newsData && (
                  <div className="p-4 rounded-xl bg-[#0A0908] border border-[#241C15] text-center text-[#B8A99A]">
                    Memuat analisis...
                  </div>
                )}

                {newsNotice && (
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                    {newsNotice}
                  </div>
                )}

                {newsData?.calendarStatus === 'fetch_failed' && (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 space-y-1">
                    <div className="font-bold">Gagal mengambil data kalender ekonomi publik.</div>
                    <div className="text-[11px]">
                      {newsData.calendarError || 'Feed kalender eksternal sedang tidak dapat diakses.'}
                    </div>
                  </div>
                )}

                {newsData &&
                  (newsData.events.length > 0 || cbNews.length > 0) &&
                  newsData.aiStatus &&
                  newsData.aiStatus !== 'success' && (
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 space-y-1">
                      <div className="font-bold">
                        AI provider gagal. Skenario makro di bawah menggunakan analisis kuantitatif fallback.
                      </div>
                      <div className="text-[11px]">
                        {newsData.aiError || 'Layanan LLM tidak aktif atau belum dikonfigurasi.'}
                      </div>
                    </div>
                  )}

                {newsData?.latestBriefing && (
                  <div className="p-3.5 rounded-xl bg-[#0A0908] border border-[#241C15] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#B8A99A]">
                      <span>
                        Engine:{' '}
                        <strong
                          className={newsData.isAiGenerated ? 'text-[#10B981]' : 'text-[#FFB25E]'}
                        >
                          {newsData.isAiGenerated ? 'AI Generated' : 'Fallback Kuantitatif'}
                        </strong>
                      </span>
                      <span className="font-mono-num">
                        {newsData.latestBriefing.provider} / {newsData.latestBriefing.model}
                      </span>
                    </div>

                    <div className="whitespace-pre-line text-[#FFF8F0]/90 leading-relaxed">
                      {newsData.latestBriefing.summary}
                    </div>

                    {briefingStruct?.keyThemes && briefingStruct.keyThemes.length > 0 && (
                      <div className="text-[11px] text-[#F97316]">
                        Tema Terdeteksi: {briefingStruct.keyThemes.join(' · ')}
                      </div>
                    )}

                    {briefingStruct?.volatilityWindowRisk && (
                      <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-200">
                        <strong>Risiko Volatilitas:</strong> {briefingStruct.volatilityWindowRisk}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Conditional Scenarios per Event / Release */}
              {scenarios.length > 0 && (
                <div className="rounded-2xl jfx-glass p-4 space-y-3 text-xs">
                  <div className="font-bold text-[#FFF8F0]">
                    Skenario Bullish / Bearish / Neutral (XAU/USD, EUR/USD, GBP/USD)
                  </div>
                  <div className="grid grid-cols-1 gap-3">
                    {scenarios.map((sc, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl bg-[#0A0908] border border-[#241C15] p-3.5 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-bold text-[#FFF8F0]">{sc.event}</div>
                          {sc.affectedPairs && sc.affectedPairs.length > 0 && (
                            <span className="font-mono-num text-[11px] text-[#F97316]">
                              {sc.affectedPairs.join(' · ')}
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                          <div className="p-2.5 rounded-lg bg-emerald-500/5 border border-emerald-500/20">
                            <span className="font-bold text-[#10B981] block mb-0.5">Bullish Case</span>
                            <span className="text-[#FFF8F0]/90">{sc.bullishCase}</span>
                          </div>
                          <div className="p-2.5 rounded-lg bg-rose-500/5 border border-rose-500/20">
                            <span className="font-bold text-[#EF4444] block mb-0.5">Bearish Case</span>
                            <span className="text-[#FFF8F0]/90">{sc.bearishCase}</span>
                          </div>
                          <div className="p-2.5 rounded-lg bg-[#241C15]/40 border border-[#3A2E22]/60">
                            <span className="font-bold text-[#B8A99A] block mb-0.5">Neutral Case</span>
                            <span className="text-[#FFF8F0]/90">
                              {sc.neutralCase || 'Konsolidasi menunggu konfirmasi penutupan candle.'}
                            </span>
                          </div>
                        </div>
                        {(sc.volatilityRisk || sc.uncertaintyNote) && (
                          <div className="text-[11px] text-[#B8A99A]">
                            {sc.volatilityRisk || sc.uncertaintyNote}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Official Central Bank News RSS */}
              <div className="rounded-2xl jfx-glass p-4 space-y-2.5 text-xs">
                <div className="font-bold text-[#FFF8F0]">
                  Rilis Resmi Bank Sentral (Federal Reserve, ECB, Bank of England)
                </div>
                {cbNews.length === 0 ? (
                  <div className="text-[#B8A99A] py-2">
                    Data berita belum tersedia.
                    {newsData?.newsError ? ` (${newsData.newsError})` : ''}
                  </div>
                ) : (
                  <div className="divide-y divide-[#241C15]/80">
                    {cbNews.slice(0, 8).map((item) => (
                      <div key={item.id} className="py-2.5 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[#FFF8F0]">
                            [{item.currency}] {item.title}
                          </span>
                          <span className="text-[10px] font-mono-num text-[#B8A99A]">
                            {formatWibDateTime(item.publishedAt)}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#B8A99A]">{item.summary}</div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#F97316]">
                          <span>
                            {item.source} · {item.topicTags.join(', ')}
                          </span>
                          {item.link && item.link.startsWith('https://') && (
                            <a
                              href={item.link}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline hover:text-[#FFF8F0]"
                            >
                              Sumber Resmi
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Scheduled Macro Calendar Events */}
              <div className="rounded-2xl jfx-glass divide-y divide-[#241C15]/80 text-xs">
                <div className="p-3.5 font-bold text-[#FFF8F0]">
                  Jadwal Agenda Ekonomi Terpadu
                </div>
                {!newsData || newsData.events.length === 0 ? (
                  <div className="p-4 text-[#B8A99A]">
                    {newsData?.calendarStatus === 'fetch_failed'
                      ? 'Gagal mengambil jadwal agenda ekonomi publik.'
                      : 'Tidak ada event ekonomi pada rentang waktu yang dipilih.'}
                  </div>
                ) : (
                  newsData.events.map((ev) => (
                    <div key={ev.id} className="p-3.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#FFF8F0]">
                          {ev.currency} · {ev.title}
                        </span>
                        <span
                          className={`uppercase font-bold ${
                            ev.impact === 'high'
                              ? 'text-[#EF4444]'
                              : ev.impact === 'medium'
                              ? 'text-[#F97316]'
                              : 'text-[#B8A99A]'
                          }`}
                        >
                          {ev.impact}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#B8A99A] font-mono-num flex flex-wrap justify-between gap-2">
                        <span>{formatWibDateTime(ev.eventTime)}</span>
                        <span>
                          Prev {ev.previousValue || '—'} · Fcst {ev.forecastValue || '—'} · Act{' '}
                          {ev.actualValue || '—'}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {newsData?.disclaimer && (
                <div className="p-3 rounded-xl bg-[#0A0908] border border-[#241C15] text-[11px] text-[#B8A99A]">
                  {newsData.disclaimer}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
