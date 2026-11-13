import { nowIso, safeLocalDate, transactionDatetime } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import type { PaymentMethod, TransactionType } from '../../../shared/types/domain';
import {
  ValidationError,
  requireLocalDate,
  requireNotFutureTransactionDate,
  requirePositivePaise,
} from '../../../shared/utils/validation';
import type { DbClient } from '../connection/adapter';
import { notifyDataChanged } from '../initialization/notify';
import { withSqliteBusyRetry } from '../connection/sqliteBusy';
import { insertTransaction, refreshWidgetAfterCommit } from './transactions';

export type SmsTransactionType = Exclude<
  TransactionType,
  'loan_given' | 'loan_received' | 'loan_repayment'
>;

export type ParsedSmsTransaction = {
  fingerprint: string;
  referenceId: string | null;
  maskedAccount: string | null;
  type: SmsTransactionType;
  amountPaise: number;
  localDate: string;
  localTime: string | null;
  merchant: string | null;
  paymentMethod: PaymentMethod | null;
  confidence: number;
  categoryId?: string | null;
  accountId?: string | null;
  counterpartyAccountId?: string | null;
};

export type PendingSmsTransaction = ParsedSmsTransaction & {
  id: string;
  categoryId: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  linkedTransactionId: string | null;
  status: 'pending' | 'dismissed' | 'confirmed';
  transactionId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ConfirmPendingSmsInput = {
  type: SmsTransactionType;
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

type PendingSmsRow = {
  id: string;
  fingerprint: string;
  reference_id: string | null;
  masked_account: string | null;
  suggested_type: SmsTransactionType;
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
  status: PendingSmsTransaction['status'];
  transaction_id: string | null;
  created_at: string;
  updated_at: string;
};

let confirmationQueue: Promise<void> = Promise.resolve();

const SMS_TOMBSTONE_ASSIGNMENTS = `
  status = 'dismissed',
  suggested_type = 'expense',
  amount_paise = 1,
  local_date = '1970-01-01',
  local_time = NULL,
  transaction_datetime = NULL,
  merchant = NULL,
  reference_id = NULL,
  masked_account = NULL,
  payment_method = NULL,
  confidence = 0,
  category_id = NULL,
  account_id = NULL,
  counterparty_account_id = NULL,
  linked_transaction_id = NULL,
  transaction_id = NULL,
  created_at = '1970-01-01T00:00:00.000Z',
  updated_at = '1970-01-01T00:00:00.000Z'
`;

function mapPendingSms(row: PendingSmsRow): PendingSmsTransaction {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function storeParsedSmsTransaction(
  db: DbClient,
  parsed: ParsedSmsTransaction,
): Promise<void> {
  const enabled = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    'sms_detection_enabled',
  ]);
  if (enabled?.value !== '1') {
    throw new ValidationError('SMS transaction detection is disabled');
  }
  requirePositivePaise(parsed.amountPaise);
  requireLocalDate(parsed.localDate);
  requireSmsTime(parsed.localTime);
  if (!Number.isInteger(parsed.confidence) || parsed.confidence < 0 || parsed.confidence > 100) {
    throw new ValidationError('SMS confidence must be between 0 and 100');
  }
  const maskedReferenceId = maskSmsReferenceId(parsed.referenceId);
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run(
        `INSERT INTO pending_sms_transactions (
      id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
      local_date, local_time, transaction_datetime, merchant, payment_method, confidence, category_id, account_id,
      counterparty_account_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    ON CONFLICT(fingerprint) DO NOTHING`,
        [
          createId(),
          parsed.fingerprint,
          maskedReferenceId,
          parsed.maskedAccount,
          parsed.type,
          parsed.amountPaise,
          parsed.localDate,
          parsed.localTime,
          transactionDatetime(parsed.localDate, parsed.localTime),
          parsed.merchant,
          parsed.paymentMethod,
          parsed.confidence,
          parsed.categoryId ?? null,
          parsed.accountId ?? null,
          parsed.counterpartyAccountId ?? null,
          nowIso(),
          nowIso(),
        ],
      );
    }),
  );
  await notifyDataChanged();
}

export async function listPendingSmsTransactions(db: DbClient): Promise<PendingSmsTransaction[]> {
  const rows = await db.all<PendingSmsRow>(
    `SELECT * FROM pending_sms_transactions
     WHERE status = 'pending' 
     ORDER BY created_at DESC`,
  );

  return rows.map(mapPendingSms);
}

