/**
 * Consolidated baseline database schema for Khisafe (fresh-install architecture).
 *
 * Domains:
 * - Core finance: accounts, categories, app_settings, monthly_budgets, recurring_transactions
 * - Ledger & review queue: transactions, pending_transactions, custom_sms_rules
 * - Loans (independent from transactions): loans, loan_repayments, loan_activities,
 *   loan_emi_schedules, loan_emi_entries
 * - Investments: fixed_deposits, investment_modules, recurring_deposits,
 *   recurring_deposit_transactions, recurring_deposit_pending, investment_activities,
 *   mutual_funds, mf_transactions, mf_recurring_schedules, mf_pending_entries, mf_valuations
 * - Vault: vault_categories, vault_items, vault_item_data, vault_key_metadata, vault_settings
 */
export const MIGRATION_001_INITIAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('cash', 'bank', 'credit_card')),
  opening_balance_paise INTEGER NOT NULL DEFAULT 0,
  credit_limit_paise INTEGER,
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  institution_code TEXT,
  institution_name TEXT,
  last_four_digits TEXT,
  billing_cycle_closing_day INTEGER CHECK (billing_cycle_closing_day IS NULL OR (billing_cycle_closing_day BETWEEN 1 AND 31)),
  payment_due_day INTEGER CHECK (payment_due_day IS NULL OR (payment_due_day BETWEEN 1 AND 31)),
  advance_reminder_enabled INTEGER NOT NULL DEFAULT 0 CHECK (advance_reminder_enabled IN (0, 1)),
  reminder_days_before INTEGER NOT NULL DEFAULT 3 CHECK (reminder_days_before BETWEEN 1 AND 7),
  due_date_reminder_enabled INTEGER NOT NULL DEFAULT 0 CHECK (due_date_reminder_enabled IN (0, 1))
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
  icon TEXT NOT NULL,
  color TEXT NOT NULL,
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_operational_state (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transaction_fingerprints (
  fingerprint TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sms_auto_added', 'ledger_alias')),
  transaction_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (fingerprint, kind)
);

CREATE TABLE IF NOT EXISTS pending_transaction_fingerprints (
  fingerprint TEXT PRIMARY KEY NOT NULL,
  pending_transaction_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_transaction_sources (
  pending_transaction_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('sms', 'email')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (pending_transaction_id, source)
);

CREATE TABLE IF NOT EXISTS gmail_message_retry_state (
  connection_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'transient_api', 'subject_filtered', 'attachment_or_mime',
    'oversized_or_no_text', 'empty_body', 'unparsed'
  )),
  status TEXT NOT NULL CHECK (status IN ('pending_retry', 'deferred', 'attention', 'expired')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  first_seen_at TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL,
  next_eligible_at TEXT,
  parser_version INTEGER,
  internal_date_ms INTEGER,
  PRIMARY KEY (connection_id, message_id)
);

CREATE TABLE IF NOT EXISTS monthly_budgets (
  id TEXT PRIMARY KEY NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  year_month TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (category_id, year_month)
);

CREATE TABLE IF NOT EXISTS recurring_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  category_id TEXT NOT NULL REFERENCES categories(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  payment_method TEXT CHECK (payment_method IN ('cash', 'upi', 'debit_card', 'credit_card', 'bank_transfer', 'other')),
  frequency TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
  next_due_date TEXT NOT NULL,
  notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  last_notified_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loans (
  id TEXT PRIMARY KEY NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('lent', 'borrowed')),
  person_name TEXT NOT NULL,
  principal_paise INTEGER NOT NULL CHECK (principal_paise > 0),
  local_date TEXT NOT NULL,
  due_date TEXT,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  is_settled INTEGER NOT NULL DEFAULT 0 CHECK (is_settled IN (0, 1))
);

CREATE TABLE IF NOT EXISTS loan_repayments (
  id TEXT PRIMARY KEY NOT NULL,
  loan_id TEXT NOT NULL REFERENCES loans(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  local_date TEXT NOT NULL,
  account_id TEXT,
  note TEXT,
  emi_entry_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loan_activities (
  id TEXT PRIMARY KEY NOT NULL,
  loan_id TEXT NOT NULL REFERENCES loans(id),
  kind TEXT NOT NULL CHECK (kind IN ('additional_amount')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  local_date TEXT NOT NULL,
  note TEXT,
  account_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loan_emi_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  loan_id TEXT NOT NULL UNIQUE REFERENCES loans(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly')),
  start_date TEXT NOT NULL,
  next_due_date TEXT NOT NULL,
  on_day_notification INTEGER NOT NULL DEFAULT 1 CHECK (on_day_notification IN (0, 1)),
  advance_notification INTEGER NOT NULL DEFAULT 0 CHECK (advance_notification IN (0, 1)),
  advance_days INTEGER NOT NULL DEFAULT 1 CHECK (advance_days BETWEEN 1 AND 28),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  generated_through TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loan_emi_entries (
  id TEXT PRIMARY KEY NOT NULL,
  loan_id TEXT NOT NULL REFERENCES loans(id),
  schedule_id TEXT NOT NULL REFERENCES loan_emi_schedules(id),
  stable_key TEXT NOT NULL UNIQUE,
  scheduled_date TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  instalment_count INTEGER NOT NULL CHECK (instalment_count > 0),
  period_start_date TEXT NOT NULL,
  period_end_date TEXT NOT NULL,
  is_consolidated INTEGER NOT NULL DEFAULT 0 CHECK (is_consolidated IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE(schedule_id, scheduled_date)
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'income', 'expense', 'transfer', 'credit_card_payment', 'refund'
  )),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  category_id TEXT REFERENCES categories(id),
  account_id TEXT REFERENCES accounts(id),
  counterparty_account_id TEXT REFERENCES accounts(id),
  payment_method TEXT CHECK (payment_method IN ('cash', 'upi', 'debit_card', 'credit_card', 'bank_transfer', 'other')),
  local_date TEXT NOT NULL,
  note TEXT,
  merchant TEXT,
  linked_transaction_id TEXT REFERENCES transactions(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  local_time TEXT,
  transaction_datetime TEXT,
  source_fingerprint TEXT,
  reference_hmac TEXT,
  dedupe_key TEXT
);

CREATE TABLE IF NOT EXISTS pending_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  reference_id TEXT,
  masked_account TEXT,
  suggested_type TEXT NOT NULL CHECK (suggested_type IN (
    'income', 'expense', 'refund', 'transfer', 'credit_card_payment'
  )),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  local_date TEXT NOT NULL,
  local_time TEXT,
  transaction_datetime TEXT,
  merchant TEXT,
  payment_method TEXT CHECK (payment_method IN ('cash', 'upi', 'debit_card', 'credit_card', 'bank_transfer', 'other')),
  confidence INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  category_id TEXT REFERENCES categories(id),
  account_id TEXT REFERENCES accounts(id),
  counterparty_account_id TEXT REFERENCES accounts(id),
  linked_transaction_id TEXT REFERENCES transactions(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed', 'confirmed')),
  transaction_id TEXT REFERENCES transactions(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  institution_code TEXT,
  source TEXT NOT NULL DEFAULT 'sms' CHECK (source IN ('sms', 'email')),
  reference_hmac TEXT,
  dedupe_key TEXT
);

CREATE TABLE IF NOT EXISTS custom_sms_rules (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  keyword TEXT NOT NULL,
  match_type TEXT NOT NULL CHECK (match_type IN ('contains', 'exact', 'starts_with', 'ends_with')),
  category_id TEXT NOT NULL REFERENCES categories(id),
  transaction_type TEXT CHECK (transaction_type IN ('any', 'expense', 'income')),
  priority INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fixed_deposits (
  id TEXT PRIMARY KEY NOT NULL,
  bank_name TEXT NOT NULL,
  principal_paise INTEGER NOT NULL CHECK (principal_paise > 0),
  interest_rate REAL NOT NULL CHECK (interest_rate >= 0),
  start_date TEXT NOT NULL,
  tenure_years INTEGER NOT NULL CHECK (tenure_years >= 0),
  tenure_months INTEGER NOT NULL CHECK (tenure_months >= 0),
  tenure_days INTEGER NOT NULL CHECK (tenure_days >= 0),
  maturity_date TEXT NOT NULL,
  payout_type TEXT NOT NULL CHECK (payout_type IN ('cumulative', 'monthly', 'quarterly', 'half_yearly')),
  compounding_frequency TEXT NOT NULL CHECK (compounding_frequency IN ('monthly', 'quarterly', 'half_yearly', 'yearly')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closure_date TEXT,
  closure_interest_rate REAL,
  closure_penalty_paise INTEGER,
  closure_actual_amount_paise INTEGER,
  closure_estimated_amount_paise INTEGER,
  closure_accrued_interest_paise INTEGER,
  closure_paid_interest_paise INTEGER,
  closure_notes TEXT,
  reinvested_to_id TEXT REFERENCES fixed_deposits(id) DEFERRABLE INITIALLY DEFERRED,
  reinvested_from_id TEXT REFERENCES fixed_deposits(id) DEFERRABLE INITIALLY DEFERRED,
  reinvested_amount_paise INTEGER,
  retained_proceeds_paise INTEGER,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS investment_modules (
  module TEXT PRIMARY KEY NOT NULL CHECK (module IN ('fd', 'rd', 'mf')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recurring_deposits (
  id TEXT PRIMARY KEY NOT NULL,
  bank_name TEXT NOT NULL,
  instalment_paise INTEGER NOT NULL CHECK (instalment_paise > 0),
  instalment_frequency TEXT NOT NULL CHECK (instalment_frequency IN ('daily', 'weekly', 'monthly', 'quarterly', 'half_yearly', 'yearly')),
  interest_rate REAL NOT NULL CHECK (interest_rate >= 0),
  start_date TEXT NOT NULL,
  tenure_years INTEGER NOT NULL CHECK (tenure_years >= 0),
  tenure_months INTEGER NOT NULL CHECK (tenure_months >= 0),
  tenure_days INTEGER NOT NULL CHECK (tenure_days >= 0),
  maturity_date TEXT NOT NULL,
  compounding_frequency TEXT NOT NULL CHECK (compounding_frequency IN ('monthly', 'quarterly', 'half_yearly', 'yearly')),
  notifications_enabled INTEGER NOT NULL DEFAULT 1 CHECK (notifications_enabled IN (0, 1)),
  closure_date TEXT,
  schedule_generated_through TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  notes TEXT,
  is_paused INTEGER NOT NULL DEFAULT 0 CHECK (is_paused IN (0, 1))
);

CREATE TABLE IF NOT EXISTS recurring_deposit_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  rd_id TEXT NOT NULL REFERENCES recurring_deposits(id) ON DELETE CASCADE,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  local_date TEXT NOT NULL,
  scheduled_date TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recurring_deposit_pending (
  id TEXT PRIMARY KEY NOT NULL,
  rd_id TEXT NOT NULL REFERENCES recurring_deposits(id) ON DELETE CASCADE,
  scheduled_date TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS investment_activities (
  id TEXT PRIMARY KEY NOT NULL,
  module TEXT NOT NULL CHECK (module IN ('fd', 'rd', 'mf')),
  investment_id TEXT NOT NULL,
  ref_id TEXT,
  action TEXT NOT NULL CHECK (action IN ('created', 'instalment', 'closed', 'valuation', 'investment')),
  title TEXT NOT NULL,
  amount_paise INTEGER,
  activity_date TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mutual_funds (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('large_cap', 'mid_cap', 'small_cap', 'flexi_cap', 'multi_cap', 'index_fund', 'elss', 'debt', 'hybrid', 'other')),
  investment_type TEXT NOT NULL CHECK (investment_type IN ('lumpsum', 'sip')),
  start_date TEXT NOT NULL,
  initial_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (initial_amount_paise >= 0),
  current_value_paise INTEGER NOT NULL CHECK (current_value_paise >= 0),
  valuation_date TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'closed')),
  closure_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mf_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  mf_id TEXT NOT NULL REFERENCES mutual_funds(id) ON DELETE CASCADE,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  transaction_date TEXT NOT NULL,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('lumpsum', 'sip', 'manual')),
  notes TEXT,
  source TEXT,
  historical_installment_count INTEGER,
  historical_period_start TEXT,
  historical_period_end TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mf_recurring_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  mf_id TEXT NOT NULL REFERENCES mutual_funds(id) ON DELETE CASCADE,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('monthly')),
  start_date TEXT NOT NULL,
  end_date TEXT,
  next_due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'closed')),
  reminder_enabled INTEGER NOT NULL DEFAULT 1 CHECK (reminder_enabled IN (0, 1)),
  schedule_generated_through TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mf_pending_entries (
  id TEXT PRIMARY KEY NOT NULL,
  mf_id TEXT NOT NULL REFERENCES mutual_funds(id) ON DELETE CASCADE,
  recurring_schedule_id TEXT NOT NULL REFERENCES mf_recurring_schedules(id) ON DELETE CASCADE,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  scheduled_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'deleted', 'skipped')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mf_valuations (
  id TEXT PRIMARY KEY NOT NULL,
  mf_id TEXT NOT NULL REFERENCES mutual_funds(id) ON DELETE CASCADE,
  current_value_paise INTEGER NOT NULL CHECK (current_value_paise >= 0),
  total_invested_paise INTEGER NOT NULL CHECK (total_invested_paise >= 0),
  valuation_date TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_items (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('NOTE', 'PASSWORD', 'BIRTHDAY', 'REMINDER')),
  title TEXT NOT NULL,
  category_id TEXT REFERENCES vault_categories(id) ON DELETE SET NULL,
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_item_data (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
  field_key TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  algorithm TEXT NOT NULL DEFAULT 'AES-256-GCM',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(item_id, field_key)
);

CREATE TABLE IF NOT EXISTS vault_key_metadata (
  version INTEGER PRIMARY KEY NOT NULL,
  wrapped_dek TEXT NOT NULL,
  wrapping_algorithm TEXT NOT NULL DEFAULT 'AES-256-GCM',
  wrapping_iv TEXT NOT NULL,
  wrapping_tag TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rotated', 'revoked'))
);

CREATE TABLE IF NOT EXISTS vault_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_accounts_institution_code ON accounts(institution_code);
CREATE INDEX IF NOT EXISTS idx_budgets_month ON monthly_budgets(year_month);
CREATE INDEX IF NOT EXISTS idx_recurring_due ON recurring_transactions(is_active, next_due_date);

CREATE INDEX IF NOT EXISTS idx_loan_repayments_loan ON loan_repayments(loan_id);
CREATE INDEX IF NOT EXISTS idx_repayments_date ON loan_repayments(local_date);
CREATE INDEX IF NOT EXISTS idx_loan_repayments_emi ON loan_repayments(emi_entry_id);
CREATE INDEX IF NOT EXISTS idx_loan_activities_loan ON loan_activities(loan_id, local_date, created_at);
CREATE INDEX IF NOT EXISTS idx_loan_emi_schedules_due ON loan_emi_schedules(is_active, next_due_date);
CREATE INDEX IF NOT EXISTS idx_loan_emi_entries_loan ON loan_emi_entries(loan_id, scheduled_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(local_date);
CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id);
CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_transactions_linked ON transactions(linked_transaction_id);
CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions(account_id, local_date);
CREATE INDEX IF NOT EXISTS idx_transactions_date_created ON transactions(local_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_datetime ON transactions(transaction_datetime DESC, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_source_fingerprint
  ON transactions(source_fingerprint)
  WHERE source_fingerprint IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_dedupe_key
  ON transactions(dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pending_transactions_status_date
  ON pending_transactions(status, local_date DESC);
CREATE INDEX IF NOT EXISTS idx_pending_transactions_review_order
  ON pending_transactions(status, local_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_transactions_datetime
  ON pending_transactions(status, transaction_datetime DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_transactions_source
  ON pending_transactions(source, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pending_transactions_dedupe_key
  ON pending_transactions(dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_custom_sms_rules_enabled_priority
  ON custom_sms_rules(is_enabled, priority DESC);

CREATE INDEX IF NOT EXISTS idx_fixed_deposits_maturity ON fixed_deposits(maturity_date, created_at);
CREATE INDEX IF NOT EXISTS idx_rd_transactions_rd ON recurring_deposit_transactions(rd_id, local_date);
CREATE INDEX IF NOT EXISTS idx_rd_pending_rd ON recurring_deposit_pending(rd_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_investment_activities_date ON investment_activities(activity_date, created_at);
CREATE INDEX IF NOT EXISTS idx_investment_activities_investment ON investment_activities(investment_id);
CREATE INDEX IF NOT EXISTS idx_mf_transactions_mf ON mf_transactions(mf_id, transaction_date);
CREATE INDEX IF NOT EXISTS idx_mf_schedules_mf ON mf_recurring_schedules(mf_id);
CREATE INDEX IF NOT EXISTS idx_mf_pending_mf ON mf_pending_entries(mf_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_mf_valuations_mf ON mf_valuations(mf_id, valuation_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vault_categories_name ON vault_categories(name);
CREATE INDEX IF NOT EXISTS idx_vault_items_type ON vault_items(type);
CREATE INDEX IF NOT EXISTS idx_vault_items_category ON vault_items(category_id);
CREATE INDEX IF NOT EXISTS idx_vault_items_updated ON vault_items(updated_at);
CREATE INDEX IF NOT EXISTS idx_vault_items_active ON vault_items(is_deleted, is_archived, updated_at);
CREATE INDEX IF NOT EXISTS idx_vault_item_data_item ON vault_item_data(item_id);
CREATE INDEX IF NOT EXISTS idx_vault_key_metadata_status ON vault_key_metadata(status);

CREATE INDEX IF NOT EXISTS idx_transactions_reference_hmac
  ON transactions(reference_hmac)
  WHERE reference_hmac IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pending_transactions_reference_hmac
  ON pending_transactions(reference_hmac)
  WHERE reference_hmac IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pending_transactions_status_created
  ON pending_transactions(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_transactions_linked_tx
  ON pending_transactions(linked_transaction_id)
  WHERE linked_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pending_transactions_tx_id
  ON pending_transactions(transaction_id)
  WHERE transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_counterparty_account
  ON transactions(counterparty_account_id)
  WHERE counterparty_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_type_amount_date
  ON transactions(type, amount_paise, local_date);
CREATE INDEX IF NOT EXISTS idx_pending_transactions_match
  ON pending_transactions(status, suggested_type, amount_paise, local_date);

CREATE INDEX IF NOT EXISTS idx_gmail_retry_connection_status
  ON gmail_message_retry_state(connection_id, status);
CREATE INDEX IF NOT EXISTS idx_gmail_retry_connection_eligible
  ON gmail_message_retry_state(connection_id, status, next_eligible_at)
  WHERE next_eligible_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transaction_fingerprints_tx
  ON transaction_fingerprints(transaction_id);
CREATE INDEX IF NOT EXISTS idx_pending_tx_fingerprints_pending
  ON pending_transaction_fingerprints(pending_transaction_id);
`;
