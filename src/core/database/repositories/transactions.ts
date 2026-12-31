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
  Account,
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
import { refreshWidgetAfterCommit } from './widgetRefresh';
import { sanitizeMerchantForPersistence } from '../../../shared/utils/merchantSanitization';

export { refreshWidgetAfterCommit };

type TransactionFilters = {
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
  limit?: number;
  offset?: number;
  creditCardAccountIds?: string[];
  kind?: 'all' | 'expense' | 'income' | 'credit_card_dues';
};

function buildTransactionWhere(
  filters: TransactionFilters,
  today = toLocalDateString(),
): { where: string; params: (string | number | null)[] } {
  if (filters.startDate && isFutureLocalDate(filters.startDate, today)) {
    throw new ValidationError('Date filters cannot be in the future');
  }
  if (filters.endDate && isFutureLocalDate(filters.endDate, today)) {
    throw new ValidationError('Date filters cannot be in the future');
  }
  const clauses: string[] = [];
  const params: (string | number | null)[] = [];

  if (filters.kind === 'expense') {
    clauses.push("type IN ('expense', 'refund')");
  } else if (filters.kind === 'income') {
    clauses.push("type = 'income'");
  } else if (filters.kind === 'credit_card_dues') {
    const cardIds = filters.creditCardAccountIds ?? [];
    if (cardIds.length > 0) {
      const placeholders = cardIds.map(() => '?').join(', ');
      clauses.push(`(
        (type IN ('expense', 'refund') AND account_id IN (${placeholders})) OR
        (type = 'credit_card_payment' AND counterparty_account_id IN (${placeholders})) OR
        (type = 'transfer' AND (account_id IN (${placeholders}) OR counterparty_account_id IN (${placeholders})))
      )`);
      params.push(...cardIds, ...cardIds, ...cardIds, ...cardIds);
    } else {
      clauses.push('1 = 0');
    }
  } else if (filters.types?.length) {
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
      category_id IN (SELECT id FROM categories WHERE LOWER(name) LIKE ?) OR
      account_id IN (SELECT id FROM accounts WHERE LOWER(name) LIKE ?) OR
      counterparty_account_id IN (SELECT id FROM accounts WHERE LOWER(name) LIKE ?)
    )`);
    params.push(term, term, term, term, term);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return { where, params };
}

export async function listTransactions(
  db: DbClient,
  filters: TransactionFilters = {},
): Promise<LedgerTransaction[]> {
  const { where, params } = buildTransactionWhere(filters);
  const order =
    filters.sort === 'oldest'
      ? "COALESCE(transaction_datetime, local_date || 'T00:00:00') ASC, created_at ASC"
      : "COALESCE(transaction_datetime, local_date || 'T00:00:00') DESC, created_at DESC";

  let sql = `SELECT * FROM transactions ${where} ORDER BY ${order}`;
  const queryParams = [...params];
  if (filters.limit != null && filters.limit > 0) {
    sql += ' LIMIT ?';
    queryParams.push(filters.limit);
    if (filters.offset != null && filters.offset > 0) {
      sql += ' OFFSET ?';
      queryParams.push(filters.offset);
    }
  }

  const rows = await db.all<TransactionRow>(sql, queryParams);
  return rows.map(mapTransaction);
}

export type IncomeExpenseSummary = {
  incomePaise: number;
  expensePaise: number;
  netPaise: number;
};

export async function getIncomeExpenseTotals(
  db: DbClient,
  startDate: string,
  endDate: string,
): Promise<IncomeExpenseSummary> {
  const row = await db.get<{ income_paise: number; expense_paise: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount_paise ELSE 0 END), 0) AS income_paise,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_paise WHEN type = 'refund' THEN -amount_paise ELSE 0 END), 0) AS expense_paise
     FROM transactions
     WHERE local_date >= ? AND local_date <= ?`,
    [startDate, endDate],
  );
  const incomePaise = row?.income_paise ?? 0;
  const expensePaise = row?.expense_paise ?? 0;
  return {
    incomePaise,
    expensePaise,
    netPaise: incomePaise - expensePaise,
  };
}

