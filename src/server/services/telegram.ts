import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Bot, InlineKeyboard, InputFile, webhookCallback } from 'grammy';
import { and, asc, desc, eq, lte } from 'drizzle-orm';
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
  bot.catch((err) => {
    console.error('[telegram] bot handler error (ignored):', err instanceof Error ? err.message : err);
  });
  const appUrl = process.env.APP_URL?.trim() || '';

  const botUsername = () =>
    (process.env.TELEGRAM_BOT_USERNAME?.trim() || 'juraganfxvip_bot').replace(/^@+/, '');
  const shortName = () => process.env.TELEGRAM_MINI_APP_SHORT_NAME?.trim() || 'app';
  const channelUsername = () =>
    (process.env.TELEGRAM_CHANNEL_USERNAME?.trim() || 'Juragan_EA').replace(/^@+/, '');

  /** Deep link Mini App ke halaman terkait via startapp. */
  const deepLink = (startapp: string) =>
    `https://t.me/${botUsername()}/${shortName()}?startapp=${encodeURIComponent(startapp)}`;

  const openButton = (kb: InlineKeyboard, label: string, startapp: string) => {
    if (startapp === 'home' && appUrl && appUrl.startsWith('https://')) {
      kb.webApp(label, `${appUrl}/app`);
    } else {
      kb.url(label, deepLink(startapp));
    }
    return kb;
  };

  /** Grid tombol utama bot: semua tombol berfungsi (deep link/callback/url). */
  const mainMenuKeyboard = (startPayload?: string) => {
    const kb = new InlineKeyboard();
    if (startPayload && /^ref_[A-Za-z0-9_-]+$/.test(startPayload)) {
      kb.url('🚀 Buka Juragan FX', deepLink(startPayload)).row();
    } else {
      openButton(kb, '🚀 Buka Juragan FX', 'home').row();
    }
    kb.url('🤖 Robot Trading', deepLink('robot'))
      .url('🔌 Hubungkan MT5', deepLink('hubungkan_mt5'))
      .row()
      .url('🔄 Ganti IB', deepLink('ganti_ib'))
      .url('📈 Signal XAU', deepLink('sinyal'))
      .row()
      .url('💰 Cashback', deepLink('cashback'))
      .text('🔔 Signal Alert', 'menu:signal_alert')
      .row()
      .text('👥 Referral', 'menu:referral')
      .url('🛟 Support', deepLink('support'))
      .row()
      .url('📣 Channel Juragan EA', `https://t.me/${channelUsername()}`);
    return kb;
  };

  const WELCOME_CAPTION =
    `👑 *Selamat datang di Juragan FX Official*\n` +
    `_Forex IB Partner — fokus Exness + XAU/USD_\n\n` +
    `💰 Cashback rebate IB 20–50% sesuai level\n` +
    `📈 Signal XAU M5/M15 khusus VIP Gold ke atas (ensemble >10/hari, hasil apa adanya)\n` +
    `🤖 Robot Trading demo/live akun MT5 Exness\n` +
    `🔄 Ganti IB: tutorial minta ganti partner sendiri ke Exness + verifikasi otomatis\n` +
    `🏦 Penarikan cashback transparan\n\n` +
    `_Catatan: Juragan FX adalah platform IB, bukan broker dan tidak menerima deposit. Deposit tetap di akun Exness kamu sendiri._`;

  const MENU_CAPTION =
    `🧭 *Menu Juragan FX*\nPilih menu di bawah — semuanya membuka halaman terkait di Mini App.\n\n` +
    `🤖 Robot Trading & Hubungkan MT5 khusus VIP Gold+\n` +
    `🔄 Ganti IB terbuka untuk semua member\n` +
    `Ketik /menu kapan saja untuk menampilkan menu ini lagi.`;

  const sendBanner = async (
    ctx: { replyWithPhoto: Function; reply: Function },
    caption: string,
    kb: InlineKeyboard
  ) => {
    const bannerPath = path.join(process.cwd(), 'public', 'assets', 'banner-bot-juraganfx.jpg');
    try {
      if (fs.existsSync(bannerPath)) {
        await ctx.replyWithPhoto(new InputFile(bannerPath), {
          caption,
          parse_mode: 'Markdown',
          reply_markup: kb,
        });
        return;
      }
      throw new Error('banner file missing');
    } catch {
      // Fallback teks bila foto gagal terkirim.
      await ctx.reply(caption, { parse_mode: 'Markdown', reply_markup: kb });
    }
  };

  const pageReply = async (
    ctx: { reply: Function },
    text: string,
    label: string,
    startapp: string
  ) => {
    const kb = new InlineKeyboard();
    kb.url(label, deepLink(startapp)).row().text('🧭 Menu Utama', 'menu:main');
    await ctx.reply(text, { parse_mode: 'Markdown', reply_markup: kb });
  };

  bot.command('start', async (ctx) => {
    const payload = typeof ctx.match === 'string' ? ctx.match.trim() : '';
    await sendBanner(ctx, WELCOME_CAPTION, mainMenuKeyboard(payload));
  });

  bot.command('menu', async (ctx) => {
    await sendBanner(ctx, MENU_CAPTION, mainMenuKeyboard());
  });

  bot.command('app', async (ctx) => {
    await sendBanner(ctx, MENU_CAPTION, mainMenuKeyboard());
  });

  bot.command('robot', async (ctx) => {
    await pageReply(
      ctx,
      '🤖 *Robot Trading XAU*\nBot strategi Juragan FX mode Paper, Demo, dan Live di akun MT5 Exness kamu. Khusus VIP Gold+.',
      '🤖 Buka Robot Trading',
      'robot'
    );
  });

  bot.command('hubungkan_mt5', async (ctx) => {
    await pageReply(
      ctx,
      '🔌 *Hubungkan Akun MT5 Exness*\nLogin akun demo/live MT5 untuk Robot Trading. Isi password trading langsung di form Mini App — jangan pernah kirim password lewat chat.',
      '🔌 Hubungkan MT5',
      'hubungkan_mt5'
    );
  });

  bot.command('ganti_ib', async (ctx) => {
    await pageReply(
      ctx,
      '🔄 *Ganti IB ke Juragan FX*\nKamu sendiri yang minta ganti partner ke Exness lewat live chat di Personal Area (tutorial + template pesan siap salin di Mini App). Setelah disetujui Exness dan membuka akun MT5 baru, daftarkan akun barumu di Mini App — verifikasi berjalan otomatis via API Exness.',
      '🔄 Tutorial Ganti IB',
      'ganti_ib'
    );
  });

  bot.command('sinyal', async (ctx) => {
    await pageReply(
      ctx,
      '📈 *Signal XAU M5/M15 — khusus VIP Gold ke atas*\nLogic adaptif per sesi 24 jam, TP bertingkat 1,0R/1,6R/2,0R, SL x1,5 minimum 40 cap 60 pips (backtest seminggu terakhir PF 1,645 +1.336 pips, 15,8/hari, TP1 HIT 61%, BE 15%). Hasil ditampilkan apa adanya di Mini App.',
      '📈 Lihat Signal XAU',
      'sinyal'
    );
  });

  const setSignalAlert = async (ctx: { chat?: { type?: string }; from?: { id: number }; reply: Function }, on: boolean | null) => {
    if (ctx.chat?.type !== 'private') {
      await ctx.reply('Alert Signal hanya bisa diatur lewat chat pribadi dengan bot.');
      return;
    }
    const tgId = ctx.from ? String(ctx.from.id) : '';
    const [u] = tgId ? await db.select().from(users).where(eq(users.telegramId, tgId)) : [];
    if (!u) {
      await ctx.reply('Akun Anda belum terdaftar di Juragan FX. Buka Mini App terlebih dahulu melalui /start.');
      return;
    }
    const [prefs] = await db.select().from(userPreferences).where(eq(userPreferences.userId, u.id));
    if (on === null) {
      await ctx.reply(
        `🔔 Alert Signal XAU: ${prefs?.signalAlertOptIn ? 'AKTIF' : 'NONAKTIF'}\nKhusus VIP Gold ke atas. Ketik /sinyal_alert on untuk mengaktifkan, /sinyal_alert off untuk mematikan.`
      );
      return;
    }
    if (on) {
      const { hasActiveVipSignalAccess } = await import('./gamification.ts');
      if (!(await hasActiveVipSignalAccess(db, u.id))) {
        const kb = new InlineKeyboard().url('👑 Jadi VIP via IB', deepLink('aktivasi_ib'));
        await ctx.reply('🔒 Alert Signal khusus VIP Gold ke atas. Naikkan level VIP kamu lewat IB untuk mengaktifkan.', { reply_markup: kb });
        return;
      }
    }
    await db.insert(userPreferences)
      .values({ userId: u.id, signalAlertOptIn: on })
      .onConflictDoUpdate({ target: userPreferences.userId, set: { signalAlertOptIn: on, updatedAt: new Date() } });
    await ctx.reply(on
      ? '🔔 Alert Signal AKTIF. Signal XAU baru dan update TP/SL akan dikirim ke chat ini. Matikan kapan saja dengan /sinyal_alert off.'
      : '🔕 Alert Signal dimatikan. Aktifkan lagi dengan /sinyal_alert on.');
  };

  bot.command('sinyal_alert', async (ctx) => {
    const arg = typeof ctx.match === 'string' ? ctx.match.trim().toLowerCase() : '';
    await setSignalAlert(ctx, arg === 'on' ? true : arg === 'off' ? false : null);
  });

  bot.callbackQuery('signal_alert:off', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Alert Signal dimatikan' });
    await setSignalAlert(ctx, false);
  });

  bot.callbackQuery('menu:signal_alert', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (ctx.chat?.type !== 'private') {
      await ctx.reply('Alert Signal hanya bisa diatur lewat chat pribadi dengan bot.');
      return;
    }
    const tgId = ctx.from ? String(ctx.from.id) : '';
    const [u] = tgId ? await db.select().from(users).where(eq(users.telegramId, tgId)) : [];
    if (!u) {
      await ctx.reply('Akun Anda belum terdaftar di Juragan FX. Buka Mini App terlebih dahulu melalui /start.');
      return;
    }
    const [prefs] = await db.select().from(userPreferences).where(eq(userPreferences.userId, u.id));
    await setSignalAlert(ctx, !(prefs?.signalAlertOptIn));
  });

  bot.command('cashback', async (ctx) => {
    await pageReply(
      ctx,
      '💰 *Pusat Cashback*\nCashback rebate 20–50% dari komisi partner terkonfirmasi, sesuai level IB kamu.',
      '💰 Buka Pusat Cashback',
      'cashback'
    );
  });

  bot.command('kalkulator', async (ctx) => {
    await pageReply(
      ctx,
      '🧮 *Kalkulator Lot & Risiko XAU*\nHitung lot, margin, dan risiko sebelum entry.',
      '🧮 Buka Kalkulator',
      'kalkulator'
    );
  });

  bot.command('channel', async (ctx) => {
    const kb = new InlineKeyboard()
      .url('📣 Buka Channel Juragan EA', `https://t.me/${channelUsername()}`)
      .row()
      .text('🧭 Menu Utama', 'menu:main');
    await ctx.reply('📣 *Channel Juragan EA*\nEdukasi dan update komunitas Juragan FX.', {
      parse_mode: 'Markdown',
      reply_markup: kb,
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
    await pageReply(
      ctx,
      '💰 Rebate dihitung otomatis dari komisi IB terkonfirmasi pada akun trading Exness yang terverifikasi di jaringan partner Juragan FX.',
      '💰 Cek Cashback',
      'cashback'
    );
  });

  bot.command('brokers', async (ctx) => {
    const list = (await db.select().from(brokers).where(eq(brokers.isActive, true))).filter(
      (b) => b.code.toLowerCase() !== 'hfm'
    );
    const lines = list
      .map((b) => `• *${b.name}*: ${b.ibLink || b.officialUrl}`)
      .join('\n');
    await ctx.reply(`*Broker Partner Aktif (fokus Exness):*\n${lines || 'Belum ada broker aktif.'}`, {
      parse_mode: 'Markdown',
    });
  });

  const sendReferral = async (ctx: { chat?: { type?: string }; from?: { id: number }; reply: Function }) => {
    if (ctx.chat?.type !== 'private') {
      await ctx.reply('Demi keamanan, tautan referral hanya lewat chat pribadi dengan bot.');
      return;
    }
    const tgId = ctx.from ? String(ctx.from.id) : '';
    const [u] = tgId ? await db.select().from(users).where(eq(users.telegramId, tgId)) : [];
    if (!u) {
      await ctx.reply('Buka Juragan FX melalui /start untuk mendapatkan tautan referral unik Anda.');
      return;
    }
    const link = deepLink(`ref_${u.referralCode}`);
    const kb = new InlineKeyboard()
      .url('👥 Buka Menu Referral', deepLink('referral'))
      .row()
      .text('🧭 Menu Utama', 'menu:main');
    await ctx.reply(`👥 *Tautan Referral Anda:*\n${link}\n\nKode: \`${u.referralCode}\``, {
      parse_mode: 'Markdown',
      reply_markup: kb,
    });
  };

  bot.command('referral', sendReferral);

  bot.command('support', async (ctx) => {
    await pageReply(
      ctx,
      '🛟 *Support Juragan FX*\nBuat tiket bantuan resmi di Mini App untuk verifikasi akun, ganti IB, atau penarikan.',
      '🛟 Buka Support',
      'support'
    );
  });

  bot.command('help', async (ctx) => {
    await sendBanner(ctx, MENU_CAPTION, mainMenuKeyboard());
  });

  bot.callbackQuery('menu:main', async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendBanner(ctx, MENU_CAPTION, mainMenuKeyboard());
  });

  bot.callbackQuery('menu:referral', async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendReferral(ctx);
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

export const BOT_COMMANDS = [
  { command: 'start', description: 'Mulai & sambutan Juragan FX' },
  { command: 'menu', description: 'Menu utama Juragan FX' },
  { command: 'robot', description: 'Robot Trading XAU demo/live' },
  { command: 'sinyal', description: 'Signal XAU M5/M15' },
  { command: 'sinyal_alert', description: 'Alert Signal XAU ke bot (on/off, khusus Gold+)' },
  { command: 'cashback', description: 'Pusat Cashback rebate IB' },
  { command: 'ganti_ib', description: 'Ganti IB / pindah IB ke Juragan FX' },
  { command: 'hubungkan_mt5', description: 'Hubungkan akun MT5 Exness' },
  { command: 'kalkulator', description: 'Kalkulator lot & risiko XAU' },
  { command: 'referral', description: 'Tautan referral Anda' },
  { command: 'support', description: 'Bantuan & tiket support' },
  { command: 'channel', description: 'Channel Juragan EA' },
];

/**
 * Pasang daftar perintah + deskripsi bot (mengganti teks lama
 * "multi-broker Exness & HFM" di profil bot). Dipanggil saat server start;
 * kegagalan tidak boleh menjatuhkan server.
 */
export async function setupTelegramBotProfile(): Promise<boolean> {
  const bot = getTelegramBot();
  if (!bot) return false;
  try {
    await bot.api.setMyCommands(BOT_COMMANDS);
    await bot.api.setMyDescription(
      'Juragan FX Official — Forex IB Partner fokus Exness + XAU/USD. Cashback rebate IB 20–50%, Signal XAU M5/M15 khusus Gold+, Robot Trading demo/live, Ganti IB, dan penarikan transparan. Platform IB, bukan broker; deposit tetap di akun Exness kamu.'
    );
    await bot.api.setMyShortDescription(
      'IB Partner Exness + XAU: cashback 20–50%, signal XAU khusus Gold+, robot trading demo/live.'
    );
    return true;
  } catch (err) {
    console.error('setupTelegramBotProfile failed:', err instanceof Error ? err.message : err);
    return false;
  }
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
  const tpLine = [
    signal.tp1 ? `TP1 ${signal.tp1} (50%, SL ke entry)` : null,
    signal.tp2 ? `TP2 ${signal.tp2} (30%, SL ke TP1)` : null,
    signal.tp3 ? `TP3 ${signal.tp3} (20%)` : null,
  ].filter(Boolean).join(' / ');
  return [
    `*JURAGAN FX ${signal.minMembershipTier ? signal.minMembershipTier.toUpperCase() : 'VIP'} SIGNAL*`,
    `Pair: *${signal.instrument}* (${signal.timeframe}) · *${signal.direction}*`,
    `Entry Zone: \`${signal.entryRange}\``,
    `Stop Loss: \`${signal.stopLoss}\``,
    `Take Profit: \`${tpLine}\``,
    signal.confluenceScore ? `Confluence Score: ${signal.confluenceScore}/100` : null,
    signal.analysis ? `\n${signal.analysis.slice(0, 260)}` : null,
    `\n_Kelola risiko Anda._`,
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
    // Kronologis; id sebagai penentu bila createdAt sama (TP1 sebelum BE).
    .orderBy(asc(notificationQueue.createdAt), asc(notificationQueue.id))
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
    const payload = (item.payloadJson as Record<string, unknown> | null) || {};
    const isSignalAlert = payload.signalAlert === true;
    const signalPayloadId = payload.signalId;
    if (signalPayloadId && item.userId) {
      const { hasActiveVipSignalAccess } = await import('./gamification.ts');
      const [recipientPrefs] = await db.select().from(userPreferences).where(eq(userPreferences.userId, item.userId));
      const optInOk = !isSignalAlert || recipientPrefs?.signalAlertOptIn === true;
      if (!optInOk || !(await hasActiveVipSignalAccess(db, item.userId))) {
        await db
          .update(notificationQueue)
          .set({ status: 'skipped', lastError: !optInOk ? 'Alert Signal tidak diaktifkan user' : 'Signal XAU khusus VIP Gold ke atas' })
          .where(eq(notificationQueue.id, item.id));
        continue;
      }
    }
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
      if (isSignalAlert) {
        const direction = String(payload.direction || 'BUY').toLowerCase() === 'sell' ? 'sell' : 'buy';
        const botUsername = (process.env.TELEGRAM_BOT_USERNAME?.trim() || 'juraganfxvip_bot').replace(/^@+/, '');
        const shortName = process.env.TELEGRAM_MINI_APP_SHORT_NAME?.trim() || 'app';
        const kb = new InlineKeyboard()
          .url('🚀 Buka Juragan FX', `https://t.me/${botUsername}/${shortName}?startapp=sinyal`);
        // Postingan channel test public: tanpa tombol Matikan Alert.
        if (payload.channelPost !== true) kb.text('🔕 Matikan Alert', 'signal_alert:off');
        const caption = String(payload.caption || item.body);
        // Alert terminal glass premium2 + chart analisa per signal; fallback banner statis bila render gagal.
        let imagePath: string | null = null;
        if (payload.entry && payload.tp1 && payload.sl) {
          const { renderSignalChartPng } = await import('./signalChartImage.ts');
          imagePath = await renderSignalChartPng({
            signalId: Number(payload.signalId || item.id),
            stage: String(payload.stage || 'NEW'),
            direction: String(payload.direction || 'BUY'),
            timeframe: String(payload.timeframe || 'M5'),
            entry: Number(payload.entry),
            tp1: Number(payload.tp1),
            tp2: payload.tp2 ? Number(payload.tp2) : null,
            tp3: payload.tp3 ? Number(payload.tp3) : null,
            sl: Number(payload.sl),
            totalPips: payload.totalPips !== null && payload.totalPips !== undefined ? Number(payload.totalPips) : null,
            publishedAt: payload.publishedAt ? String(payload.publishedAt) : null,
          });
        }
        if (!imagePath) {
          const bannerPath = path.join(process.cwd(), 'public', 'assets', `signal-banner-${direction}.png`);
          imagePath = fs.existsSync(bannerPath) ? bannerPath : null;
        }
        if (imagePath) {
          await bot.api.sendPhoto(targetChatId, new InputFile(imagePath), {
            caption, parse_mode: 'Markdown', reply_markup: kb,
          });
        } else {
          await bot.api.sendMessage(targetChatId, caption, { parse_mode: 'Markdown', reply_markup: kb });
        }
      } else {
        await bot.api.sendMessage(targetChatId, `*${escapeTelegramMarkdown(item.title)}*\n${escapeTelegramMarkdown(item.body)}`, {
          parse_mode: 'Markdown',
        });
      }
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

