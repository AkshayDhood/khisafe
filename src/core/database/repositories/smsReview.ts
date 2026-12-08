import { nowIso, safeLocalDate, transactionDatetime } from '../../../shared/utils/dates';
import type {
  LedgerTransaction,
  PaymentMethod,
  TransactionType,
} from '../../../shared/types/domain';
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

export type PendingSmsTransaction = {
  id: string;
  fingerprint: string;
  smsReferenceHash: string | null;
  referenceId: string | null;
  maskedAccount: string | null;
  type: SmsTransactionType;
  amountPaise: number;
  localDate: string;
  localTime: string | null;
  merchant: string | null;
  paymentMethod: PaymentMethod | null;
  confidence: number;
  categoryId: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  linkedTransactionId: string | null;
  status: 'pending' | 'dismissed' | 'confirmed';
  transactionId: string | null;
  institutionCode?: string | null;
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
  sms_reference_hash: string | null;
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
  institution_code?: string | null;
  created_at: string;
  updated_at: string;
};

let confirmationQueue: Promise<void> = Promise.resolve();
const AUTO_ADDED_FINGERPRINT_PREFIX = 'sms_auto_added_fingerprint:';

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
  sms_reference_hash = NULL,
  institution_code = NULL,
  created_at = '1970-01-01T00:00:00.000Z',
  updated_at = '1970-01-01T00:00:00.000Z'
`;

function mapPendingSms(row: PendingSmsRow): PendingSmsTransaction {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    smsReferenceHash: row.sms_reference_hash,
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

export async function listPendingSmsTransactions(db: DbClient): Promise<PendingSmsTransaction[]> {
  const rows = await db.all<PendingSmsRow>(
    `SELECT * FROM pending_sms_transactions
     WHERE status = 'pending' 
     ORDER BY created_at DESC`,
  );

  return rows.map(mapPendingSms);
}

export async function countPendingSmsTransactions(db: DbClient): Promise<number> {
  const row = await db.get<{ count: number }>(
    "SELECT COUNT(*) AS count FROM pending_sms_transactions WHERE status = 'pending'",
  );
  return row?.count ?? 0;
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
  await notifyDataChanged('sms');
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
  await notifyDataChanged('sms');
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
       transaction_id IS NOT NULL OR institution_code IS NOT NULL OR
       sms_reference_hash IS NOT NULL OR
       created_at != '1970-01-01T00:00:00.000Z' OR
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
        const pending = await transactionDb.get<{
          fingerprint: string;
          sms_reference_hash: string | null;
        }>(
          `SELECT fingerprint, sms_reference_hash
         FROM pending_sms_transactions
         WHERE id = ? AND status = 'pending'`,
          [id],
        );
        if (!pending) {
          throw new ValidationError('This SMS review item is no longer pending');
        }
        await requireUnprocessedSmsFingerprint(transactionDb, pending.fingerprint);

        const transaction = await insertFinalizedSmsTransaction(
          transactionDb,
          input,
          pending.fingerprint,
          pending.sms_reference_hash,
        );
        await recordProcessedSmsFingerprint(transactionDb, pending.fingerprint, transaction.id);
        await transactionDb.run(
          `DELETE FROM pending_sms_transactions
         WHERE id = ? AND status = 'pending' AND fingerprint = ?`,
          [id, pending.fingerprint],
        );
        await requirePendingRowChange(transactionDb);
      }),
    );
    refreshWidgetAfterCommit();
    await notifyDataChanged(['sms', 'transactions']);
  });
  confirmationQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  await operation;
}

export async function autoAddSmsTransaction(
  db: DbClient,
  fingerprint: string,
  input: ConfirmPendingSmsInput,
  smsReferenceHash: string | null = null,
): Promise<LedgerTransaction | null> {
  let created: LedgerTransaction | null = null;
  const operation = confirmationQueue.then(async () => {
    requirePositivePaise(input.amountPaise);
    requireLocalDate(input.localDate);
    requireNotFutureTransactionDate(input.type, input.localDate);
    requireSmsTime(input.localTime);
    await withSqliteBusyRetry(() =>
      db.withExclusiveTransaction(async (transactionDb) => {
        const markerKey = `${AUTO_ADDED_FINGERPRINT_PREFIX}${fingerprint}`;
        const duplicate = await transactionDb.get<{ duplicate: number }>(
          `SELECT EXISTS(
             SELECT 1 FROM pending_sms_transactions WHERE fingerprint = ?
             UNION ALL
             SELECT 1 FROM transactions WHERE sms_fingerprint = ?
             UNION ALL
             SELECT 1 FROM app_settings WHERE key = ?
           ) AS duplicate`,
          [fingerprint, fingerprint, markerKey],
        );
        if (duplicate?.duplicate) return;

        created = await insertFinalizedSmsTransaction(
          transactionDb,
          input,
          fingerprint,
          smsReferenceHash,
        );
        await recordProcessedSmsFingerprint(transactionDb, fingerprint, created.id);
      }),
    );
    if (created) {
      refreshWidgetAfterCommit();
      await notifyDataChanged(['sms', 'transactions']);
    }
  });
  confirmationQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  await operation;
  return created;
}

async function insertFinalizedSmsTransaction(
  db: DbClient,
  input: ConfirmPendingSmsInput,
  fingerprint: string,
  smsReferenceHash: string | null,
): Promise<LedgerTransaction> {
  const transaction = await insertTransaction(db, {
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
  await db.run(
    `UPDATE transactions
     SET sms_fingerprint = ?, sms_reference_hash = ?
     WHERE id = ? AND sms_fingerprint IS NULL`,
    [fingerprint, smsReferenceHash, transaction.id],
  );
  await requireDatabaseRowChange(db, 'Could not persist SMS transaction metadata');
  return transaction;
}

async function requireUnprocessedSmsFingerprint(db: DbClient, fingerprint: string): Promise<void> {
  const markerKey = `${AUTO_ADDED_FINGERPRINT_PREFIX}${fingerprint}`;
  const processed = await db.get<{ processed: number }>(
    `SELECT EXISTS(
       SELECT 1 FROM transactions WHERE sms_fingerprint = ?
       UNION ALL
       SELECT 1 FROM app_settings WHERE key = ?
     ) AS processed`,
    [fingerprint, markerKey],
  );
  if (processed?.processed) {
    throw new ValidationError('This SMS transaction has already been processed');
  }
}

async function recordProcessedSmsFingerprint(
  db: DbClient,
  fingerprint: string,
  transactionId: string,
): Promise<void> {
  await db.run(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO NOTHING`,
    [`${AUTO_ADDED_FINGERPRINT_PREFIX}${fingerprint}`, transactionId],
  );
  await requireDatabaseRowChange(db, 'Could not persist SMS fingerprint marker');
}

async function requirePendingRowChange(db: DbClient): Promise<void> {
  await requireDatabaseRowChange(db, 'This SMS review item is no longer pending');
}

async function requireDatabaseRowChange(db: DbClient, message: string): Promise<void> {
  const result = await db.get<{ count: number }>('SELECT changes() AS count');
  if (result?.count !== 1) {
    throw new ValidationError(message);
  }
}

function requireSmsTime(value: string | null): void {
  if (value !== null && !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) {
    throw new ValidationError('SMS transaction time must be HH:mm or HH:mm:ss');
  }
}
