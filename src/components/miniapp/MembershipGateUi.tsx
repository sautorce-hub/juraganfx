import React from 'react';
import { Award, CheckCircle2, Lock, ShieldAlert, Sparkles, TrendingUp, X } from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import type { FeatureGateStatusDto, MiniAppView } from './types.ts';

export function formatMinTierLabel(tier: string): string {
  switch (tier.toLowerCase()) {
    case 'diamond':
      return 'Diamond';
    case 'platinum':
      return 'Platinum+';
    case 'gold':
      return 'Gold+';
    case 'silver':
      return 'Silver+';
    case 'bronze':
      return 'Bronze+';
    default:
      return tier;
  }
}

function tierAccentClasses(tier: string) {
  switch (tier.toLowerCase()) {
    case 'diamond':
      return 'border-orange-400/35 bg-orange-500/10 text-orange-200';
    case 'platinum':
      return 'border-[#D6C9BB]/35 bg-[#D6C9BB]/10 text-[#EDE4D8]';
    case 'gold':
      return 'border-[#F97316]/40 bg-[#F97316]/12 text-[#FFB25E]';
    case 'silver':
      return 'border-[#B8A99A]/30 bg-[#B8A99A]/10 text-[#D6C9BB]';
    default:
      return 'border-[#C2703D]/35 bg-[#C2703D]/10 text-[#E8A05C]';
  }
}

