import React from 'react';
import { ArrowDownRight, ArrowUpRight, Bot, ChevronRight, Lock, ShieldCheck } from 'lucide-react';
import { Lang } from '../../../lib/i18n.ts';
import { TradingSignalItem } from '../types.ts';
import { formatSignalDateTimeWib, formatStrategyName } from './signalTypes.ts';
import { getDefaultSymbolMarketSpec } from '../../../lib/signalMetrics.ts';
import { SignalPnlDisplay } from './SignalPnlDisplay.tsx';
import { SignalSparkline } from './SignalSparkline.tsx';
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
  const aiMeta = signal.aiMeta || null;

  // Price ladder geometry (price axis ascending left -> right for both directions)
  const entryMidNum =
    signal.entryPriceUsed ??
    (signal.entryMin && signal.entryMax ? (Number(signal.entryMin) + Number(signal.entryMax)) / 2 : NaN);
  const slLadderNum =
    signal.beActive && signal.effectiveStopLoss !== null && signal.effectiveStopLoss !== undefined
      ? signal.effectiveStopLoss
      : signal.stopLossNum
        ? Number(signal.stopLossNum)
        : NaN;
  const tp3LadderNum = signal.tp3Num ? Number(signal.tp3Num) : NaN;
  const spotLadderNum = signal.currentPrice ? Number(signal.currentPrice) : NaN;
  const ladder = (() => {
    if (![slLadderNum, tp3LadderNum, entryMidNum].every(Number.isFinite)) return null;
    const lo = Math.min(slLadderNum, tp3LadderNum, entryMidNum);
    const hi = Math.max(slLadderNum, tp3LadderNum, entryMidNum);
    const span = hi - lo || 1;
    const pad = span * 0.08;
    const loP = lo - pad;
    const hiP = hi + pad;
    const pct = (v: number) => Math.max(0, Math.min(100, ((v - loP) / (hiP - loP)) * 100));
    const entryLo = signal.entryMin ? Number(signal.entryMin) : entryMidNum;
    const entryHi = signal.entryMax ? Number(signal.entryMax) : entryMidNum;
    return {
      loPct: pct(lo),
      hiPct: pct(hi),
      entryLoPct: pct(Math.min(entryLo, entryHi)),
      entryHiPct: pct(Math.max(entryLo, entryHi)),
      spotPct: Number.isFinite(spotLadderNum) ? pct(spotLadderNum) : null,
    };
  })();

  // Running R: running pips divided by the risk distance in pips (same entry/SL basis)
  const pipSize = signal.pipSize ?? getDefaultSymbolMarketSpec(signal.instrument).pipSize;
  const riskPips =
    Number.isFinite(entryMidNum) && Number.isFinite(slLadderNum) && pipSize > 0
      ? Math.abs(entryMidNum - slLadderNum) / pipSize
      : NaN;
  const runningR =
    signal.runningPips !== null && signal.runningPips !== undefined && Number.isFinite(riskPips) && riskPips > 0
      ? signal.runningPips / riskPips
      : null;

  const formatLvl = (raw?: string | null, numStr?: string | null) => {
    if (isLocked) return '••••';
    const val = numStr ? Number(numStr) : raw ? Number(raw) : NaN;
    if (Number.isFinite(val) && val > 0) return val.toFixed(dec);
    return raw || '—';
  };

  return (
    <button
      type="button"
      onClick={() => {
        if (isLocked) {
          onUnlockRequest?.();
        } else {
          onSelect(signal);
        }
      }}
      className={`w-full text-left rounded-2xl bg-[#14110E] border transition-colors overflow-hidden ${
        isVip
          ? 'border-[#F97316]/30 hover:border-[#F97316]/55'
          : 'border-[#241C15]/90 hover:border-[#3A2E22]'
      }`}
    >
      <div className="p-4 space-y-3.5">
        {/* Header: Symbol · Direction · TF | Status */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-bold text-[#FFF8F0] tracking-tight">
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
              <span className="text-xs font-mono-num text-[#D6C9BB]">{signal.timeframe}</span>
              {isVip && (
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#F97316]">
                  VIP
                </span>
              )}
              {aiMeta && aiMeta.aiValidation === 'APPROVED' && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[#10B981]/40 bg-[#10B981]/10 text-[10px] font-bold text-[#10B981]">
                  <Bot className="w-3 h-3" />
                  <span>AI{aiMeta.aiConfidenceScore !== null ? ` ${aiMeta.aiConfidenceScore}` : ''}</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#B8A99A] mt-0.5 truncate font-mono-num tabular-nums">
              {formatStrategyName(signal.strategyCode, lang)} · R:R {signal.riskReward} ·{' '}
              {formatSignalDateTimeWib(signal.publishedAt)}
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
          <div className="rounded-xl bg-[#0D0B09] border border-[#F97316]/25 px-3.5 py-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Lock className="w-4 h-4 text-[#F97316] shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#FFB25E]">
                  {lang === 'id' ? 'Sinyal VIP Terkunci' : 'VIP Signal Locked'}
                </div>
                <div className="text-[11px] text-[#B8A99A] truncate">
                  {lang === 'id'
                    ? 'Sinyal XAU khusus VIP Gold ke atas. Naik tier via IB untuk membuka.'
                    : 'Upgrade to Gold VIP or activate a Signal Voucher.'}
                </div>
              </div>
            </div>
            <span className="text-xs font-semibold text-[#F97316] shrink-0 whitespace-nowrap">
              {lang === 'id' ? 'Buka →' : 'Unlock →'}
            </span>
          </div>
        ) : (
          <>
            {/* Primary Row: Entry vs Current Price & Running P/L */}
            <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#241C15]/70">
              <div className="min-w-0">
                <div className="text-[11px] text-[#B8A99A]">Entry</div>
                <div className="text-sm sm:text-base font-bold font-mono-num tabular-nums text-[#FFF8F0] mt-0.5 truncate">
                  {signal.entryRange}
                </div>
                <div className="text-[11px] text-[#B8A99A] font-mono-num tabular-nums mt-0.5 truncate">
                  {signal.beActive && signal.bePrice
                    ? `BE ${Number(signal.bePrice).toFixed(dec)}`
                    : signal.currentPrice
                    ? `Spot ${signal.currentPrice}`
                    : 'Spot Unavailable'}
                </div>
              </div>

              <div className="text-right min-w-0">
                <div className="text-[11px] text-[#B8A99A]">
                  {lang === 'id' ? 'P/L Berjalan' : 'Running P/L'}
                </div>
                <div className="mt-0.5">
                  <SignalPnlDisplay
                    value={signal.runningPips}
                    instrument={signal.instrument}
                    pipUnit="pips"
                    pct={signal.runningPnlPct}
                    size="md"
                    unavailableLabel="Unavailable"
                  />
                  {runningR !== null && (
                    <div className="text-[11px] font-mono-num tabular-nums text-[#B8A99A] mt-0.5">
                      {runningR >= 0 ? '+' : ''}
                      {runningR.toFixed(2)}R
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Key Levels Strip: SL | TP1 | TP2 | TP3 */}
            <div className="grid grid-cols-4 gap-2 pt-2.5 border-t border-[#241C15]/70 text-xs font-mono-num tabular-nums">
              <div className="min-w-0">
                <div className="text-[10px] text-[#8A7B6B] uppercase">SL</div>
                <div className="font-semibold text-[#EF4444] truncate">
                  {signal.beActive && signal.effectiveStopLoss !== null && signal.effectiveStopLoss !== undefined
                    ? Number(signal.effectiveStopLoss).toFixed(dec)
                    : formatLvl(signal.stopLoss, signal.stopLossNum)}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] text-[#8A7B6B] uppercase flex items-center gap-1">
                  <span>TP1</span>
                  {signal.tp1Hit && <span className="text-[#10B981]">✓</span>}
                </div>
                <div className="font-semibold text-[#10B981] truncate">
                  {formatLvl(signal.tp1, signal.tp1Num)}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] text-[#8A7B6B] uppercase flex items-center gap-1">
                  <span>TP2</span>
                  {signal.tp2Hit && <span className="text-[#10B981]">✓</span>}
                </div>
                <div className="font-semibold text-[#10B981] truncate">
                  {formatLvl(signal.tp2, signal.tp2Num)}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] text-[#8A7B6B] uppercase flex items-center gap-1">
                  <span>TP3</span>
                  {signal.tp3Hit && <span className="text-[#10B981]">✓</span>}
                </div>
                <div className="font-semibold text-[#10B981] truncate">
                  {formatLvl(signal.tp3, signal.tp3Num)}
                </div>
              </div>
            </div>

            {/* Price Ladder */}
            {ladder && (
              <div className="pt-2.5 border-t border-[#241C15]/70 space-y-1.5">
                <div className="relative h-2 rounded-full bg-[#241C15]">
                  <div
                    className="absolute inset-y-0 rounded-full bg-gradient-to-r from-[#EF4444]/50 via-[#F97316]/40 to-[#10B981]/50"
                    style={{ left: `${ladder.loPct}%`, right: `${100 - ladder.hiPct}%` }}
                  />
                  <div
                    className="absolute inset-y-0 bg-[#FFB25E]/60"
                    style={{ left: `${ladder.entryLoPct}%`, width: `${Math.max(1.5, ladder.entryHiPct - ladder.entryLoPct)}%` }}
                  />
                  {ladder.spotPct !== null && (
                    <span
                      className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-white border-2 border-[#F97316] shadow"
                      style={{ left: `${ladder.spotPct}%` }}
                    />
                  )}
                </div>
                <div className="flex justify-between text-[10px] font-mono-num tabular-nums text-[#8A7B6B]">
                  <span>SL {Number(slLadderNum).toFixed(dec)}</span>
                  <span className="text-[#D6C9BB]">
                    Spot {Number.isFinite(spotLadderNum) ? Number(spotLadderNum).toFixed(dec) : '—'}
                  </span>
                  <span>TP3 {Number(tp3LadderNum).toFixed(dec)}</span>
                </div>
              </div>
            )}

            <SignalSparkline
              signalId={signal.id}
              entry={Number.isFinite(entryMidNum) ? entryMidNum : null}
              stopLoss={Number.isFinite(slLadderNum) ? slLadderNum : null}
              tp1={signal.tp1Num ? Number(signal.tp1Num) : null}
              tp2={signal.tp2Num ? Number(signal.tp2Num) : null}
              tp3={Number.isFinite(tp3LadderNum) ? tp3LadderNum : null}
              decimals={dec}
            />

            {/* Footer Cue */}
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#241C15]/60 text-[11px] text-[#B8A99A]">
              <div className="flex items-center gap-2 min-w-0 truncate">
                {signal.beActive ? (
                  <span className="inline-flex items-center gap-1 text-orange-300 font-medium">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>BE Protected</span>
                  </span>
                ) : (
                  <span className="truncate font-mono-num tabular-nums">
                    {signal.recommendedLot
                      ? `~${signal.recommendedLot.toFixed(2)} lot`
                      : `Conf ${signal.confluenceScore ?? 0}%`}
                  </span>
                )}
              </div>
              <span className="inline-flex items-center gap-0.5 text-[#F97316] font-medium shrink-0 whitespace-nowrap">
                <span>{lang === 'id' ? 'Chart & Detail' : 'Chart & Details'}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </span>
            </div>
          </>
        )}
      </div>
    </button>
  );
}
