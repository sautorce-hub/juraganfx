import crypto from 'node:crypto';
import { desc, and, eq, gte, lt, lte, or, isNull } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { economicEvents, marketInstruments, promotions, synchronizationJobs, synchronizationLogs } from '../../db/schema.ts';
import {
  generateMarketOutlook,
  getAiRuntimeConfig,
  getOrRefreshPairAiMarketSummary,
} from './aiAnalysis.ts';
import { ExnessPartnerAdapter } from './brokers/exnessAdapter.ts';
import { HfmPartnerAdapter } from './brokers/hfmAdapter.ts';
import { syncAllCommunityAccess } from './community.ts';
import { runMembershipAndRewardLifecycle } from './gamification.ts';
import { runPeriodicIbAffiliationAudit } from './ibVerification.ts';
import { refreshUsdToIdrRate } from './marketData.ts';
import { runMarketScannerPass } from './marketScanner.ts';
import { syncAuthorizedEconomicCalendar } from './newsAnalyzer.ts';
import { syncSupportedInstrumentsCandles } from './ohlcvProvider.ts';
import { replayRecentHistoricalSignalsIfEmpty, runAutomatedSignalScan, SIGNAL_ALLOWED_PAIRS } from './signalEngine.ts';
import { evaluateSignalLifecycleTick } from './signalMonitor.ts';
import { processNotificationQueue } from './telegram.ts';
import { enqueueRecentMilestoneAlerts, enqueueRecentNewSignalAlerts } from './signalAlerts.ts';
import { checkXauPriceAlerts } from './memberFeatures.ts';
import { runRobotTradingTick } from './robotTrading.ts';
import { runIbChangeAutoRecheck } from './ibChange.ts';
import { runDailySignalLearning } from './aiSignalLearning.ts';

const WORKER_ID = `worker-${crypto.randomBytes(4).toString('hex')}`;
let jobTimer: NodeJS.Timeout | null = null;

async function acquireJobLock(jobKey: string, leaseSeconds = 900): Promise<boolean> {
  const now = new Date();
  const lockUntil = new Date(now.getTime() + leaseSeconds * 1000);

  const updated = await db
    .update(synchronizationJobs)
    .set({ lockedUntil: lockUntil, lockedBy: WORKER_ID })
    .where(
      and(
        eq(synchronizationJobs.jobKey, jobKey),
        eq(synchronizationJobs.isEnabled, true),
        or(isNull(synchronizationJobs.lockedUntil), lt(synchronizationJobs.lockedUntil, now))
      )
    )
    .returning();

  return updated.length > 0;
}

async function releaseJobLock(jobKey: string, status: string, message: string, intervalSeconds: number) {
  const now = new Date();
  await db
    .update(synchronizationJobs)
    .set({
      lockedUntil: null,
      lockedBy: null,
      lastRunAt: now,
      nextRunAt: new Date(now.getTime() + intervalSeconds * 1000),
      lastStatus: status,
      lastMessage: message,
    })
    .where(eq(synchronizationJobs.jobKey, jobKey));
}

async function recordJobRun(params: {
  jobKey: string;
  brokerCode?: string | null;
  status: 'success' | 'error' | 'skipped';
  recordsProcessed: number;
  message: string;
  startedAt: Date;
  intervalSeconds: number;
}) {
  await db.insert(synchronizationLogs).values({
    jobKey: params.jobKey,
    brokerCode: params.brokerCode ?? null,
    status: params.status,
    recordsProcessed: params.recordsProcessed,
    errorMessage: params.status === 'error' ? params.message : null,
    startedAt: params.startedAt,
    finishedAt: new Date(),
  });
  await releaseJobLock(params.jobKey, params.status, params.message, params.intervalSeconds);
}

const runningJobs = new Set<string>();

// A single hung job handler must never stall the whole scheduler:
// one stuck execution used to hold its in-process guard forever, so
// every later tick skipped it silently and downstream jobs (candle
// sync, signal scan) starved with no error anywhere.
const JOB_EXECUTION_TIMEOUT_MS = 240_000;

