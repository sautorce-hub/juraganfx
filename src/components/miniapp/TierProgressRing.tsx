import React from 'react';
import { ChevronRight, Crown } from 'lucide-react';
import { Lang } from '../../lib/i18n.ts';
import { MiniAppView, VipSummaryPayload } from './types.ts';

export function TierProgressRing({
  vip,
  verifiedVolumeLots,
  lifetimeCashback,
  lang,
  onNavigate,
}: {
  vip: VipSummaryPayload;
  verifiedVolumeLots: string;
  lifetimeCashback: string;
  lang: Lang;
  onNavigate: (view: MiniAppView) => void;
}) {
  const currentTier = vip.effectiveTier ?? vip.currentTier;
  if (!currentTier) return null;
  const nextTier = vip.nextTier;

  const lotsDone = Number(verifiedVolumeLots || 0);
  const cashDone = Number(lifetimeCashback || 0);
  const lotsNeed = nextTier ? Number(nextTier.minVolumeLots || 0) : 0;
  const cashNeed = nextTier ? Number(nextTier.minLifetimeCashbackUsd || 0) : 0;

  let progress = 1;
  const ratios: number[] = [];
  if (lotsNeed > 0) ratios.push(Math.min(1, Math.max(0, lotsDone / lotsNeed)));
  if (cashNeed > 0) ratios.push(Math.min(1, Math.max(0, cashDone / cashNeed)));
  if (ratios.length > 0) progress = Math.min(...ratios);

  const r = 30;
  const circ = 2 * Math.PI * r;
  const pct = Math.round(progress * 100);

  const remaining: string[] = [];
  if (lotsNeed > 0 && lotsDone < lotsNeed) {
    remaining.push(`${(lotsNeed - lotsDone).toFixed(2)} lot`);
  }
  if (cashNeed > 0 && cashDone < cashNeed) {
    remaining.push(`$${(cashNeed - cashDone).toFixed(2)} cashback`);
  }

  return (
    <button
      type="button"
      onClick={() => onNavigate('vip')}
      className="w-full rounded-2xl jfx-glass p-4 flex items-center gap-4 text-left"
    >
      <span className="relative shrink-0 w-[72px] h-[72px]">
        <svg viewBox="0 0 72 72" className="w-[72px] h-[72px] -rotate-90">
          <circle cx="36" cy="36" r={r} fill="none" stroke="#1E293B" strokeWidth="7" />
          <circle
            cx="36"
            cy="36"
            r={r}
            fill="none"
            stroke="url(#tierRingGold)"
            strokeWidth="7"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={circ * (1 - progress)}
            className="transition-all duration-700"
          />
          <defs>
            <linearGradient id="tierRingGold" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#B8891F" />
              <stop offset="100%" stopColor="#F3D97E" />
            </linearGradient>
          </defs>
        </svg>
        <span className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-sm font-extrabold text-[#F8FAFC] font-mono-num tabular-nums">{pct}%</span>
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-xs font-bold text-[#F8FAFC]">
          <Crown className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
          {nextTier
            ? lang === 'id'
              ? `Menuju ${nextTier.name}`
              : `On the way to ${nextTier.name}`
            : lang === 'id'
              ? 'Tier puncak tercapai'
              : 'Top tier reached'}
        </span>
        <span className="block text-[11px] leading-relaxed text-[#94A3B8] mt-1">
          {nextTier
            ? remaining.length > 0
              ? lang === 'id'
                ? `Butuh ${remaining.join(' + ')} lagi untuk naik tier.`
                : `${remaining.join(' + ')} more to rank up.`
              : lang === 'id'
                ? 'Syarat terpenuhi — tier berikutnya akan aktif.'
                : 'Requirements met — next tier activates soon.'
            : lang === 'id'
              ? 'Kamu di tier tertinggi. Seluruh fitur terbuka.'
              : 'You are at the top tier. All features unlocked.'}
        </span>
        <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#D4AF37] mt-1">
          {lang === 'id' ? 'Lihat progres VIP' : 'View VIP progress'}
          <ChevronRight className="w-3.5 h-3.5" />
        </span>
      </span>
    </button>
  );
}
