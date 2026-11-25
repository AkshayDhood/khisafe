import { beforeEach, describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import {
  getVaultSessionState,
  isVaultExplicitlyLocked,
  isVaultSessionUnlocked,
  lockVault,
  resetVaultSessionState,
  unlockVault,
} from '../src/core/vault/services/vaultKeyService';
import {
  getVaultItemWithDecryptedFields,
  saveVaultItemWithFields,
} from '../src/core/vault/services/vaultService';
import {
  isVaultUnlocked,
  resetVaultCipherDriver,
  setVaultCipherDriver,
  type VaultCipherDriver,
} from '../src/core/vault/crypto/vaultCipher';
import { getActiveVaultKeyMetadata } from '../src/core/vault/repositories/vaultKeyMetadataRepository';
import {
  softwareDecryptVaultPayload,
  softwareEncryptVaultPayload,
  softwareGenerateVaultKey,
  softwareGetVaultKeyStatus,
  softwareLockVault,
  softwareResetVault,
  softwareUnlockVault,
} from './mocks/softwareVaultCipher';
import { listVaultItemDataForItem } from '../src/core/vault/repositories/vaultItemDataRepository';

describe('Vault Save Failure Root-Cause Reproduction & Verification', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    softwareResetVault();
    resetVaultSessionState('auth_required');
  });

  it('1. reproduces the exact original failure when raw SQL receives undefined createdAt', async () => {
    // Under the original code, native KhisafeAuthModule returned a map without createdAt.
    // When passed to the database INSERT without fallback, SQLite threw a binding/constraint error.
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);

    const brokenInsert = async () => {
      await db.run(
        `INSERT INTO vault_key_metadata (
          version, wrapped_dek, wrapping_algorithm, wrapping_iv, wrapping_tag, created_at, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          1,
          'wrapped_dek_base64',
          'AES-256-GCM',
          'iv_base64',
          'tag_base64',
          undefined as any,
          'active',
        ],
      );
    };

    let insertError: any = null;
    try {
      await brokenInsert();
    } catch (err: any) {
      insertError = err;
    }
    expect(insertError).toBeDefined();
    expect(String(insertError)).toContain('Wrong API use');

    // Because startup unlock swallowed this error, the session state remained 'explicitly_locked'
    expect(isVaultExplicitlyLocked()).toBe(true);

    // Any attempt to save sensitive vault item data failed with the exact reported error
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Test Note', categoryId: null },
        { content: 'Secret Content' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');
  });

  it('2. verifies complete end-to-end production sequence with native-shaped driver', async () => {
    // 1. Fresh application launch: Native-shaped driver where native generateVaultKey
    // produces an Android Arguments map without createdAt
    let nativeAuthenticated = false;
    let nativeDekLoaded = false;

    const androidContractDriver: VaultCipherDriver = {
      isVaultUnlocked: async () => nativeDekLoaded,
      generateVaultKeyMetadata: async (version = 1) => {
        const full = softwareGenerateVaultKey(version);
        nativeDekLoaded = true;
        // Native Android returns map with version, wrappedDek, wrappingAlgorithm, wrappingIv, wrappingTag, status
        // and optionally createdAt
        return {
          version: full.version,
          wrappedDek: full.wrappedDek,
          wrappingAlgorithm: full.wrappingAlgorithm,
          wrappingIv: full.wrappingIv,
          wrappingTag: full.wrappingTag,
          status: full.status,
          // Test missing createdAt from native payload to ensure defense-in-depth handling
        } as any;
      },
      unlockVaultCrypto: async (metadata) => {
        if (!nativeAuthenticated) {
          throw new Error('User authentication required to unlock Vault key');
        }
        const success = softwareUnlockVault(metadata);
        nativeDekLoaded = success;
        return success;
      },
      lockVaultCrypto: async () => {
        softwareLockVault();
        nativeDekLoaded = false;
        nativeAuthenticated = false;
      },
      encryptVaultField: async (itemId, fieldKey, plaintext) => {
        if (!nativeDekLoaded) {
          throw new Error('Vault is locked. Cannot encrypt payload.');
        }
        return softwareEncryptVaultPayload(itemId, fieldKey, plaintext);
      },
      decryptVaultField: async (itemId, fieldKey, payload) => {
        if (!nativeDekLoaded) {
          throw new Error('Vault is locked. Cannot decrypt payload.');
        }
        return softwareDecryptVaultPayload(itemId, fieldKey, payload);
      },
      getVaultKeyStatus: async () => softwareGetVaultKeyStatus(),
    };

    setVaultCipherDriver(androidContractDriver);

    // Step 1: Startup lock sets state to explicitly_locked
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(getVaultSessionState()).toBe('explicitly_locked');
    expect(await isVaultUnlocked()).toBe(false);

    // Attempt to save while locked must fail closed
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Early Note', categoryId: null },
        { content: 'Should Fail' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');

    // Step 2 & 3: Biometric authentication completes successfully
    nativeAuthenticated = true;

    // Step 4: Native DEK loading and unlockVault
    const unlocked = await unlockVault(db, { fromAuthentication: true });
    expect(unlocked).toBe(true);

    // Step 5: TypeScript session state becomes unlocked and native DEK is active
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(isVaultSessionUnlocked()).toBe(true);
    expect(getVaultSessionState()).toBe('unlocked');
    expect(await isVaultUnlocked()).toBe(true);

    // Verify key metadata exists in SQLite with valid created_at
    const activeMetadata = await getActiveVaultKeyMetadata(db);
    expect(activeMetadata).not.toBeNull();
    expect(activeMetadata?.createdAt).toBeDefined();
    expect(typeof activeMetadata?.createdAt).toBe('string');
    expect(activeMetadata?.createdAt.length).toBeGreaterThan(0);

    // Step 6: Create a Secure Note
    const savedItem = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Top Secret Plans', categoryId: null },
      { content: 'Nuclear launch codes 12345' },
    );
    expect(savedItem.id).toBeDefined();
    expect(savedItem.title).toBe('Top Secret Plans');

    // Step 7 & 8: Verify ciphertext persisted to SQLite
    const dataRows = await listVaultItemDataForItem(db, savedItem.id);
    expect(dataRows.length).toBe(1);
    expect(dataRows[0].fieldKey).toBe('content');
    expect(dataRows[0].ciphertext).toBeDefined();
    expect(dataRows[0].ciphertext).not.toContain('Nuclear launch codes');

    // Step 9 & 10: Retrieve saved item and decrypt successfully
    const decrypted = await getVaultItemWithDecryptedFields(db, savedItem.id);
    expect(decrypted).not.toBeNull();
    expect(decrypted?.fields.content).toBe('Nuclear launch codes 12345');

    // Step 11: Explicitly lock the Vault
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(await isVaultUnlocked()).toBe(false);
    expect(getVaultSessionState()).toBe('explicitly_locked');

    // Step 12: Verify save and read are rejected while locked
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Locked Note', categoryId: null },
        { content: 'Cannot Save' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');

    await expect(getVaultItemWithDecryptedFields(db, savedItem.id)).rejects.toThrow(
      'Vault is locked. Cannot decrypt sensitive item data.',
    );

    // Step 13: Authenticate again
    nativeAuthenticated = true;
    const reUnlocked = await unlockVault(db, { fromAuthentication: true });
    expect(reUnlocked).toBe(true);
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(await isVaultUnlocked()).toBe(true);

    // Step 14: Verify save and read work again
    const readAfterReauth = await getVaultItemWithDecryptedFields(db, savedItem.id);
    expect(readAfterReauth?.fields.content).toBe('Nuclear launch codes 12345');

    const secondSaved = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Bank Account', categoryId: null },
      { username: 'user1', password: 'password999' },
    );
    expect(secondSaved.id).toBeDefined();
    const secondDecrypted = await getVaultItemWithDecryptedFields(db, secondSaved.id);
    expect(secondDecrypted?.fields.password).toBe('password999');

    resetVaultCipherDriver();
  });

  it('3. verifies saveVaultItemWithFields automatically unwraps DEK if not explicitly locked but activeDek was not yet loaded', async () => {
    let nativeDekLoaded = false;
    const nativeAuthenticated = true;

    const testDriver: VaultCipherDriver = {
      isVaultUnlocked: async () => nativeDekLoaded,
      generateVaultKeyMetadata: async (version = 1) => {
        const full = softwareGenerateVaultKey(version);
        nativeDekLoaded = true;
        return full;
      },
      unlockVaultCrypto: async (metadata) => {
        if (!nativeAuthenticated) throw new Error('Auth required');
        const success = softwareUnlockVault(metadata);
        nativeDekLoaded = success;
        return success;
      },
      lockVaultCrypto: async () => {
        softwareLockVault();
        nativeDekLoaded = false;
      },
      encryptVaultField: async (itemId, fieldKey, plaintext) => {
        if (!nativeDekLoaded) throw new Error('Vault is locked. Cannot encrypt payload.');
        return softwareEncryptVaultPayload(itemId, fieldKey, plaintext);
      },
      decryptVaultField: async (itemId, fieldKey, payload) => {
        if (!nativeDekLoaded) throw new Error('Vault is locked. Cannot decrypt payload.');
        return softwareDecryptVaultPayload(itemId, fieldKey, payload);
      },
      getVaultKeyStatus: async () => softwareGetVaultKeyStatus(),
    };

    setVaultCipherDriver(testDriver);

    // Initial state: not explicitly locked, but nativeDekLoaded is false (e.g. freshly mounted Vault screen)
    resetVaultSessionState('auth_required');
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(await isVaultUnlocked()).toBe(false);

    // Calling saveVaultItemWithFields when not explicitly locked must lazily unlock and successfully save
    const item = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Lazy Unlocked Note', categoryId: null },
      { content: 'Lazy Secret' },
    );

    expect(item.id).toBeDefined();
    expect(await isVaultUnlocked()).toBe(true);
    expect(getVaultSessionState()).toBe('unlocked');

    // And reading it back should succeed
    const decrypted = await getVaultItemWithDecryptedFields(db, item.id);
    expect(decrypted?.fields.content).toBe('Lazy Secret');

    resetVaultCipherDriver();
  });
});
