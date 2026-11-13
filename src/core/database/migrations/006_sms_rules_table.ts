export const MIGRATION_006_SMS_RULES_TABLE = `
CREATE TABLE IF NOT EXISTS custom_sms_rules (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  keyword TEXT NOT NULL,
  match_type TEXT NOT NULL CHECK (match_type IN ('contains', 'exact', 'starts_with', 'ends_with')),
  category_id TEXT NOT NULL REFERENCES categories(id),
  transaction_type TEXT CHECK (transaction_type IN ('any', 'expense', 'income')),
  priority INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_custom_sms_rules_enabled_priority
  ON custom_sms_rules(is_enabled, priority DESC);
`;
