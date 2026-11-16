export const MIGRATION_007_RECURRING_DEPOSITS_AND_ACTIVITY = `
CREATE TABLE IF NOT EXISTS investment_modules (
  module TEXT PRIMARY KEY NOT NULL CHECK (module IN ('fd', 'rd')),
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
  updated_at TEXT NOT NULL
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
  module TEXT NOT NULL CHECK (module IN ('fd', 'rd')),
  investment_id TEXT NOT NULL,
  ref_id TEXT,
  action TEXT NOT NULL CHECK (action IN ('created', 'instalment', 'closed')),
  title TEXT NOT NULL,
  amount_paise INTEGER,
  activity_date TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rd_transactions_rd ON recurring_deposit_transactions(rd_id, local_date);
CREATE INDEX IF NOT EXISTS idx_rd_pending_rd ON recurring_deposit_pending(rd_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_investment_activities_date ON investment_activities(activity_date, created_at);
CREATE INDEX IF NOT EXISTS idx_investment_activities_investment ON investment_activities(investment_id);

INSERT OR IGNORE INTO investment_modules (module, created_at)
  SELECT 'fd', created_at FROM fixed_deposits ORDER BY created_at LIMIT 1;

INSERT INTO investment_activities (id, module, investment_id, ref_id, action, title, amount_paise, activity_date, created_at)
  SELECT lower(hex(randomblob(16))), 'fd', id, NULL, 'created', bank_name, principal_paise, start_date, created_at
  FROM fixed_deposits;

UPDATE app_settings SET key = 'notifications_enabled'
  WHERE key = 'loan_due_notifications_enabled'
    AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key = 'notifications_enabled');
UPDATE app_settings SET key = 'notification_time'
  WHERE key = 'loan_due_reminder_time'
    AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key = 'notification_time');
`;
