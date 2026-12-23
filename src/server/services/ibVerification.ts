import crypto from 'node:crypto';
import { buildExnessSignedHeaders } from './brokers/exnessSigning.ts';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  appSettings,
  auditLogs,
  brokerAccountTypes,
  brokerClients,
  brokers,
  membershipHistory,
  memberships,
  notifications,
  tradingAccounts,
  users,
  vipUpgradeOrders,
  wallets,
} from '../../db/schema.ts';
import {
  DEFAULT_FEATURE_GATES_CONFIG,
  FEATURE_GATES_SETTINGS_KEY,
  FeatureGateKey,
  FeatureGatesConfig,
  IbVerificationStatus,
  MembershipTierSlug,
  STRICT_FINANCIAL_GATES,
  VIP_SUPER_ADMIN_BYPASS_GATES,
  computeTierLotShortfall,
  getTierRank,
  normalizeMembershipTier,
  sanitizeFeatureGatesConfig,
  tierMeetsMin,
} from '../../lib/featureGates.ts';
import { formatDec } from '../utils/decimal.ts';
import { DbOrTx, LedgerError, adminAdjustWalletBalanceTx, ensureWalletTx } from './ledger.ts';
import { getUserEffectiveTier, getUserTradingMetrics, syncUserVipTier } from './gamification.ts';
import { dispatchTelegramNotification } from './telegram.ts';

let socketEvictorFn: ((userId: number, reason: string) => void) | null = null;

export function registerVipSocketEvictor(fn: (userId: number, reason: string) => void) {
  socketEvictorFn = fn;
}

export function evictUserVipSockets(userId: number, reason: string) {
  try {
    socketEvictorFn?.(userId, reason);
  } catch (err) {
    console.error('Failed evicting VIP sockets:', err);
  }
}

export async function getFeatureGatesConfig(
  dbConn: Pick<typeof db, 'select'> = db
): Promise<FeatureGatesConfig> {
  const rows = await dbConn
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, FEATURE_GATES_SETTINGS_KEY));

  if (rows.length === 0) {
    return DEFAULT_FEATURE_GATES_CONFIG;
  }
  try {
    return sanitizeFeatureGatesConfig(JSON.parse(rows[0].value));
  } catch {
    return DEFAULT_FEATURE_GATES_CONFIG;
  }
}

export async function saveFeatureGatesConfig(
  input: unknown,
  adminId: number | null
): Promise<FeatureGatesConfig> {
  const sanitized = sanitizeFeatureGatesConfig(input);
  const payload: FeatureGatesConfig = {
    gates: sanitized.gates,
    updatedAt: new Date().toISOString(),
  };

  await db
    .insert(appSettings)
    .values({
      key: FEATURE_GATES_SETTINGS_KEY,
      value: JSON.stringify(payload),
      updatedByAdminId: adminId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: {
        value: JSON.stringify(payload),
        updatedByAdminId: adminId,
        updatedAt: new Date(),
      },
    });

  // Synchronize legacy membership flags so existing UI/queries remain consistent
  const allTiers = await db.select().from(memberships).where(eq(memberships.isActive, true));
  for (const tierRow of allTiers) {
    const tSlug = normalizeMembershipTier(tierRow.tier);
    if (tSlug === 'unverified') continue;
    const prevFeatures = (tierRow.featuresJson || {}) as Record<string, boolean>;
    const updatedFeatures = {
      ...prevFeatures,
      selectedSignals: tierMeetsMin(tSlug, payload.gates.signals_basic.minTier),
      premiumSignals: tierMeetsMin(tSlug, payload.gates.signals_vip.minTier),
      marketScanner: tierMeetsMin(tSlug, payload.gates.market_scanner.minTier),
      aiAnalysis: tierMeetsMin(tSlug, payload.gates.ai_outlook.minTier),
      smartJournal: tierMeetsMin(tSlug, payload.gates.trading_journal.minTier),
      riskMonitor: tierMeetsMin(tSlug, payload.gates.risk_guardian.minTier),
      vipCommunity: tierMeetsMin(tSlug, payload.gates.vip_community.minTier),
      exclusiveIndicators: tierMeetsMin(tSlug, payload.gates.exclusive_indicators.minTier),
      prioritySupport: tierMeetsMin(tSlug, payload.gates.priority_concierge.minTier),
    };
    await db
      .update(memberships)
      .set({
        vipSignalsAccess: tierMeetsMin(tSlug, payload.gates.signals_vip.minTier),
        featuresJson: updatedFeatures,
      })
      .where(eq(memberships.id, tierRow.id));
  }

  await db.insert(auditLogs).values({
    actorType: adminId ? 'admin' : 'system',
    actorId: String(adminId ?? 'system'),
    action: 'feature_gates_updated',
    resourceType: 'app_settings',
    resourceId: FEATURE_GATES_SETTINGS_KEY,
    detailsJson: {
      gates: Object.fromEntries(
        Object.entries(payload.gates).map(([k, v]) => [k, v.minTier])
      ),
    },
  });

  return payload;
}

export async function isUserIbVerified(
  dbConn: DbOrTx,
  userId: number
): Promise<{
  user: typeof users.$inferSelect | null;
  ibVerified: boolean;
  ibStatus: IbVerificationStatus;
  verifiedAccountsCount: number;
  hasEarnedBalance: boolean;
  availableBalanceUsd: number;
  reservedBalanceUsd: number;
  pendingBalanceUsd: number;
}> {
  const [user] = await dbConn.select().from(users).where(eq(users.id, userId));
  if (!user) {
    return {
      user: null,
      ibVerified: false,
      ibStatus: 'unverified',
      verifiedAccountsCount: 0,
      hasEarnedBalance: false,
      availableBalanceUsd: 0,
      reservedBalanceUsd: 0,
      pendingBalanceUsd: 0,
    };
  }

  const accts = await dbConn
    .select()
    .from(tradingAccounts)
    .where(eq(tradingAccounts.userId, userId));

  const verifiedAccountsCount = accts.filter(
    (a) => a.status === 'verified' && a.partnerNetworkVerified === true
  ).length;

  const [wallet] = await dbConn.select().from(wallets).where(eq(wallets.userId, userId));
  const availableBalanceUsd = Number(wallet?.availableBalance || 0);
  const reservedBalanceUsd = Number(wallet?.reservedBalance || 0);
  const pendingBalanceUsd = Number(wallet?.pendingBalance || 0);
  const hasEarnedBalance = availableBalanceUsd > 0 || reservedBalanceUsd > 0 || pendingBalanceUsd > 0;

  let derivedStatus: IbVerificationStatus = 'unverified';
  if (verifiedAccountsCount > 0) {
    derivedStatus = 'verified';
  } else if (accts.some((a) => a.status === 'pending')) {
    derivedStatus = 'pending';
  } else if (user.ibStatus === 'revoked' || accts.some((a) => a.status === 'revoked')) {
    derivedStatus = 'revoked';
  } else if (user.ibStatus === 'rejected' || accts.some((a) => a.status === 'rejected')) {
    derivedStatus = 'rejected';
  }

  const ibVerified = user.ibStatus === 'verified' && verifiedAccountsCount > 0;

  return {
    user,
    ibVerified,
    ibStatus: ibVerified ? 'verified' : derivedStatus,
    verifiedAccountsCount,
    hasEarnedBalance,
    availableBalanceUsd,
    reservedBalanceUsd,
    pendingBalanceUsd,
  };
}

