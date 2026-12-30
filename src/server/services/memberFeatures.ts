import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  cashbackTransactions,
  dailyCheckins,
  marketAlerts,
  memberActivityEvents,
  memberDailyMissionClaims,
  memberPollVotes,
  notifications,
  paperPositions,
  tradingJournalEntries,
  userPreferences,
  users,
} from '../../db/schema.ts';
import { awardRewardPointsTx, getUserTradingMetrics, getUserVipSummary, getWibTimeContext, hasActiveVipSignalAccess } from './gamification.ts';
import { LedgerError } from './ledger.ts';
import { getXauLive } from './marketData.ts';
import { dispatchTelegramNotification } from './telegram.ts';

/**
 * Fitur member asli konsep D. Semua data tersimpan di Postgres dan
 * terikat user login. Tidak ada angka contoh di sini.
 */

// Semua misi bisa diselesaikan member Bronze (panel misi digerbang Bronze),
// tidak ada misi yang butuh fitur Silver/Platinum.
export const DAILY_MISSIONS = [
  { code: 'login_today', name: 'Login hari ini', pts: 10 },
  { code: 'checkin_today', name: 'Check-in reward hari ini', pts: 15 },
  { code: 'signals_today', name: 'Buka Signal Room XAU', pts: 10 },
  { code: 'rewards_today', name: 'Buka Beranda Personal/Gamifikasi', pts: 10 },
  { code: 'paper_today', name: 'Buka 1 posisi latihan (paper)', pts: 15 },
] as const;

function wibDayStartUtc(todayStr: string): Date {
  // todayStr is WIB (UTC+7) calendar date; start of that day in UTC.
  return new Date(`${todayStr}T00:00:00+07:00`);
}

async function missionDone(userId: number, code: string, todayStr: string): Promise<boolean> {
  const start = wibDayStartUtc(todayStr);
  switch (code) {
    case 'login_today':
      return true; // klaim hanya bisa dilakukan user yang sedang login
    case 'signals_today':
    case 'rewards_today': {
      const action = code === 'signals_today' ? 'signals_opened' : 'rewards_opened';
      const rows = await db.select().from(memberActivityEvents)
        .where(and(eq(memberActivityEvents.userId, userId), eq(memberActivityEvents.action, action), eq(memberActivityEvents.eventDate, todayStr)));
      return rows.length > 0;
    }
    case 'checkin_today': {
      const rows = await db.select().from(dailyCheckins)
        .where(and(eq(dailyCheckins.userId, userId), eq(dailyCheckins.checkinDate, todayStr)));
      return rows.length > 0;
    }
    case 'journal_today': {
      const rows = await db.select({ id: tradingJournalEntries.id }).from(tradingJournalEntries)
        .where(and(eq(tradingJournalEntries.userId, userId), gte(tradingJournalEntries.createdAt, start))).limit(1);
      return rows.length > 0;
    }
    case 'poll_today': {
      const rows = await db.select().from(memberPollVotes)
        .where(and(eq(memberPollVotes.userId, userId), eq(memberPollVotes.pollDate, todayStr)));
      return rows.length > 0;
    }
    case 'paper_today': {
      const rows = await db.select({ id: paperPositions.id }).from(paperPositions)
        .where(and(eq(paperPositions.userId, userId), gte(paperPositions.openedAt, start))).limit(1);
      return rows.length > 0;
    }
    default:
      return false;
  }
}

export async function getDailyMissions(userId: number) {
  const { todayStr } = getWibTimeContext();
  const claims = await db.select().from(memberDailyMissionClaims)
    .where(and(eq(memberDailyMissionClaims.userId, userId), eq(memberDailyMissionClaims.missionDate, todayStr)));
  const claimed = new Set(claims.map((c) => c.missionCode));
  const missions = [];
  for (const m of DAILY_MISSIONS) {
    missions.push({
      code: m.code,
      name: m.name,
      pts: m.pts,
      done: await missionDone(userId, m.code, todayStr),
      claimed: claimed.has(m.code),
    });
  }
  return { date: todayStr, missions };
}

