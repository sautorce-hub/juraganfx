import { and, desc, eq, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { parseSpreadsheetBuffer } from '../utils/spreadsheet.ts';
import {
  economicEvents,
  riskAlerts,
  tradingJournalEntries,
  tradingJournalImports,
  userRiskSettings,
} from '../../db/schema.ts';
import { LedgerError } from './ledger.ts';

export interface JournalAnalytics {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePct: number;
  profitFactor: number;
  netPnlUsd: number;
  grossProfitUsd: number;
  grossLossUsd: number;
  avgWinUsd: number;
  avgLossUsd: number;
  avgRMultiple: number;
  maxDrawdownUsd: number;
  avgHoldMinutes: number;
  planAdherencePct: number;
  byInstrument: Array<{ key: string; trades: number; pnlUsd: number; winRatePct: number }>;
  bySession: Array<{ key: string; trades: number; pnlUsd: number; winRatePct: number }>;
  byStrategy: Array<{ key: string; trades: number; pnlUsd: number; winRatePct: number }>;
  byWeekday: Array<{ key: string; trades: number; pnlUsd: number }>;
  equityCurve: Array<{ date: string; equityUsd: number; drawdownUsd: number }>;
}

export function computeJournalAnalytics(
  entries: Array<typeof tradingJournalEntries.$inferSelect>,
  startingBalance = 0
): JournalAnalytics {
  const closed = [...entries]
    .filter((e) => e.closeTime !== null || e.exitPrice !== null || Number(e.pnlUsd) !== 0)
    .sort((a, b) => new Date(a.openTime).getTime() - new Date(b.openTime).getTime());

  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let totalR = 0;
  let rCount = 0;
  let totalHoldMin = 0;
  let holdCount = 0;
  let followedCount = 0;

  let cumPnl = startingBalance;
  let peak = startingBalance;
  let maxDd = 0;
  const equityCurve: Array<{ date: string; equityUsd: number; drawdownUsd: number }> = [];

  const instMap = new Map<string, { trades: number; wins: number; pnl: number }>();
  const sessMap = new Map<string, { trades: number; wins: number; pnl: number }>();
  const stratMap = new Map<string, { trades: number; wins: number; pnl: number }>();
  const dayMap = new Map<string, { trades: number; pnl: number }>();
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  for (const e of closed) {
    // Sign convention (MT5-style, signed amounts): pnlUsd is the gross
    // trade result; commissionUsd is ALWAYS a cost (<= 0, normalized at
    // write time); swapUsd is signed (negative = charge, positive =
    // overnight credit). Net = gross + commission + swap.
    const net = Number(e.pnlUsd || 0) + Number(e.commissionUsd || 0) + Number(e.swapUsd || 0);
    if (net > 0) {
      wins++;
      grossProfit += net;
    } else if (net < 0) {
      losses++;
      grossLoss += Math.abs(net);
    }

    if (e.rMultiple !== null) {
      totalR += Number(e.rMultiple);
      rCount++;
    }
    if (e.closeTime) {
      const mins = Math.max(1, Math.round((new Date(e.closeTime).getTime() - new Date(e.openTime).getTime()) / 60000));
      totalHoldMin += mins;
      holdCount++;
    }
    if (e.followedPlan) followedCount++;

    cumPnl += net;
    if (cumPnl > peak) peak = cumPnl;
    const dd = Math.max(0, peak - cumPnl);
    if (dd > maxDd) maxDd = dd;

    equityCurve.push({
      date: new Date(e.closeTime || e.openTime).toISOString().slice(0, 10),
      equityUsd: Number(cumPnl.toFixed(2)),
      drawdownUsd: Number(dd.toFixed(2)),
    });

    const addGroup = (map: Map<string, { trades: number; wins: number; pnl: number }>, key: string) => {
      const cur = map.get(key) || { trades: 0, wins: 0, pnl: 0 };
      cur.trades++;
      if (net > 0) cur.wins++;
      cur.pnl += net;
      map.set(key, cur);
    };

    addGroup(instMap, e.symbol);
    addGroup(sessMap, e.sessionTag || 'Unknown');
    addGroup(stratMap, e.strategyTag || 'Discretionary');

    const dayName = weekdays[new Date(e.openTime).getUTCDay()];
    const curDay = dayMap.get(dayName) || { trades: 0, pnl: 0 };
    curDay.trades++;
    curDay.pnl += net;
    dayMap.set(dayName, curDay);
  }

  const totalTrades = closed.length;
  const formatGroups = (map: Map<string, { trades: number; wins: number; pnl: number }>) =>
    Array.from(map.entries()).map(([key, v]) => ({
      key,
      trades: v.trades,
      pnlUsd: Number(v.pnl.toFixed(2)),
      winRatePct: v.trades > 0 ? Number(((v.wins / v.trades) * 100).toFixed(1)) : 0,
    }));

  return {
    totalTrades,
    winningTrades: wins,
    losingTrades: losses,
    winRatePct: totalTrades > 0 ? Number(((wins / totalTrades) * 100).toFixed(1)) : 0,
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99 : 0,
    netPnlUsd: Number((grossProfit - grossLoss).toFixed(2)),
    grossProfitUsd: Number(grossProfit.toFixed(2)),
    grossLossUsd: Number(grossLoss.toFixed(2)),
    avgWinUsd: wins > 0 ? Number((grossProfit / wins).toFixed(2)) : 0,
    avgLossUsd: losses > 0 ? Number((grossLoss / losses).toFixed(2)) : 0,
    avgRMultiple: rCount > 0 ? Number((totalR / rCount).toFixed(2)) : 0,
    maxDrawdownUsd: Number(maxDd.toFixed(2)),
    avgHoldMinutes: holdCount > 0 ? Math.round(totalHoldMin / holdCount) : 0,
    planAdherencePct: totalTrades > 0 ? Number(((followedCount / totalTrades) * 100).toFixed(1)) : 0,
    byInstrument: formatGroups(instMap),
    bySession: formatGroups(sessMap),
    byStrategy: formatGroups(stratMap),
    byWeekday: Array.from(dayMap.entries()).map(([key, v]) => ({
      key,
      trades: v.trades,
      pnlUsd: Number(v.pnl.toFixed(2)),
    })),
    equityCurve,
  };
}

export async function getUserJournalDashboard(userId: number) {
  const entries = await db
    .select()
    .from(tradingJournalEntries)
    .where(eq(tradingJournalEntries.userId, userId))
    .orderBy(desc(tradingJournalEntries.openTime))
    .limit(200);

  const imports = await db
    .select()
    .from(tradingJournalImports)
    .where(eq(tradingJournalImports.userId, userId))
    .orderBy(desc(tradingJournalImports.createdAt))
    .limit(10);

  const analytics = computeJournalAnalytics(entries);
  return { entries, imports, analytics };
}

export async function createJournalEntry(
  userId: number,
  input: {
    symbol: string;
    direction: 'BUY' | 'SELL';
    lotSize: number;
    entryPrice: number;
    exitPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    openTime?: string;
    closeTime?: string | null;
    commissionUsd?: number;
    swapUsd?: number;
    pnlUsd: number;
    rMultiple?: number | null;
    strategyTag?: string;
    sessionTag?: string;
    emotionsTag?: string;
    notes?: string;
    lessonsLearned?: string;
    mistakesTag?: string | null;
    screenshotBase64?: string | null;
    followedPlan?: boolean;
  }
) {
  let computedR = input.rMultiple ?? null;
  if (computedR === null && input.stopLoss && input.exitPrice && input.entryPrice !== input.stopLoss) {
    const risk = Math.abs(input.entryPrice - input.stopLoss);
    const move = input.direction === 'BUY' ? input.exitPrice - input.entryPrice : input.entryPrice - input.exitPrice;
    computedR = Number((move / risk).toFixed(2));
  }

  const [entry] = await db
    .insert(tradingJournalEntries)
    .values({
      userId,
      symbol: input.symbol.toUpperCase(),
      direction: input.direction,
      lotSize: input.lotSize.toFixed(4),
      entryPrice: input.entryPrice.toFixed(6),
      exitPrice: input.exitPrice ? input.exitPrice.toFixed(6) : null,
      stopLoss: input.stopLoss ? input.stopLoss.toFixed(6) : null,
      takeProfit: input.takeProfit ? input.takeProfit.toFixed(6) : null,
      openTime: input.openTime ? new Date(input.openTime) : new Date(),
      closeTime: input.closeTime ? new Date(input.closeTime) : new Date(),
      commissionUsd: (-Math.abs(input.commissionUsd ?? 0)).toFixed(4), // commission is always a cost (<= 0)
      swapUsd: (input.swapUsd ?? 0).toFixed(4),
      pnlUsd: input.pnlUsd.toFixed(4),
      rMultiple: computedR !== null ? computedR.toFixed(4) : null,
      strategyTag: input.strategyTag || 'Discretionary',
      sessionTag: input.sessionTag || 'London',
      emotionsTag: input.emotionsTag || 'Calm',
      notes: input.notes || '',
      lessonsLearned: input.lessonsLearned || '',
      mistakesTag: input.mistakesTag || null,
      screenshotBase64: input.screenshotBase64 || null,
      followedPlan: input.followedPlan ?? true,
      source: 'manual',
    })
    .returning();

  return entry;
}

export async function parseAndImportJournalFile(
  userId: number,
  fileName: string,
  buffer: Buffer
) {
  const lower = fileName.toLowerCase();
  const existingTicketsRows = await db
    .select({ ticket: tradingJournalEntries.externalTicket })
    .from(tradingJournalEntries)
    .where(eq(tradingJournalEntries.userId, userId));
  const existingTickets = new Set(existingTicketsRows.map((r) => r.ticket).filter(Boolean));

  const parsedRows: Array<{
    externalTicket: string | null;
    symbol: string;
    direction: 'BUY' | 'SELL';
    lotSize: number;
    entryPrice: number;
    exitPrice: number | null;
    stopLoss: number | null;
    takeProfit: number | null;
    openTime: Date;
    closeTime: Date | null;
    commissionUsd: number;
    swapUsd: number;
    pnlUsd: number;
  }> = [];

  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    const html = buffer.toString('utf8');
    // Parse standard MT4/MT5 HTML trade table rows safely without evaluating HTML
    const trMatches = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (const tr of trMatches) {
      const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
        m[1].replace(/<[^>]+>/g, '').trim()
      );
      if (tds.length >= 10) {
        const typeStr = tds.find((c) => /^(buy|sell)$/i.test(c));
        const ticket = /^\d{5,}$/.test(tds[0]) ? tds[0] : null;
        if (!typeStr || !ticket) continue;
        const symbolRaw = tds.find((c) => /^[A-Z]{6}$|XAUUSD|XAGUSD/i.test(c));
        if (!symbolRaw) continue;
        const symbol = symbolRaw.toUpperCase();
        const nums = tds.map((c) => Number(c.replace(/\s+/g, '').replace(',', '.'))).filter((n) => Number.isFinite(n));
        if (nums.length >= 4) {
          parsedRows.push({
            externalTicket: ticket,
            symbol: symbol.length === 6 && !symbol.includes('/') ? `${symbol.slice(0, 3)}/${symbol.slice(3)}` : symbol,
            direction: typeStr.toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
            lotSize: Math.max(0.01, nums[1] || 0.1),
            entryPrice: nums[2] || 1,
            stopLoss: nums[3] || null,
            takeProfit: nums[4] || null,
            exitPrice: nums[5] || null,
            commissionUsd: nums[6] || 0,
            swapUsd: nums[7] || 0,
            pnlUsd: nums[nums.length - 1] || 0,
            openTime: (() => { const d = tds.map((c) => new Date(c.replace(/\./g, '-'))).find((x) => !Number.isNaN(x.getTime())); return d || new Date(NaN); })(),
            closeTime: (() => { const ds = tds.map((c) => new Date(c.replace(/\./g, '-'))).filter((x) => !Number.isNaN(x.getTime())); return ds[1] || ds[0] || null; })(),
          });
        }
      }
    }
  } else {
    let jsonRows: Record<string, string>[];
    try {
      const parsed = await parseSpreadsheetBuffer(buffer, fileName);
      jsonRows = parsed.rows;
    } catch (err) {
      throw new LedgerError(
        err instanceof Error ? err.message : 'Uploaded file contains no readable worksheet',
        400
      );
    }

    for (const row of jsonRows) {
      const keys = Object.keys(row);
      const findVal = (patterns: string[]) => {
        const matchKey = keys.find((k) => patterns.some((p) => k.toLowerCase().includes(p)));
        return matchKey ? row[matchKey] : undefined;
      };
      const rawDir = String(findVal(['type', 'direction', 'side']) || '').toUpperCase();
      if (!rawDir.includes('BUY') && !rawDir.includes('SELL')) continue;
      const ticketVal = findVal(['ticket', 'order', 'position', 'deal']);
      const symVal = findVal(['symbol', 'instrument', 'pair']);
      if (!symVal) continue;
      const symRaw = String(symVal).toUpperCase().trim();
      const lots = Number(findVal(['volume', 'lot', 'size']));
      if (!Number.isFinite(lots) || lots <= 0) continue;
      const entry = Number(findVal(['open price', 'entry', 'price']) || 0);
      const exit = Number(findVal(['close price', 'exit']) || 0) || null;
      const sl = Number(findVal(['s/l', 'sl', 'stop']) || 0) || null;
      const tp = Number(findVal(['t/p', 'tp', 'take']) || 0) || null;
      const comm = Number(findVal(['commission', 'comm']) || 0) || 0;
      const swap = Number(findVal(['swap']) || 0) || 0;
      const pnl = Number(findVal(['profit', 'pnl', 'net']) || 0) || 0;
      const openTimeRaw = findVal(['open time', 'opentime', 'time']);
      const closeTimeRaw = findVal(['close time', 'closetime']);

      if (!Number.isFinite(entry) || entry <= 0) continue;

      parsedRows.push({
        externalTicket: ticketVal ? String(ticketVal).trim() : null,
        symbol: symRaw.length === 6 && !symRaw.includes('/') ? `${symRaw.slice(0, 3)}/${symRaw.slice(3)}` : symRaw,
        direction: rawDir.includes('SELL') ? 'SELL' : 'BUY',
        lotSize: lots,
        entryPrice: entry,
        exitPrice: exit,
        stopLoss: sl,
        takeProfit: tp,
        openTime: openTimeRaw ? new Date(String(openTimeRaw)) : new Date(NaN),
        closeTime: closeTimeRaw ? new Date(String(closeTimeRaw)) : null,
        commissionUsd: comm,
        swapUsd: swap,
        pnlUsd: pnl,
      });
    }
  }

  let importedRows = 0;
  let skippedDuplicates = 0;

  for (const r of parsedRows) {
    if (Number.isNaN(r.openTime.getTime())) continue;
    if (r.externalTicket && existingTickets.has(r.externalTicket)) {
      skippedDuplicates++;
      continue;
    }
    if (r.externalTicket) existingTickets.add(r.externalTicket);

    await db.insert(tradingJournalEntries).values({
      userId,
      externalTicket: r.externalTicket,
      symbol: r.symbol,
      direction: r.direction,
      lotSize: r.lotSize.toFixed(4),
      entryPrice: r.entryPrice.toFixed(6),
      exitPrice: r.exitPrice ? r.exitPrice.toFixed(6) : null,
      stopLoss: r.stopLoss ? r.stopLoss.toFixed(6) : null,
      takeProfit: r.takeProfit ? r.takeProfit.toFixed(6) : null,
      openTime: r.openTime,
      closeTime: r.closeTime && !Number.isNaN(r.closeTime.getTime()) ? r.closeTime : null,
      commissionUsd: (-Math.abs(r.commissionUsd)).toFixed(4), // commission is always a cost (<= 0), same convention as manual entries
      swapUsd: r.swapUsd.toFixed(4),
      pnlUsd: r.pnlUsd.toFixed(4),
      strategyTag: 'MT4/MT5 Statement',
      sessionTag: 'Imported',
      followedPlan: false,
      source: 'mt_import',
    });
    importedRows++;
  }

  const format = lower.endsWith('.html') || lower.endsWith('.htm') ? 'mt_html' : lower.endsWith('.xlsx') ? 'xlsx' : 'csv';
  const [importRec] = await db
    .insert(tradingJournalImports)
    .values({
      userId,
      fileName,
      format,
      totalRows: parsedRows.length,
      importedRows,
      skippedDuplicates,
    })
    .returning();

  return importRec;
}

