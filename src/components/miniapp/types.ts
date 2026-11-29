import type { RebateSystemConfig } from '../../lib/rebateCatalog.ts';

export type MiniAppView =
  | 'home'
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
  | 'market'
  | 'calendar'
  | 'calculators'
  | 'academy'
  | 'leaderboard'
  | 'promotions'
  | 'notifications'
  | 'support'
  | 'terms';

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
  isSubscriptionRequired?: boolean;
  cashbackBonusPct: string;
  minVerifiedAccounts: number;
  minVolumeLots: string;
  minLifetimeCashbackUsd: string;
  vipSignalsAccess: boolean;
  withdrawalPriority: string;
  birthdayBonusPoints: number;
  monthlyBonusPoints: number;
  featuresJson?: Record<string, boolean>;
  eligibilityRulesJson?: Record<string, unknown>;
  benefitsJson: string[];
}

export interface VipSummaryPayload {
  currentTier: VipTierRecord;
  effectiveTier?: VipTierRecord;
  nextTier: VipTierRecord | null;
  allTiers: VipTierRecord[];
  vipOverrideManual: boolean;
  activationDate?: string | null;
  expirationDate?: string | null;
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
    changeType: string;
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

export interface TradingSignalItem {
  id: number;
  instrument: string;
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
  supportingLevelsJson?: Record<string, number[]> | null;
  invalidationConditions?: string | null;
  minMembershipTier?: string;
  mfeR?: string | null;
  maeR?: string | null;
  realizedR?: string | null;
  durationMinutes?: number | null;
  closedAt?: string | null;
  expiresAt?: string | null;
  analysis: string;
  vipOnly?: boolean;
  locked?: boolean;
  status: string;
  publishedAt: string;
}

export interface DashboardPayload {
  isDevPreview?: boolean;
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
