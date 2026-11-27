import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  archiveAccount,
  createAccount,
  listAccounts,
} from '../src/core/database/repositories/accounts';
import { createCategory } from '../src/core/database/repositories/categories';
import {
  addRepayment,
  createLoan,
  listLoans,
  listRepayments,
} from '../src/core/database/repositories/loans';
import {
  createFixedDeposit,
  listFixedDeposits,
} from '../src/core/database/repositories/fixedDeposits';
import {
  getAppSettings,
  setBankAccountOnboardingCompleted,
  setDefaultAccount,
  setLastUsedAccountForPaymentMethod,
} from '../src/core/database/repositories/settings';
import {
  confirmSmsTransferCandidate,
  findAndCreateTransferCandidateForPendingSms,
  listPendingSmsTransactions,
  listPendingSmsTransferCandidates,
  rejectSmsTransferCandidate,
} from '../src/core/database/repositories/smsReview';
import {
  createTransaction,
  getAccountBalancesAndDues,
  listTransactions,
} from '../src/core/database/repositories/transactions';
import { incomeExpenseTotals, loanOutstanding } from '../src/features/home/services/accounting';
import { hashSmsReference } from '../src/features/sms-import/services/smsTransferMatching';
import {
  BACKUP_VERSION,
  BACKUP_VERSION_V1,
  createBackup,
  parseAndValidateBackup,
  restoreBackup,
} from '../src/services/backup/backup';
import { ValidationError } from '../src/shared/utils/validation';

