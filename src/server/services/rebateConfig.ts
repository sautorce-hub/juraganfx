import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { appSettings, memberships } from '../../db/schema.ts';
import {
  BrokerAccountCommissionRule,
  DEFAULT_ACCOUNT_COMMISSION_RULES,
  DEFAULT_REBATE_CONFIG,
  DEFAULT_REBATE_SYMBOLS,
  DEFAULT_VIP_TIER_REBATE_RULES,
  RebateSystemConfig,
  VipTierKey,
  VipTierRebateRule,
  getVipTierRebateRule,
  normalizeSymbolKey,
} from '../../lib/rebateCatalog.ts';

export const REBATE_CONFIG_KEY = 'rebate_system_config_json';
export const BASE_MEMBER_SHARE_KEY = 'cashback_base_member_pct';
export const MAX_TOTAL_PAYOUT_KEY = 'cashback_max_total_payout_pct';

const vipTierRuleSchema = z.object({
  tier: z.enum(['bronze', 'silver', 'gold', 'platinum', 'diamond']),
  name: z.string().trim().min(1).max(40).optional(),
  baseRebatePct: z.number().min(1).max(100),
  maxWithBoosterPct: z.number().min(1).max(100),
});

const accountRuleSchema = z.object({
  brokerCode: z.string().trim().min(1).max(40),
  accountTypeKey: z.string().trim().min(1).max(60),
  accountTypeName: z.string().trim().min(1).max(80),
  defaultScheme: z.enum(['fixed_per_lot', 'spread_share']),
  supportedSchemes: z.array(z.enum(['fixed_per_lot', 'spread_share'])).min(1),
  partnerSpreadSharePct: z.number().min(0).max(100),
  fixedPartnerUsdPerLot: z.record(z.string(), z.number().min(0).max(500)),
  spreadLabel: z.string().max(120),
  minDepositLabel: z.string().max(40),
  isCentAccount: z.boolean().optional(),
});

export const updateRebateConfigSchema = z.object({
  baseMemberSharePct: z.number().min(1).max(100),
  maxTotalPayoutPct: z.number().min(1).max(100),
  vipTiers: z.array(vipTierRuleSchema).optional(),
  accounts: z.array(accountRuleSchema).min(1),
});

function sanitizeVipTiers(
  rawTiers: Array<z.infer<typeof vipTierRuleSchema>> | VipTierRebateRule[] | undefined,
  globalMaxPayoutPct: number
): VipTierRebateRule[] {
  const byTier = new Map<VipTierKey, VipTierRebateRule>();
  for (const def of DEFAULT_VIP_TIER_REBATE_RULES) {
    byTier.set(def.tier, { ...def });
  }
  if (Array.isArray(rawTiers)) {
    for (const incoming of rawTiers) {
      const def = byTier.get(incoming.tier);
      if (!def) continue;
      // Aturan owner 23 Des 2026: cashback member maks 50%, ladder tier
      // tidak boleh melewati default (config DB lama otomatis ter-clamp).
      const clampedMax = Math.min(50, def.maxWithBoosterPct, globalMaxPayoutPct, Math.max(1, Number(incoming.maxWithBoosterPct) || def.maxWithBoosterPct));
      const clampedBase = Math.min(def.baseRebatePct, clampedMax, Math.max(1, Number(incoming.baseRebatePct) || def.baseRebatePct));
      byTier.set(incoming.tier, {
        tier: incoming.tier,
        name: incoming.name?.trim() || def.name,
        baseRebatePct: Number(clampedBase.toFixed(2)),
        maxWithBoosterPct: Number(clampedMax.toFixed(2)),
      });
    }
  }
  return ['bronze', 'silver', 'gold', 'platinum', 'diamond'].map((k) => {
    const item = byTier.get(k as VipTierKey)!;
    const maxWithBoosterPct = Math.min(50, globalMaxPayoutPct, Math.max(1, item.maxWithBoosterPct));
    const baseRebatePct = Math.min(maxWithBoosterPct, Math.max(1, item.baseRebatePct));
    return {
      ...item,
      baseRebatePct,
      maxWithBoosterPct,
    };
  });
}

