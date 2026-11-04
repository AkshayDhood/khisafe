import type { DbClient } from '../adapter';
import { notifyDataChanged } from '../notify';
import { seedIfEmpty } from '../seed';

export async function clearFinancialData(db: DbClient): Promise<void> {
  await db.withTransaction(async () => {
    await db.run('DELETE FROM pending_sms_transactions');
    await db.run('DELETE FROM recurring_transactions');
    await db.run('DELETE FROM monthly_budgets');
    await db.run('DELETE FROM loan_repayments');
    await db.run('UPDATE transactions SET linked_transaction_id = NULL');
    await db.run('DELETE FROM transactions');
    await db.run('DELETE FROM loans');
    await db.run("DELETE FROM app_settings WHERE key LIKE 'overall_monthly_budget_%'");
    await db.run("DELETE FROM app_settings WHERE key LIKE 'loan_due_notified_%'");
    await db.run("DELETE FROM app_settings WHERE key IN ('default_expense_account_id', 'default_income_account_id')");
    await db.run('DELETE FROM accounts');
    await db.run('DELETE FROM categories');
    await seedIfEmpty(db);
  });
  await notifyDataChanged();
}