export interface FeatureGateStatusDto {
  key: FeatureGateKey;
  allowed: boolean;
  reason: 'ok' | 'ib_unverified' | 'membership_inactive' | 'membership_expired' | 'tier_insufficient';
  labelId: string;
  labelEn: string;
  descriptionId: string;
  descriptionEn: string;
  minTier: MembershipTierSlug;
  minTierName: string;
  currentTier: string;
  currentLots: number;
  requiredLots: number;
  missingLots: number;
  progressPct: number;
  benefits: string[];
}

export async function getUserFeatureAccessSnapshot(
  dbConn: DbOrTx,
  userId: number
) {
  const [ibState, gatesConfig, allTiers, metrics, effective] = await Promise.all([
    isUserIbVerified(dbConn, userId),
    getFeatureGatesConfig(dbConn),
    dbConn.select().from(memberships).where(eq(memberships.isActive, true)).orderBy(asc(memberships.rank)),
    getUserTradingMetrics(dbConn, userId),
    getUserEffectiveTier(dbConn, userId),
  ]);

  const isVipSuperAdmin = Boolean(effective.isVipSuperAdmin);
  const brokerConnected = ibState.verifiedAccountsCount > 0;
  const hasActiveMembership = Boolean(effective.hasActiveMembership || isVipSuperAdmin);
  const membershipStatus: 'active' | 'inactive' | 'expired' = isVipSuperAdmin || hasActiveMembership
    ? 'active'
    : effective.membershipStatus;

  const userTierRow = hasActiveMembership
    ? effective.membership || allTiers.find((t) => t.id === ibState.user?.membershipId) || (ibState.ibVerified ? allTiers[0] : null)
    : null;

  const currentTierSlug = hasActiveMembership
    ? normalizeMembershipTier(effective.tier || userTierRow?.tier || (isVipSuperAdmin ? 'diamond' : 'bronze'))
    : 'unverified';
  const currentRank = isVipSuperAdmin
    ? Math.max(5, effective.rank || getTierRank('diamond'))
    : hasActiveMembership
    ? Math.max(1, effective.rank || getTierRank(currentTierSlug))
    : 0;

  const tierMap = new Map(allTiers.map((t) => [normalizeMembershipTier(t.tier), t]));
  const gates = {} as Record<FeatureGateKey, FeatureGateStatusDto>;

  for (const key of Object.keys(gatesConfig.gates) as FeatureGateKey[]) {
    const rule = gatesConfig.gates[key];
    const reqTierRow = tierMap.get(rule.minTier);
    const reqRank = getTierRank(rule.minTier);
    const requiredLots = Number(reqTierRow?.minVolumeLots ?? 0);
    const lotStats = computeTierLotShortfall(metrics.verifiedLotsNum, requiredLots);
    const brokerRequired = STRICT_FINANCIAL_GATES.has(key);

    let allowed = false;
    let reason: FeatureGateStatusDto['reason'] = brokerRequired ? 'ib_unverified' : 'membership_inactive';
    if (isVipSuperAdmin && VIP_SUPER_ADMIN_BYPASS_GATES.has(key)) {
      // Super admin bypass grants full VIP & intelligence features without weakening financial gates
      allowed = true;
      reason = 'ok';
    } else if (brokerRequired) {
      if (!ibState.ibVerified) {
        allowed = false;
        reason = 'ib_unverified';
      } else if (currentRank >= reqRank) {
        allowed = true;
        reason = 'ok';
      } else {
        allowed = false;
        reason = 'tier_insufficient';
      }
    } else if (!hasActiveMembership || currentRank === 0) {
      allowed = false;
      reason = membershipStatus === 'expired' ? 'membership_expired' : 'membership_inactive';
    } else if (currentRank >= reqRank) {
      allowed = true;
      reason = 'ok';
    } else if (
      key === 'signals_vip' &&
      effective.features.premiumSignals &&
      reqRank <= getTierRank('gold')
    ) {
      allowed = true;
      reason = 'ok';
    } else if (
      key === 'trading_journal' &&
      effective.features.smartJournal &&
      reqRank <= getTierRank('platinum')
    ) {
      allowed = true;
      reason = 'ok';
    } else {
      allowed = false;
      reason = 'tier_insufficient';
    }

    gates[key] = {
      key,
      allowed,
      reason,
      labelId: rule.labelId,
      labelEn: rule.labelEn,
      descriptionId: rule.descriptionId,
      descriptionEn: rule.descriptionEn,
      minTier: rule.minTier,
      minTierName: reqTierRow?.name || rule.minTier.toUpperCase(),
      currentTier: currentTierSlug,
      currentLots: lotStats.currentLots,
      requiredLots: lotStats.requiredLots,
      missingLots: lotStats.missingLots,
      progressPct: isVipSuperAdmin && VIP_SUPER_ADMIN_BYPASS_GATES.has(key) ? 100 : lotStats.progressPct,
      benefits: Array.isArray(reqTierRow?.benefitsJson) ? reqTierRow!.benefitsJson : [],
    };
  }

  return {
    ibVerified: ibState.ibVerified,
    brokerConnected,
    hasActiveMembership,
    membershipStatus,
    membershipExpiresAt: ibState.user?.membershipExpiresAt
      ? ibState.user.membershipExpiresAt.toISOString()
      : null,
    isVipSuperAdmin,
    ibStatus: ibState.ibStatus,
    ibStatusReason: ibState.user?.ibStatusReason || null,
    ibVerifiedAt: ibState.user?.ibVerifiedAt ? ibState.user.ibVerifiedAt.toISOString() : null,
    verifiedAccountsCount: ibState.verifiedAccountsCount,
    hasEarnedBalance: ibState.hasEarnedBalance,
    availableBalanceUsd: ibState.availableBalanceUsd,
    reservedBalanceUsd: ibState.reservedBalanceUsd,
    currentTier: currentTierSlug,
    currentRank,
    aiDailyQuota: isVipSuperAdmin
      ? Math.max(999, effective.aiDailyQuota || 999)
      : hasActiveMembership
      ? Math.max(1, userTierRow?.aiDailyQuota ?? effective.aiDailyQuota ?? 5)
      : 0,
    verifiedLots: metrics.verifiedLotsNum,
    gates,
    featureGatesConfig: gatesConfig,
  };
}

