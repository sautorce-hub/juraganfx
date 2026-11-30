import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, ne } from 'drizzle-orm';
import QRCode from 'qrcode';
import { db } from '../../db/index.ts';
import {
  appSettings,
  auditLogs,
  membershipHistory,
  memberships,
  notifications,
  users,
  vipUpgradeOrders,
} from '../../db/schema.ts';
import {
  BillingPeriod,
  calculateProratedUpgradeQuote,
  resolveMembershipPricingSpec,
  VipOrderTierSnapshot,
} from '../../lib/vipPricing.ts';
import {
  evaluateUserAchievementsTx,
  getUserEffectiveTier,
  getUserVipSummary,
  syncUserVipTier,
} from './gamification.ts';
import { DbOrTx, LedgerError } from './ledger.ts';

export const VIP_QRIS_CONFIG_KEY = 'vip_qris_config';

export interface VipQrisMerchantConfig {
  merchantName: string;
  qrisStaticString: string;
  qrisImageUrl: string;
  durationDays: number;
  instructionsId: string;
  instructionsEn: string;
}

const DEFAULT_VIP_QRIS_CONFIG: VipQrisMerchantConfig = {
  merchantName: 'Juragan FX Official',
  qrisStaticString: '',
  qrisImageUrl: '',
  durationDays: 30,
  instructionsId:
    'Scan kode QRIS di atas dengan aplikasi bank/e-wallet Anda, pastikan nominal IDR sesuai persis dengan tagihan, lalu kirim nama pengirim & referensi transaksi untuk verifikasi.',
  instructionsEn:
    'Scan the QRIS code above with your banking/e-wallet app, ensure the exact IDR amount matches the invoice, then submit the sender name and payment reference for verification.',
};

export function computeCrc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

interface EmvTlvTag {
  tag: string;
  value: string;
}

function parseEmvTlv(raw: string): EmvTlvTag[] | null {
  const s = raw.trim();
  if (!s.startsWith('0002') || s.length < 16) return null;
  const tags: EmvTlvTag[] = [];
  let idx = 0;
  while (idx < s.length) {
    if (idx + 4 > s.length) return null;
    const tag = s.slice(idx, idx + 2);
    const lenStr = s.slice(idx + 2, idx + 4);
    if (!/^\d{2}$/.test(lenStr)) return null;
    const len = Number(lenStr);
    idx += 4;
    if (idx + len > s.length) return null;
    const value = s.slice(idx, idx + len);
    idx += len;
    if (tag !== '63') {
      tags.push({ tag, value });
    }
  }
  return tags.length > 0 ? tags : null;
}

export function buildDynamicQrisPayload(staticPayload: string, amountIdr: number): string {
  const cleanStatic = staticPayload.trim();
  const roundedAmount = Math.max(1, Math.round(amountIdr));
  const parsed = parseEmvTlv(cleanStatic);
  if (!parsed) {
    return cleanStatic || `JURAGANFX-QRIS-${roundedAmount}`;
  }

  const amountStr = String(roundedAmount);
  const nextTags: EmvTlvTag[] = [];
  let inserted54 = false;

  for (const item of parsed) {
    if (item.tag === '01') {
      nextTags.push({ tag: '01', value: '12' });
      continue;
    }
    if (item.tag === '54') {
      nextTags.push({ tag: '54', value: amountStr });
      inserted54 = true;
      continue;
    }
    if (!inserted54 && Number(item.tag) > 54) {
      nextTags.push({ tag: '54', value: amountStr });
      inserted54 = true;
    }
    nextTags.push(item);
  }

  if (!inserted54) {
    nextTags.push({ tag: '54', value: amountStr });
  }

  const body =
    nextTags.map((t) => `${t.tag}${String(t.value.length).padStart(2, '0')}${t.value}`).join('') +
    '6304';
  return body + computeCrc16Ccitt(body);
}

export async function renderQrDataUrl(payload: string): Promise<string | null> {
  if (!payload) return null;
  try {
    return await QRCode.toDataURL(payload, {
      color: { dark: '#080D15', light: '#FFFFFF' },
      margin: 2,
      width: 280,
    });
  } catch {
    return null;
  }
}

export async function getVipQrisMerchantConfig(txOrDb: DbOrTx = db): Promise<VipQrisMerchantConfig> {
  const [row] = await txOrDb
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, VIP_QRIS_CONFIG_KEY));

  if (!row?.value) {
    return { ...DEFAULT_VIP_QRIS_CONFIG };
  }

  try {
    const parsed = JSON.parse(row.value) as Partial<VipQrisMerchantConfig>;
    return {
      merchantName:
        typeof parsed.merchantName === 'string' && parsed.merchantName.trim()
          ? parsed.merchantName.trim()
          : DEFAULT_VIP_QRIS_CONFIG.merchantName,
      qrisStaticString: typeof parsed.qrisStaticString === 'string' ? parsed.qrisStaticString.trim() : '',
      qrisImageUrl: typeof parsed.qrisImageUrl === 'string' ? parsed.qrisImageUrl.trim() : '',
      durationDays:
        typeof parsed.durationDays === 'number' && Number.isFinite(parsed.durationDays) && parsed.durationDays >= 0
          ? Math.round(parsed.durationDays)
          : DEFAULT_VIP_QRIS_CONFIG.durationDays,
      instructionsId:
        typeof parsed.instructionsId === 'string' && parsed.instructionsId.trim()
          ? parsed.instructionsId.trim()
          : DEFAULT_VIP_QRIS_CONFIG.instructionsId,
      instructionsEn:
        typeof parsed.instructionsEn === 'string' && parsed.instructionsEn.trim()
          ? parsed.instructionsEn.trim()
          : DEFAULT_VIP_QRIS_CONFIG.instructionsEn,
    };
  } catch {
    return { ...DEFAULT_VIP_QRIS_CONFIG };
  }
}

function validateSafeImageUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('https://')) return trimmed;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) return trimmed;
  throw new LedgerError(
    'URL gambar QRIS harus berupa HTTPS atau data URL PNG/JPEG/WebP yang valid',
    400
  );
}

export async function saveVipQrisMerchantConfig(
  input: Partial<VipQrisMerchantConfig>,
  adminId: number
): Promise<VipQrisMerchantConfig> {
  const current = await getVipQrisMerchantConfig(db);
  const next: VipQrisMerchantConfig = {
    merchantName: input.merchantName !== undefined ? input.merchantName.trim() || 'Juragan FX Official' : current.merchantName,
    qrisStaticString: input.qrisStaticString !== undefined ? input.qrisStaticString.trim() : current.qrisStaticString,
    qrisImageUrl:
      input.qrisImageUrl !== undefined ? validateSafeImageUrl(input.qrisImageUrl) : current.qrisImageUrl,
    durationDays:
      input.durationDays !== undefined
        ? Math.max(0, Math.min(3650, Math.round(Number(input.durationDays) || 0)))
        : current.durationDays,
    instructionsId:
      input.instructionsId !== undefined
        ? input.instructionsId.trim() || DEFAULT_VIP_QRIS_CONFIG.instructionsId
        : current.instructionsId,
    instructionsEn:
      input.instructionsEn !== undefined
        ? input.instructionsEn.trim() || DEFAULT_VIP_QRIS_CONFIG.instructionsEn
        : current.instructionsEn,
  };

  await db
    .insert(appSettings)
    .values({
      key: VIP_QRIS_CONFIG_KEY,
      value: JSON.stringify(next),
      updatedByAdminId: adminId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: {
        value: JSON.stringify(next),
        updatedByAdminId: adminId,
        updatedAt: new Date(),
      },
    });

  await db.insert(auditLogs).values({
    actorType: 'admin',
    actorId: String(adminId),
    action: 'admin_update_vip_qris_config',
    resourceType: 'app_settings',
    resourceId: VIP_QRIS_CONFIG_KEY,
    detailsJson: {
      merchantName: next.merchantName,
      hasStaticString: Boolean(next.qrisStaticString),
      hasImageUrl: Boolean(next.qrisImageUrl),
      durationDays: next.durationDays,
    },
  });

  return next;
}

async function buildCurrentMembershipContext(
  tx: DbOrTx,
  userId: number,
  effTier: Awaited<ReturnType<typeof getUserEffectiveTier>>,
  allTiers: Array<typeof memberships.$inferSelect>,
  now: Date
) {
  const [userRow] = await tx.select().from(users).where(eq(users.id, userId));
  if (!userRow || effTier.rank <= 0 || effTier.isVipSuperAdmin) {
    return null;
  }
  const currentTierRow =
    allTiers.find((t) => t.tier === effTier.tier) || effTier.membership || null;
  if (!currentTierRow) return null;

  const isPaidTimed = Boolean(
    userRow.vipOverrideManual &&
      userRow.membershipExpiresAt &&
      userRow.membershipExpiresAt > now
  );
  const spec = resolveMembershipPricingSpec(currentTierRow);

  const [latestPaidOrder] = await tx
    .select()
    .from(vipUpgradeOrders)
    .where(
      and(
        eq(vipUpgradeOrders.userId, userId),
        eq(vipUpgradeOrders.targetTier, currentTierRow.tier),
        eq(vipUpgradeOrders.status, 'paid_verified')
      )
    )
    .orderBy(desc(vipUpgradeOrders.verifiedAt), desc(vipUpgradeOrders.createdAt))
    .limit(1);

  const period: BillingPeriod | null =
    userRow.membershipBillingPeriod === 'yearly' ||
    latestPaidOrder?.billingPeriod === 'yearly'
      ? 'yearly'
      : userRow.membershipBillingPeriod === 'monthly' ||
        latestPaidOrder?.billingPeriod === 'monthly' ||
        isPaidTimed
      ? 'monthly'
      : null;

  const unitPriceIdr =
    latestPaidOrder && (latestPaidOrder.unitPriceIdr || latestPaidOrder.amountIdr) > 0
      ? Number(latestPaidOrder.unitPriceIdr || latestPaidOrder.amountIdr)
      : period === 'yearly'
      ? Number(spec.yearlyPriceIdr || 0)
      : Number(spec.monthlyPriceIdr || 0);

  const durationDays =
    latestPaidOrder && latestPaidOrder.durationDays > 0
      ? Number(latestPaidOrder.durationDays)
      : period === 'yearly'
      ? spec.yearlyDurationDays
      : spec.monthlyDurationDays;

  return {
    tier: currentTierRow.tier,
    name: currentTierRow.name,
    rank: currentTierRow.rank,
    billingPeriod: period,
    unitPriceIdr,
    durationDays,
    isPaidTimed,
    expiresAt: userRow.membershipExpiresAt,
  };
}

