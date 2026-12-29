import { and, desc, eq, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { signalHistory, tradingSignals, userPreferences, users } from '../../db/schema.ts';
import { hasActiveVipSignalAccess } from './gamification.ts';
import { enqueueNotification, escapeTelegramMarkdown } from './telegram.ts';

/**
 * Alert sinyal XAU ke bot Telegram (varian B banner premium).
 * Opt-in eksplisit (signal_alert_opt_in, default false), hanya VIP Gold
 * ke atas. Enqueue idempoten per user/sinyal/tahap; antrean memeriksa
 * ulang opt-in + gate Gold saat pengiriman.
 */

export type SignalAlertStage = 'NEW' | 'TP1_HIT' | 'TP2_HIT' | 'TP3_HIT' | 'SL_HIT' | 'BE_CLOSED' | 'EXPIRED';

type SignalRow = typeof tradingSignals.$inferSelect;

const fmt = (n: number) => n.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pips = (from: number, to: number, direction: string) =>
  Math.round(Math.abs(to - from) * 10) * (direction === 'BUY' ? Math.sign(to - from) : Math.sign(from - to));

function entryMid(sig: SignalRow): number {
  const a = Number(sig.entryMin || 0);
  const b = Number(sig.entryMax || a);
  return a > 0 ? (a + (b > 0 ? b : a)) / 2 : 0;
}

export function formatSignalAlertCaption(sig: SignalRow, stage: SignalAlertStage, totalPips?: number | null): string {
  const entry = entryMid(sig);
  const sl = Number(sig.stopLossNum || sig.stopLoss);
  const tp1 = Number(sig.tp1Num || sig.tp1);
  const tp2 = sig.tp2Num || sig.tp2 ? Number(sig.tp2Num || sig.tp2) : null;
  const tp3 = sig.tp3Num || sig.tp3 ? Number(sig.tp3Num || sig.tp3) : null;
  const dir = sig.direction.toUpperCase();
  const arrow = dir === 'BUY' ? '▲' : '▼';
  const wib = new Date(sig.publishedAt).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });

  if (stage !== 'NEW') {
    const label: Record<string, string> = {
      TP1_HIT: '✅ *TP1 KENA* — tutup 50%, SL pindah ke entry',
      TP2_HIT: '✅ *TP2 KENA* — tutup 30%, SL pindah ke TP1',
      TP3_HIT: '🏆 *TP3 KENA* — tutup sisa 20%, sinyal selesai',
      SL_HIT: '🛑 *SL KENA* — sinyal selesai',
      BE_CLOSED: '🛡️ *SL DI ENTRY KENA* — sisa posisi tertutup break-even',
      EXPIRED: '⌛ *SINYAL EXPIRED* — batas waktu tercapai',
    };
    const lines = [
      label[stage] || `*Update sinyal ${stage}*`,
      `${arrow} *${escapeTelegramMarkdown(sig.instrument)} ${dir}* · ${escapeTelegramMarkdown(sig.timeframe)} · VIP GOLD+`,
      `Entry \`${fmt(entry)}\` · TP1 \`${fmt(tp1)}\`${tp2 ? ` · TP2 \`${fmt(tp2)}\`` : ''}${tp3 ? ` · TP3 \`${fmt(tp3)}\`` : ''} · SL \`${fmt(sl)}\``,
    ];
    if (totalPips !== null && totalPips !== undefined && Number.isFinite(totalPips)) {
      lines.push(`Hasil akhir: *${totalPips >= 0 ? '+' : ''}${totalPips.toFixed(1)} pips*`);
    }
    lines.push('_Live-test ensemble, belum terbukti profit. Kelola risiko Anda._');
    return lines.join('\n');
  }

  const lines = [
    `${arrow} *SINYAL ${dir} ${escapeTelegramMarkdown(sig.instrument)}* · ${escapeTelegramMarkdown(sig.timeframe)} · VIP GOLD+`,
    `Entry: \`${fmt(entry)}\` · ${wib} WIB`,
    `🎯 TP1: \`${fmt(tp1)}\` (${pips(entry, tp1, dir) >= 0 ? '+' : ''}${pips(entry, tp1, dir)} pips · tutup 50%)`,
  ];
  if (tp2) lines.push(`🎯 TP2: \`${fmt(tp2)}\` (${pips(entry, tp2, dir) >= 0 ? '+' : ''}${pips(entry, tp2, dir)} pips · tutup 30%)`);
  if (tp3) lines.push(`🎯 TP3: \`${fmt(tp3)}\` (${pips(entry, tp3, dir) >= 0 ? '+' : ''}${pips(entry, tp3, dir)} pips · tutup 20%)`);
  lines.push(`🛑 SL: \`${fmt(sl)}\` (${pips(entry, sl, dir)} pips · risiko maks)`);
  lines.push('TP1 kena → SL ke entry · TP2 kena → SL ke TP1');
  lines.push('_Live-test, belum terbukti profit · disarankan akun Zero Exness (komisi $5,50/lot/sisi, spread bisa tidak nol). Bukan jaminan profit._');
  return lines.join('\n');
}

