import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  eaBridgeAccounts,
  eaCommands,
  eaPairingCodes,
  mt5AuditLogs,
  robotBots,
  robotPositions,
} from '../../db/schema.ts';
import { robotResultPips } from '../../lib/robotEngine.ts';
import { LedgerError } from './ledger.ts';
import { maskMt5Login } from './mt5Crypto.ts';

/**
 * EA Bridge MT5 (tanpa MetaApi): EA JuraganFX_Bridge.mq5 berjalan di MT5
 * member (demo/live), pairing pakai kode sekali pakai, lalu polling
 * perintah dengan token EA. Password MT5 TIDAK pernah diminta/disimpan
 * di jalur ini. Token & kode pairing hanya hash SHA-256 di DB.
 */

export const EA_HEARTBEAT_FRESH_MS = 60_000;
export const EA_PAIRING_TTL_MINUTES = 15;
export const EA_MAGIC = 770001;

type EaAccountRow = typeof eaBridgeAccounts.$inferSelect;
type EaCommandRow = typeof eaCommands.$inferSelect;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function audit(userId: number, action: string, detail: string) {
  await db
    .insert(mt5AuditLogs)
    .values({ userId, mt5AccountId: null, action, detail: detail.slice(0, 500) })
    .catch(() => null);
}

export function eaIsOnline(row: EaAccountRow, now = new Date()): boolean {
  return Boolean(
    !row.revokedAt &&
      row.lastHeartbeatAt &&
      now.getTime() - row.lastHeartbeatAt.getTime() < EA_HEARTBEAT_FRESH_MS
  );
}