function computeOrderProjectedExpiry(
  ord: typeof vipUpgradeOrders.$inferSelect,
  currentMembership: Awaited<ReturnType<typeof buildCurrentMembershipContext>>,
  now: Date
): string | null {
  if (ord.activatedExpiresAt) {
    return ord.activatedExpiresAt.toISOString();
  }
  if (ord.durationDays <= 0) return null;
  const isRenewal =
    ord.upgradeType === 'renewal' &&
    currentMembership &&
    currentMembership.tier === ord.targetTier &&
    currentMembership.expiresAt &&
    currentMembership.expiresAt > now;
  const anchor = isRenewal ? currentMembership!.expiresAt! : now;
  return new Date(anchor.getTime() + ord.durationDays * 86_400_000).toISOString();
}

export async function getUserVipUpgradeState(userId: number) {
  const now = new Date();
  await db
    .update(vipUpgradeOrders)
    .set({ status: 'expired', updatedAt: now })
    .where(
      and(
        eq(vipUpgradeOrders.userId, userId),
        eq(vipUpgradeOrders.status, 'pending_payment'),
        lte(vipUpgradeOrders.expiresAt, now)
      )
    );

  const [summary, effTier, merchantConfig, allTiers, rawOrders] = await Promise.all([
    getUserVipSummary(db, userId),
    getUserEffectiveTier(db, userId),
    getVipQrisMerchantConfig(db),
    db.select().from(memberships).where(eq(memberships.isActive, true)).orderBy(asc(memberships.rank)),
    db
      .select()
      .from(vipUpgradeOrders)
      .where(eq(vipUpgradeOrders.userId, userId))
      .orderBy(desc(vipUpgradeOrders.createdAt))
      .limit(15),
  ]);

  const currentMembershipCtx = await buildCurrentMembershipContext(
    db,
    userId,
    effTier,
    allTiers,
    now
  );

  const currentRank = effTier.rank || 0;
  const hasMerchantQr = Boolean(merchantConfig.qrisStaticString || merchantConfig.qrisImageUrl);
  const qrisConfigured = true;
  const tierNameMap = new Map(allTiers.map((t) => [t.tier, t.name]));
  const hasTimedCurrentMembership = Boolean(
    summary.membershipExpiresAt && currentRank > 0 && !effTier.isVipSuperAdmin
  );

  const tiers = allTiers.map((t) => {
    const spec = resolveMembershipPricingSpec(t, merchantConfig.durationDays || 30);
    const isHigherThanCurrent = t.rank > currentRank;
    const isRenewable = t.rank === currentRank && hasTimedCurrentMembership;
    const canPurchaseTier = !effTier.isVipSuperAdmin && (isHigherThanCurrent || isRenewable) && Boolean(t.qrisEnabled);

    const monthlyEligible =
      canPurchaseTier &&
      spec.availableBillingPeriods.includes('monthly') &&
      spec.monthlyPriceIdr !== null &&
      spec.monthlyPriceIdr > 0;
    const yearlyEligible =
      canPurchaseTier &&
      spec.availableBillingPeriods.includes('yearly') &&
      spec.yearlyPriceIdr !== null &&
      spec.yearlyPriceIdr > 0;
    const eligibleForQris = (monthlyEligible || yearlyEligible) && qrisConfigured;

    const monthlyQuoteRaw =
      spec.monthlyPriceIdr && spec.monthlyPriceIdr > 0
        ? calculateProratedUpgradeQuote({
            now,
            targetTierRank: t.rank,
            targetPeriod: 'monthly',
            targetUnitPriceIdr: spec.monthlyPriceIdr,
            targetDurationDays: spec.monthlyDurationDays,
            currentMembership: currentMembershipCtx,
          })
        : null;

    const yearlyQuoteRaw =
      spec.yearlyPriceIdr && spec.yearlyPriceIdr > 0
        ? calculateProratedUpgradeQuote({
            now,
            targetTierRank: t.rank,
            targetPeriod: 'yearly',
            targetUnitPriceIdr: spec.yearlyPriceIdr,
            targetDurationDays: spec.yearlyDurationDays,
            currentMembership: currentMembershipCtx,
          })
        : null;

    return {
      id: t.id,
      tier: t.tier,
      name: t.name,
      rank: t.rank,
      color: t.color,
      cashbackBonusPct: t.cashbackBonusPct,
      minVolumeLots: t.minVolumeLots,
      aiDailyQuota: t.aiDailyQuota,
      vipSignalsAccess: t.vipSignalsAccess,
      withdrawalPriority: t.withdrawalPriority,
      durationDays: spec.monthlyDurationDays,
      monthlyDurationDays: spec.monthlyDurationDays,
      yearlyDurationDays: spec.yearlyDurationDays,
      qrisPriceIdr: spec.monthlyPriceIdr,
      monthlyPriceIdr: spec.monthlyPriceIdr,
      yearlyPriceIdr: spec.yearlyPriceIdr,
      availableBillingPeriods: spec.availableBillingPeriods,
      annualSavingsIdr: spec.annualSavingsIdr,
      twelveMonthTotalIdr: spec.twelveMonthTotalIdr,
      equivalentFreeMonths: spec.equivalentFreeMonths,
      qrisEnabled: Boolean(t.qrisEnabled),
      isCurrent: t.id === summary.currentTier?.id && effTier.hasActiveMembership,
      isHigherThanCurrent,
      isRenewable,
      monthlyEligible,
      yearlyEligible,
      eligibleForQris,
      monthlyQuote: monthlyQuoteRaw
        ? {
            ...monthlyQuoteRaw,
            projectedExpiresAt: monthlyQuoteRaw.projectedExpiresAt.toISOString(),
          }
        : null,
      yearlyQuote: yearlyQuoteRaw
        ? {
            ...yearlyQuoteRaw,
            projectedExpiresAt: yearlyQuoteRaw.projectedExpiresAt.toISOString(),
          }
        : null,
      benefitsJson: t.benefitsJson,
      descriptionId: t.descriptionId,
      descriptionEn: t.descriptionEn,
    };
  });

  const nextTier = tiers.find((t) => t.isHigherThanCurrent) || null;
  const nextQrisTier =
    tiers.find((t) => t.isHigherThanCurrent && t.eligibleForQris) ||
    tiers.find((t) => t.eligibleForQris) ||
    null;

  const ordersWithQr = await Promise.all(
    rawOrders.map(async (ord, idx) => {
      const shouldRenderQr =
        idx < 3 || ord.status === 'pending_payment' || ord.status === 'awaiting_verification';
      const qrDataUrl =
        shouldRenderQr && ord.qrisPayload ? await renderQrDataUrl(ord.qrisPayload) : null;
      const snapshotName = ord.tierSnapshotJson?.name;
      return {
        ...ord,
        targetTierName: snapshotName || tierNameMap.get(ord.targetTier) || ord.targetTier.toUpperCase(),
        projectedExpiresAt: computeOrderProjectedExpiry(ord, currentMembershipCtx, now),
        qrDataUrl,
      };
    })
  );

  const activeOrder =
    ordersWithQr.find((o) => o.status === 'pending_payment' || o.status === 'awaiting_verification') ||
    null;

  return {
    ibVerified: effTier.ibVerified,
    brokerConnected: effTier.brokerConnected,
    hasActiveMembership: effTier.hasActiveMembership,
    membershipStatus: effTier.membershipStatus,
    isVipSuperAdmin: effTier.isVipSuperAdmin,
    currentTier: effTier.tier,
    currentRank,
    verifiedLots: summary.verifiedLots,
    lotsProgressPct: summary.lotsProgressPct,
    lotsRemainingToNext: summary.lotsRemainingToNext,
    billingPeriod: summary.billingPeriod,
    startDate: summary.startDate,
    expirationDate: summary.expirationDate,
    renewalStatus: summary.renewalStatus,
    autoRenewalSupported: summary.autoRenewalSupported,
    paymentStatus: summary.paymentStatus,
    kejarLot: summary.kejarLot,
    nextTier,
    nextQrisTier,
    qrisConfigured,
    merchant: {
      merchantName: merchantConfig.merchantName,
      hasStaticString: Boolean(merchantConfig.qrisStaticString),
      hasMerchantQr,
      qrisImageUrl: merchantConfig.qrisImageUrl || null,
      instructionsId: merchantConfig.instructionsId,
      instructionsEn: merchantConfig.instructionsEn,
    },
    tiers,
    activeOrder,
    orders: ordersWithQr,
  };
}

