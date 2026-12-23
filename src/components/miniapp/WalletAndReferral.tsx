import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  Coins,
  Copy,
  Download,
  Lock,
  Search,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { DisplayCurrency, formatMoney, Lang } from '../../lib/i18n.ts';
import { hapticResult, hapticTap, shareOnTelegram } from '../../lib/telegram.ts';
import { PaymentMethodLogo } from '../BrandAssets.tsx';
import { MiniAppView } from './types.ts';

interface PaymentMethod {
  id: number;
  code: string;
  name: string;
  category: string;
  currency: string;
  minWithdrawalUsd: string;
  maxWithdrawalUsd: string;
  feeType: string;
  feeValue: string;
}

interface PayoutAccount {
  id: number;
  paymentMethodId: number;
  accountHolderName: string;
  accountNumber: string;
  bankOrNetwork: string;
  isVerified: boolean;
}

interface WithdrawalRow {
  id: number;
  amountUsd: string;
  feeUsd: string;
  netAmountUsd: string;
  targetCurrency: string;
  netTargetAmount: string;
  status: string;
  txReference: string | null;
  payoutAccountSnapshot: {
    paymentMethodName?: string;
    paymentMethodCode?: string;
    accountNumber?: string;
  };
  createdAt: string;
}

interface LedgerEntry {
  id: number;
  category: string;
  direction: string;
  amountUsd: string;
  balanceBefore: string;
  balanceAfter: string;
  description: string;
  createdAt: string;
}

interface CashbackTx {
  id: number;
  volumeLots: string;
  commissionUsd: string;
  cashbackUsd: string;
  rateApplied: string;
  modelApplied: string;
  status: string;
  createdAt: string;
}