export async function getMonthlyIncomeExpenseTotals(
  db: DbClient,
  startDate: string,
  endDate: string,
): Promise<Map<string, IncomeExpenseSummary>> {
  const rows = await db.all<{
    year_month: string;
    income_paise: number;
    expense_paise: number;
  }>(
    `SELECT
       substr(local_date, 1, 7) AS year_month,
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount_paise ELSE 0 END), 0) AS income_paise,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_paise WHEN type = 'refund' THEN -amount_paise ELSE 0 END), 0) AS expense_paise
     FROM transactions
     WHERE local_date >= ? AND local_date <= ?
     GROUP BY year_month`,
    [startDate, endDate],
  );
  const result = new Map<string, IncomeExpenseSummary>();
  for (const row of rows) {
    const incomePaise = row.income_paise ?? 0;
    const expensePaise = row.expense_paise ?? 0;
    result.set(row.year_month, {
      incomePaise,
      expensePaise,
      netPaise: incomePaise - expensePaise,
    });
  }
  return result;
}

export async function getCategoryExpenseTotals(
  db: DbClient,
  startDate: string,
  endDate: string,
): Promise<Map<string, number>> {
  const rows = await db.all<{ category_id: string; total_paise: number }>(
    `SELECT
       category_id,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_paise WHEN type = 'refund' THEN -amount_paise ELSE 0 END), 0) AS total_paise
     FROM transactions
     WHERE category_id IS NOT NULL AND local_date >= ? AND local_date <= ?
     GROUP BY category_id
     HAVING total_paise != 0
     ORDER BY total_paise DESC`,
    [startDate, endDate],
  );
  const map = new Map<string, number>();
  for (const row of rows) {
    if (row.category_id) {
      map.set(row.category_id, row.total_paise);
    }
  }
  return map;
}

export async function getCategoryIncomeTotals(
  db: DbClient,
  startDate: string,
  endDate: string,
): Promise<Map<string, number>> {
  const rows = await db.all<{ category_id: string; total_paise: number }>(
    `SELECT
       category_id,
       COALESCE(SUM(CASE WHEN type = 'income' THEN amount_paise ELSE 0 END), 0) AS total_paise
     FROM transactions
     WHERE category_id IS NOT NULL AND type = 'income' AND local_date >= ? AND local_date <= ?
     GROUP BY category_id
     HAVING total_paise > 0
     ORDER BY total_paise DESC`,
    [startDate, endDate],
  );
  const map = new Map<string, number>();
  for (const row of rows) {
    if (row.category_id) {
      map.set(row.category_id, row.total_paise);
    }
  }
  return map;
}

export async function getPaymentMethodBreakdown(
  db: DbClient,
  startDate: string,
  endDate: string,
): Promise<Map<string, number>> {
  const rows = await db.all<{ payment_method: string; total_paise: number }>(
    `SELECT
       payment_method,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_paise WHEN type = 'refund' THEN -amount_paise ELSE 0 END), 0) AS total_paise
     FROM transactions
     WHERE payment_method IS NOT NULL AND local_date >= ? AND local_date <= ?
     GROUP BY payment_method
     HAVING total_paise != 0
     ORDER BY total_paise DESC`,
    [startDate, endDate],
  );
  const map = new Map<string, number>();
  for (const row of rows) {
    if (row.payment_method) {
      map.set(row.payment_method, row.total_paise);
    }
  }
  return map;
}

export async function getTransaction(
  db: DbClient,
  id: string,
): Promise<LedgerTransaction | undefined> {
  const row = await db.get<TransactionRow>('SELECT * FROM transactions WHERE id = ?', [id]);
  return row ? mapTransaction(row) : undefined;
}

