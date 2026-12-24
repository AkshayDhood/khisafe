import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { createFixedDeposit } from '../src/core/database/repositories/fixedDeposits';
import {
  listInvestmentActivities,
  listInvestmentModules,
} from '../src/core/database/repositories/investments';
import {
  acceptRecurringDepositPending,
  addRecurringDepositInstalment,
  closeRecurringDeposit,
  createRecurringDeposit,
  deleteRecurringDeposit,
  generateDueRecurringDepositPending,
  listRecurringDepositPending,
  listRecurringDepositTransactions,
  listRecurringDeposits,
  setRecurringDepositPaused,
  updateRecurringDeposit,
} from '../src/core/database/repositories/recurringDeposits';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  buildRecurringDepositReminders,
  calculateRecurringDeposit,
  listScheduledInstalmentDates,
  summarizeRecurringDeposits,
} from '../src/features/investments/services/recurringDeposits';
import { getNotificationRoute } from '../src/navigation/notificationRouting';
import { getAppRouteState } from '../src/navigation/routeState';
import { createBackup, parseAndValidateBackup, restoreBackup } from '../src/services/backup/backup';
import type { RecurringDepositInput } from '../src/shared/types/domain';

const input: RecurringDepositInput = {
  bankName: 'Test Bank',
  instalmentPaise: 100_000,
  instalmentFrequency: 'monthly',
  interestRate: 6,
  startDate: '2024-01-31',
  tenure: { years: 1, months: 0, days: 0 },
  maturityDate: '2025-01-31',
  compoundingFrequency: 'quarterly',
  notificationsEnabled: true,
};

describe('recurring deposit schedule and calculations', () => {
  it('computes month-end schedules from the start date without drift', () => {
    const dates = listScheduledInstalmentDates(input, '2024-04-30');
    expect(dates).toEqual(['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30']);
  });

  it('never schedules on or after maturity', () => {
    const dates = listScheduledInstalmentDates(input, '2030-01-01');
    expect(dates).toHaveLength(12);
    expect(dates[dates.length - 1] < input.maturityDate).toBe(true);
  });

  it('sums principal and accrues interest only for recorded instalments', () => {
    const rd = { ...input, id: 'rd', createdAt: '', updatedAt: '' };
    const txs = [
      {
        id: 't1',
        rdId: 'rd',
        amountPaise: 100_000,
        localDate: '2024-01-31',
        scheduledDate: null,
        createdAt: '',
      },
      {
        id: 't2',
        rdId: 'rd',
        amountPaise: 100_000,
        localDate: '2024-02-29',
        scheduledDate: null,
        createdAt: '',
      },
    ];
    const calc = calculateRecurringDeposit(rd, txs, '2024-06-30');
    expect(calc.status).toBe('active');
    expect(calc.principalPaise).toBe(200_000);
    expect(calc.accumulatedInterestPaise).toBeGreaterThan(0);
    expect(calc.portfolioValuePaise).toBe(200_000 + calc.accumulatedInterestPaise);
    expect(
      calculateRecurringDeposit({ ...rd, closureDate: '2024-03-01' }, txs, '2024-06-30').status,
    ).toBe('closed');
    expect(summarizeRecurringDeposits([rd], txs, '2024-06-30').investedPaise).toBe(200_000);
  });

  it('requires both the global setting and the per-RD toggle for reminders', () => {
    const rd = { ...input, id: 'rd', createdAt: '', updatedAt: '' };
    const build = (globalEnabled: boolean, notificationsEnabled: boolean) =>
      buildRecurringDepositReminders({
        deposits: [{ ...rd, notificationsEnabled }],
        pending: [],
        today: '2024-02-01',
        globalEnabled,
      });
    expect(build(true, true)).toEqual([{ rdId: 'rd', bankName: 'Test Bank', date: '2024-02-29' }]);
    expect(build(false, true)).toEqual([]);
    expect(build(true, false)).toEqual([]);
    expect(
      buildRecurringDepositReminders({
        deposits: [{ ...rd, isPaused: true }],
        pending: [
          { id: 'p', rdId: 'rd', scheduledDate: '2024-01-31', amountPaise: 100_000, createdAt: '' },
        ],
        today: '2024-02-01',
        globalEnabled: true,
      }),
    ).toEqual([]);
  });
});

