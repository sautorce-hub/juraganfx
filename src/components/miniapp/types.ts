import type { RebateSystemConfig } from '../../lib/rebateCatalog.ts';
import type { FeatureGateKey, IbVerificationStatus, MembershipStatus, MembershipTierSlug } from '../../lib/featureGates.ts';
import type { BillingPeriod, VipOrderTierSnapshot, VipProrationBreakdown } from '../../lib/vipPricing.ts';

export type MiniAppView =
  | 'home'
  | 'onboarding'
  | 'brokers'
  | 'rewards'
  | 'wallet'
  | 'referral'
  | 'profile'
  | 'vip'
  | 'accounts'
  | 'cashback'
  | 'signals'
  | 'scanner'
  | 'ai_outlook'
  | 'journal'
  | 'risk_guardian'
  | 'community'
  | 'vip_chat'
  | 'badges'
  | 'exclusive_indicators'
  | 'concierge'
  | 'market'
  | 'calendar'
  | 'calculators'
  | 'academy'
  | 'leaderboard'
  | 'promotions'
  | 'notifications'
  | 'support'
  | 'terms';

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

export interface FeatureAccessSnapshot {
  ibVerified: boolean;
  brokerConnected?: boolean;
  hasActiveMembership?: boolean;
  membershipStatus?: MembershipStatus;
  membershipExpiresAt?: string | null;
  isVipSuperAdmin?: boolean;
  ibStatus: IbVerificationStatus;
  ibStatusReason: string | null;
  ibVerifiedAt: string | null;
  verifiedAccountsCount: number;
  hasEarnedBalance: boolean;
  availableBalanceUsd: number;
  reservedBalanceUsd: number;
  currentTier: MembershipTierSlug | 'unverified';
  currentRank: number;
  aiDailyQuota: number;
  verifiedLots: number;
  gates: Record<FeatureGateKey, FeatureGateStatusDto>;
}

export interface VipTierRecord {
  id: number;
  tier: string;
  name: string;
  rank: number;
  icon?: string;
  color?: string;
  badgeStyle?: string;
  descriptionId?: string;
  descriptionEn?: string;
  durationDays?: number | null;
  monthlyDurationDays?: number;
  yearlyDurationDays?: number;
  isSubscriptionRequired?: boolean;
  isActive?: boolean;
  cashbackBonusPct: string;
  aiDailyQuota?: number;
  minVerifiedAccounts: number;
  minVolumeLots: string;
  minLifetimeCashbackUsd: string;
  vipSignalsAccess: boolean;
  withdrawalPriority: string;
  birthdayBonusPoints: number;
  monthlyBonusPoints: number;
  qrisPriceIdr?: number | null;
  monthlyPriceIdr?: number | null;
  yearlyPriceIdr?: number | null;
  availableBillingPeriods?: BillingPeriod[];
  annualSavingsIdr?: number;
  equivalentFreeMonths?: number;
  qrisEnabled?: boolean;
  featuresJson?: Record<string, boolean>;
  eligibilityRulesJson?: Record<string, unknown>;
  benefitsJson: string[];
}

export interface VipUpgradeQuoteDto {
  upgradeType: 'new_purchase' | 'renewal' | 'prorated_upgrade' | 'direct_upgrade';
  basePriceIdr: number;
  proratedCreditIdr: number;
  finalAmountIdr: number;
  durationDays: number;
  projectedExpiresAt: string;
  proration: VipProrationBreakdown;
}

export interface VipKejarLotStatus {
  verifiedLots: number;
  verifiedLotsStr: string;
  requiredLots: number;
  remainingLots: number;
  targetTier: string | null;
  targetTierName: string | null;
  progressPct: number;
  eligibilityPeriodDays: number | null;
  eligibilityLabelId: string;
  eligibilityLabelEn: string;
  qualifiedWithoutPurchase: boolean;
  rebateEligibleViaPaidVip: boolean;
}

