export const MEMBERSHIP_TIER_ORDER = ['bronze', 'silver', 'gold', 'platinum', 'diamond'] as const;

export type MembershipTierSlug = (typeof MEMBERSHIP_TIER_ORDER)[number];
export type IbVerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected' | 'revoked';
export type MembershipStatus = 'active' | 'inactive' | 'expired';

// Keep in sync with TIER_RANK_ORDER in src/server/services/gamification.ts.
export const TIER_RANK_MAP: Record<MembershipTierSlug, number> = {
  bronze: 1,
  silver: 2,
  gold: 3,
  platinum: 4,
  diamond: 5,
};

export type FeatureGateKey =
  | 'cashback'
  | 'withdrawals'
  | 'referral'
  | 'rewards_loyalty'
  | 'signals_basic'
  | 'vip_club'
  | 'news_analyzer'
  | 'vip_chat'
  | 'vip_community'
  | 'signals_vip'
  | 'market_scanner'
  | 'ai_outlook'
  | 'trading_journal'
  | 'risk_guardian'
  | 'exclusive_indicators'
  | 'robot_trading'
  | 'priority_concierge';

export const STRICT_FINANCIAL_GATES: ReadonlySet<FeatureGateKey> = new Set([
  'cashback',
  'withdrawals',
  'referral',
]);

export function isBrokerRequiredGate(key: FeatureGateKey): boolean {
  return STRICT_FINANCIAL_GATES.has(key);
}

export const VIP_SUPER_ADMIN_BYPASS_GATES: ReadonlySet<FeatureGateKey> = new Set([
  'cashback',
  'withdrawals',
  'referral',
  'rewards_loyalty',
  'signals_basic',
  'vip_club',
  'news_analyzer',
  'vip_chat',
  'vip_community',
  'signals_vip',
  'market_scanner',
  'ai_outlook',
  'trading_journal',
  'risk_guardian',
  'exclusive_indicators',
  'robot_trading',
  'priority_concierge',
]);

export interface FeatureGateRule {
  key: FeatureGateKey;
  labelId: string;
  labelEn: string;
  descriptionId: string;
  descriptionEn: string;
  category: 'rebate' | 'intelligence' | 'tools' | 'community' | 'concierge';
  minTier: MembershipTierSlug;
}

export interface FeatureGatesConfig {
  gates: Record<FeatureGateKey, FeatureGateRule>;
  updatedAt?: string;
}

export const FEATURE_GATES_SETTINGS_KEY = 'feature_gates_config_json';

