import { and, desc, eq, gte, lte, ne } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { marketCandles, marketInstruments } from '../../db/schema.ts';
import { OhlcvBar } from './indicators.ts';

export type SupportedTimeframe = 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

export const TIMEFRAME_MS: Record<SupportedTimeframe, number> = {
  M5: 5 * 60 * 1000,
  M15: 15 * 60 * 1000,
  M30: 30 * 60 * 1000,
  H1: 60 * 60 * 1000,
  H4: 4 * 60 * 60 * 1000,
  D1: 24 * 60 * 60 * 1000,
};

export interface OhlcvValidationReport {
  validBars: OhlcvBar[];
  rejectedCount: number;
  isValid: boolean;
  isStale: boolean;
  lastCandleAt: string | null;
  ageMinutes: number | null;
  reason: string | null;
}

export function validateOhlcvBars(
  bars: OhlcvBar[],
  timeframe?: SupportedTimeframe,
  now: Date = new Date()
): OhlcvValidationReport {
  if (!Array.isArray(bars) || bars.length === 0) {
    return {
      validBars: [],
      rejectedCount: 0,
      isValid: false,
      isStale: true,
      lastCandleAt: null,
      ageMinutes: null,
      reason: 'No OHLCV candle data available',
    };
  }

  const deduped = new Map<number, OhlcvBar>();
  let rejectedCount = 0;
  const tfMs = timeframe ? TIMEFRAME_MS[timeframe] : TIMEFRAME_MS.H4;
  const maxFutureMs = now.getTime() + tfMs * 2;

  for (const bar of bars) {
    if (
      !bar ||
      !Number.isFinite(bar.time) ||
      bar.time <= 0 ||
      bar.time * 1000 > maxFutureMs ||
      !Number.isFinite(bar.open) ||
      !Number.isFinite(bar.high) ||
      !Number.isFinite(bar.low) ||
      !Number.isFinite(bar.close) ||
      bar.open <= 0 ||
      bar.high <= 0 ||
      bar.low <= 0 ||
      bar.close <= 0 ||
      bar.high < bar.low ||
      bar.high < Math.max(bar.open, bar.close) * 0.999999 ||
      bar.low > Math.min(bar.open, bar.close) * 1.000001
    ) {
      rejectedCount++;
      continue;
    }
    const cleanVol = bar.volume !== null && Number.isFinite(bar.volume) && bar.volume >= 0 ? bar.volume : null;
    deduped.set(Math.floor(bar.time), {
      ...bar,
      time: Math.floor(bar.time),
      high: Math.max(bar.high, bar.open, bar.close),
      low: Math.min(bar.low, bar.open, bar.close),
      volume: cleanVol,
    });
  }

  const validBars = Array.from(deduped.values()).sort((a, b) => a.time - b.time);
  if (validBars.length === 0) {
    return {
      validBars: [],
      rejectedCount,
      isValid: false,
      isStale: true,
      lastCandleAt: null,
      ageMinutes: null,
      reason: 'All OHLCV candles failed integrity validation',
    };
  }

  const lastBar = validBars[validBars.length - 1];
  const ageMs = Math.max(0, now.getTime() - lastBar.time * 1000);
  const ageMinutes = Math.round(ageMs / 60000);
  // Allow up to 6x timeframe or 72h (weekends for FX) before flagging stale
  const maxAgeMs = Math.max(tfMs * 6, 72 * 3600 * 1000);
  const isStale = ageMs > maxAgeMs;

  return {
    validBars,
    rejectedCount,
    isValid: validBars.length >= 30,
    isStale,
    lastCandleAt: new Date(lastBar.time * 1000).toISOString(),
    ageMinutes,
    reason:
      validBars.length < 30
        ? `Insufficient valid candles (${validBars.length}/30 required)`
        : isStale
        ? `Market feed is stale (last candle ${ageMinutes}m ago)`
        : null,
  };
}

export function isMarketSessionOpen(sessionRule: string, now = new Date()): boolean {
  if (sessionRule === '24_7') return true;
  const day = now.getUTCDay(); // 0=Sun .. 6=Sat
  const hour = now.getUTCHours();

  if (sessionRule === 'us_indices') {
    if (day === 6) return false;
    if (day === 0 && hour < 23) return false;
    if (day === 5 && hour >= 22) return false;
    return true;
  }

  // Standard 24/5 FX & Metals market (Sunday 22:00 UTC to Friday 22:00 UTC)
  if (day === 6) return false;
  if (day === 0 && hour < 22) return false;
  if (day === 5 && hour >= 22) return false;
  return true;
}