export async function getAndEvaluateRiskGuardian(userId: number) {
  let [settings] = await db.select().from(userRiskSettings).where(eq(userRiskSettings.userId, userId));
  if (!settings) {
    [settings] = await db
      .insert(userRiskSettings)
      .values({ userId })
      .onConflictDoNothing()
      .returning();
    if (!settings) {
      [settings] = await db.select().from(userRiskSettings).where(eq(userRiskSettings.userId, userId));
    }
  }

  const now = new Date();
  const wibNow = new Date(now.getTime() + 7 * 3600 * 1000);
  const dayStart = new Date(Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate()) - 7 * 3600 * 1000);
  const weekStart = new Date(now.getTime() - 7 * 86400 * 1000);

  const recentEntries = await db
    .select()
    .from(tradingJournalEntries)
    .where(and(eq(tradingJournalEntries.userId, userId), gte(tradingJournalEntries.openTime, weekStart)))
    .orderBy(desc(tradingJournalEntries.openTime));

  const todayEntries = recentEntries.filter((e) => new Date(e.openTime) >= dayStart);
  const equity = Math.max(1, Number(settings.accountEquityUsd));
  const dailyPnl = todayEntries.reduce((s, e) => s + Number(e.pnlUsd || 0), 0);
  const weeklyPnl = recentEntries.reduce((s, e) => s + Number(e.pnlUsd || 0), 0);
  const dailyLossPct = dailyPnl < 0 ? (Math.abs(dailyPnl) / equity) * 100 : 0;
  const weeklyLossPct = weeklyPnl < 0 ? (Math.abs(weeklyPnl) / equity) * 100 : 0;

  let lossStreak = 0;
  for (const e of recentEntries) {
    if (Number(e.pnlUsd || 0) < 0) lossStreak++;
    else break;
  }

  const highImpactUpcoming = await db
    .select()
    .from(economicEvents)
    .where(and(eq(economicEvents.impact, 'high'), gte(economicEvents.eventTime, now)))
    .limit(5);

  const activeWarnings: Array<{ ruleCode: string; severity: 'info' | 'warning' | 'critical'; title: string; message: string }> = [];

  if (dailyLossPct >= Number(settings.maxDailyLossPct)) {
    activeWarnings.push({
      ruleCode: 'daily_loss_limit',
      severity: 'critical',
      title: 'Batas Kerugian Harian Tercapai / Daily Loss Limit Exceeded',
      message: `Kerugian jurnal hari ini (${dailyLossPct.toFixed(2)}%) mencapai batas konfigurasi (${settings.maxDailyLossPct}%). Pertimbangkan berhenti trading hari ini.`,
    });
  }
  if (weeklyLossPct >= Number(settings.maxWeeklyLossPct)) {
    activeWarnings.push({
      ruleCode: 'weekly_loss_limit',
      severity: 'critical',
      title: 'Batas Drawdown Mingguan Tercapai / Weekly Drawdown Limit',
      message: `Drawdown 7 hari (${weeklyLossPct.toFixed(2)}%) mencapai batas (${settings.maxWeeklyLossPct}%).`,
    });
  }
  if (todayEntries.length > settings.maxDailyTrades) {
    activeWarnings.push({
      ruleCode: 'over_trading_frequency',
      severity: 'warning',
      title: 'Frekuensi Over-Trading Terdeteksi',
      message: `Tercatat ${todayEntries.length} posisi hari ini (batas Anda: ${settings.maxDailyTrades} transaksi).`,
    });
  }
  if (lossStreak >= settings.pauseOnLossStreak) {
    activeWarnings.push({
      ruleCode: 'consecutive_losses_pause',
      severity: 'warning',
      title: 'Jeda Disarankan Setelah Kerugian Beruntun',
      message: `Terjadi ${lossStreak} transaksi rugi berturut-turut. Evaluasi setup sebelum membuka posisi baru.`,
    });
  }
  if (settings.avoidHighImpactNews && highImpactUpcoming.length > 0) {
    activeWarnings.push({
      ruleCode: 'high_impact_news_window',
      severity: 'info',
      title: 'Agenda Berita Berimpak Tinggi Mendatang',
      message: `${highImpactUpcoming[0].currency} ${highImpactUpcoming[0].title} dijadwalkan pada ${highImpactUpcoming[0].eventTime.toISOString()}.`,
    });
  }

  // Persist new alerts cleanly if none logged in the last 12h for the same rule
  const existingAlerts = await db
    .select()
    .from(riskAlerts)
    .where(and(eq(riskAlerts.userId, userId), eq(riskAlerts.isAcknowledged, false)))
    .orderBy(desc(riskAlerts.createdAt))
    .limit(20);

  for (const w of activeWarnings) {
    if (!existingAlerts.some((a) => a.ruleCode === w.ruleCode && Date.now() - new Date(a.createdAt).getTime() < 12 * 3600 * 1000)) {
      await db.insert(riskAlerts).values({
        userId,
        ruleCode: w.ruleCode,
        severity: w.severity,
        title: w.title,
        message: w.message,
      });
    }
  }

  const alertsList = await db
    .select()
    .from(riskAlerts)
    .where(eq(riskAlerts.userId, userId))
    .orderBy(desc(riskAlerts.createdAt))
    .limit(20);

  return {
    settings,
    metrics: {
      dailyTradesCount: todayEntries.length,
      dailyPnlUsd: Number(dailyPnl.toFixed(2)),
      dailyLossPct: Number(dailyLossPct.toFixed(2)),
      weeklyPnlUsd: Number(weeklyPnl.toFixed(2)),
      weeklyLossPct: Number(weeklyLossPct.toFixed(2)),
      consecutiveLosses: lossStreak,
    },
    activeWarnings,
    alertsHistory: alertsList,
    availableChecks: [
      'Daily & weekly loss percentage vs configured equity (based on Smart Journal)',
      'Trade frequency / over-trading counter',
      'Consecutive loss streak pause trigger',
      'High-impact economic event proximity alert',
    ],
    unavailableChecks: [
      'Real-time live broker floating drawdown, open leverage margin %, and live open position correlation (Partner IB APIs do not expose live open ticket telemetry without terminal sync).',
    ],
  };
}

