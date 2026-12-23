import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  appSettings,
  communityAccessRecords,
  telegramCommunities,
  users,
} from '../../db/schema.ts';
import { isSuperAdminTelegramId, isUserVipSuperAdmin } from '../utils/superAdmin.ts';
import { getTierRank, getUserEffectiveTier } from './gamification.ts';
import { getUserFeatureAccessSnapshot } from './ibVerification.ts';
import { dispatchTelegramNotification, getTelegramBot } from './telegram.ts';

function isCommunityFeatureEnabledEnv(): boolean {
  return process.env.ENABLE_VIP_COMMUNITY !== 'false';
}

export async function isVipCommunityEnabled(): Promise<boolean> {
  if (!isCommunityFeatureEnabledEnv()) return false;
  const [setting] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'enable_vip_community'));
  if (!setting) return true;
  return setting.value !== 'false';
}

export async function getCommunitiesForUser(userId: number) {
  const enabled = await isVipCommunityEnabled();
  const snapshot = await getUserFeatureAccessSnapshot(db, userId);
  const eff = await getUserEffectiveTier(db, userId);
  const userRank = eff.rank;
  const gateAllowed =
    (snapshot.hasActiveMembership || snapshot.isVipSuperAdmin) && snapshot.gates.vip_community.allowed;

  const list = await db
    .select()
    .from(telegramCommunities)
    .where(eq(telegramCommunities.isActive, true))
    .orderBy(telegramCommunities.id);

  const records = await db
    .select()
    .from(communityAccessRecords)
    .where(eq(communityAccessRecords.userId, userId))
    .orderBy(desc(communityAccessRecords.lastCheckedAt));

  const recordMap = new Map<number, typeof records[number]>();
  for (const r of records) {
    if (!recordMap.has(r.communityId)) {
      recordMap.set(r.communityId, r);
    }
  }

  const botConfigured = Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());

  return {
    enabled,
    botConfigured,
    ibVerified: snapshot.ibVerified,
    ibStatus: snapshot.ibStatus,
    gate: snapshot.gates.vip_community,
    effectiveTier: snapshot.currentTier,
    communities: list.map((c) => {
      const reqRank = getTierRank(c.minMembershipTier);
      const eligible = enabled && gateAllowed && userRank >= reqRank;
      const access = recordMap.get(c.id) || null;
      const chatConfigured = Boolean(c.chatId?.trim());
      const { chatId: _chatId, inviteLinkCache: _invite, ...publicCommunity } = c as typeof c & { inviteLinkCache?: unknown };
      return {
        ...publicCommunity,
        eligible,
        chatConfigured,
        readyForInvite: Boolean(botConfigured && chatConfigured),
        accessRecord: access
          ? { status: access.status, lastCheckedAt: access.lastCheckedAt }
          : null,
      };
    }),
  };
}

export async function createExpiringCommunityInvite(userId: number, communityId: number) {
  const enabled = await isVipCommunityEnabled();
  if (!enabled) {
    throw Object.assign(new Error('VIP Community feature is currently disabled by administrator'), { statusCode: 403 });
  }

  const snapshot = await getUserFeatureAccessSnapshot(db, userId);
  if (!snapshot.hasActiveMembership && !snapshot.isVipSuperAdmin) {
    throw Object.assign(
      new Error('Membership VIP Juragan FX diperlukan untuk mengakses komunitas VIP.'),
      { statusCode: 403 }
    );
  }
  if (!snapshot.gates.vip_community.allowed) {
    throw Object.assign(
      new Error(`Komunitas VIP membutuhkan minimal tier ${snapshot.gates.vip_community.minTier.toUpperCase()}.`),
      { statusCode: 403 }
    );
  }

  const [community] = await db
    .select()
    .from(telegramCommunities)
    .where(and(eq(telegramCommunities.id, communityId), eq(telegramCommunities.isActive, true)));
  if (!community) {
    throw Object.assign(new Error('Telegram community not found'), { statusCode: 404 });
  }

  const eff = await getUserEffectiveTier(db, userId);
  if (eff.rank < getTierRank(community.minMembershipTier)) {
    throw Object.assign(
      new Error(`Requires ${community.minMembershipTier.toUpperCase()} tier or higher to join ${community.name}.`),
      { statusCode: 403 }
    );
  }

  const bot = getTelegramBot();
  const chatId = community.chatId?.trim() || '';
  if (!bot || !chatId) {
    return {
      configured: false,
      inviteUrl: null,
      expiresAt: null,
      diagnostic: !bot
        ? 'TELEGRAM_BOT_TOKEN is not configured on the server.'
        : `Telegram Chat ID for "${community.name}" has not been configured in Admin > VIP & Community.`,
    };
  }

  const expireUnix = Math.floor(Date.now() / 1000) + 900; // 15 minutes single-use invite
  const expiresAt = new Date(expireUnix * 1000);

  const linkRes = await bot.api.createChatInviteLink(chatId, {
    name: `JFX-U${userId}-${community.code}`.slice(0, 32),
    expire_date: expireUnix,
    member_limit: 1,
  });

  const [existing] = await db
    .select()
    .from(communityAccessRecords)
    .where(
      and(
        eq(communityAccessRecords.userId, userId),
        eq(communityAccessRecords.communityId, community.id)
      )
    );

  if (existing) {
    await db
      .update(communityAccessRecords)
      .set({
        status: 'active',
        inviteLink: linkRes.invite_link,
        inviteExpiresAt: expiresAt,
        lastCheckedAt: new Date(),
        notes: null,
      })
      .where(eq(communityAccessRecords.id, existing.id));
  } else {
    await db.insert(communityAccessRecords).values({
      userId,
      communityId: community.id,
      status: 'active',
      inviteLink: linkRes.invite_link,
      inviteExpiresAt: expiresAt,
      lastCheckedAt: new Date(),
    });
  }

  return {
    configured: true,
    inviteUrl: linkRes.invite_link,
    expiresAt: expiresAt.toISOString(),
    diagnostic: null,
  };
}

