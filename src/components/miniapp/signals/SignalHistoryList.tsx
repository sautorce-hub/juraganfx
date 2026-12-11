import React from 'react';
import { ChevronRight, Lock } from 'lucide-react';
import { Lang } from '../../../lib/i18n.ts';
import { TradingSignalItem } from '../types.ts';
import { formatSignalDateTimeWib, formatSignalDuration } from './signalTypes.ts';
import { SignalPnlDisplay } from './SignalPnlDisplay.tsx';
import { SignalStatusBadge } from './SignalStatusBadge.tsx';

interface Props {
  signals: TradingSignalItem[];
  lang: Lang;
  onSelect: (sig: TradingSignalItem) => void;
  onUnlockRequest?: () => void;
}

export function SignalHistoryList({ signals, lang, onSelect, onUnlockRequest }: Props) {
  if (signals.length === 0) {
    return (
      <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-6 text-center text-xs text-slate-400">
        {lang === 'id'
          ? 'Belum ada riwayat signal yang cocok dengan filter.'
          : 'No signal history matching the current filters.'}
      </div>
    );
  }

  return (
    <div className="rounded-2xl bg-[#111927] border border-slate-800/80 divide-y divide-slate-800/70 overflow-hidden">
      {signals.map((sig) => {
        const isBuy = sig.direction === 'BUY';
        const isLocked = Boolean(sig.locked);
        const dec = sig.decimals ?? 2;
        const exitTxt =
          !isLocked && sig.exitPriceUsed !== null && sig.exitPriceUsed !== undefined
            ? ` → ${Number(sig.exitPriceUsed).toFixed(dec)}`
            : '';
        const levelTxt = [
          sig.tp1 ? `TP1 ${sig.tp1}` : null,
          sig.tp2 ? `TP2 ${sig.tp2}` : null,
          sig.tp3 ? `TP3 ${sig.tp3}` : null,
          sig.stopLoss ? `SL ${sig.stopLoss}` : null,
        ]
          .filter(Boolean)
          .join(' · ');
        const timestampIso = sig.closedAt || sig.publishedAt;
        const durTxt =
          sig.durationMinutes !== null && sig.durationMinutes !== undefined
            ? formatSignalDuration(sig.durationMinutes)
            : null;

        return (
          <button
            key={sig.id}
            type="button"
            onClick={() => {
              if (isLocked) onUnlockRequest?.();
              else onSelect(sig);
            }}
            className="w-full text-left px-4 py-3.5 hover:bg-slate-800/35 active:bg-slate-800/50 transition-colors flex items-center justify-between gap-3 min-h-[64px]"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold text-[#F8FAFC]">{sig.instrument}</span>
                <span
                  className={`text-[11px] font-bold uppercase ${
                    isBuy ? 'text-[#10B981]' : 'text-[#EF4444]'
                  }`}
                >
                  {sig.direction}
                </span>
                <span className="text-[11px] font-mono-num text-slate-300">{sig.timeframe}</span>
                <SignalStatusBadge
                  status={sig.status}
                  displayStatus={sig.displayStatus}
                  closedAt={sig.closedAt}
                  beActive={sig.beActive}
                  realizedR={sig.realizedR}
                  compact
                />
              </div>

              <div className="text-[11px] text-slate-400 font-mono-num tabular-nums space-y-0.5">
                {isLocked ? (
                  <span className="inline-flex items-center gap-1 text-[#C9A84C]">
                    <Lock className="w-3 h-3" />
                    <span>VIP Only</span>
                  </span>
                ) : (
                  <>
                    <div className="text-slate-300 break-words">
                      {sig.entryRange}
                      {exitTxt}
                    </div>
                    {levelTxt ? (
                      <div className="text-slate-400 break-words">{levelTxt}</div>
                    ) : null}
                    <div className="truncate text-slate-400">
                      {formatSignalDateTimeWib(timestampIso)}
                      {durTxt ? ` · ${durTxt}` : ''}
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {!isLocked && (
                <SignalPnlDisplay
                  value={sig.realizedPips}
                  instrument={sig.instrument}
                  pipUnit="pips"
                  pct={sig.realizedPnlPct}
                  size="sm"
                  showPct={true}
                  unavailableLabel={sig.status === 'expired' ? '—' : 'Unavailable'}
                />
              )}
              <ChevronRight className="w-4 h-4 text-slate-500" />
            </div>
          </button>
        );
      })}
    </div>
  );
}
