export const MIGRATION_002 = `
CREATE INDEX IF NOT EXISTS idx_transactions_linked ON transactions(linked_transaction_id);
CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions(account_id, local_date);
CREATE INDEX IF NOT EXISTS idx_recurring_due ON recurring_transactions(is_active, next_due_date);
CREATE INDEX IF NOT EXISTS idx_repayments_date ON loan_repayments(local_date);
`;
