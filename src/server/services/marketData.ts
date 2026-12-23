import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { exchangeRates, marketCandles } from '../../db/schema.ts';

export interface MarketQuote {
  symbol: string;
  name: string;
  category: 'metals' | 'forex' | 'crypto';
  price: string | null;
  changePct24h: string | null;
  high24h: string | null;
  low24h: string | null;
  status: 'delayed' | 'live' | 'unavailable';
  source: string;
  timestamp: string;
}

const TRACKED_SYMBOLS: Array<{ symbol: string; name: string; category: 'metals' | 'forex' | 'crypto' }> = [
  { symbol: 'XAU/USD', name: 'Gold Spot', category: 'metals' },
  { symbol: 'XAG/USD', name: 'Silver Spot', category: 'metals' },
  { symbol: 'EUR/USD', name: 'Euro / US Dollar', category: 'forex' },
  { symbol: 'GBP/USD', name: 'British Pound / USD', category: 'forex' },
  { symbol: 'USD/JPY', name: 'US Dollar / Japanese Yen', category: 'forex' },
  { symbol: 'AUD/USD', name: 'Australian Dollar / USD', category: 'forex' },
  { symbol: 'USD/CAD', name: 'US Dollar / Canadian Dollar', category: 'forex' },
  { symbol: 'USD/CHF', name: 'US Dollar / Swiss Franc', category: 'forex' },
  { symbol: 'NZD/USD', name: 'New Zealand Dollar / USD', category: 'forex' },
  { symbol: 'BTC/USD', name: 'Bitcoin / USD', category: 'crypto' },
  { symbol: 'ETH/USD', name: 'Ethereum / USD', category: 'crypto' },
];

export async function refreshUsdToIdrRate(): Promise<{
  rate: string | null;
  source: string;
  fetchedAt: string | null;
  available: boolean;
}> {
  // Try configured ExchangeRate-API if key present, else public ECB Frankfurter API
  try {
    const apiKey = process.env.EXCHANGE_RATE_API_KEY?.trim();
    if (apiKey) {
      const res = await fetch(`https://v6.exchangerate-api.com/v6/${encodeURIComponent(apiKey)}/pair/USD/IDR`, {
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const json = (await res.json()) as { conversion_rate?: number };
        if (json.conversion_rate && json.conversion_rate > 0) {
          const rateStr = json.conversion_rate.toFixed(6);
          const [saved] = await db
            .insert(exchangeRates)
            .values({ baseCurrency: 'USD', quoteCurrency: 'IDR', rate: rateStr, source: 'exchangerate-api.com' })
            .returning();
          return { rate: saved.rate, source: saved.source, fetchedAt: saved.fetchedAt.toISOString(), available: true };
        }
      }
    }

    const frankRes = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=IDR', {
      signal: AbortSignal.timeout(8000),
    });
    if (frankRes.ok) {
      const data = (await frankRes.json()) as { rates?: { IDR?: number } };
      if (data.rates?.IDR && data.rates.IDR > 0) {
        const rateStr = data.rates.IDR.toFixed(6);
        const [saved] = await db
          .insert(exchangeRates)
          .values({ baseCurrency: 'USD', quoteCurrency: 'IDR', rate: rateStr, source: 'frankfurter.dev (ECB Reference)' })
          .returning();
        return { rate: saved.rate, source: saved.source, fetchedAt: saved.fetchedAt.toISOString(), available: true };
      }
    }
  } catch {
    // Fall through to cached verified DB entry if any
  }

  const [cached] = await db
    .select()
    .from(exchangeRates)
    .where(eq(exchangeRates.quoteCurrency, 'IDR'))
    .orderBy(desc(exchangeRates.fetchedAt))
    .limit(1);

  if (cached) {
    return {
      rate: cached.rate,
      source: `${cached.source} (cached)`,
      fetchedAt: cached.fetchedAt.toISOString(),
      available: true,
    };
  }

  return { rate: null, source: 'unavailable', fetchedAt: null, available: false };
}

