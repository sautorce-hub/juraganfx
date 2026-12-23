import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { robotBots, robotPositions } from '../../db/schema.ts';
import {
  ROBOT_CUSTOM_MAX_BYTES,
  ROBOT_MAX_BOTS_PER_USER,
  ROBOT_STRATEGIES,
  evaluateRobotStrategy,
  isWithinActiveHoursWib,
  robotResultPips,
  robotStrategyMeta,
  robotTpSlPrices,
  validateCustomRobotFileName,
  type RobotCandle,
  type RobotStrategyCode,
} from '../../lib/robotEngine.ts';
import { LedgerError } from './ledger.ts';
import { getXauLive } from './marketData.ts';
import { fetchCandlesFromProvider, getStoredCandles } from './ohlcvProvider.ts';

/**
 * Robot Trading XAU (VIP Gold+): bot strategi Juragan FX berjalan PAPER/
 * latihan di harga XAUUSD asli (biquote MT5, feed yang sama dengan scanner
 * sinyal). Tidak ada order ke broker; eksekusi asli butuh MT5 member.
 * File robot kustom (.mq5/.mq4) hanya disimpan + metadata, tidak dijalankan.
 */

export interface RobotBotInput {
  name: string;
  strategy: RobotStrategyCode;
  timeframe: 'M5' | 'M15';
  lotSize: number;
  riskPct: number;
  tpPips: number;
  slPips: number;
  activeStartWib: string;
  activeEndWib: string;
  isActive: boolean;
}

type RobotBotRow = typeof robotBots.$inferSelect;
type RobotPositionRow = typeof robotPositions.$inferSelect;

function serializePosition(p: RobotPositionRow, currentPrice?: number | null) {
  const entry = Number(p.entryPrice);
  const floatingPips =
    p.status === 'open' && currentPrice && currentPrice > 0
      ? robotResultPips(p.side as 'BUY' | 'SELL', entry, currentPrice)
      : null;
  return {
    id: p.id,
    botId: p.botId,
    symbol: p.symbol,
    side: p.side,
    lotSize: Number(p.lotSize),
    entryPrice: entry,
    stopLossPrice: Number(p.stopLossPrice),
    takeProfitPrice: Number(p.takeProfitPrice),
    exitPrice: p.exitPrice !== null ? Number(p.exitPrice) : null,
    status: p.status,
    closeReason: p.closeReason,
    resultPips: p.resultPips !== null ? Number(p.resultPips) : null,
    floatingPips,
    maxHoldMinutes: p.maxHoldMinutes,
    openedAt: p.openedAt.toISOString(),
    closedAt: p.closedAt ? p.closedAt.toISOString() : null,
    paper: true,
  };
}

function botStats(positions: RobotPositionRow[]) {
  const closed = positions.filter((p) => p.status === 'closed');
  const wins = closed.filter((p) => Number(p.resultPips || 0) > 0).length;
  return {
    totalTrades: closed.length,
    openTrades: positions.length - closed.length,
    wins,
    losses: closed.length - wins,
    winRatePct: closed.length > 0 ? Number(((wins / closed.length) * 100).toFixed(1)) : null,
    totalPips: Number(closed.reduce((s, p) => s + Number(p.resultPips || 0), 0).toFixed(1)),
  };
}

function serializeBot(bot: RobotBotRow, positions: RobotPositionRow[], currentPrice?: number | null) {
  const meta = robotStrategyMeta(bot.strategy);
  const open = positions.find((p) => p.status === 'open');
  return {
    id: bot.id,
    name: bot.name,
    strategy: bot.strategy,
    strategyName: meta?.name ?? bot.strategy,
    symbol: bot.symbol,
    timeframe: bot.timeframe,
    lotSize: Number(bot.lotSize),
    riskPct: Number(bot.riskPct),
    tpPips: bot.tpPips,
    slPips: bot.slPips,
    activeStartWib: bot.activeStartWib,
    activeEndWib: bot.activeEndWib,
    isActive: bot.isActive,
    status: bot.strategy === 'custom_premium' ? 'menunggu_konversi' : bot.isActive ? 'jalan' : 'berhenti',
    customFileName: bot.customFileName,
    customFileSize: bot.customFileSize,
    customStatus: bot.customStatus,
    lastEvaluatedAt: bot.lastEvaluatedAt ? bot.lastEvaluatedAt.toISOString() : null,
    lastReason: bot.lastReason,
    openPosition: open ? serializePosition(open, currentPrice) : null,
    stats: botStats(positions),
    createdAt: bot.createdAt.toISOString(),
    updatedAt: bot.updatedAt.toISOString(),
    paper: true,
  };
}

