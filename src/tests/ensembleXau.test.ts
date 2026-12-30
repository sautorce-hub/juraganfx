import { describe, expect, it } from 'vitest';
process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
import { evaluateEnsembleXau } from '../server/services/signalEngine.ts';
import { ENSEMBLE_XAU, SIGNAL_FORMATION_LOGIC } from '../lib/signalPolicy.ts';
import { formatSignalDisplayStatus } from '../server/services/signalMonitor.ts';
import { SIGNAL_EXIT_POLICY_TP_LADDER } from '../lib/signalPolicy.ts';

// Senin 28 Des 2026, sesi mulai 07:00 UTC. Bar M5 tertutup berurutan.
const T0 = Date.UTC(2026, 11, 28, 7, 0) / 1000;
function flatBars(n: number, startSec = T0) {
  return Array.from({ length: n }, (_, i) => ({
    time: startSec + i * 300,
    open: 3600, high: 3601, low: 3599, close: 3600, volume: 100, isClosed: true,
  }));
}
function m15Flat(endBeforeSec: number) {
  return Array.from({ length: 120 }, (_, i) => ({
    time: endBeforeSec - (120 - i) * 900,
    open: 3600, high: 3601, low: 3599, close: 3600, volume: 100, isClosed: true,
  }));
}

describe('logic XAU adaptif per sesi 24 jam (LOGIC_24JAM.md gen_final)', () => {
  it('logic live = ensemble, maks hold 240 menit', () => {
    expect(SIGNAL_FORMATION_LOGIC).toBe('ensemble_xau');
    expect(ENSEMBLE_XAU.maxDurationMinutes).toBe(240);
  });

  it('sweep longgar: candidate TP1=1,0R TP2=1,6R TP3=2,0R berbeda', () => {
    const bars = flatBars(70);
    bars.push({ time: T0 + 70 * 300, open: 3599.2, high: 3600.6, low: 3597.5, close: 3600.4, volume: 100, isClosed: true });
    const r = evaluateEnsembleXau({ m5Bars: bars, m15Bars: [] });
    expect(r.decision).toBe('BUY');
    expect(r.component).toBe('sweep_longgar');
    const c = r.candidate!;
    expect(c.strategyCode).toBe('ensemble_xau');
    const risk = Math.abs(c.entryMin - c.stopLoss);
    expect(c.tp1 - c.entryMin).toBeCloseTo(1.0 * risk, 2);
    expect(c.tp2 - c.entryMin).toBeCloseTo(1.6 * risk, 2);
    expect(c.tp3 - c.entryMin).toBeCloseTo(2.0 * risk, 2);
    expect(new Set([c.tp1, c.tp2, c.tp3]).size).toBe(3);
    // SL x1,5 cap 60 pips: risk akhir tidak melebihi cap bila risk awal <= cap
    expect(risk).toBeLessThanOrEqual(6.01);
    expect(c.rawReasons.join(' ')).toContain('minimum 40 cap 60 pips');
    expect(risk).toBeGreaterThanOrEqual(4);
    expect(c.rawReasons.join(' ')).not.toContain('Zero');
    expect(c.rawReasons.join(' ')).not.toContain('belum terbukti');
    expect(c.rawReasons.join(' ')).toContain('PF 1,645');
    expect(c.rawReasons.join(' ')).toContain('15,8/hari');
    expect(c.rawReasons.join(' ')).toContain('TP1 1,0R');
  });

  it('risk kecil diangkat ke SL minimum 40 pips, TP1 40 pips', () => {
    const bars = Array.from({ length: 70 }, (_, i) => ({
      time: T0 + i * 300, open: 3600, high: 3600.2, low: 3599.8, close: 3600, volume: 100, isClosed: true,
    }));
    bars.push({ time: T0 + 70 * 300, open: 3599.8, high: 3600.25, low: 3599.3, close: 3600.15, volume: 100, isClosed: true });
    const r = evaluateEnsembleXau({ m5Bars: bars, m15Bars: [] });
    expect(r.decision).toBe('BUY');
    const c = r.candidate!;
    const risk = Math.abs(c.entryMin - c.stopLoss);
    expect(risk).toBeCloseTo(4, 2);
    expect(c.tp1 - c.entryMin).toBeCloseTo(4, 2);
    expect(c.tp2 - c.entryMin).toBeCloseTo(6.4, 2);
    expect(c.tp3 - c.entryMin).toBeCloseTo(8, 2);
  });

  it('trap menang prioritas atas sweep di bar yang sama', () => {
    const bars = flatBars(70);
    // bar lalu close tembus low Donchian6
    bars.push({ time: T0 + 70 * 300, open: 3599.5, high: 3599.8, low: 3597.8, close: 3598, volume: 100, isClosed: true });
    // bar sinyal: sweep low lagi + close balik masuk body besar (trap + sweep)
    bars.push({ time: T0 + 71 * 300, open: 3598, high: 3600.8, low: 3597, close: 3600.5, volume: 100, isClosed: true });
    const r = evaluateEnsembleXau({ m5Bars: bars, m15Bars: [] });
    expect(r.decision).toBe('BUY');
    expect(r.component).toBe('failed_breakout_trap');
    // SL trap dari 0,9xATR diangkat lantai minimum 40 pips
    expect(Math.abs(r.candidate!.entryMin - r.candidate!.stopLoss)).toBeGreaterThanOrEqual(4);
  });

  it('VWAP mean-reversion longgar terpicu saat harga jauh di bawah VWAP sesi', () => {
    const bars = Array.from({ length: 70 }, (_, i) => {
      const close = 3635 - i * 0.5;
      return {
        time: T0 + i * 300, open: close + 0.4, high: close + 0.7,
        low: close - 0.7, close, volume: 100, isClosed: true,
      };
    });
    bars.push({ time: T0 + 70 * 300, open: 3600.3, high: 3602.3, low: 3599.9, close: 3601.35, volume: 100, isClosed: true });
    const r = evaluateEnsembleXau({ m5Bars: bars, m15Bars: [] });
    expect(r.decision).toBe('BUY');
    expect(r.component).toBe('vwap_mr_longgar');
  });

  it('breakout momentum butuh volatilitas M15 >= median 96', () => {
    const bars = flatBars(70);
    bars.push({ time: T0 + 70 * 300, open: 3600.5, high: 3602.8, low: 3600.2, close: 3602.5, volume: 100, isClosed: true });
    const lastTime = T0 + 70 * 300;
    const ok = evaluateEnsembleXau({ m5Bars: bars, m15Bars: m15Flat(lastTime - 600) });
    expect(ok.decision).toBe('BUY');
    expect(ok.component).toBe('breakout_momentum');
    const noM15 = evaluateEnsembleXau({ m5Bars: bars, m15Bars: [] });
    expect(noM15.decision).toBe('NO_TRADE');
  });

  it('sesi Asia aktif (dulu di luar jam), malam hanya VWAP ekstrem, weekend freeze tetap', () => {
    // Senin 00:00 UTC = 07:00 WIB sesi Asia: setup yang dulu ditolak
    // jam aktif sekarang terbit.
    const asia = flatBars(70, Date.UTC(2026, 11, 28, 0, 0) / 1000);
    asia.push({ time: Date.UTC(2026, 11, 28, 5, 50) / 1000, open: 3599.2, high: 3600.6, low: 3597.5, close: 3600.4, volume: 100, isClosed: true });
    expect(evaluateEnsembleXau({ m5Bars: asia, m15Bars: [] }).decision).toBe('BUY');
    // Malam 00-06 WIB (17-23 UTC): bentuk sweep saja tidak cukup.
    const malam = flatBars(70, Date.UTC(2026, 11, 28, 17, 0) / 1000);
    malam.push({ time: Date.UTC(2026, 11, 28, 22, 50) / 1000, open: 3599.2, high: 3600.6, low: 3597.5, close: 3600.4, volume: 100, isClosed: true });
    expect(evaluateEnsembleXau({ m5Bars: malam, m15Bars: [] }).decision).toBe('NO_TRADE');
    // Jumat 1 Jan 2027 20:00 UTC = freeze weekend
    const fri = flatBars(70, Date.UTC(2027, 0, 1, 14, 5) / 1000);
    fri.push({ time: Date.UTC(2027, 0, 1, 20, 0) / 1000, open: 3599.2, high: 3600.6, low: 3597.5, close: 3600.4, volume: 100, isClosed: true });
    expect(evaluateEnsembleXau({ m5Bars: fri, m15Bars: [] }).decision).toBe('NO_TRADE');
  });

  it('range fade Asia menang prioritas atas sweep di tepi Donchian24', () => {
    const bars = flatBars(70, Date.UTC(2026, 11, 28, 0, 0) / 1000);
    bars.push({ time: Date.UTC(2026, 11, 28, 5, 50) / 1000, open: 3600.6, high: 3601.2, low: 3599.8, close: 3599.9, volume: 100, isClosed: true });
    const r = evaluateEnsembleXau({ m5Bars: bars, m15Bars: [] });
    expect(r.decision).toBe('SELL');
    expect(r.component).toBe('range_fade');
    expect(r.reasons.join(' ')).toContain('Asia 06-14 WIB');
  });

  it('VWAP ekstrem malam terpicu saat z rolling <= -2 body besar', () => {
    const start = Date.UTC(2026, 11, 28, 17, 0) / 1000;
    const bars = Array.from({ length: 70 }, (_, i) => {
      const close = i < 60 ? 3655 - i * 0.1 : 3646 - (i - 60) * 3;
      return {
        time: start + i * 300, open: close + 0.4, high: close + 0.7,
        low: close - 0.7, close, volume: 100, isClosed: true,
      };
    });
    bars.push({ time: start + 70 * 300, open: 3616.3, high: 3619.3, low: 3615.9, close: 3618.3, volume: 100, isClosed: true });
    const r = evaluateEnsembleXau({ m5Bars: bars, m15Bars: [] });
    expect(r.decision).toBe('BUY');
    expect(r.component).toBe('vwap_ekstrem_malam');
    expect(r.reasons.join(' ')).toContain('Malam 00-06 WIB');
  });

  it('risk di luar batas komponen dilewati', () => {
    const bars = flatBars(70);
    bars.push({ time: T0 + 70 * 300, open: 3592, high: 3600.6, low: 3585, close: 3600.4, volume: 100, isClosed: true });
    const r = evaluateEnsembleXau({ m5Bars: bars, m15Bars: [] });
    expect(r.decision).toBe('NO_TRADE');
    expect(r.reasons.join(' ')).toContain('di luar batas riset');
  });

  it('label tahap expired setelah TP1/TP2 jujur', () => {
    const base = { status: 'closed', closedAt: new Date(), realizedR: '0.6', evaluationNotes: 'Max duration 240 menit: sisa posisi ditutup di harga terakhir (0.60R weighted).' };
    expect(formatSignalDisplayStatus({ ...base, indicatorsJson: { exitPolicy: SIGNAL_EXIT_POLICY_TP_LADDER, tp1Hit: true, tp2Hit: false } } as any, true)).toBe('EXPIRED · TP1 HIT');
    expect(formatSignalDisplayStatus({ ...base, indicatorsJson: { exitPolicy: SIGNAL_EXIT_POLICY_TP_LADDER, tp1Hit: true, tp2Hit: true } } as any, true)).toBe('EXPIRED · TP2 HIT');
    expect(formatSignalDisplayStatus({ ...base, evaluationNotes: 'TP1 partial 50% locked (+0.50R weighted); remainder closed at entry break-even.', indicatorsJson: { exitPolicy: SIGNAL_EXIT_POLICY_TP_LADDER, tp1Hit: true, tp2Hit: false } } as any, true)).toBe('TP1 HIT · BE');
  });
});
