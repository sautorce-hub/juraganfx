import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Crown,
  Download,
  Lock,
  TrendingUp,
  X,
} from 'lucide-react';
import { apiRequest, getUserSessionToken } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { TradingChart } from '../TradingChart.tsx';
import { MiniAppView, TradingSignalItem } from './types.ts';

interface PerformanceStatsPayload {
  summary: {
    totalSignals: number;
    closedCount: number;
    activeCount: number;
    wins: number;
    losses: number;
    uncertainCount: number;
    winRatePct: number;
    tp1HitRatePct: number;
    tp2HitRatePct: number;
    tp3HitRatePct: number;
    avgRealizedR: number;
    expectancyR: number;
    profitFactor: number;
    maxDrawdownR: number;
  };
  signals: TradingSignalItem[];
}

export function SignalsIntelligenceView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [subTab, setSubTab] = useState<'feed' | 'performance'>('feed');
  const [signals, setSignals] = useState<TradingSignalItem[]>([]);
  const [vipSignalAccess, setVipSignalAccess] = useState(false);
  const [effectiveTier, setEffectiveTier] = useState('bronze');
  const [statusFilter, setStatusFilter] = useState('all');
  const [instrumentFilter, setInstrumentFilter] = useState('all');

  const [perf, setPerf] = useState<PerformanceStatsPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [detailSignal, setDetailSignal] = useState<{
    signal: TradingSignalItem;
    candles: Array<{ time: number; open: number; high: number; low: number; close: number }>;
    history: Array<{ id: number; newStatus: string; changeNote: string; createdAt: string }>;
  } | null>(null);

  const loadSignals = async () => {
    setErrorMsg(null);
    const params = new URLSearchParams();
    if (instrumentFilter !== 'all') params.set('instrument', instrumentFilter);
    if (statusFilter !== 'all') params.set('status', statusFilter);
    const res = await apiRequest<{
      signals: TradingSignalItem[];
      vipSignalAccess: boolean;
      effectiveTier?: string;
    }>(`/api/signals?${params.toString()}`);
    setSignals(res.signals);
    setVipSignalAccess(Boolean(res.vipSignalAccess));
    setEffectiveTier(res.effectiveTier || 'bronze');
  };

  const loadPerformance = async () => {
    setErrorMsg(null);
    const params = new URLSearchParams();
    if (instrumentFilter !== 'all') params.set('instrument', instrumentFilter);
    const res = await apiRequest<PerformanceStatsPayload>(`/api/signals/performance?${params.toString()}`);
    setPerf(res);
  };

  useEffect(() => {
    loadSignals().catch((err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Signals locked');
    });
  }, [instrumentFilter, statusFilter]);

  useEffect(() => {
    if (subTab === 'performance') {
      loadPerformance().catch((err) => {
        setErrorMsg(err instanceof Error ? err.message : 'Performance locked');
      });
    }
  }, [subTab, instrumentFilter]);

  const openSignalDetail = async (sig: TradingSignalItem) => {
    if (sig.locked) return;
    const [chartRes, histRes] = await Promise.all([
      apiRequest<{
        signal: TradingSignalItem;
        candles: Array<{ time: number; open: number; high: number; low: number; close: number }>;
      }>(`/api/signals/${sig.id}/chart`).catch(() => ({ signal: sig, candles: [] })),
      apiRequest<{ history: Array<{ id: number; newStatus: string; changeNote: string; createdAt: string }> }>(
        `/api/signals/${sig.id}/history`
      ).catch(() => ({ history: [] })),
    ]);
    setDetailSignal({
      signal: chartRes.signal || sig,
      candles: chartRes.candles || [],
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

  const instruments = ['all', 'XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY', 'BTC/USD', 'ETH/USD', 'NAS100'];

  return (
    <div className="space-y-4">
      {/* Compliance Disclaimer & Tier Status */}
      <div className="rounded-xl jfx-glass p-3.5 text-xs flex flex-wrap items-center justify-between gap-2">
        <span className="text-[#94A3B8] leading-relaxed">
          {lang === 'id'
            ? 'Disclaimer: Sinyal kuantitatif bersifat riset & edukasi, bukan saran finansial atau jaminan profit. Gunakan manajemen risiko.'
            : 'Disclaimer: Quantitative signals are educational research only, not financial advice or guaranteed returns.'}
        </span>
        <span className="font-mono-num font-bold text-[#F3D97E] uppercase">
          {effectiveTier} {vipSignalAccess ? '· VIP UNLOCKED' : ''}
        </span>
      </div>

      {/* Sub-navigation: Signals Feed vs Transparent Performance */}
      <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#0B111C] border border-slate-800">
        <button
          onClick={() => setSubTab('feed')}
          className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
            subTab === 'feed' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
          }`}
        >
          <TrendingUp className="w-3.5 h-3.5" />
          <span>{lang === 'id' ? 'Feed Sinyal' : 'Signals Feed'}</span>
        </button>
        <button
          onClick={() => setSubTab('performance')}
          className={`py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 ${
            subTab === 'performance' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
          }`}
        >
          <BarChart3 className="w-3.5 h-3.5" />
          <span>{lang === 'id' ? 'Performa & Riwayat' : 'Performance & Log'}</span>
        </button>
      </div>

      {/* Instrument Filter */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {instruments.map((inst) => (
          <button
            key={inst}
            onClick={() => setInstrumentFilter(inst)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 ${
              instrumentFilter === inst ? 'bg-[#D4AF37] text-[#080D15] font-semibold' : 'bg-[#17212F] text-[#94A3B8]'
            }`}
          >
            {inst === 'all' ? (lang === 'id' ? 'Semua Pair' : 'All Pairs') : inst}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div className="rounded-2xl jfx-glass p-5 text-center space-y-2.5 text-xs">
          <Lock className="w-5 h-5 text-[#D4AF37] mx-auto" />
          <div className="font-bold text-[#F8FAFC]">{lang === 'id' ? 'Sinyal Terkunci' : 'Signals Locked'}</div>
          <p className="text-[#94A3B8]">{errorMsg}</p>
          {onNavigate && (
            <button
              onClick={() => onNavigate('onboarding')}
              className="px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold"
            >
              {lang === 'id' ? 'Aktivasi Keanggotaan IB' : 'Activate IB Membership'}
            </button>
          )}
        </div>
      )}

      {!errorMsg && subTab === 'feed' && (
        <>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {['all', 'active', 'tp1_reached', 'tp2_reached', 'tp3_reached', 'sl_reached', 'expired', 'closed'].map(
              (st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium uppercase whitespace-nowrap shrink-0 ${
                    statusFilter === st ? 'bg-slate-200 text-[#080D15]' : 'bg-[#0B111C] text-[#94A3B8] border border-slate-800'
                  }`}
                >
                  {st}
                </button>
              )
            )}
          </div>

          {signals.length === 0 ? (
            <div className="rounded-2xl jfx-glass p-8 text-center text-xs text-[#94A3B8]">
              {lang === 'id'
                ? 'Tidak ada sinyal pada filter ini. Engine melakukan scan otomatis hanya pada setup valid (NO TRADE jika kondisi pasar lemah).'
                : 'No signals match this filter. Engine enforces strict NO TRADE filtering on weak setups.'}
            </div>
          ) : (
            <div className="space-y-3">
              {signals.map((s) => (
                <div
                  key={s.id}
                  onClick={() => openSignalDetail(s)}
                  className={`rounded-2xl p-4 space-y-2.5 text-xs transition-colors ${
                    s.locked ? 'jfx-glass' : 'jfx-glass-gold cursor-pointer hover:border-[#D4AF37]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-sm font-bold text-[#F8FAFC] flex items-center gap-2 flex-wrap">
                      <span>{s.instrument}</span>
                      <span className={s.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                        {s.direction}
                      </span>
                      <span className="text-xs font-normal text-[#94A3B8]">
                        {s.timeframe} {s.strategyCode ? `· ${s.strategyCode}` : ''}
                      </span>
                    </div>
                    <div className="text-right font-mono-num tabular-nums">
                      <span className="text-[#D4AF37] uppercase font-semibold">{s.status}</span>
                      {s.confluenceScore ? (
                        <span className="text-[#94A3B8] ml-2">Score {s.confluenceScore}</span>
                      ) : null}
                    </div>
                  </div>

                  {s.locked ? (
                    <div className="rounded-xl bg-[#080D15]/80 border border-[#D4AF37]/40 p-3.5 space-y-2.5">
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
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono-num tabular-nums">
                        <div>
                          <span className="text-[#94A3B8] block text-[10px]">Entry Zone</span>
                          <span className="text-[#F8FAFC]">{s.entryRange}</span>
                        </div>
                        <div>
                          <span className="text-[#94A3B8] block text-[10px]">Stop Loss</span>
                          <span className="text-[#EF4444]">{s.stopLoss}</span>
                        </div>
                        <div>
                          <span className="text-[#94A3B8] block text-[10px]">TP1 / TP2 / TP3</span>
                          <span className="text-[#10B981]">
                            {s.tp1} {s.tp2 ? `/ ${s.tp2}` : ''} {s.tp3 ? `/ ${s.tp3}` : ''}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#94A3B8] block text-[10px]">R:R / Realized</span>
                          <span className="text-[#D4AF37]">
                            {s.riskReward} {s.realizedR ? `(${Number(s.realizedR).toFixed(2)}R)` : ''}
                          </span>
                        </div>
                      </div>
                      <p className="text-[#94A3B8] leading-relaxed">{s.analysis}</p>
                      <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 text-[11px] text-[#94A3B8]">
                        <span>
                          {new Date(s.publishedAt).toLocaleString()} · Min: {(s.minMembershipTier || 'gold').toUpperCase()}
                        </span>
                        <span className="text-[#D4AF37] font-semibold">
                          {lang === 'id' ? 'Buka Chart & Detail →' : 'Open Chart & Details →'}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {subTab === 'performance' && perf && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Metrik Transparan & Historis Sinyal' : 'Transparent Signal Performance'}
            </h3>
            <button
              onClick={exportCsv}
              className="px-3 py-1.5 rounded-lg bg-[#17212F] border border-slate-700 text-xs font-semibold text-[#D4AF37] inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
            <div className="rounded-xl jfx-glass p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Win Rate</div>
              <div className="text-xl font-bold font-mono-num text-[#10B981] mt-0.5">
                {perf.summary.winRatePct}%
              </div>
              <div className="text-[10px] text-[#94A3B8]">
                {perf.summary.wins}W / {perf.summary.losses}L ({perf.summary.closedCount} closed)
              </div>
            </div>
            <div className="rounded-xl jfx-glass p-3.5">
              <div className="text-[11px] text-[#94A3B8]">TP1 / TP2 / TP3</div>
              <div className="text-sm font-bold font-mono-num text-[#F8FAFC] mt-1">
                {perf.summary.tp1HitRatePct}% / {perf.summary.tp2HitRatePct}% / {perf.summary.tp3HitRatePct}%
              </div>
              <div className="text-[10px] text-[#94A3B8]">Uncertain: {perf.summary.uncertainCount}</div>
            </div>
            <div className="rounded-xl jfx-glass p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Expectancy / Profit Factor</div>
              <div className="text-lg font-bold font-mono-num text-[#D4AF37] mt-0.5">
                {perf.summary.expectancyR}R · PF {perf.summary.profitFactor}
              </div>
              <div className="text-[10px] text-[#94A3B8]">Avg R: {perf.summary.avgRealizedR}R</div>
            </div>
            <div className="rounded-xl jfx-glass p-3.5">
              <div className="text-[11px] text-[#94A3B8]">Max Drawdown</div>
              <div className="text-xl font-bold font-mono-num text-[#EF4444] mt-0.5">
                -{perf.summary.maxDrawdownR}R
              </div>
              <div className="text-[10px] text-[#94A3B8]">Active: {perf.summary.activeCount}</div>
            </div>
          </div>

          <div className="rounded-2xl jfx-glass divide-y divide-slate-800/80 text-xs">
            {perf.signals.length === 0 ? (
              <p className="p-6 text-center text-[#94A3B8]">
                {lang === 'id' ? 'Belum ada riwayat sinyal untuk dihitung.' : 'No signal history recorded yet.'}
              </p>
            ) : (
              perf.signals.slice(0, 30).map((s) => (
                <div key={s.id} className="p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-[#F8FAFC]">
                      {s.instrument} · {s.direction} · {s.timeframe}
                    </div>
                    <div className="text-[11px] text-[#94A3B8]">
                      {s.strategyCode || 'manual'} · {new Date(s.publishedAt).toLocaleDateString()}
                    </div>
                  </div>
                  <div className="text-right font-mono-num tabular-nums">
                    <div className="text-[#D4AF37] uppercase font-semibold">{s.status}</div>
                    <div className="text-[11px] text-[#94A3B8]">
                      {s.realizedR ? `R: ${Number(s.realizedR).toFixed(2)}` : 'Open'}{' '}
                      {s.mfeR ? `· MFE +${Number(s.mfeR).toFixed(2)}R` : ''}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Signal Detail & Candlestick Chart Modal */}
      {detailSignal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-[#111827] border border-slate-700 p-5 space-y-4 max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#F8FAFC]">
                  {detailSignal.signal.instrument} · {detailSignal.signal.direction} ({detailSignal.signal.timeframe})
                </h3>
                <div className="text-xs text-[#94A3B8]">
                  Strategy: {detailSignal.signal.strategyCode || 'Discretionary'} · Confluence:{' '}
                  {detailSignal.signal.confluenceScore ?? '—'}/100 · Trend: {detailSignal.signal.marketTrend || '—'}
                </div>
              </div>
              <button onClick={() => setDetailSignal(null)} className="p-2 text-[#94A3B8] hover:text-[#F8FAFC]">
                <X className="w-5 h-5" />
              </button>
            </div>

            <TradingChart
              symbol={`${detailSignal.signal.instrument} (${detailSignal.signal.timeframe})`}
              candles={detailSignal.candles}
              available={detailSignal.candles.length > 0}
              source="Stored Verified OHLCV"
              height={260}
              priceLines={[
                ...(detailSignal.signal.stopLossNum
                  ? [{ price: Number(detailSignal.signal.stopLossNum), color: '#EF4444', title: 'SL' }]
                  : []),
                ...(detailSignal.signal.tp1Num
                  ? [{ price: Number(detailSignal.signal.tp1Num), color: '#10B981', title: 'TP1' }]
                  : []),
                ...(detailSignal.signal.tp2Num
                  ? [{ price: Number(detailSignal.signal.tp2Num), color: '#34D399', title: 'TP2', dashed: true }]
                  : []),
                ...(detailSignal.signal.tp3Num
                  ? [{ price: Number(detailSignal.signal.tp3Num), color: '#6EE7B7', title: 'TP3', dashed: true }]
                  : []),
              ]}
            />

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono-num tabular-nums">
              <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#94A3B8]">Entry</div>
                <div className="text-[#F8FAFC] font-bold">{detailSignal.signal.entryRange}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#94A3B8]">Stop Loss</div>
                <div className="text-[#EF4444] font-bold">{detailSignal.signal.stopLoss}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#94A3B8]">Targets</div>
                <div className="text-[#10B981] font-bold">
                  {detailSignal.signal.tp1} {detailSignal.signal.tp2 ? `/ ${detailSignal.signal.tp2}` : ''}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[#080D15] border border-slate-800">
                <div className="text-[#94A3B8]">MFE / MAE</div>
                <div className="text-[#D4AF37] font-bold">
                  +{Number(detailSignal.signal.mfeR || 0).toFixed(2)}R / -
                  {Number(detailSignal.signal.maeR || 0).toFixed(2)}R
                </div>
              </div>
            </div>

            <div className="space-y-1.5 text-xs">
              <div className="font-semibold text-[#F8FAFC]">Technical Rationale</div>
              <p className="text-[#94A3B8] leading-relaxed">{detailSignal.signal.analysis}</p>
              {detailSignal.signal.invalidationConditions && (
                <p className="text-[#EF4444]/90">
                  Invalidation: {detailSignal.signal.invalidationConditions}
                </p>
              )}
            </div>

            {detailSignal.history.length > 0 && (
              <div className="space-y-1.5 text-xs pt-2 border-t border-slate-800">
                <div className="font-semibold text-[#F8FAFC]">Lifecycle Audit Log</div>
                {detailSignal.history.map((h) => (
                  <div key={h.id} className="flex justify-between text-[#94A3B8]">
                    <span>
                      <strong className="text-[#D4AF37] uppercase">{h.newStatus}</strong> — {h.changeNote}
                    </span>
                    <span className="shrink-0">{new Date(h.createdAt).toLocaleString()}</span>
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
