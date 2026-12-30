import { describe, expect, it } from '@jest/globals';
import {
  isDuplicateConstraintError,
  maskReferenceId,
  normalizeLegacyReferenceHash,
  requireTransactionTime,
  requireValidReferenceHmac,
  requireValidPendingSource,
  validatePendingInput,
} from '../src/core/database/repositories/smsReviewValidation';
import { ValidationError } from '../src/shared/utils/validation';
import {
  isEmailFingerprint,
  mapPendingTransaction,
  parsePendingTransactionSources,
} from '../src/core/database/repositories/smsReviewMapping';

describe('SMS review validation helpers', () => {
  it('detects pending and ledger duplicate constraints through nested errors', () => {
    expect(
      isDuplicateConstraintError(
        {
          code: 'SQLITE_CONSTRAINT_UNIQUE',
          message: 'UNIQUE constraint failed: pending_transactions.fingerprint',
        },
        'pending_transactions',
      ),
    ).toBe(true);
    expect(
      isDuplicateConstraintError(
        { cause: { message: 'UNIQUE constraint failed: transactions.dedupe_key' } },
        'transactions',
      ),
    ).toBe(true);
  });

  it('preserves transaction-time validation', () => {
    expect(() => requireTransactionTime('14:35')).not.toThrow();
    expect(() => requireTransactionTime('14:35:20')).not.toThrow();
    expect(() => requireTransactionTime('25:00')).toThrow(ValidationError);
  });

  it('preserves reference normalization and masking', () => {
    expect(maskReferenceId('AB12-CD34')).toBe('XXXXCD34');
    expect(normalizeLegacyReferenceHash('A'.repeat(64))).toBe('a'.repeat(64));
    expect(() => requireValidReferenceHmac('short')).toThrow(ValidationError);
  });

  it('preserves source and pending input validation', () => {
    expect(() => requireValidPendingSource('sms')).not.toThrow();
    expect(() => requireValidPendingSource('gmail')).toThrow(ValidationError);
    expect(() =>
      validatePendingInput({
        type: 'expense',
        amountPaise: 100,
        localDate: '2026-12-30',
        localTime: '12:30',
        merchant: null,
        paymentMethod: 'upi',
        categoryId: null,
        accountId: null,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).not.toThrow();
  });

  it('preserves pending-source parsing and Gmail fingerprint detection', () => {
    expect(parsePendingTransactionSources('email, sms, email, gmail')).toEqual(['email', 'sms']);
    expect(isEmailFingerprint('gmail:abc')).toBe(true);
    expect(isEmailFingerprint('sms-abc')).toBe(false);
  });

  it('maps pending database rows without changing fallback values', () => {
    const mapped = mapPendingTransaction({
      id: 'pending-1',
      source: 'sms',
      fingerprint: 'sms-1',
      sms_reference_hash: null,
      reference_hmac: null,
      dedupe_key: null,
      reference_id: null,
      masked_account: null,
      suggested_type: 'expense',
      amount_paise: 100,
      local_date: '2026-12-30',
      local_time: '12:30',
      merchant: 'Merchant',
      payment_method: 'upi',
      confidence: 100,
      category_id: null,
      account_id: null,
      counterparty_account_id: null,
      linked_transaction_id: null,
      status: 'pending',
      transaction_id: null,
      created_at: '2026-12-30T12:30:00.000Z',
      updated_at: '2026-12-30T12:30:00.000Z',
    });
    expect(mapped.id).toBe('pending-1');
    expect(mapped.localDate).toBe('2026-12-30');
    expect(mapped.institutionCode).toBeNull();
  });
});
