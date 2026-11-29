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
  const [tfFilter, setTfFilter] = useState<'ALL' | 'M15' | 'H1' | 'H4' | 'D1'>('ALL');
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
  const [newTf, setNewTf] = useState('H1');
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
  };

  const deleteAlert = async (id: number) => {
    await apiRequest(`/api/alerts/${id}`, { method: 'DELETE' });
    load();
  };

  if (lockedError) {
    return (
      <div className="rounded-2xl jfx-glass p-6 text-center space-y-3">
        <Lock className="w-8 h-8 text-[#D4AF37] mx-auto" />
        <h3 className="text-sm font-bold text-[#F8FAFC]">
          {lang === 'id' ? 'Market Scanner Khusus VIP Gold+' : 'Market Scanner Requires Gold+ VIP'}
        </h3>
        <p className="text-xs text-[#94A3B8]">{lockedError}</p>
        {onNavigate && (
          <button
            onClick={() => onNavigate('vip')}
            className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold"
          >
            {lang === 'id' ? 'Lihat VIP Center' : 'Open VIP Center'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="rounded-2xl bg-[#0B111C] border border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radar className="w-4 h-4 text-[#D4AF37]" />
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Pemindai Peluang Multi-Timeframe' : 'Multi-Timeframe Opportunity Scanner'}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            {(['ALL', 'M15', 'H1', 'H4', 'D1'] as const).map((tf) => (
              <button
                key={tf}
                onClick={() => setTfFilter(tf)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-mono-num font-bold ${
                  tfFilter === tf ? 'bg-sky-400 text-[#080D15]' : 'bg-[#131C2B] text-[#94A3B8]'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {results.length === 0 ? (
          <p className="text-xs text-[#94A3B8] py-4 text-center">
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
                  className="rounded-xl bg-[#080D15] border border-slate-800/90 p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-[#F8FAFC]">
                      {r.instrument} · <span className="font-mono-num text-sky-300">{r.timeframe}</span>{' '}
                      <span
                        className={
                          sigDec === 'BUY'
                            ? 'text-[#10B981]'
                            : sigDec === 'SELL'
                            ? 'text-[#EF4444]'
                            : 'text-[#F3D97E]'
                        }
                      >
                        · {sigDec}
                      </span>
                    </div>
                    <span className="font-mono-num tabular-nums text-[#D4AF37] font-bold">
                      Score {r.confluenceScore}
                    </span>
                  </div>
                  <div className="text-[#94A3B8] leading-relaxed">{r.summary}</div>
                  <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-800/80 font-mono-num tabular-nums text-[11px]">
                    <div>
                      <span className="text-[#64748B] block text-[10px]">RSI(14)</span>
                      <span className="text-[#F8FAFC] font-semibold">{r.rsiValue || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block text-[10px]">ADX(14)</span>
                      <span className="text-[#F8FAFC] font-semibold">{r.adxValue || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block text-[10px]">Support</span>
                      <span className="text-[#10B981] font-semibold">{r.nearestSupport || '—'}</span>
                    </div>
                    <div>
                      <span className="text-[#64748B] block text-[10px]">Resistance</span>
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
          <Bell className="w-4 h-4 text-[#D4AF37]" />
          <h3 className="text-sm font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Alert Harga & RSI Kustom' : 'Custom Price & RSI Alerts'}
          </h3>
        </div>

        <form onSubmit={createAlert} className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <select
            value={newInst}
            onChange={(e) => setNewInst(e.target.value)}
            className="rounded-xl bg-[#080D15] border border-slate-700 px-2.5 py-2 text-[#F8FAFC]"
          >
            {['XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY', 'BTC/USD', 'ETH/USD'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            value={newTf}
            onChange={(e) => setNewTf(e.target.value)}
            className="rounded-xl bg-[#080D15] border border-slate-700 px-2.5 py-2 text-[#F8FAFC]"
          >
            {['M15', 'H1', 'H4', 'D1'].map((tf) => (
              <option key={tf} value={tf}>
                {tf}
              </option>
            ))}
          </select>
          <select
            value={newCond}
            onChange={(e) => setNewCond(e.target.value as typeof newCond)}
            className="rounded-xl bg-[#080D15] border border-slate-700 px-2.5 py-2 text-[#F8FAFC]"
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
            className="rounded-xl bg-[#080D15] border border-slate-700 px-2.5 py-2 font-mono-num text-[#F8FAFC]"
          />
          <button
            type="submit"
            className="rounded-xl bg-[#D4AF37] text-[#080D15] font-bold px-3 py-2 flex items-center justify-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{lang === 'id' ? 'Tambah' : 'Add'}</span>
          </button>
        </form>

        <div className="divide-y divide-slate-800/80">
          {alerts.map((a) => (
            <div key={a.id} className="py-2.5 flex items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-[#F8FAFC]">
                  {a.instrument} ({a.timeframe})
                </span>{' '}
                · <span className="text-[#D4AF37]">{a.conditionType}</span>{' '}
                <span className="font-mono-num text-[#F8FAFC]">{a.thresholdValue}</span>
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

export function AiOutlookAndNewsView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [tab, setTab] = useState<'outlook' | 'news'>('outlook');
  const [instrument, setInstrument] = useState('');
  const [timeframe, setTimeframe] = useState<'M15' | 'H1' | 'H4' | 'D1'>('H4');
  const [outlook, setOutlook] = useState<{
    mode: 'ai' | 'deterministic_fallback';
    provider: string;
    model: string;
    summary: string;
    disclaimer: string;
    cached?: boolean;
  } | null>(null);
  const [outlookErr, setOutlookErr] = useState('');
  const [loadingAi, setLoadingAi] = useState(false);

  const [newsData, setNewsData] = useState<{
    providerConfigured: boolean;
    events: Array<{
      id: number;
      title: string;
      currency: string;
      impact: string;
      eventTime: string;
      previousValue: string | null;
      forecastValue: string | null;
      actualValue: string | null;
    }>;
    latestBriefing: { summary: string; provider: string; model: string } | null;
  } | null>(null);
  const [newsErr, setNewsErr] = useState('');

  const fetchOutlook = async (forcePost = false) => {
    setLoadingAi(true);
    setOutlookErr('');
    try {
      const res = forcePost
        ? await apiRequest<NonNullable<typeof outlook>>('/api/ai-analysis/outlook', {
            method: 'POST',
            body: JSON.stringify({ instrument: instrument || undefined, timeframe }),
          })
        : await apiRequest<NonNullable<typeof outlook>>(
            `/api/ai-analysis/outlook?timeframe=${timeframe}${instrument ? `&instrument=${encodeURIComponent(instrument)}` : ''}`
          );
      setOutlook(res);
    } catch (err) {
      setOutlookErr(err instanceof Error ? err.message : 'AI Market Analysis unavailable');
    } finally {
      setLoadingAi(false);
    }
  };

  const fetchNews = async () => {
    try {
      const res = await apiRequest<NonNullable<typeof newsData>>('/api/news-analyzer');
      setNewsData(res);
      setNewsErr('');
    } catch (err) {
      setNewsErr(err instanceof Error ? err.message : 'News Analyzer requires Silver+ VIP');
    }
  };

  useEffect(() => {
    if (tab === 'outlook') fetchOutlook(false);
    else fetchNews();
  }, [tab]);

  const generateNewsBriefing = async () => {
    setLoadingAi(true);
    try {
      await apiRequest('/api/news-analyzer/briefing', { method: 'POST', body: JSON.stringify({}) });
      await fetchNews();
    } catch (err) {
      setNewsErr(err instanceof Error ? err.message : 'Briefing failed');
    } finally {
      setLoadingAi(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#0B111C] border border-slate-800">
        <button
          onClick={() => setTab('outlook')}
          className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
            tab === 'outlook' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8]'
          }`}
        >
          <Bot className="w-3.5 h-3.5" />
          <span>AI Market Outlook</span>
        </button>
        <button
          onClick={() => setTab('news')}
          className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
            tab === 'news' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8]'
          }`}
        >
          <Newspaper className="w-3.5 h-3.5" />
          <span>News Analyzer</span>
        </button>
      </div>

      {tab === 'outlook' && (
        <div className="space-y-3">
          {outlookErr ? (
            <div className="rounded-2xl jfx-glass p-6 text-center space-y-3">
              <Lock className="w-7 h-7 text-[#D4AF37] mx-auto" />
              <div className="text-xs text-[#94A3B8]">{outlookErr}</div>
              {onNavigate && (
                <button
                  onClick={() => onNavigate('vip')}
                  className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold"
                >
                  {lang === 'id' ? 'Cek Akses VIP Platinum+' : 'Check Platinum+ Access'}
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-2xl jfx-glass p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <select
                    value={instrument}
                    onChange={(e) => setInstrument(e.target.value)}
                    className="rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 text-[#F8FAFC]"
                  >
                    <option value="">Multi-Market Overview</option>
                    {['XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY', 'BTC/USD', 'ETH/USD'].map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  <select
                    value={timeframe}
                    onChange={(e) => setTimeframe(e.target.value as typeof timeframe)}
                    className="rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 text-[#F8FAFC]"
                  >
                    {['M15', 'H1', 'H4', 'D1'].map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  onClick={() => fetchOutlook(true)}
                  disabled={loadingAi}
                  className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAi ? 'animate-spin' : ''}`} />
                  <span>{lang === 'id' ? 'Perbarui Analisis' : 'Refresh Analysis'}</span>
                </button>
              </div>

              {outlook && (
                <div className="space-y-3 pt-2 border-t border-slate-800">
                  <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                    <span>
                      Engine:{' '}
                      <strong className={outlook.mode === 'ai' ? 'text-[#10B981]' : 'text-[#F3D97E]'}>
                        {outlook.mode === 'ai' ? 'AI Generated' : 'Deterministic Quantitative Fallback'}
                      </strong>
                    </span>
                    <span className="font-mono-num">
                      {outlook.provider} / {outlook.model}
                    </span>
                  </div>
                  <div className="whitespace-pre-line text-[#F8FAFC]/90 leading-relaxed">
                    {outlook.summary}
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#080D15] border border-slate-800 text-[11px] text-[#94A3B8]">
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
            <div className="rounded-2xl jfx-glass p-6 text-center text-xs text-[#94A3B8]">
              {newsErr}
            </div>
          ) : (
            newsData && (
              <>
                <div className="rounded-2xl jfx-glass p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#F8FAFC]">
                        {lang === 'id' ? 'Ringkasan Makro & Skenario Volatilitas' : 'Macro Briefing & Scenarios'}
                      </h3>
                      <p className="text-[11px] text-[#94A3B8]">
                        {lang === 'id'
                          ? 'Jadwal makro terpadu · Gunakan menu Economic Calendar untuk kalender TradingView penuh'
                          : 'Macro schedule integrated · Open Economic Calendar for the full TradingView schedule'}
                      </p>
                    </div>
                    <button
                      onClick={generateNewsBriefing}
                      disabled={loadingAi}
                      className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold shrink-0"
                    >
                      {lang === 'id' ? 'Analisis Dampak' : 'Analyze Impact'}
                    </button>
                  </div>

                  {newsData.latestBriefing && (
                    <div className="p-3 rounded-xl bg-[#080D15] border border-slate-800 whitespace-pre-line text-[#F8FAFC]/90 leading-relaxed">
                      {newsData.latestBriefing.summary}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl jfx-glass divide-y divide-slate-800/80 text-xs">
                  {newsData.events.map((ev) => (
                    <div key={ev.id} className="p-3.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#F8FAFC]">
                          {ev.currency} · {ev.title}
                        </span>
                        <span
                          className={`uppercase font-bold ${
                            ev.impact === 'high'
                              ? 'text-[#EF4444]'
                              : ev.impact === 'medium'
                              ? 'text-[#D4AF37]'
                              : 'text-[#94A3B8]'
                          }`}
                        >
                          {ev.impact}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#94A3B8] font-mono-num flex justify-between">
                        <span>{new Date(ev.eventTime).toLocaleString()}</span>
                        <span>
                          Prev {ev.previousValue || '—'} · Fcst {ev.forecastValue || '—'} · Act{' '}
                          {ev.actualValue || '—'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )
          )}
        </div>
      )}
    </div>
  );
}