async function eligibleRecipientIds(): Promise<number[]> {
  const rows = await db
    .select({ userId: userPreferences.userId, telegramId: users.telegramId })
    .from(userPreferences)
    .innerJoin(users, eq(users.id, userPreferences.userId))
    .where(eq(userPreferences.signalAlertOptIn, true));
  const ids: number[] = [];
  for (const r of rows) {
    if (!r.telegramId) continue;
    if (await hasActiveVipSignalAccess(db, r.userId)) ids.push(r.userId);
  }
  return ids;
}

export async function enqueueSignalAlert(sig: SignalRow, stage: SignalAlertStage, totalPips?: number | null): Promise<number> {
  if (sig.instrument.toUpperCase() !== 'XAU/USD') return 0;
  const recipients = await eligibleRecipientIds();
  if (recipients.length === 0) return 0;
  const caption = formatSignalAlertCaption(sig, stage, totalPips);
  let queued = 0;
  for (const userId of recipients) {
    const row = await enqueueNotification({
      userId,
      category: 'signal',
      title: stage === 'NEW' ? `Sinyal ${sig.direction} ${sig.instrument}` : `Update sinyal ${sig.instrument} ${stage}`,
      body: caption,
      payloadJson: { signalAlert: true, signalId: sig.id, stage, direction: sig.direction, caption },
      idempotencyKey: `signal-alert:${sig.id}:${stage}:${userId}`,
    });
    if (row) queued++;
  }
  return queued;
}

/** Sinyal baru terbit dalam jendela terakhir (dipanggil job scan). */
export async function enqueueRecentNewSignalAlerts(windowMinutes = 15): Promise<number> {
  const since = new Date(Date.now() - windowMinutes * 60_000);
  const rows = await db
    .select()
    .from(tradingSignals)
    .where(and(gte(tradingSignals.publishedAt, since), eq(tradingSignals.instrument, 'XAU/USD')))
    .orderBy(desc(tradingSignals.publishedAt))
    .limit(10);
  let total = 0;
  for (const sig of rows) {
    if (sig.approvalStatus !== 'approved') continue;
    total += await enqueueSignalAlert(sig, 'NEW');
  }
  return total;
}

const STAGE_MAP: Record<string, SignalAlertStage> = {
  TP1_HIT: 'TP1_HIT', TP2_HIT: 'TP2_HIT', TP3_HIT: 'TP3_HIT',
  SL_HIT: 'SL_HIT', BE_CLOSED: 'BE_CLOSED', EXPIRED: 'EXPIRED',
};

/** Milestone TP/SL terbaru dari signal_history (dipanggil job monitor). */
export async function enqueueRecentMilestoneAlerts(windowMinutes = 15): Promise<number> {
  const since = new Date(Date.now() - windowMinutes * 60_000);
  const rows = await db
    .select({ history: signalHistory, signal: tradingSignals })
    .from(signalHistory)
    .innerJoin(tradingSignals, eq(tradingSignals.id, signalHistory.signalId))
    .where(gte(signalHistory.createdAt, since))
    .orderBy(desc(signalHistory.createdAt))
    .limit(50);
  let total = 0;
  for (const { history, signal } of rows) {
    const snap = (history.snapshotJson || {}) as Record<string, unknown>;
    const stage = STAGE_MAP[String(snap.milestoneKey || '')];
    if (!stage) continue;
    const totalPips = signal.realizedPips !== null && signal.realizedPips !== undefined
      ? Number(signal.realizedPips) : null;
    total += await enqueueSignalAlert(signal, stage, totalPips);
  }
  return total;
}
