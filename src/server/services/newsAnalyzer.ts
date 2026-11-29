import { and, asc, eq, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { economicEvents, marketInstruments } from '../../db/schema.ts';
import { generateNewsBriefingAnalysis, redactSecrets } from './aiAnalysis.ts';
import { computeIndicatorSnapshot } from './indicators.ts';
import { getMarketOverviewQuotes } from './marketData.ts';
import { getStoredCandles } from './ohlcvProvider.ts';

export type NewsRangeFilter = 'today' | 'week' | 'all';

export interface MacroCalendarEvent {
  id: number | string;
  title: string;
  country: string;
  currency: string;
  impact: 'low' | 'medium' | 'high';
  eventTime: string;
  forecastValue: string | null;
  previousValue: string | null;
  actualValue: string | null;
  source: string;
  categoryTags: string[];
}

export interface CentralBankNewsItem {
  id: string;
  source: string;
  currency: string;
  title: string;
  summary: string;
  publishedAt: string;
  link: string;
  topicTags: string[];
}

export interface MarketVolatilityContextItem {
  symbol: string;
  price: string | null;
  trend: string;
  rsi14: number | null;
  adx14: number | null;
  atr14: number | null;
  atrPct: number | null;
  volatilityState: string;
}

const CALENDAR_CACHE_TTL_MS = 30 * 60 * 1000;
const NEWS_CACHE_TTL_MS = 15 * 60 * 1000;

let calendarCache: {
  fetchedAt: number;
  rateLimitedUntil: number;
  events: MacroCalendarEvent[];
  error: string | null;
} = {
  fetchedAt: 0,
  rateLimitedUntil: 0,
  events: [],
  error: null,
};

let centralBankNewsCache: {
  fetchedAt: number;
  items: CentralBankNewsItem[];
  error: string | null;
} = {
  fetchedAt: 0,
  items: [],
  error: null,
};

export function resetNewsAnalyzerCachesForTest() {
  calendarCache = { fetchedAt: 0, rateLimitedUntil: 0, events: [], error: null };
  centralBankNewsCache = { fetchedAt: 0, items: [], error: null };
}

export function extractMacroTags(text: string): string[] {
  const tags: string[] = [];
  if (/\bfomc\b|\bfed\b|\bfederal reserve\b|\bpowell\b/i.test(text)) tags.push('FOMC / Fed');
  if (/\brate\b|\bsuku bunga\b|\bmonetary policy\b|\binterest rate\b|\becb\b|\bboe\b/i.test(text)) {
    tags.push('Interest Rate');
  }
  if (/\bcpi\b|\binflation\b|\binflasi\b|\bpce\b|\bppi\b/i.test(text)) tags.push('CPI / Inflation');
  if (/\bnfp\b|\bnon-farm\b|\bnonfarm\b|\bpayroll\b|\bunemployment\b|\bjobless\b/i.test(text)) {
    tags.push('NFP / Labor');
  }
  if (/\bgdp\b|\bgross domestic\b|\bpertumbuhan ekonomi\b/i.test(text)) tags.push('GDP');
  if (/\bpmi\b|\bism\b|\bmanufacturing\b|\bservices\b/i.test(text)) tags.push('PMI');
  if (/\bretail sales\b/i.test(text)) tags.push('Retail Sales');
  return tags;
}

function normalizeImpact(raw: string | undefined | null): 'low' | 'medium' | 'high' {
  const v = (raw || '').trim().toLowerCase();
  if (v === 'high' || v === 'red' || v === '3') return 'high';
  if (v === 'medium' || v === 'orange' || v === 'yellow' || v === '2') return 'medium';
  return 'low';
}

function stripXmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseRssItems(xml: string, source: string, currency: string): CentralBankNewsItem[] {
  if (!xml || !xml.includes('<item')) return [];
  const items: CentralBankNewsItem[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];

  for (let i = 0; i < Math.min(itemMatches.length, 10); i++) {
    const block = itemMatches[i];
    const titleMatch = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const linkMatch = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const dateMatch = block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i);
    const descMatch = block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);

    const title = titleMatch ? stripXmlText(titleMatch[1]) : '';
    if (!title) continue;

    const link = linkMatch ? stripXmlText(linkMatch[1]) : '';
    const rawDate = dateMatch ? stripXmlText(dateMatch[1]) : '';
    const parsedDate = rawDate ? new Date(rawDate) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString();
    const summaryRaw = descMatch ? stripXmlText(descMatch[1]) : title;
    const summary = summaryRaw.length > 260 ? `${summaryRaw.slice(0, 257)}...` : summaryRaw;

    const tags = extractMacroTags(`${title} ${summary}`);
    items.push({
      id: `${currency}-${i}-${Buffer.from(title).toString('base64').slice(0, 12)}`,
      source,
      currency,
      title,
      summary,
      publishedAt,
      link,
      topicTags: tags.length > 0 ? tags : ['Central Bank Release'],
    });
  }

  return items;
}

