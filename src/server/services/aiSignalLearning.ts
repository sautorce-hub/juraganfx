import { and, desc, eq, gte, inArray, isNotNull, lt, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { aiSignalLessons, tradingSignals } from '../../db/schema.ts';

/**
 * Pembelajaran harian AI Juragan FX.
 *
 * Setiap hari server menganalisis hasil sinyal hari sebelumnya (WIB),
 * menyimpan ringkasan pelajaran ke tabel ai_signal_lessons, dan konteks
 * pelajaran terbaru disuntikkan ke prompt AI chat (GLM/Gemini/Upstage).
 * Modelnya sendiri TIDAK dilatih ulang; yang belajar adalah memori
 * konteks di server. Logic sinyal tidak pernah diubah otomatis di sini.
 */

export interface SignalDayRow {
  status: string;
  direction: string;
  realizedPips: number | null;
  publishedAt: Date;
  closedAt: Date | null;
  indicatorsJson: Record<string, unknown> | null;
  confidenceReasonsJson: string[] | null;
}

export interface SignalDayStats {
  lessonDate: string;
  published: number;
  settled: number;
  tp1Hit: number;
  tp2Hit: number;
  tp3Hit: number;
  slHit: number;
  breakEven: number;
  expired: number;
  totalPips: number;
  perComponent: Array<{ component: string; settled: number; totalPips: number }>;
  perSession: Array<{ session: string; settled: number; totalPips: number }>;
}

const SETTLED_STATUSES = [
  'tp1_reached',
  'tp2_reached',
  'tp3_reached',
  'sl_reached',
  'break_even',
  'closed',
  'expired',
];

export function wibDateString(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function previousWibDateString(now = new Date()): string {
  const today = wibDateString(now);
  const [y, m, d] = today.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000);
  return prev.toISOString().slice(0, 10);
}

export function wibDayBounds(lessonDate: string): { start: Date; end: Date } {
  const [y, m, d] = lessonDate.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d) - 7 * 60 * 60 * 1000);
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

function componentOf(row: SignalDayRow): string {
  const first = row.confidenceReasonsJson?.[0] ?? '';
  const match = first.match(/dipakai\s+(.+?)\s*\(prioritas/);
  return match ? match[1].trim() : 'Ensemble';
}

function sessionOf(publishedAt: Date): string {
  const hourWib = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      hour12: false,
    }).format(publishedAt)
  );
  if (hourWib >= 14 && hourWib < 19) return 'London (14.00-19.00 WIB)';
  if (hourWib >= 19 || hourWib < 4) return 'New York (19.00-04.00 WIB)';
  return 'Asia (04.00-14.00 WIB)';
}