function sanitizeAccounts(rawAccounts: BrokerAccountCommissionRule[]): BrokerAccountCommissionRule[] {
  const map = new Map<string, BrokerAccountCommissionRule>();
  for (const def of DEFAULT_ACCOUNT_COMMISSION_RULES) {
    map.set(`${def.brokerCode.toLowerCase()}:${def.accountTypeKey.toLowerCase()}`, {
      ...def,
      fixedPartnerUsdPerLot: { ...def.fixedPartnerUsdPerLot },
      supportedSchemes: [...def.supportedSchemes],
    });
  }
  for (const incoming of rawAccounts) {
    const bCode = incoming.brokerCode.trim().toLowerCase();
    const aKey = incoming.accountTypeKey.trim().toLowerCase();
    const normalizedRates: Record<string, number> = {};
    for (const [sym, rate] of Object.entries(incoming.fixedPartnerUsdPerLot || {})) {
      const cleanSym = normalizeSymbolKey(sym);
      if (cleanSym && Number.isFinite(Number(rate)) && Number(rate) >= 0) {
        normalizedRates[cleanSym] = Math.min(500, Number(rate));
      }
    }
    const existing = map.get(`${bCode}:${aKey}`);
    map.set(`${bCode}:${aKey}`, {
      brokerCode: bCode,
      accountTypeKey: aKey,
      accountTypeName: incoming.accountTypeName.trim() || existing?.accountTypeName || aKey,
      defaultScheme: incoming.defaultScheme,
      supportedSchemes:
        incoming.supportedSchemes.length > 0
          ? incoming.supportedSchemes
          : [incoming.defaultScheme],
      partnerSpreadSharePct: Math.min(100, Math.max(0, Number(incoming.partnerSpreadSharePct) || 0)),
      fixedPartnerUsdPerLot: {
        ...(existing?.fixedPartnerUsdPerLot || {}),
        ...normalizedRates,
      },
      spreadLabel: incoming.spreadLabel || existing?.spreadLabel || '',
      minDepositLabel: incoming.minDepositLabel || existing?.minDepositLabel || '$0',
      isCentAccount: incoming.isCentAccount ?? existing?.isCentAccount,
    });
  }
  return Array.from(map.values());
}

export async function getRebateSystemConfigWithDb(
  dbConn: Pick<typeof db, 'select'>
): Promise<RebateSystemConfig> {
  const rows = await dbConn.select().from(appSettings);
  const byKey = new Map(rows.map((r) => [r.key, r.value]));

  let baseMemberSharePct = DEFAULT_REBATE_CONFIG.baseMemberSharePct;
  let maxTotalPayoutPct = DEFAULT_REBATE_CONFIG.maxTotalPayoutPct;
  let rawVipTiers: VipTierRebateRule[] | undefined;
  let accounts = sanitizeAccounts(DEFAULT_ACCOUNT_COMMISSION_RULES);
  let updatedAt: string | undefined;

  const rawJson = byKey.get(REBATE_CONFIG_KEY);
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Partial<RebateSystemConfig>;
      if (typeof parsed.baseMemberSharePct === 'number' && Number.isFinite(parsed.baseMemberSharePct)) {
        baseMemberSharePct = Math.min(100, Math.max(1, parsed.baseMemberSharePct));
      }
      if (typeof parsed.maxTotalPayoutPct === 'number' && Number.isFinite(parsed.maxTotalPayoutPct)) {
        maxTotalPayoutPct = Math.min(50, Math.max(1, parsed.maxTotalPayoutPct));
      }
      if (Array.isArray(parsed.vipTiers) && parsed.vipTiers.length > 0) {
        rawVipTiers = parsed.vipTiers;
      }
      if (Array.isArray(parsed.accounts) && parsed.accounts.length > 0) {
        accounts = sanitizeAccounts(parsed.accounts);
      }
      if (typeof parsed.updatedAt === 'string') {
        updatedAt = parsed.updatedAt;
      }
    } catch {
      // Fallback safely to defaults on malformed JSON
    }
  }

  const rawBase = byKey.get(BASE_MEMBER_SHARE_KEY);
  if (rawBase && Number.isFinite(Number(rawBase))) {
    baseMemberSharePct = Math.min(100, Math.max(1, Number(rawBase)));
  }

  const rawMax = byKey.get(MAX_TOTAL_PAYOUT_KEY);
  if (rawMax && Number.isFinite(Number(rawMax))) {
    maxTotalPayoutPct = Math.min(50, Math.max(1, Number(rawMax)));
  }

  // Ensure base never exceeds configured max total payout ceiling
  if (baseMemberSharePct > maxTotalPayoutPct) {
    baseMemberSharePct = maxTotalPayoutPct;
  }

  const vipTiers = sanitizeVipTiers(rawVipTiers, maxTotalPayoutPct);
  const bronzeRule = vipTiers.find((t) => t.tier === 'bronze');
  if (!rawVipTiers && bronzeRule) {
    bronzeRule.baseRebatePct = Math.min(bronzeRule.maxWithBoosterPct, baseMemberSharePct);
  } else if (bronzeRule) {
    baseMemberSharePct = bronzeRule.baseRebatePct;
  }

  return {
    baseMemberSharePct,
    maxTotalPayoutPct,
    vipTiers,
    accounts,
    symbols: DEFAULT_REBATE_SYMBOLS,
    updatedAt,
  };
}

