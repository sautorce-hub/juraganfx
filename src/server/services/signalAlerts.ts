import { and, asc, desc, eq, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { signalHistory, tradingSignals, userPreferences, users } from '../../db/schema.ts';
import { hasActiveVipSignalAccess } from './gamification.ts';
import { enqueueNotification, escapeTelegramMarkdown } from './telegram.ts';

/**
 * Alert sinyal XAU ke bot Telegram (redesign chart analisa per sinyal).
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

  const signed = (n: number) => `${n >= 0 ? '+' : ''}${n}`;
  if (stage !== 'NEW') {
    const label: Record<string, string> = {
      TP1_HIT: '✅ *TP1 HIT* — tutup 50%, SL pindah ke entry',
      TP2_HIT: '✅ *TP2 HIT* — tutup 30%, SL pindah ke TP1',
      TP3_HIT: '🏆 *TP3 HIT* — tutup sisa 20%, sinyal selesai',
      SL_HIT: '🛑 *SL HIT* — sinyal selesai',
      BE_CLOSED: '🛡️ *BE* — SL di entry HIT, sisa posisi tertutup',
      EXPIRED: '⌛ *SINYAL EXPIRED* — batas waktu tercapai',
    };
    const stagePips: Record<string, number> = {
      TP1_HIT: Math.round(pips(entry, tp1, dir) * 0.5 * 10) / 10,
      TP2_HIT: tp2 ? Math.round(pips(entry, tp2, dir) * 0.3 * 10) / 10 : 0,
      TP3_HIT: tp3 ? Math.round(pips(entry, tp3, dir) * 0.2 * 10) / 10 : 0,
      SL_HIT: pips(entry, sl, dir),
      BE_CLOSED: 0,
      EXPIRED: 0,
    };
    const lines = [
      label[stage] || `*Update sinyal ${stage}*`,
      `${arrow} *${escapeTelegramMarkdown(sig.instrument)} ${dir}* · ${escapeTelegramMarkdown(sig.timeframe)} · *VIP GOLD+*`,
      `Entry *${fmt(entry)}* · TP1 *${fmt(tp1)}*${tp2 ? ` · TP2 *${fmt(tp2)}*` : ''}${tp3 ? ` · TP3 *${fmt(tp3)}*` : ''} · SL *${fmt(sl)}*`,
    ];
    if (stage === 'TP1_HIT' || stage === 'TP2_HIT' || stage === 'TP3_HIT') {
      lines.push(`💰 Tahap ini terkunci: *${signed(stagePips[stage])} pips*`);
    }
    if (totalPips !== null && totalPips !== undefined && Number.isFinite(totalPips)) {
      const done = stage === 'TP3_HIT' || stage === 'SL_HIT' || stage === 'BE_CLOSED' || stage === 'EXPIRED';
      lines.push(`${done ? '🏁 Hasil akhir' : '📊 Hasil sementara'}: *${signed(Math.round(totalPips * 10) / 10)} pips*`);
    }
    if (stage === 'TP1_HIT') lines.push('🛡️ Sisa 50% aman: SL sekarang di entry.');
    if (stage === 'TP2_HIT') lines.push('🛡️ Sisa 20% aman: SL sekarang di TP1.');
    lines.push('_Kelola risiko Anda._');
    return lines.join('\n');
  }

  const lines = [
    `${arrow} *SINYAL ${dir} ${escapeTelegramMarkdown(sig.instrument)}* · ${escapeTelegramMarkdown(sig.timeframe)} · *VIP GOLD+*`,
    `📍 Entry *${fmt(entry)}* · ${wib} WIB`,
    `🎯 *TP1 ${fmt(tp1)}* (${signed(pips(entry, tp1, dir))} pips · tutup 50%)`,
  ];
  if (tp2) lines.push(`🎯 *TP2 ${fmt(tp2)}* (${signed(pips(entry, tp2, dir))} pips · tutup 30%)`);
  if (tp3) lines.push(`🏆 *TP3 ${fmt(tp3)}* (${signed(pips(entry, tp3, dir))} pips · tutup 20%)`);
  lines.push(`🛑 *SL ${fmt(sl)}* (${pips(entry, sl, dir)} pips · risiko maks)`);
  lines.push('🔁 TP1 HIT → SL ke entry · TP2 HIT → SL ke TP1');
  lines.push('_Akun Zero Exness disarankan (komisi $5,50/lot/sisi, spread bisa tidak nol)._');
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
      payloadJson: {
        signalAlert: true, signalId: sig.id, stage, direction: sig.direction, caption,
        timeframe: sig.timeframe, entry: entryMid(sig),
        tp1: Number(sig.tp1Num || sig.tp1),
        tp2: sig.tp2Num || sig.tp2 ? Number(sig.tp2Num || sig.tp2) : null,
        tp3: sig.tp3Num || sig.tp3 ? Number(sig.tp3Num || sig.tp3) : null,
        sl: Number(sig.stopLossNum || sig.stopLoss),
        totalPips: totalPips ?? null,
        publishedAt: sig.publishedAt ? new Date(sig.publishedAt).toISOString() : null,
      },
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
    // Kronologis: TP1 HIT harus terkirim sebelum BE_CLOSED bila keduanya
    // terjadi dalam tick monitor yang sama (sebelumnya desc membuat BE
    // sampai duluan, lalu TP1 terlihat seperti posisi masih berjalan).
    .orderBy(asc(signalHistory.createdAt), asc(signalHistory.id))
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
