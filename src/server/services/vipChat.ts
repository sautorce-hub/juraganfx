import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { memberships, users, vipChatMessages, vipChatRooms } from '../../db/schema.ts';
import { getConfiguredSuperAdminTelegramIds } from '../utils/superAdmin.ts';
import { getTierRank, getUserEffectiveTier } from './gamification.ts';
import { getUserFeatureAccessSnapshot } from './ibVerification.ts';
import { LedgerError } from './ledger.ts';

export const ALLOWED_VIP_INSTRUMENT_TAGS = [
  'XAU/USD',
  'EUR/USD',
  'GBP/USD',
  'USD/JPY',
  'BTC/USD',
  'MACRO',
  'RISK',
] as const;

export interface VipChatAuthorDto {
  id: number;
  firstName: string;
  lastName: string | null;
  username: string | null;
  photoUrl: string | null;
  tier: string;
}

export interface VipChatReplyPreviewDto {
  id: number;
  authorName: string;
  messageSnippet: string;
  isDeleted: boolean;
}

export interface VipChatMessageDto {
  id: number;
  roomId: number;
  roomCode: string;
  userId: number;
  author: VipChatAuthorDto;
  instrumentTag: string | null;
  message: string;
  replyToMessageId: number | null;
  replyTo: VipChatReplyPreviewDto | null;
  clientNonce: string | null;
  isPinned: boolean;
  createdAt: string;
}

export interface VipChatOnlineParticipant {
  userId: number;
  firstName: string;
  username: string | null;
  tier: string;
}

export type VipChatBroadcastEvent =
  | { type: 'chat:message'; roomCode: string; message: VipChatMessageDto }
  | { type: 'chat:deleted'; roomCode: string; messageId: number };

let broadcasterFn: ((event: VipChatBroadcastEvent) => void) | null = null;
let presenceProviderFn: ((roomCode: string) => VipChatOnlineParticipant[]) | null = null;

export function registerVipChatRealtimeHooks(hooks: {
  broadcast: (event: VipChatBroadcastEvent) => void;
  getPresence: (roomCode: string) => VipChatOnlineParticipant[];
}) {
  broadcasterFn = hooks.broadcast;
  presenceProviderFn = hooks.getPresence;
}

const recentPostTimestamps = new Map<number, number[]>();

function enforceUserChatRateLimit(userId: number) {
  const now = Date.now();
  const windowMs = 15_000;
  const maxMsgs = 8;
  const arr = (recentPostTimestamps.get(userId) || []).filter((ts) => now - ts < windowMs);
  if (arr.length >= maxMsgs) {
    throw new LedgerError('Terlalu banyak pesan dalam waktu singkat. Tunggu beberapa detik.', 429);
  }
  arr.push(now);
  recentPostTimestamps.set(userId, arr);
}

function formatAuthorDisplayName(firstName: string, lastName: string | null, username: string | null) {
  const full = `${firstName}${lastName ? ` ${lastName}` : ''}`.trim();
  if (full) return full;
  if (username) return `@${username}`;
  return 'VIP Trader';
}

export async function assertVipRoomAccess(userId: number, roomCode: string) {
  const [room] = await db
    .select()
    .from(vipChatRooms)
    .where(and(eq(vipChatRooms.code, roomCode), eq(vipChatRooms.isActive, true)));

  if (!room) {
    throw new LedgerError('VIP discussion room not found', 404);
  }

  const snapshot = await getUserFeatureAccessSnapshot(db, userId);
  const hasVipAccess = snapshot.hasActiveMembership || snapshot.isVipSuperAdmin;
  if (!hasVipAccess) {
    throw new LedgerError(
      'Membership VIP Juragan FX diperlukan untuk mengakses VIP Live Chat.',
      403
    );
  }

  if (!snapshot.gates.vip_chat.allowed) {
    throw new LedgerError(
      `VIP Live Chat requires ${snapshot.gates.vip_chat.minTier.toUpperCase()} VIP membership or higher (current: ${snapshot.currentTier.toUpperCase()}).`,
      403
    );
  }

  const eff = await getUserEffectiveTier(db, userId);
  const requiredRank = getTierRank(room.minMembershipTier);
  if (!eff.isVipSuperAdmin && eff.rank < requiredRank) {
    throw new LedgerError(
      `This discussion room requires ${room.minMembershipTier.toUpperCase()} VIP membership or higher (current: ${eff.tier.toUpperCase()}).`,
      403
    );
  }

  return { room, eff, snapshot };
}

