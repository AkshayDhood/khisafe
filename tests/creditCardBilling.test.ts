import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  createAccount,
  getAccount,
  updateAccount,
} from '../src/core/database/repositories/accounts';
import { onDataChanged } from '../src/core/database/initialization/notify';
import {
  buildCreditCardBillReminders,
  clampDayToMonth,
  computeBillingCycleForStatementMonth,
  getUpcomingCreditCardBillingCycles,
} from '../src/features/accounts/services/creditCardBilling';
import { buildReminderWindowSchedules } from '../src/core/notifications/notificationReminders';
import { createBackup, restoreBackup } from '../src/services/backup/backup';
import type { Account } from '../src/shared/types/domain';

function makeCard(overrides: Partial<Account> = {}): Account {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    id: 'card-1',
    name: 'HDFC Regalia',
    type: 'credit_card',
    openingBalancePaise: 0,
    creditLimitPaise: 10000000,
    isArchived: false,
    institutionCode: null,
    institutionName: null,
    lastFourDigits: '1234',
    billingCycleClosingDay: 15,
    paymentDueDay: 5,
    advanceReminderEnabled: false,
    reminderDaysBefore: 3,
    dueDateReminderEnabled: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('credit card billing date calculations', () => {
  it('clamps days to short months and leap years', () => {
    expect(clampDayToMonth(2026, 3, 31)).toBe('2026-04-30');
    expect(clampDayToMonth(2026, 1, 31)).toBe('2026-02-28');
    expect(clampDayToMonth(2024, 1, 31)).toBe('2024-02-29');
    expect(clampDayToMonth(2024, 1, 29)).toBe('2024-02-29');
    expect(clampDayToMonth(2026, 11, 31)).toBe('2026-12-31');
    expect(clampDayToMonth(2026, 12, 5)).toBe('2027-01-05');
  });

  it('places due date in following month when due day <= closing day and same month otherwise', () => {
    expect(computeBillingCycleForStatementMonth(2026, 0, 15, 5)).toEqual({
      statementClosingDate: '2026-01-15',
      paymentDueDate: '2026-02-05',
    });
    expect(computeBillingCycleForStatementMonth(2026, 0, 5, 25)).toEqual({
      statementClosingDate: '2026-01-05',
      paymentDueDate: '2026-01-25',
    });
    expect(computeBillingCycleForStatementMonth(2026, 0, 15, 15)).toEqual({
      statementClosingDate: '2026-01-15',
      paymentDueDate: '2026-02-15',
    });
    expect(computeBillingCycleForStatementMonth(2026, 11, 15, 5)).toEqual({
      statementClosingDate: '2026-12-15',
      paymentDueDate: '2027-01-05',
    });
  });

  it('keeps distinct consecutive due dates for closing 30 and due 31 across short months', () => {
    // Feb -> Mar (non-leap)
    expect(computeBillingCycleForStatementMonth(2026, 1, 30, 31)).toEqual({
      statementClosingDate: '2026-02-28',
      paymentDueDate: '2026-02-28',
    });
    expect(computeBillingCycleForStatementMonth(2026, 2, 30, 31)).toEqual({
      statementClosingDate: '2026-03-30',
      paymentDueDate: '2026-03-31',
    });

    // Apr -> May, Jun -> Jul, Sep -> Oct, Nov -> Dec
    for (const [shortMonthIndex, expectedShortDue, expectedNextDue] of [
      [3, '2026-04-30', '2026-05-31'],
      [5, '2026-06-30', '2026-07-31'],
      [8, '2026-09-30', '2026-10-31'],
      [10, '2026-11-30', '2026-12-31'],
    ] as const) {
      const shortCycle = computeBillingCycleForStatementMonth(2026, shortMonthIndex, 30, 31);
      const nextCycle = computeBillingCycleForStatementMonth(2026, shortMonthIndex + 1, 30, 31);
      expect(shortCycle.paymentDueDate).toBe(expectedShortDue);
      expect(nextCycle.paymentDueDate).toBe(expectedNextDue);
      expect(shortCycle.paymentDueDate).not.toBe(nextCycle.paymentDueDate);
    }

    const upcoming = getUpcomingCreditCardBillingCycles({
      billingCycleClosingDay: 30,
      paymentDueDay: 31,
      today: '2026-02-10',
      cycleCount: 2,
    });
    expect(upcoming).toEqual([
      { statementClosingDate: '2026-02-28', paymentDueDate: '2026-02-28' },
      { statementClosingDate: '2026-03-30', paymentDueDate: '2026-03-31' },
    ]);
    expect(new Set(upcoming.map((cycle) => cycle.paymentDueDate)).size).toBe(2);
  });

  it('handles month-end closing 31 with due 31 and due 5 across February and leap years', () => {
    expect(computeBillingCycleForStatementMonth(2026, 1, 31, 31)).toEqual({
      statementClosingDate: '2026-02-28',
      paymentDueDate: '2026-03-31',
    });
    expect(computeBillingCycleForStatementMonth(2024, 1, 31, 31)).toEqual({
      statementClosingDate: '2024-02-29',
      paymentDueDate: '2024-03-31',
    });
    expect(computeBillingCycleForStatementMonth(2026, 1, 31, 5)).toEqual({
      statementClosingDate: '2026-02-28',
      paymentDueDate: '2026-03-05',
    });
    expect(computeBillingCycleForStatementMonth(2026, 2, 31, 5)).toEqual({
      statementClosingDate: '2026-03-31',
      paymentDueDate: '2026-04-05',
    });
  });

  it('compares configured day relationship for month-end closing and due days', () => {
    expect(computeBillingCycleForStatementMonth(2026, 1, 31, 28)).toEqual({
      statementClosingDate: '2026-02-28',
      paymentDueDate: '2026-03-28',
    });
    expect(computeBillingCycleForStatementMonth(2026, 1, 28, 31)).toEqual({
      statementClosingDate: '2026-02-28',
      paymentDueDate: '2026-02-28',
    });
    expect(computeBillingCycleForStatementMonth(2024, 1, 29, 31)).toEqual({
      statementClosingDate: '2024-02-29',
      paymentDueDate: '2024-02-29',
    });
  });

  it('returns the next two upcoming billing cycles including a cycle closed last month', () => {
    expect(
      getUpcomingCreditCardBillingCycles({
        billingCycleClosingDay: 15,
        paymentDueDay: 5,
        today: '2026-02-01',
      }),
    ).toEqual([
      { statementClosingDate: '2026-01-15', paymentDueDate: '2026-02-05' },
      { statementClosingDate: '2026-02-15', paymentDueDate: '2026-03-05' },
    ]);
  });
});

describe('credit card bill reminder scheduling', () => {
  it('supports all four independent toggle combinations', () => {
    const base = {
      today: '2026-01-20',
      now: new Date(2026, 0, 20, 8, 0, 0, 0),
      time: '09:00',
      globalEnabled: true,
    };

    expect(
      buildCreditCardBillReminders({
        ...base,
        accounts: [makeCard({ advanceReminderEnabled: false, dueDateReminderEnabled: false })],
      }),
    ).toEqual([]);

    const advanceOnly = buildCreditCardBillReminders({
      ...base,
      accounts: [
        makeCard({
          advanceReminderEnabled: true,
          reminderDaysBefore: 3,
          dueDateReminderEnabled: false,
        }),
      ],
    });
    expect(advanceOnly.map((r) => [r.kind, r.dueDate, r.notificationDate])).toEqual([
      ['advance', '2026-02-05', '2026-02-02'],
      ['advance', '2026-03-05', '2026-03-02'],
    ]);

    const dueOnly = buildCreditCardBillReminders({
      ...base,
      accounts: [makeCard({ advanceReminderEnabled: false, dueDateReminderEnabled: true })],
    });
    expect(dueOnly.map((r) => [r.kind, r.dueDate, r.notificationDate])).toEqual([
      ['on_day', '2026-02-05', '2026-02-05'],
      ['on_day', '2026-03-05', '2026-03-05'],
    ]);

    const both = buildCreditCardBillReminders({
      ...base,
      accounts: [
        makeCard({
          advanceReminderEnabled: true,
          reminderDaysBefore: 5,
          dueDateReminderEnabled: true,
        }),
      ],
    });
    expect(both.map((r) => [r.kind, r.dueDate, r.notificationDate])).toEqual([
      ['advance', '2026-02-05', '2026-01-31'],
      ['on_day', '2026-02-05', '2026-02-05'],
      ['advance', '2026-03-05', '2026-02-28'],
      ['on_day', '2026-03-05', '2026-03-05'],
    ]);
  });

  it('skips cards with incomplete billing dates or archived cards', () => {
    const base = {
      today: '2026-01-20',
      now: new Date(2026, 0, 20, 8, 0, 0, 0),
      time: '09:00',
      globalEnabled: true,
    };

    expect(
      buildCreditCardBillReminders({
        ...base,
        accounts: [
          makeCard({
            id: 'missing-closing',
            billingCycleClosingDay: null,
            advanceReminderEnabled: true,
            dueDateReminderEnabled: true,
          }),
          makeCard({
            id: 'missing-due',
            paymentDueDay: null,
            advanceReminderEnabled: true,
            dueDateReminderEnabled: true,
          }),
          makeCard({
            id: 'archived',
            isArchived: true,
            advanceReminderEnabled: true,
            dueDateReminderEnabled: true,
          }),
        ],
      }),
    ).toEqual([]);
  });

  it('rolls the two-cycle scheduling horizon forward as cycles pass', () => {
    const card = makeCard({
      billingCycleClosingDay: 15,
      paymentDueDay: 5,
      advanceReminderEnabled: false,
      dueDateReminderEnabled: true,
    });

    const beforeFirst = buildCreditCardBillReminders({
      accounts: [card],
      today: '2026-02-01',
      now: new Date(2026, 1, 1, 8, 0, 0, 0),
      time: '09:00',
      globalEnabled: true,
    });
    expect(beforeFirst.map((r) => r.dueDate)).toEqual(['2026-02-05', '2026-03-05']);

    const afterFirst = buildCreditCardBillReminders({
      accounts: [card],
      today: '2026-02-05',
      now: new Date(2026, 1, 5, 10, 0, 0, 0),
      time: '09:00',
      globalEnabled: true,
    });
    expect(afterFirst.map((r) => r.dueDate)).toEqual(['2026-03-05', '2026-04-05']);

    const afterSecond = buildCreditCardBillReminders({
      accounts: [card],
      today: '2026-03-06',
      now: new Date(2026, 2, 6, 8, 0, 0, 0),
      time: '09:00',
      globalEnabled: true,
    });
    expect(afterSecond.map((r) => r.dueDate)).toEqual(['2026-04-05', '2026-05-05']);
  });

  it('does not generate duplicate reminders for closing 30 and due 31 across short months', () => {
    const reminders = buildCreditCardBillReminders({
      accounts: [
        makeCard({
          billingCycleClosingDay: 30,
          paymentDueDay: 31,
          advanceReminderEnabled: true,
          reminderDaysBefore: 3,
          dueDateReminderEnabled: true,
        }),
      ],
      today: '2026-02-10',
      now: new Date(2026, 1, 10, 8, 0, 0, 0),
      time: '09:00',
      globalEnabled: true,
    });

    expect(reminders.map((r) => [r.kind, r.dueDate, r.notificationDate])).toEqual([
      ['advance', '2026-02-28', '2026-02-25'],
      ['on_day', '2026-02-28', '2026-02-28'],
      ['advance', '2026-03-31', '2026-03-28'],
      ['on_day', '2026-03-31', '2026-03-31'],
    ]);

    const keys = reminders.map((r) => `${r.accountId}:${r.kind}:${r.dueDate}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('creates independent schedule keys for multiple cards due on the same date', () => {
    const reminders = buildCreditCardBillReminders({
      accounts: [
        makeCard({ id: 'card-a', name: 'Card A', dueDateReminderEnabled: true }),
        makeCard({ id: 'card-b', name: 'Card B', dueDateReminderEnabled: true }),
      ],
      today: '2026-01-20',
      now: new Date(2026, 0, 20, 8, 0, 0, 0),
      time: '09:00',
      globalEnabled: true,
    });

    const plans = buildReminderWindowSchedules({
      loans: [],
      repayments: [],
      recurring: [],
      categoryNames: new Map(),
      creditCardBillReminders: reminders,
      time: '09:00',
      today: '2026-01-20',
      now: new Date(2026, 0, 20, 8, 0, 0, 0),
    });

    expect(plans.map((plan) => `${plan.type}:${plan.key}`)).toEqual([
      'credit_card_bill_due:card-a:on_day:2026-02-05',
      'credit_card_bill_due:card-a:on_day:2026-03-05',
      'credit_card_bill_due:card-b:on_day:2026-02-05',
      'credit_card_bill_due:card-b:on_day:2026-03-05',
    ]);
  });
});

describe('credit card billing repository and backup persistence', () => {
  it('persists, updates, normalizes, and emits accounts scope on change', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const events: unknown[] = [];
    const unsubscribe = onDataChanged(
      (scope) => {
        events.push(scope);
      },
      ['accounts'],
    );

    try {
      const bank = await createAccount(db, {
        name: 'Savings',
        type: 'bank',
        openingBalancePaise: 0,
        billingCycleClosingDay: 15,
        paymentDueDay: 5,
        advanceReminderEnabled: true,
        reminderDaysBefore: 5,
        dueDateReminderEnabled: true,
      });
      expect(bank.billingCycleClosingDay).toBeNull();
      expect(bank.paymentDueDay).toBeNull();
      expect(bank.advanceReminderEnabled).toBe(false);
      expect(bank.reminderDaysBefore).toBe(3);
      expect(bank.dueDateReminderEnabled).toBe(false);

      const card = await createAccount(db, {
        name: 'ICICI Amazon',
        type: 'credit_card',
        openingBalancePaise: 0,
        billingCycleClosingDay: 15,
        paymentDueDay: 5,
        advanceReminderEnabled: true,
        reminderDaysBefore: 4,
        dueDateReminderEnabled: true,
      });

      expect(card.billingCycleClosingDay).toBe(15);
      expect(card.paymentDueDay).toBe(5);
      expect(card.advanceReminderEnabled).toBe(true);
      expect(card.reminderDaysBefore).toBe(4);
      expect(card.dueDateReminderEnabled).toBe(true);

      await expect(
        createAccount(db, {
          name: 'Invalid Day Card',
          type: 'credit_card',
          openingBalancePaise: 0,
          billingCycleClosingDay: 32,
        }),
      ).rejects.toThrow();

      await expect(
        createAccount(db, {
          name: 'Invalid Interval Card',
          type: 'credit_card',
          openingBalancePaise: 0,
          reminderDaysBefore: 8,
        }),
      ).rejects.toThrow();

      await updateAccount(db, card.id, {
        name: 'ICICI Amazon',
        openingBalancePaise: 0,
        billingCycleClosingDay: null,
        paymentDueDay: null,
        advanceReminderEnabled: true,
        reminderDaysBefore: 7,
        dueDateReminderEnabled: false,
      });

      const updated = await getAccount(db, card.id);
      expect(updated?.billingCycleClosingDay).toBeNull();
      expect(updated?.paymentDueDay).toBeNull();
      expect(updated?.advanceReminderEnabled).toBe(true);
      expect(updated?.reminderDaysBefore).toBe(7);
      expect(updated?.dueDateReminderEnabled).toBe(false);
      expect(events).toEqual(['accounts', 'accounts', 'accounts']);
    } finally {
      unsubscribe();
    }
  });

  it('exports and restores billing config in replace mode and preserves local config in merge mode', async () => {
    const sourceDb = await createSqlJsClient();
    await migrate(sourceDb);
    await seedIfEmpty(sourceDb);

    const card = await createAccount(sourceDb, {
      name: 'HDFC Millennia',
      type: 'credit_card',
      openingBalancePaise: 0,
      billingCycleClosingDay: 20,
      paymentDueDay: 10,
      advanceReminderEnabled: true,
      reminderDaysBefore: 5,
      dueDateReminderEnabled: true,
    });

    const backup = await createBackup(sourceDb);

    const replaceDb = await createSqlJsClient();
    await migrate(replaceDb);
    await seedIfEmpty(replaceDb);
    await restoreBackup(replaceDb, backup, { mode: 'replace', confirmed: true });

    const replaced = await getAccount(replaceDb, card.id);
    expect(replaced?.billingCycleClosingDay).toBe(20);
    expect(replaced?.paymentDueDay).toBe(10);
    expect(replaced?.advanceReminderEnabled).toBe(true);
    expect(replaced?.reminderDaysBefore).toBe(5);
    expect(replaced?.dueDateReminderEnabled).toBe(true);

    // Local card WITH billing config keeps its own configuration during merge restore.
    const mergeExistingDb = await createSqlJsClient();
    await migrate(mergeExistingDb);
    await seedIfEmpty(mergeExistingDb);
    await restoreBackup(mergeExistingDb, backup, { mode: 'replace', confirmed: true });
    await updateAccount(mergeExistingDb, card.id, {
      name: 'HDFC Millennia',
      openingBalancePaise: 0,
      billingCycleClosingDay: 12,
      paymentDueDay: 2,
      advanceReminderEnabled: false,
      reminderDaysBefore: 2,
      dueDateReminderEnabled: true,
    });
    await restoreBackup(mergeExistingDb, backup, { mode: 'merge' });
    const mergedPreserved = await getAccount(mergeExistingDb, card.id);
    expect(mergedPreserved?.billingCycleClosingDay).toBe(12);
    expect(mergedPreserved?.paymentDueDay).toBe(2);
    expect(mergedPreserved?.advanceReminderEnabled).toBe(false);
    expect(mergedPreserved?.reminderDaysBefore).toBe(2);
    expect(mergedPreserved?.dueDateReminderEnabled).toBe(true);

    // Local card WITHOUT billing config imports configuration from backup during merge restore.
    const mergeEmptyDb = await createSqlJsClient();
    await migrate(mergeEmptyDb);
    await seedIfEmpty(mergeEmptyDb);
    await restoreBackup(mergeEmptyDb, backup, { mode: 'replace', confirmed: true });
    await updateAccount(mergeEmptyDb, card.id, {
      name: 'HDFC Millennia',
      openingBalancePaise: 0,
      billingCycleClosingDay: null,
      paymentDueDay: null,
      advanceReminderEnabled: false,
      reminderDaysBefore: 3,
      dueDateReminderEnabled: false,
    });
    await restoreBackup(mergeEmptyDb, backup, { mode: 'merge' });
    const mergedImported = await getAccount(mergeEmptyDb, card.id);
    expect(mergedImported?.billingCycleClosingDay).toBe(20);
    expect(mergedImported?.paymentDueDay).toBe(10);
    expect(mergedImported?.advanceReminderEnabled).toBe(true);
    expect(mergedImported?.reminderDaysBefore).toBe(5);
    expect(mergedImported?.dueDateReminderEnabled).toBe(true);
  });
});