async function loadUserBots(userId: number) {
  const bots = await db
    .select()
    .from(robotBots)
    .where(eq(robotBots.userId, userId))
    .orderBy(desc(robotBots.createdAt));
  const positions = bots.length
    ? await db
        .select()
        .from(robotPositions)
        .where(eq(robotPositions.userId, userId))
        .orderBy(desc(robotPositions.openedAt))
    : [];
  return { bots, positions };
}

export async function listRobots(userId: number) {
  const { bots, positions } = await loadUserBots(userId);
  let currentPrice: number | null = null;
  if (positions.some((p) => p.status === 'open')) {
    const live = await getXauLive('M5').catch(() => null);
    currentPrice = live && live.available ? live.price : null;
  }
  return {
    bots: bots.map((b) => serializeBot(b, positions.filter((p) => p.botId === b.id), currentPrice)),
    strategies: ROBOT_STRATEGIES,
    currentPrice,
    paper: true,
    disclaimer:
      'Posisi robot adalah PAPER/latihan di harga XAUUSD asli, bukan order broker. Eksekusi asli butuh MT5 kamu sendiri. Strategi belum terbukti dan tidak menjanjikan profit.',
  };
}

async function assertBotQuota(userId: number) {
  const existing = await db.select({ id: robotBots.id }).from(robotBots).where(eq(robotBots.userId, userId));
  if (existing.length >= ROBOT_MAX_BOTS_PER_USER) {
    throw new LedgerError(`Maksimal ${ROBOT_MAX_BOTS_PER_USER} bot per member. Hapus bot lama dulu.`, 400);
  }
}

export async function createRobot(userId: number, input: RobotBotInput) {
  if (input.strategy === 'custom_premium') {
    throw new LedgerError('Robot kustom dibuat lewat upload file .mq5/.mq4.', 400);
  }
  await assertBotQuota(userId);
  const [bot] = await db
    .insert(robotBots)
    .values({
      userId,
      name: input.name,
      strategy: input.strategy,
      symbol: 'XAU/USD',
      timeframe: input.timeframe,
      lotSize: input.lotSize.toFixed(4),
      riskPct: input.riskPct.toFixed(2),
      tpPips: input.tpPips,
      slPips: input.slPips,
      activeStartWib: input.activeStartWib,
      activeEndWib: input.activeEndWib,
      isActive: input.isActive,
      lastReason: input.isActive ? 'Bot dibuat, menunggu evaluasi engine.' : 'Bot dibuat dalam keadaan berhenti.',
    })
    .returning();
  return serializeBot(bot, []);
}

export async function setRobotActive(userId: number, botId: number, isActive: boolean) {
  const [bot] = await db
    .select()
    .from(robotBots)
    .where(and(eq(robotBots.id, botId), eq(robotBots.userId, userId)));
  if (!bot) throw new LedgerError('Bot tidak ditemukan.', 404);
  const [updated] = await db
    .update(robotBots)
    .set({
      isActive,
      lastReason: isActive
        ? bot.strategy === 'custom_premium'
          ? 'Robot kustom menunggu konversi, tidak dieksekusi otomatis.'
          : 'Bot dijalankan, menunggu evaluasi engine.'
        : 'Bot dihentikan member. Posisi paper terbuka tetap dikelola sampai TP/SL/batas waktu.',
      updatedAt: new Date(),
    })
    .where(eq(robotBots.id, botId))
    .returning();
  const positions = await db.select().from(robotPositions).where(eq(robotPositions.botId, botId));
  return serializeBot(updated, positions);
}

export async function deleteRobot(userId: number, botId: number) {
  const [bot] = await db
    .select()
    .from(robotBots)
    .where(and(eq(robotBots.id, botId), eq(robotBots.userId, userId)));
  if (!bot) throw new LedgerError('Bot tidak ditemukan.', 404);
  await db.delete(robotBots).where(eq(robotBots.id, botId)); // posisi ikut terhapus (cascade)
  if (bot.customFilePath) {
    await fs.unlink(bot.customFilePath).catch(() => null);
  }
  return { deleted: true, id: botId };
}

export async function getRobotStats(userId: number) {
  const { bots, positions } = await loadUserBots(userId);
  let currentPrice: number | null = null;
  if (positions.some((p) => p.status === 'open')) {
    const live = await getXauLive('M5').catch(() => null);
    currentPrice = live && live.available ? live.price : null;
  }
  return {
    overall: botStats(positions),
    perBot: bots.map((b) => ({
      botId: b.id,
      name: b.name,
      strategy: b.strategy,
      strategyName: robotStrategyMeta(b.strategy)?.name ?? b.strategy,
      isActive: b.isActive,
      ...botStats(positions.filter((p) => p.botId === b.id)),
    })),
    openPositions: positions
      .filter((p) => p.status === 'open')
      .map((p) => serializePosition(p, currentPrice)),
    recentPositions: positions.slice(0, 50).map((p) => serializePosition(p, currentPrice)),
    currentPrice,
    paper: true,
  };
}