type UpsertTransactionInput = {
  type: TransactionType;
  amountPaise: number;
  categoryId?: string | null;
  accountId?: string | null;
  counterpartyAccountId?: string | null;
  paymentMethod?: PaymentMethod | null;
  preserveNullPaymentMethod?: boolean;
  localDate: string;
  localTime?: string | null;
  note?: string | null;
  merchant?: string | null;
  linkedTransactionId?: string | null;
};

export type RefundableExpenseItem = LedgerTransaction & {
  refundedPaise: number;
  remainingRefundablePaise: number;
};

export async function listRefundableExpenses(
  db: DbClient,
  limitOrOptions: number | { search?: string; limit?: number; offset?: number } = 30,
): Promise<RefundableExpenseItem[]> {
  const options = typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : limitOrOptions;
  const limit = options.limit && options.limit > 0 ? options.limit : 30;
  const offset = options.offset && options.offset >= 0 ? options.offset : 0;
  const search = options.search?.trim().toLowerCase() ?? '';

  const params: (string | number)[] = [];
  let searchClause = '';
  if (search) {
    const term = `%${search}%`;
    searchClause = `AND (
      LOWER(COALESCE(e.merchant, '')) LIKE ? OR
      LOWER(COALESCE(e.note, '')) LIKE ? OR
      e.category_id IN (SELECT id FROM categories WHERE LOWER(name) LIKE ?)
    )`;
    params.push(term, term, term);
  }
  params.push(limit, offset);

  const sql = `
    SELECT e.*, COALESCE(r.refunded_paise, 0) AS refunded_paise
    FROM transactions e
    LEFT JOIN (
      SELECT linked_transaction_id, SUM(amount_paise) AS refunded_paise
      FROM transactions
      WHERE type = 'refund' AND linked_transaction_id IS NOT NULL
      GROUP BY linked_transaction_id
    ) r ON e.id = r.linked_transaction_id
    WHERE e.type = 'expense'
      AND (e.amount_paise - COALESCE(r.refunded_paise, 0)) > 0
      ${searchClause}
    ORDER BY e.transaction_datetime DESC, e.created_at DESC
    LIMIT ? OFFSET ?
  `;
  const rows = await db.all<TransactionRow & { refunded_paise: number }>(sql, params);
  return rows.map((row) => {
    const tx = mapTransaction(row);
    const refundedPaise = Number(row.refunded_paise ?? 0);
    return {
      ...tx,
      refundedPaise,
      remainingRefundablePaise: tx.amountPaise - refundedPaise,
    };
  });
}

export async function findMatchingRefundExpense(
  db: DbClient,
  amountPaise: number,
  localDate: string,
): Promise<LedgerTransaction | null> {
  const sql = `
    SELECT e.*
    FROM transactions e
    LEFT JOIN (
      SELECT linked_transaction_id, SUM(amount_paise) AS refunded_paise
      FROM transactions
      WHERE type = 'refund' AND linked_transaction_id IS NOT NULL
      GROUP BY linked_transaction_id
    ) r ON e.id = r.linked_transaction_id
    WHERE e.type = 'expense'
      AND e.amount_paise = ?
      AND e.local_date <= ?
      AND e.local_date >= date(?, '-14 days')
      AND (e.amount_paise - COALESCE(r.refunded_paise, 0)) >= ?
    ORDER BY e.transaction_datetime DESC, e.created_at DESC
    LIMIT 2
  `;
  const rows = await db.all<TransactionRow>(sql, [amountPaise, localDate, localDate, amountPaise]);
  return rows.length === 1 && rows[0] ? mapTransaction(rows[0]) : null;
}

