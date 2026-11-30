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
import type { VipTierRebateRule } from '../../lib/rebateCatalog.ts';
import type { BillingPeriod } from '../../lib/vipPricing.ts';
import {
  MiniAppView,
  VipSummaryPayload,
  VipTierRecord,
  VipUpgradeQuoteDto,
} from './types.ts';

interface TierVisualTheme {
  shellClass: string;
  embossClass: string;
  accentText: string;
  kickerText: string;
  subText: string;
  dividerClass: string;
  ringClass: string;
  chipFill: string;
  chipStroke: string;
  progressTrack: string;
  progressFill: string;
  ctaButtonClass: string;
  tierCode: string;
  tierLabel: string;
}

const TIER_THEMES: Record<string, TierVisualTheme> = {
  bronze: {
    shellClass: 'jfx-vip-bronze',
    embossClass: 'jfx-emboss-bronze',
    accentText: 'text-[#F4BA8A]',
    kickerText: 'text-[#E39F6C]',
    subText: 'text-[#E1C9B9]',
    dividerClass: 'border-[#E29860]/25',
    ringClass: 'ring-1 ring-inset ring-[#F4BA8A]/15',
    chipFill: '#C87E49',
    chipStroke: '#F7C9A4',
    progressTrack: 'bg-[#26140A]/85',
    progressFill: 'bg-gradient-to-r from-[#B86935] via-[#D98A4E] to-[#F7C9A4]',
    ctaButtonClass:
      'bg-[#F4BA8A]/15 hover:bg-[#E29860] hover:text-[#160D08] border-[#F4BA8A]/35 text-[#FDF4EC]',
    tierCode: 'JFX · TIER 01',
    tierLabel: 'Brushed Bronze Alloy',
  },
  silver: {
    shellClass: 'jfx-vip-silver',
    embossClass: 'jfx-emboss-silver',
    accentText: 'text-[#F1F5F9]',
    kickerText: 'text-[#CBD5E1]',
    subText: 'text-[#C8D3E1]',
    dividerClass: 'border-slate-300/25',
    ringClass: 'ring-1 ring-inset ring-white/15',
    chipFill: '#94A3B8',
    chipStroke: '#F8FAFC',
    progressTrack: 'bg-slate-900/80',
    progressFill: 'bg-gradient-to-r from-slate-400 via-slate-200 to-white',
    ctaButtonClass:
      'bg-white/14 hover:bg-slate-100 hover:text-slate-950 border-slate-200/35 text-white',
    tierCode: 'JFX · TIER 02',
    tierLabel: 'Polished Sterling Chrome',
  },
  gold: {
    shellClass: 'jfx-vip-gold',
    embossClass: 'jfx-emboss-gold',
    accentText: 'text-[#FBE28E]',
    kickerText: 'text-[#EBC35F]',
    subText: 'text-[#E8DAB8]',
    dividerClass: 'border-[#EBC35F]/30',
    ringClass: 'ring-1 ring-inset ring-[#FBE28E]/18',
    chipFill: '#D4AF37',
    chipStroke: '#FDF0B8',
    progressTrack: 'bg-[#241B0A]/85',
    progressFill: 'bg-gradient-to-r from-[#B8891F] via-[#E5C158] to-[#FFF0B3]',
    ctaButtonClass:
      'bg-[#EBC35F]/18 hover:bg-[#EBC35F] hover:text-[#140F06] border-[#FBE28E]/40 text-[#FFF8E1]',
    tierCode: 'JFX · TIER 03',
    tierLabel: 'Champagne Bullion Gold',
  },
  platinum: {
    shellClass: 'jfx-vip-platinum',
    embossClass: 'jfx-emboss-platinum',
    accentText: 'text-[#E8F1FF]',
    kickerText: 'text-[#C4DCFD]',
    subText: 'text-[#CBD7E6]',
    dividerClass: 'border-[#CFE2FB]/28',
    ringClass: 'ring-1 ring-inset ring-[#DCEBFF]/18',
    chipFill: '#AEC4E0',
    chipStroke: '#F8FBFF',
    progressTrack: 'bg-slate-950/80',
    progressFill: 'bg-gradient-to-r from-[#94A3B8] via-[#E2E8F0] to-[#93C5FD]',
    ctaButtonClass:
      'bg-[#CFE2FB]/16 hover:bg-[#E2EEFF] hover:text-[#0B121D] border-[#DCEBFF]/40 text-[#F8FBFF]',
    tierCode: 'JFX · TIER 04',
    tierLabel: 'Machined Titanium Platinum',
  },
  diamond: {
    shellClass: 'jfx-vip-diamond',
    embossClass: 'jfx-emboss-diamond',
    accentText: 'text-[#F7E093]',
    kickerText: 'text-[#EBC35F]',
    subText: 'text-[#D6DCE6]',
    dividerClass: 'border-[#EBC35F]/35',
    ringClass: 'ring-1 ring-inset ring-[#F7E093]/20',
    chipFill: '#C59A33',
    chipStroke: '#FBF0C9',
    progressTrack: 'bg-[#07090E]/90',
    progressFill: 'bg-gradient-to-r from-[#B8862D] via-[#F3D97E] to-[#E0F2FE]',
    ctaButtonClass:
      'bg-gradient-to-r from-[#EBC35F] to-[#C6932B] hover:brightness-110 border-[#FBE8A6]/60 text-[#080D15]',
    tierCode: 'JFX · PINNACLE 05',
    tierLabel: 'Black Titanium · Holographic Diamond',
  },
};

