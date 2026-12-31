import type { DbClient } from '../connection/adapter';
import { notifyDataChanged, type DataChangeScope } from '../initialization/notify';
import { seedFinanceIfEmpty } from '../initialization/seed';
import { clearDeferredSmsQueue } from '../connection/databaseReadiness';
import { refreshWidgetAfterCommit } from './transactions';
import { invalidateInvestmentPendingSync } from './investments';
import { seedVaultCategoriesIfEmpty } from '../../vault/repositories/vaultCategoriesRepository';
import { clearDecryptedVaultCache } from '../../vault/services/vaultCacheService';

const FINANCE_SCOPES: readonly DataChangeScope[] = [
  'transactions',
  'accounts',
  'categories',
  'budgets',
  'loans',
  'investments',
  'sms',
  'pending',
  'settings',
  'recurring',
];

const FINANCE_SETTING_KEYS = [
  'default_account_id',
  'default_credit_card_id',
  'bank_account_onboarding_completed',
  'credit_card_onboarding_completed',
  'custom_sms_rules_enabled',
  'sms_last_received_at',
  'sms_last_processing_status',
  'sms_last_failure_reason',
] as const;

/**
 * Atomically deletes ALL finance-related user data and finance-specific settings,
 * then re-seeds default finance accounts/categories.
 *
 * Deliberately preserves:
 * - All Vault tables (vault_items, vault_item_data, vault_categories, vault_settings, vault_key_metadata)
 * - Vault encryption keys and in-memory Vault state
 * - App/device-level settings (theme_mode, hide_amounts, notifications_enabled, notification_time,
 *   sms_detection_enabled, sms_auto_add_transactions_enabled, and any non-finance keys)
 */
export async function clearAllFinanceData(db: DbClient): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    // Delete dependent child tables before parent tables to satisfy foreign-key constraints.
    await transactionDb.run('DELETE FROM pending_transactions');
    await transactionDb.run('DELETE FROM fixed_deposits');
    await transactionDb.run('DELETE FROM recurring_deposit_pending');
    await transactionDb.run('DELETE FROM recurring_deposit_transactions');
    await transactionDb.run('DELETE FROM recurring_deposits');
    await transactionDb.run('DELETE FROM mf_pending_entries');
    await transactionDb.run('DELETE FROM mf_recurring_schedules');
    await transactionDb.run('DELETE FROM mf_valuations');
    await transactionDb.run('DELETE FROM mf_transactions');
    await transactionDb.run('DELETE FROM mutual_funds');
    await transactionDb.run('DELETE FROM investment_activities');
    await transactionDb.run('DELETE FROM investment_modules');
    await transactionDb.run('DELETE FROM recurring_transactions');
    await transactionDb.run('DELETE FROM monthly_budgets');
    await transactionDb.run('DELETE FROM loan_repayments');
    await transactionDb.run('DELETE FROM loan_emi_entries');
    await transactionDb.run('DELETE FROM loan_emi_schedules');
    await transactionDb.run('DELETE FROM loan_activities');
    await transactionDb.run('DELETE FROM transactions');
    await transactionDb.run('DELETE FROM loans');
    await transactionDb.run('DELETE FROM accounts');
    await transactionDb.run('DELETE FROM custom_sms_rules');
    await transactionDb.run('DELETE FROM categories');

    // Clear only finance-specific keys in app_settings; preserve device/app-level preferences.
    const placeholders = FINANCE_SETTING_KEYS.map(() => '?').join(', ');
    await transactionDb.run(
      `DELETE FROM app_settings
       WHERE key IN (${placeholders})
          OR key LIKE 'last_used_account_%'
          OR key LIKE 'overall_monthly_budget_%'`,
      [...FINANCE_SETTING_KEYS],
    );
    await transactionDb.run('DELETE FROM pending_transaction_sources');
    await transactionDb.run('DELETE FROM pending_transaction_fingerprints');
    await transactionDb.run("DELETE FROM transaction_fingerprints WHERE kind = 'ledger_alias'");
    await transactionDb.run(
      `DELETE FROM app_operational_state
       WHERE key IN ('sms_last_received_at', 'sms_last_processing_status', 'sms_last_failure_reason')`,
    );

    // Re-seed default finance records only — never touch Vault tables.
    await seedFinanceIfEmpty(transactionDb);
  });
  invalidateInvestmentPendingSync(db);
  await clearDeferredSmsQueue();
  refreshWidgetAfterCommit();
  await notifyDataChanged(FINANCE_SCOPES);
}

/**
 * Atomically deletes ALL Vault user data (encrypted fields, items, reminders, categories,
 * and Vault settings), clears in-memory decrypted Vault cache, and re-seeds the clean
 * initial default Vault categories.
 *
 * Deliberately preserves:
 * - All finance tables and balances
 * - All app_settings entries
 * - vault_key_metadata and the Keystore KEK alias (Vault encryption architecture untouched)
 */
export async function clearAllVaultData(db: DbClient): Promise<void> {
  clearDecryptedVaultCache();
  await db.withExclusiveTransaction(async (transactionDb) => {
    // Delete dependent child tables first to satisfy foreign-key constraints.
    await transactionDb.run('DELETE FROM vault_item_data');
    await transactionDb.run('DELETE FROM vault_items');
    await transactionDb.run('DELETE FROM vault_categories');
    await transactionDb.run('DELETE FROM vault_settings');

    // Return Vault categories to their clean initial state without affecting encryption keys.
    await seedVaultCategoriesIfEmpty(transactionDb);
  });
  clearDecryptedVaultCache();
  await notifyDataChanged('vault');
}
