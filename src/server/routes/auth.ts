import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  userPreferences,
  userSessions,
  users,
} from '../../db/schema.ts';
import { AuthenticatedRequest, requireUserAuth } from '../middleware/auth.ts';
import { ensureWalletTx } from '../services/ledger.ts';
import { upsertTelegramUser, verifyTelegramInitData } from '../services/telegram.ts';
import { hashToken, signSessionToken } from '../utils/crypto.ts';
import { isUserVipSuperAdmin } from '../utils/superAdmin.ts';

export const authRouter = Router();

function getPublicBotLinks() {
  const botUsername = process.env.TELEGRAM_BOT_USERNAME?.trim() || '';
  const shortName = process.env.TELEGRAM_MINI_APP_SHORT_NAME?.trim() || '';
  const telegramBotUrl =
    botUsername && shortName
      ? `https://t.me/${botUsername}/${shortName}`
      : botUsername
      ? `https://t.me/${botUsername}`
      : null;

  return {
    telegramBotUrl,
    telegramBotUsername: botUsername || null,
    telegramMiniAppShortName: shortName || null,
    devPreviewEnabled: process.env.NODE_ENV !== 'production',
  };
}

// Public non-secret auth discovery for Telegram Mini App client
authRouter.get('/config', (_req, res) => {
  res.json(getPublicBotLinks());
});

const telegramAuthSchema = z.object({
  initData: z.string().min(10).max(8192),
});

authRouter.post('/telegram', async (req, res) => {
  try {
    const { initData } = telegramAuthSchema.parse(req.body);
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    const verified = verifyTelegramInitData(initData, botToken);
    const { user, isNew } = await upsertTelegramUser(verified.user, verified.startParam);

    if (user.isBanned) {
      return res.status(403).json({ error: 'Account unavailable or suspended' });
    }

    const token = signSessionToken({ kind: 'user', userId: user.id, authSource: 'telegram' });
    await db.insert(userSessions).values({
      userId: user.id,
      tokenHash: hashToken(token),
      authSource: 'telegram',
      ipAddress: req.ip || null,
      userAgent: req.get('user-agent') || null,
      expiresAt: new Date(Date.now() + 7 * 86400 * 1000),
    });

    const isVipSuperAdmin = await isUserVipSuperAdmin(db, user, { isDevPreview: false });

    res.json({
      token,
      isNew,
      isDevPreview: false,
      user: {
        id: user.id,
        telegramId: user.telegramId,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        photoUrl: user.photoUrl,
        email: user.email,
        phone: user.phone,
        referralCode: user.referralCode,
        ibStatus: user.ibStatus,
        membershipId: user.membershipId,
        isVipSuperAdmin,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Telegram authentication failed';
    if (msg.includes('not configured')) {
      return res.status(503).json({ error: msg, code: 'TELEGRAM_BOT_NOT_CONFIGURED' });
    }
    return res.status(401).json({ error: msg });
  }
});

// Development-only sandbox preview session for Google AI Studio (strictly disabled in production)
authRouter.post('/dev-preview', async (req, res, next) => {
  try {
    if (process.env.NODE_ENV === 'production') {
      return res.status(403).json({
        error: 'Development preview mode is strictly disabled in production. Please open Juragan FX via Telegram.',
      });
    }

    const sandboxUser = await db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(users)
        .where(eq(users.telegramId, 'dev_preview_sandbox'));

      if (existing[0]) {
        await ensureWalletTx(tx, existing[0].id);
        return existing[0];
      }

      const [created] = await tx
        .insert(users)
        .values({
          telegramId: 'dev_preview_sandbox',
          username: 'aistudio_preview',
          firstName: 'Preview',
          lastName: 'Trader',
          referralCode: 'JFXPREVIEW',
          membershipId: null,
          ibStatus: 'unverified',
          ibStatusReason: 'Preview akun baru belum terverifikasi IB Admin.',
        })
        .returning();

      await tx.insert(userPreferences).values({
        userId: created.id,
        language: 'id',
        currency: 'USD',
      });

      await ensureWalletTx(tx, created.id);
      return created;
    });

    const token = signSessionToken(
      { kind: 'user', userId: sandboxUser.id, authSource: 'dev_preview', isDevPreview: true },
      3600 * 12
    );

    await db.insert(userSessions).values({
      userId: sandboxUser.id,
      tokenHash: hashToken(token),
      authSource: 'dev_preview',
      ipAddress: req.ip || null,
      userAgent: req.get('user-agent') || null,
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000),
    });

    res.json({
      token,
      isNew: false,
      isDevPreview: true,
      user: {
        id: sandboxUser.id,
        telegramId: sandboxUser.telegramId,
        username: sandboxUser.username,
        firstName: sandboxUser.firstName,
        lastName: sandboxUser.lastName,
        photoUrl: sandboxUser.photoUrl,
        email: sandboxUser.email,
        phone: sandboxUser.phone,
        referralCode: sandboxUser.referralCode,
        ibStatus: sandboxUser.ibStatus,
        membershipId: sandboxUser.membershipId,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const u = req.user!;
    const [prefs] = await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, u.id));
    const isVipSuperAdmin = await isUserVipSuperAdmin(db, u, {
      isDevPreview: Boolean(req.isDevPreview),
    });
    res.json({
      isDevPreview: Boolean(req.isDevPreview),
      user: {
        id: u.id,
        email: u.email,
        phone: u.phone,
        telegramId: u.telegramId,
        username: u.username,
        firstName: u.firstName,
        lastName: u.lastName,
        photoUrl: u.photoUrl,
        referralCode: u.referralCode,
        membershipId: u.membershipId,
        ibStatus: u.ibStatus,
        ibStatusReason: u.ibStatusReason,
        kycStatus: u.kycStatus,
        isVipSuperAdmin,
        createdAt: u.createdAt,
      },
      preferences: prefs || null,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.sessionTokenHash) {
      await db.delete(userSessions).where(eq(userSessions.tokenHash, req.sessionTokenHash));
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