export function FeatureLockBadge({
  gate,
  lang,
}: {
  gate?: FeatureGateStatusDto;
  lang: Lang;
}) {
  if (!gate || gate.allowed) return null;
  if (gate.reason === 'ib_unverified') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#0D0B09]/80 border border-[#F97316]/20 text-[9px] font-medium text-[#B8A99A]">
        <Lock className="w-2.5 h-2.5 text-[#C2703D]" />
        <span>{lang === 'id' ? 'Butuh Broker' : 'Broker Needed'}</span>
      </span>
    );
  }
  if (gate.reason === 'membership_inactive' || gate.reason === 'membership_expired') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#0D0B09]/80 border border-[#F97316]/25 text-[9px] font-medium text-[#FFB25E]">
        <Lock className="w-2.5 h-2.5 text-[#F97316]" />
        <span>{gate.reason === 'membership_expired' ? (lang === 'id' ? 'Kedaluwarsa' : 'Expired') : formatMinTierLabel(gate.minTier)}</span>
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[9px] font-semibold ${tierAccentClasses(
        gate.minTier
      )}`}
    >
      <Lock className="w-2.5 h-2.5 text-[#C2703D] opacity-90" />
      <span>{formatMinTierLabel(gate.minTier)}</span>
      {gate.requiredLots > 0 && (
        <span className="opacity-75">· {gate.progressPct}%</span>
      )}
    </span>
  );
}

export function LockedFeatureView({
  gate,
  lang,
  onOpenUpgradeModal,
  onNavigate,
}: {
  gate?: FeatureGateStatusDto;
  lang: Lang;
  onOpenUpgradeModal: (gate: FeatureGateStatusDto) => void;
  onNavigate: (view: MiniAppView) => void;
}) {
  const isIbBlock = gate?.reason === 'ib_unverified';
  const isMembershipInactive = !gate || gate.reason === 'membership_inactive' || gate.reason === 'membership_expired';
  const isExpired = gate?.reason === 'membership_expired';
  const isNoActiveBlock = isIbBlock || isMembershipInactive;
  const title = gate ? (lang === 'id' ? gate.labelId : gate.labelEn) : 'Juragan FX Member Feature';
  const desc = gate
    ? lang === 'id'
      ? gate.descriptionId
      : gate.descriptionEn
    : lang === 'id'
    ? 'Aktifkan membership VIP Juragan FX untuk membuka fitur ini.'
    : 'Activate Juragan FX VIP membership to unlock this feature.';

  return (
    <div className="px-4 py-6">
      <div className="rounded-3xl bg-[#14110E] border border-[#F97316]/30 p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#F97316]/10 border border-[#F97316]/30 flex items-center justify-center shrink-0">
            {isNoActiveBlock ? (
              <ShieldAlert className="w-5 h-5 text-[#F59E0B]" />
            ) : (
              <Lock className="w-5 h-5 text-[#C2703D]" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#F59E0B]">
                {isIbBlock
                  ? lang === 'id'
                    ? 'KONEKSI BROKER / IB DIPERLUKAN'
                    : 'BROKER / IB CONNECTION REQUIRED'
                  : isMembershipInactive
                  ? isExpired
                    ? lang === 'id'
                      ? 'MEMBERSHIP KEDALUWARSA'
                      : 'MEMBERSHIP EXPIRED'
                    : lang === 'id'
                    ? 'PILIHAN MEMBERSHIP VIP'
                    : 'VIP MEMBERSHIP REQUIRED'
                  : `MINIMUM ${formatMinTierLabel(gate?.minTier || '').toUpperCase()}`}
              </span>
              {gate && !isIbBlock && (
                <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${tierAccentClasses(gate.minTier)}`}>
                  {formatMinTierLabel(gate.minTier)}
                </span>
              )}
            </div>
            <h2 className="font-display font-bold text-base text-[#FFF8F0] mt-1">{title}</h2>
            <p className="text-xs text-[#B8A99A] mt-1 leading-relaxed">{desc}</p>
          </div>
        </div>

        {!isNoActiveBlock && gate && (
          <div className="rounded-2xl bg-[#0A0908] border border-[#241C15] p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#B8A99A]">
                {lang === 'id' ? 'Progres Volume Broker Terverifikasi' : 'Verified Broker Lot Progress'}
              </span>
              <span className="font-mono-num font-bold text-[#FFB25E]">
                {gate.currentLots.toFixed(2)} / {gate.requiredLots.toFixed(2)} Lots ({gate.progressPct}%)
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-[#241C15] overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#F97316] to-[#FB923C]"
                style={{ width: `${Math.max(4, gate.progressPct)}%` }}
              />
            </div>
            <div className="text-[11px] text-[#FFB25E]">
              {lang === 'id'
                ? `Capai ${gate.requiredLots.toFixed(2)} Lots broker.`
                : `Reach ${gate.requiredLots.toFixed(2)} verified lots.`}
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2">
          {isIbBlock ? (
            <button
              onClick={() => onNavigate('onboarding')}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] font-bold text-xs"
            >
              {lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
            </button>
          ) : isMembershipInactive ? (
            <>
              <button
                onClick={() => onNavigate('onboarding')}
                className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] font-bold text-xs"
              >
                {lang === 'id' ? 'Jadi VIP via IB' : 'Become VIP via IB'}
              </button>
              <button
                onClick={() => onNavigate('promotions')}
                className="h-11 px-4 rounded-xl bg-[#0A0908] border border-[#F97316]/35 text-[#FFB25E] font-semibold text-xs"
              >
                {lang === 'id' ? 'Lihat Benefit Tier' : 'View Tier Benefits'}
              </button>
            </>
          ) : (
            gate && (
              <>
                <button
                  onClick={() => onNavigate('onboarding')}
                  className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] font-bold text-xs inline-flex items-center justify-center gap-1.5"
                >
                  <TrendingUp className="w-4 h-4" />
                  <span>{lang === 'id' ? 'Jadi VIP via IB' : 'Become VIP via IB'}</span>
                </button>
                <button
                  onClick={() => onOpenUpgradeModal(gate)}
                  className="h-11 px-4 rounded-xl bg-[#0A0908] border border-[#F97316]/35 text-[#FFB25E] font-semibold text-xs"
                >
                  {lang === 'id' ? 'Lihat Benefit Tier' : 'View Tier Benefits'}
                </button>
              </>
            )
          )}
          <button
            onClick={() => onNavigate('home')}
            className="h-11 px-4 rounded-xl bg-[#171310] border border-[#3A2E22] text-[#EDE4D8] font-semibold text-xs"
          >
            {lang === 'id' ? 'Kembali ke Beranda' : 'Back to Home'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function UpgradeMembershipModal({
  gate,
  lang,
  onClose,
  onNavigate,
}: {
  gate: FeatureGateStatusDto | null;
  lang: Lang;
  onClose: () => void;
  onNavigate: (view: MiniAppView) => void;
}) {
  if (!gate) return null;
  const isIbLocked = gate.reason === 'ib_unverified';
  const isMembershipInactive = gate.reason === 'membership_inactive' || gate.reason === 'membership_expired';
  const isExpired = gate.reason === 'membership_expired';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 pt-safe"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#14110E] border-t sm:border border-[#F97316]/40 p-5 pb-safe-sheet sm:pb-5 space-y-4 shadow-2xl max-h-[90dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 bg-[#57493A]/80 rounded-full mx-auto sm:hidden" />
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-[#F97316]/12 border border-[#F97316]/30 flex items-center justify-center shrink-0">
              {isIbLocked || isMembershipInactive ? (
                <Lock className="w-4 h-4 text-[#C2703D]" />
              ) : (
                <Award className="w-5 h-5 text-[#FFB25E]" />
              )}
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-widest text-[#F59E0B]">
                {isIbLocked
                  ? lang === 'id'
                    ? 'VERIFIKASI BROKER IB'
                    : 'IB BROKER VERIFICATION'
                  : isMembershipInactive
                  ? isExpired
                    ? lang === 'id'
                      ? 'MEMBERSHIP KEDALUWARSA'
                      : 'MEMBERSHIP EXPIRED'
                    : lang === 'id'
                    ? 'PILIH MEMBERSHIP VIP'
                    : 'CHOOSE VIP MEMBERSHIP'
                  : 'UPGRADE MEMBERSHIP'}
              </div>
              <h3 className="font-display font-bold text-base text-[#FFF8F0]">
                {lang === 'id' ? gate.labelId : gate.labelEn}
              </h3>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-xl bg-[#0A0908] border border-[#241C15] text-[#B8A99A] hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-[#EDE4D8] leading-relaxed">
          {lang === 'id' ? gate.descriptionId : gate.descriptionEn}
        </p>

        {isIbLocked ? (
          <div className="rounded-2xl bg-[#0A0908]/80 border border-[#F97316]/25 p-3.5 text-xs text-[#EDE4D8] space-y-1.5">
            <div className="font-bold text-[#FFB25E]">
              {lang === 'id' ? 'Koneksi Broker / IB Diperlukan' : 'Broker / IB Connection Required'}
            </div>
            <p className="text-[11px] leading-relaxed text-[#B8A99A]">
              {lang === 'id'
                ? 'Fitur rebate, penarikan cashback, dan referral membutuhkan akun trading Exness yang terverifikasi di bawah IB Admin.'
                : 'Rebate, cashback withdrawal, and referral features require a verified Exness trading account under Juragan FX IB.'}
            </p>
          </div>
        ) : isMembershipInactive ? (
          <div className="rounded-2xl bg-[#0A0908]/80 border border-[#F97316]/25 p-3.5 text-xs text-[#EDE4D8] space-y-1.5">
            <div className="font-bold text-[#FFB25E]">
              {isExpired
                ? lang === 'id'
                  ? 'Membership VIP Kedaluwarsa'
                  : 'VIP Membership Expired'
                : lang === 'id'
                ? 'Membership Belum Aktif'
                : 'Membership Not Active'}
            </div>
            <p className="text-[11px] leading-relaxed text-[#B8A99A]">
              {lang === 'id'
                ? `Membership VIP (${formatMinTierLabel(gate.minTier)}) didapat lewat pendaftaran IB dan akun broker terverifikasi, bukan lewat pembayaran.`
                : `A VIP membership (${formatMinTierLabel(gate.minTier)}) is earned via IB registration and a verified broker account, not via payment.`}
            </p>
          </div>
        ) : (
          <>
            <div className="rounded-2xl bg-[#0A0908] border border-[#241C15] p-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#B8A99A]">
                  {lang === 'id' ? 'Tier Anda Saat Ini' : 'Current Tier'}
                </span>
                <span className="font-bold uppercase text-[#FFF8F0]">{gate.currentTier}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#B8A99A]">
                  {lang === 'id' ? 'Minimum Level Dibutuhkan' : 'Minimum Tier Required'}
                </span>
                <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${tierAccentClasses(gate.minTier)}`}>
                  {formatMinTierLabel(gate.minTier)}
                </span>
              </div>

              <div className="pt-1 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#B8A99A]">
                    {lang === 'id' ? 'Volume Trading Terverifikasi' : 'Verified Broker Volume'}
                  </span>
                  <span className="font-mono-num font-bold text-[#FFB25E]">
                    {gate.currentLots.toFixed(2)} / {gate.requiredLots.toFixed(2)} Lots
                  </span>
                </div>
                <div className="h-2.5 rounded-full bg-[#241C15] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#F97316] to-[#FB923C]"
                    style={{ width: `${Math.max(4, gate.progressPct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] pt-0.5">
                  <span className="text-[#FFB25E] font-semibold">
                    {lang === 'id' ? 'Kekurangan Lot:' : 'Lot Shortfall:'} {gate.missingLots.toFixed(2)} Lots
                  </span>
                  <span className="text-[#B8A99A]">{gate.progressPct}%</span>
                </div>
              </div>
            </div>

            {gate.benefits && gate.benefits.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#FFB25E] flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-[#F97316]" />
                  <span>
                    {lang === 'id' ? `Benefit Tier ${gate.minTierName}` : `${gate.minTierName} Tier Benefits`}
                  </span>
                </div>
                <ul className="space-y-1 text-[11px] text-[#EDE4D8]">
                  {gate.benefits.slice(0, 5).map((b, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0 mt-0.5" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        <div className="flex flex-wrap gap-2 pt-1">
          {isIbLocked ? (
            <button
              onClick={() => {
                onClose();
                onNavigate('onboarding');
              }}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] font-bold text-xs"
            >
              {lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
            </button>
          ) : isMembershipInactive ? (
            <button
              onClick={() => {
                onClose();
                onNavigate('onboarding');
              }}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] font-bold text-xs"
            >
              {lang === 'id' ? 'Daftar IB / Hubungkan Broker' : 'Register IB / Connect Broker'}
            </button>
          ) : (
            <button
              onClick={() => {
                onClose();
                onNavigate('vip');
              }}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] font-bold text-xs"
            >
              {lang === 'id' ? 'Lihat Detail Tier VIP' : 'View VIP Tiers'}
            </button>
          )}
          <button
            onClick={onClose}
            className="px-4 h-11 rounded-xl bg-[#171310] border border-[#3A2E22] text-[#EDE4D8] font-semibold text-xs"
          >
            {lang === 'id' ? 'Tutup' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
