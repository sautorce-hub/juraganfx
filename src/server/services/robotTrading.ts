import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq, inArray } from 'drizzle-orm';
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
import {
  isMetaApiConfigured,
  metaApiClosePosition,
  metaApiMarketOrder,
  metaApiPositions,
  metaApiSymbols,
  pickXauSymbol,
} from './metaApi.ts';
import { MT5_MAGIC, getOwnedMt5Account } from './mt5Accounts.ts';
import { eaIsOnline, enqueueEaCommand, getOwnedEaAccount } from './eaBridge.ts';
import { fetchCandlesFromProvider, getStoredCandles } from './ohlcvProvider.ts';

/**
 * Robot Trading XAU (VIP Gold+): bot strategi Juragan FX.
 * - Paper: latihan di harga XAUUSD asli, tanpa order broker.
 * - Demo/Live: order asli ke akun MT5 Exness member lewat EA Bridge
 *   (EA di MT5 member, jalur utama tanpa MetaApi) atau MetaApi (fallback
 *   bila token admin ada), hanya bila akun terhubung/online, mode cocok,
 *   dan (live) konfirmasi risiko eksplisit.
 * File robot kustom (.mq5/.mq4) hanya disimpan + metadata, tidak dijalankan.
 */

export type RobotExecutionMode = 'paper' | 'demo' | 'live';

export function robotKillSwitchOn(): boolean {
  return process.env.ROBOT_LIVE_KILL_SWITCH?.trim() === 'true';
}

export function robotMaxLot(): number {
  const v = Number(process.env.ROBOT_MAX_LOT || '1');
  return Number.isFinite(v) && v > 0 ? Math.min(v, 5) : 1;
}

/**
 * Validasi server sebelum bot demo/live dibuat/di-ON-kan. Live wajib
 * konfirmasi risiko eksplisit dari UI (liveRiskConfirmed=true).
 */
export async function assertRobotExecutionAllowed(
  userId: number,
  mode: RobotExecutionMode,
  mt5AccountId: number | null | undefined,
  liveRiskConfirmed?: boolean,
  eaAccountId?: number | null
) {
  if (mode === 'paper') return null;
  if (robotKillSwitchOn()) {
    throw new LedgerError('Eksekusi demo/live sedang dimatikan admin (kill switch). Bot hanya bisa paper.', 503);
  }
  if (mode === 'live' && liveRiskConfirmed !== true) {
    throw new LedgerError(
      'Mode LIVE wajib konfirmasi risiko: centang persetujuan dan ketik LIVE di form bot.',
      400
    );
  }
  // Jalur utama: EA Bridge di MT5 member (tanpa MetaApi, tanpa password).
  if (eaAccountId) {
    const ea = await getOwnedEaAccount(userId, eaAccountId);
    if (!ea) throw new LedgerError('Akun EA tidak ditemukan.', 404);
    if (ea.revokedAt) throw new LedgerError('Token EA akun ini sudah dicabut. Pairing ulang EA-nya.', 400);
    if (ea.mode !== mode) {
      throw new LedgerError(
        `Akun EA yang dipilih mode ${ea.mode}, tidak cocok dengan bot mode ${mode}. Pasang EA di akun ${mode} dulu.`,
        400
      );
    }
    if (!eaIsOnline(ea)) {
      throw new LedgerError(
        'EA di MT5 kamu sedang offline (heartbeat terakhir lebih dari 60 detik). Nyalakan MT5 + EA sampai status Online di tab Akun Exness.',
        400
      );
    }
    if (ea.algoTrading === false) {
      throw new LedgerError('Algo Trading di MT5 kamu mati. Nyalakan tombol Algo Trading di MT5.', 400);
    }
    return { kind: 'ea' as const, account: ea };
  }
  if (!isMetaApiConfigured()) {
    throw new LedgerError(
      'Bot demo/live butuh EA Bridge online di MT5 kamu (tab Akun Exness) atau MetaApi aktif. Pakai mode Paper dulu, atau hubungkan EA.',
      503
    );
  }
  if (!mt5AccountId) {
    throw new LedgerError(`Mode ${mode} wajib memilih akun Exness ${mode} yang terhubung.`, 400);
  }
  const account = await getOwnedMt5Account(userId, mt5AccountId);
  if (!account) throw new LedgerError('Akun MT5 tidak ditemukan.', 404);
  if (account.mode !== mode) {
    throw new LedgerError(`Akun yang dipilih mode ${account.mode}, tidak cocok dengan bot mode ${mode}.`, 400);
  }
  if (account.status !== 'terhubung' || !account.metaapiAccountId) {
    throw new LedgerError(
      'Akun MT5 belum terhubung terverifikasi. Buka tab Akun Exness lalu Tes Koneksi sampai status Terhubung.',
      400
    );
  }
  if (account.investorMode) {
    throw new LedgerError('Akun terhubung read-only (password investor), robot tidak bisa order.', 400);
  }
  return { kind: 'metaapi' as const, account };
}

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
  executionMode?: RobotExecutionMode;
  mt5AccountId?: number | null;
  eaAccountId?: number | null;
  maxDailyLossUsd?: number;
  liveRiskConfirmed?: boolean;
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
    executionMode: p.executionMode,
    brokerSymbol: p.brokerSymbol,
    brokerTicket: p.brokerTicket,
    profitUsd: p.profitUsd !== null ? Number(p.profitUsd) : null,
    paper: p.executionMode === 'paper',
  };
}