function fmtPips(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? '+' : ''}${rounded.toLocaleString('id-ID')} pips`;
}

export function summarizeSignalDay(
  lessonDate: string,
  publishedCount: number,
  settledRows: SignalDayRow[]
): { stats: SignalDayStats; summary: string } {
  const stats: SignalDayStats = {
    lessonDate,
    published: publishedCount,
    settled: settledRows.filter((r) => r.closedAt !== null).length,
    tp1Hit: 0,
    tp2Hit: 0,
    tp3Hit: 0,
    slHit: 0,
    breakEven: 0,
    expired: 0,
    totalPips: 0,
    perComponent: [],
    perSession: [],
  };
  const byComponent = new Map<string, { settled: number; totalPips: number }>();
  const bySession = new Map<string, { settled: number; totalPips: number }>();

  for (const row of settledRows) {
    const ind = row.indicatorsJson ?? {};
    const pips = row.closedAt !== null ? row.realizedPips ?? 0 : 0;
    stats.totalPips += pips;
    if (ind.tp1Hit || ['tp1_reached', 'tp2_reached', 'tp3_reached'].includes(row.status)) stats.tp1Hit += 1;
    if (ind.tp2Hit || ['tp2_reached', 'tp3_reached'].includes(row.status)) stats.tp2Hit += 1;
    if (ind.tp3Hit || row.status === 'tp3_reached') stats.tp3Hit += 1;
    if (row.status === 'sl_reached') stats.slHit += 1;
    if (row.status === 'break_even') stats.breakEven += 1;
    if (row.status === 'expired') stats.expired += 1;

    const comp = componentOf(row);
    const c = byComponent.get(comp) ?? { settled: 0, totalPips: 0 };
    c.settled += 1;
    c.totalPips += pips;
    byComponent.set(comp, c);

    const ses = sessionOf(row.publishedAt);
    const s = bySession.get(ses) ?? { settled: 0, totalPips: 0 };
    s.settled += 1;
    s.totalPips += pips;
    bySession.set(ses, s);
  }
  stats.totalPips = Math.round(stats.totalPips * 10) / 10;
  stats.perComponent = [...byComponent.entries()]
    .map(([component, v]) => ({ component, settled: v.settled, totalPips: Math.round(v.totalPips * 10) / 10 }))
    .sort((a, b) => b.totalPips - a.totalPips);
  stats.perSession = [...bySession.entries()]
    .map(([session, v]) => ({ session, settled: v.settled, totalPips: Math.round(v.totalPips * 10) / 10 }))
    .sort((a, b) => b.totalPips - a.totalPips);

  const lines: string[] = [
    `Pelajaran sinyal ${lessonDate} (WIB): terbit ${stats.published}, selesai ${stats.settled}, total ${fmtPips(stats.totalPips)}.`,
    `Tahap kena: TP1 ${stats.tp1Hit}, TP2 ${stats.tp2Hit}, TP3 ${stats.tp3Hit}, SL ${stats.slHit}, BE ${stats.breakEven}, expired ${stats.expired}.`,
  ];
  if (stats.perComponent.length > 0) {
    lines.push(
      `Per komponen ensemble: ${stats.perComponent
        .map((c) => `${c.component} ${c.settled} sinyal ${fmtPips(c.totalPips)}`)
        .join('; ')}.`
    );
  }
  if (stats.perSession.length > 0) {
    lines.push(
      `Per sesi: ${stats.perSession.map((s) => `${s.session} ${s.settled} sinyal ${fmtPips(s.totalPips)}`).join('; ')}.`
    );
  }
  const best = stats.perComponent[0];
  const worst = stats.perComponent[stats.perComponent.length - 1];
  if (best && worst && best.component !== worst.component) {
    lines.push(
      `Catatan: komponen terkuat hari itu ${best.component} (${fmtPips(best.totalPips)}), terlemah ${worst.component} (${fmtPips(worst.totalPips)}).`
    );
  }
  if (stats.settled < 10) {
    lines.push('Sampel hari itu kecil, jangan jadikan satu hari sebagai kesimpulan; lihat akumulasi beberapa hari.');
  }
  return { stats, summary: lines.join(' ') };
}

let tableReady = false;
async function ensureLessonsTable() {
  if (tableReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ai_signal_lessons (
      id SERIAL PRIMARY KEY,
      lesson_date TEXT NOT NULL UNIQUE,
      summary TEXT NOT NULL,
      stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  tableReady = true;
}

export async function runDailySignalLearning(lessonDate = previousWibDateString()) {
  await ensureLessonsTable();
  const { start, end } = wibDayBounds(lessonDate);

  const publishedRows = await db
    .select({ id: tradingSignals.id })
    .from(tradingSignals)
    .where(
      and(
        eq(tradingSignals.instrument, 'XAU/USD'),
        gte(tradingSignals.publishedAt, start),
        lt(tradingSignals.publishedAt, end)
      )
    );

  const settled = await db
    .select({
      status: tradingSignals.status,
      direction: tradingSignals.direction,
      realizedPips: tradingSignals.realizedPips,
      publishedAt: tradingSignals.publishedAt,
      closedAt: tradingSignals.closedAt,
      indicatorsJson: tradingSignals.indicatorsJson,
      confidenceReasonsJson: tradingSignals.confidenceReasonsJson,
    })
    .from(tradingSignals)
    .where(
      and(
        eq(tradingSignals.instrument, 'XAU/USD'),
        or(
          and(gte(tradingSignals.publishedAt, start), lt(tradingSignals.publishedAt, end)),
          and(
            inArray(tradingSignals.status, SETTLED_STATUSES),
            isNotNull(tradingSignals.closedAt),
            gte(tradingSignals.closedAt, start),
            lt(tradingSignals.closedAt, end)
          )
        )
      )
    );

  const rows: SignalDayRow[] = settled.map((r) => ({
    status: r.status,
    direction: r.direction,
    realizedPips: r.realizedPips === null ? null : Number(r.realizedPips),
    publishedAt: r.publishedAt,
    closedAt: r.closedAt,
    indicatorsJson: (r.indicatorsJson as Record<string, unknown> | null) ?? null,
    confidenceReasonsJson: (r.confidenceReasonsJson as string[] | null) ?? null,
  }));

  const { stats, summary } = summarizeSignalDay(lessonDate, publishedRows.length, rows);

  await db
    .insert(aiSignalLessons)
    .values({ lessonDate, summary, statsJson: stats as unknown as Record<string, unknown> })
    .onConflictDoUpdate({
      target: aiSignalLessons.lessonDate,
      set: { summary, statsJson: stats as unknown as Record<string, unknown>, updatedAt: new Date() },
    });

  return { lessonDate, summary, stats };
}

/** Konteks pelajaran terbaru untuk disuntikkan ke prompt AI chat. */
export async function getSignalLessonsPromptContext(limit = 7): Promise<string> {
  try {
    await ensureLessonsTable();
    const rows = await db
      .select()
      .from(aiSignalLessons)
      .orderBy(desc(aiSignalLessons.lessonDate))
      .limit(limit);
    if (rows.length === 0) return '';
    const lines = rows.map((r) => `- ${r.summary}`).join('\n');
    return [
      'Memori belajar harian AI Juragan FX dari hasil sinyal nyata (terbaru di atas). Pakai untuk menjawab soal performa sinyal apa adanya, jangan mengarang di luar data ini, dan ingatkan sampel kecil belum membuktikan apa-apa:',
      lines,
    ].join('\n');
  } catch (err) {
    console.error('getSignalLessonsPromptContext error:', err);
    return '';
  }
}

export async function getLatestSignalLearningStatus() {
  try {
    await ensureLessonsTable();
    const [row] = await db
      .select()
      .from(aiSignalLessons)
      .orderBy(desc(aiSignalLessons.lessonDate))
      .limit(1);
    if (!row) return null;
    return {
      lessonDate: row.lessonDate,
      summary: row.summary,
      stats: row.statsJson,
      updatedAt: row.updatedAt?.toISOString() ?? null,
    };
  } catch (err) {
    console.error('getLatestSignalLearningStatus error:', err);
    return null;
  }
}