describe('recurring deposit persistence', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
  });

  it('adds manual premiums, validates them, and closes the RD', async () => {
    const rd = await createRecurringDeposit(db, input);
    await expect(
      addRecurringDepositInstalment(
        db,
        rd.id,
        { amountPaise: 0, localDate: '2024-02-01' },
        '2024-03-01',
      ),
    ).rejects.toThrow();
    await expect(
      addRecurringDepositInstalment(
        db,
        rd.id,
        { amountPaise: 1000, localDate: '2024-04-01' },
        '2024-03-01',
      ),
    ).rejects.toThrow();
    await addRecurringDepositInstalment(
      db,
      rd.id,
      { amountPaise: 5000, localDate: '2024-02-10' },
      '2024-03-01',
    );
    const closed = await closeRecurringDeposit(db, rd.id, '2024-02-20');
    expect(closed.closureDate).toBe('2024-02-20');
    expect(await listRecurringDepositTransactions(db)).toHaveLength(13);
    await generateDueRecurringDepositPending(db, '2024-06-30');
    expect(await listRecurringDepositPending(db)).toHaveLength(0);
  });

  it('resets the schedule when dates change and removes children on delete', async () => {
    const rd = await createRecurringDeposit(db, input);
    await generateDueRecurringDepositPending(db, '2024-02-29');
    await updateRecurringDeposit(db, rd.id, { ...input, startDate: '2024-02-15' });
    expect(await listRecurringDepositPending(db)).toHaveLength(0);

    await deleteRecurringDeposit(db, rd.id);
    expect(await listRecurringDeposits(db)).toHaveLength(0);
    expect(await listInvestmentActivities(db)).toHaveLength(0);
  });

  it('saves and clears optional notes when editing an RD', async () => {
    const rd = await createRecurringDeposit(db, { ...input, notes: ' First ' });
    expect(rd.notes).toBe('First');
    expect((await updateRecurringDeposit(db, rd.id, { ...input, notes: ' Updated ' })).notes).toBe(
      'Updated',
    );
    expect((await updateRecurringDeposit(db, rd.id, { ...input, notes: '  ' })).notes).toBeNull();
  });

  it('tracks investment modules independently of each other', async () => {
    expect(await listInvestmentModules(db)).toEqual([]);
    await createRecurringDeposit(db, input);
    expect(await listInvestmentModules(db)).toEqual(['rd']);
    await createFixedDeposit(db, {
      bankName: 'FD Bank',
      principalPaise: 100_000,
      interestRate: 7,
      startDate: '2024-01-01',
      tenure: { years: 1, months: 0, days: 0 },
      maturityDate: '2025-01-01',
      payoutType: 'cumulative',
      compoundingFrequency: 'quarterly',
    });
    expect(await listInvestmentModules(db)).toEqual(['rd', 'fd']);
  });

  it('round-trips recurring deposit data through backups and maps legacy settings keys', async () => {
    const rd = await createRecurringDeposit(db, { ...input, notes: '  Test note  ' });
    await setRecurringDepositPaused(db, rd.id, true);
    await addRecurringDepositInstalment(
      db,
      rd.id,
      { amountPaise: 100_000, localDate: '2024-02-01' },
      '2024-03-01',
    );
    const backup = await createBackup(db);
    backup.data.app_settings = [
      ...(backup.data.app_settings ?? []),
      { key: 'loan_due_reminder_time', value: '07:15' },
    ];

    const restored = await createSqlJsClient();
    await migrate(restored);
    await restoreBackup(restored, parseAndValidateBackup(JSON.stringify(backup)));
    expect(await listRecurringDeposits(restored)).toMatchObject([
      { notes: 'Test note', isPaused: true },
    ]);
    expect(await listRecurringDepositTransactions(restored)).toHaveLength(13);
    expect(await listInvestmentModules(restored)).toEqual(['rd']);
    expect(
      await restored.get('SELECT value FROM app_settings WHERE key = ?', ['notification_time']),
    ).toEqual({ value: '07:15' });
  });

  it('preserves pending and paid installments while pausing and resumes without backfill or duplicates', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2029-12-15T12:00:00.000Z'));
    try {
      const future = {
        ...input,
        startDate: '2030-01-01',
        maturityDate: '2031-01-01',
      };
      const rd = await createRecurringDeposit(db, future);
      jest.setSystemTime(new Date('2030-02-01T12:00:00.000Z'));
      await generateDueRecurringDepositPending(db, '2030-02-01');
      const original = await listRecurringDepositPending(db);
      expect(original.map((item) => item.scheduledDate)).toEqual(['2030-01-01', '2030-02-01']);
      await acceptRecurringDepositPending(db, original[0].id);
      await setRecurringDepositPaused(db, rd.id, true, '2030-02-02');
      await generateDueRecurringDepositPending(db, '2030-04-01');
      expect(await listRecurringDepositPending(db)).toEqual([original[1]]);
      expect((await listRecurringDeposits(db))[0].isPaused).toBe(true);
      await setRecurringDepositPaused(db, rd.id, false, '2030-04-01');
      await generateDueRecurringDepositPending(db, '2030-04-01');
      await generateDueRecurringDepositPending(db, '2030-04-01');
      expect((await listRecurringDepositPending(db)).map((item) => item.scheduledDate)).toEqual([
        '2030-02-01',
        '2030-04-01',
      ]);
      expect(
        (await listRecurringDepositTransactions(db)).map((item) => item.scheduledDate),
      ).toEqual(['2030-01-01']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('restores legacy backups without RD notes or pause fields', async () => {
    await createRecurringDeposit(db, input);
    const backup = await createBackup(db);
    for (const row of backup.data.recurring_deposits ?? []) {
      delete row.notes;
      delete row.is_paused;
    }
    const restored = await createSqlJsClient();
    await migrate(restored);
    await restoreBackup(restored, parseAndValidateBackup(JSON.stringify(backup)));
    expect(await listRecurringDeposits(restored)).toMatchObject([{ notes: null, isPaused: false }]);
  });

  it('executes transaction queries sequentially during createRecurringDeposit and preserves RD calculations', async () => {
    let inFlight = 0;
    let maxConcurrent = 0;
    const wrapTxClient = (client: DbClient): DbClient => {
      const track = async <T>(fn: () => Promise<T>): Promise<T> => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        // Yield once so any Promise.all overlap inside the transaction would be detected.
        await Promise.resolve();
        try {
          return await fn();
        } finally {
          inFlight -= 1;
        }
      };
      return {
        exec: (sql, context) => track(() => client.exec(sql, context)),
        run: (sql, params) => track(() => client.run(sql, params)),
        get: (sql, params) => track(() => client.get(sql, params)),
        all: (sql, params) => track(() => client.all(sql, params)),
        withTransaction: (fn) => client.withTransaction((tx) => fn(wrapTxClient(tx))),
        withExclusiveTransaction: (fn) =>
          client.withExclusiveTransaction((tx) => fn(wrapTxClient(tx))),
      };
    };

    const rd = await createRecurringDeposit(wrapTxClient(db), input);
    expect(maxConcurrent).toBe(1);
    expect(rd.bankName).toBe(input.bankName);
    expect(rd.instalmentPaise).toBe(100_000);
    expect(
      (await listRecurringDepositTransactions(db)).filter((tx) => tx.rdId === rd.id),
    ).toHaveLength(12);
    expect(await listInvestmentModules(db)).toEqual(['rd']);
    expect(await listInvestmentActivities(db)).toMatchObject([
      { module: 'rd', investmentId: rd.id, action: 'created', amountPaise: 100_000 },
    ]);
  });

  it('rolls back the entire RD creation if logging investment activity fails after RD insert and backfill', async () => {
    await db.exec(
      `CREATE TRIGGER fail_rd_activity_insert BEFORE INSERT ON investment_activities
       WHEN NEW.module = 'rd'
       BEGIN SELECT RAISE(ABORT, 'activity log rejected'); END`,
    );

    await expect(createRecurringDeposit(db, input)).rejects.toThrow('activity log rejected');

    expect(await listRecurringDeposits(db)).toHaveLength(0);
    expect(await listRecurringDepositTransactions(db)).toHaveLength(0);
    expect(await listInvestmentModules(db)).toHaveLength(0);
    expect(await listInvestmentActivities(db)).toHaveLength(0);
  });
});

describe('recurring deposit routing', () => {
  it('routes RD notifications and exposes the new pages under the investments tab', () => {
    expect(getNotificationRoute({ notificationType: 'rd_instalment' })).toBe('/rd-pending');
    expect(getAppRouteState('/rd-pending')).toMatchObject({
      showRdPending: true,
      tab: 'investments',
    });
    expect(getAppRouteState('/investment-activity')).toMatchObject({
      showInvestmentActivity: true,
      tab: 'investments',
    });
  });
});
