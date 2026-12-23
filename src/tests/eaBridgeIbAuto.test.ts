import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test-session-secret-ea-bridge';
process.env.TELEGRAM_BOT_TOKEN = '123456:test-bot-token-ea';
delete process.env.METAAPI_TOKEN;

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import { eaBridgeAccounts, ibChangeRequests, memberships, robotPositions, users } from '../db/schema.ts';
import { DEFAULT_REBATE_CONFIG, DEFAULT_VIP_TIER_REBATE_RULES, calculateRebateEstimate } from '../lib/rebateCatalog.ts';
import { createExpressApp } from '../server/app.ts';
import { runIbChangeAutoRecheck } from '../server/services/ibChange.ts';
import { runRobotTradingTick } from '../server/services/robotTrading.ts';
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

describe('Ladder cashback maks 50%', () => {
  it('Bronze 20 Silver 30 Gold 40 Platinum 45 Diamond 50, cap booster 25/35/45/48/50', () => {
    expect(DEFAULT_VIP_TIER_REBATE_RULES.map((t) => [t.tier, t.baseRebatePct, t.maxWithBoosterPct])).toEqual([
      ['bronze', 20, 25],
      ['silver', 30, 35],
      ['gold', 40, 45],
      ['platinum', 45, 48],
      ['diamond', 50, 50],
    ]);
    expect(DEFAULT_REBATE_CONFIG.baseMemberSharePct).toBe(20);
    expect(DEFAULT_REBATE_CONFIG.maxTotalPayoutPct).toBe(50);
    for (const rule of DEFAULT_VIP_TIER_REBATE_RULES) {
      const sim = calculateRebateEstimate({
        scheme: 'fixed_per_lot',
        lots: 1,
        fixedPartnerRateUsdPerLot: 10,
        typicalSpreadPips: 0,
        pipValueUsdPerLot: 10,
        partnerSpreadSharePct: 0,
        baseMemberSharePct: rule.baseRebatePct,
        boosterPct: 20,
        maxTotalPayoutPct: rule.maxWithBoosterPct,
        usdIdrRate: 16200,
      });
      expect(sim.effectiveMemberSharePct).toBe(rule.maxWithBoosterPct);
      expect(sim.effectiveMemberSharePct).toBeLessThanOrEqual(50);
    }
  });
});

