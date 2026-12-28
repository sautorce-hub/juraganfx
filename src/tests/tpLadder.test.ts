import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.TELEGRAM_BOT_TOKEN = 'test-token';
import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import { marketCandles, tradingSignals } from '../db/schema.ts';
import { evaluateSniperCepatXau } from '../server/services/signalEngine.ts';
import { evaluateSignalLifecycleTick, formatSignalDisplayStatus, getSignalMaxDurationMinutes } from '../server/services/signalMonitor.ts';
import { persistMarketCandles } from '../server/services/ohlcvProvider.ts';
import { SIGNAL_EXIT_POLICY_TP_LADDER } from '../lib/signalPolicy.ts';

function bars() {
  const out: any[] = [];
  const base = Date.UTC(2026, 11, 28, 8, 0);
  for (let i = 0; i < 25; i++) out.push({ time: base / 1000 + i * 300, open: 3600, high: 3601, low: 3599, close: 3600, volume: 1 });
  out.push({ time: base / 1000 + 25 * 300, open: 3599.2, high: 3600.6, low: 3597.5, close: 3600.4, volume: 1 });
  return out;
}

describe('TP ladder exit', () => {
  beforeAll(async () => { await bootstrapDatabase(); });
  afterAll(async () => { await closeDatabase(); });

  it('candidate distinct TP1=1R TP2=1.8R TP3=2.5R', () => {
    const r = evaluateSniperCepatXau({ m5Bars: bars(), now: new Date(Date.UTC(2026, 11, 28, 10, 0)) });
    expect(r.decision).toBe('BUY');
    const c = r.candidate!;
    const risk = Math.abs(c.entryMin - c.stopLoss);
    expect(c.tp1 - c.entryMin).toBeCloseTo(risk, 2);
    expect(c.tp2 - c.entryMin).toBeCloseTo(1.8 * risk, 2);
    expect(c.tp3 - c.entryMin).toBeCloseTo(2.5 * risk, 2);
    expect(new Set([c.tp1, c.tp2, c.tp3]).size).toBe(3);
  });

  it('labels and 240m', () => {
    expect(getSignalMaxDurationMinutes('XAU/USD', SIGNAL_EXIT_POLICY_TP_LADDER)).toBe(240);
    const ind = { exitPolicy: SIGNAL_EXIT_POLICY_TP_LADDER, tp1Hit: true, tp2Hit: false };
    expect(formatSignalDisplayStatus({ status: 'tp1_reached', closedAt: null, realizedR: '0.5', indicatorsJson: ind } as any, true)).toBe('TP1 HIT · SL ENTRY');
    expect(formatSignalDisplayStatus({ status: 'closed', closedAt: new Date(), realizedR: '1.3', indicatorsJson: { ...ind, tp2Hit: true } } as any, true)).toBe('TP2 HIT · SL TP1');
  });

  it('lifecycle TP1 -> TP2 -> SL at TP1 = +1.24R weighted, one outcome', async () => {
    await db.delete(tradingSignals); await db.delete(marketCandles);
    const t0 = Math.floor(Date.now() / 1000) - 3600;
    const [sig] = await db.insert(tradingSignals).values({
      signalKey: 'XAU/USD:M5:BUY:ladder_test', instrument: 'XAU/USD', direction: 'BUY', timeframe: 'M5',
      entryRange: '3600.00 - 3600.00', entryMin: '3600', entryMax: '3600',
      stopLoss: '3596.00', stopLossNum: '3596', tp1: '3604.00', tp1Num: '3604',
      tp2: '3607.20', tp2Num: '3607.2', tp3: '3610.00', tp3Num: '3610',
      riskReward: '1:1.70', strategyCode: 'sniper_cepat', confluenceScore: 80,
      status: 'active', approvalStatus: 'approved', publishedAt: new Date(t0 * 1000),
      expiresAt: new Date((t0 + 4 * 3600) * 1000), analysis: 'ladder test',
      indicatorsJson: { exitPolicy: SIGNAL_EXIT_POLICY_TP_LADDER },
    }).returning();
    const candle = (dt: number, high: number, low: number, close: number) =>
      persistMarketCandles('XAU/USD', 'M5', [{ time: t0 + dt, open: close, high, low, close, volume: 1, isClosed: true }], 'test');
    await candle(300, 3604.5, 3600.5, 3604); // TP1
    await evaluateSignalLifecycleTick({ liveQuotes: new Map() });
    let [row] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, sig.id));
    expect(row.status).toBe('tp1_reached'); expect(row.closedAt).toBeNull();
    expect(Number(row.realizedR)).toBeCloseTo(0.5);
    await candle(600, 3607.5, 3605, 3607.2); // TP2
    await evaluateSignalLifecycleTick({ liveQuotes: new Map() });
    [row] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, sig.id));
    expect(row.status).toBe('tp2_reached'); expect(row.closedAt).toBeNull();
    expect(Number(row.realizedR)).toBeCloseTo(1.04);
    await candle(900, 3607, 3603.5, 3604); // back to TP1 level
    await evaluateSignalLifecycleTick({ liveQuotes: new Map() });
    [row] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, sig.id));
    expect(row.status).toBe('closed'); expect(row.closedAt).not.toBeNull();
    expect(Number(row.realizedR)).toBeCloseTo(1.24);
    expect(Number(row.realizedPips)).toBeCloseTo(49.6, 0); // 1.24R * 40 pips
  });

  it('lifecycle TP1 -> balik entry = +0.5R partial terkunci, bukan 0/BE penuh', async () => {
    await db.delete(tradingSignals); await db.delete(marketCandles);
    const t0 = Math.floor(Date.now() / 1000) - 3600;
    const [sig] = await db.insert(tradingSignals).values({
      signalKey: 'XAU/USD:M5:BUY:ladder_be_test', instrument: 'XAU/USD', direction: 'BUY', timeframe: 'M5',
      entryRange: '3600.00 - 3600.00', entryMin: '3600', entryMax: '3600',
      stopLoss: '3596.00', stopLossNum: '3596', tp1: '3604.00', tp1Num: '3604',
      tp2: '3607.20', tp2Num: '3607.2', tp3: '3610.00', tp3Num: '3610',
      riskReward: '1:1.54', strategyCode: 'ensemble_xau', confluenceScore: 0,
      status: 'active', approvalStatus: 'approved', publishedAt: new Date(t0 * 1000),
      expiresAt: new Date((t0 + 4 * 3600) * 1000), analysis: 'ladder BE test',
      indicatorsJson: { exitPolicy: SIGNAL_EXIT_POLICY_TP_LADDER },
    }).returning();
    const candle = (dt: number, high: number, low: number, close: number) =>
      persistMarketCandles('XAU/USD', 'M5', [{ time: t0 + dt, open: close, high, low, close, volume: 1, isClosed: true }], 'test');
    await candle(300, 3604.5, 3600.5, 3604); // TP1 hit, SL sisa ke entry
    await evaluateSignalLifecycleTick({ liveQuotes: new Map() });
    let [row] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, sig.id));
    expect(row.status).toBe('tp1_reached');
    await candle(600, 3603, 3599.5, 3600); // balik ke entry
    await evaluateSignalLifecycleTick({ liveQuotes: new Map() });
    [row] = await db.select().from(tradingSignals).where(eq(tradingSignals.id, sig.id));
    expect(row.status).toBe('closed');
    expect(Number(row.realizedR)).toBeCloseTo(0.5); // 50% TP1 terkunci
    expect(Number(row.realizedPips)).toBeCloseTo(20, 0); // 0.5R x 40 pips
  });
});
