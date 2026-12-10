export interface OhlcvBar {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  isClosed?: boolean;
}

export interface IndicatorSeriesPoint {
  time: number;
  value: number;
}

export interface IndicatorOverlaySeries {
  ema20: IndicatorSeriesPoint[];
  ema50: IndicatorSeriesPoint[];
  ema200: IndicatorSeriesPoint[];
  bbUpper: IndicatorSeriesPoint[];
  bbMiddle: IndicatorSeriesPoint[];
  bbLower: IndicatorSeriesPoint[];
}

export interface IndicatorSnapshot {
  lastClose: number;
  prevClose: number;
  lastCandleTime: number;
  ema9: number | null;
  ema20: number | null;
  ema50: number | null;
  ema100: number | null;
  ema200: number | null;
  sma20: number | null;
  sma50: number | null;
  rsi14: number | null;
  macd: {
    line: number;
    signal: number;
    histogram: number;
    prevHistogram: number;
    crossover: 'bullish' | 'bearish' | 'none';
  } | null;
  atr14: number | null;
  atrPct: number | null;
  bollinger: {
    upper: number;
    middle: number;
    lower: number;
    bandwidthPct: number;
    prevBandwidthPct: number;
    percentB: number;
  } | null;
  adx14: {
    adx: number;
    plusDi: number;
    minusDi: number;
    trendStrength: 'strong_trend' | 'moderate_trend' | 'ranging';
  } | null;
  stochastic: {
    k: number;
    d: number;
    zone: 'overbought' | 'oversold' | 'neutral';
  } | null;
  pivots: { p: number; r1: number; r2: number; s1: number; s2: number } | null;
  fibonacci: { high: number; low: number; level382: number; level500: number; level618: number } | null;
  supportLevels: number[];
  resistanceLevels: number[];
  marketStructure: {
    trend: 'bullish' | 'bearish' | 'ranging';
    lastSwingHigh: number | null;
    prevSwingHigh: number | null;
    lastSwingLow: number | null;
    prevSwingLow: number | null;
    structureLabel: string;
  };
  breakout: {
    bullishBreakout: boolean;
    bearishBreakout: boolean;
    rangeHigh: number;
    rangeLow: number;
    penetrationAtr?: number;
    closeStrengthPct?: number;
    falseBreakoutRisk?: boolean;
  } | null;
  candlestickPatterns: string[];
  volumeAnalysis: {
    available: boolean;
    currentVolume: number | null;
    avgVolume20: number | null;
    volumeRatio: number | null;
    volumeTrend: 'high_spike' | 'above_avg' | 'normal' | 'low' | 'unavailable';
  };
  strengthAnalysis: {
    bullishPct: number;
    bearishPct: number;
    dominant: 'bullish' | 'bearish' | 'neutral';
    trendLabel: string;
    emaAlignment: string;
    summary: string;
  };
}

