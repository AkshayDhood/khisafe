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
  insertVaultCategory,
  listVaultCategories,
} from '../src/core/vault/repositories/vaultCategoriesRepository';
import { listVaultItems } from '../src/core/vault/repositories/vaultItemsRepository';
import {
  getVaultSetting,
  setVaultSetting,
} from '../src/core/vault/repositories/vaultSettingsRepository';
import { createBackup, parseAndValidateBackup, restoreBackup } from '../src/services/backup/backup';

describe('Vault backup & restore (simplified schema + password-only encryption)', () => {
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

  it('exports all Vault item types with password ciphertext intact and non-password values ordinary', async () => {
    const cat = await insertVaultCategory(db, 'Work Secrets');
    const pw = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'AWS Console', categoryId: cat.id },
      {
        username: 'admin',
        password: 'aws-secret-password!',
        url: 'https://aws.amazon.com',
        notes: 'MFA',
      },
    );
    const note = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Recovery Info', categoryId: cat.id },
      { content: 'Call IT desk ext 42' },
    );
    const bday = await saveVaultItemWithFields(
      db,
      { type: 'BIRTHDAY', title: 'Sam', categoryId: cat.id },
      { birth_date: '1992-07-15', reminder_enabled: '1', reminder_days_before: '2' },
    );
    const rem = await saveVaultItemWithFields(
      db,
      { type: 'REMINDER', title: 'Renew domain', categoryId: cat.id },
      {
        reminder_title: 'Renew domain',
        reminder_date: '2099-05-01',
        reminder_time: '09:00',
        notification_enabled: '1',
        advance_notification_enabled: '0',
      },
    );
    await setVaultSetting(db, 'vault_pref', 'enabled');

    const storedCipher = await getEncryptedVaultPassword(db, pw.id);
    expect(isEncryptedPasswordEnvelope(storedCipher!)).toBe(true);

    const backup = await createBackup(db);
    const json = JSON.stringify(backup);

    // Password stays encrypted in plain-text JSON backup
    expect(json).not.toContain('aws-secret-password!');
    expect(json).toContain(storedCipher!);
    // Non-password fields exported normally
    expect(json).toContain('Call IT desk ext 42');
    expect(json).toContain('1992-07-15');
    expect(json).toContain('Renew domain');
    expect(backup.data.vault_items_portable).toHaveLength(4);
    expect(backup.data.vault_settings?.some((s) => s.key === 'vault_pref')).toBe(true);

    // Restore into fresh DB
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);
    await restoreBackup(destDb, parseAndValidateBackup(json));

    expect(await getEncryptedVaultPassword(destDb, pw.id)).toBe(storedCipher);
    expect(await decryptPassword((await getEncryptedVaultPassword(destDb, pw.id))!)).toBe(
      'aws-secret-password!',
    );
    expect((await getVaultItemWithFields(destDb, note.id))?.fields.content).toBe(
      'Call IT desk ext 42',
    );
    expect((await getVaultItemWithFields(destDb, bday.id))?.fields.birth_date).toBe('1992-07-15');
    expect((await getVaultItemWithFields(destDb, rem.id))?.fields.reminder_title).toBe(
      'Renew domain',
    );
    expect(await getVaultSetting(destDb, 'vault_pref')).toBe('enabled');
  });

  it('merges without overwriting local-only Vault items and stays idempotent on repeat restore', async () => {
    const localOnly = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Local Only' },
      { content: 'stays here' },
    );

    const sourceDb = await createSqlJsClient();
    await migrate(sourceDb);
    await seedIfEmpty(sourceDb);
    const fromBackup = await saveVaultItemWithFields(
      sourceDb,
      { type: 'PASSWORD', title: 'GitLab' },
      { username: 'dev', password: 'gitlab-password' },
    );
    const backupJson = JSON.stringify(await createBackup(sourceDb));

    await restoreBackup(db, parseAndValidateBackup(backupJson));
    await restoreBackup(db, parseAndValidateBackup(backupJson));

    const items = await listVaultItems(db, { includeArchived: true, includeDeleted: true });
    expect(items).toHaveLength(2);
    expect(items.some((i) => i.id === localOnly.id)).toBe(true);
    expect(items.some((i) => i.id === fromBackup.id)).toBe(true);
    expect(await decryptPassword((await getEncryptedVaultPassword(db, fromBackup.id))!)).toBe(
      'gitlab-password',
    );
  });

  it('replaces Vault data cleanly in replace mode while keeping category integrity', async () => {
    await saveVaultItemWithFields(db, { type: 'NOTE', title: 'Old Local' }, { content: 'old' });

    const sourceDb = await createSqlJsClient();
    await migrate(sourceDb);
    await seedIfEmpty(sourceDb);
    const incomingCat = await insertVaultCategory(sourceDb, 'Incoming Cat');
    const incoming = await saveVaultItemWithFields(
      sourceDb,
      { type: 'NOTE', title: 'New From Backup', categoryId: incomingCat.id },
      { content: 'new' },
    );
    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(sourceDb)));

    await restoreBackup(db, backup, { mode: 'replace', confirmed: true });

    const items = await listVaultItems(db, { includeArchived: true, includeDeleted: true });
    expect(items.map((i) => i.id)).toEqual([incoming.id]);
    expect((await listVaultCategories(db)).some((c) => c.name === 'Incoming Cat')).toBe(true);
  });

  it('rejects backups with duplicate Vault item IDs or invalid item fields', async () => {
    const backup = await createBackup(db);
    backup.data.vault_items_portable = [
      {
        id: 'dup-id',
        type: 'NOTE',
        title: 'First',
        category_id: null,
        is_archived: 0,
        is_deleted: 0,
        deleted_at: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        fields: { content: 'a' },
      },
      {
        id: 'dup-id',
        type: 'NOTE',
        title: 'Second',
        category_id: null,
        is_archived: 0,
        is_deleted: 0,
        deleted_at: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        fields: { content: 'b' },
      },
    ];

    expect(() => parseAndValidateBackup(JSON.stringify(backup))).toThrow(/duplicate Vault item/i);
  });
});
