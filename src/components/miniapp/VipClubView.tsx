import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Award,
  BookOpen,
  Bot,
  CheckCircle2,
  Copy,
  Crown,
  Gem,
  Gift,
  History,
  Lock,
  MessageSquare,
  QrCode,
  Radar,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import type { FeatureGateKey } from '../../lib/featureGates.ts';
import { Lang } from '../../lib/i18n.ts';
import { RebateSystemConfig, getVipTierRebateRule } from '../../lib/rebateCatalog.ts';
import { hapticTap } from '../../lib/telegram.ts';
import { ExclusiveIndicatorsView } from './ExclusiveIndicatorsView.tsx';
import { FeatureLockBadge, LockedFeatureView } from './MembershipGateUi.tsx';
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
  const [upgradeMethod, setUpgradeMethod] = useState<'lot' | 'qris'>('lot');
  const [upgradeData, setUpgradeData] = useState<VipUpgradeOptionsPayload | null>(null);
  const [selectedTierSlug, setSelectedTierSlug] = useState<string>('');
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [submittingProof, setSubmittingProof] = useState(false);
  const [cancellingOrder, setCancellingOrder] = useState(false);
  const [payerName, setPayerName] = useState('');
  const [paymentReference, setPaymentReference] = useState('');
  const [proofNote, setProofNote] = useState('');
  const [upgradeFeedback, setUpgradeFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const loadVipAndUpgrade = async () => {
    const [vipRes, upgRes] = await Promise.all([
      apiRequest<VipSummaryPayload>('/api/vip').catch(() => null),
      apiRequest<VipUpgradeOptionsPayload>('/api/vip/upgrade-options').catch(() => null),
    ]);
    if (vipRes) setVip(vipRes);
    if (upgRes) {
      setUpgradeData(upgRes);
      setSelectedTierSlug((prev) => {
        if (prev && upgRes.tiers.some((t) => t.tier === prev && t.eligibleForQris)) {
          return prev;
        }
        return upgRes.nextQrisTier?.tier || upgRes.tiers.find((t) => t.eligibleForQris)?.tier || '';
      });
    }
  };

  useEffect(() => {
    if (initialVip) {
      setVip(initialVip);
    }
  }, [initialVip]);

  useEffect(() => {
    loadVipAndUpgrade().finally(() => setLoading(false));
  }, [featureAccess?.isVipSuperAdmin, featureAccess?.ibVerified]);

  useEffect(() => {
    const status = upgradeData?.activeOrder?.status;
    if (status !== 'pending_payment' && status !== 'awaiting_verification') return;
    const prevTier = vip?.effectiveTier?.tier || vip?.currentTier?.tier;
    const timer = setInterval(async () => {
      const prevOrdId = upgradeData?.activeOrder?.id;
      await loadVipAndUpgrade();
      const latestVip = await apiRequest<VipSummaryPayload>('/api/vip').catch(() => null);
      if (latestVip) {
        setVip(latestVip);
        const nowTier = latestVip.effectiveTier?.tier || latestVip.currentTier?.tier;
        if (prevTier && nowTier && nowTier !== prevTier && prevOrdId) {
          onUpgraded?.();
        }
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [upgradeData?.activeOrder?.id, upgradeData?.activeOrder?.status]);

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

      {/* Dual-Method VIP Upgrade Panel (Volume Lot vs Admin-Managed QRIS) */}
      {hasVipAccess && !isDiamond && (
        <div className="rounded-2xl jfx-glass p-4 space-y-4 border border-[#D4AF37]/25">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[#F8FAFC] flex items-center gap-1.5">
                <ArrowUpRight className="w-4 h-4 text-[#D4AF37]" />
                <span>{lang === 'id' ? 'Upgrade Level VIP (2 Metode)' : 'Upgrade VIP Tier (2 Methods)'}</span>
              </h3>
              <p className="text-[11px] text-[#94A3B8]">
                {lang === 'id'
                  ? 'Naik tier otomatis lewat volume lot trading terverifikasi atau upgrade instan via QRIS resmi.'
                  : 'Progress automatically via verified trading lot volume or upgrade directly via verified QRIS payment.'}
              </p>
            </div>
            <div className="inline-flex rounded-xl bg-[#080D15] border border-slate-800 p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setUpgradeMethod('lot');
                }}
                className={`px-3 py-1.5 rounded-lg font-bold transition-colors ${
                  upgradeMethod === 'lot' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {lang === 'id' ? 'Via Volume Lot' : 'Via Lot Volume'}
              </button>
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  setUpgradeMethod('qris');
                }}
                className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 transition-colors ${
                  upgradeMethod === 'qris' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                <QrCode className="w-3.5 h-3.5" />
                <span>Via QRIS</span>
              </button>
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

          {upgradeMethod === 'lot' && (
            <div className="space-y-3 text-xs">
              <div className="rounded-xl bg-[#080D15]/80 border border-slate-800 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[#94A3B8]">
                    {lang === 'id' ? 'Volume Lot Terverifikasi Saat Ini' : 'Current Verified Lot Volume'}
                  </span>
                  <span className="font-mono-num font-bold text-[#F3D97E]">{vip.verifiedLots} Lots</span>
                </div>
                {vip.nextTier && (
                  <p className="text-[11px] text-[#CBD5E1]">
                    {lang === 'id'
                      ? `Tier Anda naik otomatis ke ${vip.nextTier.name} saat volume trading terverifikasi mencapai ${vip.nextTier.minVolumeLots} lots (kurang ${vip.lotsRemainingToNext} lots lagi).`
                      : `Your tier upgrades automatically to ${vip.nextTier.name} once verified trading volume reaches ${vip.nextTier.minVolumeLots} lots (${vip.lotsRemainingToNext} lots remaining).`}
                  </p>
                )}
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
                            ? 'bg-[#D4AF37]/15 border-[#D4AF37]/60 text-[#F3D97E]'
                            : passed
                            ? 'bg-[#10B981]/10 border-[#10B981]/30 text-[#6EE7B7]'
                            : 'bg-[#111827] border-slate-800 text-[#94A3B8]'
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
                className="w-full h-10 rounded-xl bg-[#131C2B] border border-[#D4AF37]/40 text-[#F3D97E] font-bold hover:bg-[#192437] transition-colors"
              >
                {lang === 'id' ? 'Kelola Akun Trading & Pantau Volume Lot' : 'Manage Trading Accounts & Track Lots'}
              </button>
            </div>
          )}

          {upgradeMethod === 'qris' && (
            <div className="space-y-3 text-xs">
              {upgradeData?.activeOrder ? (
                <div className="rounded-xl bg-[#080D15]/90 border border-[#D4AF37]/45 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
                        {lang === 'id' ? 'Tagihan Upgrade VIP QRIS' : 'VIP QRIS Upgrade Invoice'} ·{' '}
                        <span className="font-mono-num text-[#F3D97E]">{upgradeData.activeOrder.orderCode}</span>
                      </div>
                      <div className="text-sm font-bold text-[#F8FAFC] mt-0.5">
                        Upgrade → {upgradeData.activeOrder.targetTierName} (
                        {upgradeData.activeOrder.durationDays > 0
                          ? `${upgradeData.activeOrder.durationDays} hari`
                          : 'Permanen'}
                        )
                      </div>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase ${
                        upgradeData.activeOrder.status === 'awaiting_verification'
                          ? 'bg-sky-500/15 border border-sky-400/40 text-sky-300'
                          : 'bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[#F3D97E]'
                      }`}
                    >
                      {upgradeData.activeOrder.status === 'awaiting_verification'
                        ? lang === 'id'
                          ? 'Menunggu Verifikasi Admin'
                          : 'Awaiting Verification'
                        : lang === 'id'
                        ? 'Menunggu Pembayaran'
                        : 'Pending Payment'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-[190px_1fr] gap-4 items-center">
                    <div className="flex flex-col items-center justify-center rounded-xl bg-white p-3">
                      {upgradeData.activeOrder.qrDataUrl || upgradeData.activeOrder.qrisImageUrl ? (
                        <img
                          src={upgradeData.activeOrder.qrDataUrl || upgradeData.activeOrder.qrisImageUrl || ''}
                          alt="QRIS Pembayaran VIP"
                          className="w-40 h-40 object-contain"
                        />
                      ) : (
                        <div className="w-40 h-40 flex items-center justify-center text-slate-700 text-center text-[11px] font-semibold">
                          QRIS belum tersedia
                        </div>
                      )}
                      <div className="mt-1.5 text-[10px] font-bold text-slate-800 text-center">
                        {upgradeData.merchant.merchantName}
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <div className="rounded-lg bg-[#111827] border border-slate-800 p-2.5 flex items-center justify-between">
                        <span className="text-[#94A3B8]">{lang === 'id' ? 'Total Nominal QRIS' : 'Exact Amount'}</span>
                        <span className="text-base font-extrabold font-mono-num text-[#10B981]">
                          Rp {Number(upgradeData.activeOrder.amountIdr).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#CBD5E1] leading-relaxed">
                        {lang === 'id'
                          ? upgradeData.merchant.instructionsId
                          : upgradeData.merchant.instructionsEn}
                      </p>
                      <div className="text-[10px] text-[#94A3B8] font-mono-num">
                        {lang === 'id' ? 'Batas bayar:' : 'Expires:'}{' '}
                        {new Date(upgradeData.activeOrder.expiresAt).toLocaleString()}
                      </div>
                      {upgradeData.activeOrder.qrisPayload && (
                        <button
                          type="button"
                          onClick={async () => {
                            await navigator.clipboard.writeText(upgradeData.activeOrder?.qrisPayload || '').catch(() => {});
                            setCopiedPayload(true);
                            setTimeout(() => setCopiedPayload(false), 2000);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#131C2B] border border-slate-700 text-[11px] font-semibold text-[#F8FAFC]"
                        >
                          <Copy className="w-3.5 h-3.5 text-[#D4AF37]" />
                          <span>{copiedPayload ? 'Payload Disalin' : 'Salin String QRIS'}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {upgradeData.activeOrder.status === 'pending_payment' ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!upgradeData.activeOrder) return;
                        setSubmittingProof(true);
                        setUpgradeFeedback(null);
                        try {
                          await apiRequest(`/api/vip/qris-orders/${upgradeData.activeOrder.id}/confirm`, {
                            method: 'POST',
                            body: JSON.stringify({
                              payerName,
                              paymentReference,
                              proofNote: proofNote || undefined,
                            }),
                          });
                          setUpgradeFeedback({
                            type: 'ok',
                            text:
                              lang === 'id'
                                ? 'Bukti pembayaran QRIS terkirim. Tier VIP akan aktif otomatis begitu diverifikasi Admin.'
                                : 'Payment proof submitted. VIP tier activates automatically after verification.',
                          });
                          setPayerName('');
                          setPaymentReference('');
                          setProofNote('');
                          await loadVipAndUpgrade();
                        } catch (err) {
                          setUpgradeFeedback({
                            type: 'err',
                            text: err instanceof ApiError ? err.message : 'Gagal mengirim konfirmasi pembayaran',
                          });
                        } finally {
                          setSubmittingProof(false);
                        }
                      }}
                      className="space-y-2 pt-2 border-t border-slate-800"
                    >
                      <div className="font-semibold text-[#F8FAFC]">
                        {lang === 'id'
                          ? 'Konfirmasi Setelah Transfer QRIS'
                          : 'Confirm QRIS Transfer'}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          required
                          placeholder={lang === 'id' ? 'Nama pengirim di rekening/e-wallet' : 'Sender account name'}
                          value={payerName}
                          onChange={(e) => setPayerName(e.target.value)}
                          className="rounded-lg bg-[#111827] border border-slate-700 px-3 py-2 text-xs text-[#F8FAFC]"
                        />
                        <input
                          required
                          placeholder={lang === 'id' ? 'Nomor Referensi / RRN QRIS' : 'QRIS Reference / RRN'}
                          value={paymentReference}
                          onChange={(e) => setPaymentReference(e.target.value)}
                          className="rounded-lg bg-[#111827] border border-slate-700 px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                        />
                      </div>
                      <input
                        placeholder={lang === 'id' ? 'Catatan tambahan / waktu bayar (opsional)' : 'Optional note / timestamp'}
                        value={proofNote}
                        onChange={(e) => setProofNote(e.target.value)}
                        className="w-full rounded-lg bg-[#111827] border border-slate-700 px-3 py-2 text-xs text-[#F8FAFC]"
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="submit"
                          disabled={submittingProof}
                          className="flex-1 min-h-[40px] rounded-xl bg-[#D4AF37] text-[#080D15] font-bold disabled:opacity-50"
                        >
                          {submittingProof
                            ? 'Mengirim...'
                            : lang === 'id'
                            ? 'Saya Sudah Bayar (Kirim Verifikasi)'
                            : 'Submit Payment Proof'}
                        </button>
                        <button
                          type="button"
                          disabled={cancellingOrder}
                          onClick={async () => {
                            if (!upgradeData.activeOrder) return;
                            setCancellingOrder(true);
                            try {
                              await apiRequest(`/api/vip/qris-orders/${upgradeData.activeOrder.id}/cancel`, {
                                method: 'POST',
                              });
                              await loadVipAndUpgrade();
                            } catch (err) {
                              setUpgradeFeedback({
                                type: 'err',
                                text: err instanceof Error ? err.message : 'Gagal membatalkan tagihan',
                              });
                            } finally {
                              setCancellingOrder(false);
                            }
                          }}
                          className="px-3 min-h-[40px] rounded-xl bg-[#111827] border border-slate-700 text-[#94A3B8] hover:text-[#FCA5A5] inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{lang === 'id' ? 'Batalkan' : 'Cancel'}</span>
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="rounded-lg bg-sky-500/10 border border-sky-400/30 p-3 space-y-2">
                      <div className="text-sky-200 font-semibold">
                        {lang === 'id'
                          ? `Bukti bayar (${upgradeData.activeOrder.paymentReference}) sedang diverifikasi oleh Admin.`
                          : `Payment reference (${upgradeData.activeOrder.paymentReference}) is awaiting Admin verification.`}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await loadVipAndUpgrade();
                          onUpgraded?.();
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#111827] border border-sky-400/40 text-sky-300 font-semibold"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>{lang === 'id' ? 'Cek Status Pembayaran' : 'Refresh Payment Status'}</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : !upgradeData?.qrisConfigured || !upgradeData.tiers.some((t) => t.eligibleForQris) ? (
                <div className="rounded-xl bg-[#080D15]/80 border border-slate-800 p-4 text-center space-y-1.5">
                  <QrCode className="w-6 h-6 text-[#D4AF37] mx-auto" />
                  <div className="font-bold text-[#F8FAFC]">
                    {lang === 'id'
                      ? 'Upgrade VIP via QRIS Belum Tersedia / Belum Diatur Admin'
                      : 'QRIS Upgrade Unavailable'}
                  </div>
                  <p className="text-[11px] text-[#94A3B8]">
                    {lang === 'id'
                      ? 'Harga tier QRIS dan QR merchant dikelola langsung melalui Admin Dashboard. Saat ini Anda tetap bisa naik VIP otomatis melalui Volume Lot.'
                      : 'QRIS tier pricing is managed dynamically by Admin Dashboard. Automatic lot-based progression remains active.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {upgradeData.nextQrisTier && (
                    <button
                      type="button"
                      disabled={creatingOrder}
                      onClick={async () => {
                        if (!upgradeData.nextQrisTier) return;
                        setCreatingOrder(true);
                        setUpgradeFeedback(null);
                        try {
                          await apiRequest('/api/vip/qris-orders', {
                            method: 'POST',
                            body: JSON.stringify({ targetTier: upgradeData.nextQrisTier.tier }),
                          });
                          await loadVipAndUpgrade();
                        } catch (err) {
                          setUpgradeFeedback({
                            type: 'err',
                            text: err instanceof ApiError ? err.message : 'Gagal membuat tagihan QRIS',
                          });
                        } finally {
                          setCreatingOrder(false);
                        }
                      }}
                      className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold flex items-center justify-between gap-2 disabled:opacity-50"
                    >
                      <span>
                        {lang === 'id'
                          ? `Upgrade ke Tier Berikutnya (${upgradeData.nextQrisTier.name})`
                          : `Upgrade to Next Tier (${upgradeData.nextQrisTier.name})`}
                      </span>
                      <span className="font-mono-num">
                        Rp {Number(upgradeData.nextQrisTier.qrisPriceIdr).toLocaleString('id-ID')}
                      </span>
                    </button>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {upgradeData.tiers
                      .filter((t) => t.eligibleForQris)
                      .map((t) => {
                        const selected = selectedTierSlug === t.tier;
                        const tRule = getVipTierRebateRule(rebateConfig, t.tier);
                        return (
                          <div
                            key={t.id}
                            onClick={() => setSelectedTierSlug(t.tier)}
                            className={`rounded-xl p-3 border cursor-pointer transition-colors space-y-2 ${
                              selected
                                ? 'bg-[#080D15] border-[#D4AF37]'
                                : 'bg-[#080D15]/70 border-slate-800 hover:border-slate-700'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-[#F8FAFC]">{t.name}</span>
                              <span className="font-mono-num font-extrabold text-[#10B981]">
                                Rp {Number(t.qrisPriceIdr).toLocaleString('id-ID')}
                              </span>
                            </div>
                            <div className="text-[11px] text-[#94A3B8]">
                              Rebate {tRule.baseRebatePct}% Base · Maks {tRule.maxWithBoosterPct}% Booster · AI {t.aiDailyQuota}/hr ·{' '}
                              {t.durationDays > 0 ? `${t.durationDays} hari` : 'Permanen'}
                            </div>
                            <button
                              type="button"
                              disabled={creatingOrder}
                              onClick={async (e) => {
                                e.stopPropagation();
                                setCreatingOrder(true);
                                setUpgradeFeedback(null);
                                try {
                                  await apiRequest('/api/vip/qris-orders', {
                                    method: 'POST',
                                    body: JSON.stringify({ targetTier: t.tier }),
                                  });
                                  await loadVipAndUpgrade();
                                } catch (err) {
                                  setUpgradeFeedback({
                                    type: 'err',
                                    text: err instanceof ApiError ? err.message : 'Gagal membuat tagihan QRIS',
                                  });
                                } finally {
                                  setCreatingOrder(false);
                                }
                              }}
                              className="w-full h-9 rounded-lg bg-[#131C2B] border border-[#D4AF37]/45 text-[#F3D97E] font-bold hover:bg-[#D4AF37] hover:text-[#080D15] transition-colors disabled:opacity-50"
                            >
                              {creatingOrder ? 'Memproses...' : `Bayar QRIS ${t.name}`}
                            </button>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {upgradeData && upgradeData.orders.length > 0 && (
                <div className="rounded-xl bg-[#080D15]/60 border border-slate-800/80 p-3 space-y-1.5">
                  <div className="text-[11px] font-bold text-[#CBD5E1]">
                    {lang === 'id' ? 'Riwayat Transaksi Upgrade QRIS' : 'QRIS Upgrade History'}
                  </div>
                  {upgradeData.orders.slice(0, 4).map((o) => (
                    <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 text-[11px] border-t border-slate-800/70 pt-1.5">
                      <div>
                        <span className="font-mono-num text-[#F3D97E]">{o.orderCode}</span> · {o.targetTierName} (
                        Rp {Number(o.amountIdr).toLocaleString('id-ID')})
                      </div>
                      <span className="uppercase font-bold text-[#94A3B8]">{o.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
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