export async function createVipQrisUpgradeOrder(
  userId: number,
  targetTierSlug: string,
  billingPeriod: BillingPeriod = 'monthly'
) {
  const normalizedTarget = targetTierSlug.trim().toLowerCase();
  const normalizedPeriod: BillingPeriod = billingPeriod === 'yearly' ? 'yearly' : 'monthly';

  return db.transaction(async (tx) => {
    const [lockedUser] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!lockedUser) throw new LedgerError('User not found', 404);

    await syncUserVipTier(tx, userId);
    const effTier = await getUserEffectiveTier(tx, userId);
    const now = new Date();

    const allActiveTiers = await tx
      .select()
      .from(memberships)
      .where(eq(memberships.isActive, true))
      .orderBy(asc(memberships.rank));

    const targetMembership = allActiveTiers.find((t) => t.tier === normalizedTarget);
    if (!targetMembership) {
      throw new LedgerError('Tier VIP tujuan tidak ditemukan atau tidak aktif', 404);
    }

    if (effTier.isVipSuperAdmin) {
      throw new LedgerError('Akun Super Admin sudah memiliki akses penuh permanen.', 400);
    }

    if (targetMembership.rank < effTier.rank) {
      throw new LedgerError(
        `Tier ${targetMembership.name} lebih rendah dari tier aktif Anda saat ini (${effTier.tier.toUpperCase()}).`,
        400
      );
    }

    const hasTimedExpiry =
      lockedUser.membershipExpiresAt !== null && lockedUser.membershipExpiresAt > now;
    if (targetMembership.rank === effTier.rank && effTier.rank > 0 && !hasTimedExpiry) {
      throw new LedgerError(
        `Anda sudah memiliki akses permanen untuk tier ${targetMembership.name}.`,
        400
      );
    }

    const merchantConfig = await getVipQrisMerchantConfig(tx);
    const pricingSpec = resolveMembershipPricingSpec(
      targetMembership,
      merchantConfig.durationDays || 30
    );

    if (!targetMembership.qrisEnabled) {
      throw new LedgerError(
        `Pembelian QRIS untuk tier ${targetMembership.name} belum diaktifkan oleh Admin.`,
        400
      );
    }

    if (!pricingSpec.availableBillingPeriods.includes(normalizedPeriod)) {
      throw new LedgerError(
        `Periode penagihan ${normalizedPeriod === 'yearly' ? 'Tahunan' : 'Bulanan'} tidak tersedia untuk tier ${targetMembership.name}.`,
        400
      );
    }

    const unitPriceIdr =
      normalizedPeriod === 'yearly' ? pricingSpec.yearlyPriceIdr : pricingSpec.monthlyPriceIdr;
    const rawDurationDays =
      normalizedPeriod === 'yearly'
        ? pricingSpec.yearlyDurationDays
        : pricingSpec.monthlyDurationDays;

    if (!unitPriceIdr || unitPriceIdr <= 0) {
      throw new LedgerError(
        `Harga ${normalizedPeriod === 'yearly' ? 'tahunan' : 'bulanan'} QRIS untuk tier ${targetMembership.name} belum diatur oleh Admin.`,
        400
      );
    }

    // Auto-expire any stale pending_payment orders first
    await tx
      .update(vipUpgradeOrders)
      .set({ status: 'expired', updatedAt: now })
      .where(
        and(
          eq(vipUpgradeOrders.userId, userId),
          eq(vipUpgradeOrders.status, 'pending_payment'),
          lte(vipUpgradeOrders.expiresAt, now)
        )
      );

    const existingOpen = await tx
      .select()
      .from(vipUpgradeOrders)
      .where(
        and(
          eq(vipUpgradeOrders.userId, userId),
          inArray(vipUpgradeOrders.status, ['pending_payment', 'awaiting_verification'])
        )
      )
      .orderBy(desc(vipUpgradeOrders.createdAt));

    const awaiting = existingOpen.find((o) => o.status === 'awaiting_verification');
    if (awaiting) {
      throw new LedgerError(
        `Order ${awaiting.orderCode} masih menunggu verifikasi pembayaran oleh Admin.`,
        409
      );
    }

    const currentMembershipCtx = await buildCurrentMembershipContext(
      tx,
      userId,
      effTier,
      allActiveTiers,
      now
    );

    // Reuse existing open pending_payment invoice for the same user, tier, and billing period (no duplicate invoices)
    const samePending = existingOpen.find(
      (o) =>
        o.status === 'pending_payment' &&
        o.expiresAt > now &&
        o.targetTier === targetMembership.tier &&
        o.billingPeriod === normalizedPeriod
    );
    if (samePending) {
      const qrDataUrl = await renderQrDataUrl(samePending.qrisPayload);
      return {
        reused: true,
        order: {
          ...samePending,
          targetTierName: samePending.tierSnapshotJson?.name || targetMembership.name,
          projectedExpiresAt: computeOrderProjectedExpiry(samePending, currentMembershipCtx, now),
          qrDataUrl,
        },
      };
    }

    // Cancel pending_payment orders for a different tier/period before issuing the new invoice
    const pendingIds = existingOpen.filter((o) => o.status === 'pending_payment').map((o) => o.id);
    if (pendingIds.length > 0) {
      await tx
        .update(vipUpgradeOrders)
        .set({ status: 'cancelled', updatedAt: now })
        .where(inArray(vipUpgradeOrders.id, pendingIds));
    }

    const quote = calculateProratedUpgradeQuote({
      now,
      targetTierRank: targetMembership.rank,
      targetPeriod: normalizedPeriod,
      targetUnitPriceIdr: unitPriceIdr,
      targetDurationDays: rawDurationDays,
      currentMembership: currentMembershipCtx,
    });

    const amountIdr = quote.finalAmountIdr;
    const durationDays = quote.durationDays;
    const annualSavingsIdr = normalizedPeriod === 'yearly' ? pricingSpec.annualSavingsIdr : 0;

    const orderCode = `VIP-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
      .randomBytes(3)
      .toString('hex')
      .toUpperCase()}`;

    const qrisPayload = merchantConfig.qrisStaticString
      ? buildDynamicQrisPayload(merchantConfig.qrisStaticString, amountIdr)
      : `JFXVIP|${orderCode}|${targetMembership.tier.toUpperCase()}|${normalizedPeriod.toUpperCase()}|IDR${amountIdr}`;

    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const tierSnapshot: VipOrderTierSnapshot = {
      tier: targetMembership.tier,
      name: targetMembership.name,
      rank: targetMembership.rank,
      billingPeriod: normalizedPeriod,
      monthlyPriceIdr: pricingSpec.monthlyPriceIdr,
      yearlyPriceIdr: pricingSpec.yearlyPriceIdr,
      monthlyDurationDays: pricingSpec.monthlyDurationDays,
      yearlyDurationDays: pricingSpec.yearlyDurationDays,
      durationDays,
      minVolumeLots: String(targetMembership.minVolumeLots),
      cashbackBonusPct: String(targetMembership.cashbackBonusPct),
      benefitsJson: Array.isArray(targetMembership.benefitsJson)
        ? targetMembership.benefitsJson
        : [],
      capturedAt: now.toISOString(),
    };

    const [created] = await tx
      .insert(vipUpgradeOrders)
      .values({
        orderCode,
        userId,
        targetMembershipId: targetMembership.id,
        targetTier: targetMembership.tier,
        previousTier: effTier.rank > 0 ? effTier.tier : null,
        billingPeriod: normalizedPeriod,
        unitPriceIdr,
        basePriceIdr: quote.basePriceIdr,
        proratedCreditIdr: quote.proratedCreditIdr,
        finalAmountIdr: quote.finalAmountIdr,
        annualSavingsIdr,
        upgradeType: quote.upgradeType,
        amountIdr,
        durationDays,
        prorationDetailsJson: quote.proration,
        tierSnapshotJson: tierSnapshot,
        qrisPayload,
        qrisImageUrl: merchantConfig.qrisImageUrl || null,
        merchantName: merchantConfig.merchantName,
        status: 'pending_payment',
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(auditLogs).values({
      actorType: 'user',
      actorId: String(userId),
      action: 'vip_qris_order_created',
      resourceType: 'vip_upgrade_order',
      resourceId: String(created.id),
      detailsJson: {
        orderCode: created.orderCode,
        targetTier: created.targetTier,
        billingPeriod: created.billingPeriod,
        basePriceIdr: created.basePriceIdr,
        proratedCreditIdr: created.proratedCreditIdr,
        amountIdr: created.amountIdr,
        durationDays: created.durationDays,
        upgradeType: created.upgradeType,
      },
    });

    const qrDataUrl = await renderQrDataUrl(created.qrisPayload);
    return {
      reused: false,
      order: {
        ...created,
        targetTierName: targetMembership.name,
        projectedExpiresAt: quote.projectedExpiresAt.toISOString(),
        qrDataUrl,
      },
    };
  });
}

export async function submitVipQrisPaymentProof(
  userId: number,
  orderId: number,
  input: { payerName: string; paymentReference: string; proofNote?: string }
) {
  const result = await db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(vipUpgradeOrders)
      .where(eq(vipUpgradeOrders.id, orderId))
      .for('update');
    if (!order || order.userId !== userId) {
      throw new LedgerError('Order upgrade VIP tidak ditemukan', 404);
    }

    const now = new Date();
    if (order.status === 'pending_payment' && order.expiresAt <= now) {
      await tx
        .update(vipUpgradeOrders)
        .set({ status: 'expired', updatedAt: now })
        .where(eq(vipUpgradeOrders.id, order.id));
      return { expired: true as const, order: null };
    }

    if (order.status !== 'pending_payment') {
      throw new LedgerError(
        `Konfirmasi hanya dapat dikirim saat status menunggu pembayaran (status saat ini: ${order.status}).`,
        409
      );
    }

    const cleanReference = input.paymentReference.trim();
    const duplicateRefs = await tx
      .select({ id: vipUpgradeOrders.id })
      .from(vipUpgradeOrders)
      .where(
        and(
          ne(vipUpgradeOrders.id, order.id),
          eq(vipUpgradeOrders.paymentReference, cleanReference),
          inArray(vipUpgradeOrders.status, ['awaiting_verification', 'paid_verified'])
        )
      )
      .limit(1);
    if (duplicateRefs.length > 0) {
      throw new LedgerError(
        'Nomor referensi pembayaran QRIS ini sudah digunakan pada transaksi lain.',
        409
      );
    }

    const [updated] = await tx
      .update(vipUpgradeOrders)
      .set({
        status: 'awaiting_verification',
        payerName: input.payerName.trim(),
        paymentReference: cleanReference,
        proofNote: input.proofNote?.trim() || null,
        updatedAt: now,
      })
      .where(and(eq(vipUpgradeOrders.id, order.id), eq(vipUpgradeOrders.status, 'pending_payment')))
      .returning();

    if (!updated) {
      throw new LedgerError('Status order berubah saat pengiriman bukti', 409);
    }

    await tx.insert(auditLogs).values({
      actorType: 'user',
      actorId: String(userId),
      action: 'vip_qris_proof_submitted',
      resourceType: 'vip_upgrade_order',
      resourceId: String(updated.id),
      detailsJson: {
        orderCode: updated.orderCode,
        payerName: updated.payerName,
        paymentReference: updated.paymentReference,
      },
    });

    const qrDataUrl = await renderQrDataUrl(updated.qrisPayload);
    return { expired: false as const, order: { ...updated, qrDataUrl } };
  });

  if (result.expired || !result.order) {
    throw new LedgerError('Tagihan QRIS telah kedaluwarsa. Silakan buat order baru.', 400);
  }
  return { order: result.order };
}

