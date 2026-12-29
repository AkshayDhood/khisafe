/**
 * Migration 001: Core Finance Foundation
 *
 * Final schema for core finance tables and recurring transaction structures:
 * - accounts (including bank institution metadata and last four digits)
 * - categories
 * - app_settings
 * - monthly_budgets
 * - recurring_transactions
 */
export const MIGRATION_001_CORE_FINANCE = `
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

CREATE INDEX IF NOT EXISTS idx_accounts_institution_code ON accounts(institution_code);
CREATE INDEX IF NOT EXISTS idx_budgets_month ON monthly_budgets(year_month);
CREATE INDEX IF NOT EXISTS idx_recurring_due ON recurring_transactions(is_active, next_due_date);
`;
