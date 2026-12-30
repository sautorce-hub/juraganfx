import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { marketCandles, marketInstruments, signalHistory, tradingSignals } from '../../db/schema.ts';
import {
  calculateSignalPriceMovement,
  convertPointsToPips,
  getDefaultSymbolMarketSpec,
  getPrimarySignalUnit,
  isCanonicalSignalTimeframe,
  normalizeSignalUnit,
  resolveSymbolMarketSpec,
  SIGNAL_TIMEFRAME_ORDER,
  SignalDisplayUnit,
  SymbolMarketSpec,
} from '../../lib/signalMetrics.ts';
import { closedSessionMillis, isMarketSessionOpen } from './ohlcvProvider.ts';
import {
  BREAKOUT_MOMENTUM_XAU,
  SIGNAL_EXIT_POLICY,
  SIGNAL_EXIT_POLICY_BREAKOUT,
  SIGNAL_EXIT_POLICY_SNIPER_CEPAT,
  SIGNAL_EXIT_POLICY_TP_LADDER,
  SIGNAL_EXIT_POLICY_TP_LADDER_08,
  SIGNAL_EXIT_POLICY_TP_LADDER_08_16_22,
  SIGNAL_EXIT_POLICY_TP_LADDER_10_16_20,
  SIGNAL_EXIT_POLICY_TP_LADDER_V1,
  SIGNAL_TP1_PARTIAL_FRACTION,
  SIGNAL_TP_LADDER_FRACTIONS,
  SIGNAL_TP_LADDER_MAX_MINUTES,
  SNIPER_CEPAT_XAU,
} from '../../lib/signalPolicy.ts';

export interface RealTimeQuoteInfo {
  symbol: string;
  price: number;
  source: string;
  fetchedAt: string;
  status: 'live' | 'delayed' | 'db_snapshot';
}

export type InstrumentSpecInfo = SymbolMarketSpec;

// 60s: the free TwelveData plan allows 8 credits/minute, so quotes must not
// be re-fetched every few seconds. DB snapshots still serve between refreshes.
const QUOTE_CACHE_TTL_MS = 60_000;
const quoteMemoryCache = new Map<string, { cachedAt: number; quote: RealTimeQuoteInfo }>();

export function getSignalPipUnit(symbol: string): SignalDisplayUnit {
  return getPrimarySignalUnit(symbol);
}

export function getDefaultInstrumentSpec(symbol: string): InstrumentSpecInfo {
  return getDefaultSymbolMarketSpec(symbol, process.env.SIGNAL_XAU_PIP_SIZE);
}

// Symbols with a free realtime quote feed (biquote XAUUSD for gold, Binance
// for crypto, Frankfurter/ECB for FX) must never burn TwelveData quota: the
// free quotes below serve them. TwelveData /price is reserved for symbols
// with no free feed (e.g. XAG/USD).
export const FREE_REALTIME_QUOTE_SYMBOLS = new Set([
  'XAU/USD',
  'BTC/USD',
  'ETH/USD',
  'EUR/USD',
  'GBP/USD',
  'AUD/USD',
  'NZD/USD',
  'USD/JPY',
  'USD/CAD',
  'USD/CHF',
]);

export function hasFreeRealtimeQuoteFeed(symbol: string): boolean {
  return FREE_REALTIME_QUOTE_SYMBOLS.has(symbol.trim().toUpperCase());
}