export async function cancelVipQrisOrder(userId: number, orderId: number) {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(vipUpgradeOrders)
      .where(eq(vipUpgradeOrders.id, orderId))
      .for('update');
    if (!order || order.userId !== userId) {
      throw new LedgerError('Order upgrade VIP tidak ditemukan', 404);
    }
    if (order.status !== 'pending_payment') {
      throw new LedgerError('Hanya order yang belum dibayar yang dapat dibatalkan', 409);
    }

    const [updated] = await tx
      .update(vipUpgradeOrders)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(vipUpgradeOrders.id, order.id), eq(vipUpgradeOrders.status, 'pending_payment')))
      .returning();

    return { order: updated };
  });
}

export async function listAdminVipQrisOrders(statusFilter?: string) {
  const now = new Date();
  await db
    .update(vipUpgradeOrders)
    .set({ status: 'expired', updatedAt: now })
    .where(and(eq(vipUpgradeOrders.status, 'pending_payment'), lte(vipUpgradeOrders.expiresAt, now)));

  const rows = statusFilter && statusFilter !== 'all'
    ? await db
        .select()
        .from(vipUpgradeOrders)
        .where(eq(vipUpgradeOrders.status, statusFilter))
        .orderBy(desc(vipUpgradeOrders.createdAt))
        .limit(100)
    : await db
        .select()
        .from(vipUpgradeOrders)
        .orderBy(desc(vipUpgradeOrders.createdAt))
        .limit(100);

  const userRows = await db.select().from(users);
  const tierRows = await db.select().from(memberships);
  const userMap = new Map(userRows.map((u) => [u.id, u]));
  const tierNameMap = new Map(tierRows.map((t) => [t.tier, t.name]));

  return rows.map((o) => {
    const u = userMap.get(o.userId);
    return {
      ...o,
      targetTierName: o.tierSnapshotJson?.name || tierNameMap.get(o.targetTier) || o.targetTier.toUpperCase(),
      userFirstName: u ? `${u.firstName}${u.lastName ? ` ${u.lastName}` : ''}`.trim() : `Trader #${o.userId}`,
      userName: u ? `${u.firstName}${u.lastName ? ` ${u.lastName}` : ''}`.trim() : `Trader #${o.userId}`,
      userUsername: u?.username || null,
      userTelegramId: u?.telegramId || null,
      userIbStatus: u?.ibStatus || 'unverified',
    };
  });
}

