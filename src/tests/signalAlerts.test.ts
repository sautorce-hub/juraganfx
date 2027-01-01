import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test-session-secret-signal-alerts';
process.env.TELEGRAM_BOT_TOKEN = '123456:test-bot-token';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import { memberships, notificationQueue, signalHistory, tradingSignals, userPreferences, users } from '../db/schema.ts';
import { enqueueRecentMilestoneAlerts, enqueueSignalAlert, formatSignalAlertCaption } from '../server/services/signalAlerts.ts';
import { setNotifPrefs } from '../server/services/memberFeatures.ts';

describe('Alert Signal bot Telegram terminal glass premium2', () => {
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
    expect(caption).toContain('SIGNAL BUY');
    expect(caption).toContain('TP1');
    expect(caption).toContain('tutup 50%');
    expect(caption).not.toContain('belum terbukti');
    expect(caption.toLowerCase()).not.toContain('live-test');
    expect(caption).not.toContain('Zero');

    // 1 postingan channel test public + 1 alert Gold opt-in.
    expect(await enqueueSignalAlert(sig, 'NEW')).toBe(2);
    expect(await enqueueSignalAlert(sig, 'NEW')).toBe(0); // idempoten
    const queued = await db.select().from(notificationQueue);
    expect(queued).toHaveLength(2);
    const channelRow = queued.find((r) => r.userId === null);
    const userRow = queued.find((r) => r.userId !== null);
    expect(channelRow?.chatId).toBe('@Juragan_EA');
    expect((channelRow?.payloadJson as Record<string, unknown>).channelPost).toBe(true);
    expect(userRow?.userId).toBe(goldUser.id);
    expect(userRow?.userId).not.toBe(bronzeUser.id);
    expect(userRow?.userId).not.toBe(noOpt.id);
    expect((userRow?.payloadJson as Record<string, unknown>).signalAlert).toBe(true);

    // Bronze tidak bisa mengaktifkan lewat prefs.
    await expect(setNotifPrefs(bronzeUser.id, { signalAlertOptIn: true })).rejects.toThrow(/Gold/);

    // Caption update tahap TP/SL/BE senada redesign.
    expect(formatSignalAlertCaption(sig, 'TP1_HIT', 17.5)).toContain('TP1 HIT');
    expect(formatSignalAlertCaption(sig, 'TP1_HIT', 17.5)).toContain('SL sekarang di entry');
    expect(formatSignalAlertCaption(sig, 'TP2_HIT', 40.9)).toContain('TP2 HIT');
    expect(formatSignalAlertCaption(sig, 'TP3_HIT', 62.8)).toContain('Hasil akhir');
    expect(formatSignalAlertCaption(sig, 'SL_HIT', -43.7)).toContain('SL HIT');
    expect(formatSignalAlertCaption(sig, 'BE_CLOSED', 17.5)).toContain('BE HIT');
    expect(formatSignalAlertCaption(sig, 'EXPIRED', 3.2)).toContain('EXPIRED');
    // Baris SISA POSISI (preview 1 Jan 2027): MASIH JALAN / BE HIT / CLOSED.
    expect(formatSignalAlertCaption(sig, 'TP1_HIT', 17.5)).toContain('SISA POSISI: SISA 50% MASIH JALAN');
    expect(formatSignalAlertCaption(sig, 'TP2_HIT', 40.9)).toContain('SISA POSISI: SISA 20% MASIH JALAN');
    expect(formatSignalAlertCaption(sig, 'BE_CLOSED', 17.5)).toContain('SISA POSISI: SISA 50% BE HIT');
    expect(formatSignalAlertCaption(sig, 'TP3_HIT', 62.8)).toContain('SISA POSISI: SISA 20% CLOSED');
    expect(formatSignalAlertCaption(sig, 'EXPIRED', 3.2)).toContain('SISA POSISI: SISA CLOSED');
    expect(formatSignalAlertCaption(sig, 'NEW')).not.toContain('SISA POSISI');
    expect(formatSignalAlertCaption(sig, 'SL_HIT', -43.7)).not.toContain('SISA POSISI');

    // Milestone satu tick (TP1 HIT lalu BE) harus antre kronologis:
    // TP1 dulu, BE sesudahnya, bukan terbalik.
    await db.insert(signalHistory).values([
      { signalId: sig.id, previousStatus: 'active', newStatus: 'tp1_reached', snapshotJson: { milestoneKey: 'TP1_HIT' } },
      { signalId: sig.id, previousStatus: 'tp1_reached', newStatus: 'closed', snapshotJson: { milestoneKey: 'BE_CLOSED' } },
    ]);
    await enqueueRecentMilestoneAlerts();
    const allRows = (await db.select().from(notificationQueue)).sort((a, b) => a.id - b.id);
    const userStages = allRows.filter((r) => r.userId !== null)
      .map((r) => (r.payloadJson as Record<string, unknown>).stage);
    const channelStages = allRows.filter((r) => r.userId === null)
      .map((r) => (r.payloadJson as Record<string, unknown>).stage);
    expect(userStages).toEqual(['NEW', 'TP1_HIT', 'BE_CLOSED']);
    expect(channelStages).toEqual(['NEW', 'TP1_HIT', 'BE_CLOSED']);

    // Saklar env mematikan auto-post channel, alert Gold tetap jalan.
    const [sig2] = await db.insert(tradingSignals).values({
      instrument: 'XAU/USD', direction: 'SELL', timeframe: 'M5',
      entryRange: '3616.57 - 3616.57', entryMin: '3616.570000', entryMax: '3616.570000',
      stopLoss: '3620.07', stopLossNum: '3620.070000',
      tp1: '3612.20', tp1Num: '3612.200000',
      analysis: 'uji saklar channel', status: 'closed', approvalStatus: 'approved',
      vipOnly: true, minMembershipTier: 'gold', publishedAt: new Date(),
    }).returning();
    process.env.SIGNAL_CHANNEL_AUTOPOST = 'false';
    try {
      expect(await enqueueSignalAlert(sig2, 'NEW')).toBe(1);
    } finally {
      delete process.env.SIGNAL_CHANNEL_AUTOPOST;
    }
    const sig2Channel = (await db.select().from(notificationQueue))
      .filter((r) => r.idempotencyKey === `signal-channel:${sig2.id}:NEW`);
    expect(sig2Channel).toHaveLength(0);

    // Payload membawa level untuk gambar chart analisa.
    const payload = userRow?.payloadJson as Record<string, unknown>;
    expect(Number(payload.entry)).toBeCloseTo(3616.57);
    expect(Number(payload.tp1)).toBeCloseTo(3620.07);
    expect(Number(payload.sl)).toBeCloseTo(3612.2);
  });

  it('SVG terminal glass premium2 memuat indikator, kartu TP/SL, wording HIT', async () => {
    const { buildSignalChartSvg } = await import('../server/services/signalChartImage.ts');
    const candles = Array.from({ length: 160 }, (_, i) => {
      const c = 3600 + Math.sin(i / 6) * 8 + i * 0.05;
      return { t: Date.now() - (160 - i) * 300_000, o: c - 1, h: c + 2, l: c - 2, c };
    });
    const svg = buildSignalChartSvg({
      signalId: 1, stage: 'NEW', direction: 'BUY', timeframe: 'M5',
      entry: 3616.57, tp1: 3620.07, tp2: 3624.45, tp3: 3627.52, sl: 3612.2,
    }, candles);
    expect(svg).toContain('EMA20');
    expect(svg).toContain('VWAP');
    expect(svg).toContain("RSI");
    expect(svg).toContain('TP1');
    expect(svg).toContain('ENTRY');
    expect(svg).toContain('VIP GOLD+');
    expect(svg).toContain('tutup 50%');
    expect(svg).toContain('risiko maks');
    expect(svg).toContain('SIGNAL BUY');
    expect(svg).toContain('TERMINAL');
    expect(svg).toContain('TP1 HIT');
    expect(svg).not.toContain('SINYAL');
    expect(svg).not.toContain('KENA');
    const svgTp1 = buildSignalChartSvg({
      signalId: 1, stage: 'TP1_HIT', direction: 'BUY', timeframe: 'M5',
      entry: 3616.57, tp1: 3620.07, tp2: 3624.45, tp3: 3627.52, sl: 3612.2, totalPips: 17.5,
    }, candles);
    expect(svgTp1).toContain('UPDATE BUY');
    expect(svgTp1).toContain('TP1 HIT');
    expect(svgTp1).toContain('tutup 50% · HIT');
    expect(svgTp1).toContain('SL di entry');
    expect(svgTp1).toContain('terkunci');
    expect(svgTp1).toContain('SISA POSISI');
    expect(svgTp1).toContain('SISA 50% · MASIH JALAN');
    const svgBe = buildSignalChartSvg({
      signalId: 1, stage: 'BE_CLOSED', direction: 'BUY', timeframe: 'M5',
      entry: 3616.57, tp1: 3620.07, tp2: 3624.45, tp3: 3627.52, sl: 3612.2, totalPips: 17.5,
    }, candles);
    expect(svgBe).toContain('SISA 50% · BE HIT');
    const svgTp3 = buildSignalChartSvg({
      signalId: 1, stage: 'TP3_HIT', direction: 'BUY', timeframe: 'M5',
      entry: 3616.57, tp1: 3620.07, tp2: 3624.45, tp3: 3627.52, sl: 3612.2, totalPips: 62.8,
    }, candles);
    expect(svgTp3).toContain('SISA 20% · CLOSED');
    expect(svg).not.toContain('SISA POSISI');
    expect(svgTp1).not.toContain('SINYAL');
    expect(svgTp1).not.toContain('KENA');
    const svgSl = buildSignalChartSvg({
      signalId: 1, stage: 'SL_HIT', direction: 'BUY', timeframe: 'M5',
      entry: 3616.57, tp1: 3620.07, tp2: 3624.45, tp3: 3627.52, sl: 3612.2, totalPips: -43.7,
    }, candles);
    expect(svgSl).toContain('SL HIT');
    expect(svgSl).toContain('hasil akhir');
    expect(svgSl).not.toContain('KENA');
  });
});
