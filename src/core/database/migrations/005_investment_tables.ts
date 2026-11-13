export const MIGRATION_005_INVESTMENT_TABLES = `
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

CREATE INDEX IF NOT EXISTS idx_fixed_deposits_maturity
  ON fixed_deposits(maturity_date, created_at);
`;