export async function createCustomRobot(
  userId: number,
  input: Omit<RobotBotInput, 'strategy'>,
  file: { fileName: string; contentBase64: string }
) {
  const nameCheck = validateCustomRobotFileName(file.fileName);
  if (!nameCheck.ok) throw new LedgerError(nameCheck.error || 'File tidak valid.', 400);
  let buffer: Buffer;
  try {
    buffer = Buffer.from(file.contentBase64, 'base64');
  } catch {
    throw new LedgerError('Isi file tidak terbaca.', 400);
  }
  if (buffer.length === 0) throw new LedgerError('File kosong.', 400);
  if (buffer.length > ROBOT_CUSTOM_MAX_BYTES) {
    throw new LedgerError('File melebihi batas 2 MB.', 400);
  }
  if (buffer.includes(0)) {
    throw new LedgerError('File terdeteksi biner/terkompilasi. Upload source .mq5/.mq4, bukan .ex5/.ex4.', 400);
  }
  await assertBotQuota(userId);

  // Di luar folder public (dist): tidak pernah disajikan web, tidak pernah dijalankan.
  const uploadDir = process.env.ROBOT_UPLOAD_DIR || path.join(process.cwd(), 'data', 'robot-uploads');
  await fs.mkdir(uploadDir, { recursive: true });
  const ext = path.extname(file.fileName).toLowerCase();
  const storedName = `user${userId}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
  const storedPath = path.join(uploadDir, storedName);
  await fs.writeFile(storedPath, buffer, { mode: 0o600 });

  try {
    const [bot] = await db
      .insert(robotBots)
      .values({
        userId,
        name: input.name,
        strategy: 'custom_premium',
        symbol: 'XAU/USD',
        timeframe: input.timeframe,
        lotSize: input.lotSize.toFixed(4),
        riskPct: input.riskPct.toFixed(2),
        tpPips: input.tpPips,
        slPips: input.slPips,
        activeStartWib: input.activeStartWib,
        activeEndWib: input.activeEndWib,
        isActive: false,
        customFileName: path.basename(file.fileName),
        customFilePath: storedPath,
        customFileSize: buffer.length,
        customStatus: 'menunggu_konversi',
        lastReason: 'File diterima. Status menunggu konversi, tidak dieksekusi otomatis.',
      })
      .returning();
    return serializeBot(bot, []);
  } catch (err) {
    await fs.unlink(storedPath).catch(() => null);
    throw err;
  }
}

// --- Engine ---

export interface RobotTickDeps {
  now?: Date;
  m5Bars?: RobotCandle[];
  m15Bars?: RobotCandle[];
  price?: number | null;
}

async function loadXauCandles(timeframe: 'M5' | 'M15'): Promise<RobotCandle[]> {
  const fresh = await fetchCandlesFromProvider('XAU/USD', timeframe, 220).catch(() => null);
  const bars = fresh && fresh.bars.length > 0 ? fresh.bars : (await getStoredCandles('XAU/USD', timeframe, 220)).bars;
  return bars.filter((b) => b.isClosed !== false);
}

/**
 * Satu putaran engine (job robot_trading_engine, 60 detik):
 * 1) kelola posisi paper terbuka (TP/SL/batas waktu) di harga asli,
 * 2) evaluasi bot aktif dalam jam aktifnya, maks satu posisi per bot,
 *    dedup per candle pemicu. Bot kustom selalu dilewati.
 */
export async function runRobotTradingTick(deps: RobotTickDeps = {}) {
  const now = deps.now ?? new Date();
  const openPositions = await db
    .select()
    .from(robotPositions)
    .where(eq(robotPositions.status, 'open'));
  const activeBots = await db.select().from(robotBots).where(eq(robotBots.isActive, true));
  const tradableBots = activeBots.filter((b) => b.strategy !== 'custom_premium');
  if (openPositions.length === 0 && tradableBots.length === 0) {
    return { evaluated: 0, opened: 0, closed: 0, price: null as number | null };
  }

  const [m5Bars, m15Bars] = await Promise.all([
    deps.m5Bars ? Promise.resolve(deps.m5Bars.filter((b) => b.isClosed !== false)) : loadXauCandles('M5'),
    deps.m15Bars ? Promise.resolve(deps.m15Bars.filter((b) => b.isClosed !== false)) : loadXauCandles('M15'),
  ]);

  let price = deps.price ?? null;
  if (price === null && deps.price === undefined) {
    const live = await getXauLive('M5').catch(() => null);
    price = live && live.available ? live.price : null;
  }
  if (!price || price <= 0) {
    const lastClose = m5Bars[m5Bars.length - 1]?.close;
    price = lastClose && lastClose > 0 ? lastClose : null;
  }
  if (!price || price <= 0) {
    return { evaluated: 0, opened: 0, closed: 0, price: null };
  }

  let closed = 0;
  const stillOpenBotIds = new Set<number>();
  for (const pos of openPositions) {
    const entry = Number(pos.entryPrice);
    const tp = Number(pos.takeProfitPrice);
    const sl = Number(pos.stopLossPrice);
    const heldMinutes = (now.getTime() - pos.openedAt.getTime()) / 60_000;
    let reason: string | null = null;
    let exit = price;
    if (pos.side === 'BUY' && price >= tp) { reason = 'take_profit'; exit = tp; }
    else if (pos.side === 'BUY' && price <= sl) { reason = 'stop_loss'; exit = sl; }
    else if (pos.side === 'SELL' && price <= tp) { reason = 'take_profit'; exit = tp; }
    else if (pos.side === 'SELL' && price >= sl) { reason = 'stop_loss'; exit = sl; }
    else if (heldMinutes >= pos.maxHoldMinutes) { reason = 'max_hold'; exit = price; }

    if (!reason) {
      stillOpenBotIds.add(pos.botId);
      continue;
    }
    await db
      .update(robotPositions)
      .set({
        status: 'closed',
        closeReason: reason,
        exitPrice: exit.toFixed(6),
        resultPips: robotResultPips(pos.side as 'BUY' | 'SELL', entry, exit).toFixed(2),
        closedAt: now,
      })
      .where(eq(robotPositions.id, pos.id));
    closed += 1;
  }

  let opened = 0;
  let evaluated = 0;
  for (const bot of tradableBots) {
    const meta = robotStrategyMeta(bot.strategy);
    if (!meta || !meta.executable) continue;
    evaluated += 1;
    const triggerBars = bot.timeframe === 'M15' ? m15Bars : m5Bars;
    let reasonText: string;

    if (!isWithinActiveHoursWib(now, bot.activeStartWib, bot.activeEndWib)) {
      reasonText = `Di luar jam aktif bot (${bot.activeStartWib}-${bot.activeEndWib} WIB).`;
    } else if (stillOpenBotIds.has(bot.id)) {
      reasonText = 'Posisi paper masih terbuka, menunggu TP/SL/batas waktu.';
    } else {
      const evaluation = evaluateRobotStrategy({
        strategy: bot.strategy as RobotStrategyCode,
        triggerBars,
        contextBars: m15Bars,
        now,
      });
      reasonText = evaluation.reasons.join(' ');
      const tfMinutes = bot.timeframe === 'M15' ? 15 : 5;
      const signalAgeMinutes =
        evaluation.signalBarTime !== null
          ? (now.getTime() / 1000 - (evaluation.signalBarTime + tfMinutes * 60)) / 60
          : Number.POSITIVE_INFINITY;
      if (
        evaluation.decision !== 'NO_TRADE' &&
        evaluation.signalBarTime !== null &&
        evaluation.signalBarTime !== bot.lastSignalBarTime &&
        signalAgeMinutes <= tfMinutes * 3
      ) {
        const side = evaluation.decision;
        const { takeProfit, stopLoss } = robotTpSlPrices(side, price, bot.tpPips, bot.slPips);
        await db.insert(robotPositions).values({
          botId: bot.id,
          userId: bot.userId,
          symbol: 'XAU/USD',
          side,
          lotSize: bot.lotSize,
          entryPrice: price.toFixed(6),
          stopLossPrice: stopLoss.toFixed(6),
          takeProfitPrice: takeProfit.toFixed(6),
          status: 'open',
          maxHoldMinutes: meta.maxHoldMinutes,
          openedAt: now,
        });
        await db
          .update(robotBots)
          .set({ lastSignalBarTime: evaluation.signalBarTime })
          .where(eq(robotBots.id, bot.id));
        stillOpenBotIds.add(bot.id);
        opened += 1;
        reasonText = `Posisi paper ${side} dibuka di ${price.toFixed(2)} (TP ${bot.tpPips} pips, SL ${bot.slPips} pips). ${reasonText}`;
      } else if (evaluation.decision !== 'NO_TRADE' && signalAgeMinutes > tfMinutes * 3) {
        reasonText = `Sinyal ${evaluation.decision} sudah basi (${Math.round(signalAgeMinutes)} menit), dilewati.`;
      }
    }

    await db
      .update(robotBots)
      .set({ lastEvaluatedAt: now, lastReason: reasonText.slice(0, 500), updatedAt: now })
      .where(eq(robotBots.id, bot.id));
  }

  return { evaluated, opened, closed, price };
}