export async function claimDailyMission(userId: number, code: string) {
  const mission = DAILY_MISSIONS.find((m) => m.code === code);
  if (!mission) throw new LedgerError('Misi tidak ditemukan', 404);
  const { todayStr } = getWibTimeContext();
  if (!(await missionDone(userId, code, todayStr))) {
    throw new LedgerError('Misi ini belum selesai hari ini', 400);
  }
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!locked) throw new LedgerError('User not found', 404);
    const inserted = await tx.insert(memberDailyMissionClaims)
      .values({ userId, missionCode: code, missionDate: todayStr, pointsAwarded: mission.pts })
      .onConflictDoNothing()
      .returning();
    if (inserted.length === 0) {
      throw new LedgerError('Misi ini sudah diklaim hari ini', 409);
    }
    const award = await awardRewardPointsTx(tx, {
      userId,
      points: mission.pts,
      category: 'mission_claim',
      referenceType: 'daily_mission',
      referenceId: `${code}:${todayStr}`,
      idempotencyKey: `daily_mission:${userId}:${code}:${todayStr}`,
      description: `Misi harian: ${mission.name} (${todayStr})`,
    });
    return { claimedPoints: mission.pts, pointsBalance: award.user?.rewardPointsBalance ?? null, duplicate: award.duplicate };
  });
}

export async function recordMemberActivity(userId: number, action: string) {
  const allowed = new Set(['calendar_opened', 'signals_opened', 'rewards_opened']);
  if (!allowed.has(action)) throw new LedgerError('Aksi tidak dikenal', 400);
  const { todayStr } = getWibTimeContext();
  await db.insert(memberActivityEvents)
    .values({ userId, action, eventDate: todayStr })
    .onConflictDoNothing();
  return { ok: true, action, date: todayStr };
}

// --- Smart Alert XAU (tabel market_alerts yang sudah ada) ---
export async function listXauAlerts(userId: number) {
  const rows = await db.select().from(marketAlerts)
    .where(and(eq(marketAlerts.userId, userId), eq(marketAlerts.symbol, 'XAU/USD')))
    .orderBy(desc(marketAlerts.createdAt)).limit(50);
  return rows.map((a) => ({
    id: a.id,
    level: a.targetValue ? Number(a.targetValue) : null,
    condition: a.conditionType,
    isActive: a.isActive,
    triggeredAt: a.triggeredAt,
    createdAt: a.createdAt,
  }));
}

export async function createXauAlert(userId: number, level: number) {
  if (!Number.isFinite(level) || level <= 0) throw new LedgerError('Level harga tidak valid', 400);
  const xau = await getXauLive();
  if (!xau.available) throw new LedgerError('Harga XAU live sedang tidak tersedia, coba lagi sebentar', 503);
  const condition = level >= xau.price ? 'price_above' : 'price_below';
  const [created] = await db.insert(marketAlerts).values({
    userId,
    symbol: 'XAU/USD',
    conditionType: condition,
    targetValue: level.toFixed(6),
    isActive: true,
  }).returning();
  return { id: created.id, level, condition, currentPrice: xau.price, isActive: true };
}

export async function setXauAlertActive(userId: number, id: number, isActive: boolean) {
  const updated = await db.update(marketAlerts)
    .set({ isActive, triggeredAt: isActive ? null : undefined })
    .where(and(eq(marketAlerts.id, id), eq(marketAlerts.userId, userId)))
    .returning();
  if (updated.length === 0) throw new LedgerError('Alert tidak ditemukan', 404);
  return { ok: true, id, isActive };
}

export async function deleteXauAlert(userId: number, id: number) {
  const deleted = await db.delete(marketAlerts)
    .where(and(eq(marketAlerts.id, id), eq(marketAlerts.userId, userId)))
    .returning();
  if (deleted.length === 0) throw new LedgerError('Alert tidak ditemukan', 404);
  return { ok: true, id };
}