export async function updatePendingSmsTransaction(
  db: DbClient,
  id: string,
  input: ConfirmPendingSmsInput,
): Promise<void> {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.localDate);
  requireNotFutureTransactionDate(input.type, input.localDate);
  requireSmsTime(input.localTime);
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run(
        `UPDATE pending_sms_transactions SET
        suggested_type = ?, amount_paise = ?, local_date = ?, merchant = ?,
        local_time = ?, transaction_datetime = ?, payment_method = ?, category_id = ?, account_id = ?, counterparty_account_id = ?,
        linked_transaction_id = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
        [
          input.type,
          input.amountPaise,
          input.localDate,
          input.merchant,
          input.localTime,
          transactionDatetime(input.localDate, input.localTime),
          input.paymentMethod,
          input.categoryId,
          input.accountId,
          input.counterpartyAccountId,
          input.linkedTransactionId,
          nowIso(),
          id,
        ],
      );
      await requirePendingRowChange(transactionDb);
    }),
  );
  await notifyDataChanged();
}

export async function deletePendingSmsTransaction(db: DbClient, id: string): Promise<void> {
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run(
        `UPDATE pending_sms_transactions SET ${SMS_TOMBSTONE_ASSIGNMENTS}
       WHERE id = ? AND status = 'pending'`,
        [id],
      );
      await requirePendingRowChange(transactionDb);
    }),
  );
  await notifyDataChanged();
}

export async function scrubSmsReviewData(db: DbClient): Promise<void> {
  await db.run(
    `UPDATE pending_sms_transactions
     SET reference_id = 'XXXX' || substr(reference_id, -4)
     WHERE reference_id IS NOT NULL
       AND reference_id != ('XXXX' || substr(reference_id, -4))`,
  );
  await db.run(
    `UPDATE pending_sms_transactions SET ${SMS_TOMBSTONE_ASSIGNMENTS}
     WHERE status = 'dismissed' AND (
       suggested_type != 'expense' OR amount_paise != 1 OR local_date != '1970-01-01' OR
       local_time IS NOT NULL OR transaction_datetime IS NOT NULL OR merchant IS NOT NULL OR
       reference_id IS NOT NULL OR masked_account IS NOT NULL OR payment_method IS NOT NULL OR
       confidence != 0 OR category_id IS NOT NULL OR account_id IS NOT NULL OR
       counterparty_account_id IS NOT NULL OR linked_transaction_id IS NOT NULL OR
       transaction_id IS NOT NULL OR created_at != '1970-01-01T00:00:00.000Z' OR
       updated_at != '1970-01-01T00:00:00.000Z'
     )`,
  );
}

export async function confirmPendingSmsTransaction(
  db: DbClient,
  id: string,
  input: ConfirmPendingSmsInput,
): Promise<void> {
  const operation = confirmationQueue.then(async () => {
    requirePositivePaise(input.amountPaise);
    requireLocalDate(input.localDate);
    requireNotFutureTransactionDate(input.type, input.localDate);
    requireSmsTime(input.localTime);
    await withSqliteBusyRetry(() =>
      db.withExclusiveTransaction(async (transactionDb) => {
        await transactionDb.run(
          `UPDATE pending_sms_transactions SET status = 'confirmed', updated_at = ?
         WHERE id = ? AND status = 'pending'`,
          [nowIso(), id],
        );
        await requirePendingRowChange(transactionDb);

        const transaction = await insertTransaction(transactionDb, {
          type: input.type,
          amountPaise: input.amountPaise,
          categoryId: input.categoryId,
          accountId: input.accountId,
          counterpartyAccountId: input.counterpartyAccountId,
          paymentMethod: input.paymentMethod,
          localDate: input.localDate,
          localTime: input.localTime,
          note: null,
          merchant: input.merchant,
          loanId: null,
          linkedTransactionId: input.linkedTransactionId,
        });
        await transactionDb.run(
          `UPDATE pending_sms_transactions
         SET suggested_type = ?, amount_paise = ?, local_date = ?, local_time = ?, merchant = ?,
             payment_method = ?, category_id = ?, account_id = ?, counterparty_account_id = ?, linked_transaction_id = ?,
             transaction_id = ?, updated_at = ?
         WHERE id = ? AND status = 'confirmed' AND transaction_id IS NULL`,
          [
            input.type,
            input.amountPaise,
            input.localDate,
            input.localTime,
            input.merchant,
            input.paymentMethod,
            input.categoryId,
            input.accountId,
            input.counterpartyAccountId,
            input.linkedTransactionId,
            transaction.id,
            nowIso(),
            id,
          ],
        );
        await requirePendingRowChange(transactionDb);
      }),
    );
    refreshWidgetAfterCommit();
    await notifyDataChanged();
  });
  confirmationQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  await operation;
}

async function requirePendingRowChange(db: DbClient): Promise<void> {
  const result = await db.get<{ count: number }>('SELECT changes() AS count');
  if (result?.count !== 1) {
    throw new ValidationError('This SMS review item is no longer pending');
  }
}

function requireSmsTime(value: string | null): void {
  if (value !== null && !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) {
    throw new ValidationError('SMS transaction time must be HH:mm or HH:mm:ss');
  }
}

function maskSmsReferenceId(value: string | null): string | null {
  return value ? `XXXX${value.slice(-4)}` : null;
}
