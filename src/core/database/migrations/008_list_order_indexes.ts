export const MIGRATION_008 = `
CREATE INDEX IF NOT EXISTS idx_transactions_date_created
  ON transactions(local_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_sms_review_order
  ON pending_sms_transactions(status, local_date DESC, created_at DESC);
`;
