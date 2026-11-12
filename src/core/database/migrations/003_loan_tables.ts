export const MIGRATION_003_LOAN_TABLES = `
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
  account_id TEXT NOT NULL REFERENCES accounts(id),
  note TEXT,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_loan_repayments_loan ON loan_repayments(loan_id);
CREATE INDEX IF NOT EXISTS idx_repayments_date ON loan_repayments(local_date);
`;
