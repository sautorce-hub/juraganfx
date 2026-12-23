/**
 * Robot Trading Juragan FX — logika strategi murni (tanpa DB/jaringan),
 * dipakai engine server dan test. Semua posisi PAPER/latihan di harga
 * XAUUSD asli; eksekusi asli butuh MT5 member sendiri. Strategi di sini
 * BELUM terbukti menguntungkan dan tidak menjanjikan profit.
 *
 * Konvensi pips XAU sama dengan seluruh app: $1.00 = 10 pips.
 */

export interface RobotCandle {
  time: number; // unix seconds (open time)
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number | null;
  isClosed?: boolean;
}

export const ROBOT_STRATEGY_CODES = [
  'breakout_momentum',
  'pullback_tren',
  'reversal_range_sesi',
  'ekspansi_volatilitas',
  'custom_premium',
] as const;

export type RobotStrategyCode = (typeof ROBOT_STRATEGY_CODES)[number];

export interface RobotStrategyMeta {
  code: RobotStrategyCode;
  name: string;
  tagline: string;
  description: string;
  maxHoldMinutes: number;
  defaultTpPips: number;
  defaultSlPips: number;
  executable: boolean; // false = kustom upload, tidak dieksekusi otomatis
}

export const ROBOT_STRATEGIES: RobotStrategyMeta[] = [
  {
    code: 'breakout_momentum',
    name: 'Breakout Momentum XAU',
    tagline: 'Tembus high/low 6 candle + filter volatilitas ATR',
    description:
      'Strategi yang sama dengan sinyal live-test Juragan FX: close menembus high/low 6 candle sebelumnya, body candle minimal 40% range searah tembusan, dan ATR14 M15 harus di atas median 96 bar. TP/SL mengikuti form bot (default 1:1), posisi paper maks ditahan 90 menit. Live-test ini belum terbukti (riset out-of-sample masih minus).',
    maxHoldMinutes: 90,
    defaultTpPips: 150,
    defaultSlPips: 150,
    executable: true,
  },
  {
    code: 'pullback_tren',
    name: 'Pullback Tren',
    tagline: 'Bias EMA50 M15, masuk saat pullback ke EMA63',
    description:
      'Arah mengikuti bias tren EMA50 di M15. Robot menunggu harga pullback mendekati EMA63 timeframe bot (dalam 0,3xATR), lalu masuk searah tren saat close menembus high/low candle sebelumnya. Posisi paper maks ditahan 180 menit.',
    maxHoldMinutes: 180,
    defaultTpPips: 200,
    defaultSlPips: 150,
    executable: true,
  },
  {
    code: 'reversal_range_sesi',
    name: 'Reversal Range Sesi',
    tagline: 'Fade deviasi VWAP sesi saat market ranging',
    description:
      'Saat volatilitas M15 sedang rendah (ranging), robot melawan deviasi harga yang terlalu jauh dari VWAP sesi (minimal 1xATR) bila candle menunjukkan penolakan (rejection) kembali ke arah VWAP. SL sebaiknya ketat. Posisi paper maks ditahan 120 menit.',
    maxHoldMinutes: 120,
    defaultTpPips: 120,
    defaultSlPips: 80,
    executable: true,
  },
  {
    code: 'ekspansi_volatilitas',
    name: 'Ekspansi Volatilitas',
    tagline: 'Kompresi M15 lalu breakout timeframe bot',
    description:
      'Robot menunggu kompresi volatilitas di M15 (ATR14 di bawah 75% median 96 bar), lalu masuk mengikuti breakout high/low 6 candle timeframe bot dengan body candle minimal 40% range. Posisi paper maks ditahan 90 menit.',
    maxHoldMinutes: 90,
    defaultTpPips: 180,
    defaultSlPips: 120,
    executable: true,
  },
  {
    code: 'custom_premium',
    name: 'Robot Kustom Premium',
    tagline: 'Upload file .mq5/.mq4 milikmu',
    description:
      'Upload source EA MT5/MT4 (.mq5/.mq4) milikmu. File disimpan aman di server dan berstatus menunggu konversi — kode upload TIDAK dijalankan otomatis dan tidak dieksekusi ke akun mana pun.',
    maxHoldMinutes: 0,
    defaultTpPips: 150,
    defaultSlPips: 150,
    executable: false,
  },
];

