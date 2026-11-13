import type { DbClient } from '../connection/adapter';
import { notifyDataChanged } from '../initialization/notify';
import { seedIfEmpty } from '../initialization/seed';
import { clearDeferredSmsQueue } from '../connection/databaseReadiness';

export async function clearFinancialData(db: DbClient): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    await transactionDb.run('DELETE FROM pending_sms_transactions');
    await transactionDb.run('DELETE FROM fixed_deposits');
    await transactionDb.run('DELETE FROM recurring_transactions');
    await transactionDb.run('DELETE FROM monthly_budgets');
    await transactionDb.run('DELETE FROM loan_repayments');
    await transactionDb.run('UPDATE transactions SET linked_transaction_id = NULL');
    await transactionDb.run('DELETE FROM transactions');
    await transactionDb.run('DELETE FROM loans');
    await transactionDb.run("DELETE FROM app_settings WHERE key LIKE 'overall_monthly_budget_%'");
    await transactionDb.run("DELETE FROM app_settings WHERE key LIKE 'loan_due_notified_%'");
    await transactionDb.run(
      "DELETE FROM app_settings WHERE key IN ('default_expense_account_id', 'default_income_account_id')",
    );
    await transactionDb.run('DELETE FROM accounts');
    await transactionDb.run('DELETE FROM categories');
    await seedIfEmpty(transactionDb);
  });
  await clearDeferredSmsQueue();
  await db.withExclusiveTransaction((transactionDb) =>
    transactionDb.run("DELETE FROM pending_sms_transactions WHERE status = 'pending'"),
  );
  await notifyDataChanged();
}
