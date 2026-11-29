import React, { useEffect, useState } from 'react';
import {
  Activity,
  Award,
  BookOpen,
  Bot,
  CheckCircle2,
  Crown,
  Gem,
  Gift,
  History,
  Lock,
  MessageSquare,
  Radar,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import type { FeatureGateKey } from '../../lib/featureGates.ts';
import { Lang } from '../../lib/i18n.ts';
import { RebateSystemConfig, getVipTierRebateRule } from '../../lib/rebateCatalog.ts';
import { hapticTap } from '../../lib/telegram.ts';
import { FeatureLockBadge, LockedFeatureView } from './MembershipGateUi.tsx';
import {
  FeatureAccessSnapshot,
  FeatureGateStatusDto,
  MiniAppView,
  VipSummaryPayload,
  VipTierRecord,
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
      return 'bg-sky-400/20 text-sky-200 border-sky-400/60';
    case 'platinum':
      return 'bg-[#F3D97E]/20 text-[#F3D97E] border-[#F3D97E]/50';
    case 'gold':
      return 'bg-[#D4AF37]/20 text-[#F3D97E] border-[#D4AF37]/50';
    case 'silver':
      return 'bg-slate-300/15 text-slate-200 border-slate-300/40';
    case 'bronze':
      return 'bg-amber-700/20 text-amber-300 border-amber-600/40';
    default:
      return 'bg-slate-800 text-slate-300 border-slate-600';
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
}: {
  lang: Lang;
  initialVip?: VipSummaryPayload;
  featureAccess?: FeatureAccessSnapshot;
  rebateConfig?: RebateSystemConfig;
  onNavigate: (view: MiniAppView) => void;
  onOpenUpgradeModal?: (gate: FeatureGateStatusDto) => void;
}) {
  const [vip, setVip] = useState<VipSummaryPayload | null>(initialVip || null);
  const [loading, setLoading] = useState(!initialVip);

  useEffect(() => {
    apiRequest<VipSummaryPayload>('/api/vip')
      .then((res) => setVip(res))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading || !vip) {
    return (
      <div className="space-y-4">
        <div className="h-48 rounded-2xl jfx-skeleton" />
        <div className="h-64 rounded-2xl jfx-skeleton" />
      </div>
    );
  }

  const ibVerified =
    featureAccess?.ibVerified ?? (vip.ibVerified !== false && Boolean(vip.currentTier));
  const isVipSuperAdmin = Boolean(featureAccess?.isVipSuperAdmin || vip.isVipSuperAdmin);
  const hasVipAccess = ibVerified || isVipSuperAdmin || Boolean(vip.vipAccess);
  const current = hasVipAccess ? vip.effectiveTier || vip.currentTier : null;
  const tiers: VipTierRecord[] = vip.allTiers || [];
  const features = vip.features || current?.featuresJson || {};
  const isDiamond = current?.tier === 'diamond';
  const isTopTier = current?.tier === 'platinum' || current?.tier === 'diamond';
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
      labelId: 'Sinyal Trading AI VIP',
      labelEn: 'VIP AI Trading Signals',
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
        onNavigate('onboarding');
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
      {/* Membership Activation Callout */}
      {!hasVipAccess && (
        <div className="jfx-glass-gold rounded-2xl p-5 border border-[#D4AF37]/40 space-y-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#D4AF37]/12 border border-[#D4AF37]/30 flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4 text-[#B89B5E]" />
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-widest text-[#C9A84C]">
                {lang === 'id' ? 'AKTIVASI MEMBERSHIP' : 'MEMBERSHIP ACTIVATION'}
              </div>
              <h2 className="font-display font-bold text-base text-[#F8FAFC] mt-0.5">
                Aktifkan Keanggotaan Juragan FX
              </h2>
              <p className="text-xs text-[#CBD5E1] mt-1 leading-relaxed">
                {lang === 'id'
                  ? 'Hubungkan akun trading untuk mengaktifkan keanggotaan Anda, membuka tier Bronze, dan naik hingga Diamond.'
                  : 'Link a trading account to activate your membership, start at Bronze, and progress to Diamond.'}
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              hapticTap();
              onNavigate('onboarding');
            }}
            className="w-full h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs"
          >
            {lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
          </button>
        </div>
      )}

      {/* Metallic / Crystal Active VIP Membership Card */}
      {hasVipAccess && current && (
        <div className={`rounded-2xl p-5 space-y-4 jfx-shimmer ${getVipCardClass(current.tier)}`}>
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[#94A3B8]">
                {isDiamond ? (
                  <Gem className="w-3.5 h-3.5 text-sky-300" />
                ) : (
                  <Crown className={`w-3.5 h-3.5 ${isTopTier ? 'text-[#F3D97E]' : 'text-[#D4AF37]'}`} />
                )}
                <span>{lang === 'id' ? 'VIP Membership Center' : 'VIP Membership Center'}</span>
              </div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-2xl font-extrabold tracking-tight text-[#F8FAFC]">
                  {current.name}
                </h2>
                <span className="text-xs font-bold tabular-nums text-[#F3D97E]">
                  {currentRebateRule.baseRebatePct}% Base · Maks {currentRebateRule.maxWithBoosterPct}% Booster
                </span>
              </div>
              <div className="text-[11px] text-[#94A3B8] flex flex-wrap gap-x-2 gap-y-0.5">
                <span>
                  {vip.vipOverrideManual
                    ? lang === 'id'
                      ? 'Penetapan: Admin'
                      : 'Mode: Admin Assigned'
                    : lang === 'id'
                    ? 'Evaluasi: Volume Terverifikasi'
                    : 'Mode: Verified Volume'}
                </span>
                <span>·</span>
                <span className="text-sky-300 font-semibold">
                  AI Quota: {vip.aiDailyQuota ?? current.aiDailyQuota ?? 5}/hr
                </span>
                {vip.activationDate && (
                  <>
                    <span>·</span>
                    <span>
                      {lang === 'id' ? 'Aktif:' : 'Activated:'}{' '}
                      {new Date(vip.activationDate).toLocaleDateString()}
                    </span>
                  </>
                )}
                {vip.expirationDate && (
                  <>
                    <span>·</span>
                    <span className="text-[#F3D97E]">
                      {lang === 'id' ? 'Berlaku s/d:' : 'Expires:'}{' '}
                      {new Date(vip.expirationDate).toLocaleDateString()}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="text-right shrink-0">
              <div className="text-[11px] text-[#94A3B8]">
                {lang === 'id' ? 'Metrik Broker' : 'Verified Metrics'}
              </div>
              <div className="text-sm font-bold font-mono-num text-[#F8FAFC] tabular-nums">
                {vip.verifiedAccountsCount ?? 0} {lang === 'id' ? 'Akun' : 'Accts'} · {vip.verifiedLots} Lots
              </div>
              <div className="text-[11px] font-mono-num text-[#D4AF37] tabular-nums">
                ${vip.lifetimeCashbackUsd} Cashback · {vip.accountAgeDays ?? 0}d
              </div>
            </div>
          </div>

          {vip.nextTier ? (
            <div className="rounded-xl bg-[#080D15]/60 border border-white/10 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#F8FAFC]">
                  {lang === 'id'
                    ? `Progres menuju ${vip.nextTier.name}`
                    : `Progress to ${vip.nextTier.name}`}
                </span>
                <span className="font-mono-num font-bold text-[#D4AF37] tabular-nums">
                  {vip.overallProgressPct}%
                </span>
              </div>
              <div className="h-2.5 rounded-full bg-slate-800/90 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    vip.nextTier.tier === 'diamond'
                      ? 'bg-gradient-to-r from-[#D4AF37] via-sky-300 to-sky-400'
                      : 'bg-gradient-to-r from-[#B8891F] via-[#D4AF37] to-[#F3D97E]'
                  }`}
                  style={{ width: `${vip.overallProgressPct}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8] tabular-nums">
                <span>
                  {lang === 'id'
                    ? `Kekurangan volume: ${vip.lotsRemainingToNext} Lots terverifikasi lagi`
                    : `Remaining: ${vip.lotsRemainingToNext} verified lots`}
                </span>
                <span className="text-[#10B981]">
                  {getVipTierRebateRule(rebateConfig, vip.nextTier.tier).baseRebatePct}% Base (Maks{' '}
                  {getVipTierRebateRule(rebateConfig, vip.nextTier.tier).maxWithBoosterPct}%)
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-[#080D15]/60 border border-sky-400/40 p-3 text-xs text-sky-200 flex items-center gap-2">
              <Gem className="w-4 h-4 shrink-0 text-sky-300" />
              <span>
                {lang === 'id'
                  ? 'Anda berada di tier puncak Diamond VIP dengan rebate dasar 85% (maks. 90% Booster) & seluruh fitur eksklusif terbuka!'
                  : 'You have unlocked the pinnacle Diamond VIP tier with 85% base rebate (max 90% w/ Booster) & full exclusive access!'}
              </span>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2 text-xs">
            <button
              onClick={() => handleFeatureClick('signals', 'signals_basic')}
              className="h-10 rounded-xl bg-[#080D15]/75 border border-slate-700/80 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-[#D4AF37]/60 transition-colors"
            >
              <TrendingUp className="w-3.5 h-3.5 text-[#10B981]" />
              <span className="truncate">{lang === 'id' ? 'Sinyal' : 'Signals'}</span>
            </button>
            <button
              onClick={() => handleFeatureClick('vip_chat', 'vip_chat')}
              className="h-10 rounded-xl bg-[#080D15]/75 border border-slate-700/80 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-sky-400/60 transition-colors"
            >
              <MessageSquare className="w-3.5 h-3.5 text-sky-300" />
              <span className="truncate">{lang === 'id' ? 'Chat VIP' : 'VIP Chat'}</span>
            </button>
            <button
              onClick={() => handleFeatureClick('rewards', 'rewards_loyalty')}
              className="h-10 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold flex items-center justify-center gap-1.5 hover:bg-[#E5C76B] transition-colors"
            >
              <Gift className="w-3.5 h-3.5" />
              <span className="truncate">{lang === 'id' ? 'Reward' : 'Rewards'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Unlocked vs Locked VIP Ecosystem Capabilities */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Akses Fitur & Ekosistem VIP' : 'VIP Ecosystem Access'}
          </h3>
          <button
            onClick={() => handleFeatureClick('badges', 'rewards_loyalty')}
            className="text-xs font-semibold text-[#D4AF37] flex items-center gap-1"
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
                    ? 'bg-[#080D15]/75 border-[#10B981]/35 hover:border-[#D4AF37]/60'
                    : 'bg-[#080D15]/45 border-slate-800/80 opacity-85 hover:opacity-100 hover:border-[#D4AF37]/40'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      unlocked ? 'bg-[#10B981]/15 text-[#10B981]' : 'bg-slate-800 text-[#94A3B8]'
                    }`}
                  >
                    {feat.icon}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#F8FAFC] truncate">
                      {lang === 'id' ? feat.labelId : feat.labelEn}
                    </div>
                    <div className="text-[10px] text-[#94A3B8] mt-0.5 flex items-center gap-1.5 flex-wrap">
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
                  <Lock className="w-4 h-4 text-[#94A3B8] shrink-0" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Full 5-Tier Comparison Matrix */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Matriks 5 Tier VIP Juragan FX (Bronze – Diamond)' : '5-Tier VIP Comparison Matrix'}
          </h3>
          <p className="text-[11px] text-[#94A3B8]">
            {lang === 'id'
              ? 'Persyaratan volume lot broker terverifikasi, kuota AI harian, dan persentase rebate dikelola dinamis dari Admin Dashboard.'
              : 'Verified broker lot thresholds, daily AI quotas, and rebate caps configured dynamically from Admin Dashboard.'}
          </p>
        </div>

        <div className="overflow-x-auto -mx-2 px-2">
          <table className="w-full min-w-[740px] text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-700/70 text-[#94A3B8]">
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
                        )} ${isCurrent ? 'ring-1 ring-[#D4AF37]' : ''}`}
                      >
                        {tier.name}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 tabular-nums">
              <tr>
                <td className="py-2.5 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Min. Volume Terverifikasi' : 'Min. Verified Lots'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center font-mono-num text-[#F8FAFC]">
                    {Number(tier.minVolumeLots).toFixed(0)} Lots
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Rebate Dasar / Maks Booster' : 'Base Rebate / Max Cap'}
                </td>
                {tiers.map((tier) => {
                  const rule = getVipTierRebateRule(rebateConfig, tier.tier);
                  return (
                    <td key={tier.id} className="py-2.5 px-2 text-center font-mono-num font-bold text-[#D4AF37]">
                      {rule.baseRebatePct}% <span className="text-[#94A3B8] font-normal">/ {rule.maxWithBoosterPct}%</span>
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Kuota AI Harian' : 'Daily AI Quota'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center font-mono-num text-sky-300 font-semibold">
                    {tier.aiDailyQuota ?? 5} / hr
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#94A3B8]">Signals & Scanner</td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center">
                    {tier.featuresJson?.vipSignals || tier.featuresJson?.premiumSignals || tier.vipSignalsAccess ? (
                      <CheckCircle2 className="w-4 h-4 text-[#10B981] mx-auto" />
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#94A3B8]">AI + Journal + Risk</td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center">
                    {tier.featuresJson?.aiAnalysis && tier.featuresJson?.smartJournal ? (
                      <CheckCircle2 className="w-4 h-4 text-sky-400 mx-auto" />
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Indikator Quant & Concierge' : 'Quant & Concierge'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center">
                    {tier.tier === 'diamond' || tier.featuresJson?.exclusiveIndicators ? (
                      <Gem className="w-4 h-4 text-sky-300 mx-auto" />
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Prioritas Penarikan' : 'Withdrawal Priority'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center text-[11px] font-semibold text-[#F8FAFC]">
                    {formatWithdrawalPriority(tier.withdrawalPriority, lang)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Individual Tier Benefit Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {tiers.map((tier) => {
          const isCurrent = tier.id === current?.id;
          return (
            <div
              key={tier.id}
              className={`rounded-2xl p-4 space-y-2.5 text-xs ${
                isCurrent ? getVipCardClass(tier.tier) : 'jfx-glass'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {tier.tier === 'diamond' ? (
                    <Gem className="w-4 h-4 text-sky-300" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
                  )}
                  <span className="text-sm font-bold text-[#F8FAFC]">{tier.name}</span>
                </div>
                <span className="font-mono-num font-bold text-[#D4AF37] tabular-nums">
                  {getVipTierRebateRule(rebateConfig, tier.tier).baseRebatePct}% · Maks{' '}
                  {getVipTierRebateRule(rebateConfig, tier.tier).maxWithBoosterPct}%
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-sky-300/90">
                <span>Min. {Number(tier.minVolumeLots).toFixed(0)} Lots</span>
                <span>AI Quota {tier.aiDailyQuota ?? 5}/hari</span>
              </div>
              <p className="text-[11px] text-[#94A3B8]">
                {lang === 'id' ? tier.descriptionId : tier.descriptionEn}
              </p>
              <ul className="space-y-1.5 text-[#F8FAFC]/90 pt-1">
                {(tier.benefitsJson || []).map((b, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <Activity className="w-3.5 h-3.5 text-[#D4AF37] shrink-0 mt-0.5" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>

      {/* Membership History Audit */}
      {vip.history && vip.history.length > 0 && (
        <div className="rounded-2xl jfx-glass p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-[#F8FAFC]">
            <History className="w-4 h-4 text-[#D4AF37]" />
            <span>{lang === 'id' ? 'Riwayat Perubahan Membership' : 'Membership History'}</span>
          </div>
          <div className="divide-y divide-slate-800/80 text-xs">
            {vip.history.map((h) => (
              <div key={h.id} className="py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[#F8FAFC]">
                    {(h.previousTier || 'none').toUpperCase()} → {h.newTier.toUpperCase()}
                  </div>
                  <div className="text-[11px] text-[#94A3B8]">{h.reason || h.changeType}</div>
                </div>
                <span className="text-[11px] text-[#94A3B8] shrink-0">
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

export function DiamondIndicatorsView({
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
    instrumentsCount: number;
    quantMatrix: Array<{
      symbol: string;
      timeframe: string;
      direction: string;
      confluenceScore: number;
      rsi14: number | null;
      adx: number | null;
      atr: number | null;
      emaFast: number | null;
      emaSlow: number | null;
      setupType: string | null;
      scannedAt: string;
    }>;
  } | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<NonNullable<typeof data>>('/api/exclusive-indicators')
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
      <div className="jfx-vip-diamond rounded-2xl p-5 space-y-2">
        <div className="flex items-center gap-2 text-sky-300 text-xs font-bold uppercase tracking-wider">
          <Gem className="w-4 h-4" />
          <span>DIAMOND QUANT VAULT · {data.tier.toUpperCase()}</span>
        </div>
        <h2 className="font-display font-bold text-lg text-[#F8FAFC]">
          {lang === 'id' ? 'Matriks Indikator Kuantitatif Eksklusif' : 'Exclusive Quantitative Indicator Matrix'}
        </h2>
        <p className="text-xs text-[#94A3B8]">
          {lang === 'id'
            ? `Memantau ${data.instrumentsCount} instrumen aktif dengan metrik RSI, ADX, ATR, dan struktur EMA multi-timeframe.`
            : `Monitoring ${data.instrumentsCount} active instruments across RSI, ADX, ATR, and EMA multi-timeframe depth.`}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {data.quantMatrix.length === 0 ? (
          <div className="rounded-2xl jfx-glass p-4 text-xs text-[#94A3B8]">
            {lang === 'id' ? 'Menunggu siklus Market Scanner berikutnya.' : 'Waiting for next scanner sweep.'}
          </div>
        ) : (
          data.quantMatrix.map((row, idx) => (
            <div key={`${row.symbol}-${row.timeframe}-${idx}`} className="rounded-2xl jfx-glass p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <div className="font-bold text-[#F8FAFC]">
                  {row.symbol} · <span className="text-sky-300">{row.timeframe}</span>
                </div>
                <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-bold text-[10px]">
                  Score {row.confluenceScore} · {row.direction}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 font-mono-num text-[11px] bg-[#080D15]/70 rounded-xl p-2.5">
                <div>
                  <span className="text-[#94A3B8]">RSI:</span>{' '}
                  <span className="text-[#F8FAFC]">{row.rsi14 ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[#94A3B8]">ADX:</span>{' '}
                  <span className="text-[#F8FAFC]">{row.adx ?? '—'}</span>
                </div>
                <div>
                  <span className="text-[#94A3B8]">ATR:</span>{' '}
                  <span className="text-[#F8FAFC]">{row.atr ?? '—'}</span>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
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
        <div className="flex items-center gap-2 text-sky-300 text-xs font-bold uppercase tracking-wider">
          <Sparkles className="w-4 h-4" />
          <span>DIAMOND PRIORITY CONCIERGE</span>
        </div>
        <h2 className="font-display font-bold text-lg text-[#F8FAFC]">
          {lang === 'id' ? 'Layanan Privat & Antrean Penarikan Diamond' : 'Diamond Concierge & Priority Lane'}
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="rounded-xl bg-[#080D15]/75 border border-slate-800 p-3">
            <div className="text-[#94A3B8]">Withdrawal SLA</div>
            <div className="font-bold text-[#F3D97E] mt-0.5">{data.withdrawalSla}</div>
          </div>
          <div className="rounded-xl bg-[#080D15]/75 border border-slate-800 p-3">
            <div className="text-[#94A3B8]">AI Quota Harian</div>
            <div className="font-bold font-mono-num text-sky-300 mt-0.5">{data.aiDailyQuota} Request/hari</div>
          </div>
          <div className="rounded-xl bg-[#080D15]/75 border border-slate-800 p-3">
            <div className="text-[#94A3B8]">Direct Concierge</div>
            <div className="font-bold text-[#10B981] mt-0.5">{data.conciergeHandle}</div>
          </div>
        </div>
        <ul className="space-y-1.5 text-xs text-[#F8FAFC]/90 pt-1">
          {data.dedicatedPerks.map((p, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
              <span>{p}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
