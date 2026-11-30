export type BillingPeriod = 'monthly' | 'yearly';

export interface VipProrationBreakdown {
  applied: boolean;
  previousTier: string | null;
  previousTierName: string | null;
  previousBillingPeriod: BillingPeriod | null;
  previousUnitPriceIdr: number;
  remainingDays: number;
  totalDays: number;
  rawCreditIdr: number;
  creditIdr: number;
  minPayableFloorIdr: number;
  ruleNoteId: string;
  ruleNoteEn: string;
}

export interface VipOrderTierSnapshot {
  tier: string;
  name: string;
  rank: number;
  billingPeriod: BillingPeriod;
  monthlyPriceIdr: number | null;
  yearlyPriceIdr: number | null;
  monthlyDurationDays: number;
  yearlyDurationDays: number;
  durationDays: number;
  minVolumeLots: string;
  cashbackBonusPct: string;
  benefitsJson: string[];
  capturedAt: string;
}

export interface ProposedVipTierDefault {
  tier: 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond';
  minVolumeLots: number;
  monthlyPriceIdr: number;
  yearlyPriceIdr: number;
  monthlyDurationDays: number;
  yearlyDurationDays: number;
}

/**
 * Proposed default pricing matrix.
 * Authoritative runtime prices live in PostgreSQL (`memberships`) and are editable via Admin Dashboard.
 */
export const PROPOSED_VIP_TIER_DEFAULTS: Record<
  'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond',
  ProposedVipTierDefault
> = {
  bronze: {
    tier: 'bronze',
    minVolumeLots: 0,
    monthlyPriceIdr: 99_000,
    yearlyPriceIdr: 990_000,
    monthlyDurationDays: 30,
    yearlyDurationDays: 365,
  },
  silver: {
    tier: 'silver',
    minVolumeLots: 10,
    monthlyPriceIdr: 199_000,
    yearlyPriceIdr: 1_990_000,
    monthlyDurationDays: 30,
    yearlyDurationDays: 365,
  },
  gold: {
    tier: 'gold',
    minVolumeLots: 50,
    monthlyPriceIdr: 499_000,
    yearlyPriceIdr: 4_990_000,
    monthlyDurationDays: 30,
    yearlyDurationDays: 365,
  },
  platinum: {
    tier: 'platinum',
    minVolumeLots: 200,
    monthlyPriceIdr: 999_000,
    yearlyPriceIdr: 9_990_000,
    monthlyDurationDays: 30,
    yearlyDurationDays: 365,
  },
  diamond: {
    tier: 'diamond',
    minVolumeLots: 500,
    monthlyPriceIdr: 1_999_000,
    yearlyPriceIdr: 19_990_000,
    monthlyDurationDays: 30,
    yearlyDurationDays: 365,
  },
};

export const LEGACY_V1_QRIS_PRICES_IDR: Record<string, number> = {
  bronze: 49_000,
  silver: 99_000,
  gold: 249_000,
  platinum: 499_000,
  diamond: 999_000,
};

export const MIN_QRIS_PAYABLE_IDR = 10_000;

export function sanitizeBillingPeriods(raw: unknown): BillingPeriod[] {
  if (!Array.isArray(raw)) return ['monthly', 'yearly'];
  const valid = raw.filter(
    (p): p is BillingPeriod => p === 'monthly' || p === 'yearly'
  );
  const uniq = Array.from(new Set(valid));
  return uniq.length > 0 ? uniq : ['monthly', 'yearly'];
}

export function computeAnnualSavings(
  monthlyPriceIdr: number | null | undefined,
  yearlyPriceIdr: number | null | undefined
): {
  twelveMonthTotalIdr: number;
  savingsIdr: number;
  equivalentFreeMonths: number;
} {
  const m = typeof monthlyPriceIdr === 'number' && Number.isFinite(monthlyPriceIdr) && monthlyPriceIdr > 0
    ? Math.round(monthlyPriceIdr)
    : 0;
  const y = typeof yearlyPriceIdr === 'number' && Number.isFinite(yearlyPriceIdr) && yearlyPriceIdr > 0
    ? Math.round(yearlyPriceIdr)
    : 0;
  if (m <= 0 || y <= 0) {
    return { twelveMonthTotalIdr: 0, savingsIdr: 0, equivalentFreeMonths: 0 };
  }
  const twelveMonthTotalIdr = m * 12;
  const savingsIdr = Math.max(0, twelveMonthTotalIdr - y);
  const equivalentFreeMonths = Number((savingsIdr / m).toFixed(1));
  return { twelveMonthTotalIdr, savingsIdr, equivalentFreeMonths };
}

