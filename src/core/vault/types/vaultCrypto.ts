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