export async function getLatestUsdToIdrRate(): Promise<{
  rate: string | null;
  source: string;
  fetchedAt: string | null;
  available: boolean;
}> {
  const [cached] = await db
    .select()
    .from(exchangeRates)
    .where(eq(exchangeRates.quoteCurrency, 'IDR'))
    .orderBy(desc(exchangeRates.fetchedAt))
    .limit(1);

  if (cached && Date.now() - cached.fetchedAt.getTime() < 30 * 60 * 1000) {
    return {
      rate: cached.rate,
      source: cached.source,
      fetchedAt: cached.fetchedAt.toISOString(),
      available: true,
    };
  }
  return refreshUsdToIdrRate();
}

export async function getMarketOverviewQuotes(): Promise<{
  quotes: MarketQuote[];
  providerConfigured: boolean;
  notice: string;
}> {
  const nowIso = new Date().toISOString();
  const providerKey = process.env.MARKET_DATA_API_KEY?.trim();

  // Fetch public ECB delayed FX rates (Frankfurter) & CoinGecko spot where reachable.
  // A 10-day series is fetched alongside /latest so each forex quote can also
  // carry a 24h change computed from the previous business day's ECB rate.
  let fxRates: Record<string, number> = {};
  let fxPrevRates: Record<string, number> = {};
  let fxTimestamp = nowIso;
  let fxAvailable = false;

  try {
    const endDate = new Date().toISOString().slice(0, 10);
    const startDate = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const [fxRes, fxSeriesRes] = await Promise.all([
      fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,JPY,AUD,CAD,CHF,NZD', {
        signal: AbortSignal.timeout(7000),
      }).catch(() => null),
      fetch(
        `https://api.frankfurter.dev/v1/${startDate}..${endDate}?base=USD&symbols=EUR,GBP,JPY,AUD,CAD,CHF,NZD`,
        { signal: AbortSignal.timeout(7000) }
      ).catch(() => null),
    ]);
    if (fxRes?.ok) {
      const json = (await fxRes.json()) as { rates?: Record<string, number>; date?: string };
      if (json.rates) {
        fxRates = json.rates;
        // Timestamp = when WE fetched the rate. The response only
        // carries a rate date; stamping 16:00:00Z on it fabricated a
        // publication time we do not know.
        fxTimestamp = nowIso;
        fxAvailable = true;
      }
    }
    if (fxSeriesRes?.ok) {
      const series = (await fxSeriesRes.json()) as { rates?: Record<string, Record<string, number>> };
      const dates = Object.keys(series.rates || {}).sort();
      // Previous business day = second-most-recent date in the series.
      if (dates.length >= 2) {
        fxPrevRates = series.rates?.[dates[dates.length - 2]] || {};
      }
    }
  } catch {
    fxAvailable = false;
  }

  // ECB rates are quoted as foreign currency per 1 USD. For XXX/USD pairs the
  // displayed price is 1/rate, so the 24h move inverts; USD/XXX pairs move
  // with the rate itself.
  const forexChangePct = (currency: string, inverted: boolean): string | null => {
    const latest = fxRates[currency];
    const prev = fxPrevRates[currency];
    if (!latest || !prev || latest <= 0 || prev <= 0) return null;
    const pct = inverted ? (prev / latest - 1) * 100 : (latest / prev - 1) * 100;
    return Number.isFinite(pct) ? pct.toFixed(2) : null;
  };

  let cryptoRates: Record<string, { usd?: number; usd_24h_change?: number }> = {};
  let cryptoAvailable = false;
  try {
    const cgRes = await fetch(
      'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true',
      { signal: AbortSignal.timeout(7000) }
    );
    if (cgRes.ok) {
      cryptoRates = (await cgRes.json()) as Record<string, { usd?: number; usd_24h_change?: number }>;
      cryptoAvailable = true;
    }
  } catch {
    cryptoAvailable = false;
  }

  let xauSpot: { price: string; changePct24h: string | null; high24h: string | null; low24h: string | null; source: string; timestamp: string } | null = null;
  try {
    const [goldRes, bqRes] = await Promise.allSettled([
      fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(4500) }),
      fetch('https://biquote.io/api/XAUUSD', { signal: AbortSignal.timeout(4500) }),
    ]);

    let livePrice: number | null = null;
    let sourceLabel = 'Gold Spot Live';
    let ts = nowIso;

    if (goldRes.status === 'fulfilled' && goldRes.value.ok) {
      const gJson = (await goldRes.value.json()) as { price?: number; updatedAt?: string };
      if (gJson.price && gJson.price > 0) {
        livePrice = Number(gJson.price);
        if (gJson.updatedAt) ts = gJson.updatedAt;
        sourceLabel = 'Gold-API Spot Live';
      }
    }

    let changePct: string | null = null;
    let high24: string | null = null;
    let low24: string | null = null;
    if (bqRes.status === 'fulfilled' && bqRes.value.ok) {
      const bJson = (await bqRes.value.json()) as {
        mid?: number; dayDiffPercent?: number; high?: number; low?: number; stale?: boolean;
      };
      // Real XAUUSD OTC quote (biquote MT5 feed) is the primary price so
      // the ticker matches the candle feed; Gold-API spot is fallback.
      if (bJson.mid && Number(bJson.mid) > 0 && bJson.stale !== true) {
        livePrice = Number(bJson.mid);
        sourceLabel = 'XAUUSD Spot Live (biquote MT5)';
        if (bJson.dayDiffPercent !== undefined) changePct = Number(bJson.dayDiffPercent).toFixed(2);
        if (bJson.high) high24 = Number(bJson.high).toFixed(3);
        if (bJson.low) low24 = Number(bJson.low).toFixed(3);
      }
    }

    if (livePrice && livePrice > 0 && changePct === null) {
      // Gold-API publishes no history, so derive the 24h move from the stored
      // H1 candles (XAUUSD feed, same series the XAU chart draws from).
      // Only the percentage comes from candles; the displayed price stays Gold-API.
      try {
        const h1 = await db
          .select({ close: marketCandles.close, openTime: marketCandles.openTime })
          .from(marketCandles)
          .where(
            and(eq(marketCandles.symbol, 'XAU/USD'), eq(marketCandles.timeframe, 'H1'))
          )
          .orderBy(desc(marketCandles.openTime))
          .limit(30);
        const newest = h1[0];
        if (newest) {
          const newestAgeMs = Date.now() - new Date(newest.openTime).getTime();
          const ref =
            h1.find((b) => Date.now() - new Date(b.openTime).getTime() >= 23 * 3600 * 1000) ||
            h1[h1.length - 1];
          const lastClose = Number(newest.close);
          const refClose = Number(ref.close);
          if (newestAgeMs < 3 * 3600 * 1000 && lastClose > 0 && refClose > 0) {
            const pct = ((lastClose - refClose) / refClose) * 100;
            if (Number.isFinite(pct)) changePct = pct.toFixed(2);
          }
        }
      } catch {
        // Keep changePct null; the strip shows a dash rather than a stale number.
      }
    }

    if (livePrice && livePrice > 0) {
      xauSpot = {
        price: livePrice.toFixed(3),
        changePct24h: changePct,
        high24h: high24,
        low24h: low24,
        source: sourceLabel,
        timestamp: ts,
      };
    }
  } catch {
    xauSpot = null;
  }

  const quotes: MarketQuote[] = TRACKED_SYMBOLS.map((item) => {
    if (item.symbol === 'XAU/USD' && xauSpot) {
      return {
        ...item,
        price: xauSpot.price,
        changePct24h: xauSpot.changePct24h,
        high24h: xauSpot.high24h,
        low24h: xauSpot.low24h,
        status: 'live',
        source: xauSpot.source,
        timestamp: xauSpot.timestamp,
      };
    }
    if (item.category === 'forex' && fxAvailable) {
      if (item.symbol === 'EUR/USD' && fxRates.EUR) {
        return {
          ...item,
          price: (1 / fxRates.EUR).toFixed(5),
          changePct24h: forexChangePct('EUR', true),
          high24h: null,
          low24h: null,
          status: 'delayed',
          source: 'ECB Reference (Frankfurter)',
          timestamp: fxTimestamp,
        };
      }
      if (item.symbol === 'GBP/USD' && fxRates.GBP) {
        return {
          ...item,
          price: (1 / fxRates.GBP).toFixed(5),
          changePct24h: forexChangePct('GBP', true),
          high24h: null,
          low24h: null,
          status: 'delayed',
          source: 'ECB Reference (Frankfurter)',
          timestamp: fxTimestamp,
        };
      }
      if (item.symbol === 'AUD/USD' && fxRates.AUD) {
        return {
          ...item,
          price: (1 / fxRates.AUD).toFixed(5),
          changePct24h: forexChangePct('AUD', true),
          high24h: null,
          low24h: null,
          status: 'delayed',
          source: 'ECB Reference (Frankfurter)',
          timestamp: fxTimestamp,
        };
      }
      if (item.symbol === 'NZD/USD' && fxRates.NZD) {
        return {
          ...item,
          price: (1 / fxRates.NZD).toFixed(5),
          changePct24h: forexChangePct('NZD', true),
          high24h: null,
          low24h: null,
          status: 'delayed',
          source: 'ECB Reference (Frankfurter)',
          timestamp: fxTimestamp,
        };
      }
      if (item.symbol === 'USD/JPY' && fxRates.JPY) {
        return {
          ...item,
          price: fxRates.JPY.toFixed(3),
          changePct24h: forexChangePct('JPY', false),
          high24h: null,
          low24h: null,
          status: 'delayed',
          source: 'ECB Reference (Frankfurter)',
          timestamp: fxTimestamp,
        };
      }
      if (item.symbol === 'USD/CAD' && fxRates.CAD) {
        return {
          ...item,
          price: fxRates.CAD.toFixed(5),
          changePct24h: forexChangePct('CAD', false),
          high24h: null,
          low24h: null,
          status: 'delayed',
          source: 'ECB Reference (Frankfurter)',
          timestamp: fxTimestamp,
        };
      }
      if (item.symbol === 'USD/CHF' && fxRates.CHF) {
        return {
          ...item,
          price: fxRates.CHF.toFixed(5),
          changePct24h: forexChangePct('CHF', false),
          high24h: null,
          low24h: null,
          status: 'delayed',
          source: 'ECB Reference (Frankfurter)',
          timestamp: fxTimestamp,
        };
      }
    }

    if (item.category === 'crypto' && cryptoAvailable) {
      const key = item.symbol === 'BTC/USD' ? 'bitcoin' : 'ethereum';
      const entry = cryptoRates[key];
      if (entry?.usd) {
        return {
          ...item,
          price: entry.usd.toFixed(2),
          changePct24h: entry.usd_24h_change !== undefined ? entry.usd_24h_change.toFixed(2) : null,
          high24h: null,
          low24h: null,
          status: 'delayed',
          source: 'CoinGecko Public Spot',
          timestamp: nowIso,
        };
      }
    }

    // Metals (XAU/USD, XAG/USD) or fallback when provider not configured: never invent prices
    return {
      ...item,
      price: null,
      changePct24h: null,
      high24h: null,
      low24h: null,
      status: 'unavailable',
      source: providerKey ? 'Configured provider unreachable' : 'Requires MARKET_DATA_API_KEY',
      timestamp: nowIso,
    };
  });

  return {
    quotes,
    providerConfigured: Boolean(providerKey),
    notice: providerKey
      ? 'Market quotes reflect configured provider or delayed reference feeds.'
      : 'FX reference rates (ECB delayed) and public crypto spot are shown when reachable; XAU/USD & XAG/USD live feeds require MARKET_DATA_API_KEY.',
  };
}

