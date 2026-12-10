import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Info,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { BrokerLogo } from '../BrandAssets.tsx';
import { Lang } from '../../lib/i18n.ts';
import {
  CommissionScheme,
  DEFAULT_REBATE_CONFIG,
  DEFAULT_VIP_TIER_REBATE_RULES,
  RebateSystemConfig,
  VipTierKey,
  calculateRebateEstimate,
  FALLBACK_USD_IDR_RATE,
  findSymbolSpec,
  getDefaultPartnerRateUsdPerLot,
  getDefaultSpreadPipsForRule,
  getPreferredSymbolsForRule,
  getVipTierRebateRule,
  mergeAccountRulesWithBrokerList,
} from '../../lib/rebateCatalog.ts';

export interface LandingBrokerAccountType {
  id: number;
  name: string;
  rebateRate: string;
  rebateModel: string;
  minDeposit: string;
  spreadInfo: string;
  commissionInfo?: string;
  platform?: string;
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
    descriptionEn:
      'Ultra-fast execution with institutional liquidity, instant withdrawals, and Standard to Raw Spread accounts.',
    officialUrl: 'https://www.exness.com',
    ibLink: 'https://one.exnessonelink.com/a/phupbd8jd8',
    accountTypes: [],
  },
  {
    id: 2,
    code: 'hfm',
    name: 'HFM',
    descriptionId:
      'Broker multi-regulasi dengan struktur komisi mitra transparan, fleksibel untuk akun Cent, Premium, Pro, hingga Zero.',
    descriptionEn:
      'Multi-regulated broker with transparent partner commissions across Cent, Premium, Pro, and Zero accounts.',
    officialUrl: 'https://www.hfm.com',
    ibLink: 'https://www.hfm.com/sv/id/hfapp?refid=30532365',
    accountTypes: [],
  },
];