export async function getRebateSystemConfig(): Promise<RebateSystemConfig> {
  return getRebateSystemConfigWithDb(db);
}

export async function getEffectivePayoutBounds(): Promise<{
  baseMemberSharePct: string;
  maxTotalPayoutPct: string;
}> {
  const cfg = await getRebateSystemConfig();
  const cappedMax = Math.min(50, Math.max(1, cfg.maxTotalPayoutPct));
  const cappedBase = Math.min(cappedMax, Math.max(1, cfg.baseMemberSharePct));
  return {
    baseMemberSharePct: cappedBase.toFixed(6),
    maxTotalPayoutPct: cappedMax.toFixed(6),
  };
}

export async function saveRebateSystemConfig(
  input: z.infer<typeof updateRebateConfigSchema>,
  adminId: number | null
): Promise<RebateSystemConfig> {
  const parsed = updateRebateConfigSchema.parse(input);
  const maxTotalPayoutPct = Math.min(50, Math.max(1, parsed.maxTotalPayoutPct));
  const vipTiers = sanitizeVipTiers(parsed.vipTiers, maxTotalPayoutPct);
  const bronzeRule = vipTiers.find((t) => t.tier === 'bronze')!;
  if (!parsed.vipTiers) {
    bronzeRule.baseRebatePct = Math.min(bronzeRule.maxWithBoosterPct, Math.max(1, parsed.baseMemberSharePct));
  }
  const baseMemberSharePct = Math.min(maxTotalPayoutPct, bronzeRule.baseRebatePct);
  const accounts = sanitizeAccounts(parsed.accounts);
  const updatedAt = new Date().toISOString();

  const storedPayload = {
    baseMemberSharePct,
    maxTotalPayoutPct,
    vipTiers,
    accounts,
    updatedAt,
  };

  const pairs: Array<[string, string]> = [
    [REBATE_CONFIG_KEY, JSON.stringify(storedPayload)],
    [BASE_MEMBER_SHARE_KEY, baseMemberSharePct.toFixed(2)],
    [MAX_TOTAL_PAYOUT_KEY, maxTotalPayoutPct.toFixed(2)],
  ];

  for (const [key, value] of pairs) {
    await db
      .insert(appSettings)
      .values({ key, value, updatedByAdminId: adminId, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value, updatedByAdminId: adminId, updatedAt: new Date() },
      });
  }

  // Keep memberships.cashbackBonusPct aligned with Bronze base differential
  for (const tierRule of vipTiers) {
    const extraAboveBronze = Math.max(0, tierRule.baseRebatePct - baseMemberSharePct);
    await db
      .update(memberships)
      .set({ cashbackBonusPct: extraAboveBronze.toFixed(4) })
      .where(eq(memberships.tier, tierRule.tier));
  }

  return {
    baseMemberSharePct,
    maxTotalPayoutPct,
    vipTiers,
    accounts,
    symbols: DEFAULT_REBATE_SYMBOLS,
    updatedAt,
  };
}

export async function getMaxTotalPayoutSetting(
  txDb: Pick<typeof db, 'select'>
): Promise<string> {
  const rows = await txDb
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, MAX_TOTAL_PAYOUT_KEY));
  const raw = rows[0]?.value;
  if (raw && Number.isFinite(Number(raw))) {
    const val = Math.min(100, Math.max(1, Number(raw)));
    return val.toFixed(6);
  }
  return '90.000000';
}

export async function getVipTierRebateBoundsTx(
  txDb: Pick<typeof db, 'select'>,
  tierSlug?: string | null
): Promise<{
  tierKey: VipTierKey;
  baseRebatePct: string;
  maxWithBoosterPct: string;
  globalMaxPayoutPct: string;
}> {
  const cfg = await getRebateSystemConfigWithDb(txDb);
  const rule = getVipTierRebateRule(cfg, tierSlug);
  const globalMax = Math.min(50, Math.max(1, cfg.maxTotalPayoutPct));
  const tierMax = Math.min(globalMax, Math.max(1, rule.maxWithBoosterPct));
  const tierBase = Math.min(tierMax, Math.max(1, rule.baseRebatePct));
  return {
    tierKey: rule.tier,
    baseRebatePct: tierBase.toFixed(6),
    maxWithBoosterPct: tierMax.toFixed(6),
    globalMaxPayoutPct: globalMax.toFixed(6),
  };
}
