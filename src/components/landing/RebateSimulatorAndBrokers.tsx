import React, { useMemo, useState } from 'react';
import { ArrowRight, Check, Copy, ExternalLink, SlidersHorizontal } from 'lucide-react';
import { BrokerLogo } from '../BrandAssets.tsx';

export interface LandingBrokerAccountType {
  id: number;
  name: string;
  rebateRate: string;
  rebateModel: string;
  minDeposit: string;
  spreadInfo: string;
}

export interface LandingBroker {
  id: number;
  code: string;
  name: string;
  descriptionId: string;
  descriptionEn: string;
  officialUrl: string;
  ibLink: string;
  accountTypes: LandingBrokerAccountType[];
}

const FALLBACK_BROKERS: LandingBroker[] = [
  {
    id: 1,
    code: 'exness',
    name: 'Exness',
    descriptionId:
      'Eksekusi ultra-cepat dengan likuiditas institusional, penarikan instan, dan dukungan akun Standard hingga Raw Spread.',
    descriptionEn: 'Ultra-fast execution with institutional liquidity.',
    officialUrl: 'https://www.exness.com',
    ibLink: 'https://one.exness-track.com',
    accountTypes: [
      { id: 101, name: 'Standard', rebateRate: '75', rebateModel: 'commission_percentage', minDeposit: '$10', spreadInfo: 'Mulai 0.2 pip' },
      { id: 102, name: 'Pro', rebateRate: '75', rebateModel: 'commission_percentage', minDeposit: '$500', spreadInfo: 'Mulai 0.1 pip' },
      { id: 103, name: 'Raw Spread', rebateRate: '75', rebateModel: 'commission_percentage', minDeposit: '$500', spreadInfo: 'Mulai 0.0 pip + komisi' },
      { id: 104, name: 'Zero', rebateRate: '75', rebateModel: 'commission_percentage', minDeposit: '$500', spreadInfo: '0.0 pip top 30 pairs' },
    ],
  },
  {
    id: 2,
    code: 'hfm',
    name: 'HFM',
    descriptionId:
      'Broker multi-regulasi dengan struktur komisi mitra transparan, fleksibel untuk akun Cent, Premium, Pro, hingga Zero.',
    descriptionEn: 'Multi-regulated broker with transparent partner rebates.',
    officialUrl: 'https://www.hfm.com',
    ibLink: 'https://www.hfm.com',
    accountTypes: [
      { id: 201, name: 'Premium', rebateRate: '75', rebateModel: 'commission_percentage', minDeposit: '$0', spreadInfo: 'Mulai 1.2 pip' },
      { id: 202, name: 'Pro', rebateRate: '75', rebateModel: 'commission_percentage', minDeposit: '$100', spreadInfo: 'Mulai 0.5 pip' },
      { id: 203, name: 'Zero', rebateRate: '75', rebateModel: 'commission_percentage', minDeposit: '$0', spreadInfo: 'Mulai 0.0 pip + komisi' },
      { id: 204, name: 'Cent', rebateRate: '70', rebateModel: 'commission_percentage', minDeposit: '$0', spreadInfo: 'Mulai 1.2 pip (Cent)' },
    ],
  },
];

// Typical reference IB gross commission per 1.00 standard lot (XAU/USD & major FX blended benchmark for estimation)
function estimatePerLotUsd(brokerCode: string, acct: LandingBrokerAccountType | undefined): number {
  if (!acct) return 6.0;
  const rate = Number(acct.rebateRate || 0);
  if (acct.rebateModel === 'fixed_per_lot') {
    return rate > 0 ? rate : 5.5;
  }
  const lowerName = acct.name.toLowerCase();
  let grossIbPoolPerLot = 9.0;
  if (brokerCode === 'exness') {
    grossIbPoolPerLot = lowerName.includes('raw') || lowerName.includes('zero') ? 8.2 : lowerName.includes('pro') ? 7.8 : 9.6;
  } else if (brokerCode === 'hfm') {
    grossIbPoolPerLot = lowerName.includes('cent') ? 3.5 : lowerName.includes('zero') ? 8.0 : lowerName.includes('pro') ? 7.6 : 9.2;
  }
  const sharePct = Math.min(100, Math.max(0, rate || 75)) / 100;
  return Number((grossIbPoolPerLot * sharePct).toFixed(2));
}

function extractReferralDisplay(url: string, brokerCode: string): string {
  if (!url) return `PARTNER-${brokerCode.toUpperCase()}-JFX`;
  try {
    const parsed = new URL(url);
    const tail = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (tail) {
      return `${parsed.hostname}/${tail}`;
    }
    return parsed.hostname;
  } catch {
    return url;
  }
}

