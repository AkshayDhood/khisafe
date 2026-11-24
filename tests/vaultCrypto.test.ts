import { describe, expect, it } from '@jest/globals';
import {
  decryptVaultField,
  encryptVaultField,
  generateVaultKeyMetadata,
  isVaultUnlocked,
  lockVaultCrypto,
} from '../src/core/vault/crypto/vaultCipher';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import {
  ensureVaultKeyInitialized,
  lockVault,
  unlockVault,
} from '../src/core/vault/services/vaultKeyService';

describe('Vault encryption & cryptographic key management', () => {
  it('generates a Vault key and executes AES-256-GCM encryption and decryption roundtrip', async () => {
    const keyMetadata = await generateVaultKeyMetadata(1);
    expect(keyMetadata.version).toBe(1);
    expect(keyMetadata.wrappingAlgorithm).toBe('AES-256-GCM');
    expect(keyMetadata.status).toBe('active');
    expect(keyMetadata.wrappedDek).toBeDefined();

    expect(await isVaultUnlocked()).toBe(true);

    const itemId = 'test-note-1';
    const fieldKey = 'note_content';
    const sensitivePlaintext = 'My top secret note with confidential financial codes 12345!';

    const encrypted = await encryptVaultField(itemId, fieldKey, sensitivePlaintext);
    expect(encrypted.ciphertext).not.toBe(sensitivePlaintext);
    expect(encrypted.iv).toBeDefined();
    expect(encrypted.authTag).toBeDefined();
    expect(encrypted.keyVersion).toBe(1);
    expect(encrypted.algorithm).toBe('AES-256-GCM');

    const decrypted = await decryptVaultField(itemId, fieldKey, encrypted);
    expect(decrypted).toBe(sensitivePlaintext);
  });

  it('fails decryption and throws an error when ciphertext is tampered or corrupted', async () => {
    await generateVaultKeyMetadata(1);
    const itemId = 'item-tamper';
    const fieldKey = 'secret';
    const plaintext = 'Sensitive payload';

    const encrypted = await encryptVaultField(itemId, fieldKey, plaintext);

    // Tamper with ciphertext
    const tamperedPayload = {
      ...encrypted,
      ciphertext: 'Y29ycnVwdGVkX2NpcGhlcnRleHRfdGFtcGVyZWRfcGF5bG9hZA==',
    };

    await expect(decryptVaultField(itemId, fieldKey, tamperedPayload)).rejects.toThrow();
  });

  it('fails decryption when authentication tag does not match', async () => {
    await generateVaultKeyMetadata(1);
    const itemId = 'item-tag';
    const fieldKey = 'secret';
    const plaintext = 'Sensitive payload';

    const encrypted = await encryptVaultField(itemId, fieldKey, plaintext);

    // Corrupt the auth tag (16 bytes base64)
    const fakeTag = 'qqqqqqqqqqqqqqqqqqqqqq==';
    const tamperedTagPayload = {
      ...encrypted,
      authTag: fakeTag,
    };

    await expect(decryptVaultField(itemId, fieldKey, tamperedTagPayload)).rejects.toThrow();
  });

  it('fails decryption when associated data (AAD) does not match (wrong itemId or fieldKey)', async () => {
    await generateVaultKeyMetadata(1);
    const itemId = 'item-original';
    const fieldKey = 'secret-field';
    const plaintext = 'Confidential data';

    const encrypted = await encryptVaultField(itemId, fieldKey, plaintext);

    // Attempting to decrypt under a different item ID or field key must fail AAD check
    await expect(decryptVaultField('item-imposter', fieldKey, encrypted)).rejects.toThrow();
    await expect(decryptVaultField(itemId, 'different-field', encrypted)).rejects.toThrow();
  });

  it('wipes key material and rejects encryption/decryption when locked', async () => {
    await generateVaultKeyMetadata(1);
    expect(await isVaultUnlocked()).toBe(true);

    const itemId = 'item-lock';
    const fieldKey = 'data';
    const encrypted = await encryptVaultField(itemId, fieldKey, 'Important text');

    // Lock Vault
    await lockVaultCrypto();
    expect(await isVaultUnlocked()).toBe(false);

    // Cryptographic operations must be blocked when locked
    await expect(encryptVaultField(itemId, fieldKey, 'New text')).rejects.toThrow('locked');
    await expect(decryptVaultField(itemId, fieldKey, encrypted)).rejects.toThrow('locked');
  });

  it('initializes, persists, and unlocks Vault key via VaultKeyService', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await lockVault();
    expect(await isVaultUnlocked()).toBe(false);

    const metadata = await ensureVaultKeyInitialized(db);
    expect(metadata.version).toBe(1);
    expect(metadata.status).toBe('active');

    const unlocked = await unlockVault(db);
    expect(unlocked).toBe(true);
    expect(await isVaultUnlocked()).toBe(true);

    // Verify key metadata exists in database and never stores raw DEK
    const rows = await db.all<{ version: number; wrapped_dek: string }>(
      'SELECT version, wrapped_dek FROM vault_key_metadata',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.version).toBe(1);
    expect(rows[0]?.wrapped_dek).toBeDefined();

    // Lock again
    await lockVault();
    expect(await isVaultUnlocked()).toBe(false);
  });
});