export async function updateRiskSettings(
  userId: number,
  input: {
    accountEquityUsd?: number;
    maxRiskPerTradePct?: number;
    maxDailyLossPct?: number;
    maxWeeklyLossPct?: number;
    maxDailyTrades?: number;
    pauseOnLossStreak?: number;
    avoidHighImpactNews?: boolean;
  }
) {
  const existingRows = await db
    .select()
    .from(userRiskSettings)
    .where(eq(userRiskSettings.userId, userId));

  if (existingRows.length === 0) {
    await db
      .insert(userRiskSettings)
      .values({ userId })
      .onConflictDoNothing();
  }

  const patch: Partial<typeof userRiskSettings.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (input.accountEquityUsd !== undefined) patch.accountEquityUsd = input.accountEquityUsd.toFixed(2);
  if (input.maxRiskPerTradePct !== undefined) patch.maxRiskPerTradePct = input.maxRiskPerTradePct.toFixed(2);
  if (input.maxDailyLossPct !== undefined) patch.maxDailyLossPct = input.maxDailyLossPct.toFixed(2);
  if (input.maxWeeklyLossPct !== undefined) patch.maxWeeklyLossPct = input.maxWeeklyLossPct.toFixed(2);
  if (input.maxDailyTrades !== undefined) patch.maxDailyTrades = input.maxDailyTrades;
  if (input.pauseOnLossStreak !== undefined) patch.pauseOnLossStreak = input.pauseOnLossStreak;
  if (input.avoidHighImpactNews !== undefined) patch.avoidHighImpactNews = input.avoidHighImpactNews;

  const [updated] = await db
    .update(userRiskSettings)
    .set(patch)
    .where(eq(userRiskSettings.userId, userId))
    .returning();

  return updated;
}

export async function acknowledgeRiskAlert(userId: number, alertId: number) {
  const [updated] = await db
    .update(riskAlerts)
    .set({ isAcknowledged: true })
    .where(and(eq(riskAlerts.id, alertId), eq(riskAlerts.userId, userId)))
    .returning();
  return updated || null;
}

