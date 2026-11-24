import type { DbClient } from '../../database/connection/adapter';
import { nowIso } from '../../../shared/utils/dates';
import type { VaultSettingRow } from '../types';
import { validateVaultSettingKey } from '../validation/vaultValidation';

export async function getVaultSetting(db: DbClient, key: string): Promise<string | null> {
  const row = await db.get<VaultSettingRow>('SELECT * FROM vault_settings WHERE key = ?', [key]);
  return row?.value ?? null;
}

export async function setVaultSetting(db: DbClient, key: string, value: string): Promise<void> {
  const validKey = validateVaultSettingKey(key);
  const timestamp = nowIso();

  await db.run(
    `
    INSERT INTO vault_settings (key, value, created_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `,
    [validKey, value, timestamp, timestamp],
  );
}

export async function getAllVaultSettings(db: DbClient): Promise<Record<string, string>> {
  const rows = await db.all<VaultSettingRow>('SELECT key, value FROM vault_settings');
  const result: Record<string, string> = {};
  for (const row of rows) {
    result[row.key] = row.value;
  }
  return result;
}

export async function deleteVaultSetting(db: DbClient, key: string): Promise<void> {
  await db.run('DELETE FROM vault_settings WHERE key = ?', [key]);
}
