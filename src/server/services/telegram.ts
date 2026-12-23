import crypto from 'node:crypto';
import { Bot, InlineKeyboard, webhookCallback } from 'grammy';
import { and, desc, eq, lte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  brokers,
  memberships,
  notificationQueue,
  notifications,
  referrals,
  userPreferences,
  users,
  wallets,
} from '../../db/schema.ts';
import { ensureWalletTx } from './ledger.ts';

export interface VerifiedTelegramUser {
  id: string;
  username?: string;
  first_name: string;
  last_name?: string;
  photo_url?: string;
  language_code?: string;
}

export interface VerifiedInitData {
  user: VerifiedTelegramUser;
  authDate: number;
  startParam?: string;
}

export function verifyTelegramInitData(
  rawInitData: string,
  botToken: string,
  maxAgeSeconds = 86400
): VerifiedInitData {
  if (!botToken) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured on the server');
  }
  const params = new URLSearchParams(rawInitData);
  const hash = params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
    throw new Error('Missing or malformed Telegram initData hash');
  }

  const authDate = Number(params.get('auth_date') || '0');
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0 || nowSec - authDate > maxAgeSeconds || authDate - nowSec > 300) {
    throw new Error('Telegram authentication request has expired');
  }

  const pairs: string[] = [];
  params.forEach((value, key) => {
    if (key !== 'hash') {
      pairs.push(`${key}=${value}`);
    }
  });
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const a = Buffer.from(computedHash, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Invalid Telegram initData signature');
  }

  const userJson = params.get('user');
  if (!userJson) {
    throw new Error('Missing Telegram user payload');
  }
  const parsedUser = JSON.parse(userJson) as VerifiedTelegramUser & { id: number | string };
  const normalizedId = parsedUser?.id !== undefined && parsedUser?.id !== null ? String(parsedUser.id).trim() : '';
  if (!/^\d+$/.test(normalizedId)) {
    throw new Error('Invalid Telegram user ID');
  }

  return {
    user: {
      id: normalizedId,
      username: parsedUser.username,
      first_name: (parsedUser.first_name || 'Trader').trim() || 'Trader',
      last_name: parsedUser.last_name,
      photo_url: parsedUser.photo_url,
      language_code: parsedUser.language_code,
    },
    authDate,
    startParam: params.get('start_param') || undefined,
  };
}

function generateReferralCode(seed: string): string {
  const hash = crypto.createHash('sha256').update(`${seed}:${crypto.randomBytes(4).toString('hex')}`).digest('hex');
  return `JFX${hash.slice(0, 7).toUpperCase()}`;
}