export interface VipQrisOrderDto {
  id: number;
  orderCode: string;
  userId: number;
  targetMembershipId: number;
  targetTier: string;
  targetTierName: string;
  previousTier: string | null;
  billingPeriod: BillingPeriod;
  unitPriceIdr: number;
  basePriceIdr: number;
  proratedCreditIdr: number;
  finalAmountIdr: number;
  annualSavingsIdr: number;
  upgradeType: string;
  amountIdr: number;
  durationDays: number;
  prorationDetailsJson?: VipProrationBreakdown | null;
  tierSnapshotJson?: VipOrderTierSnapshot | null;
  projectedExpiresAt?: string | null;
  qrisPayload: string | null;
  qrisImageUrl: string | null;
  qrDataUrl?: string | null;
  payerName: string | null;
  paymentReference: string | null;
  proofNote: string | null;
  status: string;
  verificationNote: string | null;
  submittedAt: string | null;
  verifiedAt: string | null;
  activatedExpiresAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface VipUpgradeTierOption {
  id: number;
  tier: string;
  name: string;
  rank: number;
  color: string;
  cashbackBonusPct: string;
  minVolumeLots: string;
  aiDailyQuota: number;
  vipSignalsAccess: boolean;
  withdrawalPriority: string;
  durationDays: number;
  monthlyDurationDays: number;
  yearlyDurationDays: number;
  qrisPriceIdr: number | null;
  monthlyPriceIdr: number | null;
  yearlyPriceIdr: number | null;
  availableBillingPeriods: BillingPeriod[];
  annualSavingsIdr: number;
  twelveMonthTotalIdr: number;
  equivalentFreeMonths: number;
  qrisEnabled: boolean;
  isCurrent: boolean;
  isHigherThanCurrent: boolean;
  isRenewable?: boolean;
  monthlyEligible: boolean;
  yearlyEligible: boolean;
  eligibleForQris: boolean;
  monthlyQuote: VipUpgradeQuoteDto | null;
  yearlyQuote: VipUpgradeQuoteDto | null;
  benefitsJson: string[];
  descriptionId: string;
  descriptionEn: string;
}

export interface VipUpgradeOptionsPayload {
  ibVerified: boolean;
  brokerConnected?: boolean;
  hasActiveMembership?: boolean;
  membershipStatus?: MembershipStatus;
  isVipSuperAdmin: boolean;
  currentTier: string;
  currentRank: number;
  verifiedLots: string;
  lotsProgressPct: number;
  lotsRemainingToNext: string;
  billingPeriod?: 'monthly' | 'yearly' | 'volume_lots' | 'admin_grant' | null;
  startDate?: string | null;
  expirationDate?: string | null;
  renewalStatus?: 'manual' | 'auto_volume' | 'none';
  autoRenewalSupported?: boolean;
  paymentStatus?: string;
  kejarLot?: VipKejarLotStatus;
  nextTier: VipUpgradeTierOption | null;
  nextQrisTier: VipUpgradeTierOption | null;
  qrisConfigured: boolean;
  merchant: {
    merchantName: string;
    hasStaticString: boolean;
    hasMerchantQr?: boolean;
    qrisImageUrl: string | null;
    instructionsId: string;
    instructionsEn: string;
  };
  tiers: VipUpgradeTierOption[];
  activeOrder: VipQrisOrderDto | null;
  orders: VipQrisOrderDto[];
}

export interface VipSummaryPayload {
  ibVerified?: boolean;
  brokerConnected?: boolean;
  hasActiveMembership?: boolean;
  membershipStatus?: MembershipStatus;
  membershipExpiresAt?: string | null;
  membershipActivatedAt?: string | null;
  isVipSuperAdmin?: boolean;
  vipAccess?: boolean;
  ibStatus?: IbVerificationStatus;
  currentTier: VipTierRecord | null;
  effectiveTier?: VipTierRecord | null;
  nextTier: VipTierRecord | null;
  allTiers: VipTierRecord[];
  vipOverrideManual: boolean;
  aiDailyQuota?: number;
  activationDate?: string | null;
  startDate?: string | null;
  expirationDate?: string | null;
  billingPeriod?: 'monthly' | 'yearly' | 'volume_lots' | 'admin_grant' | null;
  renewalStatus?: 'manual' | 'auto_volume' | 'none';
  autoRenewalSupported?: boolean;
  paymentStatus?: string;
  kejarLot?: VipKejarLotStatus;
  isExpired?: boolean;
  features?: Record<string, boolean>;
  verifiedAccountsCount?: number;
  accountAgeDays?: number;
  verifiedLots: string;
  lifetimeCashbackUsd: string;
  lotsProgressPct: number;
  lotsRemainingToNext: string;
  cashbackProgressPct: number;
  cashbackRemainingToNext: string;
  overallProgressPct: number;
  vipSignalAccess?: boolean;
  history?: Array<{
    id: number;
    previousTier: string | null;
    newTier: string;
    source?: string;
    changeType?: string;
    reason: string | null;
    createdAt: string;
  }>;
}

export interface RewardRedemptionRecord {
  id: number;
  itemId: number;
  pointsSpent: number;
  rewardType: string;
  valueNumeric: string;
  status: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface MarketFeedHealth {
  connectionStatus: 'connected' | 'degraded' | 'unavailable';
  supportedCount: number;
  syncedCount: number;
  lastUpdatedAt: string | null;
  providerConfigured: boolean;
  activeSymbols: string[];
}

export interface AiRateLimitStatusDto {
  isRateLimited: boolean;
  cooldownUntil: string | null;
  retryAfterSeconds: number;
  consecutive429: number;
  message: string | null;
}

export interface ScannerTelemetryDto {
  lastScanAt: string | null;
  lastPriceUpdateAt: string | null;
  pairsChecked: string[];
  timeframesChecked: string[];
  setupsEvaluated: number;
  signalsGenerated: number;
  signalsUpdated: number;
  formationPaused?: boolean;
  waitFilteredReasons: Array<{
    symbol: string;
    timeframe: string;
    strategy: string;
    reasons: string[];
  }>;
  pairErrors: Array<{ symbol: string; message: string }>;
  aiRateLimit: AiRateLimitStatusDto;
}

export interface IndicatorOverlaySeriesDto {
  ema20: Array<{ time: number; value: number }>;
  ema50: Array<{ time: number; value: number }>;
  ema200: Array<{ time: number; value: number }>;
  bbUpper: Array<{ time: number; value: number }>;
  bbMiddle: Array<{ time: number; value: number }>;
  bbLower: Array<{ time: number; value: number }>;
}

export type SignalMilestoneKey =
  | 'TP1_HIT'
  | 'TP2_HIT'
  | 'TP3_HIT'
  | 'BE_ACTIVE'
  | 'SL_HIT'
  | 'BE_CLOSED'
  | 'EXPIRED';

export interface SignalMilestoneEventDto {
  id: number;
  signalId: number;
  milestoneKey: SignalMilestoneKey;
  instrument: string;
  direction: string;
  timeframe: string;
  entryPrice: string | null;
  levelPrice: string | null;
  beLevel: string | null;
  pips: number | null;
  pipUnit: 'points' | 'pips';
  pnlPct: number | null;
  partialTp1?: boolean;
  realizedR?: number | null;
  createdAt: string;
}

export type AiSignalValidationDecision = 'APPROVED' | 'REJECTED' | 'WAITING' | 'UNAVAILABLE';

export type AiMarketBias = 'Bullish' | 'Bearish' | 'Neutral';

export interface AiConfidenceFactor {
  factor: string;
  impact: 'positive' | 'negative' | 'neutral';
  detail: string;
}

export interface SignalAiMetadata {
  aiMarketBias: AiMarketBias;
  aiValidation: AiSignalValidationDecision;
  aiConfidenceScore: number | null;
  aiConfidenceFactors?: AiConfidenceFactor[];
  idealEntryZone?: string | null;
  aiSummary: string;
  supportingFactors: string[];
  mainRisks: string[];
  invalidationConditions: string;
  rejectionReason: string | null;
  provider: string;
  model: string;
  isAiGenerated: boolean;
  aiStatus: string;
  analyzedAt: string;
  recordId?: number | null;
}

export interface PairAiMarketSummaryTimeframeRow {
  timeframe: 'M5' | 'M15' | 'M30' | 'H1';
  bias: AiMarketBias;
  price: number | null;
  rsi14: number | null;
  adx14: number | null;
  atr14: number | null;
  macdHistogram: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  bollingerPercentB: number | null;
  structureLabel: string;
  support: number | null;
  resistance: number | null;
  isStale: boolean;
  lastCandleAt: string | null;
}

export interface PairAiMarketSummaryDto {
  instrument: string;
  language: 'id' | 'en';
  aiMarketBias: AiMarketBias;
  aiConfidenceScore: number | null;
  aiConfidenceFactors: AiConfidenceFactor[];
  aiAvailable: boolean;
  isAiGenerated: boolean;
  aiStatus: string;
  cached: boolean;
  timeframeAlignmentSummary: string;
  summary: string;
  supportLevels: number[];
  resistanceLevels: number[];
  breakoutRiskNote: string;
  entryZoneNote: string;
  mainRisks: string[];
  upcomingHighImpactEvents: Array<{
    title: string;
    currency: string;
    impact: string;
    eventTime: string;
  }>;
  timeframes: PairAiMarketSummaryTimeframeRow[];
  candleWatermark: string;
  analyzedAt: string;
  provider: string;
  model: string;
  errorMessage?: string | null;
  riskDisclosure: string;
}

export interface AiRejectedSetupItem {
  recordId: number;
  symbol: string;
  timeframe: string;
  direction: string;
  strategyCode: string;
  aiValidation: AiSignalValidationDecision;
  aiMarketBias: AiMarketBias;
  aiConfidenceScore: number | null;
  aiConfidenceFactors?: AiConfidenceFactor[];
  idealEntryZone?: string | null;
  rejectionReason: string;
  aiSummary: string;
  supportingFactors?: string[];
  mainRisks: string[];
  invalidationConditions?: string | null;
  analyzedAt: string;
}

export interface AiValidationGroupStats {
  totalSignals: number;
  activeCount: number;
  wins: number;
  losses: number;
  breakEvens: number;
  expiredCount: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  netR: number;
}

export interface AiSignalValidationEvaluationDto {
  totalEvaluated: number;
  approvedCount: number;
  rejectedCount: number;
  waitingCount: number;
  unavailableCount: number;
  withAiValidation: AiValidationGroupStats;
  withoutAiValidation: AiValidationGroupStats;
  byPair: Array<{
    pair: string;
    approvedCount: number;
    rejectedCount: number;
    waitingCount: number;
    unavailableCount: number;
    approvedWins: number;
    approvedLosses: number;
    approvedWinRatePct: number;
    unvalidatedWins: number;
    unvalidatedLosses: number;
    unvalidatedWinRatePct: number;
  }>;
  byTimeframe: Array<{
    timeframe: string;
    approvedCount: number;
    rejectedCount: number;
    waitingCount: number;
    unavailableCount: number;
    approvedWins: number;
    approvedLosses: number;
    approvedWinRatePct: number;
    unvalidatedWins: number;
    unvalidatedLosses: number;
    unvalidatedWinRatePct: number;
  }>;
}

export interface TradingSignalItem {
  id: number;
  signalKey?: string | null;
  instrument: string;
  decimals?: number;
  direction: string;
  entryRange: string;
  entryMin?: string | null;
  entryMax?: string | null;
  stopLoss: string;
  stopLossNum?: string | null;
  tp1: string;
  tp1Num?: string | null;
  tp2: string | null;
  tp2Num?: string | null;
  tp3: string | null;
  tp3Num?: string | null;
  riskReward: string;
  timeframe: string;
  strategyCode?: string | null;
  confluenceScore?: number;
  marketTrend?: string | null;
  indicatorsJson?: Record<string, unknown> | null;
  marketStructureJson?: Record<string, unknown> | null;
  supportingLevelsJson?: Record<string, unknown> | null;
  confidenceReasonsJson?: string[] | null;
  trendStrengthJson?: {
    bullishPct: number;
    bearishPct: number;
    dominant: 'bullish' | 'bearish' | 'neutral';
    trendLabel: string;
    emaAlignment: string;
    summary: string;
  } | null;
  aiMeta?: SignalAiMetadata | null;
  invalidationConditions?: string | null;
  minMembershipTier?: string;
  mfeR?: string | null;
  maeR?: string | null;
  realizedR?: string | null;
  durationMinutes?: number | null;
  closedAt?: string | null;
  expiresAt?: string | null;
  candleTime?: string | null;
  entryTriggeredAt?: string | null;
  analysis: string;
  vipOnly?: boolean;
  locked?: boolean;
  status: string;
  publishedAt: string;
  entryPriceUsed?: number | null;
  exitPriceUsed?: number | null;
  currentPrice?: string | null;
  currentPriceSource?: string | null;
  currentPriceAt?: string | null;
  pipUnit?: 'points' | 'pips';
  pointSize?: number;
  tickSize?: number;
  pipSize?: number;
  runningPips?: number | null;
  runningPipsEquivalent?: number | null;
  runningPnlPct?: number | null;
  realizedPips?: number | null;
  realizedPoints?: number | null;
  realizedPipsEquivalent?: number | null;
  realizedPnlPct?: number | null;
  realizedTargetLabel?: 'TP1' | 'TP2' | 'TP3' | 'SL' | 'BE' | 'EXPIRED' | 'CLOSED' | null;
  exitPolicy?: string | null;
  partialTp1RealizedR?: number | null;
  partialTp1Pips?: number | null;
  tp1Hit?: boolean;
  tp2Hit?: boolean;
  tp3Hit?: boolean;
  beActive?: boolean;
  bePrice?: number | null;
  beTriggerPrice?: number | null;
  effectiveStopLoss?: number | null;
  recommendedLot?: number | null;
  lotRiskPct?: number;
  isLotEstimated?: boolean;
  lotBasis?: string;
  maxDurationMinutes?: number;
  displayStatus?: string;
}

export interface DashboardPayload {
  isDevPreview?: boolean;
  featureAccess?: FeatureAccessSnapshot;
  user: {
    id: number;
    telegramId?: string | null;
    firstName: string;
    lastName: string | null;
    username: string | null;
    photoUrl: string | null;
    email?: string | null;
    phone?: string | null;
    referralCode: string;
    ibStatus?: IbVerificationStatus;
    ibVerified?: boolean;
    brokerConnected?: boolean;
    hasActiveMembership?: boolean;
    membershipStatus?: MembershipStatus;
    membershipExpiresAt?: string | null;
    isVipSuperAdmin?: boolean;
    ibStatusReason?: string | null;
    membershipTier: string;
  };
  preferences: {
    language: 'id' | 'en';
    currency: 'USD' | 'IDR';
    hideBalances: boolean;
    notifyRebate: boolean;
    notifyWithdrawal: boolean;
    notifyReferral: boolean;
    notifySignals: boolean;
    notifyAnnouncements: boolean;
    notifyEconomic: boolean;
  } | null;
  wallet: {
    id: number;
    availableBalance: string;
    pendingBalance: string;
    reservedBalance: string;
    lifetimeCashback: string;
    totalWithdrawn: string;
  };
  stats: {
    verifiedVolumeLots: string;
    totalTradingAccounts: number;
    verifiedTradingAccounts: number;
    totalReferrals: number;
  };
  vip: VipSummaryPayload;
  rewardPoints: {
    balance: number;
    lifetime: number;
    claimableCount: number;
    todayCheckinClaimed: boolean;
    streakDay: number;
    activeBoosters: RewardRedemptionRecord[];
    unlockedBadgesCount?: number;
  };
  cashbackSeries: Array<{ date: string; amount: number }>;
  brokers: Array<{
    id: number;
    code: string;
    name: string;
    descriptionId: string;
    descriptionEn: string;
    officialUrl: string;
    ibLink: string;
    licensingInfo: string;
    registrationStepsId: string[];
    registrationStepsEn: string[];
    linkingStepsId: string[];
    linkingStepsEn: string[];
    termsText: string;
    accountTypes: Array<{
      id: number;
      name: string;
      platform: string;
      minDeposit: string;
      spreadInfo: string;
      commissionInfo: string;
      rebateRate: string;
      rebateModel: string;
    }>;
  }>;
  rebateConfig?: RebateSystemConfig;
  latestSignals: TradingSignalItem[];
  signalTeaser?: {
    instrument: string;
    direction: string;
    timeframe: string;
    status: string;
    realizedPips: number | null;
    closedAt: string | null;
  } | null;
  platformTotals?: {
    totalLifetimeCashbackUsd: number;
    totalMembers: number;
  };
  upcomingEvents: Array<{
    id: number;
    title: string;
    country: string;
    currency: string;
    impact: string;
    eventTime: string;
    previousValue: string | null;
    forecastValue: string | null;
    actualValue: string | null;
  }>;
  announcements: Array<{
    id: number;
    title: string;
    body: string;
    createdAt: string;
  }>;
  unreadNotifications: number;
  exchangeRate: {
    rate: string | null;
    source: string;
    fetchedAt: string | null;
    available: boolean;
  };
}
