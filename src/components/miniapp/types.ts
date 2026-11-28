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
  cashbackBonusPct: string;
  minVerifiedAccounts: number;
  minVolumeLots: string;
  minLifetimeCashbackUsd: string;
  vipSignalsAccess: boolean;
  withdrawalPriority: string;
  birthdayBonusPoints: number;
  monthlyBonusPoints: number;
  benefitsJson: string[];
}

export interface VipSummaryPayload {
  currentTier: VipTierRecord;
  nextTier: VipTierRecord | null;
  allTiers: VipTierRecord[];
  vipOverrideManual: boolean;
  verifiedLots: string;
  lifetimeCashbackUsd: string;
  lotsProgressPct: number;
  lotsRemainingToNext: string;
  cashbackProgressPct: number;
  cashbackRemainingToNext: string;
  overallProgressPct: number;
  vipSignalAccess?: boolean;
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
  latestSignals: Array<{
    id: number;
    instrument: string;
    direction: string;
    entryRange: string;
    stopLoss: string;
    tp1: string;
    tp2: string | null;
    tp3: string | null;
    riskReward: string;
    timeframe: string;
    analysis: string;
    vipOnly?: boolean;
    locked?: boolean;
    status: string;
    publishedAt: string;
  }>;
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
