import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test-session-secret-metaapi';
process.env.TELEGRAM_BOT_TOKEN = '123456:test-bot-token';
process.env.MT5_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
delete process.env.METAAPI_TOKEN;
process.env.IB_CHANGE_UPLOAD_DIR = '/tmp/juragan-ib-change-test';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import { ibChangeRequests, memberships, mt5Accounts, robotPositions, users } from '../db/schema.ts';
import { createExpressApp } from '../server/app.ts';
import { pickXauSymbol, setMetaApiFetchForTest } from '../server/services/metaApi.ts';
import { decryptMt5Password, encryptMt5Password, maskMt5Login } from '../server/services/mt5Crypto.ts';
import { runRobotTradingTick } from '../server/services/robotTrading.ts';
import { BOT_COMMANDS } from '../server/services/telegram.ts';
import type { RobotCandle } from '../lib/robotEngine.ts';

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

const NOW = new Date('2026-12-23T15:00:00Z'); // 22:00 WIB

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
  const calm = flatBars(100, Math.floor(NOW.getTime() / 1000) - 900 - 20 * 900, 900, 0.4);
  const wild = flatBars(20, Math.floor(NOW.getTime() / 1000) - 900, 900, 5);
  return [...calm, ...wild];
}

describe('MT5 crypto + simbol XAU + perintah bot', () => {
  it('enkripsi AES-256-GCM roundtrip dan tidak menyimpan plaintext', () => {
    const stored = encryptMt5Password('RahasiaMT5!123');
    expect(stored).not.toContain('RahasiaMT5');
    expect(decryptMt5Password(stored)).toBe('RahasiaMT5!123');
    expect(maskMt5Login('123456789')).toBe('12•••789');
  });

  it('pickXauSymbol memilih simbol XAU Exness dari daftar akun', () => {
    expect(pickXauSymbol(['EURUSDm', 'XAUUSDm', 'BTCUSDm'])).toBe('XAUUSDm');
    expect(pickXauSymbol(['XAUUSDc', 'XAUUSD'])).toBe('XAUUSD');
    expect(pickXauSymbol(['EURUSD'])).toBeNull();
  });

  it('daftar perintah bot lengkap termasuk ganti_ib dan hubungkan_mt5', () => {
    const commands = BOT_COMMANDS.map((c) => c.command);
    expect(commands).toEqual([
      'start', 'menu', 'robot', 'sinyal', 'cashback', 'ganti_ib',
      'hubungkan_mt5', 'kalkulator', 'referral', 'support', 'channel',
    ]);
  });
});

