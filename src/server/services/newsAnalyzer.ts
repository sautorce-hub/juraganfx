import { asc, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { economicEvents } from '../../db/schema.ts';
import { generateNewsBriefingAnalysis } from './aiAnalysis.ts';

export async function syncAuthorizedEconomicCalendar(): Promise<{
  synced: number;
  source: string;
  message: string;
}> {
  const apiKey = process.env.ECONOMIC_CALENDAR_API_KEY?.trim();
  if (!apiKey) {
    return {
      synced: 0,
      source: 'admin_manual',
      message: 'ECONOMIC_CALENDAR_API_KEY not configured; using admin-curated economic events.',
    };
  }

  try {
    // Finnhub / TradingEconomics compatible economic calendar endpoint if configured
    const from = new Date().toISOString().slice(0, 10);
    const to = new Date(Date.now() + 7 * 86400 * 1000).toISOString().slice(0, 10);
    const url = `https://finnhub.io/api/v1/calendar/economic?from=${from}&to=${to}&token=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) {
      return { synced: 0, source: 'finnhub', message: `Calendar provider returned HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      economicCalendar?: Array<{
        country?: string;
        event?: string;
        impact?: string;
        time?: string;
        actual?: number | string | null;
        estimate?: number | string | null;
        prev?: number | string | null;
        unit?: string;
      }>;
    };

    const rows = data.economicCalendar || [];
    let synced = 0;
    for (const ev of rows.slice(0, 40)) {
      if (!ev.event || !ev.time) continue;
      const extId = `fh:${ev.country || 'US'}:${ev.event}:${ev.time}`.slice(0, 140);
      const impact = (ev.impact || 'medium').toLowerCase();
      const normalizedImpact = impact === 'high' ? 'high' : impact === 'low' ? 'low' : 'medium';
      const currency =
        ev.country === 'EU'
          ? 'EUR'
          : ev.country === 'GB'
          ? 'GBP'
          : ev.country === 'JP'
          ? 'JPY'
          : ev.country === 'AU'
          ? 'AUD'
          : 'USD';

      await db
        .insert(economicEvents)
        .values({
          externalEventId: extId,
          title: ev.event,
          country: ev.country || 'US',
          currency,
          impact: normalizedImpact,
          eventTime: new Date(ev.time),
          previousValue: ev.prev !== null && ev.prev !== undefined ? String(ev.prev) : null,
          forecastValue: ev.estimate !== null && ev.estimate !== undefined ? String(ev.estimate) : null,
          actualValue: ev.actual !== null && ev.actual !== undefined ? String(ev.actual) : null,
          source: 'finnhub',
        })
        .onConflictDoUpdate({
          target: economicEvents.externalEventId,
          set: {
            actualValue: ev.actual !== null && ev.actual !== undefined ? String(ev.actual) : null,
            forecastValue: ev.estimate !== null && ev.estimate !== undefined ? String(ev.estimate) : null,
          },
        });
      synced++;
    }
    return { synced, source: 'finnhub', message: `Synced ${synced} macro events` };
  } catch (err) {
    return {
      synced: 0,
      source: 'finnhub',
      message: err instanceof Error ? err.message : 'Economic calendar fetch failed',
    };
  }
}

export async function getNewsAnalyzerOverview(userId: number, language: 'id' | 'en') {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const events = await db
    .select()
    .from(economicEvents)
    .where(gte(economicEvents.eventTime, since))
    .orderBy(asc(economicEvents.eventTime))
    .limit(30);

  const mappedEvents = events.map((e) => ({
    id: e.id,
    title: e.title,
    country: e.country,
    currency: e.currency,
    impact: e.impact,
    eventTime: e.eventTime.toISOString(),
    forecastValue: e.forecastValue,
    previousValue: e.previousValue,
    actualValue: e.actualValue,
    source: e.source,
  }));

  const briefing = await generateNewsBriefingAnalysis({
    userId,
    language,
    events: mappedEvents.slice(0, 10),
  });

  return {
    factualEvents: mappedEvents,
    briefing,
    disclaimer:
      language === 'id'
        ? 'Data kalender ekonomi bersumber dari rilis terjadwal/kurasi admin; skenario arah di bawah adalah interpretasi analitis, bukan jaminan reaksi pasar.'
        : 'Calendar figures reflect scheduled/curated macro releases; directional scenarios are analytical commentary, not guaranteed market outcomes.',
  };
}
