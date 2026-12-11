import crypto from 'node:crypto';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import {
  brokerClients,
  brokerCommissions,
  brokerIntegrations,
  brokers,
  synchronizationLogs,
  tradingAccounts,
} from '../../../db/schema.ts';
import { processVerifiedBrokerCommission } from '../cashbackEngine.ts';
import { runPeriodicIbAffiliationAudit } from '../ibVerification.ts';
import { BrokerIntegrationStatus, BrokerSyncResult, IBrokerAdapter } from './types.ts';
import { buildExnessSignedHeaders } from './exnessSigning.ts';

const ALLOWED_EXNESS_HOSTS = new Set([
  'my.exnessaffiliates.com',
  'api.exness-api.com',
  'exness-api.com',
  'my.exness.com',
]);

function validateExnessUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    if (!ALLOWED_EXNESS_HOSTS.has(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function fetchWithRetry(url: string, init: RequestInit, maxRetries = 2): Promise<Response> {
  let attempt = 0;
  let lastErr: unknown;
  while (attempt <= maxRetries) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 429 && attempt < maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after') || '2');
        await new Promise((r) => setTimeout(r, Math.min(retryAfter, 10) * 1000));
        attempt++;
        continue;
      }
      if (res.status >= 500 && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
        attempt++;
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
      }
      attempt++;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Exness API request failed');
}

export class ExnessPartnerAdapter implements IBrokerAdapter {
  readonly brokerCode = 'exness';

  private getConfig() {
    return {
      apiKey: process.env.EXNESS_API_KEY?.trim() || '',
      secretKey: process.env.EXNESS_SECRET_KEY?.trim() || '',
      baseUrl: process.env.EXNESS_API_BASE_URL?.trim() || '',
      transfersEnabled: process.env.ENABLE_EXNESS_TRANSFERS === 'true',
    };
  }

  async getStatus() {
    const cfg = this.getConfig();
    const missing: string[] = [];
    if (!cfg.apiKey) missing.push('EXNESS_API_KEY');
    if (!cfg.secretKey) missing.push('EXNESS_SECRET_KEY');
    if (!cfg.baseUrl) missing.push('EXNESS_API_BASE_URL');

    const [row] = await db
      .select()
      .from(brokerIntegrations)
      .where(eq(brokerIntegrations.brokerCode, 'exness'));

    if (missing.length > 0) {
      return {
        status: 'not_configured' as BrokerIntegrationStatus,
        authMode: 'unconfigured',
        apiBaseUrl: cfg.baseUrl,
        transfersEnabled: cfg.transfersEnabled,
        missingRequirements: missing,
      };
    }

    const validUrl = validateExnessUrl(cfg.baseUrl);
    if (!validUrl) {
      return {
        status: 'api_unavailable' as BrokerIntegrationStatus,
        authMode: 'invalid_base_url',
        apiBaseUrl: cfg.baseUrl,
        transfersEnabled: cfg.transfersEnabled,
        missingRequirements: ['EXNESS_API_BASE_URL must be a verified HTTPS Exness domain'],
      };
    }

    return {
      status: (row?.status as BrokerIntegrationStatus) || 'api_unavailable',
      authMode: row?.authMode || 'api_key_signature',
      apiBaseUrl: cfg.baseUrl,
      transfersEnabled: cfg.transfersEnabled,
      missingRequirements: [],
    };
  }

  private buildSignedHeaders(method: string, pathWithQuery: string, bodyObj: Record<string, unknown> = {}) {
    const cfg = this.getConfig();
    const bodyText = method.toUpperCase() === 'GET' ? '' : JSON.stringify(bodyObj);
    return buildExnessSignedHeaders(cfg.apiKey, cfg.secretKey, method, pathWithQuery, bodyText);
  }

  async syncAll(): Promise<BrokerSyncResult> {
    const startedAt = new Date();
    const cfg = this.getConfig();
    const statusInfo = await this.getStatus();

    if (statusInfo.missingRequirements.length > 0) {
      const msg = `Exness integration not configured. Missing: ${statusInfo.missingRequirements.join(', ')}`;
      await db
        .update(brokerIntegrations)
        .set({ status: 'not_configured', lastError: msg, updatedAt: new Date() })
        .where(eq(brokerIntegrations.brokerCode, 'exness'));
      await db.insert(synchronizationLogs).values({
        jobKey: 'exness_sync',
        brokerCode: 'exness',
        status: 'skipped',
        recordsProcessed: 0,
        errorMessage: msg,
        startedAt,
        finishedAt: new Date(),
      });
      return {
        brokerCode: 'exness',
        status: 'not_configured',
        clientsSynced: 0,
        commissionsSynced: 0,
        cashbackProcessed: 0,
        message: msg,
        missingRequirements: statusInfo.missingRequirements,
      };
    }

    const baseUrl = validateExnessUrl(cfg.baseUrl)!;

    try {
      // The clients report has NO trading-account numbers: its rows are
      // per client_uid and partner_account is the partner's OWN account,
      // so reading account_id/trading_account from it synced zero rows
      // forever (masked as "success"). The client ACCOUNTS report
      // carries client_account + client_uid + volume + reward. Sync
      // both, paginated, and join on client_uid: an account counts as
      // affiliated unless its client has LEFT the partner network.
      const fetchReport = async (reportPath: string) => {
        const rows: Array<Record<string, unknown>> = [];
        let lastStatus = 0;
        for (let page = 0; page < 50; page++) {
          const offset = page * 100;
          const path = `${reportPath}?limit=100&offset=${offset}`;
          const url = new URL(path, baseUrl.origin).toString();
          const headers = this.buildSignedHeaders('GET', path);
          const resp = await fetchWithRetry(url, { method: 'GET', headers });
          lastStatus = resp.status;
          if (!resp.ok) break;
          const pagePayload = (await resp.json()) as {
            data?: Array<Record<string, unknown>>;
            clients?: Array<Record<string, unknown>>;
          };
          const pageRows = Array.isArray(pagePayload.data)
            ? pagePayload.data
            : Array.isArray(pagePayload.clients)
            ? pagePayload.clients
            : [];
          rows.push(...pageRows);
          if (pageRows.length < 100) break;
        }
        return { rows, lastStatus };
      };
      const accountsReport = await fetchReport('/v1/partnership/reports/clients/accounts');
      const clientsReport = await fetchReport('/v1/partnership/reports/clients');
      const failedStatus = accountsReport.lastStatus >= 400 ? accountsReport.lastStatus : 0;

      if (failedStatus === 401 || failedStatus === 403) {
        const msg = `Exness authentication failed (HTTP ${failedStatus}). Verify EXNESS_API_KEY, EXNESS_SECRET_KEY, and official partner endpoint schema.`;
        await db
          .update(brokerIntegrations)
          .set({ status: 'authentication_failed', lastError: msg, updatedAt: new Date() })
          .where(eq(brokerIntegrations.brokerCode, 'exness'));
        await db.insert(synchronizationLogs).values({
          jobKey: 'exness_sync',
          brokerCode: 'exness',
          status: 'error',
          recordsProcessed: 0,
          errorMessage: msg,
          startedAt,
          finishedAt: new Date(),
        });
        return {
          brokerCode: 'exness',
          status: 'authentication_failed',
          clientsSynced: 0,
          commissionsSynced: 0,
          cashbackProcessed: 0,
          message: msg,
        };
      }

      if (failedStatus !== 0) {
        const msg = `Exness API returned HTTP ${failedStatus}. Check endpoint path and partner permissions.`;
        await db
          .update(brokerIntegrations)
          .set({ status: 'api_unavailable', lastError: msg, updatedAt: new Date() })
          .where(eq(brokerIntegrations.brokerCode, 'exness'));
        await db.insert(synchronizationLogs).values({
          jobKey: 'exness_sync',
          brokerCode: 'exness',
          status: 'error',
          recordsProcessed: 0,
          errorMessage: msg,
          startedAt,
          finishedAt: new Date(),
        });
        return {
          brokerCode: 'exness',
          status: 'api_unavailable',
          clientsSynced: 0,
          commissionsSynced: 0,
          cashbackProcessed: 0,
          message: msg,
        };
      }

      const accountRows = accountsReport.rows;
      const clientStatusByUid = new Map<string, string>();
      for (const item of clientsReport.rows) {
        const uid = String(item.client_uid || item.id || '');
        if (uid) clientStatusByUid.set(uid, String(item.client_status || item.status || item.ib_status || '').toLowerCase());
      }

      const [exnessBroker] = await db.select().from(brokers).where(eq(brokers.code, 'exness'));
      let clientsSynced = 0;
      const commissionsSynced = 0;
      const cashbackProcessed = 0;

      if (exnessBroker) {
        const syncedAtNow = new Date();
        const leftAccountNumbers: string[] = [];
        for (const item of accountRows) {
          const extId = String(item.client_uid || item.id || '');
          const acctNum = String(item.client_account || item.account_id || item.trading_account || '').trim();
          if (!extId || !acctNum) continue;
          const clientStatus = clientStatusByUid.get(extId) ?? '';
          const isLeft = clientStatus === 'left' || clientStatus === 'detached' || clientStatus === 'revoked';
          if (isLeft) leftAccountNumbers.push(acctNum);
          const payload = { ...item, client_status: clientStatus || null };
          await db
            .insert(brokerClients)
            .values({
              brokerId: exnessBroker.id,
              externalClientId: extId,
              accountNumber: acctNum,
              country: item.client_country ? String(item.client_country) : null,
              rawPayload: payload,
              syncedAt: syncedAtNow,
            })
            .onConflictDoUpdate({
              target: [brokerClients.brokerId, brokerClients.externalClientId, brokerClients.accountNumber],
              set: {
                country: item.client_country ? String(item.client_country) : null,
                rawPayload: payload,
                syncedAt: syncedAtNow,
              },
            });
          // Scoped to this broker and to accounts that are not rejected /
          // revoked: an Exness record must never verify an HFM account
          // with the same number, nor resurrect a rejected account.
          // Accounts whose client LEFT are explicitly unverified, unless
          // an admin recorded a broker-check override for the account:
          // the override is a human decision, not sync data.
          await db
            .update(tradingAccounts)
            .set({ partnerNetworkVerified: !isLeft, lastAffiliateCheckAt: syncedAtNow, updatedAt: syncedAtNow })
            .where(
              and(
                eq(tradingAccounts.accountNumber, acctNum),
                eq(tradingAccounts.brokerId, exnessBroker.id),
                eq(tradingAccounts.brokerCheckOverridden, false),
                inArray(tradingAccounts.status, ['verified', 'pending'])
              )
            );
          clientsSynced++;
        }

        if (accountRows.length > 0) {
          // Prune stale partner-client rows: any Exness account not seen
          // in this sync no longer represents the partner network, so it
          // must not keep an account verified after detachment.
          await db
            .delete(brokerClients)
            .where(
              and(
                eq(brokerClients.brokerId, exnessBroker.id),
                lt(brokerClients.syncedAt, syncedAtNow)
              )
            );
          await runPeriodicIbAffiliationAudit();
        }
      }

      await db
        .update(brokerIntegrations)
        .set({
          status: 'connected',
          lastSyncAt: new Date(),
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(brokerIntegrations.brokerCode, 'exness'));

      await db.insert(synchronizationLogs).values({
        jobKey: 'exness_sync',
        brokerCode: 'exness',
        status: 'success',
        recordsProcessed: clientsSynced + commissionsSynced,
        startedAt,
        finishedAt: new Date(),
      });

      return {
        brokerCode: 'exness',
        status: 'connected',
        clientsSynced,
        commissionsSynced,
        cashbackProcessed,
        message: `Synchronized ${clientsSynced} Exness client accounts (${clientStatusByUid.size} clients). Reward/volume figures in the report are aggregates; commissions still flow via CSV import.`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Exness API unreachable';
      await db
        .update(brokerIntegrations)
        .set({ status: 'api_unavailable', lastError: msg, updatedAt: new Date() })
        .where(eq(brokerIntegrations.brokerCode, 'exness'));
      await db.insert(synchronizationLogs).values({
        jobKey: 'exness_sync',
        brokerCode: 'exness',
        status: 'error',
        recordsProcessed: 0,
        errorMessage: msg,
        startedAt,
        finishedAt: new Date(),
      });
      return {
        brokerCode: 'exness',
        status: 'api_unavailable',
        clientsSynced: 0,
        commissionsSynced: 0,
        cashbackProcessed: 0,
        message: msg,
      };
    }
  }
}

export async function reconcileCommissionRow(params: {
  brokerId: number;
  accountNumber: string;
  externalTxId: string;
  symbol: string;
  volumeLots: string;
  commissionUsd: string;
  periodDate: string;
  status: 'pending' | 'confirmed' | 'reversed';
  sourceType: 'api' | 'csv_import';
  importJobId?: number;
}) {
  const existing = await db
    .select()
    .from(brokerCommissions)
    .where(eq(brokerCommissions.externalTxId, params.externalTxId));
  if (existing.length > 0 && existing[0].brokerId === params.brokerId) {
    return { inserted: false, duplicate: true, commission: existing[0] };
  }

  const [acct] = await db
    .select()
    .from(tradingAccounts)
    .where(eq(tradingAccounts.accountNumber, params.accountNumber));

  const [inserted] = await db
    .insert(brokerCommissions)
    .values({
      brokerId: params.brokerId,
      tradingAccountId: acct?.id ?? null,
      accountNumber: params.accountNumber,
      externalTxId: params.externalTxId,
      symbol: params.symbol,
      volumeLots: params.volumeLots,
      commissionUsd: params.commissionUsd,
      status: params.status,
      periodDate: params.periodDate,
      sourceType: params.sourceType,
      importJobId: params.importJobId ?? null,
    })
    .returning();

  const cbRes = await processVerifiedBrokerCommission(inserted.id);
  return { inserted: true, duplicate: false, commission: inserted, cashback: cbRes };
}
