import React, { useEffect, useMemo, useState } from 'react';
import { Calculator, Copy, Crown, DollarSign, Users, Wallet } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { hapticTap } from '../../lib/telegram.ts';
import type { DashboardPayload, MiniAppView } from './types.ts';

/**
 * Halaman Menu IB (tema hitam-oranye).
 * Semua angka dari payload dashboard / endpoint member yang sudah ada
 * (/api/referrals, /api/wallet/cashback-history). Tidak ada endpoint baru
 * dan tidak ada angka contoh: data yang belum ada tampil 0/kosong apa adanya.
 */

export const IB_TIERS = [
  { name: 'Bronze', pct: 40, cap: 50 },
  { name: 'Silver', pct: 50, cap: 60 },
  { name: 'Gold', pct: 60, cap: 70 },
  { name: 'Platinum', pct: 65, cap: 75 },
  { name: 'Diamond', pct: 70, cap: 80 },
];

const card =
  'rounded-3xl bg-[#12100D] border border-[#F97316]/25 shadow-[0_0_28px_-12px_rgba(249,115,22,0.45)] p-4';
const btnOrange =
  'px-3.5 py-2.5 rounded-2xl bg-gradient-to-r from-[#F97316] to-[#F59E0B] text-black font-extrabold text-xs active:scale-95 transition-transform disabled:opacity-50 inline-flex items-center justify-center gap-1.5';
const btnGhost =
  'px-3.5 py-2.5 rounded-2xl bg-[#1A1510] border border-[#F97316]/35 text-[#FFB25E] font-bold text-xs active:scale-95 transition-transform disabled:opacity-50 inline-flex items-center justify-center gap-1.5';
const inputCls =
  'w-full px-3 py-2.5 rounded-2xl bg-[#0D0B09] border border-[#F97316]/30 text-sm text-white outline-none placeholder:text-[#8A7B6B] focus:border-[#F97316]/70';

function PageTitle({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="mb-3">
      <h2 className="text-lg font-black text-white leading-tight">{title}</h2>
      <p className="text-xs text-[#B8A99A] mt-0.5">{sub}</p>
    </div>
  );
}

function StatBox({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="rounded-2xl bg-[#0D0B09] border border-[#F97316]/20 px-3 py-2.5 text-center">
      <p className="text-[10px] font-bold tracking-wider text-[#8A7B6B]">{label}</p>
      <p className={`font-black tabular-nums mt-0.5 ${accent ? 'text-[#FFB25E]' : 'text-white'}`}>{value}</p>
    </div>
  );
}

const usd = (v: number) => `$${v.toFixed(2)}`;

/* ---------------- Dashboard IB ---------------- */