export const DEFAULT_FEATURE_GATE_RULES: Record<FeatureGateKey, FeatureGateRule> = {
  cashback: {
    key: 'cashback',
    labelId: 'Cashback & Rebate Trading',
    labelEn: 'Cashback & Trading Rebates',
    descriptionId: 'Akumulasi rebate komisi broker otomatis ke dompet USD.',
    descriptionEn: 'Automatic broker rebate cashback accumulation into your USD wallet.',
    category: 'rebate',
    minTier: 'bronze',
  },
  withdrawals: {
    key: 'withdrawals',
    labelId: 'Penarikan Dana Cashback',
    labelEn: 'Cashback Withdrawals',
    descriptionId: 'Penarikan saldo cashback ke bank lokal, e-wallet, PayPal, dan USDT.',
    descriptionEn: 'Withdraw earned cashback to Indonesian banks, e-wallets, PayPal, and USDT.',
    category: 'rebate',
    minTier: 'bronze',
  },
  referral: {
    key: 'referral',
    labelId: 'Program Referral Partner',
    labelEn: 'Partner Referral Program',
    descriptionId: 'Undang trader lain dan dapatkan komisi referral terverifikasi.',
    descriptionEn: 'Invite fellow traders and earn verified referral rewards.',
    category: 'rebate',
    minTier: 'bronze',
  },
  rewards_loyalty: {
    key: 'rewards_loyalty',
    labelId: 'Misi, Daily Check-In & Reward Store',
    labelEn: 'Missions, Daily Check-In & Reward Store',
    descriptionId: 'Kumpulkan JFX Points harian, klaim misi, dan tukar booster atau voucher.',
    descriptionEn: 'Earn daily JFX Points, claim missions, and redeem boosters or passes.',
    category: 'rebate',
    minTier: 'bronze',
  },
  signals_basic: {
    key: 'signals_basic',
    labelId: 'Terminal Paper & Kalkulator Trading',
    labelEn: 'Paper Terminal & Trading Calculators',
    descriptionId: 'Terminal latihan paper, kalkulator trading, dan ringkasan pasar dasar.',
    descriptionEn: 'Paper practice terminal, trading calculators, and basic market overview.',
    category: 'intelligence',
    minTier: 'bronze',
  },
  vip_club: {
    key: 'vip_club',
    labelId: 'VIP Club & Progress Tier',
    labelEn: 'VIP Club & Tier Progress',
    descriptionId: 'Dasbor keanggotaan 5-tier, progres lot broker, dan benefit eksklusif.',
    descriptionEn: '5-tier membership dashboard, broker lot progression, and exclusive perks.',
    category: 'rebate',
    minTier: 'bronze',
  },
  news_analyzer: {
    key: 'news_analyzer',
    labelId: 'Kalender Ekonomi & AI News Analyzer',
    labelEn: 'Economic Calendar & AI News Analyzer',
    descriptionId: 'Ringkasan skenario dampak berita makro FOMC, CPI, NFP berbasis AI.',
    descriptionEn: 'AI-assisted macro event impact scenarios for FOMC, CPI, and NFP.',
    category: 'intelligence',
    minTier: 'silver',
  },
  vip_chat: {
    key: 'vip_chat',
    labelId: 'Live Chat Member VIP',
    labelEn: 'VIP Member Live Chat',
    descriptionId: 'Diskusi real-time bersama sesama member terverifikasi di lounge VIP.',
    descriptionEn: 'Real-time discussion rooms with verified Juragan FX VIP traders.',
    category: 'community',
    minTier: 'silver',
  },
  vip_community: {
    key: 'vip_community',
    labelId: 'Komunitas Telegram VIP & Edukasi',
    labelEn: 'VIP Telegram Community & Channels',
    descriptionId: 'Undangan grup dan kanal Telegram resmi sesuai hierarki tier.',
    descriptionEn: 'Official Telegram group and channel access matched to your VIP tier.',
    category: 'community',
    minTier: 'silver',
  },
  signals_vip: {
    key: 'signals_vip',
    labelId: 'Sinyal XAU Premium',
    labelEn: 'Premium XAU Signals',
    descriptionId: 'Sinyal XAU M5/M15 khusus member VIP Gold ke atas, lengkap entry, SL, dan TP.',
    descriptionEn: 'XAU M5/M15 signals for Gold VIP members and above, with entry, SL, and TP levels.',
    category: 'intelligence',
    minTier: 'gold',
  },
  market_scanner: {
    key: 'market_scanner',
    labelId: 'Market Scanner & Watchlist Alert',
    labelEn: 'Market Scanner & Watchlist Alerts',
    descriptionId: 'Pemindaian tren, momentum RSI/MACD, dan peringatan harga real-time.',
    descriptionEn: 'Multi-pair trend, momentum confluence scanning, and real-time alerts.',
    category: 'intelligence',
    minTier: 'gold',
  },
  ai_outlook: {
    key: 'ai_outlook',
    labelId: 'AI Daily Market Outlook & Intelligence',
    labelEn: 'AI Daily Market Outlook & Intelligence',
    descriptionId: 'Briefing riset pasar harian mendalam dan kuota analisis AI lebih tinggi.',
    descriptionEn: 'In-depth daily AI market intelligence reports with higher daily quota.',
    category: 'intelligence',
    minTier: 'platinum',
  },
  trading_journal: {
    key: 'trading_journal',
    labelId: 'Smart Trading Journal & AI Behavioral Review',
    labelEn: 'Smart Trading Journal & AI Behavioral Review',
    descriptionId: 'Impor statement MT4/MT5, analitik profit factor, dan evaluasi disiplin AI.',
    descriptionEn: 'MT4/MT5 statement import, profit factor analytics, and AI discipline reviews.',
    category: 'tools',
    minTier: 'platinum',
  },
  risk_guardian: {
    key: 'risk_guardian',
    labelId: 'Risk Guardian & Kalkulator Lanjutan',
    labelEn: 'Risk Guardian & Advanced Calculators',
    descriptionId: 'Penjaga batas rugi harian/mingguan otomatis dan kalkulator multi-risiko.',
    descriptionEn: 'Automated daily/weekly loss safeguards and advanced position sizing.',
    category: 'tools',
    minTier: 'platinum',
  },
  exclusive_indicators: {
    key: 'exclusive_indicators',
    labelId: 'Indikator Kuantitatif Eksklusif & Diamond Vault',
    labelEn: 'Exclusive Quant Indicators & Diamond Vault',
    descriptionId: 'Akses khusus Diamond: struktur indikator quant, multi-timeframe depth, dan Diamond Vault.',
    descriptionEn: 'Diamond-only access: quant indicator breakdown, MTF depth, and Diamond Vault.',
    category: 'intelligence',
    minTier: 'diamond',
  },
  robot_trading: {
    key: 'robot_trading',
    labelId: 'Robot Trading XAU',
    labelEn: 'XAU Trading Robot',
    descriptionId: 'Bot strategi XAUUSD paper/latihan di harga asli, termasuk upload robot kustom .mq5/.mq4.',
    descriptionEn: 'Paper XAUUSD strategy bots on live prices, including custom .mq5/.mq4 robot uploads.',
    category: 'tools',
    minTier: 'gold',
  },
  priority_concierge: {
    key: 'priority_concierge',
    labelId: 'Priority Concierge & Jalur Penarikan Diamond',
    labelEn: 'Priority Concierge & Diamond Payout Lane',
    descriptionId: 'Antrean penarikan prioritas utama Diamond, kuota AI maksimal, dan concierge privat.',
    descriptionEn: 'Top-priority Diamond payout queue, maximum AI quota, and private concierge.',
    category: 'concierge',
    minTier: 'diamond',
  },
};

