import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import {
  createTransaction,
  getAccountBalancesAndDues,
  listTransactions,
} from '../src/core/database/repositories/transactions';
import {
  VaultError,
  classifyVaultError,
  resetVaultCipherDriver,
  resetVaultSessionState,
  setVaultCipherDriver,
} from '../src/core/vault';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  createBackup,
  parseAndValidateBackup,
  restoreBackup,
} from '../src/services/backup/backup';
import { softwareResetVault, softwareVaultDriver } from './mocks/softwareVaultCipher';

describe('vaultErrors — exhaustive error code and message classification', () => {
  it('returns recovery info directly from VaultError instances', () => {
    const err = new VaultError('VAULT_LOCKED', 'locked', 'Locked now', { retryable: true });
    expect(classifyVaultError(err)).toEqual({
      code: 'VAULT_LOCKED',
      kind: 'locked',
      recoveryRequired: false,
      retryable: true,
      message: 'Locked now',
    });
  });

  it.each([
    ['VAULT_NOT_AUTHENTICATED', 'auth_required', false, true],
    ['VAULT_LOCKED', 'locked', false, true],
    ['VAULT_KEY_INVALIDATED', 'key_invalidated', true, false],
    ['VAULT_SECURITY_UPGRADE_REQUIRED', 'security_upgrade_required', true, false],
    ['VAULT_KEY_MISSING', 'key_missing', true, false],
    ['VAULT_WRAPPED_KEY_CORRUPT', 'wrapped_key_corrupt', true, false],
    ['VAULT_KEY_METADATA_MISSING', 'metadata_missing', true, false],
    ['VAULT_KEY_METADATA_INVALID', 'metadata_invalid', true, false],
    ['VAULT_KEY_UNSUPPORTED', 'metadata_unsupported', true, false],
    ['VAULT_DECRYPT_FAILED', 'decrypt_failed', false, true],
    ['VAULT_DECRYPT_ERROR', 'decrypt_failed', false, true],
  ])('classifies native error code %s accurately', (code, kind, recoveryRequired, retryable) => {
    const info = classifyVaultError({ code });
    expect(info.code).toBe(code);
    expect(info.kind).toBe(kind);
    expect(info.recoveryRequired).toBe(recoveryRequired);
    expect(info.retryable).toBe(retryable);
    expect(info.message.length).toBeGreaterThan(0);
  });

  it.each([
    ['Key permanently invalidated after biometric change', 'VAULT_KEY_INVALIDATED', true],
    ['Re-keying is required due to device upgrade', 'VAULT_SECURITY_UPGRADE_REQUIRED', true],
    ['User authentication required', 'VAULT_NOT_AUTHENTICATED', false],
    ['Vault is locked right now', 'VAULT_LOCKED', false],
    ['Key missing from Android Keystore', 'VAULT_KEY_MISSING', true],
    ['Failed to authenticate wrapped Vault DEK', 'VAULT_WRAPPED_KEY_CORRUPT', true],
    ['Authentication tag check failed for ciphertext', 'VAULT_DECRYPT_FAILED', false],
    ['KhisafeAuthModule is unavailable on this platform', 'VAULT_UNAVAILABLE', false],
    ['Some completely unexpected runtime issue', 'VAULT_UNLOCK_FAILED', false],
  ])('classifies fallback message "%s" -> %s', (message, expectedCode, recoveryRequired) => {
    const info = classifyVaultError(new Error(message));
    expect(info.code).toBe(expectedCode);
    expect(info.recoveryRequired).toBe(recoveryRequired);
  });

  it('handles non-Error / nullish values safely', () => {
    const info = classifyVaultError(null);
    expect(info.code).toBe('VAULT_UNLOCK_FAILED');
    expect(info.retryable).toBe(true);
  });
});

describe('backup/restore — validation errors, rollback, and balance integrity', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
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

  it('rejects malformed JSON, wrong format, unsupported version, and missing data', () => {
    expect(() => parseAndValidateBackup('{not json')).toThrow();
    expect(() =>
      parseAndValidateBackup(
        JSON.stringify({ format: 'wrong', version: BACKUP_VERSION, schemaVersion: 1, data: {} }),
      ),
    ).toThrow();
    expect(() =>
      parseAndValidateBackup(
        JSON.stringify({ format: BACKUP_FORMAT, version: 999, schemaVersion: 1, data: {} }),
      ),
    ).toThrow();
    expect(() =>
      parseAndValidateBackup(
        JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, schemaVersion: 1 }),
      ),
    ).toThrow();
  });

  it('restores into a fresh database idempotently and preserves exact account balances', async () => {
    const bank = await createAccount(db, {
      name: 'HDFC Main',
      type: 'bank',
      openingBalancePaise: 100000,
      institutionCode: 'HDFC',
      lastFourDigits: '0662',
    });
    const card = await createAccount(db, {
      name: 'Pixel Card',
      type: 'credit_card',
      openingBalancePaise: 0,
      creditLimitPaise: 5000000,
      institutionCode: 'HDFC',
      lastFourDigits: '0178',
    });
    const expCat = (await listCategories(db, 'expense'))[0]!;
    const incCat = (await listCategories(db, 'income'))[0]!;

    await createTransaction(db, {
      type: 'income',
      amountPaise: 50000,
      categoryId: incCat.id,
      accountId: bank.id,
      paymentMethod: 'bank_transfer',
      localDate: '2026-12-01',
    });
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 15000,
      categoryId: expCat.id,
      accountId: card.id,
      paymentMethod: 'credit_card',
      localDate: '2026-12-02',
    });

    const payload = await createBackup(db);
    const freshDb = await createSqlJsClient();
    await migrate(freshDb);
    await seedIfEmpty(freshDb);

    // Restore twice to verify idempotency
    await restoreBackup(freshDb, payload);
    await restoreBackup(freshDb, payload);

    const restoredTxs = await listTransactions(freshDb);
    expect(restoredTxs).toHaveLength(2);
    const accounts = await listAccounts(freshDb, true);
    const { accountBalances, dues } = await getAccountBalancesAndDues(freshDb, accounts);
    expect(accountBalances.find((b) => b.account.id === bank.id)?.balance).toBe(150000);
    expect(accountBalances.find((b) => b.account.id === card.id)?.balance).toBe(15000);
    expect(dues).toBe(15000);
  });

  it('rolls back restore cleanly when a mid-restore error occurs, preserving existing state', async () => {
    const bank = await createAccount(db, {
      name: 'Existing Bank',
      type: 'bank',
      openingBalancePaise: 50000,
    });
    const expCat = (await listCategories(db, 'expense'))[0]!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 12000,
      categoryId: expCat.id,
      accountId: bank.id,
      paymentMethod: 'upi',
      localDate: '2026-12-05',
    });

    const payload = await createBackup(db);
    // Inject a duplicate/corrupt transaction row that references a missing account inside a broken payload
    const broken = JSON.parse(JSON.stringify(payload));
    broken.data.transactions.push({
      ...broken.data.transactions[0],
      id: 'corrupt-tx-fk-fail',
      account_id: 'does-not-exist-account',
    });

    await expect(restoreBackup(db, broken)).rejects.toThrow();
    const after = await listTransactions(db);
    expect(after).toHaveLength(1);
    expect(after[0]?.id).not.toBe('corrupt-tx-fk-fail');
  });
});
