import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'robot-test-session-secret';
process.env.TELEGRAM_BOT_TOKEN = '123456:robot-test-bot-token';
process.env.ROBOT_UPLOAD_DIR = '/tmp/juragan-robot-test-uploads';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import { memberships, robotBots, robotPositions, users } from '../db/schema.ts';
import {
  evaluateRobotStrategy,
  isWithinActiveHoursWib,
  robotTpSlPrices,
  validateCustomRobotFileName,
  type RobotCandle,
} from '../lib/robotEngine.ts';
import { createExpressApp } from '../server/app.ts';
import { runRobotTradingTick } from '../server/services/robotTrading.ts';

function buildSignedInitData(userObj: Record<string, unknown>, botToken: string) {
  const params = new URLSearchParams();
  params.set('auth_date', String(Math.floor(Date.now() / 1000)));
  params.set('user', JSON.stringify(userObj));
  const pairs: string[] = [];
  params.forEach((v, k) => pairs.push(`${k}=${v}`));
  pairs.sort();
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(pairs.join('\n')).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

// Rabu 23 Des 2026 15:00 UTC = 22:00 WIB, di luar freeze weekend.
const NOW = new Date('2026-12-23T15:00:00Z');

function flatBars(count: number, endTimeSec: number, stepSec: number, range = 1, price = 2600): RobotCandle[] {
  return Array.from({ length: count }, (_, i) => ({
    time: endTimeSec - (count - 1 - i) * stepSec,
    open: price,
    high: price + range / 2,
    low: price - range / 2,
    close: price,
    volume: 100,
    isClosed: true,
  }));
}

function breakoutTrigger(): RobotCandle[] {
  const bars = flatBars(40, Math.floor(NOW.getTime() / 1000) - 300, 300, 1);
  bars[bars.length - 1] = { ...bars[bars.length - 1], open: 2600, high: 2603, low: 2599.9, close: 2602.8 };
  return bars;
}

function volatileContext(): RobotCandle[] {
  // ATR M15 naik di akhir -> di atas median 96 bar (filter breakout terpenuhi).
  const calm = flatBars(100, Math.floor(NOW.getTime() / 1000) - 900 - 20 * 900, 900, 0.4);
  const wild = flatBars(20, Math.floor(NOW.getTime() / 1000) - 900, 900, 5);
  return [...calm, ...wild];
}

function compressedContext(): RobotCandle[] {
  // ATR M15 menyusut di akhir -> kompresi / ranging.
  const wild = flatBars(80, Math.floor(NOW.getTime() / 1000) - 900 - 40 * 900, 900, 6);
  const calm = flatBars(40, Math.floor(NOW.getTime() / 1000) - 900, 900, 0.2);
  return [...wild, ...calm];
}

describe('Robot Trading — logika strategi murni', () => {
  it('breakout momentum BUY saat tembus 6 candle + ATR M15 di atas median', () => {
    const res = evaluateRobotStrategy({
      strategy: 'breakout_momentum',
      triggerBars: breakoutTrigger(),
      contextBars: volatileContext(),
      now: NOW,
    });
    expect(res.decision).toBe('BUY');
  });

  it('breakout NO_TRADE saat harga datar', () => {
    const res = evaluateRobotStrategy({
      strategy: 'breakout_momentum',
      triggerBars: flatBars(40, Math.floor(NOW.getTime() / 1000) - 300, 300, 1),
      contextBars: volatileContext(),
      now: NOW,
    });
    expect(res.decision).toBe('NO_TRADE');
  });

  it('ekspansi volatilitas BUY saat kompresi M15 + breakout', () => {
    const res = evaluateRobotStrategy({
      strategy: 'ekspansi_volatilitas',
      triggerBars: breakoutTrigger(),
      contextBars: compressedContext(),
      now: NOW,
    });
    expect(res.decision).toBe('BUY');
  });

  it('reversal range sesi BUY saat deviasi VWAP + rejection saat ranging', () => {
    const bars = flatBars(40, Math.floor(NOW.getTime() / 1000) - 300, 300, 0.6);
    bars[bars.length - 1] = { ...bars[bars.length - 1], open: 2595.9, high: 2596.3, low: 2594.5, close: 2596.1 };
    const res = evaluateRobotStrategy({
      strategy: 'reversal_range_sesi',
      triggerBars: bars,
      contextBars: compressedContext(),
      now: NOW,
    });
    expect(res.decision).toBe('BUY');
  });

  it('robot kustom tidak pernah dievaluasi untuk entry', () => {
    const res = evaluateRobotStrategy({
      strategy: 'custom_premium',
      triggerBars: breakoutTrigger(),
      contextBars: volatileContext(),
      now: NOW,
    });
    expect(res.decision).toBe('NO_TRADE');
  });

  it('jam aktif WIB termasuk lewat tengah malam dan 24 jam', () => {
    // NOW = 22:00 WIB
    expect(isWithinActiveHoursWib(NOW, '14:00', '23:00')).toBe(true);
    expect(isWithinActiveHoursWib(NOW, '23:00', '02:00')).toBe(false);
    expect(isWithinActiveHoursWib(new Date('2026-12-23T17:30:00Z'), '23:00', '02:00')).toBe(true); // 00:30 WIB
    expect(isWithinActiveHoursWib(NOW, '00:00', '00:00')).toBe(true);
    expect(isWithinActiveHoursWib(NOW, 'pagi', '23:00')).toBe(false);
  });

  it('TP/SL pips XAU: 10 pips = $1', () => {
    expect(robotTpSlPrices('BUY', 2600, 150, 100)).toEqual({ takeProfit: 2615, stopLoss: 2590 });
    expect(robotTpSlPrices('SELL', 2600, 150, 100)).toEqual({ takeProfit: 2585, stopLoss: 2610 });
  });

  it('validasi nama file kustom hanya .mq5/.mq4', () => {
    expect(validateCustomRobotFileName('ea-ku.mq5').ok).toBe(true);
    expect(validateCustomRobotFileName('ea-ku.MQ4').ok).toBe(true);
    expect(validateCustomRobotFileName('ea-ku.ex5').ok).toBe(false);
    expect(validateCustomRobotFileName('../ea.mq5').ok).toBe(false);
    expect(validateCustomRobotFileName('ea.mq5.exe').ok).toBe(false);
  });
});

describe('Robot Trading — gate VIP Gold + CRUD + engine paper', () => {
  beforeAll(async () => {
    await bootstrapDatabase();
  });
  afterAll(async () => {
    await closeDatabase();
  });

  it('tanpa login 401, non-VIP 403, Gold bisa CRUD + upload + engine buka/tutup paper', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const unauth = await fetch(`${baseUrl}/api/member/robots`);
      expect(unauth.status).toBe(401);

      const auth = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 777001, first_name: 'RobotGate', username: 'robot_gate' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);
      const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };

      const nonVip = await fetch(`${baseUrl}/api/member/robots`, { headers });
      expect(nonVip.status).toBe(403);
      const nonVipCreate = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Bot Nekat', strategy: 'breakout_momentum' }),
      });
      expect(nonVipCreate.status).toBe(403);

      // Naikkan ke Gold (override manual) -> gate terbuka.
      const [gold] = await db.select().from(memberships).where(eq(memberships.tier, 'gold'));
      expect(gold).toBeTruthy();
      const [user] = await db.select().from(users).where(eq(users.telegramId, '777001'));
      await db
        .update(users)
        .set({ membershipId: gold.id, vipOverrideManual: true, membershipExpiresAt: null })
        .where(eq(users.id, user.id));

      const empty = await fetch(`${baseUrl}/api/member/robots`, { headers }).then((r) => r.json());
      expect(empty.bots).toEqual([]);
      expect(empty.metaApiConfigured).toBe(false);

      const created = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Breakout Uji',
          strategy: 'breakout_momentum',
          timeframe: 'M5',
          lotSize: 0.01,
          riskPct: 1,
          tpPips: 100,
          slPips: 100,
          activeStartWib: '00:00',
          activeEndWib: '00:00',
          isActive: true,
        }),
      });
      expect(created.status).toBe(201);
      const { bot } = await created.json();
      expect(bot.status).toBe('jalan');

      // Engine: sinyal breakout segar -> posisi paper BUY terbuka di harga injeksi.
      const tick1 = await runRobotTradingTick({
        now: NOW,
        m5Bars: breakoutTrigger(),
        m15Bars: volatileContext(),
        price: 2602.8,
      });
      expect(tick1.opened).toBe(1);
      const [openPos] = await db.select().from(robotPositions).where(eq(robotPositions.botId, bot.id));
      expect(openPos.status).toBe('open');
      expect(openPos.side).toBe('BUY');
      expect(Number(openPos.takeProfitPrice)).toBeCloseTo(2612.8, 4);

      // Tick ulang sinyal yang sama tidak membuka posisi kedua.
      const tickDup = await runRobotTradingTick({
        now: new Date(NOW.getTime() + 60_000),
        m5Bars: breakoutTrigger(),
        m15Bars: volatileContext(),
        price: 2605,
      });
      expect(tickDup.opened).toBe(0);

      // Harga menyentuh TP -> tutup +100 pips.
      const tick2 = await runRobotTradingTick({
        now: new Date(NOW.getTime() + 10 * 60_000),
        m5Bars: breakoutTrigger(),
        m15Bars: volatileContext(),
        price: 2613,
      });
      expect(tick2.closed).toBe(1);
      const [closedPos] = await db.select().from(robotPositions).where(eq(robotPositions.botId, bot.id));
      expect(closedPos.status).toBe('closed');
      expect(closedPos.closeReason).toBe('take_profit');
      expect(Number(closedPos.resultPips)).toBe(100);

      const stats = await fetch(`${baseUrl}/api/member/robots/stats`, { headers }).then((r) => r.json());
      expect(stats.overall.totalTrades).toBe(1);
      expect(stats.overall.totalPips).toBe(100);

      // Toggle berhenti lalu jalan lagi.
      const stopped = await fetch(`${baseUrl}/api/member/robots/${bot.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ isActive: false }),
      }).then((r) => r.json());
      expect(stopped.bot.status).toBe('berhenti');

      // Upload kustom: ekstensi salah ditolak, .mq5 diterima menunggu konversi.
      const badUpload = await fetch(`${baseUrl}/api/member/robots/custom-upload`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'EA Jahat',
          fileName: 'ea.ex5',
          contentBase64: Buffer.from('void OnTick(){}').toString('base64'),
        }),
      });
      expect(badUpload.status).toBe(400);

      const goodUpload = await fetch(`${baseUrl}/api/member/robots/custom-upload`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'EA Saya',
          fileName: 'ea-saya.mq5',
          contentBase64: Buffer.from('// EA contoh\nvoid OnTick(){}').toString('base64'),
        }),
      });
      expect(goodUpload.status).toBe(201);
      const { bot: customBot } = await goodUpload.json();
      expect(customBot.status).toBe('menunggu_konversi');
      expect(customBot.isActive).toBe(false);

      // Engine tidak pernah membuka posisi untuk robot kustom.
      const tickCustom = await runRobotTradingTick({
        now: NOW,
        m5Bars: breakoutTrigger(),
        m15Bars: volatileContext(),
        price: 2602.8,
      });
      expect(tickCustom.opened).toBe(0);
      const customPositions = await db
        .select()
        .from(robotPositions)
        .where(eq(robotPositions.botId, customBot.id));
      expect(customPositions).toEqual([]);

      const del = await fetch(`${baseUrl}/api/member/robots/${customBot.id}`, { method: 'DELETE', headers });
      expect(del.status).toBe(200);
      const remaining = await db.select().from(robotBots).where(eq(robotBots.userId, user.id));
      expect(remaining.map((b) => b.id)).toEqual([bot.id]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
