import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';

process.env.NODE_ENV = 'test';
process.env.TEST_USE_MEMORY_DB = 'true';
process.env.SESSION_SECRET = 'test_session_secret_min_32_characters_long';
process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_BOT_TOKEN_FOR_VERIFICATION';

import { bootstrapDatabase } from '../db/bootstrap.ts';
import { closeDatabase, db } from '../db/index.ts';
import {
  appSettings,
  auditLogs,
  memberships,
  tradingSignals,
  userSessions,
  users,
} from '../db/schema.ts';
import { createExpressApp } from '../server/app.ts';
import { upsertTelegramUser } from '../server/services/telegram.ts';
import { hashToken, signSessionToken } from '../server/utils/crypto.ts';
import {
  alignPriceToTick,
  calculateSignalPriceMovement,
  formatSignalPnlText,
  isPriceAlignedToTick,
  normalizeSignalUnit,
  resolveSymbolMarketSpec,
} from '../lib/signalMetrics.ts';
import {
  computeSignalLiveMetrics,
  getSignalPerformanceMetrics,
} from '../server/services/signalMonitor.ts';
import { ActiveSignalCard } from '../components/miniapp/signals/ActiveSignalCard.tsx';
import { SignalHistoryList } from '../components/miniapp/signals/SignalHistoryList.tsx';
import { SignalPnlDisplay } from '../components/miniapp/signals/SignalPnlDisplay.tsx';
import { SignalSummaryCards } from '../components/miniapp/signals/SignalSummaryCards.tsx';
import type { TradingSignalItem } from '../components/miniapp/types.ts';
import type { PerformanceStatsPayload } from '../components/miniapp/signals/signalTypes.ts';