export function resolveMembershipPricingSpec(
  row: {
    tier: string;
    monthlyPriceIdr?: number | null;
    yearlyPriceIdr?: number | null;
    qrisPriceIdr?: number | null;
    monthlyDurationDays?: number | null;
    yearlyDurationDays?: number | null;
    durationDays?: number | null;
    availableBillingPeriodsJson?: unknown;
  },
  fallbackMonthlyDurationDays = 30
): {
  monthlyPriceIdr: number | null;
  yearlyPriceIdr: number | null;
  monthlyDurationDays: number;
  yearlyDurationDays: number;
  availableBillingPeriods: BillingPeriod[];
  annualSavingsIdr: number;
  twelveMonthTotalIdr: number;
  equivalentFreeMonths: number;
} {
  const hasMonthly =
    row.monthlyPriceIdr !== null &&
    row.monthlyPriceIdr !== undefined &&
    Number(row.monthlyPriceIdr) > 0;
  const hasQris =
    row.qrisPriceIdr !== null &&
    row.qrisPriceIdr !== undefined &&
    Number(row.qrisPriceIdr) > 0;

  // Admin PATCH keeps monthlyPriceIdr and qrisPriceIdr synchronized.
  // If they differ, qrisPriceIdr was updated directly via legacy DB script/test, so honor it for monthly.
  const monthlyPriceIdr =
    hasQris &&
    hasMonthly &&
    Math.round(Number(row.qrisPriceIdr)) !== Math.round(Number(row.monthlyPriceIdr))
      ? Math.round(Number(row.qrisPriceIdr))
      : hasMonthly
      ? Math.round(Number(row.monthlyPriceIdr))
      : hasQris
      ? Math.round(Number(row.qrisPriceIdr))
      : null;

  const yearlyPriceIdr =
    row.yearlyPriceIdr !== null && row.yearlyPriceIdr !== undefined && Number(row.yearlyPriceIdr) > 0
      ? Math.round(Number(row.yearlyPriceIdr))
      : monthlyPriceIdr !== null
      ? monthlyPriceIdr * 10
      : null;

  const monthlyDurationDays =
    row.monthlyDurationDays && row.monthlyDurationDays > 0
      ? Math.round(row.monthlyDurationDays)
      : row.durationDays && row.durationDays > 0
      ? Math.round(row.durationDays)
      : fallbackMonthlyDurationDays > 0
      ? fallbackMonthlyDurationDays
      : 30;

  const yearlyDurationDays =
    row.yearlyDurationDays && row.yearlyDurationDays > 0
      ? Math.round(row.yearlyDurationDays)
      : 365;

  const availableBillingPeriods = sanitizeBillingPeriods(row.availableBillingPeriodsJson);
  const { twelveMonthTotalIdr, savingsIdr, equivalentFreeMonths } = computeAnnualSavings(
    monthlyPriceIdr,
    yearlyPriceIdr
  );

  return {
    monthlyPriceIdr,
    yearlyPriceIdr,
    monthlyDurationDays,
    yearlyDurationDays,
    availableBillingPeriods,
    annualSavingsIdr: savingsIdr,
    twelveMonthTotalIdr,
    equivalentFreeMonths,
  };
}