// Total milliseconds inside [fromMs, toMs) when the given session rule is
// CLOSED. Used to freeze signal deadlines over weekends: a signal's
// max-duration clock pauses while its market is closed, so a Friday-night
// XAU signal is still evaluable when the market reopens on Monday instead
// of expiring unseen. 24_7 and unknown rules never close (0).
export function closedSessionMillis(sessionRule: string, fromMs: number, toMs: number): number {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return 0;
  if (sessionRule === '24_7') return 0;
  // Closed windows are anchored weekly in UTC. 24_5: Friday 22:00 UTC to
  // Sunday 22:00 UTC (48h, matching isMarketSessionOpen: Friday from 22:00,
  // all Saturday, Sunday before 22:00). us_indices: Friday 22:00 UTC to
  // Sunday 23:00 UTC (49h).
  let windowStart: number;
  let windowLenMs: number;
  if (sessionRule === '24_5') {
    const d = new Date(fromMs);
    const daysSinceFri = (d.getUTCDay() + 2) % 7;
    windowStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysSinceFri, 22, 0, 0, 0);
    windowLenMs = 48 * 3600 * 1000;
  } else if (sessionRule === 'us_indices') {
    const d = new Date(fromMs);
    const daysSinceFri = (d.getUTCDay() + 2) % 7;
    windowStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysSinceFri, 22, 0, 0, 0);
    windowLenMs = 49 * 3600 * 1000;
  } else {
    return 0;
  }
  const weekMs = 7 * 24 * 3600 * 1000;
  let total = 0;
  for (let start = windowStart; start < toMs; start += weekMs) {
    const end = start + windowLenMs;
    total += Math.max(0, Math.min(toMs, end) - Math.max(fromMs, start));
  }
  return total;
}

function mapTwelveDataInterval(tf: SupportedTimeframe): string {
  switch (tf) {
    case 'M5':
      return '5min';
    case 'M15':
      return '15min';
    case 'M30':
      return '30min';
    case 'H1':
      return '1h';
    case 'H4':
      return '4h';
    case 'D1':
      return '1day';
  }
}

function mapBinanceInterval(tf: SupportedTimeframe): string {
  switch (tf) {
    case 'M5':
      return '5m';
    case 'M15':
      return '15m';
    case 'M30':
      return '30m';
    case 'H1':
      return '1h';
    case 'H4':
      return '4h';
    case 'D1':
      return '1d';
  }
}

const BINANCE_SYMBOL_MAP: Record<string, { pair: string; sourceLabel: string }> = {
  'BTC/USD': { pair: 'BTCUSDT', sourceLabel: 'Binance Spot Real-Time' },
  'ETH/USD': { pair: 'ETHUSDT', sourceLabel: 'Binance Spot Real-Time' },
};

// XAU/USD candles come from a real XAUUSD OTC feed (biquote, MT5-sourced
// bid/ask mid bars, no API key), NOT Binance PAXG: PAXG is a tokenized-gold
// proxy that traded ~$16 under spot on 23 Dec 2026, so breakout entries and
// settlements on it did not match the XAUUSD members trade. TwelveData
// XAU/USD stays as fallback only (free quota 800 credits/day was exhausted
// 879/800 on 23 Dec 2026 by the multi-instrument sync).
export const XAU_CANDLE_SOURCE_LABEL = 'XAUUSD Spot Live (biquote MT5)';
const REALTIME_FEED_SYMBOLS = new Set(['XAU/USD', 'BTC/USD', 'ETH/USD']);
function hasRealtimeFeed(symbol: string): boolean {
  return REALTIME_FEED_SYMBOLS.has(symbol);
}
function realtimeSourceLabel(symbol: string): string | null {
  if (symbol === 'XAU/USD') return XAU_CANDLE_SOURCE_LABEL;
  return BINANCE_SYMBOL_MAP[symbol]?.sourceLabel ?? null;
}

function mapBiquoteInterval(tf: SupportedTimeframe): string {
  switch (tf) {
    case 'M5': return '5m';
    case 'M15': return '15m';
    case 'M30': return '15m'; // aggregated from 15m bars below
    case 'H1': return '1h';
    case 'H4': return '4h';
    case 'D1': return '1d';
  }
}

