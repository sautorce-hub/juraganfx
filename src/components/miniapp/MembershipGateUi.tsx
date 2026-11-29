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
      return 'border-sky-400/35 bg-sky-500/10 text-sky-200';
    case 'platinum':
      return 'border-slate-300/35 bg-slate-300/10 text-slate-200';
    case 'gold':
      return 'border-[#D4AF37]/40 bg-[#D4AF37]/12 text-[#E5C76B]';
    case 'silver':
      return 'border-slate-400/30 bg-slate-400/10 text-slate-300';
    default:
      return 'border-[#B89B5E]/35 bg-[#B89B5E]/10 text-[#D4B475]';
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
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#0B111C]/80 border border-[#D4AF37]/20 text-[9px] font-medium text-[#94A3B8]">
        <Lock className="w-2.5 h-2.5 text-[#B89B5E]" />
        <span>{lang === 'id' ? 'Butuh Broker' : 'Broker Needed'}</span>
      </span>
    );
  }
  if (gate.reason === 'membership_inactive' || gate.reason === 'membership_expired') {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#0B111C]/80 border border-[#D4AF37]/25 text-[9px] font-medium text-[#E5C76B]">
        <Lock className="w-2.5 h-2.5 text-[#D4AF37]" />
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
      <Lock className="w-2.5 h-2.5 text-[#B89B5E] opacity-90" />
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
      <div className="rounded-3xl bg-[#111827] border border-[#D4AF37]/30 p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#D4AF37]/10 border border-[#D4AF37]/30 flex items-center justify-center shrink-0">
            {isNoActiveBlock ? (
              <ShieldAlert className="w-5 h-5 text-[#C9A84C]" />
            ) : (
              <Lock className="w-5 h-5 text-[#B89B5E]" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#C9A84C]">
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
            <h2 className="font-display font-bold text-base text-[#F8FAFC] mt-1">{title}</h2>
            <p className="text-xs text-[#94A3B8] mt-1 leading-relaxed">{desc}</p>
          </div>
        </div>

        {!isNoActiveBlock && gate && (
          <div className="rounded-2xl bg-[#080D15] border border-slate-800 p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8]">
                {lang === 'id' ? 'Progres Volume Broker Terverifikasi' : 'Verified Broker Lot Progress'}
              </span>
              <span className="font-mono-num font-bold text-[#F3D97E]">
                {gate.currentLots.toFixed(2)} / {gate.requiredLots.toFixed(2)} Lots ({gate.progressPct}%)
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#D4AF37] to-[#38BDF8]"
                style={{ width: `${Math.max(4, gate.progressPct)}%` }}
              />
            </div>
            <div className="text-[11px] text-[#E5C76B]">
              {lang === 'id'
                ? `Upgrade instan tersedia via QRIS di VIP Club, atau capai ${gate.requiredLots.toFixed(2)} Lots broker.`
                : `Instant upgrade available via QRIS in VIP Club, or reach ${gate.requiredLots.toFixed(2)} verified lots.`}
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2">
          {isIbBlock ? (
            <button
              onClick={() => onNavigate('onboarding')}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs"
            >
              {lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
            </button>
          ) : isMembershipInactive ? (
            <>
              <button
                onClick={() => onNavigate('vip')}
                className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs"
              >
                {isExpired
                  ? lang === 'id'
                    ? 'Perpanjang Membership VIP'
                    : 'Renew VIP Membership'
                  : lang === 'id'
                  ? 'Beli Membership VIP'
                  : 'Buy VIP Membership'}
              </button>
              <button
                onClick={() => onNavigate('onboarding')}
                className="h-11 px-4 rounded-xl bg-[#080D15] border border-[#D4AF37]/35 text-[#F3D97E] font-semibold text-xs"
              >
                {lang === 'id' ? 'Hubungkan Broker (Opsional)' : 'Connect Broker (Optional)'}
              </button>
            </>
          ) : (
            gate && (
              <button
                onClick={() => onOpenUpgradeModal(gate)}
                className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs inline-flex items-center justify-center gap-1.5"
              >
                <TrendingUp className="w-4 h-4" />
                <span>{lang === 'id' ? 'Lihat Upgrade Membership & Benefit' : 'View Upgrade Membership & Benefits'}</span>
              </button>
            )
          )}
          <button
            onClick={() => onNavigate('home')}
            className="h-11 px-4 rounded-xl bg-[#17212F] border border-slate-700 text-[#CBD5E1] font-semibold text-xs"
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
        className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#111827] border-t sm:border border-[#D4AF37]/40 p-5 pb-safe-sheet sm:pb-5 space-y-4 shadow-2xl max-h-[90dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 bg-slate-600/80 rounded-full mx-auto sm:hidden" />
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-[#D4AF37]/12 border border-[#D4AF37]/30 flex items-center justify-center shrink-0">
              {isIbLocked || isMembershipInactive ? (
                <Lock className="w-4 h-4 text-[#B89B5E]" />
              ) : (
                <Award className="w-5 h-5 text-[#F3D97E]" />
              )}
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-widest text-[#C9A84C]">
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
              <h3 className="font-display font-bold text-base text-[#F8FAFC]">
                {lang === 'id' ? gate.labelId : gate.labelEn}
              </h3>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-xl bg-[#080D15] border border-slate-800 text-[#94A3B8] hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-[#CBD5E1] leading-relaxed">
          {lang === 'id' ? gate.descriptionId : gate.descriptionEn}
        </p>

        {isIbLocked ? (
          <div className="rounded-2xl bg-[#080D15]/80 border border-[#D4AF37]/25 p-3.5 text-xs text-[#CBD5E1] space-y-1.5">
            <div className="font-bold text-[#F3D97E]">
              {lang === 'id' ? 'Koneksi Broker / IB Diperlukan' : 'Broker / IB Connection Required'}
            </div>
            <p className="text-[11px] leading-relaxed text-[#94A3B8]">
              {lang === 'id'
                ? 'Fitur rebate, penarikan cashback, dan referral membutuhkan akun trading Exness atau HFM yang terverifikasi di bawah IB Admin.'
                : 'Rebate, cashback withdrawal, and referral features require a verified Exness or HFM trading account under Juragan FX IB.'}
            </p>
          </div>
        ) : isMembershipInactive ? (
          <div className="rounded-2xl bg-[#080D15]/80 border border-[#D4AF37]/25 p-3.5 text-xs text-[#CBD5E1] space-y-1.5">
            <div className="font-bold text-[#F3D97E]">
              {isExpired
                ? lang === 'id'
                  ? 'Membership VIP Kedaluwarsa'
                  : 'VIP Membership Expired'
                : lang === 'id'
                ? 'Membership Belum Aktif'
                : 'Membership Not Active'}
            </div>
            <p className="text-[11px] leading-relaxed text-[#94A3B8]">
              {lang === 'id'
                ? `Beli membership VIP (${formatMinTierLabel(gate.minTier)}) langsung melalui QRIS tanpa harus menghubungkan akun broker terlebih dahulu, atau hubungkan broker untuk tier gratis.`
                : `Purchase a VIP membership (${formatMinTierLabel(gate.minTier)}) directly via QRIS without linking a broker account first, or link a broker account for free tier access.`}
            </p>
          </div>
        ) : (
          <>
            <div className="rounded-2xl bg-[#080D15] border border-slate-800 p-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">
                  {lang === 'id' ? 'Tier Anda Saat Ini' : 'Current Tier'}
                </span>
                <span className="font-bold uppercase text-[#F8FAFC]">{gate.currentTier}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">
                  {lang === 'id' ? 'Minimum Level Dibutuhkan' : 'Minimum Tier Required'}
                </span>
                <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${tierAccentClasses(gate.minTier)}`}>
                  {formatMinTierLabel(gate.minTier)}
                </span>
              </div>

              <div className="pt-1 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#94A3B8]">
                    {lang === 'id' ? 'Volume Trading Terverifikasi' : 'Verified Broker Volume'}
                  </span>
                  <span className="font-mono-num font-bold text-[#F3D97E]">
                    {gate.currentLots.toFixed(2)} / {gate.requiredLots.toFixed(2)} Lots
                  </span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#D4AF37] to-[#38BDF8]"
                    style={{ width: `${Math.max(4, gate.progressPct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] pt-0.5">
                  <span className="text-[#E5C76B] font-semibold">
                    {lang === 'id' ? 'Kekurangan Lot:' : 'Lot Shortfall:'} {gate.missingLots.toFixed(2)} Lots
                  </span>
                  <span className="text-[#94A3B8]">{gate.progressPct}%</span>
                </div>
              </div>
            </div>

            {gate.benefits && gate.benefits.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#F3D97E] flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-[#D4AF37]" />
                  <span>
                    {lang === 'id' ? `Benefit Tier ${gate.minTierName}` : `${gate.minTierName} Tier Benefits`}
                  </span>
                </div>
                <ul className="space-y-1 text-[11px] text-[#CBD5E1]">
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
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs"
            >
              {lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
            </button>
          ) : isMembershipInactive ? (
            <>
              <button
                onClick={() => {
                  onClose();
                  onNavigate('vip');
                }}
                className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs"
              >
                {lang === 'id' ? 'Beli Membership VIP' : 'Buy VIP Membership'}
              </button>
              <button
                onClick={() => {
                  onClose();
                  onNavigate('onboarding');
                }}
                className="px-3.5 h-11 rounded-xl bg-[#080D15] border border-[#D4AF37]/35 text-[#F3D97E] font-semibold text-xs"
              >
                {lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
              </button>
            </>
          ) : (
            <button
              onClick={() => {
                onClose();
                onNavigate('vip');
              }}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs"
            >
              {lang === 'id' ? 'Lihat Detail Tier VIP' : 'View VIP Tiers'}
            </button>
          )}
          <button
            onClick={onClose}
            className="px-4 h-11 rounded-xl bg-[#17212F] border border-slate-700 text-[#CBD5E1] font-semibold text-xs"
          >
            {lang === 'id' ? 'Tutup' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
