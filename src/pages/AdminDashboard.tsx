import React, { useEffect, useState } from 'react';
import {
  Activity,
  Award,
  BookOpen,
  Bot,
  Briefcase,
  CheckCircle2,
  Cpu,
  Crown,
  Download,
  FileSpreadsheet,
  Gift,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LogOut,
  Menu,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { JfxLogo } from '../components/BrandAssets.tsx';
import { AiCommunityMonitorAdmin } from '../components/admin/AiCommunityMonitorAdmin.tsx';
import { SignalBacktestAdmin } from '../components/admin/SignalBacktestAdmin.tsx';
import { apiRequest, getAdminSessionToken, setAdminSessionToken } from '../lib/api.ts';
import {
  DEFAULT_FEATURE_GATE_RULES,
  MEMBERSHIP_TIER_ORDER,
  type FeatureGateKey,
  type FeatureGatesConfig,
  type MembershipTierSlug,
} from '../lib/featureGates.ts';
import {
  DEFAULT_VIP_TIER_REBATE_RULES,
  type CommissionScheme,
  type RebateSystemConfig,
} from '../lib/rebateCatalog.ts';
import { computeAnnualSavings, sanitizeBillingPeriods, type BillingPeriod } from '../lib/vipPricing.ts';

type AdminSection =
  | 'overview'
  | 'ib_verification'
  | 'users'
  | 'gamification'
  | 'signals_engine'
  | 'ai_monitoring'
  | 'brokers'
  | 'accounts'
  | 'integrations'
  | 'withdrawals'
  | 'ledger'
  | 'content'
  | 'support'
  | 'audit';

interface AdminInfo {
  id: number;
  email: string;
  name: string;
  roleSlug: string;
  mfaEnabled: boolean;
  mfaSecret?: string;
}

export function AdminDashboard({ onExitToLanding }: { onExitToLanding: () => void }) {
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [requiresPasscode, setRequiresPasscode] = useState(false);
  const [admin, setAdmin] = useState<AdminInfo | null>(null);
  const [mfaProvisioningSecret, setMfaProvisioningSecret] = useState<string | null>(null);

  // Auth form state
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [bootstrapPasscode, setBootstrapPasscode] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [authError, setAuthError] = useState('');

  const [section, setSection] = useState<AdminSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Section data states
  const [overview, setOverview] = useState<{
    kpis: Record<string, string | number>;
    integrations: Array<{ brokerCode: string; status: string; authMode: string; lastSyncAt: string | null; lastError: string | null }>;
    jobs: Array<{ jobKey: string; lastStatus: string; lastRunAt: string | null; lastMessage: string | null }>;
  } | null>(null);
  const [usersList, setUsersList] = useState<
    Array<{
      id: number;
      firstName: string;
      email: string | null;
      telegramId: string | null;
      kycStatus: string;
      ibStatus: string;
      ibStatusReason?: string | null;
      verifiedAccountsCount?: number;
      walletAvailableBalance?: string;
      walletReservedBalance?: string;
      isBanned: boolean;
      membershipId: number | null;
      vipOverrideManual: boolean;
      rewardPointsBalance: number;
    }>
  >([]);
  const [adminMemberships, setAdminMemberships] = useState<
    Array<{
      id: number;
      tier: string;
      name: string;
      rank: number;
      cashbackBonusPct: string;
      minVolumeLots: string;
      minLifetimeCashbackUsd: string;
      vipSignalsAccess: boolean;
      withdrawalPriority: 'standard' | 'fast' | 'priority' | 'priority_diamond' | 'instant_vip';
      aiDailyQuota?: number;
      birthdayBonusPoints: number;
      monthlyBonusPoints: number;
    }>
  >([]);
  const [gamificationData, setGamificationData] = useState<{
    memberships: Array<{
      id: number;
      tier: string;
      name: string;
      rank: number;
      durationDays: number | null;
      monthlyDurationDays?: number;
      yearlyDurationDays?: number;
      availableBillingPeriodsJson?: BillingPeriod[];
      isActive?: boolean;
      cashbackBonusPct: string;
      minVolumeLots: string;
      minLifetimeCashbackUsd: string;
      vipSignalsAccess: boolean;
      withdrawalPriority: 'standard' | 'fast' | 'priority' | 'priority_diamond' | 'instant_vip';
      aiDailyQuota?: number;
      birthdayBonusPoints: number;
      monthlyBonusPoints: number;
      qrisPriceIdr?: number | null;
      monthlyPriceIdr?: number | null;
      yearlyPriceIdr?: number | null;
      qrisEnabled?: boolean;
      benefitsJson?: string[];
      featuresJson?: Record<string, unknown>;
    }>;
    missions: Array<{
      id: number;
      code: string;
      titleId: string;
      titleEn: string;
      missionType: string;
      targetValue: string;
      rewardPoints: number;
      periodType: string;
      isActive: boolean;
    }>;
    storeItems: Array<{
      id: number;
      code: string;
      category: string;
      titleId: string;
      titleEn: string;
      rewardType: string;
      pointsCost: number;
      valueNumeric: string;
      durationDays: number;
      stockRemaining: number | null;
      minMembershipTier: string;
      isActive: boolean;
    }>;
    redemptions: Array<{
      id: number;
      userId: number;
      pointsSpent: number;
      rewardType: string;
      valueNumeric: string;
      status: string;
      createdAt: string;
    }>;
    pointTransactions: Array<{
      id: number;
      userId: number;
      direction: string;
      points: number;
      category: string;
      description: string;
      createdAt: string;
    }>;
  } | null>(null);
  const [featureGatesDraft, setFeatureGatesDraft] = useState<FeatureGatesConfig | null>(null);
  const [savingFeatureGates, setSavingFeatureGates] = useState(false);
  const [cashConversionEnabled, setCashConversionEnabled] = useState(false);
  const [qrisConfigDraft, setQrisConfigDraft] = useState<{
    merchantName: string;
    qrisStaticString: string;
    qrisImageUrl: string;
    durationDays: number;
    instructionsId: string;
    instructionsEn: string;
  } | null>(null);
  const [savingQrisConfig, setSavingQrisConfig] = useState(false);
  const [qrisOrders, setQrisOrders] = useState<
    Array<{
      id: number;
      orderCode: string;
      userId: number;
      userFirstName?: string;
      userUsername?: string | null;
      targetTier: string;
      targetTierName: string;
      billingPeriod?: BillingPeriod;
      basePriceIdr?: number;
      proratedCreditIdr?: number;
      finalAmountIdr?: number;
      annualSavingsIdr?: number;
      upgradeType?: string;
      durationDays?: number;
      amountIdr: number;
      status: string;
      payerName: string | null;
      paymentReference: string | null;
      proofNote: string | null;
      verificationNote: string | null;
      createdAt: string;
      submittedAt: string | null;
    }>
  >([]);
  const [qrisOrderFilter, setQrisOrderFilter] = useState<
    'all' | 'awaiting_verification' | 'pending_payment' | 'paid_verified' | 'rejected'
  >('all');
  const [qrisReviewNoteMap, setQrisReviewNoteMap] = useState<Record<number, string>>({});
  const [qrisVerifiedAmtMap, setQrisVerifiedAmtMap] = useState<Record<number, string>>({});
  const [brokersData, setBrokersData] = useState<{
    brokers: Array<{ id: number; code: string; name: string; ibLink: string; officialUrl: string; isActive: boolean }>;
    cashbackRules: Array<{ id: number; brokerId: number; model: string; rateValue: string; version: number; isActive: boolean }>;
    rebateConfig?: RebateSystemConfig;
  } | null>(null);
  const [rebateDraft, setRebateDraft] = useState<RebateSystemConfig | null>(null);
  const [savingRebateConfig, setSavingRebateConfig] = useState(false);
  const [accountsList, setAccountsList] = useState<
    Array<{
      id: number;
      userId: number;
      brokerName: string;
      accountNumber: string;
      platform: string;
      accountTypeName: string;
      status: string;
      partnerNetworkVerified: boolean;
      verificationSource?: string | null;
      verificationProof?: string | null;
      rejectedReason?: string | null;
      revokedReason?: string | null;
    }>
  >([]);
  const [ibQueue, setIbQueue] = useState<{
    accounts: Array<{
      id: number;
      userId: number;
      userFirstName: string;
      userUsername: string | null;
      userTelegramId: string | null;
      userIbStatus: string;
      brokerId: number;
      brokerCode: string;
      brokerName: string;
      accountNumber: string;
      platform: string;
      accountTypeName: string;
      status: string;
      partnerNetworkVerified: boolean;
      verificationSource: string | null;
      verificationProof: string | null;
      verificationNote: string | null;
      rejectedReason: string | null;
      revokedAt: string | null;
      revokedReason: string | null;
      verifiedAt: string | null;
      lastAffiliateCheckAt: string | null;
      walletAvailableBalance: string;
      createdAt: string;
      updatedAt: string;
    }>;
    balanceHoldersNeedingSettlement: Array<{
      userId: number;
      firstName: string;
      username: string | null;
      telegramId: string | null;
      ibStatus: string;
      ibStatusReason: string | null;
      availableBalanceUsd: string;
      reservedBalanceUsd: string;
    }>;
  } | null>(null);
  const [ibStatusFilter, setIbStatusFilter] = useState<'all' | 'pending' | 'verified' | 'rejected' | 'revoked'>('all');
  const [ibSearch, setIbSearch] = useState('');
  const [ibProofMap, setIbProofMap] = useState<Record<number, string>>({});
  const [ibNoteMap, setIbNoteMap] = useState<Record<number, string>>({});
  const [settleFormMap, setSettleFormMap] = useState<Record<number, { method: string; txRef: string; note: string; amount: string }>>({});
  const [runningIbAudit, setRunningIbAudit] = useState(false);
  const [integrationsData, setIntegrationsData] = useState<{
    integrations: Array<{ brokerCode: string; status: string; authMode: string; lastSyncAt: string | null; lastError: string | null }>;
    logs: Array<{ id: number; jobKey: string; brokerCode: string | null; status: string; recordsProcessed: number; errorMessage: string | null; startedAt: string }>;
  } | null>(null);
  const [withdrawalsList, setWithdrawalsList] = useState<Array<{ id: number; userId: number; amountUsd: string; netTargetAmount: string; targetCurrency: string; status: string; txReference: string | null; riskFlag: boolean; payoutAccountSnapshot: Record<string, string> }>>([]);
  const [ledgerList, setLedgerList] = useState<Array<{ id: number; userId: number; category: string; direction: string; amountUsd: string; balanceAfter: string; description: string; createdAt: string }>>([]);
  const [auditList, setAuditList] = useState<Array<{ id: number; actorType: string; actorId: string; action: string; resourceType: string; resourceId: string; createdAt: string }>>([]);
  const [ticketsData, setTicketsData] = useState<{
    tickets: Array<{ id: number; userId: number; category: string; subject: string; status: string }>;
  } | null>(null);
  const [settingsData, setSettingsData] = useState<{
    settings: Array<{ key: string; value: string }>;
    integrationFlags: Record<string, boolean>;
  } | null>(null);

  // CSV/XLSX Import Wizard State
  const [importBroker, setImportBroker] = useState<'hfm' | 'exness'>('hfm');
  const [importFileName, setImportFileName] = useState('');
  const [importBase64, setImportBase64] = useState('');
  const [importPreview, setImportPreview] = useState<{
    headers: string[];
    totalRows: number;
    previewRows: Record<string, string>[];
  } | null>(null);
  const [mapping, setMapping] = useState({
    accountNumber: '',
    externalTxId: '',
    symbol: '',
    volumeLots: '',
    commissionUsd: '',
    periodDate: '',
  });
  const [importResult, setImportResult] = useState<{
    status: string;
    processedRows: number;
    skippedRows: number;
    failedRows: number;
    errorReportJson: Array<{ row: number; error: string }>;
  } | null>(null);

  // Quick publish forms
  const [sigInstrument, setSigInstrument] = useState('XAU/USD');
  const [sigDir, setSigDir] = useState<'BUY' | 'SELL'>('BUY');
  const [sigTimeframe, setSigTimeframe] = useState<'M5' | 'M15' | 'M30' | 'H1'>('M15');
  const [sigEntry, setSigEntry] = useState('');
  const [sigSl, setSigSl] = useState('');
  const [sigTp1, setSigTp1] = useState('');
  const [sigAnalysis, setSigAnalysis] = useState('');
  const [sigVipOnly, setSigVipOnly] = useState(false);

  const [newMissionCode, setNewMissionCode] = useState('');
  const [newMissionTitleId, setNewMissionTitleId] = useState('');
  const [newMissionTitleEn, setNewMissionTitleEn] = useState('');
  const [newMissionDesc, setNewMissionDesc] = useState('');
  const [newMissionType, setNewMissionType] = useState<'trading_volume' | 'invite_referral' | 'share_app'>('trading_volume');
  const [newMissionTarget, setNewMissionTarget] = useState('10');
  const [newMissionPoints, setNewMissionPoints] = useState('150');
  const [newMissionPeriod, setNewMissionPeriod] = useState<'once' | 'weekly' | 'monthly'>('weekly');

  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');

  const [adjUserId, setAdjUserId] = useState('');
  const [adjDir, setAdjDir] = useState<'credit' | 'debit'>('credit');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjReason, setAdjReason] = useState('');

  const [actionMsg, setActionMsg] = useState('');

  useEffect(() => {
    const token = getAdminSessionToken();
    if (token) {
      apiRequest<{ admin: AdminInfo }>('/api/admin/auth/me', { authMode: 'admin' })
        .then((r) => setAdmin(r.admin))
        .catch(() => setAdminSessionToken(null));
    }
    apiRequest<{ needsSetup: boolean; requiresBootstrapPasscode: boolean }>('/api/admin/auth/status', {
      authMode: 'none',
    }).then((r) => {
      setNeedsSetup(r.needsSetup);
      setRequiresPasscode(r.requiresBootstrapPasscode);
    });
  }, []);

  const loadSectionData = async (sec: AdminSection) => {
    if (!admin) return;
    if (sec === 'overview') {
      setOverview(await apiRequest('/api/admin/overview', { authMode: 'admin' }));
    } else if (sec === 'ib_verification') {
      setIbQueue(await apiRequest('/api/admin/ib-verifications', { authMode: 'admin' }));
    } else if (sec === 'users') {
      const r = await apiRequest<{ users: typeof usersList; memberships: typeof adminMemberships }>('/api/admin/users', { authMode: 'admin' });
      setUsersList(r.users);
      setAdminMemberships(r.memberships || []);
    } else if (sec === 'gamification') {
      const [gData, sData, fgData, qCfg, qOrd] = await Promise.all([
        apiRequest<NonNullable<typeof gamificationData>>('/api/admin/gamification', { authMode: 'admin' }),
        apiRequest<{ settings: Array<{ key: string; value: string }> }>('/api/admin/settings', { authMode: 'admin' }),
        apiRequest<{ config: FeatureGatesConfig }>('/api/admin/feature-gates', { authMode: 'admin' }).catch(() => null),
        apiRequest<{ config: NonNullable<typeof qrisConfigDraft> }>('/api/admin/vip/qris-config', { authMode: 'admin' }).catch(() => null),
        apiRequest<{ orders: typeof qrisOrders }>('/api/admin/vip/qris-orders', { authMode: 'admin' }).catch(() => null),
      ]);
      setGamificationData(gData);
      if (fgData?.config) setFeatureGatesDraft(fgData.config);
      if (qCfg?.config) setQrisConfigDraft(qCfg.config);
      if (qOrd?.orders) setQrisOrders(qOrd.orders);
      const conv = sData.settings.find((s) => s.key === 'enable_points_cash_conversion')?.value === 'true';
      setCashConversionEnabled(conv);
    } else if (sec === 'brokers') {
      const bRes = await apiRequest<NonNullable<typeof brokersData>>('/api/admin/brokers', { authMode: 'admin' });
      setBrokersData(bRes);
      if (bRes.rebateConfig) {
        setRebateDraft(bRes.rebateConfig);
      }
    } else if (sec === 'accounts') {
      const r = await apiRequest<{ accounts: typeof accountsList }>('/api/admin/trading-accounts', { authMode: 'admin' });
      setAccountsList(r.accounts);
    } else if (sec === 'integrations') {
      setIntegrationsData(await apiRequest('/api/admin/integrations', { authMode: 'admin' }));
    } else if (sec === 'withdrawals') {
      const r = await apiRequest<{ withdrawals: typeof withdrawalsList }>('/api/admin/withdrawals', { authMode: 'admin' });
      setWithdrawalsList(r.withdrawals);
    } else if (sec === 'ledger') {
      const r = await apiRequest<{ entries: typeof ledgerList }>('/api/admin/ledger', { authMode: 'admin' });
      setLedgerList(r.entries);
    } else if (sec === 'support') {
      setTicketsData(await apiRequest('/api/admin/support/tickets', { authMode: 'admin' }));
    } else if (sec === 'audit') {
      const [a, s] = await Promise.all([
        apiRequest<{ auditLogs: typeof auditList }>('/api/admin/audit-logs', { authMode: 'admin' }),
        apiRequest<typeof settingsData>('/api/admin/settings', { authMode: 'admin' }),
      ]);
      setAuditList(a.auditLogs);
      setSettingsData(s);
    }
  };

  useEffect(() => {
    if (admin) {
      loadSectionData(section).catch((e) => setActionMsg(e.message));
    }
  }, [admin, section]);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    try {
      const res = await apiRequest<{ token: string; admin: AdminInfo; mfaProvisioningSecret: string }>(
        '/api/admin/auth/setup',
        {
          method: 'POST',
          authMode: 'none',
          body: JSON.stringify({ email, name, password, bootstrapPasscode: bootstrapPasscode || undefined }),
        }
      );
      setAdminSessionToken(res.token);
      setAdmin(res.admin);
      setMfaProvisioningSecret(res.mfaProvisioningSecret);
      setNeedsSetup(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Admin setup failed');
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    try {
      const res = await apiRequest<{ token?: string; admin?: AdminInfo; mfaRequired?: boolean }>(
        '/api/admin/auth/login',
        {
          method: 'POST',
          authMode: 'none',
          body: JSON.stringify({ email, password, mfaCode: mfaRequired ? mfaCode : undefined }),
        }
      );
      if (res.mfaRequired) {
        setMfaRequired(true);
        return;
      }
      if (res.token && res.admin) {
        setAdminSessionToken(res.token);
        setAdmin(res.admin);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login failed');
    }
  };

  const handleImportFile = async (file?: File) => {
    if (!file) return;
    setImportFileName(file.name);
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.split(',')[1] || '';
      setImportBase64(base64);
      const preview = await apiRequest<NonNullable<typeof importPreview>>('/api/admin/imports/preview', {
        method: 'POST',
        authMode: 'admin',
        body: JSON.stringify({ fileName: file.name, fileBase64: base64 }),
      });
      setImportPreview(preview);
      const lower = new Map(preview.headers.map((h) => [h.toLowerCase(), h]));
      setMapping({
        accountNumber: lower.get('account') || lower.get('account_number') || lower.get('login') || preview.headers[0] || '',
        externalTxId: lower.get('tx_id') || lower.get('order') || lower.get('ticket') || preview.headers[1] || '',
        symbol: lower.get('symbol') || lower.get('instrument') || '',
        volumeLots: lower.get('lots') || lower.get('volume') || preview.headers[2] || '',
        commissionUsd: lower.get('commission') || lower.get('rebate') || lower.get('amount') || preview.headers[3] || '',
        periodDate: lower.get('date') || lower.get('period') || '',
      });
    };
    reader.readAsDataURL(file);
  };

  const handleCommitImport = async () => {
    if (!importBase64 || !importFileName) return;
    const res = await apiRequest<{ importJob: NonNullable<typeof importResult> }>('/api/admin/imports/commit', {
      method: 'POST',
      authMode: 'admin',
      body: JSON.stringify({
        brokerCode: importBroker,
        fileName: importFileName,
        fileBase64: importBase64,
        mapping,
      }),
    });
    setImportResult(res.importJob);
  };

  const handleExportReport = async (format: 'csv' | 'xlsx') => {
    const token = getAdminSessionToken();
    const res = await fetch(`/api/admin/reports/export?format=${format}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `juraganfx-ledger.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (needsSetup === null) {
    return (
      <div className="min-h-screen bg-[#080D15] flex items-center justify-center">
        <JfxLogo size={40} />
      </div>
    );
  }

  // First-Run Setup or Admin Login
  if (!admin) {
    return (
      <div className="min-h-screen bg-[#080D15] flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl bg-[#17212F] border border-slate-800 p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <JfxLogo size={36} />
              <div>
                <h1 className="text-base font-bold text-[#F8FAFC]">Juragan FX Admin</h1>
                <p className="text-xs text-[#94A3B8]">
                  {needsSetup ? 'Initial Super Admin Claim' : 'Operations & Finance Console'}
                </p>
              </div>
            </div>
            <button onClick={onExitToLanding} className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]">
              Public Site
            </button>
          </div>

          {needsSetup ? (
            <form onSubmit={handleSetup} className="space-y-3">
              <div className="rounded-xl bg-[#080D15] border border-[#D4AF37]/40 p-3 text-xs text-[#94A3B8]">
                No administrator exists yet. Claim the initial Super Admin credential stored via scrypt hashing in PostgreSQL.
              </div>
              <input
                type="text"
                required
                placeholder="Full Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              />
              <input
                type="email"
                required
                placeholder="Admin Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              />
              <input
                type="password"
                required
                minLength={10}
                placeholder="Strong Password (min. 10 chars)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              />
              {requiresPasscode && (
                <input
                  type="password"
                  required
                  placeholder="ADMIN_BOOTSTRAP_PASSCODE"
                  value={bootstrapPasscode}
                  onChange={(e) => setBootstrapPasscode(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
                />
              )}
              {authError && <p className="text-xs text-[#EF4444]">{authError}</p>}
              <button type="submit" className="w-full h-11 rounded-xl bg-[#D4AF37] text-[#080D15] text-sm font-bold">
                Claim Super Admin Access
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-3">
              <input
                type="email"
                required
                placeholder="Admin Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              />
              <input
                type="password"
                required
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              />
              {mfaRequired && (
                <input
                  type="text"
                  required
                  placeholder="6-Digit TOTP MFA Code"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-[#D4AF37] px-3 py-2.5 text-sm font-mono-num text-[#F8FAFC]"
                />
              )}
              {authError && <p className="text-xs text-[#EF4444]">{authError}</p>}
              <button type="submit" className="w-full h-11 rounded-xl bg-[#D4AF37] text-[#080D15] text-sm font-bold">
                Sign In to Admin Console
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: AdminSection; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'ib_verification', label: 'Verifikasi IB & Audit', icon: <UserCheck className="w-4 h-4" /> },
    { id: 'users', label: 'Users & VIP', icon: <Users className="w-4 h-4" /> },
    { id: 'gamification', label: 'VIP & Reward Center', icon: <Crown className="w-4 h-4" /> },
    { id: 'signals_engine', label: 'Signal Engine & Backtest', icon: <Cpu className="w-4 h-4" /> },
    { id: 'ai_monitoring', label: 'AI, Community & Monitor', icon: <Bot className="w-4 h-4" /> },
    { id: 'brokers', label: 'Brokers & Rules', icon: <Briefcase className="w-4 h-4" /> },
    { id: 'accounts', label: 'Trading Accounts', icon: <ShieldCheck className="w-4 h-4" /> },
    { id: 'integrations', label: 'API & CSV Import', icon: <FileSpreadsheet className="w-4 h-4" /> },
    { id: 'withdrawals', label: 'Withdrawals', icon: <Wallet className="w-4 h-4" /> },
    { id: 'ledger', label: 'Ledger & Reports', icon: <Activity className="w-4 h-4" /> },
    { id: 'content', label: 'Signals & CMS', icon: <TrendingUp className="w-4 h-4" /> },
    { id: 'support', label: 'Support Desk', icon: <LifeBuoy className="w-4 h-4" /> },
    { id: 'audit', label: 'Audit & Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  return (
    <div className="min-h-screen bg-[#080D15] text-[#F8FAFC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-slate-800 bg-[#111827] p-4 justify-between">
        <div className="space-y-6">
          <div className="flex items-center gap-2.5 px-2">
            <JfxLogo size={32} />
            <div>
              <div className="text-sm font-bold text-[#F8FAFC]">Juragan FX</div>
              <div className="text-[11px] text-[#D4AF37]">{admin.roleSlug}</div>
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setSection(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-medium transition-colors ${
                  section === item.id
                    ? 'bg-[#D4AF37] text-[#080D15] font-bold'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#17212F]'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="space-y-2 pt-4 border-t border-slate-800 text-xs">
          <div className="px-2 text-[#94A3B8] truncate">{admin.email}</div>
          <button
            onClick={() => {
              setAdminSessionToken(null);
              setAdmin(null);
            }}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-[#EF4444] hover:bg-[#17212F]"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 border-b border-slate-800 bg-[#111827]/70 px-4 sm:px-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button onClick={() => setMobileMenuOpen(true)} className="lg:hidden p-2 text-[#94A3B8]">
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-sm font-semibold text-[#F8FAFC]">
              Admin / {navItems.find((n) => n.id === section)?.label}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <button onClick={onExitToLanding} className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]">
              Public Landing
            </button>
          </div>
        </header>

        <main className="p-4 sm:p-6 max-w-6xl w-full mx-auto space-y-6">
          {mfaProvisioningSecret && (
            <div className="rounded-xl bg-[#17212F] border border-[#D4AF37] p-4 text-xs space-y-1">
              <div className="font-bold text-[#D4AF37]">Save Your TOTP MFA Secret (One-Time Display)</div>
              <div className="font-mono-num text-[#F8FAFC]">{mfaProvisioningSecret}</div>
            </div>
          )}

          {actionMsg && (
            <div className="rounded-xl bg-[#17212F] border border-slate-700 px-4 py-2.5 text-xs text-[#D4AF37] flex justify-between">
              <span>{actionMsg}</span>
              <button onClick={() => setActionMsg('')}>
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* OVERVIEW */}
          {section === 'overview' && overview && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {Object.entries(overview.kpis).map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-[#17212F] border border-slate-800 p-4">
                    <div className="text-[11px] text-[#94A3B8]">{k}</div>
                    <div className="text-lg font-bold font-mono-num text-[#F8FAFC] mt-1">{String(v)}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
                  <h3 className="text-sm font-semibold">Broker API Status</h3>
                  {overview.integrations.map((i) => (
                    <div key={i.brokerCode} className="text-xs border-t border-slate-800 pt-2 flex justify-between">
                      <span className="font-semibold uppercase">{i.brokerCode}</span>
                      <span className="font-mono-num text-[#D4AF37]">{i.status}</span>
                    </div>
                  ))}
                </div>
                <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
                  <h3 className="text-sm font-semibold">Background Sync Jobs</h3>
                  {overview.jobs.map((j) => (
                    <div key={j.jobKey} className="text-xs border-t border-slate-800 pt-2 flex justify-between">
                      <span className="font-mono-num">{j.jobKey}</span>
                      <span className="text-[#94A3B8]">{j.lastStatus}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* IB VERIFICATION & AFFILIATION AUDIT */}
          {section === 'ib_verification' && ibQueue && (
            <div className="space-y-6 text-xs">
              <div className="rounded-xl bg-[#17212F] border border-[#D4AF37]/35 p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-[#F8FAFC]">
                    Antrean Verifikasi IB & Audit Afiliasi Berkala
                  </h3>
                  <p className="text-[#94A3B8] mt-0.5">
                    Verifikasi manual wajib menyertakan bukti afiliasi valid (ID partner/screenshot dashboard Exness/HFM). Akun yang keluar dari IB Admin otomatis dicabut tanpa menghapus saldo sah.
                  </p>
                </div>
                <button
                  disabled={runningIbAudit}
                  onClick={async () => {
                    setRunningIbAudit(true);
                    try {
                      const res = await apiRequest<{
                        result: { checkedAccounts: number; revokedAccounts: number; affectedUsers: number };
                      }>('/api/admin/ib-audit/run', { method: 'POST', authMode: 'admin' });
                      setActionMsg(
                        `Audit IB selesai: ${res.result.checkedAccounts} akun diperiksa, ${res.result.revokedAccounts} dicabut, ${res.result.affectedUsers} pengguna terdampak.`
                      );
                      await loadSectionData('ib_verification');
                    } catch (err) {
                      setActionMsg(err instanceof Error ? err.message : 'Gagal menjalankan audit IB');
                    } finally {
                      setRunningIbAudit(false);
                    }
                  }}
                  className="px-4 py-2 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${runningIbAudit ? 'animate-spin' : ''}`} />
                  <span>{runningIbAudit ? 'Auditing...' : 'Audit Afiliasi IB Sekarang'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(['all', 'pending', 'verified', 'rejected', 'revoked'] as const).map((st) => (
                    <button
                      key={st}
                      onClick={() => setIbStatusFilter(st)}
                      className={`px-3 py-1.5 rounded-lg uppercase font-semibold ${
                        ibStatusFilter === st
                          ? 'bg-[#D4AF37] text-[#080D15]'
                          : 'bg-[#17212F] text-[#94A3B8] border border-slate-800'
                      }`}
                    >
                      {st} (
                      {st === 'all'
                        ? ibQueue.accounts.length
                        : ibQueue.accounts.filter((a) => a.status === st).length}
                      )
                    </button>
                  ))}
                </div>
                <input
                  value={ibSearch}
                  onChange={(e) => setIbSearch(e.target.value)}
                  placeholder="Cari nama, telegram, atau no. akun..."
                  className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-1.5 w-full sm:w-64 text-[#F8FAFC]"
                />
              </div>

              <div className="space-y-3">
                {ibQueue.accounts
                  .filter((a) => ibStatusFilter === 'all' || a.status === ibStatusFilter)
                  .filter((a) => {
                    const q = ibSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      a.accountNumber.toLowerCase().includes(q) ||
                      a.userFirstName.toLowerCase().includes(q) ||
                      (a.userUsername || '').toLowerCase().includes(q) ||
                      (a.userTelegramId || '').toLowerCase().includes(q)
                    );
                  })
                  .map((a) => {
                    const proofVal = ibProofMap[a.id] ?? a.verificationProof ?? '';
                    const noteVal = ibNoteMap[a.id] ?? a.verificationNote ?? '';
                    return (
                      <div key={a.id} className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="uppercase px-2 py-0.5 rounded bg-[#080D15] border border-[#D4AF37]/40 text-[#D4AF37] font-bold">
                                {a.brokerName}
                              </span>
                              <span className="font-mono-num text-sm font-bold text-[#F8FAFC]">
                                #{a.accountNumber}
                              </span>
                              <span className="text-[#94A3B8]">
                                {a.platform} · {a.accountTypeName}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded uppercase font-bold ${
                                  a.status === 'verified'
                                    ? 'bg-[#10B981]/20 text-[#10B981]'
                                    : a.status === 'pending'
                                    ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                                    : 'bg-[#EF4444]/20 text-[#EF4444]'
                                }`}
                              >
                                {a.status}
                              </span>
                            </div>
                            <div className="text-[#94A3B8] mt-1">
                              Trader #{a.userId}: <strong className="text-[#F8FAFC]">{a.userFirstName}</strong>
                              {a.userUsername ? ` (@${a.userUsername})` : ''} · TG:{' '}
                              <span className="font-mono-num">{a.userTelegramId || '—'}</span> · IB User:{' '}
                              <span className="uppercase text-[#F3D97E]">{a.userIbStatus}</span> · Balance:{' '}
                              <span className="font-mono-num text-[#10B981]">
                                ${Number(a.walletAvailableBalance || 0).toFixed(2)}
                              </span>
                            </div>
                            {(a.rejectedReason || a.revokedReason || a.verificationSource) && (
                              <div className="text-[11px] text-[#94A3B8] mt-1">
                                Source: <span className="text-[#F8FAFC]">{a.verificationSource || '—'}</span>
                                {a.rejectedReason ? ` · Ditolak: ${a.rejectedReason}` : ''}
                                {a.revokedReason ? ` · Dicabut: ${a.revokedReason}` : ''}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            value={proofVal}
                            onChange={(e) => setIbProofMap((p) => ({ ...p, [a.id]: e.target.value }))}
                            placeholder="Bukti valid (e.g. Exness Partner Portal #client_id / URL bukti)"
                            className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-1.5 text-[#F8FAFC]"
                          />
                          <input
                            value={noteVal}
                            onChange={(e) => setIbNoteMap((p) => ({ ...p, [a.id]: e.target.value }))}
                            placeholder="Catatan / Alasan penolakan / pencabutan"
                            className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-1.5 text-[#F8FAFC]"
                          />
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <button
                            onClick={async () => {
                              if (!proofVal.trim() && !noteVal.trim()) {
                                setActionMsg('Isi Bukti Valid atau Catatan Admin terlebih dahulu sebelum memverifikasi IB.');
                                return;
                              }
                              try {
                                await apiRequest(`/api/admin/trading-accounts/${a.id}/verify-ib`, {
                                  method: 'POST',
                                  authMode: 'admin',
                                  body: JSON.stringify({
                                    status: 'verified',
                                    verificationSource: 'admin_manual',
                                    partnerNetworkVerified: true,
                                    verificationProof: proofVal.trim() || undefined,
                                    note: noteVal.trim() || undefined,
                                  }),
                                });
                                setActionMsg(`Akun #${a.accountNumber} terverifikasi di bawah IB Admin.`);
                                await loadSectionData('ib_verification');
                              } catch (err) {
                                setActionMsg(err instanceof Error ? err.message : 'Gagal memverifikasi akun');
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#10B981]/20 text-[#10B981] font-bold"
                          >
                            Verify IB (Manual Proof)
                          </button>
                          <button
                            onClick={async () => {
                              try {
                                await apiRequest(`/api/admin/trading-accounts/${a.id}/verify-ib`, {
                                  method: 'POST',
                                  authMode: 'admin',
                                  body: JSON.stringify({
                                    status: 'rejected',
                                    verificationSource: 'admin_manual',
                                    partnerNetworkVerified: false,
                                    verificationProof: proofVal.trim() || undefined,
                                    note: noteVal.trim() || 'Akun tidak terdaftar di bawah IB Juragan FX',
                                  }),
                                });
                                setActionMsg(`Akun #${a.accountNumber} ditolak.`);
                                await loadSectionData('ib_verification');
                              } catch (err) {
                                setActionMsg(err instanceof Error ? err.message : 'Gagal menolak akun');
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#F59E0B]/20 text-[#F59E0B] font-bold"
                          >
                            Reject
                          </button>
                          <button
                            onClick={async () => {
                              try {
                                await apiRequest(`/api/admin/trading-accounts/${a.id}/verify-ib`, {
                                  method: 'POST',
                                  authMode: 'admin',
                                  body: JSON.stringify({
                                    status: 'revoked',
                                    verificationSource: 'admin_manual',
                                    partnerNetworkVerified: false,
                                    verificationProof: proofVal.trim() || undefined,
                                    note: noteVal.trim() || 'Afiliasi IB tidak lagi aktif di bawah Juragan FX',
                                  }),
                                });
                                setActionMsg(`Status IB akun #${a.accountNumber} dicabut.`);
                                await loadSectionData('ib_verification');
                              } catch (err) {
                                setActionMsg(err instanceof Error ? err.message : 'Gagal mencabut status IB');
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#EF4444]/20 text-[#EF4444] font-bold"
                          >
                            Revoke IB
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>

              {/* Balance Holders Needing Settlement */}
              <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
                <div>
                  <h4 className="text-sm font-bold text-[#F8FAFC]">
                    Penyelesaian Saldo Sah Member Non-Aktif / Dicabut
                  </h4>
                  <p className="text-[#94A3B8] mt-0.5">
                    Saldo cashback yang sudah diperoleh tetap dilindungi. Admin dapat mencatat penyelesaian payout final ke pengguna yang status IB-nya dicabut atau belum terverifikasi.
                  </p>
                </div>
                {ibQueue.balanceHoldersNeedingSettlement.length === 0 ? (
                  <p className="text-[#94A3B8]">Tidak ada pengguna non-verified yang memiliki saldo tertunda untuk diselesaikan.</p>
                ) : (
                  <div className="space-y-2.5">
                    {ibQueue.balanceHoldersNeedingSettlement.map((holder) => {
                      const form = settleFormMap[holder.userId] || {
                        method: 'Bank Transfer Manual',
                        txRef: '',
                        note: '',
                        amount: '',
                      };
                      return (
                        <div key={holder.userId} className="rounded-xl bg-[#080D15] border border-slate-800 p-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <span className="font-bold text-[#F8FAFC]">
                                #{holder.userId} · {holder.firstName}
                              </span>{' '}
                              <span className="uppercase text-[#EF4444] font-semibold">[{holder.ibStatus}]</span>
                              <div className="text-[11px] text-[#94A3B8]">
                                {holder.ibStatusReason || 'Menunggu penyelesaian saldo sah'}
                              </div>
                            </div>
                            <div className="font-mono-num text-right">
                              <div className="text-sm font-bold text-[#10B981]">
                                Available: ${Number(holder.availableBalanceUsd).toFixed(2)}
                              </div>
                              <div className="text-[10px] text-[#94A3B8]">
                                Reserved: ${Number(holder.reservedBalanceUsd).toFixed(2)}
                              </div>
                            </div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                            <input
                              value={form.method}
                              onChange={(e) =>
                                setSettleFormMap((p) => ({ ...p, [holder.userId]: { ...form, method: e.target.value } }))
                              }
                              placeholder="Metode (e.g. BCA / USDT)"
                              className="rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5"
                            />
                            <input
                              value={form.txRef}
                              onChange={(e) =>
                                setSettleFormMap((p) => ({ ...p, [holder.userId]: { ...form, txRef: e.target.value } }))
                              }
                              placeholder="No. Referensi TX *"
                              className="rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5"
                            />
                            <input
                              value={form.amount}
                              onChange={(e) =>
                                setSettleFormMap((p) => ({ ...p, [holder.userId]: { ...form, amount: e.target.value } }))
                              }
                              placeholder="Nominal USD (kosong = penuh)"
                              className="rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                            />
                            <button
                              onClick={async () => {
                                if (!form.txRef.trim() || !form.method.trim()) {
                                  setActionMsg('Metode & No. Referensi TX wajib diisi.');
                                  return;
                                }
                                try {
                                  await apiRequest(`/api/admin/users/${holder.userId}/settle-balance`, {
                                    method: 'POST',
                                    authMode: 'admin',
                                    body: JSON.stringify({
                                      settlementMethod: form.method.trim(),
                                      txReference: form.txRef.trim(),
                                      note: form.note.trim() || undefined,
                                      amountUsd: form.amount.trim() || undefined,
                                    }),
                                  });
                                  setActionMsg(`Saldo User #${holder.userId} berhasil diselesaikan (${form.txRef}).`);
                                  await loadSectionData('ib_verification');
                                } catch (err) {
                                  setActionMsg(err instanceof Error ? err.message : 'Gagal menyelesaikan saldo');
                                }
                              }}
                              className="rounded-lg bg-[#D4AF37] text-[#080D15] font-bold px-3 py-1.5"
                            >
                              Selesaikan Saldo
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* USERS */}
          {section === 'users' && (
            <div className="rounded-xl bg-[#17212F] border border-slate-800 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[#94A3B8]">
                  <tr>
                    <th className="p-3">ID</th>
                    <th className="p-3">Name</th>
                    <th className="p-3">Contact</th>
                    <th className="p-3">IB Status</th>
                    <th className="p-3">Balance</th>
                    <th className="p-3">Points</th>
                    <th className="p-3">VIP Tier (Auto / Manual)</th>
                    <th className="p-3">KYC</th>
                    <th className="p-3">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {usersList.map((u) => {
                    const selectValue = u.vipOverrideManual && u.membershipId ? String(u.membershipId) : 'auto';
                    const isIbOk = u.ibStatus === 'verified';
                    return (
                      <tr key={u.id}>
                        <td className="p-3 font-mono-num">#{u.id}</td>
                        <td className="p-3 font-semibold">{u.firstName}</td>
                        <td className="p-3 text-[#94A3B8]">{u.telegramId || u.email || '—'}</td>
                        <td className="p-3">
                          <span
                            className={`px-2 py-0.5 rounded uppercase text-[10px] font-bold ${
                              u.ibStatus === 'verified'
                                ? 'bg-[#10B981]/20 text-[#10B981]'
                                : u.ibStatus === 'pending'
                                ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                                : 'bg-[#EF4444]/20 text-[#EF4444]'
                            }`}
                          >
                            {u.ibStatus || 'unverified'} ({u.verifiedAccountsCount ?? 0})
                          </span>
                        </td>
                        <td className="p-3 font-mono-num text-[#10B981]">
                          ${Number(u.walletAvailableBalance || 0).toFixed(2)}
                        </td>
                        <td className="p-3 font-mono-num text-[#D4AF37]">{u.rewardPointsBalance ?? 0} pts</td>
                        <td className="p-3">
                          <select
                            disabled={!isIbOk}
                            title={isIbOk ? 'Ubah tier VIP' : 'Verifikasi IB terlebih dahulu sebelum menetapkan tier'}
                            value={isIbOk ? selectValue : 'unverified'}
                            onChange={async (e) => {
                              const val = e.target.value;
                              if (!isIbOk || val === 'unverified') return;
                              try {
                                if (val === 'auto') {
                                  await apiRequest(`/api/admin/users/${u.id}`, {
                                    method: 'PATCH',
                                    authMode: 'admin',
                                    body: JSON.stringify({ vipOverrideManual: false }),
                                  });
                                  setActionMsg(`User #${u.id} set to Auto VIP Tier evaluation`);
                                } else {
                                  await apiRequest(`/api/admin/users/${u.id}`, {
                                    method: 'PATCH',
                                    authMode: 'admin',
                                    body: JSON.stringify({ membershipId: Number(val), vipOverrideManual: true }),
                                  });
                                  setActionMsg(`Manual VIP Tier updated for User #${u.id}`);
                                }
                                loadSectionData('users');
                              } catch (err) {
                                setActionMsg(err instanceof Error ? err.message : 'Gagal update tier user');
                              }
                            }}
                            className="rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 text-xs text-[#F8FAFC] disabled:opacity-50"
                          >
                            {!isIbOk ? (
                              <option value="unverified">Locked (IB Unverified)</option>
                            ) : (
                              <>
                                <option value="auto">
                                  Auto ({adminMemberships.find((m) => m.id === u.membershipId)?.name || 'Bronze'})
                                </option>
                                {adminMemberships.map((m) => (
                                  <option key={m.id} value={String(m.id)}>
                                    Manual: {m.name} (+{Number(m.cashbackBonusPct).toFixed(1)}%)
                                  </option>
                                ))}
                              </>
                            )}
                          </select>
                        </td>
                        <td className="p-3 uppercase">{u.kycStatus}</td>
                        <td className="p-3">
                          <button
                            onClick={async () => {
                              await apiRequest(`/api/admin/users/${u.id}`, {
                                method: 'PATCH',
                                authMode: 'admin',
                                body: JSON.stringify({ kycStatus: u.kycStatus === 'verified' ? 'pending' : 'verified' }),
                              });
                              loadSectionData('users');
                            }}
                            className="text-[#D4AF37] hover:underline"
                          >
                            Toggle KYC
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* VIP & REWARD CENTER MANAGEMENT */}
          {section === 'gamification' && gamificationData && (
            <div className="space-y-6 text-xs">
              {/* 5 VIP Tiers Config */}
              <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Crown className="w-4 h-4 text-[#D4AF37]" />
                    <h3 className="text-sm font-bold text-[#F8FAFC]">5-Tier VIP Membership Config (Bronze to Diamond)</h3>
                  </div>
                  <label className="inline-flex items-center gap-2 rounded-lg bg-[#080D15] border border-slate-700 px-3 py-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cashConversionEnabled}
                      onChange={async (e) => {
                        const nextVal = e.target.checked;
                        await apiRequest('/api/admin/settings', {
                          method: 'PATCH',
                          authMode: 'admin',
                          body: JSON.stringify({
                            key: 'enable_points_cash_conversion',
                            value: nextVal ? 'true' : 'false',
                          }),
                        });
                        setCashConversionEnabled(nextVal);
                        setActionMsg(
                          nextVal
                            ? 'Cash conversion enabled (not recommended unless budgeted)'
                            : 'Cash conversion disabled — JFX Points remain strictly non-cash'
                        );
                      }}
                      className="accent-[#D4AF37]"
                    />
                    <span className="text-[11px] font-semibold text-[#F8FAFC]">
                      Allow Cash Conversion ({cashConversionEnabled ? 'ON' : 'OFF · Non-Cash Default'})
                    </span>
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {gamificationData.memberships.map((tier) => {
                    const features = (tier.featuresJson || {}) as Record<string, boolean>;
                    const monthlyPrice = tier.monthlyPriceIdr ?? tier.qrisPriceIdr ?? null;
                    const yearlyPrice = tier.yearlyPriceIdr ?? (monthlyPrice ? monthlyPrice * 10 : null);
                    const monthlyDays = tier.monthlyDurationDays ?? (tier.durationDays && tier.durationDays > 0 ? tier.durationDays : 30);
                    const yearlyDays = tier.yearlyDurationDays ?? 365;
                    const allowedPeriods = sanitizeBillingPeriods(tier.availableBillingPeriodsJson);
                    const savingsInfo = computeAnnualSavings(monthlyPrice, yearlyPrice);
                    const tierActive = tier.isActive !== false;

                    return (
                      <div
                        key={tier.id}
                        className={`rounded-xl bg-[#080D15] border p-3.5 space-y-2.5 ${
                          tierActive ? 'border-slate-800' : 'border-rose-500/40 opacity-85'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <input
                            id={`tier-name-${tier.id}`}
                            defaultValue={tier.name}
                            className="font-bold text-sm text-[#D4AF37] bg-[#111827] border border-slate-700 rounded px-2 py-1 flex-1"
                          />
                          <label className="inline-flex items-center gap-1 text-[11px] cursor-pointer px-2 py-1 rounded bg-[#111827] border border-slate-700">
                            <input
                              id={`tier-active-${tier.id}`}
                              type="checkbox"
                              defaultChecked={tierActive}
                              className="accent-[#10B981]"
                            />
                            <span className={tierActive ? 'text-[#6EE7B7] font-semibold' : 'text-rose-300 font-semibold'}>
                              {tierActive ? 'Aktif' : 'Nonaktif'}
                            </span>
                          </label>
                          <span className="font-mono-num text-[11px] text-[#94A3B8] uppercase">
                            #{tier.rank} · {tier.tier}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">Extra Rebate (%)</label>
                            <input
                              id={`tier-bonus-${tier.id}`}
                              defaultValue={tier.cashbackBonusPct}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">Min Volume (Lots)</label>
                            <input
                              id={`tier-lots-${tier.id}`}
                              defaultValue={tier.minVolumeLots}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">Min Cashback ($)</label>
                            <input
                              id={`tier-cb-${tier.id}`}
                              defaultValue={tier.minLifetimeCashbackUsd}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">AI Quota / Day</label>
                            <input
                              id={`tier-aiquota-${tier.id}`}
                              type="number"
                              min={1}
                              max={2000}
                              defaultValue={tier.aiDailyQuota ?? 2}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">Durasi Bulanan (Hari)</label>
                            <input
                              id={`tier-monthly-dur-${tier.id}`}
                              type="number"
                              min={1}
                              max={3650}
                              defaultValue={monthlyDays}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">Durasi Tahunan (Hari)</label>
                            <input
                              id={`tier-yearly-dur-${tier.id}`}
                              type="number"
                              min={1}
                              max={3650}
                              defaultValue={yearlyDays}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">WD Priority</label>
                            <select
                              id={`tier-wd-${tier.id}`}
                              defaultValue={tier.withdrawalPriority}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2 py-1.5"
                            >
                              <option value="standard">standard</option>
                              <option value="fast">fast</option>
                              <option value="priority">priority</option>
                              <option value="priority_diamond">priority_diamond</option>
                              <option value="instant_vip">instant_vip</option>
                            </select>
                          </div>
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">Monthly Pts</label>
                            <input
                              id={`tier-mpts-${tier.id}`}
                              type="number"
                              defaultValue={tier.monthlyBonusPoints}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-[#94A3B8]">Bday Pts</label>
                            <input
                              id={`tier-bpts-${tier.id}`}
                              type="number"
                              defaultValue={tier.birthdayBonusPoints}
                              className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num"
                            />
                          </div>
                        </div>

                        {/* Monthly & Yearly QRIS Pricing + Available Billing Periods */}
                        <div className="rounded-lg bg-[#111827]/90 border border-[#D4AF37]/30 p-2.5 space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div>
                              <label className="text-[10px] text-[#D4AF37] font-semibold">
                                Harga Bulanan (IDR)
                              </label>
                              <input
                                id={`tier-monthly-price-${tier.id}`}
                                type="number"
                                min={0}
                                step={1000}
                                placeholder="Contoh: 99000"
                                defaultValue={monthlyPrice ?? ''}
                                className="w-full mt-0.5 rounded-lg bg-[#080D15] border border-[#D4AF37]/40 px-2 py-1.5 font-mono-num"
                              />
                            </div>
                            <div>
                              <div className="flex items-center justify-between">
                                <label className="text-[10px] text-[#6EE7B7] font-semibold">
                                  Harga Tahunan (IDR)
                                </label>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const mEl = document.getElementById(`tier-monthly-price-${tier.id}`) as HTMLInputElement | null;
                                    const yEl = document.getElementById(`tier-yearly-price-${tier.id}`) as HTMLInputElement | null;
                                    if (mEl && yEl) {
                                      const mVal = Math.max(0, Math.round(Number(mEl.value) || 0));
                                      yEl.value = String(mVal * 10);
                                    }
                                  }}
                                  className="text-[9px] px-1.5 py-0.5 rounded bg-[#10B981]/20 text-[#6EE7B7] font-bold hover:bg-[#10B981]/30"
                                >
                                  Set 10× Bulanan
                                </button>
                              </div>
                              <input
                                id={`tier-yearly-price-${tier.id}`}
                                type="number"
                                min={0}
                                step={1000}
                                placeholder="Contoh: 990000"
                                defaultValue={yearlyPrice ?? ''}
                                className="w-full mt-0.5 rounded-lg bg-[#080D15] border border-[#10B981]/40 px-2 py-1.5 font-mono-num"
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#CBD5E1]">
                            <div className="flex items-center gap-3">
                              <span className="text-[#94A3B8]">Periode Aktif:</span>
                              <label className="inline-flex items-center gap-1 cursor-pointer">
                                <input
                                  id={`tier-period-monthly-${tier.id}`}
                                  type="checkbox"
                                  defaultChecked={allowedPeriods.includes('monthly')}
                                  className="accent-[#D4AF37]"
                                />
                                <span>Bulanan</span>
                              </label>
                              <label className="inline-flex items-center gap-1 cursor-pointer">
                                <input
                                  id={`tier-period-yearly-${tier.id}`}
                                  type="checkbox"
                                  defaultChecked={allowedPeriods.includes('yearly')}
                                  className="accent-[#10B981]"
                                />
                                <span>Tahunan</span>
                              </label>
                            </div>
                            {savingsInfo.savingsIdr > 0 && (
                              <span className="font-mono-num text-[#6EE7B7]">
                                Hemat Tahunan: Rp{savingsInfo.savingsIdr.toLocaleString('id-ID')} ({savingsInfo.equivalentFreeMonths} bln)
                              </span>
                            )}
                          </div>
                        </div>

                        <div>
                          <label className="text-[10px] text-[#94A3B8]">Benefits (1 baris per poin)</label>
                          <textarea
                            id={`tier-benefits-${tier.id}`}
                            rows={2}
                            defaultValue={(tier.benefitsJson || []).join('\n')}
                            className="w-full mt-0.5 rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 text-[11px]"
                          />
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 pt-1 text-[11px] text-[#CBD5E1]">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#F3D97E]">
                            <input
                              id={`tier-qris-enabled-${tier.id}`}
                              type="checkbox"
                              defaultChecked={Boolean(tier.qrisEnabled)}
                              className="accent-[#D4AF37]"
                            />
                            <span>Upgrade QRIS</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input id={`tier-vipsig-${tier.id}`} type="checkbox" defaultChecked={tier.vipSignalsAccess} className="accent-[#D4AF37]" />
                            <span>VIP Signals</span>
                          </label>
                          {(
                            [
                              ['marketScanner', 'Scanner'],
                              ['aiAnalysis', 'AI Briefs'],
                              ['smartJournal', 'Journal'],
                              ['riskGuardian', 'Risk Guard'],
                              ['vipCommunity', 'VIP Group'],
                              ['exclusiveIndicators', 'Diamond Ind.'],
                              ['prioritySupport', 'Concierge'],
                            ] as const
                          ).map(([fKey, fLabel]) => (
                            <label key={fKey} className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                id={`tier-feat-${tier.id}-${fKey}`}
                                type="checkbox"
                                defaultChecked={Boolean(features[fKey])}
                                className="accent-[#D4AF37]"
                              />
                              <span>{fLabel}</span>
                            </label>
                          ))}
                        </div>

                        <div className="flex justify-end pt-1">
                          <button
                            onClick={async () => {
                              try {
                                const name = (document.getElementById(`tier-name-${tier.id}`) as HTMLInputElement).value.trim();
                                const isActive = (document.getElementById(`tier-active-${tier.id}`) as HTMLInputElement).checked;
                                const cashbackBonusPct = (document.getElementById(`tier-bonus-${tier.id}`) as HTMLInputElement).value;
                                const minVolumeLots = (document.getElementById(`tier-lots-${tier.id}`) as HTMLInputElement).value;
                                const minLifetimeCashbackUsd = (document.getElementById(`tier-cb-${tier.id}`) as HTMLInputElement).value;
                                const aiDailyQuota = Math.max(1, Number((document.getElementById(`tier-aiquota-${tier.id}`) as HTMLInputElement).value) || 2);
                                const monthlyDurationDays = Math.max(1, Math.round(Number((document.getElementById(`tier-monthly-dur-${tier.id}`) as HTMLInputElement).value) || 30));
                                const yearlyDurationDays = Math.max(1, Math.round(Number((document.getElementById(`tier-yearly-dur-${tier.id}`) as HTMLInputElement).value) || 365));
                                const withdrawalPriority = (document.getElementById(`tier-wd-${tier.id}`) as HTMLSelectElement).value;
                                const monthlyBonusPoints = Number((document.getElementById(`tier-mpts-${tier.id}`) as HTMLInputElement).value);
                                const birthdayBonusPoints = Number((document.getElementById(`tier-bpts-${tier.id}`) as HTMLInputElement).value);
                                const monthlyPriceRaw = (document.getElementById(`tier-monthly-price-${tier.id}`) as HTMLInputElement).value.trim();
                                const yearlyPriceRaw = (document.getElementById(`tier-yearly-price-${tier.id}`) as HTMLInputElement).value.trim();
                                const parsedMonthly = monthlyPriceRaw === '' ? null : Number(monthlyPriceRaw);
                                const parsedYearly = yearlyPriceRaw === '' ? null : Number(yearlyPriceRaw);
                                if ((parsedMonthly !== null && (!Number.isFinite(parsedMonthly) || parsedMonthly < 0)) ||
                                    (parsedYearly !== null && (!Number.isFinite(parsedYearly) || parsedYearly < 0))) {
                                  setActionMsg('Harga bulanan dan harga tahunan tidak boleh negatif.');
                                  return;
                                }
                                const monthlyPriceIdr = parsedMonthly === null ? null : Math.round(parsedMonthly);
                                const yearlyPriceIdr = parsedYearly === null ? null : Math.round(parsedYearly);
                                const allowMonthly = (document.getElementById(`tier-period-monthly-${tier.id}`) as HTMLInputElement).checked;
                                const allowYearly = (document.getElementById(`tier-period-yearly-${tier.id}`) as HTMLInputElement).checked;
                                const availableBillingPeriodsJson: BillingPeriod[] = [];
                                if (allowMonthly) availableBillingPeriodsJson.push('monthly');
                                if (allowYearly) availableBillingPeriodsJson.push('yearly');
                                if (availableBillingPeriodsJson.length === 0) {
                                  setActionMsg('Pilih minimal satu periode penagihan (Bulanan atau Tahunan).');
                                  return;
                                }
                                const qrisEnabled = (document.getElementById(`tier-qris-enabled-${tier.id}`) as HTMLInputElement).checked;
                                const vipSignalsAccess = (document.getElementById(`tier-vipsig-${tier.id}`) as HTMLInputElement).checked;
                                const benefitsRaw = (document.getElementById(`tier-benefits-${tier.id}`) as HTMLTextAreaElement).value;
                                const benefitsJson = benefitsRaw
                                  .split('\n')
                                  .map((s) => s.trim())
                                  .filter(Boolean);
                                const updatedFeatures = {
                                  ...features,
                                  marketScanner: (document.getElementById(`tier-feat-${tier.id}-marketScanner`) as HTMLInputElement).checked,
                                  aiAnalysis: (document.getElementById(`tier-feat-${tier.id}-aiAnalysis`) as HTMLInputElement).checked,
                                  smartJournal: (document.getElementById(`tier-feat-${tier.id}-smartJournal`) as HTMLInputElement).checked,
                                  riskGuardian: (document.getElementById(`tier-feat-${tier.id}-riskGuardian`) as HTMLInputElement).checked,
                                  vipCommunity: (document.getElementById(`tier-feat-${tier.id}-vipCommunity`) as HTMLInputElement).checked,
                                  exclusiveIndicators: (document.getElementById(`tier-feat-${tier.id}-exclusiveIndicators`) as HTMLInputElement).checked,
                                  prioritySupport: (document.getElementById(`tier-feat-${tier.id}-prioritySupport`) as HTMLInputElement).checked,
                                };
                                await apiRequest(`/api/admin/memberships/${tier.id}`, {
                                  method: 'PATCH',
                                  authMode: 'admin',
                                  body: JSON.stringify({
                                    name,
                                    isActive,
                                    cashbackBonusPct,
                                    minVolumeLots,
                                    minLifetimeCashbackUsd,
                                    aiDailyQuota,
                                    durationDays: monthlyDurationDays,
                                    monthlyDurationDays,
                                    yearlyDurationDays,
                                    availableBillingPeriodsJson,
                                    withdrawalPriority,
                                    monthlyBonusPoints,
                                    birthdayBonusPoints,
                                    qrisPriceIdr: monthlyPriceIdr,
                                    monthlyPriceIdr,
                                    yearlyPriceIdr,
                                    qrisEnabled,
                                    vipSignalsAccess,
                                    benefitsJson,
                                    featuresJson: updatedFeatures,
                                  }),
                                });
                                setActionMsg(`Updated VIP tier ${name}`);
                                loadSectionData('gamification');
                              } catch (err) {
                                setActionMsg(err instanceof Error ? err.message : 'Gagal menyimpan tier VIP');
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold"
                          >
                            Save Tier
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Admin VIP QRIS Merchant Configuration & Payment Verification Queue */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {qrisConfigDraft && (
                  <div className="rounded-xl bg-[#17212F] border border-[#D4AF37]/35 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-[#F8FAFC]">Konfigurasi QRIS Upgrade VIP</h3>
                        <p className="text-[11px] text-[#94A3B8]">
                          Atur merchant QRIS (EMVCo string statis atau gambar QR) & masa aktif default upgrade berbayar.
                        </p>
                      </div>
                      <button
                        disabled={savingQrisConfig}
                        onClick={async () => {
                          setSavingQrisConfig(true);
                          try {
                            const res = await apiRequest<{ config: NonNullable<typeof qrisConfigDraft> }>('/api/admin/vip/qris-config', {
                              method: 'PUT',
                              authMode: 'admin',
                              body: JSON.stringify(qrisConfigDraft),
                            });
                            setQrisConfigDraft(res.config);
                            setActionMsg('Konfigurasi Merchant QRIS VIP tersimpan.');
                          } catch (err) {
                            setActionMsg(err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi QRIS');
                          } finally {
                            setSavingQrisConfig(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold disabled:opacity-50 shrink-0"
                      >
                        {savingQrisConfig ? 'Menyimpan...' : 'Simpan QRIS'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[10px] text-[#94A3B8]">Nama Merchant QRIS</label>
                        <input
                          value={qrisConfigDraft.merchantName}
                          onChange={(e) => setQrisConfigDraft((p) => (p ? { ...p, merchantName: e.target.value } : p))}
                          className="w-full mt-0.5 rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-[#94A3B8]">Durasi Default (Hari, 0 = Permanen)</label>
                        <input
                          type="number"
                          min={0}
                          max={3650}
                          value={qrisConfigDraft.durationDays}
                          onChange={(e) =>
                            setQrisConfigDraft((p) => (p ? { ...p, durationDays: Math.max(0, Number(e.target.value) || 0) } : p))
                          }
                          className="w-full mt-0.5 rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] text-[#94A3B8]">
                        Payload String QRIS Statis (Opsional — Otomatis injeksi nominal dinamis tag 54 & CRC16)
                      </label>
                      <textarea
                        rows={2}
                        placeholder="00020101021126..."
                        value={qrisConfigDraft.qrisStaticString}
                        onChange={(e) => setQrisConfigDraft((p) => (p ? { ...p, qrisStaticString: e.target.value } : p))}
                        className="w-full mt-0.5 rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 font-mono-num text-[11px]"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-[#94A3B8]">URL / Data Image QRIS Merchant (Fallback jika tanpa string EMVCo)</label>
                      <input
                        placeholder="https://... atau unggah file gambar QR"
                        value={qrisConfigDraft.qrisImageUrl}
                        onChange={(e) => setQrisConfigDraft((p) => (p ? { ...p, qrisImageUrl: e.target.value } : p))}
                        className="w-full mt-0.5 rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 text-[11px]"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-[#94A3B8]">Instruksi Pembayaran (ID)</label>
                      <textarea
                        rows={2}
                        value={qrisConfigDraft.instructionsId}
                        onChange={(e) => setQrisConfigDraft((p) => (p ? { ...p, instructionsId: e.target.value } : p))}
                        className="w-full mt-0.5 rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 text-[11px]"
                      />
                    </div>
                  </div>
                )}

                <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#F8FAFC]">Verifikasi Pembayaran VIP QRIS</h3>
                      <p className="text-[11px] text-[#94A3B8]">
                        VIP hanya aktif setelah nominal pembayaran terverifikasi cocok di server.
                      </p>
                    </div>
                    <select
                      value={qrisOrderFilter}
                      onChange={(e) => setQrisOrderFilter(e.target.value as typeof qrisOrderFilter)}
                      className="rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1 text-[11px]"
                    >
                      <option value="all">Semua Status</option>
                      <option value="awaiting_verification">Menunggu Verifikasi</option>
                      <option value="pending_payment">Menunggu Bayar</option>
                      <option value="paid_verified">Terverifikasi</option>
                      <option value="rejected">Ditolak</option>
                    </select>
                  </div>
                  <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                    {qrisOrders
                      .filter((o) => qrisOrderFilter === 'all' || o.status === qrisOrderFilter)
                      .map((o) => {
                        const actionable = o.status === 'pending_payment' || o.status === 'awaiting_verification';
                        return (
                          <div key={o.id} className="rounded-lg bg-[#080D15] border border-slate-800 p-3 space-y-2 text-[11px]">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <span className="font-mono-num font-bold text-[#F3D97E]">{o.orderCode}</span> ·{' '}
                                <strong className="text-[#F8FAFC]">{o.userFirstName || `User #${o.userId}`}</strong> →{' '}
                                <span className="text-sky-300 font-bold">{o.targetTierName}</span>{' '}
                                <span className="text-[#94A3B8]">
                                  ({o.billingPeriod === 'yearly' ? 'Tahunan' : 'Bulanan'} · {o.durationDays ?? 30}h)
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono-num font-bold text-[#10B981]">
                                  Rp{Number(o.amountIdr).toLocaleString('id-ID')}
                                </span>
                                <span className="uppercase font-bold px-1.5 py-0.5 rounded bg-slate-800 text-[#CBD5E1]">
                                  {o.status}
                                </span>
                              </div>
                            </div>
                            {Number(o.proratedCreditIdr || 0) > 0 && (
                              <div className="text-[10px] text-[#F3D97E] font-mono-num">
                                Prorated Upgrade: Base Rp{Number(o.basePriceIdr || o.amountIdr).toLocaleString('id-ID')} − Kredit Rp
                                {Number(o.proratedCreditIdr).toLocaleString('id-ID')} = Rp{Number(o.amountIdr).toLocaleString('id-ID')}
                              </div>
                            )}
                            {(o.payerName || o.paymentReference || o.proofNote) && (
                              <div className="text-[#CBD5E1] space-y-0.5 bg-[#111827]/70 rounded p-2">
                                {o.payerName && <div>Pengirim: <strong>{o.payerName}</strong></div>}
                                {o.paymentReference && (
                                  <div className="font-mono-num">Ref QRIS: <strong>{o.paymentReference}</strong></div>
                                )}
                                {o.proofNote && <div className="text-[#94A3B8]">Catatan: {o.proofNote}</div>}
                              </div>
                            )}
                            {actionable ? (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                                <input
                                  type="number"
                                  placeholder={`Cek Nominal (Rp ${o.amountIdr})`}
                                  value={qrisVerifiedAmtMap[o.id] ?? String(o.amountIdr)}
                                  onChange={(e) => setQrisVerifiedAmtMap((p) => ({ ...p, [o.id]: e.target.value }))}
                                  className="rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                                />
                                <input
                                  placeholder="Catatan verifikasi admin"
                                  value={qrisReviewNoteMap[o.id] ?? ''}
                                  onChange={(e) => setQrisReviewNoteMap((p) => ({ ...p, [o.id]: e.target.value }))}
                                  className="rounded bg-[#111827] border border-slate-700 px-2 py-1"
                                />
                                <button
                                  onClick={async () => {
                                    try {
                                      const amtRaw = (qrisVerifiedAmtMap[o.id] ?? String(o.amountIdr)).trim();
                                      await apiRequest(`/api/admin/vip/qris-orders/${o.id}/verify`, {
                                        method: 'POST',
                                        authMode: 'admin',
                                        body: JSON.stringify({
                                          action: 'approve',
                                          verifiedAmountIdr: amtRaw ? Number(amtRaw) : o.amountIdr,
                                          note: qrisReviewNoteMap[o.id]?.trim() || undefined,
                                        }),
                                      });
                                      setActionMsg(`Order ${o.orderCode} diverifikasi & VIP ${o.targetTierName} diaktifkan.`);
                                      loadSectionData('gamification');
                                    } catch (err) {
                                      setActionMsg(err instanceof Error ? err.message : 'Gagal verifikasi order QRIS');
                                    }
                                  }}
                                  className="px-3 py-1.5 rounded bg-[#10B981] text-[#080D15] font-bold"
                                >
                                  Approve & Aktifkan VIP
                                </button>
                                <button
                                  onClick={async () => {
                                    try {
                                      await apiRequest(`/api/admin/vip/qris-orders/${o.id}/verify`, {
                                        method: 'POST',
                                        authMode: 'admin',
                                        body: JSON.stringify({
                                          action: 'reject',
                                          note: qrisReviewNoteMap[o.id]?.trim() || 'Pembayaran tidak ditemukan / nominal tidak sesuai',
                                        }),
                                      });
                                      setActionMsg(`Order ${o.orderCode} ditolak.`);
                                      loadSectionData('gamification');
                                    } catch (err) {
                                      setActionMsg(err instanceof Error ? err.message : 'Gagal menolak order QRIS');
                                    }
                                  }}
                                  className="px-3 py-1.5 rounded bg-[#EF4444]/20 border border-[#EF4444]/40 text-[#FCA5A5] font-bold"
                                >
                                  Tolak Order
                                </button>
                              </div>
                            ) : (
                              o.verificationNote && (
                                <div className="text-[#94A3B8]">Verifikasi: {o.verificationNote}</div>
                              )
                            )}
                          </div>
                        );
                      })}
                    {qrisOrders.filter((o) => qrisOrderFilter === 'all' || o.status === qrisOrderFilter).length === 0 && (
                      <p className="text-[#94A3B8] text-center py-6">Belum ada transaksi upgrade VIP QRIS.</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Dynamic Feature Gate Matrix (PostgreSQL) */}
              {featureGatesDraft && (
                <div className="rounded-xl bg-[#17212F] border border-[#D4AF37]/35 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Lock className="w-4 h-4 text-[#D4AF37]" />
                      <div>
                        <h3 className="text-sm font-bold text-[#F8FAFC]">
                          Matriks Hak Akses Fitur per Level Membership (PostgreSQL)
                        </h3>
                        <p className="text-[11px] text-[#94A3B8]">
                          Atur minimum tier (Bronze–Diamond) untuk setiap fitur langsung dari database tanpa mengubah source code.
                        </p>
                      </div>
                    </div>
                    <button
                      disabled={savingFeatureGates}
                      onClick={async () => {
                        setSavingFeatureGates(true);
                        try {
                          const res = await apiRequest<{ config: FeatureGatesConfig }>('/api/admin/feature-gates', {
                            method: 'PUT',
                            authMode: 'admin',
                            body: JSON.stringify({ gates: featureGatesDraft.gates }),
                          });
                          setFeatureGatesDraft(res.config);
                          setActionMsg('Konfigurasi minimum level fitur tersimpan & langsung aktif.');
                        } catch (err) {
                          setActionMsg(err instanceof Error ? err.message : 'Gagal menyimpan matriks fitur');
                        } finally {
                          setSavingFeatureGates(false);
                        }
                      }}
                      className="px-4 py-2 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold disabled:opacity-50"
                    >
                      {savingFeatureGates ? 'Menyimpan...' : 'Simpan Aturan Fitur'}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {(Object.keys(DEFAULT_FEATURE_GATE_RULES) as FeatureGateKey[]).map((key) => {
                      const gate = featureGatesDraft.gates[key] || DEFAULT_FEATURE_GATE_RULES[key];
                      return (
                        <div key={key} className="rounded-lg bg-[#080D15] border border-slate-800 p-3 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-bold text-[#F8FAFC] truncate">{gate.labelId}</div>
                            <div className="text-[10px] text-[#94A3B8] font-mono-num">
                              {key} · {gate.category}
                            </div>
                          </div>
                          <select
                            value={gate.minTier}
                            onChange={(e) => {
                              const minTier = e.target.value as MembershipTierSlug;
                              setFeatureGatesDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      gates: {
                                        ...prev.gates,
                                        [key]: { ...gate, minTier },
                                      },
                                    }
                                  : prev
                              );
                            }}
                            className="rounded-lg bg-[#111827] border border-slate-700 px-2.5 py-1.5 text-xs uppercase font-bold text-[#F3D97E] shrink-0"
                          >
                            {MEMBERSHIP_TIER_ORDER.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Missions Config & Add */}
              <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-4">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#D4AF37]" />
                  <h3 className="text-sm font-bold text-[#F8FAFC]">Interactive Missions</h3>
                </div>
                <div className="space-y-2">
                  {gamificationData.missions.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-lg bg-[#080D15] border border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-[200px] flex-1">
                        <div className="font-bold text-[#F8FAFC]">{m.titleId}</div>
                        <div className="text-[11px] text-[#94A3B8] font-mono-num">
                          {m.code} · {m.missionType} · {m.periodType}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          id={`mission-target-${m.id}`}
                          defaultValue={m.targetValue}
                          className="w-20 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                          title="Target Value"
                        />
                        <input
                          id={`mission-pts-${m.id}`}
                          type="number"
                          defaultValue={m.rewardPoints}
                          className="w-20 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                          title="Reward Points"
                        />
                        <label className="inline-flex items-center gap-1">
                          <input id={`mission-active-${m.id}`} type="checkbox" defaultChecked={m.isActive} className="accent-[#D4AF37]" />
                          <span>Active</span>
                        </label>
                        <button
                          onClick={async () => {
                            const targetValue = (document.getElementById(`mission-target-${m.id}`) as HTMLInputElement).value;
                            const rewardPoints = Number((document.getElementById(`mission-pts-${m.id}`) as HTMLInputElement).value);
                            const isActive = (document.getElementById(`mission-active-${m.id}`) as HTMLInputElement).checked;
                            await apiRequest(`/api/admin/missions/${m.id}`, {
                              method: 'PATCH',
                              authMode: 'admin',
                              body: JSON.stringify({ targetValue, rewardPoints, isActive }),
                            });
                            setActionMsg(`Mission ${m.code} updated`);
                            loadSectionData('gamification');
                          }}
                          className="px-2.5 py-1 rounded bg-[#D4AF37] text-[#080D15] font-bold"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await apiRequest('/api/admin/missions', {
                      method: 'POST',
                      authMode: 'admin',
                      body: JSON.stringify({
                        code: newMissionCode.trim().toLowerCase(),
                        titleId: newMissionTitleId,
                        titleEn: newMissionTitleEn || newMissionTitleId,
                        descriptionId: newMissionDesc,
                        descriptionEn: newMissionDesc,
                        missionType: newMissionType,
                        targetValue: newMissionTarget,
                        rewardPoints: Number(newMissionPoints),
                        periodType: newMissionPeriod,
                      }),
                    });
                    setActionMsg('New mission created');
                    setNewMissionCode('');
                    setNewMissionTitleId('');
                    setNewMissionTitleEn('');
                    setNewMissionDesc('');
                    loadSectionData('gamification');
                  }}
                  className="rounded-lg bg-[#080D15] border border-slate-800 p-3 grid grid-cols-1 sm:grid-cols-4 gap-2"
                >
                  <input
                    required
                    placeholder="code (e.g. weekly_volume_15)"
                    value={newMissionCode}
                    onChange={(e) => setNewMissionCode(e.target.value)}
                    className="rounded bg-[#111827] border border-slate-700 px-2.5 py-1.5"
                  />
                  <input
                    required
                    placeholder="Title (ID)"
                    value={newMissionTitleId}
                    onChange={(e) => setNewMissionTitleId(e.target.value)}
                    className="rounded bg-[#111827] border border-slate-700 px-2.5 py-1.5"
                  />
                  <input
                    required
                    placeholder="Description"
                    value={newMissionDesc}
                    onChange={(e) => setNewMissionDesc(e.target.value)}
                    className="rounded bg-[#111827] border border-slate-700 px-2.5 py-1.5"
                  />
                  <div className="flex gap-1.5">
                    <select
                      value={newMissionType}
                      onChange={(e) => setNewMissionType(e.target.value as typeof newMissionType)}
                      className="rounded bg-[#111827] border border-slate-700 px-2 py-1.5 flex-1"
                    >
                      <option value="trading_volume">trading_volume</option>
                      <option value="invite_referral">invite_referral</option>
                      <option value="share_app">share_app</option>
                    </select>
                    <select
                      value={newMissionPeriod}
                      onChange={(e) => setNewMissionPeriod(e.target.value as typeof newMissionPeriod)}
                      className="rounded bg-[#111827] border border-slate-700 px-2 py-1.5"
                    >
                      <option value="weekly">weekly</option>
                      <option value="monthly">monthly</option>
                      <option value="once">once</option>
                    </select>
                  </div>
                  <input
                    required
                    placeholder="Target"
                    value={newMissionTarget}
                    onChange={(e) => setNewMissionTarget(e.target.value)}
                    className="rounded bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                  />
                  <input
                    required
                    type="number"
                    placeholder="Points"
                    value={newMissionPoints}
                    onChange={(e) => setNewMissionPoints(e.target.value)}
                    className="rounded bg-[#111827] border border-slate-700 px-2.5 py-1.5 font-mono-num"
                  />
                  <button type="submit" className="sm:col-span-2 rounded bg-[#D4AF37] text-[#080D15] font-bold py-1.5">
                    + Add Mission
                  </button>
                </form>
              </div>

              {/* Reward Store Config */}
              <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Gift className="w-4 h-4 text-[#D4AF37]" />
                  <h3 className="text-sm font-bold text-[#F8FAFC]">Reward Store Items (Stock & Tier Gate)</h3>
                </div>
                <div className="space-y-2">
                  {gamificationData.storeItems.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-lg bg-[#080D15] border border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-[180px] flex-1">
                        <div className="font-bold text-[#F8FAFC]">{item.titleId}</div>
                        <div className="text-[11px] text-[#94A3B8] font-mono-num">
                          {item.code} · {item.rewardType} · {item.category}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          id={`store-cost-${item.id}`}
                          type="number"
                          defaultValue={item.pointsCost}
                          className="w-20 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                          title="Points Cost"
                        />
                        <input
                          id={`store-val-${item.id}`}
                          defaultValue={item.valueNumeric}
                          className="w-20 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                          title="Value (% or USD)"
                        />
                        <input
                          id={`store-days-${item.id}`}
                          type="number"
                          defaultValue={item.durationDays}
                          className="w-16 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                          title="Duration Days"
                        />
                        <input
                          id={`store-stock-${item.id}`}
                          type="number"
                          placeholder="∞"
                          defaultValue={item.stockRemaining ?? ''}
                          className="w-16 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                          title="Stock Remaining (blank = unlimited)"
                        />
                        <select
                          id={`store-tier-${item.id}`}
                          defaultValue={item.minMembershipTier || 'bronze'}
                          className="rounded bg-[#111827] border border-slate-700 px-2 py-1"
                          title="Min Tier"
                        >
                          <option value="bronze">bronze</option>
                          <option value="silver">silver</option>
                          <option value="gold">gold</option>
                          <option value="platinum">platinum</option>
                          <option value="diamond">diamond</option>
                        </select>
                        <label className="inline-flex items-center gap-1">
                          <input id={`store-active-${item.id}`} type="checkbox" defaultChecked={item.isActive} className="accent-[#D4AF37]" />
                          <span>Active</span>
                        </label>
                        <button
                          onClick={async () => {
                            const pointsCost = Number((document.getElementById(`store-cost-${item.id}`) as HTMLInputElement).value);
                            const valueNumeric = (document.getElementById(`store-val-${item.id}`) as HTMLInputElement).value;
                            const durationDays = Number((document.getElementById(`store-days-${item.id}`) as HTMLInputElement).value);
                            const stockRaw = (document.getElementById(`store-stock-${item.id}`) as HTMLInputElement).value.trim();
                            const stockRemaining = stockRaw === '' ? null : Number(stockRaw);
                            const minMembershipTier = (document.getElementById(`store-tier-${item.id}`) as HTMLSelectElement).value;
                            const isActive = (document.getElementById(`store-active-${item.id}`) as HTMLInputElement).checked;
                            await apiRequest(`/api/admin/reward-store/${item.id}`, {
                              method: 'PATCH',
                              authMode: 'admin',
                              body: JSON.stringify({
                                pointsCost,
                                valueNumeric,
                                durationDays,
                                stockRemaining,
                                minMembershipTier,
                                isActive,
                              }),
                            });
                            setActionMsg(`Store item ${item.code} updated`);
                            loadSectionData('gamification');
                          }}
                          className="px-2.5 py-1 rounded bg-[#D4AF37] text-[#080D15] font-bold"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Claim & Redemption Logs */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-2">
                  <h3 className="text-sm font-bold text-[#F8FAFC]">Recent Store Redemptions & Refunds</h3>
                  {gamificationData.redemptions.length === 0 ? (
                    <p className="text-[#94A3B8]">No reward redemptions yet.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-64 overflow-y-auto">
                      {gamificationData.redemptions.map((r) => (
                        <div key={r.id} className="flex items-center justify-between border-t border-slate-800 pt-1.5 font-mono-num gap-2">
                          <span className="truncate">
                            #{r.id} · U#{r.userId} · {r.rewardType} ({r.valueNumeric})
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[#D4AF37]">
                              -{r.pointsSpent} pts · {r.status}
                            </span>
                            {r.status !== 'refunded' && r.status !== 'cancelled' && (
                              <button
                                onClick={async () => {
                                  await apiRequest(`/api/admin/reward-redemptions/${r.id}/refund`, {
                                    method: 'POST',
                                    authMode: 'admin',
                                    body: JSON.stringify({ reason: 'Refunded by administrator' }),
                                  });
                                  setActionMsg(`Redemption #${r.id} refunded (${r.pointsSpent} pts restored)`);
                                  loadSectionData('gamification');
                                }}
                                className="px-2 py-0.5 rounded bg-[#EF4444]/20 text-[#EF4444] inline-flex items-center gap-1"
                              >
                                <RotateCcw className="w-3 h-3" /> Refund
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-2">
                  <h3 className="text-sm font-bold text-[#F8FAFC]">Reward Points Claim Log</h3>
                  {gamificationData.pointTransactions.length === 0 ? (
                    <p className="text-[#94A3B8]">No point transactions yet.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-64 overflow-y-auto">
                      {gamificationData.pointTransactions.map((tx) => (
                        <div key={tx.id} className="flex justify-between border-t border-slate-800 pt-1.5 gap-2">
                          <span className="truncate text-[#94A3B8]">
                            #{tx.userId} · {tx.description}
                          </span>
                          <span className={`font-mono-num shrink-0 ${tx.direction === 'credit' ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
                            {tx.direction === 'credit' ? '+' : '-'}
                            {tx.points} pts
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* QUANT SIGNAL ENGINE & BACKTESTER */}
          {section === 'signals_engine' && <SignalBacktestAdmin onNotify={setActionMsg} />}

          {/* AI ORCHESTRATION, TELEGRAM COMMUNITIES & SYSTEM MONITOR */}
          {section === 'ai_monitoring' && <AiCommunityMonitorAdmin onNotify={setActionMsg} />}

          {/* BROKERS */}
          {section === 'brokers' && brokersData && (
            <div className="space-y-6">
              {brokersData.brokers.map((b) => (
                <div key={b.id} className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold">{b.name}</span>
                    <span className="font-mono-num text-[#D4AF37]">{b.code}</span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      defaultValue={b.ibLink}
                      placeholder="Configure IB Registration Link..."
                      id={`ib-link-${b.id}`}
                      className="flex-1 rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2 text-xs text-[#F8FAFC]"
                    />
                    <button
                      onClick={async () => {
                        const input = document.getElementById(`ib-link-${b.id}`) as HTMLInputElement;
                        await apiRequest(`/api/admin/brokers/${b.id}`, {
                          method: 'PATCH',
                          authMode: 'admin',
                          body: JSON.stringify({ ibLink: input.value }),
                        });
                        setActionMsg(`Updated IB link for ${b.name}`);
                      }}
                      className="px-4 py-2 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold"
                    >
                      Save Link
                    </button>
                  </div>
                </div>
              ))}

              {/* Dual-Scheme Commission Matrix & Member Payout Cap Editor */}
              {rebateDraft && (
                <div className="rounded-xl bg-[#17212F] border border-[#D4AF37]/35 p-5 space-y-5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-[#F8FAFC]">
                        Konfigurasi Skema Komisi Broker & Batas Cashback Member
                      </h3>
                      <p className="text-[#94A3B8] mt-0.5">
                        Atur rate per simbol saat level mitra naik, bagian spread %, serta batas payout agar cashback (termasuk VIP & Booster) tidak melebihi komisi partner.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={savingRebateConfig}
                      onClick={async () => {
                        setSavingRebateConfig(true);
                        try {
                          const res = await apiRequest<{ rebateConfig: RebateSystemConfig }>(
                            '/api/admin/rebate-config',
                            {
                              method: 'PUT',
                              authMode: 'admin',
                              body: JSON.stringify({
                                baseMemberSharePct: rebateDraft.baseMemberSharePct,
                                maxTotalPayoutPct: rebateDraft.maxTotalPayoutPct,
                                vipTiers:
                                  rebateDraft.vipTiers && rebateDraft.vipTiers.length > 0
                                    ? rebateDraft.vipTiers
                                    : DEFAULT_VIP_TIER_REBATE_RULES,
                                accounts: rebateDraft.accounts,
                              }),
                            }
                          );
                          setRebateDraft(res.rebateConfig);
                          setActionMsg(
                            `Konfigurasi komisi & batas payout (${res.rebateConfig.baseMemberSharePct}% / maks ${res.rebateConfig.maxTotalPayoutPct}%) tersimpan`
                          );
                        } catch (err) {
                          setActionMsg(
                            err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi komisi'
                          );
                        } finally {
                          setSavingRebateConfig(false);
                        }
                      }}
                      className="px-4 py-2.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold disabled:opacity-50"
                    >
                      {savingRebateConfig ? 'Saving...' : 'Save Commission Matrix'}
                    </button>
                  </div>

                  {/* Global Member Payout Bounds */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl bg-[#080D15] border border-slate-800 p-4">
                    <div>
                      <label className="block text-[11px] text-[#94A3B8] mb-1">
                        Base Member Cashback Share (% Bronze dari Komisi Mitra)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        step="1"
                        value={rebateDraft.baseMemberSharePct}
                        onChange={(e) => {
                          const nextBase = Math.min(100, Math.max(1, Number(e.target.value) || 1));
                          const currentTiers =
                            rebateDraft.vipTiers && rebateDraft.vipTiers.length > 0
                              ? rebateDraft.vipTiers
                              : DEFAULT_VIP_TIER_REBATE_RULES;
                          setRebateDraft({
                            ...rebateDraft,
                            baseMemberSharePct: nextBase,
                            vipTiers: currentTiers.map((t) =>
                              t.tier === 'bronze' ? { ...t, baseRebatePct: nextBase } : t
                            ),
                          });
                        }}
                        className="w-full rounded-lg bg-[#17212F] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#94A3B8] mb-1">
                        Max Total Payout Ceiling % (Batas Maks. Global Termasuk Booster, ≤ 100%)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        step="1"
                        value={rebateDraft.maxTotalPayoutPct}
                        onChange={(e) =>
                          setRebateDraft({
                            ...rebateDraft,
                            maxTotalPayoutPct: Math.min(100, Math.max(1, Number(e.target.value) || 1)),
                          })
                        }
                        className="w-full rounded-lg bg-[#17212F] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
                      />
                    </div>
                  </div>

                  {/* 5-Tier VIP Rebate & Safe Booster Cap Matrix */}
                  <div className="rounded-xl bg-[#080D15] border border-slate-800 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-bold text-[#F8FAFC]">
                          Aturan 5 Level VIP (Bronze–Diamond) & Batas Aman Cashback Booster
                        </h4>
                        <p className="text-[11px] text-[#94A3B8]">
                          Atur rebate dasar & batas maksimum total (termasuk Booster) per level agar tidak melebihi komisi partner.
                        </p>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                      {(rebateDraft.vipTiers && rebateDraft.vipTiers.length > 0
                        ? rebateDraft.vipTiers
                        : DEFAULT_VIP_TIER_REBATE_RULES
                      ).map((tierRule, tIdx, arr) => (
                        <div
                          key={tierRule.tier}
                          className="rounded-xl bg-[#111827] border border-slate-800 p-3 space-y-2.5"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-xs text-[#D4AF37]">
                              {tierRule.name}
                            </span>
                            <span className="text-[10px] font-mono-num uppercase text-[#94A3B8]">
                              {tierRule.tier}
                            </span>
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#94A3B8] mb-1">
                              Rebate Dasar (%)
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={100}
                              step="1"
                              value={tierRule.baseRebatePct}
                              onChange={(e) => {
                                const val = Math.min(100, Math.max(1, Number(e.target.value) || 1));
                                const nextTiers = arr.map((item, idx2) =>
                                  idx2 === tIdx
                                    ? {
                                        ...item,
                                        baseRebatePct: val,
                                        maxWithBoosterPct: Math.max(item.maxWithBoosterPct, val),
                                      }
                                    : item
                                );
                                setRebateDraft({
                                  ...rebateDraft,
                                  baseMemberSharePct:
                                    tierRule.tier === 'bronze' ? val : rebateDraft.baseMemberSharePct,
                                  vipTiers: nextTiers,
                                });
                              }}
                              className="w-full rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 font-mono-num text-[#F8FAFC]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#94A3B8] mb-1">
                              Maks. dengan Booster (%)
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={100}
                              step="1"
                              value={tierRule.maxWithBoosterPct}
                              onChange={(e) => {
                                const val = Math.min(100, Math.max(1, Number(e.target.value) || 1));
                                const nextTiers = arr.map((item, idx2) =>
                                  idx2 === tIdx ? { ...item, maxWithBoosterPct: val } : item
                                );
                                setRebateDraft({
                                  ...rebateDraft,
                                  vipTiers: nextTiers,
                                });
                              }}
                              className="w-full rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1.5 font-mono-num text-[#F8FAFC]"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Per Account Type & Symbol Rates */}
                  <div className="space-y-3">
                    {rebateDraft.accounts.map((acc, idx) => (
                      <div
                        key={`${acc.brokerCode}:${acc.accountTypeKey}`}
                        className="rounded-xl bg-[#080D15] border border-slate-800 p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <span className="uppercase font-mono-num px-2 py-0.5 rounded bg-[#17212F] text-[#D4AF37] font-bold">
                              {acc.brokerCode}
                            </span>
                            <span className="font-bold text-sm text-[#F8FAFC]">
                              {acc.accountTypeName}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-3">
                            <label className="flex items-center gap-1.5 text-[#94A3B8]">
                              <span>Default Scheme:</span>
                              <select
                                value={acc.defaultScheme}
                                onChange={(e) => {
                                  const next = [...rebateDraft.accounts];
                                  next[idx] = {
                                    ...acc,
                                    defaultScheme: e.target.value as CommissionScheme,
                                  };
                                  setRebateDraft({ ...rebateDraft, accounts: next });
                                }}
                                className="rounded-lg bg-[#17212F] border border-slate-700 px-2.5 py-1 text-xs text-[#F8FAFC]"
                              >
                                <option value="fixed_per_lot">Fixed $/Lot</option>
                                <option value="spread_share">Spread Share %</option>
                              </select>
                            </label>
                            <label className="flex items-center gap-1.5 text-[#94A3B8]">
                              <span>Spread Share %:</span>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step="1"
                                value={acc.partnerSpreadSharePct}
                                onChange={(e) => {
                                  const next = [...rebateDraft.accounts];
                                  next[idx] = {
                                    ...acc,
                                    partnerSpreadSharePct: Math.min(
                                      100,
                                      Math.max(0, Number(e.target.value) || 0)
                                    ),
                                  };
                                  setRebateDraft({ ...rebateDraft, accounts: next });
                                }}
                                className="w-20 rounded-lg bg-[#17212F] border border-slate-700 px-2 py-1 font-mono-num text-[#F8FAFC]"
                              />
                            </label>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5">
                          {(['XAUUSD', 'XAUUSDR', 'EURUSD', 'EURUSDR', 'GBPUSD', 'USDJPY'] as const).map(
                            (sym) => (
                              <div key={sym}>
                                <label className="block text-[10px] text-[#94A3B8] mb-1">
                                  {sym} ($/lot)
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  step="0.01"
                                  value={acc.fixedPartnerUsdPerLot[sym] ?? 0}
                                  onChange={(e) => {
                                    const next = [...rebateDraft.accounts];
                                    next[idx] = {
                                      ...acc,
                                      fixedPartnerUsdPerLot: {
                                        ...acc.fixedPartnerUsdPerLot,
                                        [sym]: Math.max(0, Number(e.target.value) || 0),
                                      },
                                    };
                                    setRebateDraft({ ...rebateDraft, accounts: next });
                                  }}
                                  className="w-full rounded-lg bg-[#17212F] border border-slate-700 px-2.5 py-1.5 font-mono-num text-[#F8FAFC]"
                                />
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TRADING ACCOUNTS */}
          {section === 'accounts' && (
            <div className="rounded-xl bg-[#17212F] border border-slate-800 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[#94A3B8]">
                  <tr>
                    <th className="p-3">Broker</th>
                    <th className="p-3">Account #</th>
                    <th className="p-3">Platform</th>
                    <th className="p-3">Status & Source</th>
                    <th className="p-3">Bukti / Catatan</th>
                    <th className="p-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {accountsList.map((a) => (
                    <tr key={a.id}>
                      <td className="p-3 font-semibold">{a.brokerName}</td>
                      <td className="p-3 font-mono-num">{a.accountNumber}</td>
                      <td className="p-3">{a.platform} · {a.accountTypeName}</td>
                      <td className="p-3">
                        <span className="uppercase text-[#D4AF37] font-bold">{a.status}</span>
                        {a.verificationSource && (
                          <div className="text-[10px] text-[#94A3B8]">{a.verificationSource}</div>
                        )}
                      </td>
                      <td className="p-3">
                        <input
                          value={ibProofMap[a.id] ?? a.verificationProof ?? ''}
                          onChange={(e) => setIbProofMap((p) => ({ ...p, [a.id]: e.target.value }))}
                          placeholder="Bukti IB / Alasan..."
                          className="rounded-lg bg-[#080D15] border border-slate-700 px-2.5 py-1 text-xs text-[#F8FAFC] w-48"
                        />
                      </td>
                      <td className="p-3 flex gap-2">
                        <button
                          onClick={async () => {
                            const proof = (ibProofMap[a.id] ?? a.verificationProof ?? '').trim();
                            if (!proof) {
                              setActionMsg(`Isi bukti valid atau catatan verifikasi untuk akun #${a.accountNumber}`);
                              return;
                            }
                            try {
                              await apiRequest(`/api/admin/trading-accounts/${a.id}/verify-ib`, {
                                method: 'POST',
                                authMode: 'admin',
                                body: JSON.stringify({
                                  status: 'verified',
                                  verificationSource: 'admin_manual',
                                  partnerNetworkVerified: true,
                                  verificationProof: proof,
                                  note: `Verified by Admin (${proof})`,
                                }),
                              });
                              setActionMsg(`Akun #${a.accountNumber} terverifikasi.`);
                              loadSectionData('accounts');
                            } catch (err) {
                              setActionMsg(err instanceof Error ? err.message : 'Gagal verifikasi');
                            }
                          }}
                          className="px-2.5 py-1 rounded bg-[#10B981]/20 text-[#10B981] font-semibold"
                        >
                          Verify
                        </button>
                        <button
                          onClick={async () => {
                            const reason = (ibProofMap[a.id] ?? '').trim() || 'Account not found under partner network';
                            await apiRequest(`/api/admin/trading-accounts/${a.id}/verify-ib`, {
                              method: 'POST',
                              authMode: 'admin',
                              body: JSON.stringify({
                                status: 'rejected',
                                verificationSource: 'admin_manual',
                                partnerNetworkVerified: false,
                                note: reason,
                              }),
                            });
                            setActionMsg(`Akun #${a.accountNumber} ditolak.`);
                            loadSectionData('accounts');
                          }}
                          className="px-2.5 py-1 rounded bg-[#EF4444]/20 text-[#EF4444] font-semibold"
                        >
                          Reject
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* INTEGRATIONS & CSV/XLSX IMPORT WIZARD */}
          {section === 'integrations' && (
            <div className="space-y-6">
              {integrationsData && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {integrationsData.integrations.map((intg) => (
                    <div key={intg.brokerCode} className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-bold uppercase">{intg.brokerCode}</span>
                        <span className="font-mono-num text-[#D4AF37]">{intg.status}</span>
                      </div>
                      <p className="text-[#94A3B8]">{intg.lastError || 'Ready'}</p>
                      <button
                        onClick={async () => {
                          const r = await apiRequest<{ result: { message: string } }>(
                            `/api/admin/integrations/${intg.brokerCode}/sync`,
                            { method: 'POST', authMode: 'admin' }
                          );
                          setActionMsg(r.result.message);
                          loadSectionData('integrations');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#080D15] border border-slate-700 text-[#D4AF37] inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Run Sync Check</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* CSV / XLSX Report Import Wizard */}
              <div className="rounded-xl bg-[#17212F] border border-slate-800 p-5 space-y-4 text-xs">
                <h3 className="text-sm font-bold text-[#F8FAFC]">
                  CSV / XLSX Partner Report Reconciliation Import
                </h3>
                <div className="flex flex-wrap items-center gap-3">
                  <select
                    value={importBroker}
                    onChange={(e) => setImportBroker(e.target.value as 'hfm' | 'exness')}
                    className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2 text-xs"
                  >
                    <option value="hfm">HFM</option>
                    <option value="exness">Exness</option>
                  </select>
                  <input
                    type="file"
                    accept=".csv,.xlsx,.xls"
                    onChange={(e) => handleImportFile(e.target.files?.[0])}
                    className="text-xs text-[#94A3B8]"
                  />
                </div>

                {importPreview && (
                  <div className="space-y-3 pt-2 border-t border-slate-800">
                    <div className="text-[#94A3B8]">
                      File: {importFileName} · {importPreview.totalRows} rows detected. Map columns:
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {(
                        [
                          ['accountNumber', 'Account Number *'],
                          ['externalTxId', 'External TX ID *'],
                          ['volumeLots', 'Volume Lots *'],
                          ['commissionUsd', 'IB Commission USD *'],
                          ['symbol', 'Symbol'],
                          ['periodDate', 'Period Date'],
                        ] as const
                      ).map(([field, label]) => (
                        <div key={field}>
                          <label className="block text-[11px] text-[#94A3B8] mb-1">{label}</label>
                          <select
                            value={mapping[field]}
                            onChange={(e) => setMapping({ ...mapping, [field]: e.target.value })}
                            className="w-full rounded-lg bg-[#080D15] border border-slate-700 px-2 py-1.5"
                          >
                            <option value="">-- Select --</option>
                            {importPreview.headers.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                    <button
                      onClick={handleCommitImport}
                      className="px-4 py-2 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold"
                    >
                      Reconcile & Credit Cashback
                    </button>
                  </div>
                )}

                {importResult && (
                  <div className="rounded-lg bg-[#080D15] border border-slate-800 p-3 space-y-1">
                    <div className="font-bold text-[#D4AF37]">
                      Import {importResult.status}: {importResult.processedRows} processed, {importResult.skippedRows} duplicates skipped, {importResult.failedRows} failed
                    </div>
                    {importResult.errorReportJson.slice(0, 5).map((er, i) => (
                      <div key={i} className="text-[#EF4444]">
                        Row {er.row}: {er.error}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* WITHDRAWALS */}
          {section === 'withdrawals' && (
            <div className="rounded-xl bg-[#17212F] border border-slate-800 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[#94A3B8]">
                  <tr>
                    <th className="p-3">ID</th>
                    <th className="p-3">User</th>
                    <th className="p-3">Amount</th>
                    <th className="p-3">Destination</th>
                    <th className="p-3">Status</th>
                    <th className="p-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {withdrawalsList.map((w) => (
                    <tr key={w.id}>
                      <td className="p-3 font-mono-num">#{w.id}</td>
                      <td className="p-3">User #{w.userId}</td>
                      <td className="p-3 font-mono-num">
                        ${w.amountUsd} → {w.targetCurrency} {w.netTargetAmount}
                      </td>
                      <td className="p-3">
                        {w.payoutAccountSnapshot.paymentMethodName} · {w.payoutAccountSnapshot.accountNumber}
                      </td>
                      <td className="p-3 uppercase text-[#D4AF37]">{w.status}</td>
                      <td className="p-3 flex gap-2">
                        {!['completed', 'rejected', 'cancelled', 'failed'].includes(w.status) && (
                          <>
                            <button
                              onClick={async () => {
                                await apiRequest(`/api/admin/withdrawals/${w.id}/transition`, {
                                  method: 'POST',
                                  authMode: 'admin',
                                  body: JSON.stringify({
                                    toStatus: 'completed',
                                    txReference: `PAYOUT-${w.id}-${Date.now()}`,
                                    note: 'Completed by Finance Admin',
                                  }),
                                });
                                loadSectionData('withdrawals');
                              }}
                              className="px-2.5 py-1 rounded bg-[#10B981]/20 text-[#10B981] font-semibold"
                            >
                              Complete
                            </button>
                            <button
                              onClick={async () => {
                                await apiRequest(`/api/admin/withdrawals/${w.id}/transition`, {
                                  method: 'POST',
                                  authMode: 'admin',
                                  body: JSON.stringify({
                                    toStatus: 'rejected',
                                    note: 'Rejected by Finance review',
                                  }),
                                });
                                loadSectionData('withdrawals');
                              }}
                              className="px-2.5 py-1 rounded bg-[#EF4444]/20 text-[#EF4444] font-semibold"
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* LEDGER & EXPORTS */}
          {section === 'ledger' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex gap-2">
                  <button
                    onClick={() => handleExportReport('csv')}
                    className="px-3.5 py-2 rounded-lg bg-[#17212F] border border-slate-700 text-xs text-[#D4AF37] flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" /> Export CSV
                  </button>
                  <button
                    onClick={() => handleExportReport('xlsx')}
                    className="px-3.5 py-2 rounded-lg bg-[#17212F] border border-slate-700 text-xs text-[#D4AF37] flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" /> Export Excel
                  </button>
                </div>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiRequest('/api/admin/ledger/adjust', {
                    method: 'POST',
                    authMode: 'admin',
                    body: JSON.stringify({
                      userId: Number(adjUserId),
                      direction: adjDir,
                      amountUsd: adjAmount,
                      reason: adjReason,
                    }),
                  });
                  setActionMsg('Audited ledger adjustment applied');
                  setAdjAmount('');
                  setAdjReason('');
                  loadSectionData('ledger');
                }}
                className="rounded-xl bg-[#17212F] border border-slate-800 p-4 grid grid-cols-1 sm:grid-cols-5 gap-2.5 text-xs"
              >
                <input
                  type="number"
                  required
                  placeholder="User ID"
                  value={adjUserId}
                  onChange={(e) => setAdjUserId(e.target.value)}
                  className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2"
                />
                <select
                  value={adjDir}
                  onChange={(e) => setAdjDir(e.target.value as 'credit' | 'debit')}
                  className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2"
                >
                  <option value="credit">Credit (+)</option>
                  <option value="debit">Debit (-)</option>
                </select>
                <input
                  type="number"
                  step="0.01"
                  required
                  placeholder="Amount USD"
                  value={adjAmount}
                  onChange={(e) => setAdjAmount(e.target.value)}
                  className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2"
                />
                <input
                  type="text"
                  required
                  placeholder="Audit Reason (min 5 chars)"
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2"
                />
                <button type="submit" className="rounded-lg bg-[#D4AF37] text-[#080D15] font-bold py-2">
                  Apply Adjustment
                </button>
              </form>

              <div className="rounded-xl bg-[#17212F] border border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-[#94A3B8]">
                    <tr>
                      <th className="p-3">ID</th>
                      <th className="p-3">User</th>
                      <th className="p-3">Category</th>
                      <th className="p-3">Amount</th>
                      <th className="p-3">Description</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {ledgerList.map((e) => (
                      <tr key={e.id}>
                        <td className="p-3 font-mono-num">#{e.id}</td>
                        <td className="p-3">#{e.userId}</td>
                        <td className="p-3">{e.category}</td>
                        <td className={`p-3 font-mono-num ${e.direction === 'credit' ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
                          {e.direction === 'credit' ? '+' : '-'}${e.amountUsd}
                        </td>
                        <td className="p-3 text-[#94A3B8]">{e.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SIGNALS & CMS */}
          {section === 'content' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiRequest('/api/admin/signals', {
                    method: 'POST',
                    authMode: 'admin',
                    body: JSON.stringify({
                      instrument: sigInstrument,
                      direction: sigDir,
                      timeframe: sigTimeframe,
                      entryRange: sigEntry,
                      stopLoss: sigSl,
                      tp1: sigTp1,
                      analysis: sigAnalysis,
                      vipOnly: sigVipOnly,
                    }),
                  });
                  setActionMsg('Trading signal published');
                  setSigEntry('');
                  setSigSl('');
                  setSigTp1('');
                  setSigAnalysis('');
                  setSigVipOnly(false);
                }}
                className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3"
              >
                <h3 className="text-sm font-bold text-[#F8FAFC]">Publish Trading Signal</h3>
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={sigInstrument}
                    onChange={(e) => setSigInstrument(e.target.value)}
                    className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2"
                  >
                    <option value="XAU/USD">XAU/USD</option>
                    <option value="BTC/USD">BTC/USD</option>
                  </select>
                  <select
                    value={sigDir}
                    onChange={(e) => setSigDir(e.target.value as 'BUY' | 'SELL')}
                    className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2"
                  >
                    <option value="BUY">BUY</option>
                    <option value="SELL">SELL</option>
                  </select>
                  <select
                    value={sigTimeframe}
                    onChange={(e) => setSigTimeframe(e.target.value as 'M5' | 'M15' | 'M30' | 'H1')}
                    className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2"
                  >
                    <option value="M5">M5</option>
                    <option value="M15">M15</option>
                    <option value="M30">M30</option>
                    <option value="H1">H1</option>
                  </select>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input required value={sigEntry} onChange={(e) => setSigEntry(e.target.value)} placeholder="Entry Range" className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2" />
                  <input required value={sigSl} onChange={(e) => setSigSl(e.target.value)} placeholder="Stop Loss" className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2" />
                  <input required value={sigTp1} onChange={(e) => setSigTp1(e.target.value)} placeholder="TP 1" className="rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2" />
                </div>
                <textarea required rows={3} value={sigAnalysis} onChange={(e) => setSigAnalysis(e.target.value)} placeholder="Technical Analysis..." className="w-full rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2" />
                <label className="flex items-center gap-2 text-xs text-[#D4AF37] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sigVipOnly}
                    onChange={(e) => setSigVipOnly(e.target.checked)}
                    className="accent-[#D4AF37]"
                  />
                  <span>Sinyal AI VIP Eksklusif (Gold/Platinum atau Voucher VIP)</span>
                </label>
                <button type="submit" className="w-full py-2.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold">
                  Publish Analysis
                </button>
              </form>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await apiRequest('/api/admin/announcements', {
                    method: 'POST',
                    authMode: 'admin',
                    body: JSON.stringify({ title: annTitle, body: annBody }),
                  });
                  setActionMsg('Announcement published to all users');
                  setAnnTitle('');
                  setAnnBody('');
                }}
                className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3"
              >
                <h3 className="text-sm font-bold text-[#F8FAFC]">Broadcast Announcement</h3>
                <input required value={annTitle} onChange={(e) => setAnnTitle(e.target.value)} placeholder="Announcement Title" className="w-full rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2" />
                <textarea required rows={5} value={annBody} onChange={(e) => setAnnBody(e.target.value)} placeholder="Message body..." className="w-full rounded-lg bg-[#080D15] border border-slate-700 px-3 py-2" />
                <button type="submit" className="w-full py-2.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold">
                  Publish Announcement
                </button>
              </form>
            </div>
          )}

          {/* SUPPORT DESK */}
          {section === 'support' && ticketsData && (
            <div className="space-y-3">
              {ticketsData.tickets.length === 0 ? (
                <div className="rounded-xl bg-[#17212F] border border-slate-800 p-8 text-center text-xs text-[#94A3B8]">
                  No support tickets submitted yet.
                </div>
              ) : (
                ticketsData.tickets.map((t) => (
                  <div key={t.id} className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="font-bold">#{t.id} · {t.subject} (User #{t.userId})</span>
                      <span className="uppercase text-[#D4AF37]">{t.status}</span>
                    </div>
                    <div className="flex gap-2">
                      <input id={`reply-${t.id}`} placeholder="Reply to trader..." className="flex-1 rounded-lg bg-[#080D15] border border-slate-700 px-3 py-1.5" />
                      <button
                        onClick={async () => {
                          const el = document.getElementById(`reply-${t.id}`) as HTMLInputElement;
                          if (!el.value) return;
                          await apiRequest(`/api/admin/support/tickets/${t.id}/reply`, {
                            method: 'POST',
                            authMode: 'admin',
                            body: JSON.stringify({ message: el.value, status: 'waiting_for_user' }),
                          });
                          el.value = '';
                          loadSectionData('support');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold"
                      >
                        Send Reply
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* AUDIT & SETTINGS */}
          {section === 'audit' && (
            <div className="space-y-6">
              {settingsData && (
                <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3 text-xs">
                  <h3 className="text-sm font-bold">Environment Integration Flags</h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {Object.entries(settingsData.integrationFlags).map(([k, v]) => (
                      <div key={k} className="p-2.5 rounded-lg bg-[#080D15] border border-slate-800">
                        <div className="text-[#94A3B8] truncate">{k}</div>
                        <div className={v ? 'text-[#10B981] font-bold' : 'text-[#D4AF37] font-bold'}>
                          {v ? 'CONFIGURED' : 'DISABLED / UNSET'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-xl bg-[#17212F] border border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-[#94A3B8]">
                    <tr>
                      <th className="p-3">Time</th>
                      <th className="p-3">Actor</th>
                      <th className="p-3">Action</th>
                      <th className="p-3">Resource</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {auditList.map((l) => (
                      <tr key={l.id}>
                        <td className="p-3 text-[#94A3B8]">{new Date(l.createdAt).toLocaleString()}</td>
                        <td className="p-3 font-mono-num">{l.actorType}:{l.actorId}</td>
                        <td className="p-3 font-semibold text-[#D4AF37]">{l.action}</td>
                        <td className="p-3">{l.resourceType} #{l.resourceId}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex lg:hidden">
          <div className="w-64 bg-[#111827] h-full p-4 space-y-4">
            <div className="flex items-center justify-between">
              <span className="font-bold text-sm">Juragan FX Admin</span>
              <button onClick={() => setMobileMenuOpen(false)}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    setSection(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-medium ${
                    section === item.id ? 'bg-[#D4AF37] text-[#080D15] font-bold' : 'text-[#94A3B8]'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
