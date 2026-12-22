// Signal-generation policy decided from the 10-15 Dec 2026 settled-signal
// diagnosis (45 settled: 5W/15L/25BE). These are deliberately plain
// constants so each restriction can be reversed in one place after a
// larger forward sample is available.
export const SIGNAL_EXIT_POLICY = 'tp1_partial_50_tp2_final' as const;
export const SIGNAL_TP1_PARTIAL_FRACTION = 0.5;
// Only M5 and M15 may form signals (22 Dec 2026); everything else is off.
export const SIGNAL_GENERATION_DISABLED_TIMEFRAMES = new Set(['M1', 'M30', 'H1', 'H4', 'D1']);
export const SIGNAL_GENERATION_DISABLED_STRATEGIES = new Set(['mtf_confirmation']);
export const SIGNAL_LONDON_PAUSE_WIB = { startHour: 14, endHour: 20 } as const;

// Formation pause decided 16 Dec 2026 after entry research showed the
// confluence/AI entry has no proven edge. Later that evening the user
// explicitly asked to live-test the best >=5/day XAU logic from the
// high-frequency research (mtf_pullback) with BTC switched off, knowing its
// backtest: OOS 5.55 signals/day, WR 47.3%, PF 0.899, -65.45R, negative
// every year, break-even only at zero spread. This is a live test at the
// user's request, NOT a proven logic. Set SIGNAL_FORMATION_PAUSED back to
// true (and redeploy) to stop new signal formation immediately; lifecycle
// of any active signal is unaffected either way.
// Paused again 17 Dec 2026 after the live test repeated the backtest
// pattern (9 settled, -56.5 pips). Re-enabled 22 Dec 2026 at the user's
// explicit order ("signal hidupkan lagi pakai hanya m5 dan m15"), with
// history reset to zero and the trend bias moved H1 -> M15 EMA50. This
// M15-bias adaptation is NOT backtested and the logic is NOT proven
// positive; it runs because the user ordered it.
export const SIGNAL_FORMATION_PAUSED = false;
export const SIGNAL_FORMATION_LOGIC = 'mtf_pullback_xau' as const;
// Exact parameters from ~/workspace/juraganfx-xau-highfreq/backtest_highfreq.py
// (candidate mtf_pullback), adapted 22 Dec 2026 to M5/M15 only:
// M15 EMA50 bias from last closed M15 bar, M5 pullback
// near EMA63 (within 0.3xATR14), trigger close beyond prior M5 bar, active
// 07:00-21:00 UTC, SL 1.2xATR14(M5) skipped outside $1.50-$12, exit policy
// tp1_partial_50_tp2_final, max duration 4h, one active position, no entries
// Fri 20:00 UTC - Sun 22:00 UTC.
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