/** Dicek berkala oleh job xau_price_alerts (60 detik). */
export async function checkXauPriceAlerts(): Promise<{ checked: number; triggered: number; price: number | null }> {
  const active = await db.select().from(marketAlerts)
    .where(and(eq(marketAlerts.symbol, 'XAU/USD'), eq(marketAlerts.isActive, true)));
  if (active.length === 0) return { checked: 0, triggered: 0, price: null };
  const xau = await getXauLive();
  if (!xau.available) return { checked: active.length, triggered: 0, price: null };
  let triggered = 0;
  for (const al of active) {
    const target = al.targetValue ? Number(al.targetValue) : null;
    if (target === null) continue;
    const fired =
      (al.conditionType === 'price_above' && xau.price >= target) ||
      (al.conditionType === 'price_below' && xau.price <= target);
    if (!fired) continue;
    // Tandai dulu (atomik per baris aktif) supaya tidak dobel kirim.
    const marked = await db.update(marketAlerts)
      .set({ isActive: false, triggeredAt: new Date() })
      .where(and(eq(marketAlerts.id, al.id), eq(marketAlerts.isActive, true)))
      .returning();
    if (marked.length === 0) continue;
    triggered++;
    await dispatchTelegramNotification({
      userId: al.userId,
      category: 'signal',
      title: '🔔 Smart Alert XAU tersentuh',
      body: `XAU/USD sekarang $${xau.price.toFixed(2)} (${xau.source}), menyentuh level alert kamu $${target.toFixed(2)}.`,
    }).catch((err) => console.error('XAU alert notify failed:', err));
  }
  return { checked: active.length, triggered, price: xau.price };
}

// --- Jurnal member (tabel trading_journal_entries yang sudah ada) ---
export async function getMemberJournal(userId: number) {
  const rows = await db.select().from(tradingJournalEntries)
    .where(eq(tradingJournalEntries.userId, userId))
    .orderBy(desc(tradingJournalEntries.createdAt)).limit(50);
  const closed = rows.filter((r) => r.exitPrice !== null);
  const wins = closed.filter((r) => Number(r.pnlUsd) > 0).length;
  const losses = closed.filter((r) => Number(r.pnlUsd) < 0).length;
  const totalPips = closed.reduce((s, r) => {
    const entry = Number(r.entryPrice);
    const exit = Number(r.exitPrice);
    return s + (r.direction === 'BUY' ? exit - entry : entry - exit) * 10;
  }, 0);
  return {
    entries: rows.map((r) => ({
      id: r.id,
      symbol: r.symbol,
      direction: r.direction,
      lotSize: Number(r.lotSize),
      entryPrice: Number(r.entryPrice),
      exitPrice: r.exitPrice ? Number(r.exitPrice) : null,
      pnlUsd: Number(r.pnlUsd),
      notes: r.notes,
      emotionsTag: r.emotionsTag,
      createdAt: r.createdAt,
    })),
    stats: {
      total: rows.length,
      closed: closed.length,
      wins,
      losses,
      totalPips: Number(totalPips.toFixed(1)),
      netPnlUsd: Number(closed.reduce((s, r) => s + Number(r.pnlUsd), 0).toFixed(2)),
    },
  };
}

export async function addMemberJournalEntry(userId: number, input: {
  direction: 'BUY' | 'SELL';
  lotSize: number;
  entryPrice?: number;
  exitPrice?: number;
  notes: string;
  emotionsTag?: string;
}) {
  let entryPrice = input.entryPrice;
  if (!entryPrice) {
    const xau = await getXauLive();
    if (!xau.available) throw new LedgerError('Harga XAU live tidak tersedia untuk harga masuk', 503);
    entryPrice = xau.price;
  }
  const pnlUsd = input.exitPrice
    ? (input.direction === 'BUY' ? input.exitPrice - entryPrice : entryPrice - input.exitPrice) * input.lotSize * 100
    : 0;
  const [created] = await db.insert(tradingJournalEntries).values({
    userId,
    symbol: 'XAU/USD',
    direction: input.direction,
    lotSize: input.lotSize.toFixed(4),
    entryPrice: entryPrice.toFixed(6),
    exitPrice: input.exitPrice ? input.exitPrice.toFixed(6) : null,
    pnlUsd: pnlUsd.toFixed(4),
    notes: input.notes.slice(0, 2000),
    emotionsTag: (input.emotionsTag || 'Calm').slice(0, 40),
    closeTime: input.exitPrice ? new Date() : null,
    source: 'manual',
  }).returning();
  return { id: created.id, entryPrice, pnlUsd: Number(pnlUsd.toFixed(2)) };
}

