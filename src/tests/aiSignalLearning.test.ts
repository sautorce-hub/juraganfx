import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test-session-secret-ai-learning';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import { tradingSignals } from '../db/schema.ts';
import {
  getSignalLessonsPromptContext,
  previousWibDateString,
  runDailySignalLearning,
  summarizeSignalDay,
  wibDayBounds,
} from '../server/services/aiSignalLearning.ts';

describe('AI belajar harian dari hasil signal', () => {
  beforeAll(async () => {
    await bootstrapDatabase();
  });
  afterAll(async () => {
    await closeDatabase();
  });

  it('ringkasan menghitung tahap, komponen, dan sesi', () => {
    const { stats, summary } = summarizeSignalDay('2026-12-29', 3, [
      {
        status: 'tp3_reached',
        direction: 'SELL',
        realizedPips: 63.2,
        publishedAt: new Date('2026-12-29T16:30:00Z'), // 23.30 WIB
        closedAt: new Date('2026-12-29T17:30:00Z'),
        indicatorsJson: { tp1Hit: true, tp2Hit: true, tp3Hit: true },
        confidenceReasonsJson: [
          'Komponen ensemble terpicu: Failed breakout trap; dipakai Failed breakout trap (prioritas trap > sweep)',
        ],
      },
      {
        status: 'sl_reached',
        direction: 'BUY',
        realizedPips: -44,
        publishedAt: new Date('2026-12-29T08:00:00Z'), // 15.00 WIB
        closedAt: new Date('2026-12-29T09:00:00Z'),
        indicatorsJson: {},
        confidenceReasonsJson: [
          'Komponen ensemble terpicu: Sweep longgar; dipakai Sweep longgar (prioritas trap > sweep)',
        ],
      },
    ]);
    expect(stats.tp1Hit).toBe(1);
    expect(stats.tp3Hit).toBe(1);
    expect(stats.slHit).toBe(1);
    expect(stats.totalPips).toBe(19.2);
    expect(stats.perComponent[0].component).toBe('Failed breakout trap');
    expect(summary).toContain('Pelajaran signal 2026-12-29');
    expect(summary).toContain('New York');
  });

  it('siklus belajar menyimpan pelajaran dan terbaca konteks prompt', async () => {
    const lessonDate = previousWibDateString();
    const { start } = wibDayBounds(lessonDate);
    const publishedAt = new Date(start.getTime() + 10 * 60 * 60 * 1000);
    const closedAt = new Date(start.getTime() + 11 * 60 * 60 * 1000);
    await db.insert(tradingSignals).values({
      instrument: 'XAU/USD',
      direction: 'SELL',
      entryRange: '3557.23',
      stopLoss: '3563.23',
      tp1: '3552.43',
      timeframe: 'M5',
      strategyCode: 'ensemble_xau',
      analysis: 'test',
      status: 'tp1_reached',
      realizedPips: '24.0',
      indicatorsJson: { tp1Hit: true },
      confidenceReasonsJson: [
        'Komponen ensemble terpicu: Failed breakout trap; dipakai Failed breakout trap (prioritas trap > sweep)',
      ],
      publishedAt,
      closedAt,
    });

    const res = await runDailySignalLearning(lessonDate);
    expect(res.stats.settled).toBeGreaterThanOrEqual(1);
    expect(res.summary).toContain(lessonDate);

    const ctx = await getSignalLessonsPromptContext(7);
    expect(ctx).toContain('Memori belajar harian AI Juragan FX');
    expect(ctx).toContain(lessonDate);
  });
});