export function RebateSimulatorSection({
  brokers,
  usdIdrRate,
  onLaunchWebApp,
}: {
  brokers: LandingBroker[];
  usdIdrRate: number;
  onLaunchWebApp: () => void;
}) {
  const effectiveBrokers = brokers.length > 0 ? brokers : FALLBACK_BROKERS;
  const [selectedBrokerCode, setSelectedBrokerCode] = useState<string>('exness');
  const activeBroker =
    effectiveBrokers.find((b) => b.code === selectedBrokerCode) || effectiveBrokers[0];

  const [selectedAcctId, setSelectedAcctId] = useState<number | null>(null);
  const activeAccount = useMemo(() => {
    const list = activeBroker?.accountTypes || [];
    if (list.length === 0) return undefined;
    return list.find((a) => a.id === selectedAcctId) || list[0];
  }, [activeBroker, selectedAcctId]);

  const [monthlyLots, setMonthlyLots] = useState<number>(45);

  const perLotUsd = useMemo(
    () => estimatePerLotUsd(activeBroker?.code || 'exness', activeAccount),
    [activeBroker?.code, activeAccount]
  );

  const monthlyUsd = monthlyLots * perLotUsd;
  const monthlyIdr = Math.round(monthlyUsd * usdIdrRate);
  const yearlyUsd = monthlyUsd * 12;
  const sliderPct = Math.min(100, Math.max(0, ((monthlyLots - 1) / (500 - 1)) * 100));

  return (
    <section
      id="simulator"
      className="border-t border-white/[0.07] bg-[#0D1017] py-14 sm:py-20"
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="max-w-2xl space-y-2">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-[#E5B95C]">
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Simulasi Cashback Instan</span>
            </div>
            <h2
              className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]"
              style={{ textWrap: 'balance' }}
            >
              Proyeksikan Rebate Bulanan dari Volume Trading Anda
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-400 max-w-md">
            Geser estimasi volume lot bulanan dan pilih broker serta tipe akun untuk melihat simulasi pencairan USD dan konversi IDR secara langsung.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Controls Column */}
          <div className="lg:col-span-7 rounded-2xl bg-[#131722] border border-white/[0.07] p-5 sm:p-7 flex flex-col justify-between space-y-6">
            {/* Step 1: Broker & Account Type */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-slate-300">
                  1. Pilih Broker Partner
                </label>
                <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#07080B] border border-white/[0.07]">
                  {effectiveBrokers.map((b) => {
                    const active = b.code === activeBroker?.code;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => {
                          setSelectedBrokerCode(b.code);
                          setSelectedAcctId(b.accountTypes[0]?.id ?? null);
                        }}
                        className={`min-h-[42px] px-3 py-2 rounded-lg flex items-center justify-center transition-all whitespace-nowrap ${
                          active
                            ? 'bg-[#1D2332] border border-[#E5B95C]/45 shadow-sm'
                            : 'opacity-70 hover:opacity-100 border border-transparent'
                        }`}
                      >
                        <BrokerLogo code={b.code} compact className="h-6" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-slate-300">
                  2. Pilih Tipe Akun
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(activeBroker?.accountTypes || []).map((acct) => {
                    const active = acct.id === activeAccount?.id;
                    return (
                      <button
                        key={acct.id}
                        type="button"
                        onClick={() => setSelectedAcctId(acct.id)}
                        className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-[#E5B95C]/15 text-[#F9ECC4] border border-[#E5B95C]/50'
                            : 'bg-[#07080B] text-slate-400 border border-white/[0.07] hover:text-white'
                        }`}
                      >
                        {acct.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Step 2: Lot Slider */}
            <div className="space-y-4 pt-2 border-t border-white/[0.07]">
              <div className="flex items-baseline justify-between gap-4">
                <label
                  htmlFor="jfx-lot-slider"
                  className="text-xs font-medium text-slate-300"
                >
                  3. Volume Trading Bulanan
                </label>
                <div className="flex items-baseline gap-1.5">
                  <span className="font-mono-num text-2xl sm:text-3xl font-bold text-[#F9ECC4]">
                    {monthlyLots}
                  </span>
                  <span className="text-xs font-medium text-slate-400">Lot / bulan</span>
                </div>
              </div>

              <input
                id="jfx-lot-slider"
                type="range"
                min={1}
                max={500}
                step={1}
                value={monthlyLots}
                onChange={(e) => setMonthlyLots(Number(e.target.value))}
                className="jfx-gold-slider w-full"
                style={{
                  background: `linear-gradient(to right, #E5B95C 0%, #E5B95C ${sliderPct}%, rgba(255,255,255,0.10) ${sliderPct}%, rgba(255,255,255,0.10) 100%)`,
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {[10, 50, 150, 300, 500].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setMonthlyLots(preset)}
                      className={`px-2.5 py-1 rounded-md font-mono-num text-[11px] font-medium transition-colors whitespace-nowrap ${
                        monthlyLots === preset
                          ? 'bg-[#E5B95C] text-[#07080B] font-bold'
                          : 'bg-[#07080B] text-slate-400 border border-white/[0.07] hover:text-white'
                      }`}
                    >
                      {preset} Lot
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-slate-400">
                  Skala 1 – 500 lot standar
                </span>
              </div>
            </div>

            {/* Selected Account Metadata Strip */}
            <div className="pt-3 border-t border-white/[0.07] flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
              <span>
                Tipe dipilih:{' '}
                <strong className="text-[#F8FAFC]">
                  {activeBroker?.name} {activeAccount?.name || 'Standard'}
                </strong>
              </span>
              <span className="font-mono-num">
                {activeAccount?.rebateModel === 'fixed_per_lot'
                  ? `Fixed $${Number(activeAccount.rebateRate).toFixed(2)}/lot`
                  : `${Number(activeAccount?.rebateRate || 75).toFixed(0)}% Cashback Rebate`}{' '}
                · Min. {activeAccount?.minDeposit || '$10'}
              </span>
            </div>
          </div>

          {/* Output Summary Column */}
          <div className="lg:col-span-5 rounded-2xl bg-[#131722] border border-[#E5B95C]/30 p-5 sm:p-7 flex flex-col justify-between space-y-6 relative overflow-hidden">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 right-0 w-48 h-48 rounded-full opacity-40 blur-3xl"
              style={{
                background: 'radial-gradient(circle, rgba(229,185,92,0.22) 0%, transparent 70%)',
              }}
            />

            <div className="relative space-y-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Estimasi Cashback Bulanan</span>
                <span className="font-mono-num text-[#E5B95C]">
                  ~${perLotUsd.toFixed(2)} / lot
                </span>
              </div>

              <div>
                <div className="font-mono-num text-3xl sm:text-4xl font-extrabold tracking-tight jfx-text-champagne">
                  ${monthlyUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="font-mono-num text-base sm:text-lg font-semibold text-emerald-400 mt-1">
                  ≈ Rp {monthlyIdr.toLocaleString('id-ID')}
                  <span className="text-xs font-normal text-slate-400 ml-1.5">/ bulan</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-4 border-t border-white/[0.07] text-xs">
                <div className="rounded-xl bg-[#07080B]/70 border border-white/[0.06] p-3">
                  <div className="text-slate-400">Proyeksi 12 Bulan</div>
                  <div className="font-mono-num text-sm sm:text-base font-bold text-[#F8FAFC] mt-1">
                    ${yearlyUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })}
                  </div>
                </div>
                <div className="rounded-xl bg-[#07080B]/70 border border-white/[0.06] p-3">
                  <div className="text-slate-400">Kurs Referensi</div>
                  <div className="font-mono-num text-sm sm:text-base font-bold text-[#F8FAFC] mt-1">
                    Rp {Math.round(usdIdrRate).toLocaleString('id-ID')}
                  </div>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-slate-400">
                Simulasi mengacu pada rata-rata komisi XAU/USD & major pairs. Cashback aktual dihitung presisi dari laporan komisi broker terverifikasi.
              </p>
            </div>

            <button
              type="button"
              onClick={onLaunchWebApp}
              className="relative w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#E5B95C] text-[#07080B] text-xs sm:text-sm font-bold hover:bg-[#F3D283] transition-colors whitespace-nowrap"
            >
              <span>Tautkan Akun & Mulai Kumpulkan</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

export function BrokerBentoSection({
  brokers,
  onLaunchWebApp,
}: {
  brokers: LandingBroker[];
  onLaunchWebApp: () => void;
}) {
  const effectiveBrokers = brokers.length > 0 ? brokers : FALLBACK_BROKERS;
  const [selectedTabs, setSelectedTabs] = useState<Record<string, number>>({});
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const handleCopyReferral = async (broker: LandingBroker) => {
    const linkToCopy = broker.ibLink || broker.officialUrl;
    try {
      await navigator.clipboard.writeText(linkToCopy);
      setCopiedCode(broker.code);
      window.setTimeout(() => {
        setCopiedCode((curr) => (curr === broker.code ? null : curr));
      }, 2200);
    } catch {
      // Clipboard blocked in restricted context; silent fallback
    }
  };

  return (
    <section id="brokers" className="py-14 sm:py-20 bg-[#07080B]">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="max-w-2xl space-y-2">
            <span className="text-xs font-medium text-[#E5B95C]">
              Eksklusif Mitra Resmi
            </span>
            <h2
              className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]"
              style={{ textWrap: 'balance' }}
            >
              Broker Partner Terintegrasi
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-400 max-w-md">
            Buka akun baru melalui link partner atau tautkan akun MT4/MT5 yang memenuhi syarat. Layanan mengikuti regulasi yurisdiksi Anda.
          </p>
        </div>

        {/* Bento Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {effectiveBrokers.map((broker) => {
            const types = broker.accountTypes || [];
            const activeTypeId = selectedTabs[broker.code] ?? types[0]?.id;
            const activeType = types.find((t) => t.id === activeTypeId) || types[0];
            const maxShare = types.reduce((acc, t) => {
              if (t.rebateModel === 'commission_percentage') {
                return Math.max(acc, Number(t.rebateRate || 0));
              }
              return acc;
            }, 0);
            const referralTarget = broker.ibLink || broker.officialUrl;
            const isCopied = copiedCode === broker.code;

            return (
              <div
                key={broker.id}
                className="lg:col-span-6 rounded-2xl bg-[#0D1017] border border-white/[0.07] p-5 sm:p-7 flex flex-col justify-between space-y-6 hover:border-[#E5B95C]/30 transition-colors"
              >
                <div className="space-y-5">
                  {/* Top Header */}
                  <div className="flex items-start justify-between gap-4">
                    <BrokerLogo code={broker.code} />
                    <div className="text-right shrink-0">
                      <div className="text-[11px] text-slate-400">Tingkat Cashback</div>
                      <div className="font-mono-num text-xs sm:text-sm font-bold text-[#E5B95C] mt-0.5">
                        {maxShare > 0
                          ? `Hingga ${maxShare.toFixed(0)}% Cashback`
                          : activeType
                          ? `$${Number(activeType.rebateRate).toFixed(2)} / lot`
                          : 'Rebate Terverifikasi'}
                      </div>
                    </div>
                  </div>

                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                    {broker.descriptionId}
                  </p>

                  {/* Interactive Account Type Tabs (Compact, No Long Vertical Stack) */}
                  {types.length > 0 && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                        {types.map((t) => {
                          const selected = t.id === activeType?.id;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() =>
                                setSelectedTabs((prev) => ({ ...prev, [broker.code]: t.id }))
                              }
                              className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                                selected
                                  ? 'bg-[#E5B95C] text-[#07080B]'
                                  : 'bg-[#131722] text-slate-300 border border-white/[0.07] hover:text-white'
                              }`}
                            >
                              {t.name}
                            </button>
                          );
                        })}
                      </div>

                      {activeType && (
                        <div className="grid grid-cols-3 gap-3 rounded-xl bg-[#131722] border border-white/[0.07] p-3.5 text-xs">
                          <div>
                            <div className="text-slate-400">Cashback</div>
                            <div className="font-mono-num font-bold text-[#F9ECC4] mt-1">
                              {activeType.rebateModel === 'commission_percentage'
                                ? `${Number(activeType.rebateRate).toFixed(0)}% Rebate`
                                : `$${Number(activeType.rebateRate).toFixed(2)}/lot`}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-400">Min. Deposit</div>
                            <div className="font-mono-num font-semibold text-[#F8FAFC] mt-1">
                              {activeType.minDeposit}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-400">Spread</div>
                            <div className="font-semibold text-[#F8FAFC] mt-1 truncate">
                              {activeType.spreadInfo}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Direct Copy Partner Link Box */}
                  <div className="flex items-center justify-between gap-3 rounded-xl bg-[#07080B] border border-white/[0.07] px-3.5 py-2.5">
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-400">
                        Link / Kode Referral Resmi
                      </div>
                      <div className="font-mono-num text-xs text-slate-200 truncate mt-0.5">
                        {extractReferralDisplay(referralTarget, broker.code)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopyReferral(broker)}
                      className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#131722] border border-white/[0.08] text-xs font-medium text-[#F8FAFC] hover:border-[#E5B95C]/50 transition-colors whitespace-nowrap shrink-0"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span className="text-emerald-300">Tersalin</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-[#E5B95C]" />
                          <span>Salin Link</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Primary & Secondary Actions */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-2 border-t border-white/[0.07]">
                  <button
                    type="button"
                    onClick={onLaunchWebApp}
                    className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#E5B95C] text-[#07080B] text-xs font-bold hover:bg-[#F3D283] transition-colors whitespace-nowrap"
                  >
                    <span>Tautkan Akun {broker.name}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <a
                    href={referralTarget}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl bg-[#131722] border border-white/[0.09] text-xs font-semibold text-[#F8FAFC] hover:border-[#E5B95C]/45 transition-colors whitespace-nowrap"
                  >
                    <span>{broker.ibLink ? 'Daftar Partner' : 'Portal Resmi'}</span>
                    <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