function botStats(positions: RobotPositionRow[]) {
  const closed = positions.filter((p) => p.status === 'closed');
  const wins = closed.filter((p) => Number(p.resultPips || 0) > 0).length;
  return {
    totalTrades: closed.length,
    openTrades: positions.filter((p) => p.status === 'open' || p.status === 'pending_open').length,
    wins,
    losses: closed.length - wins,
    winRatePct: closed.length > 0 ? Number(((wins / closed.length) * 100).toFixed(1)) : null,
    totalPips: Number(closed.reduce((s, p) => s + Number(p.resultPips || 0), 0).toFixed(1)),
  };
}

function serializeBot(bot: RobotBotRow, positions: RobotPositionRow[], currentPrice?: number | null) {
  const meta = robotStrategyMeta(bot.strategy);
  const open = positions.find((p) => p.status === 'open' || p.status === 'pending_open');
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
    executionMode: bot.executionMode,
    mt5AccountId: bot.mt5AccountId,
    eaAccountId: bot.eaAccountId,
    maxDailyLossUsd: Number(bot.maxDailyLossUsd),
    openPosition: open ? serializePosition(open, currentPrice) : null,
    stats: botStats(positions),
    createdAt: bot.createdAt.toISOString(),
    updatedAt: bot.updatedAt.toISOString(),
    paper: bot.executionMode === 'paper',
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
    paper: false,
    metaApiConfigured: isMetaApiConfigured(),
    killSwitch: robotKillSwitchOn(),
    maxLot: robotMaxLot(),
    disclaimer:
      'Mode Paper = latihan harga asli tanpa order. Mode Demo/Live mengirim order asli ke akun MT5 Exness kamu lewat EA Bridge di MT5 kamu (atau MetaApi bila aktif). Strategi belum terbukti dan tidak menjanjikan profit; mode Live memakai uang asli.',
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
  const executionMode = input.executionMode ?? 'paper';
  if (executionMode !== 'paper' && input.lotSize > robotMaxLot()) {
    throw new LedgerError(`Lot bot demo/live maksimal ${robotMaxLot()} (batas aman server).`, 400);
  }
  if (input.isActive) {
    await assertRobotExecutionAllowed(userId, executionMode, input.mt5AccountId, input.liveRiskConfirmed, input.eaAccountId);
  } else if (executionMode === 'live' && input.liveRiskConfirmed !== true) {
    throw new LedgerError('Mode LIVE wajib konfirmasi risiko: centang persetujuan dan ketik LIVE di form bot.', 400);
  }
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
      executionMode,
      mt5AccountId: executionMode === 'paper' || input.eaAccountId ? null : (input.mt5AccountId ?? null),
      eaAccountId: executionMode === 'paper' ? null : (input.eaAccountId ?? null),
      maxDailyLossUsd: (input.maxDailyLossUsd ?? 50).toFixed(2),
      lastReason: input.isActive
        ? `Bot dibuat mode ${executionMode}, menunggu evaluasi engine.`
        : 'Bot dibuat dalam keadaan berhenti.',
    })
    .returning();
  return serializeBot(bot, []);
}

