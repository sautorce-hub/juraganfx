import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Crown,
  Gift,
  Lock,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { hapticTap } from '../../lib/telegram.ts';
import { MiniAppView, VipSummaryPayload, VipTierRecord } from './types.ts';

export function getVipCardClass(tierSlug?: string): string {
  switch ((tierSlug || '').toLowerCase()) {
    case 'platinum':
      return 'jfx-vip-platinum';
    case 'gold':
      return 'jfx-vip-gold';
    case 'silver':
      return 'jfx-vip-silver';
    default:
      return 'jfx-vip-bronze';
  }
}

export function getVipBadgeStyle(tierSlug?: string): string {
  switch ((tierSlug || '').toLowerCase()) {
    case 'platinum':
      return 'bg-[#F3D97E]/20 text-[#F3D97E] border-[#F3D97E]/50';
    case 'gold':
      return 'bg-[#D4AF37]/20 text-[#F3D97E] border-[#D4AF37]/50';
    case 'silver':
      return 'bg-slate-300/15 text-slate-200 border-slate-300/40';
    default:
      return 'bg-amber-700/20 text-amber-300 border-amber-600/40';
  }
}

export function formatWithdrawalPriority(priority: string, lang: Lang): string {
  switch (priority) {
    case 'instant_vip':
      return lang === 'id' ? 'Instant VIP' : 'Instant VIP';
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
  onNavigate,
}: {
  lang: Lang;
  initialVip?: VipSummaryPayload;
  onNavigate: (view: MiniAppView) => void;
}) {
  const [vip, setVip] = useState<VipSummaryPayload | null>(initialVip || null);
  const [loading, setLoading] = useState(!initialVip);

  useEffect(() => {
    apiRequest<VipSummaryPayload>('/api/vip')
      .then((res) => setVip(res))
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

  const current = vip.currentTier;
  const tiers: VipTierRecord[] = vip.allTiers;

  return (
    <div className="space-y-5">
      {/* Metallic Active VIP Membership Card */}
      <div className={`rounded-2xl p-5 space-y-4 jfx-shimmer ${getVipCardClass(current?.tier)}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[#94A3B8]">
              <Crown className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>{lang === 'id' ? 'Status Membership Anda' : 'Your VIP Status'}</span>
            </div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-2xl font-extrabold tracking-tight text-[#F8FAFC]">
                {current?.name || 'Bronze'} VIP
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border tabular-nums ${getVipBadgeStyle(
                  current?.tier
                )}`}
              >
                +{Number(current?.cashbackBonusPct || 0).toFixed(1)}% Rebate
              </span>
            </div>
            <div className="text-[11px] text-[#94A3B8]">
              {vip.vipOverrideManual
                ? lang === 'id'
                  ? 'Mode Penetapan: Manual oleh Admin'
                  : 'Tier Mode: Assigned by Admin'
                : lang === 'id'
                ? 'Mode Kenaikan: Otomatis (Lot / Cashback)'
                : 'Tier Mode: Automatic (Lots / Cashback)'}
            </div>
          </div>

          <div className="text-right shrink-0">
            <div className="text-[11px] text-[#94A3B8]">
              {lang === 'id' ? 'Volume Terverifikasi' : 'Verified Volume'}
            </div>
            <div className="text-base font-bold font-mono-num text-[#F8FAFC] tabular-nums">
              {vip.verifiedLots} Lots
            </div>
            <div className="text-[11px] font-mono-num text-[#D4AF37] tabular-nums">
              ${vip.lifetimeCashbackUsd} Cashback
            </div>
          </div>
        </div>

        {/* Progress to Next Tier */}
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
                className="h-full rounded-full bg-gradient-to-r from-[#B8891F] via-[#D4AF37] to-[#F3D97E] transition-all duration-500"
                style={{ width: `${vip.overallProgressPct}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8] tabular-nums">
              <span>
                {lang === 'id' ? 'Sisa kebutuhan:' : 'Remaining:'}{' '}
                <strong className="text-[#F8FAFC] font-mono-num">{vip.lotsRemainingToNext} Lots</strong>{' '}
                {lang === 'id' ? 'atau' : 'or'}{' '}
                <strong className="text-[#D4AF37] font-mono-num">${vip.cashbackRemainingToNext}</strong>
              </span>
              <span className="text-[#10B981]">
                +{Number(vip.nextTier.cashbackBonusPct).toFixed(1)}% Rebate
              </span>
            </div>
          </div>
        ) : (
          <div className="rounded-xl bg-[#080D15]/60 border border-[#D4AF37]/40 p-3 text-xs text-[#F3D97E] flex items-center gap-2">
            <Sparkles className="w-4 h-4 shrink-0" />
            <span>
              {lang === 'id'
                ? 'Anda berada di tier puncak Platinum VIP dengan seluruh benefit maksimal!'
                : 'You have unlocked the highest Platinum VIP tier with maximum benefits!'}
            </span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <button
            onClick={() => {
              hapticTap();
              onNavigate('signals');
            }}
            className="h-10 rounded-xl bg-[#080D15]/75 border border-slate-700/80 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-[#D4AF37]/60 transition-colors"
          >
            {vip.vipSignalAccess ? (
              <TrendingUp className="w-4 h-4 text-[#10B981]" />
            ) : (
              <Lock className="w-4 h-4 text-[#D4AF37]" />
            )}
            <span>{lang === 'id' ? 'Sinyal AI VIP' : 'VIP AI Signals'}</span>
          </button>
          <button
            onClick={() => {
              hapticTap();
              onNavigate('rewards');
            }}
            className="h-10 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold flex items-center justify-center gap-1.5 hover:bg-[#E5C76B] transition-colors"
          >
            <Gift className="w-4 h-4" />
            <span>{lang === 'id' ? 'Pusat Reward' : 'Reward Center'}</span>
          </button>
        </div>
      </div>

      {/* Full 4-Tier Comparison Table */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              {lang === 'id' ? 'Perbandingan Lengkap Tier VIP' : 'VIP Tier Comparison Matrix'}
            </h3>
            <p className="text-[11px] text-[#94A3B8]">
              {lang === 'id'
                ? 'Naik level otomatis saat memenuhi target Lot Terverifikasi ATAU Akumulasi Cashback.'
                : 'Auto-upgrade triggers when meeting Verified Lot Volume OR Lifetime Cashback.'}
            </p>
          </div>
        </div>

        <div className="overflow-x-auto -mx-2 px-2">
          <table className="w-full min-w-[540px] text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-700/70 text-[#94A3B8]">
                <th className="py-2.5 pr-3 font-medium">
                  {lang === 'id' ? 'Benefit & Kriteria' : 'Benefit & Criteria'}
                </th>
                {tiers.map((tier) => {
                  const isCurrent = tier.id === current?.id;
                  return (
                    <th key={tier.id} className="py-2.5 px-2 text-center">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border ${getVipBadgeStyle(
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
                <td className="py-3 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Syarat Min. Lot' : 'Min. Verified Lots'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-3 px-2 text-center font-mono-num font-semibold text-[#F8FAFC]">
                    {Number(tier.minVolumeLots).toFixed(0)} Lots
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Atau Min. Cashback' : 'Or Min. Cashback'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-3 px-2 text-center font-mono-num font-semibold text-[#F8FAFC]">
                    ${Number(tier.minLifetimeCashbackUsd).toFixed(0)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Ekstra Cashback / Rebate' : 'Extra Rebate Bonus'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-3 px-2 text-center font-mono-num font-bold text-[#D4AF37]">
                    +{Number(tier.cashbackBonusPct).toFixed(1)}%
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Sinyal AI VIP Eksklusif' : 'Exclusive VIP AI Signals'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-3 px-2 text-center">
                    {tier.vipSignalsAccess ? (
                      <CheckCircle2 className="w-4 h-4 text-[#10B981] mx-auto" />
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Prioritas Penarikan Dana' : 'Withdrawal Priority'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-3 px-2 text-center text-[11px] font-semibold text-[#F8FAFC]">
                    {formatWithdrawalPriority(tier.withdrawalPriority, lang)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Bonus Bulanan' : 'Monthly Bonus'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-3 px-2 text-center font-mono-num text-[#10B981] font-semibold">
                    +{tier.monthlyBonusPoints} Pts
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Bonus Ulang Tahun' : 'Birthday Bonus'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-3 px-2 text-center font-mono-num text-[#F3D97E] font-semibold">
                    +{tier.birthdayBonusPoints} Pts
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Individual Tier Benefit Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {tiers.map((tier) => {
          const isCurrent = tier.id === current?.id;
          return (
            <div
              key={tier.id}
              className={`rounded-2xl p-4 space-y-2.5 text-xs ${
                isCurrent ? 'jfx-glass-gold' : 'jfx-glass'
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
                  <span className="text-sm font-bold text-[#F8FAFC]">{tier.name}</span>
                  {isCurrent && (
                    <span className="px-2 py-0.5 rounded-full bg-[#D4AF37] text-[#080D15] text-[10px] font-bold">
                      {lang === 'id' ? 'AKTIF' : 'ACTIVE'}
                    </span>
                  )}
                </div>
                <span className="font-mono-num font-bold text-[#D4AF37] tabular-nums">
                  +{Number(tier.cashbackBonusPct).toFixed(1)}%
                </span>
              </div>
              <div className="text-[11px] text-[#94A3B8] tabular-nums">
                {lang === 'id' ? 'Kriteria:' : 'Target:'}{' '}
                {Number(tier.minVolumeLots).toFixed(0)} Lots / $
                {Number(tier.minLifetimeCashbackUsd).toFixed(0)} Cashback
              </div>
              <ul className="space-y-1.5 text-[#F8FAFC]/90">
                {(tier.benefitsJson || []).map((b, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <Zap className="w-3.5 h-3.5 text-[#D4AF37] shrink-0 mt-0.5" />
                    <span>{b}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}