export function robotStrategyMeta(code: string): RobotStrategyMeta | null {
  return ROBOT_STRATEGIES.find((s) => s.code === code) ?? null;
}

export const ROBOT_MAX_BOTS_PER_USER = 10;
export const ROBOT_CUSTOM_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

export function validateCustomRobotFileName(fileName: string): { ok: boolean; error?: string } {
  const clean = (fileName || '').trim();
  if (!clean || clean.length > 120) return { ok: false, error: 'Nama file tidak valid.' };
  if (/[/\\]/.test(clean) || clean.includes('..')) return { ok: false, error: 'Nama file tidak valid.' };
  if (!/\.(mq5|mq4)$/i.test(clean)) {
    return { ok: false, error: 'Hanya file .mq5 atau .mq4 yang diterima.' };
  }
  return { ok: true };
}

/** Jam aktif bot dalam WIB (UTC+7). start == end berarti 24 jam. Mendukung lewat tengah malam. */
export function isWithinActiveHoursWib(now: Date, start: string, end: string): boolean {
  const parse = (v: string): number | null => {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((v || '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const s = parse(start);
  const e = parse(end);
  if (s === null || e === null) return false;
  if (s === e) return true;
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const cur = wib.getUTCHours() * 60 + wib.getUTCMinutes();
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

export function pipsToPriceDistance(pips: number): number {
  return pips / 10; // $1.00 = 10 pips
}

export function priceDistanceToPips(diff: number): number {
  return diff * 10;
}

export function robotTpSlPrices(
  side: 'BUY' | 'SELL',
  entry: number,
  tpPips: number,
  slPips: number
): { takeProfit: number; stopLoss: number } {
  const sign = side === 'BUY' ? 1 : -1;
  return {
    takeProfit: entry + sign * pipsToPriceDistance(tpPips),
    stopLoss: entry - sign * pipsToPriceDistance(slPips),
  };
}

export function robotResultPips(side: 'BUY' | 'SELL', entry: number, exit: number): number {
  return Number(priceDistanceToPips(side === 'BUY' ? exit - entry : entry - exit).toFixed(1));
}

// --- Indikator dasar (murni) ---

export function emaLast(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) ema = values[i] * k + ema * (1 - k);
  return ema;
}

export function atrSeries(bars: RobotCandle[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length <= period) return out;
  const tr: number[] = [bars[0].high - bars[0].low];
  for (let i = 1; i < bars.length; i++) {
    const prevClose = bars[i - 1].close;
    tr.push(
      Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prevClose), Math.abs(bars[i].low - prevClose))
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

export function atrLast(bars: RobotCandle[], period = 14): number | null {
  const s = atrSeries(bars, period);
  return s[s.length - 1] ?? null;
}

export function median(values: Array<number | null>): number | null {
  const clean = values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

/** VWAP sesi (hari UTC yang sama dengan bar terakhir); volume kosong = bobot sama. */
export function sessionVwap(bars: RobotCandle[]): number | null {
  if (bars.length === 0) return null;
  const lastDay = new Date(bars[bars.length - 1].time * 1000).toISOString().slice(0, 10);
  let pv = 0;
  let vol = 0;
  for (const b of bars) {
    if (new Date(b.time * 1000).toISOString().slice(0, 10) !== lastDay) continue;
    const typical = (b.high + b.low + b.close) / 3;
    const w = b.volume && b.volume > 0 ? b.volume : 1;
    pv += typical * w;
    vol += w;
  }
  return vol > 0 ? pv / vol : null;
}

export interface RobotEvaluation {
  decision: 'BUY' | 'SELL' | 'NO_TRADE';
  reasons: string[];
  signalBarTime: number | null; // open time (unix detik) candle pemicu tertutup terakhir
}

const NO_TRADE = (reasons: string[], signalBarTime: number | null = null): RobotEvaluation => ({
  decision: 'NO_TRADE',
  reasons,
  signalBarTime,
});

function isWeekendFreeze(now: Date): boolean {
  const dow = now.getUTCDay();
  const hour = now.getUTCHours();
  return (dow === 5 && hour >= 20) || dow === 6 || (dow === 0 && hour < 22);
}

function breakoutSignal(trigger: RobotCandle[]): { buy: boolean; sell: boolean; donHigh: number; donLow: number; bodyRatio: number } {
  const last = trigger[trigger.length - 1];
  const prior = trigger.slice(-7, -1);
  const donHigh = Math.max(...prior.map((b) => b.high));
  const donLow = Math.min(...prior.map((b) => b.low));
  const range = last.high - last.low;
  const bodyRatio = range > 0 ? Math.abs(last.close - last.open) / range : 0;
  return {
    buy: last.close > donHigh && bodyRatio >= 0.4 && last.close > last.open,
    sell: last.close < donLow && bodyRatio >= 0.4 && last.close < last.open,
    donHigh,
    donLow,
    bodyRatio,
  };
}

/**
 * Evaluasi satu strategi. triggerBars = candle tertutup timeframe bot,
 * contextBars = candle tertutup M15 (konteks volatilitas/bias).
 * Bar terakhir adalah candle pemicu; caller wajib menyaring bar belum tertutup.
 */
export function evaluateRobotStrategy(params: {
  strategy: RobotStrategyCode;
  triggerBars: RobotCandle[];
  contextBars: RobotCandle[];
  now?: Date;
}): RobotEvaluation {
  const now = params.now ?? new Date();
  const trigger = params.triggerBars;
  const context = params.contextBars;
  const last = trigger[trigger.length - 1];
  const barTime = last ? last.time : null;

  if (params.strategy === 'custom_premium') {
    return NO_TRADE(['Robot kustom menunggu konversi, tidak dieksekusi otomatis.'], barTime);
  }
  if (isWeekendFreeze(now)) {
    return NO_TRADE(['Freeze weekend XAU: tidak ada entry Jumat 20:00 UTC - Minggu 22:00 UTC.'], barTime);
  }
  if (trigger.length < 30 || context.length < 60) {
    return NO_TRADE(
      [`Data candle tertutup kurang (trigger ${trigger.length}/30, M15 ${context.length}/60).`],
      barTime
    );
  }

  const atrTrigger = atrLast(trigger, 14);
  const contextAtrSeries = atrSeries(context, 14);
  const atrContext = contextAtrSeries[contextAtrSeries.length - 1] ?? null;
  const atrContextMedian = median(contextAtrSeries.slice(-96));
  if (!atrTrigger || atrTrigger <= 0 || !atrContext || atrContextMedian === null) {
    return NO_TRADE(['Indikator ATR belum valid.'], barTime);
  }

  if (params.strategy === 'breakout_momentum') {
    if (context.length < 96) {
      return NO_TRADE([`Candle M15 kurang untuk median ATR 96 bar (${context.length}/96).`], barTime);
    }
    const volOk = atrContext >= atrContextMedian;
    const sig = breakoutSignal(trigger);
    if ((sig.buy || sig.sell) && volOk) {
      const buy = sig.buy;
      return {
        decision: buy ? 'BUY' : 'SELL',
        signalBarTime: barTime,
        reasons: [
          `Close menembus ${buy ? 'high' : 'low'} 6 candle sebelumnya (${(buy ? sig.donHigh : sig.donLow).toFixed(2)})`,
          `Body candle ${(sig.bodyRatio * 100).toFixed(0)}% range (>=40%) searah breakout`,
          `ATR14 M15 ${atrContext.toFixed(2)} >= median 96 bar ${atrContextMedian.toFixed(2)}`,
        ],
      };
    }
    return NO_TRADE(
      [
        `Belum ada setup breakout: body ${(sig.bodyRatio * 100).toFixed(0)}% range, volatilitas M15 ${volOk ? 'terpenuhi' : 'di bawah median 96 bar'}.`,
      ],
      barTime
    );
  }

  if (params.strategy === 'pullback_tren') {
    if (trigger.length < 70 || context.length < 55) {
      return NO_TRADE([`Data candle kurang untuk pullback (trigger ${trigger.length}/70, M15 ${context.length}/55).`], barTime);
    }
    const ema50Context = emaLast(context.map((b) => b.close), 50);
    const ema63Trigger = emaLast(trigger.map((b) => b.close), 63);
    if (ema50Context === null || ema63Trigger === null) return NO_TRADE(['EMA belum valid.'], barTime);
    const bias = Math.sign(context[context.length - 1].close - ema50Context);
    if (bias === 0) return NO_TRADE(['Bias tren M15 netral.'], barTime);
    const prev = trigger[trigger.length - 2];
    const near =
      last.low <= ema63Trigger + 0.3 * atrTrigger && last.high >= ema63Trigger - 0.3 * atrTrigger;
    const buy = bias > 0 && near && last.close > prev.high;
    const sell = bias < 0 && near && last.close < prev.low;
    if (buy || sell) {
      return {
        decision: buy ? 'BUY' : 'SELL',
        signalBarTime: barTime,
        reasons: [
          `Bias M15 ${buy ? 'bullish' : 'bearish'} (close vs EMA50 ${ema50Context.toFixed(2)})`,
          `Pullback ke EMA63 (${ema63Trigger.toFixed(2)}) dalam 0,3xATR`,
          `Trigger close melewati ${buy ? 'high' : 'low'} candle sebelumnya`,
        ],
      };
    }
    return NO_TRADE(
      [`Menunggu pullback+trigger: bias M15 ${bias > 0 ? 'bullish' : 'bearish'}, pullback ke EMA63 ${near ? 'terpenuhi' : 'belum'}.`],
      barTime
    );
  }

  if (params.strategy === 'reversal_range_sesi') {
    const ranging = atrContext <= atrContextMedian;
    const vwap = sessionVwap(trigger);
    if (!ranging) return NO_TRADE(['Volatilitas M15 di atas median, market tidak ranging.'], barTime);
    if (vwap === null) return NO_TRADE(['VWAP sesi belum valid.'], barTime);
    const deviation = last.close - vwap;
    const body = Math.abs(last.close - last.open);
    const upperWick = last.high - Math.max(last.open, last.close);
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const sell = deviation >= atrTrigger && last.close < last.open && upperWick >= body;
    const buy = deviation <= -atrTrigger && last.close > last.open && lowerWick >= body;
    if (buy || sell) {
      return {
        decision: buy ? 'BUY' : 'SELL',
        signalBarTime: barTime,
        reasons: [
          `Market ranging (ATR14 M15 ${atrContext.toFixed(2)} <= median ${atrContextMedian.toFixed(2)})`,
          `Harga deviasi ${Math.abs(deviation).toFixed(2)} dari VWAP sesi ${vwap.toFixed(2)} (>= 1xATR)`,
          `Candle rejection kembali ke arah VWAP`,
        ],
      };
    }
    return NO_TRADE(
      [`Menunggu deviasi+rejection VWAP sesi (${vwap.toFixed(2)}), deviasi sekarang ${deviation.toFixed(2)}.`],
      barTime
    );
  }

  // ekspansi_volatilitas
  if (context.length < 96) {
    return NO_TRADE([`Candle M15 kurang untuk median ATR 96 bar (${context.length}/96).`], barTime);
  }
  const compressed = atrContext < 0.75 * atrContextMedian;
  const sig = breakoutSignal(trigger);
  if (compressed && (sig.buy || sig.sell)) {
    const buy = sig.buy;
    return {
      decision: buy ? 'BUY' : 'SELL',
      signalBarTime: barTime,
      reasons: [
        `Kompresi M15: ATR14 ${atrContext.toFixed(2)} < 75% median 96 bar ${atrContextMedian.toFixed(2)}`,
        `Breakout ${buy ? 'high' : 'low'} 6 candle (${(buy ? sig.donHigh : sig.donLow).toFixed(2)}), body ${(sig.bodyRatio * 100).toFixed(0)}% range`,
      ],
    };
  }
  return NO_TRADE(
    [`Menunggu kompresi+breakout: kompresi M15 ${compressed ? 'terpenuhi' : 'belum'}, breakout ${sig.buy || sig.sell ? 'terjadi' : 'belum'}.`],
    barTime
  );
}
