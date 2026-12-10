export type CommissionScheme = 'fixed_per_lot' | 'spread_share';
export type VipTierKey = 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond';

export interface VipTierRebateRule {
  tier: VipTierKey;
  name: string;
  /** Base rebate % of partner commission shared to member at this VIP tier */
  baseRebatePct: number;
  /** Maximum total % allowed at this tier including Cashback Booster */
  maxWithBoosterPct: number;
}

export interface RebateSymbolSpec {
  code: string;
  label: string;
  category: 'metals' | 'fx';
  pipValueUsdPerLot: number;
  defaultSpreadPipsStandard: number;
  defaultSpreadPipsPro: number;
  aliases: string[];
  notesId?: string;
  notesEn?: string;
}

export interface BrokerAccountCommissionRule {
  brokerCode: 'exness' | 'hfm' | string;
  accountTypeKey: string;
  accountTypeName: string;
  defaultScheme: CommissionScheme;
  supportedSchemes: CommissionScheme[];
  /** Partner share % of spread cost on spread_share scheme (e.g., 20 for Standard/Cent, 17 for Pro) */
  partnerSpreadSharePct: number;
  /** Partner commission in USD per 1.00 standard lot per symbol on fixed_per_lot scheme */
  fixedPartnerUsdPerLot: Record<string, number>;
  /** Typical spread info string for quick display */
  spreadLabel: string;
  minDepositLabel: string;
  isCentAccount?: boolean;
}

export interface RebateSystemConfig {
  /** Base percentage of received partner commission shared to Bronze member (default 50%) */
  baseMemberSharePct: number;
  /** Global hard ceiling % across highest tier + Cashback Booster (default 90%, never > 100%) */
  maxTotalPayoutPct: number;
  /** 5-tier VIP rebate & safe booster cap rules */
  vipTiers: VipTierRebateRule[];
  /** Partner commission schedule per broker + account type */
  accounts: BrokerAccountCommissionRule[];
  /** Default symbol metadata */
  symbols: RebateSymbolSpec[];
  updatedAt?: string;
}

// Tier rebate ladder (owner decision 10 Dec 2026): Diamond tops out at
// 70%, not 85% — the owner keeps at least 30% of partner commission
// before referral. Caps are base + 10 so boosters never push a tier
// past its ceiling either.
export const DEFAULT_VIP_TIER_REBATE_RULES: VipTierRebateRule[] = [
  {
    tier: 'bronze',
    name: 'Bronze',
    baseRebatePct: 40,
    maxWithBoosterPct: 50,
  },
  {
    tier: 'silver',
    name: 'Silver',
    baseRebatePct: 50,
    maxWithBoosterPct: 60,
  },
  {
    tier: 'gold',
    name: 'Gold',
    baseRebatePct: 60,
    maxWithBoosterPct: 70,
  },
  {
    tier: 'platinum',
    name: 'Platinum',
    baseRebatePct: 65,
    maxWithBoosterPct: 75,
  },
  {
    tier: 'diamond',
    name: 'Diamond',
    baseRebatePct: 70,
    maxWithBoosterPct: 80,
  },
];

export function normalizeVipTierKey(rawTier?: string | null): VipTierKey {
  const clean = (rawTier || '').trim().toLowerCase();
  if (clean === 'diamond') return 'diamond';
  if (clean === 'platinum' || clean === 'vip') return 'platinum';
  if (clean === 'gold') return 'gold';
  if (clean === 'silver') return 'silver';
  return 'bronze';
}

export function getVipTierRebateRule(
  config: RebateSystemConfig | undefined | null,
  rawTier?: string | null
): VipTierRebateRule {
  const key = normalizeVipTierKey(rawTier);
  const tiers = config?.vipTiers && config.vipTiers.length > 0 ? config.vipTiers : DEFAULT_VIP_TIER_REBATE_RULES;
  return (
    tiers.find((t) => t.tier === key) ||
    DEFAULT_VIP_TIER_REBATE_RULES.find((t) => t.tier === key) ||
    DEFAULT_VIP_TIER_REBATE_RULES[0]
  );
}

