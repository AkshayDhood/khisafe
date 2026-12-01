import type { DbClient } from '../connection/adapter';
import { notifyDataChanged } from '../initialization/notify';
import { seedIfEmpty } from '../initialization/seed';
import { clearDeferredSmsQueue } from '../connection/databaseReadiness';
import { refreshWidgetAfterCommit } from './transactions';
import { invalidateInvestmentPendingSync } from './investments';

export async function clearFinancialData(db: DbClient): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    await transactionDb.run('DELETE FROM sms_transfer_candidates');
    await transactionDb.run('DELETE FROM pending_sms_transactions');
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
    await transactionDb.run("DELETE FROM app_settings where key <> 'theme_mode'");
    await seedIfEmpty(transactionDb);
  });
  invalidateInvestmentPendingSync(db);
  await clearDeferredSmsQueue();
  refreshWidgetAfterCommit();
  await notifyDataChanged();
}
