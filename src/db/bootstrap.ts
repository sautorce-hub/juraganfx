import { and, count, eq, isNotNull, sql } from 'drizzle-orm';
import { DEFAULT_FEATURE_GATES_CONFIG, FEATURE_GATES_SETTINGS_KEY } from '../lib/featureGates.ts';
import { calculateSignalPriceMovement, resolveSymbolMarketSpec } from '../lib/signalMetrics.ts';
import {
  LEGACY_V1_QRIS_PRICES_IDR,
  PROPOSED_VIP_TIER_DEFAULTS,
} from '../lib/vipPricing.ts';
import { db, ensureDatabaseReady, executeRawSql } from './index.ts';
import {
  achievements,
  appSettings,
  articleCategories,
  articles,
  auditLogs,
  brokerAccountTypes,
  brokerIntegrations,
  brokers,
  cashbackRules,
  educationalQuizzes,
  ledgerAccounts,
  marketInstruments,
  memberships,
  missions,
  paymentMethods,
  rewardStoreItems,
  roles,
  signalStrategies,
  synchronizationJobs,
  telegramCommunities,
  tradingAccounts,
  tradingSignals,
  users,
  vipChatRooms,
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
  signal_alert_opt_in BOOLEAN NOT NULL DEFAULT false,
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
  tokens_valid_after TIMESTAMPTZ,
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

ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS tokens_valid_after TIMESTAMPTZ;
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
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS signal_alert_opt_in BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS ai_signal_lessons (
  id SERIAL PRIMARY KEY,
  lesson_date TEXT NOT NULL UNIQUE,
  summary TEXT NOT NULL,
  stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

-- Phase 1-5 Upgrade Schema Extensions & New Tables (Idempotent)
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS icon TEXT NOT NULL DEFAULT 'shield';
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS color TEXT NOT NULL DEFAULT '#CD7F32';
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS badge_style TEXT NOT NULL DEFAULT 'bronze';
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS description_id TEXT NOT NULL DEFAULT '';
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS description_en TEXT NOT NULL DEFAULT '';
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS duration_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS is_subscription_required BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS features_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS eligibility_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS ai_daily_quota INTEGER NOT NULL DEFAULT 5;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS qris_price_idr INTEGER;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS monthly_price_idr INTEGER;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS yearly_price_idr INTEGER;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS monthly_duration_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS yearly_duration_days INTEGER NOT NULL DEFAULT 365;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS available_billing_periods_json JSONB NOT NULL DEFAULT '["monthly","yearly"]'::jsonb;
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS qris_enabled BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS vip_upgrade_orders (
  id SERIAL PRIMARY KEY,
  order_code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_membership_id INTEGER NOT NULL REFERENCES memberships(id),
  target_tier TEXT NOT NULL,
  previous_tier TEXT,
  billing_period TEXT NOT NULL DEFAULT 'monthly',
  unit_price_idr INTEGER NOT NULL DEFAULT 0,
  base_price_idr INTEGER NOT NULL DEFAULT 0,
  prorated_credit_idr INTEGER NOT NULL DEFAULT 0,
  final_amount_idr INTEGER NOT NULL DEFAULT 0,
  annual_savings_idr INTEGER NOT NULL DEFAULT 0,
  upgrade_type TEXT NOT NULL DEFAULT 'new_purchase',
  amount_idr INTEGER NOT NULL,
  duration_days INTEGER NOT NULL DEFAULT 30,
  proration_details_json JSONB,
  tier_snapshot_json JSONB,
  qris_payload TEXT NOT NULL,
  qris_image_url TEXT,
  merchant_name TEXT NOT NULL DEFAULT 'Juragan FX',
  status TEXT NOT NULL DEFAULT 'pending_payment',
  payer_name TEXT,
  payment_reference TEXT,
  proof_note TEXT,
  verified_by_admin_id INTEGER,
  verification_note TEXT,
  verified_at TIMESTAMPTZ,
  activated_expires_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS billing_period TEXT NOT NULL DEFAULT 'monthly';
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS unit_price_idr INTEGER NOT NULL DEFAULT 0;
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS base_price_idr INTEGER NOT NULL DEFAULT 0;
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS prorated_credit_idr INTEGER NOT NULL DEFAULT 0;
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS final_amount_idr INTEGER NOT NULL DEFAULT 0;
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS annual_savings_idr INTEGER NOT NULL DEFAULT 0;
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS upgrade_type TEXT NOT NULL DEFAULT 'new_purchase';
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS proration_details_json JSONB;
ALTER TABLE vip_upgrade_orders ADD COLUMN IF NOT EXISTS tier_snapshot_json JSONB;
CREATE INDEX IF NOT EXISTS vip_upgrade_orders_user_idx ON vip_upgrade_orders(user_id);
CREATE INDEX IF NOT EXISTS vip_upgrade_orders_status_idx ON vip_upgrade_orders(status);

ALTER TABLE users ADD COLUMN IF NOT EXISTS membership_activated_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS membership_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS membership_billing_period TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS birth_date TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_risk_check_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ib_status TEXT NOT NULL DEFAULT 'unverified';
ALTER TABLE users ADD COLUMN IF NOT EXISTS ib_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ib_status_reason TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ib_last_checked_at TIMESTAMPTZ;

ALTER TABLE trading_accounts ADD COLUMN IF NOT EXISTS verification_source TEXT NOT NULL DEFAULT 'none';
ALTER TABLE trading_accounts ADD COLUMN IF NOT EXISTS verification_proof TEXT;
ALTER TABLE trading_accounts ADD COLUMN IF NOT EXISTS rejected_reason TEXT;
ALTER TABLE trading_accounts ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
ALTER TABLE trading_accounts ADD COLUMN IF NOT EXISTS revoked_reason TEXT;
ALTER TABLE trading_accounts ADD COLUMN IF NOT EXISTS last_affiliate_check_at TIMESTAMPTZ;
ALTER TABLE trading_accounts ADD COLUMN IF NOT EXISTS broker_check_overridden BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS membership_history (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  previous_membership_id INTEGER REFERENCES memberships(id),
  new_membership_id INTEGER NOT NULL REFERENCES memberships(id),
  previous_tier TEXT,
  new_tier TEXT NOT NULL,
  reason TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'auto_rule',
  changed_by_admin_id INTEGER,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS membership_history_user_idx ON membership_history(user_id);

ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS entry_min NUMERIC(18, 6);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS entry_max NUMERIC(18, 6);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS stop_loss_num NUMERIC(18, 6);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS tp1_num NUMERIC(18, 6);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS tp2_num NUMERIC(18, 6);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS tp3_num NUMERIC(18, 6);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS strategy_code TEXT;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS confluence_score INTEGER NOT NULL DEFAULT 0;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS market_trend TEXT NOT NULL DEFAULT 'neutral';
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS indicators_json JSONB DEFAULT '{}'::jsonb;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS market_structure_json JSONB DEFAULT '{}'::jsonb;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS supporting_levels_json JSONB DEFAULT '{}'::jsonb;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS market_data_at TIMESTAMPTZ;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS invalidation_conditions TEXT;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS min_membership_tier TEXT NOT NULL DEFAULT 'silver';
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS publication_mode TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS approved_by_admin_id INTEGER;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS mfe_r NUMERIC(10, 4);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS mae_r NUMERIC(10, 4);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS realized_r NUMERIC(10, 4);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS realized_pips NUMERIC(14, 2);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS realized_points NUMERIC(14, 2);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS pnl_unit TEXT;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS exit_price NUMERIC(18, 6);
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS duration_minutes INTEGER;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS signal_key TEXT;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS confidence_reasons_json JSONB DEFAULT '[]'::jsonb;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS trend_strength_json JSONB;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS candle_time TIMESTAMPTZ;
ALTER TABLE trading_signals ADD COLUMN IF NOT EXISTS evaluation_notes TEXT;
CREATE INDEX IF NOT EXISTS trading_signals_inst_tf_idx ON trading_signals(instrument, timeframe);
CREATE INDEX IF NOT EXISTS trading_signals_status_idx ON trading_signals(status);
CREATE INDEX IF NOT EXISTS trading_signals_key_idx ON trading_signals(signal_key);
UPDATE trading_signals
SET
  status = 'cancelled',
  closed_at = COALESCE(closed_at, NOW()),
  evaluation_notes = COALESCE(evaluation_notes, 'Auto-closed legacy timeframe above H1 under M5-H1 policy')
WHERE closed_at IS NULL
  AND status IN ('pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached')
  AND UPPER(timeframe) NOT IN ('M5', 'M15', 'M30', 'H1');

UPDATE trading_signals a
SET
  status = 'cancelled',
  closed_at = COALESCE(a.closed_at, NOW()),
  evaluation_notes = COALESCE(a.evaluation_notes, 'Auto-deduplicated duplicate active signal per pair')
FROM trading_signals b
WHERE a.id < b.id
  AND a.instrument = b.instrument
  AND a.closed_at IS NULL
  AND b.closed_at IS NULL
  AND a.status IN ('pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached')
  AND b.status IN ('pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached');

DROP INDEX IF EXISTS trading_signals_active_key_uniq;
DROP INDEX IF EXISTS trading_signals_active_inst_tf_uniq;

CREATE UNIQUE INDEX IF NOT EXISTS trading_signals_active_key_uniq
  ON trading_signals(signal_key)
  WHERE signal_key IS NOT NULL AND closed_at IS NULL AND status IN ('pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached');
CREATE UNIQUE INDEX IF NOT EXISTS trading_signals_active_instrument_uniq
  ON trading_signals(instrument)
  WHERE closed_at IS NULL AND status IN ('pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached');

ALTER TABLE reward_store_items ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'booster';
ALTER TABLE reward_store_items ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE reward_store_items ADD COLUMN IF NOT EXISTS stock_total INTEGER;
ALTER TABLE reward_store_items ADD COLUMN IF NOT EXISTS stock_remaining INTEGER;
ALTER TABLE reward_store_items ADD COLUMN IF NOT EXISTS min_membership_tier TEXT NOT NULL DEFAULT 'bronze';
ALTER TABLE reward_store_items ADD COLUMN IF NOT EXISTS terms_text TEXT NOT NULL DEFAULT '';

ALTER TABLE reward_redemptions ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE reward_redemptions ADD COLUMN IF NOT EXISTS refunded_points INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reward_redemptions ADD COLUMN IF NOT EXISTS notes TEXT;

CREATE TABLE IF NOT EXISTS market_instruments (
  id SERIAL PRIMARY KEY,
  symbol TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  contract_size NUMERIC(18, 4) NOT NULL DEFAULT 100000.0000,
  point_size NUMERIC(12, 6) NOT NULL DEFAULT 0.000010,
  tick_size NUMERIC(12, 6) NOT NULL DEFAULT 0.000010,
  pip_size NUMERIC(12, 6) NOT NULL DEFAULT 0.000100,
  decimals INTEGER NOT NULL DEFAULT 5,
  provider_symbol TEXT,
  provider_supported BOOLEAN NOT NULL DEFAULT false,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  session_rule TEXT NOT NULL DEFAULT '24_5',
  spread_typical_pips NUMERIC(8, 2) NOT NULL DEFAULT 1.50,
  last_price NUMERIC(18, 6),
  last_fetched_at TIMESTAMPTZ,
  source TEXT NOT NULL DEFAULT 'unconfigured'
);
ALTER TABLE market_instruments ADD COLUMN IF NOT EXISTS point_size NUMERIC(12, 6) NOT NULL DEFAULT 0.000010;
ALTER TABLE market_instruments ADD COLUMN IF NOT EXISTS tick_size NUMERIC(12, 6) NOT NULL DEFAULT 0.000010;

CREATE TABLE IF NOT EXISTS market_candles (
  id SERIAL PRIMARY KEY,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  open_time TIMESTAMPTZ NOT NULL,
  open NUMERIC(18, 6) NOT NULL,
  high NUMERIC(18, 6) NOT NULL,
  low NUMERIC(18, 6) NOT NULL,
  close NUMERIC(18, 6) NOT NULL,
  volume NUMERIC(20, 4),
  is_closed BOOLEAN NOT NULL DEFAULT true,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS market_candles_sym_tf_time_uniq ON market_candles(symbol, timeframe, open_time);
CREATE INDEX IF NOT EXISTS market_candles_sym_tf_idx ON market_candles(symbol, timeframe);

CREATE TABLE IF NOT EXISTS signal_strategies (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  min_confluence_score INTEGER NOT NULL DEFAULT 65,
  min_risk_reward NUMERIC(6, 2) NOT NULL DEFAULT 1.50,
  max_volatility_atr_pct NUMERIC(6, 2) NOT NULL DEFAULT 3.50,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  backtest_passed BOOLEAN NOT NULL DEFAULT false,
  forward_test_passed BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS market_scanner_results (
  id SERIAL PRIMARY KEY,
  scanner_key TEXT,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  setup_type TEXT NOT NULL,
  direction TEXT NOT NULL,
  strength_score INTEGER NOT NULL DEFAULT 50,
  price NUMERIC(18, 6),
  summary TEXT NOT NULL,
  indicators_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE market_scanner_results ADD COLUMN IF NOT EXISTS scanner_key TEXT;
DELETE FROM market_scanner_results a
USING market_scanner_results b
WHERE a.id < b.id AND a.symbol = b.symbol AND a.timeframe = b.timeframe;
UPDATE market_scanner_results SET scanner_key = symbol || ':' || timeframe WHERE scanner_key IS NULL;
CREATE INDEX IF NOT EXISTS scanner_results_sym_tf_idx ON market_scanner_results(symbol, timeframe);
CREATE UNIQUE INDEX IF NOT EXISTS scanner_results_key_uniq ON market_scanner_results(scanner_key);

CREATE TABLE IF NOT EXISTS market_alerts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  condition_type TEXT NOT NULL,
  target_value NUMERIC(18, 6),
  is_active BOOLEAN NOT NULL DEFAULT true,
  triggered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS market_alerts_user_idx ON market_alerts(user_id);

CREATE TABLE IF NOT EXISTS backtest_runs (
  id SERIAL PRIMARY KEY,
  strategy_code TEXT NOT NULL,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  initial_capital NUMERIC(18, 2) NOT NULL DEFAULT 10000.00,
  risk_per_trade_pct NUMERIC(6, 2) NOT NULL DEFAULT 1.00,
  spread_pips NUMERIC(8, 2) NOT NULL DEFAULT 1.50,
  commission_per_lot NUMERIC(8, 2) NOT NULL DEFAULT 7.00,
  slippage_pips NUMERIC(8, 2) NOT NULL DEFAULT 0.30,
  in_sample_ratio_pct INTEGER NOT NULL DEFAULT 70,
  params_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  equity_curve_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by_admin_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS backtest_trades (
  id SERIAL PRIMARY KEY,
  backtest_run_id INTEGER NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE,
  trade_index INTEGER NOT NULL,
  direction TEXT NOT NULL,
  entry_time TEXT NOT NULL,
  exit_time TEXT NOT NULL,
  entry_price NUMERIC(18, 6) NOT NULL,
  stop_loss NUMERIC(18, 6) NOT NULL,
  take_profit NUMERIC(18, 6) NOT NULL,
  exit_price NUMERIC(18, 6) NOT NULL,
  outcome TEXT NOT NULL,
  r_multiple NUMERIC(10, 4) NOT NULL,
  pnl_usd NUMERIC(18, 2) NOT NULL,
  balance_after NUMERIC(18, 2) NOT NULL,
  sample_split TEXT NOT NULL DEFAULT 'in_sample'
);
CREATE INDEX IF NOT EXISTS backtest_trades_run_idx ON backtest_trades(backtest_run_id);

CREATE TABLE IF NOT EXISTS ai_analysis_records (
  id SERIAL PRIMARY KEY,
  scope TEXT NOT NULL,
  reference_key TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  language TEXT NOT NULL DEFAULT 'id',
  provider TEXT NOT NULL DEFAULT 'rule_based',
  model TEXT NOT NULL DEFAULT 'deterministic',
  is_ai_generated BOOLEAN NOT NULL DEFAULT false,
  fallback_rule_based BOOLEAN NOT NULL DEFAULT true,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  structured_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  risk_disclosure TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_analysis_scope_ref_idx ON ai_analysis_records(scope, reference_key);

CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  scope TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_usage_logs_created_idx ON ai_usage_logs(created_at);

CREATE TABLE IF NOT EXISTS trading_journal_entries (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trading_account_id INTEGER REFERENCES trading_accounts(id) ON DELETE SET NULL,
  external_ticket TEXT,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  lot_size NUMERIC(12, 4) NOT NULL,
  entry_price NUMERIC(18, 6) NOT NULL,
  exit_price NUMERIC(18, 6),
  stop_loss NUMERIC(18, 6),
  take_profit NUMERIC(18, 6),
  open_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  close_time TIMESTAMPTZ,
  commission_usd NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
  swap_usd NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
  pnl_usd NUMERIC(14, 4) NOT NULL DEFAULT 0.0000,
  r_multiple NUMERIC(10, 4),
  strategy_tag TEXT NOT NULL DEFAULT 'Discretionary',
  session_tag TEXT NOT NULL DEFAULT 'London',
  emotions_tag TEXT NOT NULL DEFAULT 'Calm',
  notes TEXT NOT NULL DEFAULT '',
  lessons_learned TEXT NOT NULL DEFAULT '',
  mistakes_tag TEXT,
  screenshot_base64 TEXT,
  followed_plan BOOLEAN NOT NULL DEFAULT true,
  ai_review_json JSONB,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS journal_user_idx ON trading_journal_entries(user_id);
CREATE INDEX IF NOT EXISTS journal_user_ticket_idx ON trading_journal_entries(user_id, external_ticket);

CREATE TABLE IF NOT EXISTS trading_journal_imports (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  format TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  imported_rows INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS journal_imports_user_idx ON trading_journal_imports(user_id);

CREATE TABLE IF NOT EXISTS user_risk_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  account_equity_usd NUMERIC(18, 2) NOT NULL DEFAULT 1000.00,
  max_risk_per_trade_pct NUMERIC(6, 2) NOT NULL DEFAULT 2.00,
  max_daily_loss_pct NUMERIC(6, 2) NOT NULL DEFAULT 5.00,
  max_weekly_loss_pct NUMERIC(6, 2) NOT NULL DEFAULT 10.00,
  max_daily_trades INTEGER NOT NULL DEFAULT 6,
  pause_on_loss_streak INTEGER NOT NULL DEFAULT 3,
  avoid_high_impact_news BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS risk_alerts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule_code TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_acknowledged BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS risk_alerts_user_idx ON risk_alerts(user_id);

CREATE TABLE IF NOT EXISTS achievements (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title_id TEXT NOT NULL,
  title_en TEXT NOT NULL,
  description_id TEXT NOT NULL,
  description_en TEXT NOT NULL,
  badge_icon TEXT NOT NULL DEFAULT 'award',
  badge_color TEXT NOT NULL DEFAULT '#D4AF37',
  category TEXT NOT NULL DEFAULT 'milestone',
  criteria_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  points_reward INTEGER NOT NULL DEFAULT 50,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS user_achievements (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_id INTEGER NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS user_achievements_uniq ON user_achievements(user_id, achievement_id);

CREATE TABLE IF NOT EXISTS educational_quizzes (
  id SERIAL PRIMARY KEY,
  article_id INTEGER REFERENCES articles(id) ON DELETE SET NULL,
  slug TEXT NOT NULL UNIQUE,
  title_id TEXT NOT NULL,
  title_en TEXT NOT NULL,
  questions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  passing_score_pct INTEGER NOT NULL DEFAULT 70,
  reward_points INTEGER NOT NULL DEFAULT 100,
  min_membership_tier TEXT NOT NULL DEFAULT 'bronze',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_quiz_attempts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quiz_id INTEGER NOT NULL REFERENCES educational_quizzes(id) ON DELETE CASCADE,
  score_pct INTEGER NOT NULL,
  passed BOOLEAN NOT NULL DEFAULT false,
  points_awarded INTEGER NOT NULL DEFAULT 0,
  answers_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS user_quiz_attempts_user_idx ON user_quiz_attempts(user_id, quiz_id);

CREATE TABLE IF NOT EXISTS telegram_communities (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  community_type TEXT NOT NULL,
  chat_id TEXT NOT NULL DEFAULT '',
  min_membership_tier TEXT NOT NULL DEFAULT 'bronze',
  invite_link_cache TEXT,
  description_id TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS community_access_records (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  community_id INTEGER NOT NULL REFERENCES telegram_communities(id) ON DELETE CASCADE,
  invite_link TEXT,
  invite_expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'eligible',
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS community_access_user_comm_uniq ON community_access_records(user_id, community_id);

CREATE TABLE IF NOT EXISTS notification_queue (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  chat_id TEXT,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  payload_json JSONB DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  last_error TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS notification_queue_status_idx ON notification_queue(status);

CREATE TABLE IF NOT EXISTS vip_chat_rooms (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_id TEXT NOT NULL,
  name_en TEXT NOT NULL,
  description_id TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  min_membership_tier TEXT NOT NULL DEFAULT 'silver',
  sort_order INTEGER NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vip_chat_messages (
  id SERIAL PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES vip_chat_rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reply_to_message_id INTEGER,
  instrument_tag TEXT,
  message TEXT NOT NULL,
  client_nonce TEXT,
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  is_deleted BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS vip_chat_messages_room_created_idx ON vip_chat_messages(room_id, created_at);
CREATE INDEX IF NOT EXISTS vip_chat_messages_user_idx ON vip_chat_messages(user_id);

CREATE TABLE IF NOT EXISTS paper_positions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL DEFAULT 'XAU/USD',
  side TEXT NOT NULL,
  lot_size NUMERIC(12,4) NOT NULL DEFAULT 0.0100,
  entry_price NUMERIC(18,6) NOT NULL,
  exit_price NUMERIC(18,6),
  status TEXT NOT NULL DEFAULT 'open',
  result_pips NUMERIC(14,2),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS paper_positions_user_idx ON paper_positions(user_id, status);
CREATE TABLE IF NOT EXISTS member_poll_votes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  poll_date TEXT NOT NULL,
  choice TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, poll_date)
);
CREATE TABLE IF NOT EXISTS member_daily_mission_claims (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mission_code TEXT NOT NULL,
  mission_date TEXT NOT NULL,
  points_awarded INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, mission_code, mission_date)
);
ALTER TABLE market_alerts ADD COLUMN IF NOT EXISTS timeframe TEXT NOT NULL DEFAULT 'M15';
CREATE TABLE IF NOT EXISTS notification_reads (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, notification_id)
);
CREATE TABLE IF NOT EXISTS member_activity_events (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  event_date TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, action, event_date)
);

CREATE TABLE IF NOT EXISTS robot_bots (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  strategy TEXT NOT NULL,
  symbol TEXT NOT NULL DEFAULT 'XAU/USD',
  timeframe TEXT NOT NULL DEFAULT 'M5',
  lot_size NUMERIC(12,4) NOT NULL DEFAULT 0.0100,
  risk_pct NUMERIC(6,2) NOT NULL DEFAULT 1.00,
  tp_pips INTEGER NOT NULL DEFAULT 150,
  sl_pips INTEGER NOT NULL DEFAULT 150,
  active_start_wib TEXT NOT NULL DEFAULT '14:00',
  active_end_wib TEXT NOT NULL DEFAULT '23:00',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  custom_file_name TEXT,
  custom_file_path TEXT,
  custom_file_size INTEGER,
  custom_status TEXT,
  last_signal_bar_time INTEGER,
  last_evaluated_at TIMESTAMPTZ,
  last_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS robot_bots_user_idx ON robot_bots(user_id, is_active);
CREATE TABLE IF NOT EXISTS robot_positions (
  id SERIAL PRIMARY KEY,
  bot_id INTEGER NOT NULL REFERENCES robot_bots(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL DEFAULT 'XAU/USD',
  side TEXT NOT NULL,
  lot_size NUMERIC(12,4) NOT NULL DEFAULT 0.0100,
  entry_price NUMERIC(18,6) NOT NULL,
  stop_loss_price NUMERIC(18,6) NOT NULL,
  take_profit_price NUMERIC(18,6) NOT NULL,
  exit_price NUMERIC(18,6),
  status TEXT NOT NULL DEFAULT 'open',
  close_reason TEXT,
  result_pips NUMERIC(14,2),
  max_hold_minutes INTEGER NOT NULL DEFAULT 90,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS robot_positions_bot_idx ON robot_positions(bot_id, status);
CREATE INDEX IF NOT EXISTS robot_positions_user_idx ON robot_positions(user_id, status);

ALTER TABLE robot_bots ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'paper';
ALTER TABLE robot_bots ADD COLUMN IF NOT EXISTS mt5_account_id INTEGER;
ALTER TABLE robot_bots ADD COLUMN IF NOT EXISTS max_daily_loss_usd NUMERIC(12,2) NOT NULL DEFAULT 50.00;
ALTER TABLE robot_positions ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'paper';
ALTER TABLE robot_positions ADD COLUMN IF NOT EXISTS mt5_account_id INTEGER;
ALTER TABLE robot_positions ADD COLUMN IF NOT EXISTS broker_symbol TEXT;
ALTER TABLE robot_positions ADD COLUMN IF NOT EXISTS broker_ticket TEXT;
ALTER TABLE robot_positions ADD COLUMN IF NOT EXISTS broker_order_id TEXT;
ALTER TABLE robot_positions ADD COLUMN IF NOT EXISTS profit_usd NUMERIC(14,2);

CREATE TABLE IF NOT EXISTS mt5_accounts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  server TEXT NOT NULL,
  login TEXT NOT NULL,
  password_encrypted TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'menunggu_metaapi',
  metaapi_account_id TEXT,
  region TEXT,
  xau_symbol TEXT,
  balance NUMERIC(18,2),
  equity NUMERIC(18,2),
  currency TEXT,
  investor_mode BOOLEAN,
  last_checked_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, login, server)
);
CREATE INDEX IF NOT EXISTS mt5_accounts_user_idx ON mt5_accounts(user_id);
CREATE TABLE IF NOT EXISTS mt5_audit_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mt5_account_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS mt5_audit_user_idx ON mt5_audit_logs(user_id, created_at);
CREATE TABLE IF NOT EXISTS ib_change_requests (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exness_account_number TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'menunggu',
  admin_note TEXT,
  proof_file_name TEXT,
  proof_file_path TEXT,
  proof_file_size INTEGER,
  proof_mime TEXT,
  reviewed_by INTEGER,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ib_change_user_idx ON ib_change_requests(user_id, created_at);
CREATE INDEX IF NOT EXISTS ib_change_status_idx ON ib_change_requests(status, created_at);
ALTER TABLE ib_change_requests ADD COLUMN IF NOT EXISTS auto_check_status TEXT;
ALTER TABLE ib_change_requests ADD COLUMN IF NOT EXISTS auto_check_note TEXT;
ALTER TABLE ib_change_requests ADD COLUMN IF NOT EXISTS last_auto_check_at TIMESTAMPTZ;
ALTER TABLE ib_change_requests ADD COLUMN IF NOT EXISTS auto_check_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE robot_bots ADD COLUMN IF NOT EXISTS ea_account_id INTEGER;
ALTER TABLE robot_positions ADD COLUMN IF NOT EXISTS ea_account_id INTEGER;
CREATE TABLE IF NOT EXISTS ea_pairing_codes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ea_pairing_user_idx ON ea_pairing_codes(user_id, created_at);
CREATE TABLE IF NOT EXISTS ea_bridge_accounts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  login TEXT NOT NULL,
  server TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'demo',
  balance NUMERIC(18,2),
  equity NUMERIC(18,2),
  currency TEXT,
  xau_symbol TEXT,
  algo_trading BOOLEAN,
  positions_json TEXT,
  last_heartbeat_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, login, server)
);
CREATE INDEX IF NOT EXISTS ea_bridge_user_idx ON ea_bridge_accounts(user_id);
CREATE TABLE IF NOT EXISTS ea_commands (
  id SERIAL PRIMARY KEY,
  ea_account_id INTEGER NOT NULL REFERENCES ea_bridge_accounts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bot_id INTEGER,
  position_id INTEGER,
  type TEXT NOT NULL,
  side TEXT,
  lot_size NUMERIC(12,4),
  stop_loss_price NUMERIC(18,6),
  take_profit_price NUMERIC(18,6),
  magic INTEGER NOT NULL DEFAULT 770001,
  comment TEXT,
  ticket TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  result_json TEXT,
  error TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ea_commands_account_idx ON ea_commands(ea_account_id, status, created_at);
`;

export async function bootstrapDatabase(): Promise<void> {
  await ensureDatabaseReady();
  await executeRawSql(SCHEMA_DDL);

  // Istilah tampilan: "Sinyal" -> "Signal" di semua permukaan (user
  // 30 Des 2026). Teks lama di DB diselaraskan; nama command Telegram
  // /sinyal dan /sinyal_alert tidak diubah.
  await executeRawSql(`
    UPDATE memberships SET description_id = replace(replace(replace(replace(replace(replace(replace(replace(description_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE description_id LIKE '%inyal%';
    UPDATE reward_store_items SET title_id = replace(replace(replace(replace(replace(replace(replace(replace(title_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), description_id = replace(replace(replace(replace(replace(replace(replace(replace(description_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), terms_text = replace(replace(replace(replace(replace(replace(replace(replace(terms_text, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE title_id LIKE '%inyal%' OR description_id LIKE '%inyal%' OR terms_text LIKE '%inyal%';
    UPDATE telegram_communities SET name = replace(replace(replace(replace(replace(replace(replace(replace(name, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), description_id = replace(replace(replace(replace(replace(replace(replace(replace(description_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE name LIKE '%inyal%' OR description_id LIKE '%inyal%';
    UPDATE vip_chat_rooms SET name_id = replace(replace(replace(replace(replace(replace(replace(replace(name_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), description_id = replace(replace(replace(replace(replace(replace(replace(replace(description_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE name_id LIKE '%inyal%' OR description_id LIKE '%inyal%';
    UPDATE educational_quizzes SET title_id = replace(replace(replace(replace(replace(replace(replace(replace(title_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), questions_json = (replace(replace(replace(replace(replace(replace(replace(replace(questions_json::text, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)))::jsonb WHERE title_id LIKE '%inyal%' OR questions_json::text LIKE '%inyal%';
    UPDATE signal_strategies SET name = replace(replace(replace(replace(replace(replace(replace(replace(name, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), description = replace(replace(replace(replace(replace(replace(replace(replace(description, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE name LIKE '%inyal%' OR description LIKE '%inyal%';
    UPDATE ai_signal_lessons SET summary = replace(replace(replace(replace(replace(replace(replace(replace(summary, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE summary LIKE '%inyal%';
    UPDATE trading_signals SET analysis = replace(replace(replace(replace(replace(replace(replace(replace(analysis, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), invalidation_conditions = replace(replace(replace(replace(replace(replace(replace(replace(invalidation_conditions, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), evaluation_notes = replace(replace(replace(replace(replace(replace(replace(replace(evaluation_notes, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), confidence_reasons_json = (replace(replace(replace(replace(replace(replace(replace(replace(confidence_reasons_json::text, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)))::jsonb WHERE analysis LIKE '%inyal%' OR invalidation_conditions LIKE '%inyal%' OR evaluation_notes LIKE '%inyal%' OR confidence_reasons_json::text LIKE '%inyal%';
    UPDATE notifications SET title = replace(replace(replace(replace(replace(replace(replace(replace(title, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), body = replace(replace(replace(replace(replace(replace(replace(replace(body, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE title LIKE '%inyal%' OR body LIKE '%inyal%';
    UPDATE articles SET title_id = replace(replace(replace(replace(replace(replace(replace(replace(title_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), summary_id = replace(replace(replace(replace(replace(replace(replace(replace(summary_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), content_id = replace(replace(replace(replace(replace(replace(replace(replace(content_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE title_id LIKE '%inyal%' OR summary_id LIKE '%inyal%' OR content_id LIKE '%inyal%';
    UPDATE promotions SET title_id = replace(replace(replace(replace(replace(replace(replace(replace(title_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), description_id = replace(replace(replace(replace(replace(replace(replace(replace(description_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), eligibility_rules = replace(replace(replace(replace(replace(replace(replace(replace(eligibility_rules, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), terms_text = replace(replace(replace(replace(replace(replace(replace(replace(terms_text, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE title_id LIKE '%inyal%' OR description_id LIKE '%inyal%' OR eligibility_rules LIKE '%inyal%' OR terms_text LIKE '%inyal%';
    UPDATE missions SET title_id = replace(replace(replace(replace(replace(replace(replace(replace(title_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), description_id = replace(replace(replace(replace(replace(replace(replace(replace(description_id, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)) WHERE title_id LIKE '%inyal%' OR description_id LIKE '%inyal%';
    UPDATE notification_queue SET title = replace(replace(replace(replace(replace(replace(replace(replace(title, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), body = replace(replace(replace(replace(replace(replace(replace(replace(body, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)), payload_json = (replace(replace(replace(replace(replace(replace(replace(replace(payload_json::text, 'SINYAL', 'SIGNAL'), 'Sinyal', 'Signal'), ' sinyal ', ' signal '), ' sinyal.', ' signal.'), ' sinyal,', ' signal,'), ' sinyal:', ' signal:'), ' sinyal)', ' signal)'), ' sinyal' || chr(10), ' signal' || chr(10)))::jsonb WHERE status = 'pending' AND (title LIKE '%inyal%' OR body LIKE '%inyal%' OR payload_json::text LIKE '%inyal%');
  `);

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

  // Seed 5-tier VIP membership hierarchy: Bronze -> Silver -> Gold -> Platinum -> Diamond
  const tierSeeds = [
    {
      tier: 'bronze',
      name: 'Bronze',
      rank: 1,
      icon: 'shield',
      color: '#CD7F32',
      badgeStyle: 'bronze',
      descriptionId: 'Keanggotaan awal bagi member Juragan FX setelah minimal 1 akun trading IB terverifikasi (rebate dasar 20%, maks. 25%).',
      descriptionEn: 'Starter tier unlocked once at least 1 IB trading account is verified under Juragan FX (20% base rebate, max 25% w/ booster).',
      cashbackBonusPct: '0.0000',
      minVerifiedAccounts: 1,
      minVolumeLots: '0.000000',
      minLifetimeCashbackUsd: '0.000000',
      vipSignalsAccess: false,
      withdrawalPriority: 'standard',
      birthdayBonusPoints: 100,
      monthlyBonusPoints: 50,
      aiDailyQuota: 5,
      durationDays: 0,
      isSubscriptionRequired: false,
      featuresJson: {
        basicCalculators: true,
        limitedAnalysis: true,
        selectedSignals: false,
        vipCommunity: false,
      },
      eligibilityRulesJson: {
        requireVerifiedAccount: true,
        minVerifiedAccounts: 1,
        minTenureDays: 0,
        minVolumeLots: 0,
        minLifetimeCashbackUsd: 0,
        autoUpgrade: true,
      },
      benefitsJson: [
        'Rebate dasar 20% dari komisi mitra (maks. 25% dengan Cashback Booster)',
        'Akses dompet cashback, penarikan saldo, referral & Reward Store',
        'Terminal paper, kalkulator risiko dasar & edukasi',
      ],
      isActive: true,
    },
    {
      tier: 'silver',
      name: 'Silver',
      rank: 2,
      icon: 'award',
      color: '#CBD5E1',
      badgeStyle: 'silver',
      descriptionId: 'Terbuka mulai 10 lot volume trading terverifikasi di jaringan Juragan FX (rebate dasar 30%, maks. 35%).',
      descriptionEn: 'Unlocked at 10 verified trading lots under Juragan FX partner network (30% base rebate, max 35% w/ booster).',
      cashbackBonusPct: '10.0000',
      minVerifiedAccounts: 1,
      minVolumeLots: '10.000000',
      minLifetimeCashbackUsd: '50.000000',
      vipSignalsAccess: false,
      withdrawalPriority: 'fast',
      birthdayBonusPoints: 250,
      monthlyBonusPoints: 150,
      aiDailyQuota: 15,
      durationDays: 0,
      isSubscriptionRequired: false,
      featuresJson: {
        basicCalculators: true,
        limitedAnalysis: true,
        dailyAnalysis: true,
        selectedSignals: false,
        vipCommunity: true,
      },
      eligibilityRulesJson: {
        requireVerifiedAccount: true,
        minVerifiedAccounts: 1,
        minTenureDays: 0,
        minVolumeLots: 10,
        minLifetimeCashbackUsd: 50,
        autoUpgrade: true,
      },
      benefitsJson: [
        'Rebate dasar 30% dari komisi mitra (maks. 35% dengan Cashback Booster)',
        'AI News Analyzer, Live Chat VIP & komunitas Telegram edukasi',
        'Penarikan jalur Fast Queue & kuota AI 15 analisis/hari',
      ],
      isActive: true,
    },
    {
      tier: 'gold',
      name: 'Gold',
      rank: 3,
      icon: 'crown',
      color: '#D4AF37',
      badgeStyle: 'gold',
      descriptionId: 'Akses Signal AI VIP, Market Scanner, dan komunitas Gold mulai 50 lot terverifikasi (rebate dasar 40%, maks. 45%).',
      descriptionEn: 'Unlocks Premium VIP Signals, Market Scanner, and Gold Telegram community at 50 verified lots (40% base rebate, max 45% w/ booster).',
      cashbackBonusPct: '20.0000',
      minVerifiedAccounts: 1,
      minVolumeLots: '50.000000',
      minLifetimeCashbackUsd: '250.000000',
      vipSignalsAccess: true,
      withdrawalPriority: 'priority',
      birthdayBonusPoints: 600,
      monthlyBonusPoints: 350,
      aiDailyQuota: 30,
      durationDays: 0,
      isSubscriptionRequired: false,
      featuresJson: {
        basicCalculators: true,
        advancedCalculators: true,
        dailyAnalysis: true,
        selectedSignals: true,
        premiumSignals: true,
        marketScanner: true,
        vipCommunity: true,
        priorityWithdrawal: true,
      },
      eligibilityRulesJson: {
        requireVerifiedAccount: true,
        minVerifiedAccounts: 1,
        minTenureDays: 0,
        minVolumeLots: 50,
        minLifetimeCashbackUsd: 250,
        autoUpgrade: true,
      },
      benefitsJson: [
        'Rebate dasar 40% dari komisi mitra (maks. 45% dengan Cashback Booster)',
        'Signal XAU Premium & Market Scanner + Watchlist Alert',
        'Komunitas Telegram Gold, prioritas penarikan & kuota AI 30/hari',
      ],
      isActive: true,
    },
    {
      tier: 'platinum',
      name: 'Platinum',
      rank: 4,
      icon: 'gem',
      color: '#E5B95C',
      badgeStyle: 'platinum',
      descriptionId: 'Membuka AI Daily Market Outlook, Smart Journal, dan Risk Guardian mulai 200 lot terverifikasi (rebate dasar 45%, maks. 48%).',
      descriptionEn: 'Unlocks AI Daily Market Outlook, Smart Journal, and Risk Guardian at 200 verified lots (45% base rebate, max 48% w/ booster).',
      cashbackBonusPct: '25.0000',
      minVerifiedAccounts: 1,
      minVolumeLots: '200.000000',
      minLifetimeCashbackUsd: '1000.000000',
      vipSignalsAccess: true,
      withdrawalPriority: 'instant_vip',
      birthdayBonusPoints: 2500,
      monthlyBonusPoints: 1500,
      aiDailyQuota: 60,
      durationDays: 0,
      isSubscriptionRequired: false,
      featuresJson: {
        basicCalculators: true,
        advancedCalculators: true,
        dailyAnalysis: true,
        selectedSignals: true,
        premiumSignals: true,
        unlimitedSignals: true,
        marketScanner: true,
        aiAnalysis: true,
        smartJournal: true,
        riskMonitor: true,
        priorityWithdrawal: true,
        vipCommunity: true,
        exclusiveCommunity: true,
        premiumEducation: true,
        exclusiveIndicators: false,
        prioritySupport: false,
      },
      eligibilityRulesJson: {
        requireVerifiedAccount: true,
        minVerifiedAccounts: 1,
        minTenureDays: 0,
        minVolumeLots: 200,
        minLifetimeCashbackUsd: 1000,
        autoUpgrade: true,
      },
      benefitsJson: [
        'Rebate dasar 45% dari komisi mitra (maks. 48% dengan Cashback Booster)',
        'AI Daily Market Outlook, Smart Trading Journal & Risk Guardian penuh',
        'Komunitas Platinum Inner Circle & kuota AI 60 analisis/hari',
      ],
      isActive: true,
    },
    {
      tier: 'diamond',
      name: 'Diamond',
      rank: 5,
      icon: 'sparkles',
      color: '#38BDF8',
      badgeStyle: 'diamond',
      descriptionId: 'Tier puncak absolut dengan akses penuh SELURUH fitur premium, Indikator Kuantitatif Eksklusif, Diamond Vault & Priority Concierge (500+ lot).',
      descriptionEn: 'Apex membership unlocking ALL premium features, Exclusive Quant Indicators, Diamond Vault & Priority Concierge (500+ verified lots).',
      cashbackBonusPct: '30.0000',
      minVerifiedAccounts: 1,
      minVolumeLots: '500.000000',
      minLifetimeCashbackUsd: '2500.000000',
      vipSignalsAccess: true,
      withdrawalPriority: 'priority_diamond',
      birthdayBonusPoints: 5000,
      monthlyBonusPoints: 3000,
      aiDailyQuota: 150,
      durationDays: 0,
      isSubscriptionRequired: false,
      featuresJson: {
        basicCalculators: true,
        advancedCalculators: true,
        limitedAnalysis: true,
        dailyAnalysis: true,
        selectedSignals: true,
        premiumSignals: true,
        unlimitedSignals: true,
        marketScanner: true,
        aiAnalysis: true,
        smartJournal: true,
        riskMonitor: true,
        prioritySupport: true,
        priorityWithdrawal: true,
        vipCommunity: true,
        exclusiveCommunity: true,
        premiumEducation: true,
        exclusiveIndicators: true,
      },
      eligibilityRulesJson: {
        requireVerifiedAccount: true,
        minVerifiedAccounts: 1,
        minTenureDays: 0,
        minVolumeLots: 500,
        minLifetimeCashbackUsd: 2500,
        autoUpgrade: true,
      },
      benefitsJson: [
        'Rebate dasar 50% dari komisi mitra (maks. 50% dengan Cashback Booster)',
        'Membuka SELURUH fitur premium tanpa batas termasuk Indikator Quant Eksklusif',
        'Akses Diamond Vault, Priority Concierge & antrean penarikan tercepat Diamond',
        'Kuota analisis AI tertinggi (150/hari) & bonus loyalitas 3.000 poin/bulan',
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
          descriptionId: t.descriptionId,
          descriptionEn: t.descriptionEn,
          benefitsJson: t.benefitsJson,
          cashbackBonusPct: t.cashbackBonusPct,
          featuresJson: t.featuresJson,
          vipSignalsAccess: t.vipSignalsAccess,
        },
      });
  }

  // Safely migrate/seed proposed monthly & yearly VIP pricing without wiping custom admin configurations or historical invoices
  const [pricingV2Flag] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'vip_pricing_defaults_v2'));
  if (!pricingV2Flag) {
    for (const def of Object.values(PROPOSED_VIP_TIER_DEFAULTS)) {
      const [row] = await db.select().from(memberships).where(eq(memberships.tier, def.tier));
      if (!row) continue;

      const legacyV1 = LEGACY_V1_QRIS_PRICES_IDR[def.tier];
      const existingQris = row.qrisPriceIdr !== null && row.qrisPriceIdr !== undefined ? Number(row.qrisPriceIdr) : null;
      const isCustomNonLegacyPrice =
        existingQris !== null && existingQris > 0 && existingQris !== legacyV1;

      const resolvedMonthly =
        row.monthlyPriceIdr !== null && row.monthlyPriceIdr !== undefined && row.monthlyPriceIdr > 0
          ? Number(row.monthlyPriceIdr)
          : isCustomNonLegacyPrice
          ? existingQris!
          : def.monthlyPriceIdr;

      const resolvedYearly =
        row.yearlyPriceIdr !== null && row.yearlyPriceIdr !== undefined && row.yearlyPriceIdr > 0
          ? Number(row.yearlyPriceIdr)
          : isCustomNonLegacyPrice
          ? resolvedMonthly * 10
          : def.yearlyPriceIdr;

      await db
        .update(memberships)
        .set({
          monthlyPriceIdr: resolvedMonthly,
          yearlyPriceIdr: resolvedYearly,
          qrisPriceIdr: resolvedMonthly,
          monthlyDurationDays: row.monthlyDurationDays > 0 ? row.monthlyDurationDays : def.monthlyDurationDays,
          yearlyDurationDays: row.yearlyDurationDays > 0 ? row.yearlyDurationDays : def.yearlyDurationDays,
          availableBillingPeriodsJson:
            Array.isArray(row.availableBillingPeriodsJson) && row.availableBillingPeriodsJson.length > 0
              ? row.availableBillingPeriodsJson
              : ['monthly', 'yearly'],
          qrisEnabled: false,
        })
        .where(eq(memberships.id, row.id));
    }

    // Backfill snapshot columns on any pre-existing invoices so historical invoices stay immutable
    await executeRawSql(`
      UPDATE vip_upgrade_orders
      SET
        unit_price_idr = CASE WHEN unit_price_idr = 0 THEN amount_idr ELSE unit_price_idr END,
        base_price_idr = CASE WHEN base_price_idr = 0 THEN amount_idr ELSE base_price_idr END,
        final_amount_idr = CASE WHEN final_amount_idr = 0 THEN amount_idr ELSE final_amount_idr END
      WHERE unit_price_idr = 0 OR base_price_idr = 0 OR final_amount_idr = 0;
    `);

    await db
      .insert(appSettings)
      .values({ key: 'qris_defaults_seeded_v1', value: 'true', isSecret: false })
      .onConflictDoNothing({ target: appSettings.key });
    await db
      .insert(appSettings)
      .values({ key: 'vip_pricing_defaults_v2', value: 'true', isSecret: false })
      .onConflictDoNothing({ target: appSettings.key });
  }

  // Deactivate only legacy 'vip' tier if present and migrate users cleanly to Platinum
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
  const defaultExnessIbLink = process.env.EXNESS_IB_LINK?.trim() || '';
  const defaultHfmIbLink = process.env.HFM_IB_LINK?.trim() || '';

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
          'Ajukan permohonan perubahan Introducing Broker (Partner Change) ke kode mitra Juragan FX: phupbd8jd8 (atau tautan https://one.exnessonelink.com/a/phupbd8jd8).',
          'Setelah dikonfirmasi Exness, buka akun trading baru di Personal Area yang sama.',
          'Daftarkan nomor akun baru tersebut di Juragan FX untuk verifikasi jaringan partner.',
        ],
        linkingStepsEn: [
          'Log in to your Exness Personal Area and contact Exness Live Support.',
          'Request a Partner Change to Juragan FX partner code: phupbd8jd8 (link: https://one.exnessonelink.com/a/phupbd8jd8).',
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
          rebateRate: '50.000000',
          rebateModel: 'commission_percentage',
        },
        {
          brokerId: exness.id,
          name: 'Raw Spread',
          platform: 'MT4/MT5',
          minDeposit: '$500',
          spreadInfo: 'From 0.0 pips',
          commissionInfo: 'Up to $3.50 / side',
          rebateRate: '50.000000',
          rebateModel: 'commission_percentage',
        },
        {
          brokerId: exness.id,
          name: 'Zero',
          platform: 'MT4/MT5',
          minDeposit: '$500',
          spreadInfo: 'From 0.0 pips',
          commissionInfo: 'From $0.20 / side',
          rebateRate: '50.000000',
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
          rebateRate: '50.000000',
          rebateModel: 'commission_percentage',
        },
        {
          brokerId: hfm.id,
          name: 'Pro',
          platform: 'MT4/MT5',
          minDeposit: '$100',
          spreadInfo: 'From 0.5 pips',
          commissionInfo: 'No commission',
          rebateRate: '50.000000',
          rebateModel: 'commission_percentage',
        },
        {
          brokerId: hfm.id,
          name: 'Zero',
          platform: 'MT4/MT5',
          minDeposit: '$0',
          spreadInfo: 'From 0.0 pips',
          commissionInfo: '$3 / lot / side',
          rebateRate: '50.000000',
          rebateModel: 'commission_percentage',
        },
      ])
      .returning();

    await db.insert(cashbackRules).values([
      {
        brokerId: exness.id,
        accountTypeId: exStd.id,
        model: 'commission_percentage',
        rateValue: '50.000000',
        version: 1,
        isActive: true,
      },
      {
        brokerId: hfm.id,
        accountTypeId: hfmPrem.id,
        model: 'commission_percentage',
        rateValue: '50.000000',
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
            'Ajukan permohonan perubahan Introducing Broker (Partner Change) ke kode mitra Juragan FX: phupbd8jd8 (atau tautan https://one.exnessonelink.com/a/phupbd8jd8).',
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

  // Aturan owner 23 Des 2026: cashback member MAKS 50% untuk perhitungan
  // baru (ledger/riwayat lama tidak diubah retroaktif).
  await executeRawSql(`
    UPDATE broker_account_types
    SET rebate_rate = 50.000000
    WHERE rebate_model = 'commission_percentage' AND rebate_rate > 50;

    UPDATE cashback_rules
    SET rate_value = 50.000000
    WHERE model = 'commission_percentage' AND rate_value > 50;
  `);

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
  // Exness-only: bersihkan teks HFM dari artikel lama di DB.
  await db.update(articles).set({
    contentId: sql`replace(replace(${articles.contentId}, 'seperti Exness dan HFM', 'Exness'), 'Exness/HFM', 'Exness')`,
    contentEn: sql`replace(replace(${articles.contentEn}, 'such as Exness and HFM', 'Exness'), 'Exness/HFM', 'Exness')`,
  });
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
          contentId: 'Juragan FX bertindak sebagai Introducing Broker (IB) yang menghubungkan trader dengan broker mitra Exness. Saat akun trading Anda terverifikasi berada di bawah jaringan mitra Juragan FX, broker membagikan sebagian komisi atau spread mitra kepada IB sesuai struktur komisi mereka.\n\nJuragan FX kemudian membagikan persentase yang telah ditentukan ke dalam saldo cashback Anda setelah transaksi terkonfirmasi oleh broker. Tidak ada biaya tambahan pada spread Anda, dan Anda tidak pernah disarankan melakukan over-trading demi mengejar rebate.',
          contentEn: 'Juragan FX operates as an Introducing Broker connecting traders to partner brokers Exness. When your trading account is verified under the Juragan FX partner network, the broker shares a portion of its spread/commission revenue with the IB.\n\nJuragan FX credits your configured cashback share strictly after broker commission confirmation. Never over-trade solely for rebates.',
          coverImageUrl: '/src/assets/images/academy_risk_management_1795888681574.jpg',
          readMinutes: 4,
          isFeatured: false,
          status: 'published',
        },
      ]);
    }
  }

  // Background synchronization jobs
  const sigScanInterval = Math.max(60, Number(process.env.SIGNAL_SCAN_INTERVAL_SECONDS || 300));
  const sigMonitorInterval = Math.max(15, Number(process.env.SIGNAL_MONITOR_INTERVAL_SECONDS || 30));
  const jobSeeds = [
    { jobKey: 'exness_sync', brokerCode: 'exness', intervalSeconds: 300, isEnabled: true },
    // HFM has no Partner API integration (stub); commissions flow via CSV import, so the job stays disabled.
    { jobKey: 'hfm_sync', brokerCode: 'hfm', intervalSeconds: 600, isEnabled: false },
    { jobKey: 'exchange_rate_refresh', brokerCode: null, intervalSeconds: 1800, isEnabled: true },
    { jobKey: 'expired_promo_cleanup', brokerCode: null, intervalSeconds: 3600, isEnabled: true },
    { jobKey: 'market_data_sync', brokerCode: null, intervalSeconds: 300, isEnabled: true },
    { jobKey: 'signal_engine_scan', brokerCode: null, intervalSeconds: sigScanInterval, isEnabled: true },
    { jobKey: 'signal_monitor', brokerCode: null, intervalSeconds: sigMonitorInterval, isEnabled: true },
    { jobKey: 'market_scanner', brokerCode: null, intervalSeconds: 300, isEnabled: true },
    { jobKey: 'ai_analysis_daily', brokerCode: null, intervalSeconds: 21600, isEnabled: true },
    { jobKey: 'ai_signal_learning_daily', brokerCode: null, intervalSeconds: 86400, isEnabled: true },
    { jobKey: 'economic_news_sync', brokerCode: null, intervalSeconds: 3600, isEnabled: true },
    { jobKey: 'membership_lifecycle', brokerCode: null, intervalSeconds: 3600, isEnabled: true },
    { jobKey: 'community_access_sync', brokerCode: null, intervalSeconds: 1800, isEnabled: true },
    { jobKey: 'ib_affiliation_audit', brokerCode: null, intervalSeconds: 1800, isEnabled: true },
    { jobKey: 'ib_change_auto_recheck', brokerCode: null, intervalSeconds: 3600, isEnabled: true },
    { jobKey: 'reward_expiration', brokerCode: null, intervalSeconds: 3600, isEnabled: true },
    { jobKey: 'notification_dispatcher', brokerCode: null, intervalSeconds: 60, isEnabled: true },
    { jobKey: 'xau_price_alerts', brokerCode: null, intervalSeconds: 60, isEnabled: true },
    { jobKey: 'robot_trading_engine', brokerCode: null, intervalSeconds: 60, isEnabled: true },
  ];
  for (const j of jobSeeds) {
    await db.insert(synchronizationJobs).values(j).onConflictDoNothing({ target: synchronizationJobs.jobKey });
  }
  // Env-configured scan/monitor intervals must update existing job rows.
  await db
    .update(synchronizationJobs)
    .set({ intervalSeconds: sigScanInterval })
    .where(eq(synchronizationJobs.jobKey, 'signal_engine_scan'));
  await db
    .update(synchronizationJobs)
    .set({ intervalSeconds: sigMonitorInterval })
    .where(eq(synchronizationJobs.jobKey, 'signal_monitor'));

  // Default non-secret app settings
  const defaultSettings = [
    { key: 'referral_reward_pct_of_platform_rev', value: '20', isSecret: false },
    { key: 'telegram_support_handle', value: '@JuraganFXSupport', isSecret: false },
    { key: 'high_risk_withdrawal_threshold_usd', value: '1000', isSecret: false },
    { key: 'enable_points_cash_conversion', value: 'false', isSecret: false },
    { key: 'signal_publication_mode', value: process.env.ENABLE_AUTO_SIGNAL_PUBLISH === 'true' ? 'auto_publish' : 'auto_approval', isSecret: false },
    { key: 'ai_provider', value: process.env.AI_PROVIDER || 'gemini', isSecret: false },
    { key: 'ai_model', value: process.env.AI_MODEL || 'gemini-flash-lite-latest', isSecret: false },
    { key: 'ai_daily_limit_per_user', value: '10', isSecret: false },
    { key: 'checkin_reset_timezone', value: 'Asia/Jakarta', isSecret: false },
    { key: FEATURE_GATES_SETTINGS_KEY, value: JSON.stringify(DEFAULT_FEATURE_GATES_CONFIG), isSecret: false },
    {
      key: 'vip_qris_config',
      value: JSON.stringify({
        merchantName: 'Juragan FX',
        qrisStaticString: process.env.VIP_QRIS_STATIC_PAYLOAD?.trim() || '',
        qrisImageUrl: '',
        durationDays: 30,
        instructionsId:
          'Scan QRIS di atas menggunakan e-wallet atau mobile banking sesuai nominal IDR yang tertera, lalu kirim nama pengirim & nomor referensi transaksi QRIS.',
        instructionsEn:
          'Scan the QRIS code using your e-wallet or mobile banking app for the exact IDR total shown, then submit your sender name & transaction reference.',
      }),
      isSecret: false,
    },
  ];
  for (const s of defaultSettings) {
    await db.insert(appSettings).values(s).onConflictDoNothing({ target: appSettings.key });
  }
  // Config precedence: an explicitly set env var wins over a seeded DB
  // row. Without this, changing AI_MODEL/AI_PROVIDER in .env never took
  // effect on an existing database (onConflictDoNothing seeds).
  const envAiModel = (process.env.AI_MODEL || process.env.AI_DEFAULT_MODEL || '').trim();
  if (envAiModel) {
    await db.update(appSettings).set({ value: envAiModel }).where(eq(appSettings.key, 'ai_model'));
  }
  const envAiProvider = (process.env.AI_PROVIDER || process.env.AI_DEFAULT_PROVIDER || '').trim();
  if (envAiProvider) {
    await db.update(appSettings).set({ value: envAiProvider }).where(eq(appSettings.key, 'ai_provider'));
  }

  // Seed interactive Gamification Missions
  const missionSeeds = [
    {
      code: 'link_first_account',
      titleId: 'Tautkan Akun Trading Pertama',
      titleEn: 'Link Your First Trading Account',
      descriptionId: 'Hubungkan akun MT4/MT5 Exness Anda di jaringan partner Juragan FX.',
      descriptionEn: 'Link your Exness MT4/MT5 account under Juragan FX partner network.',
      missionType: 'link_first_account',
      targetValue: '1.000000',
      rewardPoints: 150,
      periodType: 'once',
      isActive: true,
      sortOrder: 1,
    },
    {
      code: 'complete_profile',
      titleId: 'Lengkapi Profil & Kontak',
      titleEn: 'Complete Your Profile & Contact',
      descriptionId: 'Tambahkan email atau nomor WhatsApp untuk keamanan dan komunikasi akun.',
      descriptionEn: 'Add your email or phone number for account verification and notifications.',
      missionType: 'complete_profile',
      targetValue: '1.000000',
      rewardPoints: 100,
      periodType: 'once',
      isActive: true,
      sortOrder: 2,
    },
    {
      code: 'complete_quiz',
      titleId: 'Lulus Kuis Akademi Manajemen Risiko',
      titleEn: 'Pass Risk Management Academy Quiz',
      descriptionId: 'Selesaikan minimal 1 kuis edukasi Forex dengan nilai lulus.',
      descriptionEn: 'Complete and pass at least 1 Forex Risk Management Academy quiz.',
      missionType: 'complete_quiz',
      targetValue: '1.000000',
      rewardPoints: 120,
      periodType: 'once',
      isActive: true,
      sortOrder: 3,
    },
    {
      code: 'journal_streak_5',
      titleId: 'Catat 5 Transaksi di Smart Journal',
      titleEn: 'Log 5 Trades in Smart Journal',
      descriptionId: 'Dokumentasikan rencana entry, stop loss, dan evaluasi trading secara disiplin.',
      descriptionEn: 'Log 5 trades with Stop Loss and reflections in your Smart Trading Journal.',
      missionType: 'journal_entries',
      targetValue: '5.000000',
      rewardPoints: 150,
      periodType: 'monthly',
      isActive: true,
      sortOrder: 4,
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
      sortOrder: 5,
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
      sortOrder: 6,
    },
  ];
  for (const m of missionSeeds) {
    await db.insert(missions).values(m).onConflictDoNothing({ target: missions.code });
    // Teks misi diperbarui ke Exness-only juga untuk DB lama.
    await db.update(missions).set({ descriptionId: m.descriptionId, descriptionEn: m.descriptionEn }).where(eq(missions.code, m.code));
  }

  // Seed Reward Store Catalog (non-cash rewards active by default; wallet_usd disabled by default)
  const storeSeeds = [
    {
      code: 'booster_3_3d',
      category: 'booster',
      titleId: 'Cashback Booster +3% (3 Hari)',
      titleEn: 'Cashback Booster +3% (3 Days)',
      descriptionId: 'Tambahan +3% rate rebate cashback pada semua lot terverifikasi selama 3 hari.',
      descriptionEn: 'Extra +3% cashback rebate rate on all verified lots for 3 days.',
      rewardType: 'cashback_booster',
      pointsCost: 200,
      valueNumeric: '3.000000',
      durationDays: 3,
      minMembershipTier: 'bronze',
      termsText: 'Berlaku selama 3 hari kalender setelah aktivasi pada akun terverifikasi.',
      isActive: true,
      sortOrder: 1,
    },
    {
      code: 'booster_5_7d',
      category: 'booster',
      titleId: 'Cashback Booster +5% (7 Hari)',
      titleEn: 'Cashback Booster +5% (7 Days)',
      descriptionId: 'Tambahan +5% rate rebate cashback untuk member Silver+ selama 7 hari penuh.',
      descriptionEn: 'Extra +5% cashback rebate rate for Silver+ members for 7 full days.',
      rewardType: 'cashback_booster',
      pointsCost: 450,
      valueNumeric: '5.000000',
      durationDays: 7,
      minMembershipTier: 'silver',
      termsText: 'Maksimal total efektif rebate tunduk pada batas plafon mitra yang berlaku.',
      isActive: true,
      sortOrder: 2,
    },
    {
      code: 'vip_signal_7d',
      category: 'vip_access',
      titleId: 'Voucher Akses Signal AI VIP (7 Hari)',
      titleEn: 'VIP AI Signal Access Pass (7 Days)',
      descriptionId: 'Buka seluruh signal VIP eksklusif selama 7 hari tanpa harus menunggu tier Gold.',
      descriptionEn: 'Unlock all exclusive VIP trading signals for 7 days without waiting for Gold tier.',
      rewardType: 'vip_signal_voucher',
      pointsCost: 300,
      valueNumeric: '1.000000',
      durationDays: 7,
      minMembershipTier: 'bronze',
      termsText: 'Dinonaktifkan: Signal XAU khusus VIP Gold ke atas.',
      isActive: false,
      sortOrder: 3,
    },
    {
      code: 'temp_gold_vip_14d',
      category: 'vip_access',
      titleId: 'Akses Gold VIP Sementara (14 Hari)',
      titleEn: 'Temporary Gold VIP Access (14 Days)',
      descriptionId: 'Nikmati seluruh fitur Gold VIP termasuk Market Scanner & komunitas Gold selama 14 hari.',
      descriptionEn: 'Enjoy full Gold VIP tools including Market Scanner & Gold community for 14 days.',
      rewardType: 'temporary_vip',
      pointsCost: 650,
      valueNumeric: '3.000000',
      durationDays: 14,
      stockTotal: 100,
      stockRemaining: 100,
      minMembershipTier: 'silver',
      termsText: 'Keanggotaan otomatis kembali sesuai aturan kelayakan setelah masa aktif berakhir.',
      isActive: true,
      sortOrder: 4,
    },
    {
      code: 'edu_institutional_course',
      category: 'education',
      titleId: 'Modul Riset Price Action & Likuiditas',
      titleEn: 'Price Action & Liquidity Playbook',
      descriptionId: 'Akses materi edukasi lanjutan struktur pasar, order flow konseptual, dan kontrol risiko.',
      descriptionEn: 'Unlock advanced educational playbook covering market structure and risk sizing.',
      rewardType: 'educational_resource',
      pointsCost: 250,
      valueNumeric: '1.000000',
      durationDays: 365,
      minMembershipTier: 'bronze',
      termsText: 'Materi edukasi digital tersedia langsung di tab Akademi setelah penukaran.',
      isActive: true,
      sortOrder: 5,
    },
    {
      code: 'journal_pro_pack',
      category: 'journal_upgrade',
      titleId: 'Paket Ekspor & Review AI Trading Journal (30 Hari)',
      titleEn: 'Smart Journal AI Review Pack (30 Days)',
      descriptionId: 'Buka fitur review psikologi dan pola kesalahan Smart Trading Journal selama 30 hari.',
      descriptionEn: 'Unlock Smart Trading Journal AI behavioral diagnostics for 30 days.',
      rewardType: 'journal_upgrade',
      pointsCost: 350,
      valueNumeric: '1.000000',
      durationDays: 30,
      minMembershipTier: 'bronze',
      termsText: 'Membutuhkan minimal 1 catatan di Smart Trading Journal.',
      isActive: true,
      sortOrder: 6,
    },
    {
      code: 'template_risk_sheet',
      category: 'template',
      titleId: 'Template Kalkulator & Rencana Trading Multi-Sesi',
      titleEn: 'Multi-Session Trading Plan & Risk Template',
      descriptionId: 'Kumpulan checklist pre-trade, evaluasi mingguan, dan aturan manajemen drawdown.',
      descriptionEn: 'Structured pre-trade checklist, weekly review sheet, and drawdown protocol.',
      rewardType: 'template_pack',
      pointsCost: 150,
      valueNumeric: '1.000000',
      durationDays: 365,
      minMembershipTier: 'bronze',
      termsText: 'Dapat diakses langsung setelah penukaran.',
      isActive: true,
      sortOrder: 7,
    },
    {
      code: 'wallet_usd_2',
      category: 'wallet_usd',
      titleId: 'Konversi Saldo Dompet $2.00 USD',
      titleEn: 'Convert to $2.00 USD Wallet Balance',
      descriptionId: 'Khusus jika diaktifkan admin: tukar 400 poin reward menjadi saldo $2.00 USD.',
      descriptionEn: 'Admin-enabled only: convert 400 reward points into $2.00 USD wallet balance.',
      rewardType: 'wallet_usd',
      pointsCost: 400,
      valueNumeric: '2.000000',
      durationDays: 0,
      minMembershipTier: 'gold',
      termsText: 'Non-cash default: hanya aktif jika administrator menyalakan konversi tunai.',
      isActive: false,
      sortOrder: 98,
    },
    {
      code: 'wallet_usd_10',
      category: 'wallet_usd',
      titleId: 'Konversi Saldo Dompet $10.00 USD',
      titleEn: 'Convert to $10.00 USD Wallet Balance',
      descriptionId: 'Khusus jika diaktifkan admin: tukar 1.800 poin menjadi saldo $10.00 USD.',
      descriptionEn: 'Admin-enabled only: convert 1,800 points into $10.00 USD wallet balance.',
      rewardType: 'wallet_usd',
      pointsCost: 1800,
      valueNumeric: '10.000000',
      durationDays: 0,
      minMembershipTier: 'platinum',
      termsText: 'Non-cash default: hanya aktif jika administrator menyalakan konversi tunai.',
      isActive: false,
      sortOrder: 99,
    },
  ];
  for (const item of storeSeeds) {
    await db.insert(rewardStoreItems).values(item).onConflictDoNothing({ target: rewardStoreItems.code });
  }
  // Signal XAU khusus Gold ke atas: voucher signal lama dinonaktifkan di DB live.
  await db
    .update(rewardStoreItems)
    .set({ isActive: false })
    .where(eq(rewardStoreItems.code, 'vip_signal_7d'));

  // Seed 14 Configurable Market Instruments (explicit point_size, tick_size, pip_size, contract_size)
  const hasMarketApiKey = Boolean(process.env.MARKET_DATA_API_KEY?.trim());
  const instrumentSeeds = [
    { symbol: 'XAU/USD', name: 'Gold Spot / USD', category: 'metals', contractSize: '100.0000', pointSize: '0.010000', tickSize: '0.010000', pipSize: '0.100000', decimals: 3, providerSymbol: 'XAU/USD', providerSupported: true, isEnabled: true, sessionRule: '24_5', spreadTypicalPips: '2.50', source: hasMarketApiKey ? 'configured_provider' : 'biquote_xauusd_spot' },
    { symbol: 'XAG/USD', name: 'Silver Spot / USD', category: 'metals', contractSize: '5000.0000', pointSize: '0.001000', tickSize: '0.001000', pipSize: '0.010000', decimals: 3, providerSymbol: 'XAG/USD', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: '24_5', spreadTypicalPips: '2.00', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'EUR/USD', name: 'Euro / US Dollar', category: 'forex', contractSize: '100000.0000', pointSize: '0.000010', tickSize: '0.000010', pipSize: '0.000100', decimals: 5, providerSymbol: 'EUR/USD', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: '24_5', spreadTypicalPips: '1.00', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'GBP/USD', name: 'British Pound / USD', category: 'forex', contractSize: '100000.0000', pointSize: '0.000010', tickSize: '0.000010', pipSize: '0.000100', decimals: 5, providerSymbol: 'GBP/USD', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: '24_5', spreadTypicalPips: '1.20', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'USD/JPY', name: 'US Dollar / Japanese Yen', category: 'forex', contractSize: '100000.0000', pointSize: '0.001000', tickSize: '0.001000', pipSize: '0.010000', decimals: 3, providerSymbol: 'USD/JPY', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: '24_5', spreadTypicalPips: '1.20', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'AUD/USD', name: 'Australian Dollar / USD', category: 'forex', contractSize: '100000.0000', pointSize: '0.000010', tickSize: '0.000010', pipSize: '0.000100', decimals: 5, providerSymbol: 'AUD/USD', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: '24_5', spreadTypicalPips: '1.30', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'NZD/USD', name: 'New Zealand Dollar / USD', category: 'forex', contractSize: '100000.0000', pointSize: '0.000010', tickSize: '0.000010', pipSize: '0.000100', decimals: 5, providerSymbol: 'NZD/USD', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: '24_5', spreadTypicalPips: '1.60', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'USD/CAD', name: 'US Dollar / Canadian Dollar', category: 'forex', contractSize: '100000.0000', pointSize: '0.000010', tickSize: '0.000010', pipSize: '0.000100', decimals: 5, providerSymbol: 'USD/CAD', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: '24_5', spreadTypicalPips: '1.50', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'USD/CHF', name: 'US Dollar / Swiss Franc', category: 'forex', contractSize: '100000.0000', pointSize: '0.000010', tickSize: '0.000010', pipSize: '0.000100', decimals: 5, providerSymbol: 'USD/CHF', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: '24_5', spreadTypicalPips: '1.40', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'BTC/USD', name: 'Bitcoin / US Dollar', category: 'crypto', contractSize: '1.0000', pointSize: '1.000000', tickSize: '0.010000', pipSize: '1.000000', decimals: 2, providerSymbol: 'bitcoin', providerSupported: true, isEnabled: true, sessionRule: '24_7', spreadTypicalPips: '15.00', source: hasMarketApiKey ? 'configured_provider' : 'binance_spot' },
    { symbol: 'ETH/USD', name: 'Ethereum / US Dollar', category: 'crypto', contractSize: '10.0000', pointSize: '0.100000', tickSize: '0.010000', pipSize: '0.100000', decimals: 2, providerSymbol: 'ethereum', providerSupported: true, isEnabled: true, sessionRule: '24_7', spreadTypicalPips: '2.00', source: hasMarketApiKey ? 'configured_provider' : 'binance_spot' },
    { symbol: 'NAS100', name: 'US Tech 100 Index', category: 'indices', contractSize: '1.0000', pointSize: '1.000000', tickSize: '0.010000', pipSize: '1.000000', decimals: 2, providerSymbol: 'NDX', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: 'us_indices', spreadTypicalPips: '2.00', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'US30', name: 'Wall Street 30 Index', category: 'indices', contractSize: '1.0000', pointSize: '1.000000', tickSize: '0.010000', pipSize: '1.000000', decimals: 2, providerSymbol: 'DJI', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: 'us_indices', spreadTypicalPips: '3.00', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
    { symbol: 'SPX500', name: 'S&P 500 Index', category: 'indices', contractSize: '1.0000', pointSize: '0.100000', tickSize: '0.010000', pipSize: '0.100000', decimals: 2, providerSymbol: 'SPX', providerSupported: hasMarketApiKey, isEnabled: hasMarketApiKey, sessionRule: 'us_indices', spreadTypicalPips: '0.80', source: hasMarketApiKey ? 'configured_provider' : 'requires_market_api_key' },
  ];
  for (const inst of instrumentSeeds) {
    await db.insert(marketInstruments).values(inst).onConflictDoNothing({ target: marketInstruments.symbol });
    await db
      .update(marketInstruments)
      .set({
        pointSize: inst.pointSize,
        tickSize: inst.tickSize,
        pipSize: inst.pipSize,
        decimals: inst.decimals,
        contractSize: inst.contractSize,
      })
      .where(eq(marketInstruments.symbol, inst.symbol));
  }
  await db
    .update(marketInstruments)
    .set({ spreadTypicalPips: '2.50' })
    .where(and(eq(marketInstruments.symbol, 'XAU/USD'), eq(marketInstruments.spreadTypicalPips, '25.00')));
  await db
    .update(marketInstruments)
    .set({ spreadTypicalPips: '2.00' })
    .where(and(eq(marketInstruments.symbol, 'XAG/USD'), eq(marketInstruments.spreadTypicalPips, '20.00')));
  await db
    .update(marketInstruments)
    .set({
      providerSupported: true,
      isEnabled: true,
      sessionRule: '24_7',
      source: hasMarketApiKey ? 'configured_provider' : 'biquote_xauusd_spot',
    })
    .where(eq(marketInstruments.symbol, 'XAU/USD'));
  for (const cryptoSym of ['BTC/USD', 'ETH/USD']) {
    await db
      .update(marketInstruments)
      .set({
        providerSupported: true,
        isEnabled: true,
        sessionRule: '24_7',
        source: hasMarketApiKey ? 'configured_provider' : 'binance_spot',
      })
      .where(eq(marketInstruments.symbol, cryptoSym));
  }

  // Seed 8 Quantitative Signal Strategy Modules
  const strategySeeds = [
    {
      code: 'trend_following',
      name: 'Trend Following (EMA Alignment + ADX)',
      description: 'Identifies directional trends using EMA 20/50/200 alignment confirmed by ADX >= 20 and positive/negative DI structure.',
      category: 'trend',
      isEnabled: true,
      minConfluenceScore: 65,
      minRiskReward: '1.60',
      maxVolatilityAtrPct: '3.50',
      configJson: { adxThreshold: 20, emaFast: 20, emaSlow: 50, atrSlMult: 1.5, atrTp1Mult: 2.4 },
    },
    {
      code: 'breakout',
      name: 'Structure & S/R Breakout',
      description: 'Detects closed-candle breakouts beyond multi-bar swing resistance/support confirmed by Bollinger expansion and momentum.',
      category: 'breakout',
      isEnabled: true,
      minConfluenceScore: 65,
      minRiskReward: '1.60',
      maxVolatilityAtrPct: '4.00',
      configJson: { lookbackBars: 20, atrSlMult: 1.4, atrTp1Mult: 2.3 },
    },
    {
      code: 'pullback',
      name: 'Trend Pullback to EMA 20/50 & Fib',
      description: 'Enters aligned with EMA 50/200 trend after controlled retracement to EMA 20/Fibonacci zone and candlestick confirmation.',
      category: 'pullback',
      isEnabled: true,
      minConfluenceScore: 65,
      minRiskReward: '1.80',
      maxVolatilityAtrPct: '3.00',
      configJson: { rsiLow: 38, rsiHigh: 62, atrSlMult: 1.2, atrTp1Mult: 2.2 },
    },
    {
      code: 'sr_reversal',
      name: 'Support & Resistance Reversal',
      description: 'Signals structural bounces at key historical S/R zones combined with Stochastic/RSI extremes and rejection candles.',
      category: 'reversal',
      isEnabled: true,
      minConfluenceScore: 70,
      minRiskReward: '1.75',
      maxVolatilityAtrPct: '3.00',
      configJson: { rsiOverbought: 70, rsiOversold: 30, atrSlMult: 1.3, atrTp1Mult: 2.3 },
    },
    {
      code: 'momentum',
      name: 'MACD + RSI Momentum Surge',
      description: 'Captures fresh MACD histogram & signal crossovers aligned with RSI > 55 / < 45 and directional EMA 9/20 slope.',
      category: 'momentum',
      isEnabled: true,
      minConfluenceScore: 65,
      minRiskReward: '1.50',
      maxVolatilityAtrPct: '3.50',
      configJson: { atrSlMult: 1.4, atrTp1Mult: 2.2 },
    },
    {
      code: 'mtf_confirmation',
      name: 'Multi-Timeframe Trend Alignment',
      description: 'Requires higher timeframe directional agreement before firing lower timeframe pullback or continuation triggers.',
      category: 'mtf',
      isEnabled: true,
      minConfluenceScore: 70,
      minRiskReward: '1.80',
      maxVolatilityAtrPct: '3.00',
      configJson: { atrSlMult: 1.3, atrTp1Mult: 2.4 },
    },
    {
      code: 'volatility_expansion',
      name: 'Bollinger Squeeze Volatility Breakout',
      description: 'Spots compressed Bollinger Band regimes transitioning into directional expansion with closed candle confirmation.',
      category: 'volatility',
      isEnabled: true,
      minConfluenceScore: 68,
      minRiskReward: '1.70',
      maxVolatilityAtrPct: '4.00',
      configJson: { bandwidthPercentileMax: 30, atrSlMult: 1.4, atrTp1Mult: 2.4 },
    },
    {
      code: 'range_trading',
      name: 'Range Mean Reversion (ADXr < 20)',
      description: 'Operates only in non-trending range regimes (ADX < 22) near Bollinger outer bands and pivot support/resistance.',
      category: 'range',
      isEnabled: true,
      minConfluenceScore: 65,
      minRiskReward: '1.50',
      maxVolatilityAtrPct: '2.50',
      configJson: { adxMax: 22, atrSlMult: 1.2, atrTp1Mult: 1.8 },
    },
  ];
  for (const s of strategySeeds) {
    await db.insert(signalStrategies).values(s).onConflictDoNothing({ target: signalStrategies.code });
  }

  // Seed Collectible Achievements & Badges
  const achievementSeeds = [
    { code: 'verified_trader', titleId: 'Trader Terverifikasi', titleEn: 'Verified Trader', descriptionId: 'Menautkan dan memverifikasi minimal 1 akun broker Exness.', descriptionEn: 'Linked and verified at least 1 Exness broker account.', badgeIcon: 'shield-check', badgeColor: '#10B981', category: 'verification', criteriaJson: { minVerifiedAccounts: 1 }, pointsReward: 100, sortOrder: 1 },
    { code: 'forex_student', titleId: 'Pelajar Forex', titleEn: 'Forex Student', descriptionId: 'Menyelesaikan 1 kuis edukasi Akademi Juragan FX.', descriptionEn: 'Passed 1 Juragan FX Academy educational quiz.', badgeIcon: 'book-open', badgeColor: '#38BDF8', category: 'education', criteriaJson: { minQuizzesPassed: 1 }, pointsReward: 80, sortOrder: 2 },
    { code: 'risk_master', titleId: 'Ahli Manajemen Risiko', titleEn: 'Risk Management Master', descriptionId: 'Mengaktifkan Risk Guardian dan menyelesaikan kuis manajemen risiko.', descriptionEn: 'Configured Risk Guardian limits and passed risk education quiz.', badgeIcon: 'shield', badgeColor: '#D4AF37', category: 'risk', criteriaJson: { riskConfigured: true }, pointsReward: 120, sortOrder: 3 },
    { code: 'journal_champion', titleId: 'Juara Jurnal Trading', titleEn: 'Journal Champion', descriptionId: 'Mencatat minimal 10 transaksi lengkap di Smart Trading Journal.', descriptionEn: 'Logged 10 complete trades in Smart Trading Journal.', badgeIcon: 'notebook', badgeColor: '#A78BFA', category: 'journal', criteriaJson: { minJournalEntries: 10 }, pointsReward: 150, sortOrder: 4 },
    { code: 'consistent_learner', titleId: 'Pembelajar Konsisten', titleEn: 'Consistent Learner', descriptionId: 'Meraih streak check-in harian minimal 7 hari berturut-turut.', descriptionEn: 'Completed a 7-day daily check-in streak.', badgeIcon: 'flame', badgeColor: '#F59E0B', category: 'loyalty', criteriaJson: { minCheckinStreak: 7 }, pointsReward: 100, sortOrder: 5 },
    { code: 'community_contributor', titleId: 'Kontributor Komunitas', titleEn: 'Community Contributor', descriptionId: 'Mengajak minimal 1 trader bergabung via kode referral resmi.', descriptionEn: 'Invited at least 1 trader via official referral code.', badgeIcon: 'users', badgeColor: '#EC4899', category: 'community', criteriaJson: { minReferrals: 1 }, pointsReward: 100, sortOrder: 6 },
    { code: 'gold_vip_badge', titleId: 'Anggota Gold VIP', titleEn: 'Gold VIP Member', descriptionId: 'Mencapai tier keanggotaan Gold VIP Juragan FX.', descriptionEn: 'Achieved Juragan FX Gold VIP membership.', badgeIcon: 'crown', badgeColor: '#D4AF37', category: 'vip', criteriaJson: { tier: 'gold' }, pointsReward: 200, sortOrder: 7 },
    { code: 'platinum_vip_badge', titleId: 'Anggota Platinum VIP', titleEn: 'Platinum VIP Member', descriptionId: 'Mencapai tier Platinum VIP Juragan FX.', descriptionEn: 'Achieved Juragan FX Platinum VIP membership.', badgeIcon: 'gem', badgeColor: '#E5B95C', category: 'vip', criteriaJson: { tier: 'platinum' }, pointsReward: 500, sortOrder: 8 },
    { code: 'diamond_vip_badge', titleId: 'Anggota Diamond VIP', titleEn: 'Diamond VIP Member', descriptionId: 'Mencapai tier puncak Diamond VIP Juragan FX.', descriptionEn: 'Achieved apex Juragan FX Diamond VIP membership.', badgeIcon: 'sparkles', badgeColor: '#38BDF8', category: 'vip', criteriaJson: { tier: 'diamond' }, pointsReward: 1000, sortOrder: 9 },
  ];
  for (const a of achievementSeeds) {
    await db.insert(achievements).values(a).onConflictDoNothing({ target: achievements.code });
    await db.update(achievements).set({ descriptionId: a.descriptionId, descriptionEn: a.descriptionEn }).where(eq(achievements.code, a.code));
  }
  await db.update(achievements).set({ isActive: true }).where(eq(achievements.code, 'diamond_vip_badge'));

  // Seed Educational Quizzes
  const quizSeeds = [
    {
      slug: 'risk-management-fundamentals',
      titleId: 'Kuis Fundamental Manajemen Risiko & Position Sizing',
      titleEn: 'Risk Management & Position Sizing Quiz',
      passingScorePct: 67,
      rewardPoints: 120,
      minMembershipTier: 'bronze',
      questionsJson: [
        {
          id: 'q1',
          questionId: 'Jika ekuitas akun $1.000 dan toleransi risiko maksimal per posisi adalah 1%, berapa kerugian maksimal dalam USD jika Stop Loss tersentuh?',
          questionEn: 'With a $1,000 account and 1% max risk per trade, what is the maximum USD loss when Stop Loss is hit?',
          optionsId: ['$100', '$10', '$50', '$1'],
          optionsEn: ['$100', '$10', '$50', '$1'],
          correctIndex: 1,
        },
        {
          id: 'q2',
          questionId: 'Mengapa Stop Loss harus ditentukan berdasarkan struktur pasar dan volatilitas (mis. ATR), bukan asal menebak?',
          questionEn: 'Why should Stop Loss be placed based on market structure and volatility (e.g., ATR) rather than arbitrary pips?',
          optionsId: [
            'Agar dapat menghapus Stop Loss saat rugi',
            'Agar level invalidasi setup teknikal terukur dan ukuran lot menyesuaikan risiko tetap',
            'Supaya mendapatkan rebate lebih besar dari over-trading',
            'Karena broker melarang Stop Loss',
          ],
          optionsEn: [
            'So you can remove Stop Loss when losing',
            'So technical invalidation is objective and lot size scales to fixed risk',
            'To generate extra rebate via over-trading',
            'Because brokers forbid Stop Loss',
          ],
          correctIndex: 1,
        },
        {
          id: 'q3',
          questionId: 'Berapa ukuran kontrak standar 1.00 lot pada XAU/USD umumnya di MT4/MT5?',
          questionEn: 'What is the typical standard contract size of 1.00 lot for XAU/USD on MT4/MT5?',
          optionsId: ['100.000 oz', '100 troy oz', '5.000 troy oz', '1 troy oz'],
          optionsEn: ['100,000 oz', '100 troy oz', '5,000 troy oz', '1 troy oz'],
          correctIndex: 1,
        },
      ],
      isActive: true,
    },
    {
      slug: 'ib-rebate-transparency',
      titleId: 'Kuis Transparansi Rebate Cashback Introducing Broker',
      titleEn: 'IB Rebate Transparency & Compliance Quiz',
      passingScorePct: 67,
      rewardPoints: 100,
      minMembershipTier: 'bronze',
      questionsJson: [
        {
          id: 'q1',
          questionId: 'Dari mana sumber dana rebate cashback yang dibayarkan oleh Juragan FX?',
          questionEn: 'Where does Juragan FX cashback rebate funding originate?',
          optionsId: [
            'Dari deposit dana trader ke Juragan FX',
            'Dari pembagian komisi IB resmi broker (Exness) atas transaksi terverifikasi',
            'Dari keuntungan signal trading yang dijamin pasti profit',
            'Dari biaya tambahan tersembunyi di luar broker',
          ],
          optionsEn: [
            'From trader deposits held by Juragan FX',
            'From verified broker IB commission sharing (Exness) on confirmed trades',
            'From guaranteed signal profits',
            'From hidden fees charged to traders',
          ],
          correctIndex: 1,
        },
        {
          id: 'q2',
          questionId: 'Apakah meningkatkan ukuran lot secara berlebihan (over-trading) demi mengejar cashback merupakan praktik yang disarankan?',
          questionEn: 'Is over-trading or increasing lot size excessively to chase cashback recommended?',
          optionsId: [
            'Ya, selalu gunakan lot maksimal',
            'Tidak. Risiko pasar jauh lebih besar daripada nilai rebate; disiplin risiko adalah prioritas utama.',
            'Hanya saat berita NFP',
            'Hanya di akun Silver',
          ],
          optionsEn: [
            'Yes, always trade max lots',
            'No. Market risk far outweighs rebates; strict risk discipline must always come first.',
            'Only during NFP',
            'Only on Silver tier',
          ],
          correctIndex: 1,
        },
        {
          id: 'q3',
          questionId: 'Apakah Juragan FX pernah meminta password trading MT4/MT5 Anda untuk layanan Smart Journal atau cashback?',
          questionEn: 'Does Juragan FX ever ask for your MT4/MT5 trading password?',
          optionsId: [
            'Ya, setiap minggu',
            'Tidak pernah. Juragan FX tidak pernah meminta password akun trading Anda.',
            'Hanya untuk Platinum VIP',
            'Hanya saat penarikan',
          ],
          optionsEn: [
            'Yes, weekly',
            'Never. Juragan FX never requests your trading account password.',
            'Only for Platinum VIP',
            'Only during withdrawal',
          ],
          correctIndex: 1,
        },
      ],
      isActive: true,
    },
  ];
  for (const q of quizSeeds) {
    await db.insert(educationalQuizzes).values(q).onConflictDoNothing({ target: educationalQuizzes.slug });
    await db.update(educationalQuizzes).set({ questionsJson: q.questionsJson }).where(eq(educationalQuizzes.slug, q.slug));
  }

  // Seed Telegram VIP Community Channels / Groups
  const communitySeeds = [
    {
      code: 'public',
      name: 'Juragan FX Public Community',
      communityType: 'public',
      chatId: process.env.TELEGRAM_PUBLIC_GROUP_ID?.trim() || '',
      minMembershipTier: 'bronze',
      descriptionId: 'Grup komunitas publik untuk pengumuman platform, panduan IB, dan diskusi umum.',
      descriptionEn: 'Public Telegram group for announcements, IB onboarding guides, and general discussion.',
      isActive: true,
    },
    {
      code: 'education',
      name: 'Juragan FX Education Channel',
      communityType: 'education',
      chatId: process.env.TELEGRAM_EDUCATIONAL_CHANNEL_ID?.trim() || '',
      minMembershipTier: 'silver',
      descriptionId: 'Kanal edukasi harian manajemen risiko, ulasan kalender ekonomi, dan materi Akademi.',
      descriptionEn: 'Daily educational channel for risk management, economic calendar briefs, and Academy guides.',
      isActive: true,
    },
    {
      code: 'vip_signals',
      name: 'Juragan FX VIP Signal Channel',
      communityType: 'vip_signals',
      chatId: process.env.TELEGRAM_VIP_CHANNEL_ID?.trim() || '',
      minMembershipTier: 'gold',
      descriptionId: 'Kanal signal teknikal tervalidasi & pembaruan status TP/SL otomatis untuk Gold+ VIP.',
      descriptionEn: 'Validated technical signals and automated TP/SL status monitoring channel for Gold+ VIPs.',
      isActive: true,
    },
    {
      code: 'gold',
      name: 'Juragan FX Gold VIP Lounge',
      communityType: 'gold',
      chatId: process.env.TELEGRAM_GOLD_GROUP_ID?.trim() || '',
      minMembershipTier: 'gold',
      descriptionId: 'Grup diskusi eksklusif member Gold dan Platinum VIP.',
      descriptionEn: 'Exclusive discussion group for Gold and Platinum VIP members.',
      isActive: true,
    },
    {
      code: 'platinum',
      name: 'Juragan FX Platinum Inner Circle',
      communityType: 'platinum',
      chatId: process.env.TELEGRAM_PLATINUM_GROUP_ID?.trim() || '',
      minMembershipTier: 'platinum',
      descriptionId: 'Komunitas privat Platinum VIP untuk diskusi AI outlook dan evaluasi jurnal.',
      descriptionEn: 'Private Platinum VIP circle for AI market outlook and journal discipline reviews.',
      isActive: true,
    },
    {
      code: 'diamond',
      name: 'Juragan FX Diamond Apex Vault',
      communityType: 'diamond',
      chatId: process.env.TELEGRAM_DIAMOND_GROUP_ID?.trim() || '',
      minMembershipTier: 'diamond',
      descriptionId: 'Lingkar tertinggi khusus member Diamond VIP bersama riset kuantitatif & concierge.',
      descriptionEn: 'Apex Diamond VIP circle with quantitative desk research & priority concierge.',
      isActive: true,
    },
  ];
  for (const c of communitySeeds) {
    await db.insert(telegramCommunities).values(c).onConflictDoUpdate({
      target: telegramCommunities.code,
      set: { isActive: true, minMembershipTier: c.minMembershipTier },
    });
  }
  // Repair community chatIds that were seeded as URLs/empty: a valid
  // numeric/@username env value replaces only invalid stored values,
  // never an admin-chosen valid value.
  for (const c of communitySeeds) {
    const envChatId = (c.chatId || '').trim();
    if (!/^-?\d+$/.test(envChatId) && !/^@[A-Za-z0-9_]{5,}$/.test(envChatId)) continue;
    const [existing] = await db
      .select()
      .from(telegramCommunities)
      .where(eq(telegramCommunities.code, c.code));
    const stored = (existing?.chatId || '').trim();
    if (stored === '' || stored.startsWith('http')) {
      await db
        .update(telegramCommunities)
        .set({ chatId: envChatId })
        .where(eq(telegramCommunities.code, c.code));
    }
  }

  // Seed VIP Member Discussion Rooms
  const vipRoomSeeds = [
    {
      code: 'vip-lounge',
      nameId: 'VIP Member Lounge',
      nameEn: 'VIP Member Lounge',
      descriptionId: 'Ruang diskusi utama member VIP Silver+ untuk setup harian, broker, dan manajemen risiko.',
      descriptionEn: 'Primary discussion room for Silver+ VIP members covering daily setups, brokers, and risk discipline.',
      minMembershipTier: 'silver',
      sortOrder: 1,
      isActive: true,
    },
    {
      code: 'gold-desk',
      nameId: 'Gold+ Trading Desk',
      nameEn: 'Gold+ Trading Desk',
      descriptionId: 'Diskusi teknikal XAU/USD, FX majors, dan konfluensi signal khusus member Gold+ VIP.',
      descriptionEn: 'Technical XAU/USD, FX majors, and signal confluence discussion exclusively for Gold+ VIP members.',
      minMembershipTier: 'gold',
      sortOrder: 2,
      isActive: true,
    },
    {
      code: 'platinum-circle',
      nameId: 'Platinum Inner Circle',
      nameEn: 'Platinum Inner Circle',
      descriptionId: 'Forum privat member Platinum+ VIP untuk strategi makro, evaluasi jurnal, dan portofolio.',
      descriptionEn: 'Private Platinum+ VIP forum for macro strategy, journal reviews, and portfolio risk.',
      minMembershipTier: 'platinum',
      sortOrder: 3,
      isActive: true,
    },
    {
      code: 'diamond-vault',
      nameId: 'Diamond Apex Vault',
      nameEn: 'Diamond Apex Vault',
      descriptionId: 'Ruang eksklusif Diamond VIP untuk indikator kuantitatif, riset institusional & concierge.',
      descriptionEn: 'Exclusive Diamond VIP vault for quantitative indicators, institutional research & concierge.',
      minMembershipTier: 'diamond',
      sortOrder: 4,
      isActive: true,
    },
  ];
  for (const room of vipRoomSeeds) {
    await db.insert(vipChatRooms).values(room).onConflictDoNothing({ target: vipChatRooms.code });
  }

  // Idempotent Legacy Bronze Audit: revoke membership tier on unverified legacy users without deleting balances or history
  const [legacyAuditFlag] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'legacy_ib_audit_v1_done'));
  if (!legacyAuditFlag) {
    const usersWithMembership = await db
      .select()
      .from(users)
      .where(isNotNull(users.membershipId));

    let auditedCount = 0;
    for (const u of usersWithMembership) {
      const verifiedAccts = await db
        .select()
        .from(tradingAccounts)
        .where(
          and(
            eq(tradingAccounts.userId, u.id),
            eq(tradingAccounts.status, 'verified'),
            eq(tradingAccounts.partnerNetworkVerified, true)
          )
        );
      if (verifiedAccts.length > 0) {
        if (u.ibStatus !== 'verified') {
          await db
            .update(users)
            .set({
              ibStatus: 'verified',
              ibVerifiedAt: u.ibVerifiedAt || verifiedAccts[0].verifiedAt || new Date(),
              updatedAt: new Date(),
            })
            .where(eq(users.id, u.id));
        }
        continue;
      }
      const hasActivePaidExpiry = Boolean(u.membershipExpiresAt && u.membershipExpiresAt > new Date());
      if (!u.vipOverrideManual && !hasActivePaidExpiry) {
        await db
          .update(users)
          .set({
            ibStatus: u.ibStatus === 'revoked' || u.ibStatus === 'rejected' || u.ibStatus === 'pending' ? u.ibStatus : 'unverified',
            ibStatusReason: u.ibStatusReason || 'Legacy audit: akun trading IB belum terverifikasi',
            membershipId: null,
            membershipActivatedAt: null,
            membershipExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(users.id, u.id));
        auditedCount++;
      }
    }

    await db.insert(auditLogs).values({
      actorType: 'system',
      actorId: 'bootstrap',
      action: 'legacy_unverified_bronze_audited',
      resourceType: 'user',
      resourceId: 'legacy_audit_v1',
      detailsJson: { auditedCount },
    });

    await db
      .insert(appSettings)
      .values({ key: 'legacy_ib_audit_v1_done', value: 'true', isSecret: false })
      .onConflictDoNothing({ target: appSettings.key });
  }

  // Idempotent Signal Unit Audit: identify legacy points vs pips rows safely without mutating ambiguous historical records
  const [sigUnitAuditFlag] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, 'signal_units_audit_v1_done'));
  if (!sigUnitAuditFlag) {
    const [allSignals, allInsts] = await Promise.all([
      db.select().from(tradingSignals),
      db.select().from(marketInstruments),
    ]);
    const instMap = new Map(allInsts.map((i) => [i.symbol.toUpperCase(), i]));
    let identifiedPoints = 0;
    let identifiedPips = 0;
    let skippedAmbiguous = 0;

    for (const sig of allSignals) {
      if (sig.pnlUnit) continue;
      const spec = resolveSymbolMarketSpec(sig.instrument, instMap.get(sig.instrument.toUpperCase()));
      const entryParts = (sig.entryRange || '').split('-').map((x) => Number(x.trim()));
      const entryMin = Number(sig.entryMin ?? entryParts[0]);
      const entryMax = Number(sig.entryMax ?? entryParts[1] ?? entryMin);
      const entryMid =
        Number.isFinite(entryMin) && entryMin > 0 && Number.isFinite(entryMax) && entryMax > 0
          ? (entryMin + entryMax) / 2
          : Number.isFinite(entryMin) && entryMin > 0
          ? entryMin
          : null;

      let exitPx: number | null = sig.exitPrice ? Number(sig.exitPrice) : null;
      if (exitPx === null || !Number.isFinite(exitPx) || exitPx <= 0) {
        const tp3 = sig.tp3Num || sig.tp3 ? Number(sig.tp3Num ?? sig.tp3) : null;
        const tp2 = sig.tp2Num || sig.tp2 ? Number(sig.tp2Num ?? sig.tp2) : null;
        const tp1 = Number(sig.tp1Num ?? sig.tp1);
        const sl = Number(sig.stopLossNum ?? sig.stopLoss);
        if (sig.status === 'tp3_reached' && tp3 && Number.isFinite(tp3)) exitPx = tp3;
        else if (sig.status === 'tp2_reached' && tp2 && Number.isFinite(tp2)) exitPx = tp2;
        else if (sig.status === 'tp1_reached' && Number.isFinite(tp1) && tp1 > 0) exitPx = tp1;
        else if (sig.status === 'sl_reached' && Number.isFinite(sl) && sl > 0) exitPx = sl;
        else if (sig.status === 'break_even' && entryMid) exitPx = entryMid;
        else if (sig.status === 'closed') {
          const rVal = sig.realizedR !== null ? Number(sig.realizedR) : null;
          if (rVal === 0 && entryMid) exitPx = entryMid;
          else if (sig.evaluationNotes?.includes('TP2') && tp2 && Number.isFinite(tp2)) exitPx = tp2;
          else if (sig.evaluationNotes?.includes('TP1') && Number.isFinite(tp1) && tp1 > 0) exitPx = tp1;
          else if (rVal !== null && entryMid && Number.isFinite(sl) && sl > 0) {
            const risk = Math.abs(entryMid - sl);
            exitPx = sig.direction === 'BUY' ? entryMid + rVal * risk : entryMid - rVal * risk;
          }
        }
      }

      const stored = sig.realizedPips !== null ? Number(sig.realizedPips) : null;
      if (entryMid && exitPx && Number.isFinite(exitPx) && exitPx > 0) {
        const mv = calculateSignalPriceMovement({
          direction: sig.direction,
          entryPrice: entryMid,
          exitPrice: exitPx,
          spec,
        });
        if (mv) {
          if (stored === null || !Number.isFinite(stored)) {
            await db
              .update(tradingSignals)
              .set({
                exitPrice: exitPx.toFixed(Math.min(6, Math.max(2, spec.decimals))),
                realizedPoints: mv.points.toFixed(2),
                realizedPips: mv.primaryValue.toFixed(2),
                pnlUnit: spec.primaryUnit,
              })
              .where(eq(tradingSignals.id, sig.id));
            if (spec.primaryUnit === 'points') identifiedPoints++;
            else identifiedPips++;
            continue;
          }

          const matchesPoints =
            Math.abs(stored - mv.points) <= Math.max(1.0, Math.abs(mv.points) * 0.05);
          const matchesPips =
            Math.abs(stored - mv.pips) <= Math.max(0.5, Math.abs(mv.pips) * 0.05);

          if (matchesPoints && !matchesPips) {
            await db
              .update(tradingSignals)
              .set({
                exitPrice: exitPx.toFixed(Math.min(6, Math.max(2, spec.decimals))),
                realizedPoints: stored.toFixed(2),
                pnlUnit: 'points',
              })
              .where(eq(tradingSignals.id, sig.id));
            identifiedPoints++;
            continue;
          }
          if (matchesPips) {
            await db
              .update(tradingSignals)
              .set({
                exitPrice: exitPx.toFixed(Math.min(6, Math.max(2, spec.decimals))),
                realizedPoints: mv.points.toFixed(2),
                pnlUnit: 'pips',
              })
              .where(eq(tradingSignals.id, sig.id));
            identifiedPips++;
            continue;
          }
        }
      }

      if (sig.status === 'break_even' && (stored === null || Math.abs(stored) < 0.05)) {
        await db
          .update(tradingSignals)
          .set({
            exitPrice: entryMid ? entryMid.toFixed(Math.min(6, Math.max(2, spec.decimals))) : sig.exitPrice,
            realizedPoints: '0.00',
            realizedPips: '0.00',
            pnlUnit: spec.primaryUnit,
          })
          .where(eq(tradingSignals.id, sig.id));
        if (spec.primaryUnit === 'points') identifiedPoints++;
        else identifiedPips++;
      } else {
        skippedAmbiguous++;
      }
    }

    await db.insert(auditLogs).values({
      actorType: 'system',
      actorId: 'bootstrap',
      action: 'signal_units_audited',
      resourceType: 'trading_signals',
      resourceId: 'signal_units_audit_v1',
      detailsJson: { identifiedPoints, identifiedPips, skippedAmbiguous },
    });

    await db
      .insert(appSettings)
      .values({ key: 'signal_units_audit_v1_done', value: 'true', isSecret: false })
      .onConflictDoNothing({ target: appSettings.key });
  }
}