export async function hasDuplicateTransaction(
  db: DbClient,
  tx: {
    amountPaise: number;
    type: TransactionType;
    localDate: string;
    localTime?: string | null;
    accountId?: string | null;
  },
): Promise<boolean> {
  const conditions = ['amount_paise = ?', 'type = ?', 'local_date = ?'];
  const params: (string | number)[] = [tx.amountPaise, tx.type, tx.localDate];

  if (tx.localTime) {
    conditions.push('local_time = ?');
    params.push(tx.localTime);
  }

  if (tx.accountId) {
    conditions.push('account_id = ?');
    params.push(tx.accountId);
  }

  const sql = `SELECT 1 FROM transactions WHERE ${conditions.join(' AND ')} LIMIT 1`;
  const row = await db.get<{ 1: number }>(sql, params);
  return Boolean(row);
}

export async function getAccountBalancesAndDues(
  db: DbClient,
  accounts: Account[],
): Promise<{
  accountBalances: { account: Account; balance: number }[];
  dues: number;
}> {
  const [primaryRows, counterpartyRows] = await Promise.all([
    db.all<{ account_id: string; asset_delta: number; card_delta: number }>(
      `SELECT
         t.account_id AS account_id,
         COALESCE(SUM(
           CASE
             WHEN t.type IN ('income', 'refund') THEN t.amount_paise
             WHEN t.type = 'expense' THEN -t.amount_paise
             WHEN t.type IN ('transfer', 'credit_card_payment')
               AND t.counterparty_account_id IS NOT t.account_id THEN -t.amount_paise
             ELSE 0
           END
         ), 0) AS asset_delta,
         COALESCE(SUM(
           CASE
             WHEN t.type = 'expense' THEN t.amount_paise
             WHEN t.type = 'transfer'
               AND t.counterparty_account_id IS NOT t.account_id THEN t.amount_paise
             WHEN t.type = 'refund' THEN -t.amount_paise
             ELSE 0
           END
         ), 0) AS card_delta
       FROM transactions t
       WHERE t.account_id IS NOT NULL
       GROUP BY t.account_id`,
    ),
    db.all<{ account_id: string; asset_delta: number; card_delta: number }>(
      `SELECT
         counterparty_account_id AS account_id,
         COALESCE(SUM(
           CASE
             WHEN type = 'transfer' THEN amount_paise
             WHEN type = 'credit_card_payment' THEN amount_paise
             ELSE 0
           END
         ), 0) AS asset_delta,
         COALESCE(SUM(
           CASE
             WHEN type IN ('credit_card_payment', 'transfer') THEN -amount_paise
             ELSE 0
           END
         ), 0) AS card_delta
       FROM transactions
       WHERE counterparty_account_id IS NOT NULL
         AND counterparty_account_id != COALESCE(account_id, '')
       GROUP BY counterparty_account_id`,
    ),
  ]);

  const assetDeltaByAccount = new Map<string, number>();
  const cardDeltaByAccount = new Map<string, number>();

  for (const row of primaryRows) {
    assetDeltaByAccount.set(
      row.account_id,
      (assetDeltaByAccount.get(row.account_id) ?? 0) + (row.asset_delta ?? 0),
    );
    cardDeltaByAccount.set(
      row.account_id,
      (cardDeltaByAccount.get(row.account_id) ?? 0) + (row.card_delta ?? 0),
    );
  }
  for (const row of counterpartyRows) {
    assetDeltaByAccount.set(
      row.account_id,
      (assetDeltaByAccount.get(row.account_id) ?? 0) + (row.asset_delta ?? 0),
    );
    cardDeltaByAccount.set(
      row.account_id,
      (cardDeltaByAccount.get(row.account_id) ?? 0) + (row.card_delta ?? 0),
    );
  }

  let dues = 0;
  const accountBalances = accounts.map((account) => {
    const delta =
      account.type === 'credit_card'
        ? (cardDeltaByAccount.get(account.id) ?? 0)
        : (assetDeltaByAccount.get(account.id) ?? 0);
    const balance = account.openingBalancePaise + delta;
    if (account.type === 'credit_card' && !account.isArchived) {
      dues += Math.max(0, balance);
    }
    return { account, balance };
  });

  return { accountBalances, dues };
}