async function activateVerifiedQrisOrderTx(
  tx: DbOrTx,
  params: {
    order: typeof vipUpgradeOrders.$inferSelect;
    adminId: number | null;
    note?: string;
    paymentReferenceOverride?: string;
    actorType: 'admin' | 'system';
  }
) {
  const now = new Date();
  const { order } = params;

  const [targetMembership] = await tx
    .select()
    .from(memberships)
    .where(eq(memberships.id, order.targetMembershipId));
  if (!targetMembership || !targetMembership.isActive) {
    throw new LedgerError('Tier VIP target pada order sudah tidak aktif', 400);
  }

  const [user] = await tx.select().from(users).where(eq(users.id, order.userId)).for('update');
  if (!user) throw new LedgerError('User tidak ditemukan', 404);

  const [prevMembership] = user.membershipId
    ? await tx.select().from(memberships).where(eq(memberships.id, user.membershipId))
    : [];

  if (order.status === 'pending_payment' && order.expiresAt <= now) {
    throw new LedgerError('Tagihan QRIS telah kedaluwarsa dan tidak dapat diaktifkan.', 409);
  }

  const finalPaymentRef = params.paymentReferenceOverride?.trim() || order.paymentReference?.trim() || null;
  if (finalPaymentRef) {
    const dupPaid = await tx
      .select({ id: vipUpgradeOrders.id })
      .from(vipUpgradeOrders)
      .where(
        and(
          ne(vipUpgradeOrders.id, order.id),
          eq(vipUpgradeOrders.paymentReference, finalPaymentRef),
          inArray(vipUpgradeOrders.status, ['awaiting_verification', 'paid_verified'])
        )
      )
      .limit(1);
    if (dupPaid.length > 0) {
      throw new LedgerError(
        'Nomor referensi pembayaran QRIS ini sudah tercatat pada order lain.',
        409
      );
    }
  }

  const isSameTierActiveRenewal =
    prevMembership?.id === targetMembership.id &&
    user.membershipExpiresAt !== null &&
    user.membershipExpiresAt > now;
  const expiryAnchor = isSameTierActiveRenewal ? user.membershipExpiresAt! : now;
  const activatedExpiresAt =
    order.durationDays > 0 ? new Date(expiryAnchor.getTime() + order.durationDays * 86_400_000) : null;

  const [updatedOrder] = await tx
    .update(vipUpgradeOrders)
    .set({
      status: 'paid_verified',
      verifiedByAdminId: params.adminId,
      verificationNote: params.note || 'Pembayaran QRIS terverifikasi',
      paymentReference: finalPaymentRef,
      verifiedAt: now,
      activatedExpiresAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(vipUpgradeOrders.id, order.id),
        inArray(vipUpgradeOrders.status, ['pending_payment', 'awaiting_verification'])
      )
    )
    .returning();

  if (!updatedOrder) {
    throw new LedgerError('Order sudah diproses atau statusnya tidak valid', 409);
  }

  // Apply when upgrading rank, renewing active timed tier, or reactivating expired/empty membership
  const prevRank = prevMembership?.rank ?? 0;
  const shouldApplyMembership =
    !user.membershipId ||
    targetMembership.rank > prevRank ||
    (targetMembership.rank === prevRank && user.membershipExpiresAt !== null) ||
    (user.membershipExpiresAt !== null && user.membershipExpiresAt <= now);

  if (shouldApplyMembership) {
    const billingPeriodLabel = order.billingPeriod === 'yearly' ? 'Tahunan' : 'Bulanan';
    await tx
      .update(users)
      .set({
        membershipId: targetMembership.id,
        vipOverrideManual: true,
        membershipActivatedAt: isSameTierActiveRenewal && user.membershipActivatedAt ? user.membershipActivatedAt : now,
        membershipExpiresAt: activatedExpiresAt,
        membershipBillingPeriod: order.billingPeriod === 'yearly' ? 'yearly' : 'monthly',
        updatedAt: now,
      })
      .where(eq(users.id, user.id));

    await tx.insert(membershipHistory).values({
      userId: user.id,
      previousMembershipId: prevMembership?.id ?? null,
      newMembershipId: targetMembership.id,
      previousTier: prevMembership?.tier ?? order.previousTier ?? null,
      newTier: targetMembership.tier,
      source: 'qris_purchase',
      reason: isSameTierActiveRenewal
        ? `Perpanjangan VIP ${billingPeriodLabel} (${order.durationDays} hari) via QRIS (${order.orderCode}) · Rp ${order.amountIdr.toLocaleString('id-ID')}`
        : `Pembelian VIP ${billingPeriodLabel} (${order.durationDays} hari) via QRIS (${order.orderCode}) · Rp ${order.amountIdr.toLocaleString('id-ID')}`,
      changedByAdminId: params.adminId,
      expiresAt: activatedExpiresAt,
    });
  }

  await tx.insert(notifications).values({
    userId: user.id,
    title: `Pembayaran QRIS Terverifikasi · ${targetMembership.name} Aktif`,
    body: `Upgrade tier ${targetMembership.name} untuk order ${order.orderCode} telah diverifikasi dan diaktifkan.`,
    category: 'announcement',
  });

  await tx.insert(auditLogs).values({
    actorType: params.actorType,
    actorId: params.adminId !== null ? String(params.adminId) : 'qris_webhook',
    action: 'vip_qris_order_verified_and_activated',
    resourceType: 'vip_upgrade_order',
    resourceId: String(order.id),
    detailsJson: {
      orderCode: order.orderCode,
      userId: user.id,
      targetTier: targetMembership.tier,
      amountIdr: order.amountIdr,
      activatedExpiresAt: activatedExpiresAt?.toISOString() ?? null,
    },
  });

  await evaluateUserAchievementsTx(tx, user.id, targetMembership.tier);

  return updatedOrder;
}

