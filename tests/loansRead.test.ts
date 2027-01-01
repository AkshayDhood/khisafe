import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount } from '../src/core/database/repositories/accounts';
import {
  getLoan,
  listLoans,
  listNotificationLoans,
  listNotificationRepayments,
  listRepayments,
} from '../src/core/database/repositories/loansRead';

async function setupDb() {
  const db = await createSqlJsClient();
  await migrate(db);
  await seedIfEmpty(db);
  const account = await createAccount(db, {
    name: 'Test Bank',
    type: 'bank',
    openingBalancePaise: 100000,
  });
  return { db, account };
}

describe('loansRead repository', () => {
  it('returns empty arrays and undefined on an empty database', async () => {
    const { db } = await setupDb();
    expect(await listLoans(db)).toEqual([]);
    expect(await getLoan(db, 'missing')).toBeUndefined();
    expect(await listNotificationLoans(db, '2026-12-30')).toEqual([]);
    expect(await listNotificationRepayments(db, '2026-12-30')).toEqual([]);
    expect(await listRepayments(db)).toEqual([]);
    expect(await listRepayments(db, 'missing')).toEqual([]);
  });

  it('orders loans and repayments descending and filters notification loans correctly', async () => {
    const { db, account } = await setupDb();
    const ts = '2026-12-01T10:00:00.000Z';

    // 1. Unsettled loan with future due date -> included in notifications
    await db.run(
      `INSERT INTO loans (id, direction, person_name, principal_paise, local_date, due_date, account_id, notes, is_settled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['l-future', 'lent', 'Alice', 50000, '2026-12-05', '2027-01-10', account.id, null, 0, ts, ts],
    );
    // 2. Unsettled loan with past due date and NO active EMI -> excluded from notifications
    await db.run(
      `INSERT INTO loans (id, direction, person_name, principal_paise, local_date, due_date, account_id, notes, is_settled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['l-past', 'borrowed', 'Bob', 30000, '2026-11-01', '2026-12-01', account.id, null, 0, ts, ts],
    );
    // 3. Unsettled loan with past due date BUT active EMI schedule -> included in notifications
    await db.run(
      `INSERT INTO loans (id, direction, person_name, principal_paise, local_date, due_date, account_id, notes, is_settled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'l-emi',
        'borrowed',
        'Carol',
        90000,
        '2026-12-10',
        '2026-12-01',
        account.id,
        null,
        0,
        ts,
        ts,
      ],
    );
    await db.run(
      `INSERT INTO loan_emi_schedules (id, loan_id, amount_paise, frequency, start_date, next_due_date, on_day_notification, advance_notification, advance_days, is_active, generated_through, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['s-1', 'l-emi', 10000, 'monthly', '2026-12-10', '2027-01-10', 1, 0, 3, 1, null, ts, ts],
    );
    // 4. Settled loan with future due date -> excluded from notifications
    await db.run(
      `INSERT INTO loans (id, direction, person_name, principal_paise, local_date, due_date, account_id, notes, is_settled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['l-settled', 'lent', 'Dave', 10000, '2026-12-02', '2027-02-01', account.id, null, 1, ts, ts],
    );

    // Repayments across loans
    await db.run(
      `INSERT INTO loan_repayments (id, loan_id, amount_paise, local_date, account_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['r-1', 'l-future', 10000, '2026-12-15', account.id, 'part 1', ts],
    );
    await db.run(
      `INSERT INTO loan_repayments (id, loan_id, amount_paise, local_date, account_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['r-2', 'l-past', 5000, '2026-12-20', account.id, 'bob', ts],
    );
    await db.run(
      `INSERT INTO loan_repayments (id, loan_id, amount_paise, local_date, account_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['r-3', 'l-settled', 10000, '2026-12-25', account.id, 'done', ts],
    );

    const allLoans = await listLoans(db);
    expect(allLoans.map((l) => l.id)).toEqual(['l-emi', 'l-future', 'l-settled', 'l-past']);

    const single = await getLoan(db, 'l-future');
    expect(single).toMatchObject({ id: 'l-future', personName: 'Alice', isSettled: false });
    expect(await getLoan(db, 'does-not-exist')).toBeUndefined();

    const notifLoans = await listNotificationLoans(db, '2026-12-30');
    expect(notifLoans.map((l) => l.id)).toEqual(['l-emi', 'l-future']);

    const notifRepayments = await listNotificationRepayments(db, '2026-12-30');
    expect(notifRepayments.map((r) => r.id)).toEqual(['r-1']);

    const allRepayments = await listRepayments(db);
    expect(allRepayments.map((r) => r.id)).toEqual(['r-3', 'r-2', 'r-1']);

    const filteredRepayments = await listRepayments(db, 'l-future');
    expect(filteredRepayments.map((r) => r.id)).toEqual(['r-1']);
  });
});