function makeSignalRow(
  overrides: Partial<typeof tradingSignals.$inferSelect> = {}
): typeof tradingSignals.$inferSelect {
  const now = new Date();
  return {
    id: 1,
    signalKey: null,
    instrument: 'XAU/USD',
    direction: 'BUY',
    entryRange: '4000.00 - 4000.00',
    entryMin: '4000.000000',
    entryMax: '4000.000000',
    stopLoss: '3990.00',
    stopLossNum: '3990.000000',
    tp1: '4011.40',
    tp1Num: '4011.400000',
    tp2: '4021.27',
    tp2Num: '4021.270000',
    tp3: '4029.22',
    tp3Num: '4029.220000',
    riskReward: '1:2.0',
    timeframe: 'H1',
    strategyCode: 'trend_pullback',
    confluenceScore: 86,
    marketTrend: 'bullish',
    indicatorsJson: {},
    marketStructureJson: {},
    supportingLevelsJson: {},
    confidenceReasonsJson: [],
    trendStrengthJson: null,
    candleTime: null,
    marketDataAt: null,
    expiresAt: new Date(now.getTime() + 6 * 3600_000),
    invalidationConditions: null,
    analysis: 'Signal accuracy audit test',
    chartImageUrl: null,
    vipOnly: false,
    minMembershipTier: 'bronze',
    publicationMode: 'manual',
    approvalStatus: 'approved',
    approvedByAdminId: null,
    approvedAt: now,
    status: 'active',
    mfeR: null,
    maeR: null,
    realizedR: null,
    realizedPips: null,
    realizedPoints: null,
    pnlUnit: null,
    exitPrice: null,
    durationMinutes: null,
    closedAt: null,
    evaluationNotes: null,
    createdByAdminId: null,
    publishedAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Signal Accuracy Audit, Statistics Consistency & Premium UI', () => {
  beforeAll(async () => {
    await bootstrapDatabase();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  describe('1. Centralized Pip & Points Calculation Engine', () => {
    it('calculates XAU/USD pips (pipSize 0.10, pointSize 0.01) accurately and restores pips display (not points)', () => {
      const spec = resolveSymbolMarketSpec('XAU/USD');
      expect(spec.primaryUnit).toBe('pips');
      expect(spec.pointSize).toBe(0.01);
      expect(spec.tickSize).toBe(0.01);
      expect(spec.pipSize).toBe(0.1);
      expect(spec.decimals).toBe(2);

      // Mandatory validation: XAU/USD 3665.16 -> 3667.72 => priceDiff +2.56, +25.6 pips (NOT 256 points or 2778 pips)
      const mandatoryMv = calculateSignalPriceMovement({
        direction: 'BUY',
        entryPrice: 3665.16,
        exitPrice: 3667.72,
        spec,
      });
      expect(mandatoryMv).not.toBeNull();
      expect(mandatoryMv!.signedPriceDiff).toBeCloseTo(2.56, 4);
      expect(mandatoryMv!.points).toBe(256);
      expect(mandatoryMv!.pips).toBe(25.6);
      expect(mandatoryMv!.primaryUnit).toBe('pips');
      expect(mandatoryMv!.primaryValue).toBe(25.6);
      expect(mandatoryMv!.pipEquivalent).toBeNull();
      expect(formatSignalPnlText(mandatoryMv!.primaryValue, 'XAU/USD', mandatoryMv!.primaryUnit)).toBe(
        '+25.6 pips'
      );

      // BUY: 4000.00 -> 4011.40 => priceDiff +11.40, +114.0 pips (1140 points)
      const buyMv = calculateSignalPriceMovement({
        direction: 'BUY',
        entryPrice: 4000.0,
        exitPrice: 4011.4,
        spec,
      });
      expect(buyMv).not.toBeNull();
      expect(buyMv!.signedPriceDiff).toBeCloseTo(11.4, 4);
      expect(buyMv!.points).toBe(1140);
      expect(buyMv!.pips).toBe(114);
      expect(buyMv!.primaryUnit).toBe('pips');
      expect(buyMv!.primaryValue).toBe(114);
      expect(buyMv!.pipEquivalent).toBeNull();

      const formattedBuy = formatSignalPnlText(buyMv!.primaryValue, 'XAU/USD', buyMv!.primaryUnit);
      expect(formattedBuy).toBe('+114.0 pips');
      expect(formattedBuy).not.toContain('points');

      // SELL: 4010.00 -> 4013.50 => priceDiff -3.50, -35.0 pips (-350 points)
      const sellLossMv = calculateSignalPriceMovement({
        direction: 'SELL',
        entryPrice: 4010.0,
        exitPrice: 4013.5,
        spec,
      });
      expect(sellLossMv).not.toBeNull();
      expect(sellLossMv!.signedPriceDiff).toBeCloseTo(-3.5, 4);
      expect(sellLossMv!.points).toBe(-350);
      expect(sellLossMv!.pips).toBe(-35);
      expect(formatSignalPnlText(sellLossMv!.primaryValue, 'XAU/USD', 'pips')).toBe('-35.0 pips');

      // Break Even: 4000.00 -> 4000.00 => 0.0 pips
      const beMv = calculateSignalPriceMovement({
        direction: 'BUY',
        entryPrice: 4000.0,
        exitPrice: 4000.0,
        spec,
      });
      expect(beMv!.pips).toBe(0);
      expect(formatSignalPnlText(beMv!.primaryValue, 'XAU/USD', 'pips')).toBe('0.0 pips');
    });

    it('calculates BTC/USD points using BTC broker pointSize (1.0) and tickSize (0.01) independently of XAU/USD', () => {
      const btcSpec = resolveSymbolMarketSpec('BTC/USD');
      expect(btcSpec.primaryUnit).toBe('points');
      expect(btcSpec.pointSize).toBe(1);
      expect(btcSpec.tickSize).toBe(0.01);

      const btcBuy = calculateSignalPriceMovement({
        direction: 'BUY',
        entryPrice: 90000.0,
        exitPrice: 90500.0,
        spec: btcSpec,
      });
      expect(btcBuy!.points).toBe(500);
      expect(btcBuy!.primaryValue).toBe(500);
      expect(formatSignalPnlText(btcBuy!.primaryValue, 'BTC/USD', 'points')).toBe('+500 points');

      const btcSellLoss = calculateSignalPriceMovement({
        direction: 'SELL',
        entryPrice: 90000.0,
        exitPrice: 90250.0,
        spec: btcSpec,
      });
      expect(btcSellLoss!.points).toBe(-250);
      expect(formatSignalPnlText(btcSellLoss!.primaryValue, 'BTC/USD', 'points')).toBe('-250 points');
    });

    it('calculates standard Forex (EUR/USD 0.0001) and JPY pairs (USD/JPY 0.01) pips accurately', () => {
      const eurSpec = resolveSymbolMarketSpec('EUR/USD');
      expect(eurSpec.primaryUnit).toBe('pips');
      expect(eurSpec.pipSize).toBe(0.0001);
      expect(eurSpec.pointSize).toBe(0.00001);
      expect(eurSpec.decimals).toBe(5);

      const eurBuy = calculateSignalPriceMovement({
        direction: 'BUY',
        entryPrice: 1.1,
        exitPrice: 1.1025,
        spec: eurSpec,
      });
      expect(eurBuy!.pips).toBe(25);
      expect(eurBuy!.points).toBe(250);
      expect(formatSignalPnlText(eurBuy!.primaryValue, 'EUR/USD', 'pips')).toBe('+25.0 pips');

      const jpySpec = resolveSymbolMarketSpec('USD/JPY');
      expect(jpySpec.primaryUnit).toBe('pips');
      expect(jpySpec.pipSize).toBe(0.01);
      expect(jpySpec.pointSize).toBe(0.001);
      expect(jpySpec.decimals).toBe(3);

      const jpySellLoss = calculateSignalPriceMovement({
        direction: 'SELL',
        entryPrice: 150.0,
        exitPrice: 150.2,
        spec: jpySpec,
      });
      expect(jpySellLoss!.pips).toBe(-20);
      expect(formatSignalPnlText(jpySellLoss!.primaryValue, 'USD/JPY', 'pips')).toBe('-20.0 pips');
    });

    it('validates tick-size alignment and normalizes legacy pts units', () => {
      expect(isPriceAlignedToTick(4011.4, 0.01)).toBe(true);
      expect(isPriceAlignedToTick(4011.405, 0.01)).toBe(false);
      expect(alignPriceToTick(4011.406, 0.01, 2)).toBe(4011.41);
      expect(normalizeSignalUnit('pts', 'BTC/USD')).toBe('points');
      expect(normalizeSignalUnit('points', 'XAU/USD')).toBe('points');
      expect(normalizeSignalUnit('pips', 'EUR/USD')).toBe('pips');
    });

    it('computes computeSignalLiveMetrics accurately for active/closed XAU/USD (including 3665.16 -> 3667.72 = 25.6 pips guard against stale/points DB values) and returns null when quote unavailable', () => {
      const activeXau = makeSignalRow({
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryMin: '4000.00',
        entryMax: '4000.00',
        entryRange: '4000.00 - 4000.00',
        status: 'active',
      });

      const liveMetrics = computeSignalLiveMetrics(
        activeXau,
        {
          symbol: 'XAU/USD',
          price: 4011.4,
          source: 'Spot Test',
          fetchedAt: new Date().toISOString(),
          status: 'live',
        },
        null
      );
      expect(liveMetrics.pipUnit).toBe('pips');
      expect(liveMetrics.runningPips).toBe(114);
      expect(liveMetrics.runningPipsEquivalent).toBeNull();
      expect(liveMetrics.pointSize).toBe(0.01);
      expect(liveMetrics.pipSize).toBe(0.1);

      const noQuoteMetrics = computeSignalLiveMetrics(activeXau, null, null);
      expect(noQuoteMetrics.currentPrice).toBeNull();
      expect(noQuoteMetrics.runningPips).toBeNull();

      // Mandatory regression check: XAU/USD 3665.16 -> 3667.72 MUST yield +25.6 pips
      // even if legacy/corrupt DB stored realizedPips='2778.00' or '256.00' points
      const staleCorruptRow = makeSignalRow({
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '3665.16 - 3665.16',
        entryMin: '3665.16',
        entryMax: '3665.16',
        tp1: '3667.72',
        tp1Num: '3667.72',
        exitPrice: '3667.72',
        status: 'tp1_reached',
        realizedPips: '2778.00',
        pnlUnit: null,
        closedAt: new Date(),
      });
      const corruptResolved = computeSignalLiveMetrics(staleCorruptRow, null, null);
      expect(corruptResolved.pipUnit).toBe('pips');
      expect(corruptResolved.realizedPips).toBe(25.6);
      expect(formatSignalPnlText(corruptResolved.realizedPips, 'XAU/USD', corruptResolved.pipUnit)).toBe(
        '+25.6 pips'
      );

      const pointsStoredRow = makeSignalRow({
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '3665.16 - 3665.16',
        entryMin: '3665.16',
        entryMax: '3665.16',
        tp1: '3667.72',
        tp1Num: '3667.72',
        exitPrice: null,
        status: 'tp1_reached',
        realizedPips: '256.00',
        pnlUnit: 'points',
        closedAt: new Date(),
      });
      const convertedResolved = computeSignalLiveMetrics(pointsStoredRow, null, null);
      expect(convertedResolved.pipUnit).toBe('pips');
      expect(convertedResolved.realizedPips).toBe(25.6);
    });
  });

  describe('2. Win Rate Formula & Weekly/Total P/L Separation', () => {
    it('computes WR = WIN / (WIN + LOSS) * 100 excluding BE, RUNNING, ACTIVE, and EXPIRED; enforces Mon 00:00 WIB weekly P/L and separates points vs pips', async () => {
      await db.delete(tradingSignals);

      const now = new Date();
      // Compute Monday 00:00 WIB (UTC+7)
      const wibMs = now.getTime() + 7 * 3600_000;
      const wibDate = new Date(wibMs);
      const dayIdx = (wibDate.getUTCDay() + 6) % 7;
      const monday00WibMs =
        Date.UTC(wibDate.getUTCFullYear(), wibDate.getUTCMonth(), wibDate.getUTCDate() - dayIdx, 0, 0, 0) -
        7 * 3600_000;

      const insideWeek = new Date(monday00WibMs + 3600_000); // Mon 01:00 WIB
      const prevWeek = new Date(monday00WibMs - 3600_000); // Sun 23:00 WIB (previous week)

      const seedRows: Array<typeof tradingSignals.$inferInsert> = [];

      // 6 WIN signals (3 XAU inside week +1140 pts each, 2 XAU prev week +1000 pts each, 1 EUR inside week +25 pips)
      for (let i = 0; i < 3; i++) {
        seedRows.push({
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '4000.00 - 4000.00',
          entryMin: '4000.00',
          entryMax: '4000.00',
          stopLoss: '3990.00',
          stopLossNum: '3990.00',
          tp1: '4011.40',
          tp1Num: '4011.40',
          riskReward: '1:1.14',
          timeframe: 'H1',
          strategyCode: 'trend_pullback',
          confluenceScore: 86,
          approvalStatus: 'approved',
          status: 'tp1_reached',
          realizedR: '1.1400',
          realizedPips: '1140.00',
          realizedPoints: '1140.00',
          pnlUnit: 'points',
          exitPrice: '4011.40',
          minMembershipTier: 'bronze',
          analysis: `XAU weekly win #${i + 1}`,
          publishedAt: new Date(insideWeek.getTime() - 1200_000),
          closedAt: new Date(insideWeek.getTime() + i * 60_000),
        });
      }
      for (let i = 0; i < 2; i++) {
        seedRows.push({
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '4000.00 - 4000.00',
          entryMin: '4000.00',
          entryMax: '4000.00',
          stopLoss: '3990.00',
          stopLossNum: '3990.00',
          tp1: '4010.00',
          tp1Num: '4010.00',
          riskReward: '1:1.0',
          timeframe: 'H1',
          strategyCode: 'trend_pullback',
          confluenceScore: 84,
          approvalStatus: 'approved',
          status: 'tp1_reached',
          realizedR: '1.0000',
          realizedPips: '1000.00',
          realizedPoints: '1000.00',
          pnlUnit: 'points',
          exitPrice: '4010.00',
          minMembershipTier: 'bronze',
          analysis: `XAU prev week win #${i + 1}`,
          publishedAt: new Date(prevWeek.getTime() - 1200_000),
          closedAt: new Date(prevWeek.getTime() - i * 60_000),
        });
      }
      seedRows.push({
        instrument: 'EUR/USD',
        direction: 'BUY',
        entryRange: '1.10000 - 1.10000',
        entryMin: '1.10000',
        entryMax: '1.10000',
        stopLoss: '1.09750',
        stopLossNum: '1.09750',
        tp1: '1.10250',
        tp1Num: '1.10250',
        riskReward: '1:1.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 85,
        approvalStatus: 'approved',
        status: 'tp1_reached',
        realizedR: '1.0000',
        realizedPips: '25.00',
        realizedPoints: '250.00',
        pnlUnit: 'pips',
        exitPrice: '1.10250',
        minMembershipTier: 'bronze',
        analysis: 'EUR weekly win',
        publishedAt: new Date(insideWeek.getTime() - 1200_000),
        closedAt: insideWeek,
      });

      // 6 LOSS signals (4 XAU inside week -350 pts each, 1 BTC prev week -500 pts, 1 EUR prev week -15 pips)
      for (let i = 0; i < 4; i++) {
        seedRows.push({
          instrument: 'XAU/USD',
          direction: 'SELL',
          entryRange: '4010.00 - 4010.00',
          entryMin: '4010.00',
          entryMax: '4010.00',
          stopLoss: '4013.50',
          stopLossNum: '4013.50',
          tp1: '4000.00',
          tp1Num: '4000.00',
          riskReward: '1:2.8',
          timeframe: 'H1',
          strategyCode: 'trend_pullback',
          confluenceScore: 80,
          approvalStatus: 'approved',
          status: 'sl_reached',
          realizedR: '-1.0000',
          realizedPips: '-350.00',
          realizedPoints: '-350.00',
          pnlUnit: 'points',
          exitPrice: '4013.50',
          minMembershipTier: 'bronze',
          analysis: `XAU weekly loss #${i + 1}`,
          publishedAt: new Date(insideWeek.getTime() - 1200_000),
          closedAt: new Date(insideWeek.getTime() + 180_000 + i * 60_000),
        });
      }
      seedRows.push({
        instrument: 'BTC/USD',
        direction: 'BUY',
        entryRange: '90000.00 - 90000.00',
        entryMin: '90000.00',
        entryMax: '90000.00',
        stopLoss: '89500.00',
        stopLossNum: '89500.00',
        tp1: '91000.00',
        tp1Num: '91000.00',
        riskReward: '1:2.0',
        timeframe: 'M30',
        strategyCode: 'trend_pullback',
        confluenceScore: 81,
        approvalStatus: 'approved',
        status: 'sl_reached',
        realizedR: '-1.0000',
        realizedPips: '-500.00',
        realizedPoints: '-500.00',
        pnlUnit: 'points',
        exitPrice: '89500.00',
        minMembershipTier: 'bronze',
        analysis: 'BTC prev week loss',
        publishedAt: new Date(prevWeek.getTime() - 1200_000),
        closedAt: prevWeek,
      });
      seedRows.push({
        instrument: 'EUR/USD',
        direction: 'BUY',
        entryRange: '1.10000 - 1.10000',
        entryMin: '1.10000',
        entryMax: '1.10000',
        stopLoss: '1.09850',
        stopLossNum: '1.09850',
        tp1: '1.10300',
        tp1Num: '1.10300',
        riskReward: '1:2.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 80,
        approvalStatus: 'approved',
        status: 'sl_reached',
        realizedR: '-1.0000',
        realizedPips: '-15.00',
        realizedPoints: '-150.00',
        pnlUnit: 'pips',
        exitPrice: '1.09850',
        minMembershipTier: 'bronze',
        analysis: 'EUR prev week loss',
        publishedAt: new Date(prevWeek.getTime() - 1200_000),
        closedAt: prevWeek,
      });

      // 1 BE (must contribute 0 P/L and NOT enter WR denominator)
      seedRows.push({
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '4000.00 - 4000.00',
        entryMin: '4000.00',
        entryMax: '4000.00',
        stopLoss: '3990.00',
        stopLossNum: '3990.00',
        tp1: '4015.00',
        tp1Num: '4015.00',
        riskReward: '1:1.5',
        timeframe: 'H1',
        strategyCode: 'trend_pullback',
        confluenceScore: 83,
        approvalStatus: 'approved',
        status: 'break_even',
        realizedR: '0.0000',
        realizedPips: '0.00',
        realizedPoints: '0.00',
        pnlUnit: 'points',
        exitPrice: '4000.00',
        minMembershipTier: 'bronze',
        analysis: 'XAU break even',
        publishedAt: new Date(insideWeek.getTime() - 1200_000),
        closedAt: insideWeek,
      });

      // 2 ACTIVE / RUNNING (must NOT enter WR denominator or realized P/L)
      seedRows.push({
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '4020.00 - 4020.00',
        entryMin: '4020.00',
        entryMax: '4020.00',
        stopLoss: '4010.00',
        stopLossNum: '4010.00',
        tp1: '4040.00',
        tp1Num: '4040.00',
        riskReward: '1:2.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 87,
        approvalStatus: 'approved',
        status: 'active',
        minMembershipTier: 'bronze',
        analysis: 'Active XAU',
        publishedAt: now,
        expiresAt: new Date(now.getTime() + 6 * 3600_000),
      });
      seedRows.push({
        instrument: 'BTC/USD',
        direction: 'SELL',
        entryRange: '92000.00 - 92000.00',
        entryMin: '92000.00',
        entryMax: '92000.00',
        stopLoss: '92500.00',
        stopLossNum: '92500.00',
        tp1: '91000.00',
        tp1Num: '91000.00',
        riskReward: '1:2.0',
        timeframe: 'M30',
        strategyCode: 'trend_pullback',
        confluenceScore: 85,
        approvalStatus: 'approved',
        status: 'be_active',
        minMembershipTier: 'bronze',
        analysis: 'Running BE Active BTC',
        publishedAt: now,
        expiresAt: new Date(now.getTime() + 6 * 3600_000),
      });

      // 2 EXPIRED without final outcome (must NOT enter WR denominator or P/L)
      for (let i = 0; i < 2; i++) {
        seedRows.push({
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '4005.00 - 4005.00',
          entryMin: '4005.00',
          entryMax: '4005.00',
          stopLoss: '3995.00',
          stopLossNum: '3995.00',
          tp1: '4020.00',
          tp1Num: '4020.00',
          riskReward: '1:1.5',
          timeframe: 'H1',
          strategyCode: 'trend_pullback',
          confluenceScore: 80,
          approvalStatus: 'approved',
          status: 'expired',
          minMembershipTier: 'bronze',
          analysis: `Expired #${i + 1}`,
          publishedAt: new Date(insideWeek.getTime() - 1200_000),
          closedAt: insideWeek,
        });
      }

      await db.insert(tradingSignals).values(seedRows);

      const perf = await getSignalPerformanceMetrics();

      // 6 WIN, 6 LOSS, 1 BE, 2 RUNNING/ACTIVE, 2 EXPIRED -> WR MUST equal 50% (6 / 12 * 100)
      expect(perf.summary.wins).toBe(6);
      expect(perf.summary.losses).toBe(6);
      expect(perf.summary.breakEvenCount).toBe(1);
      expect(perf.summary.activeCount).toBe(2);
      expect(perf.summary.winRatePct).toBe(50);

      // XAU/USD Weekly = (3 * 114.0) - (4 * 35.0) + 0 = 342.0 - 140.0 = +202.0 pips
      // XAU/USD Total  = 202.0 + (2 * 100.0) = +402.0 pips
      // (Note: seeded with points=1140/350/1000 and pnlUnit='points'; computeSignalLiveMetrics converts cleanly to pips!)
      const xau = perf.byPair.find((r) => r.pair === 'XAU/USD');
      expect(xau).toBeTruthy();
      expect(xau!.pipUnit).toBe('pips');
      expect(xau!.weeklyRealizedPips).toBe(202);
      expect(xau!.totalRealizedPips).toBe(402);

      // BTC/USD Weekly = 0 points (only prev week loss + active), Total = -500 points (separate from XAU/Forex pips)
      const btc = perf.byPair.find((r) => r.pair === 'BTC/USD');
      expect(btc).toBeTruthy();
      expect(btc!.pipUnit).toBe('points');
      expect(btc!.weeklyRealizedPips).toBe(0);
      expect(btc!.totalRealizedPips).toBe(-500);

      // EUR/USD Weekly = +25 pips, Total = 25 - 15 = +10 pips
      const eur = perf.byPair.find((r) => r.pair === 'EUR/USD');
      expect(eur).toBeTruthy();
      expect(eur!.pipUnit).toBe('pips');
      expect(eur!.weeklyRealizedPips).toBe(25);
      expect(eur!.totalRealizedPips).toBe(10);

      // Separate unit buckets: pips (XAU + EUR) NEVER summed with points (BTC)
      const wkPoints = perf.weeklyByUnit.find((u) => u.unit === 'points');
      const wkPips = perf.weeklyByUnit.find((u) => u.unit === 'pips');
      expect(wkPoints?.value).toBe(0); // BTC weekly only
      expect(wkPips?.value).toBe(227); // XAU 202 + EUR 25

      const totPoints = perf.totalByUnit.find((u) => u.unit === 'points');
      const totPips = perf.totalByUnit.find((u) => u.unit === 'pips');
      expect(totPoints?.value).toBe(-500); // BTC -500 only
      expect(totPips?.value).toBe(412); // XAU 402 + EUR 10
    });
  });

  describe('3. Historical Signal Backward Compatibility Audit', () => {
    it('identifies legacy XAU realizedPips=1140 (points) vs realizedPips=114 (pips) without overwriting ambiguous stored numbers', async () => {
      await db.delete(tradingSignals);
      await db.delete(appSettings).where(eq(appSettings.key, 'signal_units_audit_v1_done'));

      const closedAt = new Date();
      const [legacyPointsRow, legacyPipsRow, ambiguousRow] = await db
        .insert(tradingSignals)
        .values([
          {
            instrument: 'XAU/USD',
            direction: 'BUY',
            entryRange: '4000.00 - 4000.00',
            entryMin: '4000.00',
            entryMax: '4000.00',
            stopLoss: '3990.00',
            stopLossNum: '3990.00',
            tp1: '4011.40',
            tp1Num: '4011.40',
            riskReward: '1:1.14',
            timeframe: 'H1',
            strategyCode: 'trend_pullback',
            confluenceScore: 85,
            approvalStatus: 'approved',
            status: 'tp1_reached',
            realizedR: '1.1400',
            realizedPips: '1140.00',
            pnlUnit: null,
            minMembershipTier: 'bronze',
            analysis: 'Legacy points-stored XAU row',
            publishedAt: new Date(closedAt.getTime() - 1000_000),
            closedAt,
          },
          {
            instrument: 'XAU/USD',
            direction: 'BUY',
            entryRange: '4000.00 - 4000.00',
            entryMin: '4000.00',
            entryMax: '4000.00',
            stopLoss: '3990.00',
            stopLossNum: '3990.00',
            tp1: '4011.40',
            tp1Num: '4011.40',
            riskReward: '1:1.14',
            timeframe: 'H1',
            strategyCode: 'trend_pullback',
            confluenceScore: 85,
            approvalStatus: 'approved',
            status: 'tp1_reached',
            realizedR: '1.1400',
            realizedPips: '114.00',
            pnlUnit: null,
            minMembershipTier: 'bronze',
            analysis: 'Legacy pips-stored XAU row',
            publishedAt: new Date(closedAt.getTime() - 1000_000),
            closedAt,
          },
          {
            instrument: 'XAU/USD',
            direction: 'BUY',
            entryRange: '4000.00 - 4000.00',
            entryMin: '4000.00',
            entryMax: '4000.00',
            stopLoss: '3990.00',
            stopLossNum: '3990.00',
            tp1: '4011.40',
            tp1Num: '4011.40',
            riskReward: '1:1.14',
            timeframe: 'H1',
            strategyCode: 'trend_pullback',
            confluenceScore: 85,
            approvalStatus: 'approved',
            status: 'tp1_reached',
            realizedR: '1.1400',
            realizedPips: '555.00',
            pnlUnit: null,
            minMembershipTier: 'bronze',
            analysis: 'Ambiguous custom stored row',
            publishedAt: new Date(closedAt.getTime() - 1000_000),
            closedAt,
          },
        ])
        .returning();

      // Pre-audit live metric detection converts legacy points-stored row to pips display safely (1140 pts -> 114 pips)
      const prePoints = computeSignalLiveMetrics(legacyPointsRow, null, null);
      expect(prePoints.pipUnit).toBe('pips');
      expect(prePoints.realizedPips).toBe(114);
      expect(prePoints.realizedPoints).toBe(1140);
      expect(prePoints.realizedPipsEquivalent).toBeNull();

      const prePips = computeSignalLiveMetrics(legacyPipsRow, null, null);
      expect(prePips.pipUnit).toBe('pips');
      expect(prePips.realizedPips).toBe(114);

      // Run idempotent bootstrapDatabase audit
      await bootstrapDatabase();

      const [afterPoints] = await db
        .select()
        .from(tradingSignals)
        .where(eq(tradingSignals.id, legacyPointsRow.id));
      const [afterPips] = await db
        .select()
        .from(tradingSignals)
        .where(eq(tradingSignals.id, legacyPipsRow.id));
      const [afterAmbiguous] = await db
        .select()
        .from(tradingSignals)
        .where(eq(tradingSignals.id, ambiguousRow.id));

      // Historical DB value preserved safely with pnlUnit='points', while runtime API converts to +114.0 pips
      expect(afterPoints.pnlUnit).toBe('points');
      expect(Number(afterPoints.realizedPoints)).toBe(1140);
      expect(Number(afterPoints.realizedPips)).toBe(1140);
      expect(Number(afterPoints.exitPrice)).toBeCloseTo(4011.4, 2);

      expect(afterPips.pnlUnit).toBe('pips');
      expect(Number(afterPips.realizedPips)).toBe(114); // never silently multiplied or divided
      expect(Number(afterPips.realizedPoints)).toBe(1140);

      // Ambiguous row must NOT be blindly overwritten in DB!
      expect(afterAmbiguous.pnlUnit).toBeNull();
      expect(Number(afterAmbiguous.realizedPips)).toBe(555);

      const auditRows = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'signal_units_audited'));
      expect(auditRows.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('4. Backend API Filtering (/api/signals bucket, outcome, instrument, timeframe)', () => {
    it('filters active, history, win, loss, and be cleanly from Express routes', async () => {
      await db.delete(tradingSignals);
      const now = new Date();

      await db.insert(tradingSignals).values([
        {
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '4000.00 - 4000.00',
          entryMin: '4000.00',
          entryMax: '4000.00',
          stopLoss: '3990.00',
          stopLossNum: '3990.00',
          tp1: '4015.00',
          tp1Num: '4015.00',
          riskReward: '1:1.5',
          timeframe: 'H1',
          strategyCode: 'trend_pullback',
          confluenceScore: 86,
          approvalStatus: 'approved',
          status: 'active',
          minMembershipTier: 'bronze',
          analysis: 'Active signal filter test',
          publishedAt: now,
          expiresAt: new Date(now.getTime() + 6 * 3600_000),
        },
        {
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '4000.00 - 4000.00',
          entryMin: '4000.00',
          entryMax: '4000.00',
          stopLoss: '3990.00',
          stopLossNum: '3990.00',
          tp1: '4011.40',
          tp1Num: '4011.40',
          riskReward: '1:1.14',
          timeframe: 'H1',
          strategyCode: 'trend_pullback',
          confluenceScore: 85,
          approvalStatus: 'approved',
          status: 'tp1_reached',
          realizedR: '1.1400',
          realizedPips: '1140.00',
          realizedPoints: '1140.00',
          pnlUnit: 'points',
          exitPrice: '4011.40',
          minMembershipTier: 'bronze',
          analysis: 'Win signal filter test',
          publishedAt: new Date(now.getTime() - 3600_000),
          closedAt: new Date(now.getTime() - 1800_000),
        },
        {
          instrument: 'BTC/USD',
          direction: 'SELL',
          entryRange: '90000.00 - 90000.00',
          entryMin: '90000.00',
          entryMax: '90000.00',
          stopLoss: '90350.00',
          stopLossNum: '90350.00',
          tp1: '89300.00',
          tp1Num: '89300.00',
          riskReward: '1:2.0',
          timeframe: 'M15',
          strategyCode: 'trend_pullback',
          confluenceScore: 83,
          approvalStatus: 'approved',
          status: 'sl_reached',
          realizedR: '-1.0000',
          realizedPips: '-350.00',
          realizedPoints: '-350.00',
          pnlUnit: 'points',
          exitPrice: '90350.00',
          minMembershipTier: 'bronze',
          analysis: 'Loss signal filter test',
          publishedAt: new Date(now.getTime() - 7200_000),
          closedAt: new Date(now.getTime() - 5400_000),
        },
        {
          instrument: 'XAU/USD',
          direction: 'BUY',
          entryRange: '3995.00 - 3995.00',
          entryMin: '3995.00',
          entryMax: '3995.00',
          stopLoss: '3985.00',
          stopLossNum: '3985.00',
          tp1: '4010.00',
          tp1Num: '4010.00',
          riskReward: '1:1.5',
          timeframe: 'H1',
          strategyCode: 'trend_pullback',
          confluenceScore: 84,
          approvalStatus: 'approved',
          status: 'break_even',
          realizedR: '0.0000',
          realizedPips: '0.00',
          realizedPoints: '0.00',
          pnlUnit: 'points',
          exitPrice: '3995.00',
          minMembershipTier: 'bronze',
          analysis: 'BE signal filter test',
          publishedAt: new Date(now.getTime() - 10_800_000),
          closedAt: new Date(now.getTime() - 9000_000),
        },
      ]);

      const { user: u } = await upsertTelegramUser({
        id: '9988776655',
        first_name: 'SignalTester',
        username: 'signal_tester',
      });
      const [plat] = await db
        .select()
        .from(memberships)
        .where(eq(memberships.tier, 'platinum'))
        .limit(1);
      await db
        .update(users)
        .set({
          membershipId: plat?.id ?? null,
          membershipActivatedAt: new Date(now.getTime() - 86400_000),
          membershipExpiresAt: new Date(now.getTime() + 30 * 86400_000),
          vipOverrideManual: true,
          ibStatus: 'verified',
        })
        .where(eq(users.id, u.id));

      const rawToken = signSessionToken({
        kind: 'user',
        userId: u.id,
        telegramId: '9988776655',
      });
      await db.insert(userSessions).values({
        userId: u.id,
        tokenHash: hashToken(rawToken),
        authSource: 'telegram',
        expiresAt: new Date(now.getTime() + 86400_000),
      });

      const app = createExpressApp();
      const server = await new Promise<import('node:http').Server>((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port = (server.address() as import('node:net').AddressInfo).port;

      try {
        const getBucket = async (qs: string) => {
          const res = await fetch(`http://127.0.0.1:${port}/api/signals${qs}`, {
            headers: { Authorization: `Bearer ${rawToken}` },
          });
          expect(res.status).toBe(200);
          return (await res.json()) as { signals: TradingSignalItem[] };
        };

        const allRes = await getBucket('?bucket=all');
        expect(allRes.signals.length).toBe(4);

        const activeRes = await getBucket('?bucket=active');
        expect(activeRes.signals.length).toBe(1);
        expect(activeRes.signals[0].status).toBe('active');

        const historyRes = await getBucket('?bucket=history');
        expect(historyRes.signals.length).toBe(3);

        const winRes = await getBucket('?bucket=win');
        expect(winRes.signals.length).toBe(1);
        expect(winRes.signals[0].pipUnit).toBe('pips');
        expect(winRes.signals[0].realizedPips).toBe(114);

        const lossRes = await getBucket('?bucket=loss&instrument=BTC/USD');
        expect(lossRes.signals.length).toBe(1);
        expect(lossRes.signals[0].pipUnit).toBe('points');
        expect(lossRes.signals[0].realizedPips).toBe(-350);

        const beRes = await getBucket('?bucket=be');
        expect(beRes.signals.length).toBe(1);
        expect(beRes.signals[0].status).toBe('break_even');
        expect(beRes.signals[0].pipUnit).toBe('pips');
        expect(beRes.signals[0].realizedPips).toBe(0);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe('5. Frontend Signal Component Output & Modal Chart Render Fix', () => {
    it('renders +25.6 pips, +114.0 pips, -35.0 pips, 0.0 pips for XAU/USD, points separately for BTC/USD, 50.0% WR, and Unavailable states cleanly', () => {
      const pnlMandatoryHtml = renderToStaticMarkup(
        React.createElement(SignalPnlDisplay, {
          value: 25.6,
          instrument: 'XAU/USD',
          pipUnit: 'pips',
        })
      );
      expect(pnlMandatoryHtml).toContain('+25.6 pips');
      expect(pnlMandatoryHtml).not.toContain('points');

      const pnlBuyHtml = renderToStaticMarkup(
        React.createElement(SignalPnlDisplay, {
          value: 114,
          instrument: 'XAU/USD',
          pipUnit: 'pips',
        })
      );
      expect(pnlBuyHtml).toContain('+114.0 pips');
      expect(pnlBuyHtml).not.toContain('points');

      const pnlLossHtml = renderToStaticMarkup(
        React.createElement(SignalPnlDisplay, {
          value: -35,
          instrument: 'XAU/USD',
          pipUnit: 'pips',
        })
      );
      expect(pnlLossHtml).toContain('-35.0 pips');

      const pnlBeHtml = renderToStaticMarkup(
        React.createElement(SignalPnlDisplay, {
          value: 0,
          instrument: 'XAU/USD',
          pipUnit: 'pips',
        })
      );
      expect(pnlBeHtml).toContain('0.0 pips');

      const pnlBtcHtml = renderToStaticMarkup(
        React.createElement(SignalPnlDisplay, {
          value: 500,
          instrument: 'BTC/USD',
          pipUnit: 'points',
        })
      );
      expect(pnlBtcHtml).toContain('+500 points');

      const pnlUnavailHtml = renderToStaticMarkup(
        React.createElement(SignalPnlDisplay, {
          value: null,
          instrument: 'XAU/USD',
          pipUnit: 'pips',
        })
      );
      expect(pnlUnavailHtml).toContain('Unavailable');

      const perfPayload: PerformanceStatsPayload = {
        summary: {
          totalSignals: 17,
          closedCount: 15,
          activeCount: 2,
          wins: 6,
          losses: 6,
          breakEvenCount: 1,
          expiredCount: 2,
          uncertainCount: 0,
          winRatePct: 50,
          tp1HitRatePct: 60,
          tp2HitRatePct: 30,
          tp3HitRatePct: 10,
          avgRealizedR: 0.2,
          expectancyR: 0.2,
          profitFactor: 1.45,
          maxDrawdownR: 1.5,
          weeklyWins: 3,
          weeklyLosses: 4,
          weeklyBreakEvenCount: 1,
        },
        weeklyByUnit: [{ unit: 'pips', label: 'pips', value: 114, available: true, pairs: ['XAU/USD'] }],
        totalByUnit: [{ unit: 'pips', label: 'pips', value: 214, available: true, pairs: ['XAU/USD'] }],
        byPair: [
          {
            pair: 'XAU/USD',
            total: 10,
            closed: 8,
            active: 1,
            wins: 4,
            losses: 3,
            breakEvens: 1,
            weeklyWins: 2,
            weeklyLosses: 1,
            weeklyBreakEvens: 1,
            winRatePct: 57.14,
            netR: 2.1,
            avgR: 0.3,
            weeklyRealizedPips: 114,
            totalRealizedPips: 214,
            netRealizedPips: 214,
            pipUnit: 'pips',
            profitFactor: 1.8,
          },
        ],
        byTimeframe: [],
        signals: [],
      };

      const summaryHtml = renderToStaticMarkup(
        React.createElement(SignalSummaryCards, {
          perf: perfPayload,
          activeCountFallback: 2,
          lang: 'id',
        })
      );
      expect(summaryHtml).toContain('50.0%');
      expect(summaryHtml).toContain('6W · 6L · 1 BE');
      expect(summaryHtml).toContain('+114.0 pips');
      expect(summaryHtml).toContain('+214.0 pips');
      expect(summaryHtml).toContain('Sen 00:00 WIB');

      const activeSig: TradingSignalItem = {
        id: 101,
        instrument: 'XAU/USD',
        direction: 'BUY',
        entryRange: '3665.16 - 3665.16',
        stopLoss: '3655.00',
        tp1: '3667.72',
        tp2: '3675.00',
        tp3: '3685.00',
        riskReward: '1:2.0',
        timeframe: 'H1',
        analysis: 'Bullish breakout',
        status: 'active',
        publishedAt: new Date().toISOString(),
        pipUnit: 'pips',
        runningPips: 25.6,
        runningPipsEquivalent: null,
        runningPnlPct: 0.07,
        currentPrice: '3667.72',
        decimals: 2,
      };
      const activeHtml = renderToStaticMarkup(
        React.createElement(ActiveSignalCard, {
          signal: activeSig,
          lang: 'id',
          onSelect: () => {},
        })
      );
      expect(activeHtml).toContain('XAU/USD');
      expect(activeHtml).toContain('+25.6 pips');
      expect(activeHtml).not.toContain('points');

      const historySignals: TradingSignalItem[] = [
        {
          ...activeSig,
          id: 102,
          status: 'sl_reached',
          closedAt: new Date().toISOString(),
          realizedPips: -35,
          exitPriceUsed: 3661.66,
        },
        {
          ...activeSig,
          id: 103,
          status: 'break_even',
          closedAt: new Date().toISOString(),
          realizedPips: 0,
          exitPriceUsed: 3665.16,
        },
      ];
      const historyHtml = renderToStaticMarkup(
        React.createElement(SignalHistoryList, {
          signals: historySignals,
          lang: 'en',
          onSelect: () => {},
        })
      );
      expect(historyHtml).toContain('-35.0 pips');
      expect(historyHtml).toContain('0.0 pips');
    });

    it('implements immediate modal chart layout sync & resize handling in TradingChart.tsx and SignalDetailModal.tsx', () => {
      const chartSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/TradingChart.tsx'), 'utf8');
      expect(chartSrc).toContain('ResizeObserver');
      expect(chartSrc).toContain('requestAnimationFrame');
      expect(chartSrc).toContain('chart.resize(');
      expect(chartSrc).toContain('fitContent()');

      const modalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/signals/SignalDetailModal.tsx'),
        'utf8'
      );
      expect(modalSrc).toContain('TradingChart');
      expect(modalSrc).toContain('detail.loading');
    });
  });
});
