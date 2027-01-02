import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as expoClient from '../src/core/database/connection/expoClient';
import type { DbClient } from '../src/core/database/connection/adapter';
import * as financeLoaders from '../src/core/data/financeLoaders';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { setNotificationsEnabled } from '../src/core/database/repositories/settings';
import {
  addRepayment,
  buildLoanEmiReminders,
  createLoan,
  disableLoanEmiSchedule,
  generateDueLoanEmiEntries,
  getAccountBalancesAndDues,
  listAccounts,
  listLoanEmiEntries,
  listLoanEmiSchedules,
  listRepayments,
  listTransactions,
  saveLoanEmiSchedule,
} from '../src/core/database/repositories';
import { createBackup, parseAndValidateBackup, restoreBackup } from '../src/services/backup/backup';
import type { LoanEmiInput } from '../src/shared/types/domain';
import * as dateUtils from '../src/shared/utils/dates';
import {
  computeAccountBalance,
  incomeExpenseTotals,
} from '../src/features/home/services/accounting';

describe('independent loan EMI schedules', () => {
  let db: DbClient;
  let accountId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    accountId = (await listAccounts(db)).find((account) => account.type === 'cash')!.id;
  });

  const emi = (startDate: string, overrides: Partial<LoanEmiInput> = {}): LoanEmiInput => ({
    amountPaise: 500_000,
    frequency: 'monthly',
    startDate,
    onDayNotification: true,
    advanceNotification: false,
    advanceDays: 1,
    ...overrides,
  });

  async function makeLoan(
    direction: 'lent' | 'borrowed',
    schedule?: LoanEmiInput,
    localDate = '2026-01-01',
  ) {
    return createLoan(db, {
      direction,
      personName: direction === 'lent' ? 'Asha' : 'Ravi',
      principalPaise: 5_000_000,
      localDate,
      accountId,
      notes: null,
      emi: schedule,
    });
  }

  it('does not generate entries before a future EMI start date', async () => {
    const loan = await makeLoan('lent', emi('2027-02-15'));
    const schedule = (await listLoanEmiSchedules(db))[0];
    expect(schedule).toMatchObject({
      loanId: loan.id,
      nextDueDate: '2027-02-15',
      amountPaise: 500_000,
    });
    expect(await listLoanEmiEntries(db)).toEqual([]);
  });

  it('consolidates missed installments into one entry and advances to the next due date', async () => {
    await makeLoan('lent');
    const loan = await makeLoan('borrowed');
    await saveLoanEmiSchedule(db, loan.id, emi('2026-09-01'), '2026-12-01');

    expect(await listLoanEmiEntries(db, loan.id)).toMatchObject([
      {
        amountPaise: 1_500_000,
        instalmentCount: 3,
        periodStartDate: '2026-09-01',
        periodEndDate: '2026-11-01',
        isConsolidated: true,
      },
    ]);
    expect((await listLoanEmiSchedules(db)).find((item) => item.loanId === loan.id)).toMatchObject({
      nextDueDate: '2027-01-01',
    });
  });

  it('uses month-end recurrence without drift and generates each due date idempotently', async () => {
    const loan = await makeLoan('lent', undefined, '2023-12-31');
    await saveLoanEmiSchedule(db, loan.id, emi('2024-01-31'), '2024-01-01');
    expect(await generateDueLoanEmiEntries(db, '2024-04-30')).toBe(4);
    expect(
      (await listLoanEmiEntries(db, loan.id)).map((entry) => entry.scheduledDate).sort(),
    ).toEqual(['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30']);
    expect(await generateDueLoanEmiEntries(db, '2024-04-30')).toBe(0);
    expect(await listLoanEmiEntries(db, loan.id)).toHaveLength(4);
  });

  it('generates due loan EMIs independently of the notification setting', async () => {
    const todaySpy = jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue('2026-11-27');
    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    try {
      const loan = await makeLoan('lent', undefined, '2026-10-28');
      await saveLoanEmiSchedule(db, loan.id, emi('2026-11-28'), '2026-11-27');
      await setNotificationsEnabled(db, false);

      todaySpy.mockReturnValue('2026-11-28');
      const loansData = await financeLoaders.loadLoansDataFromDb();

      expect(loansData.emiEntries).toEqual([
        expect.objectContaining({
          loanId: loan.id,
          scheduledDate: '2026-11-28',
        }),
      ]);
    } finally {
      dbSpy.mockRestore();
      todaySpy.mockRestore();
    }
  });

  it('preserves generated history when EMI settings change or the schedule is disabled', async () => {
    const loan = await makeLoan('borrowed', undefined, '2025-12-31');
    await saveLoanEmiSchedule(db, loan.id, emi('2026-01-31'), '2026-01-01');
    await generateDueLoanEmiEntries(db, '2026-02-28');
    const original = await listLoanEmiEntries(db, loan.id);
    await saveLoanEmiSchedule(
      db,
      loan.id,
      emi('2026-01-31', { amountPaise: 700_000 }),
      '2026-02-28',
    );

    expect(await listLoanEmiEntries(db, loan.id)).toEqual(original);
    await disableLoanEmiSchedule(db, loan.id);
    await generateDueLoanEmiEntries(db, '2026-05-31');
    expect(await listLoanEmiEntries(db, loan.id)).toEqual(original);
  });

  it('records EMI payments independently from main transactions and account balances', async () => {
    const account = (await listAccounts(db)).find((item) => item.id === accountId)!;
    const transactionCount = (await listTransactions(db)).length;
    const loan = await makeLoan('lent', undefined, '2025-12-31');
    await saveLoanEmiSchedule(db, loan.id, emi('2026-01-31'), '2026-01-01');
    await generateDueLoanEmiEntries(db, '2026-01-31');
    const entry = (await listLoanEmiEntries(db, loan.id))[0];
    await addRepayment(db, {
      loanId: loan.id,
      emiEntryId: entry.id,
      amountPaise: entry.amountPaise,
      localDate: '2026-01-31',
      accountId,
      note: 'EMI paid',
    });

    expect(await listTransactions(db)).toHaveLength(transactionCount);
    expect(computeAccountBalance(account, await listTransactions(db), [loan])).toBe(0);
    expect(incomeExpenseTotals(await listTransactions(db))).toEqual({
      incomePaise: 0,
      expensePaise: 0,
      netPaise: 0,
    });
    const balances = await getAccountBalancesAndDues(db, [account]);
    expect(balances.accountBalances[0].balance).toBe(0);
    expect((await listRepayments(db, loan.id))[0]).toMatchObject({ emiEntryId: entry.id });
  });

  it('retains the on-day reminder after due-date generation and removes it once paid', async () => {
    const loan = await makeLoan('lent', undefined, '2025-12-31');
    await saveLoanEmiSchedule(db, loan.id, emi('2026-01-31'), '2026-01-30');
    await generateDueLoanEmiEntries(db, '2026-01-31');
    const schedule = (await listLoanEmiSchedules(db))[0]!;
    const entries = await listLoanEmiEntries(db, loan.id);
    const reminders = buildLoanEmiReminders({
      loans: [loan],
      schedules: [schedule],
      entries,
      repayments: [],
      today: '2026-01-31',
      globalEnabled: true,
    });
    expect(reminders).toEqual([
      expect.objectContaining({
        kind: 'on_day',
        dueDate: '2026-01-31',
        notificationDate: '2026-01-31',
        reminderDays: 0,
      }),
      expect.objectContaining({
        kind: 'on_day',
        dueDate: '2026-02-28',
        notificationDate: '2026-02-28',
        reminderDays: 0,
      }),
    ]);

    const repayment = await addRepayment(db, {
      loanId: loan.id,
      emiEntryId: entries[0]!.id,
      amountPaise: entries[0]!.amountPaise,
      localDate: '2026-01-31',
      accountId,
      note: 'Paid',
    });
    expect(
      buildLoanEmiReminders({
        loans: [loan],
        schedules: [schedule],
        entries,
        repayments: [repayment],
        today: '2026-01-31',
        globalEnabled: true,
      }).filter((reminder) => reminder.notificationDate === '2026-01-31'),
    ).toEqual([]);
  });

  it.each([
    [{ onDayNotification: true, advanceNotification: false }, ['on_day']],
    [{ onDayNotification: false, advanceNotification: true, advanceDays: 1 }, ['advance']],
    [
      { onDayNotification: true, advanceNotification: true, advanceDays: 28 },
      ['on_day', 'advance'],
    ],
    [{ onDayNotification: false, advanceNotification: false }, []],
  ])('builds independent notification plans for %o', async (settings, expectedKinds) => {
    const loan = await makeLoan('borrowed');
    await saveLoanEmiSchedule(db, loan.id, emi('2026-03-15', settings), '2026-02-15');
    const reminders = buildLoanEmiReminders({
      loans: [loan],
      schedules: await listLoanEmiSchedules(db),
      today: '2026-02-15',
      globalEnabled: true,
    });
    expect(reminders.map((item) => item.kind)).toEqual(expectedKinds);
    if (settings.advanceNotification) {
      expect(reminders.find((item) => item.kind === 'advance')?.reminderDays).toBe(
        'advanceDays' in settings ? settings.advanceDays : 1,
      );
    }
  });

  it('round-trips EMI schedules, history, and nullable repayment links through backup', async () => {
    const loan = await makeLoan('lent', undefined, '2025-12-01');
    await saveLoanEmiSchedule(db, loan.id, emi('2026-01-01'), '2026-01-01');
    await generateDueLoanEmiEntries(db, '2026-01-01');
    await addRepayment(db, {
      loanId: loan.id,
      amountPaise: 100_000,
      localDate: '2026-01-01',
      accountId,
      note: 'Partial',
    });

    const restored = await createSqlJsClient();
    await migrate(restored);
    await restoreBackup(restored, parseAndValidateBackup(JSON.stringify(await createBackup(db))));
    expect(await listLoanEmiSchedules(restored)).toHaveLength(1);
    expect(await listLoanEmiEntries(restored)).toHaveLength(1);
    expect(await listRepayments(restored)).toMatchObject([
      { emiEntryId: null, amountPaise: 100_000, note: 'Partial' },
    ]);
  });
});
