/**
 * Migration 003: Loan History & EMI Schedules
 *
 * Final schema for independent loan repayments, loan activities, and recurring
 * EMI schedules/entries:
 * - loan_repayments
 * - loan_activities
 * - loan_emi_schedules
 * - loan_emi_entries
 */
export const MIGRATION_003_LOAN_HISTORY_AND_EMI = `
CREATE TABLE IF NOT EXISTS loan_repayments (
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
CREATE INDEX IF NOT EXISTS idx_loan_repayments_emi ON loan_repayments(emi_entry_id);
CREATE INDEX IF NOT EXISTS idx_loan_activities_loan ON loan_activities(loan_id, local_date, created_at);
CREATE INDEX IF NOT EXISTS idx_loan_emi_schedules_due
  ON loan_emi_schedules(is_active, next_due_date);
CREATE INDEX IF NOT EXISTS idx_loan_emi_entries_loan
  ON loan_emi_entries(loan_id, scheduled_date DESC, created_at DESC);
`;
