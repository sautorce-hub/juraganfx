import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test-session-secret-signal-gate';
process.env.TELEGRAM_BOT_TOKEN = '123456:test-bot-token';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import { memberships, tradingSignals, users } from '../db/schema.ts';
import { sanitizeFeatureGatesConfig } from '../lib/featureGates.ts';
import { createExpressApp } from '../server/app.ts';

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

describe('Sinyal XAU khusus VIP Gold ke atas', () => {
  beforeAll(async () => {
    await bootstrapDatabase();
  });
  afterAll(async () => {
    await closeDatabase();
  });

  it('config lama tidak bisa menurunkan gerbang sinyal di bawah Gold', () => {
    const cfg = sanitizeFeatureGatesConfig({
      gates: { signals_vip: { minTier: 'bronze' }, signals_basic: { minTier: 'bronze' } },
    });
    expect(cfg.gates.signals_vip.minTier).toBe('gold');
    // Terminal paper/kalkulator tetap Bronze.
    expect(cfg.gates.signals_basic.minTier).toBe('bronze');
  });

  it('Bronze/Silver 403 di semua API sinyal, Gold dan admin lolos, dashboard <Gold kosong', async () => {
    const [signal] = await db
      .insert(tradingSignals)
      .values({
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '3600.00 - 3602.00',
        stopLoss: '3590.00',
        tp1: '3620.00',
        analysis: 'Sinyal uji gerbang Gold',
        timeframe: 'M5',
        status: 'active',
        approvalStatus: 'approved',
        vipOnly: false,
        minMembershipTier: 'bronze',
        publishedAt: new Date(),
      })
      .returning();

    const app = createExpressApp();
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      async function authAs(id: number, tier: string | null) {
        const auth = await fetch(`${baseUrl}/api/auth/telegram`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            initData: buildSignedInitData(
              { id, first_name: `Gate${id}`, username: `gate_${id}` },
              process.env.TELEGRAM_BOT_TOKEN!
            ),
          }),
        }).then((r) => r.json() as Promise<{ token: string }>);
        if (tier) {
          const [tierRow] = await db.select().from(memberships).where(eq(memberships.tier, tier));
          const [user] = await db.select().from(users).where(eq(users.telegramId, String(id)));
          await db
            .update(users)
            .set({ membershipId: tierRow.id, vipOverrideManual: true, membershipExpiresAt: null })
            .where(eq(users.id, user.id));
        }
        return { Authorization: `Bearer ${auth.token}` };
      }

      const paths = [
        '/api/signals',
        '/api/signals/performance',
        '/api/signals/performance?format=csv',
        `/api/signals/${signal.id}/chart`,
        `/api/signals/${signal.id}/history`,
      ];

      for (const [id, tier] of [
        [880001, 'bronze'],
        [880002, 'silver'],
      ] as const) {
        const headers = await authAs(id, tier);
        for (const path of paths) {
          const res = await fetch(`${baseUrl}${path}`, { headers });
          expect(res.status, `${tier} ${path}`).toBe(403);
          const body = await res.text();
          expect(body).not.toContain('3600.00');
          expect(body).not.toContain('3590.00');
        }
        const dash = await fetch(`${baseUrl}/api/dashboard`, { headers }).then((r) => r.json());
        expect(dash.latestSignals).toEqual([]);
        expect(dash.featureAccess.gates.signals_vip.allowed).toBe(false);
        expect(dash.featureAccess.gates.signals_vip.minTier).toBe('gold');
      }

      const goldHeaders = await authAs(880003, 'gold');
      for (const path of paths) {
        const res = await fetch(`${baseUrl}${path}`, { headers: goldHeaders });
        expect(res.status, `gold ${path}`).toBe(200);
      }
      const goldSignals = await fetch(`${baseUrl}/api/signals`, { headers: goldHeaders }).then((r) =>
        r.json()
      );
      const mine = goldSignals.signals.find((s: { id: number }) => s.id === signal.id);
      expect(mine.locked).toBe(false);
      expect(mine.entryRange).toContain('3600');
      const goldDash = await fetch(`${baseUrl}/api/dashboard`, { headers: goldHeaders }).then((r) =>
        r.json()
      );
      expect(goldDash.latestSignals.length).toBeGreaterThan(0);

      // Super admin (ID bawaan sistem) lolos tanpa tier Gold.
      const adminHeaders = await authAs(5336448628, null);
      const adminRes = await fetch(`${baseUrl}/api/signals`, { headers: adminHeaders });
      expect(adminRes.status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
