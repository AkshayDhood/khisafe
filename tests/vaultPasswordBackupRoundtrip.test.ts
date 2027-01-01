import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Platform } from 'react-native';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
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
import { createBackup, restoreBackup } from '../src/services/backup/backup';
import { listVaultItems } from '../src/core/vault/repositories/vaultItemsRepository';

describe('Vault password-only encryption backup & restore round-trip', () => {
  const originalOs = Platform.OS;

  beforeAll(() => {
    Platform.OS = 'android';
  });

  afterAll(() => {
    Platform.OS = originalOs;
  });

  it('exports password ciphertext unchanged in plain-text JSON and restores cleanly to a fresh DB without duplicates', async () => {
    const sourceDb = await createSqlJsClient();
    await migrate(sourceDb);
    await seedIfEmpty(sourceDb);

    const pwItem = await saveVaultItemWithFields(
      sourceDb,
      { type: 'PASSWORD', title: 'GitHub' },
      { username: 'octocat', password: 'ghp_super_secret_token', notes: '2FA on' },
    );
    const noteItem = await saveVaultItemWithFields(
      sourceDb,
      { type: 'NOTE', title: 'Passport Note' },
      { content: 'Renew in 2029' },
    );

    const originalCipher = await getEncryptedVaultPassword(sourceDb, pwItem.id);
    expect(isEncryptedPasswordEnvelope(originalCipher!)).toBe(true);

    // Export plain-text JSON backup — password stays encrypted verbatim
    const payload = await createBackup(sourceDb);
    const json = JSON.stringify(payload);
    expect(json).not.toContain('ghp_super_secret_token');
    expect(json).toContain(originalCipher!);
    expect(json).toContain('Renew in 2029');

    // Restore into a completely fresh database
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);

    const parsed = JSON.parse(json);
    await restoreBackup(destDb, parsed);

    // Password ciphertext preserved bit-for-bit without re-encryption
    const restoredCipher = await getEncryptedVaultPassword(destDb, pwItem.id);
    expect(restoredCipher).toBe(originalCipher);
    expect(await decryptPassword(restoredCipher!)).toBe('ghp_super_secret_token');

    // Non-password fields intact and ordinary
    const restoredNote = await getVaultItemWithFields(destDb, noteItem.id);
    expect(restoredNote?.fields.content).toBe('Renew in 2029');

    // Restoring the same backup again does not duplicate Vault items
    await restoreBackup(destDb, parsed);
    expect(await listVaultItems(destDb, { includeArchived: true, includeDeleted: true })).toHaveLength(
      2,
    );
  });
});
