import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { marketCandles, signalHistory, tradingSignals } from '../../db/schema.ts';

function parseRiskRewardNumber(rrStr?: string | null): number | null {
  if (!rrStr) return null;
  const parts = rrStr.split(':');
  const val = Number(parts.length > 1 ? parts[1] : parts[0]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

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

      if (nextStatus === 'pending_entry') {
        const touchedEntry = high >= Math.min(entryMin, entryMax) && low <= Math.max(entryMin, entryMax);
        if (!touchedEntry) continue;
        nextStatus = 'active';
        evalNote = `Entry zone triggered at ${new Date(c.openTime).toISOString()}`;
      }

      if (sig.direction === 'BUY') {
        const fav = (high - entryMid) / risk;
        const adv = (entryMid - low) / risk;
        if (fav > maxFavorable) maxFavorable = fav;
        if (adv > maxAdverse) maxAdverse = adv;

        const hitSl = low <= sl;
        const hitTp1 = high >= tp1;
        const hitTp2 = tp2 !== null && high >= tp2;
        const hitTp3 = tp3 !== null && high >= tp3;

        if (hitSl && (hitTp1 || hitTp2 || hitTp3) && nextStatus === 'active') {
          nextStatus = 'outcome_uncertain';
          evalNote = 'Both SL and TP bounds were touched within the same OHLC candle without tick-level order.';
          break;
        }
        if (hitSl) {
          if (nextStatus === 'tp2_reached' && tp2 !== null) {
            realizedR = Number(((tp2 - entryMid) / risk).toFixed(2));
            nextStatus = 'closed';
            evalNote = `TP2 banked before trailing SL (+${realizedR}R) at ${new Date(c.openTime).toISOString()}`;
          } else if (nextStatus === 'tp1_reached') {
            realizedR = 0.5;
            nextStatus = 'closed';
            evalNote = `TP1 banked before trailing SL (+0.50R) at ${new Date(c.openTime).toISOString()}`;
          } else {
            nextStatus = 'sl_reached';
            realizedR = -1.0;
            evalNote = `Stop Loss reached at candle ${new Date(c.openTime).toISOString()}`;
          }
          break;
        }
        if (hitTp3 && tp3 !== null) {
          nextStatus = 'tp3_reached';
          realizedR = Number(((tp3 - entryMid) / risk).toFixed(2));
          evalNote = `TP3 reached at candle ${new Date(c.openTime).toISOString()}`;
          break;
        } else if (hitTp2 && tp2 !== null && nextStatus !== 'tp2_reached') {
          nextStatus = 'tp2_reached';
          realizedR = Number(((tp2 - entryMid) / risk).toFixed(2));
          evalNote = `TP2 reached at candle ${new Date(c.openTime).toISOString()}`;
        } else if (hitTp1 && nextStatus === 'active') {
          nextStatus = 'tp1_reached';
          realizedR = Number(((tp1 - entryMid) / risk).toFixed(2));
          evalNote = `TP1 reached at candle ${new Date(c.openTime).toISOString()}`;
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

        if (hitSl && (hitTp1 || hitTp2 || hitTp3) && nextStatus === 'active') {
          nextStatus = 'outcome_uncertain';
          evalNote = 'Both SL and TP bounds were touched within the same OHLC candle without tick-level order.';
          break;
        }
        if (hitSl) {
          if (nextStatus === 'tp2_reached' && tp2 !== null) {
            realizedR = Number(((entryMid - tp2) / risk).toFixed(2));
            nextStatus = 'closed';
            evalNote = `TP2 banked before trailing SL (+${realizedR}R) at ${new Date(c.openTime).toISOString()}`;
          } else if (nextStatus === 'tp1_reached') {
            realizedR = 0.5;
            nextStatus = 'closed';
            evalNote = `TP1 banked before trailing SL (+0.50R) at ${new Date(c.openTime).toISOString()}`;
          } else {
            nextStatus = 'sl_reached';
            realizedR = -1.0;
            evalNote = `Stop Loss reached at candle ${new Date(c.openTime).toISOString()}`;
          }
          break;
        }
        if (hitTp3 && tp3 !== null) {
          nextStatus = 'tp3_reached';
          realizedR = Number(((entryMid - tp3) / risk).toFixed(2));
          evalNote = `TP3 reached at candle ${new Date(c.openTime).toISOString()}`;
          break;
        } else if (hitTp2 && tp2 !== null && nextStatus !== 'tp2_reached') {
          nextStatus = 'tp2_reached';
          realizedR = Number(((entryMid - tp2) / risk).toFixed(2));
          evalNote = `TP2 reached at candle ${new Date(c.openTime).toISOString()}`;
        } else if (hitTp1 && nextStatus === 'active') {
          nextStatus = 'tp1_reached';
          realizedR = Number(((entryMid - tp1) / risk).toFixed(2));
          evalNote = `TP1 reached at candle ${new Date(c.openTime).toISOString()}`;
        }
      }
    }

    // Handle TTL expiry for active/partial-TP signals
    if (sig.expiresAt && sig.expiresAt <= now) {
      if (nextStatus === 'active' || nextStatus === 'pending_entry') {
        nextStatus = 'expired';
        realizedR = realizedR ?? 0;
        evalNote = 'Signal validity window expired cleanly without hitting SL or TP1.';
      } else if (nextStatus === 'tp1_reached' || nextStatus === 'tp2_reached') {
        const hitLabel = nextStatus === 'tp2_reached' ? 'TP2' : 'TP1';
        nextStatus = 'closed';
        evalNote = `${hitLabel} banked before validity window closed (+${realizedR ?? 0.5}R).`;
      }
    }

    const isTerminal = ['tp3_reached', 'sl_reached', 'outcome_uncertain', 'expired', 'invalidated', 'cancelled', 'closed'].includes(
      nextStatus
    );

    const durationMinutes = Math.max(1, Math.round((now.getTime() - new Date(sig.publishedAt).getTime()) / 60000));

    if (nextStatus !== sig.status || Math.abs(maxFavorable - Number(sig.mfeR || 0)) > 0.05 || (isTerminal && !sig.closedAt)) {
      await db
        .update(tradingSignals)
        .set({
          status: nextStatus,
          mfeR: maxFavorable.toFixed(4),
          maeR: maxAdverse.toFixed(4),
          realizedR: realizedR !== null ? realizedR.toFixed(4) : sig.realizedR,
          durationMinutes,
          closedAt: isTerminal ? sig.closedAt || now : sig.closedAt,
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

function isActiveSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (['active', 'pending_entry'].includes(s.status)) return true;
  if (['tp1_reached', 'tp2_reached'].includes(s.status) && !s.closedAt) return true;
  return false;
}

function isWinSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (isActiveSignal(s)) return false;
  if (s.status === 'tp3_reached') return true;
  if (['tp1_reached', 'tp2_reached'].includes(s.status) && Boolean(s.closedAt)) return true;
  if (s.status === 'closed' && s.realizedR !== null && Number(s.realizedR) > 0) return true;
  return false;
}

function isLossSignal(s: typeof tradingSignals.$inferSelect): boolean {
  if (isActiveSignal(s)) return false;
  if (s.status === 'sl_reached') return true;
  if (s.status === 'closed' && (s.realizedR === null || Number(s.realizedR) <= 0)) return true;
  return false;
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

  const wins = filtered.filter(isWinSignal);
  const losses = filtered.filter(isLossSignal);
  const uncertain = filtered.filter((s) => s.status === 'outcome_uncertain');
  const expired = filtered.filter((s) => ['expired', 'invalidated', 'cancelled'].includes(s.status));
  const active = filtered.filter(isActiveSignal);

  const decidedCount = wins.length + losses.length;
  const winRatePct = decidedCount > 0 ? Number(((wins.length / decidedCount) * 100).toFixed(2)) : 0;

  let grossWinR = 0;
  let grossLossR = 0;
  let totalR = 0;
  let totalDuration = 0;
  let durationCount = 0;
  let rrSum = 0;
  let rrCount = 0;

  let cumR = 0;
  let peakR = 0;
  let maxDrawdownR = 0;

  for (const s of [...filtered].reverse()) {
    const won = isWinSignal(s);
    const lost = isLossSignal(s);
    const r =
      s.realizedR !== null
        ? Number(s.realizedR)
        : won
        ? 1.5
        : lost
        ? -1
        : 0;

    if (won || lost) {
      totalR += r;
      if (r > 0) grossWinR += r;
      else grossLossR += Math.abs(r);
      cumR += r;
      if (cumR > peakR) peakR = cumR;
      const dd = peakR - cumR;
      if (dd > maxDrawdownR) maxDrawdownR = dd;

      const parsedRr = parseRiskRewardNumber(s.riskReward);
      if (parsedRr !== null) {
        rrSum += parsedRr;
        rrCount++;
      }
    }
    if (s.durationMinutes && !isActiveSignal(s)) {
      totalDuration += s.durationMinutes;
      durationCount++;
    }
  }

  const profitFactor =
    grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : grossWinR > 0 ? 99.0 : 0;

  const avgRiskReward = rrCount > 0 ? Number((rrSum / rrCount).toFixed(2)) : 0;

  const byStrategy: Record<string, { total: number; wins: number; losses: number }> = {};
  const byInstrument: Record<string, { total: number; wins: number; losses: number }> = {};
  const pairAcc = new Map<
    string,
    {
      pair: string;
      total: number;
      closed: number;
      active: number;
      wins: number;
      losses: number;
      grossWinR: number;
      grossLossR: number;
      netR: number;
    }
  >();
  const tfAcc = new Map<
    string,
    {
      timeframe: string;
      total: number;
      closed: number;
      active: number;
      wins: number;
      losses: number;
      grossWinR: number;
      grossLossR: number;
      netR: number;
    }
  >();

  for (const s of filtered) {
    const won = isWinSignal(s);
    const lost = isLossSignal(s);
    const open = isActiveSignal(s);
    const r =
      s.realizedR !== null
        ? Number(s.realizedR)
        : won
        ? 1.5
        : lost
        ? -1
        : 0;

    const stKey = s.strategyCode || 'manual';
    if (!byStrategy[stKey]) byStrategy[stKey] = { total: 0, wins: 0, losses: 0 };
    byStrategy[stKey].total++;
    if (won) byStrategy[stKey].wins++;
    if (lost) byStrategy[stKey].losses++;

    if (!byInstrument[s.instrument]) byInstrument[s.instrument] = { total: 0, wins: 0, losses: 0 };
    byInstrument[s.instrument].total++;
    if (won) byInstrument[s.instrument].wins++;
    if (lost) byInstrument[s.instrument].losses++;

    const pairRow = pairAcc.get(s.instrument) || {
      pair: s.instrument,
      total: 0,
      closed: 0,
      active: 0,
      wins: 0,
      losses: 0,
      grossWinR: 0,
      grossLossR: 0,
      netR: 0,
    };
    pairRow.total++;
    if (open) pairRow.active++;
    else pairRow.closed++;
    if (won) {
      pairRow.wins++;
      pairRow.grossWinR += Math.max(0, r);
      pairRow.netR += r;
    } else if (lost) {
      pairRow.losses++;
      pairRow.grossLossR += Math.abs(r);
      pairRow.netR += r;
    }
    pairAcc.set(s.instrument, pairRow);

    const tfKey = s.timeframe || 'H4';
    const tfRow = tfAcc.get(tfKey) || {
      timeframe: tfKey,
      total: 0,
      closed: 0,
      active: 0,
      wins: 0,
      losses: 0,
      grossWinR: 0,
      grossLossR: 0,
      netR: 0,
    };
    tfRow.total++;
    if (open) tfRow.active++;
    else tfRow.closed++;
    if (won) {
      tfRow.wins++;
      tfRow.grossWinR += Math.max(0, r);
      tfRow.netR += r;
    } else if (lost) {
      tfRow.losses++;
      tfRow.grossLossR += Math.abs(r);
      tfRow.netR += r;
    }
    tfAcc.set(tfKey, tfRow);
  }

  const byPair = Array.from(pairAcc.values()).map((row) => {
    const decided = row.wins + row.losses;
    return {
      pair: row.pair,
      total: row.total,
      closed: row.closed,
      active: row.active,
      wins: row.wins,
      losses: row.losses,
      winRatePct: decided > 0 ? Number(((row.wins / decided) * 100).toFixed(2)) : 0,
      netR: Number(row.netR.toFixed(2)),
      avgR: decided > 0 ? Number((row.netR / decided).toFixed(2)) : 0,
      profitFactor:
        row.grossLossR > 0 ? Number((row.grossWinR / row.grossLossR).toFixed(2)) : row.grossWinR > 0 ? 99.0 : 0,
    };
  });

  const byTimeframe = Array.from(tfAcc.values()).map((row) => {
    const decided = row.wins + row.losses;
    return {
      timeframe: row.timeframe,
      total: row.total,
      closed: row.closed,
      active: row.active,
      wins: row.wins,
      losses: row.losses,
      winRatePct: decided > 0 ? Number(((row.wins / decided) * 100).toFixed(2)) : 0,
      netR: Number(row.netR.toFixed(2)),
      avgR: decided > 0 ? Number((row.netR / decided).toFixed(2)) : 0,
      profitFactor:
        row.grossLossR > 0 ? Number((row.grossWinR / row.grossLossR).toFixed(2)) : row.grossWinR > 0 ? 99.0 : 0,
    };
  });

  const closedCount = decidedCount + expired.length + uncertain.length;
  const tp3Hits = wins.filter((s) => s.status === 'tp3_reached').length;
  const tp2Hits = wins.filter(
    (s) =>
      s.status === 'tp3_reached' ||
      s.status === 'tp2_reached' ||
      (s.status === 'closed' && Boolean(s.evaluationNotes?.includes('TP2')))
  ).length;
  const tp1Hits = wins.length;
  const avgRealizedR = decidedCount > 0 ? Number((totalR / decidedCount).toFixed(2)) : 0;
  const tp1HitRatePct = decidedCount > 0 ? Number(((tp1Hits / decidedCount) * 100).toFixed(2)) : 0;
  const tp2HitRatePct = decidedCount > 0 ? Number(((tp2Hits / decidedCount) * 100).toFixed(2)) : 0;
  const tp3HitRatePct = decidedCount > 0 ? Number(((tp3Hits / decidedCount) * 100).toFixed(2)) : 0;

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
    avgRiskReward,
    avgDurationMinutes: durationCount > 0 ? Math.round(totalDuration / durationCount) : 0,
    maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    byStrategy,
    byInstrument,
    byPair,
    byTimeframe,
    summary: {
      totalSignals: filtered.length,
      closedCount,
      activeCount: active.length,
      wins: wins.length,
      losses: losses.length,
      expiredCount: expired.length,
      uncertainCount: uncertain.length,
      winRatePct,
      tp1Hits,
      tp2Hits,
      tp3Hits,
      tp1HitRatePct,
      tp2HitRatePct,
      tp3HitRatePct,
      avgRealizedR,
      avgRiskReward,
      expectancyR: avgRealizedR,
      profitFactor,
      netHypotheticalR: Number(totalR.toFixed(2)),
      maxDrawdownR: Number(maxDrawdownR.toFixed(2)),
    },
    signals: filtered,
    methodologyNote:
      'Quantitative signal performance is computed strictly from settled/decided outcomes using equal unit risk (1R). Active/pending signals are excluded from Win Rate, Profit Factor, and Expectancy.',
  };
}
