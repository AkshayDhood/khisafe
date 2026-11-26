/**
 * Migration 005: Individual Bank Accounts Foundation
 *
 * - Adds optional bank metadata columns to accounts:
 *   - institution_code (stable normalized identifier e.g. HDFC, SBI, ICICI, AXIS)
 *   - institution_name (display name of the bank)
 *   - last_four_digits (optional 4-digit account suffix)
 * - Adds non-unique index on accounts(institution_code)
 * - Marks existing installations as having completed bank-account onboarding
 * - Migrates default_expense_account_id / default_income_account_id into shared default_account_id
 *   with deterministic precedence:
 *     1. default_expense_account_id (if referencing an existing active account)
 *     2. default_income_account_id (if referencing an existing active account)
 *     3. '' (unset, if neither is valid)
 */
export const MIGRATION_005_INDIVIDUAL_BANK_ACCOUNTS = `
ALTER TABLE accounts ADD COLUMN institution_code TEXT;
ALTER TABLE accounts ADD COLUMN institution_name TEXT;
ALTER TABLE accounts ADD COLUMN last_four_digits TEXT;

CREATE INDEX IF NOT EXISTS idx_accounts_institution_code ON accounts(institution_code);

INSERT INTO app_settings (key, value)
SELECT 'bank_account_onboarding_completed', '1'
WHERE (
  EXISTS (SELECT 1 FROM accounts)
  OR EXISTS (SELECT 1 FROM categories)
  OR EXISTS (SELECT 1 FROM transactions)
)
AND NOT EXISTS (
  SELECT 1 FROM app_settings WHERE key = 'bank_account_onboarding_completed'
);

INSERT INTO app_settings (key, value)
SELECT
  'default_account_id',
  COALESCE(
    (
      SELECT a.id
      FROM app_settings s
      JOIN accounts a ON a.id = s.value
      WHERE s.key = 'default_expense_account_id'
        AND s.value <> ''
        AND a.is_archived = 0
      LIMIT 1
    ),
    (
      SELECT a.id
      FROM app_settings s
      JOIN accounts a ON a.id = s.value
      WHERE s.key = 'default_income_account_id'
        AND s.value <> ''
        AND a.is_archived = 0
      LIMIT 1
    ),
    ''
  )
WHERE NOT EXISTS (
  SELECT 1 FROM app_settings WHERE key = 'default_account_id'
);
`;
