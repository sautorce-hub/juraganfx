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
// Sniper cepat first exit (28 Dec 2026): TP = 1.2R closed the full
// position. Kept so signals stamped with it keep their lifecycle.
export const SIGNAL_EXIT_POLICY_SNIPER_CEPAT = 'tp_1p2r_full_60m' as const;
// TP ladder exit ordered by the user 28 Dec 2026 21:18 WIB after TP1/TP2/TP3
// were shown identical: TP1=1R closes 50% and moves SL to entry, TP2 closes
// 30% and moves SL to TP1, TP3 closes the last 20%. Distance chosen by
// backtest on real Dukascopy XAUUSD M5 (XAU_ASLI.md): D 1R/1.8R/2.5R best
// of A/B/D OOS PF 0.884, still <1 after costs — unproven live-test.
export const SIGNAL_EXIT_POLICY_TP_LADDER = 'tp_ladder_1r18r25r_240m' as const;
export const SIGNAL_EXIT_POLICY_TP_LADDER_V1 = 'tp_ladder_1r2r3r_240m' as const;
// TP1 0.8R variant approved by user 29 Dec 2026 21:12 WIB (WR_NAIK.md):
// TP1 closer (0.8R, no longer 1:1 with SL) raised TP1 hit rate
// 56.5% -> 62.6% in Nov 2026 backtest without reducing volume
// (14.38/day, PF 1.233, +1,560 pips, Zero-account cost). TP2/TP3 stay
// 1.8R/2.5R, partials 50/30/20, SL to entry after TP1, to TP1 after TP2.
export const SIGNAL_EXIT_POLICY_TP_LADDER_08 = 'tp_ladder_08r18r25r_240m' as const;
// TP2 1.6R / TP3 2.2R variant approved by user 30 Dec 2026 00:25 WIB
// (TP2_DEKAT.md): TP1->TP2 gap was 1.0R (~60 pips in the user's
// screenshot). Nov 2026 backtest Zero cost: 14.81/day, TP1 hit 63.3%,
// TP2 hit 28.0%, PF 1.249, +1,693 pips; week 24-30 Nov PF 1.537
// +772 pips, the only variant beating the previous ladder in both
// periods. Partials 50/30/20, SL to entry after TP1, to TP1 after TP2.
// Older signals keep their stamped policy; only new ensemble signals
// use this ladder.
export const SIGNAL_EXIT_POLICY_TP_LADDER_08_16_22 = 'tp_ladder_08r16r22r_240m' as const;
// TP 1.0/1.6/2.0R variant approved by user 30 Dec 2026 17:33 WIB
// (JARAK_SEMUA.md, grid 36 combos, week 24-30 Nov 2026 only,
// Zero cost): TP1 back to 1:1 with SL, BE fell 37.9% -> 20.0%,
// 13.0/day, TP HIT 60/40/23%, PF 1.494, +916 pips. Partials
// 50/30/20, SL to entry after TP1, to TP1 after TP2. Older signals
// keep their stamped policy; only new ensemble signals use this.
export const SIGNAL_EXIT_POLICY_TP_LADDER_10_16_20 = 'tp_ladder_1r16r2r_240m' as const;
export const SIGNAL_TP_LADDER_FRACTIONS = { tp1: 0.5, tp2: 0.3, tp3: 0.2 } as const;
export const SIGNAL_TP_LADDER_MAX_MINUTES = 240;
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
// On 28 Dec 2026 the user replaced breakout with sniper cepat candidate A
// (juraganfx-sniper-cepat-20261228): OOS 7.19 signals/day, PF 0.949,
// -43.7R after $0.40/trade cost — still NOT proven profitable. The user
// explicitly chose to live-test it anyway ("Live-test sniper cepat, saya
// paham risikonya", 28 Dec 18:37 WIB). History is NOT reset.
// On 29 Dec 2026 00:00 WIB the user replaced sniper cepat with the
// >10/day ensemble ("pakai ini aja live nya") after the Exness Zero
// account-cost backtest (juraganfx-10perhari-xau-asli-20261228/
// ACCOUNT_ZERO.md, Dukascopy XAUUSD M5, TP ladder 1/1.8/2.5R):
// Zero cost (commission $5.50/lot/side = 1.1 pips/signal, spread assumed
// 0) OOS 15.29/day PF 0.982 -1,504 pips. On 29 Dec 2026 15:38 WIB the
// user approved SL x1.5 minimum 40 capped at 60 pips (SL_WAJAR.md): risk akhir =
// max(risk awal, min(1.5 x risk awal, $6.00)), TP ladder unchanged.
// OOS 13.37/day PF 1.013 +1,028 pips, avg SL 64 pips; in-sample still
// negative PF 0.950. On 29 Dec 2026 21:12 WIB the user approved TP1
// 0.8R (WR_NAIK.md, Nov 2026 backtest: 14.38/day, TP1 hit 62.6%,
// PF 1.233, +1,560 pips, Zero cost) to raise hit rate without losing
// volume, accepting TP1:SL is no longer 1:1. Still NOT proven
// profitable; live-test at the user's explicit choice. XAUUSD spread
// on Zero can be non-zero.
export const SIGNAL_FORMATION_LOGIC = 'ensemble_xau' as const;
export const SIGNAL_LOGIC_LABEL_ID =
  'Sinyal XAU adaptif per sesi 24 jam';
