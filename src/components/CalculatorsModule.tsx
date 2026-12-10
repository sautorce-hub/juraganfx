import React, { useEffect, useMemo, useState } from 'react';
import { Calculator, Info, RotateCcw } from 'lucide-react';
import { Lang } from '../lib/i18n.ts';
import {
  CommissionScheme,
  DEFAULT_REBATE_CONFIG,
  DEFAULT_VIP_TIER_REBATE_RULES,
  RebateSystemConfig,
  VipTierKey,
  calculateRebateEstimate,
  findSymbolSpec,
  getDefaultPartnerRateUsdPerLot,
  getDefaultSpreadPipsForRule,
  getPreferredSymbolsForRule,
  getVipTierRebateRule,
  FALLBACK_USD_IDR_RATE,
  mergeAccountRulesWithBrokerList,
} from '../lib/rebateCatalog.ts';

interface InstrumentSpec {
  symbol: string;
  contractSize: number;
  pipSize: number;
  defaultPrice: number;
  label: string;
}

interface CalcBrokerOption {
  id: number;
  code: string;
  name: string;
  accountTypes: Array<{
    id: number;
    name: string;
    rebateRate: string;
    rebateModel: string;
    minDeposit: string;
    spreadInfo: string;
  }>;
}

const INSTRUMENTS: InstrumentSpec[] = [
  { symbol: 'EUR/USD', contractSize: 100000, pipSize: 0.0001, defaultPrice: 1.08, label: 'FX Major (100,000 units/lot)' },
  { symbol: 'GBP/USD', contractSize: 100000, pipSize: 0.0001, defaultPrice: 1.26, label: 'FX Major (100,000 units/lot)' },
  { symbol: 'USD/JPY', contractSize: 100000, pipSize: 0.01, defaultPrice: 152.0, label: 'FX JPY Pair (100,000 units/lot)' },
  { symbol: 'XAU/USD', contractSize: 100, pipSize: 0.1, defaultPrice: 3781.0, label: 'Gold Spot (100 oz/lot)' },
  { symbol: 'XAG/USD', contractSize: 5000, pipSize: 0.01, defaultPrice: 31.0, label: 'Silver Spot (5,000 oz/lot)' },
  { symbol: 'BTC/USD', contractSize: 1, pipSize: 1.0, defaultPrice: 90000.0, label: 'Bitcoin CFD (1 BTC/lot)' },
  { symbol: 'ETH/USD', contractSize: 10, pipSize: 0.1, defaultPrice: 1463.0, label: 'Ethereum CFD (10 ETH/lot)' },
];

type CalcTab = 'position' | 'pip' | 'margin' | 'pnl' | 'rr' | 'exposure' | 'rebate' | 'converter' | 'compounding';

