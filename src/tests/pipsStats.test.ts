import { describe, expect, it } from 'vitest';
import { getWibDayBounds } from '../server/services/signalMonitor.ts';
import { stripWinRateFields } from '../server/services/memberPayload.ts';

describe('pips-only member statistics', () => {
  it('computes WIB day bounds across the UTC midnight boundary', () => {
    // 2026-12-16 21:57 WIB = 14:57 UTC, same WIB calendar day.
    const evening = getWibDayBounds(new Date('2026-12-16T14:57:00.000Z'), 7);
    expect(evening.dayStart.toISOString()).toBe('2026-12-15T17:00:00.000Z');
    expect(evening.dayEnd.toISOString()).toBe('2026-12-16T17:00:00.000Z');

    // 2026-12-16 00:30 WIB = 2026-12-15 17:30 UTC: already the new WIB day.
    const afterMidnightWib = getWibDayBounds(new Date('2026-12-15T17:30:00.000Z'), 7);
    expect(afterMidnightWib.dayStart.toISOString()).toBe('2026-12-15T17:00:00.000Z');

    // 2026-12-15 23:30 WIB = 16:30 UTC: still the previous WIB day.
    const beforeMidnightWib = getWibDayBounds(new Date('2026-12-15T16:30:00.000Z'), 7);
    expect(beforeMidnightWib.dayStart.toISOString()).toBe('2026-12-14T17:00:00.000Z');
    expect(beforeMidnightWib.dayEnd.toISOString()).toBe('2026-12-15T17:00:00.000Z');
  });

  it('strips win-rate fields recursively from member payloads, keeping pips', () => {
    const payload = {
      summary: { wins: 2, losses: 3, winRatePct: 40, dailyRealizedPips: -495.1, totalRealizedPips: -495.1 },
      byPair: [{ pair: 'BTC/USD', winRatePct: 0, dailyRealizedPips: -373.2 }],
      aiEvaluation: { withAiValidation: { winRatePct: 50, netR: 1 } },
      nested: [{ approvedWinRatePct: 100, keep: true }],
    };
    const stripped = stripWinRateFields(payload) as Record<string, unknown>;
    expect(JSON.stringify(stripped)).not.toMatch(/win_?rate/i);
    expect((stripped.summary as Record<string, unknown>).dailyRealizedPips).toBe(-495.1);
    expect((stripped.summary as Record<string, unknown>).totalRealizedPips).toBe(-495.1);
    expect((stripped.byPair as Array<Record<string, unknown>>)[0].dailyRealizedPips).toBe(-373.2);
  });
});
