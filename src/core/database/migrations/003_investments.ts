/**
 * Migration 003: Investments (FD, RD & Mutual Funds)
 *
 * Defines tables and indexes for wealth and investment tracking:
 * - fixed_deposits
 * - investment_modules
 * - recurring_deposits
 * - recurring_deposit_transactions
 * - recurring_deposit_pending
 * - investment_activities
 * - mutual_funds
 * - mf_transactions
 * - mf_recurring_schedules
 * - mf_pending_entries
 * - mf_valuations
 */
export const MIGRATION_003_INVESTMENTS = `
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

CREATE INDEX IF NOT EXISTS idx_fixed_deposits_maturity ON fixed_deposits(maturity_date, created_at);
CREATE INDEX IF NOT EXISTS idx_rd_transactions_rd ON recurring_deposit_transactions(rd_id, local_date);
CREATE INDEX IF NOT EXISTS idx_rd_pending_rd ON recurring_deposit_pending(rd_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_investment_activities_date ON investment_activities(activity_date, created_at);
CREATE INDEX IF NOT EXISTS idx_investment_activities_investment ON investment_activities(investment_id);
CREATE INDEX IF NOT EXISTS idx_mf_transactions_mf ON mf_transactions(mf_id, transaction_date);
CREATE INDEX IF NOT EXISTS idx_mf_schedules_mf ON mf_recurring_schedules(mf_id);
CREATE INDEX IF NOT EXISTS idx_mf_pending_mf ON mf_pending_entries(mf_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_mf_valuations_mf ON mf_valuations(mf_id, valuation_date DESC, created_at DESC);
`;