// Brokers whose IB verification is paused until a Partner API is
// connected. HFM has no Partner API integration yet (CSV import only), so
// no affiliation claim can be checked; verification stays blocked rather
// than approved on manual say-so alone. Remove 'hfm' here once the HFM
// Partner API is found and connected.
const IB_VERIFICATION_BLOCKED_BROKER_CODES = new Set(['hfm']);

function getIbVerificationBlockedReason(brokerCode?: string | null): string | null {
  if (brokerCode && IB_VERIFICATION_BLOCKED_BROKER_CODES.has(brokerCode.toLowerCase())) {
    return 'Verifikasi IB HFM ditutup sementara karena API broker belum terhubung. Akun HFM belum dapat diverifikasi sampai API HFM ditemukan dan dihubungkan.';
  }
  return null;
}

export async function checkAccountUnderAdminIb(params: {
  brokerId: number;
  brokerCode: string;
  accountNumber: string;
}): Promise<{
  affiliationStatus: 'under_ib' | 'not_under_ib' | 'api_unavailable';
  source: 'api' | 'none';
  externalClientId?: string;
  reason: string;
}> {
  const cleanAcct = params.accountNumber.trim();
  const [clientRecord] = await db
    .select()
    .from(brokerClients)
    .where(
      and(
        eq(brokerClients.brokerId, params.brokerId),
        eq(brokerClients.accountNumber, cleanAcct)
      )
    );

  // A cached partner-client row is only trusted while fresh: rows older
  // than 7 days fall through to the live API check below instead of
  // keeping a possibly detached account verified forever.
  const recordFresh =
    clientRecord && Date.now() - new Date(clientRecord.syncedAt).getTime() < 7 * 24 * 3600 * 1000;
  if (clientRecord && recordFresh) {
    const raw = (clientRecord.rawPayload || {}) as Record<string, unknown>;
    const rawStatus = String(
      raw.status || raw.ib_status || raw.client_status || raw.partner_status || ''
    ).toLowerCase();
    // A LEFT/detached/revoked status means the client changed IB: the
    // trader must switch IB back via the Juragan FX IB link and resubmit.
    // Anything else (never under the IB) keeps the generic reason.
    const isLeftStatus =
      rawStatus === 'detached' || rawStatus === 'revoked' || rawStatus === 'left';
    if (
      raw.under_ib === false ||
      raw.affiliated === false ||
      isLeftStatus ||
      rawStatus === 'not_under_ib'
    ) {
      return {
        affiliationStatus: 'not_under_ib',
        source: 'api',
        externalClientId: clientRecord.externalClientId,
        reason: isLeftStatus
          ? 'Akun ini terdeteksi sudah keluar (LEFT) dari jaringan IB Admin Juragan FX — kemungkinan IB-nya sudah diganti. Silakan ganti IB kembali melalui link IB Juragan FX, lalu ajukan ulang akun ini.'
          : 'Data mitra broker menyatakan akun trading ini tidak berada di bawah jaringan IB Admin Juragan FX.',
      };
    }

    return {
      affiliationStatus: 'under_ib',
      source: 'api',
      externalClientId: clientRecord.externalClientId,
      reason: `Terverifikasi melalui data klien partner ${params.brokerCode.toUpperCase()} (${clientRecord.externalClientId}).`,
    };
  }

  // Attempt live Exness Partner API check if configured
  if (params.brokerCode.toLowerCase() === 'exness') {
    const apiKey = process.env.EXNESS_API_KEY?.trim() || '';
    const secretKey = process.env.EXNESS_SECRET_KEY?.trim() || '';
    const baseUrl = process.env.EXNESS_API_BASE_URL?.trim() || '';
    if (apiKey && secretKey && baseUrl) {
      try {
        const parsedUrl = new URL(baseUrl);
        if (parsedUrl.protocol === 'https:') {
          // Query the client ACCOUNTS report filtered to this exact
          // account number (the clients report has no account numbers
          // at all), then the clients report filtered to its client_uid
          // for the affiliation status. Never conclude from an
          // unfiltered page scan of the wrong report.
          const fetchJson = async (path: string) => {
            const res = await fetch(new URL(path, parsedUrl.origin).toString(), {
              method: 'GET',
              headers: buildExnessSignedHeaders(apiKey, secretKey, 'GET', path),
              signal: AbortSignal.timeout(8000),
            });
            if (!res.ok) return null;
            return (await res.json()) as { data?: Array<Record<string, unknown>>; clients?: Array<Record<string, unknown>> };
          };
          const acctPayload = await fetchJson(
            `/v1/partnership/reports/clients/accounts?client_account=${encodeURIComponent(cleanAcct)}&limit=100`
          );
          const acctRows = acctPayload
            ? Array.isArray(acctPayload.data)
              ? acctPayload.data
              : Array.isArray(acctPayload.clients)
              ? acctPayload.clients
              : []
            : [];
          const matched = acctRows.find(
            (item) => String(item.client_account || '').trim() === cleanAcct
          );
          if (matched) {
            const extId = String(matched.client_uid || matched.id || 'exness_api');
            let clientStatus = '';
            const clientPayload = extId
              ? await fetchJson(
                  `/v1/partnership/reports/clients?client_uid=${encodeURIComponent(extId)}&limit=100`
                )
              : null;
            const clientRows = clientPayload
              ? Array.isArray(clientPayload.data)
                ? clientPayload.data
                : Array.isArray(clientPayload.clients)
                ? clientPayload.clients
                : []
              : [];
            const clientRow = clientRows.find((item) => String(item.client_uid || item.id || '') === extId);
            if (clientRow) clientStatus = String(clientRow.client_status || clientRow.status || '').toLowerCase();
            const payload = { ...matched, client_status: clientStatus || null };
            await db
              .insert(brokerClients)
              .values({
                brokerId: params.brokerId,
                externalClientId: extId,
                accountNumber: cleanAcct,
                country: matched.client_country ? String(matched.client_country) : null,
                rawPayload: payload,
              })
              .onConflictDoUpdate({
                target: [brokerClients.brokerId, brokerClients.externalClientId, brokerClients.accountNumber],
                set: { rawPayload: payload, syncedAt: new Date() },
              });
            if (clientStatus === 'left' || clientStatus === 'detached' || clientStatus === 'revoked') {
              return {
                affiliationStatus: 'not_under_ib',
                source: 'api',
                externalClientId: extId,
                reason: 'Klien akun ini sudah tidak berada di bawah jaringan IB Admin (status LEFT) — kemungkinan IB-nya sudah diganti. Silakan ganti IB kembali melalui link IB Juragan FX, lalu ajukan ulang akun ini.',
              };
            }
            return {
              affiliationStatus: 'under_ib',
              source: 'api',
              externalClientId: extId,
              reason: `Terverifikasi langsung melalui Exness Partner API (${extId}).`,
            };
          }
          if (acctPayload) {
            return {
              affiliationStatus: 'not_under_ib',
              source: 'api',
              reason: 'Akun Exness tidak ditemukan pada daftar akun klien di bawah IB Admin.',
            };
          }
        }
      } catch {
        // Live API unavailable — fall back cleanly to manual admin verification queue
      }
    }
  }

  return {
    affiliationStatus: 'api_unavailable',
    source: 'none',
    reason: 'API partnership broker belum tersedia/terkonfigurasi. Pengajuan menunggu pemeriksaan manual Admin dengan bukti valid.',
  };
}

