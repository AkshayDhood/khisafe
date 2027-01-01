import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { Platform } from 'react-native';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  getEncryptedVaultPassword,
  getVaultItemWithFields,
  saveVaultItemWithFields,
} from '../src/core/vault/services/vaultService';
import {
  decryptPassword,
  isEncryptedPasswordEnvelope,
} from '../src/core/vault/services/passwordCipher';
import {
  getVaultSetting,
  setVaultSetting,
} from '../src/core/vault/repositories/vaultSettingsRepository';
import { listVaultItems } from '../src/core/vault/repositories/vaultItemsRepository';
import { listVaultItemDataForItem } from '../src/core/vault/repositories/vaultItemDataRepository';

describe('Vault Save and Simplified Lifecycle', () => {
  let db: DbClient;
  const originalOs = Platform.OS;

  beforeAll(() => {
    Platform.OS = 'android';
  });

  afterAll(() => {
    Platform.OS = originalOs;
  });

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
  });

  it('saves NOTE items as ordinary values inside SQLCipher without requiring Vault unlock', async () => {
    const item = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Startup Note', categoryId: null },
      { content: 'Startup secret note' },
    );

    expect(item.id).toBeDefined();
    expect(item.title).toBe('Startup Note');

    const items = await listVaultItems(db, {});
    expect(items.some((i) => i.id === item.id)).toBe(true);

    const dataRows = await listVaultItemDataForItem(db, item.id);
    expect(dataRows).toHaveLength(1);
    expect(dataRows[0]?.fieldKey).toBe('content');
    expect(dataRows[0]?.value).toBe('Startup secret note');
  });

  it('encrypts PASSWORD item password field before DB persistence and omits it from general reads', async () => {
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'GitHub Personal Access', categoryId: null },
      { username: 'developer@example.com', password: 'ghp_secretToken2026' },
    );

    const dataRows = await listVaultItemDataForItem(db, item.id);
    const byKey = new Map(dataRows.map((r) => [r.fieldKey, r.value]));
    expect(byKey.get('username')).toBe('developer@example.com');
    expect(isEncryptedPasswordEnvelope(byKey.get('password')!)).toBe(true);
    expect(byKey.get('password')).not.toContain('ghp_secretToken2026');

    const loaded = await getVaultItemWithFields(db, item.id);
    expect(loaded?.fields.username).toBe('developer@example.com');
    expect(loaded?.fields.password).toBeUndefined();

    const encrypted = await getEncryptedVaultPassword(db, item.id);
    expect(await decryptPassword(encrypted!)).toBe('ghp_secretToken2026');
  });

  it('preserves existing password ciphertext when updating metadata with empty password', async () => {
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Email Account', categoryId: null },
      { username: 'a@b.com', password: 'InitialPassword!' },
    );
    const originalCipher = await getEncryptedVaultPassword(db, item.id);

    await saveVaultItemWithFields(
      db,
      { id: item.id, type: 'PASSWORD', title: 'Email Account Renamed', categoryId: null },
      { username: 'a2@b.com', password: '' },
    );

    expect(await getEncryptedVaultPassword(db, item.id)).toBe(originalCipher);
    expect((await getVaultItemWithFields(db, item.id))?.fields.username).toBe('a2@b.com');
  });

  it('rejects creating a new PASSWORD item with an empty password without writing to DB', async () => {
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'PASSWORD', title: 'Empty Password', categoryId: null },
        { username: 'u', password: '' },
      ),
    ).rejects.toThrow(/Password is required/i);

    expect(await listVaultItems(db, {})).toHaveLength(0);
  });

  it('saves BIRTHDAY items with ordinary metadata fields', async () => {
    const birthdayItem = await saveVaultItemWithFields(
      db,
      { type: 'BIRTHDAY', title: 'Alice Birthday', categoryId: null },
      { birth_date: '1995-04-12', reminder_enabled: '1', reminder_days_before: '3' },
    );

    const dataRows = await listVaultItemDataForItem(db, birthdayItem.id);
    expect(dataRows).toHaveLength(3);
    expect(dataRows.map((r) => r.fieldKey).sort()).toEqual([
      'birth_date',
      'reminder_days_before',
      'reminder_enabled',
    ]);

    const loaded = await getVaultItemWithFields(db, birthdayItem.id);
    expect(loaded?.fields).toEqual({
      birth_date: '1995-04-12',
      reminder_enabled: '1',
      reminder_days_before: '3',
    });
  });

  it('persists vault settings independently', async () => {
    await setVaultSetting(db, 'vault_auto_lock_minutes', '5');
    expect(await getVaultSetting(db, 'vault_auto_lock_minutes')).toBe('5');
  });
});
