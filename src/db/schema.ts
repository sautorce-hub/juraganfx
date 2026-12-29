import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  BillingPeriod,
  VipOrderTierSnapshot,
  VipProrationBreakdown,
} from '../lib/vipPricing.ts';

// 1. Users & Sessions & Preferences
export interface MembershipFeatures {
  basicCalculators?: boolean;
  advancedCalculators?: boolean;
  limitedAnalysis?: boolean;
  dailyAnalysis?: boolean;
  selectedSignals?: boolean;
  premiumSignals?: boolean;
  unlimitedSignals?: boolean;
  marketScanner?: boolean;
  aiAnalysis?: boolean;
  smartJournal?: boolean;
  riskMonitor?: boolean;
  prioritySupport?: boolean;
  priorityWithdrawal?: boolean;
  vipCommunity?: boolean;
  exclusiveCommunity?: boolean;
  premiumEducation?: boolean;
  exclusiveIndicators?: boolean;
}

export interface MembershipEligibilityRules {
  requireVerifiedAccount?: boolean;
  minVerifiedAccounts?: number;
  minTenureDays?: number;
  minVolumeLots?: number;
  minLifetimeCashbackUsd?: number;
  autoUpgrade?: boolean;
  manualOnly?: boolean;
}

export const memberships = pgTable('memberships', {
  id: serial('id').primaryKey(),
  tier: text('tier').notNull().unique(), // bronze, silver, gold, platinum, diamond
  name: text('name').notNull(),
  rank: integer('rank').notNull().default(1),
  icon: text('icon').notNull().default('shield'),
  color: text('color').notNull().default('#CD7F32'),
  badgeStyle: text('badge_style').notNull().default('bronze'),
  descriptionId: text('description_id').notNull().default(''),
  descriptionEn: text('description_en').notNull().default(''),
  cashbackBonusPct: numeric('cashback_bonus_pct', { precision: 8, scale: 4 }).notNull().default('0.0000'),
  minVerifiedAccounts: integer('min_verified_accounts').notNull().default(0),
  minVolumeLots: numeric('min_volume_lots', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  minLifetimeCashbackUsd: numeric('min_lifetime_cashback_usd', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  vipSignalsAccess: boolean('vip_signals_access').notNull().default(false),
  withdrawalPriority: text('withdrawal_priority').notNull().default('standard'), // standard | fast | priority | instant_vip | priority_diamond
  birthdayBonusPoints: integer('birthday_bonus_points').notNull().default(0),
  monthlyBonusPoints: integer('monthly_bonus_points').notNull().default(0),
  aiDailyQuota: integer('ai_daily_quota').notNull().default(5),
  durationDays: integer('duration_days').notNull().default(0), // 0 = no automatic expiry
  isSubscriptionRequired: boolean('is_subscription_required').notNull().default(false),
  featuresJson: jsonb('features_json').$type<MembershipFeatures>().notNull().default({}),
  eligibilityRulesJson: jsonb('eligibility_rules_json').$type<MembershipEligibilityRules>().notNull().default({}),
  benefitsJson: jsonb('benefits_json').$type<string[]>().notNull().default([]),
  qrisPriceIdr: integer('qris_price_idr'),
  monthlyPriceIdr: integer('monthly_price_idr'),
  yearlyPriceIdr: integer('yearly_price_idr'),
  monthlyDurationDays: integer('monthly_duration_days').notNull().default(30),
  yearlyDurationDays: integer('yearly_duration_days').notNull().default(365),
  availableBillingPeriodsJson: jsonb('available_billing_periods_json')
    .$type<BillingPeriod[]>()
    .notNull()
    .default(['monthly', 'yearly']),
  qrisEnabled: boolean('qris_enabled').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
});

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    telegramId: text('telegram_id').unique(),
    email: text('email').unique(),
    phone: text('phone'),
    passwordHash: text('password_hash'),
    username: text('username'),
    firstName: text('first_name').notNull().default('Trader'),
    lastName: text('last_name'),
    photoUrl: text('photo_url'),
    referralCode: text('referral_code').notNull().unique(),
    referredByUserId: integer('referred_by_user_id'),
    membershipId: integer('membership_id').references(() => memberships.id),
    membershipActivatedAt: timestamp('membership_activated_at', { withTimezone: true }),
    membershipExpiresAt: timestamp('membership_expires_at', { withTimezone: true }),
    membershipBillingPeriod: text('membership_billing_period'), // monthly | yearly | null
    vipOverrideManual: boolean('vip_override_manual').notNull().default(false),
    ibStatus: text('ib_status').notNull().default('unverified'), // unverified | pending | verified | rejected | revoked
    ibVerifiedAt: timestamp('ib_verified_at', { withTimezone: true }),
    ibStatusReason: text('ib_status_reason'),
    ibLastCheckedAt: timestamp('ib_last_checked_at', { withTimezone: true }),
    birthDate: text('birth_date'), // MM-DD or YYYY-MM-DD optional
    rewardPointsBalance: integer('reward_points_balance').notNull().default(0),
    rewardPointsLifetime: integer('reward_points_lifetime').notNull().default(0),
    kycStatus: text('kyc_status').notNull().default('unverified'), // unverified, pending, verified
    isBanned: boolean('is_banned').notNull().default(false),
    deletionRequestedAt: timestamp('deletion_requested_at', { withTimezone: true }),
    lastRiskCheckAt: timestamp('last_risk_check_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('users_referral_code_idx').on(table.referralCode),
    index('users_referred_by_idx').on(table.referredByUserId),
  ]
);

export const membershipHistory = pgTable(
  'membership_history',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    previousMembershipId: integer('previous_membership_id').references(() => memberships.id),
    newMembershipId: integer('new_membership_id')
      .notNull()
      .references(() => memberships.id),
    previousTier: text('previous_tier'),
    newTier: text('new_tier').notNull(),
    reason: text('reason').notNull(),
    source: text('source').notNull().default('auto_rule'), // auto_rule | admin_manual | expiration | registration
    changedByAdminId: integer('changed_by_admin_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('membership_history_user_idx').on(table.userId)]
);

export const vipUpgradeOrders = pgTable(
  'vip_upgrade_orders',
  {
    id: serial('id').primaryKey(),
    orderCode: text('order_code').notNull().unique(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetMembershipId: integer('target_membership_id')
      .notNull()
      .references(() => memberships.id),
    targetTier: text('target_tier').notNull(),
    previousTier: text('previous_tier'),
    billingPeriod: text('billing_period').notNull().default('monthly'), // monthly | yearly
    unitPriceIdr: integer('unit_price_idr').notNull().default(0),
    basePriceIdr: integer('base_price_idr').notNull().default(0),
    proratedCreditIdr: integer('prorated_credit_idr').notNull().default(0),
    finalAmountIdr: integer('final_amount_idr').notNull().default(0),
    annualSavingsIdr: integer('annual_savings_idr').notNull().default(0),
    upgradeType: text('upgrade_type').notNull().default('new_purchase'), // new_purchase | renewal | prorated_upgrade | direct_upgrade
    amountIdr: integer('amount_idr').notNull(),
    durationDays: integer('duration_days').notNull().default(30),
    prorationDetailsJson: jsonb('proration_details_json').$type<VipProrationBreakdown | null>(),
    tierSnapshotJson: jsonb('tier_snapshot_json').$type<VipOrderTierSnapshot | null>(),
    qrisPayload: text('qris_payload').notNull(),
    qrisImageUrl: text('qris_image_url'),
    merchantName: text('merchant_name').notNull().default('Juragan FX'),
    status: text('status').notNull().default('pending_payment'), // pending_payment | awaiting_verification | paid_verified | rejected | cancelled | expired
    payerName: text('payer_name'),
    paymentReference: text('payment_reference'),
    proofNote: text('proof_note'),
    verifiedByAdminId: integer('verified_by_admin_id'),
    verificationNote: text('verification_note'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    activatedExpiresAt: timestamp('activated_expires_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('vip_upgrade_orders_user_idx').on(table.userId),
    index('vip_upgrade_orders_status_idx').on(table.status),
  ]
);

export const userSessions = pgTable(
  'user_sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    authSource: text('auth_source').notNull().default('telegram'), // telegram | browser
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('user_sessions_user_id_idx').on(table.userId)]
);

export const userPreferences = pgTable('user_preferences', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  language: text('language').notNull().default('id'), // id | en
  currency: text('currency').notNull().default('USD'), // USD | IDR
  hideBalances: boolean('hide_balances').notNull().default(false),
  notifyRebate: boolean('notify_rebate').notNull().default(true),
  notifyWithdrawal: boolean('notify_withdrawal').notNull().default(true),
  notifyReferral: boolean('notify_referral').notNull().default(true),
  notifySignals: boolean('notify_signals').notNull().default(true),
  notifyAnnouncements: boolean('notify_announcements').notNull().default(true),
  notifyEconomic: boolean('notify_economic').notNull().default(false),
  signalAlertOptIn: boolean('signal_alert_opt_in').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// 2. Admin RBAC
export const roles = pgTable('roles', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(), // super_admin, finance_admin, support_admin, content_admin, auditor
  name: text('name').notNull(),
  description: text('description').notNull(),
});

export const permissions = pgTable('permissions', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  roleSlug: text('role_slug').notNull(),
  description: text('description').notNull(),
});

export const adminUsers = pgTable('admin_users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  mfaSecret: text('mfa_secret'),
  mfaEnabled: boolean('mfa_enabled').notNull().default(false),
  roleSlug: text('role_slug').notNull().default('super_admin'),
  isActive: boolean('is_active').notNull().default(true),
  tokensValidAfter: timestamp('tokens_valid_after', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 3. Brokers & Integrations
export const brokers = pgTable('brokers', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // exness, hfm
  name: text('name').notNull(),
  descriptionId: text('description_id').notNull(),
  descriptionEn: text('description_en').notNull(),
  officialUrl: text('official_url').notNull(),
  ibLink: text('ib_link').notNull().default(''),
  licensingInfo: text('licensing_info').notNull().default(''),
  restrictedJurisdictions: jsonb('restricted_jurisdictions').$type<string[]>().notNull().default([]),
  registrationStepsId: jsonb('registration_steps_id').$type<string[]>().notNull().default([]),
  registrationStepsEn: jsonb('registration_steps_en').$type<string[]>().notNull().default([]),
  linkingStepsId: jsonb('linking_steps_id').$type<string[]>().notNull().default([]),
  linkingStepsEn: jsonb('linking_steps_en').$type<string[]>().notNull().default([]),
  termsText: text('terms_text').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const brokerAccountTypes = pgTable('broker_account_types', {
  id: serial('id').primaryKey(),
  brokerId: integer('broker_id')
    .notNull()
    .references(() => brokers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  platform: text('platform').notNull().default('MT4/MT5'),
  minDeposit: text('min_deposit').notNull().default('$10'),
  spreadInfo: text('spread_info').notNull().default('From 0.0 pips'),
  commissionInfo: text('commission_info').notNull().default('No commission'),
  rebateRate: numeric('rebate_rate', { precision: 12, scale: 6 }).notNull().default('0.000000'),
  rebateModel: text('rebate_model').notNull().default('commission_percentage'), // fixed_per_lot | commission_percentage
  isActive: boolean('is_active').notNull().default(true),
});

export const brokerIntegrations = pgTable('broker_integrations', {
  id: serial('id').primaryKey(),
  brokerCode: text('broker_code').notNull().unique(),
  status: text('status').notNull().default('not_configured'), // connected, not_configured, authentication_failed, api_unavailable, credential_expired
  authMode: text('auth_mode').notNull().default('unconfigured'),
  apiBaseUrl: text('api_base_url').notNull().default(''),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastError: text('last_error'),
  credentialExpiresAt: timestamp('credential_expires_at', { withTimezone: true }),
  transfersEnabled: boolean('transfers_enabled').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// 4. Trading Accounts & Broker Sync Records
export const tradingAccounts = pgTable(
  'trading_accounts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    brokerId: integer('broker_id')
      .notNull()
      .references(() => brokers.id),
    accountNumber: text('account_number').notNull(),
    platform: text('platform').notNull(), // MT4 | MT5
    accountTypeId: integer('account_type_id').references(() => brokerAccountTypes.id),
    accountTypeName: text('account_type_name').notNull().default('Standard'),
    accountCurrency: text('account_currency').notNull().default('USD'),
    status: text('status').notNull().default('pending'), // pending, verified, rejected, revoked, suspended, disconnected
    partnerNetworkVerified: boolean('partner_network_verified').notNull().default(false),
    verificationSource: text('verification_source').notNull().default('none'), // none | api | admin_manual | csv_import
    verificationProof: text('verification_proof'),
    rejectedReason: text('rejected_reason'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
    lastAffiliateCheckAt: timestamp('last_affiliate_check_at', { withTimezone: true }),
    verifiedByAdminId: integer('verified_by_admin_id'),
    brokerCheckOverridden: boolean('broker_check_overridden').notNull().default(false),
    verificationNote: text('verification_note'),
    registeredAt: timestamp('registered_at', { withTimezone: true }).notNull().defaultNow(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('trading_accounts_broker_account_uniq').on(table.brokerId, table.accountNumber),
    index('trading_accounts_user_idx').on(table.userId),
  ]
);

export const brokerClients = pgTable(
  'broker_clients',
  {
    id: serial('id').primaryKey(),
    brokerId: integer('broker_id')
      .notNull()
      .references(() => brokers.id),
    externalClientId: text('external_client_id').notNull(),
    accountNumber: text('account_number').notNull(),
    country: text('country'),
    registrationDate: timestamp('registration_date', { withTimezone: true }),
    rawPayload: jsonb('raw_payload').$type<Record<string, unknown>>(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('broker_clients_uniq').on(table.brokerId, table.externalClientId, table.accountNumber),
  ]
);

export const importJobs = pgTable('import_jobs', {
  id: serial('id').primaryKey(),
  brokerCode: text('broker_code').notNull(),
  fileName: text('file_name').notNull(),
  uploadedByAdminId: integer('uploaded_by_admin_id').notNull(),
  totalRows: integer('total_rows').notNull().default(0),
  processedRows: integer('processed_rows').notNull().default(0),
  skippedRows: integer('skipped_rows').notNull().default(0),
  failedRows: integer('failed_rows').notNull().default(0),
  status: text('status').notNull().default('pending'), // pending, completed, partial, failed
  errorReportJson: jsonb('error_report_json').$type<Array<{ row: number; error: string }>>().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});

export const tradingRecords = pgTable(
  'trading_records',
  {
    id: serial('id').primaryKey(),
    brokerId: integer('broker_id')
      .notNull()
      .references(() => brokers.id),
    tradingAccountId: integer('trading_account_id').references(() => tradingAccounts.id),
    accountNumber: text('account_number').notNull(),
    externalRecordId: text('external_record_id').notNull(),
    symbol: text('symbol').notNull(),
    volumeLots: numeric('volume_lots', { precision: 18, scale: 6 }).notNull(),
    openTime: timestamp('open_time', { withTimezone: true }),
    closeTime: timestamp('close_time', { withTimezone: true }),
    commissionUsd: numeric('commission_usd', { precision: 18, scale: 6 }).notNull(),
    status: text('status').notNull().default('confirmed'), // pending | confirmed | reversed
    rawPayload: jsonb('raw_payload').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('trading_records_broker_ext_uniq').on(table.brokerId, table.externalRecordId)]
);

export const brokerCommissions = pgTable(
  'broker_commissions',
  {
    id: serial('id').primaryKey(),
    brokerId: integer('broker_id')
      .notNull()
      .references(() => brokers.id),
    tradingAccountId: integer('trading_account_id').references(() => tradingAccounts.id),
    tradingRecordId: integer('trading_record_id').references(() => tradingRecords.id),
    accountNumber: text('account_number').notNull(),
    externalTxId: text('external_tx_id').notNull(),
    symbol: text('symbol').notNull().default('UNKNOWN'),
    volumeLots: numeric('volume_lots', { precision: 18, scale: 6 }).notNull().default('0.000000'),
    commissionUsd: numeric('commission_usd', { precision: 18, scale: 6 }).notNull(),
    currency: text('currency').notNull().default('USD'),
    status: text('status').notNull().default('confirmed'), // pending | confirmed | reversed
    periodDate: text('period_date').notNull(),
    sourceType: text('source_type').notNull().default('api'), // api | csv_import
    importJobId: integer('import_job_id').references(() => importJobs.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('broker_commissions_ext_uniq').on(table.brokerId, table.externalTxId),
    index('broker_commissions_acct_idx').on(table.tradingAccountId),
  ]
);

// 5. Cashback Rules & Cashback Transactions
export const cashbackRules = pgTable('cashback_rules', {
  id: serial('id').primaryKey(),
  brokerId: integer('broker_id')
    .notNull()
    .references(() => brokers.id),
  accountTypeId: integer('account_type_id').references(() => brokerAccountTypes.id),
  membershipTier: text('membership_tier'), // null = all tiers
  instrument: text('instrument'), // null = all instruments
  model: text('model').notNull().default('commission_percentage'), // commission_percentage | fixed_per_lot
  rateValue: numeric('rate_value', { precision: 12, scale: 6 }).notNull(), // e.g., 75.000000 for 75% or 6.000000 USD/lot
  version: integer('version').notNull().default(1),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const cashbackTransactions = pgTable(
  'cashback_transactions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    tradingAccountId: integer('trading_account_id')
      .notNull()
      .references(() => tradingAccounts.id),
    brokerCommissionId: integer('broker_commission_id')
      .notNull()
      .references(() => brokerCommissions.id),
    cashbackRuleId: integer('cashback_rule_id').references(() => cashbackRules.id),
    ruleVersion: integer('rule_version').notNull().default(1),
    modelApplied: text('model_applied').notNull(),
    rateApplied: numeric('rate_applied', { precision: 12, scale: 6 }).notNull(),
    volumeLots: numeric('volume_lots', { precision: 18, scale: 6 }).notNull(),
    commissionUsd: numeric('commission_usd', { precision: 18, scale: 6 }).notNull(),
    cashbackUsd: numeric('cashback_usd', { precision: 18, scale: 6 }).notNull(),
    platformRevenueUsd: numeric('platform_revenue_usd', { precision: 18, scale: 6 }).notNull(),
    status: text('status').notNull().default('available'), // pending | confirmed | available | reversed | paid
    idempotencyKey: text('idempotency_key').notNull().unique(),
    reversedReason: text('reversed_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  },
  (table) => [
    index('cashback_tx_user_idx').on(table.userId),
    index('cashback_tx_acct_idx').on(table.tradingAccountId),
  ]
);

// 6. Wallet & Financial Ledger
export const wallets = pgTable('wallets', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  availableBalance: numeric('available_balance', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  pendingBalance: numeric('pending_balance', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  reservedBalance: numeric('reserved_balance', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  lifetimeCashback: numeric('lifetime_cashback', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  totalWithdrawn: numeric('total_withdrawn', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  currency: text('currency').notNull().default('USD'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const ledgerAccounts = pgTable('ledger_accounts', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // USER_AVAILABLE, USER_PENDING, USER_RESERVED, PLATFORM_REVENUE, PAYOUT_CLEARING
  name: text('name').notNull(),
  accountType: text('account_type').notNull(), // asset, liability, equity, revenue, expense
  currency: text('currency').notNull().default('USD'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: serial('id').primaryKey(),
    walletId: integer('wallet_id')
      .notNull()
      .references(() => wallets.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    ledgerAccountCode: text('ledger_account_code').notNull(),
    category: text('category').notNull(), // cashback_credit, referral_reward, withdrawal_reservation, withdrawal_completion, withdrawal_reversal, cashback_reversal, admin_adjustment
    direction: text('direction').notNull(), // credit | debit
    amountUsd: numeric('amount_usd', { precision: 18, scale: 6 }).notNull(),
    balanceBefore: numeric('balance_before', { precision: 18, scale: 6 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 18, scale: 6 }).notNull(),
    referenceType: text('reference_type').notNull(),
    referenceId: text('reference_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    description: text('description').notNull(),
    createdByAdminId: integer('created_by_admin_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('ledger_entries_wallet_idx').on(table.walletId),
    index('ledger_entries_user_idx').on(table.userId),
    index('ledger_entries_created_idx').on(table.createdAt),
  ]
);

// 7. Payment Methods & Withdrawals
export const paymentMethods = pgTable('payment_methods', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // bca, bri, bni, mandiri, cimb, bsi, dana, ovo, gopay, shopeepay, linkaja, paypal, usdt_trc20, usdt_bep20
  name: text('name').notNull(),
  category: text('category').notNull(), // bank_id | ewallet_id | international | crypto
  currency: text('currency').notNull().default('IDR'),
  minWithdrawalUsd: numeric('min_withdrawal_usd', { precision: 18, scale: 6 }).notNull().default('10.000000'),
  maxWithdrawalUsd: numeric('max_withdrawal_usd', { precision: 18, scale: 6 }).notNull().default('5000.000000'),
  feeType: text('fee_type').notNull().default('fixed'), // fixed | percentage
  feeValue: numeric('fee_value', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  requiresManualApproval: boolean('requires_manual_approval').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(1),
});

export const userPaymentAccounts = pgTable(
  'user_payment_accounts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    paymentMethodId: integer('payment_method_id')
      .notNull()
      .references(() => paymentMethods.id),
    accountHolderName: text('account_holder_name').notNull(),
    accountNumber: text('account_number').notNull(),
    bankOrNetwork: text('bank_or_network').notNull(),
    isVerified: boolean('is_verified').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('user_payment_accounts_user_idx').on(table.userId)]
);

export const withdrawals = pgTable(
  'withdrawals',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    walletId: integer('wallet_id')
      .notNull()
      .references(() => wallets.id),
    paymentMethodId: integer('payment_method_id')
      .notNull()
      .references(() => paymentMethods.id),
    userPaymentAccountId: integer('user_payment_account_id').references(() => userPaymentAccounts.id),
    amountUsd: numeric('amount_usd', { precision: 18, scale: 6 }).notNull(),
    feeUsd: numeric('fee_usd', { precision: 18, scale: 6 }).notNull(),
    netAmountUsd: numeric('net_amount_usd', { precision: 18, scale: 6 }).notNull(),
    targetCurrency: text('target_currency').notNull().default('USD'),
    exchangeRate: numeric('exchange_rate', { precision: 18, scale: 6 }).notNull().default('1.000000'),
    netTargetAmount: numeric('net_target_amount', { precision: 18, scale: 2 }).notNull(),
    payoutAccountSnapshot: jsonb('payout_account_snapshot').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('pending'), // pending, under_review, approved, processing, completed, rejected, failed, cancelled
    txReference: text('tx_reference'),
    riskFlag: boolean('risk_flag').notNull().default(false),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    reviewedByAdminId: integer('reviewed_by_admin_id'),
    reviewNote: text('review_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('withdrawals_user_idx').on(table.userId), index('withdrawals_status_idx').on(table.status)]
);

export const withdrawalStatusHistory = pgTable('withdrawal_status_history', {
  id: serial('id').primaryKey(),
  withdrawalId: integer('withdrawal_id')
    .notNull()
    .references(() => withdrawals.id, { onDelete: 'cascade' }),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  changedByAdminId: integer('changed_by_admin_id'),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 8. Referrals
export const referrals = pgTable(
  'referrals',
  {
    id: serial('id').primaryKey(),
    referrerUserId: integer('referrer_user_id')
      .notNull()
      .references(() => users.id),
    referredUserId: integer('referred_user_id')
      .notNull()
      .unique()
      .references(() => users.id),
    referralCode: text('referral_code').notNull(),
    status: text('status').notNull().default('registered'), // registered | verified | flagged
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('referrals_referrer_idx').on(table.referrerUserId)]
);

export const referralRewards = pgTable(
  'referral_rewards',
  {
    id: serial('id').primaryKey(),
    referralId: integer('referral_id')
      .notNull()
      .references(() => referrals.id),
    referrerUserId: integer('referrer_user_id')
      .notNull()
      .references(() => users.id),
    referredUserId: integer('referred_user_id')
      .notNull()
      .references(() => users.id),
    cashbackTransactionId: integer('cashback_transaction_id').references(() => cashbackTransactions.id),
    rewardUsd: numeric('reward_usd', { precision: 18, scale: 6 }).notNull(),
    status: text('status').notNull().default('credited'), // credited | reversed
    idempotencyKey: text('idempotency_key').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('referral_rewards_referrer_idx').on(table.referrerUserId)]
);

// 9. Signals, Market, Economic Calendar
export const tradingSignals = pgTable(
  'trading_signals',
  {
    id: serial('id').primaryKey(),
    signalKey: text('signal_key'),
    instrument: text('instrument').notNull(),
    direction: text('direction').notNull(), // BUY | SELL
    entryRange: text('entry_range').notNull(),
    entryMin: numeric('entry_min', { precision: 18, scale: 6 }),
    entryMax: numeric('entry_max', { precision: 18, scale: 6 }),
    stopLoss: text('stop_loss').notNull(),
    stopLossNum: numeric('stop_loss_num', { precision: 18, scale: 6 }),
    tp1: text('tp1').notNull(),
    tp1Num: numeric('tp1_num', { precision: 18, scale: 6 }),
    tp2: text('tp2'),
    tp2Num: numeric('tp2_num', { precision: 18, scale: 6 }),
    tp3: text('tp3'),
    tp3Num: numeric('tp3_num', { precision: 18, scale: 6 }),
    riskReward: text('risk_reward').notNull().default('1:2'),
    timeframe: text('timeframe').notNull().default('H1'),
    strategyCode: text('strategy_code'),
    confluenceScore: integer('confluence_score').notNull().default(0),
    marketTrend: text('market_trend').notNull().default('neutral'),
    indicatorsJson: jsonb('indicators_json').$type<Record<string, unknown>>().default({}),
    marketStructureJson: jsonb('market_structure_json').$type<Record<string, unknown>>().default({}),
    supportingLevelsJson: jsonb('supporting_levels_json')
      .$type<{
        supports?: number[];
        resistances?: number[];
        pivots?: Record<string, number> | null;
        fibonacci?: Record<string, number> | null;
      }>()
      .default({}),
    confidenceReasonsJson: jsonb('confidence_reasons_json').$type<string[]>().default([]),
    trendStrengthJson: jsonb('trend_strength_json')
      .$type<{ bullishPct: number; bearishPct: number; dominant: string; trendLabel: string; emaAlignment?: string; summary: string } | null>(),
    candleTime: timestamp('candle_time', { withTimezone: true }),
    marketDataAt: timestamp('market_data_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    invalidationConditions: text('invalidation_conditions'),
    analysis: text('analysis').notNull(),
    chartImageUrl: text('chart_image_url'),
    vipOnly: boolean('vip_only').notNull().default(false),
    minMembershipTier: text('min_membership_tier').notNull().default('silver'), // bronze, silver, gold, platinum, diamond
    publicationMode: text('publication_mode').notNull().default('manual'), // manual | auto_approval | auto_publish
    approvalStatus: text('approval_status').notNull().default('approved'), // pending_approval | approved | rejected
    approvedByAdminId: integer('approved_by_admin_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    status: text('status').notNull().default('active'), // pending_entry, active, tp1_reached, tp2_reached, tp3_reached, sl_reached, expired, invalidated, cancelled, closed, outcome_uncertain
    mfeR: numeric('mfe_r', { precision: 10, scale: 4 }),
    maeR: numeric('mae_r', { precision: 10, scale: 4 }),
    realizedR: numeric('realized_r', { precision: 10, scale: 4 }),
    realizedPips: numeric('realized_pips', { precision: 14, scale: 2 }),
    realizedPoints: numeric('realized_points', { precision: 14, scale: 2 }),
    pnlUnit: text('pnl_unit'), // 'points' | 'pips' | null
    exitPrice: numeric('exit_price', { precision: 18, scale: 6 }),
    durationMinutes: integer('duration_minutes'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    evaluationNotes: text('evaluation_notes'),
    createdByAdminId: integer('created_by_admin_id'),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('trading_signals_inst_tf_idx').on(table.instrument, table.timeframe),
    index('trading_signals_status_idx').on(table.status),
    index('trading_signals_key_idx').on(table.signalKey),
  ]
);

export const signalHistory = pgTable('signal_history', {
  id: serial('id').primaryKey(),
  signalId: integer('signal_id')
    .notNull()
    .references(() => tradingSignals.id, { onDelete: 'cascade' }),
  changedByAdminId: integer('changed_by_admin_id'),
  previousStatus: text('previous_status'),
  newStatus: text('new_status').notNull(),
  changeNote: text('change_note'),
  snapshotJson: jsonb('snapshot_json').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const aiSignalLessons = pgTable('ai_signal_lessons', {
  id: serial('id').primaryKey(),
  lessonDate: text('lesson_date').notNull().unique(),
  summary: text('summary').notNull(),
  statsJson: jsonb('stats_json').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const marketWatchlists = pgTable(
  'market_watchlists',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    symbol: text('symbol').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('market_watchlist_user_sym_uniq').on(table.userId, table.symbol)]
);

export const economicEvents = pgTable('economic_events', {
  id: serial('id').primaryKey(),
  externalEventId: text('external_event_id').unique(),
  title: text('title').notNull(),
  country: text('country').notNull(),
  currency: text('currency').notNull(),
  impact: text('impact').notNull(), // high | medium | low
  eventTime: timestamp('event_time', { withTimezone: true }).notNull(),
  previousValue: text('previous_value'),
  forecastValue: text('forecast_value'),
  actualValue: text('actual_value'),
  source: text('source').notNull().default('admin'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 10. Academy, Promotions, Notifications
export const articleCategories = pgTable('article_categories', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  nameId: text('name_id').notNull(),
  nameEn: text('name_en').notNull(),
  sortOrder: integer('sort_order').notNull().default(1),
});

export const articles = pgTable('articles', {
  id: serial('id').primaryKey(),
  categoryId: integer('category_id')
    .notNull()
    .references(() => articleCategories.id),
  slug: text('slug').notNull().unique(),
  titleId: text('title_id').notNull(),
  titleEn: text('title_en').notNull(),
  summaryId: text('summary_id').notNull(),
  summaryEn: text('summary_en').notNull(),
  contentId: text('content_id').notNull(),
  contentEn: text('content_en').notNull(),
  coverImageUrl: text('cover_image_url'),
  videoUrl: text('video_url'),
  readMinutes: integer('read_minutes').notNull().default(5),
  isFeatured: boolean('is_featured').notNull().default(false),
  status: text('status').notNull().default('published'), // draft | published | archived
  createdByAdminId: integer('created_by_admin_id'),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const bookmarks = pgTable(
  'bookmarks',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    articleId: integer('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    progressPct: integer('progress_pct').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('bookmarks_user_article_uniq').on(table.userId, table.articleId)]
);

export const promotions = pgTable('promotions', {
  id: serial('id').primaryKey(),
  titleId: text('title_id').notNull(),
  titleEn: text('title_en').notNull(),
  descriptionId: text('description_id').notNull(),
  descriptionEn: text('description_en').notNull(),
  eligibilityRules: text('eligibility_rules').notNull(),
  termsText: text('terms_text').notNull(),
  bannerImageUrl: text('banner_image_url'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }), // null = global announcement
    title: text('title').notNull(),
    body: text('body').notNull(),
    category: text('category').notNull().default('announcement'), // registration, account_verified, rebate, withdrawal, referral, signal, announcement
    isRead: boolean('is_read').notNull().default(false),
    telegramSent: boolean('telegram_sent').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('notifications_user_idx').on(table.userId)]
);

// 11. Support System
export const supportTickets = pgTable('support_tickets', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  category: text('category').notNull(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'), // open, in_progress, waiting_for_user, resolved, closed
  priority: text('priority').notNull().default('normal'),
  assignedAdminId: integer('assigned_admin_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const supportMessages = pgTable('support_messages', {
  id: serial('id').primaryKey(),
  ticketId: integer('ticket_id')
    .notNull()
    .references(() => supportTickets.id, { onDelete: 'cascade' }),
  senderType: text('sender_type').notNull(), // user | admin
  senderId: integer('sender_id').notNull(),
  message: text('message').notNull(),
  attachmentUrl: text('attachment_url'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 12. Background Jobs, Audit Logs, Settings, Exchange Rates
export const synchronizationJobs = pgTable('synchronization_jobs', {
  id: serial('id').primaryKey(),
  jobKey: text('job_key').notNull().unique(),
  brokerCode: text('broker_code'),
  intervalSeconds: integer('interval_seconds').notNull().default(300),
  isEnabled: boolean('is_enabled').notNull().default(true),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  lockedBy: text('locked_by'),
  lastStatus: text('last_status').notNull().default('idle'),
  lastMessage: text('last_message'),
});

export const synchronizationLogs = pgTable('synchronization_logs', {
  id: serial('id').primaryKey(),
  jobKey: text('job_key').notNull(),
  brokerCode: text('broker_code'),
  status: text('status').notNull(), // success | skipped | error
  recordsProcessed: integer('records_processed').notNull().default(0),
  errorMessage: text('error_message'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorType: text('actor_type').notNull(), // admin | user | system
    actorId: text('actor_id').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    detailsJson: jsonb('details_json').$type<Record<string, unknown>>().default({}),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('audit_logs_created_idx').on(table.createdAt)]
);

export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  isSecret: boolean('is_secret').notNull().default(false),
  updatedByAdminId: integer('updated_by_admin_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const exchangeRates = pgTable('exchange_rates', {
  id: serial('id').primaryKey(),
  baseCurrency: text('base_currency').notNull(),
  quoteCurrency: text('quote_currency').notNull(),
  rate: numeric('rate', { precision: 18, scale: 6 }).notNull(),
  source: text('source').notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
});

// 13. Gamification: Reward Points, Daily Check-In, Missions & Reward Store
export const rewardPointTransactions = pgTable(
  'reward_point_transactions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    direction: text('direction').notNull(), // credit | debit
    points: integer('points').notNull(),
    balanceBefore: integer('balance_before').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    category: text('category').notNull(), // daily_checkin, mission_claim, store_redeem, vip_bonus, admin_adjustment
    referenceType: text('reference_type').notNull(),
    referenceId: text('reference_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    description: text('description').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('reward_point_tx_user_idx').on(table.userId)]
);

export const dailyCheckins = pgTable(
  'daily_checkins',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    checkinDate: text('checkin_date').notNull(), // YYYY-MM-DD (WIB)
    streakDay: integer('streak_day').notNull(), // 1..7
    pointsAwarded: integer('points_awarded').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('daily_checkins_user_date_uniq').on(table.userId, table.checkinDate)]
);

export const missions = pgTable('missions', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  titleId: text('title_id').notNull(),
  titleEn: text('title_en').notNull(),
  descriptionId: text('description_id').notNull(),
  descriptionEn: text('description_en').notNull(),
  missionType: text('mission_type').notNull(), // link_first_account | trading_volume | invite_referral | share_app
  targetValue: numeric('target_value', { precision: 18, scale: 6 }).notNull().default('1.000000'),
  rewardPoints: integer('reward_points').notNull(),
  periodType: text('period_type').notNull().default('once'), // once | weekly | monthly
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userMissionProgress = pgTable(
  'user_mission_progress',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    missionId: integer('mission_id')
      .notNull()
      .references(() => missions.id, { onDelete: 'cascade' }),
    periodKey: text('period_key').notNull(), // once | YYYY-Wxx | YYYY-MM
    progressValue: numeric('progress_value', { precision: 18, scale: 6 }).notNull().default('0.000000'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    pointsAwarded: integer('points_awarded').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('user_mission_progress_uniq').on(table.userId, table.missionId, table.periodKey)]
);

export const rewardStoreItems = pgTable('reward_store_items', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  category: text('category').notNull().default('booster'), // booster | vip_access | education | journal_upgrade | indicator | template | merch | voucher | wallet_usd
  titleId: text('title_id').notNull(),
  titleEn: text('title_en').notNull(),
  descriptionId: text('description_id').notNull(),
  descriptionEn: text('description_en').notNull(),
  imageUrl: text('image_url'),
  rewardType: text('reward_type').notNull(), // cashback_booster | vip_signal_voucher | temporary_vip | educational_resource | journal_upgrade | indicator_access | template_pack | merch | voucher | wallet_usd
  pointsCost: integer('points_cost').notNull(),
  valueNumeric: numeric('value_numeric', { precision: 18, scale: 6 }).notNull(),
  durationDays: integer('duration_days').notNull().default(0),
  stockTotal: integer('stock_total'), // null = unlimited
  stockRemaining: integer('stock_remaining'), // null = unlimited
  minMembershipTier: text('min_membership_tier').notNull().default('bronze'),
  termsText: text('terms_text').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const rewardRedemptions = pgTable(
  'reward_redemptions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    itemId: integer('item_id')
      .notNull()
      .references(() => rewardStoreItems.id),
    pointsSpent: integer('points_spent').notNull(),
    rewardType: text('reward_type').notNull(),
    valueNumeric: numeric('value_numeric', { precision: 18, scale: 6 }).notNull(),
    status: text('status').notNull().default('active'), // active | applied | expired | cancelled | refunded
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    refundedPoints: integer('refunded_points').notNull().default(0),
    notes: text('notes'),
    ledgerEntryId: integer('ledger_entry_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('reward_redemptions_user_idx').on(table.userId)]
);

// 14. Market Data, Technical Strategies, Market Scanner & Alerts
export const marketInstruments = pgTable('market_instruments', {
  id: serial('id').primaryKey(),
  symbol: text('symbol').notNull().unique(),
  name: text('name').notNull(),
  category: text('category').notNull(), // forex | metals | crypto | indices
  contractSize: numeric('contract_size', { precision: 18, scale: 4 }).notNull().default('100000.0000'),
  pointSize: numeric('point_size', { precision: 12, scale: 6 }).notNull().default('0.000010'),
  tickSize: numeric('tick_size', { precision: 12, scale: 6 }).notNull().default('0.000010'),
  pipSize: numeric('pip_size', { precision: 12, scale: 6 }).notNull().default('0.000100'),
  decimals: integer('decimals').notNull().default(5),
  providerSymbol: text('provider_symbol'),
  providerSupported: boolean('provider_supported').notNull().default(false),
  isEnabled: boolean('is_enabled').notNull().default(true),
  sessionRule: text('session_rule').notNull().default('24_5'), // 24_5 | 24_7 | us_indices
  spreadTypicalPips: numeric('spread_typical_pips', { precision: 8, scale: 2 }).notNull().default('1.50'),
  lastPrice: numeric('last_price', { precision: 18, scale: 6 }),
  lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
  source: text('source').notNull().default('unconfigured'),
});

export const marketCandles = pgTable(
  'market_candles',
  {
    id: serial('id').primaryKey(),
    symbol: text('symbol').notNull(),
    timeframe: text('timeframe').notNull(), // M5 | M15 | M30 | H1 | H4 | D1
    openTime: timestamp('open_time', { withTimezone: true }).notNull(),
    open: numeric('open', { precision: 18, scale: 6 }).notNull(),
    high: numeric('high', { precision: 18, scale: 6 }).notNull(),
    low: numeric('low', { precision: 18, scale: 6 }).notNull(),
    close: numeric('close', { precision: 18, scale: 6 }).notNull(),
    volume: numeric('volume', { precision: 20, scale: 4 }),
    isClosed: boolean('is_closed').notNull().default(true),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('market_candles_sym_tf_time_uniq').on(table.symbol, table.timeframe, table.openTime),
    index('market_candles_sym_tf_idx').on(table.symbol, table.timeframe),
  ]
);

export const signalStrategies = pgTable('signal_strategies', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull(),
  category: text('category').notNull(), // trend | breakout | pullback | reversal | momentum | mtf | volatility | range
  isEnabled: boolean('is_enabled').notNull().default(true),
  minConfluenceScore: integer('min_confluence_score').notNull().default(65),
  minRiskReward: numeric('min_risk_reward', { precision: 6, scale: 2 }).notNull().default('1.50'),
  maxVolatilityAtrPct: numeric('max_volatility_atr_pct', { precision: 6, scale: 2 }).notNull().default('3.50'),
  configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull().default({}),
  backtestPassed: boolean('backtest_passed').notNull().default(false),
  forwardTestPassed: boolean('forward_test_passed').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const marketScannerResults = pgTable(
  'market_scanner_results',
  {
    id: serial('id').primaryKey(),
    scannerKey: text('scanner_key'),
    symbol: text('symbol').notNull(),
    timeframe: text('timeframe').notNull(),
    setupType: text('setup_type').notNull(), // ema_crossover | rsi_overbought | rsi_oversold | sr_breakout | volatility_expansion | volatility_compression | trend_reversal | mtf_alignment | wait_consolidation
    direction: text('direction').notNull(), // BULLISH | BEARISH | NEUTRAL
    strengthScore: integer('strength_score').notNull().default(50),
    price: numeric('price', { precision: 18, scale: 6 }),
    summary: text('summary').notNull(),
    indicatorsJson: jsonb('indicators_json').$type<Record<string, unknown>>().notNull().default({}),
    scannedAt: timestamp('scanned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('scanner_results_sym_tf_idx').on(table.symbol, table.timeframe),
    uniqueIndex('scanner_results_key_uniq').on(table.scannerKey),
  ]
);

export const marketAlerts = pgTable(
  'market_alerts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    symbol: text('symbol').notNull(),
    timeframe: text('timeframe').notNull().default('M15'),
    conditionType: text('condition_type').notNull(), // price_above | price_below | scanner_setup | rsi_extreme
    targetValue: numeric('target_value', { precision: 18, scale: 6 }),
    isActive: boolean('is_active').notNull().default(true),
    triggeredAt: timestamp('triggered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('market_alerts_user_idx').on(table.userId)]
);

// 15. Strategy Backtesting
export const backtestRuns = pgTable('backtest_runs', {
  id: serial('id').primaryKey(),
  strategyCode: text('strategy_code').notNull(),
  symbol: text('symbol').notNull(),
  timeframe: text('timeframe').notNull(),
  startDate: text('start_date').notNull(),
  endDate: text('end_date').notNull(),
  initialCapital: numeric('initial_capital', { precision: 18, scale: 2 }).notNull().default('10000.00'),
  riskPerTradePct: numeric('risk_per_trade_pct', { precision: 6, scale: 2 }).notNull().default('1.00'),
  spreadPips: numeric('spread_pips', { precision: 8, scale: 2 }).notNull().default('1.50'),
  commissionPerLot: numeric('commission_per_lot', { precision: 8, scale: 2 }).notNull().default('7.00'),
  slippagePips: numeric('slippage_pips', { precision: 8, scale: 2 }).notNull().default('0.30'),
  inSampleRatioPct: integer('in_sample_ratio_pct').notNull().default(70),
  paramsJson: jsonb('params_json').$type<Record<string, unknown>>().notNull().default({}),
  metricsJson: jsonb('metrics_json').$type<Record<string, unknown>>().notNull().default({}),
  equityCurveJson: jsonb('equity_curve_json').$type<Array<{ time: string; balance: number; drawdownPct: number }>>().notNull().default([]),
  createdByAdminId: integer('created_by_admin_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const backtestTrades = pgTable(
  'backtest_trades',
  {
    id: serial('id').primaryKey(),
    backtestRunId: integer('backtest_run_id')
      .notNull()
      .references(() => backtestRuns.id, { onDelete: 'cascade' }),
    tradeIndex: integer('trade_index').notNull(),
    direction: text('direction').notNull(),
    entryTime: text('entry_time').notNull(),
    exitTime: text('exit_time').notNull(),
    entryPrice: numeric('entry_price', { precision: 18, scale: 6 }).notNull(),
    stopLoss: numeric('stop_loss', { precision: 18, scale: 6 }).notNull(),
    takeProfit: numeric('take_profit', { precision: 18, scale: 6 }).notNull(),
    exitPrice: numeric('exit_price', { precision: 18, scale: 6 }).notNull(),
    outcome: text('outcome').notNull(), // win | loss | expired
    rMultiple: numeric('r_multiple', { precision: 10, scale: 4 }).notNull(),
    pnlUsd: numeric('pnl_usd', { precision: 18, scale: 2 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 18, scale: 2 }).notNull(),
    sampleSplit: text('sample_split').notNull().default('in_sample'), // in_sample | out_of_sample
  },
  (table) => [index('backtest_trades_run_idx').on(table.backtestRunId)]
);

// 16. AI Analysis & News Intelligence
export const aiAnalysisRecords = pgTable(
  'ai_analysis_records',
  {
    id: serial('id').primaryKey(),
    scope: text('scope').notNull(), // market_daily | market_weekly | signal | news | journal
    referenceKey: text('reference_key').notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
    language: text('language').notNull().default('id'),
    provider: text('provider').notNull().default('rule_based'),
    model: text('model').notNull().default('deterministic'),
    isAiGenerated: boolean('is_ai_generated').notNull().default(false),
    fallbackRuleBased: boolean('fallback_rule_based').notNull().default(true),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    structuredJson: jsonb('structured_json').$type<Record<string, unknown>>().notNull().default({}),
    riskDisclosure: text('risk_disclosure').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ai_analysis_scope_ref_idx').on(table.scope, table.referenceKey)]
);

export const aiUsageLogs = pgTable(
  'ai_usage_logs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    scope: text('scope').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    status: text('status').notNull(), // success | fallback | error | rate_limited
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ai_usage_logs_created_idx').on(table.createdAt)]
);

// 17. Smart Trading Journal & Risk Guardian
export const tradingJournalEntries = pgTable(
  'trading_journal_entries',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tradingAccountId: integer('trading_account_id').references(() => tradingAccounts.id, { onDelete: 'set null' }),
    externalTicket: text('external_ticket'),
    symbol: text('symbol').notNull(),
    direction: text('direction').notNull(), // BUY | SELL
    lotSize: numeric('lot_size', { precision: 12, scale: 4 }).notNull(),
    entryPrice: numeric('entry_price', { precision: 18, scale: 6 }).notNull(),
    exitPrice: numeric('exit_price', { precision: 18, scale: 6 }),
    stopLoss: numeric('stop_loss', { precision: 18, scale: 6 }),
    takeProfit: numeric('take_profit', { precision: 18, scale: 6 }),
    openTime: timestamp('open_time', { withTimezone: true }).notNull().defaultNow(),
    closeTime: timestamp('close_time', { withTimezone: true }),
    commissionUsd: numeric('commission_usd', { precision: 14, scale: 4 }).notNull().default('0.0000'),
    swapUsd: numeric('swap_usd', { precision: 14, scale: 4 }).notNull().default('0.0000'),
    pnlUsd: numeric('pnl_usd', { precision: 14, scale: 4 }).notNull().default('0.0000'),
    rMultiple: numeric('r_multiple', { precision: 10, scale: 4 }),
    strategyTag: text('strategy_tag').notNull().default('Discretionary'),
    sessionTag: text('session_tag').notNull().default('London'), // Asia | London | New York | Overlap
    emotionsTag: text('emotions_tag').notNull().default('Calm'),
    notes: text('notes').notNull().default(''),
    lessonsLearned: text('lessons_learned').notNull().default(''),
    mistakesTag: text('mistakes_tag'),
    screenshotBase64: text('screenshot_base64'),
    followedPlan: boolean('followed_plan').notNull().default(true),
    aiReviewJson: jsonb('ai_review_json').$type<Record<string, unknown>>(),
    source: text('source').notNull().default('manual'), // manual | mt_import
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('journal_user_idx').on(table.userId),
    index('journal_user_ticket_idx').on(table.userId, table.externalTicket),
  ]
);

export const tradingJournalImports = pgTable(
  'trading_journal_imports',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileName: text('file_name').notNull(),
    format: text('format').notNull(), // csv | xlsx | mt_html
    totalRows: integer('total_rows').notNull().default(0),
    importedRows: integer('imported_rows').notNull().default(0),
    skippedDuplicates: integer('skipped_duplicates').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('journal_imports_user_idx').on(table.userId)]
);

export const userRiskSettings = pgTable('user_risk_settings', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  accountEquityUsd: numeric('account_equity_usd', { precision: 18, scale: 2 }).notNull().default('1000.00'),
  maxRiskPerTradePct: numeric('max_risk_per_trade_pct', { precision: 6, scale: 2 }).notNull().default('2.00'),
  maxDailyLossPct: numeric('max_daily_loss_pct', { precision: 6, scale: 2 }).notNull().default('5.00'),
  maxWeeklyLossPct: numeric('max_weekly_loss_pct', { precision: 6, scale: 2 }).notNull().default('10.00'),
  maxDailyTrades: integer('max_daily_trades').notNull().default(6),
  pauseOnLossStreak: integer('pause_on_loss_streak').notNull().default(3),
  avoidHighImpactNews: boolean('avoid_high_impact_news').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const riskAlerts = pgTable(
  'risk_alerts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    ruleCode: text('rule_code').notNull(),
    severity: text('severity').notNull().default('warning'), // info | warning | critical
    title: text('title').notNull(),
    message: text('message').notNull(),
    isAcknowledged: boolean('is_acknowledged').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('risk_alerts_user_idx').on(table.userId)]
);

// 18. Achievements, Educational Quizzes, VIP Telegram Communities & Notification Queue
export const achievements = pgTable('achievements', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  titleId: text('title_id').notNull(),
  titleEn: text('title_en').notNull(),
  descriptionId: text('description_id').notNull(),
  descriptionEn: text('description_en').notNull(),
  badgeIcon: text('badge_icon').notNull().default('award'),
  badgeColor: text('badge_color').notNull().default('#D4AF37'),
  category: text('category').notNull().default('milestone'),
  criteriaJson: jsonb('criteria_json').$type<Record<string, unknown>>().notNull().default({}),
  pointsReward: integer('points_reward').notNull().default(50),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(1),
});

export const userAchievements = pgTable(
  'user_achievements',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    achievementId: integer('achievement_id')
      .notNull()
      .references(() => achievements.id, { onDelete: 'cascade' }),
    unlockedAt: timestamp('unlocked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('user_achievements_uniq').on(table.userId, table.achievementId)]
);

export interface QuizQuestion {
  id: string;
  questionId: string;
  questionEn: string;
  optionsId: string[];
  optionsEn: string[];
  correctIndex: number;
}

export const educationalQuizzes = pgTable('educational_quizzes', {
  id: serial('id').primaryKey(),
  articleId: integer('article_id').references(() => articles.id, { onDelete: 'set null' }),
  slug: text('slug').notNull().unique(),
  titleId: text('title_id').notNull(),
  titleEn: text('title_en').notNull(),
  questionsJson: jsonb('questions_json').$type<QuizQuestion[]>().notNull().default([]),
  passingScorePct: integer('passing_score_pct').notNull().default(70),
  rewardPoints: integer('reward_points').notNull().default(100),
  minMembershipTier: text('min_membership_tier').notNull().default('bronze'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userQuizAttempts = pgTable(
  'user_quiz_attempts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    quizId: integer('quiz_id')
      .notNull()
      .references(() => educationalQuizzes.id, { onDelete: 'cascade' }),
    scorePct: integer('score_pct').notNull(),
    passed: boolean('passed').notNull().default(false),
    pointsAwarded: integer('points_awarded').notNull().default(0),
    answersJson: jsonb('answers_json').$type<number[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('user_quiz_attempts_user_idx').on(table.userId, table.quizId)]
);

export const telegramCommunities = pgTable('telegram_communities', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // public | vip_signals | gold | platinum | diamond | education
  name: text('name').notNull(),
  communityType: text('community_type').notNull(),
  chatId: text('chat_id').notNull().default(''),
  minMembershipTier: text('min_membership_tier').notNull().default('bronze'),
  inviteLinkCache: text('invite_link_cache'),
  descriptionId: text('description_id').notNull().default(''),
  descriptionEn: text('description_en').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const communityAccessRecords = pgTable(
  'community_access_records',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    communityId: integer('community_id')
      .notNull()
      .references(() => telegramCommunities.id, { onDelete: 'cascade' }),
    inviteLink: text('invite_link'),
    inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
    status: text('status').notNull().default('eligible'), // eligible | invited | approved | active | revoked | declined
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }).notNull().defaultNow(),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('community_access_user_comm_uniq').on(table.userId, table.communityId)]
);

export const notificationQueue = pgTable(
  'notification_queue',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
    chatId: text('chat_id'),
    category: text('category').notNull(), // signal | news | check_in | membership | withdrawal | announcement | risk
    title: text('title').notNull(),
    body: text('body').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().default({}),
    status: text('status').notNull().default('pending'), // pending | sent | failed | skipped
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    lastError: text('last_error'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('notification_queue_status_idx').on(table.status)]
);

// 19. Exclusive VIP Member Discussion Chat
export const vipChatRooms = pgTable('vip_chat_rooms', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // vip-lounge | gold-desk | platinum-circle
  nameId: text('name_id').notNull(),
  nameEn: text('name_en').notNull(),
  descriptionId: text('description_id').notNull().default(''),
  descriptionEn: text('description_en').notNull().default(''),
  minMembershipTier: text('min_membership_tier').notNull().default('silver'), // silver | gold | platinum | diamond
  sortOrder: integer('sort_order').notNull().default(1),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const vipChatMessages = pgTable(
  'vip_chat_messages',
  {
    id: serial('id').primaryKey(),
    roomId: integer('room_id')
      .notNull()
      .references(() => vipChatRooms.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    replyToMessageId: integer('reply_to_message_id'),
    instrumentTag: text('instrument_tag'),
    message: text('message').notNull(),
    clientNonce: text('client_nonce'),
    isPinned: boolean('is_pinned').notNull().default(false),
    isDeleted: boolean('is_deleted').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('vip_chat_messages_room_created_idx').on(table.roomId, table.createdAt),
    index('vip_chat_messages_user_idx').on(table.userId),
  ]
);

// 20. Fitur member asli konsep D (alert/jurnal/misi/polling/paper)
export const paperPositions = pgTable(
  'paper_positions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    symbol: text('symbol').notNull().default('XAU/USD'),
    side: text('side').notNull(), // BUY | SELL (latihan/paper, bukan order broker)
    lotSize: numeric('lot_size', { precision: 12, scale: 4 }).notNull().default('0.0100'),
    entryPrice: numeric('entry_price', { precision: 18, scale: 6 }).notNull(),
    exitPrice: numeric('exit_price', { precision: 18, scale: 6 }),
    status: text('status').notNull().default('open'), // open | closed
    resultPips: numeric('result_pips', { precision: 14, scale: 2 }),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [index('paper_positions_user_idx').on(table.userId, table.status)]
);

export const memberPollVotes = pgTable(
  'member_poll_votes',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    pollDate: text('poll_date').notNull(), // YYYY-MM-DD WIB
    choice: text('choice').notNull(), // naik | turun
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('member_poll_votes_uniq').on(table.userId, table.pollDate)]
);

export const memberDailyMissionClaims = pgTable(
  'member_daily_mission_claims',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    missionCode: text('mission_code').notNull(),
    missionDate: text('mission_date').notNull(), // YYYY-MM-DD WIB
    pointsAwarded: integer('points_awarded').notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('member_daily_mission_uniq').on(table.userId, table.missionCode, table.missionDate)]
);

export const notificationReads = pgTable(
  'notification_reads',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    notificationId: integer('notification_id').notNull().references(() => notifications.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('notification_reads_uniq').on(table.userId, table.notificationId)]
);

export const memberActivityEvents = pgTable(
  'member_activity_events',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    eventDate: text('event_date').notNull(), // YYYY-MM-DD WIB
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('member_activity_uniq').on(table.userId, table.action, table.eventDate)]
);

// 21. Robot Trading XAU (VIP Gold+, posisi PAPER/latihan harga asli)
export const robotBots = pgTable(
  'robot_bots',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // breakout_momentum | pullback_tren | reversal_range_sesi | ekspansi_volatilitas | custom_premium
    strategy: text('strategy').notNull(),
    symbol: text('symbol').notNull().default('XAU/USD'),
    timeframe: text('timeframe').notNull().default('M5'), // M5 | M15
    lotSize: numeric('lot_size', { precision: 12, scale: 4 }).notNull().default('0.0100'),
    riskPct: numeric('risk_pct', { precision: 6, scale: 2 }).notNull().default('1.00'),
    tpPips: integer('tp_pips').notNull().default(150),
    slPips: integer('sl_pips').notNull().default(150),
    activeStartWib: text('active_start_wib').notNull().default('14:00'),
    activeEndWib: text('active_end_wib').notNull().default('23:00'),
    isActive: boolean('is_active').notNull().default(true),
    // paper | demo | live — demo/live hanya via akun MT5 Exness terhubung MetaApi
    executionMode: text('execution_mode').notNull().default('paper'),
    mt5AccountId: integer('mt5_account_id'),
    eaAccountId: integer('ea_account_id'),
    maxDailyLossUsd: numeric('max_daily_loss_usd', { precision: 12, scale: 2 }).notNull().default('50.00'),
    // Robot kustom: metadata file upload (.mq5/.mq4), TIDAK pernah dieksekusi otomatis
    customFileName: text('custom_file_name'),
    customFilePath: text('custom_file_path'),
    customFileSize: integer('custom_file_size'),
    customStatus: text('custom_status'), // menunggu_konversi
    lastSignalBarTime: integer('last_signal_bar_time'), // dedup entry per candle pemicu
    lastEvaluatedAt: timestamp('last_evaluated_at', { withTimezone: true }),
    lastReason: text('last_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('robot_bots_user_idx').on(table.userId, table.isActive)]
);

export const robotPositions = pgTable(
  'robot_positions',
  {
    id: serial('id').primaryKey(),
    botId: integer('bot_id').notNull().references(() => robotBots.id, { onDelete: 'cascade' }),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    symbol: text('symbol').notNull().default('XAU/USD'),
    side: text('side').notNull(), // BUY | SELL (paper/latihan, bukan order broker)
    lotSize: numeric('lot_size', { precision: 12, scale: 4 }).notNull().default('0.0100'),
    entryPrice: numeric('entry_price', { precision: 18, scale: 6 }).notNull(),
    stopLossPrice: numeric('stop_loss_price', { precision: 18, scale: 6 }).notNull(),
    takeProfitPrice: numeric('take_profit_price', { precision: 18, scale: 6 }).notNull(),
    exitPrice: numeric('exit_price', { precision: 18, scale: 6 }),
    status: text('status').notNull().default('open'), // open | closed
    closeReason: text('close_reason'), // take_profit | stop_loss | max_hold | broker_closed | emergency_stop
    resultPips: numeric('result_pips', { precision: 14, scale: 2 }),
    executionMode: text('execution_mode').notNull().default('paper'), // paper | demo | live
    mt5AccountId: integer('mt5_account_id'),
    eaAccountId: integer('ea_account_id'),
    brokerSymbol: text('broker_symbol'),
    brokerTicket: text('broker_ticket'), // positionId MetaApi/MT5
    brokerOrderId: text('broker_order_id'),
    profitUsd: numeric('profit_usd', { precision: 14, scale: 2 }),
    maxHoldMinutes: integer('max_hold_minutes').notNull().default(90),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [
    index('robot_positions_bot_idx').on(table.botId, table.status),
    index('robot_positions_user_idx').on(table.userId, table.status),
  ]
);

// 22. Akun MT5 Exness member untuk Robot Trading demo/live via MetaApi.
// Password trading HANYA tersimpan terenkripsi AES-256-GCM, tidak pernah
// masuk response API/log.
export const mt5Accounts = pgTable(
  'mt5_accounts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    mode: text('mode').notNull(), // demo | live
    server: text('server').notNull(),
    login: text('login').notNull(),
    passwordEncrypted: text('password_encrypted').notNull(),
    // menunggu_metaapi | menghubungkan | terhubung | gagal | terputus
    status: text('status').notNull().default('menunggu_metaapi'),
    metaapiAccountId: text('metaapi_account_id'),
    region: text('region'),
    xauSymbol: text('xau_symbol'),
    balance: numeric('balance', { precision: 18, scale: 2 }),
    equity: numeric('equity', { precision: 18, scale: 2 }),
    currency: text('currency'),
    investorMode: boolean('investor_mode'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('mt5_accounts_user_idx').on(table.userId),
    uniqueIndex('mt5_accounts_user_login_server_uniq').on(table.userId, table.login, table.server),
  ]
);

export const mt5AuditLogs = pgTable(
  'mt5_audit_logs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    mt5AccountId: integer('mt5_account_id'),
    action: text('action').notNull(),
    detail: text('detail'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('mt5_audit_user_idx').on(table.userId, table.createdAt)]
);

// 23. Pengajuan Ganti IB / Pindah IB ke Juragan FX (proses mengikuti
// ketentuan Exness, tidak ada janji persetujuan).
export const ibChangeRequests = pgTable(
  'ib_change_requests',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    exnessAccountNumber: text('exness_account_number').notNull(),
    fullName: text('full_name').notNull(),
    email: text('email'),
    note: text('note'),
    status: text('status').notNull().default('menunggu'), // menunggu | diproses | disetujui | ditolak
    autoCheckStatus: text('auto_check_status'), // terverifikasi_api | belum_ditemukan | left | api_error
    autoCheckNote: text('auto_check_note'),
    lastAutoCheckAt: timestamp('last_auto_check_at', { withTimezone: true }),
    autoCheckCount: integer('auto_check_count').notNull().default(0),
    adminNote: text('admin_note'),
    proofFileName: text('proof_file_name'),
    proofFilePath: text('proof_file_path'),
    proofFileSize: integer('proof_file_size'),
    proofMime: text('proof_mime'),
    reviewedBy: integer('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('ib_change_user_idx').on(table.userId, table.createdAt),
    index('ib_change_status_idx').on(table.status, table.createdAt),
  ]
);

// 24. EA Bridge MT5 (tanpa MetaApi): EA JuraganFX_Bridge di MT5 member
// polling perintah. Password MT5 TIDAK pernah diminta/disimpan di jalur ini;
// autentikasi token EA (hash SHA-256 di DB, token asli hanya di EA member).
export const eaPairingCodes = pgTable(
  'ea_pairing_codes',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ea_pairing_user_idx').on(table.userId, table.createdAt)]
);

export const eaBridgeAccounts = pgTable(
  'ea_bridge_accounts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    login: text('login').notNull(),
    server: text('server').notNull(),
    mode: text('mode').notNull().default('demo'), // demo | live (dari heartbeat EA)
    balance: numeric('balance', { precision: 18, scale: 2 }),
    equity: numeric('equity', { precision: 18, scale: 2 }),
    currency: text('currency'),
    xauSymbol: text('xau_symbol'),
    algoTrading: boolean('algo_trading'),
    positionsJson: text('positions_json'),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('ea_bridge_user_idx').on(table.userId),
    uniqueIndex('ea_bridge_user_login_server_uniq').on(table.userId, table.login, table.server),
  ]
);

export const eaCommands = pgTable(
  'ea_commands',
  {
    id: serial('id').primaryKey(),
    eaAccountId: integer('ea_account_id').notNull().references(() => eaBridgeAccounts.id, { onDelete: 'cascade' }),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    botId: integer('bot_id'),
    positionId: integer('position_id'),
    type: text('type').notNull(), // OPEN | CLOSE | STOP
    side: text('side'), // BUY | SELL
    lotSize: numeric('lot_size', { precision: 12, scale: 4 }),
    stopLossPrice: numeric('stop_loss_price', { precision: 18, scale: 6 }),
    takeProfitPrice: numeric('take_profit_price', { precision: 18, scale: 6 }),
    magic: integer('magic').notNull().default(770001),
    comment: text('comment'),
    ticket: text('ticket'),
    idempotencyKey: text('idempotency_key').notNull(),
    status: text('status').notNull().default('pending'), // pending | sent | done | failed | expired
    resultJson: text('result_json'),
    error: text('error'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('ea_commands_account_idx').on(table.eaAccountId, table.status, table.createdAt),
    uniqueIndex('ea_commands_idempotency_uniq').on(table.idempotencyKey),
  ]
);