export const DEFAULT_REBATE_SYMBOLS: RebateSymbolSpec[] = [
  {
    code: 'XAUUSD',
    label: 'XAUUSD (Gold Spot)',
    category: 'metals',
    pipValueUsdPerLot: 10,
    defaultSpreadPipsStandard: 2.0,
    defaultSpreadPipsPro: 1.2,
    aliases: ['XAU/USD', 'XAUUSD', 'XAUUSDm', 'GOLD'],
    notesId: 'Simbol Emas standar (Exness & HFM Premium/Zero/Cent)',
    notesEn: 'Standard Gold symbol (Exness & HFM Premium/Zero/Cent)',
  },
  {
    code: 'XAUUSDR',
    label: 'XAUUSDR (HFM Pro Gold)',
    category: 'metals',
    pipValueUsdPerLot: 10,
    defaultSpreadPipsStandard: 1.8,
    defaultSpreadPipsPro: 1.2,
    aliases: ['XAUUSDR', 'XAUUSD.R', 'XAU/USDR'],
    notesId: 'Varian simbol Emas khusus akun HFM Pro',
    notesEn: 'Gold symbol variant used on HFM Pro accounts',
  },
  {
    code: 'EURUSD',
    label: 'EURUSD (Euro / USD)',
    category: 'fx',
    pipValueUsdPerLot: 10,
    defaultSpreadPipsStandard: 1.1,
    defaultSpreadPipsPro: 0.7,
    aliases: ['EUR/USD', 'EURUSD', 'EURUSDm'],
  },
  {
    code: 'EURUSDR',
    label: 'EURUSDR (HFM Pro Euro)',
    category: 'fx',
    pipValueUsdPerLot: 10,
    defaultSpreadPipsStandard: 1.0,
    defaultSpreadPipsPro: 0.6,
    aliases: ['EURUSDR', 'EURUSD.R', 'EUR/USDR'],
    notesId: 'Varian simbol EURUSD khusus akun HFM Pro',
    notesEn: 'EURUSD symbol variant used on HFM Pro accounts',
  },
  {
    code: 'GBPUSD',
    label: 'GBPUSD (Pound / USD)',
    category: 'fx',
    pipValueUsdPerLot: 10,
    defaultSpreadPipsStandard: 1.3,
    defaultSpreadPipsPro: 0.8,
    aliases: ['GBP/USD', 'GBPUSD', 'GBPUSDm'],
  },
  {
    code: 'USDJPY',
    label: 'USDJPY (USD / Yen)',
    category: 'fx',
    pipValueUsdPerLot: 9.2,
    defaultSpreadPipsStandard: 1.2,
    defaultSpreadPipsPro: 0.7,
    aliases: ['USD/JPY', 'USDJPY', 'USDJPYm'],
  },
];

