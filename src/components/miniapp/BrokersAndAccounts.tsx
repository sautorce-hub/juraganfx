import React, { useEffect, useMemo, useState } from 'react';
import { Check, CheckCircle2, Clock, Copy, ExternalLink, Info, Plus, ShieldAlert, X, XCircle } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import {
  DEFAULT_REBATE_CONFIG,
  RebateSystemConfig,
  calculateRebateEstimate,
  FALLBACK_USD_IDR_RATE,
  findSymbolSpec,
  getDefaultPartnerRateUsdPerLot,
  getDefaultSpreadPipsForRule,
  getVipTierRebateRule,
  mergeAccountRulesWithBrokerList,
} from '../../lib/rebateCatalog.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';
import { BrokerLogo } from '../BrandAssets.tsx';
import { DashboardPayload } from './types.ts';

interface TradingAccountRow {
  id: number;
  brokerId: number;
  brokerCode: string;
  brokerName: string;
  accountNumber: string;
  platform: string;
  accountTypeName: string;
  accountCurrency: string;
  status: 'pending' | 'verified' | 'rejected' | 'revoked' | 'suspended' | 'disconnected';
  partnerNetworkVerified: boolean;
  verificationSource?: string | null;
  verificationProof?: string | null;
  verificationNote: string | null;
  rejectedReason?: string | null;
  revokedReason?: string | null;
  registeredAt: string;
}