export async function adminReviewVipQrisOrder(
  orderId: number,
  adminId: number,
  input: { action: 'approve' | 'reject'; note?: string; verifiedAmountIdr?: number }
) {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(vipUpgradeOrders)
      .where(eq(vipUpgradeOrders.id, orderId))
      .for('update');
    if (!order) {
      throw new LedgerError('Order QRIS tidak ditemukan', 404);
    }

    if (!['pending_payment', 'awaiting_verification'].includes(order.status)) {
      throw new LedgerError(`Order sudah berstatus ${order.status} dan tidak bisa diproses ulang`, 409);
    }

    if (input.action === 'approve') {
      if (input.verifiedAmountIdr !== undefined && input.verifiedAmountIdr !== order.amountIdr) {
        throw new LedgerError(
          `Nominal pembayaran (Rp ${input.verifiedAmountIdr.toLocaleString('id-ID')}) tidak sesuai dengan tagihan order (Rp ${order.amountIdr.toLocaleString('id-ID')}).`,
          400
        );
      }

      const verified = await activateVerifiedQrisOrderTx(tx, {
        order,
        adminId,
        note: input.note,
        actorType: 'admin',
      });
      return { order: verified };
    }

    const now = new Date();
    const [rejected] = await tx
      .update(vipUpgradeOrders)
      .set({
        status: 'rejected',
        verifiedByAdminId: adminId,
        verificationNote: input.note?.trim() || 'Pembayaran QRIS ditolak / bukti tidak valid',
        verifiedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(vipUpgradeOrders.id, order.id),
          inArray(vipUpgradeOrders.status, ['pending_payment', 'awaiting_verification'])
        )
      )
      .returning();

    if (!rejected) {
      throw new LedgerError('Order sudah diproses atau tidak dapat ditolak', 409);
    }

    await tx.insert(notifications).values({
      userId: order.userId,
      title: `Verifikasi QRIS ${order.orderCode} Ditolak`,
      body: rejected.verificationNote || 'Mohon periksa bukti transfer dan buat order QRIS baru jika diperlukan.',
      category: 'announcement',
    });

    await tx.insert(auditLogs).values({
      actorType: 'admin',
      actorId: String(adminId),
      action: 'vip_qris_order_rejected',
      resourceType: 'vip_upgrade_order',
      resourceId: String(order.id),
      detailsJson: {
        orderCode: order.orderCode,
        note: rejected.verificationNote,
      },
    });

    return { order: rejected };
  });
}

