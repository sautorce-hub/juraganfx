import React, { useEffect, useState } from 'react';
import {
  Activity,
  Award,
  BookOpen,
  Bot,
  CheckCircle2,
  Crown,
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
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { RebateSystemConfig, getVipTierRebateRule } from '../../lib/rebateCatalog.ts';
import { hapticTap } from '../../lib/telegram.ts';
import { MiniAppView, VipSummaryPayload, VipTierRecord } from './types.ts';

export function getVipCardClass(tierSlug?: string): string {
  switch ((tierSlug || '').toLowerCase()) {
    case 'diamond':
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
    case 'diamond':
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
  rebateConfig,
  onNavigate,
}: {
  lang: Lang;
  initialVip?: VipSummaryPayload;
  rebateConfig?: RebateSystemConfig;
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

  const current = vip.effectiveTier || vip.currentTier;
  const tiers: VipTierRecord[] = vip.allTiers || [];
  const features = vip.features || current?.featuresJson || {};
  const isPlatinumTop = current?.tier === 'platinum' || current?.tier === 'diamond';
  const currentRebateRule = getVipTierRebateRule(rebateConfig, current?.tier);

  const featureChecklist: Array<{
    key: string;
    labelId: string;
    labelEn: string;
    view: MiniAppView;
    icon: React.ReactNode;
  }> = [
    { key: 'vipSignals', labelId: 'Sinyal Trading VIP', labelEn: 'VIP Trading Signals', view: 'signals', icon: <TrendingUp className="w-4 h-4" /> },
    { key: 'marketScanner', labelId: 'Market Scanner & Alerts', labelEn: 'Market Scanner & Alerts', view: 'scanner', icon: <Radar className="w-4 h-4" /> },
    { key: 'aiAnalysis', labelId: 'AI Market & News Analysis', labelEn: 'AI Market & News Analysis', view: 'ai_outlook', icon: <Bot className="w-4 h-4" /> },
    { key: 'smartJournal', labelId: 'Smart Trading Journal', labelEn: 'Smart Trading Journal', view: 'journal', icon: <BookOpen className="w-4 h-4" /> },
    { key: 'riskGuardian', labelId: 'Risk Guardian Monitor', labelEn: 'Risk Guardian Monitor', view: 'risk_guardian', icon: <ShieldAlert className="w-4 h-4" /> },
    { key: 'vipCommunity', labelId: 'Chat Diskusi Member VIP', labelEn: 'VIP Member Discussion Chat', view: 'vip_chat', icon: <MessageSquare className="w-4 h-4" /> },
    { key: 'vipCommunity', labelId: 'Grup Telegram VIP', labelEn: 'VIP Telegram Community', view: 'community', icon: <Crown className="w-4 h-4" /> },
  ];

  return (
    <div className="space-y-5">
      {/* Metallic / Crystal Active VIP Membership Card */}
      <div className={`rounded-2xl p-5 space-y-4 jfx-shimmer ${getVipCardClass(current?.tier)}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-[#94A3B8]">
              <Crown className={`w-3.5 h-3.5 ${isPlatinumTop ? 'text-[#F3D97E]' : 'text-[#D4AF37]'}`} />
              <span>{lang === 'id' ? 'VIP Membership Center' : 'VIP Membership Center'}</span>
            </div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-2xl font-extrabold tracking-tight text-[#F8FAFC]">
                {current?.name || 'Bronze'}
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
                  ? 'Evaluasi: Otomatis'
                  : 'Mode: Auto Eligibility'}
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
              {lang === 'id' ? 'Status Akun Partner' : 'Verified Metrics'}
            </div>
            <div className="text-sm font-bold font-mono-num text-[#F8FAFC] tabular-nums">
              {vip.verifiedAccountsCount ?? 0} {lang === 'id' ? 'Akun' : 'Accts'} · {vip.verifiedLots} Lots
            </div>
            <div className="text-[11px] font-mono-num text-[#D4AF37] tabular-nums">
              ${vip.lifetimeCashbackUsd} Cashback · {vip.accountAgeDays ?? 0}d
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
                className={`h-full rounded-full transition-all duration-500 ${
                  vip.nextTier.tier === 'platinum'
                    ? 'bg-gradient-to-r from-[#D4AF37] via-[#F3D97E] to-[#FFF2C6]'
                    : 'bg-gradient-to-r from-[#B8891F] via-[#D4AF37] to-[#F3D97E]'
                }`}
                style={{ width: `${vip.overallProgressPct}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8] tabular-nums">
              <span>
                {vip.nextTier.tier === 'silver' && (vip.verifiedAccountsCount ?? 0) < 1
                  ? lang === 'id'
                    ? 'Tautkan & verifikasi 1 akun Exness/HFM untuk membuka Silver!'
                    : 'Link & verify 1 Exness/HFM account to unlock Silver!'
                  : lang === 'id'
                  ? `Target: ${vip.lotsRemainingToNext} Lots atau $${vip.cashbackRemainingToNext} Cashback lagi`
                  : `Remaining: ${vip.lotsRemainingToNext} Lots or $${vip.cashbackRemainingToNext} Cashback`}
              </span>
              <span className="text-[#10B981]">
                {getVipTierRebateRule(rebateConfig, vip.nextTier.tier).baseRebatePct}% Base (Maks{' '}
                {getVipTierRebateRule(rebateConfig, vip.nextTier.tier).maxWithBoosterPct}%)
              </span>
            </div>
          </div>
        ) : (
          <div className="rounded-xl bg-[#080D15]/60 border border-[#D4AF37]/40 p-3 text-xs text-[#F3D97E] flex items-center gap-2">
            <Sparkles className="w-4 h-4 shrink-0 text-[#D4AF37]" />
            <span>
              {lang === 'id'
                ? 'Anda berada di tier puncak Platinum VIP dengan rebate dasar 80% (maks. 90% Booster) & seluruh akses terbuka!'
                : 'You have unlocked the highest Platinum VIP tier with 80% base rebate (max 90% w/ Booster) & full platform access!'}
            </span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2 text-xs">
          <button
            onClick={() => {
              hapticTap();
              onNavigate('signals');
            }}
            className="h-10 rounded-xl bg-[#080D15]/75 border border-slate-700/80 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-[#D4AF37]/60 transition-colors"
          >
            <TrendingUp className="w-3.5 h-3.5 text-[#10B981]" />
            <span className="truncate">{lang === 'id' ? 'Sinyal' : 'Signals'}</span>
          </button>
          <button
            onClick={() => {
              hapticTap();
              onNavigate('vip_chat');
            }}
            className="h-10 rounded-xl bg-[#080D15]/75 border border-slate-700/80 text-[#F8FAFC] font-semibold flex items-center justify-center gap-1.5 hover:border-sky-400/60 transition-colors"
          >
            <MessageSquare className="w-3.5 h-3.5 text-sky-300" />
            <span className="truncate">{lang === 'id' ? 'Chat VIP' : 'VIP Chat'}</span>
          </button>
          <button
            onClick={() => {
              hapticTap();
              onNavigate('rewards');
            }}
            className="h-10 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold flex items-center justify-center gap-1.5 hover:bg-[#E5C76B] transition-colors"
          >
            <Gift className="w-3.5 h-3.5" />
            <span className="truncate">{lang === 'id' ? 'Reward' : 'Rewards'}</span>
          </button>
        </div>
      </div>

      {/* Unlocked vs Locked VIP Ecosystem Capabilities */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Akses Fitur & Ekosistem VIP' : 'VIP Ecosystem Access'}
          </h3>
          <button
            onClick={() => {
              hapticTap();
              onNavigate('badges');
            }}
            className="text-xs font-semibold text-[#D4AF37] flex items-center gap-1"
          >
            <Award className="w-3.5 h-3.5" />
            <span>{lang === 'id' ? 'Lencana' : 'Badges'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {featureChecklist.map((feat, idx) => {
            const unlocked = Boolean(features[feat.key]);
            return (
              <button
                key={`${feat.key}-${idx}`}
                onClick={() => {
                  hapticTap();
                  onNavigate(feat.view);
                }}
                className={`p-3 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors ${
                  unlocked
                    ? 'bg-[#080D15]/75 border-[#10B981]/35 hover:border-[#D4AF37]/60'
                    : 'bg-[#080D15]/45 border-slate-800/80 opacity-80 hover:opacity-100'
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
                    <div className="text-[10px] text-[#94A3B8]">
                      {unlocked
                        ? lang === 'id'
                          ? 'Aktif di tier Anda'
                          : 'Active on your tier'
                        : lang === 'id'
                        ? 'Terkunci · Lihat syarat upgrade'
                        : 'Locked · Upgrade tier'}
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

      {/* Full 4-Tier Comparison Matrix */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Matriks 4 Tier VIP Juragan FX' : '4-Tier VIP Comparison Matrix'}
          </h3>
          <p className="text-[11px] text-[#94A3B8]">
            {lang === 'id'
              ? 'Struktur rebate dasar 50%–80% dan batas aman Booster 65%–90% dikelola dinamis dari Admin Dashboard.'
              : 'Base 50%–80% rebate structure and 65%–90% safe booster caps configured dynamically from Admin Dashboard.'}
          </p>
        </div>

        <div className="overflow-x-auto -mx-2 px-2">
          <table className="w-full min-w-[640px] text-left text-xs border-collapse">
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
                  {lang === 'id' ? 'Min. Akun Broker' : 'Verified Brokers'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center font-mono-num text-[#F8FAFC]">
                    {tier.minVerifiedAccounts}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2.5 pr-3 text-[#94A3B8]">
                  {lang === 'id' ? 'Min. Volume / Cashback' : 'Min. Lots / Cashback'}
                </td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center font-mono-num text-[#F8FAFC]">
                    {Number(tier.minVolumeLots).toFixed(0)}L / ${Number(tier.minLifetimeCashbackUsd).toFixed(0)}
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
                <td className="py-2.5 pr-3 text-[#94A3B8]">Signals & Scanner</td>
                {tiers.map((tier) => (
                  <td key={tier.id} className="py-2.5 px-2 text-center">
                    {tier.featuresJson?.vipSignals || tier.vipSignalsAccess ? (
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
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
                  <span className="text-sm font-bold text-[#F8FAFC]">{tier.name}</span>
                </div>
                <span className="font-mono-num font-bold text-[#D4AF37] tabular-nums">
                  {getVipTierRebateRule(rebateConfig, tier.tier).baseRebatePct}% · Maks{' '}
                  {getVipTierRebateRule(rebateConfig, tier.tier).maxWithBoosterPct}%
                </span>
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
