/**
 * Migration 010: Persist SMS identity on pending and finalized transactions.
 */
export const MIGRATION_010_SMS_FINGERPRINT_DEDUP = `
ALTER TABLE pending_sms_transactions ADD COLUMN sms_reference_hash TEXT;
ALTER TABLE transactions ADD COLUMN sms_fingerprint TEXT;
ALTER TABLE transactions ADD COLUMN sms_reference_hash TEXT;

UPDATE transactions
SET sms_fingerprint = (
  SELECT p.fingerprint
  FROM pending_sms_transactions p
  WHERE p.transaction_id = transactions.id AND p.status = 'confirmed'
  LIMIT 1
)
WHERE EXISTS (
  SELECT 1 FROM pending_sms_transactions p
  WHERE p.transaction_id = transactions.id AND p.status = 'confirmed'
);

UPDATE transactions
SET sms_fingerprint = (
  SELECT SUBSTR(s.key, LENGTH('sms_auto_added_fingerprint:') + 1)
  FROM app_settings s
  WHERE SUBSTR(s.key, 1, LENGTH('sms_auto_added_fingerprint:')) = 'sms_auto_added_fingerprint:'
    AND s.value = transactions.id
  LIMIT 1
)
WHERE sms_fingerprint IS NULL
  AND EXISTS (
    SELECT 1 FROM app_settings s
    WHERE SUBSTR(s.key, 1, LENGTH('sms_auto_added_fingerprint:')) = 'sms_auto_added_fingerprint:'
      AND s.value = transactions.id
  );

CREATE UNIQUE INDEX idx_transactions_sms_fingerprint
  ON transactions(sms_fingerprint)
  WHERE sms_fingerprint IS NOT NULL;
`;