describe('Akun MT5 + MetaApi mock + Ganti IB', () => {
  beforeAll(async () => {
    await bootstrapDatabase();
  });
  afterAll(async () => {
    setMetaApiFetchForTest(null);
    delete process.env.METAAPI_TOKEN;
    await closeDatabase();
  });

  it('form MT5 jujur tanpa token, terhubung dengan mock, order demo, gate live, ganti IB', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // Tanpa login 401 untuk akun MT5 dan ganti IB.
      expect((await fetch(`${baseUrl}/api/member/mt5-accounts`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/member/ib-change`)).status).toBe(401);

      const auth = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 777002, first_name: 'MetaGate', username: 'meta_gate' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);
      const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };

      // Non-VIP: MT5 terkunci 403, tapi Ganti IB terbuka.
      expect((await fetch(`${baseUrl}/api/member/mt5-accounts`, { headers })).status).toBe(403);
      const ibCreate = await fetch(`${baseUrl}/api/member/ib-change`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          exnessAccountNumber: '987654321',
          fullName: 'Meta Gate',
          email: 'meta@example.com',
          note: 'IB lama tidak aktif',
          proofFileName: 'bukti.png',
          proofContentBase64: Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            Buffer.from('fake-png-body'),
          ]).toString('base64'),
        }),
      });
      expect(ibCreate.status).toBe(201);
      const { request: ibReq } = await ibCreate.json();
      expect(ibReq.status).toBe('menunggu');

      // Bukti bukan gambar ditolak; pengajuan ganda aktif ditolak.
      const ibBadProof = await fetch(`${baseUrl}/api/member/ib-change`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          exnessAccountNumber: '111222333',
          fullName: 'Meta Gate',
          proofFileName: 'jahat.exe',
          proofContentBase64: Buffer.from('MZ executable').toString('base64'),
        }),
      });
      expect(ibBadProof.status).toBe(400);
      const ibDup = await fetch(`${baseUrl}/api/member/ib-change`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ exnessAccountNumber: '987654321', fullName: 'Meta Gate' }),
      });
      expect(ibDup.status).toBe(409);

      // Naikkan Gold.
      const [gold] = await db.select().from(memberships).where(eq(memberships.tier, 'gold'));
      const [user] = await db.select().from(users).where(eq(users.telegramId, '777002'));
      await db
        .update(users)
        .set({ membershipId: gold.id, vipOverrideManual: true, membershipExpiresAt: null })
        .where(eq(users.id, user.id));

      // Simpan akun demo tanpa token MetaApi: jujur menunggu, password tidak bocor.
      const created = await fetch(`${baseUrl}/api/member/mt5-accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: 'demo',
          server: 'Exness-MT5Trial9',
          login: '123456789',
          password: 'RahasiaMT5!123',
          riskAgreed: true,
        }),
      });
      expect(created.status).toBe(201);
      const createdBody = await created.json();
      expect(JSON.stringify(createdBody)).not.toContain('RahasiaMT5');
      expect(createdBody.account.status).toBe('menunggu_metaapi');
      expect(createdBody.account.loginMasked).toBe('12•••789');
      const accountId = createdBody.account.id as number;

      const [storedRow] = await db.select().from(mt5Accounts).where(eq(mt5Accounts.id, accountId));
      expect(storedRow.passwordEncrypted).not.toContain('RahasiaMT5');
      expect(decryptMt5Password(storedRow.passwordEncrypted)).toBe('RahasiaMT5!123');

      const testNoToken = await fetch(`${baseUrl}/api/member/mt5-accounts/${accountId}/test`, {
        method: 'POST',
        headers,
      }).then((r) => r.json());
      expect(testNoToken.connected).toBe(false);
      expect(testNoToken.account.status).toBe('menunggu_metaapi');

      // Bot demo tanpa koneksi tidak bisa ON.
      const botNoConn = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Demo Nekat',
          strategy: 'breakout_momentum',
          executionMode: 'demo',
          mt5AccountId: accountId,
          isActive: true,
        }),
      });
      expect(botNoConn.status).toBe(503); // MetaApi belum aktif

      // Pasang token + mock MetaApi: provisioning/deploy/status/info/symbols/trade.
      process.env.METAAPI_TOKEN = 'test-metaapi-token';
      const tradeBodies: Array<Record<string, unknown>> = [];
      let brokerPositions: Array<Record<string, unknown>> = [];
      setMetaApiFetchForTest(async (url, init) => {
        const method = init?.method || 'GET';
        const json = (data: unknown, status = 200) =>
          new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
        if (url.includes('mt-provisioning') && method === 'POST' && url.endsWith('/users/current/accounts')) {
          const body = JSON.parse(String(init?.body));
          expect(body.platform).toBe('mt5');
          expect(body.server).toBe('Exness-MT5Trial9');
          return json({ id: 'meta-acc-1', state: 'DEPLOYED' }, 201);
        }
        if (url.endsWith('/deploy')) return new Response(null, { status: 204 });
        if (url.includes('mt-provisioning') && method === 'GET') {
          return json({ id: 'meta-acc-1', state: 'DEPLOYED', connectionStatus: 'CONNECTED', region: 'london' });
        }
        if (url.endsWith('/account-information')) {
          return json({ balance: 10000, equity: 10050, currency: 'USD', tradeAllowed: true, investorMode: false });
        }
        if (url.endsWith('/symbols')) return json(['EURUSDm', 'XAUUSDm']);
        if (url.endsWith('/positions')) return json(brokerPositions);
        if (url.endsWith('/trade')) {
          const body = JSON.parse(String(init?.body));
          tradeBodies.push(body);
          if (body.actionType === 'POSITION_CLOSE_ID') {
            brokerPositions = [];
            return json({ numericCode: 10009, stringCode: 'TRADE_RETCODE_DONE' });
          }
          brokerPositions = [{
            id: '555001', symbol: body.symbol, type: 'POSITION_TYPE_BUY',
            volume: body.volume, openPrice: 2602.8, currentPrice: 2602.8, profit: 0,
          }];
          return json({ numericCode: 10009, stringCode: 'TRADE_RETCODE_DONE', orderId: '444001', positionId: '555001' });
        }
        return json({ message: `mock tidak kenal ${method} ${url}` }, 404);
      });

      const testOk = await fetch(`${baseUrl}/api/member/mt5-accounts/${accountId}/test`, {
        method: 'POST',
        headers,
      }).then((r) => r.json());
      expect(testOk.connected).toBe(true);
      expect(testOk.account.status).toBe('terhubung');
      expect(testOk.account.xauSymbol).toBe('XAUUSDm');
      expect(testOk.account.balance).toBe(10000);
      expect(JSON.stringify(testOk)).not.toContain('RahasiaMT5');

      // Bot live dengan akun demo ditolak; bot demo terhubung bisa ON.
      const botLiveMismatch = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Live Salah Akun',
          strategy: 'breakout_momentum',
          executionMode: 'live',
          mt5AccountId: accountId,
          liveRiskConfirmed: true,
          isActive: true,
        }),
      });
      expect(botLiveMismatch.status).toBe(400);

      const botDemo = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Demo Breakout',
          strategy: 'breakout_momentum',
          timeframe: 'M5',
          lotSize: 0.01,
          tpPips: 100,
          slPips: 100,
          activeStartWib: '00:00',
          activeEndWib: '00:00',
          executionMode: 'demo',
          mt5AccountId: accountId,
          maxDailyLossUsd: 50,
          isActive: true,
        }),
      });
      expect(botDemo.status).toBe(201);
      const { bot } = await botDemo.json();
      expect(bot.executionMode).toBe('demo');

      // Engine mengirim order demo asli (mock) dengan simbol XAUUSDm + SL/TP.
      const tick = await runRobotTradingTick({
        now: NOW,
        m5Bars: breakoutTrigger(),
        m15Bars: volatileContext(),
        price: 2602.8,
      });
      expect(tick.opened).toBe(1);
      expect(tradeBodies).toHaveLength(1);
      expect(tradeBodies[0].actionType).toBe('ORDER_TYPE_BUY');
      expect(tradeBodies[0].symbol).toBe('XAUUSDm');
      expect(Number(tradeBodies[0].takeProfit)).toBeCloseTo(2612.8, 2);
      const [pos] = await db.select().from(robotPositions).where(eq(robotPositions.botId, bot.id));
      expect(pos.executionMode).toBe('demo');
      expect(pos.brokerTicket).toBe('555001');

      // Stop darurat menutup posisi broker + mematikan bot.
      const emergency = await fetch(`${baseUrl}/api/member/robots/emergency-stop`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ closePositions: true }),
      }).then((r) => r.json());
      expect(emergency.closedPositions).toBe(1);
      expect(tradeBodies.some((b) => b.actionType === 'POSITION_CLOSE_ID')).toBe(true);
      const [closedPos] = await db.select().from(robotPositions).where(eq(robotPositions.botId, bot.id));
      expect(closedPos.status).toBe('closed');
      expect(closedPos.closeReason).toBe('emergency_stop');

      // Live tanpa konfirmasi ditolak di server.
      const liveAccount = await fetch(`${baseUrl}/api/member/mt5-accounts`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: 'live',
          server: 'Exness-MT5Real8',
          login: '987123456',
          password: 'LivePass!456',
          riskAgreed: true,
        }),
      }).then((r) => r.json());
      const botLiveNoConfirm = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Live Tanpa Konfirmasi',
          strategy: 'breakout_momentum',
          executionMode: 'live',
          mt5AccountId: liveAccount.account.id,
          isActive: false,
        }),
      });
      expect(botLiveNoConfirm.status).toBe(400);

      // Admin review ganti IB butuh auth admin.
      expect((await fetch(`${baseUrl}/api/admin/ib-change`)).status).toBe(401);
      const [ibRow] = await db.select().from(ibChangeRequests).where(eq(ibChangeRequests.id, ibReq.id));
      expect(ibRow.proofMime).toBe('image/png');
    } finally {
      setMetaApiFetchForTest(null);
      delete process.env.METAAPI_TOKEN;
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
