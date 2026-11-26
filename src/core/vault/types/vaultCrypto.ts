export type VaultKeyStatus = 'active' | 'rotated' | 'revoked';

export type EncryptedPayload = {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
  algorithm: string;
};

export type VaultKeyMetadata = {
  version: number;
  wrappedDek: string;
  wrappingAlgorithm: string;
  wrappingIv: string;
  wrappingTag: string;
  createdAt: string;
  status: VaultKeyStatus;
};

export type VaultKeyMetadataRow = {
  version: number;
  wrapped_dek: string;
  wrapping_algorithm: string;
  wrapping_iv: string;
  wrapping_tag: string;
  created_at: string;
  status: string;
};

export type VaultKeyStatusInfo = {
  isUnlocked: boolean;
  hasActiveKey: boolean;
  activeVersion: number;
  kekAlias: string;
};

export type VaultErrorCode =
  | 'VAULT_NOT_AUTHENTICATED'
  | 'VAULT_KEY_INVALIDATED'
  | 'VAULT_SECURITY_UPGRADE_REQUIRED'
  | 'VAULT_KEY_MISSING'
  | 'VAULT_WRAPPED_KEY_CORRUPT'
  | 'VAULT_KEY_METADATA_MISSING'
  | 'VAULT_KEY_METADATA_INVALID'
  | 'VAULT_KEY_UNSUPPORTED'
  | 'VAULT_DECRYPT_FAILED'
  | 'VAULT_DECRYPT_ERROR'
  | 'VAULT_LOCKED'
  | 'VAULT_UNLOCK_FAILED'
  | 'VAULT_UNAVAILABLE';

export type VaultFailureKind =
  | 'auth_required'
  | 'locked'
  | 'key_invalidated'
  | 'security_upgrade_required'
  | 'key_missing'
  | 'wrapped_key_corrupt'
  | 'metadata_missing'
  | 'metadata_invalid'
  | 'metadata_unsupported'
  | 'decrypt_failed'
  | 'unlock_failed';

export type VaultRecoveryInfo = {
  code: VaultErrorCode;
  kind: VaultFailureKind;
  recoveryRequired: boolean;
  retryable: boolean;
  message: string;
};
