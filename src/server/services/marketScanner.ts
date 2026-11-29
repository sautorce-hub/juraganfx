import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { marketAlerts, marketInstruments, marketScannerResults, notifications } from '../../db/schema.ts';
import { computeIndicatorSnapshot } from './indicators.ts';
import { getStoredCandles, SupportedTimeframe } from './ohlcvProvider.ts';

export async function runMarketScannerPass(timeframe: SupportedTimeframe = 'H4'): Promise<{
  scanned: number;
  opportunitiesDetected: number;
  alertsTriggered: number;
}> {
  if (process.env.ENABLE_MARKET_SCANNER === 'false') {
    return { scanned: 0, opportunitiesDetected: 0, alertsTriggered: 0 };
  }

  const instruments = await db
    .select()
    .from(marketInstruments)
    .where(and(eq(marketInstruments.isEnabled, true), eq(marketInstruments.providerSupported, true)));

  let scanned = 0;
  let opportunitiesDetected = 0;
  let alertsTriggered = 0;
  const now = new Date();

  for (const inst of instruments) {
    const { bars } = await getStoredCandles(inst.symbol, timeframe, 120);
    if (bars.length < 30) continue;
    scanned++;

    const snap = computeIndicatorSnapshot(bars);
    if (!snap) continue;

    const detected: Array<{
      setupType: string;
      direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
      strengthScore: number;
      summary: string;
    }> = [];

    if (snap.ema20 && snap.ema50) {
      if (snap.ema20 > snap.ema50 && snap.lastClose > snap.ema20 && snap.adx14 && snap.adx14.adx >= 20) {
        detected.push({
          setupType: 'trend_alignment',
          direction: 'BULLISH',
          strengthScore: Math.min(90, Math.round(55 + snap.adx14.adx)),
          summary: `${inst.symbol} ${timeframe}: Bullish EMA 20 > EMA 50 trend with ADX ${snap.adx14.adx.toFixed(1)}`,
        });
      } else if (snap.ema20 < snap.ema50 && snap.lastClose < snap.ema20 && snap.adx14 && snap.adx14.adx >= 20) {
        detected.push({
          setupType: 'trend_alignment',
          direction: 'BEARISH',
          strengthScore: Math.min(90, Math.round(55 + snap.adx14.adx)),
          summary: `${inst.symbol} ${timeframe}: Bearish EMA 20 < EMA 50 trend with ADX ${snap.adx14.adx.toFixed(1)}`,
        });
      }
    }

    if (snap.rsi14 !== null) {
      if (snap.rsi14 >= 70) {
        detected.push({
          setupType: 'rsi_overbought',
          direction: 'BEARISH',
          strengthScore: Math.min(90, Math.round(snap.rsi14)),
          summary: `${inst.symbol} ${timeframe}: RSI(14) overbought at ${snap.rsi14.toFixed(1)}`,
        });
      } else if (snap.rsi14 <= 30) {
        detected.push({
          setupType: 'rsi_oversold',
          direction: 'BULLISH',
          strengthScore: Math.min(90, Math.round(100 - snap.rsi14)),
          summary: `${inst.symbol} ${timeframe}: RSI(14) oversold at ${snap.rsi14.toFixed(1)}`,
        });
      }
    }

    if (snap.breakout?.bullishBreakout) {
      detected.push({
        setupType: 'sr_breakout',
        direction: 'BULLISH',
        strengthScore: 80,
        summary: `${inst.symbol} ${timeframe}: Closed breakout above 20-bar high (${snap.breakout.rangeHigh.toFixed(inst.decimals)})`,
      });
    } else if (snap.breakout?.bearishBreakout) {
      detected.push({
        setupType: 'sr_breakout',
        direction: 'BEARISH',
        strengthScore: 80,
        summary: `${inst.symbol} ${timeframe}: Closed breakdown below 20-bar low (${snap.breakout.rangeLow.toFixed(inst.decimals)})`,
      });
    }

    if (snap.bollinger) {
      if (snap.bollinger.bandwidthPct > snap.bollinger.prevBandwidthPct * 1.12) {
        detected.push({
          setupType: 'volatility_expansion',
          direction: snap.lastClose >= snap.bollinger.middle ? 'BULLISH' : 'BEARISH',
          strengthScore: 72,
          summary: `${inst.symbol} ${timeframe}: Bollinger volatility expansion (${snap.bollinger.bandwidthPct.toFixed(2)}% width)`,
        });
      } else if (snap.bollinger.bandwidthPct < 0.8) {
        detected.push({
          setupType: 'volatility_compression',
          direction: 'NEUTRAL',
          strengthScore: 68,
          summary: `${inst.symbol} ${timeframe}: Bollinger Squeeze compression detected`,
        });
      }
    }

    if (snap.candlestickPatterns.length > 0) {
      const pStr = snap.candlestickPatterns.join(', ');
      detected.push({
        setupType: 'candlestick_pattern',
        direction: pStr.includes('Bullish') ? 'BULLISH' : pStr.includes('Bearish') ? 'BEARISH' : 'NEUTRAL',
        strengthScore: 70,
        summary: `${inst.symbol} ${timeframe}: Detected ${pStr}`,
      });
    }

    for (const d of detected) {
      await db.insert(marketScannerResults).values({
        symbol: inst.symbol,
        timeframe,
        setupType: d.setupType,
        direction: d.direction,
        strengthScore: d.strengthScore,
        price: snap.lastClose.toFixed(inst.decimals),
        summary: d.summary,
        indicatorsJson: {
          rsi14: snap.rsi14,
          ema20: snap.ema20,
          ema50: snap.ema50,
          adx: snap.adx14?.adx ?? null,
          trend: snap.marketStructure.trend,
        },
        scannedAt: now,
      });
      opportunitiesDetected++;
    }

    // Evaluate user alerts for this symbol
    const activeAlerts = await db
      .select()
      .from(marketAlerts)
      .where(and(eq(marketAlerts.symbol, inst.symbol), eq(marketAlerts.isActive, true)));

    for (const al of activeAlerts) {
      const target = al.targetValue ? Number(al.targetValue) : null;
      let fired = false;
      let msg = '';
      if (al.conditionType === 'price_above' && target !== null && snap.lastClose >= target) {
        fired = true;
        msg = `${inst.symbol} reached ${snap.lastClose.toFixed(inst.decimals)} (above ${target})`;
      } else if (al.conditionType === 'price_below' && target !== null && snap.lastClose <= target) {
        fired = true;
        msg = `${inst.symbol} reached ${snap.lastClose.toFixed(inst.decimals)} (below ${target})`;
      } else if (al.conditionType === 'rsi_extreme' && snap.rsi14 !== null && (snap.rsi14 >= 70 || snap.rsi14 <= 30)) {
        fired = true;
        msg = `${inst.symbol} ${timeframe} RSI extreme: ${snap.rsi14.toFixed(1)}`;
      } else if (al.conditionType === 'scanner_setup' && detected.length > 0) {
        fired = true;
        msg = detected[0].summary;
      }

      if (fired) {
        await db
          .update(marketAlerts)
          .set({ isActive: false, triggeredAt: now })
          .where(eq(marketAlerts.id, al.id));
        await db.insert(notifications).values({
          userId: al.userId,
          title: `Market Alert: ${inst.symbol}`,
          body: msg,
          category: 'signal',
        });
        alertsTriggered++;
      }
    }
  }

  return { scanned, opportunitiesDetected, alertsTriggered };
}

export async function getLatestScannerOverview(filters?: { symbol?: string; timeframe?: string }) {
  const rows = await db
    .select()
    .from(marketScannerResults)
    .orderBy(desc(marketScannerResults.scannedAt))
    .limit(120);

  return rows.filter((r) => {
    if (filters?.symbol && r.symbol !== filters.symbol) return false;
    if (filters?.timeframe && r.timeframe !== filters.timeframe) return false;
    return true;
  });
}
