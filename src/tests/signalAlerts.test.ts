import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test-session-secret-signal-alerts';
process.env.TELEGRAM_BOT_TOKEN = '123456:test-bot-token';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import { memberships, notificationQueue, tradingSignals, userPreferences, users } from '../db/schema.ts';
import { enqueueSignalAlert, formatSignalAlertCaption } from '../server/services/signalAlerts.ts';
import { setNotifPrefs } from '../server/services/memberFeatures.ts';

describe('Alert sinyal bot Telegram varian B', () => {
  beforeAll(async () => { await bootstrapDatabase(); });
  afterAll(async () => { await closeDatabase(); });

  it('hanya Gold opt-in yang diantrekan, idempoten, caption lengkap', async () => {
    const [gold] = await db.select().from(memberships).where(eq(memberships.tier, 'gold'));
    const [bronze] = await db.select().from(memberships).where(eq(memberships.tier, 'bronze'));
    const mk = async (tg: string, membershipId: number) => {
      const [u] = await db.insert(users).values({
        telegramId: tg, firstName: 'Alert', referralCode: `AL${tg}`,
        membershipId, vipOverrideManual: true, membershipExpiresAt: null,
      }).returning();
      await db.insert(userPreferences).values({ userId: u.id, signalAlertOptIn: true });
      return u;
    };
    const goldUser = await mk('990001', gold.id);
    const bronzeUser = await mk('990002', bronze.id);
    const [noOpt] = await db.insert(users).values({
      telegramId: '990003', firstName: 'NoOpt', referralCode: 'AL990003',
      membershipId: gold.id, vipOverrideManual: true, membershipExpiresAt: null,
    }).returning();

    const [sig] = await db.insert(tradingSignals).values({
      instrument: 'XAU/USD', direction: 'BUY', timeframe: 'M5',
      entryRange: '3616.57 - 3616.57', entryMin: '3616.570000', entryMax: '3616.570000',
      stopLoss: '3612.20', stopLossNum: '3612.200000',
      tp1: '3620.07', tp1Num: '3620.070000',
      tp2: '3624.45', tp2Num: '3624.450000',
      tp3: '3627.52', tp3Num: '3627.520000',
      analysis: 'uji alert', status: 'active', approvalStatus: 'approved',
      vipOnly: true, minMembershipTier: 'gold', publishedAt: new Date(),
    }).returning();

    const caption = formatSignalAlertCaption(sig, 'NEW');
    expect(caption).toContain('SINYAL BUY');
    expect(caption).toContain('TP1');
    expect(caption).toContain('tutup 50%');
    expect(caption).toContain('belum terbukti');

    expect(await enqueueSignalAlert(sig, 'NEW')).toBe(1);
    expect(await enqueueSignalAlert(sig, 'NEW')).toBe(0); // idempoten
    const queued = await db.select().from(notificationQueue);
    expect(queued).toHaveLength(1);
    expect(queued[0].userId).toBe(goldUser.id);
    expect(queued[0].userId).not.toBe(bronzeUser.id);
    expect(queued[0].userId).not.toBe(noOpt.id);
    expect((queued[0].payloadJson as Record<string, unknown>).signalAlert).toBe(true);

    // Bronze tidak bisa mengaktifkan lewat prefs.
    await expect(setNotifPrefs(bronzeUser.id, { signalAlertOptIn: true })).rejects.toThrow(/Gold/);
  });
});
