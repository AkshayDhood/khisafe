import type { DbClient } from '../database/adapter';
import { listAccounts } from '../database/repositories/accounts';
import { listCategories } from '../database/repositories/categories';
import { listTransactions } from '../database/repositories/transactions';
import { formatDisplayDate } from '../domain/dates';
import { paiseToRupeeInput } from '../domain/money';

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export async function exportTransactionsCsv(db: DbClient): Promise<string> {
  const [transactions, accounts, categories] = await Promise.all([
    listTransactions(db, { sort: 'oldest' }),
    listAccounts(db, true),
    listCategories(db, undefined, true),
  ]);
  const accountNames = new Map(accounts.map((item) => [item.id, item.name]));
  const categoryNames = new Map(categories.map((item) => [item.id, item.name]));
  const header = [
    'Date',
    'Type',
    'AmountINR',
    'Category',
    'Account',
    'DestinationAccount',
    'PaymentMethod',
    'Merchant',
    'Note',
  ];
  const lines = [header.join(',')];
  for (const tx of transactions) {
    lines.push(
      [
        formatDisplayDate(tx.localDate),
        tx.type,
        paiseToRupeeInput(tx.amountPaise),
        tx.categoryId ? (categoryNames.get(tx.categoryId) ?? '') : '',
        tx.accountId ? (accountNames.get(tx.accountId) ?? '') : '',
        tx.counterpartyAccountId ? (accountNames.get(tx.counterpartyAccountId) ?? '') : '',
        tx.paymentMethod ?? '',
        tx.merchant ?? '',
        tx.note ?? '',
      ]
        .map((value) => csvEscape(value))
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}