export function LinkAccountSheet({
  brokers: allBrokers,
  defaultBrokerId,
  lang,
  onClose,
  onSuccess,
  onRefresh,
}: {
  brokers: DashboardPayload['brokers'];
  defaultBrokerId?: number;
  lang: Lang;
  onClose: () => void;
  onSuccess: () => void;
  onRefresh?: () => void;
}) {
  const brokers = allBrokers.filter((b) => b.code.toLowerCase() !== 'hfm');
  const [brokerId, setBrokerId] = useState<number>(defaultBrokerId || brokers[0]?.id || 1);
  const [accountNumber, setAccountNumber] = useState('');
  const [platform, setPlatform] = useState<'MT4' | 'MT5'>('MT5');
  const [accountTypeName, setAccountTypeName] = useState(
    () => (brokers.find((b) => b.id === (defaultBrokerId || brokers[0]?.id)) || brokers[0])?.accountTypes[0]?.name || 'Standard'
  );
  const [accountCurrency, setAccountCurrency] = useState<'USD' | 'EUR' | 'USC' | 'IDR'>('USD');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const selectedBroker = brokers.find((b) => b.id === brokerId) || brokers[0];

  useEffect(() => {
    if (selectedBroker?.accountTypes?.length) {
      const stillValid = selectedBroker.accountTypes.some((t) => t.name === accountTypeName);
      if (!stillValid) {
        setAccountTypeName(selectedBroker.accountTypes[0].name);
      }
    }
  }, [brokerId, selectedBroker, accountTypeName]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');

    const trimmedAccount = accountNumber.trim();
    if (!selectedBroker || !brokerId) {
      hapticResult('error');
      setError(lang === 'id' ? 'Silakan pilih broker terlebih dahulu.' : 'Please select a broker first.');
      return;
    }
    if (!trimmedAccount) {
      hapticResult('error');
      setError(lang === 'id' ? 'Nomor akun trading wajib diisi.' : 'Trading account number is required.');
      return;
    }
    if (trimmedAccount.length < 4 || trimmedAccount.length > 32) {
      hapticResult('error');
      setError(
        lang === 'id'
          ? 'Nomor akun trading harus terdiri dari 4 hingga 32 karakter.'
          : 'Trading account number must be between 4 and 32 characters.'
      );
      return;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(trimmedAccount)) {
      hapticResult('error');
      setError(
        lang === 'id'
          ? 'Nomor akun hanya boleh berisi huruf, angka, tanda hubung (-), atau garis bawah (_).'
          : 'Account number may only contain letters, digits, hyphens (-), or underscores (_).'
      );
      return;
    }
    if (!accountTypeName.trim()) {
      hapticResult('error');
      setError(lang === 'id' ? 'Pilih tipe akun trading.' : 'Please select a trading account type.');
      return;
    }

    setSubmitting(true);
    try {
      const matchedType = selectedBroker.accountTypes.find((t) => t.name === accountTypeName);
      const res = await apiRequest<{ account?: TradingAccountRow; error?: string }>('/api/trading-accounts', {
        method: 'POST',
        body: JSON.stringify({
          brokerId: selectedBroker.id,
          accountNumber: trimmedAccount,
          platform,
          accountTypeId: matchedType?.id,
          accountTypeName: accountTypeName.trim(),
          accountCurrency,
        }),
      });

      if (!res?.account) {
        hapticResult('error');
        setError(
          res?.error ||
            (lang === 'id'
              ? 'Respons server tidak valid saat menautkan akun. Silakan coba lagi.'
              : 'Invalid server response while linking account. Please try again.')
        );
        return;
      }

      if (res.account.status === 'rejected') {
        hapticResult('error');
        setError(
          res.account.rejectedReason ||
            res.account.verificationNote ||
            (lang === 'id'
              ? 'Akun ditolak: nomor akun belum terdeteksi di bawah jaringan IB Juragan FX.'
              : 'Account rejected: account is not detected under the Juragan FX IB network.')
        );
        onRefresh?.();
        return;
      }

      if (res.account.status !== 'verified' && res.account.status !== 'pending') {
        hapticResult('error');
        setError(
          res.account.verificationNote ||
            (lang === 'id'
              ? `Penautan akun gagal dengan status: ${res.account.status}.`
              : `Account linking failed with status: ${res.account.status}.`)
        );
        onRefresh?.();
        return;
      }

      hapticResult('success');
      onSuccess();
    } catch (err) {
      hapticResult('error');
      setError(
        err instanceof Error && err.message
          ? err.message
          : lang === 'id'
          ? 'Gagal menautkan akun trading. Periksa data dan coba lagi.'
          : 'Failed to link trading account. Please check your input and try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center pt-safe">
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-[#17212F] border-t sm:border border-slate-700 p-5 pb-safe-sheet sm:pb-5 space-y-4 max-h-[90dvh] overflow-y-auto">
        <div className="w-10 h-1 bg-slate-600 rounded-full mx-auto sm:hidden" />
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Tautkan Akun Trading' : 'Link Trading Account'}
          </h3>
          <button type="button" onClick={onClose} className="p-2 text-[#94A3B8] hover:text-[#F8FAFC]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs text-[#94A3B8] mb-1">Broker</label>
            <select
              value={brokerId}
              onChange={(e) => setBrokerId(Number(e.target.value))}
              className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
            >
              {brokers.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-[#94A3B8] mb-1">
              {lang === 'id' ? 'Nomor Akun Trading (Login ID)' : 'Trading Account Number (Login ID)'}
            </label>
            <input
              type="text"
              required
              placeholder="e.g. 123456789"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm font-mono-num text-[#F8FAFC]"
            />
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Platform</label>
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as 'MT4' | 'MT5')}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              >
                <option value="MT5">MT5</option>
                <option value="MT4">MT4</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">
                {lang === 'id' ? 'Tipe Akun' : 'Account Type'}
              </label>
              <select
                value={accountTypeName}
                onChange={(e) => setAccountTypeName(e.target.value)}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              >
                {(selectedBroker?.accountTypes || []).map((t) => (
                  <option key={t.id} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Currency</label>
              <select
                value={accountCurrency}
                onChange={(e) => setAccountCurrency(e.target.value as 'USD' | 'EUR' | 'USC' | 'IDR')}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              >
                <option value="USD">USD</option>
                <option value="USC">USC</option>
                <option value="EUR">EUR</option>
                <option value="IDR">IDR</option>
              </select>
            </div>
          </div>

          <div className="rounded-xl bg-[#080D15] border border-slate-800 p-3 text-[11px] text-[#94A3B8]">
            {lang === 'id'
              ? 'Keamanan: Juragan FX tidak pernah meminta password trading atau password investor MT4/MT5 Anda.'
              : 'Security notice: Juragan FX never requests MT4/MT5 trading or investor passwords.'}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/40 px-3 py-2.5 text-xs text-[#FCA5A5] flex items-start gap-2"
            >
              <ShieldAlert className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
              <span className="leading-relaxed">{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full h-11 rounded-xl bg-[#D4AF37] text-[#080D15] text-sm font-bold disabled:opacity-50"
          >
            {submitting
              ? lang === 'id'
                ? 'Mengirim...'
                : 'Submitting...'
              : lang === 'id'
              ? 'Ajukan Verifikasi Akun'
              : 'Submit Account Verification'}
          </button>
        </form>
      </div>
    </div>
  );
}

export function BrokersTab({
  brokers: allBrokers,
  rebateConfig,
  lang,
  onAccountLinked,
}: {
  brokers: DashboardPayload['brokers'];
  rebateConfig?: RebateSystemConfig;
  lang: Lang;
  onAccountLinked: () => void;
}) {
  const brokers = allBrokers.filter((b) => b.code.toLowerCase() !== 'hfm');
  const [selectedCode, setSelectedCode] = useState<string>(brokers[0]?.code || 'exness');
  const [instructionMode, setInstructionMode] = useState<'new' | 'existing'>('new');
  const [linkingBrokerId, setLinkingBrokerId] = useState<number | null>(null);
  const [copiedIbLink, setCopiedIbLink] = useState(false);

  const config = rebateConfig || DEFAULT_REBATE_CONFIG;
  const broker = brokers.find((b) => b.code === selectedCode) || brokers[0];
  const mergedAccounts = useMemo(
    () =>
      broker
        ? mergeAccountRulesWithBrokerList(config, broker.code, broker.accountTypes)
        : [],
    [config, broker]
  );
  if (!broker) return null;

  const copyIbLink = () => {
    if (!broker.ibLink) return;
    navigator.clipboard?.writeText(broker.ibLink).catch(() => {});
    hapticTap();
    setCopiedIbLink(true);
    setTimeout(() => setCopiedIbLink(false), 1800);
  };

  const steps =
    instructionMode === 'new'
      ? lang === 'id'
        ? broker.registrationStepsId
        : broker.registrationStepsEn
      : lang === 'id'
      ? broker.linkingStepsId
      : broker.linkingStepsEn;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 p-1 rounded-xl bg-[#111827] border border-slate-800">
        {brokers.map((b) => (
          <button
            key={b.id}
            onClick={() => {
              hapticTap();
              setSelectedCode(b.code);
            }}
            className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-semibold transition-colors ${
              b.code === broker.code
                ? 'bg-[#D4AF37] text-[#080D15]'
                : 'text-[#94A3B8] hover:text-[#F8FAFC]'
            }`}
          >
            {b.name}
          </button>
        ))}
      </div>

      <div className="rounded-2xl bg-[#17212F] border border-slate-800 p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <BrokerLogo code={broker.code} />
          <a
            href={broker.officialUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC]"
          >
            <span>Website</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <p className="text-sm text-[#94A3B8] leading-relaxed">
          {lang === 'id' ? broker.descriptionId : broker.descriptionEn}
        </p>

        <div className="grid grid-cols-2 gap-3">
          {broker.ibLink ? (
            <a
              href={broker.ibLink}
              target="_blank"
              rel="noopener noreferrer"
              className="h-11 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <span>{lang === 'id' ? 'Buka Akun Baru' : 'Open Account'}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          ) : (
            <div className="h-11 rounded-xl bg-[#080D15] border border-slate-700 text-[#94A3B8] text-[11px] flex items-center justify-center px-2 text-center">
              {lang === 'id' ? 'Link partner belum dikonfigurasi admin' : 'Partner link pending admin setup'}
            </div>
          )}
          <button
            onClick={() => {
              hapticTap();
              setLinkingBrokerId(broker.id);
            }}
            className="h-11 rounded-xl bg-[#080D15] border border-[#D4AF37]/60 text-[#D4AF37] text-xs font-bold flex items-center justify-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'id' ? 'Tautkan Akun' : 'Link Account'}</span>
          </button>
        </div>

        {broker.ibLink && (
          <div className="rounded-xl bg-[#080D15] border border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] uppercase tracking-wide text-[#94A3B8]">
                {lang === 'id' ? 'Link Referral Partner Resmi' : 'Official Partner Referral Link'}
              </div>
              <div className="text-xs font-mono-num text-[#F8FAFC] truncate mt-0.5">{broker.ibLink}</div>
            </div>
            <button
              onClick={copyIbLink}
              className="px-2.5 py-1.5 rounded-lg bg-[#17212F] border border-slate-700 text-[11px] font-medium text-[#D4AF37] flex items-center gap-1 shrink-0"
            >
              {copiedIbLink ? <Check className="w-3.5 h-3.5 text-[#10B981]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedIbLink ? (lang === 'id' ? 'Disalin' : 'Copied') : (lang === 'id' ? 'Salin' : 'Copy')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Account Types & Dual-Scheme Rebate Rates */}
      <div className="rounded-2xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">
            {lang === 'id' ? 'Tipe Akun & Estimasi Komisi' : 'Account Types & Commission Estimates'}
          </h3>
          <span className="text-[11px] font-mono-num text-[#D4AF37]">
            {lang === 'id'
              ? `Share ${getVipTierRebateRule(config, 'bronze').baseRebatePct}%–${getVipTierRebateRule(config, 'diamond').baseRebatePct}% (Maks ${config.maxTotalPayoutPct}%)`
              : `Share ${getVipTierRebateRule(config, 'bronze').baseRebatePct}%–${getVipTierRebateRule(config, 'diamond').baseRebatePct}% (Max ${config.maxTotalPayoutPct}%)`}
          </span>
        </div>
        <div className="divide-y divide-slate-800">
          {mergedAccounts.map((t) => {
            const rule = t.commissionRule;
            const syms = ['XAUUSD', 'EURUSD'];
            return (
              <div key={rule.accountTypeKey} className="py-3 space-y-2 text-xs">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold text-[#F8FAFC]">{t.name}</div>
                    <div className="text-[#94A3B8] mt-0.5">
                      {t.platform} · Min {t.minDeposit} · {t.spreadInfo}
                    </div>
                  </div>
                  <div className="text-right font-mono-num font-bold text-[#D4AF37] shrink-0">
                    {rule.defaultScheme === 'fixed_per_lot'
                      ? lang === 'id'
                        ? 'Komisi Tetap $/Lot'
                        : 'Fixed $/Lot'
                      : `${rule.partnerSpreadSharePct}% Spread Share`}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#080D15] border border-slate-800/80 p-2.5 text-[11px]">
                  {syms.map((symCode) => {
                    const sym = findSymbolSpec(symCode, config.symbols);
                    const partnerFixed = getDefaultPartnerRateUsdPerLot(rule, sym.code);
                    const spreadPips = getDefaultSpreadPipsForRule(rule, sym);
                    const est = calculateRebateEstimate({
                      scheme: rule.defaultScheme,
                      lots: 1,
                      fixedPartnerRateUsdPerLot: partnerFixed,
                      typicalSpreadPips: spreadPips,
                      pipValueUsdPerLot: sym.pipValueUsdPerLot,
                      partnerSpreadSharePct: rule.partnerSpreadSharePct,
                      baseMemberSharePct: config.baseMemberSharePct,
                      maxTotalPayoutPct: config.maxTotalPayoutPct,
                      usdIdrRate: FALLBACK_USD_IDR_RATE,
                      isCentAccount: rule.isCentAccount,
                    });
                    return (
                      <div key={symCode} className="flex items-center justify-between gap-2">
                        <span className="text-[#94A3B8] font-mono-num">{sym.code}</span>
                        <span className="font-mono-num text-[#F8FAFC]">
                          {rule.defaultScheme === 'fixed_per_lot'
                            ? `Mitra $${partnerFixed.toFixed(2)} → ~$${est.memberCashbackPerLotUsd.toFixed(2)}`
                            : `${rule.partnerSpreadSharePct}% → ~$${est.memberCashbackPerLotUsd.toFixed(2)}/lot`}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex items-start gap-2 pt-2 border-t border-slate-800 text-[11px] text-[#94A3B8]">
          <Info className="w-3.5 h-3.5 text-[#D4AF37] shrink-0 mt-0.5" />
          <span>
            {lang === 'id'
              ? 'Angka di atas adalah estimasi simulasi level awal. Cashback aktual bergantung pada jenis akun, simbol, level mitra, dan laporan komisi broker.'
              : 'Rates shown are initial-level simulated estimates. Actual cashback depends on account type, symbol, partner tier, and verified broker reports.'}
          </span>
        </div>
      </div>

      {/* Step-by-step instructions */}
      <div className="rounded-2xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setInstructionMode('new')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
              instructionMode === 'new' ? 'bg-[#D4AF37]/20 text-[#D4AF37]' : 'text-[#94A3B8]'
            }`}
          >
            {lang === 'id' ? 'Daftar Akun Baru' : 'New Account'}
          </button>
          <button
            onClick={() => setInstructionMode('existing')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
              instructionMode === 'existing' ? 'bg-[#D4AF37]/20 text-[#D4AF37]' : 'text-[#94A3B8]'
            }`}
          >
            {lang === 'id' ? 'Tautkan Akun Lama' : 'Link Existing'}
          </button>
        </div>

        <ol className="space-y-2.5 text-xs text-[#94A3B8]">
          {steps.map((s, idx) => (
            <li key={idx} className="flex items-start gap-2.5">
              <span className="w-5 h-5 rounded-full bg-[#080D15] border border-slate-700 text-[#D4AF37] font-mono-num text-[11px] flex items-center justify-center shrink-0">
                {idx + 1}
              </span>
              <span className="leading-relaxed text-[#F8FAFC]/90">{s}</span>
            </li>
          ))}
        </ol>

        <div className="pt-3 border-t border-slate-800 text-[11px] text-[#94A3B8] space-y-1">
          <div>{broker.termsText}</div>
          <div>{broker.licensingInfo}</div>
        </div>
      </div>

      {linkingBrokerId !== null && (
        <LinkAccountSheet
          brokers={brokers}
          defaultBrokerId={linkingBrokerId}
          lang={lang}
          onClose={() => setLinkingBrokerId(null)}
          onRefresh={onAccountLinked}
          onSuccess={() => {
            setLinkingBrokerId(null);
            onAccountLinked();
          }}
        />
      )}
    </div>
  );
}

export function TradingAccountsView({
  brokers: allBrokers,
  lang,
  onChanged,
}: {
  brokers: DashboardPayload['brokers'];
  lang: Lang;
  onChanged: () => void;
}) {
  const brokers = allBrokers.filter((b) => b.code.toLowerCase() !== 'hfm');
  const [accounts, setAccounts] = useState<TradingAccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ accounts: TradingAccountRow[] }>('/api/trading-accounts');
      setAccounts(res.accounts);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const renderStatus = (status: TradingAccountRow['status']) => {
    if (status === 'verified') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#10B981]">
          <CheckCircle2 className="w-3.5 h-3.5" /> Verified
        </span>
      );
    }
    if (status === 'pending') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#D4AF37]">
          <Clock className="w-3.5 h-3.5" /> Pending
        </span>
      );
    }
    if (status === 'rejected') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#EF4444]">
          <XCircle className="w-3.5 h-3.5" /> Rejected
        </span>
      );
    }
    if (status === 'revoked') {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#D4B475]">
          <ShieldAlert className="w-3.5 h-3.5" /> Revoked
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#94A3B8]">
        <ShieldAlert className="w-3.5 h-3.5" /> {status}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold text-[#F8FAFC]">
          {lang === 'id' ? 'Akun Trading Terdaftar' : 'Trading Accounts'}
        </h2>
        <button
          onClick={() => setShowAdd(true)}
          className="px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold flex items-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{lang === 'id' ? 'Tambah Akun' : 'Add Account'}</span>
        </button>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[1, 2].map((i) => (
            <div key={i} className="h-20 rounded-2xl bg-[#17212F] animate-pulse" />
          ))}
        </div>
      ) : accounts.length === 0 ? (
        <div className="rounded-2xl bg-[#17212F] border border-slate-800 p-8 text-center space-y-3">
          <p className="text-sm font-semibold text-[#F8FAFC]">
            {lang === 'id' ? 'Belum ada akun trading tertaut' : 'No linked trading accounts yet'}
          </p>
          <p className="text-xs text-[#94A3B8]">
            {lang === 'id'
              ? 'Daftarkan nomor akun MT4/MT5 Exness Anda untuk verifikasi cashback.'
              : 'Submit your Exness MT4/MT5 account number for partner verification.'}
          </p>
          <button
            onClick={() => setShowAdd(true)}
            className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold"
          >
            {lang === 'id' ? 'Tautkan Akun Pertama' : 'Link First Account'}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {accounts.map((a) => (
            <div key={a.id} className="rounded-2xl bg-[#17212F] border border-slate-800 p-4 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <BrokerLogo code={a.brokerCode} />
                  <span className="font-mono-num text-sm font-bold text-[#F8FAFC]">#{a.accountNumber}</span>
                </div>
                {renderStatus(a.status)}
              </div>
              <div className="text-xs text-[#94A3B8] flex flex-wrap items-center gap-2">
                <span>{a.platform}</span>
                <span>·</span>
                <span>{a.accountTypeName}</span>
                <span>·</span>
                <span>{a.accountCurrency}</span>
                <span>·</span>
                <span>{new Date(a.registeredAt).toLocaleDateString()}</span>
              </div>
              {(a.revokedReason || a.rejectedReason || a.verificationNote) && (
                <div className="text-xs text-[#94A3B8] pt-1 border-t border-slate-800">
                  {a.revokedReason || a.rejectedReason || a.verificationNote}
                </div>
              )}
              {a.verificationProof && (
                <div className="text-[10px] text-slate-500">
                  Source: {a.verificationSource || 'system'} · Proof: {a.verificationProof}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {showAdd && (
        <LinkAccountSheet
          brokers={brokers}
          lang={lang}
          onClose={() => setShowAdd(false)}
          onRefresh={() => {
            load();
            onChanged();
          }}
          onSuccess={() => {
            setShowAdd(false);
            load();
            onChanged();
          }}
        />
      )}
    </div>
  );
}
