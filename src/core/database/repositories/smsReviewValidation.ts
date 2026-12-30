import type {
  PendingTransactionSource,
  PendingTransactionType,
  PaymentMethod,
} from '../../../shared/types/domain';
import {
  ValidationError,
  requireLocalDate,
  requireNotFutureTransactionDate,
  requirePositivePaise,
} from '../../../shared/utils/validation';

export type SmsReviewConfirmInput = {
  type: PendingTransactionType;
  amountPaise: number;
  localDate: string;
  localTime: string | null;
  merchant: string | null;
  paymentMethod: PaymentMethod | null;
  categoryId: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  linkedTransactionId: string | null;
};

const PENDING_DUPLICATE_CONSTRAINT_PATTERN =
  /\bUNIQUE\s+constraint\s+failed:\s*pending_transactions\.(?:id|fingerprint|dedupe_key)\b/i;
const LEDGER_DUPLICATE_CONSTRAINT_PATTERN =
  /\bUNIQUE\s+constraint\s+failed:\s*transactions\.(?:source_fingerprint|dedupe_key|sms_fingerprint)\b/i;

export function isDuplicateConstraintError(
  error: unknown,
  table: 'pending_transactions' | 'transactions',
): boolean {
  const pattern =
    table === 'pending_transactions'
      ? PENDING_DUPLICATE_CONSTRAINT_PATTERN
      : LEDGER_DUPLICATE_CONSTRAINT_PATTERN;
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current; depth += 1) {
    if (typeof current === 'object') {
      const record = current as { message?: unknown; code?: unknown; cause?: unknown };
      const code = typeof record.code === 'string' ? record.code.toUpperCase() : '';
      const message = typeof record.message === 'string' ? record.message : '';
      if (
        (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') &&
        (!message || pattern.test(message))
      ) {
        return true;
      }
      if (pattern.test(message)) return true;
      current = record.cause;
    } else if (typeof current === 'string') {
      return pattern.test(current);
    } else {
      break;
    }
  }
  return false;
}

export function validatePendingInput(input: SmsReviewConfirmInput): void {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.localDate);
  requireNotFutureTransactionDate(input.type, input.localDate);
  requireTransactionTime(input.localTime);
}

export function requireValidPendingSource(
  source: string,
): asserts source is PendingTransactionSource {
  if (source !== 'sms' && source !== 'email') {
    throw new ValidationError('Unsupported pending transaction source');
  }
}

export function requireValidReferenceHmac(value: string | null | undefined): void {
  if (value != null && !/^[a-f0-9]{64}$/i.test(value)) {
    throw new ValidationError('Reference fingerprint is invalid');
  }
}

export function normalizeLegacyReferenceHash(value: string | null | undefined): string | null {
  if (value == null) return null;
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new ValidationError('Legacy reference fingerprint is invalid');
  }
  return value.toLowerCase();
}

export function requireNonEmpty(value: string, message: string): void {
  if (!value.trim()) throw new ValidationError(message);
}

export function maskReferenceId(value: string | null): string | null {
  if (!value) return null;
  const digitsAndLetters = value.replace(/[^a-z0-9]/gi, '');
  return `XXXX${digitsAndLetters.slice(-4)}`;
}

export function requireTransactionTime(value: string | null): void {
  if (value !== null && !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) {
    throw new ValidationError('Transaction time must be HH:mm or HH:mm:ss');
  }
}
