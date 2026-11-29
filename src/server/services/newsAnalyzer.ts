import { asc, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { economicEvents } from '../../db/schema.ts';
import { generateNewsBriefingAnalysis } from './aiAnalysis.ts';

export async function syncAuthorizedEconomicCalendar(): Promise<{
  synced: number;
  source: string;
  message: string;
}> {
  const existing = await db.select().from(economicEvents);
  return {
    synced: existing.length,
    source: 'tradingview_widget',
    message: `Economic Calendar uses TradingView embedded widget (no API key required); ${existing.length} stored risk-window events available.`,
  };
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