export async function runJobByKey(jobKey: string, force = false) {
  const [job] = await db
    .select()
    .from(synchronizationJobs)
    .where(eq(synchronizationJobs.jobKey, jobKey));

  if (!job) throw new Error(`Unknown job: ${jobKey}`);
  if (!force && !job.isEnabled) {
    console.log(`[jobs] ${jobKey}: skipped (disabled)`);
    return { skipped: true, reason: 'disabled' };
  }
  if (runningJobs.has(jobKey)) {
    console.log(`[jobs] ${jobKey}: skipped (already_running_in_process — a previous execution never settled)`);
    return { skipped: true, reason: 'already_running_in_process' };
  }
  runningJobs.add(jobKey);
  try {
    const result = await Promise.race([
      runJobByKeyInner(jobKey, job, force),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Job ${jobKey} timed out after ${JOB_EXECUTION_TIMEOUT_MS / 1000}s`)), JOB_EXECUTION_TIMEOUT_MS)
      ),
    ]);
    return result;
  } catch (err) {
    // Timeout (or handler error escaping the inner try): release the
    // DB lease so the next tick can retry instead of waiting 900s.
    console.error(`[jobs] ${jobKey}: execution failed/timed out:`, err);
    await releaseJobLock(jobKey, 'error', err instanceof Error ? err.message : String(err), job.intervalSeconds).catch(() => null);
    return { skipped: true, reason: 'execution_timeout_or_error', error: err instanceof Error ? err.message : String(err) };
  } finally {
    runningJobs.delete(jobKey);
  }
}

async function runJobByKeyInner(
  jobKey: string,
  job: typeof synchronizationJobs.$inferSelect,
  force: boolean
) {

  const locked = await acquireJobLock(jobKey);
  if (!locked && !force) {
    console.log(`[jobs] ${jobKey}: skipped (locked_by_another_instance)`);
    return { skipped: true, reason: 'locked_by_another_instance' };
  }

  const startedAt = new Date();
  try {
    if (jobKey === 'exness_sync') {
      const res = await new ExnessPartnerAdapter().syncAll();
      await releaseJobLock(jobKey, res.status, res.message, job.intervalSeconds);
      return res;
    }

    if (jobKey === 'hfm_sync') {
      const res = await new HfmPartnerAdapter().syncAll();
      await releaseJobLock(jobKey, res.status, res.message, job.intervalSeconds);
      return res;
    }

    if (jobKey === 'exchange_rate_refresh') {
      const res = await refreshUsdToIdrRate();
      const msg = res.available ? `USD/IDR=${res.rate} (${res.source})` : 'Exchange rate provider unavailable';
      await recordJobRun({
        jobKey,
        status: res.available ? 'success' : 'error',
        recordsProcessed: res.available ? 1 : 0,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'expired_promo_cleanup') {
      const expired = await db
        .update(promotions)
        .set({ isActive: false })
        .where(and(eq(promotions.isActive, true), lte(promotions.expiresAt, new Date())))
        .returning();
      const msg = `Deactivated ${expired.length} expired promotions.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: expired.length,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return { deactivated: expired.length };
    }

    if (jobKey === 'market_data_sync') {
      const res = await syncSupportedInstrumentsCandles();
      const msg = `Synced ${res.candlesStored} OHLCV bars across ${res.instrumentsSynced} instruments (${res.errors.length} errors).`;
      await recordJobRun({
        jobKey,
        status: res.candlesStored === 0 && res.errors.length > 0 ? 'error' : 'success',
        recordsProcessed: res.candlesStored,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'signal_engine_scan') {
      if (process.env.TEST_USE_MEMORY_DB !== 'true' || process.env.ENABLE_LIVE_FEEDS_IN_TEST === 'true') {
        await syncSupportedInstrumentsCandles().catch(() => null);
      }
      const res = await runAutomatedSignalScan({
        timeframes: ['M5', 'M15'],
        symbols: [...SIGNAL_ALLOWED_PAIRS],
      });
      await enqueueRecentNewSignalAlerts().catch((e) => console.error('signal alert enqueue (new) failed:', e));
      // Lifecycle evaluation is owned solely by the signal_monitor job
      // (30s); running it here too doubled live-quote usage per scan.
      const msg = `Scanned ${res.scannedInstruments} instruments, generated ${res.signalsGenerated}, updated ${res.signalsUpdated}, filtered ${res.rejectedReasons.length}.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.signalsGenerated + res.signalsUpdated,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'signal_monitor') {
      const res = await evaluateSignalLifecycleTick();
      await enqueueRecentMilestoneAlerts().catch((e) => console.error('signal alert enqueue (milestone) failed:', e));
      const msg = `Monitored ${res.evaluated} active signals, transitioned ${res.updated}.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.updated,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'market_scanner') {
      const res = await runMarketScannerPass(['M5', 'M15', 'M30', 'H1']);
      const msg = `Scanner evaluated ${res.scanned} pairs/TFs, stored ${res.opportunitiesDetected} consolidated snapshots, triggered ${res.alertsTriggered} alerts.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.opportunitiesDetected,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'ai_analysis_daily') {
      const insts = await db.select().from(marketInstruments).where(eq(marketInstruments.isEnabled, true));
      const events = await db
        .select()
        .from(economicEvents)
        .where(gte(economicEvents.eventTime, new Date()))
        .orderBy(economicEvents.eventTime)
        .limit(8);
      const res = await generateMarketOutlook({
        userId: null,
        language: 'id',
        instrumentsSummary: insts.map((i) => ({ symbol: i.symbol, price: i.lastPrice })),
        upcomingEvents: events.map((e) => ({
          title: e.title,
          currency: e.currency,
          impact: e.impact,
          eventTime: e.eventTime.toISOString(),
        })),
      });
      const msg = `Daily market outlook generated (${res.provider}/${res.model}).`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: 1,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'ai_signal_learning_daily') {
      const res = await runDailySignalLearning();
      const msg = `AI belajar dari signal ${res.lessonDate}: selesai ${res.stats.settled}, total ${res.stats.totalPips} pips.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.stats.settled,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'economic_news_sync') {
      const res = await syncAuthorizedEconomicCalendar();
      const msg = res.message;
      await recordJobRun({
        jobKey,
        status: res.synced > 0 ? 'success' : 'skipped',
        recordsProcessed: res.synced,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'membership_lifecycle' || jobKey === 'reward_expiration') {
      const res = await runMembershipAndRewardLifecycle();
      const msg = `Downgraded ${res.expiredOverrides} expired VIP overrides, expired ${res.expiredRedemptions} redemptions, awarded ${res.anniversariesAwarded} anniversary bonuses.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.expiredOverrides + res.expiredRedemptions + res.anniversariesAwarded,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'community_access_sync') {
      const res = await syncAllCommunityAccess();
      const msg = `Verified ${res.checkedUsers} community members, revoked ${res.revokedRecords} ineligible records.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.revokedRecords,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'ib_affiliation_audit') {
      const res = await runPeriodicIbAffiliationAudit();
      const msg = `Checked ${res.checkedAccounts} verified accounts, revoked ${res.revokedAccounts} detached accounts (${res.affectedUsers} users).`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.checkedAccounts,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'ib_change_auto_recheck') {
      const res = await runIbChangeAutoRecheck();
      const msg = `Ganti IB auto-recheck: dicek ${res.checked}, terverifikasi otomatis ${res.verified}.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.checked,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    if (jobKey === 'notification_dispatcher') {
      const res = await processNotificationQueue(25);
      const msg = `Queue processed ${res.processed}: sent ${res.sent}, deferred ${res.deferred}, failed ${res.failed}.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.sent,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }


    if (jobKey === 'xau_price_alerts') {
      const res = await checkXauPriceAlerts();
      const msg = `XAU alerts checked ${res.checked}, triggered ${res.triggered}, price ${res.price ?? 'n/a'}.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.triggered,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }


    if (jobKey === 'robot_trading_engine') {
      const res = await runRobotTradingTick();
      const msg = `Robot paper dievaluasi ${res.evaluated}, dibuka ${res.opened}, ditutup ${res.closed}, harga ${res.price ?? 'n/a'}.`;
      await recordJobRun({
        jobKey,
        status: 'success',
        recordsProcessed: res.opened + res.closed,
        message: msg,
        startedAt,
        intervalSeconds: job.intervalSeconds,
      });
      return res;
    }

    await releaseJobLock(jobKey, 'skipped', 'No handler', job.intervalSeconds);
    return { skipped: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Job failed';
    await db.insert(synchronizationLogs).values({
      jobKey,
      brokerCode: job.brokerCode,
      status: 'error',
      recordsProcessed: 0,
      errorMessage: msg,
      startedAt,
      finishedAt: new Date(),
    });
    await releaseJobLock(jobKey, 'error', msg, job.intervalSeconds);
    return { error: msg };
  }
}

const JOB_EXECUTION_PRIORITY: Record<string, number> = {
  market_data_sync: 1,
  signal_monitor: 2,
  signal_engine_scan: 3,
  market_scanner: 4,
  notification_dispatcher: 5,
  robot_trading_engine: 6,
};

export async function runDueBackgroundJobs() {
  const now = new Date();
  const jobs = await db.select().from(synchronizationJobs);
  const due = jobs.filter((j) => j.isEnabled && (!j.nextRunAt || j.nextRunAt <= now));
  console.log(`[jobs] tick: ${jobs.length} jobs, ${due.length} due (${due.map((j) => j.jobKey).join(', ') || 'none'})`);
  const sortedJobs = [...jobs].sort(
    (a, b) => (JOB_EXECUTION_PRIORITY[a.jobKey] ?? 50) - (JOB_EXECUTION_PRIORITY[b.jobKey] ?? 50)
  );
  for (const job of sortedJobs) {
    if (!job.isEnabled) continue;
    if (!job.nextRunAt || job.nextRunAt <= now) {
      const started = Date.now();
      const outcome = await runJobByKey(job.jobKey, false).catch((err) => {
        console.error(`Background job ${job.jobKey} isolated error:`, err);
        return { skipped: true, reason: 'isolated_error' };
      });
      console.log(`[jobs] ${job.jobKey}: done in ${Date.now() - started}ms`, JSON.stringify(outcome).slice(0, 200));
    }
  }
}

let warmupDone = false;

export async function warmMarketIntelligenceOnStartup() {
  if (warmupDone) return;
  warmupDone = true;
  if (process.env.NODE_ENV === 'test' || process.env.TEST_USE_MEMORY_DB === 'true') return;
  console.log('[jobs] warmup started');
  try {
    await syncSupportedInstrumentsCandles();
    await runMarketScannerPass(['M5', 'M15', 'M30', 'H1']);
    await replayRecentHistoricalSignalsIfEmpty();
    await runAutomatedSignalScan({
      timeframes: ['M5', 'M15'],
      symbols: [...SIGNAL_ALLOWED_PAIRS],
    });
    await evaluateSignalLifecycleTick();
    const cfg = await getAiRuntimeConfig();
    if (cfg.enabled && cfg.keyPresentForProvider) {
      for (const sym of ['XAU/USD']) {
        const cached = await getOrRefreshPairAiMarketSummary({ userId: null, instrument: sym, language: 'id', forceRefresh: false });
        if (!cached.cached || !cached.isAiGenerated) {
          await getOrRefreshPairAiMarketSummary({ userId: null, instrument: sym, language: 'id', forceRefresh: true }).catch(() => null);
        }
      }
    }
  } catch (err) {
    console.error('Startup market intelligence warmup error:', err);
  }
  console.log('[jobs] warmup finished');
}

export function startBackgroundJobScheduler() {
  if (jobTimer) return;
  console.log('[jobs] background scheduler started (60s tick, warmup in 1.5s)');
  // Warm market data, scanner matrix, and signal engine cleanly right after boot
  setTimeout(() => {
    warmMarketIntelligenceOnStartup().catch((err) =>
      console.error('Background job tick error:', err)
    );
  }, 1500);
  jobTimer = setInterval(() => {
    runDueBackgroundJobs().catch((err) => console.error('Background job tick error:', err));
  }, 60_000);
}

export function stopBackgroundJobScheduler() {
  if (jobTimer) {
    clearInterval(jobTimer);
    jobTimer = null;
  }
}
