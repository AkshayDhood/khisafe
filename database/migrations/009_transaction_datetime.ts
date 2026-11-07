export const MIGRATION_009 = `
UPDATE transactions
SET transaction_datetime = local_date || 'T' ||
  CASE
    WHEN local_time IS NULL OR local_time = '' THEN '00:00:00'
    WHEN length(local_time) = 5 THEN local_time || ':00'
    ELSE local_time
  END
WHERE transaction_datetime IS NULL;

UPDATE pending_sms_transactions
SET transaction_datetime = local_date || 'T' ||
  CASE
    WHEN local_time IS NULL OR local_time = '' THEN '00:00:00'
    WHEN length(local_time) = 5 THEN local_time || ':00'
    ELSE local_time
  END
WHERE transaction_datetime IS NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_datetime
  ON transactions(transaction_datetime DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_sms_datetime
  ON pending_sms_transactions(status, transaction_datetime DESC, created_at DESC);
`;