export async function deleteMemberJournalEntry(userId: number, id: number) {
  const deleted = await db.delete(tradingJournalEntries)
    .where(and(eq(tradingJournalEntries.id, id), eq(tradingJournalEntries.userId, userId)))
    .returning();
  if (deleted.length === 0) throw new LedgerError('Jurnal tidak ditemukan', 404);
  return { ok: true, id };
}

// --- Leaderboard mingguan dari cashback asli ---
export async function getWeeklyLeaderboard(userId: number) {
  const { weekStart } = getWibTimeContext();
  const rows = await db.select({
    userId: cashbackTransactions.userId,
    totalLots: sql<string>`COALESCE(SUM(${cashbackTransactions.volumeLots}), 0)`,
    totalCashback: sql<string>`COALESCE(SUM(${cashbackTransactions.cashbackUsd}), 0)`,
  }).from(cashbackTransactions)
    .where(and(eq(cashbackTransactions.status, 'available'), gte(cashbackTransactions.createdAt, weekStart)))
    .groupBy(cashbackTransactions.userId)
    .orderBy(desc(sql`SUM(${cashbackTransactions.volumeLots})`))
    .limit(10);
  const allUsers = rows.length ? await db.select().from(users) : [];
  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  return {
    weekStart: weekStart.toISOString(),
    entries: rows.map((r, i) => {
      const u = userMap.get(r.userId);
      return {
        rank: i + 1,
        displayName: r.userId === userId ? 'Kamu' : u ? `${u.firstName.slice(0, 2)}***` : `Trader #${r.userId}`,
        isMe: r.userId === userId,
        totalLots: Number(Number(r.totalLots).toFixed(2)),
        totalCashbackUsd: Number(Number(r.totalCashback).toFixed(2)),
      };
    }),
  };
}

// --- Tantangan tier dari volume asli ---
export async function getTierChallenge(userId: number) {
  const [metrics, summary] = await Promise.all([
    getUserTradingMetrics(db, userId),
    getUserVipSummary(db, userId),
  ]);
  const s = summary as unknown as Record<string, unknown>;
  return {
    verifiedLots: metrics.verifiedLotsNum,
    lifetimeCashbackUsd: metrics.lifetimeCashbackNum,
    currentTier: (s.currentTier as { tier?: string } | null)?.tier ?? null,
    nextTier: (s.nextTier as { tier?: string } | null)?.tier ?? null,
    lotsRemainingToNext: s.lotsRemainingToNext ?? null,
    lotsProgressPct: s.lotsProgressPct ?? null,
    note: 'Progress dari volume lot terverifikasi asli. Booster hanya dari Pusat Reward sesuai aturan rebate yang berlaku, tidak ada booster gratis dari tantangan ini.',
  };
}

// --- Polling komunitas ---
export async function getPoll(userId: number) {
  const { todayStr } = getWibTimeContext();
  const rows = await db.select().from(memberPollVotes).where(eq(memberPollVotes.pollDate, todayStr));
  const naik = rows.filter((r) => r.choice === 'naik').length;
  const turun = rows.filter((r) => r.choice === 'turun').length;
  const mine = rows.find((r) => r.userId === userId)?.choice ?? null;
  return { date: todayStr, naik, turun, total: rows.length, myChoice: mine };
}