export async function getMarketChartHistory(symbol: string): Promise<{
  symbol: string;
  available: boolean;
  isDelayed: boolean;
  source: string;
  series: Array<{ time: string; value: number }>;
  reason?: string;
}> {
  // Use legitimate historical daily FX from Frankfurter or crypto/gold spot chart
  try {
    if (symbol === 'XAU/USD') {
      const res = await fetch(
        'https://biquote.io/api/XAUUSD/ohlc?interval=1d&limit=45',
        { signal: AbortSignal.timeout(6000) }
      );
      if (res.ok) {
        const json = (await res.json()) as { bars?: Array<{ openTime: string; close: number }> };
        if (json.bars && json.bars.length > 0) {
          const series = json.bars
            .slice()
            .reverse()
            .map((b) => ({
              time: b.openTime.slice(0, 10),
              value: Number(Number(b.close).toFixed(3)),
            }));
          return {
            symbol,
            available: true,
            isDelayed: false,
            source: 'XAUUSD Spot Daily (biquote MT5)',
            series,
          };
        }
      }
    }

    if (symbol === 'BTC/USD' || symbol === 'ETH/USD') {
      const id = symbol === 'BTC/USD' ? 'bitcoin' : 'ethereum';
      const res = await fetch(
        `https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=30&interval=daily`,
        { signal: AbortSignal.timeout(8000) }
      );
      if (res.ok) {
        const json = (await res.json()) as { prices?: Array<[number, number]> };
        if (Array.isArray(json.prices) && json.prices.length > 0) {
          const series = json.prices.map(([ts, price]) => ({
            time: new Date(ts).toISOString().slice(0, 10),
            value: Number(price.toFixed(2)),
          }));
          return {
            symbol,
            available: true,
            isDelayed: true,
            source: 'CoinGecko Daily Spot (Delayed)',
            series,
          };
        }
      }
    }

    const fxMap: Record<string, { base: string; quote: string; invert: boolean }> = {
      'EUR/USD': { base: 'USD', quote: 'EUR', invert: true },
      'GBP/USD': { base: 'USD', quote: 'GBP', invert: true },
      'AUD/USD': { base: 'USD', quote: 'AUD', invert: true },
      'NZD/USD': { base: 'USD', quote: 'NZD', invert: true },
      'USD/JPY': { base: 'USD', quote: 'JPY', invert: false },
      'USD/CAD': { base: 'USD', quote: 'CAD', invert: false },
      'USD/CHF': { base: 'USD', quote: 'CHF', invert: false },
    };

    const fxCfg = fxMap[symbol];
    if (fxCfg) {
      const end = new Date().toISOString().slice(0, 10);
      const start = new Date(Date.now() - 45 * 86400 * 1000).toISOString().slice(0, 10);
      const res = await fetch(
        `https://api.frankfurter.dev/v1/${start}..${end}?base=${fxCfg.base}&symbols=${fxCfg.quote}`,
        { signal: AbortSignal.timeout(8000) }
      );
      if (res.ok) {
        const json = (await res.json()) as { rates?: Record<string, Record<string, number>> };
        if (json.rates) {
          const series = Object.entries(json.rates)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([date, obj]) => {
              const raw = obj[fxCfg.quote];
              const val = fxCfg.invert && raw ? 1 / raw : raw;
              return { time: date, value: Number(val.toFixed(5)) };
            });
          if (series.length > 0) {
            return {
              symbol,
              available: true,
              isDelayed: true,
              source: 'ECB Reference Daily Series (Delayed)',
              series,
            };
          }
        }
      }
    }
  } catch {
    // Fall through to unavailable
  }

  return {
    symbol,
    available: false,
    isDelayed: true,
    source: 'Unavailable',
    series: [],
    reason: `Historical chart feed for ${symbol} requires MARKET_DATA_API_KEY configuration or reachable provider.`,
  };
}

