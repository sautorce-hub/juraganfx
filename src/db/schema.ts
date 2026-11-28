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

// 1. Users & Sessions & Preferences
export const memberships = pgTable('memberships', {
  id: serial('id').primaryKey(),
  tier: text('tier').notNull().unique(), // bronze, silver, gold, platinum
  name: text('name').notNull(),
  rank: integer('rank').notNull().default(1),
  cashbackBonusPct: numeric('cashback_bonus_pct', { precision: 8, scale: 4 }).notNull().default('0.0000'),
  minVerifiedAccounts: integer('min_verified_accounts').notNull().default(0),
  minVolumeLots: numeric('min_volume_lots', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  minLifetimeCashbackUsd: numeric('min_lifetime_cashback_usd', { precision: 18, scale: 6 }).notNull().default('0.000000'),
  vipSignalsAccess: boolean('vip_signals_access').notNull().default(false),
  withdrawalPriority: text('withdrawal_priority').notNull().default('standard'), // standard | fast | priority | instant_vip
  birthdayBonusPoints: integer('birthday_bonus_points').notNull().default(0),
  monthlyBonusPoints: integer('monthly_bonus_points').notNull().default(0),
  benefitsJson: jsonb('benefits_json').$type<string[]>().notNull().default([]),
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
    vipOverrideManual: boolean('vip_override_manual').notNull().default(false),
    rewardPointsBalance: integer('reward_points_balance').notNull().default(0),
    rewardPointsLifetime: integer('reward_points_lifetime').notNull().default(0),
    kycStatus: text('kyc_status').notNull().default('unverified'), // unverified, pending, verified
    isBanned: boolean('is_banned').notNull().default(false),
    deletionRequestedAt: timestamp('deletion_requested_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('users_referral_code_idx').on(table.referralCode),
    index('users_referred_by_idx').on(table.referredByUserId),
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
    status: text('status').notNull().default('pending'), // pending, verified, rejected, suspended, disconnected
    partnerNetworkVerified: boolean('partner_network_verified').notNull().default(false),
    verifiedByAdminId: integer('verified_by_admin_id'),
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
export const tradingSignals = pgTable('trading_signals', {
  id: serial('id').primaryKey(),
  instrument: text('instrument').notNull(),
  direction: text('direction').notNull(), // BUY | SELL
  entryRange: text('entry_range').notNull(),
  stopLoss: text('stop_loss').notNull(),
  tp1: text('tp1').notNull(),
  tp2: text('tp2'),
  tp3: text('tp3'),
  riskReward: text('risk_reward').notNull().default('1:2'),
  timeframe: text('timeframe').notNull().default('H1'),
  analysis: text('analysis').notNull(),
  chartImageUrl: text('chart_image_url'),
  vipOnly: boolean('vip_only').notNull().default(false),
  status: text('status').notNull().default('active'), // active, pending, tp1_reached, tp2_reached, tp3_reached, sl_reached, cancelled, closed
  createdByAdminId: integer('created_by_admin_id'),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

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
  titleId: text('title_id').notNull(),
  titleEn: text('title_en').notNull(),
  descriptionId: text('description_id').notNull(),
  descriptionEn: text('description_en').notNull(),
  rewardType: text('reward_type').notNull(), // cashback_booster | vip_signal_voucher | wallet_usd
  pointsCost: integer('points_cost').notNull(),
  valueNumeric: numeric('value_numeric', { precision: 18, scale: 6 }).notNull(),
  durationDays: integer('duration_days').notNull().default(0),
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
    status: text('status').notNull().default('active'), // active | applied | expired
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    ledgerEntryId: integer('ledger_entry_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('reward_redemptions_user_idx').on(table.userId)]
);
