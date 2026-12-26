/**
 * Migration 005: Vault Foundation & Security
 *
 * Final schema for encrypted personal vault storage (including reminders):
 * - vault_categories
 * - vault_items
 * - vault_item_data
 * - vault_key_metadata
 * - vault_settings
 */
export const MIGRATION_005_VAULT = `
CREATE TABLE IF NOT EXISTS vault_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_items (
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

CREATE TABLE IF NOT EXISTS vault_item_data (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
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

CREATE TABLE IF NOT EXISTS vault_key_metadata (
  version INTEGER PRIMARY KEY NOT NULL,
  wrapped_dek TEXT NOT NULL,
  wrapping_algorithm TEXT NOT NULL DEFAULT 'AES-256-GCM',
  wrapping_iv TEXT NOT NULL,
  wrapping_tag TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rotated', 'revoked'))
);

CREATE TABLE IF NOT EXISTS vault_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vault_categories_name ON vault_categories(name);
CREATE INDEX IF NOT EXISTS idx_vault_items_type ON vault_items(type);
CREATE INDEX IF NOT EXISTS idx_vault_items_category ON vault_items(category_id);
CREATE INDEX IF NOT EXISTS idx_vault_items_updated ON vault_items(updated_at);
CREATE INDEX IF NOT EXISTS idx_vault_items_active ON vault_items(is_deleted, is_archived, updated_at);
CREATE INDEX IF NOT EXISTS idx_vault_item_data_item ON vault_item_data(item_id);
CREATE INDEX IF NOT EXISTS idx_vault_key_metadata_status ON vault_key_metadata(status);
`;
