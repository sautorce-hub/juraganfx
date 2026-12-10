import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  HelpCircle,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wallet,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import type { IbVerificationStatus } from '../../lib/featureGates.ts';
import type { Lang } from '../../lib/i18n.ts';
import { hapticTap, openExternalUrl } from '../../lib/telegram.ts';
import type { FeatureAccessSnapshot, MiniAppView } from './types.ts';

interface OnboardingBroker {
  id: number;
  code: string;
  name: string;
  descriptionId: string;
  descriptionEn: string;
  officialUrl: string;
  ibLink: string;
  licensingInfo: string;
  registrationStepsId: string[];
  registrationStepsEn: string[];
  linkingStepsId: string[];
  linkingStepsEn: string[];
  termsText: string;
  accountTypes: Array<{
    id: number;
    name: string;
    platform: string;
    minDeposit: string;
    spreadInfo: string;
    commissionInfo: string;
    rebateRate: string;
    rebateModel: string;
  }>;
}

interface OnboardingAccountRow {
  id: number;
  brokerId: number;
  brokerCode: string;
  brokerName: string;
  accountNumber: string;
  platform: 'MT4' | 'MT5';
  accountTypeName: string;
  accountCurrency: string;
  status: 'pending' | 'verified' | 'rejected' | 'revoked';
  partnerNetworkVerified: boolean;
  verificationSource?: string | null;
  verificationProof?: string | null;
  verificationNote?: string | null;
  rejectedReason?: string | null;
  revokedReason?: string | null;
  verifiedAt?: string | null;
}

interface OnboardingPayload {
  featureAccess: FeatureAccessSnapshot;
  ibStatus: IbVerificationStatus;
  ibVerified: boolean;
  ibStatusReason: string | null;
  ibVerifiedAt: string | null;
  hasEarnedBalance: boolean;
  availableBalanceUsd: number;
  reservedBalanceUsd: number;
  telegramSupportHandle: string;
  brokers: OnboardingBroker[];
  accounts: OnboardingAccountRow[];
}

type OnboardingChoice =
  | 'overview'
  | 'daftar_exness'
  | 'daftar_hfm'
  | 'sudah_punya'
  | 'pindah_ib'
  | 'verifikasi_akun';

export function formatIbStatusReason(reason: string | null | undefined, lang: Lang): string {
  if (!reason) {
    return lang === 'id'
      ? 'Opsional: hubungkan akun trading Exness/HFM untuk membuka fitur rebate, cashback, dan statistik volume lot.'
      : 'Optional: link an Exness/HFM trading account to unlock broker rebates, cashback, and lot volume stats.';
  }
  const normalized = reason.trim().toLowerCase();
  if (
    normalized.startsWith('legacy audit') ||
    normalized.includes('akun trading ib belum terverifikasi')
  ) {
    return lang === 'id'
      ? 'Akun trading broker belum terverifikasi. Hubungkan akun trading hanya jika ingin mengklaim rebate & cashback broker.'
      : 'Broker trading account not verified yet. Link a trading account when you want broker rebates & cashback.';
  }
  return reason;
}

export function getIbStatusBadge(status: IbVerificationStatus, lang: Lang) {
  switch (status) {
    case 'verified':
      return {
        label: lang === 'id' ? 'IB: Terverifikasi' : 'IB: Verified',
        sub: lang === 'id' ? 'Akun Trading Terhubung' : 'Trading Account Connected',
        cls: 'bg-[#10B981]/15 border-[#10B981]/35 text-[#10B981]',
        icon: ShieldCheck,
      };
    case 'pending':
      return {
        label: lang === 'id' ? 'IB: Menunggu' : 'IB: Pending',
        sub: lang === 'id' ? 'Menunggu Verifikasi Broker' : 'Broker Verification Pending',
        cls: 'bg-[#D4AF37]/12 border-[#D4AF37]/35 text-[#E5C76B]',
        icon: Clock,
      };
    case 'rejected':
      return {
        label: lang === 'id' ? 'IB: Ditolak' : 'IB: Rejected',
        sub: lang === 'id' ? 'Verifikasi Broker Ditolak' : 'Broker Verification Rejected',
        cls: 'bg-slate-800/90 border-slate-600/80 text-[#CBD5E1]',
        icon: XCircle,
      };
    case 'revoked':
      return {
        label: lang === 'id' ? 'IB: Nonaktif' : 'IB: Revoked',
        sub: lang === 'id' ? 'Afiliasi Broker Nonaktif' : 'Broker Affiliation Inactive',
        cls: 'bg-[#1A1612] border-[#B89B5E]/35 text-[#D4B475]',
        icon: ShieldAlert,
      };
    default:
      return {
        label: lang === 'id' ? 'IB: Belum Terverifikasi' : 'IB: Unverified',
        sub:
          lang === 'id'
            ? 'Opsional — wajib hanya untuk fitur rebate, cashback & statistik broker.'
            : 'Optional — required only for broker rebates, cashback & account stats.',
        cls: 'bg-[#111827] border-[#D4AF37]/25 text-[#CBD5E1]',
        icon: AlertTriangle,
      };
  }
}

