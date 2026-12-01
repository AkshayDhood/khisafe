import { addDays, isLocalDateString, nowIso, toLocalDateString } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import { ValidationError } from '../../../shared/utils/validation';
import {
  listScheduledInstalmentDates,
  requireValidRecurringDeposit,
  validateRecurringDepositInstalment,
} from '../../../features/investments/services/recurringDeposits';
import type {
  RecurringDeposit,
  RecurringDepositInput,
  RecurringDepositInstalmentInput,
  RecurringDepositPending,
  RecurringDepositTransaction,
} from '../../../shared/types/domain';
import type { DbClient } from '../connection/adapter';
import {
  mapRecurringDeposit,
  mapRecurringDepositPending,
  mapRecurringDepositTransaction,
  type RecurringDepositPendingRow,
  type RecurringDepositRow,
  type RecurringDepositTransactionRow,
} from '../mappers';
import { notifyDataChanged } from '../initialization/notify';
import {
  ensureInvestmentModule,
  invalidateInvestmentPendingSync,
  logInvestmentActivity,
} from './investments';

export async function listRecurringDeposits(db: DbClient): Promise<RecurringDeposit[]> {
  const rows = await db.all<RecurringDepositRow>(
    'SELECT * FROM recurring_deposits ORDER BY start_date DESC, created_at DESC',
  );
  return rows.map(mapRecurringDeposit);
}

export async function listNotificationRecurringDeposits(db: DbClient): Promise<RecurringDeposit[]> {
  const rows = await db.all<RecurringDepositRow>(
    `SELECT * FROM recurring_deposits
     WHERE closure_date IS NULL AND is_paused = 0 AND notifications_enabled = 1`,
  );
  return rows.map(mapRecurringDeposit);
}

export async function listRecurringDepositTransactions(
  db: DbClient,
): Promise<RecurringDepositTransaction[]> {
  const rows = await db.all<RecurringDepositTransactionRow>(
    'SELECT * FROM recurring_deposit_transactions ORDER BY local_date DESC, created_at DESC',
  );
  return rows.map(mapRecurringDepositTransaction);
}

export async function listRecurringDepositPending(
  db: DbClient,
): Promise<RecurringDepositPending[]> {
  const rows = await db.all<RecurringDepositPendingRow>(
    'SELECT * FROM recurring_deposit_pending ORDER BY scheduled_date ASC, created_at ASC, id ASC',
  );
  return rows.map(mapRecurringDepositPending);
}

export async function listNotificationRecurringDepositPending(
  db: DbClient,
): Promise<RecurringDepositPending[]> {
  const rows = await db.all<RecurringDepositPendingRow>(
    `SELECT p.*
     FROM recurring_deposit_pending p
     JOIN recurring_deposits rd ON rd.id = p.rd_id
     WHERE rd.closure_date IS NULL
       AND rd.is_paused = 0
       AND rd.notifications_enabled = 1
     ORDER BY p.scheduled_date ASC, p.created_at ASC, p.id ASC`,
  );
  return rows.map(mapRecurringDepositPending);
}

async function getRd(db: DbClient, id: string): Promise<RecurringDeposit> {
  const row = await db.get<RecurringDepositRow>('SELECT * FROM recurring_deposits WHERE id = ?', [
    id,
  ]);
  if (!row) throw new ValidationError('Recurring deposit not found.');
  return mapRecurringDeposit(row);
}

