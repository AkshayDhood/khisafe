/**
 * Migration 006: SMS Bank Transfer Matching
 *
 * - Adds received_at_ms, reference_hash (SHA-256 of normalized UTR), and institution_code
 *   to pending_sms_transactions (never storing plaintext UTRs).
 * - Creates sms_transfer_candidates for user-confirmed own-account transfer pairing.
 */
export const MIGRATION_006_SMS_TRANSFER_MATCHING = `
ALTER TABLE pending_sms_transactions ADD COLUMN received_at_ms INTEGER;
ALTER TABLE pending_sms_transactions ADD COLUMN reference_hash TEXT;
ALTER TABLE pending_sms_transactions ADD COLUMN institution_code TEXT;

CREATE TABLE IF NOT EXISTS sms_transfer_candidates (
  id TEXT PRIMARY KEY NOT NULL,
  debit_pending_sms_id TEXT NOT NULL REFERENCES pending_sms_transactions(id) ON DELETE CASCADE,
  credit_pending_sms_id TEXT NOT NULL REFERENCES pending_sms_transactions(id) ON DELETE CASCADE,
  source_account_id TEXT NOT NULL REFERENCES accounts(id),
  destination_account_id TEXT NOT NULL REFERENCES accounts(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  utr_status TEXT NOT NULL CHECK (utr_status IN ('matched', 'unverified')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'ambiguous')),
  transfer_transaction_id TEXT REFERENCES transactions(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (debit_pending_sms_id, credit_pending_sms_id)
);

CREATE INDEX IF NOT EXISTS idx_pending_sms_transfer_match
  ON pending_sms_transactions(status, suggested_type, amount_paise, received_at_ms);

CREATE INDEX IF NOT EXISTS idx_sms_transfer_candidates_status
  ON sms_transfer_candidates(status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_transfer_active_debit
  ON sms_transfer_candidates(debit_pending_sms_id)
  WHERE status IN ('pending', 'confirmed');

CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_transfer_active_credit
  ON sms_transfer_candidates(credit_pending_sms_id)
  WHERE status IN ('pending', 'confirmed');
`;
