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
    outcome: 'win' | 'loss' | 'expired';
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
      const currentT = bars[i].time;
      while (htfCursor < higherTfBars.length && higherTfBars[htfCursor].time <= currentT) {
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
    const entryPrice = nextBar.open;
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

    let exitIdx = i + 1;
    let outcome: 'win' | 'loss' | 'expired' = 'expired';
    let exitPrice = bars[Math.min(i + 24, bars.length - 1)].close;

    for (let j = i + 1; j < Math.min(i + 25, bars.length); j++) {
      const b = bars[j];
      exitIdx = j;
      if (dir === 'BUY') {
        if (b.low <= sl) {
          outcome = 'loss';
          exitPrice = sl;
          break;
        }
        if (b.high >= tp) {
          outcome = 'win';
          exitPrice = tp;
          break;
        }
      } else {
        if (b.high >= sl) {
          outcome = 'loss';
          exitPrice = sl;
          break;
        }
        if (b.low <= tp) {
          outcome = 'win';
          exitPrice = tp;
          break;
        }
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
    const wins = subset.filter((t) => t.pnlUsd > 0);
    const losses = subset.filter((t) => t.pnlUsd <= 0);
    const grossWin = wins.reduce((s, t) => s + t.pnlUsd, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnlUsd, 0));
    const avgR = subset.length > 0 ? subset.reduce((s, t) => s + t.rMultiple, 0) / subset.length : 0;
    return {
      totalTrades: subset.length,
      wins: wins.length,
      losses: losses.length,
      winRatePct: subset.length > 0 ? Number(((wins.length / subset.length) * 100).toFixed(1)) : 0,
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
