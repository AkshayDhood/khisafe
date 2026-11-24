import { nowIso } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import type { DbClient } from '../connection/adapter';
import { notifyDataChanged } from '../initialization/notify';
import { withSqliteBusyRetry } from '../connection/sqliteBusy';
import { ValidationError } from '../../../shared/utils/validation';

export const SMS_RULE_KEYWORD_MAX_LENGTH = 25;

export type SmsMatchType = 'contains' | 'exact' | 'starts_with' | 'ends_with';
export type SmsTransactionTypeFilter = 'any' | 'expense' | 'income';

export type CustomSmsRule = {
  id: string;
  name: string;
  keyword: string;
  matchType: SmsMatchType;
  categoryId: string;
  transactionType: SmsTransactionTypeFilter;
  priority: number;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CreateCustomSmsRuleInput = {
  name: string;
  keyword: string;
  matchType: SmsMatchType;
  categoryId: string;
  transactionType: SmsTransactionTypeFilter;
  priority: number;
  isEnabled?: boolean;
};

export type UpdateCustomSmsRuleInput = Partial<CreateCustomSmsRuleInput>;

type CustomSmsRuleRow = {
  id: string;
  name: string;
  keyword: string;
  match_type: SmsMatchType;
  category_id: string;
  transaction_type: SmsTransactionTypeFilter;
  priority: number;
  is_enabled: number;
  created_at: string;
  updated_at: string;
};

function mapSmsRule(row: CustomSmsRuleRow): CustomSmsRule {
  return {
    id: row.id,
    name: row.name,
    keyword: row.keyword,
    matchType: row.match_type,
    categoryId: row.category_id,
    transactionType: row.transaction_type,
    priority: row.priority,
    isEnabled: row.is_enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function createCustomSmsRule(
  db: DbClient,
  input: CreateCustomSmsRuleInput,
): Promise<CustomSmsRule> {
  validateSmsRuleInput(input);
  const id = createId();
  const now = nowIso();

  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run(
        `INSERT INTO custom_sms_rules (
          id, name, keyword, match_type, category_id, transaction_type, priority, is_enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.name,
          input.keyword,
          input.matchType,
          input.categoryId,
          input.transactionType,
          input.priority,
          input.isEnabled !== undefined ? (input.isEnabled ? 1 : 0) : 1,
          now,
          now,
        ],
      );
    }),
  );

  await notifyDataChanged('sms');

  return {
    id,
    name: input.name,
    keyword: input.keyword,
    matchType: input.matchType,
    categoryId: input.categoryId,
    transactionType: input.transactionType,
    priority: input.priority,
    isEnabled: input.isEnabled !== undefined ? input.isEnabled : true,
    createdAt: now,
    updatedAt: now,
  };
}

export async function getCustomSmsRule(db: DbClient, id: string): Promise<CustomSmsRule | null> {
  const row = await db.get<CustomSmsRuleRow>('SELECT * FROM custom_sms_rules WHERE id = ?', [id]);
  return row ? mapSmsRule(row) : null;
}

export async function listCustomSmsRules(db: DbClient): Promise<CustomSmsRule[]> {
  const rows = await db.all<CustomSmsRuleRow>(
    'SELECT * FROM custom_sms_rules ORDER BY priority DESC, created_at DESC',
  );
  return rows.map(mapSmsRule);
}

export async function updateCustomSmsRule(
  db: DbClient,
  id: string,
  input: UpdateCustomSmsRuleInput,
): Promise<CustomSmsRule> {
  validateSmsRuleInput(input, true);
  const rule = await getCustomSmsRule(db, id);
  if (!rule) {
    throw new ValidationError('SMS rule not found');
  }

  const updates = {
    name: input.name ?? rule.name,
    keyword: input.keyword ?? rule.keyword,
    matchType: input.matchType ?? rule.matchType,
    categoryId: input.categoryId ?? rule.categoryId,
    transactionType: input.transactionType ?? rule.transactionType,
    priority: input.priority ?? rule.priority,
    isEnabled: input.isEnabled !== undefined ? input.isEnabled : rule.isEnabled,
  };
  validateKeywordLength(updates.keyword);

  const now = nowIso();
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run(
        `UPDATE custom_sms_rules SET
          name = ?, keyword = ?, match_type = ?, category_id = ?, transaction_type = ?,
          priority = ?, is_enabled = ?, updated_at = ?
        WHERE id = ?`,
        [
          updates.name,
          updates.keyword,
          updates.matchType,
          updates.categoryId,
          updates.transactionType,
          updates.priority,
          updates.isEnabled ? 1 : 0,
          now,
          id,
        ],
      );
    }),
  );

  await notifyDataChanged('sms');

  return {
    id,
    ...updates,
    createdAt: rule.createdAt,
    updatedAt: now,
  };
}

export async function deleteCustomSmsRule(db: DbClient, id: string): Promise<void> {
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run('DELETE FROM custom_sms_rules WHERE id = ?', [id]);
    }),
  );

  await notifyDataChanged('sms');
}

export async function toggleCustomSmsRule(
  db: DbClient,
  id: string,
  enabled: boolean,
): Promise<void> {
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run(
        'UPDATE custom_sms_rules SET is_enabled = ?, updated_at = ? WHERE id = ?',
        [enabled ? 1 : 0, nowIso(), id],
      );
    }),
  );

  await notifyDataChanged('sms');
}

function validateSmsRuleInput(input: Partial<CreateCustomSmsRuleInput>, isUpdate = false): void {
  if (!isUpdate) {
    if (!input.name || typeof input.name !== 'string' || !input.name.trim()) {
      throw new ValidationError('Rule name is required');
    }
    if (!input.keyword || typeof input.keyword !== 'string' || !input.keyword.trim()) {
      throw new ValidationError('Keyword or phrase is required');
    }
    if (!input.matchType) {
      throw new ValidationError('Match type is required');
    }
    if (!input.categoryId) {
      throw new ValidationError('Category is required');
    }
    if (!input.transactionType) {
      throw new ValidationError('Transaction type filter is required');
    }
    if (input.priority === undefined || typeof input.priority !== 'number') {
      throw new ValidationError('Priority is required and must be a number');
    }
  } else {
    if (
      input.name !== undefined &&
      (!input.name || typeof input.name !== 'string' || !input.name.trim())
    ) {
      throw new ValidationError('Rule name must be a non-empty string');
    }
    if (
      input.keyword !== undefined &&
      (!input.keyword || typeof input.keyword !== 'string' || !input.keyword.trim())
    ) {
      throw new ValidationError('Keyword or phrase must be a non-empty string');
    }
    if (
      input.matchType !== undefined &&
      !['contains', 'exact', 'starts_with', 'ends_with'].includes(input.matchType)
    ) {
      throw new ValidationError('Invalid match type');
    }
    if (input.priority !== undefined && typeof input.priority !== 'number') {
      throw new ValidationError('Priority must be a number');
    }
  }
  if (typeof input.keyword === 'string') validateKeywordLength(input.keyword);
}

function validateKeywordLength(keyword: string): void {
  if (keyword.length > SMS_RULE_KEYWORD_MAX_LENGTH) {
    throw new ValidationError(`Keyword must be ${SMS_RULE_KEYWORD_MAX_LENGTH} characters or fewer`);
  }
}
