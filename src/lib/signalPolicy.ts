// Signal-generation policy decided from the 10-15 Dec 2026 settled-signal
// diagnosis (45 settled: 5W/15L/25BE). These are deliberately plain
// constants so each restriction can be reversed in one place after a
// larger forward sample is available.
export const SIGNAL_EXIT_POLICY = 'tp1_partial_50_tp2_final' as const;
export const SIGNAL_TP1_PARTIAL_FRACTION = 0.5;
export const SIGNAL_GENERATION_DISABLED_TIMEFRAMES = new Set(['M30']);
export const SIGNAL_GENERATION_DISABLED_STRATEGIES = new Set(['mtf_confirmation']);
export const SIGNAL_LONDON_PAUSE_WIB = { startHour: 14, endHour: 20 } as const;

// Formation pause decided 16 Dec 2026: the entry analysis (confluence/AI
// scores) has not been proven to distinguish wins from losses, so no new
// signals are published while entry research/backtesting runs. Scanning and
// telemetry continue, and the lifecycle of any active signal is unaffected.
// Set to false (and redeploy) to resume signal formation.
export const SIGNAL_FORMATION_PAUSED = true;

export function isSignalGenerationLondonPause(now = new Date()): boolean {
  const wibHour = (now.getUTCHours() + 7) % 24;
  return wibHour >= SIGNAL_LONDON_PAUSE_WIB.startHour && wibHour < SIGNAL_LONDON_PAUSE_WIB.endHour;
}
