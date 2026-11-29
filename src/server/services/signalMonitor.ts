import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { marketCandles, marketInstruments, signalHistory, tradingSignals } from '../../db/schema.ts';

export interface RealTimeQuoteInfo {
  symbol: string;
  price: number;
  source: string;
  fetchedAt: string;
  status: 'live' | 'delayed' | 'db_snapshot';
}

export interface InstrumentSpecInfo {
  symbol: string;
  decimals: number;
  pipSize: number;
  contractSize: number;
}

const QUOTE_CACHE_TTL_MS = 6_000;
const quoteMemoryCache = new Map<string, { cachedAt: number; quote: RealTimeQuoteInfo }>();

export function getDefaultInstrumentSpec(symbol: string): InstrumentSpecInfo {
  const s = symbol.toUpperCase();
  if (s.includes('XAU')) {
    return { symbol: s, decimals: 2, pipSize: 0.01, contractSize: 100 };
  }
  if (s.includes('XAG')) {
    return { symbol: s, decimals: 3, pipSize: 0.001, contractSize: 5000 };
  }
  if (s.includes('BTC')) {
    return { symbol: s, decimals: 2, pipSize: 1, contractSize: 1 };
  }
  if (s.includes('ETH')) {
    return { symbol: s, decimals: 2, pipSize: 0.1, contractSize: 10 };
  }
  if (s.includes('JPY')) {
    return { symbol: s, decimals: 3, pipSize: 0.01, contractSize: 100_000 };
  }
  return { symbol: s, decimals: 5, pipSize: 0.0001, contractSize: 100_000 };
}

