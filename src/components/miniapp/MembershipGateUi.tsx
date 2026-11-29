import React from 'react';
import { Award, CheckCircle2, Lock, ShieldAlert, Sparkles, TrendingUp, X } from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import type { FeatureGateStatusDto, MiniAppView } from './types.ts';

function tierAccentClasses(tier: string) {
  switch (tier.toLowerCase()) {
    case 'diamond':
      return 'border-sky-400/50 bg-sky-500/10 text-sky-300';
    case 'platinum':
      return 'border-slate-300/45 bg-slate-300/10 text-slate-200';
    case 'gold':
      return 'border-[#D4AF37]/50 bg-[#D4AF37]/15 text-[#F3D97E]';
    case 'silver':
      return 'border-slate-400/40 bg-slate-400/10 text-slate-300';
    default:
      return 'border-amber-600/40 bg-amber-600/10 text-amber-300';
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
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/35 text-[9px] font-bold text-rose-300">
        <Lock className="w-2.5 h-2.5" />
        <span>IB LOCKED</span>
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[9px] font-bold uppercase ${tierAccentClasses(
        gate.minTier
      )}`}
    >
      <Lock className="w-2.5 h-2.5" />
      <span>{gate.minTier}</span>
      {gate.requiredLots > 0 && (
        <span className="opacity-80">· {gate.progressPct}%</span>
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
  const isIbBlock = !gate || gate.reason === 'ib_unverified';
  const title = gate ? (lang === 'id' ? gate.labelId : gate.labelEn) : 'Juragan FX Member Feature';
  const desc = gate
    ? lang === 'id'
      ? gate.descriptionId
      : gate.descriptionEn
    : lang === 'id'
    ? 'Aktifkan verifikasi IB dan penuhi persyaratan tier untuk membuka fitur ini.'
    : 'Verify IB affiliation and meet the tier requirement to unlock this feature.';

  return (
    <div className="px-4 py-6">
      <div className="rounded-3xl bg-[#111827] border border-[#D4AF37]/35 p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
            {isIbBlock ? (
              <ShieldAlert className="w-5 h-5 text-amber-300" />
            ) : (
              <Lock className="w-5 h-5 text-[#F3D97E]" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#D4AF37]">
                {isIbBlock
                  ? lang === 'id'
                    ? 'VERIFIKASI IB DIPERLUKAN'
                    : 'IB VERIFICATION REQUIRED'
                  : `MINIMUM ${gate?.minTierName.toUpperCase()} TIER`}
              </span>
              {gate && !isIbBlock && (
                <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${tierAccentClasses(gate.minTier)}`}>
                  {gate.minTier}
                </span>
              )}
            </div>
            <h2 className="font-display font-bold text-base text-[#F8FAFC] mt-1">{title}</h2>
            <p className="text-xs text-[#94A3B8] mt-1 leading-relaxed">{desc}</p>
          </div>
        </div>

        {!isIbBlock && gate && (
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
            <div className="text-[11px] text-amber-300">
              {lang === 'id'
                ? `Kekurangan lot untuk membuka ${gate.minTierName}: ${gate.missingLots.toFixed(2)} Lots terverifikasi`
                : `Lot shortfall to unlock ${gate.minTierName}: ${gate.missingLots.toFixed(2)} verified lots`}
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2">
          {isIbBlock ? (
            <button
              onClick={() => onNavigate('onboarding')}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs"
            >
              {lang === 'id' ? 'Aktifkan Keanggotaan IB Sekarang' : 'Activate IB Membership Now'}
            </button>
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

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl bg-[#111827] border border-[#D4AF37]/45 p-5 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
              {isIbLocked ? (
                <ShieldAlert className="w-5 h-5 text-amber-300" />
              ) : (
                <Award className="w-5 h-5 text-[#F3D97E]" />
              )}
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-widest text-[#D4AF37]">
                {isIbLocked ? 'IB VERIFICATION GATE' : 'UPGRADE MEMBERSHIP'}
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
          <div className="rounded-2xl bg-amber-500/10 border border-amber-500/35 p-3.5 text-xs text-amber-200 space-y-1.5">
            <div className="font-bold">
              {lang === 'id' ? 'Akun IB Belum Terverifikasi' : 'IB Account Not Verified'}
            </div>
            <p className="text-[11px] leading-relaxed">
              {lang === 'id'
                ? 'Fitur member hanya terbuka setelah Anda memiliki minimal 1 akun trading Exness atau HFM yang terverifikasi di bawah jaringan IB Admin Juragan FX.'
                : 'Member features unlock only after verifying at least one Exness or HFM trading account under Admin IB.'}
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
                <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${tierAccentClasses(gate.minTier)}`}>
                  {gate.minTierName}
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
                  <span className="text-amber-300 font-semibold">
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

        <div className="flex gap-2 pt-1">
          {isIbLocked ? (
            <button
              onClick={() => {
                onClose();
                onNavigate('onboarding');
              }}
              className="flex-1 h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs"
            >
              Aktifkan Keanggotaan IB
            </button>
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