export function IbDashboardView({
  data,
  onNavigate,
}: {
  data: DashboardPayload;
  onNavigate: (v: MiniAppView) => void;
}) {
  const [copied, setCopied] = useState(false);
  const balance = Number(data.wallet?.availableBalance || 0);
  const pending = Number(data.wallet?.pendingBalance || 0);
  const lifetime = Number(data.wallet?.lifetimeCashback || 0);
  const series = (data.cashbackSeries || []).slice(-7);
  const seriesTotal = series.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const seriesMax = Math.max(0, ...series.map((p) => Number(p.amount) || 0));

  const copyCode = async () => {
    hapticTap();
    try {
      await navigator.clipboard.writeText(data.user.referralCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard tidak tersedia; kode tetap terlihat untuk disalin manual */
    }
  };

  return (
    <section className="text-white" style={{ fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif" }}>
      <PageTitle title="Dashboard IB" sub="Ringkasan jaringan IB dan cashback kamu dari data asli." />
      <div className={`${card} space-y-3`}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold tracking-widest text-[#8A7B6B]">ID MEMBER IB</p>
            <p className="font-black tabular-nums">JFX-{data.user.id}</p>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F97316]/15 border border-[#F97316]/45 text-[#FFB25E] text-[11px] font-extrabold shrink-0">
            <Crown className="w-3.5 h-3.5" /> IB Level {data.user.membershipTier}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#0D0B09] border border-[#F97316]/20 px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-[10px] font-bold tracking-wider text-[#8A7B6B]">KODE REFERRAL</p>
            <p className="font-black font-mono-num truncate">{data.user.referralCode}</p>
          </div>
          <button className={btnGhost} onClick={() => void copyCode()}>
            <Copy className="w-3.5 h-3.5" /> {copied ? 'Tersalin' : 'Salin'}
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <StatBox label="SALDO" value={usd(balance)} accent />
          <StatBox label="PENDING" value={usd(pending)} />
          <StatBox label="CASHBACK TOTAL" value={usd(lifetime)} />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <StatBox label="KLIEN REFERRAL" value={`${data.stats?.totalReferrals ?? 0}`} />
          <StatBox
            label="AKUN TERVERIFIKASI"
            value={`${data.stats?.verifiedTradingAccounts ?? 0}/${data.stats?.totalTradingAccounts ?? 0}`}
          />
          <StatBox label="VOLUME" value={`${Number(data.stats?.verifiedVolumeLots || 0).toFixed(2)} lot`} />
        </div>
      </div>

      <div className={`${card} mt-3`}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-extrabold text-sm">Cashback 7 Hari Terakhir</h3>
          <span className="text-xs font-black text-[#FFB25E] tabular-nums">{usd(seriesTotal)}</span>
        </div>
        {series.length === 0 || seriesTotal === 0 ? (
          <p className="text-xs text-[#B8A99A] mt-2">
            Belum ada cashback tercatat pada periode ini. Grafik terisi otomatis dari transaksi cashback asli.
          </p>
        ) : (
          <div className="flex items-end gap-1.5 h-24 mt-3" role="img" aria-label="Grafik cashback 7 hari terakhir">
            {series.map((p) => (
              <div key={p.date} className="flex-1 flex flex-col items-center gap-1 min-w-0">
                <div
                  className="w-full rounded-t-lg bg-gradient-to-t from-[#EA580C] to-[#F59E0B]"
                  style={{ height: `${seriesMax > 0 ? Math.max(4, (Number(p.amount) / seriesMax) * 72) : 4}px` }}
                  title={`${p.date}: ${usd(Number(p.amount) || 0)}`}
                />
                <span className="text-[9px] text-[#8A7B6B] truncate w-full text-center">
                  {new Date(`${p.date}T00:00:00`).toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2 mt-3">
          <button className={btnOrange} onClick={() => onNavigate('ib_clients')}>
            <Users className="w-3.5 h-3.5" /> Daftar Klien
          </button>
          <button className={btnGhost} onClick={() => onNavigate('ib_commission')}>
            <DollarSign className="w-3.5 h-3.5" /> Komisi Hari Ini
          </button>
          <button className={btnGhost} onClick={() => onNavigate('wallet')}>
            <Wallet className="w-3.5 h-3.5" /> Tarik Dana
          </button>
        </div>
      </div>
    </section>
  );
}

/* ---------------- Daftar Klien ---------------- */

interface ReferralPayload {
  referralCode: string;
  stats: { totalReferred: number; verifiedReferred: number; totalRewardUsd: string };
  referrals: Array<{ id: number; status: string; createdAt: string }>;
  rewards: Array<{ id: number; rewardUsd: string; status: string; createdAt: string }>;
}

export function IbClientsView({ data }: { data: DashboardPayload }) {
  const [payload, setPayload] = useState<ReferralPayload | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    apiRequest<ReferralPayload>('/api/referrals')
      .then((r) => {
        if (alive) setPayload(r);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : 'Data klien gagal dimuat.');
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <section className="text-white" style={{ fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif" }}>
      <PageTitle title="Daftar Klien" sub="Klien yang bergabung lewat kode referral kamu." />
      <div className="grid grid-cols-3 gap-2">
        <StatBox label="TOTAL KLIEN" value={`${payload?.stats.totalReferred ?? data.stats?.totalReferrals ?? 0}`} accent />
        <StatBox label="TERVERIFIKASI" value={`${payload?.stats.verifiedReferred ?? 0}`} />
        <StatBox label="REWARD" value={usd(Number(payload?.stats.totalRewardUsd || 0))} />
      </div>
      <div className={`${card} mt-3 space-y-2`}>
        {error && <p className="text-xs text-rose-300">{error}</p>}
        {!payload && !error && <p className="text-xs text-[#B8A99A]">Memuat daftar klien…</p>}
        {payload && payload.referrals.length === 0 && (
          <p className="text-xs text-[#B8A99A] leading-relaxed">
            Belum ada klien yang bergabung lewat kode referral <b className="text-white">{data.user.referralCode}</b>.
            Bagikan kodemu dari menu Referral; klien yang mendaftar akan muncul di sini apa adanya.
          </p>
        )}
        {payload?.referrals.map((r) => (
          <div
            key={r.id}
            className="flex items-center justify-between gap-2 rounded-2xl bg-[#0D0B09] border border-[#F97316]/15 px-3 py-2.5 text-sm"
          >
            <span className="font-bold">Klien #{r.id}</span>
            <span className="text-xs text-[#B8A99A]">
              {r.status} · {new Date(r.createdAt).toLocaleDateString('id-ID')}
            </span>
          </div>
        ))}
        <p className="text-[11px] text-[#8A7B6B]">
          Nama klien tidak ditampilkan karena payload referral memang tidak memuat nama (privasi member).
        </p>
      </div>
    </section>
  );
}

/* ---------------- Komisi Hari Ini ---------------- */

interface CashbackTx {
  id: number;
  volumeLots: string;
  commissionUsd: string;
  cashbackUsd: string;
  rateApplied: string;
  status: string;
  createdAt: string;
}

const wibDateKey = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

export function IbCommissionView({ data }: { data: DashboardPayload }) {
  const [txs, setTxs] = useState<CashbackTx[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    apiRequest<{ transactions: CashbackTx[] }>('/api/wallet/cashback-history')
      .then((r) => {
        if (alive) setTxs(r.transactions || []);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : 'Riwayat komisi gagal dimuat.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const todayKey = wibDateKey(new Date());
  const today = useMemo(
    () => (txs || []).filter((t) => wibDateKey(new Date(t.createdAt)) === todayKey),
    [txs, todayKey]
  );
  const todayTotal = today.reduce((s, t) => s + (Number(t.cashbackUsd) || 0), 0);
  const todayLots = today.reduce((s, t) => s + (Number(t.volumeLots) || 0), 0);
  const lifetime = Number(data.wallet?.lifetimeCashback || 0);
  const pending = Number(data.wallet?.pendingBalance || 0);

  return (
    <section className="text-white" style={{ fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif" }}>
      <PageTitle title="Komisi Hari Ini" sub="Cashback komisi IB yang tercatat hari ini (WIB), dari ledger asli." />
      <div className={`${card} text-center`}>
        <p className="text-[11px] font-bold tracking-widest text-[#8A7B6B]">KOMISI HARI INI</p>
        <p className="text-3xl font-black tabular-nums text-[#FFB25E] mt-1">{usd(todayTotal)}</p>
        <p className="text-xs text-[#B8A99A] mt-1">
          {today.length} transaksi · {todayLots.toFixed(2)} lot hari ini
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2 mt-3">
        <StatBox label="CASHBACK TOTAL" value={usd(lifetime)} />
        <StatBox label="PENDING" value={usd(pending)} />
      </div>
      <div className={`${card} mt-3 space-y-2`}>
        <h3 className="font-extrabold text-sm">Transaksi Hari Ini</h3>
        {error && <p className="text-xs text-rose-300">{error}</p>}
        {txs === null && !error && <p className="text-xs text-[#B8A99A]">Memuat riwayat komisi…</p>}
        {txs !== null && today.length === 0 && (
          <p className="text-xs text-[#B8A99A] leading-relaxed">
            Belum ada komisi tercatat hari ini. Komisi muncul otomatis setelah aktivitas trading terverifikasi
            menghasilkan cashback.
          </p>
        )}
        {today.map((t) => (
          <div
            key={t.id}
            className="flex items-center justify-between gap-2 rounded-2xl bg-[#0D0B09] border border-[#F97316]/15 px-3 py-2.5 text-sm"
          >
            <span className="min-w-0">
              <b className="tabular-nums">{usd(Number(t.cashbackUsd) || 0)}</b>
              <span className="text-[#B8A99A] text-xs">
                {' '}
                · {Number(t.volumeLots || 0).toFixed(2)} lot · rate {t.rateApplied}
              </span>
            </span>
            <span className="text-xs text-[#8A7B6B] shrink-0">
              {new Date(t.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} · {t.status}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------------- Level & Rank ---------------- */

export function IbLevelRankView({
  data,
  onNavigate,
}: {
  data: DashboardPayload;
  onNavigate: (v: MiniAppView) => void;
}) {
  const currentName = (data.vip?.effectiveTier?.name || data.vip?.currentTier?.name || data.user.membershipTier || '').trim();
  const nextName = data.vip?.nextTier?.name || null;
  const progress = Math.min(100, Math.max(0, Number(data.vip?.lotsProgressPct || 0)));
  const remaining = Number(data.vip?.lotsRemainingToNext || 0);
  const verifiedLots = Number(data.vip?.verifiedLots || data.stats?.verifiedVolumeLots || 0);
  const isMember = Boolean(data.featureAccess?.hasActiveMembership || (data.featureAccess?.currentRank ?? 0) > 0);

  return (
    <section className="text-white" style={{ fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif" }}>
      <PageTitle title="Level & Rank" sub="Ladder cashback IB Juragan FX: 20% sampai 50% dari komisi terkonfirmasi." />
      <div className={`${card} space-y-3`}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold tracking-widest text-[#8A7B6B]">LEVEL KAMU</p>
            <p className="text-xl font-black">{isMember ? currentName || 'Member VIP' : 'Belum VIP'}</p>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F97316]/15 border border-[#F97316]/45 text-[#FFB25E] text-[11px] font-extrabold">
            <Crown className="w-3.5 h-3.5" /> {verifiedLots.toFixed(2)} lot terverifikasi
          </span>
        </div>
        {isMember && nextName ? (
          <div>
            <div className="flex justify-between text-xs text-[#B8A99A]">
              <span>Menuju {nextName}</span>
              <span className="tabular-nums">
                {progress}% · kurang {remaining.toFixed(2)} lot
              </span>
            </div>
            <div className="h-2.5 rounded-full bg-[#241C15] overflow-hidden mt-1.5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#EA580C] to-[#F59E0B]"
                style={{ width: `${Math.max(3, progress)}%` }}
              />
            </div>
          </div>
        ) : isMember ? (
          <p className="text-xs text-[#B8A99A]">Kamu sudah di level tertinggi.</p>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-[#B8A99A] leading-relaxed">
              VIP dan level IB didapat lewat registrasi serta verifikasi akun Exness di bawah IB Juragan FX, tanpa bayar.
            </p>
            <button className={btnOrange} onClick={() => onNavigate('onboarding')}>
              Jadi VIP via IB
            </button>
          </div>
        )}
      </div>

      <div className="space-y-2 mt-3">
        {IB_TIERS.map((t) => {
          const active = isMember && currentName.toLowerCase() === t.name.toLowerCase();
          return (
            <div
              key={t.name}
              className={`flex items-center justify-between gap-3 rounded-3xl px-4 py-3 border ${
                active
                  ? 'bg-[#1C1206] border-[#F97316]/70 shadow-[0_0_24px_-10px_rgba(249,115,22,0.7)]'
                  : 'bg-[#12100D] border-[#F97316]/20'
              }`}
            >
              <span className="flex items-center gap-2 font-extrabold">
                <Crown className={`w-4 h-4 ${active ? 'text-[#F97316]' : 'text-[#8A7B6B]'}`} />
                {t.name}
                {active && <span className="text-[10px] font-black text-[#FFB25E]">LEVEL KAMU</span>}
              </span>
              <span className="text-sm tabular-nums text-[#EDE4D8]">
                Cashback <b className="text-[#FFB25E]">{t.pct}%</b>
                <span className="text-[#8A7B6B]"> · cap booster {t.cap}%</span>
              </span>
            </div>
          );
        })}
      </div>
      <p className="text-[11px] text-[#8A7B6B] mt-3 leading-relaxed">
        Persentase adalah bagian member dari komisi partner terkonfirmasi. Booster promo tidak menumpuk di atas rate
        tier, hanya sampai cap tiap level.
      </p>
    </section>
  );
}

/* ---------------- Kalkulator Lot XAU ---------------- */

export function LotCalculatorView() {
  const [modal, setModal] = useState('500');
  const [riskPct, setRiskPct] = useState('1');
  const [slPips, setSlPips] = useState('30');
  const [manualLot, setManualLot] = useState('0.01');

  const modalNum = parseFloat(modal) || 0;
  const riskPctNum = parseFloat(riskPct) || 0;
  const slNum = parseFloat(slPips) || 0;
  const riskUsd = (modalNum * riskPctNum) / 100;
  // XAUUSD: 1 lot = 100 oz, gerak $0,10 = 1 pip, jadi nilai 1 pip per lot = $10.
  const lot = slNum > 0 ? riskUsd / (slNum * 10) : 0;
  const manualLotNum = parseFloat(manualLot) || 0;
  const manualRisk = manualLotNum * slNum * 10;
  const manualRiskPct = modalNum > 0 ? (manualRisk / modalNum) * 100 : 0;

  const field = (label: string, value: string, set: (v: string) => void, hint: string) => (
    <label className="block">
      <span className="text-xs font-bold text-[#B8A99A]">{label}</span>
      <input
        className={`${inputCls} mt-1 tabular-nums`}
        inputMode="decimal"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      <span className="text-[11px] text-[#8A7B6B]">{hint}</span>
    </label>
  );

  return (
    <section className="text-white" style={{ fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif" }}>
      <PageTitle title="Kalkulator Lot XAU" sub="Hitung ukuran lot emas dari modal, risiko, dan jarak stop loss." />
      <div className={`${card} space-y-3`}>
        <div className="grid grid-cols-3 gap-2">
          {field('Modal ($)', modal, setModal, 'Saldo akun')}
          {field('Risiko (%)', riskPct, setRiskPct, 'Per posisi')}
          {field('Jarak SL (pips)', slPips, setSlPips, '$1 = 10 pips')}
        </div>
        <div className="rounded-2xl bg-[#1C1206] border border-[#F97316]/50 px-4 py-3 text-center shadow-[0_0_24px_-12px_rgba(249,115,22,0.8)]">
          <p className="text-[11px] font-bold tracking-widest text-[#8A7B6B]">LOT YANG SESUAI RISIKO</p>
          <p className="text-3xl font-black tabular-nums text-[#FFB25E] mt-0.5">{lot.toFixed(2)} lot</p>
          <p className="text-xs text-[#B8A99A] mt-1 tabular-nums">
            Risiko {usd(riskUsd)} · nilai per pip {usd(lot * 10)} · jarak SL {slNum} pips
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 items-end">
          {field('Cek lot manual', manualLot, setManualLot, 'Lot yang mau dipakai')}
          <div className="rounded-2xl bg-[#0D0B09] border border-[#F97316]/20 px-3 py-2.5">
            <p className="text-[10px] font-bold tracking-wider text-[#8A7B6B]">RISIKO LOT MANUAL</p>
            <p className="font-black tabular-nums mt-0.5">
              {usd(manualRisk)} <span className="text-[#B8A99A] text-xs">({manualRiskPct.toFixed(2)}% modal)</span>
            </p>
          </div>
        </div>
        <p className="text-[11px] text-[#8A7B6B] leading-relaxed flex gap-1.5">
          <Calculator className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#F97316]" />
          Rumus XAUUSD: lot = risiko $ ÷ (jarak SL pips × $10). Ini alat hitung manajemen risiko, bukan rekomendasi
          entry. Spread dan slippage tidak termasuk.
        </p>
      </div>
    </section>
  );
}