function sanitizeOhlcvBars(bars: OhlcvBar[]): OhlcvBar[] {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const map = new Map<number, OhlcvBar>();
  for (const b of bars) {
    if (
      !b ||
      !Number.isFinite(b.time) ||
      b.time <= 0 ||
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.open <= 0 ||
      b.high <= 0 ||
      b.low <= 0 ||
      b.close <= 0 ||
      b.high < b.low
    ) {
      continue;
    }
    map.set(Math.floor(b.time), {
      ...b,
      time: Math.floor(b.time),
      high: Math.max(b.high, b.open, b.close),
      low: Math.min(b.low, b.open, b.close),
      volume: b.volume !== null && Number.isFinite(b.volume) && b.volume >= 0 ? b.volume : null,
    });
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

export function calcSma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function calcEma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function calcRsi(closes: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function calcMacd(closes: number[], fast = 12, slow = 26, signalPeriod = 9) {
  const emaFast = calcEma(closes, fast);
  const emaSlow = calcEma(closes, slow);
  const macdRaw: number[] = [];
  const macdIndexMap: number[] = [];

  for (let i = 0; i < closes.length; i++) {
    if (emaFast[i] !== null && emaSlow[i] !== null) {
      macdRaw.push((emaFast[i] as number) - (emaSlow[i] as number));
      macdIndexMap.push(i);
    }
  }
  const sigSeries = calcEma(macdRaw, signalPeriod);
  const out: Array<{ line: number; signal: number; histogram: number } | null> = new Array(closes.length).fill(null);
  for (let j = 0; j < macdRaw.length; j++) {
    if (sigSeries[j] !== null) {
      const idx = macdIndexMap[j];
      const line = macdRaw[j];
      const signal = sigSeries[j] as number;
      out[idx] = { line, signal, histogram: line - signal };
    }
  }
  return out;
}

export function calcAtr(bars: OhlcvBar[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length <= period) return out;
  const tr: number[] = [bars[0].high - bars[0].low];
  for (let i = 1; i < bars.length; i++) {
    const prevClose = bars[i - 1].close;
    tr.push(
      Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - prevClose),
        Math.abs(bars[i].low - prevClose)
      )
    );
  }
  let atr = tr.slice(1, period + 1).reduce((a, b) => a + b, 0) / period;
  out[period] = atr;
  for (let i = period + 1; i < bars.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

export function calcBollinger(closes: number[], period = 20, stdDevMult = 2) {
  const sma = calcSma(closes, period);
  const out: Array<{ upper: number; middle: number; lower: number; bandwidthPct: number; percentB: number } | null> =
    new Array(closes.length).fill(null);

  for (let i = period - 1; i < closes.length; i++) {
    const mid = sma[i];
    if (mid === null) continue;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      variance += Math.pow(closes[j] - mid, 2);
    }
    const sd = Math.sqrt(variance / period);
    const upper = mid + stdDevMult * sd;
    const lower = mid - stdDevMult * sd;
    const bandwidthPct = mid > 0 ? ((upper - lower) / mid) * 100 : 0;
    const bandWidth = upper - lower;
    const percentB = bandWidth > 0 ? (closes[i] - lower) / bandWidth : 0.5;
    out[i] = { upper, middle: mid, lower, bandwidthPct, percentB };
  }
  return out;
}

export function calcAdx(bars: OhlcvBar[], period = 14) {
  const out: Array<{ adx: number; plusDi: number; minusDi: number } | null> = new Array(bars.length).fill(null);
  if (bars.length < period * 2 + 1) return out;

  const trList: number[] = [];
  const dmPlusList: number[] = [];
  const dmMinusList: number[] = [];

  for (let i = 1; i < bars.length; i++) {
    const upMove = bars[i].high - bars[i - 1].high;
    const downMove = bars[i - 1].low - bars[i].low;
    dmPlusList.push(upMove > downMove && upMove > 0 ? upMove : 0);
    dmMinusList.push(downMove > upMove && downMove > 0 ? downMove : 0);
    trList.push(
      Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - bars[i - 1].close),
        Math.abs(bars[i].low - bars[i - 1].close)
      )
    );
  }

  let smoothTr = trList.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothPlus = dmPlusList.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothMinus = dmMinusList.slice(0, period).reduce((a, b) => a + b, 0);

  const dxValues: number[] = [];
  const diPairs: Array<{ plusDi: number; minusDi: number; idx: number }> = [];

  // Wilder's smoothing: the first DX uses the initial 14-period sums
  // (bars 1..14) and belongs to bar index `period`; each later DX
  // incorporates that bar's own TR/DM. Starting at `period` skipped
  // trList[period] entirely, lagging every DX by one bar.
  for (let i = period - 1; i < trList.length; i++) {
    if (i > period - 1) {
      smoothTr = smoothTr - smoothTr / period + trList[i];
      smoothPlus = smoothPlus - smoothPlus / period + dmPlusList[i];
      smoothMinus = smoothMinus - smoothMinus / period + dmMinusList[i];
    }
    const plusDi = smoothTr > 0 ? (100 * smoothPlus) / smoothTr : 0;
    const minusDi = smoothTr > 0 ? (100 * smoothMinus) / smoothTr : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (100 * Math.abs(plusDi - minusDi)) / diSum : 0;
    dxValues.push(dx);
    diPairs.push({ plusDi, minusDi, idx: i + 1 });
  }

  if (dxValues.length < period) return out;
  let adx = dxValues.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[diPairs[period - 1].idx] = {
    adx,
    plusDi: diPairs[period - 1].plusDi,
    minusDi: diPairs[period - 1].minusDi,
  };
  for (let j = period; j < dxValues.length; j++) {
    adx = (adx * (period - 1) + dxValues[j]) / period;
    out[diPairs[j].idx] = {
      adx,
      plusDi: diPairs[j].plusDi,
      minusDi: diPairs[j].minusDi,
    };
  }
  return out;
}