export function CalculatorsModule({
  lang,
  usdToIdrRate,
  brokers,
  rebateConfig,
  userVipBonusPct = 0,
}: {
  lang: Lang;
  usdToIdrRate: number | null;
  brokers?: CalcBrokerOption[];
  rebateConfig?: RebateSystemConfig;
  userVipBonusPct?: number;
}) {
  const [tab, setTab] = useState<CalcTab>('position');
  const [symbol, setSymbol] = useState('XAU/USD');
  const [balance, setBalance] = useState('1000');
  const [riskPct, setRiskPct] = useState('1');
  const [stopLossPips, setStopLossPips] = useState('30');
  const [lots, setLots] = useState('0.10');
  const [leverage, setLeverage] = useState('500');
  const [entryPrice, setEntryPrice] = useState('3781');
  const [exitPrice, setExitPrice] = useState('3796');
  const [direction, setDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [tpPips, setTpPips] = useState('60');
  const [monthlyLots, setMonthlyLots] = useState('15');
  const effectiveConfig = rebateConfig || DEFAULT_REBATE_CONFIG;
  const brokerChoices: CalcBrokerOption[] =
    brokers && brokers.length > 0
      ? brokers
      : [
          { id: 1, code: 'exness', name: 'Exness', accountTypes: [] },
          { id: 2, code: 'hfm', name: 'HFM', accountTypes: [] },
        ];
  const [rebateBrokerCode, setRebateBrokerCode] = useState<string>(brokerChoices[0]?.code || 'exness');
  const activeRebateBroker =
    brokerChoices.find((b) => b.code === rebateBrokerCode) || brokerChoices[0];
  const mergedRebateAccounts = useMemo(
    () =>
      mergeAccountRulesWithBrokerList(
        effectiveConfig,
        activeRebateBroker?.code || 'exness',
        activeRebateBroker?.accountTypes || []
      ),
    [effectiveConfig, activeRebateBroker]
  );
  const [rebateAcctKey, setRebateAcctKey] = useState<string>('raw spread');
  const activeRebateAcct = useMemo(
    () =>
      mergedRebateAccounts.find((a) => a.commissionRule.accountTypeKey === rebateAcctKey) ||
      mergedRebateAccounts[0],
    [mergedRebateAccounts, rebateAcctKey]
  );
  const activeRebateRule = activeRebateAcct?.commissionRule || effectiveConfig.accounts[0];
  const rebateSymbols = useMemo(
    () => getPreferredSymbolsForRule(activeRebateRule, effectiveConfig.symbols),
    [activeRebateRule, effectiveConfig.symbols]
  );
  const [rebateSymbolCode, setRebateSymbolCode] = useState<string>('XAUUSD');
  const rebateSymbolSpec = useMemo(
    () => findSymbolSpec(rebateSymbolCode, effectiveConfig.symbols),
    [rebateSymbolCode, effectiveConfig.symbols]
  );
  const [rebateSchemeOverride, setRebateSchemeOverride] = useState<CommissionScheme | null>(null);
  const activeRebateScheme: CommissionScheme =
    rebateSchemeOverride && activeRebateRule.supportedSchemes.includes(rebateSchemeOverride)
      ? rebateSchemeOverride
      : activeRebateRule.defaultScheme;

  const defaultFixedPartnerRate = getDefaultPartnerRateUsdPerLot(
    activeRebateRule,
    rebateSymbolSpec.code
  );
  const defaultRebateSpreadPips = getDefaultSpreadPipsForRule(
    activeRebateRule,
    rebateSymbolSpec
  );
  const [simFixedPartnerRate, setSimFixedPartnerRate] = useState(
    defaultFixedPartnerRate.toFixed(2)
  );
  const [simSpreadPips, setSimSpreadPips] = useState(defaultRebateSpreadPips.toFixed(1));
  const [simSpreadSharePct, setSimSpreadSharePct] = useState(
    String(activeRebateRule.partnerSpreadSharePct)
  );
  const initialVipTier: VipTierKey =
    userVipBonusPct >= 35
      ? 'diamond'
      : userVipBonusPct >= 30
      ? 'platinum'
      : userVipBonusPct >= 20
      ? 'gold'
      : userVipBonusPct >= 10
      ? 'silver'
      : 'bronze';
  const [selectedVipTier, setSelectedVipTier] = useState<VipTierKey>(initialVipTier);
  const [simBoosterPct, setSimBoosterPct] = useState('0');
  const vipTierChoices = useMemo(
    () =>
      effectiveConfig.vipTiers && effectiveConfig.vipTiers.length > 0
        ? effectiveConfig.vipTiers
        : DEFAULT_VIP_TIER_REBATE_RULES,
    [effectiveConfig.vipTiers]
  );
  const activeVipRule = useMemo(
    () => getVipTierRebateRule(effectiveConfig, selectedVipTier),
    [effectiveConfig, selectedVipTier]
  );

  useEffect(() => {
    setSimFixedPartnerRate(defaultFixedPartnerRate.toFixed(2));
    setSimSpreadPips(defaultRebateSpreadPips.toFixed(1));
    setSimSpreadSharePct(String(activeRebateRule.partnerSpreadSharePct));
  }, [
    activeRebateBroker?.code,
    activeRebateRule.accountTypeKey,
    rebateSymbolSpec.code,
    defaultFixedPartnerRate,
    defaultRebateSpreadPips,
    activeRebateRule.partnerSpreadSharePct,
  ]);
  const [convAmount, setConvAmount] = useState('100');
  const [convDir, setConvDir] = useState<'USD_IDR' | 'IDR_USD'>('USD_IDR');
  const [compMonths, setCompMonths] = useState('12');
  const [compMonthlyPct, setCompMonthlyPct] = useState('3');
  const [openPositionsCount, setOpenPositionsCount] = useState('3');
  const [avgRiskPerPosPct, setAvgRiskPerPosPct] = useState('1.0');
  const [maxDailyDDPct, setMaxDailyDDPct] = useState('4.0');

  const spec = useMemo(
    () => INSTRUMENTS.find((i) => i.symbol === symbol) || INSTRUMENTS[0],
    [symbol]
  );

  // Estimate pip value per 1.00 standard lot in USD
  const pipValuePerLotUsd = useMemo(() => {
    const px = Number(entryPrice) || spec.defaultPrice;
    if (symbol.endsWith('/USD')) {
      return spec.contractSize * spec.pipSize;
    }
    if (symbol === 'USD/JPY') {
      return (spec.contractSize * spec.pipSize) / Math.max(px, 1);
    }
    return spec.contractSize * spec.pipSize;
  }, [symbol, entryPrice, spec]);

  const positionResults = useMemo(() => {
    const bal = Math.max(0, Number(balance) || 0);
    const risk = Math.max(0, Number(riskPct) || 0);
    const sl = Math.max(0.1, Number(stopLossPips) || 0.1);
    const riskAmount = (bal * risk) / 100;
    const calcLots = riskAmount / (sl * pipValuePerLotUsd);
    return {
      riskAmount: riskAmount.toFixed(2),
      lots: calcLots.toFixed(2),
      miniLots: (calcLots * 10).toFixed(1),
      microLots: (calcLots * 100).toFixed(0),
    };
  }, [balance, riskPct, stopLossPips, pipValuePerLotUsd]);

  const marginEstimate = useMemo(() => {
    const l = Math.max(0, Number(lots) || 0);
    const lev = Math.max(1, Number(leverage) || 1);
    const px = Math.max(0.0001, Number(entryPrice) || spec.defaultPrice);
    const notional = symbol.startsWith('USD/') ? l * spec.contractSize : l * spec.contractSize * px;
    return (notional / lev).toFixed(2);
  }, [lots, leverage, entryPrice, spec, symbol]);

  const pnlEstimate = useMemo(() => {
    const l = Math.max(0, Number(lots) || 0);
    const en = Number(entryPrice) || 0;
    const ex = Number(exitPrice) || 0;
    const diff = direction === 'BUY' ? ex - en : en - ex;
    const pips = diff / spec.pipSize;
    const usd = pips * pipValuePerLotUsd * l;
    return { pips: pips.toFixed(1), usd: usd.toFixed(2) };
  }, [lots, entryPrice, exitPrice, direction, spec, pipValuePerLotUsd]);

  const rrRatio = useMemo(() => {
    const sl = Math.max(0.1, Number(stopLossPips) || 0.1);
    const tp = Math.max(0, Number(tpPips) || 0);
    return (tp / sl).toFixed(2);
  }, [stopLossPips, tpPips]);

  const rebateEst = useMemo(() => {
    const tierMaxCap = Math.min(
      effectiveConfig.maxTotalPayoutPct,
      activeVipRule.maxWithBoosterPct
    );
    return calculateRebateEstimate({
      scheme: activeRebateScheme,
      lots: Math.max(0, Number(monthlyLots) || 0),
      fixedPartnerRateUsdPerLot: Number(simFixedPartnerRate) || 0,
      typicalSpreadPips: Number(simSpreadPips) || 0,
      pipValueUsdPerLot: rebateSymbolSpec.pipValueUsdPerLot,
      partnerSpreadSharePct: Number(simSpreadSharePct) || 0,
      baseMemberSharePct: activeVipRule.baseRebatePct,
      vipBonusPct: 0,
      boosterPct: Number(simBoosterPct) || 0,
      maxTotalPayoutPct: tierMaxCap,
      usdIdrRate: usdToIdrRate && usdToIdrRate > 0 ? usdToIdrRate : FALLBACK_USD_IDR_RATE,
      isCentAccount: activeRebateRule.isCentAccount,
    });
  }, [
    activeRebateScheme,
    monthlyLots,
    simFixedPartnerRate,
    simSpreadPips,
    rebateSymbolSpec.pipValueUsdPerLot,
    simSpreadSharePct,
    activeVipRule.baseRebatePct,
    activeVipRule.maxWithBoosterPct,
    effectiveConfig.maxTotalPayoutPct,
    simBoosterPct,
    usdToIdrRate,
    activeRebateRule.isCentAccount,
  ]);

  const convResult = useMemo(() => {
    const amt = Number(convAmount) || 0;
    if (!usdToIdrRate || usdToIdrRate <= 0) return null;
    if (convDir === 'USD_IDR') {
      return `Rp ${Math.round(amt * usdToIdrRate).toLocaleString('id-ID')}`;
    }
    return `$${(amt / usdToIdrRate).toFixed(2)}`;
  }, [convAmount, convDir, usdToIdrRate]);

  const compResult = useMemo(() => {
    const start = Math.max(0, Number(balance) || 0);
    const rate = (Number(compMonthlyPct) || 0) / 100;
    const months = Math.min(60, Math.max(1, Number(compMonths) || 1));
    const endBal = start * Math.pow(1 + rate, months);
    return {
      endBal: endBal.toFixed(2),
      gain: (endBal - start).toFixed(2),
    };
  }, [balance, compMonthlyPct, compMonths]);

  const exposureResults = useMemo(() => {
    const bal = Math.max(0, Number(balance) || 0);
    const pos = Math.max(0, Number(openPositionsCount) || 0);
    const rPos = Math.max(0, Number(avgRiskPerPosPct) || 0);
    const maxDaily = Math.max(0.1, Number(maxDailyDDPct) || 0.1);
    const totalHeatPct = pos * rPos;
    const totalRiskUsd = (bal * totalHeatPct) / 100;
    const headroomPct = Math.max(0, maxDaily - totalHeatPct);
    const status =
      totalHeatPct > maxDaily
        ? 'OVER_LIMIT'
        : totalHeatPct >= maxDaily * 0.75
        ? 'CAUTION'
        : 'SAFE';
    return {
      totalHeatPct: totalHeatPct.toFixed(2),
      totalRiskUsd: totalRiskUsd.toFixed(2),
      headroomPct: headroomPct.toFixed(2),
      status,
    };
  }, [balance, openPositionsCount, avgRiskPerPosPct, maxDailyDDPct]);

  const tabs: Array<{ id: CalcTab; label: string }> = [
    { id: 'position', label: lang === 'id' ? 'Position / Lot' : 'Position / Lot' },
    { id: 'pip', label: 'Pip Value' },
    { id: 'margin', label: 'Margin' },
    { id: 'pnl', label: 'Profit & Loss' },
    { id: 'rr', label: 'Risk / Reward' },
    { id: 'exposure', label: lang === 'id' ? 'Risk Exposure' : 'Risk Exposure' },
    { id: 'rebate', label: 'Rebate Est.' },
    { id: 'converter', label: 'USD / IDR' },
    { id: 'compounding', label: 'Compounding' },
  ];

  const handleSymbolChange = (nextSym: string) => {
    setSymbol(nextSym);
    const nextSpec = INSTRUMENTS.find((i) => i.symbol === nextSym);
    if (nextSpec) {
      setEntryPrice(String(nextSpec.defaultPrice));
      setExitPrice(String((nextSpec.defaultPrice + nextSpec.pipSize * 50).toFixed(nextSpec.pipSize < 0.01 ? 4 : 2)));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              tab === t.id
                ? 'bg-[#D4AF37] text-[#080D15] font-semibold'
                : 'bg-[#17212F] text-[#94A3B8] hover:text-[#F8FAFC]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="rounded-2xl bg-[#17212F] border border-slate-800 p-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Calculator className="w-4 h-4 text-[#D4AF37]" />
            <h3 className="text-sm font-semibold text-[#F8FAFC]">
              {tabs.find((t) => t.id === tab)?.label}
            </h3>
          </div>
          <span className="text-[11px] text-[#94A3B8]">
            {lang === 'id' ? 'Estimasi matematis' : 'Mathematical estimate'}
          </span>
        </div>

        {(tab === 'position' || tab === 'pip' || tab === 'margin' || tab === 'pnl') && (
          <div>
            <label className="block text-xs text-[#94A3B8] mb-1">
              {lang === 'id' ? 'Instrumen' : 'Instrument'}
            </label>
            <select
              value={symbol}
              onChange={(e) => handleSymbolChange(e.target.value)}
              className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
            >
              {INSTRUMENTS.map((i) => (
                <option key={i.symbol} value={i.symbol}>
                  {i.symbol} — {i.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {tab === 'position' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Balance (USD)</label>
                <input
                  type="number"
                  value={balance}
                  onChange={(e) => setBalance(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Risk (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={riskPct}
                  onChange={(e) => setRiskPct(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Stop Loss (Pips)</label>
                <input
                  type="number"
                  value={stopLossPips}
                  onChange={(e) => setStopLossPips(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-800">
              <div>
                <div className="text-[11px] text-[#94A3B8]">Recommended Lots</div>
                <div className="text-xl font-bold font-mono-num text-[#D4AF37]">{positionResults.lots}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#94A3B8]">Risk Amount</div>
                <div className="text-lg font-semibold font-mono-num text-[#F8FAFC]">${positionResults.riskAmount}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#94A3B8]">Mini Lots (0.1)</div>
                <div className="text-lg font-semibold font-mono-num text-[#F8FAFC]">{positionResults.miniLots}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#94A3B8]">Micro Lots (0.01)</div>
                <div className="text-lg font-semibold font-mono-num text-[#F8FAFC]">{positionResults.microLots}</div>
              </div>
            </div>
          </div>
        )}

        {tab === 'pip' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Lot Size</label>
                <input
                  type="number"
                  step="0.01"
                  value={lots}
                  onChange={(e) => setLots(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Reference Price</label>
                <input
                  type="number"
                  step="0.0001"
                  value={entryPrice}
                  onChange={(e) => setEntryPrice(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>
            <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
              <span className="text-xs text-[#94A3B8]">Estimated Pip Value ({lots} lot)</span>
              <span className="text-xl font-bold font-mono-num text-[#D4AF37]">
                ${(pipValuePerLotUsd * (Number(lots) || 0)).toFixed(2)} / pip
              </span>
            </div>
          </div>
        )}

        {tab === 'margin' && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Lot Size</label>
                <input
                  type="number"
                  step="0.01"
                  value={lots}
                  onChange={(e) => setLots(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Leverage (1:X)</label>
                <input
                  type="number"
                  value={leverage}
                  onChange={(e) => setLeverage(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Entry Price</label>
                <input
                  type="number"
                  step="0.0001"
                  value={entryPrice}
                  onChange={(e) => setEntryPrice(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>
            <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
              <span className="text-xs text-[#94A3B8]">Estimated Required Margin</span>
              <span className="text-xl font-bold font-mono-num text-[#D4AF37]">${marginEstimate}</span>
            </div>
          </div>
        )}

        {tab === 'pnl' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Direction</label>
                <select
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as 'BUY' | 'SELL')}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm text-[#F8FAFC]"
                >
                  <option value="BUY">BUY</option>
                  <option value="SELL">SELL</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Lot Size</label>
                <input
                  type="number"
                  step="0.01"
                  value={lots}
                  onChange={(e) => setLots(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Entry Price</label>
                <input
                  type="number"
                  step="0.0001"
                  value={entryPrice}
                  onChange={(e) => setEntryPrice(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Exit Price</label>
                <input
                  type="number"
                  step="0.0001"
                  value={exitPrice}
                  onChange={(e) => setExitPrice(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>
            <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
              <span className="text-xs text-[#94A3B8]">Estimated P&L ({pnlEstimate.pips} pips)</span>
              <span
                className={`text-xl font-bold font-mono-num ${
                  Number(pnlEstimate.usd) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                {Number(pnlEstimate.usd) >= 0 ? '+' : ''}${pnlEstimate.usd}
              </span>
            </div>
          </div>
        )}

        {tab === 'rr' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Stop Loss (Pips)</label>
                <input
                  type="number"
                  value={stopLossPips}
                  onChange={(e) => setStopLossPips(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Take Profit (Pips)</label>
                <input
                  type="number"
                  value={tpPips}
                  onChange={(e) => setTpPips(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>
            <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
              <span className="text-xs text-[#94A3B8]">Risk-to-Reward Ratio</span>
              <span className="text-xl font-bold font-mono-num text-[#D4AF37]">1 : {rrRatio}</span>
            </div>
          </div>
        )}

        {tab === 'exposure' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Equity (USD)</label>
                <input
                  type="number"
                  value={balance}
                  onChange={(e) => setBalance(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Open Positions</label>
                <input
                  type="number"
                  value={openPositionsCount}
                  onChange={(e) => setOpenPositionsCount(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Risk / Pos (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={avgRiskPerPosPct}
                  onChange={(e) => setAvgRiskPerPosPct(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Max Daily DD (%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={maxDailyDDPct}
                  onChange={(e) => setMaxDailyDDPct(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3 pt-2 border-t border-slate-800 tabular-nums">
              <div>
                <div className="text-[11px] text-[#94A3B8]">Portfolio Heat</div>
                <div
                  className={`text-lg font-bold font-mono-num ${
                    exposureResults.status === 'OVER_LIMIT'
                      ? 'text-[#EF4444]'
                      : exposureResults.status === 'CAUTION'
                      ? 'text-[#D4AF37]'
                      : 'text-[#10B981]'
                  }`}
                >
                  {exposureResults.totalHeatPct}%
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#94A3B8]">Total At-Risk</div>
                <div className="text-lg font-semibold font-mono-num text-[#F8FAFC]">
                  ${exposureResults.totalRiskUsd}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#94A3B8]">Daily Budget Left</div>
                <div className="text-lg font-semibold font-mono-num text-[#D4AF37]">
                  {exposureResults.headroomPct}%
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'rebate' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">
                  {lang === 'id' ? 'Broker Partner' : 'Partner Broker'}
                </label>
                <select
                  value={activeRebateBroker?.code || 'exness'}
                  onChange={(e) => {
                    const nextCode = e.target.value;
                    setRebateBrokerCode(nextCode);
                    setRebateSchemeOverride(null);
                    const nextList = mergeAccountRulesWithBrokerList(
                      effectiveConfig,
                      nextCode,
                      []
                    );
                    const firstKey = nextList[0]?.commissionRule.accountTypeKey || 'standard';
                    setRebateAcctKey(firstKey);
                    if (nextCode === 'hfm' && firstKey === 'pro') {
                      setRebateSymbolCode('XAUUSDR');
                    } else if (rebateSymbolCode === 'XAUUSDR' || rebateSymbolCode === 'EURUSDR') {
                      setRebateSymbolCode(rebateSymbolCode.replace(/R$/, ''));
                    }
                  }}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs text-[#F8FAFC]"
                >
                  {brokerChoices.map((b) => (
                    <option key={b.code} value={b.code}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">
                  {lang === 'id' ? 'Tipe Akun' : 'Account Type'}
                </label>
                <select
                  value={activeRebateRule.accountTypeKey}
                  onChange={(e) => {
                    const key = e.target.value;
                    setRebateAcctKey(key);
                    setRebateSchemeOverride(null);
                    if (
                      activeRebateBroker?.code === 'hfm' &&
                      key === 'pro' &&
                      rebateSymbolCode === 'XAUUSD'
                    ) {
                      setRebateSymbolCode('XAUUSDR');
                    } else if (
                      activeRebateBroker?.code === 'hfm' &&
                      key === 'pro' &&
                      rebateSymbolCode === 'EURUSD'
                    ) {
                      setRebateSymbolCode('EURUSDR');
                    } else if (
                      !(activeRebateBroker?.code === 'hfm' && key === 'pro') &&
                      (rebateSymbolCode === 'XAUUSDR' || rebateSymbolCode === 'EURUSDR')
                    ) {
                      setRebateSymbolCode(rebateSymbolCode.replace(/R$/, ''));
                    }
                  }}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs text-[#F8FAFC]"
                >
                  {mergedRebateAccounts.map((a) => (
                    <option
                      key={a.commissionRule.accountTypeKey}
                      value={a.commissionRule.accountTypeKey}
                    >
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">
                  {lang === 'id' ? 'Simbol' : 'Symbol'}
                </label>
                <select
                  value={rebateSymbolSpec.code}
                  onChange={(e) => setRebateSymbolCode(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs text-[#F8FAFC]"
                >
                  {rebateSymbols.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#080D15] border border-slate-800 p-3">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[#94A3B8]">
                  {lang === 'id' ? 'Skema:' : 'Scheme:'}
                </span>
                {(
                  [
                    ['fixed_per_lot', lang === 'id' ? 'Komisi Tetap ($/Lot)' : 'Fixed ($/Lot)'],
                    ['spread_share', lang === 'id' ? 'Bagian Spread (%)' : 'Spread Share (%)'],
                  ] as const
                ).map(([val, label]) => {
                  const supported = activeRebateRule.supportedSchemes.includes(val);
                  const active = activeRebateScheme === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      disabled={!supported}
                      onClick={() => setRebateSchemeOverride(val)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                        active
                          ? 'bg-[#D4AF37] text-[#080D15]'
                          : supported
                          ? 'bg-[#17212F] text-[#94A3B8] hover:text-white'
                          : 'bg-[#17212F]/40 text-slate-600 cursor-not-allowed'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => {
                  setRebateSchemeOverride(null);
                  setSimFixedPartnerRate(defaultFixedPartnerRate.toFixed(2));
                  setSimSpreadPips(defaultRebateSpreadPips.toFixed(1));
                  setSimSpreadSharePct(String(activeRebateRule.partnerSpreadSharePct));
                  setSelectedVipTier(initialVipTier);
                  setSimBoosterPct('0');
                }}
                className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-[#D4AF37]"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{lang === 'id' ? 'Reset' : 'Reset'}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">
                  {activeRebateRule.isCentAccount
                    ? lang === 'id'
                      ? 'Volume (Cent Lot)'
                      : 'Volume (Cent Lots)'
                    : lang === 'id'
                    ? 'Volume / Bln (Lot)'
                    : 'Monthly Lots'}
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={monthlyLots}
                  onChange={(e) => setMonthlyLots(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                />
              </div>

              {activeRebateScheme === 'fixed_per_lot' ? (
                <div>
                  <label className="block text-[11px] text-[#94A3B8] mb-1">
                    {lang === 'id' ? 'Komisi Partner ($/Lot)' : 'Partner Rate ($/Lot)'}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={simFixedPartnerRate}
                    onChange={(e) => setSimFixedPartnerRate(e.target.value)}
                    className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      Est. Spread (Pips)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={simSpreadPips}
                      onChange={(e) => setSimSpreadPips(e.target.value)}
                      className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      {lang === 'id' ? 'Bagian Spread (%)' : 'Spread Share (%)'}
                    </label>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      max="100"
                      value={simSpreadSharePct}
                      onChange={(e) => setSimSpreadSharePct(e.target.value)}
                      className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">
                  {lang === 'id' ? 'Level VIP (Base / Maks)' : 'VIP Tier (Base / Max)'}
                </label>
                <select
                  value={selectedVipTier}
                  onChange={(e) => setSelectedVipTier(e.target.value as VipTierKey)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs text-[#F8FAFC]"
                >
                  {vipTierChoices.map((tier) => (
                    <option key={tier.tier} value={tier.tier}>
                      {tier.name} ({tier.baseRebatePct}% · Maks {tier.maxWithBoosterPct}%)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[#94A3B8] mb-1">
                  Booster (%)
                </label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  max="100"
                  value={simBoosterPct}
                  onChange={(e) => setSimBoosterPct(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-xs font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>

            <div className="rounded-xl bg-[#080D15] border border-slate-800 p-3.5 space-y-2 text-xs">
              <div className="flex justify-between text-[#94A3B8]">
                <span>
                  {lang === 'id' ? 'Komisi Mitra / Lot' : 'Partner Comm. / Lot'}
                </span>
                <span className="font-mono-num text-[#F8FAFC]">
                  ${rebateEst.partnerCommissionPerLotUsd.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between text-[#94A3B8]">
                <span>
                  {lang === 'id' ? 'Share Member (Batas Maks.)' : 'Member Share (Capped)'}
                </span>
                <span className="font-mono-num text-[#10B981]">
                  {rebateEst.effectiveMemberSharePct.toFixed(0)}% /{' '}
                  {rebateEst.effectiveMaxPayoutPct.toFixed(0)}% max
                  {rebateEst.wasCapped ? ' (capped)' : ''}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800">
                <div>
                  <div className="text-[10px] text-[#94A3B8]">Cashback / Lot</div>
                  <div className="text-sm font-bold font-mono-num text-[#F8FAFC]">
                    ${rebateEst.memberCashbackPerLotUsd.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#94A3B8]">Est. Monthly</div>
                  <div className="text-base font-bold font-mono-num text-[#D4AF37]">
                    ${rebateEst.memberCashbackTotalUsd.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#94A3B8]">Est. 12 Months</div>
                  <div className="text-sm font-semibold font-mono-num text-[#F8FAFC]">
                    ${rebateEst.yearlyCashbackUsd.toFixed(2)}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-start gap-2 rounded-xl bg-[#080D15]/70 border border-[#D4AF37]/25 p-2.5 text-[11px] text-[#94A3B8]">
              <Info className="w-3.5 h-3.5 text-[#D4AF37] shrink-0 mt-0.5" />
              <span>
                {lang === 'id'
                  ? 'Hasil bersifat estimasi simulasi. Total cashback member (termasuk bonus VIP & Booster) dibatasi agar tidak melebihi batas payout dan komisi mitra aktual yang diterima.'
                  : 'Results are simulated estimates. Total member cashback (including VIP bonus & Booster) is strictly capped so payouts never exceed configured limits or partner commissions received.'}
              </span>
            </div>
          </div>
        )}

        {tab === 'converter' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Amount</label>
                <input
                  type="number"
                  value={convAmount}
                  onChange={(e) => setConvAmount(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Direction</label>
                <select
                  value={convDir}
                  onChange={(e) => setConvDir(e.target.value as 'USD_IDR' | 'IDR_USD')}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm text-[#F8FAFC]"
                >
                  <option value="USD_IDR">USD → IDR</option>
                  <option value="IDR_USD">IDR → USD</option>
                </select>
              </div>
            </div>
            <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
              <span className="text-xs text-[#94A3B8]">
                {usdToIdrRate ? `Rate: Rp ${usdToIdrRate.toLocaleString('id-ID')}` : 'Exchange rate unavailable'}
              </span>
              <span className="text-xl font-bold font-mono-num text-[#D4AF37]">
                {convResult || 'Unavailable'}
              </span>
            </div>
          </div>
        )}

        {tab === 'compounding' && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Initial Capital ($)</label>
                <input
                  type="number"
                  value={balance}
                  onChange={(e) => setBalance(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Hypothetical % / Mo</label>
                <input
                  type="number"
                  step="0.5"
                  value={compMonthlyPct}
                  onChange={(e) => setCompMonthlyPct(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Months</label>
                <input
                  type="number"
                  value={compMonths}
                  onChange={(e) => setCompMonths(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>
            <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
              <span className="text-xs text-[#94A3B8]">Hypothetical Scenario Balance</span>
              <span className="text-xl font-bold font-mono-num text-[#D4AF37]">${compResult.endBal}</span>
            </div>
            <p className="text-[11px] text-[#94A3B8]">
              {lang === 'id'
                ? 'Skenario hipotetis matematis semata — bukan proyeksi atau jaminan imbal hasil trading.'
                : 'Purely hypothetical mathematical scenario — not a forecast or guarantee of trading returns.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
