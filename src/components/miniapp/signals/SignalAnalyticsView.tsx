import React from 'react';
import { Bot, Download, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react';
import { Lang } from '../../../lib/i18n.ts';
import { formatSignalPnlText } from '../../../lib/signalMetrics.ts';
import { AiRejectedSetupItem, PairAiMarketSummaryDto } from '../types.ts';
import { PerformanceStatsPayload, WaitSetupItem } from './signalTypes.ts';
import { getPnlSemanticColor } from './SignalPnlDisplay.tsx';

interface Props {
  perf: PerformanceStatsPayload | null;
  perfLoading: boolean;
  aiPair: 'XAU/USD' | 'BTC/USD';
  onAiPairChange: (pair: 'XAU/USD' | 'BTC/USD') => void;
  aiSummary: PairAiMarketSummaryDto | null;
  aiLoading: boolean;
  aiRefreshing: boolean;
  onRefreshAiSummary: () => void;
  waitSetups: WaitSetupItem[];
  aiRejectedSetups: AiRejectedSetupItem[];
  onExportCsv: () => void;
  lang: Lang;
}

export function SignalAnalyticsView({
  perf,
  perfLoading,
  aiPair,
  onAiPairChange,
  aiSummary,
  aiLoading,
  aiRefreshing,
  onRefreshAiSummary,
  waitSetups,
  aiRejectedSetups,
  onExportCsv,
  lang,
}: Props) {
  const s = perf?.summary;

  return (
    <div className="space-y-5">
      {/* Quantitative Summary & Export */}
      <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Statistik Kuantitatif & Performa Pair' : 'Quantitative & Pair Performance'}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              WR = WIN / (WIN + LOSS) × 100 · {lang === 'id' ? 'BE, Active & Expired tidak masuk denominator.' : 'BE, Active & Expired excluded from WR denominator.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onExportCsv}
            className="min-h-[38px] px-3 rounded-xl bg-[#0B111C] border border-slate-800 hover:border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Export CSV</span>
          </button>
        </div>

        {perfLoading && !s ? (
          <div className="h-28 rounded-xl bg-[#0B111C] animate-pulse" />
        ) : s ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono-num tabular-nums">
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400 uppercase">Weekly Wins / Losses</div>
                <div className="text-sm font-bold text-[#F8FAFC] mt-1">
                  {s.weeklyWins ?? 0}W / {s.weeklyLosses ?? 0}L / {s.weeklyBreakEvenCount ?? 0} BE
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400 uppercase">Total Wins / Losses</div>
                <div className="text-sm font-bold text-[#F8FAFC] mt-1">
                  {s.wins}W / {s.losses}L / {s.breakEvenCount ?? 0} BE
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400 uppercase">TP1 / TP2 / TP3</div>
                <div className="text-sm font-bold text-[#10B981] mt-1">
                  {s.tp1HitRatePct.toFixed(0)}% / {s.tp2HitRatePct.toFixed(0)}% / {s.tp3HitRatePct.toFixed(0)}%
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400 uppercase">Expectancy / Max DD</div>
                <div className="text-sm font-bold text-[#D4AF37] mt-1">
                  {s.expectancyR >= 0 ? '+' : ''}
                  {s.expectancyR.toFixed(2)}R / -{s.maxDrawdownR.toFixed(2)}R
                </div>
              </div>
            </div>

            {/* Per-Pair Breakdown */}
            {perf?.byPair && perf.byPair.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono-num tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                      <th className="py-2 pr-3 font-medium">Pair</th>
                      <th className="py-2 px-2 font-medium">W / L / BE</th>
                      <th className="py-2 px-2 font-medium">WR</th>
                      <th className="py-2 px-2 font-medium">Weekly P/L</th>
                      <th className="py-2 pl-2 text-right font-medium">Total P/L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {perf.byPair.map((row) => (
                      <tr key={row.pair}>
                        <td className="py-2.5 pr-3 font-bold text-[#F8FAFC]">{row.pair}</td>
                        <td className="py-2.5 px-2 text-slate-300">
                          {row.wins} / {row.losses} / {row.breakEvens ?? 0}
                        </td>
                        <td className="py-2.5 px-2 text-slate-200">{row.winRatePct.toFixed(1)}%</td>
                        <td className={`py-2.5 px-2 font-semibold ${getPnlSemanticColor(row.weeklyRealizedPips)}`}>
                          {row.weeklyRealizedPips === null || row.weeklyRealizedPips === undefined
                            ? 'Unavailable'
                            : formatSignalPnlText(row.weeklyRealizedPips, row.pair, row.pipUnit)}
                        </td>
                        <td className={`py-2.5 pl-2 text-right font-semibold ${getPnlSemanticColor(row.totalRealizedPips)}`}>
                          {row.totalRealizedPips === null || row.totalRealizedPips === undefined
                            ? 'Unavailable'
                            : formatSignalPnlText(row.totalRealizedPips, row.pair, row.pipUnit)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Timeframe Breakdown */}
            {perf?.byTimeframe && perf.byTimeframe.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {perf.byTimeframe.map((tf) => (
                  <div
                    key={tf.timeframe}
                    className="rounded-xl bg-[#0B111C] border border-slate-800/70 p-2.5 text-xs font-mono-num tabular-nums"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#F8FAFC]">{tf.timeframe}</span>
                      <span className="text-[#10B981] font-semibold">{tf.winRatePct.toFixed(0)}% WR</span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      {tf.wins}W · {tf.losses}L · {tf.netR >= 0 ? '+' : ''}
                      {tf.netR.toFixed(2)}R
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="text-xs text-slate-400 py-4 text-center">
            {lang === 'id' ? 'Belum ada data statistik tersedia.' : 'No performance statistics available yet.'}
          </div>
        )}
      </div>

      {/* AI Market Summary */}
      <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#D4AF37]" />
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Ringkasan Market AI' : 'AI Market Summary'}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            {(['XAU/USD', 'BTC/USD'] as const).map((pair) => (
              <button
                key={pair}
                type="button"
                onClick={() => onAiPairChange(pair)}
                className={`min-h-[34px] px-2.5 rounded-lg text-xs font-mono-num font-semibold border transition-colors ${
                  aiPair === pair
                    ? 'bg-[#D4AF37] text-[#0B111C] border-[#D4AF37]'
                    : 'bg-[#0B111C] text-slate-300 border-slate-800'
                }`}
              >
                {pair}
              </button>
            ))}
            <button
              type="button"
              onClick={onRefreshAiSummary}
              disabled={aiRefreshing}
              aria-label="Refresh AI summary"
              className="min-h-[34px] px-2.5 rounded-lg bg-[#0B111C] border border-slate-800 text-slate-300 hover:text-white inline-flex items-center"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${aiRefreshing ? 'animate-spin text-[#D4AF37]' : ''}`} />
            </button>
          </div>
        </div>

        {aiLoading && !aiSummary ? (
          <div className="h-24 rounded-xl bg-[#0B111C] animate-pulse" />
        ) : aiSummary ? (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-num">
              <span className="text-slate-300">
                Bias:{' '}
                <strong
                  className={
                    aiSummary.aiMarketBias === 'Bullish'
                      ? 'text-[#10B981]'
                      : aiSummary.aiMarketBias === 'Bearish'
                      ? 'text-[#EF4444]'
                      : 'text-slate-300'
                  }
                >
                  {aiSummary.aiMarketBias}
                </strong>
              </span>
              {aiSummary.aiConfidenceScore !== null && (
                <span className="text-[#F3D97E]">
                  Confidence {aiSummary.aiConfidenceScore}/100
                </span>
              )}
            </div>
            <p className="text-slate-300 leading-relaxed">{aiSummary.summary}</p>
            {aiSummary.entryZoneNote && (
              <div className="rounded-xl bg-[#0B111C] border border-slate-800/80 px-3 py-2 text-[11px] text-slate-300">
                <span className="text-[#D4AF37] font-semibold mr-1.5">Zone:</span>
                {aiSummary.entryZoneNote}
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-400">
            {lang === 'id' ? 'Ringkasan market belum tersedia.' : 'Market summary currently unavailable.'}
          </p>
        )}
      </div>

      {/* Scanner WAIT / Filtered Setups */}
      {(waitSetups.length > 0 || aiRejectedSetups.length > 0) && (
        <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Pantauan Setup (WAIT / Filtered)' : 'Watchlist Setups (WAIT / Filtered)'}
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {waitSetups.slice(0, 4).map((w) => (
              <div
                key={`${w.symbol}-${w.timeframe}`}
                className="rounded-xl bg-[#0B111C] border border-slate-800/70 p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between font-mono-num">
                  <span className="font-bold text-[#F8FAFC]">
                    {w.symbol} · {w.timeframe}
                  </span>
                  <span className="text-slate-400">Conf {w.confidenceScore}%</span>
                </div>
                <p className="text-[11px] text-slate-400 line-clamp-2">
                  {w.waitReasons[0] || w.reasons[0] || 'Menunggu konfirmasi struktur.'}
                </p>
              </div>
            ))}
            {aiRejectedSetups.slice(0, 2).map((r) => (
              <div
                key={r.recordId}
                className="rounded-xl bg-[#0B111C] border border-slate-800/70 p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between font-mono-num">
                  <span className="font-bold text-[#F8FAFC] flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                    {r.symbol} · {r.timeframe}
                  </span>
                  <span className="text-amber-300 text-[10px] font-semibold">{r.aiValidation}</span>
                </div>
                <p className="text-[11px] text-slate-400 line-clamp-2">{r.rejectionReason}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