export function calcStochastic(bars: OhlcvBar[], kPeriod = 14, dPeriod = 3) {
  const kRaw: Array<number | null> = new Array(bars.length).fill(null);
  for (let i = kPeriod - 1; i < bars.length; i++) {
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      if (bars[j].high > highest) highest = bars[j].high;
      if (bars[j].low < lowest) lowest = bars[j].low;
    }
    const range = highest - lowest;
    kRaw[i] = range > 0 ? ((bars[i].close - lowest) / range) * 100 : 50;
  }

  const out: Array<{ k: number; d: number } | null> = new Array(bars.length).fill(null);
  for (let i = kPeriod - 1 + dPeriod - 1; i < bars.length; i++) {
    let sum = 0;
    let valid = true;
    for (let j = i - dPeriod + 1; j <= i; j++) {
      if (kRaw[j] === null) valid = false;
      else sum += kRaw[j] as number;
    }
    if (valid && kRaw[i] !== null) {
      out[i] = { k: kRaw[i] as number, d: sum / dPeriod };
    }
  }
  return out;
}

export function detectCandlestickPatterns(bars: OhlcvBar[]): string[] {
  if (bars.length < 2) return [];
  const cur = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  const body = Math.abs(cur.close - cur.open);
  const range = Math.max(cur.high - cur.low, 1e-9);
  const upperWick = cur.high - Math.max(cur.open, cur.close);
  const lowerWick = Math.min(cur.open, cur.close) - cur.low;
  const patterns: string[] = [];

  if (body / range < 0.12) {
    patterns.push('Doji');
  }
  if (lowerWick >= body * 2 && upperWick <= body * 0.6 && cur.close > cur.open) {
    patterns.push('Bullish Pin Bar / Hammer');
  }
  if (upperWick >= body * 2 && lowerWick <= body * 0.6 && cur.close < cur.open) {
    patterns.push('Bearish Pin Bar / Shooting Star');
  }
  if (
    prev.close < prev.open &&
    cur.close > cur.open &&
    cur.open <= prev.close &&
    cur.close >= prev.open
  ) {
    patterns.push('Bullish Engulfing');
  }
  if (
    prev.close > prev.open &&
    cur.close < cur.open &&
    cur.open >= prev.close &&
    cur.close <= prev.open
  ) {
    patterns.push('Bearish Engulfing');
  }
  return patterns;
}