export const DEFAULT_ACCOUNT_COMMISSION_RULES: BrokerAccountCommissionRule[] = [
  // EXNESS
  {
    brokerCode: 'exness',
    accountTypeKey: 'standard',
    accountTypeName: 'Standard',
    defaultScheme: 'spread_share',
    supportedSchemes: ['spread_share', 'fixed_per_lot'],
    partnerSpreadSharePct: 20,
    fixedPartnerUsdPerLot: {
      XAUUSD: 4.0,
      XAUUSDR: 4.0,
      EURUSD: 2.2,
      EURUSDR: 2.2,
      GBPUSD: 2.6,
      USDJPY: 2.2,
    },
    spreadLabel: 'From 0.2 pips (Spread-based)',
    minDepositLabel: '$10',
  },
  {
    brokerCode: 'exness',
    accountTypeKey: 'standard cent',
    accountTypeName: 'Standard Cent',
    defaultScheme: 'spread_share',
    supportedSchemes: ['spread_share'],
    partnerSpreadSharePct: 20,
    fixedPartnerUsdPerLot: {
      XAUUSD: 0.04,
      EURUSD: 0.02,
      GBPUSD: 0.02,
      USDJPY: 0.02,
    },
    spreadLabel: 'From 0.3 pips (Cent Lot ≈ 0.01 Std)',
    minDepositLabel: '$10',
    isCentAccount: true,
  },
  {
    brokerCode: 'exness',
    accountTypeKey: 'pro',
    accountTypeName: 'Pro',
    defaultScheme: 'spread_share',
    supportedSchemes: ['spread_share', 'fixed_per_lot'],
    partnerSpreadSharePct: 17,
    fixedPartnerUsdPerLot: {
      XAUUSD: 2.0,
      XAUUSDR: 2.0,
      EURUSD: 1.2,
      EURUSDR: 1.2,
      GBPUSD: 1.4,
      USDJPY: 1.2,
    },
    spreadLabel: 'From 0.1 pips (17% Spread Share)',
    minDepositLabel: '$500',
  },
  {
    brokerCode: 'exness',
    accountTypeKey: 'raw spread',
    accountTypeName: 'Raw Spread',
    defaultScheme: 'fixed_per_lot',
    supportedSchemes: ['fixed_per_lot', 'spread_share'],
    partnerSpreadSharePct: 17,
    fixedPartnerUsdPerLot: {
      XAUUSD: 1.5,
      XAUUSDR: 1.5,
      EURUSD: 0.43,
      EURUSDR: 0.43,
      GBPUSD: 0.5,
      USDJPY: 0.45,
    },
    spreadLabel: 'From 0.0 pips + Comm',
    minDepositLabel: '$500',
  },
  {
    brokerCode: 'exness',
    accountTypeKey: 'zero',
    accountTypeName: 'Zero',
    defaultScheme: 'fixed_per_lot',
    supportedSchemes: ['fixed_per_lot'],
    partnerSpreadSharePct: 17,
    fixedPartnerUsdPerLot: {
      XAUUSD: 1.5,
      XAUUSDR: 1.5,
      EURUSD: 0.43,
      EURUSDR: 0.43,
      GBPUSD: 0.5,
      USDJPY: 0.45,
    },
    spreadLabel: '0.0 pips top pairs + Comm',
    minDepositLabel: '$500',
  },
  // HFM
  {
    brokerCode: 'hfm',
    accountTypeKey: 'premium',
    accountTypeName: 'Premium',
    defaultScheme: 'fixed_per_lot',
    supportedSchemes: ['fixed_per_lot', 'spread_share'],
    partnerSpreadSharePct: 20,
    fixedPartnerUsdPerLot: {
      XAUUSD: 5.0,
      XAUUSDR: 5.0,
      EURUSD: 4.0,
      EURUSDR: 4.0,
      GBPUSD: 4.0,
      USDJPY: 4.0,
    },
    spreadLabel: 'From 1.2 pips (Fixed IB / Lot)',
    minDepositLabel: '$0',
  },
  {
    brokerCode: 'hfm',
    accountTypeKey: 'pro',
    accountTypeName: 'Pro',
    defaultScheme: 'fixed_per_lot',
    supportedSchemes: ['fixed_per_lot', 'spread_share'],
    partnerSpreadSharePct: 17,
    fixedPartnerUsdPerLot: {
      XAUUSDR: 1.0,
      XAUUSD: 1.0,
      EURUSDR: 0.5,
      EURUSD: 0.5,
      GBPUSD: 0.6,
      USDJPY: 0.55,
    },
    spreadLabel: 'From 0.5 pips (Fixed IB / 17% Spread)',
    minDepositLabel: '$100',
  },
  {
    brokerCode: 'hfm',
    accountTypeKey: 'cent',
    accountTypeName: 'Cent',
    defaultScheme: 'spread_share',
    supportedSchemes: ['spread_share'],
    partnerSpreadSharePct: 20,
    fixedPartnerUsdPerLot: {
      XAUUSD: 0.05,
      EURUSD: 0.04,
      GBPUSD: 0.04,
      USDJPY: 0.04,
    },
    spreadLabel: 'From 1.2 pips (Cent Lot ≈ 0.01 Std)',
    minDepositLabel: '$0',
    isCentAccount: true,
  },
  {
    brokerCode: 'hfm',
    accountTypeKey: 'zero',
    accountTypeName: 'Zero',
    defaultScheme: 'fixed_per_lot',
    supportedSchemes: ['fixed_per_lot'],
    partnerSpreadSharePct: 17,
    fixedPartnerUsdPerLot: {
      XAUUSD: 1.5,
      XAUUSDR: 1.5,
      EURUSD: 0.5,
      EURUSDR: 0.5,
      GBPUSD: 0.6,
      USDJPY: 0.55,
    },
    spreadLabel: 'From 0.0 pips + $3/side',
    minDepositLabel: '$0',
  },
];

