import { addDays, addMonths, addYears, nowIso, toLocalDateString } from '../../domain/dates';
import { createId } from '../../domain/ids';
import { ValidationError, requireLocalDate, requirePositivePaise } from '../../domain/validation';
import type { PaymentMethod, RecurringFrequency, RecurringTransaction } from '../../domain/types';
import type { DbClient } from '../adapter';
import { mapRecurring, type RecurringRow } from '../mappers';
import { notifyDataChanged } from '../notify';
import { insertTransaction } from './transactions';
import { getAccount } from './accounts';
import { getCategory } from './categories';

export async function listRecurring(db: DbClient): Promise<RecurringTransaction[]> {
  const rows = await db.all<RecurringRow>(
    'SELECT * FROM recurring_transactions ORDER BY is_active DESC, next_due_date ASC',
  );
  return rows.map(mapRecurring);
}

export async function getRecurring(
  db: DbClient,
  id: string,
): Promise<RecurringTransaction | undefined> {
  const row = await db.get<RecurringRow>('SELECT * FROM recurring_transactions WHERE id = ?', [id]);
  return row ? mapRecurring(row) : undefined;
}

export async function createRecurring(
  db: DbClient,
  input: {
    type: 'income' | 'expense';
    amountPaise: number;
    categoryId: string;
    accountId: string;
    paymentMethod: PaymentMethod | null;
    frequency: RecurringFrequency;
    nextDueDate: string;
    notes: string | null;
  },
): Promise<RecurringTransaction> {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.nextDueDate);
  const account = await getAccount(db, input.accountId);
  const category = await getCategory(db, input.categoryId);
  if (!account || account.isArchived) throw new ValidationError('Choose an active account');
  if (!category || category.isArchived || category.kind !== input.type) {
    throw new ValidationError(`Choose an active ${input.type} category`);
  }
  const timestamp = nowIso();
  const item: RecurringTransaction = {
    id: createId(),
    ...input,
    isActive: true,
    lastNotifiedDate: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.run(
    `INSERT INTO recurring_transactions (
      id, type, amount_paise, category_id, account_id, payment_method, frequency,
      next_due_date, notes, is_active, last_notified_date, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)`,
    [
      item.id,
      item.type,
      item.amountPaise,
      item.categoryId,
      item.accountId,
      item.paymentMethod,
      item.frequency,
      item.nextDueDate,
      item.notes,
      timestamp,
      timestamp,
    ],
  );
  await notifyDataChanged();
  return item;
}

export async function updateRecurring(
  db: DbClient,
  id: string,
  input: {
    amountPaise: number;
    categoryId: string;
    accountId: string;
    paymentMethod: PaymentMethod | null;
    frequency: RecurringFrequency;
    nextDueDate: string;
    notes: string | null;
    isActive: boolean;
  },
): Promise<void> {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.nextDueDate);
  const existing = await getRecurring(db, id);
  if (!existing) throw new ValidationError('Recurring reminder not found');
  const account = await getAccount(db, input.accountId);
  const category = await getCategory(db, input.categoryId);
  if (!account || account.isArchived) throw new ValidationError('Choose an active account');
  if (!category || category.isArchived || category.kind !== existing.type) {
    throw new ValidationError(`Choose an active ${existing.type} category`);
  }
  await db.run(
    `UPDATE recurring_transactions SET
      amount_paise = ?, category_id = ?, account_id = ?, payment_method = ?, frequency = ?,
      next_due_date = ?, notes = ?, is_active = ?, updated_at = ?
     WHERE id = ?`,
    [
      input.amountPaise,
      input.categoryId,
      input.accountId,
      input.paymentMethod,
      input.frequency,
      input.nextDueDate,
      input.notes,
      input.isActive ? 1 : 0,
      nowIso(),
      id,
    ],
  );
  await notifyDataChanged();
}

export async function deleteRecurring(db: DbClient, id: string): Promise<void> {
  await db.run('DELETE FROM recurring_transactions WHERE id = ?', [id]);
  await notifyDataChanged();
}

export async function markRecurringNotified(db: DbClient, id: string, date: string): Promise<void> {
  await db.run(
    'UPDATE recurring_transactions SET last_notified_date = ?, updated_at = ? WHERE id = ?',
    [date, nowIso(), id],
  );
}

export function advanceDueDate(current: string, frequency: RecurringFrequency): string {
  switch (frequency) {
    case 'daily':
      return addDays(current, 1);
    case 'weekly':
      return addDays(current, 7);
    case 'monthly':
      return addMonths(current, 1);
    case 'yearly':
      return addYears(current, 1);
    default:
      return addMonths(current, 1);
  }
}

export async function confirmRecurringOccurrence(db: DbClient, id: string): Promise<void> {
  await recordRecurringOccurrence(db, id, toLocalDateString());
}

export async function recordRecurringOccurrence(
  db: DbClient,
  id: string,
  localDate: string,
): Promise<void> {
  requireLocalDate(localDate);
  await db.withExclusiveTransaction(async (transactionDb) => {
    const item = await getRecurring(transactionDb, id);
    if (!item || !item.isActive) {
      throw new ValidationError('Recurring reminder is no longer active');
    }
    if (item.nextDueDate > localDate) {
      throw new ValidationError('This recurring transaction is not due yet');
    }
    await insertTransaction(transactionDb, {
      type: item.type,
      amountPaise: item.amountPaise,
      categoryId: item.categoryId,
      accountId: item.accountId,
      counterpartyAccountId: null,
      paymentMethod: item.paymentMethod,
      localDate: item.nextDueDate,
      note: item.notes,
      merchant: null,
    });
    await transactionDb.run(
      'UPDATE recurring_transactions SET next_due_date = ?, updated_at = ? WHERE id = ?',
      [advanceDueDate(item.nextDueDate, item.frequency), nowIso(), id],
    );
  });
  await notifyDataChanged();
}