export async function votePoll(userId: number, choice: 'naik' | 'turun') {
  const { todayStr } = getWibTimeContext();
  await db.insert(memberPollVotes)
    .values({ userId, pollDate: todayStr, choice })
    .onConflictDoUpdate({
      target: [memberPollVotes.userId, memberPollVotes.pollDate],
      set: { choice, updatedAt: new Date() },
    });
  return getPoll(userId);
}

// --- Paper trading (latihan, harga asli) ---
export async function getPaperPositions(userId: number) {
  const rows = await db.select().from(paperPositions)
    .where(eq(paperPositions.userId, userId))
    .orderBy(desc(paperPositions.openedAt)).limit(30);
  const closed = rows.filter((r) => r.status === 'closed');
  return {
    positions: rows.map((p) => ({
      id: p.id, side: p.side, lotSize: Number(p.lotSize),
      entryPrice: Number(p.entryPrice),
      exitPrice: p.exitPrice ? Number(p.exitPrice) : null,
      status: p.status,
      resultPips: p.resultPips ? Number(p.resultPips) : null,
      openedAt: p.openedAt, closedAt: p.closedAt,
    })),
    stats: {
      total: rows.length,
      closed: closed.length,
      totalPips: Number(closed.reduce((s, p) => s + Number(p.resultPips || 0), 0).toFixed(1)),
    },
  };
}

export async function openPaperPosition(userId: number, side: 'BUY' | 'SELL', lotSize: number) {
  const open = await db.select().from(paperPositions)
    .where(and(eq(paperPositions.userId, userId), eq(paperPositions.status, 'open')));
  if (open.length >= 5) throw new LedgerError('Maksimal 5 posisi latihan terbuka. Tutup dulu salah satu.', 400);
  const xau = await getXauLive();
  if (!xau.available) throw new LedgerError('Harga XAU live sedang tidak tersedia', 503);
  const entry = side === 'BUY' ? (xau.ask ?? xau.price) : (xau.bid ?? xau.price);
  const [created] = await db.insert(paperPositions).values({
    userId, symbol: 'XAU/USD', side,
    lotSize: lotSize.toFixed(4),
    entryPrice: entry.toFixed(6),
    status: 'open',
  }).returning();
  return { id: created.id, side, entryPrice: entry, source: xau.source, timestamp: xau.timestamp };
}

export async function closePaperPosition(userId: number, id: number) {
  const [pos] = await db.select().from(paperPositions)
    .where(and(eq(paperPositions.id, id), eq(paperPositions.userId, userId), eq(paperPositions.status, 'open')));
  if (!pos) throw new LedgerError('Posisi latihan terbuka tidak ditemukan', 404);
  const xau = await getXauLive();
  if (!xau.available) throw new LedgerError('Harga XAU live sedang tidak tersedia', 503);
  const exit = pos.side === 'BUY' ? (xau.bid ?? xau.price) : (xau.ask ?? xau.price);
  const entry = Number(pos.entryPrice);
  const pips = (pos.side === 'BUY' ? exit - entry : entry - exit) * 10;
  await db.update(paperPositions)
    .set({ status: 'closed', exitPrice: exit.toFixed(6), resultPips: pips.toFixed(2), closedAt: new Date() })
    .where(eq(paperPositions.id, id));
  // Hasil latihan juga masuk jurnal member sebagai catatan paper.
  await db.insert(tradingJournalEntries).values({
    userId,
    symbol: 'XAU/USD',
    direction: pos.side,
    lotSize: pos.lotSize,
    entryPrice: pos.entryPrice,
    exitPrice: exit.toFixed(6),
    pnlUsd: (pips / 10 * Number(pos.lotSize) * 100).toFixed(4),
    notes: `Posisi latihan (paper) #${id} ditutup ${pips >= 0 ? '+' : ''}${pips.toFixed(1)} pips`,
    emotionsTag: 'Calm',
    closeTime: new Date(),
    source: 'paper',
  }).catch(() => null);
  return { id, exitPrice: exit, resultPips: Number(pips.toFixed(1)) };
}