export async function upsertTelegramUser(verified: VerifiedTelegramUser, startParam?: string) {
  return db.transaction(async (tx) => {
    const existing = await tx.select().from(users).where(eq(users.telegramId, verified.id));

    let userRow = existing[0];
    let isNew = false;

    if (!userRow) {
      isNew = true;
      let referredByUserId: number | null = null;
      let cleanRefCode = '';

      if (startParam && startParam.toLowerCase().startsWith('ref_')) {
        cleanRefCode = startParam.slice(4).trim().toUpperCase();
        if (cleanRefCode) {
          const [referrer] = await tx
            .select()
            .from(users)
            .where(eq(users.referralCode, cleanRefCode));
          if (referrer && referrer.telegramId !== verified.id) {
            referredByUserId = referrer.id;
          }
        }
      }

      // Referral codes are unique: a (very unlikely) collision must
      // regenerate the code, not fail user creation.
      let created: typeof users.$inferSelect | undefined;
      let lastInsertError: unknown = null;
      for (let attempt = 0; attempt < 5 && !created; attempt++) {
        try {
          const [row] = await tx
            .insert(users)
            .values({
              telegramId: verified.id,
              username: verified.username ?? null,
              firstName: verified.first_name,
              lastName: verified.last_name ?? null,
              photoUrl: verified.photo_url ?? null,
              referralCode: generateReferralCode(verified.id),
              referredByUserId,
              membershipId: null,
              membershipActivatedAt: null,
              ibStatus: 'unverified',
              ibStatusReason: 'Belum ada akun trading Exness terverifikasi di bawah IB Admin.',
              rewardPointsBalance: 0,
              rewardPointsLifetime: 0,
            })
            .returning();
          created = row;
        } catch (err) {
          lastInsertError = err;
          const pgCode = (err as { code?: string })?.code;
          const msg = err instanceof Error ? err.message : '';
          if (pgCode !== '23505' && !msg.includes('referral_code')) break;
        }
      }
      if (!created) throw lastInsertError;

      userRow = created;

      await tx.insert(userPreferences).values({
        userId: userRow.id,
        language: verified.language_code?.startsWith('en') ? 'en' : 'id',
        currency: 'USD',
      });

      await ensureWalletTx(tx, userRow.id);

      if (referredByUserId) {
        await tx
          .insert(referrals)
          .values({
            referrerUserId: referredByUserId,
            referredUserId: userRow.id,
            referralCode: cleanRefCode,
            status: 'registered',
          })
          .onConflictDoNothing();
      }

      await tx.insert(notifications).values({
        userId: userRow.id,
        title: 'Selamat Datang di Juragan FX',
        body: 'Akun Telegram Anda berhasil terhubung dengan status Unverified. Silakan daftar atau verifikasi akun trading Exness di bawah IB Juragan FX untuk mengaktifkan keanggotaan Bronze.',
        category: 'registration',
      });
    } else {
      const [updated] = await tx
        .update(users)
        .set({
          username: verified.username ?? userRow.username,
          firstName: verified.first_name,
          lastName: verified.last_name ?? userRow.lastName,
          photoUrl: verified.photo_url ?? userRow.photoUrl,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userRow.id))
        .returning();
      userRow = updated;
      await ensureWalletTx(tx, userRow.id);
    }

    return { user: userRow, isNew };
  });
}

let botInstance: Bot | null = null;

