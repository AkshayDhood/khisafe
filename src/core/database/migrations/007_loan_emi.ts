/**
 * Migration 007: Independent loan history and recurring EMI schedules.
 *
 * Legacy loan-linked transactions are retained for compatibility, but no new
 * loan operation depends on the main transaction ledger.
 */
export const MIGRATION_007_LOAN_EMI = `
CREATE TABLE loan_repayments_007 (
  id TEXT PRIMARY KEY NOT NULL,
  loan_id TEXT NOT NULL REFERENCES loans(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  local_date TEXT NOT NULL,
  account_id TEXT,
  note TEXT,
  transaction_id TEXT,
  emi_entry_id TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO loan_repayments_007 (
  id, loan_id, amount_paise, local_date, account_id, note, transaction_id, created_at
)
SELECT id, loan_id, amount_paise, local_date, account_id, note, transaction_id, created_at
FROM loan_repayments;

DROP TABLE loan_repayments;
ALTER TABLE loan_repayments_007 RENAME TO loan_repayments;

CREATE TABLE IF NOT EXISTS loan_activities (
  id TEXT PRIMARY KEY NOT NULL,
  loan_id TEXT NOT NULL REFERENCES loans(id),
  kind TEXT NOT NULL CHECK (kind IN ('additional_amount')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  local_date TEXT NOT NULL,
  note TEXT,
  account_id TEXT,
  legacy_transaction_id TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO loan_activities (
  id, loan_id, kind, amount_paise, local_date, note, account_id, legacy_transaction_id, created_at
)
SELECT
  id,
  loan_id,
  'additional_amount',
  amount_paise,
  local_date,
  note,
  account_id,
  id,
  created_at
FROM transactions
WHERE loan_id IS NOT NULL
  AND type IN ('loan_given', 'loan_received')
  AND note LIKE 'Additional amount%'
  AND NOT EXISTS (SELECT 1 FROM loan_activities WHERE loan_activities.id = transactions.id);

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

CREATE INDEX IF NOT EXISTS idx_loan_repayments_loan ON loan_repayments(loan_id);
CREATE INDEX IF NOT EXISTS idx_repayments_date ON loan_repayments(local_date);
CREATE INDEX IF NOT EXISTS idx_loan_activities_loan ON loan_activities(loan_id, local_date, created_at);
CREATE INDEX IF NOT EXISTS idx_loan_emi_schedules_due
  ON loan_emi_schedules(is_active, next_due_date);
CREATE INDEX IF NOT EXISTS idx_loan_emi_entries_loan
  ON loan_emi_entries(loan_id, scheduled_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_loan_repayments_emi ON loan_repayments(emi_entry_id);
`;