export async function setRobotActive(
  userId: number,
  botId: number,
  isActive: boolean,
  liveRiskConfirmed?: boolean
) {
  const [bot] = await db
    .select()
    .from(robotBots)
    .where(and(eq(robotBots.id, botId), eq(robotBots.userId, userId)));
  if (!bot) throw new LedgerError('Bot tidak ditemukan.', 404);
  if (isActive && bot.strategy !== 'custom_premium') {
    await assertRobotExecutionAllowed(
      userId,
      bot.executionMode as RobotExecutionMode,
      bot.mt5AccountId,
      liveRiskConfirmed,
      bot.eaAccountId
    );
  }
  const [updated] = await db
    .update(robotBots)
    .set({
      isActive,
      lastReason: isActive
        ? bot.strategy === 'custom_premium'
          ? 'Robot kustom menunggu konversi, tidak dieksekusi otomatis.'
          : 'Bot dijalankan, menunggu evaluasi engine.'
        : 'Bot dihentikan member. Posisi terbuka tetap dikelola sampai TP/SL/batas waktu.',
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
    paper: false,
    metaApiConfigured: isMetaApiConfigured(),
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

function wibDayStartUtc(now: Date): Date {
  const wib = new Date(now.getTime() + 7 * 3600_000);
  const startWib = Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate());
  return new Date(startWib - 7 * 3600_000);
}

/** Rugi hari ini (WIB) satu bot dari posisi tertutup; profitUsd bila ada, else estimasi pips. */
async function botTodayLossUsd(botId: number, now: Date): Promise<number> {
  const rows = await db
    .select()
    .from(robotPositions)
    .where(and(eq(robotPositions.botId, botId), eq(robotPositions.status, 'closed')));
  const dayStart = wibDayStartUtc(now);
  let pnl = 0;
  for (const r of rows) {
    if (!r.closedAt || r.closedAt < dayStart) continue;
    if (r.profitUsd !== null) pnl += Number(r.profitUsd);
    else if (r.resultPips !== null) pnl += Number(r.resultPips) * Number(r.lotSize) * 10;
  }
  return pnl < 0 ? -pnl : 0;
}

async function closePositionRow(
  pos: RobotPositionRow,
  reason: string,
  exit: number,
  now: Date,
  profitUsd?: number | null
) {
  const entry = Number(pos.entryPrice);
  const pips = robotResultPips(pos.side as 'BUY' | 'SELL', entry, exit);
  await db
    .update(robotPositions)
    .set({
      status: 'closed',
      closeReason: reason,
      exitPrice: exit.toFixed(6),
      resultPips: pips.toFixed(2),
      profitUsd:
        profitUsd !== undefined && profitUsd !== null
          ? profitUsd.toFixed(2)
          : pos.executionMode === 'paper'
            ? null
            : (pips * Number(pos.lotSize) * 10).toFixed(2),
      closedAt: now,
    })
    .where(eq(robotPositions.id, pos.id));
}

/**
 * Satu putaran engine (job robot_trading_engine, 60 detik):
 * 1) kelola posisi terbuka: paper di harga asli; demo/live dicek ke
 *    MetaApi (TP/SL dieksekusi broker, batas waktu ditutup via API,
 *    posisi hilang = tertutup di broker),
 * 2) evaluasi bot aktif dalam jam aktifnya, maks satu posisi per bot,
 *    dedup per candle pemicu, batas rugi harian + kill switch + lot maks.
 * Bot kustom selalu dilewati. Tanpa token MetaApi tidak ada order terkirim.
 */
export async function runRobotTradingTick(deps: RobotTickDeps = {}) {
  const now = deps.now ?? new Date();
  const openPositions = await db
    .select()
    .from(robotPositions)
    .where(inArray(robotPositions.status, ['open', 'pending_open']));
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

    if (pos.executionMode !== 'paper' && pos.eaAccountId) {
      // Posisi EA Bridge: TP/SL dieksekusi MT5 member, heartbeat EA yang
      // menyinkronkan penutupan broker; engine hanya batas waktu via
      // perintah CLOSE ke antrean EA.
      stillOpenBotIds.add(pos.botId);
      if (pos.status === 'open' && heldMinutes >= pos.maxHoldMinutes && pos.brokerTicket) {
        const ea = await getOwnedEaAccount(pos.userId, pos.eaAccountId).catch(() => null);
        if (ea && eaIsOnline(ea)) {
          await enqueueEaCommand({
            eaAccountId: ea.id,
            userId: pos.userId,
            botId: pos.botId,
            positionId: pos.id,
            type: 'CLOSE',
            ticket: String(pos.brokerTicket),
            idempotencyKey: `ea-close-pos${pos.id}-maxhold`,
            ttlSeconds: 300,
          }).catch(() => null);
        }
      }
      continue;
    }

    if (pos.executionMode !== 'paper' && pos.mt5AccountId && pos.brokerTicket) {
      // Posisi broker: TP/SL di broker, engine hanya batas waktu + sinkron.
      const account = await getOwnedMt5Account(pos.userId, pos.mt5AccountId).catch(() => null);
      if (!account?.metaapiAccountId || !isMetaApiConfigured()) {
        stillOpenBotIds.add(pos.botId);
        continue;
      }
      const region = account.region || 'london';
      let brokerPositions;
      try {
        brokerPositions = await metaApiPositions(account.metaapiAccountId, region);
      } catch {
        stillOpenBotIds.add(pos.botId);
        continue;
      }
      const livePos = brokerPositions.find((bp) => String(bp.id) === String(pos.brokerTicket));
      if (!livePos) {
        // Sudah tertutup di broker (TP/SL/manual): exit didekati TP/SL terdekat harga.
        const exit = Math.abs(price - tp) <= Math.abs(price - sl) ? tp : sl;
        await closePositionRow(pos, 'broker_closed', exit, now);
        closed += 1;
        continue;
      }
      if (heldMinutes >= pos.maxHoldMinutes) {
        try {
          await metaApiClosePosition({
            accountId: account.metaapiAccountId,
            region,
            positionId: String(pos.brokerTicket),
          });
          await closePositionRow(pos, 'max_hold', livePos.currentPrice || price, now, livePos.profit ?? null);
          closed += 1;
        } catch {
          stillOpenBotIds.add(pos.botId);
        }
        continue;
      }
      stillOpenBotIds.add(pos.botId);
      continue;
    }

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
    await closePositionRow(pos, reason, exit, now);
    closed += 1;
  }

  let opened = 0;
  let evaluated = 0;
  for (const bot of tradableBots) {
    const meta = robotStrategyMeta(bot.strategy);
    if (!meta || !meta.executable) continue;
    evaluated += 1;
    const triggerBars = bot.timeframe === 'M15' ? m15Bars : m5Bars;
    const mode = bot.executionMode as RobotExecutionMode;
    let reasonText: string;

    if (!isWithinActiveHoursWib(now, bot.activeStartWib, bot.activeEndWib)) {
      reasonText = `Di luar jam aktif bot (${bot.activeStartWib}-${bot.activeEndWib} WIB).`;
    } else if (stillOpenBotIds.has(bot.id)) {
      reasonText = `Posisi ${mode} masih terbuka, menunggu TP/SL/batas waktu.`;
    } else if (mode !== 'paper' && robotKillSwitchOn()) {
      reasonText = 'Kill switch admin aktif: order demo/live dihentikan, bot tidak membuka posisi.';
    } else if (mode !== 'paper' && !bot.eaAccountId && !isMetaApiConfigured()) {
      reasonText = 'EA Bridge belum terhubung dan MetaApi belum aktif: order demo/live tidak dikirim.';
    } else {
      const todayLoss = mode === 'paper' ? 0 : await botTodayLossUsd(bot.id, now);
      if (mode !== 'paper' && todayLoss >= Number(bot.maxDailyLossUsd)) {
        await db
          .update(robotBots)
          .set({ isActive: false, updatedAt: now })
          .where(eq(robotBots.id, bot.id));
        reasonText = `Batas rugi harian $${Number(bot.maxDailyLossUsd).toFixed(2)} tercapai (rugi hari ini $${todayLoss.toFixed(2)}). Bot dimatikan otomatis.`;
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
          // Tandai candle terpakai apa pun hasilnya agar tidak spam order.
          await db
            .update(robotBots)
            .set({ lastSignalBarTime: evaluation.signalBarTime })
            .where(eq(robotBots.id, bot.id));
          if (mode === 'paper') {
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
              executionMode: 'paper',
            });
            stillOpenBotIds.add(bot.id);
            opened += 1;
            reasonText = `Posisi paper ${side} dibuka di ${price.toFixed(2)} (TP ${bot.tpPips} pips, SL ${bot.slPips} pips). ${reasonText}`;
          } else {
            try {
              const exec = await assertRobotExecutionAllowed(bot.userId, mode, bot.mt5AccountId, true, bot.eaAccountId);
              if (exec?.kind === 'ea') {
                const volume = Math.min(Number(bot.lotSize), robotMaxLot());
                const [posRow] = await db
                  .insert(robotPositions)
                  .values({
                    botId: bot.id,
                    userId: bot.userId,
                    symbol: 'XAU/USD',
                    side,
                    lotSize: volume.toFixed(4),
                    entryPrice: price.toFixed(6),
                    stopLossPrice: stopLoss.toFixed(6),
                    takeProfitPrice: takeProfit.toFixed(6),
                    status: 'pending_open',
                    maxHoldMinutes: meta.maxHoldMinutes,
                    openedAt: now,
                    executionMode: mode,
                    eaAccountId: exec.account.id,
                    brokerSymbol: exec.account.xauSymbol,
                  })
                  .returning();
                await enqueueEaCommand({
                  eaAccountId: exec.account.id,
                  userId: bot.userId,
                  botId: bot.id,
                  positionId: posRow.id,
                  type: 'OPEN',
                  side,
                  lotSize: volume,
                  stopLossPrice: stopLoss,
                  takeProfitPrice: takeProfit,
                  idempotencyKey: `ea-open-bot${bot.id}-${evaluation.signalBarTime}`,
                  ttlSeconds: 180,
                });
                stillOpenBotIds.add(bot.id);
                opened += 1;
                reasonText = `Perintah ${mode.toUpperCase()} ${side} ${volume} lot dikirim ke EA di MT5 kamu (TP ${bot.tpPips} pips, SL ${bot.slPips} pips), menunggu EA mengeksekusi. ${reasonText}`;
              } else {
              const account = exec?.kind === 'metaapi' ? exec.account : null;
              if (!account?.metaapiAccountId) throw new LedgerError('Akun MT5 tidak terhubung.', 400);
              const region = account.region || 'london';
              let symbol = account.xauSymbol;
              if (!symbol) {
                symbol = pickXauSymbol(await metaApiSymbols(account.metaapiAccountId, region));
              }
              if (!symbol) throw new LedgerError('Simbol XAU tidak ditemukan di akun Exness ini.', 400);
              const volume = Math.min(Number(bot.lotSize), robotMaxLot());
              const result = await metaApiMarketOrder({
                accountId: account.metaapiAccountId,
                region,
                side,
                symbol,
                volume,
                stopLoss,
                takeProfit,
                clientId: `jfx-bot-${bot.id}-${evaluation.signalBarTime}`,
                magic: MT5_MAGIC,
              });
              await db.insert(robotPositions).values({
                botId: bot.id,
                userId: bot.userId,
                symbol: 'XAU/USD',
                side,
                lotSize: volume.toFixed(4),
                entryPrice: price.toFixed(6),
                stopLossPrice: stopLoss.toFixed(6),
                takeProfitPrice: takeProfit.toFixed(6),
                status: 'open',
                maxHoldMinutes: meta.maxHoldMinutes,
                openedAt: now,
                executionMode: mode,
                mt5AccountId: account.id,
                brokerSymbol: symbol,
                brokerTicket: result.positionId ? String(result.positionId) : null,
                brokerOrderId: result.orderId ? String(result.orderId) : null,
              });
              stillOpenBotIds.add(bot.id);
              opened += 1;
              reasonText = `Order ${mode.toUpperCase()} ${side} ${symbol} ${volume} lot terkirim ke Exness (ticket ${result.positionId || result.orderId || '-'}), TP ${bot.tpPips} pips SL ${bot.slPips} pips. ${reasonText}`;
              }
            } catch (err) {
              reasonText = `Order ${mode} gagal: ${err instanceof Error ? err.message.slice(0, 240) : 'error tidak dikenal'}`;
            }
          }
        } else if (evaluation.decision !== 'NO_TRADE' && signalAgeMinutes > tfMinutes * 3) {
          reasonText = `Sinyal ${evaluation.decision} sudah basi (${Math.round(signalAgeMinutes)} menit), dilewati.`;
        }
      }
    }

    await db
      .update(robotBots)
      .set({ lastEvaluatedAt: now, lastReason: reasonText.slice(0, 500), updatedAt: now })
      .where(eq(robotBots.id, bot.id));
  }

  return { evaluated, opened, closed, price };
}

