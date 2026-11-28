import { eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import { brokerIntegrations, synchronizationLogs } from '../../../db/schema.ts';
import { BrokerIntegrationStatus, BrokerSyncResult, IBrokerAdapter } from './types.ts';

export class HfmPartnerAdapter implements IBrokerAdapter {
  readonly brokerCode = 'hfm';

  private getConfig() {
    return {
      apiKey: process.env.HFM_API_KEY?.trim() || '',
      apiSecret: process.env.HFM_API_SECRET?.trim() || '',
      baseUrl: process.env.HFM_API_BASE_URL?.trim() || '',
      transfersEnabled: process.env.ENABLE_HFM_TRANSFERS === 'true',
    };
  }

  async getStatus() {
    const cfg = this.getConfig();
    const missing: string[] = [];
    if (!cfg.apiKey) missing.push('HFM_API_KEY');
    if (!cfg.apiSecret) missing.push('HFM_API_SECRET');
    if (!cfg.baseUrl) missing.push('HFM_API_BASE_URL');

    const [row] = await db
      .select()
      .from(brokerIntegrations)
      .where(eq(brokerIntegrations.brokerCode, 'hfm'));

    if (missing.length > 0) {
      return {
        status: 'not_configured' as BrokerIntegrationStatus,
        authMode: 'csv_xlsx_import',
        apiBaseUrl: cfg.baseUrl,
        transfersEnabled: cfg.transfersEnabled,
        missingRequirements: [
          ...missing,
          'HFM Partner API requires institutional approval via HFM Affiliate Manager; CSV/XLSX report import is active.',
        ],
      };
    }

    return {
      status: (row?.status as BrokerIntegrationStatus) || 'api_unavailable',
      authMode: 'partner_api',
      apiBaseUrl: cfg.baseUrl,
      transfersEnabled: cfg.transfersEnabled,
      missingRequirements: [],
    };
  }

  async syncAll(): Promise<BrokerSyncResult> {
    const startedAt = new Date();
    const statusInfo = await this.getStatus();

    const msg =
      statusInfo.missingRequirements.length > 0
        ? 'HFM Partner API is not configured. Use the HFM CSV/XLSX Partner Report Import tool in Admin Dashboard.'
        : 'HFM Partner API endpoint schema requires private institutional documentation verification.';

    await db
      .update(brokerIntegrations)
      .set({
        status: statusInfo.missingRequirements.length > 0 ? 'not_configured' : 'api_unavailable',
        lastError: msg,
        updatedAt: new Date(),
      })
      .where(eq(brokerIntegrations.brokerCode, 'hfm'));

    await db.insert(synchronizationLogs).values({
      jobKey: 'hfm_sync',
      brokerCode: 'hfm',
      status: 'skipped',
      recordsProcessed: 0,
      errorMessage: msg,
      startedAt,
      finishedAt: new Date(),
    });

    return {
      brokerCode: 'hfm',
      status: statusInfo.missingRequirements.length > 0 ? 'not_configured' : 'api_unavailable',
      clientsSynced: 0,
      commissionsSynced: 0,
      cashbackProcessed: 0,
      message: msg,
      missingRequirements: statusInfo.missingRequirements,
    };
  }
}
