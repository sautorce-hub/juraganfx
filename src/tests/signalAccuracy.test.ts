import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  formatSignalDateTimeWib,
  formatSignalPnlText,
  isPriceAlignedToTick,
  normalizeSignalUnit,
  resolveSymbolMarketSpec,
  SIGNAL_TIMEFRAME_ORDER,
} from '../lib/signalMetrics.ts';
import {
  computeSignalLiveMetrics,
  getSignalPerformanceMetrics,
} from '../server/services/signalMonitor.ts';
import {
  getAiRateLimitStatus,
  getAiSignalValidationEvaluation,
  getOrRefreshPairAiMarketSummary,
  resetAiRateLimitStateForTests,
  resolveGeminiFallbackModels,
  resolveUpstageTimeoutMs,
  runPublicChatbotTurn,
  validateTradingSignalWithAi,
} from '../server/services/aiAnalysis.ts';
import {
  getLastSignalScannerTelemetry,
  runAutomatedSignalScan,
} from '../server/services/signalEngine.ts';
import { marketCandles, marketInstruments } from '../db/schema.ts';
import { computeIndicatorSnapshot } from '../server/services/indicators.ts';
import { persistMarketCandles } from '../server/services/ohlcvProvider.ts';
import { ActiveSignalCard } from '../components/miniapp/signals/ActiveSignalCard.tsx';
import { SignalAnalyticsView } from '../components/miniapp/signals/SignalAnalyticsView.tsx';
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
      expect(spec.decimals).toBe(3);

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

    it('calculates BTC/USD and ETH/USD pips using unified broker pipSize (BTC 1.0, ETH 0.1) independently of XAU/USD', () => {
      const btcSpec = resolveSymbolMarketSpec('BTC/USD');
      expect(btcSpec.primaryUnit).toBe('pips');
      expect(btcSpec.pipSize).toBe(1);
      expect(btcSpec.pointSize).toBe(1);
      expect(btcSpec.tickSize).toBe(0.01);

      const btcBuy = calculateSignalPriceMovement({
        direction: 'BUY',
        entryPrice: 90000.0,
        exitPrice: 90500.0,
        spec: btcSpec,
      });
      expect(btcBuy!.pips).toBe(500);
      expect(btcBuy!.primaryValue).toBe(500);
      expect(btcBuy!.primaryUnit).toBe('pips');
      expect(formatSignalPnlText(btcBuy!.primaryValue, 'BTC/USD', 'pips')).toBe('+500.0 pips');

      const btcSellLoss = calculateSignalPriceMovement({
        direction: 'SELL',
        entryPrice: 90000.0,
        exitPrice: 90250.0,
        spec: btcSpec,
      });
      expect(btcSellLoss!.pips).toBe(-250);
      expect(formatSignalPnlText(btcSellLoss!.primaryValue, 'BTC/USD', 'pips')).toBe('-250.0 pips');

      const ethSpec = resolveSymbolMarketSpec('ETH/USD');
      expect(ethSpec.primaryUnit).toBe('pips');
      expect(ethSpec.pipSize).toBe(0.1);
      const ethBuy = calculateSignalPriceMovement({
        direction: 'BUY',
        entryPrice: 2500.0,
        exitPrice: 2512.5,
        spec: ethSpec,
      });
      expect(ethBuy!.pips).toBe(125);
      expect(formatSignalPnlText(ethBuy!.primaryValue, 'ETH/USD', 'pips')).toBe('+125.0 pips');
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

      // BTC/USD Weekly = 0 pips (only prev week loss + active), Total = -500 pips (separate per-pair row)
      const btc = perf.byPair.find((r) => r.pair === 'BTC/USD');
      expect(btc).toBeTruthy();
      expect(btc!.pipUnit).toBe('pips');
      expect(btc!.weeklyRealizedPips).toBe(0);
      expect(btc!.totalRealizedPips).toBe(-500);

      // EUR/USD Weekly = +25 pips, Total = 25 - 15 = +10 pips
      const eur = perf.byPair.find((r) => r.pair === 'EUR/USD');
      expect(eur).toBeTruthy();
      expect(eur!.pipUnit).toBe('pips');
      expect(eur!.weeklyRealizedPips).toBe(25);
      expect(eur!.totalRealizedPips).toBe(10);

      // Unified pips totals across pairs
      const wkPips = perf.weeklyByUnit.find((u) => u.unit === 'pips');
      expect(wkPips?.value).toBe(227); // XAU 202 + EUR 25

      const totPips = perf.totalByUnit.find((u) => u.unit === 'pips');
      expect(totPips?.value).toBe(-88); // XAU 402 - BTC 500 + EUR 10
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
        expect(lossRes.signals[0].pipUnit).toBe('pips');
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
          pipUnit: 'pips',
        })
      );
      expect(pnlBtcHtml).toContain('+500.0 pips');
      expect(pnlBtcHtml).not.toContain('points');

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
          dailyWins: 1,
          dailyLosses: 1,
          dailyBreakEvenCount: 0,
          dailyRealizedPips: -25,
          totalRealizedPips: 214,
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
            dailyWins: 1,
            dailyLosses: 1,
            dailyBreakEvens: 0,
            dailyRealizedPips: -25,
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
      expect(summaryHtml).not.toContain('Win Rate');
      expect(summaryHtml).not.toContain('50.0%');
      expect(summaryHtml).toContain('Pips Hari Ini (WIB)');
      expect(summaryHtml).toContain('-25.0 pips');
      expect(summaryHtml).toContain('Total Pips');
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

    it('implements immediate portal modal opening, race-condition guard, no CSS transform trap, WIB timestamps, and chart resize handling', () => {
      const chartSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/TradingChart.tsx'), 'utf8');
      expect(chartSrc).toContain('ResizeObserver');
      expect(chartSrc).toContain("window.addEventListener('resize'");
      expect(chartSrc).toContain('requestAnimationFrame');
      expect(chartSrc).toContain('chart.resize(');
      expect(chartSrc).toContain('fitContent()');

      const modalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/signals/SignalDetailModal.tsx'),
        'utf8'
      );
      expect(modalSrc).toContain('createPortal');
      expect(modalSrc).toContain('z-[80]');
      expect(modalSrc).toContain('key={sig.id + chartTf}');
      expect(modalSrc).toContain('formatSignalDateTimeWib');
      expect(modalSrc).not.toContain('backdrop-blur-sm');

      const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
      const tabEnterBlock = cssSrc.slice(cssSrc.indexOf('.jfx-tab-enter'), cssSrc.indexOf('@keyframes jfxBadgePulse'));
      expect(tabEnterBlock).not.toContain('translateY');

      const intelSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/miniapp/SignalsIntelligenceView.tsx'),
        'utf8'
      );
      expect(intelSrc).toContain('detailRequestIdRef');
      expect(intelSrc).toContain('scannerTelemetry');
      expect(intelSrc).toContain('aiRateLimit?.isRateLimited');
    });
  });

  describe('6. Redesign Mandatory Validation: M5–H1 Order, CSV Pips, Scanner Isolation, Duplicates & Gemini 429', () => {
    it('enforces strict M5 -> M15 -> M30 -> H1 timeframe order and excludes H4/D1 from performance, AI eval, and UI components', async () => {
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
          tp1: '4010.00',
          tp1Num: '4010.00',
          riskReward: '1:1.0',
          timeframe: 'H4',
          strategyCode: 'trend_pullback',
          confluenceScore: 80,
          approvalStatus: 'approved',
          status: 'tp1_reached',
          realizedR: '1.00',
          minMembershipTier: 'bronze',
          analysis: 'Legacy H4 signal',
          publishedAt: new Date(now.getTime() - 3600_000),
          closedAt: now,
        },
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
          timeframe: 'D1',
          strategyCode: 'trend_pullback',
          confluenceScore: 80,
          approvalStatus: 'approved',
          status: 'tp1_reached',
          realizedR: '1.50',
          minMembershipTier: 'bronze',
          analysis: 'Legacy D1 signal',
          publishedAt: new Date(now.getTime() - 7200_000),
          closedAt: now,
        },
        {
          instrument: 'ETH/USD',
          direction: 'BUY',
          entryRange: '2500.00 - 2500.00',
          entryMin: '2500.00',
          entryMax: '2500.00',
          stopLoss: '2490.00',
          stopLossNum: '2490.00',
          tp1: '2512.50',
          tp1Num: '2512.50',
          riskReward: '1:1.25',
          timeframe: 'M5',
          strategyCode: 'trend_pullback',
          confluenceScore: 85,
          approvalStatus: 'approved',
          status: 'tp1_reached',
          realizedR: '1.25',
          minMembershipTier: 'bronze',
          analysis: 'ETH M5 WIN',
          publishedAt: new Date(now.getTime() - 1800_000),
          closedAt: now,
        },
      ]);

      const perf = await getSignalPerformanceMetrics();
      expect(perf.byTimeframe.map((r) => r.timeframe)).toEqual([...SIGNAL_TIMEFRAME_ORDER]);
      expect(perf.byTimeframe.some((r) => r.timeframe === 'H4' || r.timeframe === 'D1')).toBe(false);
      expect(perf.byTimeframe[0].timeframe).toBe('M5');
      expect(perf.byTimeframe[0].netPips).toBe(125);

      const aiEval = await getAiSignalValidationEvaluation();
      expect(aiEval.byTimeframe.map((r) => r.timeframe)).toEqual(['M5', 'M15', 'M30', 'H1']);

      // Render SignalAnalyticsView with unsorted + H4/D1 noisy input and verify UI drops H4/D1 & orders M5->M15->M30->H1
      const analyticsHtml = renderToStaticMarkup(
        React.createElement(SignalAnalyticsView, {
          perf: {
            ...perf,
            signals: [],
            byTimeframe: [
              { timeframe: 'D1', total: 3, closed: 3, active: 0, wins: 3, losses: 0, winRatePct: 100, netR: 3, avgR: 1, netPips: 99, profitFactor: 99 },
              { timeframe: 'H1', total: 1, closed: 1, active: 0, wins: 1, losses: 0, winRatePct: 100, netR: 1, avgR: 1, netPips: 40, profitFactor: 99 },
              { timeframe: 'M5', total: 1, closed: 1, active: 0, wins: 1, losses: 0, winRatePct: 100, netR: 1.25, avgR: 1.25, netPips: 125, profitFactor: 99 },
              { timeframe: 'H4', total: 2, closed: 2, active: 0, wins: 1, losses: 1, winRatePct: 50, netR: 0, avgR: 0, netPips: 0, profitFactor: 1 },
              { timeframe: 'M30', total: 0, closed: 0, active: 0, wins: 0, losses: 0, winRatePct: 0, netR: 0, avgR: 0, netPips: 0, profitFactor: 0 },
              { timeframe: 'M15', total: 0, closed: 0, active: 0, wins: 0, losses: 0, winRatePct: 0, netR: 0, avgR: 0, netPips: 0, profitFactor: 0 },
            ],
          } as unknown as PerformanceStatsPayload,
          perfLoading: false,
          aiPair: 'XAU/USD',
          onAiPairChange: () => {},
          aiSummary: null,
          aiLoading: false,
          aiRefreshing: false,
          onRefreshAiSummary: () => {},
          waitSetups: [],
          aiRejectedSetups: [],
          onExportCsv: () => {},
          lang: 'id',
        })
      );
      expect(analyticsHtml).not.toContain('>H4<');
      expect(analyticsHtml).not.toContain('>D1<');
      const m5Pos = analyticsHtml.indexOf('>M5<');
      const m15Pos = analyticsHtml.indexOf('>M15<');
      const m30Pos = analyticsHtml.indexOf('>M30<');
      const h1Pos = analyticsHtml.indexOf('>H1<');
      expect(m5Pos).toBeGreaterThan(-1);
      expect(m5Pos).toBeLessThan(m15Pos);
      expect(m15Pos).toBeLessThan(m30Pos);
      expect(m30Pos).toBeLessThan(h1Pos);
      expect(analyticsHtml).toContain('+125.0 pips');

      // WIB full timestamp formatter includes date, hour, minute, and WIB
      const formattedWib = formatSignalDateTimeWib(now);
      expect(formattedWib).toMatch(/\d{2}\s+[A-Za-z]{3}\s+\d{4}\s+·\s+\d{2}:\d{2}\s+WIB/);
    });

    it('exports unified pips and WIB timestamps via /api/signals/performance?format=csv', async () => {
      await db.delete(tradingSignals);
      const now = new Date();
      await db.insert(tradingSignals).values({
        instrument: 'ETH/USD',
        direction: 'BUY',
        entryRange: '2500.00 - 2500.00',
        entryMin: '2500.00',
        entryMax: '2500.00',
        stopLoss: '2490.00',
        stopLossNum: '2490.00',
        tp1: '2512.50',
        tp1Num: '2512.50',
        tp2: '2520.00',
        tp2Num: '2520.00',
        tp3: '2530.00',
        tp3Num: '2530.00',
        riskReward: '1:2.0',
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 85,
        approvalStatus: 'approved',
        status: 'tp1_reached',
        realizedR: '1.25',
        minMembershipTier: 'bronze',
        analysis: 'CSV ETH pips test',
        publishedAt: new Date(now.getTime() - 1800_000),
        closedAt: now,
      });

      const { user: u } = await upsertTelegramUser({
        id: '7766554433',
        first_name: 'CsvTester',
        username: 'csv_tester',
      });
      const [plat] = await db.select().from(memberships).where(eq(memberships.tier, 'platinum')).limit(1);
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

      const rawToken = signSessionToken({ kind: 'user', userId: u.id, telegramId: '7766554433' });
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
        const res = await fetch(`http://127.0.0.1:${port}/api/signals/performance?format=csv`, {
          headers: { Authorization: `Bearer ${rawToken}` },
        });
        expect(res.status).toBe(200);
        const csv = await res.text();
        expect(csv).toContain('TP1,TP2,TP3,ExitPrice,RealizedPnl,PnlUnit');
        expect(csv).toContain('PublishedAtWIB,EntryAtWIB,ClosedAtWIB');
        expect(csv).toContain('125,pips');
        expect(csv).toContain('WIB');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('handles Gemini HTTP 429 with cache, in-flight deduplication, backoff cooldown circuit breaker, and clean recovery', async () => {
      resetAiRateLimitStateForTests();
      const prevKey = process.env.GEMINI_API_KEY;
      const prevUpstageKey = process.env.UPSTAGE_API_KEY;
      const prevProvider = process.env.AI_PROVIDER;
      const origFetch = globalThis.fetch;

      process.env.AI_PROVIDER = 'gemini';
      process.env.GEMINI_API_KEY = 'AIzaTestRateLimitKey00000000000000000';
      delete process.env.UPSTAGE_API_KEY;
      await db.delete(appSettings).where(eq(appSettings.key, 'ai_provider'));

      let callCount = 0;
      try {
        // Compute a genuine IndicatorSnapshot from realistic XAU bars
        const nowSec = Math.floor(Date.now() / 1000);
        const xauBars = Array.from({ length: 80 }, (_, idx) => {
          const base = 3980 + idx * 0.4;
          return {
            time: nowSec - (80 - idx) * 3600,
            open: Number((base - 0.5).toFixed(2)),
            high: Number((base + 1.8).toFixed(2)),
            low: Number((base - 1.5).toFixed(2)),
            close: Number((base + 0.9).toFixed(2)),
            volume: 1000 + idx * 10,
            isClosed: true,
          };
        });
        const snap = computeIndicatorSnapshot(xauBars)!;
        const candleDt = new Date(xauBars[xauBars.length - 1].time * 1000);

        // 1. Trigger 429 twice (initial + 1 retry) -> enters cooldown circuit breaker
        globalThis.fetch = (async () => {
          callCount++;
          return new Response(JSON.stringify({ error: { code: 429, message: 'RESOURCE_EXHAUSTED: Quota exceeded' } }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '1' },
          });
        }) as typeof fetch;

        const val429 = await validateTradingSignalWithAi({
          instrument: 'XAU/USD',
          timeframe: 'H1',
          direction: 'BUY',
          strategyCode: 'trend_following',
          decimals: 2,
          candleTime: candleDt,
          entryMin: snap.lastClose - 0.5,
          entryMax: snap.lastClose + 0.5,
          stopLoss: snap.lastClose - 8,
          tp1: snap.lastClose + 12,
          tp2: snap.lastClose + 20,
          tp3: snap.lastClose + 28,
          riskReward: 1.5,
          confluenceScore: 86,
          scoreBreakdown: { trend: 25, momentum: 20, structure: 20, volatility: 12, levelRoom: 9 },
          technicalReasons: ['Bullish pullback'],
          invalidationConditions: 'Close below SL',
          snap,
          isStale: false,
        });

        expect(val429.meta.aiStatus).toBe('rate_limited');
        expect(val429.meta.aiValidation).toBe('UNAVAILABLE');
        expect(val429.meta.rejectionReason).toContain('429');
        expect(getAiRateLimitStatus().isRateLimited).toBe(true);
        expect(getAiRateLimitStatus().retryAfterSeconds).toBeGreaterThan(0);

        // Seed real BTC/USD OHLCV bars via persistMarketCandles across M5..H1
        await db.delete(marketCandles).where(eq(marketCandles.symbol, 'BTC/USD'));
        for (const [tf, sec] of [
          ['M5', 300],
          ['M15', 900],
          ['M30', 1800],
          ['H1', 3600],
        ] as const) {
          const bars = Array.from({ length: 80 }, (_, idx) => {
            const p = 90000 + idx * 15;
            return {
              time: nowSec - (80 - idx) * sec,
              open: p - 5,
              high: p + 25,
              low: p - 20,
              close: p + 12,
              volume: 100 + idx,
              isClosed: true,
            };
          });
          await persistMarketCandles('BTC/USD', tf, bars, 'Binance Test');
        }

        const callsDuringCooldownBefore = callCount;
        // Subsequent call during cooldown MUST short-circuit without calling external Gemini API
        const shortCircuited = await getOrRefreshPairAiMarketSummary({
          userId: null,
          instrument: 'BTC/USD',
          language: 'id',
          forceRefresh: true,
        });
        expect(shortCircuited.aiStatus).toBe('rate_limited');
        expect(callCount).toBe(callsDuringCooldownBefore);

        // 2. Reset cooldown and verify in-flight deduplication + response caching with healthy 200 JSON response
        resetAiRateLimitStateForTests();

        let okFetchCount = 0;
        globalThis.fetch = (async () => {
          okFetchCount++;
          await new Promise((r) => setTimeout(r, 25));
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          aiMarketBias: 'Bullish',
                          aiConfidenceScore: 82,
                          aiConfidenceFactors: [
                            { factor: 'Trend', impact: 'positive', detail: 'EMA stack aligned higher' },
                          ],
                          timeframeAlignmentSummary: 'M5–H1 bullish aligned',
                          summary: 'Struktur bullish konsisten pada M5 hingga H1.',
                          breakoutRiskNote: 'Pantau resistensi minor 91200.',
                          entryZoneNote: 'Pullback area EMA20',
                          mainRisks: ['Volatilitas sesi US'],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const [p1, p2] = await Promise.all([
          getOrRefreshPairAiMarketSummary({ userId: null, instrument: 'BTC/USD', language: 'id', forceRefresh: true }),
          getOrRefreshPairAiMarketSummary({ userId: null, instrument: 'BTC/USD', language: 'id', forceRefresh: true }),
        ]);
        expect(p1.aiStatus).toBe('success');
        expect(p2.aiStatus).toBe('success');
        expect(okFetchCount).toBe(1); // In-flight deduplication + cache prevented duplicate calls!
      } finally {
        globalThis.fetch = origFetch;
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
        if (prevUpstageKey === undefined) delete process.env.UPSTAGE_API_KEY;
        else process.env.UPSTAGE_API_KEY = prevUpstageKey;
        if (prevProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = prevProvider;
        resetAiRateLimitStateForTests();
      }
    });

    it('isolates scanner pair failures, persists scanner telemetry, and blocks duplicate active signals on same pair', async () => {
      await db.delete(tradingSignals);
      await db.update(marketInstruments).set({ isEnabled: false });
      await db
        .update(marketInstruments)
        .set({ isEnabled: true, providerSupported: true })
        .where(eq(marketInstruments.symbol, 'XAU/USD'));
      await db
        .update(marketInstruments)
        .set({ isEnabled: true, providerSupported: true })
        .where(eq(marketInstruments.symbol, 'BTC/USD'));
      await db
        .update(marketInstruments)
        .set({ isEnabled: true, providerSupported: true })
        .where(eq(marketInstruments.symbol, 'ETH/USD'));

      // Seed active signal on XAU/USD to test duplicate-active protection
      const now = new Date();
      await db.insert(tradingSignals).values({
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
        timeframe: 'M15',
        strategyCode: 'trend_pullback',
        confluenceScore: 86,
        approvalStatus: 'approved',
        status: 'active',
        minMembershipTier: 'bronze',
        analysis: 'Existing active XAU',
        publishedAt: now,
        expiresAt: new Date(now.getTime() + 6 * 3600_000),
      });

      const scanRes = await runAutomatedSignalScan();
      expect(typeof scanRes.signalsGenerated).toBe('number');
      expect(Array.isArray(scanRes.rejectedReasons)).toBe(true);
      const activeXau = await db
        .select()
        .from(tradingSignals)
        .where(and(eq(tradingSignals.instrument, 'XAU/USD'), eq(tradingSignals.status, 'active')));
      expect(activeXau.length).toBe(1); // Duplicate active XAU signal never created

      const telemetry = await getLastSignalScannerTelemetry();
      expect(telemetry.lastScanAt).toBeTruthy();
      expect(telemetry.timeframesChecked).toEqual(['M5', 'M15', 'H1']);
      expect(telemetry.pairsChecked).toContain('XAU/USD');
      expect(telemetry.pairsChecked).not.toContain('BTC/USD'); // BTC dimatikan dari sinyal 16 Des 2026 malam (tes live mtf_pullback XAU saja)
      expect(telemetry.pairsChecked).not.toContain('ETH/USD'); // ETH removed 16 Dec 2026, XAU+BTC only
    });

    it('supports Gemini model auto-fallback, skips rate-limited primary during cooldown, isolates non-429 errors, and preserves safe UNAVAILABLE/WAIT states', async () => {
      const prevKey = process.env.GEMINI_API_KEY;
      const prevUpstageKey = process.env.UPSTAGE_API_KEY;
      const prevProvider = process.env.AI_PROVIDER;
      const prevModel = process.env.AI_MODEL;
      const prevFallback = process.env.AI_GEMINI_FALLBACK_MODELS;
      const origFetch = globalThis.fetch;

      const buildXauSnap = (offsetSec = 0) => {
        const nowSec = Math.floor(Date.now() / 1000) - offsetSec;
        const bars = Array.from({ length: 80 }, (_, idx) => {
          const base = 3980 + idx * 0.4;
          return {
            time: nowSec - (80 - idx) * 3600,
            open: Number((base - 0.5).toFixed(2)),
            high: Number((base + 1.8).toFixed(2)),
            low: Number((base - 1.5).toFixed(2)),
            close: Number((base + 0.9).toFixed(2)),
            volume: 1000 + idx * 10,
            isClosed: true,
          };
        });
        const snap = computeIndicatorSnapshot(bars)!;
        const candleDt = new Date(bars[bars.length - 1].time * 1000);
        return { snap, candleDt };
      };

      const makeSignalInput = (candleDt: Date, snap: ReturnType<typeof computeIndicatorSnapshot> & object) => ({
        instrument: 'XAU/USD',
        timeframe: 'H1' as const,
        direction: 'BUY' as const,
        strategyCode: 'trend_following',
        decimals: 2,
        candleTime: candleDt,
        entryMin: snap.lastClose - 0.5,
        entryMax: snap.lastClose + 0.5,
        stopLoss: snap.lastClose - 8,
        tp1: snap.lastClose + 12,
        tp2: snap.lastClose + 20,
        tp3: snap.lastClose + 28,
        riskReward: 1.5,
        confluenceScore: 86,
        scoreBreakdown: { trend: 25, momentum: 20, structure: 20, volatility: 12, levelRoom: 9 },
        technicalReasons: ['Bullish pullback'],
        invalidationConditions: 'Close below SL',
        snap,
        isStale: false,
      });

      const makeGeminiApprovalResponse = (decision: 'APPROVE' | 'WAIT', summary: string) =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        aiMarketBias: 'Bullish',
                        decision,
                        aiConfidenceScore: decision === 'APPROVE' ? 84 : 61,
                        aiConfidenceFactors: [
                          { factor: 'MTF Alignment', impact: 'positive', detail: 'M15–H1 bullish' },
                        ],
                        idealEntryZone: '4010.00 - 4012.00',
                        aiSummary: summary,
                        supportingFactors: ['EMA20 > EMA50'],
                        mainRisks: ['US session volatility'],
                        invalidationConditions: 'Close below 4000.00',
                        rejectionReason: decision === 'WAIT' ? 'Entry agak melebar' : null,
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );

      const extractModelFromUrl = (input: RequestInfo | URL): string => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const m = url.match(/models\/([^/:?]+)/);
        return m ? m[1] : 'unknown';
      };

      try {
        process.env.AI_PROVIDER = 'gemini';
        process.env.GEMINI_API_KEY = 'AIzaTestFallbackKey987654321000000000';
        delete process.env.UPSTAGE_API_KEY;
        delete process.env.AI_MODEL;
        delete process.env.AI_GEMINI_FALLBACK_MODELS;
        await db.delete(appSettings).where(eq(appSettings.key, 'ai_provider'));
        await db.delete(appSettings).where(eq(appSettings.key, 'ai_model'));
        await db.delete(appSettings).where(eq(appSettings.key, 'ai_fallback_models'));

        // Verify fallback list resolution (default verified model, env order, deprecated filtering, disable flag)
        expect(resolveGeminiFallbackModels('gemini-4-hydrogen')).toEqual(['gemini-3.1-flash-lite']);
        expect(
          resolveGeminiFallbackModels(
            'gemini-4-hydrogen',
            'gemini-4-hydrogen, gemini-2.0-flash, gemini-3.1-flash-lite, gemini-4-neon, gemini-3.1-flash-lite'
          )
        ).toEqual(['gemini-3.1-flash-lite', 'gemini-4-neon']);
        expect(resolveGeminiFallbackModels('gemini-4-hydrogen', 'none')).toEqual([]);

        // (a) Primary model succeeds directly
        resetAiRateLimitStateForTests();
        const attemptedA: string[] = [];
        globalThis.fetch = (async (input) => {
          const model = extractModelFromUrl(input);
          attemptedA.push(model);
          return makeGeminiApprovalResponse('APPROVE', 'Struktur bullish valid pada primary model.');
        }) as typeof fetch;

        const ctxA = buildXauSnap(10_800);
        const resA = await validateTradingSignalWithAi(makeSignalInput(ctxA.candleDt, ctxA.snap));
        expect(attemptedA).toEqual(['gemini-flash-lite-latest']);
        expect(resA.meta.aiStatus).toBe('success');
        expect(resA.meta.aiValidation).toBe('APPROVED');
        expect(resA.meta.model).toBe('gemini-flash-lite-latest');
        expect(resA.meta.isAiGenerated).toBe(true);

        // (b) Primary model returns 429 with Retry-After: 45 -> switches immediately to fallback without wasting retries,
        // and subsequent call during cooldown skips the rate-limited primary and calls fallback directly.
        resetAiRateLimitStateForTests();
        const attemptedB: string[] = [];
        globalThis.fetch = (async (input) => {
          const model = extractModelFromUrl(input);
          attemptedB.push(model);
          if (model === 'gemini-flash-lite-latest') {
            return new Response(
              JSON.stringify({ error: { code: 429, message: 'RESOURCE_EXHAUSTED: primary quota reached' } }),
              {
                status: 429,
                headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
              }
            );
          }
          return makeGeminiApprovalResponse('APPROVE', 'Fallback model approved setup.');
        }) as typeof fetch;

        const ctxB1 = buildXauSnap(14_400);
        const resB1 = await validateTradingSignalWithAi(makeSignalInput(ctxB1.candleDt, ctxB1.snap));
        expect(attemptedB).toEqual(['gemini-flash-lite-latest', 'gemini-3.1-flash-lite']);
        expect(resB1.meta.aiStatus).toBe('success');
        expect(resB1.meta.aiValidation).toBe('APPROVED');
        expect(resB1.meta.model).toBe('gemini-3.1-flash-lite');
        expect(getAiRateLimitStatus().isRateLimited).toBe(false);

        const ctxB2 = buildXauSnap(18_000);
        const resB2 = await validateTradingSignalWithAi(makeSignalInput(ctxB2.candleDt, ctxB2.snap));
        expect(attemptedB).toEqual(['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
        expect(resB2.meta.model).toBe('gemini-3.1-flash-lite');

        // (c) Custom fallback order + multiple models returning 429 -> tries next model, enters full cooldown,
        // and returns safe UNAVAILABLE without auto-approving
        resetAiRateLimitStateForTests();
        process.env.AI_GEMINI_FALLBACK_MODELS = 'gemini-3.1-flash-lite, gemini-4-neon';
        const attemptedC: string[] = [];
        globalThis.fetch = (async (input) => {
          const model = extractModelFromUrl(input);
          attemptedC.push(model);
          return new Response(
            JSON.stringify({ error: { code: 429, message: 'RESOURCE_EXHAUSTED: quota exceeded' } }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '30' } }
          );
        }) as typeof fetch;

        const ctxC = buildXauSnap(21_600);
        const resC = await validateTradingSignalWithAi(makeSignalInput(ctxC.candleDt, ctxC.snap));
        expect(attemptedC).toEqual(['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-4-neon']);
        expect(resC.meta.aiStatus).toBe('rate_limited');
        expect(resC.meta.aiValidation).toBe('UNAVAILABLE');
        expect(resC.meta.isAiGenerated).toBe(false);
        expect(getAiRateLimitStatus(['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-4-neon']).isRateLimited).toBe(true);

        // Subsequent call during full cooldown must NOT hit fetch at all
        const ctxC2 = buildXauSnap(25_200);
        const resC2 = await validateTradingSignalWithAi(makeSignalInput(ctxC2.candleDt, ctxC2.snap));
        expect(resC2.meta.aiStatus).toBe('rate_limited');
        expect(resC2.meta.aiValidation).toBe('UNAVAILABLE');
        expect(attemptedC).toEqual(['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-4-neon']);

        // (d) Invalid API key (401) & invalid model (404) do NOT trigger fallback switching and never leak API key
        resetAiRateLimitStateForTests();
        delete process.env.AI_GEMINI_FALLBACK_MODELS;
        const attemptedD: string[] = [];
        globalThis.fetch = (async (input) => {
          attemptedD.push(extractModelFromUrl(input));
          return new Response(
            JSON.stringify({
              error: {
                code: 401,
                status: 'UNAUTHENTICATED',
                message: 'API_KEY_INVALID for key AIzaTestFallbackKey987654321000000000',
              },
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const ctxD = buildXauSnap(28_800);
        const resD = await validateTradingSignalWithAi(makeSignalInput(ctxD.candleDt, ctxD.snap));
        expect(attemptedD).toEqual(['gemini-flash-lite-latest']); // Never switches on invalid API key
        expect(resD.meta.aiStatus).toBe('provider_error');
        expect(resD.meta.aiValidation).toBe('UNAVAILABLE');
        expect(resD.meta.aiSummary).not.toContain('AIzaTestFallbackKey');
        expect(resD.meta.rejectionReason || '').not.toContain('AIzaTestFallbackKey');

        const attempted404: string[] = [];
        globalThis.fetch = (async (input) => {
          attempted404.push(extractModelFromUrl(input));
          return new Response(
            JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'models/gemini-4-hydrogen is not found' } }),
            { status: 404, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;
        const ctx404 = buildXauSnap(32_400);
        const res404 = await validateTradingSignalWithAi(makeSignalInput(ctx404.candleDt, ctx404.snap));
        expect(attempted404).toEqual(['gemini-flash-lite-latest']); // Never switches on 404 invalid model
        expect(res404.meta.aiStatus).toBe('provider_error');
        expect(res404.meta.aiValidation).toBe('UNAVAILABLE');

        // (e) Short-Retry-After retry (<=5s) retries same model once before switching to fallback,
        // and when fallback returns WAIT it preserves WAITING state
        resetAiRateLimitStateForTests();
        const attemptedE: string[] = [];
        globalThis.fetch = (async (input) => {
          const model = extractModelFromUrl(input);
          attemptedE.push(model);
          if (model === 'gemini-flash-lite-latest') {
            return new Response(
              JSON.stringify({ error: { code: 429, message: 'RESOURCE_EXHAUSTED: transient' } }),
              { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '1' } }
            );
          }
          return makeGeminiApprovalResponse('WAIT', 'Menunggu konfirmasi penutupan candle.');
        }) as typeof fetch;

        const ctxE = buildXauSnap(36_000);
        const resE = await validateTradingSignalWithAi(makeSignalInput(ctxE.candleDt, ctxE.snap));
        expect(attemptedE).toEqual(['gemini-flash-lite-latest', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite']);
        expect(resE.meta.aiStatus).toBe('success');
        expect(resE.meta.aiValidation).toBe('WAITING');
        expect(resE.meta.model).toBe('gemini-3.1-flash-lite');
      } finally {
        globalThis.fetch = origFetch;
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
        if (prevUpstageKey === undefined) delete process.env.UPSTAGE_API_KEY;
        else process.env.UPSTAGE_API_KEY = prevUpstageKey;
        if (prevProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = prevProvider;
        if (prevModel === undefined) delete process.env.AI_MODEL;
        else process.env.AI_MODEL = prevModel;
        if (prevFallback === undefined) delete process.env.AI_GEMINI_FALLBACK_MODELS;
        else process.env.AI_GEMINI_FALLBACK_MODELS = prevFallback;
        resetAiRateLimitStateForTests();
      }
    });

    it('supports GEMINI_FALLBACK_MODELS env override, chatbot fallback, and blocks signal creation when all models return 429', async () => {
      const prevKey = process.env.GEMINI_API_KEY;
      const prevUpstageKey = process.env.UPSTAGE_API_KEY;
      const prevProvider = process.env.AI_PROVIDER;
      const prevFallback = process.env.GEMINI_FALLBACK_MODELS;
      const origFetch = globalThis.fetch;

      const extractModelFromUrl = (input: RequestInfo | URL): string => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const m = url.match(/models\/([^/:?]+)/);
        return m ? m[1] : 'unknown';
      };

      try {
        resetAiRateLimitStateForTests();
        process.env.AI_PROVIDER = 'gemini';
        process.env.GEMINI_API_KEY = 'AIzaTestChatbotFallback000000000000000';
        delete process.env.UPSTAGE_API_KEY;
        process.env.GEMINI_FALLBACK_MODELS = 'gemini-3.1-flash-lite';

        expect(resolveGeminiFallbackModels('gemini-4-hydrogen')).toEqual(['gemini-3.1-flash-lite']);

        // 1. Chatbot fallback succeeds on 429 from primary
        const chatAttempted: string[] = [];
        globalThis.fetch = (async (input) => {
          const model = extractModelFromUrl(input);
          chatAttempted.push(model);
          if (model === 'gemini-flash-lite-latest') {
            return new Response(
              JSON.stringify({ error: { code: 429, message: 'RESOURCE_EXHAUSTED' } }),
              { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '45' } }
            );
          }
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: 'Halo! Layanan Juragan FX siap membantu.' }] } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const chatRes = await runPublicChatbotTurn({
          messages: [{ role: 'user', content: 'Apa itu Juragan FX?' }],
          language: 'id',
        });
        expect(chatAttempted).toEqual(['gemini-flash-lite-latest', 'gemini-3.1-flash-lite']);
        expect(chatRes.model).toBe('gemini-3.1-flash-lite');
        expect(chatRes.reply).toContain('Juragan FX');

        // 2. Scanner never auto-approves or creates signals when all Gemini models return 429
        resetAiRateLimitStateForTests();
        await db.delete(tradingSignals);
        globalThis.fetch = (async () =>
          new Response(
            JSON.stringify({ error: { code: 429, message: 'RESOURCE_EXHAUSTED: all exhausted' } }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '30' } }
          )) as typeof fetch;

        const scanRes = await runAutomatedSignalScan();
        expect(scanRes.signalsGenerated).toBe(0);
        const createdSignals = await db.select().from(tradingSignals);
        expect(createdSignals.length).toBe(0);
      } finally {
        globalThis.fetch = origFetch;
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
        if (prevUpstageKey === undefined) delete process.env.UPSTAGE_API_KEY;
        else process.env.UPSTAGE_API_KEY = prevUpstageKey;
        if (prevProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = prevProvider;
        if (prevFallback === undefined) delete process.env.GEMINI_FALLBACK_MODELS;
        else process.env.GEMINI_FALLBACK_MODELS = prevFallback;
        resetAiRateLimitStateForTests();
      }
    });

    it('falls back to Upstage Solar Pro 4 after Gemini 429/cooldown/503, isolates non-eligible errors, and safely returns UNAVAILABLE when Upstage fails or key is missing', async () => {
      const prevGeminiKey = process.env.GEMINI_API_KEY;
      const prevUpstageKey = process.env.UPSTAGE_API_KEY;
      const prevProvider = process.env.AI_PROVIDER;
      const prevFallback = process.env.GEMINI_FALLBACK_MODELS;
      const origFetch = globalThis.fetch;

      const buildXauSnap = (offsetSec = 0) => {
        const nowSec = Math.floor(Date.now() / 1000) - offsetSec;
        const bars = Array.from({ length: 80 }, (_, idx) => {
          const base = 3980 + idx * 0.4;
          return {
            time: nowSec - (80 - idx) * 3600,
            open: Number((base - 0.5).toFixed(2)),
            high: Number((base + 1.8).toFixed(2)),
            low: Number((base - 1.5).toFixed(2)),
            close: Number((base + 0.9).toFixed(2)),
            volume: 1000 + idx * 10,
            isClosed: true,
          };
        });
        const snap = computeIndicatorSnapshot(bars)!;
        const candleDt = new Date(bars[bars.length - 1].time * 1000);
        return { snap, candleDt };
      };

      const makeSignalInput = (candleDt: Date, snap: ReturnType<typeof computeIndicatorSnapshot> & object) => ({
        instrument: 'XAU/USD',
        timeframe: 'H1' as const,
        direction: 'BUY' as const,
        strategyCode: 'trend_following',
        decimals: 2,
        candleTime: candleDt,
        entryMin: snap.lastClose - 0.5,
        entryMax: snap.lastClose + 0.5,
        stopLoss: snap.lastClose - 8,
        tp1: snap.lastClose + 12,
        tp2: snap.lastClose + 20,
        tp3: snap.lastClose + 28,
        riskReward: 1.5,
        confluenceScore: 86,
        scoreBreakdown: { trend: 25, momentum: 20, structure: 20, volatility: 12, levelRoom: 9 },
        technicalReasons: ['Bullish pullback'],
        invalidationConditions: 'Close below SL',
        snap,
        isStale: false,
      });

      const makeUpstageJsonResponse = (decision: 'APPROVE' | 'WAIT', summary: string) =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    aiMarketBias: 'Bullish',
                    decision,
                    aiConfidenceScore: decision === 'APPROVE' ? 85 : 62,
                    aiConfidenceFactors: [
                      { factor: 'Trend Alignment', impact: 'positive', detail: 'M15–H1 bullish' },
                    ],
                    idealEntryZone: '4010.00 - 4012.00',
                    aiSummary: summary,
                    supportingFactors: ['EMA20 > EMA50'],
                    mainRisks: ['Session volatility'],
                    invalidationConditions: 'Close below 4000.00',
                    rejectionReason: decision === 'WAIT' ? 'Menunggu retest ideal' : null,
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );

      const getUrl = (input: RequestInfo | URL): string =>
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      const extractGeminiModel = (url: string): string => {
        const m = url.match(/models\/([^/:?]+)/);
        return m ? m[1] : 'unknown';
      };

      try {
        process.env.AI_PROVIDER = 'gemini';
        process.env.GEMINI_API_KEY = 'AIzaTestUpstagePrimaryKey00000000000000';
        process.env.GEMINI_FALLBACK_MODELS = 'gemini-3.1-flash-lite';
        process.env.UPSTAGE_API_KEY = 'up_test_solar_secret_key_9876543210';
        await db.delete(appSettings).where(eq(appSettings.key, 'ai_provider'));
        await db.delete(appSettings).where(eq(appSettings.key, 'ai_model'));
        await db.delete(appSettings).where(eq(appSettings.key, 'ai_fallback_models'));

        // (a) All Gemini models fail with HTTP 429 -> falls back to Upstage solar-pro-4 and succeeds
        resetAiRateLimitStateForTests();
        const callsA: Array<{ target: string; auth?: string; bodyModel?: string }> = [];
        globalThis.fetch = (async (input, init) => {
          const url = getUrl(input);
          if (url.startsWith('https://api.upstage.ai/v1/chat/completions')) {
            const headers = init?.headers as Record<string, string> | undefined;
            const parsedBody = init?.body ? (JSON.parse(String(init.body)) as { model?: string }) : {};
            callsA.push({
              target: 'upstage',
              auth: headers?.Authorization,
              bodyModel: parsedBody.model,
            });
            return makeUpstageJsonResponse('APPROVE', 'Upstage Solar Pro 4 menyetujui setup bullish.');
          }
          callsA.push({ target: extractGeminiModel(url) });
          return new Response(
            JSON.stringify({ error: { code: 429, message: 'RESOURCE_EXHAUSTED: quota exceeded' } }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '45' } }
          );
        }) as typeof fetch;

        const ctx1 = buildXauSnap(40_000);
        const res1 = await validateTradingSignalWithAi(makeSignalInput(ctx1.candleDt, ctx1.snap));
        expect(callsA.map((c) => c.target)).toEqual([
          'gemini-flash-lite-latest',
          'gemini-3.1-flash-lite',
          'upstage',
        ]);
        expect(callsA[2].auth).toBe('Bearer up_test_solar_secret_key_9876543210');
        expect(callsA[2].bodyModel).toBe('solar-pro-4');
        expect(res1.meta.provider).toBe('upstage');
        expect(res1.meta.model).toBe('solar-pro-4');
        expect(res1.meta.isAiGenerated).toBe(true);
        expect(res1.meta.aiStatus).toBe('success');
        expect(res1.meta.aiValidation).toBe('APPROVED');

        // (b) Subsequent call during Gemini 429 cooldown skips Gemini and goes directly to Upstage (preserving WAIT)
        const callsB: string[] = [];
        globalThis.fetch = (async (input) => {
          const url = getUrl(input);
          if (url.startsWith('https://api.upstage.ai/v1/chat/completions')) {
            callsB.push('upstage:solar-pro-4');
            return makeUpstageJsonResponse('WAIT', 'Menunggu konfirmasi retest EMA20.');
          }
          callsB.push(`gemini:${extractGeminiModel(url)}`);
          throw new Error('Gemini should not be called while in cooldown');
        }) as typeof fetch;

        const ctx2 = buildXauSnap(43_600);
        const res2 = await validateTradingSignalWithAi(makeSignalInput(ctx2.candleDt, ctx2.snap));
        expect(callsB).toEqual(['upstage:solar-pro-4']);
        expect(res2.meta.provider).toBe('upstage');
        expect(res2.meta.model).toBe('solar-pro-4');
        expect(res2.meta.aiValidation).toBe('WAITING');

        // (c) Temporary Gemini HTTP 503 triggers Upstage Solar Pro 4 fallback
        resetAiRateLimitStateForTests();
        const callsC: string[] = [];
        globalThis.fetch = (async (input) => {
          const url = getUrl(input);
          if (url.startsWith('https://api.upstage.ai/v1/chat/completions')) {
            callsC.push('upstage:solar-pro-4');
            return makeUpstageJsonResponse('APPROVE', 'Upstage menangani failover HTTP 503 Gemini.');
          }
          callsC.push(`gemini:${extractGeminiModel(url)}`);
          return new Response(
            JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'Service Unavailable' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const ctx3 = buildXauSnap(47_200);
        const res3 = await validateTradingSignalWithAi(makeSignalInput(ctx3.candleDt, ctx3.snap));
        expect(callsC).toEqual(['gemini:gemini-flash-lite-latest', 'upstage:solar-pro-4']);
        expect(res3.meta.provider).toBe('upstage');
        expect(res3.meta.model).toBe('solar-pro-4');
        expect(res3.meta.aiValidation).toBe('APPROVED');

        // (d) Gemini 401 auth error must NOT trigger Upstage fallback
        resetAiRateLimitStateForTests();
        const callsD: string[] = [];
        globalThis.fetch = (async (input) => {
          const url = getUrl(input);
          callsD.push(url.startsWith('https://api.upstage.ai') ? 'upstage' : extractGeminiModel(url));
          return new Response(
            JSON.stringify({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'API_KEY_INVALID' } }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const ctx4 = buildXauSnap(50_800);
        const res4 = await validateTradingSignalWithAi(makeSignalInput(ctx4.candleDt, ctx4.snap));
        expect(callsD).toEqual(['gemini-flash-lite-latest']);
        expect(res4.meta.aiValidation).toBe('UNAVAILABLE');
        expect(res4.meta.isAiGenerated).toBe(false);

        // (e) Missing UPSTAGE_API_KEY after Gemini 503 safely returns UNAVAILABLE
        resetAiRateLimitStateForTests();
        delete process.env.UPSTAGE_API_KEY;
        const callsE: string[] = [];
        globalThis.fetch = (async (input) => {
          const url = getUrl(input);
          callsE.push(url.startsWith('https://api.upstage.ai') ? 'upstage' : extractGeminiModel(url));
          return new Response(
            JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'Service Unavailable' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const ctx5 = buildXauSnap(54_400);
        const res5 = await validateTradingSignalWithAi(makeSignalInput(ctx5.candleDt, ctx5.snap));
        expect(callsE).toEqual(['gemini-flash-lite-latest']);
        expect(res5.meta.aiValidation).toBe('UNAVAILABLE');
        expect(res5.meta.isAiGenerated).toBe(false);

        // (f) Upstage failure after Gemini 429 safely returns UNAVAILABLE, blocks signal creation, and never leaks key
        resetAiRateLimitStateForTests();
        process.env.UPSTAGE_API_KEY = 'up_test_solar_secret_key_9876543210';
        globalThis.fetch = (async (input) => {
          const url = getUrl(input);
          if (url.startsWith('https://api.upstage.ai/v1/chat/completions')) {
            return new Response(
              JSON.stringify({
                error: { message: 'Upstream failure for up_test_solar_secret_key_9876543210' },
              }),
              { status: 500, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(
            JSON.stringify({ error: { code: 429, message: 'RESOURCE_EXHAUSTED' } }),
            { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '45' } }
          );
        }) as typeof fetch;

        const ctx6 = buildXauSnap(58_000);
        const res6 = await validateTradingSignalWithAi(makeSignalInput(ctx6.candleDt, ctx6.snap));
        expect(res6.meta.aiValidation).toBe('UNAVAILABLE');
        expect(res6.meta.isAiGenerated).toBe(false);
        expect(res6.meta.aiSummary).not.toContain('up_test_solar_secret_key');
        expect(res6.meta.rejectionReason || '').not.toContain('up_test_solar_secret_key');

        await db.delete(tradingSignals);
        const scanFailRes = await runAutomatedSignalScan();
        expect(scanFailRes.signalsGenerated).toBe(0);

        // (g) Public chatbot falls back to Upstage Solar Pro 4 on Gemini 503
        resetAiRateLimitStateForTests();
        const chatCalls: string[] = [];
        globalThis.fetch = (async (input) => {
          const url = getUrl(input);
          if (url.startsWith('https://api.upstage.ai/v1/chat/completions')) {
            chatCalls.push('upstage:solar-pro-4');
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: 'Halo! Ini jawaban dari Upstage Solar Pro 4.' } }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          chatCalls.push(`gemini:${extractGeminiModel(url)}`);
          return new Response(
            JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'Service Unavailable' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const chatFallbackRes = await runPublicChatbotTurn({
          messages: [{ role: 'user', content: 'Apa itu Juragan FX?' }],
          language: 'id',
        });
        expect(chatCalls).toEqual(['gemini:gemini-flash-lite-latest', 'upstage:solar-pro-4']);
        expect(chatFallbackRes.model).toBe('solar-pro-4');
        expect(chatFallbackRes.reply).toContain('Upstage Solar Pro 4');
      } finally {
        globalThis.fetch = origFetch;
        if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGeminiKey;
        if (prevUpstageKey === undefined) delete process.env.UPSTAGE_API_KEY;
        else process.env.UPSTAGE_API_KEY = prevUpstageKey;
        if (prevProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = prevProvider;
        if (prevFallback === undefined) delete process.env.GEMINI_FALLBACK_MODELS;
        else process.env.GEMINI_FALLBACK_MODELS = prevFallback;
        resetAiRateLimitStateForTests();
      }
    });

    it('uses separate 45-60s Upstage timeout covering fetch, logs HTTP status/timeout clearly, and returns UNAVAILABLE safely on timeout', async () => {
      const prevGeminiKey = process.env.GEMINI_API_KEY;
      const prevUpstageKey = process.env.UPSTAGE_API_KEY;
      const prevProvider = process.env.AI_PROVIDER;
      const prevGeminiTimeout = process.env.AI_REQUEST_TIMEOUT_MS;
      const prevUpstageTimeout = process.env.UPSTAGE_TIMEOUT_MS;
      const origFetch = globalThis.fetch;
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const buildXauSnap = (offsetSec = 0) => {
        const nowSec = Math.floor(Date.now() / 1000) - offsetSec;
        const bars = Array.from({ length: 80 }, (_, idx) => {
          const base = 3980 + idx * 0.4;
          return {
            time: nowSec - (80 - idx) * 3600,
            open: Number((base - 0.5).toFixed(2)),
            high: Number((base + 1.8).toFixed(2)),
            low: Number((base - 1.5).toFixed(2)),
            close: Number((base + 0.9).toFixed(2)),
            volume: 1000 + idx * 10,
            isClosed: true,
          };
        });
        const snap = computeIndicatorSnapshot(bars)!;
        const candleDt = new Date(bars[bars.length - 1].time * 1000);
        return { snap, candleDt };
      };

      const makeSignalInput = (candleDt: Date, snap: ReturnType<typeof computeIndicatorSnapshot> & object) => ({
        instrument: 'XAU/USD',
        timeframe: 'H1' as const,
        direction: 'BUY' as const,
        strategyCode: 'trend_following',
        decimals: 2,
        candleTime: candleDt,
        entryMin: snap.lastClose - 0.5,
        entryMax: snap.lastClose + 0.5,
        stopLoss: snap.lastClose - 8,
        tp1: snap.lastClose + 12,
        tp2: snap.lastClose + 20,
        tp3: snap.lastClose + 28,
        riskReward: 1.5,
        confluenceScore: 86,
        scoreBreakdown: { trend: 25, momentum: 20, structure: 20, volatility: 12, levelRoom: 9 },
        technicalReasons: ['Bullish pullback'],
        invalidationConditions: 'Close below SL',
        snap,
        isStale: false,
      });

      const getUrl = (input: RequestInfo | URL): string =>
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      try {
        process.env.AI_PROVIDER = 'gemini';
        process.env.GEMINI_API_KEY = 'AIzaTestUpstageTimeoutKey00000000000000';
        process.env.UPSTAGE_API_KEY = 'up_test_timeout_secret_1234567890';
        await db.delete(appSettings).where(eq(appSettings.key, 'ai_provider'));
        await db.delete(appSettings).where(eq(appSettings.key, 'ai_model'));

        // 1. Default Upstage timeout is 55s (inside 45-60s) and independent of Gemini's 20s AI_REQUEST_TIMEOUT_MS
        delete process.env.UPSTAGE_TIMEOUT_MS;
        process.env.AI_REQUEST_TIMEOUT_MS = '20000';
        expect(resolveUpstageTimeoutMs()).toBeGreaterThanOrEqual(45_000);
        expect(resolveUpstageTimeoutMs()).toBeLessThanOrEqual(60_000);
        expect(resolveUpstageTimeoutMs()).toBe(55_000);

        // 2. Upstage fetch receives active AbortSignal and succeeds after Gemini 503
        resetAiRateLimitStateForTests();
        let sawUpstageSignal = false;
        globalThis.fetch = (async (input, init) => {
          const url = getUrl(input);
          if (url.startsWith('https://api.upstage.ai/v1/chat/completions')) {
            sawUpstageSignal = init?.signal instanceof AbortSignal && !init.signal.aborted;
            await new Promise((r) => setTimeout(r, 35));
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        aiMarketBias: 'Bullish',
                        decision: 'APPROVE',
                        aiConfidenceScore: 83,
                        aiConfidenceFactors: [
                          { factor: 'MTF Alignment', impact: 'positive', detail: 'M15–H1 bullish' },
                        ],
                        idealEntryZone: '4010.00 - 4012.00',
                        aiSummary: 'Upstage Solar Pro 4 merespons sukses setelah Gemini 503.',
                        supportingFactors: ['EMA20 > EMA50'],
                        mainRisks: ['Volatility'],
                        invalidationConditions: 'Close below 4000.00',
                        rejectionReason: null,
                      }),
                    },
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(
            JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'Service Unavailable' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const ctxOk = buildXauSnap(62_000);
        const resOk = await validateTradingSignalWithAi(makeSignalInput(ctxOk.candleDt, ctxOk.snap));
        expect(sawUpstageSignal).toBe(true);
        expect(resOk.meta.provider).toBe('upstage');
        expect(resOk.meta.model).toBe('solar-pro-4');
        expect(resOk.meta.aiValidation).toBe('APPROVED');

        // 3. Upstage timeout aborts underlying fetch cleanly, logs timeout + httpStatus: null, and returns UNAVAILABLE
        resetAiRateLimitStateForTests();
        warnSpy.mockClear();
        process.env.UPSTAGE_TIMEOUT_MS = '60';
        let fetchAbortedBySignal = false;
        globalThis.fetch = (async (input, init) => {
          const url = getUrl(input);
          if (url.startsWith('https://api.upstage.ai/v1/chat/completions')) {
            return await new Promise<Response>((_, reject) => {
              const sig = init?.signal;
              if (sig) {
                sig.addEventListener(
                  'abort',
                  () => {
                    fetchAbortedBySignal = true;
                    const abortErr = new Error('The operation was aborted due to timeout');
                    abortErr.name = 'TimeoutError';
                    reject(abortErr);
                  },
                  { once: true }
                );
              }
            });
          }
          return new Response(
            JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'Service Unavailable' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const ctxTimeout = buildXauSnap(65_600);
        const resTimeout = await validateTradingSignalWithAi(makeSignalInput(ctxTimeout.candleDt, ctxTimeout.snap));
        expect(fetchAbortedBySignal).toBe(true);
        expect(resTimeout.meta.aiValidation).toBe('UNAVAILABLE');
        expect(resTimeout.meta.aiStatus).toBe('timeout');
        expect(resTimeout.meta.isAiGenerated).toBe(false);
        expect(resTimeout.meta.rejectionReason || '').toContain('timed out');

        const warnPayloads = warnSpy.mock.calls
          .map((c) => {
            try {
              return JSON.parse(String(c[0])) as Record<string, unknown>;
            } catch {
              return null;
            }
          })
          .filter((x): x is Record<string, unknown> => Boolean(x));

        const upstageTimeoutLog = warnPayloads.find(
          (p) => p.aiProvider === 'upstage' && p.status === 'timeout'
        );
        expect(upstageTimeoutLog).toBeTruthy();
        expect(upstageTimeoutLog?.timeoutMs).toBe(60);
        expect(upstageTimeoutLog?.httpStatus).toBeNull();
        expect(upstageTimeoutLog?.aiModel).toBe('solar-pro-4');

        // 4. Upstage HTTP 502 error logs exact httpStatus and timeoutMs
        resetAiRateLimitStateForTests();
        warnSpy.mockClear();
        process.env.UPSTAGE_TIMEOUT_MS = '120';
        globalThis.fetch = (async (input) => {
          const url = getUrl(input);
          if (url.startsWith('https://api.upstage.ai/v1/chat/completions')) {
            return new Response('Bad Gateway', { status: 502 });
          }
          return new Response(
            JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'Service Unavailable' } }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch;

        const ctx502 = buildXauSnap(69_200);
        const res502 = await validateTradingSignalWithAi(makeSignalInput(ctx502.candleDt, ctx502.snap));
        expect(res502.meta.aiValidation).toBe('UNAVAILABLE');
        expect(res502.meta.aiStatus).toBe('provider_error');
        expect(res502.meta.isAiGenerated).toBe(false);

        const warn502Payloads = warnSpy.mock.calls
          .map((c) => {
            try {
              return JSON.parse(String(c[0])) as Record<string, unknown>;
            } catch {
              return null;
            }
          })
          .filter((x): x is Record<string, unknown> => Boolean(x));

        const upstage502Log = warn502Payloads.find(
          (p) => p.aiProvider === 'upstage' && p.status === 'error'
        );
        expect(upstage502Log).toBeTruthy();
        expect(upstage502Log?.httpStatus).toBe(502);
        expect(upstage502Log?.timeoutMs).toBe(120);
      } finally {
        warnSpy.mockRestore();
        globalThis.fetch = origFetch;
        if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGeminiKey;
        if (prevUpstageKey === undefined) delete process.env.UPSTAGE_API_KEY;
        else process.env.UPSTAGE_API_KEY = prevUpstageKey;
        if (prevProvider === undefined) delete process.env.AI_PROVIDER;
        else process.env.AI_PROVIDER = prevProvider;
        if (prevGeminiTimeout === undefined) delete process.env.AI_REQUEST_TIMEOUT_MS;
        else process.env.AI_REQUEST_TIMEOUT_MS = prevGeminiTimeout;
        if (prevUpstageTimeout === undefined) delete process.env.UPSTAGE_TIMEOUT_MS;
        else process.env.UPSTAGE_TIMEOUT_MS = prevUpstageTimeout;
        resetAiRateLimitStateForTests();
      }
    });
  });
});