export async function getVipChatRoomsForUser(userId: number) {
  const snapshot = await getUserFeatureAccessSnapshot(db, userId);
  const eff = await getUserEffectiveTier(db, userId);
  const rooms = await db
    .select()
    .from(vipChatRooms)
    .where(eq(vipChatRooms.isActive, true))
    .orderBy(asc(vipChatRooms.sortOrder), asc(vipChatRooms.id));

  const counts = await db
    .select({
      roomId: vipChatMessages.roomId,
      totalMessages: sql<number>`count(*)::int`,
      lastMessageAt: sql<string | null>`max(${vipChatMessages.createdAt})`,
    })
    .from(vipChatMessages)
    .where(eq(vipChatMessages.isDeleted, false))
    .groupBy(vipChatMessages.roomId);

  const countMap = new Map(counts.map((c) => [c.roomId, c]));
  const gateAllowed = (snapshot.hasActiveMembership || snapshot.isVipSuperAdmin) && snapshot.gates.vip_chat.allowed;

  return {
    ibVerified: snapshot.ibVerified,
    isVipSuperAdmin: snapshot.isVipSuperAdmin,
    ibStatus: snapshot.ibStatus,
    effectiveTier: snapshot.currentTier,
    effectiveRank: snapshot.currentRank,
    gate: snapshot.gates.vip_chat,
    isVipMember: gateAllowed && (snapshot.isVipSuperAdmin || eff.rank >= getTierRank('silver')),
    rooms: rooms.map((r) => {
      const requiredRank = getTierRank(r.minMembershipTier);
      const eligible = gateAllowed && (snapshot.isVipSuperAdmin || eff.rank >= requiredRank);
      const stats = countMap.get(r.id);
      const online = presenceProviderFn ? presenceProviderFn(r.code) : [];
      return {
        id: r.id,
        code: r.code,
        nameId: r.nameId,
        nameEn: r.nameEn,
        descriptionId: r.descriptionId,
        descriptionEn: r.descriptionEn,
        minMembershipTier: r.minMembershipTier,
        eligible,
        onlineCount: online.length,
        totalMessages: stats?.totalMessages ?? 0,
        lastMessageAt: stats?.lastMessageAt ? new Date(stats.lastMessageAt).toISOString() : null,
      };
    }),
  };
}

async function hydrateMessages(
  rows: Array<{
    msg: typeof vipChatMessages.$inferSelect;
    user: typeof users.$inferSelect;
    tier: string | null;
  }>,
  roomCode: string
): Promise<VipChatMessageDto[]> {
  if (rows.length === 0) return [];

  const replyIds = Array.from(
    new Set(rows.map((r) => r.msg.replyToMessageId).filter((id): id is number => typeof id === 'number' && id > 0))
  );

  const replyMap = new Map<number, VipChatReplyPreviewDto>();
  if (replyIds.length > 0) {
    const parentRows = await db
      .select({
        msg: vipChatMessages,
        user: users,
      })
      .from(vipChatMessages)
      .innerJoin(users, eq(vipChatMessages.userId, users.id))
      .where(inArray(vipChatMessages.id, replyIds));

    for (const pr of parentRows) {
      replyMap.set(pr.msg.id, {
        id: pr.msg.id,
        authorName: formatAuthorDisplayName(pr.user.firstName, pr.user.lastName, pr.user.username),
        messageSnippet: pr.msg.isDeleted
          ? '[Pesan dihapus]'
          : pr.msg.message.length > 90
          ? `${pr.msg.message.slice(0, 87)}...`
          : pr.msg.message,
        isDeleted: pr.msg.isDeleted,
      });
    }
  }

  const superAdminIds = await getConfiguredSuperAdminTelegramIds();

  return rows.map(({ msg, user, tier }) => {
    const isAuthorSuperAdmin = Boolean(
      user.telegramId && !user.isBanned && superAdminIds.has(user.telegramId)
    );
    return {
      id: msg.id,
      roomId: msg.roomId,
      roomCode,
      userId: msg.userId,
      author: {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        username: user.username,
        photoUrl: user.photoUrl,
        tier: isAuthorSuperAdmin ? 'diamond' : (tier || 'bronze').toLowerCase(),
      },
      instrumentTag: msg.instrumentTag,
      message: msg.message,
      replyToMessageId: msg.replyToMessageId,
      replyTo: msg.replyToMessageId ? replyMap.get(msg.replyToMessageId) || null : null,
      clientNonce: msg.clientNonce,
      isPinned: msg.isPinned,
      createdAt: msg.createdAt.toISOString(),
    };
  });
}

