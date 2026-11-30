import React from 'react';
import { ArrowDownRight, ArrowUpRight, ChevronRight, Lock, ShieldCheck } from 'lucide-react';
import { Lang } from '../../../lib/i18n.ts';
import { TradingSignalItem } from '../types.ts';
import { formatRelativeTime, formatStrategyName } from './signalTypes.ts';
import { SignalPnlDisplay } from './SignalPnlDisplay.tsx';
import { SignalStatusBadge } from './SignalStatusBadge.tsx';

interface Props {
  signal: TradingSignalItem;
  lang: Lang;
  onSelect: (sig: TradingSignalItem) => void;
  onUnlockRequest?: () => void;
}

export function ActiveSignalCard({ signal, lang, onSelect, onUnlockRequest }: Props) {
  const isBuy = signal.direction === 'BUY';
  const isLocked = Boolean(signal.locked);
  const isVip = Boolean(signal.vipOnly) || (signal.minMembershipTier && signal.minMembershipTier !== 'bronze');
  const dec = signal.decimals ?? 2;

  const formatLvl = (raw?: string | null, numStr?: string | null) => {
    if (isLocked) return '••••';
    const val = numStr ? Number(numStr) : raw ? Number(raw) : NaN;
    if (Number.isFinite(val) && val > 0) return val.toFixed(dec);
    return raw || '—';
  };

  return (
    <article
      onClick={() => {
        if (isLocked) {
          onUnlockRequest?.();
        } else {
          onSelect(signal);
        }
      }}
      className={`rounded-2xl bg-[#111927] border transition-colors cursor-pointer overflow-hidden ${
        isVip
          ? 'border-[#D4AF37]/30 hover:border-[#D4AF37]/55'
          : 'border-slate-800/90 hover:border-slate-700'
      }`}
    >
      <div className="p-4 space-y-3.5">
        {/* Header: Symbol · Direction · TF | Status */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-bold text-[#F8FAFC] tracking-tight">
                {signal.instrument}
              </h3>
              <span
                className={`inline-flex items-center gap-0.5 text-xs font-bold uppercase ${
                  isBuy ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                {isBuy ? (
                  <ArrowUpRight className="w-3.5 h-3.5" />
                ) : (
                  <ArrowDownRight className="w-3.5 h-3.5" />
                )}
                {signal.direction}
              </span>
              <span className="text-xs font-mono-num text-slate-400">{signal.timeframe}</span>
              {isVip && (
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#D4AF37]">
                  VIP
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 truncate">
              {formatStrategyName(signal.strategyCode, lang)} · R:R {signal.riskReward} ·{' '}
              {formatRelativeTime(signal.publishedAt, lang)}
            </p>
          </div>

          <div className="shrink-0">
            <SignalStatusBadge
              status={signal.status}
              displayStatus={signal.displayStatus}
              closedAt={signal.closedAt}
              beActive={signal.beActive}
              realizedR={signal.realizedR}
              compact
            />
          </div>
        </div>

        {/* Locked VIP State OR Active Price Strip */}
        {isLocked ? (
          <div className="rounded-xl bg-[#0B111C] border border-[#D4AF37]/25 px-3.5 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Lock className="w-4 h-4 text-[#D4AF37] shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#F3D97E]">
                  {lang === 'id' ? 'Sinyal VIP Terkunci' : 'VIP Signal Locked'}
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  {lang === 'id'
                    ? 'Upgrade ke Gold VIP atau gunakan Voucher Akses Sinyal.'
                    : 'Upgrade to Gold VIP or activate a Signal Voucher.'}
                </div>
              </div>
            </div>
            <span className="text-xs font-semibold text-[#D4AF37] shrink-0">
              {lang === 'id' ? 'Buka →' : 'Unlock →'}
            </span>
          </div>
        ) : (
          <>
            {/* Primary Row: Entry vs Current Price & Running P/L */}
            <div className="grid grid-cols-2 gap-3 pt-1 border-t border-slate-800/70">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-400">Entry</div>
                <div className="text-sm sm:text-base font-bold font-mono-num tabular-nums text-[#F8FAFC] mt-0.5 truncate">
                  {signal.entryRange}
                </div>
                <div className="text-[11px] text-slate-500 font-mono-num mt-0.5">
                  {signal.beActive && signal.bePrice
                    ? `BE ${Number(signal.bePrice).toFixed(dec)}`
                    : signal.currentPrice
                    ? `${lang === 'id' ? 'Spot' : 'Spot'} ${signal.currentPrice}`
                    : `${lang === 'id' ? 'Spot Unavailable' : 'Spot Unavailable'}`}
                </div>
              </div>

              <div className="text-right min-w-0">
                <div className="text-[11px] text-slate-400">
                  {lang === 'id' ? 'P/L Berjalan' : 'Running P/L'}
                </div>
                <div className="mt-0.5">
                  <SignalPnlDisplay
                    value={signal.runningPips}
                    instrument={signal.instrument}
                    pipUnit={signal.pipUnit}
                    pct={signal.runningPnlPct}
                    pipEquivalent={signal.runningPipsEquivalent}
                    size="md"
                    showPipEquivalent={true}
                    unavailableLabel={lang === 'id' ? 'Unavailable' : 'Unavailable'}
                  />
                </div>
              </div>
            </div>

            {/* Key Levels Strip: SL | TP1 | TP2 | TP3 */}
            <div className="grid grid-cols-4 gap-2 pt-2.5 border-t border-slate-800/70 text-xs font-mono-num tabular-nums">
              <div className="min-w-0">
                <div className="text-[10px] text-slate-500 uppercase">SL</div>
                <div className="font-semibold text-[#EF4444] truncate">
                  {signal.beActive && signal.effectiveStopLoss !== null && signal.effectiveStopLoss !== undefined
                    ? Number(signal.effectiveStopLoss).toFixed(dec)
                    : formatLvl(signal.stopLoss, signal.stopLossNum)}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] text-slate-500 uppercase flex items-center gap-1">
                  <span>TP1</span>
                  {signal.tp1Hit && <span className="text-[#10B981]">✓</span>}
                </div>
                <div className="font-semibold text-[#10B981] truncate">
                  {formatLvl(signal.tp1, signal.tp1Num)}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] text-slate-500 uppercase flex items-center gap-1">
                  <span>TP2</span>
                  {signal.tp2Hit && <span className="text-[#10B981]">✓</span>}
                </div>
                <div className="font-semibold text-[#10B981] truncate">
                  {formatLvl(signal.tp2, signal.tp2Num)}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] text-slate-500 uppercase flex items-center gap-1">
                  <span>TP3</span>
                  {signal.tp3Hit && <span className="text-[#10B981]">✓</span>}
                </div>
                <div className="font-semibold text-[#10B981] truncate">
                  {formatLvl(signal.tp3, signal.tp3Num)}
                </div>
              </div>
            </div>

            {/* Footer Cue */}
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/60 text-[11px] text-slate-400">
              <div className="flex items-center gap-2 min-w-0 truncate">
                {signal.beActive ? (
                  <span className="inline-flex items-center gap-1 text-sky-300 font-medium">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>BE Protected</span>
                  </span>
                ) : (
                  <span className="truncate">
                    {signal.recommendedLot ? `~${signal.recommendedLot.toFixed(2)} lot` : `Conf ${signal.confluenceScore ?? 0}%`}
                  </span>
                )}
              </div>
              <span className="inline-flex items-center gap-0.5 text-[#D4AF37] font-medium shrink-0">
                <span>{lang === 'id' ? 'Chart & Detail' : 'Chart & Details'}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </>
        )}
      </div>
    </article>
  );
}
