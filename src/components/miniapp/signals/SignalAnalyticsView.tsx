import React, { useMemo } from 'react';
import { AlertTriangle, Bot, Download, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react';
import { Lang } from '../../../lib/i18n.ts';
import { formatSignalPnlText } from '../../../lib/signalMetrics.ts';
import { AiRejectedSetupItem, PairAiMarketSummaryDto, ScannerTelemetryDto } from '../types.ts';
import {
  formatSignalDateTimeWib,
  PerformanceStatsPayload,
  SIGNAL_TIMEFRAME_ORDER,
  sortSignalTimeframes,
  WaitSetupItem,
} from './signalTypes.ts';
import { getPnlSemanticColor } from './SignalPnlDisplay.tsx';
import { EquityCurveChart } from '../../EquityCurveChart.tsx';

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
  scannerTelemetry?: ScannerTelemetryDto | null;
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
  scannerTelemetry,
  onExportCsv,
  lang,
}: Props) {
  const s = perf?.summary;
  const canonicalTimeframes = sortSignalTimeframes(perf?.byTimeframe || []);
  const sortedWaitSetups = sortSignalTimeframes(waitSetups);
  const canonicalRejectedSetups = sortSignalTimeframes(aiRejectedSetups);

  const equityPoints = useMemo(() => {
    const settled = (perf?.signals || []).filter(
      (sig) =>
        sig.closedAt &&
        sig.realizedPips !== null &&
        sig.realizedPips !== undefined &&
        ['tp1_reached', 'tp2_reached', 'tp3_reached', 'sl_reached', 'break_even', 'closed'].includes(sig.status)
    );
    const sorted = [...settled].sort((a, b) => new Date(a.closedAt as string).getTime() - new Date(b.closedAt as string).getTime());
    let cum = 0;
    return sorted.map((sig) => {
      cum += Number(sig.realizedPips);
      return { at: sig.closedAt as string, value: Number(cum.toFixed(1)) };
    });
  }, [perf?.signals]);

  const expectancyPips = s?.expectancyPips ?? perf?.expectancyPips ?? 0;
  const maxDrawdownPips = s?.maxDrawdownPips ?? perf?.maxDrawdownPips ?? 0;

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
              {lang === 'id'
                ? 'Statistik pips sinyal selesai · Harian reset 00:00 WIB · Mingguan reset Senin 00:00 WIB'
                : 'Settled-signal pips statistics · Daily resets 00:00 WIB · Weekly resets Mon 00:00 WIB'}
            </p>
          </div>
          <button
            type="button"
            onClick={onExportCsv}
            className="min-h-[44px] px-3.5 rounded-xl bg-[#0B111C] border border-slate-800 hover:border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>Export CSV</span>
          </button>
        </div>

        {perfLoading && !s ? (
          <div className="h-28 rounded-xl bg-[#0B111C] animate-pulse" />
        ) : s ? (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs font-mono-num tabular-nums">
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400">Weekly W / L / BE</div>
                <div className="text-sm font-bold text-[#F8FAFC] mt-1">
                  {s.weeklyWins ?? 0}W / {s.weeklyLosses ?? 0}L / {s.weeklyBreakEvenCount ?? 0} BE
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400">Total W / L / BE</div>
                <div className="text-sm font-bold text-[#F8FAFC] mt-1">
                  {s.wins}W / {s.losses}L / {s.breakEvenCount ?? 0} BE
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400">
                  {lang === 'id' ? 'Pips Hari Ini (WIB)' : 'Pips Today (WIB)'}
                </div>
                <div className={`text-sm font-bold mt-1 ${getPnlSemanticColor(s.dailyRealizedPips ?? 0)}`}>
                  {formatSignalPnlText(s.dailyRealizedPips ?? 0)}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {s.dailyWins ?? 0}W / {s.dailyLosses ?? 0}L / {s.dailyBreakEvenCount ?? 0} BE
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400">Total Pips</div>
                <div className={`text-sm font-bold mt-1 ${getPnlSemanticColor(s.totalRealizedPips ?? 0)}`}>
                  {formatSignalPnlText(s.totalRealizedPips ?? 0)}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  PF {s.profitFactor >= 99 ? '∞' : s.profitFactor.toFixed(2)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400">TP1 / TP2 / TP3 Hit Rate</div>
                <div className="text-sm font-bold text-[#10B981] mt-1">
                  {s.tp1HitRatePct.toFixed(0)}% / {s.tp2HitRatePct.toFixed(0)}% / {s.tp3HitRatePct.toFixed(0)}%
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#0B111C] border border-slate-800/70">
                <div className="text-[10px] text-slate-400">Expectancy &amp; Max DD</div>
                <div className="text-sm font-bold text-[#D4AF37] mt-1">
                  {s.expectancyR >= 0 ? '+' : ''}
                  {s.expectancyR.toFixed(2)}R / -{s.maxDrawdownR.toFixed(2)}R
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {expectancyPips >= 0 ? '+' : ''}
                  {expectancyPips.toFixed(1)} pips · DD -{maxDrawdownPips.toFixed(1)} pips
                </div>
              </div>
            </div>

            {equityPoints.length >= 2 && (
              <div className="rounded-2xl bg-[#0B111C] border border-slate-800/70 p-4 space-y-2">
                <div className="flex items-baseline justify-between gap-3">
                  <div className="text-xs font-semibold text-[#F8FAFC]">
                    {lang === 'id' ? 'Kurva Pips Kumulatif' : 'Cumulative Pips Curve'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {lang === 'id' ? 'Sinyal selesai, urut waktu tutup' : 'Settled signals, by close time'}
                  </div>
                </div>
                <EquityCurveChart points={equityPoints} height={110} />
              </div>
            )}

            {/* Per-Pair Breakdown */}
            {perf?.byPair && perf.byPair.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono-num tabular-nums">
                  <thead>
                    <tr className="border-b border-slate-800 text-[10px] text-slate-400">
                      <th className="py-2 pr-3 font-medium">Pair</th>
                      <th className="py-2 px-2 font-medium">W / L / BE</th>
                      <th className="py-2 px-2 font-medium">{lang === 'id' ? 'Harian' : 'Daily'}</th>
                      <th className="py-2 px-2 font-medium">Weekly P/L</th>
                      <th className="py-2 pl-2 text-right font-medium">Total P/L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {perf.byPair.map((row) => (
                      <tr key={row.pair}>
                        <td className="py-2.5 pr-3 font-bold text-[#F8FAFC] whitespace-nowrap">{row.pair}</td>
                        <td className="py-2.5 px-2 text-slate-300 whitespace-nowrap">
                          {row.wins} / {row.losses} / {row.breakEvens ?? 0}
                        </td>
                        <td className={`py-2.5 px-2 font-semibold whitespace-nowrap ${getPnlSemanticColor(row.dailyRealizedPips)}`}>
                          {row.dailyRealizedPips === null || row.dailyRealizedPips === undefined
                            ? 'Unavailable'
                            : formatSignalPnlText(row.dailyRealizedPips, row.pair, 'pips')}
                        </td>
                        <td className={`py-2.5 px-2 font-semibold whitespace-nowrap ${getPnlSemanticColor(row.weeklyRealizedPips)}`}>
                          {row.weeklyRealizedPips === null || row.weeklyRealizedPips === undefined
                            ? 'Unavailable'
                            : formatSignalPnlText(row.weeklyRealizedPips, row.pair, 'pips')}
                        </td>
                        <td className={`py-2.5 pl-2 text-right font-semibold whitespace-nowrap ${getPnlSemanticColor(row.totalRealizedPips)}`}>
                          {row.totalRealizedPips === null || row.totalRealizedPips === undefined
                            ? 'Unavailable'
                            : formatSignalPnlText(row.totalRealizedPips, row.pair, 'pips')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Timeframe Breakdown strictly M5 → M15 → M30 → H1 */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span className="font-semibold text-slate-300">
                  {lang === 'id' ? 'Statistik Timeframe (M5 → H1)' : 'Timeframe Statistics (M5 → H1)'}
                </span>
                <span className="font-mono-num">{SIGNAL_TIMEFRAME_ORDER.join(' → ')}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {canonicalTimeframes.map((tf) => (
                  <div
                    key={tf.timeframe}
                    className="rounded-xl bg-[#0B111C] border border-slate-800/70 p-2.5 text-xs font-mono-num tabular-nums"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-[#F8FAFC]">{tf.timeframe}</span>
                      <span className={`font-semibold ${getPnlSemanticColor(tf.netPips ?? 0)}`}>
                        {formatSignalPnlText(tf.netPips ?? 0)}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-300 mt-1">
                      {tf.wins}W · {tf.losses}L · {tf.breakEvens ?? 0} BE
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      {tf.netR >= 0 ? '+' : ''}
                      {tf.netR.toFixed(2)}R ·{' '}
                      {tf.netPips !== undefined
                        ? `${tf.netPips >= 0 ? '+' : ''}${tf.netPips.toFixed(1)} pips`
                        : '0.0 pips'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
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
            {(['XAU/USD'] as const).map((pair) => (
              <button
                key={pair}
                type="button"
                onClick={() => onAiPairChange(pair)}
                className={`min-h-[40px] px-3 rounded-lg text-xs font-mono-num font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                  aiPair === pair
                    ? 'bg-[#D4AF37] text-[#0B111C] border-[#D4AF37]'
                    : 'bg-[#0B111C] text-slate-300 border-slate-800 hover:border-slate-700'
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
              className="min-h-[40px] min-w-[40px] px-2.5 rounded-lg bg-[#0B111C] border border-slate-800 text-slate-300 hover:text-white inline-flex items-center justify-center shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${aiRefreshing ? 'animate-spin text-[#D4AF37]' : ''}`} />
            </button>
          </div>
        </div>

        {(aiSummary?.aiStatus === 'rate_limited' || scannerTelemetry?.aiRateLimit?.isRateLimited) && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              {scannerTelemetry?.aiRateLimit?.message ||
                aiSummary?.errorMessage ||
                (lang === 'id'
                  ? 'Gemini API sedang rate-limit (HTTP 429). Sistem mengaktifkan cache & jeda cooldown sementara.'
                  : 'Gemini API is temporarily rate-limited (HTTP 429). Cached data and automatic backoff cooldown are active.')}
            </div>
          </div>
        )}

        {aiLoading && !aiSummary ? (
          <div className="h-24 rounded-xl bg-[#0B111C] animate-pulse" />
        ) : aiSummary ? (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-num tabular-nums">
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
              <span className="text-slate-400">
                {aiSummary.isAiGenerated && aiSummary.model ? `${aiSummary.model} · ` : ''}
                {aiSummary.aiConfidenceScore !== null ? `Confidence ${aiSummary.aiConfidenceScore}/100 · ` : ''}
                {formatSignalDateTimeWib(aiSummary.analyzedAt)}
              </span>
            </div>

            {aiSummary.timeframes && aiSummary.timeframes.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono-num tabular-nums">
                {sortSignalTimeframes(aiSummary.timeframes).map((row) => (
                  <div
                    key={row.timeframe}
                    className="rounded-xl bg-[#0B111C] border border-slate-800/70 px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#F8FAFC]">{row.timeframe}</span>
                      <span
                        className={
                          row.bias === 'Bullish'
                            ? 'text-[#10B981]'
                            : row.bias === 'Bearish'
                            ? 'text-[#EF4444]'
                            : 'text-slate-400'
                        }
                      >
                        {row.bias}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5 truncate">
                      RSI {row.rsi14 !== null ? row.rsi14.toFixed(1) : '—'} · ADX{' '}
                      {row.adx14 !== null ? row.adx14.toFixed(1) : '—'}
                    </div>
                  </div>
                ))}
              </div>
            )}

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

      {/* Scanner WAIT / Filtered Setups (M5–H1 strictly) */}
      <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Pantauan Setup (WAIT / Filtered)' : 'Watchlist Setups (WAIT / Filtered)'}
            </h3>
          </div>
          {scannerTelemetry?.lastScanAt && (
            <span className="text-[11px] font-mono-num tabular-nums text-slate-400">
              {formatSignalDateTimeWib(scannerTelemetry.lastScanAt)}
            </span>
          )}
        </div>

        {sortedWaitSetups.length === 0 && canonicalRejectedSetups.length === 0 ? (
          <p className="text-xs text-slate-400">
            {lang === 'id'
              ? 'Belum ada setup WAIT / Filtered tercatat pada siklus pemindaian terbaru.'
              : 'No WAIT / Filtered setups recorded in the latest scan cycle.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {sortedWaitSetups.slice(0, 6).map((w) => (
              <div
                key={`${w.symbol}-${w.timeframe}`}
                className="rounded-xl bg-[#0B111C] border border-slate-800/70 p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between font-mono-num tabular-nums gap-2">
                  <span className="font-bold text-[#F8FAFC]">
                    {w.symbol} · {w.timeframe}
                  </span>
                  <span className="text-slate-400">Conf {w.confidenceScore}%</span>
                </div>
                <p className="text-[11px] text-slate-300 line-clamp-2">
                  {w.waitReasons[0] || w.reasons[0] || 'Menunggu konfirmasi struktur.'}
                </p>
                {w.idealEntryZone && (
                  <p className="text-[10px] text-[#D4AF37] font-mono-num">
                    Ideal Zone: {w.idealEntryZone}
                  </p>
                )}
              </div>
            ))}
            {canonicalRejectedSetups.slice(0, 4).map((r) => (
              <div
                key={r.recordId}
                className="rounded-xl bg-[#0B111C] border border-slate-800/70 p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between font-mono-num gap-2">
                  <span className="font-bold text-[#F8FAFC] flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>
                      {r.symbol} · {r.timeframe}
                    </span>
                  </span>
                  <span className="text-amber-300 text-[10px] font-semibold">{r.aiValidation}</span>
                </div>
                <p className="text-[11px] text-slate-300 line-clamp-2">{r.rejectionReason}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
