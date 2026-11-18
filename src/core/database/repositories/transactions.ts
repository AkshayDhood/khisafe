import { NativeModules } from 'react-native';
import {
  refundsAgainstOriginal,
  remainingRefundable,
} from '../../../features/home/services/accounting';
import {
  isFutureLocalDate,
  nowIso,
  toLocalDateString,
  transactionDatetime,
} from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import type {
  LedgerTransaction,
  PaymentMethod,
  TransactionType,
} from '../../../shared/types/domain';
import {
  ValidationError,
  assertCanDeleteTransaction,
  validateTransactionInput,
} from '../../../shared/utils/validation';
import type { DbClient } from '../connection/adapter';
import { mapTransaction, type TransactionRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';
import { withSqliteBusyRetry } from '../connection/sqliteBusy';
import { listAccounts } from './accounts';

export type TransactionFilters = {
  search?: string;
  types?: TransactionType[];
  categoryId?: string;
  linkedTransactionId?: string;
  accountId?: string;
  paymentMethod?: PaymentMethod;
  minPaise?: number;
  maxPaise?: number;
  startDate?: string;
  endDate?: string;
  sort?: 'newest' | 'oldest';
};

export async function listTransactions(
  db: DbClient,
  filters: TransactionFilters = {},
): Promise<LedgerTransaction[]> {
  const today = toLocalDateString();
  if (filters.startDate && isFutureLocalDate(filters.startDate, today)) {
    throw new ValidationError('Date filters cannot be in the future');
  }
  if (filters.endDate && isFutureLocalDate(filters.endDate, today)) {
    throw new ValidationError('Date filters cannot be in the future');
  }
  const clauses: string[] = [];
  const params: (string | number | null)[] = [];

  if (filters.types?.length) {
    clauses.push(`type IN (${filters.types.map(() => '?').join(', ')})`);
    params.push(...filters.types);
  }
  if (filters.categoryId) {
    clauses.push('category_id = ?');
    params.push(filters.categoryId);
  }
  if (filters.linkedTransactionId) {
    clauses.push('linked_transaction_id = ?');
    params.push(filters.linkedTransactionId);
  }
  if (filters.accountId) {
    clauses.push('(account_id = ? OR counterparty_account_id = ?)');
    params.push(filters.accountId, filters.accountId);
  }
  if (filters.paymentMethod) {
    clauses.push('payment_method = ?');
    params.push(filters.paymentMethod);
  }
  if (filters.minPaise != null) {
    clauses.push('amount_paise >= ?');
    params.push(filters.minPaise);
  }
  if (filters.maxPaise != null) {
    clauses.push('amount_paise <= ?');
    params.push(filters.maxPaise);
  }
  if (filters.startDate) {
    clauses.push('local_date >= ?');
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    clauses.push('local_date <= ?');
    params.push(filters.endDate);
  }
  if (filters.search?.trim()) {
    const term = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(`(
      LOWER(COALESCE(note, '')) LIKE ? OR
      LOWER(COALESCE(merchant, '')) LIKE ? OR
      category_id IN (SELECT id FROM categories WHERE LOWER(name) LIKE ?)
    )`);
    params.push(term, term, term);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const order =
    filters.sort === 'oldest'
      ? "COALESCE(transaction_datetime, local_date || 'T00:00:00') ASC, created_at ASC"
      : "COALESCE(transaction_datetime, local_date || 'T00:00:00') DESC, created_at DESC";
  const rows = await db.all<TransactionRow>(
    `SELECT * FROM transactions ${where} ORDER BY ${order}`,
    params,
  );
  return rows.map(mapTransaction);
}

export async function getTransaction(
  db: DbClient,
  id: string,
): Promise<LedgerTransaction | undefined> {
  const row = await db.get<TransactionRow>('SELECT * FROM transactions WHERE id = ?', [id]);
  return row ? mapTransaction(row) : undefined;
}

export type UpsertTransactionInput = {
  type: TransactionType;
  amountPaise: number;
  categoryId: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  paymentMethod: PaymentMethod | null;
  localDate: string;
  localTime?: string | null;
  note: string | null;
  merchant: string | null;
  loanId?: string | null;
  linkedTransactionId?: string | null;
};

export function refreshWidgetAfterCommit(): void {
  NativeModules?.WidgetModule?.refreshWidget();
}

export async function createTransaction(
  db: DbClient,
  input: UpsertTransactionInput,
): Promise<LedgerTransaction> {
  const created = await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction((transactionDb) => insertTransaction(transactionDb, input)),
  );
  refreshWidgetAfterCommit();
  await notifyDataChanged();
  return created;
}

export async function insertTransaction(
  db: DbClient,
  input: UpsertTransactionInput,
  id = createId(),
): Promise<LedgerTransaction> {
  const originalExpense =
    input.type === 'refund' && input.linkedTransactionId
      ? await getTransaction(db, input.linkedTransactionId)
      : undefined;
  if (input.type === 'refund' && (!originalExpense || originalExpense.type !== 'expense')) {
    throw new ValidationError('Refunds can only be applied to expenses');
  }
  const categoryId =
    input.type === 'refund' ? (originalExpense?.categoryId ?? null) : input.categoryId;
  const accounts = await listAccounts(db, true);
  validateTransactionInput({
    ...input,
    categoryId,
    loanId: input.loanId ?? null,
    linkedTransactionId: input.linkedTransactionId ?? null,
    accounts,
  });
  await validateCategory(db, input.type, categoryId);
  if (input.type === 'refund' && input.linkedTransactionId) {
    const original = originalExpense;
    if (!original || original.type !== 'expense') {
      throw new ValidationError('Refunds can only be applied to expenses');
    }
    const all = await listTransactions(db, {
      types: ['refund'],
      linkedTransactionId: original.id,
    });
    if (remainingRefundable(original, all) < input.amountPaise) {
      throw new ValidationError('Refund cannot exceed the original expense');
    }
  }
  const timestamp = nowIso();
  const canonicalDatetime = transactionDatetime(input.localDate, input.localTime);
  const paymentMethod =
    input.type === 'expense' &&
    accounts.find((item) => item.id === input.accountId)?.type === 'credit_card'
      ? 'credit_card'
      : input.paymentMethod;
  await db.run(
    `INSERT INTO transactions (
      id, type, amount_paise, category_id, account_id, counterparty_account_id, payment_method,
      local_date, note, merchant, loan_id, linked_transaction_id, created_at, updated_at, local_time, transaction_datetime
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.type,
      input.amountPaise,
      categoryId,
      input.accountId,
      input.counterpartyAccountId,
      paymentMethod,
      input.localDate,
      input.note,
      input.merchant,
      input.loanId ?? null,
      input.linkedTransactionId ?? null,
      timestamp,
      timestamp,
      input.localTime ?? null,
      canonicalDatetime,
    ],
  );
  const created = await getTransaction(db, id);
  if (!created) {
    throw new Error('Failed to create transaction');
  }

  return created;
}

export async function updateTransaction(
  db: DbClient,
  id: string,
  input: UpsertTransactionInput,
): Promise<void> {
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      const existing = await getTransaction(transactionDb, id);
      if (!existing) {
        throw new ValidationError('Transaction not found');
      }
      if (existing.type !== input.type) {
        throw new ValidationError('Transaction type cannot be changed');
      }
      if (
        existing.type === 'loan_given' ||
        existing.type === 'loan_received' ||
        existing.type === 'loan_repayment'
      ) {
        throw new ValidationError('Edit this record from the Loans tab');
      }
      const accounts = await listAccounts(transactionDb, true);
      const linkedTransactionId = input.linkedTransactionId ?? existing.linkedTransactionId;
      const refundOriginal =
        existing.type === 'refund' && linkedTransactionId
          ? await getTransaction(transactionDb, linkedTransactionId)
          : undefined;
      if (existing.type === 'refund' && (!refundOriginal || refundOriginal.type !== 'expense')) {
        throw new ValidationError('Refunds can only be applied to expenses');
      }
      const categoryId =
        existing.type === 'refund' ? (refundOriginal?.categoryId ?? null) : input.categoryId;
      validateTransactionInput({
        ...input,
        categoryId,
        loanId: existing.loanId,
        linkedTransactionId,
        accounts,
      });
      await validateCategory(
        transactionDb,
        input.type,
        categoryId,
        categoryId === existing.categoryId,
      );
      if (existing.type === 'expense') {
        const all = await listTransactions(transactionDb, {
          types: ['refund'],
          linkedTransactionId: existing.id,
        });
        if (
          remainingRefundable(existing, all) < 0 ||
          refundsAgainstOriginal(existing, all) > input.amountPaise
        ) {
          throw new ValidationError('Expense cannot be reduced below its refunded amount');
        }
      }
      if (existing.type === 'refund' && refundOriginal) {
        const all = await listTransactions(transactionDb, {
          types: ['refund'],
          linkedTransactionId: refundOriginal.id,
        });
        if (remainingRefundable(refundOriginal, all, existing.id) < input.amountPaise) {
          throw new ValidationError('Refund cannot exceed the original expense');
        }
      }
      const paymentMethod =
        input.type === 'expense' &&
        accounts.find((item) => item.id === input.accountId)?.type === 'credit_card'
          ? 'credit_card'
          : input.paymentMethod;
      await transactionDb.run(
        `UPDATE transactions SET
        amount_paise = ?, category_id = ?, account_id = ?, counterparty_account_id = ?, payment_method = ?,
        local_date = ?, note = ?, merchant = ?, linked_transaction_id = ?, updated_at = ?, local_time = ?,
        transaction_datetime = ?
       WHERE id = ?`,
        [
          input.amountPaise,
          categoryId,
          input.accountId,
          input.counterpartyAccountId,
          paymentMethod,
          input.localDate,
          input.note,
          input.merchant,
          linkedTransactionId,
          nowIso(),
          input.localTime ?? null,
          transactionDatetime(input.localDate, input.localTime),
          id,
        ],
      );
    }),
  );

  refreshWidgetAfterCommit();

  await notifyDataChanged();
}

async function validateCategory(
  db: DbClient,
  type: TransactionType,
  categoryId: string | null,
  allowArchived = type === 'refund',
): Promise<void> {
  const expectedKind =
    type === 'income' ? 'income' : ['expense', 'refund'].includes(type) ? 'expense' : null;
  if (!expectedKind) {
    if (categoryId) {
      throw new ValidationError('This transaction type cannot have a category');
    }
    return;
  }
  if (!categoryId) {
    throw new ValidationError('Category is required');
  }
  const category = await db.get<{ kind: string; is_archived: number }>(
    'SELECT kind, is_archived FROM categories WHERE id = ?',
    [categoryId],
  );
  if (!category || category.kind !== expectedKind || (category.is_archived && !allowArchived)) {
    throw new ValidationError(`Choose an active ${expectedKind} category`);
  }
}

export async function deleteTransaction(db: DbClient, id: string): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    const existing = await getTransaction(transactionDb, id);
    if (!existing) {
      return;
    }
    if (existing.type === 'loan_repayment') {
      throw new ValidationError('Delete repayments from the loan screen');
    }
    if (existing.type === 'loan_given' || existing.type === 'loan_received') {
      throw new ValidationError('Delete loans from the Loans tab');
    }
    if (existing.type === 'expense') {
      const refunds = await listTransactions(transactionDb, {
        types: ['refund'],
        linkedTransactionId: existing.id,
      });
      assertCanDeleteTransaction(existing, refunds, []);
    }
    // pending_sms_transactions can reference either the pending review or the
    // confirmed ledger row. Detach those links before deleting the ledger row
    // so foreign keys cannot leave a partially deleted or constrained state.
    await transactionDb.run(
      'UPDATE pending_sms_transactions SET linked_transaction_id = NULL WHERE linked_transaction_id = ?',
      [id],
    );
    await transactionDb.run(
      'UPDATE pending_sms_transactions SET transaction_id = NULL WHERE transaction_id = ?',
      [id],
    );
    await transactionDb.run('DELETE FROM transactions WHERE id = ?', [id]);
  });

  refreshWidgetAfterCommit();

  await notifyDataChanged();
}
