import React from 'react';
import { Activity, Award, CalendarRange, TrendingUp } from 'lucide-react';
import { Lang } from '../../../lib/i18n.ts';
import { formatSignalPnlText } from '../../../lib/signalMetrics.ts';
import { PairPerformanceRow, PerformanceStatsPayload } from './signalTypes.ts';
import { getPnlSemanticColor } from './SignalPnlDisplay.tsx';

interface Props {
  perf: PerformanceStatsPayload | null;
  activeCountFallback: number;
  loading?: boolean;
  lang: Lang;
}

function renderSymbolBreakdown(
  rows: PairPerformanceRow[],
  mode: 'weekly' | 'total',
  lang: Lang
) {
  if (rows.length === 0) {
    return (
      <div className="text-xs font-mono-num text-slate-500 mt-1.5">
        {lang === 'id' ? 'Belum ada hasil final' : 'No settled results'}
      </div>
    );
  }

  return (
    <div className="mt-1.5 space-y-1">
      {rows.slice(0, 3).map((row) => {
        const val = mode === 'weekly' ? row.weeklyRealizedPips : row.totalRealizedPips;
        return (
          <div
            key={`${mode}-${row.pair}`}
            className="flex items-center justify-between gap-2 text-xs font-mono-num tabular-nums min-w-0"
          >
            <span className="text-slate-300 truncate">{row.pair}</span>
            <span className={`font-semibold shrink-0 ${getPnlSemanticColor(val)}`}>
              {val === null || val === undefined
                ? 'Unavailable'
                : formatSignalPnlText(val, row.pair, 'pips')}
            </span>
          </div>
        );
      })}
      {rows.length > 3 && (
        <div className="text-[10px] text-slate-500 font-mono-num">
          +{rows.length - 3} {lang === 'id' ? 'pair lainnya' : 'more pairs'}
        </div>
      )}
    </div>
  );
}

export function SignalSummaryCards({
  perf,
  activeCountFallback,
  loading = false,
  lang,
}: Props) {
  if (loading && !perf) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="rounded-2xl bg-[#111927] border border-slate-800/80 p-4 animate-pulse space-y-2.5"
          >
            <div className="h-3 w-20 bg-slate-800 rounded" />
            <div className="h-6 w-16 bg-slate-800 rounded" />
            <div className="h-3 w-28 bg-slate-800/80 rounded" />
          </div>
        ))}
      </div>
    );
  }

  const s = perf?.summary;
  const activeCount = s?.activeCount ?? activeCountFallback;
  const wins = s?.wins ?? 0;
  const losses = s?.losses ?? 0;
  const breakEvens = s?.breakEvenCount ?? 0;
  const winRate = s?.winRatePct ?? 0;
  const wkWins = s?.weeklyWins ?? perf?.weeklyWinsCount ?? 0;
  const wkLosses = s?.weeklyLosses ?? perf?.weeklyLossesCount ?? 0;
  const wkBe = s?.weeklyBreakEvenCount ?? perf?.weeklyBreakEvenCount ?? 0;

  const byPair = perf?.byPair ?? [];
  const activePairsCount = byPair.filter((p) => p.active > 0).length;

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {/* 1. Active Signals */}
      <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 sm:p-4 flex flex-col justify-between min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium tracking-wide text-slate-400 truncate">
            {lang === 'id' ? 'Signal Aktif' : 'Active Signals'}
          </span>
          <Activity className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
        </div>
        <div className="mt-2 flex items-baseline gap-2 min-w-0">
          <span className="text-2xl font-bold font-mono-num tabular-nums text-[#F8FAFC]">
            {activeCount}
          </span>
          <span className="text-[11px] text-slate-400 truncate">
            {activePairsCount > 0 ? `${activePairsCount} pair` : 'Live monitor'}
          </span>
        </div>
        <div className="mt-1.5 pt-1.5 border-t border-slate-800/70 text-[10px] text-slate-500 font-mono-num tabular-nums truncate">
          {s ? `${s.totalSignals} ${lang === 'id' ? 'total sinyal' : 'total signals'}` : 'M5 → H1'}
        </div>
      </div>

      {/* 2. Win Rate (BE excluded from denominator) */}
      <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 sm:p-4 flex flex-col justify-between min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium tracking-wide text-slate-400 truncate">
            Win Rate <span className="normal-case text-[9px] text-slate-500">(BE tidak dihitung)</span>
          </span>
          <Award className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <span
            className={`text-2xl font-bold font-mono-num tabular-nums ${
              wins + losses === 0
                ? 'text-slate-400'
                : winRate >= 50
                ? 'text-[#10B981]'
                : 'text-[#EF4444]'
            }`}
          >
            {wins + losses > 0 ? `${winRate.toFixed(1)}%` : '—'}
          </span>
        </div>
        <div className="mt-1.5 pt-1.5 border-t border-slate-800/70 text-[10px] font-mono-num tabular-nums text-slate-400 truncate">
          {wins}W · {losses}L · {breakEvens} BE
        </div>
      </div>

      {/* 3. Weekly P/L per Pair (Reset Mon 00:00 WIB) */}
      <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 sm:p-4 flex flex-col justify-between min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium tracking-wide text-slate-400 truncate">
            Weekly P/L
          </span>
          <CalendarRange className="w-3.5 h-3.5 text-sky-400 shrink-0" />
        </div>
        {renderSymbolBreakdown(byPair, 'weekly', lang)}
        <div className="mt-2 pt-1.5 border-t border-slate-800/70 flex items-center justify-between gap-1 text-[10px] font-mono-num tabular-nums text-slate-500">
          <span className="truncate">{lang === 'id' ? 'Sen 00:00 WIB' : 'Mon 00:00 WIB'}</span>
          <span className="shrink-0">
            {wkWins}W/{wkLosses}L/{wkBe}BE
          </span>
        </div>
      </div>

      {/* 4. Total P/L per Pair */}
      <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 sm:p-4 flex flex-col justify-between min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium tracking-wide text-slate-400 truncate">
            Total P/L
          </span>
          <TrendingUp className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
        </div>
        {renderSymbolBreakdown(byPair, 'total', lang)}
        <div className="mt-2 pt-1.5 border-t border-slate-800/70 flex items-center justify-between gap-1 text-[10px] font-mono-num tabular-nums text-slate-500">
          <span className="truncate">{lang === 'id' ? 'Kumulatif (pips)' : 'Cumulative (pips)'}</span>
          <span className="shrink-0">
            PF {s ? (s.profitFactor >= 99 ? '∞' : s.profitFactor.toFixed(2)) : '0.00'}
          </span>
        </div>
      </div>
    </div>
  );
}
