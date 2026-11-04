export const MIGRATION_004 = `
CREATE TABLE IF NOT EXISTS pending_sms_transactions (
  id TEXT PRIMARY KEY NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  reference_id TEXT,
  masked_account TEXT,
  suggested_type TEXT NOT NULL CHECK (suggested_type IN ('income', 'expense', 'refund')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  local_date TEXT NOT NULL,
  merchant TEXT,
  payment_method TEXT CHECK (payment_method IN ('cash', 'upi', 'debit_card', 'credit_card', 'bank_transfer', 'other')),
  confidence INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  category_id TEXT REFERENCES categories(id),
  account_id TEXT REFERENCES accounts(id),
  linked_transaction_id TEXT REFERENCES transactions(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed', 'confirmed')),
  transaction_id TEXT REFERENCES transactions(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_sms_status_date
  ON pending_sms_transactions(status, local_date DESC);
`;