type InsertTransactionMetadata = {
  sourceFingerprint?: string | null;
  referenceHmac?: string | null;
  dedupeKey?: string | null;
};

export async function createTransaction(
  db: DbClient,
  input: UpsertTransactionInput,
): Promise<LedgerTransaction> {
  const created = await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction((transactionDb) => insertTransaction(transactionDb, input)),
  );
  refreshWidgetAfterCommit();
  void notifyDataChanged('transactions');
  return created;
}

export async function insertTransaction(
  db: DbClient,
  input: UpsertTransactionInput,
  id = createId(),
  metadata?: InsertTransactionMetadata,
): Promise<LedgerTransaction> {
  const originalExpense =
    input.type === 'refund' && input.linkedTransactionId
      ? await getTransaction(db, input.linkedTransactionId)
      : undefined;
  if (
    input.type === 'refund' &&
    input.linkedTransactionId &&
    (!originalExpense || originalExpense.type !== 'expense')
  ) {
    throw new ValidationError('Refunds can only be applied to expenses');
  }
  const categoryId =
    input.type === 'refund' && input.linkedTransactionId
      ? (originalExpense?.categoryId ?? null)
      : (input.categoryId ?? null);
  const accounts = await listAccounts(db, true);
  const account = accounts.find((item) => item.id === input.accountId);
  const paymentMethod =
    input.paymentMethod ??
    (input.preserveNullPaymentMethod
      ? null
      : (input.type === 'expense' || input.type === 'refund') && account?.type === 'credit_card'
        ? 'credit_card'
        : account?.type === 'cash'
          ? 'cash'
          : 'upi');
  validateTransactionInput({
    type: input.type,
    amountPaise: input.amountPaise,
    categoryId,
    accountId: input.accountId ?? null,
    counterpartyAccountId: input.counterpartyAccountId ?? null,
    paymentMethod,
    localDate: input.localDate,
    linkedTransactionId: input.linkedTransactionId ?? null,
    accounts,
  });
  await validateCategory(
    db,
    input.type,
    categoryId,
    input.type === 'refund' && Boolean(input.linkedTransactionId),
  );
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
  const sanitizedMerchant = sanitizeMerchantForPersistence(input.merchant, null, {
    allowVpaMerchant: true,
  });
  const sourceFingerprint = metadata?.sourceFingerprint ?? null;
  const referenceHmac = metadata?.referenceHmac ?? null;
  const dedupeKey = metadata?.dedupeKey ?? null;

  await db.run(
    `INSERT INTO transactions (
      id, type, amount_paise, category_id, account_id, counterparty_account_id, payment_method,
      local_date, note, merchant, linked_transaction_id, created_at, updated_at, local_time,
      transaction_datetime, source_fingerprint, reference_hmac, dedupe_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.type,
      input.amountPaise,
      categoryId ?? null,
      input.accountId ?? null,
      input.counterpartyAccountId ?? null,
      paymentMethod ?? null,
      input.localDate,
      input.note ?? null,
      sanitizedMerchant,
      input.linkedTransactionId ?? null,
      timestamp,
      timestamp,
      input.localTime ?? null,
      canonicalDatetime,
      sourceFingerprint,
      referenceHmac,
      dedupeKey,
    ],
  );

  // Return the validated row directly without a redundant SELECT back-read after INSERT.
  return {
    id,
    type: input.type,
    amountPaise: input.amountPaise,
    categoryId: categoryId ?? null,
    accountId: input.accountId ?? null,
    counterpartyAccountId: input.counterpartyAccountId ?? null,
    paymentMethod: paymentMethod ?? null,
    localDate: input.localDate,
    localTime: input.localTime ?? null,
    transactionDatetime: canonicalDatetime,
    note: input.note ?? null,
    merchant: sanitizedMerchant,
    linkedTransactionId: input.linkedTransactionId ?? null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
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
      const accounts = await listAccounts(transactionDb, true);
      const linkedTransactionId =
        input.linkedTransactionId !== undefined
          ? input.linkedTransactionId
          : existing.linkedTransactionId;
      const refundOriginal =
        existing.type === 'refund' && linkedTransactionId
          ? await getTransaction(transactionDb, linkedTransactionId)
          : undefined;
      if (
        existing.type === 'refund' &&
        linkedTransactionId &&
        (!refundOriginal || refundOriginal.type !== 'expense')
      ) {
        throw new ValidationError('Refunds can only be applied to expenses');
      }
      const categoryId =
        existing.type === 'refund' && linkedTransactionId
          ? (refundOriginal?.categoryId ?? null)
          : (input.categoryId ?? null);
      const account = accounts.find((item) => item.id === input.accountId);
      const paymentMethod =
        input.paymentMethod ??
        existing.paymentMethod ??
        ((existing.type === 'expense' || existing.type === 'refund') &&
        account?.type === 'credit_card'
          ? 'credit_card'
          : account?.type === 'cash'
            ? 'cash'
            : 'upi');
      validateTransactionInput({
        type: input.type,
        amountPaise: input.amountPaise,
        categoryId,
        accountId: input.accountId ?? null,
        counterpartyAccountId: input.counterpartyAccountId ?? null,
        paymentMethod,
        localDate: input.localDate,
        linkedTransactionId,
        accounts,
      });
      await validateCategory(
        transactionDb,
        input.type,
        categoryId,
        categoryId === existing.categoryId ||
          (existing.type === 'refund' && Boolean(linkedTransactionId)),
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
      const updatedAt = nowIso();
      await transactionDb.run(
        `UPDATE transactions SET
        amount_paise = ?, category_id = ?, account_id = ?, counterparty_account_id = ?, payment_method = ?,
        local_date = ?, note = ?, merchant = ?, linked_transaction_id = ?, updated_at = ?, local_time = ?,
        transaction_datetime = ?
       WHERE id = ?`,
        [
          input.amountPaise,
          categoryId ?? null,
          input.accountId ?? null,
          input.counterpartyAccountId ?? null,
          paymentMethod ?? null,
          input.localDate,
          input.note ?? null,
          sanitizeMerchantForPersistence(input.merchant, null, { allowVpaMerchant: true }),
          linkedTransactionId,
          updatedAt,
          input.localTime ?? null,
          transactionDatetime(input.localDate, input.localTime),
          id,
        ],
      );
      if (existing.type === 'expense' && categoryId !== existing.categoryId) {
        await transactionDb.run(
          `UPDATE transactions
           SET category_id = ?, updated_at = ?
           WHERE type = 'refund' AND linked_transaction_id = ?`,
          [categoryId ?? null, updatedAt, id],
        );
      }
    }),
  );

  refreshWidgetAfterCommit();
  void notifyDataChanged('transactions');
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
  let deleted = false;
  await db.withExclusiveTransaction(async (transactionDb) => {
    const existing = await getTransaction(transactionDb, id);
    if (!existing) {
      return;
    }
    if (existing.type === 'expense') {
      const refunds = await listTransactions(transactionDb, {
        types: ['refund'],
        linkedTransactionId: existing.id,
      });
      assertCanDeleteTransaction(existing, refunds);
    }
    // pending_transactions can reference either the pending review or the
    // confirmed ledger row. Detach those links before deleting the ledger row
    // so foreign keys cannot leave a partially deleted or constrained state.
    await transactionDb.run(
      'UPDATE pending_transactions SET linked_transaction_id = NULL WHERE linked_transaction_id = ?',
      [id],
    );
    await transactionDb.run(
      'UPDATE pending_transactions SET transaction_id = NULL WHERE transaction_id = ?',
      [id],
    );
    await transactionDb.run('DELETE FROM transactions WHERE id = ?', [id]);
    deleted = true;
  });

  if (deleted) {
    refreshWidgetAfterCommit();
  }

  void notifyDataChanged('transactions');
}
