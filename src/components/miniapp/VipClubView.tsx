import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Award,
  BookOpen,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  Crown,
  Gem,
  History,
  Info,
  Lock,
  MessageSquare,
  QrCode,
  Radar,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import type { FeatureGateKey } from '../../lib/featureGates.ts';
import { Lang } from '../../lib/i18n.ts';
import { RebateSystemConfig, getVipTierRebateRule } from '../../lib/rebateCatalog.ts';
import { hapticTap } from '../../lib/telegram.ts';
import { computeAnnualSavings } from '../../lib/vipPricing.ts';
  void computeAnnualSavings;
import { ExclusiveIndicatorsView } from './ExclusiveIndicatorsView.tsx';
import { FeatureLockBadge, LockedFeatureView } from './MembershipGateUi.tsx';
import { VipMembershipCard } from './VipMembershipCard.tsx';
import {
  FeatureAccessSnapshot,
  FeatureGateStatusDto,
  MiniAppView,
  VipSummaryPayload,
  VipTierRecord,
  VipUpgradeOptionsPayload,
} from './types.ts';

export function getVipCardClass(tierSlug?: string | null): string {
  switch ((tierSlug || '').toLowerCase()) {
    case 'diamond':
      return 'jfx-vip-diamond';
    case 'platinum':
      return 'jfx-vip-platinum';
    case 'gold':
      return 'jfx-vip-gold';
    case 'silver':
      return 'jfx-vip-silver';
    case 'bronze':
      return 'jfx-vip-bronze';
    default:
      return 'jfx-glass';
  }
}

export function getVipBadgeStyle(tierSlug?: string | null): string {
  switch ((tierSlug || '').toLowerCase()) {
    case 'diamond':
      return 'bg-[#0D0B09] text-[#F7E093] border-[#FFB25E]/65';
    case 'platinum':
      return 'bg-[#B8A99A]/15 text-[#FFF1E0] border-[#FFE3C2]/55';
    case 'gold':
      return 'bg-[#F97316]/20 text-[#FFB25E] border-[#F97316]/50';
    case 'silver':
      return 'bg-[#D6C9BB]/15 text-[#EDE4D8] border-[#D6C9BB]/40';
    case 'bronze':
      return 'bg-amber-700/20 text-[#F1B789] border-amber-600/40';
    default:
      return 'bg-[#241C15] text-[#D6C9BB] border-[#57493A]';
  }
}

export function formatWithdrawalPriority(priority: string, lang: Lang): string {
  switch (priority) {
    case 'priority_diamond':
      return lang === 'id' ? 'Prioritas Utama Diamond' : 'Diamond Top Priority';
    case 'instant_vip':
      return lang === 'id' ? 'Prioritas VIP (AML Verified)' : 'VIP Priority (AML Verified)';
    case 'priority':
      return lang === 'id' ? 'Prioritas Utama' : 'Priority Queue';
    case 'fast':
      return lang === 'id' ? 'Antrean Cepat' : 'Fast Track';
    default:
      return lang === 'id' ? 'Standar' : 'Standard';
  }
}

