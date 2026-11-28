export type BrokerIntegrationStatus =
  | 'connected'
  | 'not_configured'
  | 'authentication_failed'
  | 'api_unavailable'
  | 'credential_expired';

export interface BrokerSyncResult {
  brokerCode: string;
  status: BrokerIntegrationStatus;
  clientsSynced: number;
  commissionsSynced: number;
  cashbackProcessed: number;
  message: string;
  missingRequirements?: string[];
}

export interface IBrokerAdapter {
  readonly brokerCode: string;
  getStatus(): Promise<{
    status: BrokerIntegrationStatus;
    authMode: string;
    apiBaseUrl: string;
    transfersEnabled: boolean;
    missingRequirements: string[];
  }>;
  syncAll(): Promise<BrokerSyncResult>;
}