export async function getVipRoomMessages(
  userId: number,
  roomCode: string,
  limit = 60,
  beforeId?: number
) {
  const { room } = await assertVipRoomAccess(userId, roomCode);
  const safeLimit = Math.max(1, Math.min(100, limit));

  const conditions = [eq(vipChatMessages.roomId, room.id), eq(vipChatMessages.isDeleted, false)];
  if (beforeId && beforeId > 0) {
    conditions.push(lt(vipChatMessages.id, beforeId));
  }

  const rawRows = await db
    .select({
      msg: vipChatMessages,
      user: users,
      tier: memberships.tier,
    })
    .from(vipChatMessages)
    .innerJoin(users, eq(vipChatMessages.userId, users.id))
    .leftJoin(memberships, eq(users.membershipId, memberships.id))
    .where(and(...conditions))
    .orderBy(desc(vipChatMessages.id))
    .limit(safeLimit);

  const chronological = rawRows.reverse();
  const messages = await hydrateMessages(chronological, room.code);

  const pinnedRaw = await db
    .select({
      msg: vipChatMessages,
      user: users,
      tier: memberships.tier,
    })
    .from(vipChatMessages)
    .innerJoin(users, eq(vipChatMessages.userId, users.id))
    .leftJoin(memberships, eq(users.membershipId, memberships.id))
    .where(
      and(
        eq(vipChatMessages.roomId, room.id),
        eq(vipChatMessages.isDeleted, false),
        eq(vipChatMessages.isPinned, true)
      )
    )
    .orderBy(desc(vipChatMessages.id))
    .limit(3);

  const pinnedMessages = await hydrateMessages(pinnedRaw, room.code);
  const onlineUsers = presenceProviderFn ? presenceProviderFn(room.code) : [];

  return {
    room: {
      id: room.id,
      code: room.code,
      nameId: room.nameId,
      nameEn: room.nameEn,
      descriptionId: room.descriptionId,
      descriptionEn: room.descriptionEn,
      minMembershipTier: room.minMembershipTier,
    },
    messages,
    pinnedMessages,
    onlineUsers,
  };
}

export async function postVipChatMessage(
  userId: number,
  roomCode: string,
  input: {
    message: string;
    instrumentTag?: string | null;
    replyToMessageId?: number | null;
    clientNonce?: string | null;
  }
): Promise<VipChatMessageDto> {
  const { room, eff } = await assertVipRoomAccess(userId, roomCode);

  const cleanText = input.message.trim();
  if (!cleanText || cleanText.length > 1000) {
    throw new LedgerError('Pesan harus berisi 1 hingga 1000 karakter.', 400);
  }

  const normalizedNonce = input.clientNonce?.trim() ? input.clientNonce.trim().slice(0, 80) : null;
  if (normalizedNonce) {
    const existingRows = await db
      .select({
        msg: vipChatMessages,
        user: users,
        tier: memberships.tier,
      })
      .from(vipChatMessages)
      .innerJoin(users, eq(vipChatMessages.userId, users.id))
      .leftJoin(memberships, eq(users.membershipId, memberships.id))
      .where(
        and(
          eq(vipChatMessages.roomId, room.id),
          eq(vipChatMessages.userId, userId),
          eq(vipChatMessages.clientNonce, normalizedNonce)
        )
      )
      .limit(1);

    if (existingRows.length > 0) {
      const [existingDto] = await hydrateMessages(existingRows, room.code);
      return existingDto;
    }
  }

  enforceUserChatRateLimit(userId);

  let validReplyId: number | null = null;
  if (input.replyToMessageId && input.replyToMessageId > 0) {
    const [parent] = await db
      .select({ id: vipChatMessages.id })
      .from(vipChatMessages)
      .where(
        and(
          eq(vipChatMessages.id, input.replyToMessageId),
          eq(vipChatMessages.roomId, room.id)
        )
      );
    if (parent) validReplyId = parent.id;
  }

  let validTag: string | null = null;
  if (input.instrumentTag && input.instrumentTag.trim()) {
    const upper = input.instrumentTag.trim().toUpperCase();
    if ((ALLOWED_VIP_INSTRUMENT_TAGS as readonly string[]).includes(upper)) {
      validTag = upper;
    }
  }

  const [inserted] = await db
    .insert(vipChatMessages)
    .values({
      roomId: room.id,
      userId,
      replyToMessageId: validReplyId,
      instrumentTag: validTag,
      message: cleanText,
      clientNonce: normalizedNonce,
    })
    .returning();

  const [userRow] = await db.select().from(users).where(eq(users.id, userId));
  const [dto] = await hydrateMessages(
    [{ msg: inserted, user: userRow, tier: eff.tier }],
    room.code
  );

  broadcasterFn?.({
    type: 'chat:message',
    roomCode: room.code,
    message: dto,
  });

  return dto;
}

export async function deleteVipChatMessage(userId: number, messageId: number, asAdmin = false) {
  const [existing] = await db
    .select({
      msg: vipChatMessages,
      roomCode: vipChatRooms.code,
    })
    .from(vipChatMessages)
    .innerJoin(vipChatRooms, eq(vipChatMessages.roomId, vipChatRooms.id))
    .where(eq(vipChatMessages.id, messageId));

  if (!existing) {
    throw new LedgerError('Pesan tidak ditemukan.', 404);
  }
  if (!asAdmin && existing.msg.userId !== userId) {
    throw new LedgerError('Anda hanya dapat menghapus pesan Anda sendiri.', 403);
  }

  if (!existing.msg.isDeleted) {
    await db
      .update(vipChatMessages)
      .set({ isDeleted: true, deletedAt: new Date() })
      .where(eq(vipChatMessages.id, messageId));

    broadcasterFn?.({
      type: 'chat:deleted',
      roomCode: existing.roomCode,
      messageId,
    });
  }

  return { ok: true, id: messageId };
}
