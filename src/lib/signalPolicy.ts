// Signal-generation policy decided from the 10-15 Dec 2026 settled-signal
// diagnosis (45 settled: 5W/15L/25BE). These are deliberately plain
// constants so each restriction can be reversed in one place after a
// larger forward sample is available.
// Legacy/pullback-era exit: 50% at TP1 (1R), remainder break-even to TP2.
// Kept so signals already stamped with it keep their original lifecycle.
export const SIGNAL_EXIT_POLICY = 'tp1_partial_50_tp2_final' as const;
export const SIGNAL_TP1_PARTIAL_FRACTION = 0.5;
// Breakout live-test exit (23 Dec 2026): TP = 1R closes the full position,
// no partial, no break-even; max hold 90 minutes then expired.
export const SIGNAL_EXIT_POLICY_BREAKOUT = 'tp_1r_full_90m' as const;
// Only M5 and M15 may form signals (22 Dec 2026); everything else is off.
export const SIGNAL_GENERATION_DISABLED_TIMEFRAMES = new Set(['M1', 'M30', 'H1', 'H4', 'D1']);
export const SIGNAL_GENERATION_DISABLED_STRATEGIES = new Set(['mtf_confirmation']);
export const SIGNAL_LONDON_PAUSE_WIB = { startHour: 14, endHour: 20 } as const;

// Formation history: mtf_pullback live test 16-17 Dec 2026 (9 settled,
// -56.5 pips), paused, re-enabled M5/M15-only 22 Dec 2026 at the user's
// order with history reset; first signal settled -28.9 pips. On 23 Dec
// 2026 the user asked for >10 signals/day; research
// (juraganfx-xau-10perday-20261223) found NO candidate passing the bar
// after costs. breakout_momentum reached 11.84 signals/day OOS but with
// PF 0.780 and -13,490 pips — NOT proven profitable. The user explicitly
// chose to live-test it anyway ("Live-test breakout 11,8/hari, saya paham
// risikonya", 23 Dec 12:21 WIB). This runs as an unproven live test at the
// user's request, never as a proven/improved logic. Set
// SIGNAL_FORMATION_PAUSED back to true (and redeploy) to stop new signal
// formation immediately; lifecycle of any active signal is unaffected.
export const SIGNAL_FORMATION_PAUSED = false;
export const SIGNAL_FORMATION_LOGIC = 'breakout_momentum_xau' as const;
// Exact parameters from juraganfx-xau-10perday-20261223/backtest_10perday.py
// (candidate breakout_momentum), closed bars only:
// M5 close breaks the high/low of the prior 6 M5 bars, candle body >= 0.4
// of its range in the breakout direction, volatility filter ATR14(M15) >=
// median of the last 96 ATR14(M15) values (closed M15 bars), active
// 07:00-21:00 UTC, SL 0.9xATR14(M5) skipped outside $1.20-$9, TP = 1R
// full close (1:1, no partial/BE), max hold 90 minutes then expired, one
// active position, no entries Fri 20:00 UTC - Sun 22:00 UTC.
export const BREAKOUT_MOMENTUM_XAU = {
  donchianBars: 6,
  minBodyRatio: 0.4,
  atrPeriod: 14,
  m15AtrMedianBars: 96,
  slAtrMultiple: 0.9,
  slMinUsd: 1.2,
  slMaxUsd: 9,
  activeStartHourUtc: 7,
  activeEndHourUtc: 21,
  maxDurationMinutes: 90,
} as const;
// Previous live logic parameters, kept for the legacy evaluator/tests and
// for reading pullback-era signals. Not used for new formation anymore.
export const MTF_PULLBACK_XAU = {
  m15EmaPeriod: 50,
  m5EmaPeriod: 63,
  atrPeriod: 14,
  nearEmaAtrMultiple: 0.3,
  slAtrMultiple: 1.2,
  slMinUsd: 1.5,
  slMaxUsd: 12,
  activeStartHourUtc: 7,
  activeEndHourUtc: 21,
} as const;

export function isSignalGenerationLondonPause(now = new Date()): boolean {
  const wibHour = (now.getUTCHours() + 7) % 24;
  return wibHour >= SIGNAL_LONDON_PAUSE_WIB.startHour && wibHour < SIGNAL_LONDON_PAUSE_WIB.endHour;
}