export function analyzeMarketStructure(bars: OhlcvBar[], lookback = 50) {
  const slice = bars.slice(-lookback);
  const swingHighs: number[] = [];
  const swingLows: number[] = [];

  for (let i = 2; i < slice.length - 2; i++) {
    if (
      slice[i].high > slice[i - 1].high &&
      slice[i].high > slice[i - 2].high &&
      slice[i].high > slice[i + 1].high &&
      slice[i].high > slice[i + 2].high
    ) {
      swingHighs.push(slice[i].high);
    }
    if (
      slice[i].low < slice[i - 1].low &&
      slice[i].low < slice[i - 2].low &&
      slice[i].low < slice[i + 1].low &&
      slice[i].low < slice[i + 2].low
    ) {
      swingLows.push(slice[i].low);
    }
  }

  // Fallback to 3-bar pivots if 5-bar fractals are too sparse
  if (swingHighs.length < 2) {
    swingHighs.length = 0;
    for (let i = 1; i < slice.length - 1; i++) {
      if (slice[i].high >= slice[i - 1].high && slice[i].high > slice[i + 1].high) {
        swingHighs.push(slice[i].high);
      }
    }
  }
  if (swingLows.length < 2) {
    swingLows.length = 0;
    for (let i = 1; i < slice.length - 1; i++) {
      if (slice[i].low <= slice[i - 1].low && slice[i].low < slice[i + 1].low) {
        swingLows.push(slice[i].low);
      }
    }
  }

  let lastSwingHigh = swingHighs.length > 0 ? swingHighs[swingHighs.length - 1] : null;
  let prevSwingHigh = swingHighs.length > 1 ? swingHighs[swingHighs.length - 2] : null;
  let lastSwingLow = swingLows.length > 0 ? swingLows[swingLows.length - 1] : null;
  let prevSwingLow = swingLows.length > 1 ? swingLows[swingLows.length - 2] : null;

  let trend: 'bullish' | 'bearish' | 'ranging' = 'ranging';
  let structureLabel = 'Consolidation / Range';

  if (lastSwingHigh && prevSwingHigh && lastSwingLow && prevSwingLow) {
    if (lastSwingHigh > prevSwingHigh && lastSwingLow > prevSwingLow) {
      trend = 'bullish';
      structureLabel = 'HH + HL (Bullish Structure)';
    } else if (lastSwingHigh < prevSwingHigh && lastSwingLow < prevSwingLow) {
      trend = 'bearish';
      structureLabel = 'LH + LL (Bearish Structure)';
    }
  } else if (slice.length >= 16) {
    // Smooth monotonic run fallback: compare first-half vs second-half window extrema
    const mid = Math.floor(slice.length / 2);
    const firstHalf = slice.slice(0, mid);
    const secondHalf = slice.slice(mid);
    const h1 = Math.max(...firstHalf.map((b) => b.high));
    const l1 = Math.min(...firstHalf.map((b) => b.low));
    const h2 = Math.max(...secondHalf.map((b) => b.high));
    const l2 = Math.min(...secondHalf.map((b) => b.low));
    const avgBarRange =
      slice.reduce((acc, b) => acc + Math.max(0, b.high - b.low), 0) / Math.max(1, slice.length);
    const netMove = slice[slice.length - 1].close - slice[0].close;

    prevSwingHigh = prevSwingHigh ?? h1;
    lastSwingHigh = lastSwingHigh ?? h2;
    prevSwingLow = prevSwingLow ?? l1;
    lastSwingLow = lastSwingLow ?? l2;
    if (swingHighs.length === 0) swingHighs.push(h1, h2);
    if (swingLows.length === 0) swingLows.push(l1, l2);

    if (h2 > h1 && l2 > l1 && netMove > avgBarRange * 2) {
      trend = 'bullish';
      structureLabel = 'HH + HL (Bullish Momentum)';
    } else if (h2 < h1 && l2 < l1 && netMove < -avgBarRange * 2) {
      trend = 'bearish';
      structureLabel = 'LH + LL (Bearish Momentum)';
    }
  }

  // Deduplicate nearby S/R levels within 0.15%
  const dedupe = (arr: number[]) => {
    const sorted = [...arr].sort((a, b) => a - b);
    const res: number[] = [];
    for (const v of sorted) {
      if (res.length === 0 || Math.abs(v - res[res.length - 1]) / Math.max(v, 1e-9) > 0.0015) {
        res.push(v);
      }
    }
    return res.slice(-4);
  };

  return {
    trend,
    lastSwingHigh,
    prevSwingHigh,
    lastSwingLow,
    prevSwingLow,
    structureLabel,
    supports: dedupe(swingLows),
    resistances: dedupe(swingHighs),
  };
}

export function computeIndicatorSeries(rawBars: OhlcvBar[]): IndicatorOverlaySeries {
  const bars = sanitizeOhlcvBars(rawBars);
  const closes = bars.map((b) => b.close);
  const ema20Arr = calcEma(closes, 20);
  const ema50Arr = calcEma(closes, 50);
  const ema200Arr = calcEma(closes, 200);
  const bbArr = calcBollinger(closes, 20, 2);

  const ema20: IndicatorSeriesPoint[] = [];
  const ema50: IndicatorSeriesPoint[] = [];
  const ema200: IndicatorSeriesPoint[] = [];
  const bbUpper: IndicatorSeriesPoint[] = [];
  const bbMiddle: IndicatorSeriesPoint[] = [];
  const bbLower: IndicatorSeriesPoint[] = [];

  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].time;
    if (ema20Arr[i] !== null) ema20.push({ time: t, value: ema20Arr[i] as number });
    if (ema50Arr[i] !== null) ema50.push({ time: t, value: ema50Arr[i] as number });
    if (ema200Arr[i] !== null) ema200.push({ time: t, value: ema200Arr[i] as number });
    const bb = bbArr[i];
    if (bb !== null) {
      bbUpper.push({ time: t, value: bb.upper });
      bbMiddle.push({ time: t, value: bb.middle });
      bbLower.push({ time: t, value: bb.lower });
    }
  }

  return { ema20, ema50, ema200, bbUpper, bbMiddle, bbLower };
}