export function calculateProratedUpgradeQuote(params: {
  now: Date;
  targetTierRank: number;
  targetPeriod: BillingPeriod;
  targetUnitPriceIdr: number;
  targetDurationDays: number;
  currentMembership: {
    tier: string;
    name: string;
    rank: number;
    billingPeriod: BillingPeriod | null;
    unitPriceIdr: number;
    durationDays: number;
    isPaidTimed: boolean;
    expiresAt: Date | null;
  } | null;
}): {
  upgradeType: 'new_purchase' | 'renewal' | 'prorated_upgrade' | 'direct_upgrade';
  basePriceIdr: number;
  proratedCreditIdr: number;
  finalAmountIdr: number;
  durationDays: number;
  projectedExpiresAt: Date;
  proration: VipProrationBreakdown;
} {
  const { now, targetTierRank, targetUnitPriceIdr, targetDurationDays, currentMembership } = params;
  const basePriceIdr = Math.max(0, Math.round(targetUnitPriceIdr));
  const durationDays = Math.max(1, Math.round(targetDurationDays));

  // Same-tier timed renewal extends cumulatively from existing expiration date
  if (
    currentMembership &&
    currentMembership.rank === targetTierRank &&
    currentMembership.isPaidTimed &&
    currentMembership.expiresAt &&
    currentMembership.expiresAt > now
  ) {
    const projectedExpiresAt = new Date(
      currentMembership.expiresAt.getTime() + durationDays * 86_400_000
    );
    return {
      upgradeType: 'renewal',
      basePriceIdr,
      proratedCreditIdr: 0,
      finalAmountIdr: basePriceIdr,
      durationDays,
      projectedExpiresAt,
      proration: {
        applied: false,
        previousTier: currentMembership.tier,
        previousTierName: currentMembership.name,
        previousBillingPeriod: currentMembership.billingPeriod,
        previousUnitPriceIdr: currentMembership.unitPriceIdr,
        remainingDays: Math.ceil(
          (currentMembership.expiresAt.getTime() - now.getTime()) / 86_400_000
        ),
        totalDays: currentMembership.durationDays,
        rawCreditIdr: 0,
        creditIdr: 0,
        minPayableFloorIdr: MIN_QRIS_PAYABLE_IDR,
        ruleNoteId:
          'Perpanjangan tier sama: sisa masa aktif Anda ditambahkan penuh ke masa berlaku baru setelah pembayaran diverifikasi.',
        ruleNoteEn:
          'Same-tier renewal: remaining active days are preserved and extended cumulatively once payment is verified.',
      },
    };
  }

  // Prorated upgrade when user has an active paid timed lower tier
  if (
    currentMembership &&
    targetTierRank > currentMembership.rank &&
    currentMembership.isPaidTimed &&
    currentMembership.expiresAt &&
    currentMembership.expiresAt > now &&
    currentMembership.unitPriceIdr > 0 &&
    currentMembership.durationDays > 0
  ) {
    const remainingMs = Math.max(0, currentMembership.expiresAt.getTime() - now.getTime());
    const totalMs = Math.max(1, currentMembership.durationDays * 86_400_000);
    const remainingFraction = Math.min(1, remainingMs / totalMs);
    const remainingDays = Math.max(1, Math.round(remainingMs / 86_400_000));
    const rawCreditIdr = Math.round(currentMembership.unitPriceIdr * remainingFraction);
    const minFloor = Math.min(basePriceIdr, MIN_QRIS_PAYABLE_IDR);
    const maxAllowedCredit = Math.max(0, basePriceIdr - minFloor);
    const creditIdr = Math.max(0, Math.min(rawCreditIdr, maxAllowedCredit));
    const finalAmountIdr = Math.max(minFloor, basePriceIdr - creditIdr);
    const projectedExpiresAt = new Date(now.getTime() + durationDays * 86_400_000);

    return {
      upgradeType: creditIdr > 0 ? 'prorated_upgrade' : 'direct_upgrade',
      basePriceIdr,
      proratedCreditIdr: creditIdr,
      finalAmountIdr,
      durationDays,
      projectedExpiresAt,
      proration: {
        applied: creditIdr > 0,
        previousTier: currentMembership.tier,
        previousTierName: currentMembership.name,
        previousBillingPeriod: currentMembership.billingPeriod,
        previousUnitPriceIdr: currentMembership.unitPriceIdr,
        remainingDays,
        totalDays: currentMembership.durationDays,
        rawCreditIdr,
        creditIdr,
        minPayableFloorIdr: minFloor,
        ruleNoteId: `Kredit prorata sisa ${remainingDays}/${currentMembership.durationDays} hari dari ${currentMembership.name} (Rp${currentMembership.unitPriceIdr.toLocaleString('id-ID')}) dipotong langsung dari harga paket baru. Masa aktif paket baru berlaku penuh ${durationDays} hari setelah verifikasi.`,
        ruleNoteEn: `Prorated credit for ${remainingDays}/${currentMembership.durationDays} remaining days of ${currentMembership.name} (Rp${currentMembership.unitPriceIdr.toLocaleString('id-ID')}) is deducted from the new plan. The new tier runs a full ${durationDays} days upon payment verification.`,
      },
    };
  }

  const projectedExpiresAt = new Date(now.getTime() + durationDays * 86_400_000);
  return {
    upgradeType: currentMembership && targetTierRank > currentMembership.rank ? 'direct_upgrade' : 'new_purchase',
    basePriceIdr,
    proratedCreditIdr: 0,
    finalAmountIdr: basePriceIdr,
    durationDays,
    projectedExpiresAt,
    proration: {
      applied: false,
      previousTier: currentMembership?.tier ?? null,
      previousTierName: currentMembership?.name ?? null,
      previousBillingPeriod: currentMembership?.billingPeriod ?? null,
      previousUnitPriceIdr: 0,
      remainingDays: 0,
      totalDays: 0,
      rawCreditIdr: 0,
      creditIdr: 0,
      minPayableFloorIdr: MIN_QRIS_PAYABLE_IDR,
      ruleNoteId: 'Pembelian penuh berlaku langsung setelah pembayaran QRIS terverifikasi.',
      ruleNoteEn: 'Full period membership activates upon QRIS payment verification.',
    },
  };
}

export function formatIdr(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return 'Rp0';
  return `Rp${Math.round(amount).toLocaleString('id-ID')}`;
}