const BOOSTER_SIM_OPTIONS = [0, 3, 5, 10, 15];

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
  rebateConfig,
  usdIdrRate,
  onLaunchWebApp,
  lang = 'id',
}: {
  brokers: LandingBroker[];
  rebateConfig?: RebateSystemConfig;
  usdIdrRate: number;
  onLaunchWebApp: () => void;
  lang?: Lang;
}) {
  const effectiveBrokers = brokers.length > 0 ? brokers : FALLBACK_BROKERS;
  const config = rebateConfig || DEFAULT_REBATE_CONFIG;
  const isEn = lang === 'en';

  const [selectedBrokerCode, setSelectedBrokerCode] = useState<string>('exness');
  const activeBroker =
    effectiveBrokers.find((b) => b.code === selectedBrokerCode) || effectiveBrokers[0];

  const mergedAccounts = useMemo(
    () =>
      mergeAccountRulesWithBrokerList(
        config,
        activeBroker?.code || 'exness',
        activeBroker?.accountTypes || []
      ),
    [config, activeBroker]
  );

  const [selectedAcctKey, setSelectedAcctKey] = useState<string>('raw spread');
  const activeAccount = useMemo(
    () =>
      mergedAccounts.find((a) => a.commissionRule.accountTypeKey === selectedAcctKey) ||
      mergedAccounts[0],
    [mergedAccounts, selectedAcctKey]
  );

  const activeRule = activeAccount?.commissionRule || config.accounts[0];
  const sortedSymbols = useMemo(
    () => getPreferredSymbolsForRule(activeRule, config.symbols),
    [activeRule, config.symbols]
  );

  const [selectedSymbolCode, setSelectedSymbolCode] = useState<string>('XAUUSD');
  const symbolSpec = useMemo(
    () => findSymbolSpec(selectedSymbolCode, config.symbols),
    [selectedSymbolCode, config.symbols]
  );

  const [schemeOverride, setSchemeOverride] = useState<CommissionScheme | null>(null);
  const activeScheme: CommissionScheme =
    schemeOverride && activeRule.supportedSchemes.includes(schemeOverride)
      ? schemeOverride
      : activeRule.defaultScheme;

  const defaultFixedRate = getDefaultPartnerRateUsdPerLot(activeRule, symbolSpec.code);
  const defaultSpreadPips = getDefaultSpreadPipsForRule(activeRule, symbolSpec);

  const [customFixedRate, setCustomFixedRate] = useState<string>(defaultFixedRate.toFixed(2));
  const [customSpreadPips, setCustomSpreadPips] = useState<string>(defaultSpreadPips.toFixed(1));
  const [customSpreadSharePct, setCustomSpreadSharePct] = useState<string>(
    String(activeRule.partnerSpreadSharePct)
  );
  const [selectedVipTier, setSelectedVipTier] = useState<VipTierKey>('bronze');
  const [boosterPct, setBoosterPct] = useState<number>(0);
  const [monthlyLots, setMonthlyLots] = useState<number>(15);

  const vipTierList =
    config.vipTiers && config.vipTiers.length > 0
      ? config.vipTiers
      : DEFAULT_VIP_TIER_REBATE_RULES;
  const activeTierRule = getVipTierRebateRule(config, selectedVipTier);
  const tierSafeMaxPct = Math.min(config.maxTotalPayoutPct, activeTierRule.maxWithBoosterPct);

  // Sync defaults cleanly when broker, account type, or symbol changes
  useEffect(() => {
    setCustomFixedRate(defaultFixedRate.toFixed(2));
    setCustomSpreadPips(defaultSpreadPips.toFixed(1));
    setCustomSpreadSharePct(String(activeRule.partnerSpreadSharePct));
  }, [
    activeBroker?.code,
    activeRule.accountTypeKey,
    symbolSpec.code,
    defaultFixedRate,
    defaultSpreadPips,
    activeRule.partnerSpreadSharePct,
  ]);

  const estimate = useMemo(
    () =>
      calculateRebateEstimate({
        scheme: activeScheme,
        lots: monthlyLots,
        fixedPartnerRateUsdPerLot: Number(customFixedRate) || 0,
        typicalSpreadPips: Number(customSpreadPips) || 0,
        pipValueUsdPerLot: symbolSpec.pipValueUsdPerLot,
        partnerSpreadSharePct: Number(customSpreadSharePct) || 0,
        baseMemberSharePct: activeTierRule.baseRebatePct,
        vipBonusPct: 0,
        boosterPct,
        maxTotalPayoutPct: tierSafeMaxPct,
        usdIdrRate,
        isCentAccount: activeRule.isCentAccount,
      }),
    [
      activeScheme,
      monthlyLots,
      customFixedRate,
      customSpreadPips,
      symbolSpec.pipValueUsdPerLot,
      customSpreadSharePct,
      activeTierRule.baseRebatePct,
      boosterPct,
      tierSafeMaxPct,
      usdIdrRate,
      activeRule.isCentAccount,
    ]
  );

  const sliderPct = Math.min(100, Math.max(0, ((monthlyLots - 1) / (200 - 1)) * 100));

  const handleSelectBroker = (code: string) => {
    setSelectedBrokerCode(code);
    setSchemeOverride(null);
    const nextAccounts = mergeAccountRulesWithBrokerList(config, code, []);
    const firstKey = nextAccounts[0]?.commissionRule.accountTypeKey || 'standard';
    setSelectedAcctKey(firstKey);
    if (code === 'hfm' && firstKey === 'pro') {
      setSelectedSymbolCode('XAUUSDR');
    } else if (selectedSymbolCode === 'XAUUSDR' || selectedSymbolCode === 'EURUSDR') {
      setSelectedSymbolCode(selectedSymbolCode.replace(/R$/, ''));
    }
  };

  const handleSelectAccount = (key: string) => {
    setSelectedAcctKey(key);
    setSchemeOverride(null);
    if (activeBroker?.code === 'hfm' && key === 'pro' && selectedSymbolCode === 'XAUUSD') {
      setSelectedSymbolCode('XAUUSDR');
    } else if (activeBroker?.code === 'hfm' && key === 'pro' && selectedSymbolCode === 'EURUSD') {
      setSelectedSymbolCode('EURUSDR');
    } else if (
      !(activeBroker?.code === 'hfm' && key === 'pro') &&
      (selectedSymbolCode === 'XAUUSDR' || selectedSymbolCode === 'EURUSDR')
    ) {
      setSelectedSymbolCode(selectedSymbolCode.replace(/R$/, ''));
    }
  };

  const resetInputsToDefault = () => {
    setSchemeOverride(null);
    setCustomFixedRate(defaultFixedRate.toFixed(2));
    setCustomSpreadPips(defaultSpreadPips.toFixed(1));
    setCustomSpreadSharePct(String(activeRule.partnerSpreadSharePct));
  };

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
              <span>
                {isEn
                  ? 'Dual-Scheme Cashback Simulator'
                  : 'Simulasi Cashback 2 Skema Komisi'}
              </span>
            </div>
            <h2
              className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]"
              style={{ textWrap: 'balance' }}
            >
              {isEn
                ? 'Simulate Rebates by Broker, Account Type & Symbol'
                : 'Hitung Estimasi Rebate per Broker, Tipe Akun & Simbol'}
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-400 max-w-md">
            {isEn
              ? 'Supports both Fixed Commission per Lot (USD) and Spread Share (%) schemes with editable symbol rates as your partner level grows.'
              : 'Mendukung skema Komisi Tetap per Lot (USD) dan Bagian Spread (%) dengan opsi penyesuaian rate per simbol sesuai kenaikan level mitra.'}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Controls Column */}
          <div className="lg:col-span-7 rounded-2xl bg-[#131722] border border-white/[0.07] p-5 sm:p-7 flex flex-col justify-between space-y-5">
            {/* Step 1 & 2: Broker & Account Type */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
              <div className="sm:col-span-5 space-y-2">
                <label className="block text-xs font-medium text-slate-300">
                  {isEn ? '1. Partner Broker' : '1. Broker Partner'}
                </label>
                <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#07080B] border border-white/[0.07]">
                  {effectiveBrokers.map((b) => {
                    const active = b.code === activeBroker?.code;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => handleSelectBroker(b.code)}
                        className={`min-h-[40px] px-2.5 py-1.5 rounded-lg flex items-center justify-center transition-all whitespace-nowrap ${
                          active
                            ? 'bg-[#1D2332] border border-[#E5B95C]/45 shadow-sm'
                            : 'opacity-70 hover:opacity-100 border border-transparent'
                        }`}
                      >
                        <BrokerLogo code={b.code} compact className="h-5" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="sm:col-span-7 space-y-2">
                <label className="block text-xs font-medium text-slate-300">
                  {isEn ? '2. Account Type' : '2. Tipe Akun'}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {mergedAccounts.map((acct) => {
                    const key = acct.commissionRule.accountTypeKey;
                    const active = key === activeRule.accountTypeKey;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleSelectAccount(key)}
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

            {/* Step 3: Symbol Selector & Scheme Switch */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-white/[0.07]">
              <div className="space-y-2">
                <label
                  htmlFor="jfx-sim-symbol"
                  className="block text-xs font-medium text-slate-300"
                >
                  {isEn ? '3. Trading Symbol' : '3. Simbol Instrumen'}
                </label>
                <select
                  id="jfx-sim-symbol"
                  value={symbolSpec.code}
                  onChange={(e) => setSelectedSymbolCode(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#07080B] border border-white/[0.10] px-3 py-2 text-xs font-semibold text-[#F8FAFC] focus:outline-none focus:border-[#E5B95C]/60"
                >
                  {sortedSymbols.map((sym) => (
                    <option key={sym.code} value={sym.code}>
                      {sym.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <span className="block text-xs font-medium text-slate-300">
                  {isEn ? '4. Commission Scheme' : '4. Skema Komisi'}
                </span>
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#07080B] border border-white/[0.07]">
                  {(
                    [
                      ['fixed_per_lot', isEn ? 'Fixed $/Lot' : 'Tetap $/Lot'],
                      ['spread_share', isEn ? 'Spread %' : 'Bagian Spread %'],
                    ] as const
                  ).map(([schemeVal, label]) => {
                    const supported = activeRule.supportedSchemes.includes(schemeVal);
                    const active = activeScheme === schemeVal;
                    return (
                      <button
                        key={schemeVal}
                        type="button"
                        disabled={!supported}
                        onClick={() => setSchemeOverride(schemeVal)}
                        className={`min-h-[34px] px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-[#E5B95C] text-[#07080B]'
                            : supported
                            ? 'text-slate-300 hover:text-white'
                            : 'text-slate-600 cursor-not-allowed'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Editable Rate Parameters per Scheme (supports partner level simulation) */}
            <div className="rounded-xl bg-[#07080B]/80 border border-white/[0.07] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[#E5B95C]">
                  {activeScheme === 'fixed_per_lot'
                    ? isEn
                      ? `Fixed Partner Commission (${symbolSpec.code})`
                      : `Parameter Komisi Tetap per Lot (${symbolSpec.code})`
                    : isEn
                    ? `Spread-Share Parameters (${symbolSpec.code})`
                    : `Parameter Bagian Spread (${symbolSpec.code})`}
                </span>
                <button
                  type="button"
                  onClick={resetInputsToDefault}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-[#F9ECC4] transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{isEn ? 'Reset Default' : 'Reset Awal'}</span>
                </button>
              </div>

              {activeScheme === 'fixed_per_lot' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="jfx-sim-fixed-rate"
                      className="block text-[11px] text-slate-400 mb-1"
                    >
                      {isEn
                        ? 'Partner IB Rate / Lot (USD)'
                        : 'Komisi Partner / Lot (USD)'}
                    </label>
                    <input
                      id="jfx-sim-fixed-rate"
                      type="number"
                      min={0}
                      step="0.01"
                      value={customFixedRate}
                      onChange={(e) => setCustomFixedRate(e.target.value)}
                      className="w-full rounded-lg bg-[#131722] border border-white/[0.10] px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                    />
                    <p className="text-[10px] text-slate-500 mt-1">
                      {isEn
                        ? `Initial level ref: $${defaultFixedRate.toFixed(2)}/lot`
                        : `Ref. level awal: $${defaultFixedRate.toFixed(2)}/lot`}
                    </p>
                  </div>
                  <div>
                    <label
                      htmlFor="jfx-sim-vip-tier"
                      className="block text-[11px] text-slate-400 mb-1"
                    >
                      {isEn ? 'VIP Membership Tier' : 'Level VIP Member'}
                    </label>
                    <select
                      id="jfx-sim-vip-tier"
                      value={selectedVipTier}
                      onChange={(e) => setSelectedVipTier(e.target.value as VipTierKey)}
                      className="w-full rounded-lg bg-[#131722] border border-white/[0.10] px-3 py-2 text-xs text-[#F8FAFC]"
                    >
                      {vipTierList.map((t) => (
                        <option key={t.tier} value={t.tier}>
                          {t.name} ({t.baseRebatePct}% · {isEn ? 'Max' : 'Maks'} {t.maxWithBoosterPct}%)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="jfx-sim-booster-fixed"
                      className="block text-[11px] text-slate-400 mb-1"
                    >
                      {isEn ? 'Cashback Booster' : 'Cashback Booster'}
                    </label>
                    <select
                      id="jfx-sim-booster-fixed"
                      value={boosterPct}
                      onChange={(e) => setBoosterPct(Number(e.target.value))}
                      className="w-full rounded-lg bg-[#131722] border border-white/[0.10] px-3 py-2 text-xs text-[#F8FAFC]"
                    >
                      {BOOSTER_SIM_OPTIONS.map((b) => (
                        <option key={b} value={b}>
                          {b === 0 ? (isEn ? 'None (+0%)' : 'Tanpa Booster (+0%)') : `+${b}% Booster`}
                        </option>
                      ))}
                    </select>
                    <p className="text-[10px] text-slate-500 mt-1">
                      {isEn
                        ? `Tier cap: ${tierSafeMaxPct}% max`
                        : `Batas tier aman: maks. ${tierSafeMaxPct}%`}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div>
                    <label
                      htmlFor="jfx-sim-spread-pips"
                      className="block text-[11px] text-slate-400 mb-1"
                    >
                      {isEn ? 'Est. Spread (Pips)' : 'Est. Spread (Pips)'}
                    </label>
                    <input
                      id="jfx-sim-spread-pips"
                      type="number"
                      min={0}
                      step="0.1"
                      value={customSpreadPips}
                      onChange={(e) => setCustomSpreadPips(e.target.value)}
                      className="w-full rounded-lg bg-[#131722] border border-white/[0.10] px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="jfx-sim-spread-pct"
                      className="block text-[11px] text-slate-400 mb-1"
                    >
                      {isEn ? 'Partner Share (%)' : 'Bagian Mitra (%)'}
                    </label>
                    <input
                      id="jfx-sim-spread-pct"
                      type="number"
                      min={0}
                      max={100}
                      step="1"
                      value={customSpreadSharePct}
                      onChange={(e) => setCustomSpreadSharePct(e.target.value)}
                      className="w-full rounded-lg bg-[#131722] border border-white/[0.10] px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="jfx-sim-vip-spread"
                      className="block text-[11px] text-slate-400 mb-1"
                    >
                      {isEn ? 'VIP Tier' : 'Level VIP'}
                    </label>
                    <select
                      id="jfx-sim-vip-spread"
                      value={selectedVipTier}
                      onChange={(e) => setSelectedVipTier(e.target.value as VipTierKey)}
                      className="w-full rounded-lg bg-[#131722] border border-white/[0.10] px-3 py-2 text-xs text-[#F8FAFC]"
                    >
                      {vipTierList.map((t) => (
                        <option key={t.tier} value={t.tier}>
                          {t.name} ({t.baseRebatePct}% / {t.maxWithBoosterPct}%)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="jfx-sim-booster-spread"
                      className="block text-[11px] text-slate-400 mb-1"
                    >
                      {isEn ? 'Booster' : 'Booster'}
                    </label>
                    <select
                      id="jfx-sim-booster-spread"
                      value={boosterPct}
                      onChange={(e) => setBoosterPct(Number(e.target.value))}
                      className="w-full rounded-lg bg-[#131722] border border-white/[0.10] px-3 py-2 text-xs text-[#F8FAFC]"
                    >
                      {BOOSTER_SIM_OPTIONS.map((b) => (
                        <option key={b} value={b}>
                          +{b}%
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Step 5: Lot Slider */}
            <div className="space-y-3 pt-2 border-t border-white/[0.07]">
              <div className="flex items-baseline justify-between gap-4">
                <label
                  htmlFor="jfx-lot-slider"
                  className="text-xs font-medium text-slate-300"
                >
                  {isEn ? '5. Monthly Trading Volume' : '5. Volume Trading Bulanan'}
                </label>
                <div className="flex items-baseline gap-1.5">
                  <span className="font-mono-num text-2xl sm:text-3xl font-bold text-[#F9ECC4]">
                    {monthlyLots}
                  </span>
                  <span className="text-xs font-medium text-slate-400">
                    {activeRule.isCentAccount
                      ? isEn
                        ? 'Cent Lots / mo'
                        : 'Lot Cent / bln'
                      : isEn
                      ? 'Lots / month'
                      : 'Lot / bulan'}
                  </span>
                </div>
              </div>

              <input
                id="jfx-lot-slider"
                type="range"
                min={1}
                max={200}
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
                  {[5, 15, 30, 75, 150].map((preset) => (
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
                  {activeBroker?.name} · {activeRule.accountTypeName} · {symbolSpec.code}
                </span>
              </div>
            </div>
          </div>

          {/* Output Summary Column */}
          <div className="lg:col-span-5 rounded-2xl bg-[#131722] border border-[#E5B95C]/30 p-5 sm:p-7 flex flex-col justify-between space-y-5 relative overflow-hidden">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 right-0 w-48 h-48 rounded-full opacity-40 blur-3xl"
              style={{
                background: 'radial-gradient(circle, rgba(229,185,92,0.22) 0%, transparent 70%)',
              }}
            />

            <div className="relative space-y-4">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <span>
                  {isEn ? 'Simulated User Cashback' : 'Estimasi Cashback User'}
                </span>
                <span className="font-mono-num text-[#E5B95C] font-semibold">
                  {estimate.effectiveMemberSharePct.toFixed(0)}%{' '}
                  {isEn ? 'of partner comm.' : 'dari komisi mitra'}
                </span>
              </div>

              <div>
                <div className="font-mono-num text-3xl sm:text-4xl font-extrabold tracking-tight jfx-text-champagne">
                  $
                  {estimate.memberCashbackTotalUsd.toLocaleString('en-US', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </div>
                <div className="font-mono-num text-base sm:text-lg font-semibold text-emerald-400 mt-1">
                  ≈ Rp {estimate.memberCashbackTotalIdr.toLocaleString('id-ID')}
                  <span className="text-xs font-normal text-slate-400 ml-1.5">
                    {isEn ? '/ month (est.)' : '/ bulan (estimasi)'}
                  </span>
                </div>
              </div>

              {/* Transparent Two-Stage Breakdown */}
              <div className="rounded-xl bg-[#07080B]/80 border border-white/[0.07] p-3.5 space-y-2 text-xs">
                {activeScheme === 'spread_share' && estimate.spreadCostPerLotUsd !== null && (
                  <div className="flex justify-between text-slate-400">
                    <span>{isEn ? 'Est. Spread Cost / Lot' : 'Est. Biaya Spread / Lot'}</span>
                    <span className="font-mono-num text-slate-200">
                      ${estimate.spreadCostPerLotUsd.toFixed(2)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-slate-400">
                  <span>
                    {activeScheme === 'fixed_per_lot'
                      ? isEn
                        ? 'Partner IB Comm. / Lot'
                        : 'Komisi Mitra / Lot'
                      : isEn
                      ? `Partner Share (${customSpreadSharePct}% spread)`
                      : `Komisi Mitra (${customSpreadSharePct}% spread)`}
                  </span>
                  <span className="font-mono-num text-[#F8FAFC]">
                    ${estimate.partnerCommissionPerLotUsd.toFixed(2)} / lot
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>
                    {isEn ? 'Member Cashback / Lot' : 'Estimasi Cashback / Lot'}
                  </span>
                  <span className="font-mono-num font-bold text-[#F9ECC4]">
                    ${estimate.memberCashbackPerLotUsd.toFixed(2)} / lot
                  </span>
                </div>
                <div className="flex justify-between text-slate-400 pt-1.5 border-t border-white/[0.06]">
                  <span>
                    {isEn
                      ? `${activeTierRule.name} Tier Safe Ceiling`
                      : `Batas Aman Tier ${activeTierRule.name}`}
                  </span>
                  <span className="font-mono-num text-emerald-400">
                    {estimate.effectiveMemberSharePct.toFixed(0)}% /{' '}
                    {estimate.effectiveMaxPayoutPct.toFixed(0)}% max
                    {estimate.wasCapped ? ' (capped)' : ''}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl bg-[#07080B]/70 border border-white/[0.06] p-3">
                  <div className="text-slate-400">
                    {isEn ? '12-Month Projection' : 'Proyeksi 12 Bulan'}
                  </div>
                  <div className="font-mono-num text-sm sm:text-base font-bold text-[#F8FAFC] mt-1">
                    ${estimate.yearlyCashbackUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}
                  </div>
                </div>
                <div className="rounded-xl bg-[#07080B]/70 border border-white/[0.06] p-3">
                  <div className="text-slate-400">
                    {isEn ? 'Reference Rate' : 'Kurs Referensi'}
                  </div>
                  <div className="font-mono-num text-sm sm:text-base font-bold text-[#F8FAFC] mt-1">
                    Rp {Math.round(usdIdrRate).toLocaleString('id-ID')}
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-[#07080B]/60 border border-[#E5B95C]/20 p-3 flex items-start gap-2 text-[11px] leading-relaxed text-slate-400">
                <Info className="w-4 h-4 text-[#E5B95C] shrink-0 mt-0.5" />
                <span>
                  {isEn
                    ? 'Estimation Notice: Calculator outputs are simulated estimates only. Actual commissions and cashback depend on account type, symbol, broker partner tier, spread conditions, and official partner reports.'
                    : 'Catatan Estimasi: Hasil kalkulator bersifat simulasi perkiraan. Komisi dan cashback aktual bergantung pada jenis akun, simbol, level mitra, kondisi spread, serta aturan masing-masing broker.'}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={onLaunchWebApp}
              className="relative w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#E5B95C] text-[#07080B] text-xs sm:text-sm font-bold hover:bg-[#F3D283] transition-colors whitespace-nowrap"
            >
              <span>
                {isEn ? 'Link Account & Start Earning' : 'Tautkan Akun & Mulai Kumpulkan'}
              </span>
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
  rebateConfig,
  onLaunchWebApp,
  lang = 'id',
}: {
  brokers: LandingBroker[];
  rebateConfig?: RebateSystemConfig;
  onLaunchWebApp: () => void;
  lang?: Lang;
}) {
  const effectiveBrokers = brokers.length > 0 ? brokers : FALLBACK_BROKERS;
  const config = rebateConfig || DEFAULT_REBATE_CONFIG;
  const [selectedTabs, setSelectedTabs] = useState<Record<string, string>>({});
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const isEn = lang === 'en';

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
              {isEn ? 'Official Partner Commission Matrix' : 'Tabel Komisi Mitra Resmi'}
            </span>
            <h2
              className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]"
              style={{ textWrap: 'balance' }}
            >
              {isEn ? 'Integrated Partner Brokers' : 'Broker Partner Terintegrasi'}
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-400 max-w-md">
            {isEn
              ? 'Open a new account via our partner link or attach your eligible MT4/MT5 account. Commission tables reflect initial partner estimates.'
              : 'Buka akun baru melalui link partner atau tautkan akun MT4/MT5 yang memenuhi syarat. Tabel menampilkan estimasi struktur komisi mitra level awal.'}
          </p>
        </div>

        {/* Bento Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {effectiveBrokers.map((broker) => {
            const mergedTypes = mergeAccountRulesWithBrokerList(
              config,
              broker.code,
              broker.accountTypes || []
            );
            const activeKey =
              selectedTabs[broker.code] ?? mergedTypes[0]?.commissionRule.accountTypeKey;
            const activeItem =
              mergedTypes.find((t) => t.commissionRule.accountTypeKey === activeKey) ||
              mergedTypes[0];
            const activeRule = activeItem?.commissionRule || config.accounts[0];

            const sampleSymbols =
              broker.code.toLowerCase() === 'hfm' && activeRule.accountTypeKey === 'pro'
                ? ['XAUUSDR', 'EURUSDR', 'GBPUSD']
                : ['XAUUSD', 'EURUSD', 'GBPUSD'];

            const referralTarget = broker.ibLink || broker.officialUrl;
            const isCopied = copiedCode === broker.code;

            return (
              <div
                key={broker.id}
                className="lg:col-span-6 rounded-2xl bg-[#0D1017] border border-white/[0.07] p-5 sm:p-7 flex flex-col justify-between space-y-5 hover:border-[#E5B95C]/30 transition-colors"
              >
                <div className="space-y-5">
                  {/* Top Header */}
                  <div className="flex items-start justify-between gap-4">
                    <BrokerLogo code={broker.code} />
                    <div className="text-right shrink-0">
                      <div className="text-[11px] text-slate-400">
                        {isEn
                          ? `Share ${getVipTierRebateRule(config, 'bronze').baseRebatePct}%–${getVipTierRebateRule(config, 'platinum').baseRebatePct}% (Max ${config.maxTotalPayoutPct}%)`
                          : `Share ${getVipTierRebateRule(config, 'bronze').baseRebatePct}%–${getVipTierRebateRule(config, 'platinum').baseRebatePct}% (Maks ${config.maxTotalPayoutPct}%)`}
                      </div>
                      <div className="font-mono-num text-xs font-bold text-[#E5B95C] mt-0.5">
                        {activeRule.defaultScheme === 'fixed_per_lot'
                          ? isEn
                            ? 'Fixed USD / Lot'
                            : 'Komisi Tetap / Lot'
                          : `${activeRule.partnerSpreadSharePct}% Spread Share`}
                      </div>
                    </div>
                  </div>

                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                    {isEn ? broker.descriptionEn || broker.descriptionId : broker.descriptionId}
                  </p>

                  {/* Interactive Account Type Tabs */}
                  {mergedTypes.length > 0 && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                        {mergedTypes.map((t) => {
                          const key = t.commissionRule.accountTypeKey;
                          const selected = key === activeRule.accountTypeKey;
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() =>
                                setSelectedTabs((prev) => ({ ...prev, [broker.code]: key }))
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

                      {/* Account Scheme Meta */}
                      <div className="grid grid-cols-3 gap-2.5 rounded-xl bg-[#131722] border border-white/[0.07] p-3 text-xs">
                        <div>
                          <div className="text-[11px] text-slate-400">
                            {isEn ? 'Scheme' : 'Skema'}
                          </div>
                          <div className="font-semibold text-[#F9ECC4] mt-0.5 truncate">
                            {activeRule.defaultScheme === 'fixed_per_lot'
                              ? isEn
                                ? 'Fixed / Lot'
                                : 'Tetap / Lot'
                              : `${activeRule.partnerSpreadSharePct}% Spread`}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-400">Min. Deposit</div>
                          <div className="font-mono-num font-semibold text-[#F8FAFC] mt-0.5">
                            {activeItem.minDeposit}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-400">Spread</div>
                          <div className="font-semibold text-[#F8FAFC] mt-0.5 truncate">
                            {activeItem.spreadInfo}
                          </div>
                        </div>
                      </div>

                      {/* Per-Symbol Commission & Estimated Member Cashback Table */}
                      <div className="rounded-xl bg-[#131722] border border-white/[0.07] overflow-hidden text-xs">
                        <div className="grid grid-cols-3 px-3 py-2 bg-[#07080B]/70 text-[11px] font-medium text-slate-400 border-b border-white/[0.06]">
                          <span>{isEn ? 'Symbol' : 'Simbol'}</span>
                          <span className="text-right">
                            {activeRule.defaultScheme === 'fixed_per_lot'
                              ? isEn
                                ? 'Partner / Lot'
                                : 'Komisi Mitra'
                              : isEn
                              ? 'Spread Share'
                              : 'Bagian Spread'}
                          </span>
                          <span className="text-right">
                            {isEn ? 'Est. User Rebate' : 'Est. Rebate User'}
                          </span>
                        </div>
                        <div className="divide-y divide-white/[0.06]">
                          {sampleSymbols.map((symCode) => {
                            const sym = findSymbolSpec(symCode, config.symbols);
                            const partnerFixed = getDefaultPartnerRateUsdPerLot(activeRule, sym.code);
                            const spreadPips = getDefaultSpreadPipsForRule(activeRule, sym);
                            const rowEst = calculateRebateEstimate({
                              scheme: activeRule.defaultScheme,
                              lots: 1,
                              fixedPartnerRateUsdPerLot: partnerFixed,
                              typicalSpreadPips: spreadPips,
                              pipValueUsdPerLot: sym.pipValueUsdPerLot,
                              partnerSpreadSharePct: activeRule.partnerSpreadSharePct,
                              baseMemberSharePct: config.baseMemberSharePct,
                              maxTotalPayoutPct: config.maxTotalPayoutPct,
                              usdIdrRate: FALLBACK_USD_IDR_RATE,
                              isCentAccount: activeRule.isCentAccount,
                            });

                            return (
                              <div
                                key={symCode}
                                className="grid grid-cols-3 px-3 py-2 items-center font-mono-num"
                              >
                                <span className="font-semibold text-[#F8FAFC]">{sym.code}</span>
                                <span className="text-right text-slate-300">
                                  {activeRule.defaultScheme === 'fixed_per_lot'
                                    ? `$${partnerFixed.toFixed(2)}/lot`
                                    : `${activeRule.partnerSpreadSharePct}% (~$${rowEst.partnerCommissionPerLotUsd.toFixed(2)})`}
                                </span>
                                <span className="text-right font-bold text-[#F9ECC4]">
                                  ~${rowEst.memberCashbackPerLotUsd.toFixed(2)}/lot
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Direct Copy Partner Link Box (IB Link preserved intact) */}
                  <div className="flex items-center justify-between gap-3 rounded-xl bg-[#07080B] border border-white/[0.07] px-3.5 py-2.5">
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-400">
                        {isEn
                          ? 'Official Partner Referral Link / Code'
                          : 'Link / Kode Referral Resmi'}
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
                          <span className="text-emerald-300">{isEn ? 'Copied' : 'Tersalin'}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-[#E5B95C]" />
                          <span>{isEn ? 'Copy Link' : 'Salin Link'}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Primary & Secondary Actions */}
                <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                    <button
                      type="button"
                      onClick={onLaunchWebApp}
                      className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#E5B95C] text-[#07080B] text-xs font-bold hover:bg-[#F3D283] transition-colors whitespace-nowrap"
                    >
                      <span>
                        {isEn ? `Link ${broker.name} Account` : `Tautkan Akun ${broker.name}`}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <a
                      href={referralTarget}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[44px] inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl bg-[#131722] border border-white/[0.09] text-xs font-semibold text-[#F8FAFC] hover:border-[#E5B95C]/45 transition-colors whitespace-nowrap"
                    >
                      <span>
                        {broker.ibLink
                          ? isEn
                            ? 'Register Partner'
                            : 'Daftar Partner'
                          : isEn
                          ? 'Official Portal'
                          : 'Portal Resmi'}
                      </span>
                      <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
                    </a>
                  </div>
                  <p className="text-[10px] text-slate-500 leading-relaxed">
                    {isEn
                      ? '* Figures above are simulated estimates. Actual payouts follow confirmed broker reports, symbol specs, and partner tier rules.'
                      : '* Angka di atas adalah estimasi simulasi. Cashback aktual mengikuti laporan komisi broker terverifikasi, simbol, dan aturan level mitra.'}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
