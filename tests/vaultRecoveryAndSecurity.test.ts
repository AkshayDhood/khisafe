import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import React from 'react';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { skipBankAccountOnboarding } from '../src/features/onboarding/services/bankOnboardingService';
import {
  createTransaction,
  listAccounts,
  listCategories,
  listTransactions,
} from '../src/core/database/repositories';
import {
  VaultError,
  classifyVaultError,
  clearDecryptedVaultCache,
  ensureVaultKeyInitialized,
  ensureVaultUnlocked,
  generateSafeFreshVaultKeyMetadata,
  getActiveVaultKeyMetadata,
  getDecryptedVaultCache,
  getDecryptedVaultCacheSize,
  getVaultItemWithDecryptedFields,
  getVaultRecoveryInfo,
  getVaultSessionState,
  insertVaultCategory,
  insertVaultKeyMetadata,
  isVaultRecoveryRequired,
  isVaultResetInProgress,
  isVaultUnlocked,
  listAllVaultKeyMetadata,
  listVaultCategories,
  listVaultItems,
  lockVault,
  resetVaultCipherDriver,
  resetVaultExplicitly,
  resetVaultSessionState,
  saveVaultItemWithFields,
  setVaultCipherDriver,
  setVaultSetting,
  unlockVault,
  updateVaultKeyStatus,
} from '../src/core/vault';
import * as vaultBarrel from '../src/core/vault';
import * as notifyModule from '../src/core/database/initialization/notify';
import { executeRetryVaultUnlock } from '../src/core/security/hooks/useBiometricLock';
import {
  listVaultItemDataForItem,
  countVaultItemDataRows,
} from '../src/core/vault/repositories/vaultItemDataRepository';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION_V1,
  PostCommitCleanupError,
  createBackup,
  hasLegacyDeviceBoundVaultItems,
  hasPortableVaultItems,
  isRecoveryRestoreInProgress,
  parseAndValidateBackup,
  restoreBackup,
  restorePortableBackupWithVaultReset,
} from '../src/services/backup/backup';
import { softwareResetVault, softwareVaultDriver } from './mocks/softwareVaultCipher';
import { createHookHarness } from './setup/hookTestRunner';
import VaultHomeScreen from '../src/features/vault/screens/VaultHomeScreen';
import { LIGHT, makeStyles } from '../src/shared/theme/makeStyles';

jest.mock('expo-constants', () => ({
  expoConfig: {
    extra: {
      appEnv: 'production',
    },
  },
}));

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: {
    NONE: 0,
    SECRET: 1,
    BIOMETRIC: 2,
  },
  getEnrolledLevelAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    back: jest.fn(),
    canGoBack: () => true,
  }),
  useRoute: () => ({ name: 'index' }),
  useLocalSearchParams: () => ({}),
  useIsFocused: () => true,
  usePathname: () => '/',
  useFocusEffect: jest.fn(),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => true),
}));

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));

function collectText(node: unknown): string[] {
  if (typeof node === 'string' || typeof node === 'number') {
    return [String(node)];
  }
  if (Array.isArray(node)) {
    return node.flatMap(collectText);
  }
  if (React.isValidElement(node)) {
    const props = node.props as { children?: unknown; label?: string };
    const own = typeof props.label === 'string' ? [props.label] : [];
    return [...own, ...collectText(props.children)];
  }
  return [];
}

function makeNativeError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