export const DEFAULT_FEATURE_GATES_CONFIG: FeatureGatesConfig = {
  gates: DEFAULT_FEATURE_GATE_RULES,
};

export function normalizeMembershipTier(raw?: string | null): MembershipTierSlug | 'unverified' {
  const clean = (raw || '').trim().toLowerCase();
  if (clean === 'diamond') return 'diamond';
  if (clean === 'platinum' || clean === 'vip') return 'platinum';
  if (clean === 'gold') return 'gold';
  if (clean === 'silver') return 'silver';
  if (clean === 'bronze') return 'bronze';
  return 'unverified';
}

export function getTierRank(raw?: string | null): number {
  const norm = normalizeMembershipTier(raw);
  if (norm === 'unverified') return 0;
  return TIER_RANK_MAP[norm] || 0;
}

export function tierMeetsMin(
  userTier: string | null | undefined,
  minTier: MembershipTierSlug
): boolean {
  const rank = getTierRank(userTier);
  const reqRank = TIER_RANK_MAP[minTier] ?? 1;
  return rank >= reqRank && rank > 0;
}

export function computeTierLotShortfall(verifiedLots: number, minVolumeLots: number): {
  currentLots: number;
  requiredLots: number;
  missingLots: number;
  progressPct: number;
} {
  const currentLots = Math.max(0, Number.isFinite(verifiedLots) ? verifiedLots : 0);
  const requiredLots = Math.max(0, Number.isFinite(minVolumeLots) ? minVolumeLots : 0);
  const missingLots = Math.max(0, Number((requiredLots - currentLots).toFixed(2)));
  const progressPct =
    requiredLots <= 0
      ? 100
      : Math.min(100, Math.round((currentLots / requiredLots) * 100));
  return {
    currentLots: Number(currentLots.toFixed(2)),
    requiredLots: Number(requiredLots.toFixed(2)),
    missingLots,
    progressPct,
  };
}

export function sanitizeFeatureGatesConfig(raw: unknown): FeatureGatesConfig {
  const result: Record<FeatureGateKey, FeatureGateRule> = {} as Record<FeatureGateKey, FeatureGateRule>;
  const rawGates =
    raw && typeof raw === 'object' && 'gates' in raw && (raw as { gates?: unknown }).gates && typeof (raw as { gates: unknown }).gates === 'object'
      ? ((raw as { gates: Record<string, unknown> }).gates)
      : (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {});

  for (const key of Object.keys(DEFAULT_FEATURE_GATE_RULES) as FeatureGateKey[]) {
    const def = DEFAULT_FEATURE_GATE_RULES[key];
    const incoming = rawGates[key];
    let minTier: MembershipTierSlug = def.minTier;
    if (incoming && typeof incoming === 'object' && 'minTier' in incoming) {
      const candidate = normalizeMembershipTier(String((incoming as { minTier?: unknown }).minTier || ''));
      if (candidate !== 'unverified') {
        minTier = candidate;
      }
    } else if (typeof incoming === 'string') {
      const candidate = normalizeMembershipTier(incoming);
      if (candidate !== 'unverified') {
        minTier = candidate;
      }
    }
    // Sinyal XAU khusus Gold ke atas: config lama/admin tidak boleh menurunkannya.
    if (key === 'signals_vip' && TIER_RANK_MAP[minTier] < TIER_RANK_MAP.gold) {
      minTier = 'gold';
    }
    result[key] = { ...def, minTier };
  }

  const updatedAt =
    raw && typeof raw === 'object' && 'updatedAt' in raw && typeof (raw as { updatedAt?: unknown }).updatedAt === 'string'
      ? (raw as { updatedAt: string }).updatedAt
      : undefined;

  return { gates: result, updatedAt };
}
