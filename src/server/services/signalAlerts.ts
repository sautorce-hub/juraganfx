import { and, asc, eq, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { notificationQueue, signalHistory, tradingSignals, userPreferences, users } from '../../db/schema.ts';
import { hasActiveVipSignalAccess } from './gamification.ts';
import { enqueueNotification, escapeTelegramMarkdown } from './telegram.ts';

/**
 * Alert Signal XAU ke bot Telegram (desain terminal glass premium2).
 * Opt-in eksplisit (signal_alert_opt_in, default false), hanya VIP Gold
 * ke atas. Enqueue idempoten per user/signal/tahap; antrean memeriksa
 * ulang opt-in + gate Gold saat pengiriman.
 *
 * Test public (user 30 Des 2026): signal full level + update TP/SL/BE
 * juga auto-post ke channel @Juragan_EA lewat antrean yang sama,
 * idempoten per signal/tahap dan kronologis. Matikan cepat dengan
 * env SIGNAL_CHANNEL_AUTOPOST=false (+ restart juragan-fx).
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

const fmtPips = (n: number) => {
  const r = Math.round(n * 10) / 10;
  const s = Number.isInteger(r)
    ? String(Math.abs(r))
    : Math.abs(r).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${r >= 0 ? '+' : '-'}${s}`;
};

function wibLabel(d: Date): string {
  const parts = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  return `${get('day')} ${get('month')}, ${get('hour')}.${get('minute')}`;
}

export function formatSignalAlertCaption(sig: SignalRow, stage: SignalAlertStage, totalPips?: number | null): string {
  const entry = entryMid(sig);
  const sl = Number(sig.stopLossNum || sig.stopLoss);
  const tp1 = Number(sig.tp1Num || sig.tp1);
  const tp2 = sig.tp2Num || sig.tp2 ? Number(sig.tp2Num || sig.tp2) : null;
  const tp3 = sig.tp3Num || sig.tp3 ? Number(sig.tp3Num || sig.tp3) : null;
  const dir = sig.direction.toUpperCase();
  const arrow = dir === 'BUY' ? '▲' : '▼';
  const instrument = escapeTelegramMarkdown(sig.instrument);
  const tp1Pips = pips(entry, tp1, dir);
  const lockedTp1 = Math.round(tp1Pips * 0.5 * 10) / 10;
  const lockedTp2 = Math.round((tp1Pips * 0.5 + (tp2 ? pips(entry, tp2, dir) * 0.3 : 0)) * 10) / 10;
  const finalPips = totalPips !== null && totalPips !== undefined && Number.isFinite(totalPips)
    ? Math.round(totalPips * 10) / 10
    : null;
  const hasilAkhir = (value: number) =>
    `${value >= 0 ? '📈' : '📉'} Hasil akhir *${fmtPips(value)} pips*`;

  if (stage === 'NEW') {
    const lines = [
      `${arrow} *SIGNAL ${dir} ${instrument} · ${escapeTelegramMarkdown(sig.timeframe)} · VIP GOLD+*`,
      `📍 Entry *${fmt(entry)}* · ${wibLabel(new Date(sig.publishedAt))} WIB`,
      `🎯 TP1 *${fmt(tp1)}* (${fmtPips(tp1Pips)} pips · tutup 50%)`,
    ];
    if (tp2) lines.push(`🎯 TP2 *${fmt(tp2)}* (${fmtPips(pips(entry, tp2, dir))} pips · tutup 30%)`);
    if (tp3) lines.push(`🏆 TP3 *${fmt(tp3)}* (${fmtPips(pips(entry, tp3, dir))} pips · tutup 20%)`);
    lines.push(`🛑 SL *${fmt(sl)}* (${fmtPips(pips(entry, sl, dir))} pips · risiko maks)`);
    lines.push('🔄 TP1 HIT → SL ke entry · TP2 HIT → SL ke TP1');
    return lines.join('\n');
  }

  switch (stage) {
    case 'TP1_HIT':
      return [
        `✅ *TP1 HIT · ${dir} ${instrument}*`,
        `📍 Entry ${fmt(entry)} → TP1 *${fmt(tp1)}*`,
        `🔒 Terkunci *${fmtPips(lockedTp1)} pips*, sisa 50% berjalan`,
        '🛡️ SL sekarang di entry, sisa posisi aman',
        `📌 SISA POSISI: SISA 50% MASIH JALAN${tp2 ? ` · target TP2 ${fmt(tp2)}` : ''}`,
      ].join('\n');
    case 'TP2_HIT':
      return [
        `✅ *TP2 HIT · ${dir} ${instrument}*`,
        `📍 Entry ${fmt(entry)} → TP2 *${fmt(tp2 ?? tp1)}*`,
        `🔒 Terkunci *${fmtPips(lockedTp2)} pips*, sisa 20% berjalan`,
        '🛡️ SL sekarang di TP1, sisa posisi aman',
        `📌 SISA POSISI: SISA 20% MASIH JALAN${tp3 ? ` · target TP3 ${fmt(tp3)}` : ''}`,
      ].join('\n');
    case 'TP3_HIT':
      return [
        `🏆 *TP3 HIT · ${dir} ${instrument}*`,
        `📍 Entry ${fmt(entry)} → TP3 *${fmt(tp3 ?? tp1)}*`,
        '📌 SISA POSISI: SISA 20% CLOSED · tertutup final',
        hasilAkhir(finalPips ?? Math.round((lockedTp2 + (tp3 ? pips(entry, tp3, dir) * 0.2 : 0)) * 10) / 10),
      ].join('\n');
    case 'SL_HIT':
      return [
        `🛑 *SL HIT · ${dir} ${instrument}*`,
        `📍 Entry ${fmt(entry)} → SL *${fmt(sl)}*`,
        hasilAkhir(finalPips ?? pips(entry, sl, dir)),
      ].join('\n');
    case 'BE_CLOSED':
      return [
        `⚖️ *BE HIT · ${dir} ${instrument}*`,
        '📍 Sisa 50% tertutup di entry',
        '📌 SISA POSISI: SISA 50% BE HIT · posisi selesai',
        hasilAkhir(finalPips ?? lockedTp1),
      ].join('\n');
    case 'EXPIRED':
      return [
        `⌛ *EXPIRED · ${dir} ${instrument}*`,
        `📍 Entry ${fmt(entry)} · batas waktu tercapai, sisa posisi ditutup`,
        '📌 SISA POSISI: SISA CLOSED · tertutup final',
        hasilAkhir(finalPips ?? 0),
      ].join('\n');
    default:
      return `*Update signal ${stage}*`;
  }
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

export function signalChannelAutopostEnabled(): boolean {
  const v = (process.env.SIGNAL_CHANNEL_AUTOPOST || '').trim().toLowerCase();
  return v !== 'false' && v !== '0' && v !== 'off';
}

export function signalChannelChatId(): string {
  const explicit = (process.env.SIGNAL_CHANNEL_CHAT_ID || '').trim();
  if (explicit) return explicit;
  const username = (process.env.TELEGRAM_CHANNEL_USERNAME || 'Juragan_EA').trim().replace(/^@+/, '');
  return `@${username}`;
}

export async function enqueueSignalAlert(sig: SignalRow, stage: SignalAlertStage, totalPips?: number | null): Promise<number> {
  if (sig.instrument.toUpperCase() !== 'XAU/USD') return 0;
  const caption = formatSignalAlertCaption(sig, stage, totalPips);
  const payloadJson = {
    signalAlert: true, signalId: sig.id, stage, direction: sig.direction, caption,
    timeframe: sig.timeframe, entry: entryMid(sig),
    tp1: Number(sig.tp1Num || sig.tp1),
    tp2: sig.tp2Num || sig.tp2 ? Number(sig.tp2Num || sig.tp2) : null,
    tp3: sig.tp3Num || sig.tp3 ? Number(sig.tp3Num || sig.tp3) : null,
    sl: Number(sig.stopLossNum || sig.stopLoss),
    totalPips: totalPips ?? null,
    publishedAt: sig.publishedAt ? new Date(sig.publishedAt).toISOString() : null,
  };
  const title = stage === 'NEW'
    ? `Signal ${sig.direction} ${sig.instrument}`
    : `Update signal ${sig.instrument} ${stage}`;
  let queued = 0;

  // Auto-post channel test public: full level + update, idempoten per
  // signal/tahap. Update tanpa postingan NEW di channel tidak diposting
  // (menghindari update yatim saat fitur baru diaktifkan di tengah signal).
  if (signalChannelAutopostEnabled()) {
    let postToChannel = stage === 'NEW';
    if (!postToChannel) {
      const [newPost] = await db
        .select({ id: notificationQueue.id })
        .from(notificationQueue)
        .where(eq(notificationQueue.idempotencyKey, `signal-channel:${sig.id}:NEW`))
        .limit(1);
      postToChannel = Boolean(newPost);
    }
    if (postToChannel) {
      const row = await enqueueNotification({
        userId: null,
        chatId: signalChannelChatId(),
        category: 'signal',
        title,
        body: caption,
        payloadJson: { ...payloadJson, channelPost: true },
        idempotencyKey: `signal-channel:${sig.id}:${stage}`,
      });
      if (row) queued++;
    }
  }

  const recipients = await eligibleRecipientIds();
  for (const userId of recipients) {
    const row = await enqueueNotification({
      userId,
      category: 'signal',
      title,
      body: caption,
      payloadJson,
      idempotencyKey: `signal-alert:${sig.id}:${stage}:${userId}`,
    });
    if (row) queued++;
  }
  return queued;
}

/** Signal baru terbit dalam jendela terakhir (dipanggil job scan). */
export async function enqueueRecentNewSignalAlerts(windowMinutes = 15): Promise<number> {
  const since = new Date(Date.now() - windowMinutes * 60_000);
  const rows = await db
    .select()
    .from(tradingSignals)
    .where(and(gte(tradingSignals.publishedAt, since), eq(tradingSignals.instrument, 'XAU/USD')))
    // Kronologis supaya postingan channel urut waktu terbit.
    .orderBy(asc(tradingSignals.publishedAt), asc(tradingSignals.id))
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
