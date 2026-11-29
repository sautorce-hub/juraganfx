import React from 'react';
import {
  Award,
  Check,
  Crown,
  Gem,
  Gift,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { FeatureGateKey } from '../../lib/featureGates.ts';
import { Lang } from '../../lib/i18n.ts';
import type { VipRebateRule } from '../../lib/rebateCatalog.ts';
import {
  MiniAppView,
  VipSummaryPayload,
  VipTierRecord,
} from './types.ts';

interface TierVisualTheme {
  shellClass: string;
  accentText: string;
  kickerText: string;
  subText: string;
  dividerClass: string;
  chipFill: string;
  chipStroke: string;
  progressTrack: string;
  progressFill: string;
  tierLabel: string;
}

const TIER_THEMES: Record<string, TierVisualTheme> = {
  bronze: {
    shellClass: 'jfx-vip-bronze',
    accentText: 'text-[#F1B789]',
    kickerText: 'text-[#E3A06E]',
    subText: 'text-[#DFC7B8]',
    dividerClass: 'border-[#D98A4E]/25',
    chipFill: '#C87E49',
    chipStroke: '#F5C49E',
    progressTrack: 'bg-[#2C1A10]/80',
    progressFill: 'bg-gradient-to-r from-[#B86935] via-[#D98A4E] to-[#F3BA8C]',
    tierLabel: 'Brushed Bronze Edition',
  },
  silver: {
    shellClass: 'jfx-vip-silver',
    accentText: 'text-[#E2E8F0]',
    kickerText: 'text-[#CBD5E1]',
    subText: 'text-[#C6D0DE]',
    dividerClass: 'border-slate-300/25',
    chipFill: '#94A3B8',
    chipStroke: '#F1F5F9',
    progressTrack: 'bg-slate-900/75',
    progressFill: 'bg-gradient-to-r from-slate-400 via-slate-200 to-white',
    tierLabel: 'Polished Chrome Edition',
  },
  gold: {
    shellClass: 'jfx-vip-gold',
    accentText: 'text-[#F7DD8A]',
    kickerText: 'text-[#E5B95C]',
    subText: 'text-[#E6D9B8]',
    dividerClass: 'border-[#E5B95C]/30',
    chipFill: '#D4AF37',
    chipStroke: '#FAE8A8',
    progressTrack: 'bg-[#241B0A]/85',
    progressFill: 'bg-gradient-to-r from-[#B8891F] via-[#D4AF37] to-[#F7E39E]',
    tierLabel: 'Champagne Bullion Edition',
  },
  platinum: {
    shellClass: 'jfx-vip-platinum',
    accentText: 'text-[#E8F1FF]',
    kickerText: 'text-[#C8DCFA]',
    subText: 'text-[#CBD5E1]',
    dividerClass: 'border-[#CBE0FF]/28',
    chipFill: '#B6C7DE',
    chipStroke: '#F8FBFF',
    progressTrack: 'bg-slate-900/80',
    progressFill: 'bg-gradient-to-r from-[#94A3B8] via-[#E2E8F0] to-[#BFDBFE]',
    tierLabel: 'Titanium Platinum Edition',
  },
  diamond: {
    shellClass: 'jfx-vip-diamond',
    accentText: 'text-[#F7E093]',
    kickerText: 'text-[#E5B95C]',
    subText: 'text-[#D6DCE6]',
    dividerClass: 'border-[#E5B95C]/35',
    chipFill: '#C59A33',
    chipStroke: '#F9ECC4',
    progressTrack: 'bg-[#090B10]/90',
    progressFill: 'bg-gradient-to-r from-[#B8862D] via-[#F3D97E] to-[#FFF3C4]',
    tierLabel: 'Black Titanium · Diamond Pinnacle',
  },
};

function getTheme(slug?: string | null): TierVisualTheme {
  return TIER_THEMES[(slug || 'bronze').toLowerCase()] || TIER_THEMES.bronze;
}

function TierEmblem({ slug, className }: { slug: string; className?: string }) {
  switch (slug.toLowerCase()) {
    case 'diamond':
      return <Gem className={className} />;
    case 'platinum':
      return <Sparkles className={className} />;
    case 'gold':
      return <Crown className={className} />;
    case 'silver':
      return <ShieldCheck className={className} />;
    default:
      return <Award className={className} />;
  }
}

function EmvMetalChip({ fill, stroke }: { fill: string; stroke: string }) {
  return (
    <svg
      width="36"
      height="26"
      viewBox="0 0 36 26"
      fill="none"
      aria-hidden="true"
      className="shrink-0 opacity-90"
    >
      <rect x="0.75" y="0.75" width="34.5" height="24.5" rx="5.25" fill={fill} fillOpacity="0.22" stroke={stroke} strokeOpacity="0.65" strokeWidth="1.2" />
      <path d="M12 1V25M24 1V25M1 9H12M1 17H12M24 9H35M24 17H35M12 13H24" stroke={stroke} strokeOpacity="0.48" strokeWidth="1" />
    </svg>
  );
}

function formatPriorityLabel(priority: string, lang: Lang): string {
  switch (priority) {
    case 'priority_diamond':
      return lang === 'id' ? 'Prioritas Diamond' : 'Diamond Priority';
    case 'instant_vip':
      return lang === 'id' ? 'Prioritas VIP' : 'VIP Priority';
    case 'priority':
      return lang === 'id' ? 'Prioritas Utama' : 'Priority Queue';
    case 'fast':
      return lang === 'id' ? 'Antrean Cepat' : 'Fast Track';
    default:
      return lang === 'id' ? 'Standar' : 'Standard';
  }
}

export function VipMembershipCard({
  tier,
  rebateRule,
  lang,
  variant,
  isCurrent = false,
  isVipSuperAdmin = false,
  vipSummary,
  onNavigateAction,
  onUpgradeClick,
  upgradePriceIdr,
}: {
  tier: VipTierRecord;
  rebateRule: VipRebateRule;
  lang: Lang;
  variant: 'hero' | 'tier';
  isCurrent?: boolean;
  isVipSuperAdmin?: boolean;
  vipSummary?: VipSummaryPayload | null;
  onNavigateAction?: (view: MiniAppView, gateKey: FeatureGateKey) => void;
  onUpgradeClick?: (tier: VipTierRecord) => void;
  upgradePriceIdr?: number | null;
}) {
  const slug = (tier.tier || 'bronze').toLowerCase();
  const theme = getTheme(slug);
  const isDiamond = slug === 'diamond';
  const minLots = Number(tier.minVolumeLots || 0);
  const aiQuota = vipSummary?.aiDailyQuota ?? tier.aiDailyQuota ?? 5;

  return (
    <article
      className={`jfx-vip-card-shell jfx-shimmer ${theme.shellClass} p-5 flex flex-col justify-between gap-4 text-xs`}
    >
      {/* Subtle Diamond Corner Facet Accent (geometric relief only) */}
      {isDiamond && (
        <svg
          className="pointer-events-none absolute -top-6 -right-6 w-40 h-40 opacity-20"
          viewBox="0 0 160 160"
          fill="none"
          aria-hidden="true"
        >
          <polygon points="80,10 146,56 122,138 38,138 14,56" stroke="#F3D97E" strokeWidth="1.2" />
          <polygon points="80,28 128,62 110,124 50,124 32,62" stroke="#D4AF37" strokeWidth="0.9" />
          <line x1="80" y1="10" x2="80" y2="138" stroke="#F9ECC4" strokeOpacity="0.45" strokeWidth="0.7" />
          <line x1="14" y1="56" x2="146" y2="56" stroke="#F9ECC4" strokeOpacity="0.45" strokeWidth="0.7" />
        </svg>
      )}

      {/* Card Content Layer */}
      <div className="relative z-10 space-y-4">
        {/* Header Bar: Card Alloy Chip + Tier Identity + Status */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <EmvMetalChip fill={theme.chipFill} stroke={theme.chipStroke} />
            <div className="min-w-0">
              <div className={`text-[11px] font-medium tracking-wide ${theme.kickerText} flex items-center gap-1.5`}>
                <TierEmblem slug={slug} className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{theme.tierLabel}</span>
              </div>
              <h3 className="text-xl sm:text-2xl font-extrabold tracking-tight text-[#F8FAFC] leading-tight mt-0.5">
                {tier.name}
                {isVipSuperAdmin && variant === 'hero' ? ' · Super Admin' : ''}
              </h3>
            </div>
          </div>

          <div className="text-right shrink-0">
            {isCurrent && (
              <span className={`inline-block text-[11px] font-bold tracking-wide ${theme.accentText}`}>
                {lang === 'id' ? 'TIER AKTIF' : 'ACTIVE TIER'}
              </span>
            )}
            <div className="font-mono-num tabular-nums text-sm sm:text-base font-extrabold text-[#F8FAFC]">
              {rebateRule.baseRebatePct}%
              <span className={`text-[11px] font-medium ml-1 ${theme.subText}`}>Base</span>
            </div>
            <div className={`text-[11px] font-mono-num tabular-nums ${theme.accentText}`}>
              Maks {rebateRule.maxWithBoosterPct}% Booster
            </div>
          </div>
        </div>

        {/* Clean Unboxed Specs Strip with Typographic Dividers */}
        <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 pt-2.5 border-t ${theme.dividerClass} text-[11px] ${theme.subText} font-mono-num tabular-nums`}>
          <span>
            {minLots === 0
              ? lang === 'id'
                ? 'Mulai 0 Lots'
                : 'Starts 0 Lots'
              : `Min. ${minLots.toLocaleString()} Lots`}
          </span>
          <span aria-hidden="true">·</span>
          <span>AI {aiQuota}/hr</span>
          <span aria-hidden="true">·</span>
          <span className="font-sans">{formatPriorityLabel(tier.withdrawalPriority, lang)}</span>
          {variant === 'hero' && vipSummary && (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {vipSummary.verifiedAccountsCount ?? 0} {lang === 'id' ? 'Akun' : 'Accts'}
              </span>
              <span aria-hidden="true">·</span>
              <span className={theme.accentText}>{vipSummary.verifiedLots} Lots</span>
              <span aria-hidden="true">·</span>
              <span>${vipSummary.lifetimeCashbackUsd} Cashback</span>
            </>
          )}
        </div>

        {/* Hero-Specific Dates & Next Tier Progress */}
        {variant === 'hero' && vipSummary && (
          <div className="space-y-3">
            {(vipSummary.activationDate || vipSummary.expirationDate || vipSummary.vipOverrideManual !== undefined) && (
              <div className={`flex flex-wrap gap-x-2 gap-y-1 text-[11px] ${theme.subText}`}>
                <span>
                  {vipSummary.vipOverrideManual
                    ? lang === 'id'
                      ? 'Penetapan: Admin'
                      : 'Mode: Admin Assigned'
                    : lang === 'id'
                    ? 'Evaluasi: Volume Terverifikasi'
                    : 'Mode: Verified Volume'}
                </span>
                {vipSummary.activationDate && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {lang === 'id' ? 'Aktif:' : 'Activated:'}{' '}
                      {new Date(vipSummary.activationDate).toLocaleDateString()}
                    </span>
                  </>
                )}
                {vipSummary.expirationDate && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className={theme.accentText}>
                      {lang === 'id' ? 'Berlaku s/d:' : 'Expires:'}{' '}
                      {new Date(vipSummary.expirationDate).toLocaleDateString()}
                    </span>
                  </>
                )}
              </div>
            )}

            {vipSummary.nextTier ? (
              <div className={`pt-2.5 border-t ${theme.dividerClass} space-y-2`}>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#F8FAFC]">
                    {lang === 'id'
                      ? `Progres menuju ${vipSummary.nextTier.name}`
                      : `Progress to ${vipSummary.nextTier.name}`}
                  </span>
                  <span className={`font-mono-num font-bold tabular-nums ${theme.accentText}`}>
                    {vipSummary.overallProgressPct}%
                  </span>
                </div>
                <div className={`h-2 rounded-full ${theme.progressTrack} overflow-hidden`}>
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${theme.progressFill}`}
                    style={{ width: `${Math.min(100, vipSummary.overallProgressPct)}%` }}
                  />
                </div>
                <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] ${theme.subText} tabular-nums`}>
                  <span>
                    {lang === 'id'
                      ? `Butuh ${vipSummary.lotsRemainingToNext} Lots terverifikasi lagi`
                      : `Remaining: ${vipSummary.lotsRemainingToNext} verified lots`}
                  </span>
                  <span className="text-[#10B981] font-medium">
                    Next {vipSummary.nextTier.name} VIP
                  </span>
                </div>
              </div>
            ) : (
              <div className={`pt-2.5 border-t ${theme.dividerClass} flex items-center gap-2 text-xs ${theme.accentText}`}>
                <Gem className="w-4 h-4 shrink-0" />
                <span>
                  {lang === 'id'
                    ? `Tier puncak ${tier.name} aktif — rebate ${rebateRule.baseRebatePct}% (maks. ${rebateRule.maxWithBoosterPct}% Booster) & seluruh fitur eksklusif terbuka.`
                    : `Pinnacle ${tier.name} unlocked — ${rebateRule.baseRebatePct}% base rebate (max ${rebateRule.maxWithBoosterPct}% Booster) & full exclusive access.`}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Tier Card Showcase Description & Benefits */}
        {variant === 'tier' && (
          <div className="space-y-2.5">
            {(lang === 'id' ? tier.descriptionId : tier.descriptionEn) && (
              <p className={`text-[12px] leading-relaxed ${theme.subText}`}>
                {lang === 'id' ? tier.descriptionId : tier.descriptionEn}
              </p>
            )}
            <ul className="space-y-1.5 text-[12px] text-[#F8FAFC]/90">
              {(tier.benefitsJson || []).map((benefit, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <Check className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${theme.accentText}`} />
                  <span className="leading-snug">{benefit}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Footer Action Bar */}
      {variant === 'hero' && onNavigateAction && (
        <div className={`relative z-10 grid grid-cols-3 gap-2 pt-3 border-t ${theme.dividerClass} text-xs`}>
          <button
            type="button"
            onClick={() => onNavigateAction('signals', 'signals_basic')}
            className="min-h-[42px] px-2 rounded-xl bg-black/35 border border-white/15 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-[#D4AF37]/70 transition-colors whitespace-nowrap"
          >
            <TrendingUp className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
            <span className="truncate">{lang === 'id' ? 'Sinyal' : 'Signals'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateAction('vip_chat', 'vip_chat')}
            className="min-h-[42px] px-2 rounded-xl bg-black/35 border border-white/15 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-sky-400/70 transition-colors whitespace-nowrap"
          >
            <MessageSquare className="w-3.5 h-3.5 text-sky-300 shrink-0" />
            <span className="truncate">{lang === 'id' ? 'Chat VIP' : 'VIP Chat'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateAction('rewards', 'rewards_loyalty')}
            className="min-h-[42px] px-2 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B8891F] text-[#080D15] font-bold flex items-center justify-center gap-1.5 hover:brightness-110 transition-all whitespace-nowrap"
          >
            <Gift className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{lang === 'id' ? 'Reward' : 'Rewards'}</span>
          </button>
        </div>
      )}

      {variant === 'tier' && !isCurrent && onUpgradeClick && upgradePriceIdr && upgradePriceIdr > 0 ? (
        <div className={`relative z-10 pt-3 border-t ${theme.dividerClass} flex items-center justify-between gap-2`}>
          <div className="font-mono-num tabular-nums">
            <span className={`block text-[10px] ${theme.subText}`}>
              {lang === 'id' ? 'Upgrade Instan QRIS' : 'QRIS Instant Upgrade'}
            </span>
            <span className="text-sm font-extrabold text-[#F8FAFC]">
              Rp {Number(upgradePriceIdr).toLocaleString('id-ID')}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onUpgradeClick(tier)}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-white/10 hover:bg-[#D4AF37] hover:text-[#080D15] border border-white/20 text-[#F8FAFC] font-bold text-xs transition-colors whitespace-nowrap shrink-0"
          >
            {lang === 'id' ? `Pilih ${tier.name}` : `Select ${tier.name}`}
          </button>
        </div>
      ) : null}
    </article>
  );
}
