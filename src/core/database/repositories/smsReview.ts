import { nowIso, safeLocalDate, transactionDatetime } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import type {
  AccountType,
  LedgerTransaction,
  PaymentMethod,
  TransactionType,
} from '../../../shared/types/domain';
import {
  TRANSFER_WINDOW_MS,
  evaluateTransferCandidateMatch,
  type SmsTransferCandidate,
  type SmsTransferCandidateLeg,
  type SmsTransferCandidateStatus,
  type SmsTransferUtrStatus,
} from '../../../features/sms-import/services/smsTransferMatching';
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
  receivedAtMs?: number | null;
  referenceHash?: string | null;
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
  received_at_ms?: number | null;
  reference_hash?: string | null;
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
  received_at_ms = NULL,
  reference_hash = NULL,
  institution_code = NULL,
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
    receivedAtMs: row.received_at_ms ?? null,
    referenceHash: row.reference_hash ?? null,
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
      await transactionDb.run(
        `UPDATE sms_transfer_candidates
         SET status = 'rejected', updated_at = ?
         WHERE status = 'pending' AND (debit_pending_sms_id = ? OR credit_pending_sms_id = ?)`,
        [nowIso(), id, id],
      );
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
      await transactionDb.run(
        `UPDATE sms_transfer_candidates
         SET status = 'rejected', updated_at = ?
         WHERE status = 'pending' AND (debit_pending_sms_id = ? OR credit_pending_sms_id = ?)`,
        [nowIso(), id, id],
      );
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
       transaction_id IS NOT NULL OR received_at_ms IS NOT NULL OR
       reference_hash IS NOT NULL OR institution_code IS NOT NULL OR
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
        await transactionDb.run(
          `UPDATE pending_sms_transactions SET status = 'confirmed', updated_at = ?
         WHERE id = ? AND status = 'pending'`,
          [nowIso(), id],
        );
        await requirePendingRowChange(transactionDb);

        const transaction = await insertFinalizedSmsTransaction(transactionDb, input);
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
        await transactionDb.run(
          `UPDATE sms_transfer_candidates
           SET status = 'rejected', updated_at = ?
           WHERE status = 'pending' AND (debit_pending_sms_id = ? OR credit_pending_sms_id = ?)`,
          [nowIso(), id, id],
        );
      }),
    );
    refreshWidgetAfterCommit();
    await notifyDataChanged('sms');
    await notifyDataChanged('transactions');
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
             SELECT 1 FROM app_settings WHERE key = ?
           ) AS duplicate`,
          [fingerprint, markerKey],
        );
        if (duplicate?.duplicate) return;

        created = await insertFinalizedSmsTransaction(transactionDb, input);
        await transactionDb.run(
          `INSERT INTO app_settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO NOTHING`,
          [markerKey, created.id],
        );
      }),
    );
    if (created) {
      refreshWidgetAfterCommit();
      await notifyDataChanged('sms');
      await notifyDataChanged('transactions');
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
): Promise<LedgerTransaction> {
  return insertTransaction(db, {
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

type TransferCandidateRow = {
  id: string;
  debit_pending_sms_id: string;
  credit_pending_sms_id: string;
  source_account_id: string;
  destination_account_id: string;
  amount_paise: number;
  utr_status: SmsTransferUtrStatus;
  status: SmsTransferCandidateStatus;
  transfer_transaction_id: string | null;
  created_at: string;
  updated_at: string;
};

function mapTransferCandidate(row: TransferCandidateRow): SmsTransferCandidate {
  return {
    id: row.id,
    debitPendingSmsId: row.debit_pending_sms_id,
    creditPendingSmsId: row.credit_pending_sms_id,
    sourceAccountId: row.source_account_id,
    destinationAccountId: row.destination_account_id,
    amountPaise: row.amount_paise,
    utrStatus: row.utr_status,
    status: row.status,
    transferTransactionId: row.transfer_transaction_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listPendingSmsTransferCandidates(
  db: DbClient,
): Promise<SmsTransferCandidate[]> {
  const rows = await db.all<TransferCandidateRow>(
    `SELECT c.*
     FROM sms_transfer_candidates c
     JOIN pending_sms_transactions d ON d.id = c.debit_pending_sms_id
     JOIN pending_sms_transactions cr ON cr.id = c.credit_pending_sms_id
     WHERE c.status = 'pending'
       AND d.status = 'pending'
       AND cr.status = 'pending'
     ORDER BY c.created_at DESC`,
  );
  return rows.map(mapTransferCandidate);
}

export async function findAndCreateTransferCandidateForPendingSms(
  db: DbClient,
  pendingSmsId: string,
): Promise<SmsTransferCandidate | null> {
  let createdCandidate: SmsTransferCandidate | null = null;
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      const incomingRow = await transactionDb.get<PendingSmsRow>(
        "SELECT * FROM pending_sms_transactions WHERE id = ? AND status = 'pending'",
        [pendingSmsId],
      );
      if (!incomingRow || incomingRow.received_at_ms == null) return;
      if (incomingRow.suggested_type !== 'expense' && incomingRow.suggested_type !== 'income') {
        return;
      }

      const oppositeType = incomingRow.suggested_type === 'expense' ? 'income' : 'expense';
      const minTime = incomingRow.received_at_ms - TRANSFER_WINDOW_MS;
      const maxTime = incomingRow.received_at_ms + TRANSFER_WINDOW_MS;

      const activeAccounts = await transactionDb.all<{ id: string; type: AccountType }>(
        'SELECT id, type FROM accounts WHERE is_archived = 0',
      );
      const activeAccountTypesById = new Map(activeAccounts.map((acc) => [acc.id, acc.type]));

      const candidateRows = await transactionDb.all<TransferCandidateRow>(
        "SELECT * FROM sms_transfer_candidates WHERE status IN ('pending', 'confirmed', 'rejected')",
      );
      const alreadyPairedSmsIds = new Set<string>();
      const rejectedPairKeys = new Set<string>();
      for (const row of candidateRows) {
        if (row.status === 'pending' || row.status === 'confirmed') {
          alreadyPairedSmsIds.add(row.debit_pending_sms_id);
          alreadyPairedSmsIds.add(row.credit_pending_sms_id);
        } else if (row.status === 'rejected') {
          rejectedPairKeys.add(`${row.debit_pending_sms_id}|${row.credit_pending_sms_id}`);
        }
      }

      const oppositeRows = await transactionDb.all<PendingSmsRow>(
        `SELECT * FROM pending_sms_transactions
         WHERE status = 'pending'
           AND suggested_type = ?
           AND amount_paise = ?
           AND received_at_ms IS NOT NULL
           AND received_at_ms BETWEEN ? AND ?`,
        [oppositeType, incomingRow.amount_paise, minTime, maxTime],
      );

      const toLeg = (row: PendingSmsRow): SmsTransferCandidateLeg => ({
        id: row.id,
        type: row.suggested_type,
        amountPaise: row.amount_paise,
        accountId: row.account_id,
        paymentMethod: row.payment_method,
        merchant: row.merchant,
        receivedAtMs: row.received_at_ms ?? null,
        referenceHash: row.reference_hash ?? null,
      });

      const evaluation = evaluateTransferCandidateMatch(
        toLeg(incomingRow),
        oppositeRows.map(toLeg),
        activeAccountTypesById,
        alreadyPairedSmsIds,
        rejectedPairKeys,
      );

      if (evaluation.kind !== 'unique') return;

      const timestamp = nowIso();
      const id = createId();
      await transactionDb.run(
        `INSERT INTO sms_transfer_candidates (
           id, debit_pending_sms_id, credit_pending_sms_id,
           source_account_id, destination_account_id,
           amount_paise, utr_status, status, transfer_transaction_id,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)
         ON CONFLICT(debit_pending_sms_id, credit_pending_sms_id) DO NOTHING`,
        [
          id,
          evaluation.debitPendingSmsId,
          evaluation.creditPendingSmsId,
          evaluation.sourceAccountId,
          evaluation.destinationAccountId,
          evaluation.amountPaise,
          evaluation.utrStatus,
          timestamp,
          timestamp,
        ],
      );
      const inserted = await transactionDb.get<TransferCandidateRow>(
        `SELECT * FROM sms_transfer_candidates
         WHERE debit_pending_sms_id = ? AND credit_pending_sms_id = ? AND status = 'pending'`,
        [evaluation.debitPendingSmsId, evaluation.creditPendingSmsId],
      );
      createdCandidate = inserted ? mapTransferCandidate(inserted) : null;
    }),
  );
  if (createdCandidate) {
    await notifyDataChanged('sms');
  }
  return createdCandidate;
}

export async function confirmSmsTransferCandidate(
  db: DbClient,
  candidateId: string,
): Promise<LedgerTransaction> {
  let transferTx: LedgerTransaction | null = null;
  let alreadyConfirmed = false;
  const operation = confirmationQueue.then(async () => {
    await withSqliteBusyRetry(() =>
      db.withExclusiveTransaction(async (transactionDb) => {
        const candidate = await transactionDb.get<TransferCandidateRow>(
          'SELECT * FROM sms_transfer_candidates WHERE id = ?',
          [candidateId],
        );
        if (!candidate) {
          throw new ValidationError('Transfer suggestion no longer exists');
        }
        if (candidate.status === 'confirmed' && candidate.transfer_transaction_id) {
          const existingRow = await transactionDb.get<{
            id: string;
            type: TransactionType;
            amount_paise: number;
            category_id: string | null;
            account_id: string | null;
            counterparty_account_id: string | null;
            payment_method: PaymentMethod | null;
            local_date: string;
            local_time: string | null;
            note: string | null;
            merchant: string | null;
            loan_id: string | null;
            linked_transaction_id: string | null;
            created_at: string;
            updated_at: string;
          }>('SELECT * FROM transactions WHERE id = ?', [candidate.transfer_transaction_id]);
          if (existingRow) {
            alreadyConfirmed = true;
            transferTx = {
              id: existingRow.id,
              type: existingRow.type,
              amountPaise: existingRow.amount_paise,
              categoryId: existingRow.category_id,
              accountId: existingRow.account_id,
              counterpartyAccountId: existingRow.counterparty_account_id,
              paymentMethod: existingRow.payment_method,
              localDate: existingRow.local_date,
              localTime: existingRow.local_time,
              note: existingRow.note,
              merchant: existingRow.merchant,
              loanId: existingRow.loan_id,
              linkedTransactionId: existingRow.linked_transaction_id,
              createdAt: existingRow.created_at,
              updatedAt: existingRow.updated_at,
            };
            return;
          }
        }
        if (candidate.status !== 'pending') {
          throw new ValidationError('This transfer suggestion is no longer pending');
        }

        const debitRow = await transactionDb.get<PendingSmsRow>(
          "SELECT * FROM pending_sms_transactions WHERE id = ? AND status = 'pending'",
          [candidate.debit_pending_sms_id],
        );
        const creditRow = await transactionDb.get<PendingSmsRow>(
          "SELECT * FROM pending_sms_transactions WHERE id = ? AND status = 'pending'",
          [candidate.credit_pending_sms_id],
        );
        if (!debitRow || !creditRow) {
          throw new ValidationError('One or both SMS items are no longer pending');
        }

        const created = await insertTransaction(transactionDb, {
          type: 'transfer',
          amountPaise: candidate.amount_paise,
          categoryId: null,
          accountId: candidate.source_account_id,
          counterpartyAccountId: candidate.destination_account_id,
          paymentMethod: null,
          localDate: safeLocalDate(debitRow.local_date),
          localTime: debitRow.local_time,
          note: null,
          merchant: null,
          loanId: null,
          linkedTransactionId: null,
        });

        const timestamp = nowIso();
        await transactionDb.run(
          `UPDATE sms_transfer_candidates
           SET status = 'confirmed', transfer_transaction_id = ?, updated_at = ?
           WHERE id = ? AND status = 'pending'`,
          [created.id, timestamp, candidateId],
        );
        await requirePendingRowChange(transactionDb);

        await transactionDb.run(
          `UPDATE pending_sms_transactions
           SET status = 'confirmed', transaction_id = ?, updated_at = ?
           WHERE id = ? AND status = 'pending'`,
          [created.id, timestamp, candidate.debit_pending_sms_id],
        );
        await requirePendingRowChange(transactionDb);

        await transactionDb.run(
          `UPDATE pending_sms_transactions
           SET status = 'confirmed', transaction_id = ?, updated_at = ?
           WHERE id = ? AND status = 'pending'`,
          [created.id, timestamp, candidate.credit_pending_sms_id],
        );
        await requirePendingRowChange(transactionDb);

        await transactionDb.run(
          `UPDATE sms_transfer_candidates
           SET status = 'rejected', updated_at = ?
           WHERE id <> ? AND status = 'pending'
             AND (debit_pending_sms_id IN (?, ?) OR credit_pending_sms_id IN (?, ?))`,
          [
            timestamp,
            candidateId,
            candidate.debit_pending_sms_id,
            candidate.credit_pending_sms_id,
            candidate.debit_pending_sms_id,
            candidate.credit_pending_sms_id,
          ],
        );

        transferTx = created;
      }),
    );
    if (!alreadyConfirmed) {
      refreshWidgetAfterCommit();
      await notifyDataChanged('sms');
      await notifyDataChanged('transactions');
    }
  });
  confirmationQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  await operation;
  if (!transferTx) {
    throw new Error('Failed to confirm SMS transfer');
  }
  return transferTx;
}

export async function rejectSmsTransferCandidate(
  db: DbClient,
  candidateId: string,
): Promise<void> {
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run(
        `UPDATE sms_transfer_candidates
         SET status = 'rejected', updated_at = ?
         WHERE id = ? AND status = 'pending'`,
        [nowIso(), candidateId],
      );
    }),
  );
  await notifyDataChanged('sms');
}