export async function handleTelegramChatJoinRequest(telegramUserId: string, chatId: string) {
  const [community] = await db
    .select()
    .from(telegramCommunities)
    .where(and(eq(telegramCommunities.chatId, chatId), eq(telegramCommunities.isActive, true)));
  if (!community) return { handled: false, reason: 'unmanaged_chat' };

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.telegramId, telegramUserId));
  const bot = getTelegramBot();
  if (!bot) return { handled: false, reason: 'bot_unconfigured' };

  const isSuperAdminByTgId = await isSuperAdminTelegramId(telegramUserId);
  if ((!user && !isSuperAdminByTgId) || user?.isBanned) {
    await bot.api.declineChatJoinRequest(chatId, Number(telegramUserId)).catch(() => undefined);
    return { handled: true, approved: false, reason: 'unregistered_or_banned' };
  }

  if (isSuperAdminByTgId) {
    await bot.api.approveChatJoinRequest(chatId, Number(telegramUserId));
    return { handled: true, approved: true };
  }

  const eff = await getUserEffectiveTier(db, user!.id);
  const eligible = eff.rank >= getTierRank(community.minMembershipTier);

  if (!eligible) {
    await bot.api.declineChatJoinRequest(chatId, Number(telegramUserId)).catch(() => undefined);
    await dispatchTelegramNotification({
      userId: user!.id,
      category: 'announcement',
      title: `Akses ${community.name}`,
      body: `Grup ini khusus member ${community.minMembershipTier.toUpperCase()} ke atas. Tier Anda saat ini: ${eff.membership?.name || eff.tier}.`,
    });
    return { handled: true, approved: false, reason: 'insufficient_tier' };
  }

  await bot.api.approveChatJoinRequest(chatId, Number(telegramUserId));
  const [existing] = await db
    .select()
    .from(communityAccessRecords)
    .where(
      and(
        eq(communityAccessRecords.userId, user.id),
        eq(communityAccessRecords.communityId, community.id)
      )
    );

  if (existing) {
    await db
      .update(communityAccessRecords)
      .set({
        status: 'active',
        lastCheckedAt: new Date(),
        notes: null,
      })
      .where(eq(communityAccessRecords.id, existing.id));
  } else {
    await db.insert(communityAccessRecords).values({
      userId: user.id,
      communityId: community.id,
      status: 'active',
      lastCheckedAt: new Date(),
    });
  }

  return { handled: true, approved: true };
}

export async function revokeUserCommunityAccess(userId: number, reason: string) {
  const [targetUser] = await db.select().from(users).where(eq(users.id, userId));
  if (await isUserVipSuperAdmin(db, targetUser)) {
    return { revoked: 0 };
  }
  const eff = await getUserEffectiveTier(db, userId);
  const userRank = eff.rank;

  const records = await db
    .select()
    .from(communityAccessRecords)
    .where(and(eq(communityAccessRecords.userId, userId), eq(communityAccessRecords.status, 'active')));

  if (records.length === 0) return { revoked: 0 };

  const allCommunities = await db.select().from(telegramCommunities);
  const communityMap = new Map(allCommunities.map((c) => [c.id, c]));
  const user = targetUser;
  const bot = getTelegramBot();

  let revoked = 0;
  for (const rec of records) {
    const comm = communityMap.get(rec.communityId);
    if (!comm) continue;
    const reqRank = getTierRank(comm.minMembershipTier);
    if (userRank >= reqRank && !user?.isBanned) continue;

    // A failed Telegram kick must NOT mark the record revoked: the
    // user would keep channel access while the DB says otherwise, and
    // the next sync would never retry. Leave it active for retry and
    // count it as failed. Only when there is no bot mechanism at all
    // (no bot / no chatId) is the DB-only revocation authoritative.
    let kickFailed = false;
    const canKick = Boolean(bot && comm.chatId && user?.telegramId && /^\d+$/.test(user.telegramId));
    if (canKick) {
      try {
        await bot!.api.banChatMember(comm.chatId, Number(user!.telegramId));
        await bot!.api.unbanChatMember(comm.chatId, Number(user!.telegramId));
      } catch (err) {
        kickFailed = true;
        console.error(`Failed kicking Telegram user ${user!.telegramId} from ${comm.chatId}:`, err);
      }
    }
    if (kickFailed) {
      await db
        .update(communityAccessRecords)
        .set({ lastCheckedAt: new Date(), notes: `${reason} (Telegram kick failed — will retry)` })
        .where(eq(communityAccessRecords.id, rec.id));
      continue;
    }

    await db
      .update(communityAccessRecords)
      .set({
        status: 'revoked',
        lastCheckedAt: new Date(),
        notes: reason,
      })
      .where(eq(communityAccessRecords.id, rec.id));
    revoked += 1;
  }

  return { revoked };
}

export async function syncAllCommunityAccess() {
  const activeRecords = await db
    .select()
    .from(communityAccessRecords)
    .where(eq(communityAccessRecords.status, 'active'));

  const uniqueUserIds = Array.from(new Set(activeRecords.map((r) => r.userId)));
  let totalRevoked = 0;

  for (const uid of uniqueUserIds) {
    const res = await revokeUserCommunityAccess(uid, 'Membership tier changed or expired');
    totalRevoked += res.revoked;
  }

  return {
    checkedUsers: uniqueUserIds.length,
    revokedRecords: totalRevoked,
  };
}
