export const MIGRATION_002_TRANSACTION_TABLES = `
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

CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(local_date);
CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id);
CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_transactions_loan ON transactions(loan_id);
CREATE INDEX IF NOT EXISTS idx_transactions_linked ON transactions(linked_transaction_id);
CREATE INDEX IF NOT EXISTS idx_transactions_account_date
  ON transactions(account_id, local_date);
CREATE INDEX IF NOT EXISTS idx_transactions_date_created
  ON transactions(local_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_datetime
  ON transactions(transaction_datetime DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pending_sms_status_date
  ON pending_sms_transactions(status, local_date DESC);
CREATE INDEX IF NOT EXISTS idx_pending_sms_review_order
  ON pending_sms_transactions(status, local_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_sms_datetime
  ON pending_sms_transactions(status, transaction_datetime DESC, created_at DESC);
`;