export async function createRecurringDeposit(
  db: DbClient,
  input: RecurringDepositInput,
): Promise<RecurringDeposit> {
  requireValidRecurringDeposit(input);
  const timestamp = nowIso();
  const id = createId();
  await db.withExclusiveTransaction(async (tx) => {
    await ensureInvestmentModule(tx, 'rd');
    await tx.run(
      `INSERT INTO recurring_deposits (
        id, bank_name, instalment_paise, instalment_frequency, interest_rate, start_date,
        tenure_years, tenure_months, tenure_days, maturity_date, compounding_frequency,
        notifications_enabled, notes, closure_date, schedule_generated_through, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      [
        id,
        input.bankName.trim(),
        input.instalmentPaise,
        input.instalmentFrequency,
        input.interestRate,
        input.startDate,
        input.tenure.years,
        input.tenure.months,
        input.tenure.days,
        input.maturityDate,
        input.compoundingFrequency,
        input.notificationsEnabled ? 1 : 0,
        input.notes?.trim() || null,
        timestamp,
        timestamp,
      ],
    );
    await generateRdPendingOnRdCreate(tx, id);
    await logInvestmentActivity(tx, {
      module: 'rd',
      investmentId: id,
      action: 'created',
      title: input.bankName.trim(),
      amountPaise: input.instalmentPaise,
      activityDate: input.startDate,
    });
  });
  await notifyDataChanged('investments');
  return getRd(db, id);
}

export async function updateRecurringDeposit(
  db: DbClient,
  id: string,
  input: RecurringDepositInput,
): Promise<RecurringDeposit> {
  requireValidRecurringDeposit(input);
  let scheduleChanged = false;
  await db.withExclusiveTransaction(async (tx) => {
    const existing = await getRd(tx, id);
    if (existing.closureDate)
      throw new ValidationError('A closed recurring deposit cannot be edited.');
    scheduleChanged =
      existing.startDate !== input.startDate ||
      existing.instalmentFrequency !== input.instalmentFrequency ||
      existing.maturityDate !== input.maturityDate;
    await tx.run(
      `UPDATE recurring_deposits SET
        bank_name = ?, instalment_paise = ?, instalment_frequency = ?, interest_rate = ?,
        start_date = ?, tenure_years = ?, tenure_months = ?, tenure_days = ?, maturity_date = ?,
        compounding_frequency = ?, notifications_enabled = ?, notes = ?, updated_at = ?
        ${scheduleChanged ? ', schedule_generated_through = NULL' : ''}
       WHERE id = ?`,
      [
        input.bankName.trim(),
        input.instalmentPaise,
        input.instalmentFrequency,
        input.interestRate,
        input.startDate,
        input.tenure.years,
        input.tenure.months,
        input.tenure.days,
        input.maturityDate,
        input.compoundingFrequency,
        input.notificationsEnabled ? 1 : 0,
        input.notes?.trim() || null,
        nowIso(),
        id,
      ],
    );
    if (scheduleChanged) {
      await tx.run('DELETE FROM recurring_deposit_pending WHERE rd_id = ?', [id]);
    }
  });
  if (scheduleChanged) {
    invalidateInvestmentPendingSync(db);
  }
  await notifyDataChanged('investments');
  return getRd(db, id);
}

export async function deleteRecurringDeposit(db: DbClient, id: string): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    await getRd(tx, id);
    await tx.run('DELETE FROM recurring_deposit_transactions WHERE rd_id = ?', [id]);
    await tx.run('DELETE FROM recurring_deposit_pending WHERE rd_id = ?', [id]);
    await tx.run('DELETE FROM investment_activities WHERE module = ? AND investment_id = ?', [
      'rd',
      id,
    ]);
    await tx.run('DELETE FROM recurring_deposits WHERE id = ?', [id]);
  });
  await notifyDataChanged('investments');
}

export async function closeRecurringDeposit(
  db: DbClient,
  id: string,
  closureDate = toLocalDateString(),
): Promise<RecurringDeposit> {
  if (!isLocalDateString(closureDate) || closureDate > toLocalDateString()) {
    throw new ValidationError('Closure date must be valid and cannot be in the future.');
  }
  await db.withExclusiveTransaction(async (tx) => {
    const existing = await getRd(tx, id);
    if (existing.closureDate)
      throw new ValidationError('This recurring deposit is already closed.');
    await tx.run('UPDATE recurring_deposits SET closure_date = ?, updated_at = ? WHERE id = ?', [
      closureDate,
      nowIso(),
      id,
    ]);
    await tx.run('DELETE FROM recurring_deposit_pending WHERE rd_id = ?', [id]);
    await logInvestmentActivity(tx, {
      module: 'rd',
      investmentId: id,
      action: 'closed',
      title: existing.bankName,
      activityDate: closureDate,
    });
  });
  await notifyDataChanged('investments');
  return getRd(db, id);
}

export async function setRecurringDepositNotificationsEnabled(
  db: DbClient,
  id: string,
  enabled: boolean,
): Promise<void> {
  await db.run(
    'UPDATE recurring_deposits SET notifications_enabled = ?, updated_at = ? WHERE id = ?',
    [enabled ? 1 : 0, nowIso(), id],
  );
  await notifyDataChanged('investments');
}

export async function setRecurringDepositPaused(
  db: DbClient,
  id: string,
  paused: boolean,
  today = toLocalDateString(),
): Promise<void> {
  if (!isLocalDateString(today)) throw new ValidationError('Invalid pause date.');
  await db.withExclusiveTransaction(async (tx) => {
    const rd = await getRd(tx, id);
    if (rd.closureDate)
      throw new ValidationError('A closed recurring deposit cannot be paused or resumed.');
    if (Boolean(rd.isPaused) === paused) return;
    const resumeThrough = addDays(today, -1);
    const generatedThrough =
      !paused && (!rd.scheduleGeneratedThrough || rd.scheduleGeneratedThrough < resumeThrough)
        ? resumeThrough
        : (rd.scheduleGeneratedThrough ?? null);
    await tx.run(
      'UPDATE recurring_deposits SET is_paused = ?, schedule_generated_through = ?, updated_at = ? WHERE id = ?',
      [paused ? 1 : 0, generatedThrough, nowIso(), id],
    );
  });
  if (!paused) {
    invalidateInvestmentPendingSync(db);
  }
  await notifyDataChanged('investments');
}

async function insertInstalment(
  tx: DbClient,
  rd: RecurringDeposit,
  input: RecurringDepositInstalmentInput,
  scheduledDate: string | null,
): Promise<void> {
  const transactionId = createId();
  await tx.run(
    `INSERT INTO recurring_deposit_transactions (
      id, rd_id, amount_paise, local_date, scheduled_date, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`,
    [transactionId, rd.id, input.amountPaise, input.localDate, scheduledDate, nowIso()],
  );
  await logInvestmentActivity(tx, {
    module: 'rd',
    investmentId: rd.id,
    refId: transactionId,
    action: 'instalment',
    title: rd.bankName,
    amountPaise: input.amountPaise,
    activityDate: input.localDate,
  });
}

export async function addRecurringDepositInstalment(
  db: DbClient,
  rdId: string,
  input: RecurringDepositInstalmentInput,
  today = toLocalDateString(),
): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    const rd = await getRd(tx, rdId);
    if (rd.closureDate)
      throw new ValidationError('A closed recurring deposit cannot take premiums.');
    const error = validateRecurringDepositInstalment(rd, input, today);
    if (error) throw new ValidationError(error);
    await insertInstalment(tx, rd, input, null);
  });
  await notifyDataChanged('investments');
}

async function getPending(db: DbClient, id: string): Promise<RecurringDepositPending> {
  const row = await db.get<RecurringDepositPendingRow>(
    'SELECT * FROM recurring_deposit_pending WHERE id = ?',
    [id],
  );
  if (!row) throw new ValidationError('Pending instalment not found.');
  return mapRecurringDepositPending(row);
}

export async function acceptRecurringDepositPending(
  db: DbClient,
  pendingId: string,
): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    const pending = await getPending(tx, pendingId);
    const rd = await getRd(tx, pending.rdId);
    await insertInstalment(
      tx,
      rd,
      { amountPaise: pending.amountPaise, localDate: pending.scheduledDate },
      pending.scheduledDate,
    );
    await tx.run('DELETE FROM recurring_deposit_pending WHERE id = ?', [pendingId]);
  });
  await notifyDataChanged('investments');
}

export async function updateRecurringDepositPending(
  db: DbClient,
  pendingId: string,
  input: RecurringDepositInstalmentInput,
  today = toLocalDateString(),
): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    const pending = await getPending(tx, pendingId);
    const rd = await getRd(tx, pending.rdId);
    if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw new ValidationError('Instalment amount must be greater than zero.');
    }
    if (!isLocalDateString(input.localDate) || input.localDate < rd.startDate) {
      throw new ValidationError('Enter a valid date on or after the RD start date.');
    }
    if (input.localDate > today) throw new ValidationError('Date cannot be in the future.');
    await tx.run(
      'UPDATE recurring_deposit_pending SET scheduled_date = ?, amount_paise = ? WHERE id = ?',
      [input.localDate, input.amountPaise, pendingId],
    );
  });
  await notifyDataChanged('investments');
}

export async function skipRecurringDepositPending(db: DbClient, pendingId: string): Promise<void> {
  await db.run('DELETE FROM recurring_deposit_pending WHERE id = ?', [pendingId]);
  await notifyDataChanged('investments');
}

export async function deleteRecurringDepositTransaction(
  db: DbClient,
  transactionId: string,
): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    await tx.run('DELETE FROM investment_activities WHERE ref_id = ?', [transactionId]);
    await tx.run('DELETE FROM recurring_deposit_transactions WHERE id = ?', [transactionId]);
  });
  await notifyDataChanged('investments');
}

/** Creates pending rows for scheduled dates that have passed; does not notify listeners. */
export async function generateDueRecurringDepositPending(
  db: DbClient,
  today = toLocalDateString(),
): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    const rows = await tx.all<RecurringDepositRow>(
      `SELECT * FROM recurring_deposits
       WHERE closure_date IS NULL AND is_paused = 0
         AND (schedule_generated_through IS NULL OR schedule_generated_through < ?)`,
      [today],
    );
    for (const row of rows) {
      const rd = mapRecurringDeposit(row);
      const dates = listScheduledInstalmentDates(rd, today, rd.scheduleGeneratedThrough ?? null);
      if (dates.length > 0) {
        const done = await tx.all<{ scheduled_date: string }>(
          'SELECT scheduled_date FROM recurring_deposit_transactions WHERE rd_id = ? AND scheduled_date IS NOT NULL',
          [rd.id],
        );
        const skip = new Set(done.map((entry) => entry.scheduled_date));
        const pending = await tx.all<{ scheduled_date: string }>(
          'SELECT scheduled_date FROM recurring_deposit_pending WHERE rd_id = ?',
          [rd.id],
        );
        for (const entry of pending) skip.add(entry.scheduled_date);
        for (const date of dates) {
          if (skip.has(date)) continue;
          await tx.run(
            `INSERT INTO recurring_deposit_pending (id, rd_id, scheduled_date, amount_paise, created_at)
             VALUES (?, ?, ?, ?, ?)`,
            [createId(), rd.id, date, rd.instalmentPaise, nowIso()],
          );
        }
      }
      await tx.run('UPDATE recurring_deposits SET schedule_generated_through = ? WHERE id = ?', [
        today,
        rd.id,
      ]);
    }
  });
}

async function generateRdPendingOnRdCreate(tx: DbClient, rdId: string): Promise<void> {
  const [row] = await tx.all<RecurringDepositRow>(`SELECT * FROM recurring_deposits WHERE id = ?`, [
    rdId,
  ]);

  if (!row) return;

  const today = toLocalDateString(new Date());
  const rd = mapRecurringDeposit(row);
  const dates = listScheduledInstalmentDates(rd, today, rd.scheduleGeneratedThrough ?? null);
  if (dates.length > 0) {
    for (const date of dates) {
      const transactionId = createId();
      await tx.run(
        `INSERT INTO recurring_deposit_transactions (
          id, rd_id, amount_paise, local_date, scheduled_date, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [transactionId, rd.id, rd.instalmentPaise, date, date, nowIso()],
      );
    }
  }

  await tx.run('UPDATE recurring_deposits SET schedule_generated_through = ? WHERE id = ?', [
    today,
    rd.id,
  ]);
}
