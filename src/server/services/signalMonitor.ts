import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { marketCandles, signalHistory, tradingSignals } from '../../db/schema.ts';

export async function evaluateSignalLifecycleTick(): Promise<{
  evaluated: number;
  updated: number;
}> {
  const openSignals = await db
    .select()
    .from(tradingSignals)
    .where(inArray(tradingSignals.status, ['pending_entry', 'active', 'tp1_reached', 'tp2_reached']));

  let evaluated = 0;
  let updated = 0;
  const now = new Date();

  for (const sig of openSignals) {
    evaluated++;
    const entryMin = Number(sig.entryMin || sig.entryRange.split('-')[0]);
    const entryMax = Number(sig.entryMax || sig.entryRange.split('-')[1] || entryMin);
    const entryMid = (entryMin + entryMax) / 2;
    const sl = Number(sig.stopLossNum || sig.stopLoss);
    const tp1 = Number(sig.tp1Num || sig.tp1);
    const tp2 = sig.tp2Num || sig.tp2 ? Number(sig.tp2Num || sig.tp2) : null;
    const tp3 = sig.tp3Num || sig.tp3 ? Number(sig.tp3Num || sig.tp3) : null;

    if (!Number.isFinite(entryMid) || !Number.isFinite(sl) || !Number.isFinite(tp1)) {
      continue;
    }

    // Check expiration first if pending_entry
    if (sig.expiresAt && sig.expiresAt <= now && sig.status === 'pending_entry') {
      await db
        .update(tradingSignals)
        .set({
          status: 'expired',
          closedAt: now,
          evaluationNotes: 'Signal expired before entry trigger.',
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, sig.id));
      await db.insert(signalHistory).values({
        signalId: sig.id,
        previousStatus: sig.status,
        newStatus: 'expired',
        changeNote: 'Signal expired prior to execution window.',
      });
      updated++;
      continue;
    }

    const since = sig.publishedAt || sig.updatedAt;
    const candles = await db
      .select()
      .from(marketCandles)
      .where(
        and(
          eq(marketCandles.symbol, sig.instrument),
          eq(marketCandles.timeframe, sig.timeframe),
          gte(marketCandles.openTime, since)
        )
      )
      .orderBy(marketCandles.openTime);

    if (candles.length === 0) continue;

    const risk = Math.abs(entryMid - sl);
    if (risk <= 0) continue;

    let maxFavorable = Number(sig.mfeR || 0);
    let maxAdverse = Number(sig.maeR || 0);
    let nextStatus = sig.status;
    let realizedR: number | null = sig.realizedR ? Number(sig.realizedR) : null;
    let evalNote: string | null = null;

    for (const c of candles) {
      const high = Number(c.high);
      const low = Number(c.low);

      if (sig.direction === 'BUY') {
        const fav = (high - entryMid) / risk;
        const adv = (entryMid - low) / risk;
        if (fav > maxFavorable) maxFavorable = fav;
        if (adv > maxAdverse) maxAdverse = adv;

        const hitSl = low <= sl;
        const hitTp1 = high >= tp1;
        const hitTp2 = tp2 !== null && high >= tp2;
        const hitTp3 = tp3 !== null && high >= tp3;

        if (hitSl && (hitTp1 || hitTp2 || hitTp3) && sig.status === 'active') {
          nextStatus = 'outcome_uncertain';
          evalNote = 'Both SL and TP bounds were touched within the same OHLC candle without tick-level order.';
          break;
        }
        if (hitSl) {
          nextStatus = 'sl_reached';
          realizedR = sig.status === 'tp2_reached' ? Number(((tp2! - entryMid) / risk).toFixed(2)) : sig.status === 'tp1_reached' ? 0.5 : -1.0;
          evalNote = `Stop Loss reached at candle ${new Date(c.openTime).toISOString()}`;
          break;
        }
        if (hitTp3) {
          nextStatus = 'tp3_reached';
          realizedR = Number(((tp3! - entryMid) / risk).toFixed(2));
          evalNote = `TP3 reached at candle ${new Date(c.openTime).toISOString()}`;
          break;
        } else if (hitTp2 && nextStatus !== 'tp2_reached') {
          nextStatus = 'tp2_reached';
          realizedR = Number(((tp2! - entryMid) / risk).toFixed(2));
        } else if (hitTp1 && nextStatus === 'active') {
          nextStatus = 'tp1_reached';
          realizedR = Number(((tp1 - entryMid) / risk).toFixed(2));
        }
      } else {
        const fav = (entryMid - low) / risk;
        const adv = (high - entryMid) / risk;
        if (fav > maxFavorable) maxFavorable = fav;
        if (adv > maxAdverse) maxAdverse = adv;

        const hitSl = high >= sl;
        const hitTp1 = low <= tp1;
        const hitTp2 = tp2 !== null && low <= tp2;
        const hitTp3 = tp3 !== null && low <= tp3;

        if (hitSl && (hitTp1 || hitTp2 || hitTp3) && sig.status === 'active') {
          nextStatus = 'outcome_uncertain';
          evalNote = 'Both SL and TP bounds were touched within the same OHLC candle without tick-level order.';
          break;
        }
        if (hitSl) {
          nextStatus = 'sl_reached';
          realizedR = sig.status === 'tp2_reached' ? Number(((entryMid - tp2!) / risk).toFixed(2)) : sig.status === 'tp1_reached' ? 0.5 : -1.0;
          evalNote = `Stop Loss reached at candle ${new Date(c.openTime).toISOString()}`;
          break;
        }
        if (hitTp3) {
          nextStatus = 'tp3_reached';
          realizedR = Number(((entryMid - tp3!) / risk).toFixed(2));
          evalNote = `TP3 reached at candle ${new Date(c.openTime).toISOString()}`;
          break;
        } else if (hitTp2 && nextStatus !== 'tp2_reached') {
          nextStatus = 'tp2_reached';
          realizedR = Number(((entryMid - tp2!) / risk).toFixed(2));
        } else if (hitTp1 && nextStatus === 'active') {
          nextStatus = 'tp1_reached';
          realizedR = Number(((entryMid - tp1) / risk).toFixed(2));
        }
      }
    }

    const isTerminal = ['tp3_reached', 'sl_reached', 'outcome_uncertain', 'expired', 'invalidated', 'cancelled', 'closed'].includes(nextStatus);
    const durationMinutes = Math.max(1, Math.round((now.getTime() - new Date(sig.publishedAt).getTime()) / 60000));

    if (nextStatus !== sig.status || Math.abs(maxFavorable - Number(sig.mfeR || 0)) > 0.05) {
      await db
        .update(tradingSignals)
        .set({
          status: nextStatus,
          mfeR: maxFavorable.toFixed(4),
          maeR: maxAdverse.toFixed(4),
          realizedR: realizedR !== null ? realizedR.toFixed(4) : sig.realizedR,
          durationMinutes,
          closedAt: isTerminal ? now : sig.closedAt,
          evaluationNotes: evalNote || sig.evaluationNotes,
          updatedAt: now,
        })
        .where(eq(tradingSignals.id, sig.id));

      if (nextStatus !== sig.status) {
        await db.insert(signalHistory).values({
          signalId: sig.id,
          previousStatus: sig.status,
          newStatus: nextStatus,
          changeNote: evalNote || `Automated monitor transition to ${nextStatus}`,
          snapshotJson: { mfeR: maxFavorable, maeR: maxAdverse, realizedR },
        });
      }
      updated++;
    }
  }

  return { evaluated, updated };
}

