import { count, eq } from 'drizzle-orm';
import { db, ensureDatabaseReady, executeRawSql } from './index.ts';
import {
  appSettings,
  articleCategories,
  articles,
  brokerAccountTypes,
  brokerIntegrations,
  brokers,
  cashbackRules,
  ledgerAccounts,
  memberships,
  missions,
  paymentMethods,
  rewardStoreItems,
  roles,
  synchronizationJobs,
  users,
} from './schema.ts';

const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS memberships (
  id SERIAL PRIMARY KEY,
  tier TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  rank INTEGER NOT NULL DEFAULT 1,
  cashback_bonus_pct NUMERIC(8, 4) NOT NULL DEFAULT 0.0000,
  min_verified_accounts INTEGER NOT NULL DEFAULT 0,
  benefits_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  telegram_id TEXT UNIQUE,
  email TEXT UNIQUE,
  phone TEXT,
  password_hash TEXT,
  username TEXT,
  first_name TEXT NOT NULL DEFAULT 'Trader',
  last_name TEXT,
  photo_url TEXT,
  referral_code TEXT NOT NULL UNIQUE,
  referred_by_user_id INTEGER,
  membership_id INTEGER REFERENCES memberships(id),
  kyc_status TEXT NOT NULL DEFAULT 'unverified',
  is_banned BOOLEAN NOT NULL DEFAULT false,
  deletion_requested_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS users_referral_code_idx ON users(referral_code);
CREATE INDEX IF NOT EXISTS users_referred_by_idx ON users(referred_by_user_id);

CREATE TABLE IF NOT EXISTS user_sessions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  auth_source TEXT NOT NULL DEFAULT 'telegram',
  ip_address TEXT,
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS user_sessions_user_id_idx ON user_sessions(user_id);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  language TEXT NOT NULL DEFAULT 'id',
  currency TEXT NOT NULL DEFAULT 'USD',
  hide_balances BOOLEAN NOT NULL DEFAULT false,
  notify_rebate BOOLEAN NOT NULL DEFAULT true,
  notify_withdrawal BOOLEAN NOT NULL DEFAULT true,
  notify_referral BOOLEAN NOT NULL DEFAULT true,
  notify_signals BOOLEAN NOT NULL DEFAULT true,
  notify_announcements BOOLEAN NOT NULL DEFAULT true,
  notify_economic BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS roles (
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS permissions (
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  role_slug TEXT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  mfa_secret TEXT,
  mfa_enabled BOOLEAN NOT NULL DEFAULT false,
  role_slug TEXT NOT NULL DEFAULT 'super_admin',
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS brokers (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description_id TEXT NOT NULL,
  description_en TEXT NOT NULL,
  official_url TEXT NOT NULL,
  ib_link TEXT NOT NULL DEFAULT '',
  licensing_info TEXT NOT NULL DEFAULT '',
  restricted_jurisdictions JSONB NOT NULL DEFAULT '[]'::jsonb,
  registration_steps_id JSONB NOT NULL DEFAULT '[]'::jsonb,
  registration_steps_en JSONB NOT NULL DEFAULT '[]'::jsonb,
  linking_steps_id JSONB NOT NULL DEFAULT '[]'::jsonb,
  linking_steps_en JSONB NOT NULL DEFAULT '[]'::jsonb,
  terms_text TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS broker_account_types (
  id SERIAL PRIMARY KEY,
  broker_id INTEGER NOT NULL REFERENCES brokers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'MT4/MT5',
  min_deposit TEXT NOT NULL DEFAULT '$10',
  spread_info TEXT NOT NULL DEFAULT 'From 0.0 pips',
  commission_info TEXT NOT NULL DEFAULT 'No commission',
  rebate_rate NUMERIC(12, 6) NOT NULL DEFAULT 0.000000,
  rebate_model TEXT NOT NULL DEFAULT 'commission_percentage',
  is_active BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS broker_integrations (
  id SERIAL PRIMARY KEY,
  broker_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'not_configured',
  auth_mode TEXT NOT NULL DEFAULT 'unconfigured',
  api_base_url TEXT NOT NULL DEFAULT '',
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  credential_expires_at TIMESTAMPTZ,
  transfers_enabled BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trading_accounts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  broker_id INTEGER NOT NULL REFERENCES brokers(id),
  account_number TEXT NOT NULL,
  platform TEXT NOT NULL,
  account_type_id INTEGER REFERENCES broker_account_types(id),
  account_type_name TEXT NOT NULL DEFAULT 'Standard',
  account_currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'pending',
  partner_network_verified BOOLEAN NOT NULL DEFAULT false,
  verified_by_admin_id INTEGER,
  verification_note TEXT,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS trading_accounts_broker_account_uniq ON trading_accounts(broker_id, account_number);
CREATE INDEX IF NOT EXISTS trading_accounts_user_idx ON trading_accounts(user_id);

CREATE TABLE IF NOT EXISTS broker_clients (
  id SERIAL PRIMARY KEY,
  broker_id INTEGER NOT NULL REFERENCES brokers(id),
  external_client_id TEXT NOT NULL,
  account_number TEXT NOT NULL,
  country TEXT,
  registration_date TIMESTAMPTZ,
  raw_payload JSONB,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS broker_clients_uniq ON broker_clients(broker_id, external_client_id, account_number);

CREATE TABLE IF NOT EXISTS import_jobs (
  id SERIAL PRIMARY KEY,
  broker_code TEXT NOT NULL,
  file_name TEXT NOT NULL,
  uploaded_by_admin_id INTEGER NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  processed_rows INTEGER NOT NULL DEFAULT 0,
  skipped_rows INTEGER NOT NULL DEFAULT 0,
  failed_rows INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  error_report_json JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS trading_records (
  id SERIAL PRIMARY KEY,
  broker_id INTEGER NOT NULL REFERENCES brokers(id),
  trading_account_id INTEGER REFERENCES trading_accounts(id),
  account_number TEXT NOT NULL,
  external_record_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  volume_lots NUMERIC(18, 6) NOT NULL,
  open_time TIMESTAMPTZ,
  close_time TIMESTAMPTZ,
  commission_usd NUMERIC(18, 6) NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  raw_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS trading_records_broker_ext_uniq ON trading_records(broker_id, external_record_id);

CREATE TABLE IF NOT EXISTS broker_commissions (
  id SERIAL PRIMARY KEY,
  broker_id INTEGER NOT NULL REFERENCES brokers(id),
  trading_account_id INTEGER REFERENCES trading_accounts(id),
  trading_record_id INTEGER REFERENCES trading_records(id),
  account_number TEXT NOT NULL,
  external_tx_id TEXT NOT NULL,
  symbol TEXT NOT NULL DEFAULT 'UNKNOWN',
  volume_lots NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
  commission_usd NUMERIC(18, 6) NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'confirmed',
  period_date TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'api',
  import_job_id INTEGER REFERENCES import_jobs(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS broker_commissions_ext_uniq ON broker_commissions(broker_id, external_tx_id);
CREATE INDEX IF NOT EXISTS broker_commissions_acct_idx ON broker_commissions(trading_account_id);

CREATE TABLE IF NOT EXISTS cashback_rules (
  id SERIAL PRIMARY KEY,
  broker_id INTEGER NOT NULL REFERENCES brokers(id),
  account_type_id INTEGER REFERENCES broker_account_types(id),
  membership_tier TEXT,
  instrument TEXT,
  model TEXT NOT NULL DEFAULT 'commission_percentage',
  rate_value NUMERIC(12, 6) NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cashback_transactions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  trading_account_id INTEGER NOT NULL REFERENCES trading_accounts(id),
  broker_commission_id INTEGER NOT NULL REFERENCES broker_commissions(id),
  cashback_rule_id INTEGER REFERENCES cashback_rules(id),
  rule_version INTEGER NOT NULL DEFAULT 1,
  model_applied TEXT NOT NULL,
  rate_applied NUMERIC(12, 6) NOT NULL,
  volume_lots NUMERIC(18, 6) NOT NULL,
  commission_usd NUMERIC(18, 6) NOT NULL,
  cashback_usd NUMERIC(18, 6) NOT NULL,
  platform_revenue_usd NUMERIC(18, 6) NOT NULL,
  status TEXT NOT NULL DEFAULT 'available',
  idempotency_key TEXT NOT NULL UNIQUE,
  reversed_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS cashback_tx_user_idx ON cashback_transactions(user_id);
CREATE INDEX IF NOT EXISTS cashback_tx_acct_idx ON cashback_transactions(trading_account_id);

CREATE TABLE IF NOT EXISTS wallets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  available_balance NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
  pending_balance NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
  reserved_balance NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
  lifetime_cashback NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
  total_withdrawn NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
  currency TEXT NOT NULL DEFAULT 'USD',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id SERIAL PRIMARY KEY,
  wallet_id INTEGER NOT NULL REFERENCES wallets(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  ledger_account_code TEXT NOT NULL,
  category TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount_usd NUMERIC(18, 6) NOT NULL,
  balance_before NUMERIC(18, 6) NOT NULL,
  balance_after NUMERIC(18, 6) NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  created_by_admin_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ledger_entries_wallet_idx ON ledger_entries(wallet_id);
CREATE INDEX IF NOT EXISTS ledger_entries_user_idx ON ledger_entries(user_id);
CREATE INDEX IF NOT EXISTS ledger_entries_created_idx ON ledger_entries(created_at);

CREATE TABLE IF NOT EXISTS payment_methods (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'IDR',
  min_withdrawal_usd NUMERIC(18, 6) NOT NULL DEFAULT 10.000000,
  max_withdrawal_usd NUMERIC(18, 6) NOT NULL DEFAULT 5000.000000,
  fee_type TEXT NOT NULL DEFAULT 'fixed',
  fee_value NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
  requires_manual_approval BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS user_payment_accounts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payment_method_id INTEGER NOT NULL REFERENCES payment_methods(id),
  account_holder_name TEXT NOT NULL,
  account_number TEXT NOT NULL,
  bank_or_network TEXT NOT NULL,
  is_verified BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS user_payment_accounts_user_idx ON user_payment_accounts(user_id);

CREATE TABLE IF NOT EXISTS withdrawals (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  wallet_id INTEGER NOT NULL REFERENCES wallets(id),
  payment_method_id INTEGER NOT NULL REFERENCES payment_methods(id),
  user_payment_account_id INTEGER REFERENCES user_payment_accounts(id),
  amount_usd NUMERIC(18, 6) NOT NULL,
  fee_usd NUMERIC(18, 6) NOT NULL,
  net_amount_usd NUMERIC(18, 6) NOT NULL,
  target_currency TEXT NOT NULL DEFAULT 'USD',
  exchange_rate NUMERIC(18, 6) NOT NULL DEFAULT 1.000000,
  net_target_amount NUMERIC(18, 2) NOT NULL,
  payout_account_snapshot JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  tx_reference TEXT,
  risk_flag BOOLEAN NOT NULL DEFAULT false,
  idempotency_key TEXT NOT NULL UNIQUE,
  reviewed_by_admin_id INTEGER,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS withdrawals_user_idx ON withdrawals(user_id);
CREATE INDEX IF NOT EXISTS withdrawals_status_idx ON withdrawals(status);

CREATE TABLE IF NOT EXISTS withdrawal_status_history (
  id SERIAL PRIMARY KEY,
  withdrawal_id INTEGER NOT NULL REFERENCES withdrawals(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_by_admin_id INTEGER,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referrals (
  id SERIAL PRIMARY KEY,
  referrer_user_id INTEGER NOT NULL REFERENCES users(id),
  referred_user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
  referral_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'registered',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS referrals_referrer_idx ON referrals(referrer_user_id);

CREATE TABLE IF NOT EXISTS referral_rewards (
  id SERIAL PRIMARY KEY,
  referral_id INTEGER NOT NULL REFERENCES referrals(id),
  referrer_user_id INTEGER NOT NULL REFERENCES users(id),
  referred_user_id INTEGER NOT NULL REFERENCES users(id),
  cashback_transaction_id INTEGER REFERENCES cashback_transactions(id),
  reward_usd NUMERIC(18, 6) NOT NULL,
  status TEXT NOT NULL DEFAULT 'credited',
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS referral_rewards_referrer_idx ON referral_rewards(referrer_user_id);

CREATE TABLE IF NOT EXISTS trading_signals (
  id SERIAL PRIMARY KEY,
  instrument TEXT NOT NULL,
  direction TEXT NOT NULL,
  entry_range TEXT NOT NULL,
  stop_loss TEXT NOT NULL,
  tp1 TEXT NOT NULL,
  tp2 TEXT,
  tp3 TEXT,
  risk_reward TEXT NOT NULL DEFAULT '1:2',
  timeframe TEXT NOT NULL DEFAULT 'H1',
  analysis TEXT NOT NULL,
  chart_image_url TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_by_admin_id INTEGER,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS signal_history (
  id SERIAL PRIMARY KEY,
  signal_id INTEGER NOT NULL REFERENCES trading_signals(id) ON DELETE CASCADE,
  changed_by_admin_id INTEGER,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  change_note TEXT,
  snapshot_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS market_watchlists (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS market_watchlist_user_sym_uniq ON market_watchlists(user_id, symbol);

CREATE TABLE IF NOT EXISTS economic_events (
  id SERIAL PRIMARY KEY,
  external_event_id TEXT UNIQUE,
  title TEXT NOT NULL,
  country TEXT NOT NULL,
  currency TEXT NOT NULL,
  impact TEXT NOT NULL,
  event_time TIMESTAMPTZ NOT NULL,
  previous_value TEXT,
  forecast_value TEXT,
  actual_value TEXT,
  source TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS article_categories (
  id SERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name_id TEXT NOT NULL,
  name_en TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS articles (
  id SERIAL PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES article_categories(id),
  slug TEXT NOT NULL UNIQUE,
  title_id TEXT NOT NULL,
  title_en TEXT NOT NULL,
  summary_id TEXT NOT NULL,
  summary_en TEXT NOT NULL,
  content_id TEXT NOT NULL,
  content_en TEXT NOT NULL,
  cover_image_url TEXT,
  video_url TEXT,
  read_minutes INTEGER NOT NULL DEFAULT 5,
  is_featured BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'published',
  created_by_admin_id INTEGER,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bookmarks (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  progress_pct INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS bookmarks_user_article_uniq ON bookmarks(user_id, article_id);

CREATE TABLE IF NOT EXISTS promotions (
  id SERIAL PRIMARY KEY,
  title_id TEXT NOT NULL,
  title_en TEXT NOT NULL,
  description_id TEXT NOT NULL,
  description_en TEXT NOT NULL,
  eligibility_rules TEXT NOT NULL,
  terms_text TEXT NOT NULL,
  banner_image_url TEXT,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'announcement',
  is_read BOOLEAN NOT NULL DEFAULT false,
  telegram_sent BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id);

CREATE TABLE IF NOT EXISTS support_tickets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT NOT NULL DEFAULT 'normal',
  assigned_admin_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS support_messages (
  id SERIAL PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  sender_type TEXT NOT NULL,
  sender_id INTEGER NOT NULL,
  message TEXT NOT NULL,
  attachment_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS synchronization_jobs (
  id SERIAL PRIMARY KEY,
  job_key TEXT NOT NULL UNIQUE,
  broker_code TEXT,
  interval_seconds INTEGER NOT NULL DEFAULT 300,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  last_run_at TIMESTAMPTZ,
  next_run_at TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  locked_by TEXT,
  last_status TEXT NOT NULL DEFAULT 'idle',
  last_message TEXT
);

CREATE TABLE IF NOT EXISTS synchronization_logs (
  id SERIAL PRIMARY KEY,
  job_key TEXT NOT NULL,
  broker_code TEXT,
  status TEXT NOT NULL,
  records_processed INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  details_json JSONB DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  is_secret BOOLEAN NOT NULL DEFAULT false,
  updated_by_admin_id INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS exchange_rates (
  id SERIAL PRIMARY KEY,
  base_currency TEXT NOT NULL,
  quote_currency TEXT NOT NULL,
  rate NUMERIC(18, 6) NOT NULL,
  source TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE memberships ADD COLUMN IF NOT EXISTS min_volume_lots NUMERIC(18, 6) NOT NULL DEFAULT 0.000000;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS min_lifetime_cashback_usd NUMERIC(18, 6) NOT NULL DEFAULT 0.000000;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS vip_signals_access BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS withdrawal_priority TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS birthday_bonus_points INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS monthly_bonus_points INTEGER NOT NULL DEFAULT 0;

ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS vip_override_manual BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reward_points_balance INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reward_points_lifetime INTEGER NOT NULL DEFAULT 0;

ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS vip_only BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS reward_point_transactions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  points INTEGER NOT NULL,
  balance_before INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  category TEXT NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS reward_point_tx_user_idx ON reward_point_transactions(user_id);

CREATE TABLE IF NOT EXISTS daily_checkins (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checkin_date TEXT NOT NULL,
  streak_day INTEGER NOT NULL,
  points_awarded INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS daily_checkins_user_date_uniq ON daily_checkins(user_id, checkin_date);

CREATE TABLE IF NOT EXISTS missions (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title_id TEXT NOT NULL,
  title_en TEXT NOT NULL,
  description_id TEXT NOT NULL,
  description_en TEXT NOT NULL,
  mission_type TEXT NOT NULL,
  target_value NUMERIC(18, 6) NOT NULL DEFAULT 1.000000,
  reward_points INTEGER NOT NULL,
  period_type TEXT NOT NULL DEFAULT 'once',
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_mission_progress (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mission_id INTEGER NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
  period_key TEXT NOT NULL,
  progress_value NUMERIC(18, 6) NOT NULL DEFAULT 0.000000,
  claimed_at TIMESTAMPTZ,
  points_awarded INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_mission_progress_uniq ON user_mission_progress(user_id, mission_id, period_key);

CREATE TABLE IF NOT EXISTS reward_store_items (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title_id TEXT NOT NULL,
  title_en TEXT NOT NULL,
  description_id TEXT NOT NULL,
  description_en TEXT NOT NULL,
  reward_type TEXT NOT NULL,
  points_cost INTEGER NOT NULL,
  value_numeric NUMERIC(18, 6) NOT NULL,
  duration_days INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reward_redemptions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES reward_store_items(id),
  points_spent INTEGER NOT NULL,
  reward_type TEXT NOT NULL,
  value_numeric NUMERIC(18, 6) NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TIMESTAMPTZ,
  ledger_entry_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS reward_redemptions_user_idx ON reward_redemptions(user_id);
`;

export async function bootstrapDatabase(): Promise<void> {
  await ensureDatabaseReady();
  await executeRawSql(SCHEMA_DDL);

  // Seed system roles
  const roleSeeds = [
    { slug: 'super_admin', name: 'Super Admin', description: 'Full system access across configuration, finance, and security' },
    { slug: 'finance_admin', name: 'Finance Admin', description: 'Approve withdrawals, reconcile commissions, manage ledger adjustments' },
    { slug: 'support_admin', name: 'Support Admin', description: 'Verify trading accounts and resolve support tickets' },
    { slug: 'content_admin', name: 'Content Admin', description: 'Publish trading signals, academy articles, promotions, and announcements' },
    { slug: 'auditor', name: 'Read-only Auditor', description: 'Inspect financial ledger, audit logs, and compliance reports' },
  ];
  for (const r of roleSeeds) {
    await db.insert(roles).values(r).onConflictDoNothing({ target: roles.slug });
  }

  // Seed double-entry ledger chart of accounts
  const ledgerSeeds = [
    { code: 'USER_AVAILABLE', name: 'User Available Cashback Liability', accountType: 'liability', currency: 'USD' },
    { code: 'USER_PENDING', name: 'User Pending Cashback Liability', accountType: 'liability', currency: 'USD' },
    { code: 'USER_RESERVED', name: 'User Reserved Withdrawal Liability', accountType: 'liability', currency: 'USD' },
    { code: 'PLATFORM_REVENUE', name: 'Juragan FX Net IB Revenue', accountType: 'revenue', currency: 'USD' },
    { code: 'PAYOUT_CLEARING', name: 'Completed Payout Clearing Account', accountType: 'asset', currency: 'USD' },
  ];
  for (const l of ledgerSeeds) {
    await db.insert(ledgerAccounts).values(l).onConflictDoNothing({ target: ledgerAccounts.code });
  }

  // Seed 4-tier VIP membership hierarchy: Bronze, Silver, Gold, Platinum
  const tierSeeds = [
    {
      tier: 'bronze',
      name: 'Bronze',
      rank: 1,
      cashbackBonusPct: '0.0000',
      minVerifiedAccounts: 0,
      minVolumeLots: '0.000000',
      minLifetimeCashbackUsd: '0.000000',
      vipSignalsAccess: false,
      withdrawalPriority: 'standard',
      birthdayBonusPoints: 100,
      monthlyBonusPoints: 50,
      benefitsJson: [
        'Jadwal rebate cashback dasar Exness & HFM',
        'Akses kalkulator trading & Akademi Juragan FX',
        'Proses penarikan standar (antrean reguler)',
      ],
      isActive: true,
    },
    {
      tier: 'silver',
      name: 'Silver',
      rank: 2,
      cashbackBonusPct: '2.5000',
      minVerifiedAccounts: 0,
      minVolumeLots: '10.000000',
      minLifetimeCashbackUsd: '50.000000',
      vipSignalsAccess: false,
      withdrawalPriority: 'fast',
      birthdayBonusPoints: 250,
      monthlyBonusPoints: 150,
      benefitsJson: [
        'Ekstra +2.5% persentase cashback/rebate',
        'Prioritas proses penarikan cepat (Fast Queue)',
        'Notifikasi rilis berita ekonomi via Telegram',
      ],
      isActive: true,
    },
    {
      tier: 'gold',
      name: 'Gold',
      rank: 3,
      cashbackBonusPct: '5.0000',
      minVerifiedAccounts: 0,
      minVolumeLots: '50.000000',
      minLifetimeCashbackUsd: '250.000000',
      vipSignalsAccess: true,
      withdrawalPriority: 'priority',
      birthdayBonusPoints: 600,
      monthlyBonusPoints: 350,
      benefitsJson: [
        'Ekstra +5.0% persentase cashback/rebate',
        'Akses eksklusif Sinyal AI VIP & analisis mendalam',
        'Prioritas pencairan dana & dukungan SLA utama',
      ],
      isActive: true,
    },
    {
      tier: 'platinum',
      name: 'Platinum',
      rank: 4,
      cashbackBonusPct: '10.0000',
      minVerifiedAccounts: 0,
      minVolumeLots: '200.000000',
      minLifetimeCashbackUsd: '1000.000000',
      vipSignalsAccess: true,
      withdrawalPriority: 'instant_vip',
      birthdayBonusPoints: 1500,
      monthlyBonusPoints: 1000,
      benefitsJson: [
        'Ekstra +10.0% persentase cashback/rebate maksimal',
        'Akses penuh Sinyal AI VIP & riset institusional',
        'Prioritas pencairan Instant VIP & bonus poin bulanan besar',
      ],
      isActive: true,
    },
  ];
  for (const t of tierSeeds) {
    await db
      .insert(memberships)
      .values(t)
      .onConflictDoUpdate({
        target: memberships.tier,
        set: {
          name: t.name,
          rank: t.rank,
          cashbackBonusPct: t.cashbackBonusPct,
          minVerifiedAccounts: t.minVerifiedAccounts,
          minVolumeLots: t.minVolumeLots,
          minLifetimeCashbackUsd: t.minLifetimeCashbackUsd,
          vipSignalsAccess: t.vipSignalsAccess,
          withdrawalPriority: t.withdrawalPriority,
          birthdayBonusPoints: t.birthdayBonusPoints,
          monthlyBonusPoints: t.monthlyBonusPoints,
          benefitsJson: t.benefitsJson,
          isActive: true,
        },
      });
  }

  // Deactivate legacy 5th 'vip' tier if present and migrate users to Platinum
  const [platinumTier] = await db.select().from(memberships).where(eq(memberships.tier, 'platinum'));
  const [legacyVipTier] = await db.select().from(memberships).where(eq(memberships.tier, 'vip'));
  if (legacyVipTier) {
    if (platinumTier) {
      await db
        .update(users)
        .set({ membershipId: platinumTier.id })
        .where(eq(users.membershipId, legacyVipTier.id));
    }
    await db.update(memberships).set({ isActive: false }).where(eq(memberships.id, legacyVipTier.id));
  }

  // Seed initial brokers (Exness & HFM)
  const defaultExnessIbLink = process.env.EXNESS_IB_LINK?.trim() || 'https://one.toexness.com/a/phupbd8jd8';
  const defaultHfmIbLink = process.env.HFM_IB_LINK?.trim() || 'https://www.hfm.com/sv/id/hfapp?refid=30532365';

  const [{ value: brokerCount }] = await db.select({ value: count() }).from(brokers);
  if (brokerCount === 0) {
    const [exness] = await db
      .insert(brokers)
      .values({
        code: 'exness',
        name: 'Exness',
        descriptionId: 'Broker multi-aset global dengan eksekusi cepat, spread kompetitif, dan dukungan MT4/MT5. Ketersediaan layanan mengikuti yurisdiksi masing-masing trader.',
        descriptionEn: 'Global multi-asset broker with low spreads, fast execution, and MT4/MT5 platforms. Product availability depends on trader jurisdiction.',
        officialUrl: 'https://www.exness.com',
        ibLink: defaultExnessIbLink,
        licensingInfo: 'Verify entity regulation directly on official Exness legal disclosures for your jurisdiction.',
        restrictedJurisdictions: ['US', 'KP', 'IR', 'SY'],
        registrationStepsId: [
          'Buka tautan mitra resmi Juragan FX (kode mitra: phupbd8jd8) pada tombol Buka Akun Baru.',
          'Buat profil Personal Area Exness dan selesaikan verifikasi identitas (KYC) resmi di portal Exness.',
          'Buka akun trading MT4 atau MT5 (Standard, Raw Spread, Zero, atau Pro).',
          'Salin nomor akun trading Anda lalu ajukan klaim tautan di menu Akun Trading Juragan FX.',
        ],
        registrationStepsEn: [
          'Open the Juragan FX partner link (partner code: phupbd8jd8) via the Open Account button.',
          'Register your Exness Personal Area and complete official identity verification on Exness.',
          'Create an MT4 or MT5 trading account (Standard, Raw Spread, Zero, or Pro).',
          'Copy your trading account number and submit verification in Juragan FX.',
        ],
        linkingStepsId: [
          'Masuk ke Personal Area Exness Anda dan hubungi Live Chat Support Exness.',
          'Ajukan permohonan perubahan Introducing Broker (Partner Change) ke kode mitra Juragan FX: phupbd8jd8 (atau tautan https://one.toexness.com/a/phupbd8jd8).',
          'Setelah dikonfirmasi Exness, buka akun trading baru di Personal Area yang sama.',
          'Daftarkan nomor akun baru tersebut di Juragan FX untuk verifikasi jaringan partner.',
        ],
        linkingStepsEn: [
          'Log in to your Exness Personal Area and contact Exness Live Support.',
          'Request a Partner Change to Juragan FX partner code: phupbd8jd8 (link: https://one.toexness.com/a/phupbd8jd8).',
          'Once confirmed by Exness, open a new trading account under the linked Personal Area.',
          'Submit the new trading account number in Juragan FX for verification.',
        ],
        termsText: 'Cashback hanya dihitung dari komisi IB terkonfirmasi pada akun yang terverifikasi berada di bawah jaringan partner Juragan FX.',
        isActive: true,
        sortOrder: 1,
      })
      .returning();

    const [hfm] = await db
      .insert(brokers)
      .values({
        code: 'hfm',
        name: 'HFM (HF Markets)',
        descriptionId: 'Broker internasional dengan pilihan akun Cent, Zero, Premium, dan Pro pada platform MT4/MT5. Ketersediaan layanan bergantung pada yurisdiksi.',
        descriptionEn: 'International Forex & CFD broker offering Cent, Zero, Premium, and Pro accounts on MT4/MT5. Subject to regional eligibility.',
        officialUrl: 'https://www.hfm.com',
        ibLink: defaultHfmIbLink,
        licensingInfo: 'Verify applicable HF Markets entity disclosures on the official HFM website.',
        restrictedJurisdictions: ['US', 'KP', 'IR', 'SY'],
        registrationStepsId: [
          'Klik tombol Buka Akun Baru untuk membuka pendaftaran mitra HFM Juragan FX (Ref ID: 30532365).',
          'Lengkapi pendaftaran myHF dan verifikasi dokumen resmi langsung di HFM.',
          'Buat akun trading MT4 atau MT5 (Premium, Pro, atau Zero).',
          'Ajukan nomor akun trading Anda di menu Akun Trading Juragan FX untuk verifikasi.',
        ],
        registrationStepsEn: [
          'Click Open Account to visit the Juragan FX HFM partner registration portal (Ref ID: 30532365).',
          'Complete myHF registration and official KYC verification directly with HFM.',
          'Open an MT4 or MT5 trading account (Premium, Pro, or Zero).',
          'Submit your trading account number in Juragan FX for partner verification.',
        ],
        linkingStepsId: [
          'Masuk ke portal myHF Anda atau kirim email ke support HFM.',
          'Minta penautan akun/IB ke kode mitra Juragan FX Ref ID: 30532365.',
          'Buat akun trading tambahan jika diminta oleh prosedur migrasi IB HFM.',
          'Kirim nomor akun trading Anda di Juragan FX untuk verifikasi admin.',
        ],
        linkingStepsEn: [
          'Log in to your myHF portal or contact HFM client support.',
          'Request IB linking to Juragan FX partner Ref ID: 30532365.',
          'Open a new trading account if required by HFM IB migration policy.',
          'Submit your account number in Juragan FX for verification.',
        ],
        termsText: 'Rekonsiliasi komisi HFM dilakukan melalui integrasi API terverifikasi atau impor laporan partner CSV/XLSX oleh tim Finance.',
        isActive: true,
        sortOrder: 2,
      })
      .returning();

    // Account types & default rules
    const [exStd] = await db
      .insert(brokerAccountTypes)
      .values([
        {
          brokerId: exness.id,
          name: 'Standard',
          platform: 'MT4/MT5',
          minDeposit: '$10',
          spreadInfo: 'From 0.2 pips',
          commissionInfo: 'No commission',
          rebateRate: '75.000000',
          rebateModel: 'commission_percentage',
        },
        {
          brokerId: exness.id,
          name: 'Raw Spread',
          platform: 'MT4/MT5',
          minDeposit: '$500',
          spreadInfo: 'From 0.0 pips',
          commissionInfo: 'Up to $3.50 / side',
          rebateRate: '70.000000',
          rebateModel: 'commission_percentage',
        },
        {
          brokerId: exness.id,
          name: 'Zero',
          platform: 'MT4/MT5',
          minDeposit: '$500',
          spreadInfo: 'From 0.0 pips',
          commissionInfo: 'From $0.20 / side',
          rebateRate: '70.000000',
          rebateModel: 'commission_percentage',
        },
      ])
      .returning();

    const [hfmPrem] = await db
      .insert(brokerAccountTypes)
      .values([
        {
          brokerId: hfm.id,
          name: 'Premium',
          platform: 'MT4/MT5',
          minDeposit: '$0',
          spreadInfo: 'From 1.2 pips',
          commissionInfo: 'No commission',
          rebateRate: '75.000000',
          rebateModel: 'commission_percentage',
        },
        {
          brokerId: hfm.id,
          name: 'Pro',
          platform: 'MT4/MT5',
          minDeposit: '$100',
          spreadInfo: 'From 0.5 pips',
          commissionInfo: 'No commission',
          rebateRate: '70.000000',
          rebateModel: 'commission_percentage',
        },
        {
          brokerId: hfm.id,
          name: 'Zero',
          platform: 'MT4/MT5',
          minDeposit: '$0',
          spreadInfo: 'From 0.0 pips',
          commissionInfo: '$3 / lot / side',
          rebateRate: '65.000000',
          rebateModel: 'commission_percentage',
        },
      ])
      .returning();

    await db.insert(cashbackRules).values([
      {
        brokerId: exness.id,
        accountTypeId: exStd.id,
        model: 'commission_percentage',
        rateValue: '75.000000',
        version: 1,
        isActive: true,
      },
      {
        brokerId: hfm.id,
        accountTypeId: hfmPrem.id,
        model: 'commission_percentage',
        rateValue: '75.000000',
        version: 1,
        isActive: true,
      },
    ]);
  } else {
    const existingExness = await db.select().from(brokers).where(eq(brokers.code, 'exness'));
    if (existingExness[0] && !existingExness[0].ibLink) {
      await db
        .update(brokers)
        .set({
          ibLink: defaultExnessIbLink,
          registrationStepsId: [
            'Buka tautan mitra resmi Juragan FX (kode mitra: phupbd8jd8) pada tombol Buka Akun Baru.',
            'Buat profil Personal Area Exness dan selesaikan verifikasi identitas (KYC) resmi di portal Exness.',
            'Buka akun trading MT4 atau MT5 (Standard, Raw Spread, Zero, atau Pro).',
            'Salin nomor akun trading Anda lalu ajukan klaim tautan di menu Akun Trading Juragan FX.',
          ],
          linkingStepsId: [
            'Masuk ke Personal Area Exness Anda dan hubungi Live Chat Support Exness.',
            'Ajukan permohonan perubahan Introducing Broker (Partner Change) ke kode mitra Juragan FX: phupbd8jd8 (atau tautan https://one.toexness.com/a/phupbd8jd8).',
            'Setelah dikonfirmasi Exness, buka akun trading baru di Personal Area yang sama.',
            'Daftarkan nomor akun baru tersebut di Juragan FX untuk verifikasi jaringan partner.',
          ],
          updatedAt: new Date(),
        })
        .where(eq(brokers.code, 'exness'));
    }

    const existingHfm = await db.select().from(brokers).where(eq(brokers.code, 'hfm'));
    if (existingHfm[0] && !existingHfm[0].ibLink) {
      await db
        .update(brokers)
        .set({
          ibLink: defaultHfmIbLink,
          registrationStepsId: [
            'Klik tombol Buka Akun Baru untuk membuka pendaftaran mitra HFM Juragan FX (Ref ID: 30532365).',
            'Lengkapi pendaftaran myHF dan verifikasi dokumen resmi langsung di HFM.',
            'Buat akun trading MT4 atau MT5 (Premium, Pro, atau Zero).',
            'Ajukan nomor akun trading Anda di menu Akun Trading Juragan FX untuk verifikasi.',
          ],
          linkingStepsId: [
            'Masuk ke portal myHF Anda atau kirim email ke support HFM.',
            'Minta penautan akun/IB ke kode mitra Juragan FX Ref ID: 30532365.',
            'Buat akun trading tambahan jika diminta oleh prosedur migrasi IB HFM.',
            'Kirim nomor akun trading Anda di Juragan FX untuk verifikasi admin.',
          ],
          updatedAt: new Date(),
        })
        .where(eq(brokers.code, 'hfm'));
    }
  }

  // Broker integration statuses reflecting actual environment configuration
  await db
    .insert(brokerIntegrations)
    .values({
      brokerCode: 'exness',
      status: process.env.EXNESS_API_KEY && process.env.EXNESS_SECRET_KEY ? 'api_unavailable' : 'not_configured',
      authMode: process.env.EXNESS_API_KEY ? 'api_key_signature' : 'unconfigured',
      apiBaseUrl: process.env.EXNESS_API_BASE_URL || '',
      transfersEnabled: process.env.ENABLE_EXNESS_TRANSFERS === 'true',
      lastError: process.env.EXNESS_API_KEY
        ? 'Pending verification run'
        : 'EXNESS_API_KEY, EXNESS_SECRET_KEY, and EXNESS_API_BASE_URL are not configured.',
    })
    .onConflictDoNothing({ target: brokerIntegrations.brokerCode });

  await db
    .insert(brokerIntegrations)
    .values({
      brokerCode: 'hfm',
      status: process.env.HFM_API_KEY && process.env.HFM_API_SECRET ? 'api_unavailable' : 'not_configured',
      authMode: process.env.HFM_API_KEY ? 'partner_api' : 'csv_xlsx_import',
      apiBaseUrl: process.env.HFM_API_BASE_URL || '',
      transfersEnabled: process.env.ENABLE_HFM_TRANSFERS === 'true',
      lastError: process.env.HFM_API_KEY
        ? 'Pending verification run'
        : 'HFM public Partner API credentials not configured; manual CSV/XLSX report reconciliation active.',
    })
    .onConflictDoNothing({ target: brokerIntegrations.brokerCode });

  // Payment methods
  const paymentSeeds = [
    { code: 'bca', name: 'Bank BCA', category: 'bank_id', currency: 'IDR', minWithdrawalUsd: '10.000000', maxWithdrawalUsd: '5000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 1 },
    { code: 'bri', name: 'Bank BRI', category: 'bank_id', currency: 'IDR', minWithdrawalUsd: '10.000000', maxWithdrawalUsd: '5000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 2 },
    { code: 'bni', name: 'Bank BNI', category: 'bank_id', currency: 'IDR', minWithdrawalUsd: '10.000000', maxWithdrawalUsd: '5000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 3 },
    { code: 'mandiri', name: 'Bank Mandiri', category: 'bank_id', currency: 'IDR', minWithdrawalUsd: '10.000000', maxWithdrawalUsd: '5000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 4 },
    { code: 'cimb', name: 'CIMB Niaga', category: 'bank_id', currency: 'IDR', minWithdrawalUsd: '10.000000', maxWithdrawalUsd: '5000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 5 },
    { code: 'bsi', name: 'Bank Syariah Indonesia', category: 'bank_id', currency: 'IDR', minWithdrawalUsd: '10.000000', maxWithdrawalUsd: '5000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 6 },
    { code: 'dana', name: 'DANA', category: 'ewallet_id', currency: 'IDR', minWithdrawalUsd: '5.000000', maxWithdrawalUsd: '1000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 7 },
    { code: 'ovo', name: 'OVO', category: 'ewallet_id', currency: 'IDR', minWithdrawalUsd: '5.000000', maxWithdrawalUsd: '1000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 8 },
    { code: 'gopay', name: 'GoPay', category: 'ewallet_id', currency: 'IDR', minWithdrawalUsd: '5.000000', maxWithdrawalUsd: '1000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 9 },
    { code: 'shopeepay', name: 'ShopeePay', category: 'ewallet_id', currency: 'IDR', minWithdrawalUsd: '5.000000', maxWithdrawalUsd: '1000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 10 },
    { code: 'linkaja', name: 'LinkAja', category: 'ewallet_id', currency: 'IDR', minWithdrawalUsd: '5.000000', maxWithdrawalUsd: '1000.000000', feeType: 'fixed', feeValue: '0.000000', sortOrder: 11 },
    { code: 'paypal', name: 'PayPal', category: 'international', currency: 'USD', minWithdrawalUsd: '25.000000', maxWithdrawalUsd: '3000.000000', feeType: 'percentage', feeValue: '2.500000', sortOrder: 12 },
    { code: 'usdt_trc20', name: 'USDT (TRC20)', category: 'crypto', currency: 'USD', minWithdrawalUsd: '15.000000', maxWithdrawalUsd: '10000.000000', feeType: 'fixed', feeValue: '1.000000', sortOrder: 13 },
    { code: 'usdt_bep20', name: 'USDT (BEP20)', category: 'crypto', currency: 'USD', minWithdrawalUsd: '15.000000', maxWithdrawalUsd: '10000.000000', feeType: 'fixed', feeValue: '0.500000', sortOrder: 14 },
  ];
  for (const pm of paymentSeeds) {
    await db.insert(paymentMethods).values(pm).onConflictDoNothing({ target: paymentMethods.code });
  }

  // Academy categories & starter educational articles
  const catSeeds = [
    { slug: 'forex-basics', nameId: 'Dasar Forex', nameEn: 'Forex Basics', sortOrder: 1 },
    { slug: 'mt4-mt5', nameId: 'Tutorial MT4 & MT5', nameEn: 'MT4 & MT5 Tutorials', sortOrder: 2 },
    { slug: 'technical-analysis', nameId: 'Analisis Teknikal', nameEn: 'Technical Analysis', sortOrder: 3 },
    { slug: 'fundamental-analysis', nameId: 'Analisis Fundamental', nameEn: 'Fundamental Analysis', sortOrder: 4 },
    { slug: 'risk-management', nameId: 'Manajemen Risiko', nameEn: 'Risk Management', sortOrder: 5 },
    { slug: 'psychology', nameId: 'Psikologi Trading', nameEn: 'Trading Psychology', sortOrder: 6 },
    { slug: 'broker-guides', nameId: 'Panduan Broker', nameEn: 'Broker Tutorials', sortOrder: 7 },
    { slug: 'cashback-guides', nameId: 'Panduan Cashback', nameEn: 'Cashback Tutorials', sortOrder: 8 },
    { slug: 'economic-news', nameId: 'Edukasi Berita Ekonomi', nameEn: 'Economic News Education', sortOrder: 9 },
  ];
  for (const c of catSeeds) {
    await db.insert(articleCategories).values(c).onConflictDoNothing({ target: articleCategories.slug });
  }

  const [{ value: articleCount }] = await db.select({ value: count() }).from(articles);
  if (articleCount === 0) {
    const [riskCat] = await db.select().from(articleCategories).where(eq(articleCategories.slug, 'risk-management'));
    const [mtCat] = await db.select().from(articleCategories).where(eq(articleCategories.slug, 'mt4-mt5'));
    const [cbCat] = await db.select().from(articleCategories).where(eq(articleCategories.slug, 'cashback-guides'));

    if (riskCat && mtCat && cbCat) {
      await db.insert(articles).values([
        {
          categoryId: riskCat.id,
          slug: 'position-sizing-dan-manajemen-risiko-forex',
          titleId: 'Position Sizing & Manajemen Risiko untuk Trader Disiplin',
          titleEn: 'Position Sizing & Risk Management for Disciplined Traders',
          summaryId: 'Pelajari cara menghitung ukuran lot yang tepat berdasarkan batas risiko per transaksi dan jarak Stop Loss.',
          summaryEn: 'Learn how to calculate exact lot sizes based on per-trade risk tolerance and Stop Loss distance.',
          contentId: 'Manajemen risiko merupakan fondasi utama keberlanjutan akun trading. Sebelum membuka posisi, tentukan persentase risiko maksimum per posisi (umumnya 0.5% hingga 2% dari ekuitas) dan ukur jarak Stop Loss dalam pips.\n\nDengan rumus Position Size = (Ekuitas × Risiko %) / (Stop Loss Pips × Nilai Pip per Lot), Anda memastikan ukuran posisi selalu proporsional terhadap volatilitas pasar, bukan didorong emosi.\n\nIngat: perdagangan Forex dan CFD memiliki risiko tinggi dan penggunaan leverage dapat memperbesar kerugian maupun keuntungan.',
          contentEn: 'Risk management is the foundation of trading longevity. Before placing any order, define your maximum risk per position (commonly 0.5% to 2% of account equity) and measure your Stop Loss distance in pips.\n\nUsing Position Size = (Equity × Risk %) / (Stop Loss Pips × Pip Value per Lot), your lot size adapts systematically to market volatility rather than impulse.\n\nRisk Disclosure: Forex and CFD trading carries substantial risk of loss due to leverage.',
          coverImageUrl: '/src/assets/images/academy_risk_management_1795888681574.jpg',
          readMinutes: 6,
          isFeatured: true,
          status: 'published',
        },
        {
          categoryId: mtCat.id,
          slug: 'panduan-konfigurasi-mt4-mt5-dan-spesifikasi-kontrak',
          titleId: 'Memahami Spesifikasi Kontrak di MT4 & MT5',
          titleEn: 'Understanding Contract Specifications in MT4 & MT5',
          summaryId: 'Perbedaan contract size XAU/USD, pasangan mata uang mayor, dan perhitungan margin di terminal MT4/MT5.',
          summaryEn: 'Contract size differences across XAU/USD, FX majors, and margin requirements inside MT4/MT5.',
          contentId: 'Setiap instrumen di MetaTrader 4 dan MetaTrader 5 memiliki spesifikasi kontrak berbeda. Pada pasangan FX standar, 1.00 lot setara dengan 100.000 unit mata uang dasar. Namun pada XAU/USD (Emas), 1.00 lot umumnya setara dengan 100 troy ounce, sedangkan XAG/USD setara dengan 5.000 troy ounce.\n\nSelalu periksa tab Specification pada simbol di MT4/MT5 sebelum menghitung margin atau risiko posisi.',
          contentEn: 'Every instrument in MetaTrader 4 and MetaTrader 5 uses distinct contract specifications. On standard FX pairs, 1.00 lot equals 100,000 units of the base currency, whereas XAU/USD is typically 100 troy ounces per 1.00 lot and XAG/USD is 5,000 troy ounces.\n\nAlways inspect the Symbol Specification dialog inside MT4/MT5 before sizing trades.',
          coverImageUrl: '/src/assets/images/academy_mt5_guide_1795888682514.jpg',
          readMinutes: 5,
          isFeatured: false,
          status: 'published',
        },
        {
          categoryId: cbCat.id,
          slug: 'cara-kerja-rebate-cashback-introducing-broker',
          titleId: 'Cara Kerja Rebate Cashback Introducing Broker Secara Transparan',
          titleEn: 'How Transparent IB Rebate Cashback Works',
          summaryId: 'Memahami sumber dana rebate dari komisi mitra broker terkonfirmasi tanpa memengaruhi spread atau kondisi trading Anda.',
          summaryEn: 'Understand how verified IB commission rebates work without altering your broker spreads or trading execution.',
          contentId: 'Juragan FX bertindak sebagai Introducing Broker (IB) yang menghubungkan trader dengan broker mitra seperti Exness dan HFM. Saat akun trading Anda terverifikasi berada di bawah jaringan mitra Juragan FX, broker membagikan sebagian komisi atau spread mitra kepada IB sesuai struktur komisi mereka.\n\nJuragan FX kemudian membagikan persentase yang telah ditentukan ke dalam saldo cashback Anda setelah transaksi terkonfirmasi oleh broker. Tidak ada biaya tambahan pada spread Anda, dan Anda tidak pernah disarankan melakukan over-trading demi mengejar rebate.',
          contentEn: 'Juragan FX operates as an Introducing Broker connecting traders to partner brokers such as Exness and HFM. When your trading account is verified under the Juragan FX partner network, the broker shares a portion of its spread/commission revenue with the IB.\n\nJuragan FX credits your configured cashback share strictly after broker commission confirmation. Never over-trade solely for rebates.',
          coverImageUrl: '/src/assets/images/academy_risk_management_1795888681574.jpg',
          readMinutes: 4,
          isFeatured: false,
          status: 'published',
        },
      ]);
    }
  }

  // Background synchronization jobs
  const jobSeeds = [
    { jobKey: 'exness_sync', brokerCode: 'exness', intervalSeconds: 300, isEnabled: true },
    { jobKey: 'hfm_sync', brokerCode: 'hfm', intervalSeconds: 600, isEnabled: true },
    { jobKey: 'exchange_rate_refresh', brokerCode: null, intervalSeconds: 1800, isEnabled: true },
    { jobKey: 'expired_promo_cleanup', brokerCode: null, intervalSeconds: 3600, isEnabled: true },
  ];
  for (const j of jobSeeds) {
    await db.insert(synchronizationJobs).values(j).onConflictDoNothing({ target: synchronizationJobs.jobKey });
  }

  // Default non-secret app settings
  const defaultSettings = [
    { key: 'referral_reward_pct_of_platform_rev', value: '20', isSecret: false },
    { key: 'telegram_support_handle', value: '@JuraganFXSupport', isSecret: false },
    { key: 'allow_browser_fallback_login', value: 'true', isSecret: false },
    { key: 'high_risk_withdrawal_threshold_usd', value: '1000', isSecret: false },
  ];
  for (const s of defaultSettings) {
    await db.insert(appSettings).values(s).onConflictDoNothing({ target: appSettings.key });
  }

  // Seed interactive Gamification Missions
  const missionSeeds = [
    {
      code: 'link_first_account',
      titleId: 'Tautkan Akun Trading Pertama',
      titleEn: 'Link Your First Trading Account',
      descriptionId: 'Hubungkan akun MT4/MT5 Exness atau HFM Anda di jaringan partner Juragan FX.',
      descriptionEn: 'Link your Exness or HFM MT4/MT5 account under Juragan FX partner network.',
      missionType: 'link_first_account',
      targetValue: '1.000000',
      rewardPoints: 150,
      periodType: 'once',
      isActive: true,
      sortOrder: 1,
    },
    {
      code: 'weekly_volume_5',
      titleId: 'Target Volume Mingguan (5 Lot)',
      titleEn: 'Weekly Trading Volume (5 Lots)',
      descriptionId: 'Capai akumulasi 5.00 lot trading terverifikasi dalam minggu berjalan.',
      descriptionEn: 'Reach 5.00 verified trading lots within the current week.',
      missionType: 'trading_volume',
      targetValue: '5.000000',
      rewardPoints: 250,
      periodType: 'weekly',
      isActive: true,
      sortOrder: 2,
    },
    {
      code: 'monthly_volume_25',
      titleId: 'Target Volume Bulanan (25 Lot)',
      titleEn: 'Monthly Trading Volume (25 Lots)',
      descriptionId: 'Capai akumulasi 25.00 lot trading terverifikasi dalam bulan berjalan.',
      descriptionEn: 'Reach 25.00 verified trading lots within the current month.',
      missionType: 'trading_volume',
      targetValue: '25.000000',
      rewardPoints: 750,
      periodType: 'monthly',
      isActive: true,
      sortOrder: 3,
    },
    {
      code: 'invite_first_referral',
      titleId: 'Ajak Teman Bergabung',
      titleEn: 'Invite a Friend via Referral',
      descriptionId: 'Undang minimal 1 teman trader bergabung menggunakan link referral Telegram Anda.',
      descriptionEn: 'Invite at least 1 fellow trader to join through your Telegram referral link.',
      missionType: 'invite_referral',
      targetValue: '1.000000',
      rewardPoints: 200,
      periodType: 'once',
      isActive: true,
      sortOrder: 4,
    },
    {
      code: 'share_mini_app',
      titleId: 'Bagikan Juragan FX ke Grup / Kontak',
      titleEn: 'Share Juragan FX to Telegram',
      descriptionId: 'Bagikan Mini App atau link referral Anda ke grup atau kontak Telegram setiap minggu.',
      descriptionEn: 'Share the Mini App or your referral link to a Telegram chat or group weekly.',
      missionType: 'share_app',
      targetValue: '1.000000',
      rewardPoints: 75,
      periodType: 'weekly',
      isActive: true,
      sortOrder: 5,
    },
  ];
  for (const m of missionSeeds) {
    await db.insert(missions).values(m).onConflictDoNothing({ target: missions.code });
  }

  // Seed Reward Store Catalog
  const storeSeeds = [
    {
      code: 'booster_3_3d',
      titleId: 'Cashback Booster +3% (3 Hari)',
      titleEn: 'Cashback Booster +3% (3 Days)',
      descriptionId: 'Tambahan +3% rate rebate cashback pada semua lot terverifikasi selama 3 hari.',
      descriptionEn: 'Extra +3% cashback rebate rate on all verified lots for 3 days.',
      rewardType: 'cashback_booster',
      pointsCost: 200,
      valueNumeric: '3.000000',
      durationDays: 3,
      isActive: true,
      sortOrder: 1,
    },
    {
      code: 'booster_5_7d',
      titleId: 'Cashback Booster +5% (7 Hari)',
      titleEn: 'Cashback Booster +5% (7 Days)',
      descriptionId: 'Tambahan +5% rate rebate cashback untuk trader aktif selama 7 hari penuh.',
      descriptionEn: 'Extra +5% cashback rebate rate for active traders for 7 full days.',
      rewardType: 'cashback_booster',
      pointsCost: 450,
      valueNumeric: '5.000000',
      durationDays: 7,
      isActive: true,
      sortOrder: 2,
    },
    {
      code: 'vip_signal_7d',
      titleId: 'Voucher Akses Sinyal AI VIP (7 Hari)',
      titleEn: 'VIP AI Signal Access Pass (7 Days)',
      descriptionId: 'Buka seluruh sinyal VIP eksklusif selama 7 hari tanpa harus menunggu tier Gold.',
      descriptionEn: 'Unlock all exclusive VIP trading signals for 7 days without waiting for Gold tier.',
      rewardType: 'vip_signal_voucher',
      pointsCost: 300,
      valueNumeric: '1.000000',
      durationDays: 7,
      isActive: true,
      sortOrder: 3,
    },
    {
      code: 'wallet_usd_2',
      titleId: 'Konversi Saldo Dompet $2.00 USD',
      titleEn: 'Convert to $2.00 USD Wallet Balance',
      descriptionId: 'Tukar 400 poin reward langsung menjadi saldo $2.00 USD di dompet Anda.',
      descriptionEn: 'Redeem 400 reward points directly into $2.00 USD available wallet balance.',
      rewardType: 'wallet_usd',
      pointsCost: 400,
      valueNumeric: '2.000000',
      durationDays: 0,
      isActive: true,
      sortOrder: 4,
    },
    {
      code: 'wallet_usd_10',
      titleId: 'Konversi Saldo Dompet $10.00 USD',
      titleEn: 'Convert to $10.00 USD Wallet Balance',
      descriptionId: 'Paket hemat! Tukar 1.800 poin reward menjadi saldo $10.00 USD siap tarik.',
      descriptionEn: 'Best value! Redeem 1,800 points for $10.00 USD withdrawable wallet balance.',
      rewardType: 'wallet_usd',
      pointsCost: 1800,
      valueNumeric: '10.000000',
      durationDays: 0,
      isActive: true,
      sortOrder: 5,
    },
  ];
  for (const item of storeSeeds) {
    await db.insert(rewardStoreItems).values(item).onConflictDoNothing({ target: rewardStoreItems.code });
  }
}