/** Stop darurat: matikan semua bot member; opsional tutup posisi robot. */
export async function emergencyStopRobots(userId: number, closePositions: boolean) {
  const now = new Date();
  await db
    .update(robotBots)
    .set({
      isActive: false,
      lastReason: 'STOP DARURAT oleh member. Semua bot dimatikan.',
      updatedAt: now,
    })
    .where(eq(robotBots.userId, userId));

  let closedCount = 0;
  let closeErrors = 0;
  let queuedEaCloses = 0;
  if (closePositions) {
    const open = await db
      .select()
      .from(robotPositions)
      .where(
        and(
          eq(robotPositions.userId, userId),
          inArray(robotPositions.status, ['open', 'pending_open'])
        )
      );
    const live = await getXauLive('M5').catch(() => null);
    const price = live && live.available ? live.price : null;
    for (const pos of open) {
      try {
        if (pos.executionMode !== 'paper' && pos.eaAccountId) {
          const ea = await getOwnedEaAccount(userId, pos.eaAccountId);
          if (!ea || !eaIsOnline(ea)) {
            closeErrors += 1;
            continue;
          }
          await enqueueEaCommand({
            eaAccountId: ea.id,
            userId,
            botId: pos.botId,
            positionId: pos.id,
            type: 'STOP',
            ticket: pos.brokerTicket ? String(pos.brokerTicket) : null,
            idempotencyKey: `ea-stop-pos${pos.id}-${now.getTime()}`,
            ttlSeconds: 300,
          });
          queuedEaCloses += 1;
          continue;
        }
        if (pos.executionMode !== 'paper' && pos.mt5AccountId && pos.brokerTicket) {
          const account = await getOwnedMt5Account(userId, pos.mt5AccountId);
          if (!account?.metaapiAccountId || !isMetaApiConfigured()) {
            closeErrors += 1;
            continue;
          }
          await metaApiClosePosition({
            accountId: account.metaapiAccountId,
            region: account.region || 'london',
            positionId: String(pos.brokerTicket),
          });
        }
        await closePositionRow(pos, 'emergency_stop', price || Number(pos.entryPrice), now);
        closedCount += 1;
      } catch {
        closeErrors += 1;
      }
    }
  }
  return { stopped: true, closedPositions: closedCount, closeErrors, queuedEaCloses };
}