function getTheme(slug?: string | null): TierVisualTheme {
  const key = (slug || 'bronze').toLowerCase();
  if (TIER_THEMES[key]) return TIER_THEMES[key];
  return {
    ...TIER_THEMES.gold,
    tierCode: `JFX · ${key.toUpperCase()}`,
    tierLabel: 'Exclusive Metallic Edition',
  };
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

function TierCardBackdrop({ slug }: { slug: string }) {
  const norm = slug.toLowerCase();
  if (norm === 'diamond') {
    return (
      <svg
        className="pointer-events-none absolute -top-5 -right-5 w-44 h-44 opacity-25"
        viewBox="0 0 160 160"
        fill="none"
        aria-hidden="true"
      >
        <polygon points="80,8 148,54 122,140 38,140 12,54" stroke="#F3D97E" strokeWidth="1.2" />
        <polygon points="80,26 130,60 110,126 50,126 30,60" stroke="#BAE6FD" strokeOpacity="0.65" strokeWidth="0.9" />
        <line x1="80" y1="8" x2="80" y2="140" stroke="#F9ECC4" strokeOpacity="0.45" strokeWidth="0.7" />
        <line x1="12" y1="54" x2="148" y2="54" stroke="#F9ECC4" strokeOpacity="0.45" strokeWidth="0.7" />
        <line x1="30" y1="60" x2="122" y2="140" stroke="#D4AF37" strokeOpacity="0.35" strokeWidth="0.7" />
      </svg>
    );
  }
  if (norm === 'platinum') {
    return (
      <svg
        className="pointer-events-none absolute -top-6 -right-6 w-44 h-44 opacity-20"
        viewBox="0 0 160 160"
        fill="none"
        aria-hidden="true"
      >
        <path d="M20 40 L100 40 L140 80 L100 120 L20 120" stroke="#DCEBFF" strokeWidth="1" />
        <path d="M40 24 L115 24 L148 57" stroke="#93C5FD" strokeOpacity="0.7" strokeWidth="0.9" />
        <circle cx="100" cy="80" r="22" stroke="#E2E8F0" strokeOpacity="0.55" strokeWidth="0.9" />
        <circle cx="100" cy="80" r="38" stroke="#94A3B8" strokeOpacity="0.4" strokeDasharray="4 4" strokeWidth="0.8" />
      </svg>
    );
  }
  if (norm === 'gold') {
    return (
      <svg
        className="pointer-events-none absolute -top-6 -right-6 w-44 h-44 opacity-20"
        viewBox="0 0 160 160"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="106" cy="54" r="46" stroke="#FBE28E" strokeWidth="1" />
        <circle cx="106" cy="54" r="32" stroke="#D4AF37" strokeWidth="0.9" strokeDasharray="3 3" />
        <path d="M74 64 L84 42 L106 54 L128 42 L138 64 Z" stroke="#FFF0B3" strokeWidth="1" />
      </svg>
    );
  }
  if (norm === 'silver') {
    return (
      <svg
        className="pointer-events-none absolute -top-6 -right-6 w-44 h-44 opacity-18"
        viewBox="0 0 160 160"
        fill="none"
        aria-hidden="true"
      >
        <path d="M40 130 L130 20" stroke="#F1F5F9" strokeWidth="1" />
        <path d="M64 138 L144 38" stroke="#CBD5E1" strokeWidth="0.9" />
        <path d="M88 144 L154 62" stroke="#94A3B8" strokeWidth="0.8" />
        <circle cx="116" cy="48" r="28" stroke="#E2E8F0" strokeOpacity="0.5" strokeWidth="0.9" />
      </svg>
    );
  }
  return (
    <svg
      className="pointer-events-none absolute -top-6 -right-6 w-44 h-44 opacity-20"
      viewBox="0 0 160 160"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="114" cy="46" r="48" stroke="#E29860" strokeWidth="1" />
      <circle cx="114" cy="46" r="34" stroke="#F4BA8A" strokeOpacity="0.7" strokeWidth="0.8" />
      <circle cx="114" cy="46" r="20" stroke="#B86935" strokeOpacity="0.8" strokeWidth="0.8" />
    </svg>
  );
}

function EmvMetalChip({ fill, stroke }: { fill: string; stroke: string }) {
  return (
    <div className="flex items-center gap-2 shrink-0">
      <svg
        width="38"
        height="28"
        viewBox="0 0 38 28"
        fill="none"
        aria-hidden="true"
        className="opacity-95"
      >
        <rect
          x="0.75"
          y="0.75"
          width="36.5"
          height="26.5"
          rx="5.5"
          fill={fill}
          fillOpacity="0.28"
          stroke={stroke}
          strokeOpacity="0.75"
          strokeWidth="1.2"
        />
        <path
          d="M13 1.5V26.5M25 1.5V26.5M1.5 9.5H13M1.5 18.5H13M25 9.5H36.5M25 18.5H36.5M13 14H25"
          stroke={stroke}
          strokeOpacity="0.55"
          strokeWidth="1"
        />
      </svg>
      <svg
        width="14"
        height="18"
        viewBox="0 0 14 18"
        fill="none"
        aria-hidden="true"
        className="opacity-60"
      >
        <path d="M2.5 12.5C4.2 10.6 4.2 7.4 2.5 5.5" stroke={stroke} strokeWidth="1.2" strokeLinecap="round" />
        <path d="M6 14.5C8.6 11.4 8.6 6.6 6 3.5" stroke={stroke} strokeWidth="1.2" strokeLinecap="round" />
        <path d="M9.5 16.5C13 12.2 13 5.8 9.5 1.5" stroke={stroke} strokeWidth="1.2" strokeLinecap="round" />
      </svg>
    </div>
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

function formatBillingPeriodLabel(
  period: VipSummaryPayload['billingPeriod'],
  lang: Lang,
  durationDays?: number | null
): string {
  if (period === 'yearly') {
    const days = durationDays && durationDays > 0 ? durationDays : 365;
    return lang === 'id' ? `Tahunan (${days} hari)` : `Yearly (${days} days)`;
  }
  if (period === 'monthly') {
    const days = durationDays && durationDays > 0 ? durationDays : 30;
    return lang === 'id' ? `Bulanan (${days} hari)` : `Monthly (${days} days)`;
  }
  if (period === 'volume_lots') {
    return lang === 'id' ? 'Kejar Lot (Volume Broker)' : 'Lot Qualification';
  }
  if (period === 'admin_grant') {
    return lang === 'id' ? 'Penetapan Admin' : 'Admin Assigned';
  }
  return lang === 'id' ? 'Belum Aktif' : 'Inactive';
}

function formatPaymentStatusLabel(status: string | undefined, lang: Lang): string {
  switch (status) {
    case 'paid_verified':
      return lang === 'id' ? 'Lunas Terverifikasi' : 'Paid & Verified';
    case 'awaiting_verification':
      return lang === 'id' ? 'Menunggu Verifikasi Admin' : 'Awaiting Verification';
    case 'pending_payment':
      return lang === 'id' ? 'Menunggu Pembayaran QRIS' : 'Pending QRIS Payment';
    case 'volume_unlocked':
      return lang === 'id' ? 'Terbuka Gratis via Lot' : 'Unlocked via Lots';
    case 'expired':
      return lang === 'id' ? 'Kedaluwarsa' : 'Expired';
    default:
      return lang === 'id' ? 'Belum Berlangganan' : 'Unpaid';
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
  selectedPeriod = 'monthly',
  quote,
  durationDays,
  annualSavingsIdr = 0,
  equivalentFreeMonths = 0,
  periodAvailable = true,
}: {
  tier: VipTierRecord;
  rebateRule: VipTierRebateRule;
  lang: Lang;
  variant: 'hero' | 'tier';
  isCurrent?: boolean;
  isVipSuperAdmin?: boolean;
  vipSummary?: VipSummaryPayload | null;
  onNavigateAction?: (view: MiniAppView, gateKey: FeatureGateKey) => void;
  onUpgradeClick?: (tier: VipTierRecord) => void;
  upgradePriceIdr?: number | null;
  selectedPeriod?: BillingPeriod;
  quote?: VipUpgradeQuoteDto | null;
  durationDays?: number | null;
  annualSavingsIdr?: number;
  equivalentFreeMonths?: number;
  periodAvailable?: boolean;
}) {
  const slug = (tier.tier || 'bronze').toLowerCase();
  const theme = getTheme(slug);
  const minLots = Number(tier.minVolumeLots || 0);
  const aiQuota = vipSummary?.aiDailyQuota ?? tier.aiDailyQuota ?? 5;

  return (
    <article
      className={`jfx-vip-card-shell jfx-shimmer ${theme.shellClass} ${theme.ringClass} p-5 flex flex-col justify-between gap-4 text-xs`}
    >
      {/* Tier-specific metallic vector guilloché / diamond facet ornament */}
      <TierCardBackdrop slug={slug} />

      {/* Card Content Layer */}
      <div className="relative z-10 space-y-4">
        {/* Top Credit-Card Foil Strip: Serial Edition + Active Tier Tag */}
        <div className="flex items-center justify-between gap-2 text-[10px] font-mono-num tracking-[0.14em] uppercase">
          <span className={`${theme.kickerText} font-semibold flex items-center gap-1.5`}>
            <TierEmblem slug={slug} className="w-3.5 h-3.5 shrink-0" />
            <span>{theme.tierCode}</span>
          </span>
          <span className={`${isCurrent ? theme.accentText : theme.subText} font-bold`}>
            {isCurrent
              ? lang === 'id'
                ? '★ TIER AKTIF'
                : '★ ACTIVE CARD'
              : theme.tierLabel}
          </span>
        </div>

        {/* Main Card Face: EMV Alloy Chip + Embossed Tier Title + Rebate Readout */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <EmvMetalChip fill={theme.chipFill} stroke={theme.chipStroke} />
            <div className="min-w-0">
              <div className={`text-[10px] font-medium tracking-wide ${theme.subText} truncate`}>
                {theme.tierLabel}
              </div>
              <h3
                className={`text-xl sm:text-2xl font-black tracking-tight leading-tight mt-0.5 truncate ${theme.embossClass}`}
              >
                {tier.name}
                {isVipSuperAdmin && variant === 'hero' ? ' · Admin' : ''}
              </h3>
            </div>
          </div>

          <div className="text-right shrink-0 font-mono-num tabular-nums">
            <div className="text-base sm:text-lg font-extrabold text-[#F8FAFC] leading-none">
              {rebateRule.baseRebatePct}%
              <span className={`text-[10px] font-medium ml-1 ${theme.subText}`}>Rebate</span>
            </div>
            <div className={`text-[11px] font-semibold mt-1 ${theme.accentText}`}>
              Maks {rebateRule.maxWithBoosterPct}% Booster
            </div>
          </div>
        </div>

        {/* Precision Metallic Spec Strip */}
        <div
          className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-2.5 border-t ${theme.dividerClass} text-[11px] ${theme.subText} font-mono-num tabular-nums`}
        >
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
        {variant === 'hero' && vipSummary && (() => {
          const latestSource = vipSummary.history?.[0]?.source || vipSummary.history?.[0]?.changeType;
          const startAt = vipSummary.startDate || vipSummary.activationDate || vipSummary.membershipActivatedAt;
          const expiresAt = vipSummary.expirationDate || vipSummary.membershipExpiresAt;
          const activePeriodDays =
            vipSummary.billingPeriod === 'yearly'
              ? tier.yearlyDurationDays ?? 365
              : vipSummary.billingPeriod === 'monthly'
              ? tier.monthlyDurationDays ?? 30
              : tier.durationDays;
          const billingLabel = formatBillingPeriodLabel(vipSummary.billingPeriod, lang, activePeriodDays);
          const renewalLabel =
            vipSummary.renewalStatus === 'auto_volume'
              ? lang === 'id'
                ? 'Evaluasi Lot Otomatis'
                : 'Automatic Lot Evaluation'
              : lang === 'id'
              ? 'Manual Renewal (Auto-renewal belum tersedia)'
              : 'Manual Renewal (No auto-renewal)';
          const paymentLabel = formatPaymentStatusLabel(vipSummary.paymentStatus, lang);
          const modeLabel =
            latestSource === 'qris_purchase'
              ? lang === 'id'
                ? 'Pembelian VIP QRIS'
                : 'Purchased via QRIS'
              : vipSummary.vipOverrideManual
              ? lang === 'id'
                ? 'Penetapan: Admin'
                : 'Mode: Admin Assigned'
              : lang === 'id'
              ? 'Evaluasi: Volume Terverifikasi'
              : 'Mode: Verified Volume';
          return (
          <div className="space-y-3">
            <div className={`grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t ${theme.dividerClass} text-[11px]`}>
              <div className="rounded-lg bg-black/30 px-2.5 py-1.5 border border-white/10">
                <div className={`text-[9px] uppercase tracking-wider ${theme.subText}`}>
                  {lang === 'id' ? 'Periode' : 'Billing Period'}
                </div>
                <div className="font-semibold text-[#F8FAFC] mt-0.5 truncate">{billingLabel}</div>
              </div>
              <div className="rounded-lg bg-black/30 px-2.5 py-1.5 border border-white/10">
                <div className={`text-[9px] uppercase tracking-wider ${theme.subText}`}>
                  {lang === 'id' ? 'Mulai Aktif' : 'Start Date'}
                </div>
                <div className="font-mono-num font-semibold text-[#F8FAFC] mt-0.5">
                  {startAt ? new Date(startAt).toLocaleDateString('id-ID') : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-black/30 px-2.5 py-1.5 border border-white/10">
                <div className={`text-[9px] uppercase tracking-wider ${theme.subText}`}>
                  {lang === 'id' ? 'Berakhir' : 'Expiration Date'}
                </div>
                <div className={`font-mono-num font-semibold mt-0.5 ${theme.accentText}`}>
                  {expiresAt
                    ? new Date(expiresAt).toLocaleDateString('id-ID')
                    : vipSummary.billingPeriod === 'volume_lots'
                    ? lang === 'id'
                      ? 'Selama IB & Lot Memenuhi'
                      : 'While IB & Lots Qualify'
                    : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-black/30 px-2.5 py-1.5 border border-white/10">
                <div className={`text-[9px] uppercase tracking-wider ${theme.subText}`}>
                  {lang === 'id' ? 'Pembayaran' : 'Payment Status'}
                </div>
                <div className="font-semibold text-[#6EE7B7] mt-0.5 truncate">{paymentLabel}</div>
              </div>
            </div>

            <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] ${theme.subText}`}>
              <span>{modeLabel}</span>
              <span aria-hidden="true">·</span>
              <span>
                {lang === 'id' ? 'Perpanjangan:' : 'Renewal:'}{' '}
                <strong className="text-[#F8FAFC]">{renewalLabel}</strong>
              </span>
            </div>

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
          );
        })()}

        {/* Tier Card Showcase Description & Benefits */}
        {variant === 'tier' && (
          <div className="space-y-2.5">
            {(lang === 'id' ? tier.descriptionId : tier.descriptionEn) && (
              <p className={`text-[12px] leading-relaxed ${theme.subText}`}>
                {lang === 'id' ? tier.descriptionId : tier.descriptionEn}
              </p>
            )}
            <ul className="space-y-1.5 text-[12px] text-[#F8FAFC]/95">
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
            className="min-h-[44px] px-2 rounded-xl bg-black/40 border border-white/15 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-[#D4AF37]/70 transition-colors whitespace-nowrap"
          >
            <TrendingUp className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
            <span className="truncate">{lang === 'id' ? 'Sinyal' : 'Signals'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateAction('vip_chat', 'vip_chat')}
            className="min-h-[44px] px-2 rounded-xl bg-black/40 border border-white/15 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-sky-400/70 transition-colors whitespace-nowrap"
          >
            <MessageSquare className="w-3.5 h-3.5 text-sky-300 shrink-0" />
            <span className="truncate">{lang === 'id' ? 'Chat VIP' : 'VIP Chat'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateAction('rewards', 'rewards_loyalty')}
            className="min-h-[44px] px-2 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B8891F] text-[#080D15] font-bold flex items-center justify-center gap-1.5 hover:brightness-110 transition-all whitespace-nowrap"
          >
            <Gift className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{lang === 'id' ? 'Reward' : 'Rewards'}</span>
          </button>
        </div>
      )}

      {variant === 'tier' && (upgradePriceIdr || !periodAvailable) ? (
        <div className={`relative z-10 pt-3 border-t ${theme.dividerClass} flex items-center justify-between gap-2`}>
          <div className="font-mono-num tabular-nums min-w-0">
            <div className={`flex flex-wrap items-center gap-1.5 text-[10px] ${theme.subText}`}>
              <span>
                {selectedPeriod === 'yearly'
                  ? lang === 'id'
                    ? `Tahunan (${durationDays || tier.yearlyDurationDays || 365} hari)`
                    : `Yearly (${durationDays || tier.yearlyDurationDays || 365} days)`
                  : lang === 'id'
                  ? `Bulanan (${durationDays || tier.monthlyDurationDays || 30} hari)`
                  : `Monthly (${durationDays || tier.monthlyDurationDays || 30} days)`}
              </span>
              {selectedPeriod === 'yearly' && annualSavingsIdr > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-[#10B981]/20 text-[#6EE7B7] font-bold">
                  {lang === 'id'
                    ? `Hemat Rp${annualSavingsIdr.toLocaleString('id-ID')}`
                    : `Save Rp${annualSavingsIdr.toLocaleString('id-ID')}`}
                  {equivalentFreeMonths > 0 ? ` (${equivalentFreeMonths} bln)` : ''}
                </span>
              )}
            </div>
            {periodAvailable && upgradePriceIdr ? (
              <div className="flex items-baseline gap-1.5 mt-0.5 flex-wrap">
                {quote && quote.proratedCreditIdr > 0 && (
                  <span className="text-[11px] line-through opacity-60 text-[#CBD5E1]">
                    Rp{quote.basePriceIdr.toLocaleString('id-ID')}
                  </span>
                )}
                <span className="text-sm font-extrabold text-[#F8FAFC]">
                  Rp{(quote ? quote.finalAmountIdr : Number(upgradePriceIdr)).toLocaleString('id-ID')}
                </span>
              </div>
            ) : (
              <div className="text-[11px] text-[#94A3B8] mt-0.5">
                {lang === 'id' ? 'Periode ini nonaktif' : 'Period unavailable'}
              </div>
            )}
          </div>
          {!isCurrent && onUpgradeClick && periodAvailable && upgradePriceIdr && upgradePriceIdr > 0 ? (
            <button
              type="button"
              onClick={() => onUpgradeClick(tier)}
              className={`min-h-[44px] px-4 py-2 rounded-xl border font-bold text-xs transition-colors whitespace-nowrap shrink-0 ${theme.ctaButtonClass}`}
            >
              {lang === 'id' ? `Pilih ${tier.name}` : `Select ${tier.name}`}
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