describe('Phase 8: Backup, Restore & Data Integrity Verification', () => {
  it('1. Scenario B (Fresh Installation): round-trips all account types, transactions, loans, FDs, settings, and balances without leaking SMS/UTR secrets', async () => {
    const srcDb = await createSqlJsClient();
    await migrate(srcDb);
    await seedIfEmpty(srcDb);

    // 1. Accounts across all 4 types
    const cash = await createAccount(srcDb, {
      name: 'Wallet Cash',
      type: 'cash',
      openingBalancePaise: 15_000,
    });
    const hdfc = await createAccount(srcDb, {
      name: 'HDFC Salary',
      type: 'bank',
      openingBalancePaise: 250_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '1234',
    });
    const sbi = await createAccount(srcDb, {
      name: 'SBI Savings',
      type: 'savings',
      openingBalancePaise: 80_000,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
      lastFourDigits: '5678',
    });
    const card = await createAccount(srcDb, {
      name: 'ICICI Coral',
      type: 'credit_card',
      openingBalancePaise: 0,
      creditLimitPaise: 300_000,
      institutionCode: 'ICICI',
      institutionName: 'ICICI Bank',
      lastFourDigits: '4321',
    });
    const archivedAcc = await createAccount(srcDb, {
      name: 'Old Axis',
      type: 'bank',
      openingBalancePaise: 5_000,
      institutionCode: 'AXIS',
      institutionName: 'Axis Bank',
      lastFourDigits: '9999',
    });
    await archiveAccount(srcDb, archivedAcc.id, true);

    await setDefaultAccount(srcDb, hdfc.id);
    await setLastUsedAccountForPaymentMethod(srcDb, 'upi', sbi.id);
    await setBankAccountOnboardingCompleted(srcDb, true);

    const food = await createCategory(srcDb, {
      name: 'Dining',
      kind: 'expense',
      icon: 'food',
      color: '#ff9800',
    });
    const salary = await createCategory(srcDb, {
      name: 'Bonus',
      kind: 'income',
      icon: 'salary',
      color: '#4caf50',
    });

    // 2. Transactions: income, expense, refund, transfer, credit-card purchase, credit-card payment
    await createTransaction(srcDb, {
      type: 'income',
      amountPaise: 500_000,
      categoryId: salary.id,
      accountId: hdfc.id,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-01',
    });
    const exp = await createTransaction(srcDb, {
      type: 'expense',
      amountPaise: 40_000,
      categoryId: food.id,
      accountId: hdfc.id,
      paymentMethod: 'upi',
      localDate: '2026-11-05',
      merchant: 'Cafe',
    });
    await createTransaction(srcDb, {
      type: 'refund',
      amountPaise: 10_000,
      accountId: hdfc.id,
      paymentMethod: 'upi',
      linkedTransactionId: exp.id,
      localDate: '2026-11-06',
    });
    await createTransaction(srcDb, {
      type: 'transfer',
      amountPaise: 50_000,
      accountId: hdfc.id,
      counterpartyAccountId: sbi.id,
      localDate: '2026-11-07',
    });
    await createTransaction(srcDb, {
      type: 'expense',
      amountPaise: 60_000,
      categoryId: food.id,
      accountId: card.id,
      paymentMethod: 'credit_card',
      localDate: '2026-11-08',
    });
    await createTransaction(srcDb, {
      type: 'credit_card_payment',
      amountPaise: 25_000,
      accountId: hdfc.id,
      counterpartyAccountId: card.id,
      localDate: '2026-11-10',
    });

    // 3. Loans & repayments
    const loan = await createLoan(srcDb, {
      direction: 'lent',
      personName: 'Riya',
      principalPaise: 30_000,
      accountId: cash.id,
      localDate: '2026-11-11',
    });
    await addRepayment(srcDb, {
      loanId: loan.id,
      amountPaise: 12_000,
      accountId: cash.id,
      localDate: '2026-11-12',
      note: null,
    });

    // 4. Fixed deposit
    const fd = await createFixedDeposit(srcDb, {
      bankName: 'HDFC FD',
      principalPaise: 1_000_000,
      interestRate: 7.25,
      startDate: '2026-01-01',
      tenure: { years: 1, months: 0, days: 0 },
      maturityDate: '2027-01-01',
      payoutType: 'cumulative',
      compoundingFrequency: 'quarterly',
    });

    // 5. SMS pending & confirmed transfer candidate (with secret UTR that must NEVER appear in backup)
    const secretUtr = 'SECRETUTR987654321';
    const utrHash = hashSmsReference(secretUtr)!;
    const t0 = 1_700_000_000_000;
    await srcDb.run(
      `INSERT INTO pending_sms_transactions (
         id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
         local_date, local_time, merchant, payment_method, confidence, category_id,
         account_id, status, received_at_ms, reference_hash, institution_code, created_at, updated_at
       ) VALUES
       ('sms-d', 'fp-d', 'XXXX4321', 'XXXX1234', 'expense', 20000, '2026-11-15', '10:00:00', NULL, 'bank_transfer', 90, NULL, ?, 'pending', ?, ?, 'HDFC', '2026-11-15', '2026-11-15'),
       ('sms-c', 'fp-c', 'XXXX4321', 'XXXX5678', 'income', 20000, '2026-11-15', '10:02:00', NULL, 'bank_transfer', 90, NULL, ?, 'pending', ?, ?, 'SBI', '2026-11-15', '2026-11-15')`,
      [hdfc.id, t0, utrHash, sbi.id, t0 + 120_000, utrHash],
    );
    const cand = await findAndCreateTransferCandidateForPendingSms(srcDb, 'sms-c');
    await confirmSmsTransferCandidate(srcDb, cand!.id);

    // Snapshot financial values before backup
    const srcAccounts = await listAccounts(srcDb, true);
    const srcTxs = await listTransactions(srcDb);
    const srcBalances = await getAccountBalancesAndDues(srcDb, srcAccounts);
    const srcTotals = incomeExpenseTotals(srcTxs);
    const srcLoans = await listLoans(srcDb);
    const srcRepayments = await listRepayments(srcDb);
    const srcFds = await listFixedDeposits(srcDb);

    // Export & verify privacy
    const rawBackup = JSON.stringify(await createBackup(srcDb));
    expect(rawBackup).not.toContain(secretUtr);
    expect(rawBackup).not.toContain('sms-d');
    expect(rawBackup).not.toContain('sms-c');
    expect(rawBackup).not.toContain(utrHash);

    const parsedBackup = parseAndValidateBackup(rawBackup);
    expect(parsedBackup.version).toBe(BACKUP_VERSION);

    // Restore onto fresh installation
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);
    await restoreBackup(destDb, parsedBackup);

    const destAccounts = await listAccounts(destDb, true);
    const destTxs = await listTransactions(destDb);
    const destBalances = await getAccountBalancesAndDues(destDb, destAccounts);
    const destTotals = incomeExpenseTotals(destTxs);
    const destSettings = await getAppSettings(destDb);

    expect(destSettings.defaultAccountId).toBe(hdfc.id);
    expect(destSettings.bankAccountOnboardingCompleted).toBe(true);
    expect(destTotals).toEqual(srcTotals);
    expect(destBalances.dues).toBe(srcBalances.dues);

    for (const srcBal of srcBalances.accountBalances) {
      const destBal = destBalances.accountBalances.find((b) => b.account.id === srcBal.account.id);
      expect(destBal?.balance).toBe(srcBal.balance);
      expect(destBal?.account.institutionCode).toBe(srcBal.account.institutionCode);
      expect(destBal?.account.lastFourDigits).toBe(srcBal.account.lastFourDigits);
      expect(destBal?.account.isArchived).toBe(srcBal.account.isArchived);
    }

    const destLoans = await listLoans(destDb);
    const destRepayments = await listRepayments(destDb);
    expect(destLoans).toHaveLength(srcLoans.length);
    expect(destRepayments).toHaveLength(srcRepayments.length);
    expect(loanOutstanding(destLoans[0]!, destRepayments)).toBe(
      loanOutstanding(srcLoans[0]!, srcRepayments),
    );
    expect(await listFixedDeposits(destDb)).toHaveLength(srcFds.length);
    expect((await listFixedDeposits(destDb))[0]?.id).toBe(fd.id);
  });

  it('2. Scenario A (Same Installation): preserves local SMS review/transfer candidates and is idempotent on repeat restore', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
    });
    const sbi = await createAccount(db, {
      name: 'SBI',
      type: 'bank',
      openingBalancePaise: 50_000,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
    });
    await setDefaultAccount(db, hdfc.id);

    await db.run(
      `INSERT INTO pending_sms_transactions (
         id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
         local_date, local_time, merchant, payment_method, confidence, category_id,
         account_id, status, received_at_ms, reference_hash, institution_code, created_at, updated_at
       ) VALUES
       ('sms-p1', 'fp-p1', NULL, 'XXXX1234', 'expense', 15000, '2026-11-20', '11:00:00', NULL, 'bank_transfer', 90, NULL, ?, 'pending', 1700000000000, NULL, 'HDFC', '2026-11-20', '2026-11-20'),
       ('sms-p2', 'fp-p2', NULL, 'XXXX5678', 'income', 15000, '2026-11-20', '11:01:00', NULL, 'bank_transfer', 90, NULL, ?, 'pending', 1700000060000, NULL, 'SBI', '2026-11-20', '2026-11-20'),
       ('sms-c1', 'fp-c1', NULL, 'XXXX1234', 'expense', 22000, '2026-11-21', '12:00:00', NULL, 'bank_transfer', 95, NULL, ?, 'pending', 1700086400000, NULL, 'HDFC', '2026-11-21', '2026-11-21'),
       ('sms-c2', 'fp-c2', NULL, 'XXXX5678', 'income', 22000, '2026-11-21', '12:01:00', NULL, 'bank_transfer', 95, NULL, ?, 'pending', 1700086460000, NULL, 'SBI', '2026-11-21', '2026-11-21'),
       ('sms-r1', 'fp-r1', NULL, 'XXXX1234', 'expense', 33000, '2026-11-22', '13:00:00', NULL, 'bank_transfer', 90, NULL, ?, 'pending', 1700172800000, NULL, 'HDFC', '2026-11-22', '2026-11-22'),
       ('sms-r2', 'fp-r2', NULL, 'XXXX5678', 'income', 33000, '2026-11-22', '13:01:00', NULL, 'bank_transfer', 90, NULL, ?, 'pending', 1700172860000, NULL, 'SBI', '2026-11-22', '2026-11-22')`,
      [hdfc.id, sbi.id, hdfc.id, sbi.id, hdfc.id, sbi.id],
    );
    await findAndCreateTransferCandidateForPendingSms(db, 'sms-p2');
    const confirmedCand = await findAndCreateTransferCandidateForPendingSms(db, 'sms-c2');
    const rejectedCand = await findAndCreateTransferCandidateForPendingSms(db, 'sms-r2');
    const confirmedResult = await confirmSmsTransferCandidate(db, confirmedCand!.id);
    await rejectSmsTransferCandidate(db, rejectedCand!.id);

    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));
    await restoreBackup(db, backup);
    await restoreBackup(db, backup);

    expect(await listPendingSmsTransactions(db)).toHaveLength(4);
    expect(await db.all('SELECT id FROM pending_sms_transactions')).toHaveLength(6);
    expect(await listPendingSmsTransferCandidates(db)).toHaveLength(1);
    const allCandidates = await db.all<{
      id: string;
      debit_pending_sms_id: string;
      credit_pending_sms_id: string;
      status: string;
      transfer_transaction_id: string | null;
    }>(
      `SELECT id, debit_pending_sms_id, credit_pending_sms_id, status, transfer_transaction_id
       FROM sms_transfer_candidates ORDER BY created_at, id`,
    );
    expect(allCandidates).toHaveLength(3);
    expect(allCandidates.find((c) => c.status === 'pending')).toMatchObject({
      debit_pending_sms_id: 'sms-p1',
      credit_pending_sms_id: 'sms-p2',
      transfer_transaction_id: null,
    });
    expect(allCandidates.find((c) => c.status === 'confirmed')).toMatchObject({
      debit_pending_sms_id: 'sms-c1',
      credit_pending_sms_id: 'sms-c2',
      transfer_transaction_id: confirmedResult.id,
    });
    expect(allCandidates.find((c) => c.status === 'rejected')).toMatchObject({
      debit_pending_sms_id: 'sms-r1',
      credit_pending_sms_id: 'sms-r2',
      transfer_transaction_id: null,
    });
    expect((await listAccounts(db)).filter((a) => a.id === hdfc.id)).toHaveLength(1);

    // Fresh-install restore intentionally excludes device-local SMS tables
    const freshInstallDb = await createSqlJsClient();
    await migrate(freshInstallDb);
    await seedIfEmpty(freshInstallDb);
    await restoreBackup(freshInstallDb, backup);
    expect(await listPendingSmsTransactions(freshInstallDb)).toHaveLength(0);
    expect(await freshInstallDb.all('SELECT id FROM sms_transfer_candidates')).toHaveLength(0);
  });

  it('3. rejects unsupported future versions, corrupted JSON, invalid account metadata, and rolls back atomically on injected failure', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 50_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
    });

    const base = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    // Unsupported future version
    expect(() => parseAndValidateBackup(JSON.stringify({ ...base, version: 99 }))).toThrow(
      ValidationError,
    );

    // Corrupted / truncated JSON
    expect(() => parseAndValidateBackup('{"format":"khisafe-backup"')).toThrow(ValidationError);

    // Invalid last_four_digits in backup
    const badDigits = JSON.parse(JSON.stringify(base));
    badDigits.data.accounts[0].last_four_digits = '12ab';
    await expect(restoreBackup(db, badDigits)).rejects.toThrow(ValidationError);

    // Invalid default_account_id in backup is ignored on fresh device
    const freshDb = await createSqlJsClient();
    await migrate(freshDb);
    await seedIfEmpty(freshDb);
    const badDefaultBackup = JSON.parse(JSON.stringify(base));
    badDefaultBackup.data.app_settings.push({
      key: 'default_account_id',
      value: 'non-existent-account',
    });
    await restoreBackup(freshDb, badDefaultBackup);
    expect((await getAppSettings(freshDb)).defaultAccountId).toBeNull();

    // Atomic rollback on injected table failure during restore
    const incoming = JSON.parse(JSON.stringify(base));
    incoming.data.accounts.push({
      id: 'acc-injected-new',
      name: 'New Bank',
      type: 'bank',
      opening_balance_paise: 1000,
      credit_limit_paise: null,
      is_archived: 0,
      institution_code: 'SBI',
      institution_name: 'State Bank of India',
      last_four_digits: '0001',
      created_at: '2026-11-20T00:00:00Z',
      updated_at: '2026-11-20T00:00:00Z',
    });

    incoming.data.categories.push({
      id: 'cat-injected-new',
      name: 'Temp Cat',
      kind: 'expense',
      icon: 'tag',
      color: '#000000',
      is_archived: 0,
      created_at: '2026-11-20T00:00:00Z',
    });

    const wrapFailingDb = (client: DbClient): DbClient => ({
      exec: (sql, ctx) => client.exec(sql, ctx),
      get: (sql, params) => client.get(sql, params),
      all: (sql, params) => client.all(sql, params),
      run: async (sql, params) => {
        if (
          sql.includes('categories') &&
          Array.isArray(params) &&
          params.includes('cat-injected-new')
        ) {
          throw new Error('Injected settings restore failure');
        }
        return client.run(sql, params);
      },
      withTransaction: (fn) => client.withTransaction((tx) => fn(wrapFailingDb(tx))),
      withExclusiveTransaction: (fn) =>
        client.withExclusiveTransaction((tx) => fn(wrapFailingDb(tx))),
    });

    await expect(restoreBackup(wrapFailingDb(db), incoming)).rejects.toThrow(
      'Injected settings restore failure',
    );
    // Partial account must have rolled back; original account intact
    const accountsAfterFailure = await listAccounts(db);
    expect(accountsAfterFailure.some((a) => a.id === 'acc-injected-new')).toBe(false);
    expect(accountsAfterFailure.some((a) => a.id === hdfc.id)).toBe(true);

    // Atomic rollback on PRAGMA foreign_key_check failure
    const wrapFkFailingDb = (client: DbClient): DbClient => ({
      exec: (sql, ctx) => client.exec(sql, ctx),
      get: (sql, params) => client.get(sql, params),
      all: (async (sql: string, params?: unknown[]) => {
        if (sql.includes('PRAGMA foreign_key_check')) {
          return [{ table: 'transactions' }];
        }
        return client.all(sql, params as never);
      }) as DbClient['all'],
      run: (sql, params) => client.run(sql, params),
      withTransaction: (fn) => client.withTransaction((tx) => fn(wrapFkFailingDb(tx))),
      withExclusiveTransaction: (fn) =>
        client.withExclusiveTransaction((tx) => fn(wrapFkFailingDb(tx))),
    });
    const incomingFkFail = JSON.parse(JSON.stringify(base));
    incomingFkFail.data.accounts.push({
      id: 'acc-fk-rollback',
      name: 'FK Rollback Bank',
      type: 'bank',
      opening_balance_paise: 1000,
      credit_limit_paise: null,
      is_archived: 0,
      institution_code: 'SBI',
      institution_name: 'State Bank of India',
      last_four_digits: '9999',
      created_at: '2026-11-20T00:00:00Z',
      updated_at: '2026-11-20T00:00:00Z',
    });
    await expect(restoreBackup(wrapFkFailingDb(db), incomingFkFail)).rejects.toThrow(
      'Backup restore failed foreign-key integrity verification',
    );
    const accountsAfterFkFailure = await listAccounts(db);
    expect(accountsAfterFkFailure.some((a) => a.id === 'acc-fk-rollback')).toBe(false);

    // Original database remains usable for reads and writes after failed restores
    const postFailureAccount = await createAccount(db, {
      name: 'Post Failure Usable',
      type: 'cash',
      openingBalancePaise: 500,
    });
    expect((await listAccounts(db)).some((a) => a.id === postFailureAccount.id)).toBe(true);
  });

  it('4. restores genuine V1 backups into current schema with safe defaults for missing metadata', async () => {
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);

    const v1Payload = {
      format: 'khisafe-backup',
      version: BACKUP_VERSION_V1,
      schemaVersion: 4,
      exportedAt: '2026-06-01T10:00:00.000Z',
      data: {
        accounts: [
          {
            id: 'v1-acc-bank',
            name: 'Legacy Bank',
            type: 'bank',
            opening_balance_paise: 100_000,
            credit_limit_paise: null,
            is_archived: 0,
            created_at: '2026-06-01T00:00:00.000Z',
            updated_at: '2026-06-01T00:00:00.000Z',
          },
        ],
        categories: [
          {
            id: 'v1-cat-food',
            name: 'Legacy Food',
            kind: 'expense',
            icon: 'utensils',
            color: '#EF4444',
            is_archived: 0,
            sort_order: 1,
            created_at: '2026-06-01T00:00:00.000Z',
            updated_at: '2026-06-01T00:00:00.000Z',
          },
        ],
        loans: [
          {
            id: 'v1-loan-1',
            direction: 'lent',
            person_name: 'Asha',
            principal_paise: 20_000,
            account_id: 'v1-acc-bank',
            notes: 'Legacy loan',
            is_settled: 0,
            local_date: '2026-06-01',
            created_at: '2026-06-01T00:00:00.000Z',
            updated_at: '2026-06-01T00:00:00.000Z',
          },
        ],
        transactions: [
          {
            id: 'v1-tx-1',
            type: 'expense',
            amount_paise: 12_500,
            category_id: 'v1-cat-food',
            account_id: 'v1-acc-bank',
            counterparty_account_id: null,
            payment_method: 'upi',
            note: 'Lunch',
            local_date: '2026-06-02',
            local_time: '13:00:00',
            merchant: 'Cafe',
            loan_id: null,
            linked_transaction_id: null,
            created_at: '2026-06-02T13:00:00.000Z',
            updated_at: '2026-06-02T13:00:00.000Z',
          },
          {
            id: 'v1-tx-loan',
            type: 'loan_given',
            amount_paise: 20_000,
            category_id: null,
            account_id: 'v1-acc-bank',
            counterparty_account_id: null,
            payment_method: 'bank_transfer',
            note: 'Legacy loan disbursement',
            local_date: '2026-06-01',
            local_time: '10:00:00',
            merchant: 'Asha',
            loan_id: 'v1-loan-1',
            linked_transaction_id: null,
            created_at: '2026-06-01T10:00:00.000Z',
            updated_at: '2026-06-01T10:00:00.000Z',
          },
          {
            id: 'v1-tx-rep',
            type: 'loan_repayment',
            amount_paise: 5_000,
            category_id: null,
            account_id: 'v1-acc-bank',
            counterparty_account_id: null,
            payment_method: 'bank_transfer',
            note: 'Legacy repayment',
            local_date: '2026-06-03',
            local_time: '10:00:00',
            merchant: 'Asha',
            loan_id: 'v1-loan-1',
            linked_transaction_id: null,
            created_at: '2026-06-03T10:00:00.000Z',
            updated_at: '2026-06-03T10:00:00.000Z',
          },
        ],
        loan_repayments: [
          {
            id: 'v1-rep-1',
            loan_id: 'v1-loan-1',
            transaction_id: 'v1-tx-rep',
            amount_paise: 5_000,
            account_id: 'v1-acc-bank',
            note: null,
            local_date: '2026-06-03',
            created_at: '2026-06-03T00:00:00.000Z',
          },
        ],
        monthly_budgets: [],
        recurring_transactions: [],
        app_settings: [],
      },
    };

    const parsedV1 = parseAndValidateBackup(JSON.stringify(v1Payload));
    await restoreBackup(destDb, parsedV1);

    const restoredAcc = (await listAccounts(destDb)).find((a) => a.id === 'v1-acc-bank');
    expect(restoredAcc).toBeDefined();
    expect(restoredAcc?.institutionCode).toBeNull();
    expect(restoredAcc?.institutionName).toBeNull();
    expect(restoredAcc?.lastFourDigits).toBeNull();

    const settings = await getAppSettings(destDb);
    expect(settings.defaultAccountId).toBeNull();
    expect(settings.bankAccountOnboardingCompleted).toBe(false);

    const txs = await listTransactions(destDb);
    expect(txs.some((t) => t.id === 'v1-tx-1' && t.categoryId === 'v1-cat-food')).toBe(true);
    const loans = await listLoans(destDb);
    const reps = await listRepayments(destDb);
    expect(loans.some((l) => l.id === 'v1-loan-1')).toBe(true);
    expect(reps.some((r) => r.id === 'v1-rep-1' && r.loanId === 'v1-loan-1')).toBe(true);

    // Balance: 100,000 opening - 12,500 expense - 20,000 lent + 5,000 repayment = 72,500
    const destAccounts = await listAccounts(destDb);
    const balances = await getAccountBalancesAndDues(destDb, destAccounts);
    expect(balances.accountBalances.find((b) => b.account.id === 'v1-acc-bank')?.balance).toBe(
      72_500,
    );
  });

  it('5. round-trips all 11 investment tables with IDs and foreign-key relationships intact', async () => {
    const srcDb = await createSqlJsClient();
    await migrate(srcDb);
    await seedIfEmpty(srcDb);

    await srcDb.run(
      `INSERT OR IGNORE INTO investment_modules (module, created_at) VALUES
       ('fd', '2026-11-01T00:00:00Z'),
       ('rd', '2026-11-01T00:00:00Z'),
       ('mf', '2026-11-01T00:00:00Z')`,
    );
    await createFixedDeposit(srcDb, {
      bankName: 'HDFC Bank',
      principalPaise: 500_000,
      interestRate: 7.25,
      startDate: '2026-11-01',
      tenure: { years: 1, months: 0, days: 0 },
      maturityDate: '2027-11-01',
      payoutType: 'cumulative',
      compoundingFrequency: 'quarterly',
    });
    await srcDb.run(
      `INSERT INTO recurring_deposits (
         id, bank_name, instalment_paise, instalment_frequency, interest_rate,
         start_date, tenure_years, tenure_months, tenure_days, maturity_date,
         compounding_frequency, notifications_enabled, closure_date,
         schedule_generated_through, notes, is_paused, created_at, updated_at
       ) VALUES (
         'rd-1', 'SBI', 500000, 'monthly', 6.8,
         '2026-11-01', 1, 0, 0, '2027-11-01',
         'quarterly', 1, NULL,
         '2026-11-01', 'Monthly RD', 0, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'
       )`,
    );
    await srcDb.run(
      `INSERT INTO recurring_deposit_transactions (id, rd_id, amount_paise, local_date, scheduled_date, created_at)
       VALUES ('rd-tx-1', 'rd-1', 500000, '2026-11-01', '2026-11-01', '2026-11-01T00:00:00Z')`,
    );
    await srcDb.run(
      `INSERT INTO recurring_deposit_pending (id, rd_id, scheduled_date, amount_paise, created_at)
       VALUES ('rd-pend-1', 'rd-1', '2026-12-01', 500000, '2026-11-01T00:00:00Z')`,
    );
    await srcDb.run(
      `INSERT INTO mutual_funds (
         id, name, category, investment_type, start_date, initial_amount_paise,
         current_value_paise, valuation_date, status, closure_date, notes,
         created_at, updated_at
       ) VALUES (
         'mf-1', 'Nifty 50 Index', 'index_fund', 'sip', '2026-11-01', 1000000,
         1050000, '2026-11-15', 'active', NULL, 'Core index',
         '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'
       )`,
    );
    await srcDb.run(
      `INSERT INTO mf_transactions (
         id, mf_id, amount_paise, transaction_date, transaction_type, notes,
         source, historical_installment_count, historical_period_start,
         historical_period_end, created_at, updated_at
       ) VALUES (
         'mf-tx-1', 'mf-1', 1000000, '2026-11-01', 'sip', 'Nov SIP',
         'manual', NULL, NULL,
         NULL, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'
       )`,
    );
    await srcDb.run(
      `INSERT INTO mf_recurring_schedules (
         id, mf_id, amount_paise, frequency, start_date, end_date,
         schedule_generated_through, next_due_date, reminder_enabled, status,
         created_at, updated_at
       ) VALUES (
         'mf-sched-1', 'mf-1', 1000000, 'monthly', '2026-11-01', NULL,
         '2026-11-01', '2026-12-01', 1, 'active',
         '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'
       )`,
    );
    await srcDb.run(
      `INSERT INTO mf_pending_entries (
         id, mf_id, recurring_schedule_id, amount_paise, scheduled_date, status,
         created_at, updated_at
       ) VALUES (
         'mf-pend-1', 'mf-1', 'mf-sched-1', 1000000, '2026-12-01', 'pending',
         '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'
       )`,
    );
    await srcDb.run(
      `INSERT INTO mf_valuations (
         id, mf_id, current_value_paise, total_invested_paise, valuation_date, created_at
       ) VALUES (
         'mf-val-1', 'mf-1', 1050000, 1000000, '2026-11-15', '2026-11-15T00:00:00Z'
       )`,
    );
    await srcDb.run(
      `INSERT INTO investment_activities (id, module, investment_id, ref_id, action, title, amount_paise, activity_date, created_at)
       VALUES ('inv-act-1', 'mf', 'mf-1', 'mf-tx-1', 'investment', 'Nifty 50 SIP', 1000000, '2026-11-01', '2026-11-01T00:00:00Z')`,
    );

    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(srcDb)));
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);
    await restoreBackup(destDb, backup);

    expect(await destDb.all('SELECT module FROM investment_modules')).toHaveLength(3);
    expect(await listFixedDeposits(destDb)).toHaveLength(1);
    expect(
      await destDb.get<{ id: string }>('SELECT id FROM recurring_deposits WHERE id = ?', ['rd-1']),
    ).toEqual({ id: 'rd-1' });
    expect(
      await destDb.get<{ rd_id: string }>(
        'SELECT rd_id FROM recurring_deposit_transactions WHERE id = ?',
        ['rd-tx-1'],
      ),
    ).toEqual({ rd_id: 'rd-1' });
    expect(
      await destDb.get<{ rd_id: string }>(
        'SELECT rd_id FROM recurring_deposit_pending WHERE id = ?',
        ['rd-pend-1'],
      ),
    ).toEqual({ rd_id: 'rd-1' });
    expect(
      await destDb.get<{ id: string }>('SELECT id FROM mutual_funds WHERE id = ?', ['mf-1']),
    ).toEqual({ id: 'mf-1' });
    expect(
      await destDb.get<{ mf_id: string }>('SELECT mf_id FROM mf_transactions WHERE id = ?', [
        'mf-tx-1',
      ]),
    ).toEqual({ mf_id: 'mf-1' });
    expect(
      await destDb.get<{ mf_id: string }>('SELECT mf_id FROM mf_recurring_schedules WHERE id = ?', [
        'mf-sched-1',
      ]),
    ).toEqual({ mf_id: 'mf-1' });
    expect(
      await destDb.get<{ mf_id: string }>('SELECT mf_id FROM mf_pending_entries WHERE id = ?', [
        'mf-pend-1',
      ]),
    ).toEqual({ mf_id: 'mf-1' });
    expect(
      await destDb.get<{ mf_id: string }>('SELECT mf_id FROM mf_valuations WHERE id = ?', [
        'mf-val-1',
      ]),
    ).toEqual({ mf_id: 'mf-1' });
    expect(
      await destDb.get<{ investment_id: string }>(
        'SELECT investment_id FROM investment_activities WHERE id = ?',
        ['inv-act-1'],
      ),
    ).toEqual({ investment_id: 'mf-1' });
  });
});