describe('C2 Vault Key Invalidation, Security Upgrade & Recovery Flow', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await skipBankAccountOnboarding(db);
    softwareResetVault();
    resetVaultCipherDriver();
    setVaultCipherDriver(softwareVaultDriver);
    resetVaultSessionState('not_initialized');
  });

  afterEach(() => {
    softwareResetVault();
    resetVaultCipherDriver();
    setVaultCipherDriver(softwareVaultDriver);
    resetVaultSessionState('not_initialized');
    jest.restoreAllMocks();
  });

  it('does not repopulate the decrypted cache when a pre-lock decrypt finishes after unlock', async () => {
    await unlockVault(db, { fromAuthentication: true });
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Private', categoryId: null },
      { password: 'secret' },
    );
    clearDecryptedVaultCache();
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const decryptStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    setVaultCipherDriver({
      ...softwareVaultDriver,
      decryptVaultField: async (...args) => {
        const plaintext = await softwareVaultDriver.decryptVaultField(...args);
        started();
        await gate;
        return plaintext;
      },
    });

    const oldRead = getVaultItemWithDecryptedFields(db, item.id);
    await decryptStarted;
    await lockVault();
    await unlockVault(db, { fromAuthentication: true });
    release();
    await expect(oldRead).rejects.toThrow('Vault was locked while loading sensitive item data.');
    expect(getDecryptedVaultCache(item.id)).toBeUndefined();
    setVaultCipherDriver(softwareVaultDriver);
    expect((await getVaultItemWithDecryptedFields(db, item.id))?.fields.password).toBe('secret');
  });

  it('does not restore the unlocked session from a stale native status after recovery', async () => {
    await unlockVault(db, { fromAuthentication: true });
    let release!: (unlocked: boolean) => void;
    let started!: () => void;
    const loading = new Promise<void>((resolve) => {
      started = resolve;
    });
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: () => {
        started();
        return new Promise<boolean>((resolve) => {
          release = resolve;
        });
      },
    });
    const checking = ensureVaultUnlocked(db);
    await loading;
    const failure = new VaultError('VAULT_KEY_INVALIDATED', 'key_invalidated', 'Invalid', {
      recoveryRequired: true,
    });
    resetVaultSessionState('recovery_required', failure.toRecoveryInfo());
    release(true);
    expect(await checking).toBe(false);
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_KEY_INVALIDATED');
  });

  it('does not retry a stale locked status after a newer unlock succeeds', async () => {
    await unlockVault(db, { fromAuthentication: true });
    let release!: (unlocked: boolean) => void;
    let started!: () => void;
    const loading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const unwrap = jest
      .fn(softwareVaultDriver.unlockVaultCrypto)
      .mockImplementationOnce(softwareVaultDriver.unlockVaultCrypto)
      .mockImplementationOnce(async () => {
        throw new VaultError('VAULT_KEY_INVALIDATED', 'key_invalidated', 'Stale retry', {
          recoveryRequired: true,
        });
      });
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: () => {
        started();
        return new Promise<boolean>((resolve) => {
          release = resolve;
        });
      },
      unlockVaultCrypto: unwrap,
    });
    const staleCheck = ensureVaultUnlocked(db);
    await loading;
    expect(await unlockVault(db, { fromAuthentication: true })).toBe(true);
    release(false);
    expect(await staleCheck).toBe(true);
    expect(unwrap).toHaveBeenCalledTimes(1);
    expect(getVaultSessionState()).toBe('unlocked');
  });

  it('does not cache plaintext when a pre-lock save finishes after lock', async () => {
    await unlockVault(db, { fromAuthentication: true });
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const encryptionStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    setVaultCipherDriver({
      ...softwareVaultDriver,
      encryptVaultField: async (...args) => {
        const ciphertext = await softwareVaultDriver.encryptVaultField(...args);
        started();
        await gate;
        return ciphertext;
      },
    });

    const saving = saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Private', categoryId: null },
      { content: 'secret' },
    );
    await encryptionStarted;
    await lockVault();
    release();
    const item = await saving;
    expect(getDecryptedVaultCache(item.id)).toBeUndefined();
  });

  it('1. classifies temporary VAULT_NOT_AUTHENTICATED as retryable auth_required and preserves data', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Bank Login', categoryId: null },
      { username: 'alice', password: 'secret-value' },
    );
    await lockVault();

    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      unlockVaultCrypto: async () => {
        throw makeNativeError(
          'VAULT_NOT_AUTHENTICATED',
          'User authentication required to unlock Vault key',
        );
      },
    });

    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow(
      'User authentication required',
    );
    expect(getVaultSessionState()).toBe('auth_required');
    expect(isVaultRecoveryRequired()).toBe(false);
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_NOT_AUTHENTICATED');
    expect(getVaultRecoveryInfo()?.retryable).toBe(true);
    expect((await listVaultItems(db, {})).length).toBe(1);
    expect(await countVaultItemDataRows(db)).toBe(2);

    // Retry succeeds cleanly once auth resumes
    setVaultCipherDriver(softwareVaultDriver);
    expect(await unlockVault(db, { fromAuthentication: true })).toBe(true);
    expect(getVaultSessionState()).toBe('unlocked');
    expect(getVaultRecoveryInfo()).toBeNull();
    const decrypted = await getVaultItemWithDecryptedFields(db, saved.id);
    expect(decrypted?.fields.password).toBe('secret-value');
  });

  it('2. transitions VAULT_KEY_INVALIDATED to recovery_required and preserves encrypted records without replacement', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Private Seed', categoryId: null },
      { content: 'twelve secret words' },
    );
    await lockVault();

    const generateSpy = jest.fn(softwareVaultDriver.generateVaultKeyMetadata);
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      generateVaultKeyMetadata: generateSpy,
      unlockVaultCrypto: async () => {
        throw makeNativeError(
          'VAULT_KEY_INVALIDATED',
          'Vault Keystore key was invalidated by biometric change',
        );
      },
    });

    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow(
      'invalidated by biometric change',
    );
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(isVaultRecoveryRequired()).toBe(true);
    expect(getVaultRecoveryInfo()?.kind).toBe('key_invalidated');
    expect(getVaultRecoveryInfo()?.retryable).toBe(false);
    expect(generateSpy).not.toHaveBeenCalled();

    // Encrypted SQLite data and active metadata remain intact
    expect((await listVaultItemDataForItem(db, saved.id)).length).toBe(1);
    expect((await getActiveVaultKeyMetadata(db))?.version).toBe(1);
    expect(getDecryptedVaultCacheSize()).toBe(0);
  });

  it('3. distinguishes VAULT_SECURITY_UPGRADE_REQUIRED and preserves existing encrypted records', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Tax Pin', categoryId: null },
      { content: '9911' },
    );
    await lockVault();

    const deleteSpy = jest.fn(async () => true);
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      deleteVaultKekAlias: deleteSpy,
      unlockVaultCrypto: async () => {
        throw makeNativeError(
          'VAULT_SECURITY_UPGRADE_REQUIRED',
          'Vault Key Encryption Key was created without authentication, but device security is now active. Re-keying is required.',
        );
      },
    });

    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow(
      'Re-keying is required',
    );
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_SECURITY_UPGRADE_REQUIRED');
    expect(getVaultRecoveryInfo()?.kind).toBe('security_upgrade_required');
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(await countVaultItemDataRows(db)).toBe(1);
  });

  it('4. classifies VAULT_KEY_MISSING and VAULT_WRAPPED_KEY_CORRUPT as recovery_required', () => {
    const missing = classifyVaultError(
      makeNativeError(
        'VAULT_KEY_MISSING',
        'Vault Key Encryption Key is missing from Android Keystore',
      ),
    );
    expect(missing.code).toBe('VAULT_KEY_MISSING');
    expect(missing.kind).toBe('key_missing');
    expect(missing.recoveryRequired).toBe(true);

    const corrupt = classifyVaultError(
      makeNativeError('VAULT_WRAPPED_KEY_CORRUPT', 'Failed to authenticate wrapped Vault DEK'),
    );
    expect(corrupt.code).toBe('VAULT_WRAPPED_KEY_CORRUPT');
    expect(corrupt.kind).toBe('wrapped_key_corrupt');
    expect(corrupt.recoveryRequired).toBe(true);
  });

  it('5. does not confuse per-item VAULT_DECRYPT_FAILED with Vault-wide key invalidation or reset data', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Tampered Field', categoryId: null },
      { content: 'secret' },
    );
    await db.run(
      `UPDATE vault_item_data SET auth_tag = 'AAAAAAAAAAAAAAAAAAAAAA==' WHERE item_id = ?`,
      [saved.id],
    );
    clearDecryptedVaultCache();

    const info = classifyVaultError(
      makeNativeError(
        'VAULT_DECRYPT_FAILED',
        'Vault field authentication tag check failed. Ciphertext corrupted or tampered.',
      ),
    );
    expect(info.recoveryRequired).toBe(false);
    expect(info.kind).toBe('decrypt_failed');

    await expect(getVaultItemWithDecryptedFields(db, saved.id)).rejects.toThrow();
    expect(getVaultSessionState()).toBe('unlocked');
    expect(isVaultRecoveryRequired()).toBe(false);
    expect((await listVaultItemDataForItem(db, saved.id)).length).toBe(1);
  });

  it('6. enters recovery_required without overwriting DEK when encrypted data exists but vault_key_metadata is missing or inactive/unsupported', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Orphaned Ciphertext', categoryId: null },
      { content: 'still here' },
    );
    await lockVault();

    // Case A: key metadata deleted while vault_item_data still has encrypted rows
    await db.run('DELETE FROM vault_key_metadata');

    await expect(ensureVaultKeyInitialized(db)).rejects.toThrow(VaultError);
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_KEY_METADATA_MISSING');
    expect((await listAllVaultKeyMetadata(db)).length).toBe(0);
    expect((await listVaultItemDataForItem(db, saved.id)).length).toBe(1);

    // Case B: rotated/revoked metadata only (no active key)
    await insertVaultKeyMetadata(db, {
      version: 1,
      wrappedDek: 'abc',
      wrappingAlgorithm: 'AES-256-GCM',
      wrappingIv: 'iv123',
      wrappingTag: 'tag123',
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'rotated',
    });
    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow(VaultError);
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_KEY_METADATA_INVALID');

    // Case C: unsupported algorithm in active metadata
    await updateVaultKeyStatus(db, 1, 'active');
    await db.run(
      "UPDATE vault_key_metadata SET wrapping_algorithm = 'UNKNOWN-ALGO' WHERE version = 1",
    );
    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow(VaultError);
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_KEY_UNSUPPORTED');
  });

  it('7. resolves orphaned Keystore alias safely when DB is empty and NEVER deletes alias when DB has encrypted data', async () => {
    // 7a. Empty DB with orphaned incompatible KEK alias -> replaces alias cleanly and succeeds
    let firstAttempt = true;
    let aliasDeleted = false;
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      generateVaultKeyMetadata: async (version = 1) => {
        if (firstAttempt) {
          firstAttempt = false;
          throw makeNativeError(
            'VAULT_SECURITY_UPGRADE_REQUIRED',
            'Vault Key Encryption Key was created without authentication',
          );
        }
        return softwareVaultDriver.generateVaultKeyMetadata(version);
      },
      deleteVaultKekAlias: async () => {
        aliasDeleted = true;
        return softwareVaultDriver.deleteVaultKekAlias!();
      },
    });

    const freshMeta = await generateSafeFreshVaultKeyMetadata(db, 1);
    expect(aliasDeleted).toBe(true);
    expect(freshMeta.version).toBe(1);

    // 7b. Non-empty DB must NEVER delete Keystore alias via generateSafeFreshVaultKeyMetadata
    await insertVaultKeyMetadata(db, freshMeta);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Keep Me', categoryId: null },
      { content: 'protected' },
    );

    const deleteSpy = jest.fn(async () => true);
    setVaultCipherDriver({
      ...softwareVaultDriver,
      deleteVaultKekAlias: deleteSpy,
    });

    await expect(generateSafeFreshVaultKeyMetadata(db, 1)).rejects.toThrow(VaultError);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('8. Case A V2 backup restore succeeds cleanly after resolving an orphaned unauthenticated Keystore alias', async () => {
    await ensureVaultKeyInitialized(db);
    await insertVaultCategory(db, 'Keys');
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Portable Secret', categoryId: null },
      { content: 'recovered cleanly' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    // Simulate fresh empty destination DB where prior failed attempt left orphaned unauthenticated KEK alias
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);
    softwareResetVault();
    resetVaultSessionState('not_initialized');

    let orphanedAliasPresent = true;
    let deletedOrphan = false;
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      generateVaultKeyMetadata: async (version = 1) => {
        if (orphanedAliasPresent) {
          throw makeNativeError(
            'VAULT_SECURITY_UPGRADE_REQUIRED',
            'Vault Key Encryption Key was created without authentication',
          );
        }
        return softwareVaultDriver.generateVaultKeyMetadata(version);
      },
      deleteVaultKekAlias: async () => {
        orphanedAliasPresent = false;
        deletedOrphan = true;
        return true;
      },
    });

    await restoreBackup(destDb, v2Backup);
    expect(deletedOrphan).toBe(true);
    const restoredItems = await listVaultItems(destDb, {});
    expect(restoredItems.length).toBe(1);
    const decrypted = await getVaultItemWithDecryptedFields(destDb, restoredItems[0]!.id);
    expect(decrypted?.fields.content).toBe('recovered cleanly');
  });

  it('9. Recovery Option 1: rejects V1 legacy backup and unconfirmed reset, and restores valid V2 portable backup over invalidated Vault when confirmed', async () => {
    // Prepare V2 portable backup from source state
    await ensureVaultKeyInitialized(db);
    const account = (await listAccounts(db))[0]!;
    const category = (await listCategories(db, 'expense'))[0]!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 4200,
      accountId: account.id,
      categoryId: category.id,
      paymentMethod: 'upi',
      localDate: '2026-11-20',
      note: 'Coffee',
    });
    const sourceItem = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Portal', categoryId: null },
      { username: 'user@khisafe', password: 'portable-v2-password' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    // Add a newer local unrecoverable item, then simulate permanent KEK invalidation
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Local Unrecoverable', categoryId: null },
      { content: 'lost secret' },
    );
    await lockVault();
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      unlockVaultCrypto: async () => {
        throw makeNativeError('VAULT_KEY_INVALIDATED', 'Key invalidated');
      },
    });
    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow();
    expect(isVaultRecoveryRequired()).toBe(true);

    // Non-portable V1 backup must be rejected without wiping destination
    const legacyV1Backup = parseAndValidateBackup(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION_V1,
        schemaVersion: 11,
        exportedAt: '2026-11-20T00:00:00.000Z',
        data: {
          ...v2Backup.data,
          vault_items_portable: undefined,
          vault_items: [
            {
              id: sourceItem.id,
              type: 'PASSWORD',
              title: 'Portal',
              category_id: null,
              is_archived: 0,
              is_deleted: 0,
              deleted_at: null,
              created_at: '2026-11-20T00:00:00.000Z',
              updated_at: '2026-11-20T00:00:00.000Z',
            },
          ],
        },
      }),
    );
    expect(hasPortableVaultItems(legacyV1Backup)).toBe(false);
    expect(hasLegacyDeviceBoundVaultItems(legacyV1Backup)).toBe(true);

    await expect(
      restorePortableBackupWithVaultReset(db, legacyV1Backup, { confirmed: true }),
    ).rejects.toThrow('portable Vault data');
    expect((await listVaultItems(db, {})).length).toBe(2);

    // Unconfirmed V2 reset-restore must reject cleanly
    await expect(
      restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: false }),
    ).rejects.toThrow('Explicit confirmation is required');
    expect((await listVaultItems(db, {})).length).toBe(2);

    // Normal restoreBackup also refuses Case C without explicit recovery flow
    await expect(restoreBackup(db, v2Backup)).rejects.toThrow(
      'Vault recovery or authentication required',
    );

    // Confirmed recovery restore resets invalidated Vault key/data and restores V2 portable backup cleanly
    setVaultCipherDriver(softwareVaultDriver);
    await restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true });

    expect(getVaultSessionState()).toBe('unlocked');
    expect(isVaultRecoveryRequired()).toBe(false);
    const itemsAfter = await listVaultItems(db, {});
    expect(itemsAfter.map((i) => i.title)).toEqual(['Portal']);
    const restoredSecret = await getVaultItemWithDecryptedFields(db, sourceItem.id);
    expect(restoredSecret?.fields.password).toBe('portable-v2-password');
    expect((await listTransactions(db)).some((t) => t.note === 'Coffee')).toBe(true);
  });

  it('10. Recovery Option 2: explicit Reset Vault deletes only Vault items/keys and keeps all finance data untouched', async () => {
    const account = (await listAccounts(db))[0]!;
    const category = (await listCategories(db, 'income'))[0]!;
    await createTransaction(db, {
      type: 'income',
      amountPaise: 250000,
      accountId: account.id,
      categoryId: category.id,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-22',
      note: 'Finance Salary Kept',
    });

    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Secret Note To Reset', categoryId: null },
      { content: 'wipe me' },
    );
    await setVaultSetting(db, 'vault_auto_lock_minutes', '5');
    await lockVault();

    // Require explicit confirmation
    await expect(resetVaultExplicitly(db, { confirmed: false })).rejects.toThrow(
      'Explicit user confirmation is required',
    );
    expect(await countVaultItemDataRows(db)).toBe(1);

    // Track deletion order: Keystore alias deleted only after SQLite Vault tables are verified empty
    let deletedKekAfterEmptyDb = false;
    setVaultCipherDriver({
      ...softwareVaultDriver,
      deleteVaultKekAlias: async () => {
        const remainingData = await countVaultItemDataRows(db);
        const remainingItems = await listVaultItems(db, {});
        const remainingMeta = await listAllVaultKeyMetadata(db);
        expect(remainingData).toBe(0);
        expect(remainingItems.length).toBe(0);
        expect(remainingMeta.length).toBe(0);
        deletedKekAfterEmptyDb = true;
        return softwareVaultDriver.deleteVaultKekAlias!();
      },
    });

    await resetVaultExplicitly(db, { confirmed: true });

    expect(deletedKekAfterEmptyDb).toBe(true);
    expect(getVaultSessionState()).toBe('not_initialized');
    expect(getVaultRecoveryInfo()).toBeNull();
    expect(getDecryptedVaultCacheSize()).toBe(0);
    expect(await countVaultItemDataRows(db)).toBe(0);
    expect((await listVaultItems(db, {})).length).toBe(0);
    expect((await listAllVaultKeyMetadata(db)).length).toBe(0);
    expect((await listVaultCategories(db)).length).toBeGreaterThanOrEqual(0);

    // Finance data completely intact
    const txns = await listTransactions(db);
    expect(txns.some((t) => t.note === 'Finance Salary Kept')).toBe(true);

    // Vault can initialize a fresh key cleanly after reset
    setVaultCipherDriver(softwareVaultDriver);
    await unlockVault(db, { fromAuthentication: true });
    const postResetItem = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Fresh Start', categoryId: null },
      { content: 'new key' },
    );
    expect((await getVaultItemWithDecryptedFields(db, postResetItem.id))?.fields.content).toBe(
      'new key',
    );
  });

  it('11. finance-only backup restore succeeds even while Vault is in recovery_required state', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Vault Preserved', categoryId: null },
      { content: 'vault secret' },
    );
    await lockVault();
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      unlockVaultCrypto: async () => {
        throw makeNativeError('VAULT_KEY_INVALIDATED', 'Key invalidated');
      },
    });
    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow();
    expect(isVaultRecoveryRequired()).toBe(true);

    // Prepare a finance-only V1 backup
    const financeDb = await createSqlJsClient();
    await migrate(financeDb);
    await seedIfEmpty(financeDb);
    const acc = (await listAccounts(financeDb))[0]!;
    const cat = (await listCategories(financeDb, 'income'))[0]!;
    await createTransaction(financeDb, {
      type: 'income',
      amountPaise: 9900,
      accountId: acc.id,
      categoryId: cat.id,
      paymentMethod: acc.type === 'cash' ? 'cash' : 'upi',
      localDate: '2026-11-23',
      note: 'Finance Only Backup Tx',
    });
    const baseV2 = await createBackup(financeDb);
    const financeOnlyBackup = parseAndValidateBackup(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION_V1,
        schemaVersion: baseV2.schemaVersion,
        exportedAt: baseV2.exportedAt,
        data: {
          ...baseV2.data,
          vault_items_portable: undefined,
          vault_categories: undefined,
          vault_items: undefined,
          vault_item_data: undefined,
          vault_key_metadata: undefined,
          vault_settings: undefined,
        },
      }),
    );

    await restoreBackup(db, financeOnlyBackup);
    const txns = await listTransactions(db);
    expect(txns.some((t) => t.note === 'Finance Only Backup Tx')).toBe(true);
    // Preserved Vault item remains untouched
    expect((await listVaultItemDataForItem(db, saved.id)).length).toBe(1);
    expect(getDecryptedVaultCache(saved.id)).toBeUndefined();
  });

  it('12. VaultHomeScreen renders distinct recovery UI, auth retry UI, and non-destructive decrypt banner without exposing secrets', () => {
    const styles = makeStyles(LIGHT);
    const onRestore = jest.fn();
    const onReset = jest.fn();
    const onRetry = jest.fn();

    const baseProps = {
      items: [
        {
          id: 'item-1',
          type: 'PASSWORD' as const,
          title: 'Secret Account',
          categoryId: null,
          createdAt: '2026-11-20T00:00:00.000Z',
          updatedAt: '2026-11-20T00:00:00.000Z',
        },
      ],
      categories: [],
      loading: false,
      styles,
      colors: LIGHT,
      onOpenFinance: jest.fn(),
      onOpenSettings: jest.fn(),
      onAddItem: jest.fn(),
      onEditItem: jest.fn(),
      onDeleteItem: jest.fn(),
      onRetryUnlock: onRetry,
      onRestoreFromBackup: onRestore,
      onResetVault: onReset,
    };

    // Permanent invalidation recovery screen
    const harness = createHookHarness(VaultHomeScreen, {
      ...baseProps,
      unlocked: false,
      recoveryInfo: {
        code: 'VAULT_KEY_INVALIDATED',
        kind: 'key_invalidated',
        recoveryRequired: true,
        retryable: false,
        message: 'Key invalidated',
      },
    });
    const invalidTree = harness.current;
    const invalidText = collectText(invalidTree).join('').replace(/\s+/g, ' ');
    expect(invalidText).toContain('Vault key permanently invalidated');
    expect(invalidText).toContain('Restore from backup');
    expect(invalidText).toContain('Reset Vault');
    expect(invalidText).toContain('1 encrypted Vault item remain preserved');

    // Temporary authentication required screen
    const authTree = harness.rerender({
      ...baseProps,
      unlocked: false,
      recoveryInfo: {
        code: 'VAULT_NOT_AUTHENTICATED',
        kind: 'auth_required',
        recoveryRequired: false,
        retryable: true,
        message: 'Authenticate to unlock Vault.',
      },
    });
    const authText = collectText(authTree).join(' | ');
    expect(authText).toContain('Vault authentication required');
    expect(authText).toContain('Unlock Vault');
    expect(authText).not.toContain('Reset Vault');

    // Per-item VAULT_DECRYPT_FAILED keeps item list usable with warning banner
    const decryptTree = harness.rerender({
      ...baseProps,
      unlocked: true,
      recoveryInfo: null,
      decryptFailureCount: 1,
      items: [
        {
          ...baseProps.items[0]!,
          decryptError: 'Vault field authentication tag check failed.',
        },
      ],
    });
    const decryptText = collectText(decryptTree).join('').replace(/\s+/g, ' ');
    expect(decryptText).toContain('1 item could not be decrypted');
    expect(decryptText).toContain('Unable to decrypt stored fields');
    expect(decryptText).not.toContain('Restore from backup');

    // Busy state disables recovery buttons
    const busyTree = harness.rerender({
      ...baseProps,
      unlocked: false,
      recoveryBusy: true,
      recoveryInfo: {
        code: 'VAULT_KEY_INVALIDATED',
        kind: 'key_invalidated',
        recoveryRequired: true,
        retryable: false,
        message: 'Key invalidated',
      },
    });
    const busyText = collectText(busyTree).join(' | ');
    expect(busyText).toContain('Restoring Vault…');
    expect(busyText).toContain('Resetting Vault…');
  });

  it('13. reset failure after SQLite commit (alias deletion error) rejects without claiming success and cleans in-flight guard', async () => {
    const account = (await listAccounts(db))[0]!;
    const category = (await listCategories(db, 'income'))[0]!;
    await createTransaction(db, {
      type: 'income',
      amountPaise: 51000,
      accountId: account.id,
      categoryId: category.id,
      paymentMethod: 'upi',
      localDate: '2026-11-24',
      note: 'Finance Kept Across Reset Fail',
    });

    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Item Before Reset', categoryId: null },
      { content: 'secret' },
    );

    setVaultCipherDriver({
      ...softwareVaultDriver,
      deleteVaultKekAlias: async () => {
        throw new Error('Keystore delete entry failure');
      },
    });

    await expect(resetVaultExplicitly(db, { confirmed: true })).rejects.toThrow(
      'Keystore delete entry failure',
    );
    expect(isVaultResetInProgress()).toBe(false);
    // SQLite Vault tables were committed as empty; finance untouched
    expect(await countVaultItemDataRows(db)).toBe(0);
    expect((await listVaultItems(db, {})).length).toBe(0);
    expect((await listAllVaultKeyMetadata(db)).length).toBe(0);
    expect(
      (await listTransactions(db)).some((t) => t.note === 'Finance Kept Across Reset Fail'),
    ).toBe(true);

    // Retry reset succeeds once Keystore delete succeeds
    setVaultCipherDriver(softwareVaultDriver);
    await resetVaultExplicitly(db, { confirmed: true });
    expect(getVaultSessionState()).toBe('not_initialized');
  });

  it('14. SQLite transaction failure during reset rolls back Vault tables and never deletes Keystore alias', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Rollback Preserved', categoryId: null },
      { content: 'still safe' },
    );

    const deleteSpy = jest.fn(async () => true);
    setVaultCipherDriver({
      ...softwareVaultDriver,
      deleteVaultKekAlias: deleteSpy,
    });

    // Trigger failure inside reset transaction after first DELETE executes
    await db.run(`
      CREATE TRIGGER fail_vault_key_delete
      BEFORE DELETE ON vault_key_metadata
      BEGIN
        SELECT RAISE(ABORT, 'Injected SQLite reset failure');
      END;
    `);

    await expect(resetVaultExplicitly(db, { confirmed: true })).rejects.toThrow(
      'Injected SQLite reset failure',
    );
    expect(isVaultResetInProgress()).toBe(false);
    expect(deleteSpy).not.toHaveBeenCalled();

    // Transaction rolled back: all Vault items, data, and key metadata remain intact
    expect((await listVaultItems(db, {})).map((i) => i.title)).toEqual(['Rollback Preserved']);
    expect(await countVaultItemDataRows(db)).toBe(1);
    expect((await listAllVaultKeyMetadata(db)).length).toBe(1);

    await db.run('DROP TRIGGER fail_vault_key_delete');
  });

  it('15. portable recovery failure during key generation preserves finance data and retries with same backup', async () => {
    await ensureVaultKeyInitialized(db);
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'expense'))[0]!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 1200,
      accountId: acc.id,
      categoryId: cat.id,
      paymentMethod: acc.type === 'cash' ? 'cash' : 'upi',
      localDate: '2026-11-24',
      note: 'Existing Finance Row',
    });
    const backupItem = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Recovered Site', categoryId: null },
      { username: 'u', password: 'p-key-gen-retry' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    setVaultCipherDriver({
      ...softwareVaultDriver,
      generateVaultKeyMetadata: async () => {
        throw makeNativeError('VAULT_NOT_AUTHENTICATED', 'Auth required for KEK wrap');
      },
    });

    await expect(
      restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true }),
    ).rejects.toThrow('Auth required for KEK wrap');
    expect(isRecoveryRestoreInProgress()).toBe(false);
    expect((await listTransactions(db)).some((t) => t.note === 'Existing Finance Row')).toBe(true);

    // Retrying with the exact same backup succeeds cleanly
    setVaultCipherDriver(softwareVaultDriver);
    await restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true });
    expect((await getVaultItemWithDecryptedFields(db, backupItem.id))?.fields.password).toBe(
      'p-key-gen-retry',
    );
  });

  it('16. portable recovery failure during field encryption writes no partial Vault rows, locks session, and retries cleanly', async () => {
    await ensureVaultKeyInitialized(db);
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'expense'))[0]!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 2400,
      accountId: acc.id,
      categoryId: cat.id,
      paymentMethod: acc.type === 'cash' ? 'cash' : 'upi',
      localDate: '2026-11-24',
      note: 'Finance Intact Encrypt Fail',
    });
    const item1 = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Note One', categoryId: null },
      { content: 'alpha' },
    );
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Note Two', categoryId: null },
      { content: 'beta' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    let encryptCalls = 0;
    setVaultCipherDriver({
      ...softwareVaultDriver,
      encryptVaultField: async (id, key, plaintext) => {
        encryptCalls += 1;
        if (encryptCalls === 2) {
          throw new Error('Injected encryption error');
        }
        return softwareVaultDriver.encryptVaultField(id, key, plaintext);
      },
    });

    await expect(
      restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true }),
    ).rejects.toThrow('Vault restore aborted while encrypting imported fields');
    expect(isRecoveryRestoreInProgress()).toBe(false);
    expect(await isVaultUnlocked()).toBe(false);
    expect((await listVaultItems(db, {})).length).toBe(0);
    expect(await countVaultItemDataRows(db)).toBe(0);
    expect((await listAllVaultKeyMetadata(db)).length).toBe(0);
    expect((await listTransactions(db)).some((t) => t.note === 'Finance Intact Encrypt Fail')).toBe(
      true,
    );

    // Retry with the same external backup succeeds cleanly
    setVaultCipherDriver(softwareVaultDriver);
    await restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true });
    expect((await listVaultItems(db, {})).length).toBe(2);
    expect((await getVaultItemWithDecryptedFields(db, item1.id))?.fields.content).toBe('alpha');
  });

  it('17. portable recovery failure during SQLite persistence rolls back finance/Vault and retries with same backup', async () => {
    await ensureVaultKeyInitialized(db);
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'income'))[0]!;
    await createTransaction(db, {
      type: 'income',
      amountPaise: 3300,
      accountId: acc.id,
      categoryId: cat.id,
      paymentMethod: 'upi',
      localDate: '2026-11-24',
      note: 'Pre-Failure Finance Row',
    });
    const backupItem = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Persisted Note', categoryId: null },
      { content: 'must survive retry' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    // Mutate only finance in backup payload to verify pre-failure finance preservation on rollback
    v2Backup.data.transactions.push({
      id: 'extra-tx-after-reset',
      type: 'expense',
      amount_paise: 100,
      category_id: cat.id,
      account_id: acc.id,
      counterparty_account_id: null,
      payment_method: 'cash',
      local_date: '2026-11-25',
      local_time: null,
      note: 'Should Roll Back',
      merchant: null,
      loan_id: null,
      linked_transaction_id: null,
      sms_fingerprint: null,
      sms_reference_hash: null,
      source_fingerprint: null,
      reference_hmac: null,
      dedupe_key: null,
      created_at: '2026-11-25T00:00:00.000Z',
      updated_at: '2026-11-25T00:00:00.000Z',
    });

    await db.run(`
      CREATE TRIGGER fail_vault_item_insert
      BEFORE INSERT ON vault_items
      BEGIN
        SELECT RAISE(ABORT, 'Injected SQLite restore write failure');
      END;
    `);

    await expect(
      restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true }),
    ).rejects.toThrow('Injected SQLite restore write failure');
    expect(isRecoveryRestoreInProgress()).toBe(false);
    expect(await isVaultUnlocked()).toBe(false);
    // Transaction rolled back: no partial Vault rows and original finance row remains
    expect((await listVaultItems(db, {})).length).toBe(0);
    expect((await listAllVaultKeyMetadata(db)).length).toBe(0);
    const txNotes = (await listTransactions(db)).map((t) => t.note);
    expect(txNotes).toContain('Pre-Failure Finance Row');
    expect(txNotes).not.toContain('Should Roll Back');

    // Remove injected DB trigger and retry with the same backup
    await db.run('DROP TRIGGER fail_vault_item_insert');
    await restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true });
    expect((await getVaultItemWithDecryptedFields(db, backupItem.id))?.fields.content).toBe(
      'must survive retry',
    );
  });

  it('18. post-commit cleanup failure throws PostCommitCleanupError (committed=true) without falsely claiming DB rollback', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Post Commit Item', categoryId: null },
      { content: 'committed secret' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    jest
      .spyOn(notifyModule, 'notifyDataChanged')
      .mockRejectedValueOnce(new Error('Notification dispatch unavailable'));

    let caught: unknown = null;
    try {
      await restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PostCommitCleanupError);
    expect((caught as PostCommitCleanupError).committed).toBe(true);
    expect(isRecoveryRestoreInProgress()).toBe(false);
    // Database restore & Vault unlock really committed despite post-commit cleanup error
    expect(getVaultSessionState()).toBe('unlocked');
    expect((await getVaultItemWithDecryptedFields(db, saved.id))?.fields.content).toBe(
      'committed secret',
    );
  });

  it('19. retryVaultUnlock triggers authentication when locked===false and locked===true without generating DEKs', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Auth Retry Secret', categoryId: null },
      { username: 'u', password: 'retry-auth-password' },
    );
    await lockVault();

    const generateSpy = jest.fn(softwareVaultDriver.generateVaultKeyMetadata);
    setVaultCipherDriver({
      ...softwareVaultDriver,
      generateVaultKeyMetadata: generateSpy,
    });

    const authFailureInfo = {
      code: 'VAULT_NOT_AUTHENTICATED' as const,
      kind: 'auth_required' as const,
      recoveryRequired: false,
      retryable: true,
      message: 'Authentication required',
    };

    // 19a. locked === false, user cancels auth prompt -> no DEK generated, data preserved
    const unlockWithAuthCancelled = jest.fn(async () => false);
    const unlockSessionSpy = jest.fn(async () => true);
    const onResolved = jest.fn(async () => undefined);
    const onFailure = jest.fn();

    const resCancelled = await executeRetryVaultUnlock({
      locked: false,
      recoveryInfo: authFailureInfo,
      unlockWithAuth: unlockWithAuthCancelled,
      unlockVaultSession: unlockSessionSpy,
      openDb: async () => db,
      onResolved,
      onFailure,
    });
    expect(resCancelled).toBe(false);
    expect(unlockWithAuthCancelled).toHaveBeenCalledTimes(1);
    expect(unlockSessionSpy).not.toHaveBeenCalled();
    expect(generateSpy).not.toHaveBeenCalled();
    expect(await countVaultItemDataRows(db)).toBe(2);

    // 19b. locked === false, auth succeeds and unlocks Vault cleanly
    const unlockWithAuthSucceeded = jest.fn(async () => {
      await unlockVault(db, { fromAuthentication: true });
      return true;
    });
    const resUnlockedOpen = await executeRetryVaultUnlock({
      locked: false,
      recoveryInfo: authFailureInfo,
      unlockWithAuth: unlockWithAuthSucceeded,
      unlockVaultSession: unlockSessionSpy,
      openDb: async () => db,
      onResolved,
      onFailure,
    });
    expect(resUnlockedOpen).toBe(true);
    expect(unlockWithAuthSucceeded).toHaveBeenCalledTimes(1);
    expect(unlockSessionSpy).not.toHaveBeenCalled(); // Avoids duplicate unlock/prompt
    expect(generateSpy).not.toHaveBeenCalled();
    expect((await getVaultItemWithDecryptedFields(db, saved.id))?.fields.password).toBe(
      'retry-auth-password',
    );

    // 19c. locked === true, auth succeeds once and unlocks Vault
    await lockVault();
    const unlockWithAuthLocked = jest.fn(async () => {
      await unlockVault(db, { fromAuthentication: true });
      return true;
    });
    const resUnlockedLocked = await executeRetryVaultUnlock({
      locked: true,
      recoveryInfo: authFailureInfo,
      unlockWithAuth: unlockWithAuthLocked,
      unlockVaultSession: unlockSessionSpy,
      openDb: async () => db,
      onResolved,
      onFailure,
    });
    expect(resUnlockedLocked).toBe(true);
    expect(unlockWithAuthLocked).toHaveBeenCalledTimes(1);
    expect(unlockSessionSpy).not.toHaveBeenCalled();
    expect(generateSpy).not.toHaveBeenCalled();
  });

  it('20. concurrent reset/recovery invocations are guarded, do not race with saves, and release guards', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Concurrent Reset Target', categoryId: null },
      { content: 'v1' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    let deleteCalls = 0;
    let releaseResetGate!: () => void;
    const resetGate = new Promise<void>((resolve) => {
      releaseResetGate = resolve;
    });

    setVaultCipherDriver({
      ...softwareVaultDriver,
      deleteVaultKekAlias: async () => {
        deleteCalls += 1;
        await resetGate;
        return softwareVaultDriver.deleteVaultKekAlias!();
      },
    });

    const p1 = resetVaultExplicitly(db, { confirmed: true });
    const p2 = resetVaultExplicitly(db, { confirmed: true });
    // Concurrent save during reset must fail closed instead of racing
    await new Promise((r) => setTimeout(r, 15));
    expect(isVaultResetInProgress()).toBe(true);
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Blocked Save', categoryId: null },
        { content: 'nope' },
      ),
    ).rejects.toThrow('Vault reset is in progress.');

    releaseResetGate();
    await Promise.all([p1, p2]);
    expect(deleteCalls).toBe(1);
    expect(isVaultResetInProgress()).toBe(false);

    // Concurrent portable recovery restore rejects the second call while first is running
    let releaseBackupGate!: () => void;
    const backupGate = new Promise<void>((resolve) => {
      releaseBackupGate = resolve;
    });
    setVaultCipherDriver({
      ...softwareVaultDriver,
      generateVaultKeyMetadata: async (version = 1) => {
        await backupGate;
        return softwareVaultDriver.generateVaultKeyMetadata(version);
      },
    });

    const r1 = restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true });
    await new Promise((r) => setTimeout(r, 15));
    expect(isRecoveryRestoreInProgress()).toBe(true);
    await expect(
      restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true }),
    ).rejects.toThrow('Vault recovery restore is already in progress.');

    releaseBackupGate();
    await r1;
    expect(isRecoveryRestoreInProgress()).toBe(false);
  });

  it('21. malformed active key metadata with empty wrappedDek enters recovery_required without DEK replacement', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Valid Encrypted Data', categoryId: null },
      { content: 'keep ciphertext' },
    );
    await lockVault();

    await db.run("UPDATE vault_key_metadata SET wrapped_dek = '' WHERE version = 1");

    const generateSpy = jest.fn(softwareVaultDriver.generateVaultKeyMetadata);
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      generateVaultKeyMetadata: generateSpy,
    });

    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow(VaultError);
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_KEY_METADATA_INVALID');
    expect(generateSpy).not.toHaveBeenCalled();
    expect((await listVaultItemDataForItem(db, saved.id)).length).toBe(1);
  });

  it('22. VAULT_KEY_MISSING and VAULT_WRAPPED_KEY_CORRUPT enter recovery_required through actual unlockVault() path', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Protected Item', categoryId: null },
      { content: 'ciphertext intact' },
    );
    await lockVault();

    // 22a. VAULT_KEY_MISSING via unlockVault()
    const generateSpy = jest.fn(softwareVaultDriver.generateVaultKeyMetadata);
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      generateVaultKeyMetadata: generateSpy,
      unlockVaultCrypto: async () => {
        throw makeNativeError(
          'VAULT_KEY_MISSING',
          'Vault Key Encryption Key is missing from Android Keystore',
        );
      },
    });

    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow(
      'missing from Android Keystore',
    );
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_KEY_MISSING');
    expect(getVaultRecoveryInfo()?.kind).toBe('key_missing');
    expect(generateSpy).not.toHaveBeenCalled();

    // 22b. VAULT_WRAPPED_KEY_CORRUPT via unlockVault()
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      generateVaultKeyMetadata: generateSpy,
      unlockVaultCrypto: async () => {
        throw makeNativeError(
          'VAULT_WRAPPED_KEY_CORRUPT',
          'Failed to authenticate wrapped Vault DEK',
        );
      },
    });

    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow(
      'authenticate wrapped Vault DEK',
    );
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(getVaultRecoveryInfo()?.code).toBe('VAULT_WRAPPED_KEY_CORRUPT');
    expect(getVaultRecoveryInfo()?.kind).toBe('wrapped_key_corrupt');
    expect(generateSpy).not.toHaveBeenCalled();
    expect((await listVaultItemDataForItem(db, saved.id)).length).toBe(1);
  });

  it('23. deleteVaultKekAlias is not publicly exported from core/vault and cannot run while key metadata or encrypted data exists', async () => {
    // Public barrel restriction check
    expect((vaultBarrel as Record<string, unknown>).deleteVaultKekAlias).toBeUndefined();

    // Only key metadata exists (0 encrypted item_data) -> deleteVaultKekAlias must NOT run
    await ensureVaultKeyInitialized(db);
    expect(await countVaultItemDataRows(db)).toBe(0);
    const deleteSpy = jest.fn(async () => true);
    setVaultCipherDriver({
      ...softwareVaultDriver,
      deleteVaultKekAlias: deleteSpy,
    });
    await expect(generateSafeFreshVaultKeyMetadata(db, 1)).rejects.toThrow(VaultError);
    expect(deleteSpy).not.toHaveBeenCalled();

    // Only encrypted item_data exists (0 key metadata) -> deleteVaultKekAlias must NOT run
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Only Ciphertext', categoryId: null },
      { content: 'keep' },
    );
    await db.run('DELETE FROM vault_key_metadata');
    await expect(generateSafeFreshVaultKeyMetadata(db, 1)).rejects.toThrow(VaultError);
    expect(deleteSpy).not.toHaveBeenCalled();
  });
});