export function computeIndicatorSnapshot(rawBars: OhlcvBar[]): IndicatorSnapshot | null {
  const bars = sanitizeOhlcvBars(rawBars);
  if (bars.length < 30) return null;

  const closes = bars.map((b) => b.close);
  const lastIdx = bars.length - 1;
  const prevIdx = bars.length - 2;

  const ema9Arr = calcEma(closes, 9);
  const ema20Arr = calcEma(closes, 20);
  const ema50Arr = calcEma(closes, 50);
  const ema100Arr = calcEma(closes, 100);
  const ema200Arr = calcEma(closes, 200);
  const sma20Arr = calcSma(closes, 20);
  const sma50Arr = calcSma(closes, 50);
  const rsiArr = calcRsi(closes, 14);
  const macdArr = calcMacd(closes, 12, 26, 9);
  const atrArr = calcAtr(bars, 14);
  const bbArr = calcBollinger(closes, 20, 2);
  const adxArr = calcAdx(bars, 14);
  const stochArr = calcStochastic(bars, 14, 3);

  const ema20 = ema20Arr[lastIdx];
  const ema50 = ema50Arr[lastIdx];
  const ema200 = ema200Arr[lastIdx];
  const rsi14 = rsiArr[lastIdx];
  const atr14 = atrArr[lastIdx];
  const lastClose = closes[lastIdx];
  const atrPct = atr14 !== null && lastClose > 0 ? (atr14 / lastClose) * 100 : null;

  const prevBar = bars[prevIdx];
  const p = (prevBar.high + prevBar.low + prevBar.close) / 3;
  const pivots = {
    p,
    r1: 2 * p - prevBar.low,
    s1: 2 * p - prevBar.high,
    r2: p + (prevBar.high - prevBar.low),
    s2: p - (prevBar.high - prevBar.low),
  };

  const fibWindow = bars.slice(-40);
  const fibHigh = Math.max(...fibWindow.map((b) => b.high));
  const fibLow = Math.min(...fibWindow.map((b) => b.low));
  const fibDiff = fibHigh - fibLow;
  const fibonacci =
    fibDiff > 0
      ? {
          high: fibHigh,
          low: fibLow,
          level382: fibHigh - fibDiff * 0.382,
          level500: fibHigh - fibDiff * 0.5,
          level618: fibHigh - fibDiff * 0.618,
        }
      : null;

  const structure = analyzeMarketStructure(bars, 60);
  const rangeBars = bars.slice(-21, -1);
  const rangeHigh = Math.max(...rangeBars.map((b) => b.high));
  const rangeLow = Math.min(...rangeBars.map((b) => b.low));
  const breakout = {
    bullishBreakout: lastClose > rangeHigh && closes[prevIdx] <= rangeHigh,
    bearishBreakout: lastClose < rangeLow && closes[prevIdx] >= rangeLow,
    rangeHigh,
    rangeLow,
  };

  // Average volume of the 20 bars BEFORE the current one: including the
  // current bar in its own average understates genuine volume spikes.
  const vols = bars.slice(-21, -1).map((b) => b.volume).filter((v): v is number => v !== null && v > 0);
  const volAvailable = vols.length >= 10 && bars[lastIdx].volume !== null && (bars[lastIdx].volume as number) >= 0;
  const avgVol = volAvailable ? vols.reduce((a, b) => a + b, 0) / vols.length : null;
  const curVol = volAvailable ? (bars[lastIdx].volume as number) : null;
  const volumeRatio = curVol !== null && avgVol && avgVol > 0 ? curVol / avgVol : null;
  const volumeTrend: IndicatorSnapshot['volumeAnalysis']['volumeTrend'] = !volAvailable || volumeRatio === null
    ? 'unavailable'
    : volumeRatio >= 1.5
    ? 'high_spike'
    : volumeRatio >= 1.15
    ? 'above_avg'
    : volumeRatio < 0.75
    ? 'low'
    : 'normal';

  const curMacd = macdArr[lastIdx];
  const prevMacd = macdArr[prevIdx];
  const macdCrossover: 'bullish' | 'bearish' | 'none' =
    curMacd && prevMacd
      ? curMacd.histogram > 0 && prevMacd.histogram <= 0
        ? 'bullish'
        : curMacd.histogram < 0 && prevMacd.histogram >= 0
        ? 'bearish'
        : 'none'
      : 'none';

  const curBb = bbArr[lastIdx];
  const prevBb = bbArr[prevIdx];
  const curAdx = adxArr[lastIdx];
  const curStoch = stochArr[lastIdx];

  const lastBarObj = bars[lastIdx];
  const lastBarRange = Math.max(lastBarObj.high - lastBarObj.low, 1e-9);
  const safeAtr = atr14 && atr14 > 0 ? atr14 : lastBarRange;
  const bullPenetration =
    breakout.bullishBreakout && safeAtr > 0 ? (lastClose - rangeHigh) / safeAtr : 0;
  const bearPenetration =
    breakout.bearishBreakout && safeAtr > 0 ? (rangeLow - lastClose) / safeAtr : 0;
  const penetrationAtr = Number(Math.max(bullPenetration, bearPenetration, 0).toFixed(3));
  const bullCloseStrength = (lastClose - lastBarObj.low) / lastBarRange;
  const bearCloseStrength = (lastBarObj.high - lastClose) / lastBarRange;
  const closeStrengthPct = Number(
    (
      (breakout.bearishBreakout ? bearCloseStrength : bullCloseStrength) * 100
    ).toFixed(1)
  );
  const upperWickRatio = (lastBarObj.high - Math.max(lastBarObj.open, lastClose)) / lastBarRange;
  const lowerWickRatio = (Math.min(lastBarObj.open, lastClose) - lastBarObj.low) / lastBarRange;
  const falseBreakoutRisk =
    (breakout.bullishBreakout &&
      (penetrationAtr < 0.08 || bullCloseStrength < 0.55 || upperWickRatio > 0.42 || (curAdx ? curAdx.adx < 20 : false))) ||
    (breakout.bearishBreakout &&
      (penetrationAtr < 0.08 || bearCloseStrength < 0.55 || lowerWickRatio > 0.42 || (curAdx ? curAdx.adx < 20 : false)));

  const enrichedBreakout = {
    ...breakout,
    penetrationAtr,
    closeStrengthPct,
    falseBreakoutRisk,
  };

  const adxEnriched: IndicatorSnapshot['adx14'] = curAdx
    ? {
        ...curAdx,
        trendStrength:
          curAdx.adx >= 25 ? 'strong_trend' : curAdx.adx >= 20 ? 'moderate_trend' : 'ranging',
      }
    : null;

  const stochEnriched: IndicatorSnapshot['stochastic'] = curStoch
    ? {
        ...curStoch,
        zone: curStoch.k >= 80 ? 'overbought' : curStoch.k <= 20 ? 'oversold' : 'neutral',
      }
    : null;

  // Deterministic Bullish vs Bearish technical votes
  let bullWeight = 0;
  let totalWeight = 0;

  if (ema20 !== null && ema50 !== null) {
    totalWeight += 20;
    if (lastClose > ema20 && ema20 > ema50) bullWeight += 20;
    else if (lastClose > ema50) bullWeight += 12;
    else if (lastClose < ema20 && ema20 < ema50) bullWeight += 0;
    else bullWeight += 8;
  }
  if (ema200 !== null) {
    totalWeight += 15;
    if (lastClose > ema200) bullWeight += 15;
  }
  if (rsi14 !== null) {
    totalWeight += 15;
    if (rsi14 >= 55 && rsi14 < 75) bullWeight += 13;
    else if (rsi14 > 50) bullWeight += 10;
    else if (rsi14 <= 45 && rsi14 > 25) bullWeight += 2;
    else if (rsi14 < 50) bullWeight += 5;
    else bullWeight += 7.5;
  }
  if (curMacd) {
    totalWeight += 15;
    if (curMacd.line > curMacd.signal && curMacd.histogram > 0) bullWeight += 15;
    else if (curMacd.histogram > 0) bullWeight += 10;
    else if (curMacd.line < curMacd.signal && curMacd.histogram < 0) bullWeight += 0;
    else bullWeight += 5;
  }
  if (curAdx) {
    totalWeight += 15;
    if (curAdx.plusDi > curAdx.minusDi) {
      bullWeight += curAdx.adx >= 20 ? 15 : 10;
    } else if (curAdx.minusDi > curAdx.plusDi) {
      bullWeight += curAdx.adx >= 20 ? 0 : 5;
    } else {
      bullWeight += 7.5;
    }
  }
  if (curStoch) {
    totalWeight += 10;
    if (curStoch.k > curStoch.d && curStoch.k < 80) bullWeight += 8;
    else if (curStoch.k < curStoch.d && curStoch.k > 20) bullWeight += 2;
    else bullWeight += 5;
  }
  totalWeight += 10;
  if (structure.trend === 'bullish') bullWeight += 10;
  else if (structure.trend === 'ranging') bullWeight += 5;

  const bullishPct = totalWeight > 0 ? Math.round((bullWeight / totalWeight) * 100) : 50;
  const bearishPct = 100 - bullishPct;
  const dominant: 'bullish' | 'bearish' | 'neutral' =
    bullishPct >= 58 ? 'bullish' : bearishPct >= 58 ? 'bearish' : 'neutral';

  const emaAlignment =
    ema20 !== null && ema50 !== null && ema200 !== null
      ? ema20 > ema50 && ema50 > ema200
        ? 'Bullish Stack (EMA 20 > 50 > 200)'
        : ema20 < ema50 && ema50 < ema200
        ? 'Bearish Stack (EMA 20 < 50 < 200)'
        : 'Mixed / Transitioning EMA'
      : ema20 !== null && ema50 !== null
      ? ema20 > ema50
        ? 'Short-Term Bullish (EMA 20 > 50)'
        : 'Short-Term Bearish (EMA 20 < 50)'
      : 'EMA Warmup';

  const trendLabel =
    dominant === 'bullish'
      ? curAdx && curAdx.adx >= 25
        ? 'Strong Uptrend'
        : 'Bullish Bias'
      : dominant === 'bearish'
      ? curAdx && curAdx.adx >= 25
        ? 'Strong Downtrend'
        : 'Bearish Bias'
      : 'Consolidation / Neutral';

  const summary = `${trendLabel} · ${emaAlignment} · ${structure.structureLabel}`;

  return {
    lastClose,
    prevClose: closes[prevIdx],
    lastCandleTime: bars[lastIdx].time,
    ema9: ema9Arr[lastIdx],
    ema20,
    ema50,
    ema100: ema100Arr[lastIdx],
    ema200,
    sma20: sma20Arr[lastIdx],
    sma50: sma50Arr[lastIdx],
    rsi14,
    macd: curMacd && prevMacd ? { ...curMacd, prevHistogram: prevMacd.histogram, crossover: macdCrossover } : null,
    atr14,
    atrPct,
    bollinger: curBb && prevBb ? { ...curBb, prevBandwidthPct: prevBb.bandwidthPct } : null,
    adx14: adxEnriched,
    stochastic: stochEnriched,
    pivots,
    fibonacci,
    supportLevels: structure.supports,
    resistanceLevels: structure.resistances,
    marketStructure: {
      trend: structure.trend,
      lastSwingHigh: structure.lastSwingHigh,
      prevSwingHigh: structure.prevSwingHigh,
      lastSwingLow: structure.lastSwingLow,
      prevSwingLow: structure.prevSwingLow,
      structureLabel: structure.structureLabel,
    },
    breakout: enrichedBreakout,
    candlestickPatterns: detectCandlestickPatterns(bars),
    volumeAnalysis: {
      available: volAvailable,
      currentVolume: curVol,
      avgVolume20: avgVol,
      volumeRatio,
      volumeTrend,
    },
    strengthAnalysis: {
      bullishPct,
      bearishPct,
      dominant,
      trendLabel,
      emaAlignment,
      summary,
    },
  };
}