export async function getSignalPerformanceMetrics(filters?: {
  instrument?: string;
  strategyCode?: string;
  timeframe?: string;
}) {
  const all = await db.select().from(tradingSignals).orderBy(desc(tradingSignals.publishedAt)).limit(500);
  const filtered = all.filter((s) => {
    if (s.approvalStatus === 'rejected') return false;
    if (filters?.instrument && s.instrument !== filters.instrument) return false;
    if (filters?.strategyCode && s.strategyCode !== filters.strategyCode) return false;
    if (filters?.timeframe && s.timeframe !== filters.timeframe) return false;
    return true;
  });

  const wins = filtered.filter((s) => ['tp1_reached', 'tp2_reached', 'tp3_reached'].includes(s.status));
  const losses = filtered.filter((s) => s.status === 'sl_reached');
  const uncertain = filtered.filter((s) => s.status === 'outcome_uncertain');
  const expired = filtered.filter((s) => ['expired', 'invalidated', 'cancelled'].includes(s.status));
  const active = filtered.filter((s) => ['active', 'pending_entry'].includes(s.status));

  const decidedCount = wins.length + losses.length;
  const winRatePct = decidedCount > 0 ? Number(((wins.length / decidedCount) * 100).toFixed(1)) : 0;

  let grossWinR = 0;
  let grossLossR = 0;
  let totalR = 0;
  let totalDuration = 0;
  let durationCount = 0;

  // Hypothetical equity curve in R units
  let cumR = 0;
  let peakR = 0;
  let maxDrawdownR = 0;

  for (const s of [...filtered].reverse()) {
    const r =
      s.realizedR !== null
        ? Number(s.realizedR)
        : ['tp1_reached', 'tp2_reached', 'tp3_reached'].includes(s.status)
        ? 1.5
        : s.status === 'sl_reached'
        ? -1
        : 0;
    if (['tp1_reached', 'tp2_reached', 'tp3_reached', 'sl_reached'].includes(s.status)) {
      totalR += r;
      if (r > 0) grossWinR += r;
      else grossLossR += Math.abs(r);
      cumR += r;
      if (cumR > peakR) peakR = cumR;
      const dd = peakR - cumR;
      if (dd > maxDrawdownR) maxDrawdownR = dd;
    }
    if (s.durationMinutes) {
      totalDuration += s.durationMinutes;
      durationCount++;
    }
  }

  const profitFactor =
    grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : grossWinR > 0 ? 99.0 : 0;

  const byStrategy: Record<string, { total: number; wins: number; losses: number }> = {};
  const byInstrument: Record<string, { total: number; wins: number; losses: number }> = {};
  for (const s of filtered) {
    const stKey = s.strategyCode || 'manual';
    if (!byStrategy[stKey]) byStrategy[stKey] = { total: 0, wins: 0, losses: 0 };
    byStrategy[stKey].total++;
    if (['tp1_reached', 'tp2_reached', 'tp3_reached'].includes(s.status)) byStrategy[stKey].wins++;
    if (s.status === 'sl_reached') byStrategy[stKey].losses++;

    if (!byInstrument[s.instrument]) byInstrument[s.instrument] = { total: 0, wins: 0, losses: 0 };
    byInstrument[s.instrument].total++;
    if (['tp1_reached', 'tp2_reached', 'tp3_reached'].includes(s.status)) byInstrument[s.instrument].wins++;
    if (s.status === 'sl_reached') byInstrument[s.instrument].losses++;
  }

  const closedCount = decidedCount + expired.length + uncertain.length;
  const tp1Hits = filtered.filter((s) => ['tp1_reached', 'tp2_reached', 'tp3_reached'].includes(s.status)).length;
  const tp2Hits = filtered.filter((s) => ['tp2_reached', 'tp3_reached'].includes(s.status)).length;
  const tp3Hits = filtered.filter((s) => s.status === 'tp3_reached').length;
  const avgRealizedR = decidedCount > 0 ? Number((totalR / decidedCount).toFixed(2)) : 0;
  const tp1HitRatePct = decidedCount > 0 ? Number(((tp1Hits / decidedCount) * 100).toFixed(1)) : 0;
  const tp2HitRatePct = decidedCount > 0 ? Number(((tp2Hits / decidedCount) * 100).toFixed(1)) : 0;
  const tp3HitRatePct = decidedCount > 0 ? Number(((tp3Hits / decidedCount) * 100).toFixed(1)) : 0;

  return {
    totalSignals: filtered.length,
    closedCount,
    activeCount: active.length,
    winsCount: wins.length,
    lossesCount: losses.length,
    uncertainCount: uncertain.length,
    expiredCount: expired.length,
    winRatePct,
    profitFactor,
    netHypotheticalR: Number(totalR.toFixed(2)),
    avgR: avgRealizedR,
    avgDurationMinutes: durationCount > 0 ? Math.round(totalDuration / durationCount) : 0,
    maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    byStrategy,
    byInstrument,
    summary: {
      totalSignals: filtered.length,
      closedCount,
      activeCount: active.length,
      wins: wins.length,
      losses: losses.length,
      uncertainCount: uncertain.length,
      winRatePct,
      tp1HitRatePct,
      tp2HitRatePct,
      tp3HitRatePct,
      avgRealizedR,
      expectancyR: avgRealizedR,
      profitFactor,
      maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    },
    signals: filtered,
    methodologyNote:
      'Hypothetical signal monitoring metrics assume equal unit risk (1R) per decided signal and preserve all losing, expired, and uncertain outcomes. Live member trading results vary by broker spread, execution timing, and position sizing.',
  };
}