export function escapeTelegramMarkdown(text: string): string {
  return text.replace(/([_*`\[\]])/g, '\\$1');
}

export function getTelegramBot(): Bot | null {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return null;
  if (botInstance) return botInstance;

  const bot = new Bot(token);
  const appUrl = process.env.APP_URL?.trim() || '';

  const launchKeyboard = (startPayload?: string) => {
    const kb = new InlineKeyboard();
    const botUsername = (process.env.TELEGRAM_BOT_USERNAME?.trim() || 'juraganfxvip_bot').replace(/^@+/, '');
    const shortName = process.env.TELEGRAM_MINI_APP_SHORT_NAME?.trim() || 'app';
    if (startPayload && /^ref_[A-Za-z0-9_-]+$/.test(startPayload)) {
      kb.url('Buka Juragan FX', `https://t.me/${botUsername}/${shortName}?startapp=${encodeURIComponent(startPayload)}`);
    } else if (appUrl && appUrl.startsWith('https://')) {
      kb.webApp('Buka Juragan FX', `${appUrl}/app`);
    } else {
      kb.url('Buka Juragan FX', `https://t.me/${botUsername}/${shortName}`);
    }
    return kb;
  };

  bot.command('start', async (ctx) => {
    const kb = launchKeyboard(typeof ctx.match === 'string' ? ctx.match.trim() : '');
    await ctx.reply(
      `Selamat datang di *Juragan FX* — Trade Smart. Earn More.\n\nPlatform Introducing Broker (IB) untuk memantau rebate cashback Exness, kalkulator risiko, sinyal analisis, dan penarikan dana secara transparan.\n\n_Catatan: Juragan FX adalah platform IB, bukan broker eksekusi dan tidak menerima deposit trading._`,
      {
        parse_mode: 'Markdown',
        reply_markup: kb.inline_keyboard.length > 0 ? kb : undefined,
      }
    );
  });

  bot.command('app', async (ctx) => {
    const kb = launchKeyboard();
    await ctx.reply('Klik tombol di bawah ini untuk membuka Mini App Juragan FX:', {
      reply_markup: kb.inline_keyboard.length > 0 ? kb : undefined,
    });
  });

  bot.command('balance', async (ctx) => {
    if (ctx.chat?.type !== 'private') {
      await ctx.reply('Demi keamanan, cek saldo hanya lewat chat pribadi dengan bot.');
      return;
    }
    const tgId = ctx.from ? String(ctx.from.id) : '';
    if (!tgId) return;
    const [u] = await db.select().from(users).where(eq(users.telegramId, tgId));
    if (!u) {
      await ctx.reply('Akun Anda belum terdaftar di Juragan FX. Buka Mini App terlebih dahulu melalui /start.');
      return;
    }
    const [w] = await db.select().from(wallets).where(eq(wallets.userId, u.id));
    await ctx.reply(
      `*Ringkasan Dompet Juragan FX*\n• Saldo Tersedia: $${Number(w?.availableBalance || 0).toFixed(2)}\n• Saldo Pending: $${Number(w?.pendingBalance || 0).toFixed(2)}\n• Saldo Direservasi: $${Number(w?.reservedBalance || 0).toFixed(2)}\n• Total Cashback: $${Number(w?.lifetimeCashback || 0).toFixed(2)}`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.command('rebate', async (ctx) => {
    await ctx.reply(
      'Rebate dihitung otomatis dari komisi IB terkonfirmasi pada akun trading Exness yang terverifikasi di jaringan partner Juragan FX. Cek rinciannya di menu Cashback Center.'
    );
  });

  bot.command('brokers', async (ctx) => {
    const list = (await db.select().from(brokers).where(eq(brokers.isActive, true))).filter(
      (b) => b.code.toLowerCase() !== 'hfm'
    );
    const lines = list
      .map((b) => `• *${b.name}*: ${b.ibLink || b.officialUrl}`)
      .join('\n');
    await ctx.reply(`*Broker Partner Aktif:*\n${lines || 'Belum ada broker aktif.'}`, {
      parse_mode: 'Markdown',
    });
  });

  bot.command('referral', async (ctx) => {
    if (ctx.chat?.type !== 'private') {
      await ctx.reply('Demi keamanan, tautan referral hanya lewat chat pribadi dengan bot.');
      return;
    }
    const tgId = ctx.from ? String(ctx.from.id) : '';
    const [u] = tgId ? await db.select().from(users).where(eq(users.telegramId, tgId)) : [];
    const botUsername = (process.env.TELEGRAM_BOT_USERNAME?.trim() || 'juraganfxvip_bot').replace(/^@+/, '');
    const shortName = process.env.TELEGRAM_MINI_APP_SHORT_NAME?.trim() || 'app';
    if (!u) {
      await ctx.reply('Buka Juragan FX melalui /start untuk mendapatkan tautan referral unik Anda.');
      return;
    }
    const link = `https://t.me/${botUsername}/${shortName}?startapp=ref_${u.referralCode}`;
    await ctx.reply(`Tautan Referral Anda:\n${link}\n\nKode: \`${u.referralCode}\``, {
      parse_mode: 'Markdown',
    });
  });

  bot.command('support', async (ctx) => {
    await ctx.reply(
      'Untuk bantuan verifikasi akun atau penarikan, buka menu Support di Mini App Juragan FX untuk membuat tiket bantuan resmi.'
    );
  });

  bot.command('help', async (ctx) => {
    await ctx.reply(
      'Perintah tersedia:\n/start - Mulai & buka Juragan FX\n/app - Tautan Mini App\n/balance - Cek saldo wallet\n/rebate - Info rebate cashback\n/brokers - Daftar broker mitra\n/referral - Tautan referral Anda\n/support - Bantuan pelanggan'
    );
  });

  bot.on('chat_join_request', async (ctx) => {
    try {
      const { handleTelegramChatJoinRequest } = await import('./community.ts');
      await handleTelegramChatJoinRequest(String(ctx.from.id), String(ctx.chat.id));
    } catch (err) {
      console.error('Telegram chat_join_request error:', err);
    }
  });

  botInstance = bot;
  return botInstance;
}

export function getTelegramWebhookMiddleware() {
  const bot = getTelegramBot();
  if (!bot) return null;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!secret) {
    // Fail closed: without a secret token, grammy would accept ANY
    // unsigned POST as a Telegram update. Reject everything instead.
    return (_req: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }) => {
      res.status(401).json({ error: 'Telegram webhook secret is not configured' });
    };
  }
  return webhookCallback(bot, 'express', {
    secretToken: secret,
  });
}

export async function dispatchTelegramNotification(params: {
  userId: number;
  category: 'registration' | 'account_verified' | 'rebate' | 'withdrawal' | 'referral' | 'signal' | 'announcement';
  title: string;
  body: string;
}) {
  const [notif] = await db
    .insert(notifications)
    .values({
      userId: params.userId,
      title: params.title,
      body: params.body,
      category: params.category,
      telegramSent: false,
    })
    .returning();

  const bot = getTelegramBot();
  if (!bot) return notif;

  const [user] = await db.select().from(users).where(eq(users.id, params.userId));
  const [prefs] = await db.select().from(userPreferences).where(eq(userPreferences.userId, params.userId));
  if (!user?.telegramId) return notif;

  if (prefs) {
    if (params.category === 'rebate' && !prefs.notifyRebate) return notif;
    if (params.category === 'withdrawal' && !prefs.notifyWithdrawal) return notif;
    if (params.category === 'referral' && !prefs.notifyReferral) return notif;
    if (params.category === 'signal' && !prefs.notifySignals) return notif;
    if (params.category === 'announcement' && !prefs.notifyAnnouncements) return notif;
  }

  try {
    await bot.api.sendMessage(user.telegramId, `*${escapeTelegramMarkdown(params.title)}*\n${escapeTelegramMarkdown(params.body)}`, {
      parse_mode: 'Markdown',
    });
    const [updated] = await db
      .update(notifications)
      .set({ telegramSent: true })
      .where(eq(notifications.id, notif.id))
      .returning();
    return updated;
  } catch (err) {
    console.error('Telegram notification delivery failed:', err);
    return notif;
  }
}

export async function enqueueNotification(params: {
  userId?: number | null;
  chatId?: string | null;
  channel?: 'telegram' | 'telegram_group' | 'in_app';
  category: string;
  title: string;
  body: string;
  payloadJson?: Record<string, unknown>;
  scheduledFor?: Date;
  maxAttempts?: number;
  idempotencyKey?: string;
}) {
  const idemKey = params.idempotencyKey || `nq:${params.category}:${params.userId ?? params.chatId ?? 'global'}:${crypto.randomUUID()}`;
  const payload = {
    ...(params.payloadJson ?? {}),
    channel: params.channel ?? 'telegram',
  };

  const [row] = await db
    .insert(notificationQueue)
    .values({
      userId: params.userId ?? null,
      chatId: params.chatId ?? null,
      category: params.category,
      title: params.title,
      body: params.body,
      payloadJson: payload,
      status: 'pending',
      attempts: 0,
      maxAttempts: params.maxAttempts ?? 3,
      nextRetryAt: params.scheduledFor ?? null,
      idempotencyKey: idemKey,
    })
    .onConflictDoNothing()
    .returning();
  return row;
}

export function formatSignalTelegramMessage(signal: {
  instrument: string;
  direction: string;
  timeframe: string;
  entryRange: string;
  stopLoss: string;
  tp1: string;
  tp2?: string | null;
  tp3?: string | null;
  confluenceScore?: number;
  minMembershipTier?: string;
  analysis?: string;
}): string {
  const tpLine = [signal.tp1, signal.tp2, signal.tp3].filter(Boolean).join(' / ');
  return [
    `*JURAGAN FX ${signal.minMembershipTier ? signal.minMembershipTier.toUpperCase() : 'VIP'} SIGNAL*`,
    `Pair: *${signal.instrument}* (${signal.timeframe}) · *${signal.direction}*`,
    `Entry Zone: \`${signal.entryRange}\``,
    `Stop Loss: \`${signal.stopLoss}\``,
    `Take Profit: \`${tpLine}\``,
    signal.confluenceScore ? `Confluence Score: ${signal.confluenceScore}/100` : null,
    signal.analysis ? `\n${signal.analysis.slice(0, 260)}` : null,
    `\n_Educational trading intelligence only — bukan jaminan profit. Kelola risiko Anda._`,
  ]
    .filter(Boolean)
    .join('\n');
}

export async function processNotificationQueue(limit = 25) {
  const now = new Date();
  const pendingRows = await db
    .select()
    .from(notificationQueue)
    .where(eq(notificationQueue.status, 'pending'))
    .orderBy(notificationQueue.createdAt)
    .limit(limit * 2);

  const pending = pendingRows
    .filter((r) => !r.nextRetryAt || new Date(r.nextRetryAt) <= now)
    .slice(0, limit);

  const bot = getTelegramBot();
  let sent = 0;
  let failed = 0;
  let deferred = 0;

  for (const item of pending) {
    const channel = String((item.payloadJson as Record<string, unknown> | null)?.channel || 'telegram');
    if (channel === 'in_app') {
      await db.insert(notifications).values({
        userId: item.userId ?? null,
        title: item.title,
        body: item.body,
        category: item.category,
        telegramSent: false,
      });
      await db
        .update(notificationQueue)
        .set({ status: 'sent', sentAt: new Date(), attempts: item.attempts + 1 })
        .where(eq(notificationQueue.id, item.id));
      sent += 1;
      continue;
    }

    let targetChatId = item.chatId?.trim() || '';
    if (!targetChatId && item.userId) {
      const [u] = await db.select().from(users).where(eq(users.id, item.userId));
      const [prefs] = await db.select().from(userPreferences).where(eq(userPreferences.userId, item.userId));
      if (prefs) {
        if (item.category === 'signal' && !prefs.notifySignals) {
          await db
            .update(notificationQueue)
            .set({ status: 'skipped', lastError: 'User disabled signal notifications' })
            .where(eq(notificationQueue.id, item.id));
          continue;
        }
        if (item.category === 'economic' && !prefs.notifyEconomic) {
          await db
            .update(notificationQueue)
            .set({ status: 'skipped', lastError: 'User disabled economic notifications' })
            .where(eq(notificationQueue.id, item.id));
          continue;
        }
      }
      targetChatId = u?.telegramId || '';
    }

    if (!bot || !targetChatId) {
      const nextAttempt = item.attempts + 1;
      const exhausted = nextAttempt >= item.maxAttempts;
      await db
        .update(notificationQueue)
        .set({
          attempts: nextAttempt,
          status: exhausted ? 'failed' : 'pending',
          lastError: !bot ? 'TELEGRAM_BOT_TOKEN not configured' : 'Missing target Telegram chat ID',
          nextRetryAt: new Date(Date.now() + Math.pow(2, nextAttempt) * 60_000),
        })
        .where(eq(notificationQueue.id, item.id));
      if (exhausted) failed += 1;
      else deferred += 1;
      continue;
    }

    try {
      await bot.api.sendMessage(targetChatId, `*${escapeTelegramMarkdown(item.title)}*\n${escapeTelegramMarkdown(item.body)}`, {
        parse_mode: 'Markdown',
      });
      await db
        .update(notificationQueue)
        .set({
          status: 'sent',
          sentAt: new Date(),
          attempts: item.attempts + 1,
          lastError: null,
        })
        .where(eq(notificationQueue.id, item.id));
      sent += 1;
      await new Promise((r) => setTimeout(r, 40));
    } catch (err) {
      const nextAttempt = item.attempts + 1;
      const exhausted = nextAttempt >= item.maxAttempts;
      await db
        .update(notificationQueue)
        .set({
          attempts: nextAttempt,
          status: exhausted ? 'failed' : 'pending',
          lastError: err instanceof Error ? err.message : 'Telegram delivery failed',
          nextRetryAt: new Date(Date.now() + Math.pow(2, nextAttempt) * 60_000),
        })
        .where(eq(notificationQueue.id, item.id));
      if (exhausted) failed += 1;
      else deferred += 1;
    }
  }

  return { processed: pending.length, sent, failed, deferred };
}

export async function getUnreadNotificationCount(userId: number): Promise<number> {
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(50);
  return rows.filter((r) => !r.isRead).length;
}