export const SIGNAL_ZERO_NOTE_ID =
  'Backtest seminggu terakhir: 15,8/hari, TP1 HIT 61%, BE 15%, PF 1,645 +1.336 pips, TP bertingkat 1,0R/1,6R/2,0R, SL x1,5 minimum 40 cap 60 pips, logic adaptif per sesi 24 jam.';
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
// Exact parameters from juraganfx-sniper-cepat-20261228/backtest_sniper_cepat.py
// (candidate A sweep_cepat), closed M5 bars only: wick breaks the high/low
// of the prior 6 M5 bars and closes back inside, rejection body >= 0.35 of
// range against the sweep, active 07:00-21:00 UTC, SL outside the sweep
// wick + 0.1xATR14(M5), skipped when risk outside $0.80-$9. Exit is the
// TP ladder above (TP1 1R/50%/SL entry, TP2 1.8R/30%/SL TP1, TP3 2.5R/20%),
// max hold 240 minutes then remainder closes at market, one active
// position, no entries Fri 20:00 UTC - Sun 22:00 UTC. No M15 volatility
// filter (candidate A has none).
export const SNIPER_CEPAT_XAU = {
  donchianBars: 6,
  minBodyRatio: 0.35,
  atrPeriod: 14,
  slWickBufferAtrMultiple: 0.1,
  slMinUsd: 0.8,
  slMaxUsd: 9,
  activeStartHourUtc: 7,
  activeEndHourUtc: 21,
  maxDurationMinutes: 240,
} as const;
// Exact ensemble definition from
// juraganfx-10perhari-xau-asli-20261228/backtest_10perhari.py
// (CANDIDATES 5_ensemble), closed M5 bars, session 07:00-21:00 UTC,
// weekend freeze Fri 20:00 UTC - Sun 22:00 UTC, one active position:
// gabungan 4 komponen di bar yang sama; arah berlawanan di bar sama
// dibuang semua; arah sama ambil prioritas
// trap > sweep longgar > VWAP MR longgar > breakout momentum, dan
// SL/batas risk komponen terpilih yang dipakai (tanpa fallback ke
// prioritas bawah bila risk di luar batas, sama seperti simulator).
// 1) failed_breakout_trap: bar lalu close tembus Donchian6, bar ini
//    close kembali ke dalam + body berlawanan >=0,5 -> fade.
//    SL 0,9xATR14(M5), risk $1,20-$9.
// 2) sweep_longgar: wick tembus Donchian6, close balik masuk, body
//    rejection >=0,25. SL luar wick + 0,1xATR, risk $0,80-$9.
// 3) vwap_mr_longgar: |z VWAP sesi dari 07:00 UTC| >= 1,0 (sd>=0,3) +
//    candle berbalik body >=0,35, close melewati tengah range.
//    SL ekstrem 4 bar terakhir + 0,15xATR, risk $0,80-$12.
// 4) breakout_momentum: close tembus Donchian6 body >=0,4 searah +
//    ATR14(M15) >= median 96 bar M15 tertutup. SL 0,9xATR, risk
//    $1,20-$9.
// Exit TP ladder 1R/50%/SL entry, 1,8R/30%/SL TP1, 2,5R/20%,
// maks hold 240 menit.
export const ENSEMBLE_XAU = {
  donchianBars: 6,
  atrPeriod: 14,
  trapMinBodyRatio: 0.5,
  sweepMinBodyRatio: 0.25,
  sweepSlWickBufferAtrMultiple: 0.1,
  vwapZThreshold: 1.0,
  vwapMinSdUsd: 0.3,
  vwapMinBodyRatio: 0.35,
  vwapSlExtremeBars: 4,
  vwapSlBufferAtrMultiple: 0.15,
  momentumMinBodyRatio: 0.4,
  m15AtrMedianBars: 96,
  atrSlMultiple: 0.9,
  activeStartHourUtc: 7,
  activeEndHourUtc: 21,
  maxDurationMinutes: 240,
  // Logic adaptif per sesi 24 jam (user 30 Dec 2026 19:38 WIB,
  // LOGIC_24JAM.md, backtest_logic24jam.py gen_final, week 24-30 Nov
  // 2026: 15,8/day, TP1 HIT 60,8%, BE 15,2%, PF 1,645, +1.336 pips).
  // Asia 06-14 WIB: range fade Donchian24 (lebar < 4,5xATR, body
  // >=0,35, SL luar wick + 0,1xATR, risk $0,80-$9) > VWAP MR rolling
  // 48 bar z>=1,5 > sweep. London 14-19 + NY 19-00 WIB: ensemble
  // trap > sweep > VWAP sesi > breakout (inti lama). Malam 00-06 WIB:
  // hanya VWAP ekstrem rolling 48 bar z>=2,0 body >=0,5 (tanpa syarat
  // close melewati tengah range), risk $0,80-$12. Weekend freeze dan
  // exit TP ladder 1,0/1,6/2,0R tidak berubah.
  rangeDonchianBars: 24,
  rangeMaxWidthAtrMultiple: 4.5,
  rangeFadeMinBodyRatio: 0.35,
  rollingVwapBars: 48,
  asiaVwapZThreshold: 1.5,
  nightVwapZThreshold: 2.0,
  nightMinBodyRatio: 0.5,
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