export async function syncUserIbAndMembershipStatus(
  tx: DbOrTx,
  userId: number,
  options?: { overrideReason?: string }
): Promise<{
  ibStatus: IbVerificationStatus;
  membershipTier: string | null;
  revokedOrCleared: boolean;
}> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  if (!user) throw new LedgerError('User not found', 404);

  const accts = await tx
    .select()
    .from(tradingAccounts)
    .where(eq(tradingAccounts.userId, userId))
    .orderBy(desc(tradingAccounts.updatedAt));

  const verifiedAccts = accts.filter((a) => a.status === 'verified' && a.partnerNetworkVerified);
  const pendingAccts = accts.filter((a) => a.status === 'pending');
  const revokedAccts = accts.filter((a) => a.status === 'revoked');
  const rejectedAccts = accts.filter((a) => a.status === 'rejected');

  let nextStatus: IbVerificationStatus = 'unverified';
  let statusReason: string | null = options?.overrideReason ?? null;

  if (verifiedAccts.length > 0) {
    nextStatus = 'verified';
    statusReason = verifiedAccts[0].verificationNote || 'Akun trading terverifikasi di bawah IB Juragan FX';
  } else if (pendingAccts.length > 0) {
    nextStatus = 'pending';
    statusReason = pendingAccts[0].verificationNote || 'Menunggu verifikasi akun trading di bawah IB Admin';
  } else if (revokedAccts.length > 0) {
    nextStatus = 'revoked';
    statusReason =
      options?.overrideReason ||
      revokedAccts[0].revokedReason ||
      'Afiliasi IB akun trading telah dicabut atau berpindah IB.';
  } else if (rejectedAccts.length > 0) {
    nextStatus = 'rejected';
    statusReason =
      options?.overrideReason ||
      rejectedAccts[0].rejectedReason ||
      'Pengajuan verifikasi akun trading ditolak.';
  } else {
    nextStatus = 'unverified';
    statusReason = options?.overrideReason || 'Belum ada akun trading Exness terverifikasi di bawah IB Admin.';
  }

  const now = new Date();

  if (nextStatus === 'verified') {
    await tx
      .update(users)
      .set({
        ibStatus: 'verified',
        ibVerifiedAt: user.ibVerifiedAt || verifiedAccts[0].verifiedAt || now,
        ibStatusReason: statusReason,
        ibLastCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(users.id, userId));

    const syncRes = await syncUserVipTier(tx, userId);
    return {
      ibStatus: 'verified',
      membershipTier: syncRes?.tier?.tier || 'bronze',
      revokedOrCleared: false,
    };
  }

  // Non-verified IB states revoke IB-only memberships, while preserving unexpired admin manual grants.
  let hasActivePaidMembership = Boolean(
    user.vipOverrideManual &&
      user.membershipId &&
      (!user.membershipExpiresAt || user.membershipExpiresAt > now)
  );
  if (hasActivePaidMembership && nextStatus === 'revoked') {
    const [latestHist] = await tx
      .select({ id: membershipHistory.id, source: membershipHistory.source })
      .from(membershipHistory)
      .where(eq(membershipHistory.userId, userId))
      .orderBy(desc(membershipHistory.createdAt))
      .limit(1);
    const latestIsStandaloneGrant = latestHist?.source === 'admin_manual';
    if (!latestIsStandaloneGrant) {
      hasActivePaidMembership = false;
    }
  }

  let prevTierRow: typeof memberships.$inferSelect | undefined;
  if (user.membershipId) {
    const rows = await tx.select().from(memberships).where(eq(memberships.id, user.membershipId));
    prevTierRow = rows[0];
  }

  if (hasActivePaidMembership && prevTierRow) {
    await tx
      .update(users)
      .set({
        ibStatus: nextStatus,
        ibStatusReason: statusReason,
        ibLastCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(users.id, userId));

    return {
      ibStatus: nextStatus,
      membershipTier: prevTierRow.tier,
      revokedOrCleared: false,
    };
  }

  const hadMembership = Boolean(user.membershipId);
  await tx
    .update(users)
    .set({
      ibStatus: nextStatus,
      ibStatusReason: statusReason,
      ibLastCheckedAt: now,
      membershipId: null,
      membershipActivatedAt: null,
      membershipExpiresAt: user.vipOverrideManual ? user.membershipExpiresAt : null,
      vipOverrideManual: false,
      updatedAt: now,
    })
    .where(eq(users.id, userId));

  if (hadMembership && prevTierRow) {
    await tx.insert(membershipHistory).values({
      userId,
      previousMembershipId: prevTierRow.id,
      newMembershipId: prevTierRow.id,
      previousTier: prevTierRow.tier,
      newTier: nextStatus,
      reason: statusReason || `IB status changed to ${nextStatus}`,
      source: nextStatus === 'revoked' ? 'ib_revocation' : 'ib_verification',
    });
  }

  return {
    ibStatus: nextStatus,
    membershipTier: null,
    revokedOrCleared: hadMembership || nextStatus === 'revoked',
  };
}

export async function submitUserTradingAccount(params: {
  userId: number;
  brokerId: number;
  accountNumber: string;
  platform: 'MT4' | 'MT5';
  accountTypeId?: number;
  accountTypeName?: string;
  accountCurrency?: string;
}) {
  const cleanNumber = params.accountNumber.trim();
  if (!cleanNumber || cleanNumber.length < 4 || cleanNumber.length > 32) {
    throw new LedgerError('Nomor akun trading tidak valid (4–32 karakter).', 400);
  }

  const [broker] = await db.select().from(brokers).where(eq(brokers.id, params.brokerId));
  if (!broker || !broker.isActive) {
    throw new LedgerError('Broker tidak ditemukan atau sedang nonaktif.', 404);
  }
  if (broker.code.toLowerCase() === 'hfm') {
    throw new LedgerError('Juragan FX saat ini fokus Exness. Akun HFM tidak dapat ditautkan.', 400);
  }
  if (params.accountTypeId) {
    const [acctType] = await db
      .select()
      .from(brokerAccountTypes)
      .where(eq(brokerAccountTypes.id, params.accountTypeId));
    if (!acctType || acctType.brokerId !== broker.id || !acctType.isActive) {
      throw new LedgerError('Tipe akun tidak valid untuk broker ini.', 400);
    }
  }

  // Check duplicate trading account claim globally across users
  const existingRows = await db
    .select()
    .from(tradingAccounts)
    .where(
      and(
        eq(tradingAccounts.brokerId, broker.id),
        eq(tradingAccounts.accountNumber, cleanNumber)
      )
    );

  const existing = existingRows[0];
  if (existing && existing.userId !== params.userId) {
    await db.insert(auditLogs).values({
      actorType: 'user',
      actorId: String(params.userId),
      action: 'trading_account_duplicate_blocked',
      resourceType: 'trading_account',
      resourceId: `${broker.code}:${cleanNumber}`,
      detailsJson: {
        ownerUserId: existing.userId,
        attemptedByUserId: params.userId,
      },
    });
    throw new LedgerError(
      'Nomor akun trading ini sudah diklaim oleh member lain dan tidak dapat digunakan ulang.',
      409
    );
  }

  if (existing && (existing.status === 'verified' || existing.status === 'pending')) {
    throw new LedgerError('Akun trading ini sudah terdaftar di profil Anda.', 409);
  }

  // Server-side IB affiliation check (never trust user input alone).
  // Brokers whose verification is paused (HFM: no Partner API yet) are
  // rejected here with the paused reason instead of reaching the check.
  const blockedReason = getIbVerificationBlockedReason(broker.code);
  const check = blockedReason
    ? {
        affiliationStatus: 'not_under_ib' as const,
        source: 'none' as const,
        reason: blockedReason,
      }
    : await checkAccountUnderAdminIb({
        brokerId: broker.id,
        brokerCode: broker.code,
        accountNumber: cleanNumber,
      });

  const now = new Date();
  let status: 'verified' | 'rejected' | 'pending' = 'pending';
  let partnerNetworkVerified = false;
  let verificationSource: 'api' | 'none' = 'none';
  let verificationProof: string | null = null;
  let rejectedReason: string | null = null;
  let verifiedAt: Date | null = null;

  if (check.affiliationStatus === 'under_ib') {
    status = 'verified';
    partnerNetworkVerified = true;
    verificationSource = 'api';
    verificationProof = check.externalClientId
      ? `broker_client:${check.externalClientId}`
      : `partner_api:${broker.code}`;
    verifiedAt = now;
  } else if (check.affiliationStatus === 'not_under_ib') {
    status = 'rejected';
    partnerNetworkVerified = false;
    verificationSource = check.source;
    rejectedReason = check.reason;
  }

  const result = await db.transaction(async (tx) => {
    let accountRow: typeof tradingAccounts.$inferSelect;
    if (existing && existing.userId === params.userId) {
      const [updated] = await tx
        .update(tradingAccounts)
        .set({
          platform: params.platform,
          accountTypeId: params.accountTypeId ?? existing.accountTypeId,
          accountTypeName: params.accountTypeName ?? existing.accountTypeName,
          accountCurrency: params.accountCurrency ?? existing.accountCurrency,
          status,
          partnerNetworkVerified,
          verificationSource,
          verificationProof,
          verificationNote: check.reason,
          rejectedReason,
          revokedAt: null,
          revokedReason: null,
          verifiedAt,
          lastAffiliateCheckAt: now,
          updatedAt: now,
        })
        .where(eq(tradingAccounts.id, existing.id))
        .returning();
      accountRow = updated;
    } else {
      const [inserted] = await tx
        .insert(tradingAccounts)
        .values({
          userId: params.userId,
          brokerId: broker.id,
          accountNumber: cleanNumber,
          platform: params.platform,
          accountTypeId: params.accountTypeId ?? null,
          accountTypeName: params.accountTypeName || 'Standard',
          accountCurrency: params.accountCurrency || 'USD',
          status,
          partnerNetworkVerified,
          verificationSource,
          verificationProof,
          verificationNote: check.reason,
          rejectedReason,
          verifiedAt,
          lastAffiliateCheckAt: now,
        })
        .returning();
      accountRow = inserted;
    }

    const syncRes = await syncUserIbAndMembershipStatus(tx, params.userId);

    await tx.insert(auditLogs).values({
      actorType: 'user',
      actorId: String(params.userId),
      action:
        status === 'verified'
          ? 'trading_account_api_verified'
          : status === 'rejected'
          ? 'trading_account_api_rejected'
          : 'trading_account_submitted_pending',
      resourceType: 'trading_account',
      resourceId: String(accountRow.id),
      detailsJson: {
        brokerCode: broker.code,
        accountNumber: cleanNumber,
        status,
        verificationSource,
        reason: check.reason,
        userIbStatus: syncRes.ibStatus,
      },
    });

    return { account: accountRow, ibState: syncRes };
  });

  if (status === 'verified') {
    await dispatchTelegramNotification({
      userId: params.userId,
      category: 'account_verified',
      title: `Akun ${broker.name} Terverifikasi IB`,
      body: `Akun ${cleanNumber} (${params.platform}) telah terverifikasi di jaringan mitra Juragan FX. Keanggotaan Bronze Anda kini aktif.`,
    });
  } else if (status === 'rejected') {
    await dispatchTelegramNotification({
      userId: params.userId,
      category: 'announcement',
      title: `Verifikasi Akun ${broker.name} Ditolak`,
      body: `Akun ${cleanNumber} belum terdeteksi di bawah IB Juragan FX: ${check.reason}`,
    });
  }

  return result;
}

export async function adminReviewTradingAccount(params: {
  accountId: number;
  adminId: number;
  status: 'verified' | 'rejected' | 'revoked' | 'pending';
  verificationSource?: 'api' | 'admin_manual' | 'csv_import';
  verificationProof?: string;
  note?: string;
  partnerNetworkVerified?: boolean;
  overrideBrokerCheck?: boolean;
}) {
  const [existing] = await db
    .select()
    .from(tradingAccounts)
    .where(eq(tradingAccounts.id, params.accountId));
  if (!existing) throw new LedgerError('Trading account not found', 404);

  const [broker] = await db.select().from(brokers).where(eq(brokers.id, existing.brokerId));
  const now = new Date();
  const cleanNote = params.note?.trim() || '';
  const cleanProof = params.verificationProof?.trim() || '';

  let nextSource = params.verificationSource || existing.verificationSource || 'admin_manual';
  let nextProof = cleanProof || existing.verificationProof || null;
  let partnerVerified = params.partnerNetworkVerified ?? (params.status === 'verified');
  let rejectedReason: string | null = null;
  let revokedAt: Date | null = null;
  let revokedReason: string | null = null;
  let verifiedAt: Date | null = existing.verifiedAt;

  // An explicit admin override lets a recorded human decision stand even
  // when the broker reports the account as not under the IB network. It
  // requires BOTH valid proof and an admin note, is written to the audit
  // log, and is honoured by the periodic audit and the broker sync (see
  // brokerCheckOverridden). Without the override flag the broker result
  // still blocks verification, exactly as before.
  let overrideApplied = false;
  let overriddenBrokerReason: string | null = null;
  if (params.status === 'verified') {
    // HFM verification is paused entirely until its Partner API is
    // connected: neither the broker check nor an admin override can
    // verify an HFM account while the block is in place.
    const reviewBlockedReason = getIbVerificationBlockedReason(broker?.code);
    if (reviewBlockedReason) {
      throw new LedgerError(reviewBlockedReason, 400);
    }
    const partnerClientCheck = broker
      ? await checkAccountUnderAdminIb({
          brokerId: broker.id,
          brokerCode: broker.code,
          accountNumber: existing.accountNumber,
        })
      : { affiliationStatus: 'api_unavailable' as const, source: 'none' as const, reason: '' };

    if (partnerClientCheck.affiliationStatus === 'not_under_ib') {
      if (params.overrideBrokerCheck) {
        if (!cleanProof || !cleanNote) {
          throw new LedgerError(
            'Override verifikasi IB wajib menyertakan bukti valid DAN catatan pemeriksaan admin.',
            400
          );
        }
        overrideApplied = true;
        overriddenBrokerReason = partnerClientCheck.reason;
      } else {
        throw new LedgerError(
          `Tidak dapat memverifikasi akun: ${partnerClientCheck.reason}`,
          400
        );
      }
    }

    if (overrideApplied) {
      nextSource = 'admin_manual';
      nextProof = cleanProof;
    } else if (partnerClientCheck.affiliationStatus === 'under_ib') {
      nextSource = 'api';
      nextProof = nextProof || `broker_client:${partnerClientCheck.externalClientId || existing.accountNumber}`;
    } else {
      nextSource = params.verificationSource || 'admin_manual';
      if (nextSource === 'admin_manual' && !cleanProof && !cleanNote) {
        throw new LedgerError(
          'Verifikasi manual admin wajib menyertakan bukti valid (verificationProof atau catatan pemeriksaan).',
          400
        );
      }
      if (!nextProof) {
        nextProof = `admin_manual_note:${cleanNote.slice(0, 120)}`;
      }
    }
    partnerVerified = true;
    verifiedAt = now;
  } else if (params.status === 'rejected') {
    partnerVerified = false;
    verifiedAt = null;
    rejectedReason = cleanNote || 'Akun tidak memenuhi verifikasi jaringan IB Juragan FX.';
  } else if (params.status === 'revoked') {
    partnerVerified = false;
    verifiedAt = null;
    revokedAt = now;
    revokedReason = cleanNote || 'Status IB akun trading dicabut karena tidak lagi berada di bawah IB Admin.';
  } else {
    partnerVerified = false;
    verifiedAt = null;
  }

  const outcome = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(tradingAccounts)
      .set({
        status: params.status,
        partnerNetworkVerified: partnerVerified,
        verificationSource: nextSource,
        verificationProof: nextProof,
        verificationNote: cleanNote || existing.verificationNote,
        rejectedReason,
        revokedAt,
        revokedReason,
        verifiedByAdminId: params.status === 'verified' ? params.adminId : existing.verifiedByAdminId,
        brokerCheckOverridden: params.status === 'verified' && overrideApplied,
        verifiedAt,
        lastAffiliateCheckAt: now,
        updatedAt: now,
      })
      .where(eq(tradingAccounts.id, existing.id))
      .returning();

    const ibSync = await syncUserIbAndMembershipStatus(tx, existing.userId, {
      overrideReason: rejectedReason || revokedReason || cleanNote || undefined,
    });

    await tx.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(params.adminId),
      action: `trading_account_ib_${params.status}`,
      resourceType: 'trading_account',
      resourceId: String(existing.id),
      detailsJson: {
        userId: existing.userId,
        accountNumber: existing.accountNumber,
        previousStatus: existing.status,
        newStatus: params.status,
        verificationSource: nextSource,
        verificationProof: nextProof,
        note: cleanNote,
        brokerCheckOverridden: params.status === 'verified' && overrideApplied,
        overriddenBrokerReason,
        resultingIbStatus: ibSync.ibStatus,
      },
    });

    return { account: updated, ibSync };
  });

  if (outcome.ibSync.ibStatus !== 'verified') {
    const [targetUser] = await db.select().from(users).where(eq(users.id, existing.userId));
    const { isUserVipSuperAdmin } = await import('../utils/superAdmin.ts');
    if (!(await isUserVipSuperAdmin(db, targetUser))) {
      evictUserVipSockets(existing.userId, outcome.ibSync.ibStatus);
      const { revokeUserCommunityAccess } = await import('./community.ts');
      await revokeUserCommunityAccess(existing.userId, `IB status changed to ${outcome.ibSync.ibStatus}`);
    }
  }

  if (params.status === 'verified') {
    await dispatchTelegramNotification({
      userId: existing.userId,
      category: 'account_verified',
      title: `Verifikasi Akun ${broker?.name || 'Trading'} Disetujui`,
      body: `Akun trading ${existing.accountNumber} telah diverifikasi di jaringan IB Juragan FX. Keanggotaan Bronze Anda aktif.`,
    });
  } else if (params.status === 'rejected') {
    await dispatchTelegramNotification({
      userId: existing.userId,
      category: 'announcement',
      title: `Verifikasi Akun ${existing.accountNumber} Ditolak`,
      body: `Alasan: ${rejectedReason}`,
    });
  } else if (params.status === 'revoked') {
    await dispatchTelegramNotification({
      userId: existing.userId,
      category: 'announcement',
      title: `Status IB Akun ${existing.accountNumber} Dicabut`,
      body: `Akses fitur member dikunci sementara karena akun tidak lagi berada di bawah IB Juragan FX (${revokedReason}). Saldo sah Anda tetap aman dan dapat ditarik atau diselesaikan melalui Admin.`,
    });
  }

  return outcome;
}

