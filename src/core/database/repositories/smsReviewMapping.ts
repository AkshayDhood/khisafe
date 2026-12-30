import { safeLocalDate } from '../../../shared/utils/dates';
import type {
  PendingTransaction,
  PendingTransactionSource,
  PendingTransactionType,
  PaymentMethod,
} from '../../../shared/types/domain';

export type PendingTransactionRow = {
  id: string;
  source: PendingTransactionSource;
  fingerprint: string;
  sms_reference_hash: string | null;
  reference_hmac: string | null;
  dedupe_key: string | null;
  reference_id: string | null;
  masked_account: string | null;
  suggested_type: PendingTransactionType;
  amount_paise: number;
  local_date: string;
  local_time: string | null;
  merchant: string | null;
  payment_method: PaymentMethod | null;
  confidence: number;
  category_id: string | null;
  account_id: string | null;
  counterparty_account_id: string | null;
  linked_transaction_id: string | null;
  status: PendingTransaction['status'];
  transaction_id: string | null;
  institution_code?: string | null;
  created_at: string;
  updated_at: string;
};

export function mapPendingTransaction(row: PendingTransactionRow): PendingTransaction {
  return {
    id: row.id,
    source: row.source,
    fingerprint: row.fingerprint,
    smsReferenceHash: row.sms_reference_hash,
    referenceHmac: row.reference_hmac,
    dedupeKey: row.dedupe_key,
    referenceId: row.reference_id,
    maskedAccount: row.masked_account,
    type: row.suggested_type,
    amountPaise: row.amount_paise,
    localDate: safeLocalDate(row.local_date),
    localTime: row.local_time,
    merchant: row.merchant,
    paymentMethod: row.payment_method,
    confidence: row.confidence,
    categoryId: row.category_id,
    accountId: row.account_id,
    counterpartyAccountId: row.counterparty_account_id,
    linkedTransactionId: row.linked_transaction_id,
    status: row.status,
    transactionId: row.transaction_id,
    institutionCode: row.institution_code ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function parsePendingTransactionSources(
  value: string | null | undefined,
): PendingTransactionSource[] {
  return [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter((item): item is PendingTransactionSource => item === 'sms' || item === 'email'),
    ),
  ].sort();
}

export function isEmailFingerprint(fingerprint: string): boolean {
  return fingerprint.startsWith('gmail:') || fingerprint.startsWith('gmail-');
}