export async function processSignedQrisWebhook(rawBody: string, signatureHeader: string) {
  const secret = process.env.QRIS_WEBHOOK_SECRET?.trim();
  if (!secret) {
    throw new LedgerError('QRIS webhook secret is not configured', 503);
  }

  const normalizedSig = signatureHeader.replace(/^sha256=/i, '').trim();
  const expectedSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  const sigBuf = Buffer.from(normalizedSig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new LedgerError('Invalid QRIS webhook signature', 401);
  }

  let payload: {
    orderCode?: string;
    amountIdr?: number;
    status?: string;
    paymentReference?: string;
  };
  try {
    payload = JSON.parse(rawBody) as typeof payload;
  } catch {
    throw new LedgerError('Invalid webhook JSON payload', 400);
  }

  const orderCode = String(payload.orderCode || '').trim();
  const statusUpper = String(payload.status || '').trim().toUpperCase();
  const amountIdr = Number(payload.amountIdr);

  if (!orderCode || !Number.isFinite(amountIdr) || amountIdr <= 0) {
    throw new LedgerError('Webhook missing valid orderCode or amountIdr', 400);
  }
  if (!['PAID', 'SETTLED', 'SUCCESS'].includes(statusUpper)) {
    return { ignored: true, reason: `Non-final status: ${statusUpper}` };
  }

  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(vipUpgradeOrders)
      .where(eq(vipUpgradeOrders.orderCode, orderCode))
      .for('update');
    if (!order) {
      throw new LedgerError('Order QRIS tidak ditemukan', 404);
    }
    if (order.status === 'paid_verified') {
      return { duplicate: true, order };
    }
    if (!['pending_payment', 'awaiting_verification'].includes(order.status)) {
      throw new LedgerError(`Order tidak dapat diaktifkan dari status ${order.status}`, 409);
    }
    if (Math.round(amountIdr) !== order.amountIdr) {
      throw new LedgerError('Nominal webhook tidak cocok dengan tagihan order', 400);
    }

    const updated = await activateVerifiedQrisOrderTx(tx, {
      order,
      adminId: null,
      note: 'Pembayaran QRIS terkonfirmasi otomatis via webhook terverifikasi',
      paymentReferenceOverride: payload.paymentReference?.trim() || undefined,
      actorType: 'system',
    });

    return { duplicate: false, order: updated };
  });
}