// --- Preferensi notifikasi ---
export async function getNotifPrefs(userId: number) {
  const [prefs] = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
  return {
    notifyRebate: prefs?.notifyRebate ?? true,
    notifyWithdrawal: prefs?.notifyWithdrawal ?? true,
    notifyReferral: prefs?.notifyReferral ?? true,
    notifySignals: prefs?.notifySignals ?? true,
    notifyAnnouncements: prefs?.notifyAnnouncements ?? true,
    notifyEconomic: prefs?.notifyEconomic ?? false,
    signalAlertOptIn: prefs?.signalAlertOptIn ?? false,
  };
}

export async function setNotifPrefs(userId: number, input: Record<string, boolean>) {
  const allowed = ['notifyRebate', 'notifyWithdrawal', 'notifyReferral', 'notifySignals', 'notifyAnnouncements', 'notifyEconomic', 'signalAlertOptIn'] as const;
  if (input.signalAlertOptIn === true && !(await hasActiveVipSignalAccess(db, userId))) {
    throw new LedgerError('Alert Signal khusus VIP Gold ke atas', 403);
  }
  const values: Record<string, boolean> = {};
  for (const k of allowed) if (typeof input[k] === 'boolean') values[k] = input[k];
  if (Object.keys(values).length === 0) throw new LedgerError('Tidak ada preferensi yang diubah', 400);
  await db.insert(userPreferences)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: userPreferences.userId, set: { ...values, updatedAt: new Date() } });
  return getNotifPrefs(userId);
}

// --- Analisis chart dari candle asli (bukan karangan) ---
export async function analyzeXauChart() {
  const xau = await getXauLive();
  if (!xau.available || xau.candles.length < 20) {
    throw new LedgerError('Data candle XAU belum cukup untuk analisis', 503);
  }
  const closes = xau.candles.map((c) => c.c);
  const ema = (period: number) => {
    const k = 2 / (period + 1);
    let v = closes[0];
    for (const c of closes.slice(1)) v = c * k + v * (1 - k);
    return v;
  };
  const ema9 = ema(9);
  const ema21 = ema(21);
  const last = closes[closes.length - 1];
  const support = Math.min(...xau.candles.map((c) => c.l));
  const resistance = Math.max(...xau.candles.map((c) => c.h));
  let gains = 0, losses = 0;
  for (let i = closes.length - 14; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gains += d; else losses -= d;
  }
  const rsi = losses === 0 ? 100 : 100 - 100 / (1 + gains / losses);
  const trend = ema9 > ema21 ? 'naik' : ema9 < ema21 ? 'turun' : 'datar';
  return {
    price: xau.price,
    source: xau.source,
    candleSource: xau.candleSource,
    timestamp: xau.timestamp,
    candlesUsed: xau.candles.length,
    trend,
    ema9: Number(ema9.toFixed(2)),
    ema21: Number(ema21.toFixed(2)),
    rsi14: Number(rsi.toFixed(1)),
    support: Number(support.toFixed(2)),
    resistance: Number(resistance.toFixed(2)),
    summary:
      `Berdasarkan ${xau.candles.length} candle ${xau.candleTimeframe} ${xau.candleSource}: trend jangka pendek ${trend} ` +
      `(EMA9 $${ema9.toFixed(2)} vs EMA21 $${ema21.toFixed(2)}), RSI14 ${rsi.toFixed(1)}, ` +
      `support $${support.toFixed(2)}, resistance $${resistance.toFixed(2)}, harga spot $${xau.price.toFixed(2)}. ` +
      `Ini analisis teknikal dari data asli, bukan signal dan bukan rekomendasi trading.`,
  };
}

export async function getMemberNotifications(userId: number) {
  const rows = await db.select().from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt)).limit(20);
  return rows.map((n) => ({
    id: n.id, title: n.title, body: n.body, category: n.category,
    isRead: n.isRead, telegramSent: n.telegramSent, createdAt: n.createdAt,
  }));
}