const OFFICIAL_RSS_SOURCES: Array<{ url: string; source: string; currency: string }> = [
  { url: 'https://www.federalreserve.gov/feeds/press_all.xml', source: 'Federal Reserve (Official RSS)', currency: 'USD' },
  { url: 'https://www.ecb.europa.eu/rss/press.html', source: 'European Central Bank (Official RSS)', currency: 'EUR' },
  { url: 'https://www.bankofengland.co.uk/rss/news', source: 'Bank of England (Official RSS)', currency: 'GBP' },
];

function shouldSkipNetworkFetchInTest(forceRefresh?: boolean): boolean {
  if (forceRefresh) return false;
  return process.env.TEST_USE_MEMORY_DB === 'true' && process.env.ENABLE_LIVE_FEEDS_IN_TEST !== 'true';
}

export async function fetchOfficialCentralBankNews(options?: {
  forceRefresh?: boolean;
}): Promise<{
  items: CentralBankNewsItem[];
  status: 'ok' | 'empty' | 'fetch_failed';
  error: string | null;
}> {
  const now = Date.now();
  if (
    !options?.forceRefresh &&
    centralBankNewsCache.fetchedAt > 0 &&
    now - centralBankNewsCache.fetchedAt < NEWS_CACHE_TTL_MS
  ) {
    return {
      items: centralBankNewsCache.items,
      status:
        centralBankNewsCache.items.length > 0
          ? 'ok'
          : centralBankNewsCache.error
          ? 'fetch_failed'
          : 'empty',
      error: centralBankNewsCache.error,
    };
  }

  if (shouldSkipNetworkFetchInTest(options?.forceRefresh)) {
    return {
      items: centralBankNewsCache.items,
      status: centralBankNewsCache.items.length > 0 ? 'ok' : 'empty',
      error: centralBankNewsCache.error,
    };
  }

  const results = await Promise.allSettled(
    OFFICIAL_RSS_SOURCES.map(async (feed) => {
      const res = await fetch(feed.url, {
        headers: {
          'User-Agent': 'JuraganFX-NewsAnalyzer/1.0 (Official Public RSS Reader)',
          Accept: 'application/rss+xml, application/xml, text/xml',
        },
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) {
        throw new Error(`${feed.source} HTTP ${res.status}`);
      }
      const xml = await res.text();
      return parseRssItems(xml, feed.source, feed.currency);
    })
  );

  const collected: CentralBankNewsItem[] = [];
  const errors: string[] = [];

  for (const r of results) {
    if (r.status === 'fulfilled') {
      collected.push(...r.value);
    } else {
      errors.push(redactSecrets(r.reason instanceof Error ? r.reason.message : 'RSS fetch failed'));
    }
  }

  collected.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  const trimmed = collected.slice(0, 18);
  const errorSummary = errors.length === OFFICIAL_RSS_SOURCES.length ? errors.join('; ') : null;

  centralBankNewsCache = {
    fetchedAt: now,
    items: trimmed,
    error: errorSummary,
  };

  return {
    items: trimmed,
    status: trimmed.length > 0 ? 'ok' : errorSummary ? 'fetch_failed' : 'empty',
    error: errorSummary,
  };
}

export async function fetchAndSyncPublicMacroCalendar(options?: {
  forceRefresh?: boolean;
}): Promise<{
  synced: number;
  source: string;
  status: 'ok' | 'empty' | 'fetch_failed';
  error: string | null;
}> {
  const now = Date.now();
  if (shouldSkipNetworkFetchInTest(options?.forceRefresh)) {
    const existing = await db.select().from(economicEvents);
    return {
      synced: existing.length,
      source: 'database_cache',
      status: existing.length > 0 ? 'ok' : 'empty',
      error: null,
    };
  }

  if (
    !options?.forceRefresh &&
    calendarCache.fetchedAt > 0 &&
    now - calendarCache.fetchedAt < CALENDAR_CACHE_TTL_MS
  ) {
    return {
      synced: calendarCache.events.length,
      source: 'faireconomy_public_cache',
      status: calendarCache.events.length > 0 ? 'ok' : calendarCache.error ? 'fetch_failed' : 'empty',
      error: calendarCache.error,
    };
  }

  if (now < calendarCache.rateLimitedUntil && !options?.forceRefresh) {
    const existing = await db.select().from(economicEvents);
    return {
      synced: existing.length,
      source: existing.length > 0 ? 'database_cache' : 'rate_limited',
      status: existing.length > 0 ? 'ok' : 'fetch_failed',
      error: existing.length > 0 ? null : calendarCache.error || 'Rate limit sementara feed kalender publik',
    };
  }

  try {
    const res = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', {
      headers: {
        'User-Agent': 'JuraganFX-MacroCalendar/1.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 429) {
      const rateMsg = 'Feed kalender publik sedang rate-limit (HTTP 429); menggunakan cache database jika tersedia.';
      calendarCache = {
        ...calendarCache,
        fetchedAt: now,
        rateLimitedUntil: now + CALENDAR_CACHE_TTL_MS,
        error: rateMsg,
      };
      const existing = await db.select().from(economicEvents);
      return {
        synced: existing.length,
        source: existing.length > 0 ? 'database_cache' : 'faireconomy_public',
        status: existing.length > 0 ? 'ok' : 'fetch_failed',
        error: existing.length > 0 ? null : rateMsg,
      };
    }

    if (!res.ok) {
      throw new Error(`Public macro calendar HTTP ${res.status}`);
    }

    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    if (!contentType.includes('json') && text.trim().startsWith('<')) {
      throw new Error('Public macro calendar returned HTML instead of JSON');
    }

    const rawRows = JSON.parse(text) as Array<{
      title?: string;
      country?: string;
      date?: string;
      impact?: string;
      forecast?: string;
      previous?: string;
      actual?: string;
    }>;

    if (!Array.isArray(rawRows)) {
      throw new Error('Public macro calendar payload is not an array');
    }

    const normalized: MacroCalendarEvent[] = [];
    for (const row of rawRows) {
      const title = row.title?.trim();
      const currency = (row.country || '').trim().toUpperCase();
      const parsedTime = row.date ? new Date(row.date) : null;
      if (!title || !currency || !parsedTime || Number.isNaN(parsedTime.getTime())) continue;

      const impact = normalizeImpact(row.impact);
      const forecastValue = row.forecast?.trim() || null;
      const previousValue = row.previous?.trim() || null;
      const actualValue = row.actual?.trim() || null;

      normalized.push({
        id: `${currency}-${parsedTime.getTime()}-${title}`,
        title,
        country: currency,
        currency,
        impact,
        eventTime: parsedTime.toISOString(),
        forecastValue,
        previousValue,
        actualValue,
        source: 'faireconomy_public',
        categoryTags: extractMacroTags(title),
      });

      const existingMatch = await db
        .select()
        .from(economicEvents)
        .where(
          and(
            eq(economicEvents.title, title),
            eq(economicEvents.currency, currency),
            eq(economicEvents.eventTime, parsedTime)
          )
        )
        .limit(1);

      if (existingMatch.length > 0) {
        const cur = existingMatch[0];
        if (
          cur.forecastValue !== forecastValue ||
          cur.previousValue !== previousValue ||
          cur.actualValue !== actualValue ||
          cur.impact !== impact
        ) {
          await db
            .update(economicEvents)
            .set({ forecastValue, previousValue, actualValue, impact })
            .where(eq(economicEvents.id, cur.id));
        }
      } else {
        await db.insert(economicEvents).values({
          title,
          country: currency,
          currency,
          impact,
          eventTime: parsedTime,
          forecastValue,
          previousValue,
          actualValue,
          source: 'faireconomy_public',
        });
      }
    }

    calendarCache = {
      fetchedAt: now,
      rateLimitedUntil: 0,
      events: normalized,
      error: null,
    };

    return {
      synced: normalized.length,
      source: 'faireconomy_public',
      status: normalized.length > 0 ? 'ok' : 'empty',
      error: null,
    };
  } catch (err) {
    const safeMsg = redactSecrets(err instanceof Error ? err.message : 'Public calendar fetch failed');
    calendarCache = {
      ...calendarCache,
      fetchedAt: now,
      error: safeMsg,
    };
    const existing = await db.select().from(economicEvents);
    return {
      synced: existing.length,
      source: existing.length > 0 ? 'database_cache' : 'faireconomy_public',
      status: existing.length > 0 ? 'ok' : 'fetch_failed',
      error: existing.length > 0 ? null : safeMsg,
    };
  }
}

export async function syncAuthorizedEconomicCalendar(): Promise<{
  synced: number;
  source: string;
  message: string;
}> {
  const [cal, cbNews] = await Promise.all([
    fetchAndSyncPublicMacroCalendar({ forceRefresh: false }),
    fetchOfficialCentralBankNews({ forceRefresh: false }),
  ]);

  return {
    synced: cal.synced,
    source: cal.source,
    message:
      cal.error && cal.synced === 0
        ? `Public calendar sync warning: ${cal.error}. Central bank RSS items: ${cbNews.items.length}. TradingView widget remains active in UI.`
        : `Economic calendar synced ${cal.synced} macro events (${cal.source}) and ${cbNews.items.length} official central bank releases.`,
  };
}

export async function buildMarketVolatilityContext(): Promise<MarketVolatilityContextItem[]> {
  const instruments = await db
    .select()
    .from(marketInstruments)
    .where(eq(marketInstruments.isEnabled, true));

  const targetSymbols = ['XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY', 'BTC/USD', 'ETH/USD'];
  const selected = instruments
    .filter((i) => targetSymbols.includes(i.symbol))
    .sort((a, b) => targetSymbols.indexOf(a.symbol) - targetSymbols.indexOf(b.symbol));

  const items: MarketVolatilityContextItem[] = [];
  for (const inst of selected) {
    const { bars } = await getStoredCandles(inst.symbol, 'H4', 120);
    const snap = bars.length >= 30 ? computeIndicatorSnapshot(bars) : null;
    items.push({
      symbol: inst.symbol,
      price: snap ? snap.lastClose.toFixed(inst.decimals) : inst.lastPrice,
      trend: snap?.marketStructure.trend || 'neutral',
      rsi14: snap?.rsi14 !== null && snap?.rsi14 !== undefined ? Number(snap.rsi14.toFixed(2)) : null,
      adx14: snap?.adx14 ? Number(snap.adx14.adx.toFixed(2)) : null,
      atr14: snap?.atr14 !== null && snap?.atr14 !== undefined ? Number(snap.atr14.toFixed(inst.decimals)) : null,
      atrPct: snap?.atrPct !== null && snap?.atrPct !== undefined ? Number(snap.atrPct.toFixed(2)) : null,
      volatilityState: snap?.atrPct
        ? snap.atrPct >= 1.5
          ? 'high'
          : snap.atrPct >= 0.7
          ? 'moderate'
          : 'low'
        : 'unknown',
    });
  }

  const allMissingPrices = items.every((i) => i.price === null);
  if (allMissingPrices && !shouldSkipNetworkFetchInTest(false)) {
    try {
      const overview = await getMarketOverviewQuotes();
      for (const item of items) {
        const q = overview.quotes.find((m) => m.symbol === item.symbol);
        if (q?.price) {
          item.price = q.price;
        }
      }
    } catch {
      // Leave null honestly if unavailable
    }
  }

  return items;
}

function isWithinWibToday(eventDate: Date, now = new Date()): boolean {
  const offsetMs = 7 * 3600 * 1000;
  const wibEvent = new Date(eventDate.getTime() + offsetMs).toISOString().slice(0, 10);
  const wibToday = new Date(now.getTime() + offsetMs).toISOString().slice(0, 10);
  return wibEvent === wibToday;
}

export async function getNewsAnalyzerOverview(
  userId: number,
  language: 'id' | 'en',
  options?: {
    currency?: string;
    impact?: string;
    range?: NewsRangeFilter;
    forceRefresh?: boolean;
  }
) {
  const range: NewsRangeFilter = options?.range || 'week';
  const currencyFilter = options?.currency?.trim().toUpperCase() || '';
  const impactFilter = options?.impact?.trim().toLowerCase() || '';

  const [calSync, cbNewsRes, marketContext] = await Promise.all([
    fetchAndSyncPublicMacroCalendar({ forceRefresh: options?.forceRefresh }),
    fetchOfficialCentralBankNews({ forceRefresh: options?.forceRefresh }),
    buildMarketVolatilityContext(),
  ]);

  const now = new Date();
  const since =
    range === 'today'
      ? new Date(now.getTime() - 24 * 3600 * 1000)
      : range === 'week'
      ? new Date(now.getTime() - 24 * 3600 * 1000)
      : new Date(now.getTime() - 48 * 3600 * 1000);

  const dbEvents = await db
    .select()
    .from(economicEvents)
    .where(gte(economicEvents.eventTime, since))
    .orderBy(asc(economicEvents.eventTime))
    .limit(80);

  const mappedEvents: MacroCalendarEvent[] = dbEvents
    .filter((e) => {
      if (range === 'today' && !isWithinWibToday(e.eventTime, now)) return false;
      if (range === 'week') {
        const weekEnd = now.getTime() + 7 * 24 * 3600 * 1000;
        if (e.eventTime.getTime() > weekEnd) return false;
      }
      if (currencyFilter && e.currency.toUpperCase() !== currencyFilter) return false;
      if (impactFilter && e.impact.toLowerCase() !== impactFilter) return false;
      return true;
    })
    .slice(0, 35)
    .map((e) => ({
      id: e.id,
      title: e.title,
      country: e.country,
      currency: e.currency,
      impact: normalizeImpact(e.impact),
      eventTime: e.eventTime.toISOString(),
      forecastValue: e.forecastValue,
      previousValue: e.previousValue,
      actualValue: e.actualValue,
      source: e.source,
      categoryTags: extractMacroTags(e.title),
    }));

  const filteredNews = cbNewsRes.items.filter(
    (n) => !currencyFilter || n.currency.toUpperCase() === currencyFilter
  );

  const calendarStatus: 'ok' | 'empty' | 'fetch_failed' =
    mappedEvents.length > 0
      ? 'ok'
      : calSync.status === 'fetch_failed' && dbEvents.length === 0
      ? 'fetch_failed'
      : 'empty';

  const briefing = await generateNewsBriefingAnalysis({
    userId,
    language,
    events: mappedEvents.slice(0, 12),
    centralBankNews: filteredNews.slice(0, 8),
    marketContext,
    calendarFetchFailed: calendarStatus === 'fetch_failed',
    rangeLabel: range,
  });

  const sourceDisclosure =
    language === 'id'
      ? 'Widget TradingView Economic Calendar berjalan di iframe sisi klien (tidak dapat dibaca langsung oleh backend karena pembatasan lintas domain). News Analyzer menggunakan feed kalender ekonomi publik legal, RSS resmi bank sentral (Federal Reserve, ECB, Bank of England), event database, dan konteks volatilitas market.'
      : 'The TradingView Economic Calendar widget renders inside a client iframe (unreadable by backend JS due to cross-origin isolation). News Analyzer combines legal public macro calendar feeds, official Central Bank RSS (Fed, ECB, BoE), stored DB events, and live market volatility context.';

  return {
    factualEvents: mappedEvents,
    centralBankNews: filteredNews,
    marketContext,
    calendarStatus,
    calendarError: calSync.error,
    newsStatus: filteredNews.length > 0 ? ('ok' as const) : cbNewsRes.status,
    newsError: cbNewsRes.error,
    range,
    briefing,
    sourceDisclosure,
    disclaimer:
      language === 'id'
        ? 'Data kalender ekonomi & rilis bank sentral bersumber dari publikasi resmi; skenario bullish, bearish, dan netral merupakan interpretasi analitis berbasis volatilitas pasar, bukan jaminan arah harga.'
        : 'Calendar figures and central bank releases originate from public disclosures; bullish, bearish, and neutral scenarios are analytical commentary, not guaranteed market outcomes.',
  };
}
