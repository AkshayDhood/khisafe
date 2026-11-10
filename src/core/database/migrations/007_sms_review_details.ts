export const MIGRATION_007 = `
DROP TABLE IF EXISTS pending_sms_transactions_v7;

CREATE TABLE pending_sms_transactions_v7 (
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

INSERT INTO pending_sms_transactions_v7 (
  id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
  local_date, local_time, transaction_datetime, merchant, payment_method, confidence, category_id, account_id,
  counterparty_account_id, linked_transaction_id, status, transaction_id, created_at, updated_at
)
SELECT id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
       local_date, local_time, transaction_datetime, merchant, payment_method, confidence, category_id, account_id,
       counterparty_account_id, linked_transaction_id, status, transaction_id, created_at, updated_at
FROM pending_sms_transactions;

DROP TABLE pending_sms_transactions;
ALTER TABLE pending_sms_transactions_v7 RENAME TO pending_sms_transactions;
CREATE INDEX idx_pending_sms_status_date
  ON pending_sms_transactions(status, local_date DESC);
`;