export function serializeEaAccount(row: EaAccountRow, now = new Date()) {
  let positions: unknown[] = [];
  try {
    const parsed = row.positionsJson ? JSON.parse(row.positionsJson) : [];
    if (Array.isArray(parsed)) positions = parsed.slice(0, 20);
  } catch {
    positions = [];
  }
  return {
    id: row.id,
    mode: row.mode,
    server: row.server,
    loginMasked: maskMt5Login(row.login),
    online: eaIsOnline(row, now),
    revoked: Boolean(row.revokedAt),
    balance: row.balance !== null ? Number(row.balance) : null,
    equity: row.equity !== null ? Number(row.equity) : null,
    currency: row.currency,
    xauSymbol: row.xauSymbol,
    algoTrading: row.algoTrading,
    positions,
    lastHeartbeatAt: row.lastHeartbeatAt ? row.lastHeartbeatAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listEaAccounts(userId: number) {
  const rows = await db
    .select()
    .from(eaBridgeAccounts)
    .where(eq(eaBridgeAccounts.userId, userId))
    .orderBy(desc(eaBridgeAccounts.createdAt));
  return { accounts: rows.map((r) => serializeEaAccount(r)) };
}

export async function getOwnedEaAccount(userId: number, id: number) {
  const [row] = await db
    .select()
    .from(eaBridgeAccounts)
    .where(and(eq(eaBridgeAccounts.id, id), eq(eaBridgeAccounts.userId, userId)));
  return row ?? null;
}

/** Buat kode pairing sekali pakai (15 menit). Kode asli tampil sekali di UI. */
export async function createEaPairingCode(userId: number) {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const part = () =>
    Array.from({ length: 4 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
  const code = `JFX-${part()}-${part()}`;
  const expiresAt = new Date(Date.now() + EA_PAIRING_TTL_MINUTES * 60_000);
  await db.insert(eaPairingCodes).values({ userId, codeHash: sha256(code), expiresAt });
  await audit(userId, 'ea_pairing_created', 'Kode pairing EA dibuat (berlaku 15 menit).');
  return { code, expiresAt: expiresAt.toISOString(), ttlMinutes: EA_PAIRING_TTL_MINUTES };
}

export interface EaAccountInfoInput {
  login: string;
  server: string;
  mode: 'demo' | 'live';
  balance?: number | null;
  equity?: number | null;
  currency?: string | null;
  xauSymbol?: string | null;
  algoTrading?: boolean | null;
}

/**
 * EA menukar kode pairing dengan token EA. Re-pair akun yang sama
 * memutar token lama (token lama langsung mati).
 */
export async function pairEaBridge(code: string, info: EaAccountInfoInput) {
  const cleanCode = code.trim().toUpperCase();
  const [pairing] = await db
    .select()
    .from(eaPairingCodes)
    .where(eq(eaPairingCodes.codeHash, sha256(cleanCode)))
    .orderBy(desc(eaPairingCodes.createdAt));
  if (!pairing || pairing.usedAt || pairing.expiresAt.getTime() < Date.now()) {
    throw new LedgerError('Kode pairing tidak valid, sudah dipakai, atau kedaluwarsa. Buat kode baru di Mini App.', 401);
  }
  const login = info.login.trim();
  const server = info.server.trim();
  if (!/^\d{4,20}$/.test(login) || server.length < 3 || server.length > 80) {
    throw new LedgerError('Data akun MT5 dari EA tidak valid.', 400);
  }
  const token = `jfxea_${crypto.randomBytes(32).toString('hex')}`;
  const now = new Date();
  await db
    .update(eaPairingCodes)
    .set({ usedAt: now })
    .where(eq(eaPairingCodes.id, pairing.id));
  const [account] = await db
    .insert(eaBridgeAccounts)
    .values({
      userId: pairing.userId,
      tokenHash: sha256(token),
      login,
      server,
      mode: info.mode,
      balance: info.balance != null ? info.balance.toFixed(2) : null,
      equity: info.equity != null ? info.equity.toFixed(2) : null,
      currency: info.currency || null,
      xauSymbol: info.xauSymbol || null,
      algoTrading: info.algoTrading ?? null,
      lastHeartbeatAt: now,
      revokedAt: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [eaBridgeAccounts.userId, eaBridgeAccounts.login, eaBridgeAccounts.server],
      set: {
        tokenHash: sha256(token),
        mode: info.mode,
        balance: info.balance != null ? info.balance.toFixed(2) : null,
        equity: info.equity != null ? info.equity.toFixed(2) : null,
        currency: info.currency || null,
        xauSymbol: info.xauSymbol || null,
        algoTrading: info.algoTrading ?? null,
        lastHeartbeatAt: now,
        revokedAt: null,
        updatedAt: now,
      },
    })
    .returning();
  await audit(
    pairing.userId,
    'ea_paired',
    `EA terhubung akun ${maskMt5Login(login)} ${server} mode ${info.mode}.`
  );
  return { token, account: serializeEaAccount(account, now) };
}

/** Autentikasi EA dari header Authorization: Bearer <token>. */
export async function authenticateEaToken(token: string | undefined | null) {
  if (!token || token.length < 20) return null;
  const [row] = await db
    .select()
    .from(eaBridgeAccounts)
    .where(eq(eaBridgeAccounts.tokenHash, sha256(token.trim())));
  if (!row || row.revokedAt) return null;
  return row;
}

export async function revokeEaAccount(userId: number, id: number) {
  const account = await getOwnedEaAccount(userId, id);
  if (!account) throw new LedgerError('Akun EA tidak ditemukan.', 404);
  const now = new Date();
  await db
    .update(eaBridgeAccounts)
    .set({ revokedAt: now, tokenHash: sha256(`revoked-${id}-${crypto.randomBytes(16).toString('hex')}`), updatedAt: now })
    .where(eq(eaBridgeAccounts.id, id));
  // Bot yang memakai akun ini dimatikan agar tidak membuka order baru.
  await db
    .update(robotBots)
    .set({
      isActive: false,
      lastReason: 'Token EA dicabut member. Bot dimatikan; hubungkan EA lagi untuk mode demo/live.',
      updatedAt: now,
    })
    .where(and(eq(robotBots.userId, userId), eq(robotBots.eaAccountId, id)));
  await db
    .update(eaCommands)
    .set({ status: 'expired', error: 'Token EA dicabut.' })
    .where(and(eq(eaCommands.eaAccountId, id), inArray(eaCommands.status, ['pending', 'sent'])));
  await audit(userId, 'ea_revoked', `Token EA akun ${maskMt5Login(account.login)} dicabut.`);
  return { revoked: true, id };
}

export interface EaHeartbeatInput extends EaAccountInfoInput {
  positions?: Array<Record<string, unknown>>;
  closedDeals?: Array<Record<string, unknown>>;
}

export async function eaHeartbeat(account: EaAccountRow, input: EaHeartbeatInput) {
  const now = new Date();
  const positions = Array.isArray(input.positions) ? input.positions.slice(0, 50) : [];
  const [updated] = await db
    .update(eaBridgeAccounts)
    .set({
      mode: input.mode,
      balance: input.balance != null ? input.balance.toFixed(2) : account.balance,
      equity: input.equity != null ? input.equity.toFixed(2) : account.equity,
      currency: input.currency || account.currency,
      xauSymbol: input.xauSymbol || account.xauSymbol,
      algoTrading: input.algoTrading ?? account.algoTrading,
      positionsJson: JSON.stringify(positions),
      lastHeartbeatAt: now,
      updatedAt: now,
    })
    .where(eq(eaBridgeAccounts.id, account.id))
    .returning();

  // Sinkron posisi robot: ticket yang hilang dari heartbeat = tertutup di
  // broker (TP/SL/manual). Exit didekati TP/SL terdekat harga heartbeat
  // bila EA mengirim currentPrice; profit tidak dikarang (estimasi pips).
  const openPositions = await db
    .select()
    .from(robotPositions)
    .where(
      and(eq(robotPositions.eaAccountId, account.id), eq(robotPositions.status, 'open'))
    );
  const liveTickets = new Set(
    positions.map((p) => String((p as { ticket?: unknown }).ticket ?? '')).filter(Boolean)
  );
  let syncedClosed = 0;
  for (const pos of openPositions) {
    if (!pos.brokerTicket || liveTickets.has(String(pos.brokerTicket))) continue;
    // Jangan tutup bila masih ada perintah CLOSE berjalan untuk posisi ini;
    // hasil perintah yang menutupnya dengan harga asli.
    const [pendingClose] = await db
      .select({ id: eaCommands.id })
      .from(eaCommands)
      .where(
        and(
          eq(eaCommands.positionId, pos.id),
          eq(eaCommands.type, 'CLOSE'),
          inArray(eaCommands.status, ['pending', 'sent'])
        )
      );
    if (pendingClose) continue;
    const entry = Number(pos.entryPrice);
    // Harga exit + profit asli dari deal tertutup yang dilaporkan EA;
    // bila belum ada, exit = entry (0 pips) agar tidak mengarang hasil.
    const deal = (input.closedDeals || []).find(
      (d) => String((d as { ticket?: unknown }).ticket ?? '') === String(pos.brokerTicket)
    ) as { price?: number; profitUsd?: number } | undefined;
    const exit = deal?.price && deal.price > 0 ? deal.price : entry;
    const pips = robotResultPips(pos.side as 'BUY' | 'SELL', entry, exit);
    await db
      .update(robotPositions)
      .set({
        status: 'closed',
        closeReason: 'broker_closed',
        exitPrice: exit.toFixed(6),
        resultPips: pips.toFixed(2),
        profitUsd:
          deal?.profitUsd != null
            ? deal.profitUsd.toFixed(2)
            : (pips * Number(pos.lotSize) * 10).toFixed(2),
        closedAt: now,
      })
      .where(eq(robotPositions.id, pos.id));
    syncedClosed += 1;
  }
  return { ok: true, online: true, mode: updated.mode, syncedClosed, serverTime: now.toISOString() };
}

export interface EaCommandInput {
  eaAccountId: number;
  userId: number;
  botId?: number | null;
  positionId?: number | null;
  type: 'OPEN' | 'CLOSE' | 'STOP';
  side?: 'BUY' | 'SELL' | null;
  lotSize?: number | null;
  stopLossPrice?: number | null;
  takeProfitPrice?: number | null;
  ticket?: string | null;
  idempotencyKey: string;
  ttlSeconds?: number;
}

export async function enqueueEaCommand(input: EaCommandInput) {
  const [existing] = await db
    .select()
    .from(eaCommands)
    .where(eq(eaCommands.idempotencyKey, input.idempotencyKey));
  if (existing) return existing;
  const comment = input.botId ? `JFX bot ${input.botId}` : 'JFX robot';
  const [row] = await db
    .insert(eaCommands)
    .values({
      eaAccountId: input.eaAccountId,
      userId: input.userId,
      botId: input.botId ?? null,
      positionId: input.positionId ?? null,
      type: input.type,
      side: input.side ?? null,
      lotSize: input.lotSize != null ? input.lotSize.toFixed(4) : null,
      stopLossPrice: input.stopLossPrice != null ? input.stopLossPrice.toFixed(6) : null,
      takeProfitPrice: input.takeProfitPrice != null ? input.takeProfitPrice.toFixed(6) : null,
      magic: EA_MAGIC,
      comment,
      ticket: input.ticket ?? null,
      idempotencyKey: input.idempotencyKey,
      status: 'pending',
      expiresAt: new Date(Date.now() + (input.ttlSeconds ?? 180) * 1000),
    })
    .returning();
  await audit(
    input.userId,
    'ea_command_queued',
    `Perintah ${input.type}${input.side ? ` ${input.side}` : ''} bot ${input.botId ?? '-'} masuk antrean EA.`
  );
  return row;
}

function serializeCommand(row: EaCommandRow) {
  return {
    id: row.id,
    type: row.type,
    side: row.side,
    symbol: 'XAUUSD',
    lotSize: row.lotSize !== null ? Number(row.lotSize) : null,
    stopLoss: row.stopLossPrice !== null ? Number(row.stopLossPrice) : null,
    takeProfit: row.takeProfitPrice !== null ? Number(row.takeProfitPrice) : null,
    magic: row.magic,
    comment: row.comment,
    ticket: row.ticket,
    botId: row.botId,
    positionId: row.positionId,
    idempotencyKey: row.idempotencyKey,
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** Perintah berikutnya untuk EA. Perintah sent yang belum dilaporkan
 * dikirim ulang dengan idempotencyKey sama (EA cek posisi magic/komentar
 * sebelum membuka lagi, jadi tidak dobel). */
export async function nextEaCommand(account: EaAccountRow) {
  const now = new Date();
  const rows = await db
    .select()
    .from(eaCommands)
    .where(
      and(
        eq(eaCommands.eaAccountId, account.id),
        inArray(eaCommands.status, ['pending', 'sent'])
      )
    )
    .orderBy(asc(eaCommands.createdAt));
  for (const row of rows) {
    if (row.expiresAt.getTime() < now.getTime()) {
      await db
        .update(eaCommands)
        .set({ status: 'expired', error: 'Perintah kedaluwarsa sebelum dieksekusi EA.' })
        .where(eq(eaCommands.id, row.id));
      if (row.type === 'OPEN' && row.positionId) {
        await db
          .update(robotPositions)
          .set({ status: 'failed', closeReason: 'order_expired', closedAt: now })
          .where(and(eq(robotPositions.id, row.positionId), eq(robotPositions.status, 'pending_open')));
      }
      continue;
    }
    if (row.status === 'pending') {
      await db
        .update(eaCommands)
        .set({ status: 'sent', sentAt: now })
        .where(eq(eaCommands.id, row.id));
    }
    return { command: serializeCommand(row) };
  }
  return { command: null };
}

export interface EaCommandResultInput {
  commandId: number;
  success: boolean;
  ticket?: string | null;
  orderId?: string | null;
  price?: number | null;
  profitUsd?: number | null;
  symbol?: string | null;
  error?: string | null;
  retcode?: number | null;
}

export async function reportEaCommandResult(account: EaAccountRow, input: EaCommandResultInput) {
  const [command] = await db
    .select()
    .from(eaCommands)
    .where(and(eq(eaCommands.id, input.commandId), eq(eaCommands.eaAccountId, account.id)));
  if (!command) throw new LedgerError('Perintah tidak ditemukan untuk akun EA ini.', 404);
  if (command.status === 'done' || command.status === 'failed') {
    return { ok: true, duplicate: true, status: command.status };
  }
  const now = new Date();
  await db
    .update(eaCommands)
    .set({
      status: input.success ? 'done' : 'failed',
      resultJson: JSON.stringify({
        ticket: input.ticket ?? null,
        orderId: input.orderId ?? null,
        price: input.price ?? null,
        profitUsd: input.profitUsd ?? null,
        symbol: input.symbol ?? null,
        retcode: input.retcode ?? null,
      }),
      error: input.success ? null : (input.error || 'EA gagal mengeksekusi perintah.').slice(0, 500),
      ticket: input.ticket || command.ticket,
      completedAt: now,
    })
    .where(eq(eaCommands.id, command.id));

  if (command.positionId) {
    const [pos] = await db
      .select()
      .from(robotPositions)
      .where(eq(robotPositions.id, command.positionId));
    if (pos && command.type === 'OPEN') {
      if (input.success) {
        await db
          .update(robotPositions)
          .set({
            status: 'open',
            entryPrice: input.price && input.price > 0 ? input.price.toFixed(6) : pos.entryPrice,
            brokerTicket: input.ticket || pos.brokerTicket,
            brokerOrderId: input.orderId || pos.brokerOrderId,
            brokerSymbol: input.symbol || pos.brokerSymbol,
            openedAt: now,
          })
          .where(eq(robotPositions.id, pos.id));
      } else {
        await db
          .update(robotPositions)
          .set({ status: 'failed', closeReason: 'order_failed', closedAt: now })
          .where(eq(robotPositions.id, pos.id));
      }
    } else if (pos && (command.type === 'CLOSE' || command.type === 'STOP') && input.success) {
      const entry = Number(pos.entryPrice);
      const exit = input.price && input.price > 0 ? input.price : entry;
      const pips = robotResultPips(pos.side as 'BUY' | 'SELL', entry, exit);
      await db
        .update(robotPositions)
        .set({
          status: 'closed',
          closeReason: command.type === 'STOP' ? 'emergency_stop' : 'max_hold',
          exitPrice: exit.toFixed(6),
          resultPips: pips.toFixed(2),
          profitUsd:
            input.profitUsd != null
              ? input.profitUsd.toFixed(2)
              : (pips * Number(pos.lotSize) * 10).toFixed(2),
          closedAt: now,
        })
        .where(eq(robotPositions.id, pos.id));
    }
  }
  await audit(
    account.userId,
    input.success ? 'ea_command_done' : 'ea_command_failed',
    `Perintah ${command.type} bot ${command.botId ?? '-'} ${input.success ? `selesai ticket ${input.ticket || '-'}` : `gagal: ${(input.error || '').slice(0, 160)}`}`
  );
  return { ok: true, duplicate: false, status: input.success ? 'done' : 'failed' };
}