describe('EA Bridge + Ganti IB verifikasi otomatis', () => {
  beforeAll(async () => {
    await bootstrapDatabase();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    delete process.env.EXNESS_API_KEY;
    delete process.env.EXNESS_SECRET_KEY;
    delete process.env.EXNESS_API_BASE_URL;
    await closeDatabase();
  });

  it('pairing, heartbeat, perintah open idempotent, hasil, revoke, gate demo/live', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // Tanpa token EA 401, tanpa login member 401.
      expect((await fetch(`${baseUrl}/api/ea-bridge/next-command`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/member/ea-accounts`)).status).toBe(401);

      const auth = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 777003, first_name: 'EaTester', username: 'ea_tester' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);
      const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };

      // Non-VIP terkunci.
      expect((await fetch(`${baseUrl}/api/member/ea-accounts`, { headers })).status).toBe(403);
      const [gold] = await db.select().from(memberships).where(eq(memberships.tier, 'gold'));
      const [user] = await db.select().from(users).where(eq(users.telegramId, '777003'));
      await db
        .update(users)
        .set({ membershipId: gold.id, vipOverrideManual: true, membershipExpiresAt: null })
        .where(eq(users.id, user.id));

      // Unduh EA.
      const dl = await fetch(`${baseUrl}/api/member/ea-accounts/download`, { headers });
      expect(dl.status).toBe(200);
      const eaText = await dl.text();
      expect(eaText).toContain('JuraganFX_Bridge');
      expect(eaText).toContain('Allow WebRequest');
      expect(eaText.toLowerCase()).not.toContain('password trading');

      // Kode pairing sekali pakai.
      const pairing = await fetch(`${baseUrl}/api/member/ea-accounts/pairing-code`, {
        method: 'POST',
        headers,
      }).then((r) => r.json() as Promise<{ code: string }>);
      expect(pairing.code).toMatch(/^JFX-/);

      const pairBody = {
        code: pairing.code,
        login: '123456789',
        server: 'Exness-MT5Trial9',
        mode: 'demo',
        balance: 10000,
        equity: 10000,
        currency: 'USD',
        xauSymbol: 'XAUUSDm',
        algoTrading: true,
      };
      const paired = await fetch(`${baseUrl}/api/ea-bridge/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pairBody),
      });
      expect(paired.status).toBe(200);
      const pairedJson = await paired.json();
      const eaToken = pairedJson.token as string;
      expect(eaToken).toContain('jfxea_');
      expect(JSON.stringify(pairedJson)).not.toContain('password');
      const eaAccountId = pairedJson.account.id as number;
      expect(pairedJson.account.online).toBe(true);

      // Kode yang sama tidak bisa dipakai lagi; token salah ditolak.
      const pairAgain = await fetch(`${baseUrl}/api/ea-bridge/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pairBody),
      });
      expect(pairAgain.status).toBe(401);
      const badToken = await fetch(`${baseUrl}/api/ea-bridge/next-command`, {
        headers: { Authorization: 'Bearer jfxea_token_salah_panjang_sekali' },
      });
      expect(badToken.status).toBe(401);

      const eaHeaders = { Authorization: `Bearer ${eaToken}`, 'Content-Type': 'application/json' };

      // Heartbeat online.
      const beat = await fetch(`${baseUrl}/api/ea-bridge/heartbeat`, {
        method: 'POST',
        headers: eaHeaders,
        body: JSON.stringify({ ...pairBody, code: undefined, positions: [] }),
      });
      expect(beat.status).toBe(200);

      // Bot live dengan akun EA demo ditolak; live tanpa konfirmasi ditolak.
      const botLiveWrong = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Live Salah Akun',
          strategy: 'breakout_momentum',
          executionMode: 'live',
          eaAccountId,
          isActive: true,
          liveRiskConfirmed: true,
        }),
      });
      expect(botLiveWrong.status).toBe(400);
      const botLiveNoConfirm = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Live Tanpa Konfirmasi',
          strategy: 'breakout_momentum',
          executionMode: 'live',
          eaAccountId,
          isActive: false,
        }),
      });
      expect(botLiveNoConfirm.status).toBe(400);

      // Bot demo via EA online bisa dibuat + ON tanpa MetaApi.
      const botDemo = await fetch(`${baseUrl}/api/member/robots`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'Demo EA Breakout',
          strategy: 'breakout_momentum',
          executionMode: 'demo',
          eaAccountId,
          isActive: true,
          lotSize: 0.01,
          activeStartWib: '14:00',
          activeEndWib: '23:00',
        }),
      });
      expect(botDemo.status).toBe(201);
      const botJson = await botDemo.json();
      expect(botJson.bot.eaAccountId).toBe(eaAccountId);

      // Engine membuat perintah OPEN ke antrean EA.
      const tick = await runRobotTradingTick({
        now: NOW,
        m5Bars: breakoutTrigger(),
        m15Bars: volatileContext(),
        price: 2602.8,
      });
      expect(tick.opened).toBe(1);

      const next1 = await fetch(`${baseUrl}/api/ea-bridge/next-command`, { headers: eaHeaders }).then((r) => r.json());
      expect(next1.command.type).toBe('OPEN');
      expect(next1.command.side).toBe('BUY');
      // Poll ulang mengembalikan perintah yang sama (idempotent, tidak dobel).
      const next2 = await fetch(`${baseUrl}/api/ea-bridge/next-command`, { headers: eaHeaders }).then((r) => r.json());
      expect(next2.command.id).toBe(next1.command.id);
      expect(next2.command.idempotencyKey).toBe(next1.command.idempotencyKey);

      // EA melaporkan hasil order.
      const resultBody = {
        commandId: next1.command.id,
        success: true,
        ticket: '555001',
        price: 2603.0,
        symbol: 'XAUUSDm',
        retcode: 10009,
      };
      const res1 = await fetch(`${baseUrl}/api/ea-bridge/command-result`, {
        method: 'POST',
        headers: eaHeaders,
        body: JSON.stringify(resultBody),
      }).then((r) => r.json());
      expect(res1.status).toBe('done');
      const resDup = await fetch(`${baseUrl}/api/ea-bridge/command-result`, {
        method: 'POST',
        headers: eaHeaders,
        body: JSON.stringify(resultBody),
      }).then((r) => r.json());
      expect(resDup.duplicate).toBe(true);

      const positions = await db.select().from(robotPositions).where(eq(robotPositions.eaAccountId, eaAccountId));
      expect(positions).toHaveLength(1);
      expect(positions[0].status).toBe('open');
      expect(positions[0].brokerTicket).toBe('555001');

      // STOP DARURAT mengirim perintah STOP ke EA.
      const stop = await fetch(`${baseUrl}/api/member/robots/emergency-stop`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ closePositions: true }),
      }).then((r) => r.json());
      expect(stop.queuedEaCloses).toBe(1);
      const nextStop = await fetch(`${baseUrl}/api/ea-bridge/next-command`, { headers: eaHeaders }).then((r) => r.json());
      expect(nextStop.command.type).toBe('STOP');
      await fetch(`${baseUrl}/api/ea-bridge/command-result`, {
        method: 'POST',
        headers: eaHeaders,
        body: JSON.stringify({
          commandId: nextStop.command.id,
          success: true,
          ticket: '555001',
          price: 2610,
          profitUsd: 0.7,
          retcode: 10009,
        }),
      });
      const [closedPos] = await db.select().from(robotPositions).where(eq(robotPositions.id, positions[0].id));
      expect(closedPos.status).toBe('closed');
      expect(Number(closedPos.resultPips)).toBeCloseTo(70, 1);

      // Cabut token: EA langsung mati.
      const revoke = await fetch(`${baseUrl}/api/member/ea-accounts/${eaAccountId}`, {
        method: 'DELETE',
        headers,
      });
      expect(revoke.status).toBe(200);
      const afterRevoke = await fetch(`${baseUrl}/api/ea-bridge/next-command`, { headers: eaHeaders });
      expect(afterRevoke.status).toBe(401);
      const [eaRow] = await db.select().from(eaBridgeAccounts).where(eq(eaBridgeAccounts.id, eaAccountId));
      expect(eaRow.revokedAt).not.toBeNull();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  }, 60000);

  it('ganti IB: ditemukan langsung terverifikasi, belum ditemukan lalu muncul di cek ulang, LEFT ditolak, API error tidak palsu', async () => {
    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const realFetch = globalThis.fetch;
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const auth = await fetch(`${baseUrl}/api/auth/telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initData: buildSignedInitData(
            { id: 777004, first_name: 'IbAuto', username: 'ib_auto' },
            process.env.TELEGRAM_BOT_TOKEN!
          ),
        }),
      }).then((r) => r.json() as Promise<{ token: string }>);
      const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };

      // Mock API partner Exness.
      process.env.EXNESS_API_KEY = 'test-key';
      process.env.EXNESS_SECRET_KEY = 'ab'.repeat(64); // 128 hex Ed25519 test material
      process.env.EXNESS_API_BASE_URL = 'https://partner.exness.test';
      let mode: 'found' | 'notfound' | 'left' | 'error' = 'found';
      vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith(baseUrl)) return realFetch(input as never, init);
        if (mode === 'error') throw new Error('network down');
        const json = (data: unknown) =>
          new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (url.includes('/clients/accounts')) {
          const acct = new URL(url).searchParams.get('client_account') || '';
          if (mode === 'notfound') return json({ data: [] });
          return json({ data: [{ client_account: acct, client_uid: `uid-${acct}` }] });
        }
        if (url.includes('/reports/clients')) {
          const uid = new URL(url).searchParams.get('client_uid') || '';
          return json({
            data: [{ client_uid: uid, client_status: mode === 'left' ? 'left' : 'active' }],
          });
        }
        return json({ data: [] });
      });

      // 1) Ditemukan: langsung Terverifikasi tanpa admin.
      mode = 'found';
      const found = await fetch(`${baseUrl}/api/member/ib-change`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ exnessAccountNumber: '880001111', fullName: 'Ib Auto' }),
      }).then((r) => r.json());
      expect(found.request.status, JSON.stringify(found.request)).toBe('disetujui');
      expect(found.request.statusLabel).toBe('Terverifikasi');
      expect(found.request.autoCheckStatus).toBe('terverifikasi_api');

      // 2) Belum ditemukan: Menunggu sinkronisasi, lalu muncul di cek ulang berkala.
      mode = 'notfound';
      const pending = await fetch(`${baseUrl}/api/member/ib-change`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ exnessAccountNumber: '880002222', fullName: 'Ib Auto' }),
      }).then((r) => r.json());
      expect(pending.request.status).toBe('menunggu');
      expect(pending.request.statusLabel).toBe('Menunggu sinkronisasi Exness');

      mode = 'found';
      // Mundurkan lastAutoCheckAt agar job berkala mau mengecek lagi.
      await db
        .update(ibChangeRequests)
        .set({ lastAutoCheckAt: new Date(Date.now() - 2 * 3600_000) })
        .where(eq(ibChangeRequests.id, pending.request.id));
      const recheck = await runIbChangeAutoRecheck();
      expect(recheck.verified).toBeGreaterThanOrEqual(1);
      const [afterRecheck] = await db
        .select()
        .from(ibChangeRequests)
        .where(eq(ibChangeRequests.id, pending.request.id));
      expect(afterRecheck.status).toBe('disetujui');

      // 3) LEFT ditolak dengan pesan khusus.
      mode = 'left';
      const left = await fetch(`${baseUrl}/api/member/ib-change`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ exnessAccountNumber: '880003333', fullName: 'Ib Auto' }),
      }).then((r) => r.json());
      expect(left.request.status).toBe('ditolak');
      expect(left.request.autoCheckStatus).toBe('left');
      expect(left.request.autoCheckNote).toContain('LEFT');

      // 4) API error: tidak terverifikasi palsu.
      mode = 'error';
      const errRes = await fetch(`${baseUrl}/api/member/ib-change`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ exnessAccountNumber: '880004444', fullName: 'Ib Auto' }),
      }).then((r) => r.json());
      expect(errRes.request.status).toBe('menunggu');
      expect(errRes.request.autoCheckStatus).toBe('api_error');
    } finally {
      vi.unstubAllGlobals();
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  }, 60000);
});
