import { nowIso } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import { ValidationError } from '../../../shared/utils/validation';
import type { Account, AccountType } from '../../../shared/types/domain';
import { assertPaise } from '../../../shared/utils/money';
import type { DbClient } from '../connection/adapter';
import { mapAccount, type AccountRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';

export async function listAccounts(db: DbClient, includeArchived = true): Promise<Account[]> {
  const sql = includeArchived
    ? 'SELECT * FROM accounts ORDER BY is_archived ASC, name COLLATE NOCASE ASC'
    : 'SELECT * FROM accounts WHERE is_archived = 0 ORDER BY name COLLATE NOCASE ASC';
  const rows = await db.all<AccountRow>(sql);
  return rows.map(mapAccount);
}

export async function getAccount(db: DbClient, id: string): Promise<Account | undefined> {
  const row = await db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', [id]);
  return row ? mapAccount(row) : undefined;
}

export async function createAccount(
  db: DbClient,
  input: {
    name: string;
    type: AccountType;
    openingBalancePaise: number;
    creditLimitPaise?: number | null;
  },
): Promise<Account> {
  if (!input.name.trim()) {
    throw new ValidationError('Account name is required');
  }
  assertPaise(input.openingBalancePaise);
  if (
    input.type === 'credit_card' &&
    input.creditLimitPaise != null &&
    (!Number.isSafeInteger(input.creditLimitPaise) || input.creditLimitPaise < 0)
  ) {
    throw new ValidationError('Credit limit cannot be negative');
  }
  const timestamp = nowIso();
  const account: Account = {
    id: createId(),
    name: input.name.trim(),
    type: input.type,
    openingBalancePaise: input.openingBalancePaise,
    creditLimitPaise: input.type === 'credit_card' ? (input.creditLimitPaise ?? null) : null,
    isArchived: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.run(
    `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      account.id,
      account.name,
      account.type,
      account.openingBalancePaise,
      account.creditLimitPaise,
      timestamp,
      timestamp,
    ],
  );
  await notifyDataChanged('accounts');
  return account;
}

export async function updateAccount(
  db: DbClient,
  id: string,
  input: {
    name: string;
    openingBalancePaise: number;
    creditLimitPaise?: number | null;
  },
): Promise<void> {
  if (!input.name.trim()) {
    throw new ValidationError('Account name is required');
  }
  assertPaise(input.openingBalancePaise);
  if (
    input.creditLimitPaise != null &&
    (!Number.isSafeInteger(input.creditLimitPaise) || input.creditLimitPaise < 0)
  ) {
    throw new ValidationError('Credit limit must be a non-negative paise amount');
  }
  await db.run(
    `UPDATE accounts SET name = ?, opening_balance_paise = ?, credit_limit_paise = ?, updated_at = ? WHERE id = ?`,
    [input.name.trim(), input.openingBalancePaise, input.creditLimitPaise ?? null, nowIso(), id],
  );
  await notifyDataChanged('accounts');
}

export async function archiveAccount(db: DbClient, id: string, archived: boolean): Promise<void> {
  await db.run('UPDATE accounts SET is_archived = ?, updated_at = ? WHERE id = ?', [
    archived ? 1 : 0,
    nowIso(),
    id,
  ]);
  await notifyDataChanged('accounts');
}
