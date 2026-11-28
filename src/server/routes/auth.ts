import crypto from 'node:crypto';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  appSettings,
  notifications,
  referrals,
  userPreferences,
  userSessions,
  users,
} from '../../db/schema.ts';
import { AuthenticatedRequest, requireUserAuth } from '../middleware/auth.ts';
import { ensureWalletTx } from '../services/ledger.ts';
import { upsertTelegramUser, verifyTelegramInitData } from '../services/telegram.ts';
import { hashPassword, hashToken, signSessionToken, verifyPassword } from '../utils/crypto.ts';

export const authRouter = Router();

const telegramAuthSchema = z.object({
  initData: z.string().min(10),
});

authRouter.post('/telegram', async (req, res, next) => {
  try {
    const { initData } = telegramAuthSchema.parse(req.body);
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
    const verified = verifyTelegramInitData(initData, botToken);
    const { user, isNew } = await upsertTelegramUser(verified.user, verified.startParam);

    const token = signSessionToken({ kind: 'user', userId: user.id });
    await db.insert(userSessions).values({
      userId: user.id,
      tokenHash: hashToken(token),
      authSource: 'telegram',
      ipAddress: req.ip || null,
      userAgent: req.get('user-agent') || null,
      expiresAt: new Date(Date.now() + 7 * 86400 * 1000),
    });

    res.json({
      token,
      isNew,
      user: {
        id: user.id,
        telegramId: user.telegramId,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        photoUrl: user.photoUrl,
        referralCode: user.referralCode,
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

const browserRegisterSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  firstName: z.string().min(1).max(60),
  lastName: z.string().max(60).optional(),
  referralCode: z.string().max(24).optional(),
});

authRouter.post('/browser/register', async (req, res, next) => {
  try {
    const [setting] = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'allow_browser_fallback_login'));
    if (setting && setting.value === 'false') {
      return res.status(403).json({ error: 'Browser registration is disabled by administrator' });
    }

    const input = browserRegisterSchema.parse(req.body);
    const emailLower = input.email.trim().toLowerCase();

    const existing = await db.select().from(users).where(eq(users.email, emailLower));
    if (existing.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const passwordHash = hashPassword(input.password);
    const refCode = `JFX${crypto.randomBytes(4).toString('hex').slice(0, 7).toUpperCase()}`;

    const created = await db.transaction(async (tx) => {
      let referredByUserId: number | null = null;
      let normalizedRef = '';
      if (input.referralCode) {
        normalizedRef = input.referralCode.replace(/^ref_/i, '').trim().toUpperCase();
        const [refUser] = await tx.select().from(users).where(eq(users.referralCode, normalizedRef));
        if (refUser) {
          referredByUserId = refUser.id;
        }
      }

      const [user] = await tx
        .insert(users)
        .values({
          email: emailLower,
          passwordHash,
          firstName: input.firstName.trim(),
          lastName: input.lastName?.trim() || null,
          referralCode: refCode,
          referredByUserId,
          membershipId: 1,
        })
        .returning();

      await tx.insert(userPreferences).values({
        userId: user.id,
        language: 'id',
        currency: 'USD',
      });

      await ensureWalletTx(tx, user.id);

      if (referredByUserId) {
        await tx
          .insert(referrals)
          .values({
            referrerUserId: referredByUserId,
            referredUserId: user.id,
            referralCode: normalizedRef,
            status: 'registered',
          })
          .onConflictDoNothing();
      }

      await tx.insert(notifications).values({
        userId: user.id,
        title: 'Selamat Datang di Juragan FX',
        body: 'Akun web Anda berhasil dibuat. Hubungkan akun trading Exness atau HFM Anda untuk verifikasi.',
        category: 'registration',
      });

      return user;
    });

    const token = signSessionToken({ kind: 'user', userId: created.id });
    await db.insert(userSessions).values({
      userId: created.id,
      tokenHash: hashToken(token),
      authSource: 'browser',
      ipAddress: req.ip || null,
      userAgent: req.get('user-agent') || null,
      expiresAt: new Date(Date.now() + 7 * 86400 * 1000),
    });

    res.status(201).json({
      token,
      user: {
        id: created.id,
        email: created.email,
        firstName: created.firstName,
        lastName: created.lastName,
        referralCode: created.referralCode,
      },
    });
  } catch (err) {
    next(err);
  }
});

const browserLoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRouter.post('/browser/login', async (req, res, next) => {
  try {
    const [setting] = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, 'allow_browser_fallback_login'));
    if (setting && setting.value === 'false') {
      return res.status(403).json({ error: 'Browser login is disabled by administrator' });
    }

    const input = browserLoginSchema.parse(req.body);
    const emailLower = input.email.trim().toLowerCase();
    const [user] = await db.select().from(users).where(eq(users.email, emailLower));

    if (!user || !user.passwordHash || !verifyPassword(input.password, user.passwordHash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    if (user.isBanned) {
      return res.status(403).json({ error: 'Account is suspended' });
    }

    const token = signSessionToken({ kind: 'user', userId: user.id });
    await db.insert(userSessions).values({
      userId: user.id,
      tokenHash: hashToken(token),
      authSource: 'browser',
      ipAddress: req.ip || null,
      userAgent: req.get('user-agent') || null,
      expiresAt: new Date(Date.now() + 7 * 86400 * 1000),
    });

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        telegramId: user.telegramId,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        photoUrl: user.photoUrl,
        referralCode: user.referralCode,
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
    res.json({
      user: {
        id: u.id,
        email: u.email,
        telegramId: u.telegramId,
        username: u.username,
        firstName: u.firstName,
        lastName: u.lastName,
        photoUrl: u.photoUrl,
        referralCode: u.referralCode,
        membershipId: u.membershipId,
        kycStatus: u.kycStatus,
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