// --- XAU live untuk Mini App: XAUUSD asli (biquote MT5), fallback spot Gold-API ---
export interface XauLive {
  available: boolean;
  price: number;
  bid: number | null;
  ask: number | null;
  changePct24h: number | null;
  high24h: number | null;
  low24h: number | null;
  source: string;
  timestamp: string;
  candleSource: string;
  candleTimeframe: 'M5' | 'M15';
  fetchedAt: string;
  candles: Array<{ t: number; o: number; h: number; l: number; c: number }>;
}

const xauLiveCache = new Map<string, { at: number; data: XauLive }>();

export async function getXauLive(timeframe: 'M5' | 'M15' = 'M5'): Promise<XauLive> {
  const cached = xauLiveCache.get(timeframe);
  if (cached && Date.now() - cached.at < 5000) return cached.data;
  const interval = timeframe === 'M15' ? '15m' : '5m';
  const fetchedAt = new Date().toISOString();
  const [bqRes, ohlcRes, goldRes] = await Promise.allSettled([
    fetch('https://biquote.io/api/XAUUSD', { signal: AbortSignal.timeout(4500) }),
    fetch(`https://biquote.io/api/XAUUSD/ohlc?interval=${interval}&limit=48`, { signal: AbortSignal.timeout(4500) }),
    fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(4500) }),
  ]);

  let price: number | null = null;
  let bid: number | null = null;
  let ask: number | null = null;
  let changePct24h: number | null = null;
  let high24h: number | null = null;
  let low24h: number | null = null;
  let source = 'XAUUSD Spot Live (biquote MT5)';
  let timestamp = fetchedAt;
  if (bqRes.status === 'fulfilled' && bqRes.value.ok) {
    const b = (await bqRes.value.json()) as {
      mid?: number; bid?: number; ask?: number; dayDiffPercent?: number;
      high?: number; low?: number; stale?: boolean; timestamp?: string;
    };
    if (b.mid && Number(b.mid) > 0 && b.stale !== true) {
      price = Number(b.mid);
      if (b.bid) bid = Number(b.bid);
      if (b.ask) ask = Number(b.ask);
      if (b.dayDiffPercent !== undefined) changePct24h = Number(b.dayDiffPercent);
      if (b.high) high24h = Number(b.high);
      if (b.low) low24h = Number(b.low);
      if (b.timestamp) timestamp = b.timestamp;
    }
  }
  if (!price && goldRes.status === 'fulfilled' && goldRes.value.ok) {
    const g = (await goldRes.value.json()) as { price?: number; updatedAt?: string };
    if (g.price && g.price > 0) {
      price = Number(g.price);
      source = 'Gold-API Spot Live (fallback)';
      if (g.updatedAt) timestamp = g.updatedAt;
    }
  }

  const candles: XauLive['candles'] = [];
  if (ohlcRes.status === 'fulfilled' && ohlcRes.value.ok) {
    const json = (await ohlcRes.value.json()) as {
      bars?: Array<{ openTime: string; open: number; high: number; low: number; close: number }>;
    };
    for (const b of (json.bars || []).slice().reverse()) {
      candles.push({
        t: new Date(b.openTime).getTime(),
        o: Number(b.open), h: Number(b.high), l: Number(b.low), c: Number(b.close),
      });
    }
  }

  const data: XauLive = {
    available: Boolean(price && price > 0),
    price: price ?? 0,
    bid,
    ask,
    changePct24h,
    high24h,
    low24h,
    source,
    timestamp,
    candleSource: candles.length > 0
      ? `XAUUSD ${timeframe} (biquote MT5)`
      : 'candle XAUUSD tidak tersedia',
    candleTimeframe: timeframe,
    fetchedAt,
    candles,
  };
  if (data.available) xauLiveCache.set(timeframe, { at: Date.now(), data });
  return data;
}
