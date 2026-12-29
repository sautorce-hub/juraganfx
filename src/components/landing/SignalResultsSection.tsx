import React, { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, TrendingDown, TrendingUp } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { EquityCurveChart } from '../EquityCurveChart.tsx';
import { SignalReplayChart, ReplayCandle, ReplaySignalData } from '../SignalReplayChart.tsx';
import { Lang } from '../../lib/i18n.ts';

interface SignalResultItem {
  id: number;
  instrument: string;
  direction: string;
  timeframe: string;
  status: string;
  realizedPips: number | null;
  realizedR?: number | null;
  partialTp1?: boolean;
  publishedAt: string | null;
  closedAt: string | null;
}

interface ReplayResponse {
  signal: ReplaySignalData;
  candles: ReplayCandle[];
  source: string;
}

interface SignalResultsResponse {
  results: SignalResultItem[];
  equityCurve?: Array<{ closedAt: string; cumulativePips: number }>;
  summary: {
    total: number;
    wins: number;
    losses: number;
    breakEvens: number;
    dailyPips: number;
    totalPips: number;
  };
}

function outcomeBadge(status: string, partialTp1?: boolean): { label: string; cls: string } {
  if (status === 'closed' && partialTp1) {
    return { label: 'TP1 PARSIAL', cls: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300' };
  }
  switch (status) {
    case 'tp3_reached':
      return { label: 'TP3 HIT', cls: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300' };
    case 'tp2_reached':
      return { label: 'TP2 HIT', cls: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300' };
    case 'tp1_reached':
      return { label: 'TP1 HIT', cls: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300' };
    case 'sl_reached':
      return { label: 'SL', cls: 'bg-red-500/15 border-red-400/40 text-red-300' };
    case 'break_even':
      return { label: 'BE', cls: 'bg-sky-500/15 border-sky-400/40 text-sky-300' };
    default:
      return { label: 'CLOSED', cls: 'bg-slate-500/15 border-slate-400/40 text-slate-300' };
  }
}

export function SignalResultsSection({ lang, onLaunchWebApp }: { lang: Lang; onLaunchWebApp: () => void }) {
  const isEn = lang === 'en';
  const [payload, setPayload] = useState<SignalResultsResponse | null>(null);

  useEffect(() => {
    apiRequest<SignalResultsResponse>('/api/public/signal-results', { authMode: 'none' })
      .then(setPayload)
      .catch(() => {});
  }, []);

  const summary = payload?.summary;
  const results = payload?.results ?? [];
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [replays, setReplays] = useState<Record<number, ReplayResponse>>({});
  const [replayLoadingId, setReplayLoadingId] = useState<number | null>(null);

  const toggleReplay = async (id: number) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    if (replays[id]) return;
    setReplayLoadingId(id);
    try {
      const res = await apiRequest<ReplayResponse>(`/api/public/signal-results/${id}/replay`, { authMode: 'none' });
      setReplays((prev) => ({ ...prev, [id]: res }));
    } catch {
      // Replay stays collapsed content with an error note below.
      setReplays((prev) => ({ ...prev, [id]: { signal: null as unknown as ReplaySignalData, candles: [], source: '' } }));
    } finally {
      setReplayLoadingId(null);
    }
  };

  return (
    <section id="hasil-sinyal" className="bg-[#07080B] border-t border-white/[0.07] py-14 sm:py-20">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[#E5B95C]">
              {isEn ? 'Verified Track Record' : 'Rekam Jejak Terverifikasi'}
            </span>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]">
              {isEn ? 'Signal Results, Out in the Open' : 'Hasil Sinyal, Terbuka untuk Dicek'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-400 max-w-2xl">
              {isEn
                ? 'Every settled signal, with its outcome only — no entry or exit levels are published here. Full details stay inside the Mini App for members.'
                : 'Setiap sinyal yang sudah selesai, ditampilkan hasilnya saja — tanpa level entry atau exit. Detail lengkapnya tetap di dalam Mini App untuk member.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onLaunchWebApp}
            className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#E5B95C] text-[#07080B] text-xs font-bold hover:bg-[#F3D283] transition-colors"
          >
            {isEn ? 'Open Mini App' : 'Buka Mini App'}
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl bg-[#0D1017] border border-white/[0.07] p-4">
            <div className="text-[11px] text-slate-400">{isEn ? 'Pips Today (WIB)' : 'Pips Hari Ini (WIB)'}</div>
            <div
              className={`text-2xl font-bold mt-1 tabular-nums ${
                summary == null || summary.dailyPips === 0
                  ? 'text-[#F8FAFC]'
                  : summary.dailyPips < 0
                  ? 'text-red-300'
                  : 'text-emerald-300'
              }`}
            >
              {summary == null ? '—' : `${summary.dailyPips > 0 ? '+' : ''}${summary.dailyPips.toFixed(1)}`}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {isEn ? 'Realized pips, settled today (WIB)' : 'Pips terealisasi, selesai hari ini (WIB)'}
            </div>
          </div>
          <div className="rounded-2xl bg-[#0D1017] border border-white/[0.07] p-4">
            <div className="text-[11px] text-slate-400">{isEn ? 'Settled Signals' : 'Sinyal Selesai'}</div>
            <div className="text-2xl font-bold text-[#F8FAFC] mt-1 tabular-nums">{summary == null ? '—' : summary.total}</div>
            <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              {summary == null ? '' : `${summary.wins}W · ${summary.losses}L · ${summary.breakEvens} BE`}
            </div>
          </div>
          <div className="rounded-2xl bg-[#0D1017] border border-white/[0.07] p-4">
            <div className="text-[11px] text-slate-400">{isEn ? 'Total Pips' : 'Total Pips'}</div>
            <div
              className={`text-2xl font-bold mt-1 tabular-nums ${
                summary != null && summary.totalPips < 0 ? 'text-red-300' : 'text-emerald-300'
              }`}
            >
              {summary == null ? '—' : `${summary.totalPips > 0 ? '+' : ''}${summary.totalPips.toFixed(1)}`}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {isEn ? 'Realized pips, all settled signals' : 'Pips terealisasi, semua sinyal selesai'}
            </div>
          </div>
          <div className="rounded-2xl bg-[#0D1017] border border-white/[0.07] p-4">
            <div className="text-[11px] text-slate-400">{isEn ? 'How Signals Are Made' : 'Cara Sinyal Dibuat'}</div>
            <div className="text-sm font-bold text-[#F8FAFC] mt-1 leading-snug">
              {isEn ? 'XAU M5/M15 ensemble >10/day live test' : 'Ensemble XAU M5/M15 >10/hari live-test'}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {isEn ? 'Tiered TP 0.8R/1.8R/2.5R, not proven yet. Nov 2026 Zero-account backtest PF 1.233 +1,560 pips, 14.38/day, TP1 hit 62.6%, SL x1.5 cap 60 pips. Exness Zero recommended.' : 'TP bertingkat 0,8R/1,8R/2,5R, belum terbukti. Backtest Nov 2026 biaya Zero PF 1,233 +1.560 pips, 14,38/hari, TP1 kena 62,6%, SL x1,5 cap 60 pips. Disarankan akun Zero Exness.'}
            </div>
          </div>
        </div>

        {(payload?.equityCurve?.length ?? 0) >= 2 && (
          <div className="rounded-2xl bg-[#0D1017] border border-white/[0.07] p-4 space-y-2">
            <div className="flex items-baseline justify-between gap-3">
              <div className="text-xs font-semibold text-[#F8FAFC]">
                {isEn ? 'Cumulative Pips Curve' : 'Kurva Pips Kumulatif'}
              </div>
              <div className="text-[11px] text-slate-400">
                {isEn ? 'Settled signals, by close time' : 'Sinyal selesai, urut waktu tutup'}
              </div>
            </div>
            <EquityCurveChart
              points={(payload?.equityCurve || []).map((pt) => ({ at: pt.closedAt, value: pt.cumulativePips }))}
              height={110}
            />
          </div>
        )}

        <div className="rounded-2xl bg-[#0D1017] border border-white/[0.07] divide-y divide-white/[0.06]">
          {payload == null ? (
            <div className="p-6 text-sm text-slate-400">{isEn ? 'Loading results…' : 'Memuat hasil…'}</div>
          ) : results.length === 0 ? (
            <div className="p-6 space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
                <CheckCircle2 className="w-4 h-4 text-[#E5B95C]" />
                {isEn ? 'No settled signal yet' : 'Belum ada sinyal yang selesai'}
              </div>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                {isEn
                  ? 'Results appear here automatically as soon as the first ensemble signal settles. History was reset to zero on 29 Dec 2026, so the record is built only from the ensemble live test (not proven yet).'
                  : 'Hasil akan muncul otomatis begitu sinyal ensemble pertama selesai. Riwayat direset ke nol 29 Des 2026, jadi rekam jejak dibangun hanya dari live-test ensemble yang belum terbukti.'}
              </p>
            </div>
          ) : (
            results.map((r, idx) => {
              const badge = outcomeBadge(r.status, r.partialTp1);
              const pips = r.realizedPips;
              return (
                <div key={`${r.closedAt || r.publishedAt || idx}-${idx}`}>
                <button
                  type="button"
                  onClick={() => void toggleReplay(r.id)}
                  aria-expanded={expandedId === r.id}
                  className="w-full px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 text-sm text-left hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                    <span className="font-bold text-[#F8FAFC]">{r.instrument}</span>
                    <span className={r.direction === 'BUY' ? 'font-bold text-emerald-300' : 'font-bold text-red-300'}>{r.direction}</span>
                    <span className="font-mono-num text-[11px] text-sky-300">{r.timeframe}</span>
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${badge.cls}`}>{badge.label}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 tabular-nums">
                    {pips != null && (
                      <span className={`text-xs font-bold font-mono-num flex items-center gap-0.5 ${pips >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                        {pips >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                        {pips > 0 ? '+' : ''}
                        {pips.toFixed(0)} pips
                      </span>
                    )}
                    <span className="text-[11px] text-slate-500">
                      {r.closedAt
                        ? new Date(r.closedAt).toLocaleDateString(isEn ? 'en-US' : 'id-ID', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })
                        : ''}
                    </span>
                    <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${expandedId === r.id ? 'rotate-180' : ''}`} />
                  </div>
                </button>
                {expandedId === r.id && (
                  <div className="px-4 sm:px-5 pb-4">
                    {replayLoadingId === r.id ? (
                      <div className="h-[120px] rounded-xl bg-[#0B111C] border border-slate-800 flex items-center justify-center gap-2 text-[11px] text-slate-400">
                        <span className="w-4 h-4 rounded-full border-2 border-[#D4AF37]/30 border-t-[#D4AF37] animate-spin" />
                        {isEn ? 'Loading replay…' : 'Memuat replay…'}
                      </div>
                    ) : replays[r.id]?.signal ? (
                      <div className="rounded-xl bg-[#0B111C] border border-slate-800/70 p-3">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                          {isEn ? 'Signal replay' : 'Putar ulang sinyal'} · {r.instrument} {r.timeframe}
                        </div>
                        <SignalReplayChart signal={replays[r.id].signal} candles={replays[r.id].candles} decimals={2} />
                      </div>
                    ) : (
                      <div className="rounded-xl bg-[#0B111C] border border-slate-800 px-3 py-4 text-center text-[11px] text-slate-400">
                        {isEn ? 'Replay unavailable for this signal.' : 'Replay tidak tersedia untuk sinyal ini.'}
                      </div>
                    )}
                  </div>
                )}
                </div>
              );
            })
          )}
        </div>

        <p className="text-[11px] text-slate-500 leading-relaxed">
          {isEn
            ? 'Past results do not guarantee future performance. Signals are market analysis, not financial advice; always manage your own risk.'
            : 'Hasil masa lalu tidak menjamin hasil di masa depan. Sinyal adalah analisis pasar, bukan saran keuangan; selalu kelola risikomu sendiri.'}
        </p>
      </div>
    </section>
  );
}
