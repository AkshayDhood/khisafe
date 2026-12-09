/**
 * Migration 012: Generalize SMS review into shared pending transactions.
 *
 * Existing SMS fingerprints remain unchanged. The generic deduplication key
 * preserves legacy SMS duplicate protection without deriving HMACs from old hashes.
 */
export const MIGRATION_012_PENDING_TRANSACTIONS = `
CREATE TABLE pending_transactions_012 (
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
  updated_at TEXT NOT NULL,
  institution_code TEXT,
  sms_reference_hash TEXT,
  source TEXT NOT NULL DEFAULT 'sms' CHECK (source IN ('sms', 'email')),
  reference_hmac TEXT,
  dedupe_key TEXT
);

INSERT INTO pending_transactions_012 (
  id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
  local_date, local_time, transaction_datetime, merchant, payment_method, confidence,
  category_id, account_id, counterparty_account_id, linked_transaction_id, status,
  transaction_id, created_at, updated_at, institution_code, sms_reference_hash,
  source, reference_hmac, dedupe_key
)
SELECT
  id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
  local_date, local_time, transaction_datetime, merchant, payment_method, confidence,
  category_id, account_id, counterparty_account_id, linked_transaction_id, status,
  transaction_id, created_at, updated_at, institution_code, sms_reference_hash,
  'sms', NULL, 'legacy:' || fingerprint
FROM pending_sms_transactions;

DROP TABLE pending_sms_transactions;
ALTER TABLE pending_transactions_012 RENAME TO pending_transactions;

CREATE INDEX idx_pending_transactions_status_date
  ON pending_transactions(status, local_date DESC);
CREATE INDEX idx_pending_transactions_review_order
  ON pending_transactions(status, local_date DESC, created_at DESC);
CREATE INDEX idx_pending_transactions_datetime
  ON pending_transactions(status, transaction_datetime DESC, created_at DESC);
CREATE INDEX idx_pending_transactions_source
  ON pending_transactions(source, status, created_at DESC);
CREATE UNIQUE INDEX idx_pending_transactions_dedupe_key
  ON pending_transactions(dedupe_key)
  WHERE dedupe_key IS NOT NULL;

ALTER TABLE transactions ADD COLUMN source_fingerprint TEXT;
ALTER TABLE transactions ADD COLUMN reference_hmac TEXT;
ALTER TABLE transactions ADD COLUMN dedupe_key TEXT;

UPDATE transactions
SET source_fingerprint = sms_fingerprint,
    dedupe_key = 'legacy:' || sms_fingerprint
WHERE sms_fingerprint IS NOT NULL;

CREATE UNIQUE INDEX idx_transactions_source_fingerprint
  ON transactions(source_fingerprint)
  WHERE source_fingerprint IS NOT NULL;
CREATE UNIQUE INDEX idx_transactions_dedupe_key
  ON transactions(dedupe_key)
  WHERE dedupe_key IS NOT NULL;
`;