async function fetchXauCandlesBiquote(
  timeframe: SupportedTimeframe,
  limit: number
): Promise<{ bars: OhlcvBar[]; error: string | null }> {
  try {
    const interval = mapBiquoteInterval(timeframe);
    const want = timeframe === 'M30' ? Math.min(384, limit * 2) : Math.min(500, Math.max(40, limit));
    const res = await fetch(
      `https://biquote.io/api/XAUUSD/ohlc?interval=${interval}&limit=${want}`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return { bars: [], error: `biquote HTTP ${res.status}` };
    const json = (await res.json()) as {
      bars?: Array<{ openTime: string; open: number; high: number; low: number; close: number; tickVolume?: number; isOpen?: boolean }>;
    };
    if (!json.bars || json.bars.length === 0) return { bars: [], error: 'biquote returned no bars' };
    // biquote returns newest first, open bar first with isOpen=true.
    let bars: OhlcvBar[] = json.bars
      .map((b) => ({
        time: Math.floor(new Date(b.openTime).getTime() / 1000),
        open: Number(b.open),
        high: Number(b.high),
        low: Number(b.low),
        close: Number(b.close),
        volume: b.tickVolume !== undefined ? Number(b.tickVolume) : null,
        isClosed: b.isOpen !== true,
      }))
      .filter((b) => Number.isFinite(b.close) && b.time > 0)
      .sort((a, b) => a.time - b.time);
    if (timeframe === 'M30') {
      const agg = new Map<number, OhlcvBar>();
      for (const b of bars) {
        const t = Math.floor(b.time / 1800) * 1800;
        const cur = agg.get(t);
        if (!cur) {
          agg.set(t, { ...b, time: t });
        } else {
          cur.high = Math.max(cur.high, b.high);
          cur.low = Math.min(cur.low, b.low);
          cur.close = b.close;
          cur.volume = (cur.volume ?? 0) + (b.volume ?? 0);
          cur.isClosed = cur.isClosed && b.isClosed;
        }
      }
      bars = Array.from(agg.values()).sort((a, b) => a.time - b.time);
    }
    const validated = validateOhlcvBars(bars, timeframe);
    if (validated.validBars.length === 0) return { bars: [], error: 'biquote bars failed validation' };
    return { bars: validated.validBars, error: null };
  } catch (err) {
    return { bars: [], error: err instanceof Error ? `biquote fetch failed: ${err.message}` : 'biquote fetch failed' };
  }
}

export async function fetchCandlesFromProvider(
  symbol: string,
  timeframe: SupportedTimeframe,
  limit = 220
): Promise<{ bars: OhlcvBar[]; source: string; available: boolean; reason?: string }> {
  const provider = (process.env.MARKET_DATA_PROVIDER || 'twelvedata').toLowerCase();
  const apiKey = process.env.MARKET_DATA_API_KEY?.trim();

  // XAU/USD: real XAUUSD OTC candles from biquote first. TwelveData is
  // fallback only, so its free-plan quota is not burned on every sync.
  let biquoteError: string | null = null;
  if (symbol === 'XAU/USD') {
    const bq = await fetchXauCandlesBiquote(timeframe, limit);
    if (bq.bars.length > 0) {
      return { bars: bq.bars, source: XAU_CANDLE_SOURCE_LABEL, available: true };
    }
    biquoteError = bq.error;
  }

  // Binance-mapped symbols (BTC, ETH) use the free Binance spot feed
  // directly: calling TwelveData first for them only burns the free-plan
  // quota (8 credits/min) for data Binance serves for free.
  const skipTwelveData = Boolean(BINANCE_SYMBOL_MAP[symbol]);
  if (apiKey && provider === 'twelvedata' && !skipTwelveData) {
    try {
      const interval = mapTwelveDataInterval(timeframe);
      const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${interval}&outputsize=${limit}&apikey=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (res.status === 429) {
        return { bars: [], source: 'twelvedata', available: false, reason: 'twelvedata_rate_limited' };
      }
      if (res.ok) {
        const json = (await res.json()) as {
          status?: string;
          message?: string;
          values?: Array<{ datetime: string; open: string; high: string; low: string; close: string; volume?: string }>;
        };
        if (json.values && json.values.length > 0) {
          const tdNowMs = Date.now();
          const tdTfMs = TIMEFRAME_MS[timeframe];
          const bars: OhlcvBar[] = json.values
            .slice()
            .reverse()
            .map((v) => ({
              time: Math.floor(new Date(v.datetime.includes('T') ? v.datetime : `${v.datetime}Z`).getTime() / 1000),
              open: Number(v.open),
              high: Number(v.high),
              low: Number(v.low),
              close: Number(v.close),
              volume: v.volume !== undefined ? Number(v.volume) : null,
              // TwelveData returns the currently-forming bar too: it is
              // closed only once its full interval has elapsed.
              isClosed: (Math.floor(new Date(v.datetime.includes('T') ? v.datetime : `${v.datetime}Z`).getTime() / 1000) * 1000 + tdTfMs) <= tdNowMs,
            }))
            .filter((b) => Number.isFinite(b.close) && b.time > 0);
          const validated = validateOhlcvBars(bars, timeframe);
          if (validated.validBars.length > 0) {
            return { bars: validated.validBars, source: 'twelvedata', available: true };
          }
        }
        return {
          bars: [],
          source: 'twelvedata',
          available: false,
          reason: json.message || `No bars returned for ${symbol} (${timeframe})`,
        };
      }
    } catch (err) {
      return {
        bars: [],
        source: 'twelvedata',
        available: false,
        reason: err instanceof Error ? err.message : 'Market data provider request failed',
      };
    }
  }

  // Real-time OHLCV + Volume via Binance public spot klines (BTC/USD, ETH/USD)
  const binanceCfg = BINANCE_SYMBOL_MAP[symbol];
  let binanceError: string | null = null;
  if (binanceCfg) {
    try {
      const interval = mapBinanceInterval(timeframe);
      const safeLimit = Math.min(500, Math.max(40, limit));
      const res = await fetch(
        `https://api.binance.com/api/v3/klines?symbol=${binanceCfg.pair}&interval=${interval}&limit=${safeLimit}`,
        { signal: AbortSignal.timeout(7000) }
      );
      if (!res.ok) binanceError = `Binance HTTP ${res.status}`;
      if (res.ok) {
        const rows = (await res.json()) as Array<[number, string, string, string, string, string, number]>;
        if (Array.isArray(rows) && rows.length > 0) {
          const nowMs = Date.now();
          const rawBars: OhlcvBar[] = rows.map((r) => ({
            time: Math.floor(r[0] / 1000),
            open: Number(r[1]),
            high: Number(r[2]),
            low: Number(r[3]),
            close: Number(r[4]),
            volume: Number(r[5]),
            isClosed: r[6] <= nowMs,
          }));
          const validated = validateOhlcvBars(rawBars, timeframe);
          if (validated.validBars.length > 0) {
            return { bars: validated.validBars, source: binanceCfg.sourceLabel, available: true };
          }
        }
      }
    } catch (err) {
      binanceError = err instanceof Error ? `Binance fetch failed: ${err.message}` : 'Binance fetch failed';
      // fall through to backup provider if available
    }
  }

  // Public CoinGecko OHLC fallback for BTC/USD & ETH/USD on H4/D1
  if ((symbol === 'BTC/USD' || symbol === 'ETH/USD') && (timeframe === 'H4' || timeframe === 'D1')) {
    try {
      const id = symbol === 'BTC/USD' ? 'bitcoin' : 'ethereum';
      const days = timeframe === 'D1' ? '90' : '30';
      const res = await fetch(`https://api.coingecko.com/api/v3/coins/${id}/ohlc?vs_currency=usd&days=${days}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const rows = (await res.json()) as Array<[number, number, number, number, number]>;
        if (Array.isArray(rows) && rows.length > 0) {
          const cgNowMs = Date.now();
          const cgTfMs = TIMEFRAME_MS[timeframe];
          const rawBars: OhlcvBar[] = rows.map(([ts, o, h, l, c]) => ({
            time: Math.floor(ts / 1000),
            open: o,
            high: h,
            low: l,
            close: c,
            volume: null,
            // CoinGecko also returns the forming bar: closed only once
            // its full interval has elapsed, like every other provider.
            isClosed: Math.floor(ts / 1000) * 1000 + cgTfMs <= cgNowMs,
          }));
          const validated = validateOhlcvBars(rawBars, timeframe);
          if (validated.validBars.length > 0) {
            return { bars: validated.validBars, source: 'coingecko_ohlc', available: true };
          }
        }
      }
    } catch {
      // fall through
    }
  }

  return {
    bars: [],
    source: 'unconfigured',
    available: false,
    reason:
      biquoteError ??
      binanceError ??
      `Verified OHLCV feed for ${symbol} ${timeframe} requires MARKET_DATA_API_KEY configuration.`,
  };
}

export async function persistMarketCandles(
  symbol: string,
  timeframe: SupportedTimeframe,
  bars: OhlcvBar[],
  source: string
): Promise<number> {
  const validated = validateOhlcvBars(bars, timeframe);
  if (validated.validBars.length === 0) return 0;

  let saved = 0;
  await db.transaction(async (tx) => {
    for (const b of validated.validBars) {
      const openTime = new Date(b.time * 1000);
      await tx
        .insert(marketCandles)
        .values({
          symbol,
          timeframe,
          openTime,
          open: b.open.toFixed(6),
          high: b.high.toFixed(6),
          low: b.low.toFixed(6),
          close: b.close.toFixed(6),
          volume: b.volume !== null ? b.volume.toFixed(4) : null,
          isClosed: b.isClosed ?? true,
          source,
        })
        .onConflictDoUpdate({
          target: [marketCandles.symbol, marketCandles.timeframe, marketCandles.openTime],
          set: {
            open: b.open.toFixed(6),
            high: b.high.toFixed(6),
            low: b.low.toFixed(6),
            close: b.close.toFixed(6),
            volume: b.volume !== null ? b.volume.toFixed(4) : null,
            isClosed: b.isClosed ?? true,
            source,
          },
        });
      saved++;
    }

    // Single-grid guarantee for realtime-feed symbols: rows written by
    // another provider (e.g. legacy PAXG or TwelveData rows for XAU) sit
    // on a different price level/grid and corrupt indicators. When this
    // symbol has a dedicated realtime feed, drop other sources' rows for
    // this symbol/timeframe after each persist.
    if (realtimeSourceLabel(symbol) === source) {
      await tx
        .delete(marketCandles)
        .where(
          and(
            eq(marketCandles.symbol, symbol),
            eq(marketCandles.timeframe, timeframe),
            ne(marketCandles.source, source)
          )
        );
    }

    const last = validated.validBars[validated.validBars.length - 1];
    await tx
      .update(marketInstruments)
      .set({
        lastPrice: last.close.toFixed(6),
        lastFetchedAt: new Date(),
        source,
        providerSupported: true,
        isEnabled: true,
      })
      .where(eq(marketInstruments.symbol, symbol));
  });

  return saved;
}

export async function getStoredCandles(
  symbol: string,
  timeframe: SupportedTimeframe,
  limit = 220,
  startDate?: Date,
  endDate?: Date
): Promise<{
  bars: OhlcvBar[];
  source: string;
  fetchedAt: string | null;
  validation: OhlcvValidationReport;
}> {
  const conditions = [eq(marketCandles.symbol, symbol), eq(marketCandles.timeframe, timeframe)];
  if (startDate) conditions.push(gte(marketCandles.openTime, startDate));
  if (endDate) conditions.push(lte(marketCandles.openTime, endDate));

  const rows = await db
    .select()
    .from(marketCandles)
    .where(and(...conditions))
    .orderBy(desc(marketCandles.openTime))
    .limit(limit);

  const ordered = rows.reverse();
  const rawBars: OhlcvBar[] = ordered.map((r) => ({
    time: Math.floor(new Date(r.openTime).getTime() / 1000),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: r.volume !== null ? Number(r.volume) : null,
    isClosed: r.isClosed,
  }));

  const validation = validateOhlcvBars(rawBars, timeframe);
  const latest = ordered[ordered.length - 1];
  return {
    bars: validation.validBars,
    source: latest?.source || 'market_candles_db',
    fetchedAt: latest ? latest.createdAt.toISOString() : null,
    validation,
  };
}

// Minimum age of the newest stored candle before a (symbol, timeframe)
// pair is re-fetched. Binance-mapped symbols use the free feed and refresh
// every timeframe period; TwelveData-backed symbols refresh at 3x the
// period so the free-plan quota (800 credits/day) is not burned syncing
// pairs the scanner never evaluates (no signals; the ticker uses quotes).
export function candleSyncMinAgeMs(symbol: string, timeframe: SupportedTimeframe): number {
  const base = TIMEFRAME_MS[timeframe];
  return hasRealtimeFeed(symbol) ? base : 3 * base;
}

export async function syncSupportedInstrumentsCandles(): Promise<{
  instrumentsSynced: number;
  candlesStored: number;
  errors: string[];
}> {
  const instruments = await db
    .select()
    .from(marketInstruments)
    .where(and(eq(marketInstruments.isEnabled, true), eq(marketInstruments.providerSupported, true)));

  let instrumentsSynced = 0;
  let candlesStored = 0;
  const errors: string[] = [];
  const hasApiKey = Boolean(process.env.MARKET_DATA_API_KEY?.trim());

  // Freshness map: skip (symbol, timeframe) pairs whose newest stored
  // candle is younger than the sync minimum age (one timeframe period for
  // free Binance feeds, 3x for TwelveData-backed symbols), so repeat sync
  // runs (every 5 min) do not re-fetch the full 6-timeframe matrix from
  // TwelveData on the free plan.
  const fresh = new Map<string, number>();
  try {
    const rows = await db.select().from(marketCandles);
    for (const r of rows) {
      const key = `${r.symbol}|${r.timeframe}`;
      const ts = new Date(r.openTime).getTime();
      if (ts > (fresh.get(key) ?? 0)) fresh.set(key, ts);
    }
  } catch {
    // Freshness check is an optimisation; fall through to full sync.
  }

  // Binance-mapped symbols (free feed) sync FIRST: a TwelveData quota
  // exhaustion on a later symbol must never starve them. Previously one
  // 429 on XAG/USD aborted the whole pass, so XAU/BTC/ETH candles went
  // stale for hours and no signals could generate (stale-feed guard).
  const ordered = [...instruments].sort((a, b) => {
    const aBin = hasRealtimeFeed(a.symbol) ? 0 : 1;
    const bBin = hasRealtimeFeed(b.symbol) ? 0 : 1;
    return aBin - bBin;
  });
  let twelveDataPaused = false;
  for (const inst of ordered) {
    const isBuiltInRealtime = hasRealtimeFeed(inst.symbol);
    if (!hasApiKey && !isBuiltInRealtime) {
      continue;
    }
    const tfs: SupportedTimeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];
    let instHadSuccess = false;
    for (const tf of tfs) {
      const newest = fresh.get(`${inst.symbol}|${tf}`);
      if (newest && Date.now() - newest < candleSyncMinAgeMs(inst.symbol, tf)) continue;
      if (twelveDataPaused && !isBuiltInRealtime) {
        // Quota already exhausted this pass: don't burn more calls.
        // Binance symbols above still sync because they never touch
        // TwelveData.
        continue;
      }
      const res = await fetchCandlesFromProvider(inst.symbol, tf, 220);
      if (res.reason === 'twelvedata_rate_limited') {
        if (!twelveDataPaused) {
          errors.push(`${inst.symbol} ${tf}: TwelveData rate limit reached; TwelveData symbols paused until next run (Binance symbols unaffected)`);
        }
        twelveDataPaused = true;
        continue;
      }
      if (res.available && res.bars.length > 0) {
        const n = await persistMarketCandles(inst.symbol, tf, res.bars, res.source);
        candlesStored += n;
        instHadSuccess = true;
      } else if (res.reason) {
        errors.push(`${inst.symbol} ${tf}: ${res.reason}`);
      }
    }
    if (instHadSuccess) instrumentsSynced++;
  }

  // Silent starvation guard: 0 bars stored with no errors while the
  // feed is stale must surface as an error, not a clean "success".
  if (candlesStored === 0 && errors.length === 0) {
    let newestOverall = 0;
    for (const ts of fresh.values()) newestOverall = Math.max(newestOverall, ts);
    if (newestOverall > 0 && Date.now() - newestOverall > 15 * 60 * 1000) {
      errors.push(
        `No new bars stored and newest stored candle is ${Math.round((Date.now() - newestOverall) / 60000)} minutes old; feed may be stalled`
      );
    }
  }

  return { instrumentsSynced, candlesStored, errors };
}

export async function getMarketFeedHealth() {
  const instruments = await db.select().from(marketInstruments);
  const supported = instruments.filter((i) => i.isEnabled && i.providerSupported);
  const withPrices = supported.filter((i) => i.lastFetchedAt !== null);
  const latestFetch = withPrices
    .map((i) => i.lastFetchedAt?.getTime() || 0)
    .sort((a, b) => b - a)[0];

  const staleThresholdMs = 60 * 60 * 1000;
  const isFresh = Boolean(latestFetch && Date.now() - latestFetch < staleThresholdMs);

  return {
    connectionStatus: withPrices.length === 0 ? 'unavailable' : isFresh ? 'connected' : 'degraded',
    supportedCount: supported.length,
    syncedCount: withPrices.length,
    lastUpdatedAt: latestFetch ? new Date(latestFetch).toISOString() : null,
    providerConfigured: Boolean(process.env.MARKET_DATA_API_KEY?.trim()),
    activeSymbols: supported.map((i) => i.symbol),
  };
}
