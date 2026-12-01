export const MIGRATION_008_VAULT_REMINDERS = `
CREATE TABLE vault_items_008 (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('NOTE', 'PASSWORD', 'BIRTHDAY', 'REMINDER')),
  title TEXT NOT NULL,
  category_id TEXT REFERENCES vault_categories(id) ON DELETE SET NULL,
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE vault_item_data_008 (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES vault_items_008(id) ON DELETE CASCADE,
  field_key TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  algorithm TEXT NOT NULL DEFAULT 'AES-256-GCM',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(item_id, field_key)
);

INSERT INTO vault_items_008 (
  id, type, title, category_id, is_archived, is_deleted, deleted_at, created_at, updated_at
)
SELECT id, type, title, category_id, is_archived, is_deleted, deleted_at, created_at, updated_at
FROM vault_items;

INSERT INTO vault_item_data_008 (
  id, item_id, field_key, ciphertext, iv, auth_tag, key_version, algorithm, created_at, updated_at
)
SELECT id, item_id, field_key, ciphertext, iv, auth_tag, key_version, algorithm, created_at, updated_at
FROM vault_item_data;

DROP TABLE vault_item_data;
DROP TABLE vault_items;
ALTER TABLE vault_items_008 RENAME TO vault_items;
ALTER TABLE vault_item_data_008 RENAME TO vault_item_data;

CREATE INDEX IF NOT EXISTS idx_vault_items_type ON vault_items(type);
CREATE INDEX IF NOT EXISTS idx_vault_items_category ON vault_items(category_id);
CREATE INDEX IF NOT EXISTS idx_vault_items_updated ON vault_items(updated_at);
CREATE INDEX IF NOT EXISTS idx_vault_items_active ON vault_items(is_deleted, is_archived, updated_at);
CREATE INDEX IF NOT EXISTS idx_vault_item_data_item ON vault_item_data(item_id);
`;
