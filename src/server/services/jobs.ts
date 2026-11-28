import crypto from 'node:crypto';
import { and, eq, lt, lte, or, isNull } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { promotions, synchronizationJobs, synchronizationLogs } from '../../db/schema.ts';
import { ExnessPartnerAdapter } from './brokers/exnessAdapter.ts';
import { HfmPartnerAdapter } from './brokers/hfmAdapter.ts';
import { refreshUsdToIdrRate } from './marketData.ts';

const WORKER_ID = `worker-${crypto.randomBytes(4).toString('hex')}`;
let jobTimer: NodeJS.Timeout | null = null;

async function acquireJobLock(jobKey: string, leaseSeconds = 120): Promise<boolean> {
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

export async function runJobByKey(jobKey: string, force = false) {
  const [job] = await db
    .select()
    .from(synchronizationJobs)
    .where(eq(synchronizationJobs.jobKey, jobKey));

  if (!job) throw new Error(`Unknown job: ${jobKey}`);
  if (!force && !job.isEnabled) return { skipped: true, reason: 'disabled' };

  const locked = await acquireJobLock(jobKey);
  if (!locked && !force) return { skipped: true, reason: 'locked_by_another_instance' };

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
      await db.insert(synchronizationLogs).values({
        jobKey,
        status: res.available ? 'success' : 'error',
        recordsProcessed: res.available ? 1 : 0,
        errorMessage: res.available ? null : msg,
        startedAt,
        finishedAt: new Date(),
      });
      await releaseJobLock(jobKey, res.available ? 'success' : 'error', msg, job.intervalSeconds);
      return res;
    }

    if (jobKey === 'expired_promo_cleanup') {
      const expired = await db
        .update(promotions)
        .set({ isActive: false })
        .where(and(eq(promotions.isActive, true), lte(promotions.expiresAt, new Date())))
        .returning();
      const msg = `Deactivated ${expired.length} expired promotions.`;
      await db.insert(synchronizationLogs).values({
        jobKey,
        status: 'success',
        recordsProcessed: expired.length,
        startedAt,
        finishedAt: new Date(),
      });
      await releaseJobLock(jobKey, 'success', msg, job.intervalSeconds);
      return { deactivated: expired.length };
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

export async function runDueBackgroundJobs() {
  const now = new Date();
  const jobs = await db.select().from(synchronizationJobs);
  for (const job of jobs) {
    if (!job.isEnabled) continue;
    if (!job.nextRunAt || job.nextRunAt <= now) {
      await runJobByKey(job.jobKey, false);
    }
  }
}

export function startBackgroundJobScheduler() {
  if (jobTimer) return;
  // Run initial check after short delay, then every 60 seconds
  setTimeout(() => {
    runDueBackgroundJobs().catch((err) => console.error('Background job tick error:', err));
  }, 3000);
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
