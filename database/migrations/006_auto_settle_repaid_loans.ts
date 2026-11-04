export const MIGRATION_006 = `
UPDATE loans
SET is_settled = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE is_settled = 0
  AND principal_paise <= COALESCE(
    (SELECT SUM(amount_paise) FROM loan_repayments WHERE loan_id = loans.id),
    0
  );
`;