export async function runPeriodicIbAffiliationAudit(): Promise<{
  checkedAccounts: number;
  revokedAccounts: number;
  affectedUsers: number;
}> {
  const verifiedAccounts = await db
    .select()
    .from(tradingAccounts)
    .where(eq(tradingAccounts.status, 'verified'));

  const now = new Date();
  let revokedAccounts = 0;
  const affectedUserIds = new Set<number>();

  if (verifiedAccounts.length === 0) {
    return { checkedAccounts: 0, revokedAccounts: 0, affectedUsers: 0 };
  }

  // Group known broker_clients per broker for fast authoritative lookup
  const allBrokerClients = await db.select().from(brokerClients);
  const clientsByBroker = new Map<number, Map<string, typeof brokerClients.$inferSelect>>();
  for (const row of allBrokerClients) {
    if (!clientsByBroker.has(row.brokerId)) {
      clientsByBroker.set(row.brokerId, new Map());
    }
    clientsByBroker.get(row.brokerId)!.set(row.accountNumber.trim(), row);
  }

  for (const acct of verifiedAccounts) {
    // An admin override is a recorded human decision that stands over
    // broker data until an admin changes it: never auto-revoke it here.
    if (acct.brokerCheckOverridden) {
      continue;
    }
    const brokerClientMap = clientsByBroker.get(acct.brokerId);
    const clientMatch = brokerClientMap?.get(acct.accountNumber.trim());

    let shouldRevoke = false;
    let revokeReason = '';

    if (clientMatch) {
      const raw = (clientMatch.rawPayload || {}) as Record<string, unknown>;
      const rawStatus = String(raw.status || raw.ib_status || raw.client_status || raw.clientStatus || '').toLowerCase();
      if (
        raw.under_ib === false ||
        raw.affiliated === false ||
        rawStatus === 'detached' ||
        rawStatus === 'not_under_ib' ||
        rawStatus === 'revoked' ||
        rawStatus === 'left'
      ) {
        shouldRevoke = true;
        revokeReason = 'Data broker partner terbaru menunjukkan akun tidak lagi berada di bawah IB Admin.';
      }
    } else if (acct.verificationSource === 'api' && brokerClientMap && brokerClientMap.size > 0) {
      shouldRevoke = true;
      revokeReason = 'Akun tidak lagi ditemukan pada sinkronisasi klien aktif partner broker.';
    }

    if (shouldRevoke) {
      await db.transaction(async (tx) => {
        await tx
          .update(tradingAccounts)
          .set({
            status: 'revoked',
            partnerNetworkVerified: false,
            revokedAt: now,
            revokedReason: revokeReason,
            lastAffiliateCheckAt: now,
            updatedAt: now,
          })
          .where(eq(tradingAccounts.id, acct.id));

        await syncUserIbAndMembershipStatus(tx, acct.userId, { overrideReason: revokeReason });

        await tx.insert(auditLogs).values({
          actorType: 'system',
          actorId: 'ib_affiliation_audit',
          action: 'ib_affiliation_revoked',
          resourceType: 'trading_account',
          resourceId: String(acct.id),
          detailsJson: {
            userId: acct.userId,
            accountNumber: acct.accountNumber,
            reason: revokeReason,
          },
        });
      });

      evictUserVipSockets(acct.userId, 'revoked');
      const { revokeUserCommunityAccess } = await import('./community.ts');
      await revokeUserCommunityAccess(acct.userId, revokeReason);
      await dispatchTelegramNotification({
        userId: acct.userId,
        category: 'announcement',
        title: `Perubahan Status IB Akun ${acct.accountNumber}`,
        body: `Akun trading Anda terdeteksi tidak lagi di bawah IB Admin Juragan FX. Akses fitur member dicabut sementara; saldo cashback sah Anda tetap aman untuk ditarik atau diselesaikan melalui Admin.`,
      });

      revokedAccounts++;
      affectedUserIds.add(acct.userId);
    } else {
      await db
        .update(tradingAccounts)
        .set({ lastAffiliateCheckAt: now })
        .where(eq(tradingAccounts.id, acct.id));
    }
  }

  return {
    checkedAccounts: verifiedAccounts.length,
    revokedAccounts,
    affectedUsers: affectedUserIds.size,
  };
}