export function VipClubView({
  lang,
  initialVip,
  featureAccess,
  rebateConfig,
  onNavigate,
  onOpenUpgradeModal,
  onUpgraded,
}: {
  lang: Lang;
  initialVip?: VipSummaryPayload;
  featureAccess?: FeatureAccessSnapshot;
  rebateConfig?: RebateSystemConfig;
  onNavigate: (view: MiniAppView) => void;
  onOpenUpgradeModal?: (gate: FeatureGateStatusDto) => void;
  onUpgraded?: () => void;
}) {
  const [vip, setVip] = useState<VipSummaryPayload | null>(initialVip || null);
  const [loading, setLoading] = useState(!initialVip);
  const upgradeMethod = 'lot' as const;
  const [upgradeData, setUpgradeData] = useState<VipUpgradeOptionsPayload | null>(null);
  const [selectedTierSlug, setSelectedTierSlug] = useState<string>('');
  const [upgradeFeedback, setUpgradeFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [loadError, setLoadError] = useState('');

  const loadVipAndUpgrade = async () => {
    const [vipRes, upgRes] = await Promise.all([
      apiRequest<VipSummaryPayload>('/api/vip').catch((e) => { setLoadError(e instanceof Error ? e.message : 'Gagal memuat VIP Club.'); return null; }),
      apiRequest<VipUpgradeOptionsPayload>('/api/vip/upgrade-options').catch(() => null),
    ]);
    if (vipRes) setVip(vipRes);
    if (upgRes) {
      setUpgradeData(upgRes);
      setSelectedTierSlug('');
    }
  };

  useEffect(() => {
    if (initialVip) {
      setVip(initialVip);
    }
  }, [initialVip]);

  useEffect(() => {
    loadVipAndUpgrade().finally(() => setLoading(false));
  }, [featureAccess?.isVipSuperAdmin, featureAccess?.ibVerified, featureAccess?.hasActiveMembership]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-48 rounded-2xl jfx-skeleton" />
        <div className="h-64 rounded-2xl jfx-skeleton" />
      </div>
    );
  }
  if (!vip) {
    return (
      <div className="rounded-2xl jfx-glass p-5 text-xs text-[#EDE4D8] space-y-3">
        <p>{loadError || (lang === 'id' ? 'Data VIP Club belum termuat.' : 'VIP Club data not loaded.')}</p>
        <button onClick={() => { setLoading(true); loadVipAndUpgrade().finally(() => setLoading(false)); }}
          className="px-3.5 py-2 rounded-xl bg-[#F97316] text-[#0A0908] font-bold">
          {lang === 'id' ? 'Coba Lagi' : 'Retry'}
        </button>
      </div>
    );
  }

  const ibVerified = Boolean(featureAccess?.ibVerified ?? vip.ibVerified);
  const isVipSuperAdmin = Boolean(featureAccess?.isVipSuperAdmin || vip.isVipSuperAdmin);
  const hasVipAccess = Boolean(
    featureAccess?.hasActiveMembership ?? vip.hasActiveMembership ?? (isVipSuperAdmin || Boolean(vip.currentTier))
  );
  const brokerConnected = Boolean(featureAccess?.brokerConnected ?? vip.brokerConnected ?? ibVerified);
  const membershipStatus =
    featureAccess?.membershipStatus ?? vip.membershipStatus ?? (hasVipAccess ? 'active' : 'inactive');
  const current = hasVipAccess ? vip.effectiveTier || vip.currentTier : null;
  const tiers: VipTierRecord[] = vip.allTiers || [];
  const features = vip.features || current?.featuresJson || {};
  const isDiamond = current?.tier === 'diamond';
  const currentRebateRule = getVipTierRebateRule(rebateConfig, current?.tier || 'bronze');

  const featureChecklist: Array<{
    gateKey: FeatureGateKey;
    legacyKey: string;
    labelId: string;
    labelEn: string;
    view: MiniAppView;
    icon: React.ReactNode;
  }> = [
    {
      gateKey: 'signals_vip',
      legacyKey: 'vipSignals',
      labelId: 'Sinyal XAU Premium',
      labelEn: 'Premium XAU Signals',
      view: 'signals',
      icon: <TrendingUp className="w-4 h-4" />,
    },
    {
      gateKey: 'market_scanner',
      legacyKey: 'marketScanner',
      labelId: 'Market Scanner & Alerts',
      labelEn: 'Market Scanner & Alerts',
      view: 'scanner',
      icon: <Radar className="w-4 h-4" />,
    },
    {
      gateKey: 'ai_outlook',
      legacyKey: 'aiAnalysis',
      labelId: 'AI Market & News Analysis',
      labelEn: 'AI Market & News Analysis',
      view: 'ai_outlook',
      icon: <Bot className="w-4 h-4" />,
    },
    {
      gateKey: 'trading_journal',
      legacyKey: 'smartJournal',
      labelId: 'Smart Trading Journal',
      labelEn: 'Smart Trading Journal',
      view: 'journal',
      icon: <BookOpen className="w-4 h-4" />,
    },
    {
      gateKey: 'risk_guardian',
      legacyKey: 'riskGuardian',
      labelId: 'Risk Guardian Monitor',
      labelEn: 'Risk Guardian Monitor',
      view: 'risk_guardian',
      icon: <ShieldAlert className="w-4 h-4" />,
    },
    {
      gateKey: 'vip_chat',
      legacyKey: 'vipCommunity',
      labelId: 'Chat Diskusi Member VIP',
      labelEn: 'VIP Member Discussion Chat',
      view: 'vip_chat',
      icon: <MessageSquare className="w-4 h-4" />,
    },
    {
      gateKey: 'vip_community',
      legacyKey: 'vipCommunity',
      labelId: 'Grup Telegram VIP',
      labelEn: 'VIP Telegram Community',
      view: 'community',
      icon: <Crown className="w-4 h-4" />,
    },
    {
      gateKey: 'exclusive_indicators',
      legacyKey: 'exclusiveIndicators',
      labelId: 'Indikator Kuantitatif Eksklusif',
      labelEn: 'Exclusive Quant Indicators',
      view: 'exclusive_indicators',
      icon: <Gem className="w-4 h-4" />,
    },
    {
      gateKey: 'priority_concierge',
      legacyKey: 'prioritySupport',
      labelId: 'Priority Concierge & Diamond Lane',
      labelEn: 'Priority Concierge & Diamond Lane',
      view: 'concierge',
      icon: <Sparkles className="w-4 h-4" />,
    },
  ];

  const handleFeatureClick = (view: MiniAppView, gateKey: FeatureGateKey) => {
    hapticTap();
    const gate = featureAccess?.gates?.[gateKey];
    if (gate && gate.allowed) {
      onNavigate(view);
      return;
    }
    if (!hasVipAccess) {
      if (gate && onOpenUpgradeModal) {
        onOpenUpgradeModal(gate);
      } else {
        onNavigate('vip');
      }
      return;
    }
    if (gate && !gate.allowed) {
      if (onOpenUpgradeModal) {
        onOpenUpgradeModal(gate);
      }
      return;
    }
    onNavigate(view);
  };

  return (
    <div className="space-y-5">
      {/* Separated Status Strip: Membership, Broker, IB */}
      <div className="rounded-2xl jfx-glass border border-[#241C15] p-3.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-1 rounded-lg border font-bold ${
              membershipStatus === 'active'
                ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#6EE7B7]'
                : membershipStatus === 'expired'
                ? 'bg-amber-500/15 border-amber-400/40 text-amber-300'
                : 'bg-[#14110E] border-[#3A2E22] text-[#EDE4D8]'
            }`}
          >
            Membership:{' '}
            {membershipStatus === 'active'
              ? lang === 'id'
                ? `Aktif (${current?.name || 'VIP'})`
                : `Active (${current?.name || 'VIP'})`
              : membershipStatus === 'expired'
              ? lang === 'id'
                ? 'Kedaluwarsa'
                : 'Expired'
              : lang === 'id'
              ? 'Belum Aktif'
              : 'Inactive'}
          </span>
          <span
            className={`px-2.5 py-1 rounded-lg border font-semibold ${
              brokerConnected
                ? 'bg-orange-500/15 border-orange-400/40 text-orange-300'
                : 'bg-[#14110E] border-[#3A2E22] text-[#B8A99A]'
            }`}
          >
            Broker:{' '}
            {brokerConnected
              ? lang === 'id'
                ? 'Terhubung'
                : 'Connected'
              : lang === 'id'
              ? 'Belum Terhubung'
              : 'Not Connected'}
          </span>
          <span
            className={`px-2.5 py-1 rounded-lg border font-semibold ${
              ibVerified
                ? 'bg-[#F97316]/15 border-[#F97316]/40 text-[#FFB25E]'
                : 'bg-[#14110E] border-[#3A2E22] text-[#B8A99A]'
            }`}
          >
            IB:{' '}
            {ibVerified
              ? lang === 'id'
                ? 'Terverifikasi'
                : 'Verified'
              : lang === 'id'
              ? 'Belum Terverifikasi'
              : 'Unverified'}
          </span>
        </div>
        {!brokerConnected && (
          <button
            type="button"
            onClick={() => {
              hapticTap();
              onNavigate('onboarding');
            }}
            className="text-[#F97316] font-semibold hover:underline"
          >
            {lang === 'id' ? 'Hubungkan Broker (Opsional) →' : 'Connect Broker (Optional) →'}
          </button>
        )}
      </div>

      {/* Membership Activation Callout */}
      {!hasVipAccess && (
        <div className="jfx-glass-gold rounded-2xl p-5 border border-[#F97316]/40 space-y-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F97316]/12 border border-[#F97316]/30 flex items-center justify-center shrink-0">
              <Crown className="w-4 h-4 text-[#FFB25E]" />
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-widest text-[#F59E0B]">
                {membershipStatus === 'expired'
                  ? lang === 'id'
                    ? 'PERPANJANG MEMBERSHIP'
                    : 'RENEW MEMBERSHIP'
                  : lang === 'id'
                  ? 'AKTIFKAN VIP VIA IB'
                  : 'ACTIVATE VIP VIA IB'}
              </div>
              <h2 className="font-display font-bold text-base text-[#FFF8F0] mt-0.5">
                {membershipStatus === 'expired'
                  ? lang === 'id'
                    ? 'Membership VIP Anda Kedaluwarsa'
                    : 'Your VIP Membership Expired'
                  : lang === 'id'
                  ? 'Aktifkan Membership VIP via Pendaftaran IB'
                  : 'Activate VIP Membership via IB Registration'}
              </h2>
              <p className="text-xs text-[#EDE4D8] mt-1 leading-relaxed">
                {lang === 'id'
                  ? 'Daftar lewat link IB, hubungkan akun broker Exness yang terverifikasi, lalu naik tier Bronze hingga Diamond berdasarkan volume lot terverifikasi untuk membuka Sinyal XAU Premium (Gold ke atas), AI Outlook, Misi, Reward Store, dan VIP Community.'
                  : 'Register via the IB link, connect a verified Exness broker account, then climb Bronze through Diamond by verified lot volume to unlock Premium XAU Signals (Gold and above), AI Outlook, Missions, Reward Store, and VIP Community.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                hapticTap();
                onNavigate('onboarding');
              }}
              className="flex-1 min-w-[180px] h-11 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] font-bold text-xs flex items-center justify-center gap-1.5"
            >
              <QrCode className="w-4 h-4" />
              <span>{lang === 'id' ? 'Daftar IB / Hubungkan Broker' : 'Register IB / Connect Broker'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                hapticTap();
                onNavigate('onboarding');
              }}
              className="h-11 px-4 rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] text-xs font-semibold text-[#FFF8F0]"
            >
              {lang === 'id' ? 'Atau Hubungkan Broker' : 'Or Connect Broker'}
            </button>
          </div>
        </div>
      )}

      {/* Metallic / Black-Titanium Active VIP Membership Card */}
      {hasVipAccess && current && (
        <VipMembershipCard
          tier={current}
          rebateRule={currentRebateRule}
          lang={lang}
          variant="hero"
          isCurrent={true}
          isVipSuperAdmin={isVipSuperAdmin}
          vipSummary={vip}
          onNavigateAction={handleFeatureClick}
        />
      )}

      {/* VIP Tier Progress Panel (Verified Lot Volume under IB) */}
      {!isDiamond && (
        <div className="rounded-2xl jfx-glass p-4 space-y-4 border border-[#F97316]/25">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#FFF8F0] flex items-center gap-1.5">
                <ArrowUpRight className="w-4 h-4 text-[#F97316]" />
                <span>
                  {hasVipAccess
                    ? lang === 'id'
                      ? 'Naik Tier VIP via Volume Lot'
                      : 'Climb VIP Tier via Lot Volume'
                    : lang === 'id'
                    ? 'Aktivasi Membership VIP'
                    : 'Activate VIP Membership'}
                </span>
              </h3>
              <p className="text-[11px] text-[#B8A99A]">
                {lang === 'id'
                  ? 'Naik tier otomatis lewat volume lot trading terverifikasi di bawah IB Juragan FX.'
                  : 'Progress automatically via verified trading lot volume under Juragan FX IB.'}
              </p>
            </div>

          </div>

          {upgradeFeedback && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs border ${
                upgradeFeedback.type === 'ok'
                  ? 'bg-[#10B981]/10 border-[#10B981]/40 text-[#6EE7B7]'
                  : 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#FCA5A5]'
              }`}
            >
              {upgradeFeedback.text}
            </div>
          )}

          {upgradeMethod === 'lot' && (() => {
            const kejar = upgradeData?.kejarLot || vip.kejarLot;
            const verifiedLotsDisplay = kejar ? kejar.verifiedLotsStr : vip.verifiedLots;
            const requiredLotsDisplay = kejar ? kejar.requiredLots.toFixed(0) : vip.nextTier?.minVolumeLots || '0';
            const remainingLotsDisplay = kejar ? kejar.remainingLots.toFixed(2) : vip.lotsRemainingToNext;
            const targetName = kejar?.targetTierName || vip.nextTier?.name || current?.name || 'Diamond';
            const progressPct = kejar ? kejar.progressPct : vip.lotsProgressPct;
            return (
            <div className="space-y-3 text-xs">
              <div className="rounded-xl bg-[#0A0908]/80 border border-[#241C15] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-[#F97316] font-bold">
                      {lang === 'id' ? 'PROGRAM KEJAR LOT TRADING' : 'LOT VOLUME QUALIFICATION'}
                    </div>
                    <div className="font-bold text-sm text-[#FFF8F0] mt-0.5">
                      {lang === 'id' ? `Target Berikutnya: ${targetName}` : `Target Tier: ${targetName}`}
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-[#F97316]/15 border border-[#F97316]/40 font-mono-num font-bold text-[#FFB25E]">
                    {progressPct}%
                  </span>
                </div>

                <div className="h-2 rounded-full bg-[#100D0A] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#EA580C] via-[#E5C158] to-[#FFF0B3] transition-all duration-500"
                    style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="rounded-lg bg-[#14110E] border border-[#241C15] p-2">
                    <div className="text-[10px] text-[#B8A99A]">
                      {lang === 'id' ? 'Lot Terverifikasi' : 'Verified Lots'}
                    </div>
                    <div className="font-mono-num font-bold text-[#FFB25E] mt-0.5">{verifiedLotsDisplay} Lots</div>
                  </div>
                  <div className="rounded-lg bg-[#14110E] border border-[#241C15] p-2">
                    <div className="text-[10px] text-[#B8A99A]">
                      {lang === 'id' ? 'Syarat Lot Target' : 'Required Lots'}
                    </div>
                    <div className="font-mono-num font-bold text-[#FFF8F0] mt-0.5">{requiredLotsDisplay} Lots</div>
                  </div>
                  <div className="rounded-lg bg-[#14110E] border border-[#241C15] p-2">
                    <div className="text-[10px] text-[#B8A99A]">
                      {lang === 'id' ? 'Kekurangan Lot' : 'Remaining Lots'}
                    </div>
                    <div className="font-mono-num font-bold text-amber-300 mt-0.5">{remainingLotsDisplay} Lots</div>
                  </div>
                  <div className="rounded-lg bg-[#14110E] border border-[#241C15] p-2">
                    <div className="text-[10px] text-[#B8A99A]">
                      {lang === 'id' ? 'Periode Evaluasi' : 'Eligibility Period'}
                    </div>
                    <div className="font-semibold text-[#6EE7B7] mt-0.5 leading-tight">
                      {lang === 'id'
                        ? kejar?.eligibilityLabelId || 'Real-time akun IB terverifikasi'
                        : kejar?.eligibilityLabelEn || 'Real-time verified IB account'}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg bg-[#10B981]/10 border border-[#10B981]/30 p-2.5 text-[11px] text-[#EDE4D8] space-y-1">
                  <div className="font-semibold text-[#6EE7B7]">
                    {lang === 'id'
                      ? 'Gratis Tanpa Pembelian Jika Memenuhi Syarat Lot'
                      : 'Free Activation Without Purchase When Lots Qualify'}
                  </div>
                  <p>
                    {lang === 'id'
                      ? 'Akun trading di bawah IB Juragan FX yang memenuhi syarat volume lot akan otomatis membuka atau memperpanjang tier VIP secara gratis.'
                      : 'Trading accounts under Juragan FX IB that satisfy lot thresholds unlock or extend VIP free.'}
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
                  {tiers.map((t) => {
                    const lotsReq = Number(t.minVolumeLots || 0);
                    const isCurrent = t.id === current?.id;
                    const passed = (current?.rank || 0) >= t.rank;
                    return (
                      <div
                        key={t.id}
                        className={`rounded-lg p-2 border font-mono-num ${
                          isCurrent
                            ? 'bg-[#F97316]/15 border-[#F97316]/60 text-[#FFB25E]'
                            : passed
                            ? 'bg-[#10B981]/10 border-[#10B981]/30 text-[#6EE7B7]'
                            : 'bg-[#14110E] border-[#241C15] text-[#B8A99A]'
                        }`}
                      >
                        <div className="font-sans font-bold text-[11px] truncate">{t.name}</div>
                        <div className="text-[11px] mt-0.5">{lotsReq} Lots</div>
                        <div className="text-[10px] opacity-80">
                          {getVipTierRebateRule(rebateConfig, t.tier).baseRebatePct}% Rebate
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  onNavigate('accounts');
                }}
                className="w-full h-10 rounded-xl bg-[#1A1510] border border-[#F97316]/40 text-[#FFB25E] font-bold hover:bg-[#241C15] transition-colors"
              >
                {lang === 'id' ? 'Kelola Akun Trading & Pantau Volume Lot' : 'Manage Trading Accounts & Track Lots'}
              </button>
            </div>
            );
          })()}
        </div>
      )}

      {/* Unlocked vs Locked VIP Ecosystem Capabilities */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#FFF8F0]">
            {lang === 'id' ? 'Akses Fitur & Ekosistem VIP' : 'VIP Ecosystem Access'}
          </h3>
          <button
            onClick={() => handleFeatureClick('badges', 'rewards_loyalty')}
            className="text-xs font-semibold text-[#F97316] flex items-center gap-1"
          >
            <Award className="w-3.5 h-3.5" />
            <span>{lang === 'id' ? 'Lencana' : 'Badges'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {featureChecklist.map((feat, idx) => {
            const gate = featureAccess?.gates?.[feat.gateKey];
            const unlocked = gate ? gate.allowed : hasVipAccess && Boolean(features[feat.legacyKey]);
            return (
              <button
                key={`${feat.gateKey}-${idx}`}
                onClick={() => handleFeatureClick(feat.view, feat.gateKey)}
                className={`p-3 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors ${
                  unlocked
                    ? 'bg-[#0A0908]/75 border-[#10B981]/35 hover:border-[#F97316]/60'
                    : 'bg-[#0A0908]/45 border-[#241C15]/80 opacity-85 hover:opacity-100 hover:border-[#F97316]/40'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      unlocked ? 'bg-[#10B981]/15 text-[#10B981]' : 'bg-[#241C15] text-[#B8A99A]'
                    }`}
                  >
                    {feat.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#FFF8F0] truncate">
                      {lang === 'id' ? feat.labelId : feat.labelEn}
                    </div>
                    <div className="text-[10px] text-[#B8A99A] mt-0.5 flex items-center gap-1.5 flex-wrap">
                      {unlocked ? (
                        <span>{lang === 'id' ? 'Aktif di tier Anda' : 'Active on your tier'}</span>
                      ) : gate ? (
                        <FeatureLockBadge gate={gate} lang={lang} />
                      ) : (
                        <span>{lang === 'id' ? 'Terkunci · Klik untuk detail' : 'Locked · Tap for details'}</span>
                      )}
                    </div>
                  </div>
                </div>
                {unlocked ? (
                  <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
                ) : (
                  <Lock className="w-4 h-4 text-[#B8A99A] shrink-0" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Full 5-Tier Comparison Matrix */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-[#FFF8F0]">
            {lang === 'id' ? 'Matriks 5 Tier VIP Juragan FX (Bronze – Diamond)' : '5-Tier VIP Comparison Matrix'}
          </h3>
          <p className="text-[11px] text-[#B8A99A]">
            {lang === 'id'
              ? 'Persyaratan volume lot broker terverifikasi, kuota AI harian, dan persentase rebate dikelola dinamis dari Admin Dashboard.'
              : 'Verified broker lot thresholds, daily AI quotas, and rebate caps configured dynamically from Admin Dashboard.'}
          </p>
        </div>

        <div className="overflow-x-auto -mx-2 px-2">
          <table className="w-full min-w-[740px] text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#3A2E22]/70 text-[#B8A99A]">
                <th className="py-2.5 pr-3 font-medium">
                  {lang === 'id' ? 'Kriteria & Benefit' : 'Criteria & Benefits'}
                </th>
                {tiers.map((tier) => {
                  const isCurrent = tier.id === current?.id;
                  return (
                    <th key={tier.id} className="py-2.5 px-2 text-center">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border ${getVipBadgeStyle(
                          tier.tier
                        )} ${isCurrent ? 'ring-1 ring-[#F97316]' : ''}`}
                      >
                        {tier.name}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#241C15]/80 tabular-nums">
              <tr>
                <td className="py-2.5 pr-3 text-[#B8A99A]">
                  {lang === 'id' ? 'Min. Volume Terverifikasi' : 'Min. Verified Lots'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center font-mono-num text-[#FFF8F0]">
                    {Number(tier.minVolumeLots).toFixed(0)} Lots
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#B8A99A]">
                  {lang === 'id' ? 'Rebate Dasar / Maks Booster' : 'Base Rebate / Max Cap'}
                </td>
                {tiers.map((tier) => {
                  const rule = getVipTierRebateRule(rebateConfig, tier.tier);
                  return (
                    <td key={tier.id} className="py-2.5 px-2 text-center font-mono-num font-bold text-[#F97316]">
                      {rule.baseRebatePct}% <span className="text-[#B8A99A] font-normal">/ {rule.maxWithBoosterPct}%</span>
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#B8A99A]">
                  {lang === 'id' ? 'Kuota AI Harian' : 'Daily AI Quota'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center font-mono-num text-orange-300 font-semibold">
                    {tier.aiDailyQuota ?? 5} / hr
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#B8A99A]">Signals & Scanner</td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center">
                    {tier.featuresJson?.vipSignals || tier.featuresJson?.premiumSignals || tier.vipSignalsAccess ? (
                      <CheckCircle2 className="w-4 h-4 text-[#10B981] mx-auto" />
                    ) : (
                      <span className="text-[#57493A]">—</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#B8A99A]">AI + Journal + Risk</td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center">
                    {tier.featuresJson?.aiAnalysis && tier.featuresJson?.smartJournal ? (
                      <CheckCircle2 className="w-4 h-4 text-orange-400 mx-auto" />
                    ) : (
                      <span className="text-[#57493A]">—</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#B8A99A]">
                  {lang === 'id' ? 'Indikator Quant & Concierge' : 'Quant & Concierge'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center">
                    {tier.tier === 'diamond' || tier.featuresJson?.exclusiveIndicators ? (
                      <Gem className="w-4 h-4 text-orange-300 mx-auto" />
                    ) : (
                      <span className="text-[#57493A]">—</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#B8A99A]">
                  {lang === 'id' ? 'Prioritas Penarikan' : 'Withdrawal Priority'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center text-[11px] font-semibold text-[#FFF8F0]">
                    {formatWithdrawalPriority(tier.withdrawalPriority, lang)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Individual Metallic Tier Cards (Bronze, Silver, Gold, Platinum, Diamond) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#FFF8F0]">
              {lang === 'id' ? 'Koleksi Kartu Level VIP' : 'VIP Membership Tier Collection'}
            </h3>
            <p className="text-[11px] text-[#B8A99A]">
              {lang === 'id'
                ? 'Syarat volume lot terverifikasi dan konfigurasi resmi dari Admin Dashboard.'
                : 'Verified lot requirements and settings configured dynamically from the Admin Dashboard.'}
            </p>
          </div>

        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-stretch">
          {tiers.map((tier) => {
            const isCurrent = tier.id === current?.id;
            return (
              <VipMembershipCard
                key={tier.id}
                tier={tier}
                rebateRule={getVipTierRebateRule(rebateConfig, tier.tier)}
                lang={lang}
                variant="tier"
                isCurrent={isCurrent}
              />
            );
          })}
        </div>
      </div>

      {/* Membership History Audit */}
      {vip.history && vip.history.length > 0 && (
        <div className="rounded-2xl jfx-glass p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-[#FFF8F0]">
            <History className="w-4 h-4 text-[#F97316]" />
            <span>{lang === 'id' ? 'Riwayat Perubahan Membership' : 'Membership History'}</span>
          </div>
          <div className="divide-y divide-[#241C15]/80 text-xs">
            {vip.history.map((h) => (
              <div key={h.id} className="py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[#FFF8F0]">
                    {(h.previousTier || 'none').toUpperCase()} → {h.newTier.toUpperCase()}
                  </div>
                  <div className="text-[11px] text-[#B8A99A]">{h.reason || h.changeType}</div>
                </div>
                <span className="text-[11px] text-[#B8A99A] shrink-0">
                  {new Date(h.createdAt).toLocaleDateString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function DiamondIndicatorsView(props: {
  lang: Lang;
  gate?: FeatureGateStatusDto;
  onNavigate: (view: MiniAppView) => void;
  onOpenUpgradeModal: (gate: FeatureGateStatusDto) => void;
}) {
  return <ExclusiveIndicatorsView {...props} />;
}

export function DiamondConciergeView({
  lang,
  gate,
  onNavigate,
  onOpenUpgradeModal,
}: {
  lang: Lang;
  gate?: FeatureGateStatusDto;
  onNavigate: (view: MiniAppView) => void;
  onOpenUpgradeModal: (gate: FeatureGateStatusDto) => void;
}) {
  const [data, setData] = useState<{
    tier: string;
    aiDailyQuota: number;
    verifiedLots: number;
    conciergeHandle: string;
    withdrawalSla: string;
    dedicatedPerks: string[];
  } | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<NonNullable<typeof data>>('/api/concierge')
      .then(setData)
      .catch((err: ApiError) => setErrorCode(err.code || 'MEMBERSHIP_TIER_REQUIRED'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="h-56 rounded-2xl jfx-skeleton" />;
  if (errorCode || !data) {
    return (
      <LockedFeatureView
        gate={gate}
        lang={lang}
        onNavigate={onNavigate}
        onOpenUpgradeModal={onOpenUpgradeModal}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="jfx-vip-diamond rounded-2xl p-5 space-y-3">
        <div className="flex items-center gap-2 text-orange-300 text-xs font-bold uppercase tracking-wider">
          <Sparkles className="w-4 h-4" />
          <span>DIAMOND PRIORITY CONCIERGE</span>
        </div>
        <h2 className="font-display font-bold text-lg text-[#FFF8F0]">
          {lang === 'id' ? 'Layanan Privat & Antrean Penarikan Diamond' : 'Diamond Concierge & Priority Lane'}
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="rounded-xl bg-[#0A0908]/75 border border-[#241C15] p-3">
            <div className="text-[#B8A99A]">Withdrawal SLA</div>
            <div className="font-bold text-[#FFB25E] mt-0.5">{data.withdrawalSla}</div>
          </div>
          <div className="rounded-xl bg-[#0A0908]/75 border border-[#241C15] p-3">
            <div className="text-[#B8A99A]">AI Quota Harian</div>
            <div className="font-bold font-mono-num text-orange-300 mt-0.5">{data.aiDailyQuota} Request/hari</div>
          </div>
          <div className="rounded-xl bg-[#0A0908]/75 border border-[#241C15] p-3">
            <div className="text-[#B8A99A]">Direct Concierge</div>
            <div className="font-bold text-[#10B981] mt-0.5">{data.conciergeHandle}</div>
          </div>
        </div>
        <ul className="space-y-1.5 text-xs text-[#FFF8F0]/90 pt-1">
          {data.dedicatedPerks.map((p, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-orange-300 shrink-0 mt-0.5" />
              <span>{p}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
