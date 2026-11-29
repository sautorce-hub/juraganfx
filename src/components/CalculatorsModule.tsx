import React, { useMemo, useState } from 'react';
import { Calculator } from 'lucide-react';
import { Lang } from '../lib/i18n.ts';

interface InstrumentSpec {
  symbol: string;
  contractSize: number;
  pipSize: number;
  defaultPrice: number;
  label: string;
}

const INSTRUMENTS: InstrumentSpec[] = [
  { symbol: 'EUR/USD', contractSize: 100000, pipSize: 0.0001, defaultPrice: 1.08, label: 'FX Major (100,000 units/lot)' },
  { symbol: 'GBP/USD', contractSize: 100000, pipSize: 0.0001, defaultPrice: 1.26, label: 'FX Major (100,000 units/lot)' },
  { symbol: 'USD/JPY', contractSize: 100000, pipSize: 0.01, defaultPrice: 152.0, label: 'FX JPY Pair (100,000 units/lot)' },
  { symbol: 'XAU/USD', contractSize: 100, pipSize: 0.01, defaultPrice: 2650.0, label: 'Gold Spot (100 oz/lot)' },
  { symbol: 'XAG/USD', contractSize: 5000, pipSize: 0.001, defaultPrice: 31.0, label: 'Silver Spot (5,000 oz/lot)' },
  { symbol: 'BTC/USD', contractSize: 1, pipSize: 1.0, defaultPrice: 90000.0, label: 'Bitcoin CFD (1 BTC/lot)' },
];

type CalcTab = 'position' | 'pip' | 'margin' | 'pnl' | 'rr' | 'exposure' | 'rebate' | 'converter' | 'compounding';

export function CalculatorsModule({
  lang,
  usdToIdrRate,
}: {
  lang: Lang;
  usdToIdrRate: number | null;
}) {
  const [tab, setTab] = useState<CalcTab>('position');
  const [symbol, setSymbol] = useState('XAU/USD');
  const [balance, setBalance] = useState('1000');
  const [riskPct, setRiskPct] = useState('1');
  const [stopLossPips, setStopLossPips] = useState('30');
  const [lots, setLots] = useState('0.10');
  const [leverage, setLeverage] = useState('500');
  const [entryPrice, setEntryPrice] = useState('2650');
  const [exitPrice, setExitPrice] = useState('2665');
  const [direction, setDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [tpPips, setTpPips] = useState('60');
  const [rebatePerLot, setRebatePerLot] = useState('6.00');
  const [monthlyLots, setMonthlyLots] = useState('15');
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
    const mLots = Math.max(0, Number(monthlyLots) || 0);
    const rate = Math.max(0, Number(rebatePerLot) || 0);
    return {
      monthly: (mLots * rate).toFixed(2),
      annual: (mLots * rate * 12).toFixed(2),
    };
  }, [monthlyLots, rebatePerLot]);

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
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Est. Monthly Volume (Lots)</label>
                <input
                  type="number"
                  step="0.1"
                  value={monthlyLots}
                  onChange={(e) => setMonthlyLots(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Rebate Rate ($ / Lot)</label>
                <input
                  type="number"
                  step="0.1"
                  value={rebatePerLot}
                  onChange={(e) => setRebatePerLot(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-800">
              <div>
                <div className="text-[11px] text-[#94A3B8]">Estimated Monthly Cashback</div>
                <div className="text-lg font-bold font-mono-num text-[#D4AF37]">${rebateEst.monthly}</div>
              </div>
              <div>
                <div className="text-[11px] text-[#94A3B8]">Estimated 12-Month Scenario</div>
                <div className="text-lg font-semibold font-mono-num text-[#F8FAFC]">${rebateEst.annual}</div>
              </div>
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