// Last-resort USD/IDR estimate used ONLY when no live rate reaches the
// calculator (live rate: 18,365 on 10 Dec 2026, stored in exchange_rates
// and refreshed by the exchange_rate_refresh job). Estimates shown with
// this fallback are approximate; the server-side rate governs payouts.
export const FALLBACK_USD_IDR_RATE = 18365;

export const DEFAULT_REBATE_CONFIG: RebateSystemConfig = {
  baseMemberSharePct: 40,
  maxTotalPayoutPct: 90,
  vipTiers: DEFAULT_VIP_TIER_REBATE_RULES,
  accounts: DEFAULT_ACCOUNT_COMMISSION_RULES,
  symbols: DEFAULT_REBATE_SYMBOLS,
};

export function normalizeSymbolKey(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function findSymbolSpec(
  symbolInput: string,
  symbols: RebateSymbolSpec[] = DEFAULT_REBATE_SYMBOLS
): RebateSymbolSpec {
  const norm = normalizeSymbolKey(symbolInput);
  const direct = symbols.find((s) => normalizeSymbolKey(s.code) === norm);
  if (direct) return direct;
  const aliased = symbols.find((s) =>
    s.aliases.some((a) => normalizeSymbolKey(a) === norm)
  );
  if (aliased) return aliased;
  return symbols[0] || DEFAULT_REBATE_SYMBOLS[0];
}

export function findAccountCommissionRule(
  config: RebateSystemConfig,
  brokerCode: string,
  accountTypeName: string
): BrokerAccountCommissionRule {
  const bCode = brokerCode.toLowerCase();
  const acctKey = accountTypeName.trim().toLowerCase();
  const matched =
    config.accounts.find(
      (a) => a.brokerCode.toLowerCase() === bCode && a.accountTypeKey === acctKey
    ) ||
    config.accounts.find(
      (a) =>
        a.brokerCode.toLowerCase() === bCode &&
        (a.accountTypeName.toLowerCase().includes(acctKey) ||
          acctKey.includes(a.accountTypeKey))
    ) ||
    config.accounts.find((a) => a.brokerCode.toLowerCase() === bCode) ||
    config.accounts[0];
  return matched;
}

export function getPreferredSymbolsForRule(
  rule: BrokerAccountCommissionRule,
  symbols: RebateSymbolSpec[]
): RebateSymbolSpec[] {
  if (rule.brokerCode.toLowerCase() === 'hfm' && rule.accountTypeKey === 'pro') {
    const order = ['XAUUSDR', 'EURUSDR', 'XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY'];
    return [...symbols].sort((a, b) => {
      const ia = order.indexOf(a.code);
      const ib = order.indexOf(b.code);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  }
  const order = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSDR', 'EURUSDR'];
  return [...symbols].sort((a, b) => {
    const ia = order.indexOf(a.code);
    const ib = order.indexOf(b.code);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

export function getDefaultPartnerRateUsdPerLot(
  rule: BrokerAccountCommissionRule,
  symbolCode: string
): number {
  const norm = normalizeSymbolKey(symbolCode);
  if (typeof rule.fixedPartnerUsdPerLot[norm] === 'number') {
    return rule.fixedPartnerUsdPerLot[norm];
  }
  // Map R-variants to base symbol if explicit R rate missing
  if (norm.endsWith('R')) {
    const base = norm.slice(0, -1);
    if (typeof rule.fixedPartnerUsdPerLot[base] === 'number') {
      return rule.fixedPartnerUsdPerLot[base];
    }
  }
  return rule.fixedPartnerUsdPerLot.XAUUSD ?? 1.5;
}

export function getDefaultSpreadPipsForRule(
  rule: BrokerAccountCommissionRule,
  symbolSpec: RebateSymbolSpec
): number {
  const isTight =
    rule.accountTypeKey === 'pro' ||
    rule.accountTypeKey === 'raw spread' ||
    rule.accountTypeKey === 'zero';
  return isTight ? symbolSpec.defaultSpreadPipsPro : symbolSpec.defaultSpreadPipsStandard;
}

export interface RebateEstimateInput {
  scheme: CommissionScheme;
  lots: number;
  fixedPartnerRateUsdPerLot: number;
  typicalSpreadPips: number;
  pipValueUsdPerLot: number;
  partnerSpreadSharePct: number;
  baseMemberSharePct: number;
  vipBonusPct?: number;
  boosterPct?: number;
  maxTotalPayoutPct: number;
  usdIdrRate: number;
  isCentAccount?: boolean;
}

export interface RebateEstimateResult {
  scheme: CommissionScheme;
  lots: number;
  spreadCostPerLotUsd: number | null;
  partnerCommissionPerLotUsd: number;
  partnerCommissionTotalUsd: number;
  uncappedMemberSharePct: number;
  effectiveMaxPayoutPct: number;
  effectiveMemberSharePct: number;
  wasCapped: boolean;
  memberCashbackPerLotUsd: number;
  memberCashbackTotalUsd: number;
  memberCashbackTotalIdr: number;
  yearlyCashbackUsd: number;
}

export function calculateRebateEstimate(input: RebateEstimateInput): RebateEstimateResult {
  const lots = Math.max(0, Number.isFinite(input.lots) ? input.lots : 0);
  const effectiveMaxPayoutPct = Math.min(
    100,
    Math.max(0, Number.isFinite(input.maxTotalPayoutPct) ? input.maxTotalPayoutPct : 65)
  );
  const rawBase = Math.max(
    0,
    Number.isFinite(input.baseMemberSharePct) ? input.baseMemberSharePct : 50
  );
  const rawVip = Math.max(0, Number.isFinite(input.vipBonusPct || 0) ? input.vipBonusPct || 0 : 0);
  const rawBooster = Math.max(
    0,
    Number.isFinite(input.boosterPct || 0) ? input.boosterPct || 0 : 0
  );
  const uncappedMemberSharePct = rawBase + rawVip + rawBooster;
  const effectiveMemberSharePct = Math.min(uncappedMemberSharePct, effectiveMaxPayoutPct);
  const wasCapped = uncappedMemberSharePct > effectiveMaxPayoutPct;

  let spreadCostPerLotUsd: number | null = null;
  let partnerCommissionPerLotUsd = 0;

  if (input.scheme === 'fixed_per_lot') {
    partnerCommissionPerLotUsd = Math.max(
      0,
      Number.isFinite(input.fixedPartnerRateUsdPerLot) ? input.fixedPartnerRateUsdPerLot : 0
    );
  } else {
    const spreadPips = Math.max(
      0,
      Number.isFinite(input.typicalSpreadPips) ? input.typicalSpreadPips : 0
    );
    const pipVal = Math.max(
      0,
      Number.isFinite(input.pipValueUsdPerLot) ? input.pipValueUsdPerLot : 10
    );
    const spreadSharePct = Math.min(
      100,
      Math.max(0, Number.isFinite(input.partnerSpreadSharePct) ? input.partnerSpreadSharePct : 0)
    );
    // For cent accounts displayed in cent lots, 1 cent lot = 0.01 standard lot value
    const contractScale = input.isCentAccount ? 0.01 : 1;
    spreadCostPerLotUsd = spreadPips * pipVal * contractScale;
    partnerCommissionPerLotUsd = spreadCostPerLotUsd * (spreadSharePct / 100);
  }

  const partnerCommissionTotalUsd = partnerCommissionPerLotUsd * lots;
  const rawMemberPerLot = partnerCommissionPerLotUsd * (effectiveMemberSharePct / 100);
  // Guarantee member payout can never exceed received partner commission
  const memberCashbackPerLotUsd = Math.min(partnerCommissionPerLotUsd, rawMemberPerLot);
  const memberCashbackTotalUsd = Math.min(
    partnerCommissionTotalUsd,
    memberCashbackPerLotUsd * lots
  );
  const usdIdrRate = Math.max(0, Number.isFinite(input.usdIdrRate) ? input.usdIdrRate : FALLBACK_USD_IDR_RATE);
  const memberCashbackTotalIdr = Math.round(memberCashbackTotalUsd * usdIdrRate);
  const yearlyCashbackUsd = memberCashbackTotalUsd * 12;

  return {
    scheme: input.scheme,
    lots,
    spreadCostPerLotUsd,
    partnerCommissionPerLotUsd,
    partnerCommissionTotalUsd,
    uncappedMemberSharePct,
    effectiveMaxPayoutPct,
    effectiveMemberSharePct,
    wasCapped,
    memberCashbackPerLotUsd,
    memberCashbackTotalUsd,
    memberCashbackTotalIdr,
    yearlyCashbackUsd,
  };
}

export function mergeAccountRulesWithBrokerList(
  config: RebateSystemConfig,
  brokerCode: string,
  dbAccountTypes: Array<{
    id: number;
    name: string;
    rebateRate: string;
    rebateModel: string;
    minDeposit: string;
    spreadInfo: string;
    commissionInfo?: string;
    platform?: string;
  }>
) {
  const bCode = brokerCode.toLowerCase();
  const configuredForBroker = config.accounts.filter(
    (a) => a.brokerCode.toLowerCase() === bCode
  );

  // Start with configured catalog account types so Standard Cent / Pro / Cent appear alongside DB types
  const seenKeys = new Set<string>();
  const merged = configuredForBroker.map((rule, idx) => {
    seenKeys.add(rule.accountTypeKey);
    const dbMatch = dbAccountTypes.find(
      (d) => d.name.trim().toLowerCase() === rule.accountTypeKey
    );
    return {
      id: dbMatch?.id ?? 1000 + idx,
      name: dbMatch?.name ?? rule.accountTypeName,
      platform: dbMatch?.platform ?? 'MT4/MT5',
      minDeposit: dbMatch?.minDeposit ?? rule.minDepositLabel,
      spreadInfo: dbMatch?.spreadInfo ?? rule.spreadLabel,
      commissionInfo: dbMatch?.commissionInfo ?? '',
      rebateRate: dbMatch?.rebateRate ?? String(config.baseMemberSharePct),
      rebateModel: dbMatch?.rebateModel ?? 'commission_percentage',
      commissionRule: rule,
    };
  });

  // Include any extra admin-added DB account types not yet in static catalog
  for (const dbAcct of dbAccountTypes) {
    const key = dbAcct.name.trim().toLowerCase();
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      merged.push({
        id: dbAcct.id,
        name: dbAcct.name,
        platform: dbAcct.platform ?? 'MT4/MT5',
        minDeposit: dbAcct.minDeposit,
        spreadInfo: dbAcct.spreadInfo,
        commissionInfo: dbAcct.commissionInfo ?? '',
        rebateRate: dbAcct.rebateRate,
        rebateModel: dbAcct.rebateModel,
        commissionRule: findAccountCommissionRule(config, brokerCode, dbAcct.name),
      });
    }
  }

  return merged;
}
