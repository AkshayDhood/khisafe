/* eslint-disable @typescript-eslint/no-require-imports */
import type {
  EncryptedPayload,
  VaultKeyMetadata,
  VaultKeyStatusInfo,
} from '../../src/core/vault/types';
import type { VaultCipherDriver } from '../../src/core/vault/crypto/vaultCipher';

declare const Buffer: any;

let activeSoftwareDek: any = null;
let activeSoftwareVersion = 1;

// Simulated in-memory KEK for software testing
let softwareMockKek: any = null;

function getSoftwareKek(): any {
  if (!softwareMockKek) {
    const crypto = require('crypto');
    softwareMockKek = crypto.randomBytes(32);
  }
  return softwareMockKek;
}

export function isSoftwareVaultUnlocked(): boolean {
  return activeSoftwareDek !== null;
}

export function softwareLockVault(): void {
  if (activeSoftwareDek) {
    activeSoftwareDek.fill(0);
    activeSoftwareDek = null;
  }
}

export function softwareResetVault(): void {
  softwareLockVault();
  if (softwareMockKek) {
    softwareMockKek.fill(0);
    softwareMockKek = null;
  }
  activeSoftwareVersion = 1;
}

export function softwareGenerateVaultKey(version = 1): VaultKeyMetadata {
  const crypto = require('crypto');
  const kek = getSoftwareKek();

  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv('aes-256-gcm', kek, iv);
  const aad = Buffer.from(`khisafe-vault-dek-wrap|v${version}`, 'utf8');
  cipher.setAAD(aad);

  const encrypted = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();

  activeSoftwareDek?.fill(0);
  activeSoftwareDek = Buffer.from(dek);
  activeSoftwareVersion = version;

  dek.fill(0);

  return {
    version,
    wrappedDek: encrypted.toString('base64'),
    wrappingAlgorithm: 'AES-256-GCM',
    wrappingIv: iv.toString('base64'),
    wrappingTag: tag.toString('base64'),
    createdAt: new Date().toISOString(),
    status: 'active',
  };
}

export function softwareUnlockVault(metadata: VaultKeyMetadata): boolean {
  const crypto = require('crypto');
  const kek = getSoftwareKek();

  const ciphertext = Buffer.from(metadata.wrappedDek, 'base64');
  const iv = Buffer.from(metadata.wrappingIv, 'base64');
  const tag = Buffer.from(metadata.wrappingTag, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', kek, iv);
  const aad = Buffer.from(`khisafe-vault-dek-wrap|v${metadata.version}`, 'utf8');
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);

  const decryptedDek = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  activeSoftwareDek?.fill(0);
  activeSoftwareDek = Buffer.from(decryptedDek);
  activeSoftwareVersion = metadata.version;

  decryptedDek.fill(0);
  return true;
}

export function softwareEncryptVaultPayload(
  itemId: string,
  fieldKey: string,
  plaintext: string,
): EncryptedPayload {
  if (!activeSoftwareDek) {
    throw new Error('Vault is locked. Cannot encrypt payload.');
  }

  const crypto = require('crypto');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', activeSoftwareDek, iv);

  const aad = Buffer.from(
    `khisafe-vault-field|${itemId}|${fieldKey}|v${activeSoftwareVersion}`,
    'utf8',
  );
  cipher.setAAD(aad);

  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion: activeSoftwareVersion,
    algorithm: 'AES-256-GCM',
  };
}

export function softwareDecryptVaultPayload(
  itemId: string,
  fieldKey: string,
  payload: EncryptedPayload,
): string {
  if (!activeSoftwareDek) {
    throw new Error('Vault is locked. Cannot decrypt payload.');
  }

  const crypto = require('crypto');
  const iv = Buffer.from(payload.iv, 'base64');
  const ciphertext = Buffer.from(payload.ciphertext, 'base64');
  const authTag = Buffer.from(payload.authTag, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', activeSoftwareDek, iv);
  const aad = Buffer.from(
    `khisafe-vault-field|${itemId}|${fieldKey}|v${payload.keyVersion}`,
    'utf8',
  );
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function softwareGetVaultKeyStatus(): VaultKeyStatusInfo {
  return {
    isUnlocked: activeSoftwareDek !== null,
    hasActiveKey: softwareMockKek !== null,
    activeVersion: activeSoftwareVersion,
    kekAlias: 'software-mock-kek',
  };
}

export function softwareDeleteVaultKekAlias(): boolean {
  softwareLockVault();
  const existed = softwareMockKek !== null;
  if (softwareMockKek) {
    softwareMockKek.fill(0);
    softwareMockKek = null;
  }
  activeSoftwareVersion = 1;
  return existed;
}

export const softwareVaultDriver: VaultCipherDriver = {
  isVaultUnlocked: async () => isSoftwareVaultUnlocked(),
  generateVaultKeyMetadata: async (version = 1) => softwareGenerateVaultKey(version),
  unlockVaultCrypto: async (metadata) => softwareUnlockVault(metadata),
  lockVaultCrypto: async () => softwareLockVault(),
  encryptVaultField: async (itemId, fieldKey, plaintext) =>
    softwareEncryptVaultPayload(itemId, fieldKey, plaintext),
  decryptVaultField: async (itemId, fieldKey, payload) =>
    softwareDecryptVaultPayload(itemId, fieldKey, payload),
  getVaultKeyStatus: async () => softwareGetVaultKeyStatus(),
  deleteVaultKekAlias: async () => softwareDeleteVaultKekAlias(),
};
