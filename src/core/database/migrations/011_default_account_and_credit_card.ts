export const MIGRATION_011_DEFAULT_ACCOUNT_AND_CREDIT_CARD = `
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('default_account_id', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('default_credit_card_id', '');

UPDATE app_settings
SET value = COALESCE(
  (
    SELECT id FROM accounts
    WHERE is_archived = 0 AND type = 'bank'
    ORDER BY created_at ASC, id ASC
    LIMIT 1
  ),
  (
    SELECT id FROM accounts
    WHERE is_archived = 0 AND type = 'cash'
    ORDER BY created_at ASC, id ASC
    LIMIT 1
  ),
  ''
)
WHERE key = 'default_account_id'
  AND NOT EXISTS (
    SELECT 1 FROM accounts
    WHERE accounts.id = app_settings.value
      AND accounts.is_archived = 0
      AND accounts.type IN ('bank', 'cash')
  );

UPDATE app_settings
SET value = COALESCE(
  (
    SELECT id FROM accounts
    WHERE is_archived = 0 AND type = 'credit_card'
    ORDER BY created_at ASC, id ASC
    LIMIT 1
  ),
  ''
)
WHERE key = 'default_credit_card_id'
  AND NOT EXISTS (
    SELECT 1 FROM accounts
    WHERE accounts.id = app_settings.value
      AND accounts.is_archived = 0
      AND accounts.type = 'credit_card'
  );
`;
