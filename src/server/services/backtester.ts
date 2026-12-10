import { desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { backtestRuns, backtestTrades, marketInstruments } from '../../db/schema.ts';
import { resolveSymbolMarketSpec } from '../../lib/signalMetrics.ts';
import { computeIndicatorSnapshot, OhlcvBar } from './indicators.ts';
import { getStoredCandles, SupportedTimeframe } from './ohlcvProvider.ts';
import { evaluateStrategyModule, getSnapshotDirectionalBias } from './signalEngine.ts';
import { LedgerError } from './ledger.ts';

export interface BacktestRequest {
  strategyCode: string;
  symbol: string;
  timeframe: SupportedTimeframe;
  startDate?: string;
  endDate?: string;
  initialCapital?: number;
  riskPerTradePct?: number;
  spreadPips?: number;
  commissionPerLot?: number;
  slippagePips?: number;
  inSampleRatioPct?: number;
  params?: Record<string, unknown>;
  adminId?: number;
  candlesOverride?: OhlcvBar[];
  higherTfBarsOverride?: OhlcvBar[];
}

export function simulateStrategyBacktest(params: {
  bars: OhlcvBar[];
  higherTfBars?: OhlcvBar[];
  strategyCode: string;
  decimals: number;
  pipSize: number;
  contractSize: number;
  initialCapital: number;
  riskPerTradePct: number;
  spreadPips: number;
  commissionPerLot: number;
  slippagePips: number;
  inSampleRatioPct: number;
  strategyParams?: Record<string, unknown>;
}) {
  const {
    bars,
    higherTfBars,
    strategyCode,
    decimals,
    pipSize,
    contractSize,
    initialCapital,
    riskPerTradePct,
    spreadPips,
    commissionPerLot,
    slippagePips,
    inSampleRatioPct,
    strategyParams = {},
  } = params;

  if (bars.length < 40) {
    throw new LedgerError(`Insufficient verified OHLCV bars (${bars.length}) for backtest; minimum 40 bars required`, 400);
  }

  const splitIdx = Math.floor((bars.length * inSampleRatioPct) / 100);
  let balance = initialCapital;
  let peakBalance = initialCapital;
  let maxDrawdownPct = 0;

  const trades: Array<{
    tradeIndex: number;
    direction: 'BUY' | 'SELL';
    entryTime: string;
    exitTime: string;
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    exitPrice: number;
    outcome: 'win' | 'loss' | 'expired' | 'uncertain';
    rMultiple: number;
    pnlUsd: number;
    balanceAfter: number;
    sampleSplit: 'in_sample' | 'out_of_sample';
  }> = [];

  const equityCurve: Array<{ time: string; balance: number; drawdownPct: number }> = [
    { time: new Date(bars[35].time * 1000).toISOString(), balance: Number(balance.toFixed(2)), drawdownPct: 0 },
  ];

  const pipValPerLot = contractSize * pipSize;
  const costPips = spreadPips + slippagePips * 2;
  let htfCursor = 0;

  let i = 35;
  while (i < bars.length - 2) {
    // STRICT NO LOOK-AHEAD: indicator snapshot sees strictly closed window ending at index i
    const slice = bars.slice(Math.max(0, i - 320), i + 1);
    const snap = computeIndicatorSnapshot(slice);
    if (!snap) {
      i++;
      continue;
    }

    let htfTrend: 'bullish' | 'bearish' | 'ranging' | null = null;
    if (higherTfBars && higherTfBars.length >= 30) {
      // NO LOOK-AHEAD: an HTF bar counts only once it has fully closed
      // by the close of the decision bar. Intervals are measured from
      // the data itself (difference between consecutive bar times).
      const currentT = bars[i].time;
      const barInterval = bars.length > 1 ? Math.max(1, bars[1].time - bars[0].time) : 60;
      const htfInterval = higherTfBars.length > 1
        ? Math.max(1, higherTfBars[1].time - higherTfBars[0].time)
        : 3600;
      const decisionClose = currentT + barInterval;
      while (
        htfCursor < higherTfBars.length &&
        higherTfBars[htfCursor].time + htfInterval <= decisionClose
      ) {
        htfCursor++;
      }
      if (htfCursor >= 30) {
        const htfSlice = higherTfBars.slice(Math.max(0, htfCursor - 220), htfCursor);
        const htfSnap = computeIndicatorSnapshot(htfSlice);
        htfTrend = htfSnap ? getSnapshotDirectionalBias(htfSnap) : null;
      }
    }

    const candidate = evaluateStrategyModule(strategyCode, slice, snap, htfTrend, decimals, strategyParams);
    if (candidate.decision === 'NO_TRADE') {
      i++;
      continue;
    }

    const dir = candidate.decision;
    const nextBar = bars[i + 1];
    // Live signals only trigger when price enters the entry zone
    // (entryMin..entryMax). Entering at nextBar.open unconditionally
    // invents fills that never happened.
    const zoneLo = Math.min(candidate.entryMin, candidate.entryMax);
    const zoneHi = Math.max(candidate.entryMin, candidate.entryMax);
    if (nextBar.high < zoneLo || nextBar.low > zoneHi) {
      i++;
      continue;
    }
    const entryPrice = Math.min(Math.max(nextBar.open, zoneLo), zoneHi);
    const sl = candidate.stopLoss;
    const tp = candidate.tp1;
    const slDist = Math.abs(entryPrice - sl);
    if (slDist <= 0) {
      i++;
      continue;
    }

    const riskUsd = Math.max(1, (balance * riskPerTradePct) / 100);
    const slPips = Math.max(1, slDist / pipSize);
    const lots = Math.max(0.01, Number((riskUsd / (slPips * Math.max(pipValPerLot, 0.01))).toFixed(2)));
    const frictionUsd = costPips * pipValPerLot * lots + commissionPerLot * lots;

    // Holding limit mirrors the live max signal duration (4h XAU, 6h BTC)
    // instead of a flat 24 bars regardless of timeframe.
    const barIntervalSec = bars.length > 1 ? Math.max(1, bars[1].time - bars[0].time) : 60;
    const maxHoldMs =
      String(strategyParams.symbol || '').toUpperCase() === 'BTC/USD'
        ? 6 * 3600 * 1000
        : 4 * 3600 * 1000;
    const maxHoldBars = Math.max(1, Math.floor(maxHoldMs / 1000 / barIntervalSec));

    let exitIdx = i + 1;
    let outcome: 'win' | 'loss' | 'expired' | 'uncertain' = 'expired';
    let exitPrice = bars[Math.min(i + maxHoldBars, bars.length - 1)].close;

    for (let j = i + 1; j < Math.min(i + 1 + maxHoldBars, bars.length); j++) {
      const b = bars[j];
      exitIdx = j;
      const hitSl = dir === 'BUY' ? b.low <= sl : b.high >= sl;
      const hitTp = dir === 'BUY' ? b.high >= tp : b.low <= tp;
      if (hitSl && hitTp) {
        // Without tick-level order, a candle touching both bounds cannot
        // be scored a win or a loss — same rule as live evaluation.
        outcome = 'uncertain';
        exitPrice = entryPrice;
        break;
      }
      if (hitSl) {
        outcome = 'loss';
        exitPrice = sl;
        break;
      }
      if (hitTp) {
        outcome = 'win';
        exitPrice = tp;
        break;
      }
      exitPrice = b.close;
    }

    const priceDiff = dir === 'BUY' ? exitPrice - entryPrice : entryPrice - exitPrice;
    const rawR = priceDiff / slDist;
    const grossPnl = rawR * riskUsd;
    const netPnl = grossPnl - frictionUsd;
    const realizedR = Number((netPnl / riskUsd).toFixed(4));

    balance = Math.max(0, balance + netPnl);
    if (balance > peakBalance) peakBalance = balance;
    const ddPct = peakBalance > 0 ? ((peakBalance - balance) / peakBalance) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    const split: 'in_sample' | 'out_of_sample' = i < splitIdx ? 'in_sample' : 'out_of_sample';

    trades.push({
      tradeIndex: trades.length + 1,
      direction: dir,
      entryTime: new Date(nextBar.time * 1000).toISOString(),
      exitTime: new Date(bars[exitIdx].time * 1000).toISOString(),
      entryPrice: Number(entryPrice.toFixed(decimals)),
      stopLoss: Number(sl.toFixed(decimals)),
      takeProfit: Number(tp.toFixed(decimals)),
      exitPrice: Number(exitPrice.toFixed(decimals)),
      outcome,
      rMultiple: realizedR,
      pnlUsd: Number(netPnl.toFixed(2)),
      balanceAfter: Number(balance.toFixed(2)),
      sampleSplit: split,
    });

    equityCurve.push({
      time: new Date(bars[exitIdx].time * 1000).toISOString(),
      balance: Number(balance.toFixed(2)),
      drawdownPct: Number(ddPct.toFixed(2)),
    });

    i = exitIdx + 1;
  }

  const summarize = (subset: typeof trades) => {
    // Win rate counts only decided trades (win/loss). Expired and
    // uncertain trades are excluded, matching live signal statistics.
    const decided = subset.filter((t) => t.outcome === 'win' || t.outcome === 'loss');
    const wins = decided.filter((t) => t.outcome === 'win');
    const losses = decided.filter((t) => t.outcome === 'loss');
    const grossWin = wins.reduce((s, t) => s + t.pnlUsd, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnlUsd, 0));
    const avgR = subset.length > 0 ? subset.reduce((s, t) => s + t.rMultiple, 0) / subset.length : 0;
    return {
      totalTrades: subset.length,
      wins: wins.length,
      losses: losses.length,
      winRatePct: decided.length > 0 ? Number(((wins.length / decided.length) * 100).toFixed(1)) : 0,
      profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 99 : 0,
      expectancyR: Number(avgR.toFixed(2)),
      netPnlUsd: Number(subset.reduce((s, t) => s + t.pnlUsd, 0).toFixed(2)),
    };
  };

  const overall = summarize(trades);
  const inSample = summarize(trades.filter((t) => t.sampleSplit === 'in_sample'));
  const outOfSample = summarize(trades.filter((t) => t.sampleSplit === 'out_of_sample'));

  return {
    metrics: {
      ...overall,
      initialCapital,
      finalBalance: Number(balance.toFixed(2)),
      netReturnPct: Number((((balance - initialCapital) / initialCapital) * 100).toFixed(2)),
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
      inSample,
      outOfSample,
      disclaimer:
        'Historical backtest simulation uses bar-by-bar sequential execution with spread/commission/slippage modeling. Past simulated performance does not guarantee future live trading results.',
    },
    trades,
    equityCurve,
  };
}