export function IbOnboardingView({
  lang,
  isDevPreview,
  onNavigate,
  onVerifiedRefresh,
}: {
  lang: Lang;
  isDevPreview?: boolean;
  onNavigate: (view: MiniAppView) => void;
  onVerifiedRefresh: () => Promise<void> | void;
}) {
  const [payload, setPayload] = useState<OnboardingPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeChoice, setActiveChoice] = useState<OnboardingChoice>('overview');
  const detailRef = useRef<HTMLDivElement>(null);
  const isFirstChoiceRender = useRef(true);
  useEffect(() => {
    if (isFirstChoiceRender.current) {
      isFirstChoiceRender.current = false;
      return;
    }
    if (activeChoice === 'overview') return;
    const timer = window.setTimeout(() => {
      detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [activeChoice]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Verification form state
  const [brokerId, setBrokerId] = useState<number>(0);
  const [accountNumber, setAccountNumber] = useState('');
  const [platform, setPlatform] = useState<'MT4' | 'MT5'>('MT5');
  const [accountTypeName, setAccountTypeName] = useState('Standard');
  const [accountCurrency, setAccountCurrency] = useState<'USD' | 'EUR' | 'USC' | 'IDR'>('USD');
  const [submitting, setSubmitting] = useState(false);
  const [submitBanner, setSubmitBanner] = useState<{ ok: boolean; text: string } | null>(null);

  const loadOnboarding = async () => {
    setLoading(true);
    try {
      const data = await apiRequest<OnboardingPayload>('/api/ib/onboarding');
      setPayload(data);
      if (data.brokers.length > 0 && brokerId === 0) {
        setBrokerId(data.brokers[0].id);
        const firstType = data.brokers[0].accountTypes[0];
        if (firstType) {
          setAccountTypeName(firstType.name);
        }
      }
    } catch {
      // Handled silently on empty initial view
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOnboarding();
  }, []);

  const exnessBroker = payload?.brokers.find((b) => b.code.toLowerCase() === 'exness');
  const hfmBroker = payload?.brokers.find((b) => b.code.toLowerCase() === 'hfm');
  const selectedBroker = payload?.brokers.find((b) => b.id === brokerId) || payload?.brokers[0];

  const handleCopy = async (id: string, value: string) => {
    hapticTap();
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const openVerificationForBroker = (targetBrokerId?: number) => {
    hapticTap();
    if (targetBrokerId) {
      setBrokerId(targetBrokerId);
      const b = payload?.brokers.find((item) => item.id === targetBrokerId);
      if (b?.accountTypes[0]) {
        setAccountTypeName(b.accountTypes[0].name);
      }
    }
    setActiveChoice('verifikasi_akun');
  };

  const handleSubmitAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDevPreview) {
      setSubmitBanner({
        ok: false,
        text:
          lang === 'id'
            ? 'Mode preview tidak dapat mengirim akun trading nyata. Buka via Telegram untuk aktivasi IB.'
            : 'Preview mode cannot submit real trading accounts. Open via Telegram for IB activation.',
      });
      return;
    }
    if (!brokerId || !accountNumber.trim()) return;
    setSubmitting(true);
    setSubmitBanner(null);
    hapticTap();
    try {
      const matchedType = selectedBroker?.accountTypes.find((t) => t.name === accountTypeName);
      const res = await apiRequest<{
        account: OnboardingAccountRow;
        ibStatus: IbVerificationStatus;
        membershipTier: string | null;
      }>('/api/trading-accounts', {
        method: 'POST',
        body: JSON.stringify({
          brokerId,
          accountNumber: accountNumber.trim(),
          platform,
          accountTypeId: matchedType?.id,
          accountTypeName,
          accountCurrency,
        }),
      });

      if (res.account.status === 'verified') {
        setSubmitBanner({
          ok: true,
          text:
            lang === 'id'
              ? `Akun ${res.account.accountNumber} terverifikasi langsung di bawah IB Admin Juragan FX! Keanggotaan Bronze Anda kini aktif.`
              : `Account ${res.account.accountNumber} verified under Juragan FX IB! Your Bronze membership is now active.`,
        });
      } else if (res.account.status === 'rejected') {
        setSubmitBanner({
          ok: false,
          text:
            res.account.rejectedReason ||
            (lang === 'id'
              ? 'Akun belum terdeteksi di bawah jaringan IB Admin Juragan FX.'
              : 'Account is not under Juragan FX IB network yet.'),
        });
      } else {
        setSubmitBanner({
          ok: true,
          text:
            lang === 'id'
              ? `Pengajuan akun ${res.account.accountNumber} berstatus Pending untuk pemeriksaan manual Admin bersama bukti partnership.`
              : `Account ${res.account.accountNumber} submitted (Pending manual Admin IB verification with proof).`,
        });
      }
      setAccountNumber('');
      await Promise.all([loadOnboarding(), Promise.resolve(onVerifiedRefresh())]);
    } catch (err) {
      const apiErr = err as ApiError;
      setSubmitBanner({
        ok: false,
        text: apiErr.message || (lang === 'id' ? 'Gagal mengajukan akun trading.' : 'Failed to submit account.'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const ibStatus: IbVerificationStatus = payload?.ibStatus || 'unverified';
  const badge = getIbStatusBadge(ibStatus, lang);
  const StatusIcon = badge.icon;

  return (
    <div className="px-4 py-4 space-y-4">
      {/* Premium Dark & Gold Onboarding Hero */}
      <div className="jfx-glass-gold rounded-3xl p-5 border border-[#D4AF37]/40 space-y-3 relative overflow-hidden">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-widest text-[#F3D97E] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>JURAGAN FX PARTNER ACCESS</span>
            </div>
            <h1 className="font-display text-xl font-extrabold text-[#F8FAFC] mt-1 leading-tight">
              Aktifkan Keanggotaan Juragan FX
            </h1>
            <p className="text-xs text-[#CBD5E1] mt-1 leading-relaxed">
              {lang === 'id'
                ? 'Tautkan minimal satu akun trading Exness atau HFM di bawah IB resmi Admin Juragan FX untuk mengaktifkan membership Bronze, cashback rebate, sinyal, VIP Club, dan seluruh fitur member.'
                : 'Verify at least one Exness or HFM trading account under Juragan FX IB to unlock Bronze membership, rebates, signals, VIP Club, and member tools.'}
            </p>
          </div>
          <button
            onClick={() => void loadOnboarding()}
            aria-label="Refresh IB status"
            className="p-2 rounded-xl bg-[#080D15]/70 border border-slate-700/80 text-[#94A3B8] hover:text-[#F3D97E]"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* IB Status Row */}
        <div className="rounded-2xl bg-[#080D15]/80 border border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold ${badge.cls}`}>
              <StatusIcon className="w-3.5 h-3.5" />
              <span>{badge.label}</span>
            </span>
            <span className="text-xs text-[#94A3B8]">{badge.sub}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                { key: 'unverified', label: lang === 'id' ? 'Belum Aktif' : 'Not Active' },
                { key: 'pending', label: 'Pending' },
                { key: 'verified', label: 'Verified' },
                { key: 'rejected', label: 'Rejected' },
                { key: 'revoked', label: 'Revoked' },
              ] as const
            ).map((s) => {
              const active = s.key === ibStatus;
              return (
                <span
                  key={s.key}
                  className={`text-[10px] px-2 py-0.5 rounded-md border ${
                    active
                      ? 'border-[#D4AF37] bg-[#D4AF37]/20 text-[#F3D97E] font-bold'
                      : 'border-slate-800 text-slate-500'
                  }`}
                >
                  {s.label}
                </span>
              );
            })}
          </div>
        </div>

        {payload?.ibStatusReason && (
          <div className="text-[11px] text-[#CBD5E1] bg-[#080D15]/60 rounded-xl px-3 py-2 border border-slate-800/80">
            {formatIbStatusReason(payload.ibStatusReason, lang)}
          </div>
        )}

        {payload?.hasEarnedBalance && !payload.ibVerified && (
          <div className="rounded-2xl bg-emerald-950/35 border border-emerald-500/35 p-3 flex items-center justify-between gap-3">
            <div className="flex items-start gap-2 text-xs text-emerald-200">
              <Wallet className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  {lang === 'id' ? 'Hak Saldo Sah Tetap Terjaga' : 'Earned Balance Protected'}
                </div>
                <p className="text-[11px] text-emerald-300/90 mt-0.5">
                  {lang === 'id'
                    ? `Anda memiliki saldo tersedia $${payload.availableBalanceUsd.toFixed(2)} yang tetap dapat ditarik atau diselesaikan bersama Admin.`
                    : `Your $${payload.availableBalanceUsd.toFixed(2)} available balance remains withdrawable or can be settled by Admin.`}
                </p>
              </div>
            </div>
            <button
              onClick={() => onNavigate('wallet')}
              className="px-3 py-2 rounded-xl bg-emerald-500 text-[#070B12] text-[11px] font-bold shrink-0"
            >
              {lang === 'id' ? 'Buka Dompet' : 'Open Wallet'}
            </button>
          </div>
        )}
      </div>

      {/* 6 Mandatory Onboarding Options */}
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
          {lang === 'id' ? 'Pilih Jalur Aktivasi IB' : 'Choose IB Activation Path'}
        </div>
        <p className="-mt-1 text-[11px] text-[#94A3B8]">
          {lang === 'id'
            ? 'Ketuk salah satu kartu di bawah — panduan dan link-nya akan tampil di bawah.'
            : 'Tap a card below — its guide and link panel appears underneath.'}
        </p>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={() => {
              hapticTap();
              setActiveChoice('daftar_exness');
            }}
            className={`text-left rounded-2xl p-3.5 border transition-all min-h-[76px] active:scale-[0.97] cursor-pointer ${
              activeChoice === 'daftar_exness'
                ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#F8FAFC]'
                : 'bg-[#111827] border-slate-800 hover:border-[#D4AF37]/40 text-[#F8FAFC]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#D4AF37]">BROKER 01</div>
              {activeChoice === 'daftar_exness' ? (
                <CheckCircle2 className="w-4 h-4 text-[#D4AF37] shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
              )}
            </div>
            <div className="text-xs font-bold mt-0.5">Daftar Exness</div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">Akun baru via link IB resmi</div>
          </button>

          <button
            onClick={() => {
              hapticTap();
              setActiveChoice('daftar_hfm');
            }}
            className={`text-left rounded-2xl p-3.5 border transition-all min-h-[76px] active:scale-[0.97] cursor-pointer ${
              activeChoice === 'daftar_hfm'
                ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#F8FAFC]'
                : 'bg-[#111827] border-slate-800 hover:border-[#D4AF37]/40 text-[#F8FAFC]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#D4AF37]">BROKER 02</div>
              {activeChoice === 'daftar_hfm' ? (
                <CheckCircle2 className="w-4 h-4 text-[#D4AF37] shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
              )}
            </div>
            <div className="text-xs font-bold mt-0.5">Daftar HFM</div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">Akun baru via partner IB</div>
          </button>

          <button
            onClick={() => {
              openVerificationForBroker(selectedBroker?.id);
              setActiveChoice('sudah_punya');
            }}
            className={`text-left rounded-2xl p-3.5 border transition-all min-h-[76px] active:scale-[0.97] cursor-pointer ${
              activeChoice === 'sudah_punya'
                ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#F8FAFC]'
                : 'bg-[#111827] border-slate-800 hover:border-[#D4AF37]/40 text-[#F8FAFC]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">EXISTING</div>
              {activeChoice === 'sudah_punya' ? (
                <CheckCircle2 className="w-4 h-4 text-[#D4AF37] shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
              )}
            </div>
            <div className="text-xs font-bold mt-0.5">Sudah memiliki akun trading</div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">Klaim & cek afiliasi IB</div>
          </button>

          <button
            onClick={() => {
              hapticTap();
              setActiveChoice('pindah_ib');
            }}
            className={`text-left rounded-2xl p-3.5 border transition-all min-h-[76px] active:scale-[0.97] cursor-pointer ${
              activeChoice === 'pindah_ib'
                ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#F8FAFC]'
                : 'bg-[#111827] border-slate-800 hover:border-[#D4AF37]/40 text-[#F8FAFC]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">TRANSFER</div>
              {activeChoice === 'pindah_ib' ? (
                <CheckCircle2 className="w-4 h-4 text-[#D4AF37] shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
              )}
            </div>
            <div className="text-xs font-bold mt-0.5">Pindah IB</div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">Panduan pindah ke IB Admin</div>
          </button>

          <button
            onClick={() => openVerificationForBroker(selectedBroker?.id)}
            className={`text-left rounded-2xl p-3.5 border transition-all min-h-[76px] active:scale-[0.97] cursor-pointer ${
              activeChoice === 'verifikasi_akun'
                ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#F8FAFC]'
                : 'bg-[#111827] border-slate-800 hover:border-[#D4AF37]/40 text-[#F8FAFC]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#F3D97E]">VERIFY</div>
              {activeChoice === 'verifikasi_akun' ? (
                <CheckCircle2 className="w-4 h-4 text-[#D4AF37] shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
              )}
            </div>
            <div className="text-xs font-bold mt-0.5">Verifikasi akun trading</div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">Kirim nomor akun MT4/MT5</div>
          </button>

          <button
            onClick={() => {
              hapticTap();
              onNavigate('support');
            }}
            className="text-left rounded-2xl p-3.5 border bg-[#111827] border-slate-800 hover:border-[#D4AF37]/40 text-[#F8FAFC] min-h-[76px] transition-all active:scale-[0.97] cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-sky-400">HELP DESK</div>
              <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
            </div>
            <div className="text-xs font-bold mt-0.5">Hubungi Admin</div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">
              {payload?.telegramSupportHandle || '@JuraganFXSupport'}
            </div>
          </button>
        </div>
      </div>

      {/* Dynamic Detail Panels for Daftar Exness / HFM / Pindah IB */}
      <div ref={detailRef} className="scroll-mt-24">
      {(activeChoice === 'daftar_exness' || activeChoice === 'daftar_hfm') && (() => {
        const broker = activeChoice === 'daftar_exness' ? exnessBroker : hfmBroker;
        if (!broker) return null;
        const steps = lang === 'id' ? broker.registrationStepsId : broker.registrationStepsEn;
        return (
          <div className="rounded-2xl bg-[#111827] border border-[#D4AF37]/40 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display font-bold text-sm text-[#F8FAFC]">
                  Daftar {broker.name} di Bawah IB Juragan FX
                </h2>
                <p className="text-[11px] text-[#94A3B8] mt-0.5">{broker.licensingInfo}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  hapticTap();
                  openExternalUrl(broker.ibLink);
                }}
                className="px-3 py-2 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer active:scale-[0.97] transition-all"
              >
                <span>Buka Link IB</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="rounded-xl bg-[#080D15] border border-slate-800 p-2.5 flex items-center justify-between gap-2">
              <span className="font-mono-num text-[11px] text-[#F3D97E] truncate">{broker.ibLink}</span>
              <button
                onClick={() => void handleCopy(broker.code, broker.ibLink)}
                className="px-2.5 py-1 rounded-lg bg-[#17212F] text-[#CBD5E1] text-[10px] font-semibold inline-flex items-center gap-1 shrink-0"
              >
                <Copy className="w-3 h-3" />
                <span>{copiedId === broker.code ? 'Tersalin' : 'Salin Link'}</span>
              </button>
            </div>

            <ol className="space-y-1.5 text-[11px] text-[#CBD5E1] list-decimal list-inside">
              {steps.map((st, idx) => (
                <li key={idx}>{st}</li>
              ))}
            </ol>

            <button
              onClick={() => openVerificationForBroker(broker.id)}
              className="w-full py-2.5 rounded-xl bg-[#D4AF37]/20 border border-[#D4AF37]/50 text-[#F3D97E] font-bold inline-flex items-center justify-center gap-1.5"
            >
              <span>Saya Sudah Daftar — Verifikasi Akun {broker.name}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })()}

      {activeChoice === 'pindah_ib' && (
        <div className="rounded-2xl bg-[#111827] border border-amber-500/40 p-4 space-y-3 text-xs">
          <div className="flex items-center gap-2 text-amber-300 font-bold text-sm">
            <HelpCircle className="w-4 h-4" />
            <span>Panduan Pindah IB (Partner Change) ke Juragan FX</span>
          </div>
          <div className="space-y-2.5 text-[11px] text-[#CBD5E1]">
            <div className="rounded-xl bg-[#080D15] border border-slate-800 p-3 space-y-1">
              <div className="font-bold text-[#F3D97E]">1. Exness (Change Partner)</div>
              <p>Buka Live Chat Support di Personal Area Exness, ajukan permintaan Change Partner menggunakan link partner Juragan FX. Setelah disetujui, buat akun trading baru di Personal Area Anda lalu kirim nomor akun baru di form Verifikasi.</p>
              {exnessBroker && (
                <button
                  onClick={() => void handleCopy('exness-move', exnessBroker.ibLink)}
                  className="mt-1 px-2.5 py-1 rounded-lg bg-[#17212F] text-[#F3D97E] text-[10px] font-semibold inline-flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  <span>{copiedId === 'exness-move' ? 'Link Exness Tersalin' : `Salin Link Exness (${exnessBroker.ibLink})`}</span>
                </button>
              )}
            </div>

            <div className="rounded-xl bg-[#080D15] border border-slate-800 p-3 space-y-1">
              <div className="font-bold text-[#F3D97E]">2. HFM / HotForex (IB Transfer)</div>
              <p>Kirim email dari alamat terdaftar HFM Anda atau buka Live Chat MyHF dan minta pemindahan akun ke IB Admin Juragan FX. Jika disetujui atau setelah membuka akun tambahan di bawah link partner, ajukan nomor akun pada form Verifikasi.</p>
              {hfmBroker && (
                <button
                  onClick={() => void handleCopy('hfm-move', hfmBroker.ibLink)}
                  className="mt-1 px-2.5 py-1 rounded-lg bg-[#17212F] text-[#F3D97E] text-[10px] font-semibold inline-flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  <span>{copiedId === 'hfm-move' ? 'Link HFM Tersalin' : `Salin Link HFM (${hfmBroker.ibLink})`}</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex gap-2">
            <button
              onClick={() => openVerificationForBroker(selectedBroker?.id)}
              className="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold"
            >
              Verifikasi Akun Sekarang
            </button>
            <button
              onClick={() => onNavigate('support')}
              className="px-4 py-2.5 rounded-xl bg-[#17212F] border border-slate-700 text-[#F8FAFC] font-semibold inline-flex items-center gap-1"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Bantuan Admin</span>
            </button>
          </div>
        </div>
      )}

      {/* Account Verification Submission Form (Always accessible via Verifikasi / Sudah Punya Akun, and shown by default if not verified) */}
      {(activeChoice === 'verifikasi_akun' || activeChoice === 'sudah_punya' || activeChoice === 'overview') && (
        <form onSubmit={handleSubmitAccount} className="rounded-2xl bg-[#111827] border border-slate-800 p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-display font-bold text-sm text-[#F8FAFC]">
                Verifikasi Akun Trading IB
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-0.5">
                {lang === 'id'
                  ? 'Sistem memverifikasi afiliasi akun secara server-side melalui data partner broker atau pemeriksaan manual Admin dengan bukti valid.'
                  : 'Affiliation is verified server-side against broker partner data or via Admin manual review with valid proof.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Broker Partner</label>
              <select
                value={brokerId}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  setBrokerId(id);
                  const b = payload?.brokers.find((item) => item.id === id);
                  if (b?.accountTypes[0]) setAccountTypeName(b.accountTypes[0].name);
                }}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-xs text-[#F8FAFC]"
              >
                {(payload?.brokers || []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">
                {lang === 'id' ? 'Nomor Akun Trading (MT4/MT5)' : 'Trading Account Number'}
              </label>
              <input
                required
                minLength={4}
                maxLength={32}
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                placeholder="Contoh: 12345678"
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-xs font-mono-num text-[#F8FAFC]"
              />
            </div>

            <div>
              <label className="block text-[11px] text-[#94A3B8] mb-1">Platform</label>
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as 'MT4' | 'MT5')}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-xs text-[#F8FAFC]"
              >
                <option value="MT5">MetaTrader 5 (MT5)</option>
                <option value="MT4">MetaTrader 4 (MT4)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">Tipe Akun</label>
                <select
                  value={accountTypeName}
                  onChange={(e) => setAccountTypeName(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-2.5 py-2.5 text-xs text-[#F8FAFC]"
                >
                  {(selectedBroker?.accountTypes || [{ name: 'Standard' }]).map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">Mata Uang</label>
                <select
                  value={accountCurrency}
                  onChange={(e) => setAccountCurrency(e.target.value as 'USD' | 'EUR' | 'USC' | 'IDR')}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-2.5 py-2.5 text-xs text-[#F8FAFC]"
                >
                  <option value="USD">USD</option>
                  <option value="USC">USC (Cent)</option>
                  <option value="EUR">EUR</option>
                  <option value="IDR">IDR</option>
                </select>
              </div>
            </div>
          </div>

          {submitBanner && (
            <div
              className={`rounded-xl px-3 py-2.5 text-[11px] border ${
                submitBanner.ok
                  ? 'bg-[#10B981]/10 border-[#10B981]/40 text-[#10B981]'
                  : 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#EF4444]'
              }`}
            >
              {submitBanner.text}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !accountNumber.trim()}
            className="w-full h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B6891B] text-[#070B12] font-bold text-xs disabled:opacity-50"
          >
            {submitting
              ? lang === 'id'
                ? 'Memeriksa Afiliasi IB...'
                : 'Verifying IB Affiliation...'
              : lang === 'id'
              ? 'Verifikasi Akun Trading Sekarang'
              : 'Verify Trading Account Now'}
          </button>
        </form>
      )}
      </div>

      {/* User's Trading Accounts & Audit Status */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
            {lang === 'id' ? 'Status Pengajuan Akun Anda' : 'Your Submitted Trading Accounts'}
          </div>
          <button
            onClick={() => onNavigate('brokers')}
            className="text-[11px] text-[#D4AF37] font-semibold"
          >
            {lang === 'id' ? 'Detail Broker' : 'Broker Details'}
          </button>
        </div>

        {(payload?.accounts || []).length === 0 ? (
          <div className="rounded-2xl bg-[#111827] border border-slate-800 p-4 text-xs text-[#94A3B8]">
            {lang === 'id'
              ? 'Belum ada akun trading diajukan. Daftarkan akun Exness/HFM via link IB atau verifikasi nomor akun Anda di atas.'
              : 'No trading accounts submitted yet.'}
          </div>
        ) : (
          <div className="space-y-2">
            {(payload?.accounts || []).map((acc) => {
              const st = getIbStatusBadge(acc.status, lang);
              return (
                <div
                  key={acc.id}
                  className="rounded-2xl bg-[#111827] border border-slate-800 p-3.5 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-[#F8FAFC]">{acc.brokerName}</span>
                      <span className="text-[#94A3B8]"> · {acc.platform} · {acc.accountTypeName}</span>
                      <div className="font-mono-num text-[#F3D97E] font-bold mt-0.5">
                        #{acc.accountNumber} ({acc.accountCurrency})
                      </div>
                    </div>
                    <span className={`px-2.5 py-1 rounded-lg border text-[10px] font-bold ${st.cls}`}>
                      {st.label}
                    </span>
                  </div>
                  {(acc.rejectedReason || acc.revokedReason || acc.verificationNote) && (
                    <div className="text-[11px] text-[#94A3B8] bg-[#080D15] rounded-xl px-2.5 py-1.5">
                      {acc.revokedReason || acc.rejectedReason || acc.verificationNote}
                    </div>
                  )}
                  {acc.verificationProof && (
                    <div className="text-[10px] text-slate-500">
                      Source: {acc.verificationSource || 'system'} · Proof: {acc.verificationProof}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {payload?.ibVerified && (
        <button
          onClick={() => onNavigate('home')}
          className="w-full h-11 rounded-xl bg-[#10B981]/20 border border-[#10B981]/50 text-[#10B981] font-bold text-xs inline-flex items-center justify-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{lang === 'id' ? 'Keanggotaan Aktif — Masuk ke Dashboard' : 'Membership Active — Go to Dashboard'}</span>
        </button>
      )}
    </div>
  );
}