export async function adminSettleRevokedUserBalance(params: {
  userId: number;
  adminId: number;
  settlementMethod: string;
  txReference: string;
  note?: string;
  amountUsd?: string;
}) {
  const [user] = await db.select().from(users).where(eq(users.id, params.userId));
  if (!user) throw new LedgerError('User not found', 404);

  // Settlement applies only to users whose IB affiliation was actually
  // revoked; settling any verified user's balance would be a payout
  // bypass. Check trading-account revocation (or a revoked IB status).
  const revokedAccts = await db
    .select()
    .from(tradingAccounts)
    .where(
      and(eq(tradingAccounts.userId, user.id), eq(tradingAccounts.status, 'revoked'))
    );
  if (revokedAccts.length === 0 && user.ibStatus !== 'revoked') {
    throw new LedgerError(
      'Pengguna ini tidak memiliki akun IB yang dicabut; penyelesaian saldo pasca-pencabutan tidak berlaku.',
      409
    );
  }

  return db.transaction(async (tx) => {
    await ensureWalletTx(tx, user.id);
    const [wallet] = await tx.select().from(wallets).where(eq(wallets.userId, user.id)).for('update');
    const availableNum = Number(wallet.availableBalance || 0);
    if (availableNum <= 0) {
      throw new LedgerError('Tidak ada saldo tersedia untuk diselesaikan pada pengguna ini.', 409);
    }

    const settleAmount = params.amountUsd ? formatDec(BigInt(Math.round(Number(params.amountUsd) * 1_000_000))) : wallet.availableBalance;
    if (Number(settleAmount) <= 0 || Number(settleAmount) > availableNum) {
      throw new LedgerError('Nominal penyelesaian saldo melebihi saldo tersedia.', 400);
    }

    const idempotencyKey = `ib_settle:${user.id}:${params.txReference.trim()}`;
    const adj = await adminAdjustWalletBalanceTx(tx, {
      userId: user.id,
      amountUsd: settleAmount,
      direction: 'debit',
      reason: `Penyelesaian saldo pasca-pencabutan IB (${params.settlementMethod}) Ref: ${params.txReference}${params.note ? ` — ${params.note}` : ''}`,
      adminId: params.adminId,
      idempotencyKey,
    });

    await tx.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(params.adminId),
      action: 'revoked_user_balance_settled',
      resourceType: 'user',
      resourceId: String(user.id),
      detailsJson: {
        userId: user.id,
        settledAmountUsd: settleAmount,
        settlementMethod: params.settlementMethod,
        txReference: params.txReference,
        note: params.note || null,
      },
    });

    await tx.insert(notifications).values({
      userId: user.id,
      title: 'Penyelesaian Saldo Cashback Selesai',
      body: `Saldo sah Anda sebesar $${Number(settleAmount).toFixed(2)} telah diselesaikan oleh Admin via ${params.settlementMethod} (Ref: ${params.txReference}).`,
      category: 'withdrawal',
    });

    return adj;
  });
}

