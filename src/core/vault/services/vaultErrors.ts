import type { VaultErrorCode, VaultFailureKind, VaultRecoveryInfo } from '../types';

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  readonly kind: VaultFailureKind;
  readonly recoveryRequired: boolean;
  readonly retryable: boolean;

  constructor(
    code: VaultErrorCode,
    kind: VaultFailureKind,
    message: string,
    options?: {
      recoveryRequired?: boolean;
      retryable?: boolean;
      cause?: unknown;
    },
  ) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
    this.kind = kind;
    this.recoveryRequired = options?.recoveryRequired ?? false;
    this.retryable = options?.retryable ?? false;
    if (options && 'cause' in options) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }

  toRecoveryInfo(): VaultRecoveryInfo {
    return {
      code: this.code,
      kind: this.kind,
      recoveryRequired: this.recoveryRequired,
      retryable: this.retryable,
      message: this.message,
    };
  }
}

export function extractNativeErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = (error as { code?: unknown }).code;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

export function classifyVaultError(error: unknown): VaultRecoveryInfo {
  if (error instanceof VaultError) {
    return error.toRecoveryInfo();
  }

  const rawCode = extractNativeErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error ?? 'Unknown Vault error');

  switch (rawCode) {
    case 'VAULT_NOT_AUTHENTICATED':
      return {
        code: 'VAULT_NOT_AUTHENTICATED',
        kind: 'auth_required',
        recoveryRequired: false,
        retryable: true,
        message: rawMessage || 'Authentication is required to unlock your Vault.',
      };
    case 'VAULT_LOCKED':
      return {
        code: 'VAULT_LOCKED',
        kind: 'locked',
        recoveryRequired: false,
        retryable: true,
        message: rawMessage || 'Vault is locked. Authenticate to unlock it.',
      };
    case 'VAULT_KEY_INVALIDATED':
      return {
        code: 'VAULT_KEY_INVALIDATED',
        kind: 'key_invalidated',
        recoveryRequired: true,
        retryable: false,
        message:
          rawMessage ||
          'Vault encryption key was permanently invalidated after device biometric or lock-screen changes.',
      };
    case 'VAULT_SECURITY_UPGRADE_REQUIRED':
      return {
        code: 'VAULT_SECURITY_UPGRADE_REQUIRED',
        kind: 'security_upgrade_required',
        recoveryRequired: true,
        retryable: false,
        message:
          rawMessage ||
          'Device security changed since your Vault key was created. Recovery or Vault reset is required.',
      };
    case 'VAULT_KEY_MISSING':
      return {
        code: 'VAULT_KEY_MISSING',
        kind: 'key_missing',
        recoveryRequired: true,
        retryable: false,
        message:
          rawMessage ||
          'Vault encryption key is missing from Android Keystore. Restore from a portable backup or reset your Vault.',
      };
    case 'VAULT_WRAPPED_KEY_CORRUPT':
      return {
        code: 'VAULT_WRAPPED_KEY_CORRUPT',
        kind: 'wrapped_key_corrupt',
        recoveryRequired: true,
        retryable: false,
        message:
          rawMessage ||
          'Stored Vault key could not be verified with your device key. Restore from a portable backup or reset your Vault.',
      };
    case 'VAULT_KEY_METADATA_MISSING':
      return {
        code: 'VAULT_KEY_METADATA_MISSING',
        kind: 'metadata_missing',
        recoveryRequired: true,
        retryable: false,
        message:
          rawMessage ||
          'Encrypted Vault data exists, but its key metadata is missing. Restore from a portable backup or reset your Vault.',
      };
    case 'VAULT_KEY_METADATA_INVALID':
      return {
        code: 'VAULT_KEY_METADATA_INVALID',
        kind: 'metadata_invalid',
        recoveryRequired: true,
        retryable: false,
        message:
          rawMessage ||
          'Vault key metadata is incomplete, inactive, or incompatible with your encrypted records.',
      };
    case 'VAULT_KEY_UNSUPPORTED':
      return {
        code: 'VAULT_KEY_UNSUPPORTED',
        kind: 'metadata_unsupported',
        recoveryRequired: true,
        retryable: false,
        message:
          rawMessage ||
          'Vault key metadata uses an unsupported key format or wrapping algorithm.',
      };
    case 'VAULT_DECRYPT_FAILED':
    case 'VAULT_DECRYPT_ERROR':
      // Field decryption failure alone must not trigger Vault-wide key reset/recovery.
      return {
        code: rawCode,
        kind: 'decrypt_failed',
        recoveryRequired: false,
        retryable: true,
        message:
          rawMessage ||
          'Some encrypted Vault fields could not be decrypted. Your existing data was preserved.',
      };
    default:
      break;
  }

  const normalized = rawMessage.toLowerCase();
  if (
    normalized.includes('vault_key_invalidated') ||
    normalized.includes('permanently invalidated') ||
    normalized.includes('biometric change')
  ) {
    return {
      code: 'VAULT_KEY_INVALIDATED',
      kind: 'key_invalidated',
      recoveryRequired: true,
      retryable: false,
      message: rawMessage,
    };
  }
  if (
    normalized.includes('vault_security_upgrade_required') ||
    normalized.includes('re-keying is required') ||
    normalized.includes('created without authentication')
  ) {
    return {
      code: 'VAULT_SECURITY_UPGRADE_REQUIRED',
      kind: 'security_upgrade_required',
      recoveryRequired: true,
      retryable: false,
      message: rawMessage,
    };
  }
  if (
    normalized.includes('vault_not_authenticated') ||
    normalized.includes('user authentication required')
  ) {
    return {
      code: 'VAULT_NOT_AUTHENTICATED',
      kind: 'auth_required',
      recoveryRequired: false,
      retryable: true,
      message: rawMessage,
    };
  }
  if (normalized.includes('vault_locked') || normalized.includes('vault is locked')) {
    return {
      code: 'VAULT_LOCKED',
      kind: 'locked',
      recoveryRequired: false,
      retryable: true,
      message: rawMessage,
    };
  }
  if (
    normalized.includes('vault_key_missing') ||
    normalized.includes('missing from android keystore')
  ) {
    return {
      code: 'VAULT_KEY_MISSING',
      kind: 'key_missing',
      recoveryRequired: true,
      retryable: false,
      message: rawMessage,
    };
  }
  if (
    normalized.includes('vault_wrapped_key_corrupt') ||
    normalized.includes('authenticate wrapped vault dek')
  ) {
    return {
      code: 'VAULT_WRAPPED_KEY_CORRUPT',
      kind: 'wrapped_key_corrupt',
      recoveryRequired: true,
      retryable: false,
      message: rawMessage,
    };
  }
  if (
    normalized.includes('vault_decrypt_failed') ||
    normalized.includes('authentication tag check failed')
  ) {
    return {
      code: 'VAULT_DECRYPT_FAILED',
      kind: 'decrypt_failed',
      recoveryRequired: false,
      retryable: true,
      message: rawMessage,
    };
  }
  if (normalized.includes('khisafeauthmodule') && normalized.includes('unavailable')) {
    return {
      code: 'VAULT_UNAVAILABLE',
      kind: 'unlock_failed',
      recoveryRequired: false,
      retryable: true,
      message: rawMessage,
    };
  }

  return {
    code: 'VAULT_UNLOCK_FAILED',
    kind: 'unlock_failed',
    recoveryRequired: false,
    retryable: true,
    message: rawMessage,
  };
}

export function isRecoveryRequiredFailure(info: VaultRecoveryInfo | null | undefined): boolean {
  return Boolean(info?.recoveryRequired);
}