export async function getRealTimeQuotesForSymbols(
  symbols: string[],
  options?: { forceRefresh?: boolean }
): Promise<Map<string, RealTimeQuoteInfo>> {
  const uniqueSymbols = Array.from(
    new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
  );
  const result = new Map<string, RealTimeQuoteInfo>();
  if (uniqueSymbols.length === 0) return result;

  const isTestMemory =
    process.env.TEST_USE_MEMORY_DB === 'true' && process.env.ENABLE_LIVE_FEEDS_IN_TEST !== 'true';

  const dbInstruments = await db
    .select()
    .from(marketInstruments)
    .where(inArray(marketInstruments.symbol, uniqueSymbols));
  const instMap = new Map(dbInstruments.map((i) => [i.symbol.toUpperCase(), i]));

  if (isTestMemory) {
    for (const sym of uniqueSymbols) {
      const row = instMap.get(sym);
      const last = row?.lastPrice ? Number(row.lastPrice) : NaN;
      if (row && Number.isFinite(last) && last > 0) {
        const fetchedIso = row.lastFetchedAt ? row.lastFetchedAt.toISOString() : new Date(0).toISOString();
        const isFresh = row.lastFetchedAt
          ? Date.now() - row.lastFetchedAt.getTime() < 5 * 60 * 1000
          : false;
        result.set(sym, {
          symbol: sym,
          price: last,
          source: row.source || 'market_instruments_db',
          fetchedAt: fetchedIso,
          status: isFresh ? 'live' : 'db_snapshot',
        });
      }
    }
    return result;
  }

  const nowMs = Date.now();
  const missing: string[] = [];
  for (const sym of uniqueSymbols) {
    const cached = quoteMemoryCache.get(sym);
    if (!options?.forceRefresh && cached && nowMs - cached.cachedAt < QUOTE_CACHE_TTL_MS) {
      result.set(sym, cached.quote);
    } else {
      missing.push(sym);
    }
  }

  if (missing.length > 0) {
    const apiKey = process.env.MARKET_DATA_API_KEY?.trim();
    const provider = (process.env.MARKET_DATA_PROVIDER || 'twelvedata').toLowerCase();
    const freshFetched = new Map<string, RealTimeQuoteInfo>();

    const fetchTasks: Array<Promise<void>> = [];

    if (apiKey && provider === 'twelvedata') {
      for (const sym of missing) {
        const provSym = instMap.get(sym)?.providerSymbol || sym;
        fetchTasks.push(
          fetch(
            `https://api.twelvedata.com/price?symbol=${encodeURIComponent(provSym)}&apikey=${encodeURIComponent(apiKey)}`,
            { signal: AbortSignal.timeout(4000) }
          )
            .then(async (r) => {
              if (!r.ok) return;
              const j = (await r.json()) as { price?: string };
              const p = j.price ? Number(j.price) : NaN;
              if (Number.isFinite(p) && p > 0) {
                freshFetched.set(sym, {
                  symbol: sym,
                  price: p,
                  source: 'TwelveData Live',
                  fetchedAt: new Date().toISOString(),
                  status: 'live',
                });
              }
            })
            .catch(() => {})
        );
      }
    }

    if (missing.includes('XAU/USD')) {
      fetchTasks.push(
        Promise.allSettled([
          fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(3500) }),
          fetch('https://api.binance.com/api/v3/ticker/price?symbol=PAXGUSDT', {
            signal: AbortSignal.timeout(3500),
          }),
        ]).then(async ([goldRes, paxgRes]) => {
          if (freshFetched.has('XAU/USD')) return;
          if (goldRes.status === 'fulfilled' && goldRes.value.ok) {
            const g = (await goldRes.value.json()) as { price?: number; updatedAt?: string };
            if (g.price && g.price > 0) {
              freshFetched.set('XAU/USD', {
                symbol: 'XAU/USD',
                price: Number(g.price),
                source: 'Gold-API Spot Live',
                fetchedAt: g.updatedAt || new Date().toISOString(),
                status: 'live',
              });
              return;
            }
          }
          if (paxgRes.status === 'fulfilled' && paxgRes.value.ok) {
            const p = (await paxgRes.value.json()) as { price?: string };
            const num = p.price ? Number(p.price) : NaN;
            if (Number.isFinite(num) && num > 0) {
              freshFetched.set('XAU/USD', {
                symbol: 'XAU/USD',
                price: num,
                source: 'PAXG/USDT Spot Live',
                fetchedAt: new Date().toISOString(),
                status: 'live',
              });
            }
          }
        }).catch(() => {})
      );
    }

    for (const [sym, pair] of [
      ['BTC/USD', 'BTCUSDT'],
      ['ETH/USD', 'ETHUSDT'],
    ] as const) {
      if (missing.includes(sym)) {
        fetchTasks.push(
          fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${pair}`, {
            signal: AbortSignal.timeout(3500),
          })
            .then(async (r) => {
              if (freshFetched.has(sym) || !r.ok) return;
              const j = (await r.json()) as { price?: string };
              const num = j.price ? Number(j.price) : NaN;
              if (Number.isFinite(num) && num > 0) {
                freshFetched.set(sym, {
                  symbol: sym,
                  price: num,
                  source: 'Binance Spot Live',
                  fetchedAt: new Date().toISOString(),
                  status: 'live',
                });
              }
            })
            .catch(() => {})
        );
      }
    }

    const fxNeeded = missing.filter((s) =>
      ['EUR/USD', 'GBP/USD', 'AUD/USD', 'NZD/USD', 'USD/JPY', 'USD/CAD', 'USD/CHF'].includes(s)
    );
    if (fxNeeded.length > 0) {
      fetchTasks.push(
        fetch(
          'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP,JPY,AUD,CAD,CHF,NZD',
          { signal: AbortSignal.timeout(4000) }
        )
          .then(async (r) => {
            if (!r.ok) return;
            const j = (await r.json()) as { rates?: Record<string, number>; date?: string };
            const rates = j.rates;
            if (!rates) return;
            const ts = j.date ? `${j.date}T16:00:00Z` : new Date().toISOString();
            const mapPrice = (sym: string): number | null => {
              if (sym === 'EUR/USD' && rates.EUR) return 1 / rates.EUR;
              if (sym === 'GBP/USD' && rates.GBP) return 1 / rates.GBP;
              if (sym === 'AUD/USD' && rates.AUD) return 1 / rates.AUD;
              if (sym === 'NZD/USD' && rates.NZD) return 1 / rates.NZD;
              if (sym === 'USD/JPY' && rates.JPY) return rates.JPY;
              if (sym === 'USD/CAD' && rates.CAD) return rates.CAD;
              if (sym === 'USD/CHF' && rates.CHF) return rates.CHF;
              return null;
            };
            for (const sym of fxNeeded) {
              if (freshFetched.has(sym)) continue;
              const p = mapPrice(sym);
              if (p && Number.isFinite(p) && p > 0) {
                freshFetched.set(sym, {
                  symbol: sym,
                  price: p,
                  source: 'ECB Reference (Frankfurter)',
                  fetchedAt: ts,
                  status: 'delayed',
                });
              }
            }
          })
          .catch(() => {})
      );
    }

    await Promise.allSettled(fetchTasks);

    const nowDate = new Date();
    for (const sym of missing) {
      const fresh = freshFetched.get(sym);
      if (fresh) {
        quoteMemoryCache.set(sym, { cachedAt: Date.now(), quote: fresh });
        result.set(sym, fresh);
        if (instMap.has(sym)) {
          await db
            .update(marketInstruments)
            .set({
              lastPrice: fresh.price.toFixed(6),
              lastFetchedAt: nowDate,
              source: fresh.source,
            })
            .where(eq(marketInstruments.symbol, sym))
            .catch(() => {});
        }
      } else {
        const row = instMap.get(sym);
        const last = row?.lastPrice ? Number(row.lastPrice) : NaN;
        if (row && Number.isFinite(last) && last > 0) {
          const snap: RealTimeQuoteInfo = {
            symbol: sym,
            price: last,
            source: row.source ? `${row.source} (DB)` : 'market_instruments_db',
            fetchedAt: row.lastFetchedAt ? row.lastFetchedAt.toISOString() : nowDate.toISOString(),
            status: 'db_snapshot',
          };
          result.set(sym, snap);
        }
      }
    }
  }

  return result;
}

export interface ComputedSignalLiveMetrics {
  entryPriceUsed: number | null;
  currentPrice: string | null;
  currentPriceSource: string | null;
  currentPriceAt: string | null;
  runningPips: number | null;
  runningUsd: number | null;
  realizedPips: number | null;
  realizedUsd: number | null;
  realizedTargetLabel: 'TP1' | 'TP2' | 'TP3' | 'SL' | 'CLOSED' | null;
  lotBasis: string;
}

export function computeSignalLiveMetrics(
  sig: typeof tradingSignals.$inferSelect,
  quote: RealTimeQuoteInfo | null | undefined,
  specRow?: { decimals: number; pipSize: string; contractSize: string } | null
): ComputedSignalLiveMetrics {
  const defSpec = getDefaultInstrumentSpec(sig.instrument);
  const decimals = specRow?.decimals ?? defSpec.decimals;
  const pipSize = specRow?.pipSize ? Number(specRow.pipSize) : defSpec.pipSize;
  const contractSize = specRow?.contractSize ? Number(specRow.contractSize) : defSpec.contractSize;

  const entryParts = (sig.entryRange || '').split('-').map((x) => Number(x.trim()));
  const entryMin = Number(sig.entryMin ?? entryParts[0]);
  const entryMax = Number(sig.entryMax ?? entryParts[1] ?? entryMin);
  const entryPriceUsed =
    Number.isFinite(entryMin) && Number.isFinite(entryMax)
      ? (entryMin + entryMax) / 2
      : Number.isFinite(entryMin)
      ? entryMin
      : null;

  const calcPipsAndUsd = (targetPrice: number): { pips: number; usd: number } | null => {
    if (entryPriceUsed === null || !Number.isFinite(targetPrice) || pipSize <= 0) return null;
    const signedDiff =
      sig.direction === 'BUY' ? targetPrice - entryPriceUsed : entryPriceUsed - targetPrice;
    const pips = Number((signedDiff / pipSize).toFixed(1));
    const rawUsd = signedDiff * contractSize;
    const usd =
      sig.instrument.toUpperCase().startsWith('USD/') && targetPrice > 0
        ? rawUsd / targetPrice
        : rawUsd;
    return {
      pips,
      usd: Number(usd.toFixed(2)),
    };
  };

  const isLiveRunning =
    !sig.closedAt && ['active', 'tp1_reached', 'tp2_reached'].includes(sig.status);

  let runningPips: number | null = null;
  let runningUsd: number | null = null;
  if (isLiveRunning && quote && Number.isFinite(quote.price) && quote.price > 0) {
    const res = calcPipsAndUsd(quote.price);
    if (res) {
      runningPips = res.pips;
      runningUsd = res.usd;
    }
  }

  let realizedTargetLabel: ComputedSignalLiveMetrics['realizedTargetLabel'] = null;
  let realizedPips: number | null = null;
  let realizedUsd: number | null = null;

  const tp1Num = Number(sig.tp1Num ?? sig.tp1);
  const tp2Num = sig.tp2Num || sig.tp2 ? Number(sig.tp2Num ?? sig.tp2) : null;
  const tp3Num = sig.tp3Num || sig.tp3 ? Number(sig.tp3Num ?? sig.tp3) : null;
  const slNum = Number(sig.stopLossNum ?? sig.stopLoss);

  let hitPrice: number | null = null;
  if (sig.status === 'tp3_reached' && tp3Num !== null && Number.isFinite(tp3Num)) {
    realizedTargetLabel = 'TP3';
    hitPrice = tp3Num;
  } else if (sig.status === 'tp2_reached' && tp2Num !== null && Number.isFinite(tp2Num)) {
    realizedTargetLabel = 'TP2';
    hitPrice = tp2Num;
  } else if (sig.status === 'tp1_reached' && Number.isFinite(tp1Num)) {
    realizedTargetLabel = 'TP1';
    hitPrice = tp1Num;
  } else if (sig.status === 'sl_reached' && Number.isFinite(slNum)) {
    realizedTargetLabel = 'SL';
    hitPrice = slNum;
  } else if (sig.status === 'closed') {
    realizedTargetLabel = 'CLOSED';
    if (sig.evaluationNotes?.includes('TP2') && tp2Num !== null && Number.isFinite(tp2Num)) {
      hitPrice = tp2Num;
    } else if (
      sig.realizedR !== null &&
      entryPriceUsed !== null &&
      Number.isFinite(slNum)
    ) {
      const risk = Math.abs(entryPriceUsed - slNum);
      const rVal = Number(sig.realizedR);
      hitPrice =
        sig.direction === 'BUY' ? entryPriceUsed + rVal * risk : entryPriceUsed - rVal * risk;
    } else if (sig.evaluationNotes?.includes('TP1') && Number.isFinite(tp1Num)) {
      hitPrice = tp1Num;
    }
  }

  if (hitPrice !== null) {
    const realized = calcPipsAndUsd(hitPrice);
    if (realized) {
      realizedPips = realized.pips;
      realizedUsd = realized.usd;
    }
  }

  return {
    entryPriceUsed: entryPriceUsed !== null ? Number(entryPriceUsed.toFixed(decimals)) : null,
    currentPrice: quote && Number.isFinite(quote.price) ? quote.price.toFixed(decimals) : null,
    currentPriceSource: quote?.source ?? null,
    currentPriceAt: quote?.fetchedAt ?? null,
    runningPips,
    runningUsd,
    realizedPips,
    realizedUsd,
    realizedTargetLabel,
    lotBasis: '1.00 lot',
  };
}

function parseRiskRewardNumber(rrStr?: string | null): number | null {
  if (!rrStr) return null;
  const parts = rrStr.split(':');
  const val = Number(parts.length > 1 ? parts[1] : parts[0]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

export async function evaluateSignalLifecycleTick(options?: {
  liveQuotes?: Map<string, RealTimeQuoteInfo>;
}): Promise<{
  evaluated: number;
  updated: number;
}> {
  const openSignals = await db
    .select()
    .from(tradingSignals)
    .where(inArray(tradingSignals.status, ['pending_entry', 'active', 'tp1_reached', 'tp2_reached']));

  const symbols = Array.from(new Set(openSignals.map((s) => s.instrument)));
  const liveQuotes =
    options?.liveQuotes ??
    (symbols.length > 0 ? await getRealTimeQuotesForSymbols(symbols) : new Map<string, RealTimeQuoteInfo>());

  let evaluated = 0;
  let updated = 0;
  const now = new Date();

  for (const sig of openSignals) {
    evaluated++;
    const entryMin = Number(sig.entryMin || sig.entryRange.split('-')[0]);
    const entryMax = Number(sig.entryMax || sig.entryRange.split('-')[1] || entryMin);
    const entryMid = (entryMin + entryMax) / 2;
    const sl = Number(sig.stopLossNum || sig.stopLoss);
    const tp1 = Number(sig.tp1Num || sig.tp1);
    const tp2 = sig.tp2Num || sig.tp2 ? Number(sig.tp2Num || sig.tp2) : null;
    const tp3 = sig.tp3Num || sig.tp3 ? Number(sig.tp3Num || sig.tp3) : null;

    if (!Number.isFinite(entryMid) || !Number.isFinite(sl) || !Number.isFinite(tp1)) {
      continue;
    }

    if (sig.expiresAt && sig.expiresAt <= now && sig.status === 'pending_entry') {
      await db
        .update(tradingSignals)
        .set({
          status: 'expired',
          closedAt: now,
          evaluationNotes: 'Signal expired before entry trigger.',
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, sig.id));
      await db.insert(signalHistory).values({
        signalId: sig.id,
        previousStatus: sig.status,
        newStatus: 'expired',
        changeNote: 'Signal expired prior to execution window.',
      });
      updated++;
      continue;
    }

    const since = sig.publishedAt || sig.updatedAt;
    const candles = await db
      .select()
      .from(marketCandles)
      .where(
        and(
          eq(marketCandles.symbol, sig.instrument),
          eq(marketCandles.timeframe, sig.timeframe),
          gte(marketCandles.openTime, since)
        )
      )
      .orderBy(marketCandles.openTime);

    const risk = Math.abs(entryMid - sl);
    if (risk <= 0) continue;

    let maxFavorable = Number(sig.mfeR || 0);
    let maxAdverse = Number(sig.maeR || 0);
    let nextStatus = sig.status;
    let realizedR: number | null = sig.realizedR ? Number(sig.realizedR) : null;
    let evalNote: string | null = null;

    for (const c of candles) {
      const high = Number(c.high);
      const low = Number(c.low);

      if (nextStatus === 'pending_entry') {
        const touchedEntry = high >= Math.min(entryMin, entryMax) && low <= Math.max(entryMin, entryMax);
        if (!touchedEntry) continue;
        nextStatus = 'active';
        evalNote = `Entry zone triggered at ${new Date(c.openTime).toISOString()}`;
      }

      if (sig.direction === 'BUY') {
        const fav = (high - entryMid) / risk;
        const adv = (entryMid - low) / risk;
        if (fav > maxFavorable) maxFavorable = fav;
        if (adv > maxAdverse) maxAdverse = adv;

        const hitSl = low <= sl;
        const hitTp1 = high >= tp1;
        const hitTp2 = tp2 !== null && high >= tp2;
        const hitTp3 = tp3 !== null && high >= tp3;

        if (hitSl && (hitTp1 || hitTp2 || hitTp3) && nextStatus === 'active') {
          nextStatus = 'outcome_uncertain';
          evalNote = 'Both SL and TP bounds were touched within the same OHLC candle without tick-level order.';
          break;
        }
        if (hitSl) {
          if (nextStatus === 'tp2_reached' && tp2 !== null) {
            realizedR = Number(((tp2 - entryMid) / risk).toFixed(2));
            nextStatus = 'closed';
            evalNote = `TP2 banked before trailing SL (+${realizedR}R) at ${new Date(c.openTime).toISOString()}`;
          } else if (nextStatus === 'tp1_reached') {
            realizedR = 0.5;
            nextStatus = 'closed';
            evalNote = `TP1 banked before trailing SL (+0.50R) at ${new Date(c.openTime).toISOString()}`;
          } else {
            nextStatus = 'sl_reached';
            realizedR = -1.0;
            evalNote = `Stop Loss reached at candle ${new Date(c.openTime).toISOString()}`;
          }
          break;
        }
        if (hitTp3 && tp3 !== null) {
          nextStatus = 'tp3_reached';
          realizedR = Number(((tp3 - entryMid) / risk).toFixed(2));
          evalNote = `TP3 reached at candle ${new Date(c.openTime).toISOString()}`;
          break;
        } else if (hitTp2 && tp2 !== null && nextStatus !== 'tp2_reached') {
          nextStatus = 'tp2_reached';
          realizedR = Number(((tp2 - entryMid) / risk).toFixed(2));
          evalNote = `TP2 reached at candle ${new Date(c.openTime).toISOString()}`;
        } else if (hitTp1 && nextStatus === 'active') {
          nextStatus = 'tp1_reached';
          realizedR = Number(((tp1 - entryMid) / risk).toFixed(2));
          evalNote = `TP1 reached at candle ${new Date(c.openTime).toISOString()}`;
        }
      } else {
        const fav = (entryMid - low) / risk;
        const adv = (high - entryMid) / risk;
        if (fav > maxFavorable) maxFavorable = fav;
        if (adv > maxAdverse) maxAdverse = adv;

        const hitSl = high >= sl;
        const hitTp1 = low <= tp1;
        const hitTp2 = tp2 !== null && low <= tp2;
        const hitTp3 = tp3 !== null && low <= tp3;

        if (hitSl && (hitTp1 || hitTp2 || hitTp3) && nextStatus === 'active') {
          nextStatus = 'outcome_uncertain';
          evalNote = 'Both SL and TP bounds were touched within the same OHLC candle without tick-level order.';
          break;
        }
        if (hitSl) {
          if (nextStatus === 'tp2_reached' && tp2 !== null) {
            realizedR = Number(((entryMid - tp2) / risk).toFixed(2));
            nextStatus = 'closed';
            evalNote = `TP2 banked before trailing SL (+${realizedR}R) at ${new Date(c.openTime).toISOString()}`;
          } else if (nextStatus === 'tp1_reached') {
            realizedR = 0.5;
            nextStatus = 'closed';
            evalNote = `TP1 banked before trailing SL (+0.50R) at ${new Date(c.openTime).toISOString()}`;
          } else {
            nextStatus = 'sl_reached';
            realizedR = -1.0;
            evalNote = `Stop Loss reached at candle ${new Date(c.openTime).toISOString()}`;
          }
          break;
        }
        if (hitTp3 && tp3 !== null) {
          nextStatus = 'tp3_reached';
          realizedR = Number(((entryMid - tp3) / risk).toFixed(2));
          evalNote = `TP3 reached at candle ${new Date(c.openTime).toISOString()}`;
          break;
        } else if (hitTp2 && tp2 !== null && nextStatus !== 'tp2_reached') {
          nextStatus = 'tp2_reached';
          realizedR = Number(((entryMid - tp2) / risk).toFixed(2));
          evalNote = `TP2 reached at candle ${new Date(c.openTime).toISOString()}`;
        } else if (hitTp1 && nextStatus === 'active') {
          nextStatus = 'tp1_reached';
          realizedR = Number(((entryMid - tp1) / risk).toFixed(2));
          evalNote = `TP1 reached at candle ${new Date(c.openTime).toISOString()}`;
        }
      }
    }

    // Also evaluate real-time spot price when fresh live quote is available and signal is still open
    const quote = liveQuotes.get(sig.instrument.toUpperCase());
    const quoteIsLiveEligible =
      quote &&
      Number.isFinite(quote.price) &&
      quote.price > 0 &&
      (options?.liveQuotes !== undefined || quote.status === 'live');
    const stillOpenBeforeTerminal = ['pending_entry', 'active', 'tp1_reached', 'tp2_reached'].includes(
      nextStatus
    );

    if (quoteIsLiveEligible && stillOpenBeforeTerminal && quote) {
      const spot = quote.price;
      if (nextStatus === 'pending_entry') {
        if (spot >= Math.min(entryMin, entryMax) && spot <= Math.max(entryMin, entryMax)) {
          nextStatus = 'active';
          evalNote = `Entry zone triggered by live spot (${spot}) from ${quote.source}`;
        }
      }

      if (nextStatus !== 'pending_entry') {
        if (sig.direction === 'BUY') {
          const fav = (spot - entryMid) / risk;
          const adv = (entryMid - spot) / risk;
          if (fav > maxFavorable) maxFavorable = fav;
          if (adv > maxAdverse) maxAdverse = adv;

          if (spot <= sl) {
            if (nextStatus === 'tp2_reached' && tp2 !== null) {
              realizedR = Number(((tp2 - entryMid) / risk).toFixed(2));
              nextStatus = 'closed';
              evalNote = `TP2 banked before trailing SL on live spot (${spot})`;
            } else if (nextStatus === 'tp1_reached') {
              realizedR = 0.5;
              nextStatus = 'closed';
              evalNote = `TP1 banked before trailing SL on live spot (${spot})`;
            } else {
              nextStatus = 'sl_reached';
              realizedR = -1.0;
              evalNote = `Stop Loss hit on live spot (${spot}) from ${quote.source}`;
            }
          } else if (tp3 !== null && spot >= tp3) {
            nextStatus = 'tp3_reached';
            realizedR = Number(((tp3 - entryMid) / risk).toFixed(2));
            evalNote = `TP3 hit on live spot (${spot}) from ${quote.source}`;
          } else if (tp2 !== null && spot >= tp2 && nextStatus !== 'tp2_reached') {
            nextStatus = 'tp2_reached';
            realizedR = Number(((tp2 - entryMid) / risk).toFixed(2));
            evalNote = `TP2 hit on live spot (${spot}) from ${quote.source}`;
          } else if (spot >= tp1 && nextStatus === 'active') {
            nextStatus = 'tp1_reached';
            realizedR = Number(((tp1 - entryMid) / risk).toFixed(2));
            evalNote = `TP1 hit on live spot (${spot}) from ${quote.source}`;
          }
        } else {
          const fav = (entryMid - spot) / risk;
          const adv = (spot - entryMid) / risk;
          if (fav > maxFavorable) maxFavorable = fav;
          if (adv > maxAdverse) maxAdverse = adv;

          if (spot >= sl) {
            if (nextStatus === 'tp2_reached' && tp2 !== null) {
              realizedR = Number(((entryMid - tp2) / risk).toFixed(2));
              nextStatus = 'closed';
              evalNote = `TP2 banked before trailing SL on live spot (${spot})`;
            } else if (nextStatus === 'tp1_reached') {
              realizedR = 0.5;
              nextStatus = 'closed';
              evalNote = `TP1 banked before trailing SL on live spot (${spot})`;
            } else {
              nextStatus = 'sl_reached';
              realizedR = -1.0;
              evalNote = `Stop Loss hit on live spot (${spot}) from ${quote.source}`;
            }
          } else if (tp3 !== null && spot <= tp3) {
            nextStatus = 'tp3_reached';
            realizedR = Number(((entryMid - tp3) / risk).toFixed(2));
            evalNote = `TP3 hit on live spot (${spot}) from ${quote.source}`;
          } else if (tp2 !== null && spot <= tp2 && nextStatus !== 'tp2_reached') {
            nextStatus = 'tp2_reached';
            realizedR = Number(((entryMid - tp2) / risk).toFixed(2));
            evalNote = `TP2 hit on live spot (${spot}) from ${quote.source}`;
          } else if (spot <= tp1 && nextStatus === 'active') {
            nextStatus = 'tp1_reached';
            realizedR = Number(((entryMid - tp1) / risk).toFixed(2));
            evalNote = `TP1 hit on live spot (${spot}) from ${quote.source}`;
          }
        }
      }
    }

    // Handle TTL expiry for active/partial-TP signals
    if (sig.expiresAt && sig.expiresAt <= now) {
      if (nextStatus === 'active' || nextStatus === 'pending_entry') {
        nextStatus = 'expired';
        realizedR = realizedR ?? 0;
        evalNote = 'Signal validity window expired cleanly without hitting SL or TP1.';
      } else if (nextStatus === 'tp1_reached' || nextStatus === 'tp2_reached') {
        const hitLabel = nextStatus === 'tp2_reached' ? 'TP2' : 'TP1';
        nextStatus = 'closed';
        evalNote = `${hitLabel} banked before validity window closed (+${realizedR ?? 0.5}R).`;
      }
    }

    const isTerminal = ['tp3_reached', 'sl_reached', 'outcome_uncertain', 'expired', 'invalidated', 'cancelled', 'closed'].includes(
      nextStatus
    );

    const durationMinutes = Math.max(1, Math.round((now.getTime() - new Date(sig.publishedAt).getTime()) / 60000));

    if (nextStatus !== sig.status || Math.abs(maxFavorable - Number(sig.mfeR || 0)) > 0.05 || (isTerminal && !sig.closedAt)) {
      await db
        .update(tradingSignals)
        .set({
          status: nextStatus,
          mfeR: maxFavorable.toFixed(4),
          maeR: maxAdverse.toFixed(4),
          realizedR: realizedR !== null ? realizedR.toFixed(4) : sig.realizedR,
          durationMinutes,
          closedAt: isTerminal ? sig.closedAt || now : sig.closedAt,
          evaluationNotes: evalNote || sig.evaluationNotes,
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, sig.id));

      if (nextStatus !== sig.status) {
        await db.insert(signalHistory).values({
          signalId: sig.id,
          previousStatus: sig.status,
          newStatus: nextStatus,
          changeNote: evalNote || `Automated monitor transition to ${nextStatus}`,
          snapshotJson: { mfeR: maxFavorable, maeR: maxAdverse, realizedR },
        });
      }
      updated++;
    }
  }

  return { evaluated, updated };
}

function isActiveSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (['active', 'pending_entry'].includes(s.status)) return true;
  if (['tp1_reached', 'tp2_reached'].includes(s.status) && !s.closedAt) return true;
  return false;
}

function isWinSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (isActiveSignal(s)) return false;
  if (s.status === 'tp3_reached') return true;
  if (['tp1_reached', 'tp2_reached'].includes(s.status) && Boolean(s.closedAt)) return true;
  if (s.status === 'closed' && s.realizedR !== null && Number(s.realizedR) > 0) return true;
  return false;
}

function isLossSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (isActiveSignal(s)) return false;
  if (s.status === 'sl_reached') return true;
  if (s.status === 'closed' && (s.realizedR === null || Number(s.realizedR) <= 0)) return true;
  return false;
}

export async function getSignalPerformanceMetrics(filters?: {
  instrument?: string;
  strategyCode?: string;
  timeframe?: string;
}) {
  const all = await db.select().from(tradingSignals).orderBy(desc(tradingSignals.publishedAt)).limit(500);
  const filtered = all.filter((s) => {
    if (s.approvalStatus === 'rejected') return false;
    if (filters?.instrument && s.instrument !== filters.instrument) return false;
    if (filters?.strategyCode && s.strategyCode !== filters.strategyCode) return false;
    if (filters?.timeframe && s.timeframe !== filters.timeframe) return false;
    return true;
  });

  const wins = filtered.filter(isWinSignal);
  const losses = filtered.filter(isLossSignal);
  const uncertain = filtered.filter((s) => s.status === 'outcome_uncertain');
  const expired = filtered.filter((s) => ['expired', 'invalidated', 'cancelled'].includes(s.status));
  const active = filtered.filter(isActiveSignal);

  const decidedCount = wins.length + losses.length;
  const winRatePct = decidedCount > 0 ? Number(((wins.length / decidedCount) * 100).toFixed(2)) : 0;

  let grossWinR = 0;
  let grossLossR = 0;
  let totalR = 0;
  let totalDuration = 0;
  let durationCount = 0;
  let rrSum = 0;
  let rrCount = 0;

  let cumR = 0;
  let peakR = 0;
  let maxDrawdownR = 0;

  for (const s of [...filtered].reverse()) {
    const won = isWinSignal(s);
    const lost = isLossSignal(s);
    const r =
      s.realizedR !== null
        ? Number(s.realizedR)
        : won
        ? 1.5
        : lost
        ? -1
        : 0;

    if (won || lost) {
      totalR += r;
      if (r > 0) grossWinR += r;
      else grossLossR += Math.abs(r);
      cumR += r;
      if (cumR > peakR) peakR = cumR;
      const dd = peakR - cumR;
      if (dd > maxDrawdownR) maxDrawdownR = dd;

      const parsedRr = parseRiskRewardNumber(s.riskReward);
      if (parsedRr !== null) {
        rrSum += parsedRr;
        rrCount++;
      }
    }
    if (s.durationMinutes && !isActiveSignal(s)) {
      totalDuration += s.durationMinutes;
      durationCount++;
    }
  }

  const profitFactor =
    grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : grossWinR > 0 ? 99.0 : 0;

  const avgRiskReward = rrCount > 0 ? Number((rrSum / rrCount).toFixed(2)) : 0;

  const byStrategy: Record<string, { total: number; wins: number; losses: number }> = {};
  const byInstrument: Record<string, { total: number; wins: number; losses: number }> = {};
  const pairAcc = new Map<
    string,
    {
      pair: string;
      total: number;
      closed: number;
      active: number;
      wins: number;
      losses: number;
      grossWinR: number;
      grossLossR: number;
      netR: number;
    }
  >();
  const tfAcc = new Map<
    string,
    {
      timeframe: string;
      total: number;
      closed: number;
      active: number;
      wins: number;
      losses: number;
      grossWinR: number;
      grossLossR: number;
      netR: number;
    }
  >();

  for (const s of filtered) {
    const won = isWinSignal(s);
    const lost = isLossSignal(s);
    const open = isActiveSignal(s);
    const r =
      s.realizedR !== null
        ? Number(s.realizedR)
        : won
        ? 1.5
        : lost
        ? -1
        : 0;

    const stKey = s.strategyCode || 'manual';
    if (!byStrategy[stKey]) byStrategy[stKey] = { total: 0, wins: 0, losses: 0 };
    byStrategy[stKey].total++;
    if (won) byStrategy[stKey].wins++;
    if (lost) byStrategy[stKey].losses++;

    if (!byInstrument[s.instrument]) byInstrument[s.instrument] = { total: 0, wins: 0, losses: 0 };
    byInstrument[s.instrument].total++;
    if (won) byInstrument[s.instrument].wins++;
    if (lost) byInstrument[s.instrument].losses++;

    const pairRow = pairAcc.get(s.instrument) || {
      pair: s.instrument,
      total: 0,
      closed: 0,
      active: 0,
      wins: 0,
      losses: 0,
      grossWinR: 0,
      grossLossR: 0,
      netR: 0,
    };
    pairRow.total++;
    if (open) pairRow.active++;
    else pairRow.closed++;
    if (won) {
      pairRow.wins++;
      pairRow.grossWinR += Math.max(0, r);
      pairRow.netR += r;
    } else if (lost) {
      pairRow.losses++;
      pairRow.grossLossR += Math.abs(r);
      pairRow.netR += r;
    }
    pairAcc.set(s.instrument, pairRow);

    const tfKey = s.timeframe || 'H4';
    const tfRow = tfAcc.get(tfKey) || {
      timeframe: tfKey,
      total: 0,
      closed: 0,
      active: 0,
      wins: 0,
      losses: 0,
      grossWinR: 0,
      grossLossR: 0,
      netR: 0,
    };
    tfRow.total++;
    if (open) tfRow.active++;
    else tfRow.closed++;
    if (won) {
      tfRow.wins++;
      tfRow.grossWinR += Math.max(0, r);
      tfRow.netR += r;
    } else if (lost) {
      tfRow.losses++;
      tfRow.grossLossR += Math.abs(r);
      tfRow.netR += r;
    }
    tfAcc.set(tfKey, tfRow);
  }

  const byPair = Array.from(pairAcc.values()).map((row) => {
    const decided = row.wins + row.losses;
    return {
      pair: row.pair,
      total: row.total,
      closed: row.closed,
      active: row.active,
      wins: row.wins,
      losses: row.losses,
      winRatePct: decided > 0 ? Number(((row.wins / decided) * 100).toFixed(2)) : 0,
      netR: Number(row.netR.toFixed(2)),
      avgR: decided > 0 ? Number((row.netR / decided).toFixed(2)) : 0,
      profitFactor:
        row.grossLossR > 0 ? Number((row.grossWinR / row.grossLossR).toFixed(2)) : row.grossWinR > 0 ? 99.0 : 0,
    };
  });

  const byTimeframe = Array.from(tfAcc.values()).map((row) => {
    const decided = row.wins + row.losses;
    return {
      timeframe: row.timeframe,
      total: row.total,
      closed: row.closed,
      active: row.active,
      wins: row.wins,
      losses: row.losses,
      winRatePct: decided > 0 ? Number(((row.wins / decided) * 100).toFixed(2)) : 0,
      netR: Number(row.netR.toFixed(2)),
      avgR: decided > 0 ? Number((row.netR / decided).toFixed(2)) : 0,
      profitFactor:
        row.grossLossR > 0 ? Number((row.grossWinR / row.grossLossR).toFixed(2)) : row.grossWinR > 0 ? 99.0 : 0,
    };
  });

  const closedCount = decidedCount + expired.length + uncertain.length;
  const tp3Hits = wins.filter((s) => s.status === 'tp3_reached').length;
  const tp2Hits = wins.filter(
    (s) =>
      s.status === 'tp3_reached' ||
      s.status === 'tp2_reached' ||
      (s.status === 'closed' && Boolean(s.evaluationNotes?.includes('TP2')))
  ).length;
  const tp1Hits = wins.length;
  const avgRealizedR = decidedCount > 0 ? Number((totalR / decidedCount).toFixed(2)) : 0;
  const tp1HitRatePct = decidedCount > 0 ? Number(((tp1Hits / decidedCount) * 100).toFixed(2)) : 0;
  const tp2HitRatePct = decidedCount > 0 ? Number(((tp2Hits / decidedCount) * 100).toFixed(2)) : 0;
  const tp3HitRatePct = decidedCount > 0 ? Number(((tp3Hits / decidedCount) * 100).toFixed(2)) : 0;

  return {
    totalSignals: filtered.length,
    closedCount,
    activeCount: active.length,
    winsCount: wins.length,
    lossesCount: losses.length,
    uncertainCount: uncertain.length,
    expiredCount: expired.length,
    winRatePct,
    profitFactor,
    netHypotheticalR: Number(totalR.toFixed(2)),
    avgR: avgRealizedR,
    avgRiskReward,
    avgDurationMinutes: durationCount > 0 ? Math.round(totalDuration / durationCount) : 0,
    maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    byStrategy,
    byInstrument,
    byPair,
    byTimeframe,
    summary: {
      totalSignals: filtered.length,
      closedCount,
      activeCount: active.length,
      wins: wins.length,
      losses: losses.length,
      expiredCount: expired.length,
      uncertainCount: uncertain.length,
      winRatePct,
      tp1Hits,
      tp2Hits,
      tp3Hits,
      tp1HitRatePct,
      tp2HitRatePct,
      tp3HitRatePct,
      avgRealizedR,
      avgRiskReward,
      expectancyR: avgRealizedR,
      profitFactor,
      netHypotheticalR: Number(totalR.toFixed(2)),
      maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    },
    signals: filtered,
    methodologyNote:
      'Quantitative signal performance is computed strictly from settled/decided outcomes using equal unit risk (1R). Active/pending signals are excluded from Win Rate, Profit Factor, and Expectancy.',
  };
}