export async function getAdminIbVerificationQueue() {
  const accounts = await db
    .select({
      account: tradingAccounts,
      user: users,
      broker: brokers,
    })
    .from(tradingAccounts)
    .innerJoin(users, eq(tradingAccounts.userId, users.id))
    .innerJoin(brokers, eq(tradingAccounts.brokerId, brokers.id))
    .orderBy(desc(tradingAccounts.updatedAt));

  const userIds = Array.from(new Set(accounts.map((a) => a.user.id)));
  const walletRows =
    userIds.length > 0
      ? await db.select().from(wallets).where(inArray(wallets.userId, userIds))
      : [];
  const walletMap = new Map(walletRows.map((w) => [w.userId, w]));

  const revokedOrLegacyUsers = await db
    .select()
    .from(users)
    .orderBy(desc(users.updatedAt))
    .limit(200);

  const allWallets = await db.select().from(wallets);
  const allWalletMap = new Map(allWallets.map((w) => [w.userId, w]));

  const balanceHoldersNeedingSettlement = revokedOrLegacyUsers
    .filter((u) => {
      const w = allWalletMap.get(u.id);
      const avail = Number(w?.availableBalance || 0);
      return u.ibStatus !== 'verified' && avail > 0;
    })
    .map((u) => {
      const w = allWalletMap.get(u.id)!;
      return {
        userId: u.id,
        firstName: u.firstName,
        username: u.username,
        telegramId: u.telegramId,
        ibStatus: u.ibStatus,
        ibStatusReason: u.ibStatusReason,
        availableBalanceUsd: w.availableBalance,
        reservedBalanceUsd: w.reservedBalance,
      };
    });

  return {
    accounts: accounts.map((row) => {
      const w = walletMap.get(row.user.id);
      return {
        id: row.account.id,
        userId: row.user.id,
        userFirstName: row.user.firstName,
        userUsername: row.user.username,
        userTelegramId: row.user.telegramId,
        userIbStatus: row.user.ibStatus,
        brokerId: row.broker.id,
        brokerCode: row.broker.code,
        brokerName: row.broker.name,
        accountNumber: row.account.accountNumber,
        platform: row.account.platform,
        accountTypeName: row.account.accountTypeName,
        status: row.account.status,
        partnerNetworkVerified: row.account.partnerNetworkVerified,
        verificationSource: row.account.verificationSource,
        brokerCheckOverridden: row.account.brokerCheckOverridden,
        verificationProof: row.account.verificationProof,
        verificationNote: row.account.verificationNote,
        rejectedReason: row.account.rejectedReason,
        revokedAt: row.account.revokedAt,
        revokedReason: row.account.revokedReason,
        verifiedAt: row.account.verifiedAt,
        lastAffiliateCheckAt: row.account.lastAffiliateCheckAt,
        walletAvailableBalance: w?.availableBalance || '0.000000',
        createdAt: row.account.createdAt,
        updatedAt: row.account.updatedAt,
      };
    }),
    balanceHoldersNeedingSettlement,
  };
}
