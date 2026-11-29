import { and, asc, desc, eq, gte, lte } from 'drizzle-orm';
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

export async function fetchCandlesFromProvider(
  symbol: string,
  timeframe: SupportedTimeframe,
  limit = 120
): Promise<{ bars: OhlcvBar[]; source: string; available: boolean; reason?: string }> {
  const provider = (process.env.MARKET_DATA_PROVIDER || 'twelvedata').toLowerCase();
  const apiKey = process.env.MARKET_DATA_API_KEY?.trim();

  if (apiKey && provider === 'twelvedata') {
    try {
      const interval = mapTwelveDataInterval(timeframe);
      const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${interval}&outputsize=${limit}&apikey=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (res.ok) {
        const json = (await res.json()) as {
          status?: string;
          message?: string;
          values?: Array<{ datetime: string; open: string; high: string; low: string; close: string; volume?: string }>;
        };
        if (json.values && json.values.length > 0) {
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
              isClosed: true,
            }))
            .filter((b) => Number.isFinite(b.close) && b.time > 0);
          if (bars.length > 0) {
            bars[bars.length - 1].isClosed = true;
            return { bars, source: 'twelvedata', available: true };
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

  // Real-time Gold Spot / PAXGUSD 24/7 OHLCV feed for XAU/USD across all timeframes
  if (symbol === 'XAU/USD') {
    try {
      const interval = mapBinanceInterval(timeframe);
      const safeLimit = Math.min(200, Math.max(20, limit));
      const res = await fetch(
        `https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=${interval}&limit=${safeLimit}`,
        { signal: AbortSignal.timeout(6000) }
      );
      if (res.ok) {
        const rows = (await res.json()) as Array<[number, string, string, string, string, string, number]>;
        if (Array.isArray(rows) && rows.length > 0) {
          const nowMs = Date.now();
          const bars: OhlcvBar[] = rows.map((r) => ({
            time: Math.floor(r[0] / 1000),
            open: Number(r[1]),
            high: Number(r[2]),
            low: Number(r[3]),
            close: Number(r[4]),
            volume: Number(r[5]),
            isClosed: r[6] <= nowMs,
          }));
          return { bars, source: 'Gold Spot Real-Time (PAXG Reference)', available: true };
        }
      }
    } catch {
      // fall through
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
          const bars: OhlcvBar[] = rows.map(([ts, o, h, l, c]) => ({
            time: Math.floor(ts / 1000),
            open: o,
            high: h,
            low: l,
            close: c,
            volume: null,
            isClosed: true,
          }));
          return { bars, source: 'coingecko_ohlc', available: true };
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
    reason: `Verified OHLCV feed for ${symbol} ${timeframe} requires MARKET_DATA_API_KEY configuration.`,
  };
}

export async function persistMarketCandles(
  symbol: string,
  timeframe: SupportedTimeframe,
  bars: OhlcvBar[],
  source: string
): Promise<number> {
  let saved = 0;
  for (const b of bars) {
    const openTime = new Date(b.time * 1000);
    await db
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

  if (bars.length > 0) {
    const last = bars[bars.length - 1];
    await db
      .update(marketInstruments)
      .set({
        lastPrice: last.close.toFixed(6),
        lastFetchedAt: new Date(),
        source,
        providerSupported: true,
      })
      .where(eq(marketInstruments.symbol, symbol));
  }

  return saved;
}

export async function getStoredCandles(
  symbol: string,
  timeframe: SupportedTimeframe,
  limit = 200,
  startDate?: Date,
  endDate?: Date
): Promise<{ bars: OhlcvBar[]; source: string; fetchedAt: string | null }> {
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
  const bars: OhlcvBar[] = ordered.map((r) => ({
    time: Math.floor(new Date(r.openTime).getTime() / 1000),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: r.volume !== null ? Number(r.volume) : null,
    isClosed: r.isClosed,
  }));

  const latest = ordered[ordered.length - 1];
  return {
    bars,
    source: latest?.source || 'market_candles_db',
    fetchedAt: latest ? latest.createdAt.toISOString() : null,
  };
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

  for (const inst of instruments) {
    const tfs: SupportedTimeframe[] = process.env.MARKET_DATA_API_KEY?.trim() ? ['H1', 'H4', 'D1'] : ['H4', 'D1'];
    let instHadSuccess = false;
    for (const tf of tfs) {
      const res = await fetchCandlesFromProvider(inst.symbol, tf, 120);
      if (res.available && res.bars.length > 0) {
        const n = await persistMarketCandles(inst.symbol, tf, res.bars, res.source);
        candlesStored += n;
        instHadSuccess = true;
      } else if (res.reason && inst.category === 'crypto') {
        errors.push(`${inst.symbol} ${tf}: ${res.reason}`);
      }
    }
    if (instHadSuccess) instrumentsSynced++;
  }

  return { instrumentsSynced, candlesStored, errors };
}