// Display callers (the signals list/detail views) pass maxCacheAgeMs: 5_000
// so prices keep moving without a manual refresh. Evaluation callers use
// the 60s default: the quote cache also shields the TwelveData quota.
export async function getRealTimeQuotesForSymbols(
  symbols: string[],
  options?: { forceRefresh?: boolean; maxCacheAgeMs?: number }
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
  const cacheTtlMs =
    options?.maxCacheAgeMs !== undefined &&
    Number.isFinite(options.maxCacheAgeMs) &&
    options.maxCacheAgeMs > 0
      ? options.maxCacheAgeMs
      : QUOTE_CACHE_TTL_MS;
  const missing: string[] = [];
  for (const sym of uniqueSymbols) {
    const cached = quoteMemoryCache.get(sym);
    if (!options?.forceRefresh && cached && nowMs - cached.cachedAt < cacheTtlMs) {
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
        if (hasFreeRealtimeQuoteFeed(sym)) continue;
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
      // XAU candles are real XAUUSD OTC bars (biquote MT5 feed), so the
      // live quote used to settle signals comes from the same feed (mid).
      // Gold-API spot is only a fallback when biquote is unreachable, and
      // its source label says so. PAXG is not used: it is a tokenized-gold
      // proxy that can sit far from spot.
      fetchTasks.push(
        Promise.allSettled([
          fetch('https://biquote.io/api/XAUUSD', { signal: AbortSignal.timeout(3500) }),
          fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(3500) }),
        ]).then(async ([bqRes, goldRes]) => {
          if (freshFetched.has('XAU/USD')) return;
          if (bqRes.status === 'fulfilled' && bqRes.value.ok) {
            const p = (await bqRes.value.json()) as { mid?: number; bid?: number; ask?: number; stale?: boolean; timestamp?: string };
            const num = p.mid ? Number(p.mid) : NaN;
            if (Number.isFinite(num) && num > 0 && p.stale !== true) {
              freshFetched.set('XAU/USD', {
                symbol: 'XAU/USD',
                price: num,
                source: 'XAUUSD Spot Live (biquote MT5)',
                fetchedAt: p.timestamp || new Date().toISOString(),
                status: 'live',
              });
              return;
            }
          }
          if (goldRes.status === 'fulfilled' && goldRes.value.ok) {
            const g = (await goldRes.value.json()) as { price?: number; updatedAt?: string };
            if (g.price && g.price > 0) {
              freshFetched.set('XAU/USD', {
                symbol: 'XAU/USD',
                price: Number(g.price),
                source: 'Gold-API Spot Live (fallback, differs from XAUUSD candle feed)',
                fetchedAt: g.updatedAt || new Date().toISOString(),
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

export type SignalMilestoneKey =
  | 'TP1_HIT'
  | 'TP2_HIT'
  | 'TP3_HIT'
  | 'BE_ACTIVE'
  | 'SL_HIT'
  | 'BE_CLOSED'
  | 'EXPIRED';

export interface SignalMilestoneEvent {
  id: number;
  signalId: number;
  milestoneKey: SignalMilestoneKey;
  instrument: string;
  direction: string;
  timeframe: string;
  entryPrice: string | null;
  levelPrice: string | null;
  beLevel: string | null;
  pips: number | null;
  pipUnit: SignalDisplayUnit;
  pnlPct: number | null;
  partialTp1?: boolean;
  realizedR?: number | null;
  minMembershipTier?: string;
  vipOnly?: boolean;
  createdAt: string;
}

export interface ComputedSignalLiveMetrics {
  entryPriceUsed: number | null;
  exitPriceUsed: number | null;
  currentPrice: string | null;
  currentPriceSource: string | null;
  currentPriceAt: string | null;
  pipUnit: SignalDisplayUnit;
  pointSize: number;
  tickSize: number;
  pipSize: number;
  runningPips: number | null;
  runningPipsEquivalent: number | null;
  runningPnlPct: number | null;
  realizedPips: number | null;
  realizedPoints: number | null;
  realizedPipsEquivalent: number | null;
  realizedPnlPct: number | null;
  realizedTargetLabel: 'TP1' | 'TP2' | 'TP3' | 'SL' | 'BE' | 'EXPIRED' | 'CLOSED' | null;
  exitPolicy: string | null;
  partialTp1RealizedR: number | null;
  partialTp1Pips: number | null;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  beActive: boolean;
  bePrice: number | null;
  beTriggerPrice: number | null;
  effectiveStopLoss: number | null;
  recommendedLot: number | null;
  lotRiskPct: number;
  isLotEstimated: boolean;
  lotBasis: string;
  durationMinutes: number;
  maxDurationMinutes: number;
  displayStatus: string;
}

export interface UserRiskContext {
  accountEquityUsd?: number | null;
  maxRiskPerTradePct?: number | null;
}

export function getSignalMaxDurationMinutes(
  instrument: string,
  exitPolicy?: string | null
): number {
  // Breakout live-test signals (23 Dec 2026) expire after 90 minutes,
  // exactly as backtested; older signals keep their original window.
  if (exitPolicy === SIGNAL_EXIT_POLICY_BREAKOUT) {
    return BREAKOUT_MOMENTUM_XAU.maxDurationMinutes;
  }
  // Sniper cepat live-test signals (28 Dec 2026) expire after 60 minutes,
  // exactly as backtested; older signals keep their original window.
  if (exitPolicy === SIGNAL_EXIT_POLICY_SNIPER_CEPAT) {
    return SNIPER_CEPAT_XAU.maxDurationMinutes;
  }
  if ((exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER || exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_V1 || exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_08 || exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_08_16_22 || exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_10_16_20)) {
    return SIGNAL_TP_LADDER_MAX_MINUTES;
  }
  const norm = instrument.trim().toUpperCase();
  if (norm === 'BTC/USD') return 360; // 6 hours
  return 240; // 4 hours default / XAU/USD
}

export function computeConservativePositionLot(params: {
  instrument: string;
  entryPrice: number | null;
  stopLossPrice: number | null;
  contractSize: number;
  hasContractSpec: boolean;
  riskContext?: UserRiskContext | null;
}): {
  recommendedLot: number | null;
  lotRiskPct: number;
  isLotEstimated: boolean;
  lotBasis: string;
} {
  const requestedPct = params.riskContext?.maxRiskPerTradePct;
  // Strictly conservative 0.5% - 1.0% per trade; never increases after losses
  const lotRiskPct =
    requestedPct !== null && requestedPct !== undefined && Number.isFinite(requestedPct)
      ? Math.min(1.0, Math.max(0.5, requestedPct))
      : 0.75;

  const equityRaw = params.riskContext?.accountEquityUsd;
  const hasRealEquity = equityRaw !== null && equityRaw !== undefined && Number.isFinite(equityRaw) && equityRaw > 0;
  const equityUsed = hasRealEquity ? equityRaw! : 1000;

  if (
    params.entryPrice === null ||
    params.stopLossPrice === null ||
    !Number.isFinite(params.entryPrice) ||
    !Number.isFinite(params.stopLossPrice) ||
    params.contractSize <= 0
  ) {
    return {
      recommendedLot: null,
      lotRiskPct,
      isLotEstimated: true,
      lotBasis: 'Estimasi (data harga tidak lengkap)',
    };
  }

  const stopDist = Math.abs(params.entryPrice - params.stopLossPrice);
  if (stopDist <= 0) {
    return {
      recommendedLot: null,
      lotRiskPct,
      isLotEstimated: true,
      lotBasis: 'Estimasi (SL tidak valid)',
    };
  }

  const rawLossPerLotUsd = stopDist * params.contractSize;
  const lossPerLotUsd =
    params.instrument.toUpperCase().startsWith('USD/') && params.entryPrice > 0
      ? rawLossPerLotUsd / params.entryPrice
      : rawLossPerLotUsd;

  if (lossPerLotUsd <= 0) {
    return {
      recommendedLot: null,
      lotRiskPct,
      isLotEstimated: true,
      lotBasis: 'Estimasi',
    };
  }

  const riskBudgetUsd = equityUsed * (lotRiskPct / 100);
  const rawLot = riskBudgetUsd / lossPerLotUsd;
  const floored = Math.floor(rawLot * 100) / 100;
  const recommendedLot = Number(Math.max(0.01, floored).toFixed(2));
  const minLotExceedsRisk = rawLot < 0.01;
  const isLotEstimated = !hasRealEquity || !params.hasContractSpec;

  const lotBasis = isLotEstimated
    ? minLotExceedsRisk
      ? `~0.01 lot (Estimasi min. mikro, risiko >${lotRiskPct.toFixed(1)}%)`
      : `~${recommendedLot.toFixed(2)} lot (Estimasi ${lotRiskPct.toFixed(2)}%)`
    : minLotExceedsRisk
    ? `0.01 lot (Min. mikro; risiko melebihi ${lotRiskPct.toFixed(2)}%)`
    : `${recommendedLot.toFixed(2)} lot (${lotRiskPct.toFixed(2)}% Risk)`;

  return {
    recommendedLot,
    lotRiskPct,
    isLotEstimated,
    lotBasis,
  };
}

export function formatSignalDisplayStatus(
  sig: Pick<typeof tradingSignals.$inferSelect, 'status' | 'closedAt' | 'realizedR'> & {
    indicatorsJson?: unknown;
    evaluationNotes?: string | null;
  },
  beActive: boolean
): string {
  const ind = (sig.indicatorsJson || {}) as Record<string, unknown>;
  const partialPolicy = ind.exitPolicy === SIGNAL_EXIT_POLICY;
  const ladderPolicy = ind.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER || ind.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_V1 || ind.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_08 || ind.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_08_16_22 || ind.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_10_16_20;
  if (ladderPolicy && sig.closedAt) {
    if (sig.evaluationNotes?.includes('Max duration')) {
      return ind.tp2Hit ? 'EXPIRED · TP2 HIT' : ind.tp1Hit ? 'EXPIRED · TP1 HIT' : 'EXPIRED';
    }
    if (sig.status === 'tp3_reached') return 'TP3 HIT';
    if (sig.status === 'sl_reached') return 'SL HIT';
    if (sig.status === 'closed' && ind.tp2Hit) return 'TP2 HIT · SL TP1';
    if (sig.status === 'closed' && ind.tp1Hit) return 'TP1 HIT · BE';
    if (sig.status === 'closed') return 'EXPIRED';
  }
  if (sig.closedAt) {
    if (partialPolicy && sig.status === 'closed' && sig.realizedR !== null && Number(sig.realizedR) > 0) {
      return 'TP1 PARSIAL';
    }
    if (partialPolicy && sig.status === 'tp2_reached') return 'TP2 HIT';
    switch (sig.status) {
      case 'tp1_reached':
        return partialPolicy ? 'TP1 PARSIAL' : 'TP HIT';
      case 'tp3_reached':
        return 'TP HIT';
      case 'sl_reached':
        return 'SL HIT';
      case 'break_even':
        return 'BE CLOSED';
      case 'expired':
        return 'EXPIRED';
      case 'outcome_uncertain':
        return 'UNCERTAIN';
      case 'closed': {
        const r = sig.realizedR !== null ? Number(sig.realizedR) : null;
        if (r !== null && r === 0) return 'BE CLOSED';
        if (r !== null && r > 0) return 'TP HIT';
        return 'CLOSED';
      }
      default:
        return sig.status.toUpperCase();
    }
  }

  switch (sig.status) {
    case 'pending_entry':
      return 'PENDING';
    case 'be_active':
      return 'BE ACTIVE';
    case 'tp1_reached':
      return ladderPolicy ? 'TP1 HIT · SL ENTRY' : partialPolicy ? 'TP1 PARSIAL' : 'TP1';
    case 'tp2_reached':
      return ladderPolicy ? 'TP2 HIT · SL TP1' : 'TP2';
    case 'tp3_reached':
      return 'TP HIT';
    case 'sl_reached':
      return 'SL HIT';
    case 'break_even':
      return 'BE CLOSED';
    case 'expired':
      return 'EXPIRED';
    case 'active':
      return beActive ? 'BE ACTIVE' : 'RUNNING';
    default:
      return sig.status.toUpperCase();
  }
}

export function computeSignalLiveMetrics(
  sig: typeof tradingSignals.$inferSelect,
  quote: RealTimeQuoteInfo | null | undefined,
  specRow?: {
    decimals: number;
    pointSize?: string | null;
    tickSize?: string | null;
    pipSize: string;
    contractSize: string;
  } | null,
  riskContext?: UserRiskContext | null
): ComputedSignalLiveMetrics {
  const spec = resolveSymbolMarketSpec(sig.instrument, specRow, process.env.SIGNAL_XAU_PIP_SIZE);
  const { decimals, pointSize, tickSize, pipSize, contractSize } = spec;

  const entryParts = (sig.entryRange || '').split('-').map((x) => Number(x.trim()));
  const entryMin = Number(sig.entryMin ?? entryParts[0]);
  const entryMax = Number(sig.entryMax ?? entryParts[1] ?? entryMin);
  const entryPriceUsed =
    Number.isFinite(entryMin) && entryMin > 0 && Number.isFinite(entryMax) && entryMax > 0
      ? (entryMin + entryMax) / 2
      : Number.isFinite(entryMin) && entryMin > 0
      ? entryMin
      : null;

  const ind = (sig.indicatorsJson || {}) as Record<string, unknown>;
  const exitPolicy = typeof ind.exitPolicy === 'string' ? ind.exitPolicy : null;
  const partialPolicy = exitPolicy === SIGNAL_EXIT_POLICY;
  const ladderPolicy = (exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER || exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_V1 || exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_08 || exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_08_16_22 || exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_10_16_20);
  const fullTpPolicy =
    exitPolicy === SIGNAL_EXIT_POLICY_BREAKOUT || exitPolicy === SIGNAL_EXIT_POLICY_SNIPER_CEPAT;
  const isLiveRunning =
    !sig.closedAt && ['active', 'be_active', 'tp1_reached', 'tp2_reached'].includes(sig.status);

  let runningPips: number | null = null;
  let runningPipsEquivalent: number | null = null;
  let runningPnlPct: number | null = null;
  if (isLiveRunning && quote && Number.isFinite(quote.price) && quote.price > 0 && entryPriceUsed !== null) {
    const mv = calculateSignalPriceMovement({
      direction: sig.direction,
      entryPrice: entryPriceUsed,
      exitPrice: quote.price,
      spec,
    });
    if (mv) {
      runningPips = mv.primaryValue;
      runningPipsEquivalent = mv.pipEquivalent;
      runningPnlPct = mv.pnlPct;
    }
  }

  const tp1NumForPartial = Number(sig.tp1Num ?? sig.tp1);
  const partialTp1Movement =
    partialPolicy && entryPriceUsed !== null && Number.isFinite(tp1NumForPartial) && tp1NumForPartial > 0
      ? calculateSignalPriceMovement({
          direction: sig.direction,
          entryPrice: entryPriceUsed,
          exitPrice: tp1NumForPartial,
          spec,
        })
      : null;
  const partialTp1Pips = partialTp1Movement
    ? Number((SIGNAL_TP1_PARTIAL_FRACTION * partialTp1Movement.primaryValue).toFixed(1))
    : null;
  const partialTp1RealizedR =
    typeof ind.partialTp1RealizedR === 'number' && Number.isFinite(ind.partialTp1RealizedR)
      ? ind.partialTp1RealizedR
      : null;
  if (
    partialPolicy &&
    (sig.status === 'tp1_reached' || sig.status === 'tp2_reached' || Boolean(ind.tp1Hit)) &&
    runningPips !== null &&
    partialTp1Pips !== null
  ) {
    runningPips = Number((partialTp1Pips + (1 - SIGNAL_TP1_PARTIAL_FRACTION) * runningPips).toFixed(1));
    if (runningPipsEquivalent !== null && partialTp1Movement) {
      runningPipsEquivalent = Number(
        (SIGNAL_TP1_PARTIAL_FRACTION * (partialTp1Movement.pipEquivalent ?? 0) +
          (1 - SIGNAL_TP1_PARTIAL_FRACTION) * runningPipsEquivalent).toFixed(1)
      );
    }
    if (runningPnlPct !== null && partialTp1Movement) {
      runningPnlPct = Number(
        (SIGNAL_TP1_PARTIAL_FRACTION * partialTp1Movement.pnlPct +
          (1 - SIGNAL_TP1_PARTIAL_FRACTION) * runningPnlPct).toFixed(2)
      );
    }
  }

  if (ladderPolicy && runningPips !== null && entryPriceUsed !== null) {
    const tp1HitL = Boolean(ind.tp1Hit) || ['tp1_reached','tp2_reached'].includes(sig.status);
    const tp2HitL = Boolean(ind.tp2Hit) || sig.status === 'tp2_reached';
    if (tp1HitL) {
      const mv1 = calculateSignalPriceMovement({ direction: sig.direction, entryPrice: entryPriceUsed, exitPrice: Number(sig.tp1Num ?? sig.tp1), spec });
      const mv2 = tp2HitL && (sig.tp2Num || sig.tp2) ? calculateSignalPriceMovement({ direction: sig.direction, entryPrice: entryPriceUsed, exitPrice: Number(sig.tp2Num ?? sig.tp2), spec }) : null;
      if (mv1) {
        const locked = SIGNAL_TP_LADDER_FRACTIONS.tp1 * mv1.primaryValue + (mv2 ? SIGNAL_TP_LADDER_FRACTIONS.tp2 * mv2.primaryValue : 0);
        const remFrac = tp2HitL ? SIGNAL_TP_LADDER_FRACTIONS.tp3 : 1 - SIGNAL_TP_LADDER_FRACTIONS.tp1;
        runningPips = Number((locked + remFrac * runningPips).toFixed(1));
        if (runningPnlPct !== null) {
          runningPnlPct = Number((SIGNAL_TP_LADDER_FRACTIONS.tp1 * mv1.pnlPct + (mv2 ? SIGNAL_TP_LADDER_FRACTIONS.tp2 * mv2.pnlPct : 0) + remFrac * runningPnlPct).toFixed(2));
        }
      }
    }
  }

  let realizedTargetLabel: ComputedSignalLiveMetrics['realizedTargetLabel'] = null;
  let realizedPips: number | null = null;
  let realizedPoints: number | null =
    sig.realizedPoints !== null && sig.realizedPoints !== undefined && Number.isFinite(Number(sig.realizedPoints))
      ? Number(Number(sig.realizedPoints).toFixed(1))
      : null;
  let realizedPipsEquivalent: number | null = null;
  let realizedPnlPct: number | null = null;

  const tp1Num = Number(sig.tp1Num ?? sig.tp1);
  const tp2Num = sig.tp2Num || sig.tp2 ? Number(sig.tp2Num ?? sig.tp2) : null;
  const tp3Num = sig.tp3Num || sig.tp3 ? Number(sig.tp3Num ?? sig.tp3) : null;
  const slNum = Number(sig.stopLossNum ?? sig.stopLoss);

  const rawDbRealizedPips =
    sig.realizedPips !== null && sig.realizedPips !== undefined ? Number(sig.realizedPips) : NaN;
  const rawIndRealizedPips = typeof ind.realizedPips === 'number' ? ind.realizedPips : NaN;
  const storedSignedPips = Number.isFinite(rawDbRealizedPips)
    ? Number(rawDbRealizedPips.toFixed(1))
    : Number.isFinite(rawIndRealizedPips)
    ? Number(rawIndRealizedPips.toFixed(1))
    : null;

  const mfeVal = sig.mfeR !== null ? Number(sig.mfeR) : 0;
  // Break Even arms only when TP1 (1R) is reached — a +0.5R drift must not arm it.
  // Breakout 1:1 exit has no break-even arm at all.
  const beActive =
    !fullTpPolicy &&
    (Boolean(ind.beActive) ||
      ['be_active', 'tp1_reached', 'tp2_reached', 'break_even'].includes(sig.status) ||
      mfeVal >= 1);
  const tp3Hit = sig.status === 'tp3_reached' || Boolean(ind.tp3Hit);
  const tp2Hit =
    tp3Hit ||
    sig.status === 'tp2_reached' ||
    Boolean(ind.tp2Hit) ||
    (sig.status === 'closed' && Boolean(sig.evaluationNotes?.includes('TP2')));
  const tp1Hit =
    tp2Hit ||
    sig.status === 'tp1_reached' ||
    Boolean(ind.tp1Hit) ||
    (sig.status === 'closed' &&
      (Boolean(sig.evaluationNotes?.includes('TP1')) ||
        (sig.realizedR !== null && Number(sig.realizedR) > 0)));

  const bePrice =
    beActive && entryPriceUsed !== null ? Number(entryPriceUsed.toFixed(decimals)) : null;
  let beTriggerPrice: number | null = null;
  if (entryPriceUsed !== null && Number.isFinite(slNum)) {
    const slDist = Math.abs(entryPriceUsed - slNum);
    if (slDist > 0) {
      const trigRaw =
        sig.direction === 'BUY' ? entryPriceUsed + slDist * 0.5 : entryPriceUsed - slDist * 0.5;
      beTriggerPrice = Number(trigRaw.toFixed(decimals));
    }
  }

  let effectiveStopLoss: number | null = Number.isFinite(slNum) ? slNum : null;
  if (ladderPolicy && tp2Hit && tp1Num > 0) {
    effectiveStopLoss = tp1Num;
  } else if (beActive && entryPriceUsed !== null && effectiveStopLoss !== null) {
    effectiveStopLoss =
      sig.direction === 'BUY'
        ? Math.max(effectiveStopLoss, entryPriceUsed)
        : Math.min(effectiveStopLoss, entryPriceUsed);
  }

  let hitPrice: number | null =
    sig.exitPrice !== null && sig.exitPrice !== undefined && Number.isFinite(Number(sig.exitPrice))
      ? Number(sig.exitPrice)
      : null;

  if (sig.status === 'tp3_reached') {
    realizedTargetLabel = 'TP3';
    if (hitPrice === null && tp3Num !== null && Number.isFinite(tp3Num)) hitPrice = tp3Num;
  } else if (sig.status === 'tp2_reached') {
    realizedTargetLabel = 'TP2';
    if (hitPrice === null && tp2Num !== null && Number.isFinite(tp2Num)) hitPrice = tp2Num;
  } else if (sig.status === 'tp1_reached') {
    realizedTargetLabel = 'TP1';
    if (hitPrice === null && Number.isFinite(tp1Num) && tp1Num > 0) hitPrice = tp1Num;
  } else if (sig.status === 'sl_reached') {
    realizedTargetLabel = 'SL';
    if (hitPrice === null && Number.isFinite(slNum) && slNum > 0) hitPrice = slNum;
  } else if (sig.status === 'break_even') {
    realizedTargetLabel = 'BE';
    if (hitPrice === null && entryPriceUsed !== null) hitPrice = entryPriceUsed;
  } else if (sig.status === 'expired') {
    realizedTargetLabel = 'EXPIRED';
  } else if (sig.status === 'closed') {
    const rVal = sig.realizedR !== null ? Number(sig.realizedR) : null;
    if (rVal === 0) {
      realizedTargetLabel = 'BE';
      if (hitPrice === null && entryPriceUsed !== null) hitPrice = entryPriceUsed;
    } else {
      realizedTargetLabel = 'CLOSED';
      if (hitPrice === null) {
        if (sig.evaluationNotes?.includes('TP2') && tp2Num !== null && Number.isFinite(tp2Num)) {
          hitPrice = tp2Num;
        } else if (rVal !== null && entryPriceUsed !== null && Number.isFinite(slNum) && slNum > 0) {
          const risk = Math.abs(entryPriceUsed - slNum);
          hitPrice =
            sig.direction === 'BUY' ? entryPriceUsed + rVal * risk : entryPriceUsed - rVal * risk;
        } else if (sig.evaluationNotes?.includes('TP1') && Number.isFinite(tp1Num) && tp1Num > 0) {
          hitPrice = tp1Num;
        }
      }
    }
  }

  const resolvedUnit: SignalDisplayUnit = spec.primaryUnit;

  const mvHit =
    entryPriceUsed !== null && hitPrice !== null && Number.isFinite(hitPrice) && hitPrice > 0
      ? calculateSignalPriceMovement({
          direction: sig.direction,
          entryPrice: entryPriceUsed,
          exitPrice: hitPrice,
          spec,
        })
      : null;

  if (mvHit && realizedPoints === null) {
    realizedPoints = mvHit.points;
  }

  const storedUnitNorm = sig.pnlUnit ? normalizeSignalUnit(sig.pnlUnit, sig.instrument) : null;

  if (sig.status === 'expired') {
    realizedPips = null;
    realizedPipsEquivalent = null;
  } else if (
    sig.status === 'break_even' ||
    (sig.status === 'closed' && sig.realizedR !== null && Number(sig.realizedR) === 0)
  ) {
    if (sig.exitPrice !== null && sig.exitPrice !== undefined && mvHit) {
      realizedPips = mvHit.primaryValue;
      realizedPoints = mvHit.points;
      realizedPnlPct = mvHit.pnlPct;
    } else if (
      storedSignedPips !== null &&
      storedUnitNorm !== 'points' &&
      Math.abs(storedSignedPips) <= 5
    ) {
      realizedPips = storedSignedPips;
      realizedPnlPct = 0;
    } else {
      realizedPips = 0;
      realizedPoints = 0;
      realizedPnlPct = 0;
    }
  } else if (mvHit) {
    realizedPoints = mvHit.points;
    realizedPnlPct = mvHit.pnlPct;
    realizedPipsEquivalent = resolvedUnit === 'points' ? mvHit.pipEquivalent : null;

    if (sig.exitPrice !== null && sig.exitPrice !== undefined) {
      // Explicit entry & exit prices are authoritative: P/L always matches actual Entry -> Exit movement
      realizedPips = mvHit.primaryValue;
    } else if (storedSignedPips === null) {
      realizedPips = mvHit.primaryValue;
    } else if (resolvedUnit === 'pips' && storedUnitNorm === 'points') {
      // Never use stored points as pips without converting to pip unit
      realizedPips = mvHit.pips;
    } else {
      const matchesPointsOnly =
        resolvedUnit === 'pips' &&
        Math.abs(storedSignedPips - mvHit.points) <= Math.max(1.0, Math.abs(mvHit.points) * 0.05) &&
        Math.abs(storedSignedPips - mvHit.pips) > Math.max(0.5, Math.abs(mvHit.pips) * 0.05);
      const wrongSign =
        (storedSignedPips > 0.1 && mvHit.primaryValue < -0.1) ||
        (storedSignedPips < -0.1 && mvHit.primaryValue > 0.1);
      const wildlyMismatched =
        Math.abs(storedSignedPips) > Math.max(Math.abs(mvHit.primaryValue) * 2.0, 20);

      realizedPips =
        matchesPointsOnly || wrongSign || wildlyMismatched
          ? mvHit.primaryValue
          : storedSignedPips;
    }
  } else if (storedSignedPips !== null) {
    if (resolvedUnit === 'pips' && storedUnitNorm === 'points') {
      realizedPips = convertPointsToPips(storedSignedPips, spec);
    } else {
      realizedPips = storedSignedPips;
    }
    if (realizedPips === 0) {
      realizedPnlPct = 0;
    }
  }

  if (partialPolicy && tp1Hit && partialTp1Movement && partialTp1Pips !== null) {
    if (isLiveRunning) {
      realizedTargetLabel = 'TP1';
      realizedPips = partialTp1Pips;
      realizedPoints = Number((SIGNAL_TP1_PARTIAL_FRACTION * partialTp1Movement.points).toFixed(1));
      realizedPipsEquivalent =
        resolvedUnit === 'points'
          ? Number((SIGNAL_TP1_PARTIAL_FRACTION * (partialTp1Movement.pipEquivalent ?? 0)).toFixed(1))
          : null;
      realizedPnlPct = Number((SIGNAL_TP1_PARTIAL_FRACTION * partialTp1Movement.pnlPct).toFixed(2));
    } else if (sig.closedAt && (sig.status === 'closed' || sig.status === 'tp2_reached')) {
      // Stored realized values are the blended partial+remainder result
      // written by the lifecycle monitor; do not recompute them as a
      // full-position move to TP2/entry.
      if (storedSignedPips !== null) realizedPips = storedSignedPips;
      if (sig.realizedPoints !== null && sig.realizedPoints !== undefined) {
        realizedPoints = Number(Number(sig.realizedPoints).toFixed(1));
      }
      const remainderExit =
        sig.status === 'tp2_reached' && tp2Num !== null && Number.isFinite(tp2Num)
          ? tp2Num
          : hitPrice !== null && Number.isFinite(tp1Num)
          ? (hitPrice - SIGNAL_TP1_PARTIAL_FRACTION * tp1Num) / (1 - SIGNAL_TP1_PARTIAL_FRACTION)
          : entryPriceUsed;
      const remainderMovement =
        entryPriceUsed !== null && remainderExit !== null && Number.isFinite(remainderExit)
          ? calculateSignalPriceMovement({
              direction: sig.direction,
              entryPrice: entryPriceUsed,
              exitPrice: remainderExit,
              spec,
            })
          : null;
      if (remainderMovement) {
        realizedPnlPct = Number(
          (SIGNAL_TP1_PARTIAL_FRACTION * partialTp1Movement.pnlPct +
            (1 - SIGNAL_TP1_PARTIAL_FRACTION) * remainderMovement.pnlPct).toFixed(2)
        );
        if (storedSignedPips === null) {
          realizedPips = Number(
            (partialTp1Pips + (1 - SIGNAL_TP1_PARTIAL_FRACTION) * remainderMovement.primaryValue).toFixed(1)
          );
          realizedPoints = Number(
            (SIGNAL_TP1_PARTIAL_FRACTION * partialTp1Movement.points +
              (1 - SIGNAL_TP1_PARTIAL_FRACTION) * remainderMovement.points).toFixed(1)
          );
        }
      }
      if (sig.status === 'closed') realizedTargetLabel = 'TP1';
    }
  }

  const lotCalc = computeConservativePositionLot({
    instrument: sig.instrument,
    entryPrice: entryPriceUsed,
    stopLossPrice: Number.isFinite(slNum) ? slNum : null,
    contractSize,
    hasContractSpec: Boolean(specRow?.contractSize),
    riskContext,
  });

  const indEntryAt = typeof ind.entryTriggeredAt === 'string' ? Date.parse(ind.entryTriggeredAt) : NaN;
  const entryStartMs = Number.isFinite(indEntryAt) ? indEntryAt : new Date(sig.publishedAt).getTime();
  const endMs = sig.closedAt ? new Date(sig.closedAt).getTime() : Date.now();
  const durationMinutes =
    sig.closedAt && sig.durationMinutes !== null && sig.durationMinutes !== undefined
      ? sig.durationMinutes
      : Math.max(0, Math.round((endMs - entryStartMs) / 60000));
  const maxDurationMinutes = getSignalMaxDurationMinutes(sig.instrument, exitPolicy);

  return {
    entryPriceUsed: entryPriceUsed !== null ? Number(entryPriceUsed.toFixed(decimals)) : null,
    exitPriceUsed: hitPrice !== null && Number.isFinite(hitPrice) ? Number(hitPrice.toFixed(decimals)) : null,
    currentPrice:
      quote && Number.isFinite(quote.price) && quote.price > 0 ? quote.price.toFixed(decimals) : null,
    currentPriceSource: quote?.source ?? null,
    currentPriceAt: quote?.fetchedAt ?? null,
    pipUnit: resolvedUnit,
    pointSize,
    tickSize,
    pipSize,
    runningPips,
    runningPipsEquivalent,
    runningPnlPct,
    realizedPips,
    realizedPoints,
    realizedPipsEquivalent,
    realizedPnlPct,
    realizedTargetLabel,
    exitPolicy,
    partialTp1RealizedR: partialPolicy && tp1Hit ? partialTp1RealizedR ?? 0.5 : null,
    partialTp1Pips: partialPolicy && tp1Hit ? partialTp1Pips : null,
    tp1Hit,
    tp2Hit,
    tp3Hit,
    beActive,
    bePrice,
    beTriggerPrice,
    effectiveStopLoss:
      effectiveStopLoss !== null ? Number(effectiveStopLoss.toFixed(decimals)) : null,
    recommendedLot: lotCalc.recommendedLot,
    lotRiskPct: lotCalc.lotRiskPct,
    isLotEstimated: lotCalc.isLotEstimated,
    lotBasis: lotCalc.lotBasis,
    durationMinutes,
    maxDurationMinutes,
    displayStatus: formatSignalDisplayStatus(sig, beActive),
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
  now?: Date;
}): Promise<{
  evaluated: number;
  updated: number;
}> {
  const openSignals = await db
    .select()
    .from(tradingSignals)
    .where(inArray(tradingSignals.status, ['pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached']));

  const symbols = Array.from(new Set(openSignals.map((s) => s.instrument)));
  const [liveQuotes, instSpecs] = await Promise.all([
    options?.liveQuotes
      ? Promise.resolve(options.liveQuotes)
      : symbols.length > 0
      ? getRealTimeQuotesForSymbols(symbols)
      : Promise.resolve(new Map<string, RealTimeQuoteInfo>()),
    symbols.length > 0
      ? db
          .select({
            symbol: marketInstruments.symbol,
            decimals: marketInstruments.decimals,
            pointSize: marketInstruments.pointSize,
            tickSize: marketInstruments.tickSize,
            pipSize: marketInstruments.pipSize,
            sessionRule: marketInstruments.sessionRule,
            contractSize: marketInstruments.contractSize,
          })
          .from(marketInstruments)
          .where(inArray(marketInstruments.symbol, symbols))
      : Promise.resolve([]),
  ]);

  const specMap = new Map(instSpecs.map((i) => [i.symbol.toUpperCase(), i]));

  let evaluated = 0;
  let updated = 0;
  const now = options?.now ?? new Date();
  const ALLOWED_TFS = new Set(['M5', 'M15']);

  for (const sig of openSignals) {
    if (sig.closedAt) continue;
    // Weekend/session freeze (Option A): while the instrument's session is
    // closed, leave the signal completely untouched — no candle/live
    // evaluation, no expiry, no milestones — until the session reopens.
    // The max-duration clock is paused separately via closedSessionMillis.
    const freezeRule = specMap.get(sig.instrument.toUpperCase())?.sessionRule;
    if (freezeRule && !isMarketSessionOpen(freezeRule, now)) {
      continue;
    }
    evaluated++;

    const upperSym = sig.instrument.toUpperCase();
    const spec = resolveSymbolMarketSpec(sig.instrument, specMap.get(upperSym), process.env.SIGNAL_XAU_PIP_SIZE);
    const { decimals } = spec;
    const pipUnit = spec.primaryUnit;

    const existingInd = ((sig.indicatorsJson || {}) as Record<string, unknown>);
    const partialPolicy = existingInd.exitPolicy === SIGNAL_EXIT_POLICY;
    const ladderPolicy = existingInd.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER || existingInd.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_V1 || existingInd.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_08 || existingInd.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_08_16_22 || existingInd.exitPolicy === SIGNAL_EXIT_POLICY_TP_LADDER_10_16_20;
    // Breakout live-test: TP=1R closes fully, no partial/BE, 90m expiry.
    // Sniper cepat live-test: TP=1.2R closes fully, no partial/BE, 60m expiry.
    const fullTpPolicy =
      existingInd.exitPolicy === SIGNAL_EXIT_POLICY_BREAKOUT ||
      existingInd.exitPolicy === SIGNAL_EXIT_POLICY_SNIPER_CEPAT;
    const existingNotified = Array.isArray(existingInd.notifiedMilestones)
      ? existingInd.notifiedMilestones.map(String)
      : [];
    const notifiedSet = new Set<string>(existingNotified);

    // Enforce M5/M15 timeframes strictly: auto-close any legacy open signals on other timeframes without deleting history
    const tfUpper = (sig.timeframe || '').trim().toUpperCase();
    if (!ALLOWED_TFS.has(tfUpper)) {
      await db
        .update(tradingSignals)
        .set({
          status: 'cancelled',
          realizedR: '0.0000',
          closedAt: now,
          evaluationNotes: `Auto-closed: timeframe ${tfUpper || 'UNKNOWN'} di luar M5/M15 tidak diizinkan untuk signal aktif.`,
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, sig.id));
      await db.insert(signalHistory).values({
        signalId: sig.id,
        previousStatus: sig.status,
        newStatus: 'cancelled',
        changeNote: `Timeframe ${tfUpper || 'UNKNOWN'} outside allowed M5/M15 range.`,
      });
      updated++;
      continue;
    }

    const entryMin = Number(sig.entryMin || sig.entryRange.split('-')[0]);
    const entryMax = Number(sig.entryMax || sig.entryRange.split('-')[1] || entryMin);
    const entryMid = (entryMin + entryMax) / 2;
    const sl = Number(sig.stopLossNum || sig.stopLoss);
    const tp1 = Number(sig.tp1Num || sig.tp1);
    const tp2 = sig.tp2Num || sig.tp2 ? Number(sig.tp2Num || sig.tp2) : null;
    const tp3 = sig.tp3Num || sig.tp3 ? Number(sig.tp3Num || sig.tp3) : null;

    if (!Number.isFinite(entryMid) || entryMid <= 0 || !Number.isFinite(sl) || !Number.isFinite(tp1)) {
      continue;
    }

    const calcOutcomePipsPct = (
      targetPrice: number | null
    ): { pips: number; points: number; pnlPct: number } | null => {
      if (targetPrice === null || !Number.isFinite(targetPrice) || targetPrice <= 0) {
        return null;
      }
      const mv = calculateSignalPriceMovement({
        direction: sig.direction,
        entryPrice: entryMid,
        exitPrice: targetPrice,
        spec,
      });
      if (!mv) return null;
      return {
        pips: mv.primaryValue,
        points: mv.points,
        pnlPct: mv.pnlPct,
      };
    };

    const maxDurationMs =
      getSignalMaxDurationMinutes(
        sig.instrument,
        typeof existingInd.exitPolicy === 'string' ? existingInd.exitPolicy : null
      ) *
      60 *
      1000;
    const publishedAtMs = new Date(sig.publishedAt).getTime();
    let entryTriggeredAt: string | null =
      typeof existingInd.entryTriggeredAt === 'string' ? existingInd.entryTriggeredAt : null;
    const entryAnchorMs = entryTriggeredAt ? Date.parse(entryTriggeredAt) : publishedAtMs;
    const hardMaxExpiryMs = (Number.isFinite(entryAnchorMs) ? entryAnchorMs : publishedAtMs) + maxDurationMs;
    let effectiveExpiresMs = sig.expiresAt
      ? Math.min(sig.expiresAt.getTime(), hardMaxExpiryMs)
      : hardMaxExpiryMs;
    // Pause the max-duration clock while the session is closed: the
    // evaluation deadline is extended by the closed time inside
    // [entryAnchor, now], so a Friday-night signal is still evaluable on
    // Monday instead of expiring unseen. Recomputed every tick and never
    // stored, so it cannot ratchet.
    const sessionRuleForSignal = specMap.get(upperSym)?.sessionRule ?? '';
    const frozenMs = (anchorMs: number) =>
      closedSessionMillis(sessionRuleForSignal, anchorMs, now.getTime());
    let evalExpiresMs = effectiveExpiresMs + frozenMs(entryAnchorMs);

    if (evalExpiresMs <= now.getTime() && sig.status === 'pending_entry') {
      const emitExpired = !notifiedSet.has('EXPIRED');
      if (emitExpired) notifiedSet.add('EXPIRED');
      await db
        .update(tradingSignals)
        .set({
          status: 'expired',
          realizedR: '0.0000',
          durationMinutes: Math.max(1, Math.round((now.getTime() - publishedAtMs) / 60000)),
          closedAt: now,
          evaluationNotes: 'Signal expired before entry trigger.',
          indicatorsJson: {
            ...existingInd,
            notifiedMilestones: Array.from(notifiedSet),
          },
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, sig.id));
      await db.insert(signalHistory).values({
        signalId: sig.id,
        previousStatus: sig.status,
        newStatus: 'expired',
        changeNote: 'Signal expired prior to execution window.',
        snapshotJson: emitExpired
          ? {
              milestoneKey: 'EXPIRED',
              instrument: sig.instrument,
              direction: sig.direction,
              timeframe: sig.timeframe,
              entryPrice: entryMid.toFixed(decimals),
              levelPrice: entryMid.toFixed(decimals),
              beLevel: null,
              pips: 0,
              pipUnit,
              pnlPct: 0,
              realizedR: 0,
            }
          : { realizedR: 0 },
      });
      updated++;
      continue;
    }

    const tfLookupMs: Record<string, number> = {
      M5: 5 * 60 * 1000,
      M15: 15 * 60 * 1000,
      M30: 30 * 60 * 1000,
      H1: 60 * 60 * 1000,
    };
    const tfBarMs = tfLookupMs[tfUpper] ?? 60 * 60 * 1000;
    const sinceBase = sig.candleTime ? sig.candleTime.getTime() : publishedAtMs;
    const fetchSince = new Date(sinceBase - tfBarMs);
    const rawCandles = await db
      .select()
      .from(marketCandles)
      .where(
        and(
          eq(marketCandles.symbol, sig.instrument),
          eq(marketCandles.timeframe, sig.timeframe),
          gte(marketCandles.openTime, fetchSince)
        )
      )
      .orderBy(marketCandles.openTime);

    const candles = rawCandles.filter((c) => {
      // A forming candle's high/low is not final: only closed candles
      // may trigger entry, TP, SL, or break-even outcomes.
      if (c.isClosed === false) return false;
      const openMs = new Date(c.openTime).getTime();
      if (sig.candleTime) {
        return openMs > sig.candleTime.getTime();
      }
      return openMs >= publishedAtMs;
    });

    const risk = Math.abs(entryMid - sl);
    if (risk <= 0) continue;
    const tp1R = Math.abs(tp1 - entryMid) / risk;
    const tp2R = tp2 !== null ? Math.abs(tp2 - entryMid) / risk : null;
    const partialTp1CreditR = SIGNAL_TP1_PARTIAL_FRACTION * tp1R;
    let lastEvaluatedPrice: number | null = null;
    let remainderBeClosed = false;

    let beActive =
      Boolean(existingInd.beActive) ||
      ['be_active', 'tp1_reached', 'tp2_reached'].includes(sig.status);
    let beActivatedAt: string | null =
      typeof existingInd.beActivatedAt === 'string' ? existingInd.beActivatedAt : null;
    let tp1Hit = Boolean(existingInd.tp1Hit) || ['tp1_reached', 'tp2_reached', 'tp3_reached'].includes(sig.status);
    let tp2Hit = Boolean(existingInd.tp2Hit) || ['tp2_reached', 'tp3_reached'].includes(sig.status);
    let tp3Hit = Boolean(existingInd.tp3Hit) || sig.status === 'tp3_reached';

    let maxFavorable = Number(sig.mfeR || 0);
    let maxAdverse = Number(sig.maeR || 0);
    let nextStatus = sig.status;
    let realizedR: number | null = sig.realizedR ? Number(sig.realizedR) : null;
    let evalNote: string | null = null;

    const pendingMilestones: Array<{
      milestoneKey: SignalMilestoneKey;
      previousStatus: string;
      newStatus: string;
      note: string;
      levelPrice: number | null;
      beLevel: number | null;
    }> = [];

    // EXIT POLICY: legacy signals keep the old no-partial rule. Signals
    // created under SIGNAL_EXIT_POLICY realize 50% at TP1, move the
    // remainder stop to break-even, and close the remainder at TP2.
    // Their realized R/pips are therefore blended, never full-position.
    const queueMilestone = (
      milestoneKey: SignalMilestoneKey,
      previousStatus: string,
      newStatus: string,
      note: string,
      levelPrice: number | null,
      beLevel: number | null
    ) => {
      if (notifiedSet.has(milestoneKey)) return;
      notifiedSet.add(milestoneKey);
      pendingMilestones.push({
        milestoneKey,
        previousStatus,
        newStatus,
        note,
        levelPrice,
        beLevel,
      });
    };

    for (const c of candles) {
      if (fullTpPolicy && tp1Hit) break; // 1R TP already closed the position
      const openMs = new Date(c.openTime).getTime();
      if (openMs > evalExpiresMs) {
        break;
      }
      const high = Number(c.high);
      const low = Number(c.low);
      lastEvaluatedPrice = Number(c.close);
      const candleIso = new Date(c.openTime).toISOString();

      if (nextStatus === 'pending_entry') {
        const touchedEntry = high >= Math.min(entryMin, entryMax) && low <= Math.max(entryMin, entryMax);
        if (!touchedEntry) continue;
        nextStatus = 'active';
        entryTriggeredAt = candleIso;
        effectiveExpiresMs = new Date(c.openTime).getTime() + maxDurationMs;
        evalExpiresMs = effectiveExpiresMs + frozenMs(new Date(c.openTime).getTime());
        evalNote = `Entry zone triggered at ${candleIso}`;
      }

      if (sig.direction === 'BUY') {
        const fav = (high - entryMid) / risk;
        const adv = (entryMid - low) / risk;
        if (fav > maxFavorable) maxFavorable = fav;
        if (adv > maxAdverse) maxAdverse = adv;

        const hitSl = low <= sl;
        const hitEntryBe = low <= entryMid;
        const hitTp1 = high >= tp1;
        const hitTp2 = tp2 !== null && high >= tp2;
        const hitTp3 = tp3 !== null && high >= tp3;

        if (!fullTpPolicy && hitSl && (hitTp1 || hitTp2 || hitTp3) && nextStatus === 'active') {
          nextStatus = 'outcome_uncertain';
          evalNote = 'Both SL and TP bounds were touched within the same OHLC candle without tick-level order.';
          break;
        }

        if (nextStatus === 'be_active' && hitEntryBe) {
          const prev = nextStatus;
          realizedR = 0;
          nextStatus = 'break_even';
          evalNote = `Break Even (+0.5R) protected entry — closed as BREAK EVEN (0R) at ${candleIso}. Monitoring only (not broker API execution).`;
          queueMilestone('BE_CLOSED', prev, nextStatus, evalNote, entryMid, entryMid);
          break;
        }

        if (beActive && hitEntryBe && nextStatus === 'tp1_reached') {
          realizedR = 0;
          nextStatus = 'break_even';
          evalNote = `Break Even exit at entry after a TP milestone — closed as BREAK EVEN (0R) at ${candleIso}. No partial profit is credited: no partial close is executed (monitoring only).`;
          break;
        }

        if (ladderPolicy && nextStatus === 'tp2_reached' && low <= tp1) {
          realizedR = Number((0.5 * tp1R + 0.3 * (tp2R ?? 1.8) + 0.2 * tp1R).toFixed(4));
          nextStatus = 'closed';
          evalNote = `TP1+TP2 partials locked; remainder stopped at TP1 level (weighted) at ${candleIso}.`;
          queueMilestone('BE_CLOSED', 'tp2_reached', nextStatus, evalNote, tp1, tp1);
          break;
        }

        if (beActive && hitEntryBe && nextStatus === 'tp2_reached' && tp2 !== null) {
          realizedR = 0;
          nextStatus = 'break_even';
          evalNote = `Break Even exit at entry after a TP milestone — closed as BREAK EVEN (0R) at ${candleIso}. No partial profit is credited: no partial close is executed (monitoring only).`;
          break;
        }

        if (hitSl) {
          const prev = nextStatus;
          if (nextStatus === 'tp2_reached' && tp2 !== null) {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even exit at entry after a TP milestone — closed as BREAK EVEN (0R) at ${candleIso}. No partial profit is credited: no partial close is executed (monitoring only).`;
          } else if (nextStatus === 'tp1_reached') {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even exit at entry after a TP milestone — closed as BREAK EVEN (0R) at ${candleIso}. No partial profit is credited: no partial close is executed (monitoring only).`;
          } else if (beActive) {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even protected entry (0R) at ${candleIso}`;
            queueMilestone('BE_CLOSED', prev, nextStatus, evalNote, entryMid, entryMid);
          } else {
            nextStatus = 'sl_reached';
            realizedR = -1.0;
            evalNote = `Stop Loss reached at candle ${candleIso}`;
            queueMilestone('SL_HIT', prev, nextStatus, evalNote, sl, null);
          }
          break;
        }

        if (hitTp3 && tp3 !== null && !tp3Hit && (!partialPolicy || ladderPolicy) && !fullTpPolicy) {
          const prev = nextStatus;
          if (!beActive) {
            beActive = true;
            if (!beActivatedAt) beActivatedAt = candleIso;
          }
          if (!tp1Hit) {
            tp1Hit = true;
            queueMilestone('TP1_HIT', prev, 'tp1_reached', `TP1 reached at candle ${candleIso}`, tp1, entryMid);
          }
          if (!tp2Hit && tp2 !== null) {
            tp2Hit = true;
            queueMilestone('TP2_HIT', prev, 'tp2_reached', `TP2 reached at candle ${candleIso}`, tp2, entryMid);
          }
          tp3Hit = true;
          nextStatus = 'tp3_reached';
          realizedR = Number(((tp3 - entryMid) / risk).toFixed(2));
          evalNote = `TP3 reached at candle ${candleIso}`;
          queueMilestone('TP3_HIT', prev, nextStatus, evalNote, tp3, entryMid);
          break;
        } else if (!fullTpPolicy && (hitTp2 || (partialPolicy && !ladderPolicy && hitTp3)) && tp2 !== null && !tp2Hit && nextStatus !== 'tp2_reached') {
          const prev = nextStatus;
          if (!beActive) {
            beActive = true;
            if (!beActivatedAt) beActivatedAt = candleIso;
          }
          if (!tp1Hit) {
            tp1Hit = true;
            queueMilestone('TP1_HIT', prev, 'tp1_reached', `TP1 reached at candle ${candleIso}`, tp1, entryMid);
          }
          tp2Hit = true;
          nextStatus = 'tp2_reached';
          realizedR = Number(((tp2 - entryMid) / risk).toFixed(2));
          evalNote = `TP2 reached at candle ${candleIso}`;
          queueMilestone('TP2_HIT', prev, nextStatus, evalNote, tp2, entryMid);
        } else if (hitTp1 && !tp1Hit && (nextStatus === 'active' || nextStatus === 'be_active')) {
          const prev = nextStatus;
          if (!beActive) {
            beActive = true;
            if (!beActivatedAt) beActivatedAt = candleIso;
          }
          tp1Hit = true;
          nextStatus = 'tp1_reached';
          realizedR = Number(((tp1 - entryMid) / risk).toFixed(2));
          evalNote = `TP1 reached at candle ${candleIso}`;
          queueMilestone('TP1_HIT', prev, nextStatus, evalNote, tp1, entryMid);
        }
      } else {
        const fav = (entryMid - low) / risk;
        const adv = (high - entryMid) / risk;
        if (fav > maxFavorable) maxFavorable = fav;
        if (adv > maxAdverse) maxAdverse = adv;

        const hitSl = high >= sl;
        const hitEntryBe = high >= entryMid;
        const hitTp1 = low <= tp1;
        const hitTp2 = tp2 !== null && low <= tp2;
        const hitTp3 = tp3 !== null && low <= tp3;

        if (!fullTpPolicy && hitSl && (hitTp1 || hitTp2 || hitTp3) && nextStatus === 'active') {
          nextStatus = 'outcome_uncertain';
          evalNote = 'Both SL and TP bounds were touched within the same OHLC candle without tick-level order.';
          break;
        }

        if (nextStatus === 'be_active' && hitEntryBe) {
          const prev = nextStatus;
          realizedR = 0;
          nextStatus = 'break_even';
          evalNote = `Break Even (+0.5R) protected entry — closed as BREAK EVEN (0R) at ${candleIso}. Monitoring only (not broker API execution).`;
          queueMilestone('BE_CLOSED', prev, nextStatus, evalNote, entryMid, entryMid);
          break;
        }

        if (beActive && hitEntryBe && nextStatus === 'tp1_reached') {
          realizedR = 0;
          nextStatus = 'break_even';
          evalNote = `Break Even exit at entry after a TP milestone — closed as BREAK EVEN (0R) at ${candleIso}. No partial profit is credited: no partial close is executed (monitoring only).`;
          break;
        }

        if (ladderPolicy && nextStatus === 'tp2_reached' && high >= tp1) {
          realizedR = Number((0.5 * tp1R + 0.3 * (tp2R ?? 1.8) + 0.2 * tp1R).toFixed(4));
          nextStatus = 'closed';
          evalNote = `TP1+TP2 partials locked; remainder stopped at TP1 level (weighted) at ${candleIso}.`;
          queueMilestone('BE_CLOSED', 'tp2_reached', nextStatus, evalNote, tp1, tp1);
          break;
        }

        if (beActive && hitEntryBe && nextStatus === 'tp2_reached' && tp2 !== null) {
          realizedR = 0;
          nextStatus = 'break_even';
          evalNote = `Break Even exit at entry after a TP milestone — closed as BREAK EVEN (0R) at ${candleIso}. No partial profit is credited: no partial close is executed (monitoring only).`;
          break;
        }

        if (hitSl) {
          const prev = nextStatus;
          if (nextStatus === 'tp2_reached' && tp2 !== null) {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even exit at entry after a TP milestone — closed as BREAK EVEN (0R) at ${candleIso}. No partial profit is credited: no partial close is executed (monitoring only).`;
          } else if (nextStatus === 'tp1_reached') {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even exit at entry after a TP milestone — closed as BREAK EVEN (0R) at ${candleIso}. No partial profit is credited: no partial close is executed (monitoring only).`;
          } else if (beActive) {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even protected entry (0R) at ${candleIso}`;
            queueMilestone('BE_CLOSED', prev, nextStatus, evalNote, entryMid, entryMid);
          } else {
            nextStatus = 'sl_reached';
            realizedR = -1.0;
            evalNote = `Stop Loss reached at candle ${candleIso}`;
            queueMilestone('SL_HIT', prev, nextStatus, evalNote, sl, null);
          }
          break;
        }

        if (hitTp3 && tp3 !== null && !tp3Hit && (!partialPolicy || ladderPolicy) && !fullTpPolicy) {
          const prev = nextStatus;
          if (!beActive) {
            beActive = true;
            if (!beActivatedAt) beActivatedAt = candleIso;
          }
          if (!tp1Hit) {
            tp1Hit = true;
            queueMilestone('TP1_HIT', prev, 'tp1_reached', `TP1 reached at candle ${candleIso}`, tp1, entryMid);
          }
          if (!tp2Hit && tp2 !== null) {
            tp2Hit = true;
            queueMilestone('TP2_HIT', prev, 'tp2_reached', `TP2 reached at candle ${candleIso}`, tp2, entryMid);
          }
          tp3Hit = true;
          nextStatus = 'tp3_reached';
          realizedR = Number(((entryMid - tp3) / risk).toFixed(2));
          evalNote = `TP3 reached at candle ${candleIso}`;
          queueMilestone('TP3_HIT', prev, nextStatus, evalNote, tp3, entryMid);
          break;
        } else if (!fullTpPolicy && (hitTp2 || (partialPolicy && !ladderPolicy && hitTp3)) && tp2 !== null && !tp2Hit && nextStatus !== 'tp2_reached') {
          const prev = nextStatus;
          if (!beActive) {
            beActive = true;
            if (!beActivatedAt) beActivatedAt = candleIso;
          }
          if (!tp1Hit) {
            tp1Hit = true;
            queueMilestone('TP1_HIT', prev, 'tp1_reached', `TP1 reached at candle ${candleIso}`, tp1, entryMid);
          }
          tp2Hit = true;
          nextStatus = 'tp2_reached';
          realizedR = Number(((entryMid - tp2) / risk).toFixed(2));
          evalNote = `TP2 reached at candle ${candleIso}`;
          queueMilestone('TP2_HIT', prev, nextStatus, evalNote, tp2, entryMid);
        } else if (hitTp1 && !tp1Hit && (nextStatus === 'active' || nextStatus === 'be_active')) {
          const prev = nextStatus;
          if (!beActive) {
            beActive = true;
            if (!beActivatedAt) beActivatedAt = candleIso;
          }
          tp1Hit = true;
          nextStatus = 'tp1_reached';
          realizedR = Number(((entryMid - tp1) / risk).toFixed(2));
          evalNote = `TP1 reached at candle ${candleIso}`;
          queueMilestone('TP1_HIT', prev, nextStatus, evalNote, tp1, entryMid);
        }
      }
    }

    // Evaluate real-time spot price when fresh live quote is available and signal is still open
    const quote = liveQuotes.get(upperSym);
    const quoteIsLiveEligible =
      quote &&
      Number.isFinite(quote.price) &&
      quote.price > 0 &&
      (options?.liveQuotes !== undefined || quote.status === 'live');
    const stillOpenBeforeTerminal =
      [
        'pending_entry',
        'active',
        'be_active',
        'tp1_reached',
        'tp2_reached',
      ].includes(nextStatus) && !(fullTpPolicy && tp1Hit);
    const notExpiredYet = evalExpiresMs > now.getTime();

    if (quoteIsLiveEligible && stillOpenBeforeTerminal && quote && notExpiredYet) {
      const spot = quote.price;
      lastEvaluatedPrice = spot;
      const nowIso = now.toISOString();
      if (nextStatus === 'pending_entry') {
        if (spot >= Math.min(entryMin, entryMax) && spot <= Math.max(entryMin, entryMax)) {
          nextStatus = 'active';
          entryTriggeredAt = nowIso;
          effectiveExpiresMs = now.getTime() + maxDurationMs;
          evalExpiresMs = effectiveExpiresMs + frozenMs(now.getTime());
          evalNote = `Entry zone triggered by live spot (${spot}) from ${quote.source}`;
        }
      }

      if (nextStatus !== 'pending_entry') {
        if (sig.direction === 'BUY') {
          const fav = (spot - entryMid) / risk;
          const adv = (entryMid - spot) / risk;
          if (fav > maxFavorable) maxFavorable = fav;
          if (adv > maxAdverse) maxAdverse = adv;

          if (nextStatus === 'be_active' && spot <= entryMid) {
            const prev = nextStatus;
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Live spot (${spot}) returned to entry while BE active — BE CLOSED (0R).`;
            queueMilestone('BE_CLOSED', prev, nextStatus, evalNote, entryMid, entryMid);
          } else if (beActive && spot <= entryMid && nextStatus === 'tp1_reached') {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even exit at entry after a TP milestone on live spot (${spot}) — 0R. No partial profit is credited: no partial close is executed (monitoring only).`;
          } else if (ladderPolicy && nextStatus === 'tp2_reached' && spot <= tp1) {
            realizedR = Number((0.5 * tp1R + 0.3 * (tp2R ?? 1.8) + 0.2 * tp1R).toFixed(4));
            nextStatus = 'closed';
            evalNote = `TP1+TP2 partials locked; remainder stopped at TP1 level on live spot (weighted).`;
            queueMilestone('BE_CLOSED', 'tp2_reached', nextStatus, evalNote, tp1, tp1);
          } else if (beActive && spot <= entryMid && nextStatus === 'tp2_reached' && tp2 !== null) {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even exit at entry after a TP milestone on live spot (${spot}) — 0R. No partial profit is credited: no partial close is executed (monitoring only).`;
          } else if (spot <= sl) {
            const prev = nextStatus;
            if (nextStatus === 'tp2_reached' && tp2 !== null) {
              realizedR = 0;
              nextStatus = 'break_even';
              evalNote = `Break Even exit at entry after a TP milestone on live spot (${spot}) — 0R. No partial profit is credited: no partial close is executed (monitoring only).`;
            } else if (nextStatus === 'tp1_reached') {
              realizedR = 0;
              nextStatus = 'break_even';
              evalNote = `Break Even exit at entry after a TP milestone on live spot (${spot}) — 0R. No partial profit is credited: no partial close is executed (monitoring only).`;
            } else if (beActive) {
              realizedR = 0;
              nextStatus = 'break_even';
              evalNote = `Break Even protected entry on live spot (${spot}) — 0R`;
              queueMilestone('BE_CLOSED', prev, nextStatus, evalNote, entryMid, entryMid);
            } else {
              nextStatus = 'sl_reached';
              realizedR = -1.0;
              evalNote = `Stop Loss hit on live spot (${spot}) from ${quote.source}`;
              queueMilestone('SL_HIT', prev, nextStatus, evalNote, sl, null);
            }
          } else if (tp3 !== null && spot >= tp3 && !tp3Hit && (!partialPolicy || ladderPolicy) && !fullTpPolicy) {
            const prev = nextStatus;
            if (!beActive) {
              beActive = true;
              if (!beActivatedAt) beActivatedAt = nowIso;
            }
            if (!tp1Hit) {
              tp1Hit = true;
              queueMilestone('TP1_HIT', prev, 'tp1_reached', `TP1 hit on live spot (${spot}) from ${quote.source}`, tp1, entryMid);
            }
            if (!tp2Hit && tp2 !== null) {
              tp2Hit = true;
              queueMilestone('TP2_HIT', prev, 'tp2_reached', `TP2 hit on live spot (${spot}) from ${quote.source}`, tp2, entryMid);
            }
            tp3Hit = true;
            nextStatus = 'tp3_reached';
            realizedR = Number(((tp3 - entryMid) / risk).toFixed(2));
            evalNote = `TP3 hit on live spot (${spot}) from ${quote.source}`;
            queueMilestone('TP3_HIT', prev, nextStatus, evalNote, tp3, entryMid);
          } else if (!fullTpPolicy && tp2 !== null && ((spot >= tp2) || (partialPolicy && !ladderPolicy && tp3 !== null && spot >= tp3)) && !tp2Hit && nextStatus !== 'tp2_reached') {
            const prev = nextStatus;
            if (!beActive) {
              beActive = true;
              if (!beActivatedAt) beActivatedAt = nowIso;
            }
            if (!tp1Hit) {
              tp1Hit = true;
              queueMilestone('TP1_HIT', prev, 'tp1_reached', `TP1 hit on live spot (${spot}) from ${quote.source}`, tp1, entryMid);
            }
            tp2Hit = true;
            nextStatus = 'tp2_reached';
            realizedR = Number(((tp2 - entryMid) / risk).toFixed(2));
            evalNote = `TP2 hit on live spot (${spot}) from ${quote.source}`;
            queueMilestone('TP2_HIT', prev, nextStatus, evalNote, tp2, entryMid);
          } else if (spot >= tp1 && !tp1Hit && (nextStatus === 'active' || nextStatus === 'be_active')) {
            const prev = nextStatus;
            if (!beActive) {
              beActive = true;
              if (!beActivatedAt) beActivatedAt = nowIso;
            }
            tp1Hit = true;
            nextStatus = 'tp1_reached';
            realizedR = Number(((tp1 - entryMid) / risk).toFixed(2));
            evalNote = `TP1 hit on live spot (${spot}) from ${quote.source}`;
            queueMilestone('TP1_HIT', prev, nextStatus, evalNote, tp1, entryMid);
          }
        } else {
          const fav = (entryMid - spot) / risk;
          const adv = (spot - entryMid) / risk;
          if (fav > maxFavorable) maxFavorable = fav;
          if (adv > maxAdverse) maxAdverse = adv;

          if (nextStatus === 'be_active' && spot >= entryMid) {
            const prev = nextStatus;
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Live spot (${spot}) returned to entry while BE active — BE CLOSED (0R).`;
            queueMilestone('BE_CLOSED', prev, nextStatus, evalNote, entryMid, entryMid);
          } else if (beActive && spot >= entryMid && nextStatus === 'tp1_reached') {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even exit at entry after a TP milestone on live spot (${spot}) — 0R. No partial profit is credited: no partial close is executed (monitoring only).`;
          } else if (ladderPolicy && nextStatus === 'tp2_reached' && spot >= tp1) {
            realizedR = Number((0.5 * tp1R + 0.3 * (tp2R ?? 1.8) + 0.2 * tp1R).toFixed(4));
            nextStatus = 'closed';
            evalNote = `TP1+TP2 partials locked; remainder stopped at TP1 level on live spot (weighted).`;
            queueMilestone('BE_CLOSED', 'tp2_reached', nextStatus, evalNote, tp1, tp1);
          } else if (beActive && spot >= entryMid && nextStatus === 'tp2_reached' && tp2 !== null) {
            realizedR = 0;
            nextStatus = 'break_even';
            evalNote = `Break Even exit at entry after a TP milestone on live spot (${spot}) — 0R. No partial profit is credited: no partial close is executed (monitoring only).`;
          } else if (spot >= sl) {
            const prev = nextStatus;
            if (nextStatus === 'tp2_reached' && tp2 !== null) {
              realizedR = 0;
              nextStatus = 'break_even';
              evalNote = `Break Even exit at entry after a TP milestone on live spot (${spot}) — 0R. No partial profit is credited: no partial close is executed (monitoring only).`;
            } else if (nextStatus === 'tp1_reached') {
              realizedR = 0;
              nextStatus = 'break_even';
              evalNote = `Break Even exit at entry after a TP milestone on live spot (${spot}) — 0R. No partial profit is credited: no partial close is executed (monitoring only).`;
            } else if (beActive) {
              realizedR = 0;
              nextStatus = 'break_even';
              evalNote = `Break Even protected entry on live spot (${spot}) — 0R`;
              queueMilestone('BE_CLOSED', prev, nextStatus, evalNote, entryMid, entryMid);
            } else {
              nextStatus = 'sl_reached';
              realizedR = -1.0;
              evalNote = `Stop Loss hit on live spot (${spot}) from ${quote.source}`;
              queueMilestone('SL_HIT', prev, nextStatus, evalNote, sl, null);
            }
          } else if (tp3 !== null && spot <= tp3 && !tp3Hit && (!partialPolicy || ladderPolicy) && !fullTpPolicy) {
            const prev = nextStatus;
            if (!beActive) {
              beActive = true;
              if (!beActivatedAt) beActivatedAt = nowIso;
            }
            if (!tp1Hit) {
              tp1Hit = true;
              queueMilestone('TP1_HIT', prev, 'tp1_reached', `TP1 hit on live spot (${spot}) from ${quote.source}`, tp1, entryMid);
            }
            if (!tp2Hit && tp2 !== null) {
              tp2Hit = true;
              queueMilestone('TP2_HIT', prev, 'tp2_reached', `TP2 hit on live spot (${spot}) from ${quote.source}`, tp2, entryMid);
            }
            tp3Hit = true;
            nextStatus = 'tp3_reached';
            realizedR = Number(((entryMid - tp3) / risk).toFixed(2));
            evalNote = `TP3 hit on live spot (${spot}) from ${quote.source}`;
            queueMilestone('TP3_HIT', prev, nextStatus, evalNote, tp3, entryMid);
          } else if (!fullTpPolicy && tp2 !== null && ((spot <= tp2) || (partialPolicy && !ladderPolicy && tp3 !== null && spot <= tp3)) && !tp2Hit && nextStatus !== 'tp2_reached') {
            const prev = nextStatus;
            if (!beActive) {
              beActive = true;
              if (!beActivatedAt) beActivatedAt = nowIso;
            }
            if (!tp1Hit) {
              tp1Hit = true;
              queueMilestone('TP1_HIT', prev, 'tp1_reached', `TP1 hit on live spot (${spot}) from ${quote.source}`, tp1, entryMid);
            }
            tp2Hit = true;
            nextStatus = 'tp2_reached';
            realizedR = Number(((entryMid - tp2) / risk).toFixed(2));
            evalNote = `TP2 hit on live spot (${spot}) from ${quote.source}`;
            queueMilestone('TP2_HIT', prev, nextStatus, evalNote, tp2, entryMid);
          } else if (spot <= tp1 && !tp1Hit && (nextStatus === 'active' || nextStatus === 'be_active')) {
            const prev = nextStatus;
            if (!beActive) {
              beActive = true;
              if (!beActivatedAt) beActivatedAt = nowIso;
            }
            tp1Hit = true;
            nextStatus = 'tp1_reached';
            realizedR = Number(((entryMid - tp1) / risk).toFixed(2));
            evalNote = `TP1 hit on live spot (${spot}) from ${quote.source}`;
            queueMilestone('TP1_HIT', prev, nextStatus, evalNote, tp1, entryMid);
          }
        }
      }
    }

    if (ladderPolicy && tp1Hit && nextStatus === 'break_even') {
      nextStatus = 'closed';
      realizedR = Number((0.5 * tp1R).toFixed(4));
      remainderBeClosed = true;
      evalNote = `TP1 partial 50% locked (+${(0.5 * tp1R).toFixed(2)}R weighted); remainder closed at entry break-even.`;
    } else if (ladderPolicy && nextStatus === 'tp3_reached') {
      realizedR = Number((0.5 * tp1R + 0.3 * (tp2R ?? 1.8) + 0.2 * (tp3 !== null ? Math.abs(tp3 - entryMid) / risk : 2.5)).toFixed(4));
      evalNote = `TP3 reached: 50% TP1 + 30% TP2 + 20% TP3 (${realizedR.toFixed(2)}R weighted).`;
    } else if (ladderPolicy && tp2Hit && nextStatus === 'tp2_reached') {
      realizedR = Number((0.5 * tp1R + 0.3 * (tp2R ?? 1.8)).toFixed(4));
      evalNote = `TP2 partial 30% locked; SL remainder pindah ke TP1 (locked ${realizedR.toFixed(2)}R weighted).`;
    } else if (ladderPolicy && tp1Hit && nextStatus === 'tp1_reached') {
      realizedR = Number((0.5 * tp1R).toFixed(4));
      evalNote = `TP1 partial 50% locked; SL remainder pindah ke entry (locked +${(0.5 * tp1R).toFixed(2)}R weighted).`;
    } else if (partialPolicy && tp1Hit && nextStatus === 'break_even') {
      nextStatus = 'closed';
      realizedR = Number(partialTp1CreditR.toFixed(4));
      remainderBeClosed = true;
      evalNote = `TP1 partial 50% realized (+${partialTp1CreditR.toFixed(2)}R); remainder closed at break-even.`;
    } else if (partialPolicy && tp1Hit && nextStatus === 'tp2_reached' && tp2R !== null) {
      realizedR = Number((partialTp1CreditR + (1 - SIGNAL_TP1_PARTIAL_FRACTION) * tp2R).toFixed(4));
      evalNote = `TP1 partial 50% realized; remainder closed at TP2 final target (+${realizedR.toFixed(2)}R blended).`;
    } else if (partialPolicy && tp1Hit && nextStatus === 'tp1_reached') {
      realizedR = Number(partialTp1CreditR.toFixed(4));
    }

    if (fullTpPolicy) beActive = false; // 1:1 full close has no BE arm

    // Strict max signal duration expiry (90m breakout, 4h XAU/USD, 6h BTC/USD)
    const isAlreadyTerminal =
      (partialPolicy && !ladderPolicy && nextStatus === 'tp2_reached') ||
      (fullTpPolicy && nextStatus === 'tp1_reached') || [
      'tp3_reached',
      'sl_reached',
      'break_even',
      'outcome_uncertain',
      'expired',
      'invalidated',
      'cancelled',
      'closed',
    ].includes(nextStatus);

    if (!isAlreadyTerminal && evalExpiresMs <= now.getTime()) {
      const prev = nextStatus;
      if (ladderPolicy) {
        const remainderPrice = lastEvaluatedPrice ?? entryMid;
        const signedRemainderR = sig.direction === 'BUY' ? (remainderPrice - entryMid) / risk : (entryMid - remainderPrice) / risk;
        const floorR = tp2Hit ? tp1R : tp1Hit ? 0 : -1;
        const capR = tp2Hit ? (tp3 !== null ? Math.abs(tp3 - entryMid) / risk : 2.5) : tp1Hit ? (tp2R ?? 1.8) : tp1R;
        const clamped = Math.max(floorR, Math.min(capR, signedRemainderR));
        const lockedR = (tp1Hit ? 0.5 * tp1R : 0) + (tp2Hit ? 0.3 * (tp2R ?? 1.8) : 0);
        const remFrac = tp2Hit ? 0.2 : tp1Hit ? 0.5 : 1;
        nextStatus = 'closed';
        realizedR = Number((lockedR + remFrac * clamped).toFixed(4));
        evalNote = `Max duration 240 menit: sisa posisi ditutup di harga terakhir (${realizedR.toFixed(2)}R weighted).`;
        queueMilestone('EXPIRED', prev, nextStatus, evalNote, remainderPrice, tp2Hit ? tp1 : entryMid);
      } else if (partialPolicy && tp1Hit) {
        const remainderPrice = lastEvaluatedPrice ?? entryMid;
        const signedRemainderR =
          sig.direction === 'BUY' ? (remainderPrice - entryMid) / risk : (entryMid - remainderPrice) / risk;
        const clampedRemainderR = Math.max(-1, Math.min(tp2R ?? 1.5, signedRemainderR));
        nextStatus = 'closed';
        realizedR = Number(
          (partialTp1CreditR + (1 - SIGNAL_TP1_PARTIAL_FRACTION) * clampedRemainderR).toFixed(4)
        );
        evalNote = `TP1 partial 50% realized; remainder closed at max-duration expiry (${realizedR.toFixed(2)}R blended).`;
        queueMilestone('EXPIRED', prev, nextStatus, evalNote, remainderPrice, entryMid);
      } else {
      nextStatus = 'expired';
      // Preserve a TP milestone already recorded: wiping realizedR to 0
      // erased the fact that TP1/TP2 was hit before expiry. The signal
      // still counts as EXPIRED (excluded from WR/P&L), but the record
      // keeps the milestone R it actually reached.
      if (tp2Hit || tp1Hit) {
        // Direction-aware milestone R, mirroring the TP-hit branches:
        // BUY credits (tp - entry)/risk, SELL credits (entry - tp)/risk.
        const level = tp2Hit && tp2 !== null ? tp2 : tp1;
        const signed = sig.direction === 'BUY' ? level - entryMid : entryMid - level;
        realizedR = Number((signed / risk).toFixed(2));
      } else {
        realizedR = 0;
      }
      evalNote = `Signal exceeded max duration (${Math.round(maxDurationMs / 60000)} menit) without completing target — marked EXPIRED (not counted as WIN/LOSS; milestone R preserved for record).`;
      queueMilestone('EXPIRED', prev, nextStatus, evalNote, entryMid, null);
      }
    }

    const isTerminal =
      (partialPolicy && !ladderPolicy && nextStatus === 'tp2_reached') ||
      (fullTpPolicy && nextStatus === 'tp1_reached') || [
      'tp3_reached',
      'sl_reached',
      'break_even',
      'outcome_uncertain',
      'expired',
      'invalidated',
      'cancelled',
      'closed',
    ].includes(nextStatus);

    const effectiveEntryMs = entryTriggeredAt ? Date.parse(entryTriggeredAt) : publishedAtMs;
    const durationAnchorMs = Number.isFinite(effectiveEntryMs) ? effectiveEntryMs : publishedAtMs;
    const durationMinutes = Math.max(1, Math.round((now.getTime() - durationAnchorMs) / 60000));
    const beStateChanged = beActive !== Boolean(existingInd.beActive);
    const tpStateChanged =
      tp1Hit !== Boolean(existingInd.tp1Hit) ||
      tp2Hit !== Boolean(existingInd.tp2Hit) ||
      tp3Hit !== Boolean(existingInd.tp3Hit);
    const entryTriggerChanged = entryTriggeredAt !== (existingInd.entryTriggeredAt ?? null);

    if (
      nextStatus !== sig.status ||
      beStateChanged ||
      tpStateChanged ||
      pendingMilestones.length > 0 ||
      entryTriggerChanged ||
      Math.abs(maxFavorable - Number(sig.mfeR || 0)) > 0.05 ||
      (isTerminal && !sig.closedAt)
    ) {
      const updatedInd = {
        ...existingInd,
        ...(ladderPolicy
          ? {
              exitPolicy: existingInd.exitPolicy,
              partialTp1Fraction: SIGNAL_TP_LADDER_FRACTIONS.tp1,
              partialTp1RealizedR: tp1Hit ? Number((0.5 * tp1R).toFixed(4)) : null,
              finalTarget: 'TP3',
            }
          : partialPolicy
          ? {
              exitPolicy: SIGNAL_EXIT_POLICY,
              partialTp1Fraction: SIGNAL_TP1_PARTIAL_FRACTION,
              partialTp1RealizedR: tp1Hit ? Number(partialTp1CreditR.toFixed(4)) : null,
              finalTarget: 'TP2',
            }
          : {}),
        beActive,
        beActivatedAt,
        tp1Hit,
        tp2Hit,
        tp3Hit,
        notifiedMilestones: Array.from(notifiedSet),
        entryTriggeredAt,
        bePrice: entryMid,
        initialStopLoss: existingInd.initialStopLoss ?? sl,
        effectiveStopLoss: ladderPolicy && tp2Hit
          ? tp1
          : beActive
          ? sig.direction === 'BUY'
            ? Math.max(sl, entryMid)
            : Math.min(sl, entryMid)
          : sl,
      };

      let settledExitPrice: number | null = null;
      if (fullTpPolicy && nextStatus === 'tp1_reached') {
        settledExitPrice = tp1;
      } else if (nextStatus === 'tp3_reached' && tp3 !== null) {
        settledExitPrice = tp3;
      } else if (nextStatus === 'sl_reached') {
        settledExitPrice = sl;
      } else if (nextStatus === 'break_even') {
        settledExitPrice = entryMid;
      } else if (nextStatus === 'closed') {
        if (evalNote?.includes('TP2') && tp2 !== null) {
          settledExitPrice = tp2;
        } else if (evalNote?.includes('TP1')) {
          settledExitPrice = tp1;
        } else if (realizedR !== null) {
          settledExitPrice =
            sig.direction === 'BUY' ? entryMid + realizedR * risk : entryMid - realizedR * risk;
        }
      }

      let settledRealizedPips: number | null = null;
      let settledRealizedPoints: number | null = null;
      if (ladderPolicy && (nextStatus === 'closed' || nextStatus === 'tp3_reached')) {
        const remainderExit = nextStatus === 'tp3_reached' && tp3 !== null ? tp3
          : tp2Hit ? tp1
          : remainderBeClosed ? entryMid
          : lastEvaluatedPrice ?? entryMid;
        const wExit = (tp1Hit ? SIGNAL_TP_LADDER_FRACTIONS.tp1 * tp1 : 0)
          + (tp2Hit && tp2 !== null ? SIGNAL_TP_LADDER_FRACTIONS.tp2 * tp2 : 0)
          + (tp2Hit ? SIGNAL_TP_LADDER_FRACTIONS.tp3 : tp1Hit ? 0.5 : 1) * remainderExit;
        settledExitPrice = wExit;
        const mv = calcOutcomePipsPct(wExit);
        if (mv) { settledRealizedPips = mv.pips; settledRealizedPoints = mv.points; }
      } else if (partialPolicy && tp1Hit && (nextStatus === 'closed' || nextStatus === 'tp2_reached')) {
        const remainderExit =
          nextStatus === 'tp2_reached' && tp2 !== null
            ? tp2
            : remainderBeClosed
            ? entryMid
            : lastEvaluatedPrice ?? entryMid;
        settledExitPrice =
          SIGNAL_TP1_PARTIAL_FRACTION * tp1 + (1 - SIGNAL_TP1_PARTIAL_FRACTION) * remainderExit;
        const partialMv = calcOutcomePipsPct(tp1);
        const remainderMv = calcOutcomePipsPct(remainderExit);
        if (partialMv && remainderMv) {
          settledRealizedPips = Number(
            (SIGNAL_TP1_PARTIAL_FRACTION * partialMv.pips +
              (1 - SIGNAL_TP1_PARTIAL_FRACTION) * remainderMv.pips).toFixed(2)
          );
          settledRealizedPoints = Number(
            (SIGNAL_TP1_PARTIAL_FRACTION * partialMv.points +
              (1 - SIGNAL_TP1_PARTIAL_FRACTION) * remainderMv.points).toFixed(2)
          );
        }
      } else if (nextStatus === 'break_even') {
        settledRealizedPips = 0;
        settledRealizedPoints = 0;
      } else if (settledExitPrice !== null) {
        const mv = calcOutcomePipsPct(settledExitPrice);
        if (mv) {
          settledRealizedPips = mv.pips;
          settledRealizedPoints = mv.points;
        }
      }

      await db
        .update(tradingSignals)
        .set({
          status: nextStatus,
          expiresAt: new Date(effectiveExpiresMs),
          mfeR: maxFavorable.toFixed(4),
          maeR: maxAdverse.toFixed(4),
          realizedR: realizedR !== null ? realizedR.toFixed(4) : sig.realizedR,
          realizedPips:
            settledRealizedPips !== null ? settledRealizedPips.toFixed(2) : sig.realizedPips,
          realizedPoints:
            settledRealizedPoints !== null ? settledRealizedPoints.toFixed(2) : sig.realizedPoints,
          exitPrice:
            settledExitPrice !== null
              ? settledExitPrice.toFixed(Math.min(6, Math.max(2, decimals)))
              : sig.exitPrice,
          pnlUnit: settledRealizedPips !== null ? pipUnit : sig.pnlUnit,
          durationMinutes,
          closedAt: isTerminal ? sig.closedAt || now : sig.closedAt,
          evaluationNotes: evalNote || sig.evaluationNotes,
          indicatorsJson: updatedInd,
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, sig.id));

      // Every break-even exit is a Break Even protection close: guarantee the
      // BE_CLOSED milestone is recorded exactly once, including exits from
      // tp1/tp2_reached states (BE armed at TP1), whose branches do not queue
      // it themselves. queueMilestone dedupes via notifiedSet.
      if ((nextStatus === 'break_even' || remainderBeClosed) && beActive) {
        queueMilestone(
          'BE_CLOSED',
          sig.status,
          nextStatus,
          evalNote || 'Break Even exit at entry (0R).',
          entryMid,
          entryMid
        );
      }

      if (pendingMilestones.length > 0) {
        for (const ev of pendingMilestones) {
          const rawPipPct = calcOutcomePipsPct(ev.levelPrice);
          const pipPct =
            partialPolicy && rawPipPct && ev.milestoneKey === 'TP1_HIT'
              ? {
                  pips: Number((SIGNAL_TP1_PARTIAL_FRACTION * rawPipPct.pips).toFixed(1)),
                  points: Number((SIGNAL_TP1_PARTIAL_FRACTION * rawPipPct.points).toFixed(1)),
                  pnlPct: Number((SIGNAL_TP1_PARTIAL_FRACTION * rawPipPct.pnlPct).toFixed(2)),
                }
              : partialPolicy && ev.milestoneKey === 'BE_CLOSED'
              ? calcOutcomePipsPct(tp1)
                ? {
                    pips: Number((SIGNAL_TP1_PARTIAL_FRACTION * calcOutcomePipsPct(tp1)!.pips).toFixed(1)),
                    points: Number((SIGNAL_TP1_PARTIAL_FRACTION * calcOutcomePipsPct(tp1)!.points).toFixed(1)),
                    pnlPct: Number((SIGNAL_TP1_PARTIAL_FRACTION * calcOutcomePipsPct(tp1)!.pnlPct).toFixed(2)),
                  }
                : rawPipPct
              : partialPolicy && ev.milestoneKey === 'TP2_HIT' && settledRealizedPips !== null
              ? {
                  pips: settledRealizedPips,
                  points: settledRealizedPoints ?? rawPipPct?.points ?? 0,
                  pnlPct: rawPipPct
                    ? Number(
                        (SIGNAL_TP1_PARTIAL_FRACTION * (calcOutcomePipsPct(tp1)?.pnlPct ?? 0) +
                          (1 - SIGNAL_TP1_PARTIAL_FRACTION) * rawPipPct.pnlPct).toFixed(2)
                      )
                    : 0,
                }
              : rawPipPct;
          await db.insert(signalHistory).values({
            signalId: sig.id,
            previousStatus: ev.previousStatus,
            newStatus: ev.newStatus,
            changeNote: ev.note,
            snapshotJson: {
              milestoneKey: ev.milestoneKey,
              instrument: sig.instrument,
              direction: sig.direction,
              timeframe: sig.timeframe,
              entryPrice: entryMid.toFixed(decimals),
              levelPrice: ev.levelPrice !== null ? ev.levelPrice.toFixed(decimals) : null,
              beLevel: ev.beLevel !== null ? ev.beLevel.toFixed(decimals) : null,
              pips: pipPct ? pipPct.pips : ev.milestoneKey === 'BE_CLOSED' ? 0 : null,
              points: pipPct ? pipPct.points : ev.milestoneKey === 'BE_CLOSED' ? 0 : null,
              pipUnit,
              pnlPct: pipPct ? pipPct.pnlPct : ev.milestoneKey === 'BE_CLOSED' ? 0 : null,
              mfeR: maxFavorable,
              maeR: maxAdverse,
              realizedR,
              beActive,
              partialTp1: partialPolicy || ladderPolicy,
              exitPolicy: ladderPolicy
                ? existingInd.exitPolicy
                : partialPolicy
                ? SIGNAL_EXIT_POLICY
                : typeof existingInd.exitPolicy === 'string'
                ? existingInd.exitPolicy
                : null,
            },
          });
        }
      } else if (nextStatus !== sig.status) {
        await db.insert(signalHistory).values({
          signalId: sig.id,
          previousStatus: sig.status,
          newStatus: nextStatus,
          changeNote: evalNote || `Automated monitor transition to ${nextStatus}`,
          snapshotJson: { mfeR: maxFavorable, maeR: maxAdverse, realizedR, beActive },
        });
      }
      updated++;
    }
  }

  return { evaluated, updated };
}

const VALID_MILESTONE_KEYS = new Set<SignalMilestoneKey>([
  'TP1_HIT',
  'TP2_HIT',
  'TP3_HIT',
  'BE_ACTIVE',
  'SL_HIT',
  'BE_CLOSED',
  'EXPIRED',
]);

export async function getRecentSignalMilestoneEvents(options?: {
  limit?: number;
  sinceHours?: number;
}): Promise<SignalMilestoneEvent[]> {
  const sinceHours = options?.sinceHours ?? 48;
  const limit = Math.min(50, Math.max(1, options?.limit ?? 20));
  const sinceDate = new Date(Date.now() - sinceHours * 3600 * 1000);

  const rows = await db
    .select({
      historyId: signalHistory.id,
      signalId: signalHistory.signalId,
      createdAt: signalHistory.createdAt,
      snapshotJson: signalHistory.snapshotJson,
      instrument: tradingSignals.instrument,
      direction: tradingSignals.direction,
      timeframe: tradingSignals.timeframe,
      approvalStatus: tradingSignals.approvalStatus,
      minMembershipTier: tradingSignals.minMembershipTier,
      vipOnly: tradingSignals.vipOnly,
    })
    .from(signalHistory)
    .innerJoin(tradingSignals, eq(signalHistory.signalId, tradingSignals.id))
    .where(
      and(
        eq(tradingSignals.approvalStatus, 'approved'),
        gte(signalHistory.createdAt, sinceDate)
      )
    )
    .orderBy(desc(signalHistory.createdAt))
    .limit(limit * 3);

  const events: SignalMilestoneEvent[] = [];
  for (const r of rows) {
    const snap = (r.snapshotJson || {}) as Record<string, unknown>;
    const keyRaw = typeof snap.milestoneKey === 'string' ? snap.milestoneKey : '';
    if (!VALID_MILESTONE_KEYS.has(keyRaw as SignalMilestoneKey)) continue;
    const rawSnapUnit = typeof snap.pipUnit === 'string' ? snap.pipUnit : null;
    const primaryUnit = getPrimarySignalUnit(r.instrument);
    const snapUnitNorm = normalizeSignalUnit(rawSnapUnit, r.instrument);
    let evPips = typeof snap.pips === 'number' && Number.isFinite(snap.pips) ? snap.pips : null;
    if (evPips !== null && primaryUnit === 'pips' && snapUnitNorm === 'points') {
      const instSpec = resolveSymbolMarketSpec(r.instrument, null, process.env.SIGNAL_XAU_PIP_SIZE);
      evPips = convertPointsToPips(evPips, instSpec);
    }

    events.push({
      id: r.historyId,
      signalId: r.signalId,
      milestoneKey: keyRaw as SignalMilestoneKey,
      instrument: typeof snap.instrument === 'string' ? snap.instrument : r.instrument,
      direction: typeof snap.direction === 'string' ? snap.direction : r.direction,
      timeframe: typeof snap.timeframe === 'string' ? snap.timeframe : r.timeframe,
      entryPrice: typeof snap.entryPrice === 'string' ? snap.entryPrice : null,
      levelPrice: typeof snap.levelPrice === 'string' ? snap.levelPrice : null,
      beLevel: typeof snap.beLevel === 'string' ? snap.beLevel : null,
      pips: evPips,
      pipUnit: primaryUnit,
      pnlPct: typeof snap.pnlPct === 'number' && Number.isFinite(snap.pnlPct) ? snap.pnlPct : null,
      partialTp1: Boolean(snap.partialTp1),
      realizedR: typeof snap.realizedR === 'number' && Number.isFinite(snap.realizedR) ? snap.realizedR : null,
      minMembershipTier: r.minMembershipTier,
      vipOnly: r.vipOnly,
      createdAt: r.createdAt.toISOString(),
    });
    if (events.length >= limit) break;
  }

  return events;
}

function isActiveSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (s.closedAt) return false;
  return ['pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached'].includes(s.status);
}

function isBreakEvenSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (s.status === 'break_even') return true;
  if (s.status === 'closed' && s.realizedR !== null && Number(s.realizedR) === 0) return true;
  return false;
}

function isWinSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (isActiveSignal(s) || isBreakEvenSignal(s)) return false;
  if (s.status === 'tp3_reached') return true;
  if (['tp1_reached', 'tp2_reached'].includes(s.status) && Boolean(s.closedAt)) return true;
  if (s.status === 'closed' && s.realizedR !== null && Number(s.realizedR) > 0) return true;
  return false;
}

function isLossSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (isActiveSignal(s) || isBreakEvenSignal(s)) return false;
  if (s.status === 'sl_reached') return true;
  if (s.status === 'closed' && s.realizedR !== null && Number(s.realizedR) < 0) return true;
  return false;
}

function getWibWeekBounds(now = new Date(), tzOffsetHours = 7): { weekStart: Date; weekEnd: Date } {
  const localMs = now.getTime() + tzOffsetHours * 3600 * 1000;
  const local = new Date(localMs);
  const localDay = local.getUTCDay() || 7;
  const mondayLocalUtcMs =
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - (localDay - 1)) -
    tzOffsetHours * 3600 * 1000;
  const weekStart = new Date(mondayLocalUtcMs);
  const weekEnd = new Date(mondayLocalUtcMs + 7 * 24 * 3600 * 1000);
  return { weekStart, weekEnd };
}

export function getWibDayBounds(now = new Date(), tzOffsetHours = 7): { dayStart: Date; dayEnd: Date } {
  const localMs = now.getTime() + tzOffsetHours * 3600 * 1000;
  const local = new Date(localMs);
  const dayStartMs =
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) -
    tzOffsetHours * 3600 * 1000;
  return { dayStart: new Date(dayStartMs), dayEnd: new Date(dayStartMs + 24 * 3600 * 1000) };
}

export async function getSignalPerformanceMetrics(filters?: {
  instrument?: string;
  strategyCode?: string;
  timeframe?: string;
}) {
  const [all, instSpecs] = await Promise.all([
    db.select().from(tradingSignals).orderBy(desc(tradingSignals.publishedAt)),
    db
      .select({
        symbol: marketInstruments.symbol,
        decimals: marketInstruments.decimals,
        pointSize: marketInstruments.pointSize,
        tickSize: marketInstruments.tickSize,
        pipSize: marketInstruments.pipSize,
        contractSize: marketInstruments.contractSize,
      })
      .from(marketInstruments),
  ]);
  const specMap = new Map(instSpecs.map((i) => [i.symbol.toUpperCase(), i]));
  const { weekStart, weekEnd } = getWibWeekBounds(new Date(), 7);
  const weekStartMs = weekStart.getTime();
  const weekEndMs = weekEnd.getTime();
  const { dayStart, dayEnd } = getWibDayBounds(new Date(), 7);
  const dayStartMs = dayStart.getTime();
  const dayEndMs = dayEnd.getTime();

  const filtered = all.filter((s) => {
    if (s.approvalStatus === 'rejected') return false;
    if (s.instrument !== 'XAU/USD') return false;
    if (!['M5', 'M15'].includes(s.timeframe)) return false;
    if (filters?.instrument && s.instrument !== filters.instrument) return false;
    if (filters?.strategyCode && s.strategyCode !== filters.strategyCode) return false;
    if (filters?.timeframe && s.timeframe !== filters.timeframe) return false;
    return true;
  });

  const wins = filtered.filter(isWinSignal);
  const losses = filtered.filter(isLossSignal);
  const breakEvens = filtered.filter(isBreakEvenSignal);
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

  const byStrategy: Record<string, { total: number; wins: number; losses: number; breakEvens: number }> = {};
  const byInstrument: Record<string, { total: number; wins: number; losses: number; breakEvens: number }> = {};
  const pairAcc = new Map<
    string,
    {
      pair: string;
      total: number;
      closed: number;
      active: number;
      wins: number;
      losses: number;
      breakEvens: number;
      weeklyWins: number;
      weeklyLosses: number;
      weeklyBreakEvens: number;
      dailyWins: number;
      dailyLosses: number;
      dailyBreakEvens: number;
      grossWinR: number;
      grossLossR: number;
      netR: number;
      weeklyRealizedPips: number;
      dailyRealizedPips: number;
      netRealizedPips: number;
      hasUnavailableWeekly: boolean;
      hasUnavailableDaily: boolean;
      hasUnavailableTotal: boolean;
      pipUnit: SignalDisplayUnit;
      unitSet: Set<SignalDisplayUnit>;
      rows: Array<{
        isInCurrentWeek: boolean;
        isTodayWib: boolean;
        won: boolean;
        lost: boolean;
        be: boolean;
        pipUnit: SignalDisplayUnit;
        value: number | null;
        pointsValue: number | null;
      }>;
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
      breakEvens: number;
      grossWinR: number;
      grossLossR: number;
      netR: number;
      netPips: number;
      pipsCount: number;
      hasPipsData: boolean;
    }
  >();
  for (const tf of SIGNAL_TIMEFRAME_ORDER) {
    tfAcc.set(tf, {
      timeframe: tf,
      total: 0,
      closed: 0,
      active: 0,
      wins: 0,
      losses: 0,
      breakEvens: 0,
      grossWinR: 0,
      grossLossR: 0,
      netR: 0,
      netPips: 0,
      pipsCount: 0,
      hasPipsData: false,
    });
  }

  let weeklyWins = 0;
  let weeklyLosses = 0;
  let weeklyBreakEvenCount = 0;
  let dailyWins = 0;
  let dailyLosses = 0;
  let dailyBreakEvenCount = 0;
  let dailyNetPips = 0;
  let totalNetPips = 0;
  let totalPipsCount = 0;
  let cumPips = 0;
  let peakPips = 0;
  let maxDrawdownPips = 0;

  for (const s of [...filtered].reverse()) {
    const won = isWinSignal(s);
    const lost = isLossSignal(s);
    const be = isBreakEvenSignal(s);
    const open = isActiveSignal(s);
    const closedMs = s.closedAt ? new Date(s.closedAt).getTime() : NaN;
    const isInCurrentWeek =
      !open && Number.isFinite(closedMs) && closedMs >= weekStartMs && closedMs < weekEndMs;
    const isTodayWib =
      !open && Number.isFinite(closedMs) && closedMs >= dayStartMs && closedMs < dayEndMs;

    const r =
      s.realizedR !== null
        ? Number(s.realizedR)
        : won
        ? 1.5
        : lost
        ? -1
        : 0;

    const spec = specMap.get(s.instrument.toUpperCase()) ?? null;
    const isSettledOutcome = !open && (won || lost || be);
    const metrics = isSettledOutcome ? computeSignalLiveMetrics(s, null, spec, null) : null;
    const sigRealizedPips: number | null =
      metrics && metrics.realizedPips !== null && Number.isFinite(metrics.realizedPips)
        ? metrics.realizedPips
        : be
        ? 0
        : null;
    const sigRealizedPoints: number | null =
      metrics && metrics.realizedPoints !== null && Number.isFinite(metrics.realizedPoints)
        ? metrics.realizedPoints
        : be
        ? 0
        : null;
    const sigUnit: SignalDisplayUnit = metrics?.pipUnit ?? getPrimarySignalUnit(s.instrument);

    if (isInCurrentWeek) {
      if (won) weeklyWins++;
      else if (lost) weeklyLosses++;
      else if (be) weeklyBreakEvenCount++;
    }
    if (isTodayWib) {
      if (won) dailyWins++;
      else if (lost) dailyLosses++;
      else if (be) dailyBreakEvenCount++;
    }

    const stKey = s.strategyCode || 'manual';
    if (!byStrategy[stKey]) byStrategy[stKey] = { total: 0, wins: 0, losses: 0, breakEvens: 0 };
    byStrategy[stKey].total++;
    if (won) byStrategy[stKey].wins++;
    if (lost) byStrategy[stKey].losses++;
    if (be) byStrategy[stKey].breakEvens++;

    if (!byInstrument[s.instrument]) byInstrument[s.instrument] = { total: 0, wins: 0, losses: 0, breakEvens: 0 };
    byInstrument[s.instrument].total++;
    if (won) byInstrument[s.instrument].wins++;
    if (lost) byInstrument[s.instrument].losses++;
    if (be) byInstrument[s.instrument].breakEvens++;

    const pairRow = pairAcc.get(s.instrument) || {
      pair: s.instrument,
      total: 0,
      closed: 0,
      active: 0,
      wins: 0,
      losses: 0,
      breakEvens: 0,
      weeklyWins: 0,
      weeklyLosses: 0,
      weeklyBreakEvens: 0,
      dailyWins: 0,
      dailyLosses: 0,
      dailyBreakEvens: 0,
      grossWinR: 0,
      grossLossR: 0,
      netR: 0,
      weeklyRealizedPips: 0,
      dailyRealizedPips: 0,
      netRealizedPips: 0,
      hasUnavailableWeekly: false,
      hasUnavailableDaily: false,
      hasUnavailableTotal: false,
      pipUnit: getPrimarySignalUnit(s.instrument),
      unitSet: new Set<SignalDisplayUnit>(),
      rows: [],
    };
    pairRow.total++;
    if (open) pairRow.active++;
    else pairRow.closed++;
    if (won) {
      pairRow.wins++;
      pairRow.grossWinR += Math.max(0, r);
      pairRow.netR += r;
      if (isInCurrentWeek) pairRow.weeklyWins++;
      if (isTodayWib) pairRow.dailyWins++;
    } else if (lost) {
      pairRow.losses++;
      pairRow.grossLossR += Math.abs(r);
      pairRow.netR += r;
      if (isInCurrentWeek) pairRow.weeklyLosses++;
      if (isTodayWib) pairRow.dailyLosses++;
    } else if (be) {
      pairRow.breakEvens++;
      if (isInCurrentWeek) pairRow.weeklyBreakEvens++;
      if (isTodayWib) pairRow.dailyBreakEvens++;
    }
    if (isSettledOutcome) {
      if (sigRealizedPips !== null) pairRow.unitSet.add(sigUnit);
      pairRow.rows.push({
        isInCurrentWeek,
        isTodayWib,
        won,
        lost,
        be,
        pipUnit: sigUnit,
        value: sigRealizedPips,
        pointsValue: sigRealizedPoints,
      });
    }
    pairAcc.set(s.instrument, pairRow);

    if (isSettledOutcome && sigRealizedPips !== null && Number.isFinite(sigRealizedPips) && (won || lost)) {
      if (isTodayWib) dailyNetPips += sigRealizedPips;
      totalNetPips += sigRealizedPips;
      totalPipsCount++;
      cumPips += sigRealizedPips;
      if (cumPips > peakPips) peakPips = cumPips;
      const ddPips = peakPips - cumPips;
      if (ddPips > maxDrawdownPips) maxDrawdownPips = ddPips;
    }

    const tfKey = (s.timeframe || 'H1').trim().toUpperCase();
    if (isCanonicalSignalTimeframe(tfKey)) {
      const tfRow = tfAcc.get(tfKey)!;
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
      } else if (be) {
        tfRow.breakEvens++;
      }
      if (isSettledOutcome && sigRealizedPips !== null && Number.isFinite(sigRealizedPips) && (won || lost || be)) {
        tfRow.netPips += sigRealizedPips;
        if (won || lost) tfRow.pipsCount++;
        tfRow.hasPipsData = true;
      }
    }
  }

  const normalizeZero = (v: number) => (Math.abs(v) < 0.05 ? 0 : Number(v.toFixed(1)));

  const byPair = Array.from(pairAcc.values()).map((row) => {
    const decided = row.wins + row.losses;
    const effectiveUnit: SignalDisplayUnit = getPrimarySignalUnit(row.pair);

    let wkSum = 0;
    let daySum = 0;
    let totSum = 0;
    let wkUnavail = false;
    let dayUnavail = false;
    let totUnavail = false;
    for (const r of row.rows) {
      const val =
        effectiveUnit === 'points' && r.pipUnit !== 'points'
          ? r.pointsValue
          : r.value;
      if (val === null) {
        if (r.won || r.lost) {
          totUnavail = true;
          if (r.isInCurrentWeek) wkUnavail = true;
          if (r.isTodayWib) dayUnavail = true;
        }
      } else {
        totSum += val;
        if (r.isInCurrentWeek) wkSum += val;
        if (r.isTodayWib) daySum += val;
      }
    }

    const weeklyRealizedPips = wkUnavail ? null : normalizeZero(wkSum);
    const dailyRealizedPips = dayUnavail ? null : normalizeZero(daySum);
    const totalRealizedPips = totUnavail ? null : normalizeZero(totSum);
    return {
      pair: row.pair,
      total: row.total,
      closed: row.closed,
      active: row.active,
      wins: row.wins,
      losses: row.losses,
      breakEvens: row.breakEvens,
      weeklyWins: row.weeklyWins,
      weeklyLosses: row.weeklyLosses,
      weeklyBreakEvens: row.weeklyBreakEvens,
      dailyWins: row.dailyWins,
      dailyLosses: row.dailyLosses,
      dailyBreakEvens: row.dailyBreakEvens,
      winRatePct: decided > 0 ? Number(((row.wins / decided) * 100).toFixed(2)) : 0,
      netR: Number(row.netR.toFixed(2)),
      avgR: decided > 0 ? Number((row.netR / decided).toFixed(2)) : 0,
      weeklyRealizedPips,
      dailyRealizedPips,
      totalRealizedPips,
      netRealizedPips: totalRealizedPips,
      pipUnit: effectiveUnit,
      profitFactor:
        row.grossLossR > 0 ? Number((row.grossWinR / row.grossLossR).toFixed(2)) : row.grossWinR > 0 ? 99.0 : 0,
    };
  });

  const unitGroupMap = new Map<
    SignalDisplayUnit,
    {
      unit: SignalDisplayUnit;
      label: SignalDisplayUnit;
      weeklyValue: number;
      totalValue: number;
      weeklyUnavailable: boolean;
      totalUnavailable: boolean;
      pairs: string[];
    }
  >();
  for (const row of byPair) {
    const existing = unitGroupMap.get(row.pipUnit) || {
      unit: row.pipUnit,
      label: row.pipUnit,
      weeklyValue: 0,
      totalValue: 0,
      weeklyUnavailable: false,
      totalUnavailable: false,
      pairs: [],
    };
    if (row.weeklyRealizedPips === null) {
      existing.weeklyUnavailable = true;
    } else {
      existing.weeklyValue += row.weeklyRealizedPips;
    }
    if (row.totalRealizedPips === null) {
      existing.totalUnavailable = true;
    } else {
      existing.totalValue += row.totalRealizedPips;
    }
    if (!existing.pairs.includes(row.pair)) {
      existing.pairs.push(row.pair);
    }
    unitGroupMap.set(row.pipUnit, existing);
  }
  const weeklyByUnit = Array.from(unitGroupMap.values()).map((g) => ({
    unit: g.unit,
    label: g.label,
    value: g.weeklyUnavailable ? null : normalizeZero(g.weeklyValue),
    available: !g.weeklyUnavailable,
    pairs: g.pairs,
  }));
  const totalByUnit = Array.from(unitGroupMap.values()).map((g) => ({
    unit: g.unit,
    label: g.label,
    value: g.totalUnavailable ? null : normalizeZero(g.totalValue),
    available: !g.totalUnavailable,
    pairs: g.pairs,
  }));

  const byTimeframe = SIGNAL_TIMEFRAME_ORDER.filter((tf) =>
    !filters?.timeframe || filters.timeframe.trim().toUpperCase() === tf
  ).map((tf) => {
    const row = tfAcc.get(tf)!;
    const decided = row.wins + row.losses;
    return {
      timeframe: row.timeframe,
      total: row.total,
      closed: row.closed,
      active: row.active,
      wins: row.wins,
      losses: row.losses,
      breakEvens: row.breakEvens,
      winRatePct: decided > 0 ? Number(((row.wins / decided) * 100).toFixed(2)) : 0,
      netR: Number(row.netR.toFixed(2)),
      avgR: decided > 0 ? Number((row.netR / decided).toFixed(2)) : 0,
      netPips: row.hasPipsData ? normalizeZero(row.netPips) : 0,
      expectancyPips: row.pipsCount > 0 ? normalizeZero(row.netPips / row.pipsCount) : 0,
      profitFactor:
        row.grossLossR > 0 ? Number((row.grossWinR / row.grossLossR).toFixed(2)) : row.grossWinR > 0 ? 99.0 : 0,
    };
  });

  const closedCount = decidedCount + breakEvens.length + expired.length + uncertain.length;
  const tp3Hits = wins.filter((s) => s.status === 'tp3_reached').length;
  const tp2Hits = wins.filter(
    (s) =>
      s.status === 'tp3_reached' ||
      s.status === 'tp2_reached' ||
      (s.status === 'closed' && Boolean(s.evaluationNotes?.includes('TP2')))
  ).length;
  // TP1 hits count decided signals with actual TP1 evidence (milestone
  // flags, TP1/TP2/TP3 status, or a positive-R close noting TP1) —
  // equating them with wins made the TP1 hit rate identical to win rate.
  const hasTp1Evidence = (s: (typeof filtered)[number]) => {
    const ind = (s.indicatorsJson || {}) as Record<string, unknown>;
    return (
      ['tp1_reached', 'tp2_reached', 'tp3_reached'].includes(s.status) ||
      Boolean(ind.tp1Hit) ||
      Boolean(ind.tp2Hit) ||
      Boolean(ind.tp3Hit) ||
      (s.status === 'closed' &&
        (Boolean(s.evaluationNotes?.includes('TP1')) ||
          (s.realizedR !== null && Number(s.realizedR) > 0)))
    );
  };
  const tp1Hits = [...wins, ...losses].filter(hasTp1Evidence).length;
  const avgRealizedR = decidedCount > 0 ? Number((totalR / decidedCount).toFixed(2)) : 0;
  const expectancyPips = totalPipsCount > 0 ? normalizeZero(totalNetPips / totalPipsCount) : 0;
  const tp1HitRatePct = decidedCount > 0 ? Number(((tp1Hits / decidedCount) * 100).toFixed(2)) : 0;
  const tp2HitRatePct = decidedCount > 0 ? Number(((tp2Hits / decidedCount) * 100).toFixed(2)) : 0;
  const tp3HitRatePct = decidedCount > 0 ? Number(((tp3Hits / decidedCount) * 100).toFixed(2)) : 0;

  return {
    totalSignals: filtered.length,
    closedCount,
    activeCount: active.length,
    winsCount: wins.length,
    lossesCount: losses.length,
    breakEvenCount: breakEvens.length,
    weeklyWinsCount: weeklyWins,
    weeklyLossesCount: weeklyLosses,
    weeklyBreakEvenCount,
    dailyWinsCount: dailyWins,
    dailyLossesCount: dailyLosses,
    dailyBreakEvenCount,
    dailyRealizedPips: normalizeZero(dailyNetPips),
    totalRealizedPips: normalizeZero(totalNetPips),
    dayStartIso: dayStart.toISOString(),
    dayEndIso: dayEnd.toISOString(),
    weeklyByUnit,
    totalByUnit,
    weekStartIso: weekStart.toISOString(),
    weekEndIso: weekEnd.toISOString(),
    uncertainCount: uncertain.length,
    expiredCount: expired.length,
    winRatePct,
    profitFactor,
    netHypotheticalR: Number(totalR.toFixed(2)),
    avgR: avgRealizedR,
    avgRiskReward,
    avgDurationMinutes: durationCount > 0 ? Math.round(totalDuration / durationCount) : 0,
    maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    maxDrawdownPips: normalizeZero(maxDrawdownPips),
    expectancyPips,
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
      breakEvenCount: breakEvens.length,
      weeklyWins,
      weeklyLosses,
      weeklyBreakEvenCount,
      weeklyTotalClosed: weeklyWins + weeklyLosses + weeklyBreakEvenCount,
      dailyWins,
      dailyLosses,
      dailyBreakEvenCount,
      dailyTotalClosed: dailyWins + dailyLosses + dailyBreakEvenCount,
      dailyRealizedPips: normalizeZero(dailyNetPips),
      totalRealizedPips: normalizeZero(totalNetPips),
      dayStartIso: dayStart.toISOString(),
      dayEndIso: dayEnd.toISOString(),
      weeklyByUnit,
      totalByUnit,
      weekStartIso: weekStart.toISOString(),
      weekEndIso: weekEnd.toISOString(),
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
      expectancyPips,
      profitFactor,
      netHypotheticalR: Number(totalR.toFixed(2)),
      maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
      maxDrawdownPips: normalizeZero(maxDrawdownPips),
    },
    signals: filtered,
    methodologyNote:
      'Quantitative signal performance is computed strictly from settled WIN/LOSS outcomes using equal unit risk (1R) and unified broker-aligned pips. Breakout signals close fully at TP 1R (max 90 minutes); older pullback-era signals realized 50% at TP1 with the remainder at break-even/TP2. Active, Break Even (0R), and Expired signals are excluded from Profit Factor and Expectancy. Daily pips count signals settled today in WIB (UTC+7).',
  };
}
