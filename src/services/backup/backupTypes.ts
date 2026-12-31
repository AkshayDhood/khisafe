import type {
  AccountRow,
  BudgetRow,
  CategoryRow,
  FixedDepositRow,
  LoanActivityRow,
  LoanEmiEntryRow,
  LoanEmiScheduleRow,
  LoanRepaymentRow,
  LoanRow,
  RecurringRow,
  TransactionRow,
} from '../../core/database/mappers';
import type { VaultCategoryRow, VaultItemType, VaultSettingRow } from '../../core/vault';

export const BACKUP_FORMAT = 'khisafe-backup';
export const BACKUP_VERSION = 1;

export class BackupRequiresVaultUnlockError extends Error {
  constructor(message = 'Vault is locked. Unlock your Vault before continuing.') {
    super(message);
    this.name = 'BackupRequiresVaultUnlockError';
  }
}

export type PortableVaultItem = {
  id: string;
  type: VaultItemType;
  title: string;
  category_id: string | null;
  is_archived: number;
  is_deleted: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  fields: Record<string, string>;
};

export type BackupTransactionRow = TransactionRow & {
  source_fingerprint?: string | null;
  reference_hmac?: string | null;
  dedupe_key?: string | null;
};

export type PendingTransactionRow = {
  id: string;
  fingerprint: string;
  reference_id: string | null;
  masked_account: string | null;
  suggested_type: string;
  amount_paise: number;
  local_date: string;
  local_time: string | null;
  transaction_datetime: string | null;
  merchant: string | null;
  payment_method: string | null;
  confidence: number;
  category_id: string | null;
  account_id: string | null;
  counterparty_account_id: string | null;
  linked_transaction_id: string | null;
  status: string;
  transaction_id: string | null;
  created_at: string;
  updated_at: string;
  institution_code: string | null;
  source: string;
  reference_hmac: string | null;
  dedupe_key: string | null;
};

export type CustomSmsRuleBackupRow = {
  id: string;
  name: string;
  keyword: string;
  match_type: string;
  category_id: string;
  transaction_type: string | null;
  priority: number;
  is_enabled: number;
  created_at: string;
  updated_at: string;
};

export type BackupPayload = {
  format: typeof BACKUP_FORMAT;
  version: number;
  schemaVersion: number;
  exportedAt: string;
  data: {
    accounts: AccountRow[];
    categories: CategoryRow[];
    loans: LoanRow[];
    transactions: BackupTransactionRow[];
    pending_transactions?: PendingTransactionRow[];
    custom_sms_rules?: CustomSmsRuleBackupRow[];
    loan_repayments: LoanRepaymentRow[];
    loan_activities?: LoanActivityRow[];
    loan_emi_schedules?: LoanEmiScheduleRow[];
    loan_emi_entries?: LoanEmiEntryRow[];
    monthly_budgets: BudgetRow[];
    recurring_transactions: RecurringRow[];
    fixed_deposits?: FixedDepositRow[];
    investment_modules?: Record<string, unknown>[];
    recurring_deposits?: Record<string, unknown>[];
    recurring_deposit_transactions?: Record<string, unknown>[];
    recurring_deposit_pending?: Record<string, unknown>[];
    investment_activities?: Record<string, unknown>[];
    mutual_funds?: Record<string, unknown>[];
    mf_transactions?: Record<string, unknown>[];
    mf_recurring_schedules?: Record<string, unknown>[];
    mf_pending_entries?: Record<string, unknown>[];
    mf_valuations?: Record<string, unknown>[];
    vault_categories?: VaultCategoryRow[];
    vault_items_portable?: PortableVaultItem[];
    vault_settings?: VaultSettingRow[];
    transaction_fingerprints?: {
      fingerprint: string;
      kind: 'sms_auto_added' | 'ledger_alias';
      transaction_id: string;
      created_at: string;
    }[];
    pending_transaction_fingerprints?: {
      fingerprint: string;
      pending_transaction_id: string;
      created_at: string;
    }[];
    pending_transaction_sources?: {
      pending_transaction_id: string;
      source: 'sms' | 'email';
      created_at: string;
    }[];
    app_settings: { key: string; value: string }[];
  };
};

export type BackupRestoreOptions = {
  mode?: 'merge' | 'replace';
  confirmed?: boolean;
};
