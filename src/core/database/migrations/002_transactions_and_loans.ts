/**
 * Migration 002: Transactions, Loans & SMS Processing
 *
 * Defines transaction ledger, loan tracking, and SMS rule tables:
 * - loans
 * - transactions
 * - pending_sms_transactions
 * - custom_sms_rules
 * - loan_repayments
 */
export const MIGRATION_002_TRANSACTIONS_AND_LOANS = `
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

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN (
    'income', 'expense', 'transfer', 'loan_given', 'loan_received',
    'loan_repayment', 'credit_card_payment', 'refund'
  )),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  category_id TEXT REFERENCES categories(id),
  account_id TEXT REFERENCES accounts(id),
  counterparty_account_id TEXT REFERENCES accounts(id),
  payment_method TEXT CHECK (payment_method IN ('cash', 'upi', 'debit_card', 'credit_card', 'bank_transfer', 'other')),
  local_date TEXT NOT NULL,
  note TEXT,
  merchant TEXT,
  loan_id TEXT REFERENCES loans(id),
  linked_transaction_id TEXT REFERENCES transactions(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  local_time TEXT,
  transaction_datetime TEXT
);

CREATE TABLE IF NOT EXISTS pending_sms_transactions (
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
  updated_at TEXT NOT NULL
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

CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(local_date);
CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id);
CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_transactions_loan ON transactions(loan_id);
CREATE INDEX IF NOT EXISTS idx_transactions_linked ON transactions(linked_transaction_id);
CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions(account_id, local_date);
CREATE INDEX IF NOT EXISTS idx_transactions_date_created ON transactions(local_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_datetime ON transactions(transaction_datetime DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pending_sms_status_date ON pending_sms_transactions(status, local_date DESC);
CREATE INDEX IF NOT EXISTS idx_pending_sms_review_order ON pending_sms_transactions(status, local_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_sms_datetime ON pending_sms_transactions(status, transaction_datetime DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_custom_sms_rules_enabled_priority ON custom_sms_rules(is_enabled, priority DESC);

CREATE INDEX IF NOT EXISTS idx_loan_repayments_loan ON loan_repayments(loan_id);
CREATE INDEX IF NOT EXISTS idx_repayments_date ON loan_repayments(local_date);
`;