export function WalletTab({
  lang,
  currency,
  usdToIdrRate,
  hideBalances,
  initialSubTab = 'overview',
  rewardPointsBalance = 0,
  onNavigate,
  onBalanceChanged,
}: {
  lang: Lang;
  currency: DisplayCurrency;
  usdToIdrRate: number | null;
  hideBalances: boolean;
  initialSubTab?: 'overview' | 'cashback' | 'ledger' | 'withdrawals';
  rewardPointsBalance?: number;
  onNavigate?: (view: MiniAppView) => void;
  onBalanceChanged: () => void;
}) {
  const [subTab, setSubTab] = useState<'overview' | 'cashback' | 'ledger' | 'withdrawals'>(initialSubTab);
  const [wallet, setWallet] = useState<{
    availableBalance: string;
    pendingBalance: string;
    reservedBalance: string;
    lifetimeCashback: string;
    totalWithdrawn: string;
  } | null>(null);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [savedAccounts, setSavedAccounts] = useState<PayoutAccount[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRow[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [cashbacks, setCashbacks] = useState<CashbackTx[]>([]);
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [showWithdrawSheet, setShowWithdrawSheet] = useState(false);

  // Withdrawal form
  const [selectedMethodId, setSelectedMethodId] = useState<number>(0);
  const [selectedSavedId, setSelectedSavedId] = useState<number | undefined>(undefined);
  const [holderName, setHolderName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [amountUsd, setAmountUsd] = useState('');
  const [savePayout, setSavePayout] = useState(true);
  const [wdError, setWdError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadAll = async () => {
    // allSettled: satu endpoint terkunci tidak boleh mengosongkan seluruh dompet.
    const [wRes, pmRes, paRes, wdRes, lRes, cbRes] = await Promise.allSettled([
      apiRequest<{ wallet: typeof wallet }>('/api/wallet'),
      apiRequest<{ paymentMethods: PaymentMethod[] }>('/api/payment-methods'),
      apiRequest<{ accounts: PayoutAccount[] }>('/api/payout-accounts'),
      apiRequest<{ withdrawals: WithdrawalRow[] }>('/api/withdrawals'),
      apiRequest<{ entries: LedgerEntry[] }>(
        `/api/wallet/ledger?category=${encodeURIComponent(catFilter)}&search=${encodeURIComponent(search)}`
      ),
      apiRequest<{ transactions: CashbackTx[] }>('/api/wallet/cashback-history'),
    ]);
    const errors: string[] = [];
    const take = <T,>(r: PromiseSettledResult<T>, apply: (v: T) => void) => {
      if (r.status === 'fulfilled') apply(r.value);
      else errors.push(r.reason instanceof Error ? r.reason.message : 'Sebagian data dompet gagal dimuat.');
    };
    take(wRes, (v) => setWallet(v.wallet));
    take(pmRes, (v) => {
      setMethods(v.paymentMethods);
      if (!selectedMethodId && v.paymentMethods[0]) setSelectedMethodId(v.paymentMethods[0].id);
    });
    take(paRes, (v) => setSavedAccounts(v.accounts));
    take(wdRes, (v) => setWithdrawals(v.withdrawals));
    take(lRes, (v) => setLedger(v.entries));
    take(cbRes, (v) => setCashbacks(v.transactions));
    setLoadError(wRes.status === 'rejected' ? errors[0] || 'Akses Dompet terkunci hingga verifikasi IB.' : '');
  };

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    const t = setTimeout(() => void loadAll(), search ? 400 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catFilter, search]);

  const selectedMethod = methods.find((m) => m.id === selectedMethodId) || methods[0];
  const amountNum = Number(amountUsd) || 0;
  const estFee = selectedMethod
    ? selectedMethod.feeType === 'fixed'
      ? Number(selectedMethod.feeValue)
      : (amountNum * Number(selectedMethod.feeValue)) / 100
    : 0;
  const estNetUsd = Math.max(0, amountNum - estFee);
  const estNetIdr = usdToIdrRate ? Math.round(estNetUsd * usdToIdrRate) : 0;

  const handleWithdrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMethod) return;
    setWdError('');
    setSubmitting(true);
    try {
      let savedId = selectedSavedId;
      const selectedAccount = savedAccounts.find((s) => s.id === savedId);
      if (selectedAccount && !selectedAccount.isVerified) {
        setWdError(
          lang === 'id'
            ? 'Akun payout ini masih menunggu verifikasi admin. Penarikan bisa dilakukan setelah admin menyetujuinya.'
            : 'This payout account is still awaiting admin verification. Withdrawals open once an admin approves it.'
        );
        setSubmitting(false);
        return;
      }
      if (!savedId && savePayout) {
        const created = await apiRequest<{ account: PayoutAccount }>('/api/payout-accounts', {
          method: 'POST',
          body: JSON.stringify({
            paymentMethodId: selectedMethod.id,
            accountHolderName: holderName,
            accountNumber,
            bankOrNetwork: selectedMethod.name,
          }),
        });
        savedId = created.account.id;
        setSelectedSavedId(created.account.id);
        // New accounts require manual admin verification before they
        // can receive withdrawals: stop here and let the member know.
        setWdError(
          lang === 'id'
            ? 'Akun payout baru tersimpan dan menunggu verifikasi admin. Kamu akan bisa menarik dana ke akun ini setelah disetujui.'
            : 'New payout account saved and awaiting admin verification. You can withdraw to it once approved.'
        );
        await loadAll();
        setSubmitting(false);
        return;
      }
      if (!savedId) {
        setWdError(
          lang === 'id'
            ? 'Pilih akun payout tersimpan yang sudah terverifikasi admin, atau simpan akun baru dan tunggu verifikasi.'
            : 'Choose a saved payout account verified by an admin, or save a new account and wait for verification.'
        );
        setSubmitting(false);
        return;
      }

      await apiRequest('/api/withdrawals', {
        method: 'POST',
        body: JSON.stringify({
          paymentMethodId: selectedMethod.id,
          userPaymentAccountId: savedId,
          accountHolderName: holderName,
          accountNumber,
          bankOrNetwork: selectedMethod.name,
          amountUsd,
          idempotencyKey: `wd_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        }),
      });
      hapticResult('success');
      setShowWithdrawSheet(false);
      setAmountUsd('');
      await loadAll();
      onBalanceChanged();
    } catch (err) {
      hapticResult('error');
      setWdError(err instanceof Error ? err.message : 'Withdrawal failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelWithdrawal = async (id: number) => {
    hapticTap();
    try {
      await apiRequest(`/api/withdrawals/${id}/cancel`, { method: 'POST' });
      await loadAll();
      onBalanceChanged();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Gagal membatalkan penarikan.');
    }
  };

  const handleDownloadStatement = async () => {
    let csv: string;
    try {
      csv = await apiRequest<string>(
        `/api/wallet/ledger?format=csv&category=${encodeURIComponent(catFilter)}&search=${encodeURIComponent(search)}`
      );
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Gagal mengunduh statement.');
      return;
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'juraganfx-statement.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {loadError && (
        <div className="rounded-2xl jfx-glass border-[#F97316]/30 p-4 text-xs text-[#EDE4D8] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Lock className="w-4 h-4 text-[#C2703D] shrink-0" />
            <span>{loadError}</span>
          </div>
          {onNavigate && (
            <button
              onClick={() => onNavigate('onboarding')}
              className="px-3 py-1.5 rounded-lg bg-[#F97316] text-[#0A0908] font-bold shrink-0"
            >
              {lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
            </button>
          )}
        </div>
      )}
      {/* Wallet Summary */}
      <div className="rounded-2xl jfx-glass-gold p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs text-[#B8A99A]">
              {lang === 'id' ? 'Saldo Tersedia' : 'Available Balance'}
            </div>
            <div className="text-2xl font-extrabold font-mono-num text-[#FFF8F0] tabular-nums">
              {formatMoney(wallet?.availableBalance || '0', currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
          <button
            onClick={() => {
              hapticTap('medium');
              setShowWithdrawSheet(true);
            }}
            className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#F59E0B] via-[#FFB25E] to-[#F97316] text-[#0A0908] text-xs font-extrabold flex items-center gap-1.5 jfx-shimmer shadow-md shadow-[#F97316]/20"
          >
            <ArrowDownToLine className="w-4 h-4" />
            <span>{lang === 'id' ? 'Tarik Dana' : 'Withdraw'}</span>
          </button>
        </div>

        {/* Integrated Reward Points Strip */}
        <div className="flex items-center justify-between rounded-xl bg-[#0A0908]/60 border border-[#F97316]/30 px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <Coins className="w-4 h-4 text-[#F97316]" />
            <span className="text-[#B8A99A]">{lang === 'id' ? 'Poin Reward' : 'Reward Points'}:</span>
            <span className="font-mono-num font-bold text-[#FFB25E] tabular-nums">
              {rewardPointsBalance.toLocaleString()} Pts
            </span>
          </div>
          {onNavigate && (
            <button
              onClick={() => {
                hapticTap();
                onNavigate('rewards');
              }}
              className="text-[11px] font-bold text-[#F97316] hover:underline"
            >
              {lang === 'id' ? 'Tukar ke USD →' : 'Convert to USD →'}
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-white/10 text-xs tabular-nums">
          <div>
            <div className="text-[#B8A99A]">Pending</div>
            <div className="font-mono-num font-semibold text-[#F97316]">
              {formatMoney(wallet?.pendingBalance || '0', currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
          <div>
            <div className="text-[#B8A99A]">Reserved</div>
            <div className="font-mono-num font-semibold text-[#FFF8F0]">
              {formatMoney(wallet?.reservedBalance || '0', currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
          <div>
            <div className="text-[#B8A99A]">Lifetime</div>
            <div className="font-mono-num font-semibold text-[#10B981]">
              {formatMoney(wallet?.lifetimeCashback || '0', currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
          <div>
            <div className="text-[#B8A99A]">Withdrawn</div>
            <div className="font-mono-num font-semibold text-[#FFF8F0]">
              {formatMoney(wallet?.totalWithdrawn || '0', currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {(
          [
            ['overview', lang === 'id' ? 'Metode Payout' : 'Payout Accounts'],
            ['withdrawals', lang === 'id' ? 'Penarikan' : 'Withdrawals'],
            ['cashback', 'Cashback'],
            ['ledger', lang === 'id' ? 'Ledger' : 'Ledger'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setSubTab(id)}
            className={`px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap ${
              subTab === id ? 'bg-[#F97316] text-[#0A0908]' : 'bg-[#171310] text-[#B8A99A]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'overview' && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-[#FFF8F0]">
            {lang === 'id' ? 'Akun Payout Tersimpan' : 'Saved Payout Accounts'}
          </h3>
          {savedAccounts.length === 0 ? (
            <p className="text-xs text-[#B8A99A] rounded-xl bg-[#171310] border border-[#241C15] p-4">
              {lang === 'id'
                ? 'Belum ada rekening payout tersimpan. Tambahkan saat mengajukan penarikan.'
                : 'No saved payout accounts yet. Save one when submitting a withdrawal.'}
            </p>
          ) : (
            savedAccounts.map((sa) => (
              <div
                key={sa.id}
                className="rounded-xl bg-[#171310] border border-[#241C15] p-3.5 flex items-center justify-between text-xs"
              >
                <div>
                  <div className="font-semibold text-[#FFF8F0]">
                    {sa.bankOrNetwork} · {sa.accountNumber}
                  </div>
                  <div className="text-[#B8A99A]">{sa.accountHolderName}</div>
                  <div className={sa.isVerified ? 'text-[#10B981]' : 'text-[#F97316]'}>
                    {sa.isVerified
                      ? lang === 'id'
                        ? 'Terverifikasi admin'
                        : 'Verified by admin'
                      : lang === 'id'
                        ? 'Menunggu verifikasi admin'
                        : 'Awaiting admin verification'}
                  </div>
                </div>
                <button
                  onClick={async () => {
                    try {
                      await apiRequest(`/api/payout-accounts/${sa.id}`, { method: 'DELETE' });
                      await loadAll();
                    } catch (err) {
                      setLoadError(err instanceof Error ? err.message : 'Gagal menghapus akun payout.');
                    }
                  }}
                  className="p-2 text-[#B8A99A] hover:text-[#EF4444]"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))
          )}

          <h3 className="text-sm font-semibold text-[#FFF8F0] pt-2">
            {lang === 'id' ? 'Metode Penarikan Tersedia' : 'Supported Payout Channels'}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {methods.map((m) => (
              <div
                key={m.id}
                onClick={() => {
                  setSelectedMethodId(m.id);
                  setShowWithdrawSheet(true);
                }}
                className="cursor-pointer rounded-xl bg-[#171310] border border-[#241C15] p-3 flex items-center justify-between gap-3 hover:border-[#F97316]/50"
              >
                <div className="flex items-center gap-2.5">
                  <PaymentMethodLogo code={m.code} />
                  <div>
                    <div className="text-xs font-semibold text-[#FFF8F0]">{m.name}</div>
                    <div className="text-[11px] text-[#B8A99A]">
                      Min ${Number(m.minWithdrawalUsd).toFixed(0)} · Max ${Number(m.maxWithdrawalUsd).toFixed(0)}
                    </div>
                  </div>
                </div>
                <span className="text-[11px] font-mono-num text-[#F97316]">{m.currency}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'withdrawals' && (
        <div className="space-y-2.5">
          {withdrawals.length === 0 ? (
            <p className="text-xs text-[#B8A99A] p-6 text-center rounded-xl bg-[#171310] border border-[#241C15]">
              {lang === 'id' ? 'Belum ada riwayat penarikan.' : 'No withdrawal history yet.'}
            </p>
          ) : (
            withdrawals.map((w) => (
              <div key={w.id} className="rounded-xl bg-[#171310] border border-[#241C15] p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#FFF8F0]">
                    #{w.id} · {w.payoutAccountSnapshot.paymentMethodName || 'Payout'}
                  </span>
                  <span className="font-mono-num uppercase text-[#F97316]">{w.status}</span>
                </div>
                <div className="flex items-center justify-between text-[#B8A99A]">
                  <span>
                    Gross ${Number(w.amountUsd).toFixed(2)} · Net {w.targetCurrency}{' '}
                    {Number(w.netTargetAmount).toLocaleString()}
                  </span>
                  <span>{new Date(w.createdAt).toLocaleDateString()}</span>
                </div>
                {w.txReference && <div className="text-[11px] text-[#10B981]">Ref: {w.txReference}</div>}
                {['pending', 'under_review'].includes(w.status) && (
                  <button
                    onClick={() => handleCancelWithdrawal(w.id)}
                    className="text-[11px] text-[#EF4444] hover:underline"
                  >
                    {lang === 'id' ? 'Batalkan Penarikan' : 'Cancel Withdrawal'}
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'cashback' && (
        <div className="space-y-2.5">
          {cashbacks.length === 0 ? (
            <p className="text-xs text-[#B8A99A] p-6 text-center rounded-xl bg-[#171310] border border-[#241C15]">
              {lang === 'id' ? 'Belum ada catatan cashback terverifikasi.' : 'No verified cashback transactions yet.'}
            </p>
          ) : (
            cashbacks.map((c) => (
              <div key={c.id} className="rounded-xl bg-[#171310] border border-[#241C15] p-3.5 flex items-center justify-between text-xs">
                <div>
                  <div className="font-semibold text-[#FFF8F0]">
                    +${Number(c.cashbackUsd).toFixed(2)} Cashback
                  </div>
                  <div className="text-[#B8A99A]">
                    {Number(c.volumeLots).toFixed(2)} Lots · Comm ${Number(c.commissionUsd).toFixed(2)} · {c.status}
                  </div>
                </div>
                <span className="text-[#B8A99A]">{new Date(c.createdAt).toLocaleDateString()}</span>
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'ledger' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[160px]">
              <Search className="w-3.5 h-3.5 text-[#B8A99A] absolute left-3 top-3" />
              <input
                type="text"
                placeholder={lang === 'id' ? 'Cari deskripsi...' : 'Search ledger...'}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-xl bg-[#171310] border border-[#241C15] pl-8 pr-3 py-2 text-xs text-[#FFF8F0]"
              />
            </div>
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="rounded-xl bg-[#171310] border border-[#241C15] px-3 py-2 text-xs text-[#FFF8F0]"
            >
              <option value="all">All Categories</option>
              <option value="cashback_credit">Cashback Credit</option>
              <option value="referral_reward">Referral Reward</option>
              <option value="reward_redemption">Reward Points USD</option>
              <option value="withdrawal_reservation">Withdrawal Reserve</option>
              <option value="withdrawal_completion">Withdrawal Complete</option>
              <option value="withdrawal_reversal">Withdrawal Release</option>
              <option value="cashback_reversal">Cashback Reversal</option>
              <option value="admin_adjustment">Admin Adjustment</option>
            </select>
            <button
              onClick={handleDownloadStatement}
              className="px-3 py-2 rounded-xl bg-[#171310] border border-[#3A2E22] text-xs text-[#F97316] flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
          </div>

          <div className="divide-y divide-[#241C15] rounded-2xl bg-[#171310] border border-[#241C15]">
            {ledger.length === 0 ? (
              <p className="p-6 text-center text-xs text-[#B8A99A]">
                {lang === 'id' ? 'Belum ada entri ledger.' : 'No ledger entries found.'}
              </p>
            ) : (
              ledger.map((e) => (
                <div key={e.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-medium text-[#FFF8F0]">{e.description}</div>
                    <div className="text-[11px] text-[#B8A99A] mt-0.5">
                      {e.category} · {new Date(e.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <div className="text-right font-mono-num shrink-0">
                    <div className={e.direction === 'credit' ? 'text-[#10B981] font-semibold' : 'text-[#EF4444] font-semibold'}>
                      {e.direction === 'credit' ? '+' : '-'}${Number(e.amountUsd).toFixed(2)}
                    </div>
                    <div className="text-[10px] text-[#B8A99A]">Bal ${Number(e.balanceAfter).toFixed(2)}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Withdrawal Modal Sheet */}
      {showWithdrawSheet && selectedMethod && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center pt-safe">
          <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-[#171310] border-t sm:border border-[#3A2E22] p-5 pb-safe-sheet sm:pb-5 space-y-4 max-h-[92dvh] overflow-y-auto">
            <div className="w-10 h-1 bg-[#57493A] rounded-full mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#FFF8F0]">
                {lang === 'id' ? 'Ajukan Penarikan Dana' : 'Request Withdrawal'}
              </h3>
              <button onClick={() => setShowWithdrawSheet(false)} className="p-2 text-[#B8A99A]">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleWithdrawSubmit} className="space-y-3">
              <div>
                <label className="block text-xs text-[#B8A99A] mb-1">
                  {lang === 'id' ? 'Metode Pembayaran' : 'Payment Channel'}
                </label>
                <select
                  value={selectedMethodId}
                  onChange={(e) => {
                    setSelectedMethodId(Number(e.target.value));
                    setSelectedSavedId(undefined);
                  }}
                  className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2.5 text-sm text-[#FFF8F0]"
                >
                  {methods.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.currency}) — Min ${Number(m.minWithdrawalUsd).toFixed(0)}
                    </option>
                  ))}
                </select>
              </div>

              {savedAccounts.filter((s) => s.paymentMethodId === selectedMethod.id).length > 0 && (
                <div>
                  <label className="block text-xs text-[#B8A99A] mb-1">Saved Account</label>
                  <select
                    value={selectedSavedId || ''}
                    onChange={(e) => {
                      const id = e.target.value ? Number(e.target.value) : undefined;
                      setSelectedSavedId(id);
                      const found = savedAccounts.find((s) => s.id === id);
                      if (found) {
                        setHolderName(found.accountHolderName);
                        setAccountNumber(found.accountNumber);
                      }
                    }}
                    className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-xs text-[#FFF8F0]"
                  >
                    <option value="">Enter new account</option>
                    {savedAccounts
                      .filter((s) => s.paymentMethodId === selectedMethod.id)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.accountHolderName} — {s.accountNumber}
                          {s.isVerified ? '' : lang === 'id' ? ' (belum terverifikasi)' : ' (unverified)'}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs text-[#B8A99A] mb-1">
                  {lang === 'id' ? 'Nama Pemilik Rekening / Akun' : 'Account Holder Name'}
                </label>
                <input
                  type="text"
                  required
                  value={holderName}
                  onChange={(e) => setHolderName(e.target.value)}
                  className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2.5 text-sm text-[#FFF8F0]"
                />
              </div>

              <div>
                <label className="block text-xs text-[#B8A99A] mb-1">
                  {selectedMethod.category === 'crypto'
                    ? 'USDT Wallet Address'
                    : selectedMethod.code === 'paypal'
                    ? 'PayPal Email'
                    : lang === 'id'
                    ? 'Nomor Rekening / E-Wallet'
                    : 'Account / Phone Number'}
                </label>
                <input
                  type="text"
                  required
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2.5 text-sm font-mono-num text-[#FFF8F0]"
                />
              </div>

              <div>
                <label className="block text-xs text-[#B8A99A] mb-1">
                  Amount (USD) — Available ${Number(wallet?.availableBalance || 0).toFixed(2)}
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={amountUsd}
                  onChange={(e) => setAmountUsd(e.target.value)}
                  className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2.5 text-sm font-mono-num text-[#FFF8F0]"
                />
              </div>

              <div className="rounded-xl bg-[#0A0908] border border-[#241C15] p-3 space-y-1 text-xs">
                <div className="flex justify-between text-[#B8A99A]">
                  <span>Fee</span>
                  <span className="font-mono-num">${estFee.toFixed(2)}</span>
                </div>
                <div className="flex justify-between text-[#FFF8F0] font-semibold">
                  <span>Net Received ({selectedMethod.currency})</span>
                  <span className="font-mono-num text-[#F97316]">
                    {selectedMethod.currency === 'IDR'
                      ? usdToIdrRate
                        ? `Rp ${estNetIdr.toLocaleString('id-ID')}`
                        : 'Rate unavailable'
                      : `$${estNetUsd.toFixed(2)}`}
                  </span>
                </div>
              </div>

              {!selectedSavedId && (
                <label className="flex items-center gap-2 text-xs text-[#B8A99A]">
                  <input
                    type="checkbox"
                    checked={savePayout}
                    onChange={(e) => setSavePayout(e.target.checked)}
                  />
                  <span>{lang === 'id' ? 'Simpan akun payout ini' : 'Save payout account'}</span>
                </label>
              )}

              {wdError && <p className="text-xs text-[#EF4444]">{wdError}</p>}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 rounded-xl bg-[#F97316] text-[#0A0908] text-sm font-bold disabled:opacity-50"
              >
                {submitting
                  ? lang === 'id'
                    ? 'Memproses...'
                    : 'Submitting...'
                  : lang === 'id'
                  ? 'Konfirmasi Penarikan'
                  : 'Confirm Withdrawal'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function ReferralTab({ lang }: { lang: Lang }) {
  const [data, setData] = useState<{
    referralCode: string;
    referralUrl: string;
    telegramConfigured: boolean;
    qrDataUrl: string;
    stats: { totalReferred: number; verifiedReferred: number; totalRewardUsd: string };
    referrals: Array<{ id: number; status: string; createdAt: string }>;
    rewards: Array<{ id: number; rewardUsd: string; status: string; createdAt: string }>;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [refError, setRefError] = useState('');

  useEffect(() => {
    apiRequest<typeof data>('/api/referrals')
      .then(setData)
      .catch((err) => setRefError(err instanceof Error ? err.message : 'Fitur Referral terkunci.'));
  }, []);

  if (refError) {
    return (
      <div className="rounded-2xl jfx-glass border-[#F97316]/30 p-5 text-xs text-[#EDE4D8] flex items-center gap-2.5">
        <Lock className="w-4 h-4 text-[#C2703D] shrink-0" />
        <span>{refError}</span>
      </div>
    );
  }

  if (!data) {
    return <div className="h-48 rounded-2xl bg-[#171310] animate-pulse" />;
  }

  const referralUrl =
    data.referralUrl && data.referralUrl.includes('t.me/') && !data.referralUrl.includes('BOT_USERNAME')
      ? data.referralUrl
      : `https://t.me/juraganfxvip_bot/app?startapp=ref_${data.referralCode}`;

  const handleCopy = async () => {
    hapticTap();
    try {
      await navigator.clipboard.writeText(referralUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setRefError(lang === 'id' ? 'Gagal menyalin otomatis, salin link di atas secara manual.' : 'Copy failed, copy the link above manually.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl overflow-hidden border border-[#F97316]/40 bg-gradient-to-br from-[#1C1206] via-[#171310] to-[#0A0908] p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="font-display text-lg font-extrabold tracking-wide text-[#FFB25E]">JURAGAN FX</div>
            <div className="text-[11px] text-[#B8A99A]">Trade Smart. Earn More.</div>
            <div className="text-xs text-[#B8A99A] mt-3">
              {lang === 'id' ? 'Kode Referral Anda' : 'Your Referral Code'}
            </div>
            <div className="text-2xl font-bold font-mono-num text-[#FFF8F0] mt-0.5 break-all">{data.referralCode}</div>
          </div>
          <img
            src={data.qrDataUrl}
            alt={lang === 'id' ? 'Kode QR referral' : 'Referral QR code'}
            className="w-24 h-24 rounded-xl border border-[#F97316]/40 bg-white p-1 shrink-0"
          />
        </div>

        <p className="text-xs text-[#EDE4D8] leading-relaxed">
          {lang === 'id'
            ? 'Undang teman daftar lewat link IB dan hubungkan akun broker terverifikasi. Mereka mendapat cashback sampai 70%, kamu mendapat reward referral dari pendapatan platform.'
            : 'Invite friends to register via the IB link and connect a verified broker account. They earn up to 70% cashback, and you earn a referral reward from platform revenue.'}
        </p>

        <div className="rounded-xl bg-[#0A0908] border border-[#241C15] px-3 py-2.5 text-xs font-mono-num text-[#FFF8F0] break-all">
          {referralUrl}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button
            onClick={handleCopy}
            className="h-11 rounded-xl bg-[#0A0908] border border-[#3A2E22] text-xs font-semibold text-[#FFF8F0] flex items-center justify-center gap-2"
          >
            <Copy className="w-4 h-4 text-[#F97316]" />
            <span>{copied ? 'Tersalin!' : lang === 'id' ? 'Salin Tautan' : 'Copy Link'}</span>
          </button>
          <button
            onClick={() => {
              hapticTap('medium');
              shareOnTelegram(
                referralUrl,
                'Gabung Juragan FX untuk pantau rebate cashback Exness secara transparan.'
              );
              apiRequest('/api/rewards/missions/share_mini_app/track-share', { method: 'POST' }).catch(() => {});
            }}
            className="h-11 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold flex items-center justify-center gap-2 jfx-shimmer"
          >
            <Share2 className="w-4 h-4" />
            <span>{lang === 'id' ? 'Bagikan Telegram' : 'Share Telegram'}</span>
          </button>
        </div>

        <p className="text-[11px] text-[#B8A99A] text-center">
          {lang === 'id'
            ? 'Screenshot kartu ini lalu bagikan ke grup atau status — QR-nya langsung membuka Mini App dengan kodemu.'
            : 'Screenshot this card and share it to groups or your status — the QR opens the Mini App with your code.'}
        </p>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4">
          <div className="text-[11px] text-[#B8A99A]">Total Referred</div>
          <div className="text-xl font-bold font-mono-num text-[#FFF8F0] mt-1">
            {data.stats.totalReferred}
          </div>
        </div>
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4">
          <div className="text-[11px] text-[#B8A99A]">Verified</div>
          <div className="text-xl font-bold font-mono-num text-[#10B981] mt-1">
            {data.stats.verifiedReferred}
          </div>
        </div>
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4">
          <div className="text-[11px] text-[#B8A99A]">Rewards</div>
          <div className="text-xl font-bold font-mono-num text-[#F97316] mt-1">
            ${data.stats.totalRewardUsd}
          </div>
        </div>
      </div>

      {(data.referrals.length > 0 || data.rewards.length > 0) && (
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4 space-y-2 text-xs">
          <div className="font-semibold text-[#FFF8F0]">{lang === 'id' ? 'Referral & Reward Terakhir' : 'Recent Referrals & Rewards'}</div>
          {data.referrals.slice(0, 10).map((r) => (
            <div key={`ref-${r.id}`} className="flex justify-between text-[#B8A99A]">
              <span>Referral #{r.id} · {r.status}</span>
              <span>{new Date(r.createdAt).toLocaleDateString('id-ID')}</span>
            </div>
          ))}
          {data.rewards.slice(0, 10).map((r) => (
            <div key={`rew-${r.id}`} className="flex justify-between text-[#B8A99A]">
              <span>Reward ${Number(r.rewardUsd).toFixed(2)} · {r.status}</span>
              <span>{new Date(r.createdAt).toLocaleDateString('id-ID')}</span>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4 space-y-2 text-xs text-[#B8A99A]">
        <div className="font-semibold text-[#FFF8F0]">
          {lang === 'id' ? 'Aturan Program Referral (Single-Level)' : 'Referral Program Rules (Single-Level)'}
        </div>
        <p>
          {lang === 'id'
            ? 'Reward referral hanya bersumber dari pendapatan bersih Juragan FX atas transaksi terverifikasi pengguna yang Anda undang secara langsung. Self-referral dan akun duplikat diblokir otomatis.'
            : 'Referral rewards are funded strictly from verified Juragan FX platform revenue on direct single-level invites. Self-referrals and duplicate accounts are prohibited.'}
        </p>
      </div>


    </div>
  );
}
