export const MIGRATION_009_MUTUAL_FUNDS = `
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

CREATE INDEX IF NOT EXISTS idx_mf_transactions_mf ON mf_transactions(mf_id, transaction_date);
CREATE INDEX IF NOT EXISTS idx_mf_schedules_mf ON mf_recurring_schedules(mf_id);
CREATE INDEX IF NOT EXISTS idx_mf_pending_mf ON mf_pending_entries(mf_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_mf_valuations_mf ON mf_valuations(mf_id, valuation_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS investment_modules (
  module TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS investment_modules_new (
  module TEXT PRIMARY KEY NOT NULL CHECK (module IN ('fd', 'rd', 'mf')),
  created_at TEXT NOT NULL
);
INSERT OR IGNORE INTO investment_modules_new (module, created_at) SELECT module, created_at FROM investment_modules;
DROP TABLE investment_modules;
ALTER TABLE investment_modules_new RENAME TO investment_modules;

CREATE TABLE IF NOT EXISTS investment_activities (
  id TEXT PRIMARY KEY NOT NULL,
  module TEXT NOT NULL,
  investment_id TEXT NOT NULL,
  ref_id TEXT,
  action TEXT NOT NULL,
  title TEXT NOT NULL,
  amount_paise INTEGER,
  activity_date TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS investment_activities_new (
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
INSERT OR IGNORE INTO investment_activities_new SELECT * FROM investment_activities;
DROP TABLE investment_activities;
ALTER TABLE investment_activities_new RENAME TO investment_activities;
CREATE INDEX IF NOT EXISTS idx_investment_activities_date ON investment_activities(activity_date, created_at);
CREATE INDEX IF NOT EXISTS idx_investment_activities_investment ON investment_activities(investment_id);
`;