export async function runAndPersistBacktest(req: BacktestRequest) {
  const [inst] = await db.select().from(marketInstruments).where(eq(marketInstruments.symbol, req.symbol));
  const spec = resolveSymbolMarketSpec(req.symbol, inst);
  const decimals = spec.decimals;
  const pipSize = spec.primaryUnit === 'points' ? spec.pointSize : spec.pipSize;
  const contractSize = spec.contractSize;

  let bars = req.candlesOverride || [];
  const startDt = req.startDate ? new Date(req.startDate) : undefined;
  const endDt = req.endDate ? new Date(req.endDate) : undefined;
  if (bars.length === 0) {
    const stored = await getStoredCandles(req.symbol, req.timeframe, 1500, startDt, endDt);
    bars = stored.bars;
  }

  let higherTfBars = req.higherTfBarsOverride;
  if (!higherTfBars && ['M5', 'M15', 'M30'].includes(req.timeframe)) {
    const htfStored = await getStoredCandles(req.symbol, 'H1', 1500, startDt, endDt);
    if (htfStored.bars.length >= 30) {
      higherTfBars = htfStored.bars;
    }
  }

  const initialCapital = req.initialCapital ?? 10000;
  const riskPerTradePct = req.riskPerTradePct ?? 1;
  const spreadPips = req.spreadPips ?? (inst ? Number(inst.spreadTypicalPips) : 1.5);
  const commissionPerLot = req.commissionPerLot ?? 7;
  const slippagePips = req.slippagePips ?? 0.3;
  const inSampleRatioPct = req.inSampleRatioPct ?? 70;

  const sim = simulateStrategyBacktest({
    bars,
    higherTfBars,
    strategyCode: req.strategyCode,
    decimals,
    pipSize,
    contractSize,
    initialCapital,
    riskPerTradePct,
    spreadPips,
    commissionPerLot,
    slippagePips,
    inSampleRatioPct,
    strategyParams: {
      ...(req.params || {}),
      symbol: req.symbol,
      timeframe: req.timeframe,
    },
  });

  const startDate = req.startDate || new Date(bars[0].time * 1000).toISOString().slice(0, 10);
  const endDate = req.endDate || new Date(bars[bars.length - 1].time * 1000).toISOString().slice(0, 10);

  const [run] = await db
    .insert(backtestRuns)
    .values({
      strategyCode: req.strategyCode,
      symbol: req.symbol,
      timeframe: req.timeframe,
      startDate,
      endDate,
      initialCapital: initialCapital.toFixed(2),
      riskPerTradePct: riskPerTradePct.toFixed(2),
      spreadPips: spreadPips.toFixed(2),
      commissionPerLot: commissionPerLot.toFixed(2),
      slippagePips: slippagePips.toFixed(2),
      inSampleRatioPct,
      paramsJson: req.params || {},
      metricsJson: sim.metrics,
      equityCurveJson: sim.equityCurve,
      createdByAdminId: req.adminId ?? null,
    })
    .returning();

  if (sim.trades.length > 0) {
    await db.insert(backtestTrades).values(
      sim.trades.map((t) => ({
        backtestRunId: run.id,
        tradeIndex: t.tradeIndex,
        direction: t.direction,
        entryTime: t.entryTime,
        exitTime: t.exitTime,
        entryPrice: t.entryPrice.toFixed(6),
        stopLoss: t.stopLoss.toFixed(6),
        takeProfit: t.takeProfit.toFixed(6),
        exitPrice: t.exitPrice.toFixed(6),
        outcome: t.outcome,
        rMultiple: t.rMultiple.toFixed(4),
        pnlUsd: t.pnlUsd.toFixed(2),
        balanceAfter: t.balanceAfter.toFixed(2),
        sampleSplit: t.sampleSplit,
      }))
    );
  }

  return { run, trades: sim.trades, metrics: sim.metrics, equityCurve: sim.equityCurve };
}

export async function getBacktestHistory() {
  return db.select().from(backtestRuns).orderBy(desc(backtestRuns.createdAt)).limit(30);
}
