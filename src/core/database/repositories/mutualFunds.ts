import { addDays, isLocalDateString, nowIso, toLocalDateString } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import { ValidationError } from '../../../shared/utils/validation';
import {
  calculateHistoricalSipInstallments,
  listScheduledSipDates,
  nextMonthlySipDueDate,
  validateMutualFundInput,
} from '../../../features/investments/services/mutualFunds';
import type {
  MutualFund,
  MutualFundInput,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundTransaction,
  MutualFundTransactionType,
  MutualFundValuation,
} from '../../../shared/types/domain';
import type { DbClient } from '../connection/adapter';
import {
  mapMutualFund,
  mapMutualFundPending,
  mapMutualFundSchedule,
  mapMutualFundTransaction,
  mapMutualFundValuation,
  type MutualFundPendingRow,
  type MutualFundRow,
  type MutualFundScheduleRow,
  type MutualFundTransactionRow,
  type MutualFundValuationRow,
} from '../mappers';
import { notifyDataChanged } from '../initialization/notify';
import { ensureInvestmentModule, logInvestmentActivity } from './investments';

export async function listMutualFunds(db: DbClient): Promise<MutualFund[]> {
  const rows = await db.all<MutualFundRow>(
    'SELECT * FROM mutual_funds ORDER BY status = "closed", start_date DESC, created_at DESC',
  );
  return rows.map(mapMutualFund);
}

export async function getMutualFund(db: DbClient, id: string): Promise<MutualFund> {
  const row = await db.get<MutualFundRow>('SELECT * FROM mutual_funds WHERE id = ?', [id]);
  if (!row) throw new ValidationError('Mutual fund not found.');
  return mapMutualFund(row);
}

export async function listMutualFundTransactions(
  db: DbClient,
  mfId?: string,
): Promise<MutualFundTransaction[]> {
  const sql = mfId
    ? 'SELECT * FROM mf_transactions WHERE mf_id = ? ORDER BY transaction_date DESC, created_at DESC'
    : 'SELECT * FROM mf_transactions ORDER BY transaction_date DESC, created_at DESC';
  const params = mfId ? [mfId] : [];
  const rows = await db.all<MutualFundTransactionRow>(sql, params);
  return rows.map(mapMutualFundTransaction);
}

export async function listMutualFundSchedules(
  db: DbClient,
  mfId?: string,
): Promise<MutualFundRecurringSchedule[]> {
  const sql = mfId
    ? 'SELECT * FROM mf_recurring_schedules WHERE mf_id = ?'
    : 'SELECT * FROM mf_recurring_schedules';
  const params = mfId ? [mfId] : [];
  const rows = await db.all<MutualFundScheduleRow>(sql, params);
  return rows.map(mapMutualFundSchedule);
}

export async function listMutualFundPendingEntries(
  db: DbClient,
  mfId?: string,
): Promise<MutualFundPendingEntry[]> {
  const sql = mfId
    ? 'SELECT * FROM mf_pending_entries WHERE mf_id = ? AND status = "pending" ORDER BY scheduled_date ASC, created_at ASC'
    : 'SELECT * FROM mf_pending_entries WHERE status = "pending" ORDER BY scheduled_date ASC, created_at ASC';
  const params = mfId ? [mfId] : [];
  const rows = await db.all<MutualFundPendingRow>(sql, params);
  return rows.map(mapMutualFundPending);
}

export async function listNotificationMutualFunds(db: DbClient): Promise<MutualFund[]> {
  const rows = await db.all<MutualFundRow>(
    `SELECT f.*
     FROM mutual_funds f
     WHERE f.status = 'active'
       AND EXISTS (
         SELECT 1 FROM mf_recurring_schedules s
         WHERE s.mf_id = f.id AND s.status = 'active' AND s.reminder_enabled = 1
       )`,
  );
  return rows.map(mapMutualFund);
}

export async function listNotificationMutualFundSchedules(
  db: DbClient,
): Promise<MutualFundRecurringSchedule[]> {
  const rows = await db.all<MutualFundScheduleRow>(
    `SELECT s.*
     FROM mf_recurring_schedules s
     JOIN mutual_funds f ON f.id = s.mf_id
     WHERE s.status = 'active' AND s.reminder_enabled = 1 AND f.status = 'active'`,
  );
  return rows.map(mapMutualFundSchedule);
}

export async function listNotificationMutualFundPendingEntries(
  db: DbClient,
): Promise<MutualFundPendingEntry[]> {
  const rows = await db.all<MutualFundPendingRow>(
    `SELECT p.*
     FROM mf_pending_entries p
     JOIN mf_recurring_schedules s ON s.id = p.recurring_schedule_id
     JOIN mutual_funds f ON f.id = p.mf_id
     WHERE p.status = 'pending'
       AND s.status = 'active'
       AND s.reminder_enabled = 1
       AND f.status = 'active'
     ORDER BY p.scheduled_date ASC, p.created_at ASC`,
  );
  return rows.map(mapMutualFundPending);
}

export async function listMutualFundValuations(
  db: DbClient,
  mfId?: string,
): Promise<MutualFundValuation[]> {
  const sql = mfId
    ? 'SELECT * FROM mf_valuations WHERE mf_id = ? ORDER BY valuation_date DESC, created_at DESC'
    : 'SELECT * FROM mf_valuations ORDER BY valuation_date DESC, created_at DESC';
  const params = mfId ? [mfId] : [];
  const rows = await db.all<MutualFundValuationRow>(sql, params);
  return rows.map(mapMutualFundValuation);
}

export async function createMutualFund(
  db: DbClient,
  input: MutualFundInput,
  today = toLocalDateString(),
): Promise<MutualFund> {
  const validationError = validateMutualFundInput(input);
  if (validationError) throw new ValidationError(validationError);

  const timestamp = nowIso();
  const id = createId();

  await db.withExclusiveTransaction(async (tx) => {
    await ensureInvestmentModule(tx, 'mf');

    if (input.investmentType === 'lumpsum') {
      await tx.run(
        `INSERT INTO mutual_funds (
          id, name, category, investment_type, start_date, initial_amount_paise,
          current_value_paise, valuation_date, notes, status, closure_date, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
        [
          id,
          input.name.trim(),
          input.category,
          'lumpsum',
          input.startDate,
          input.amountPaise,
          input.amountPaise,
          input.startDate,
          input.notes?.trim() || null,
          timestamp,
          timestamp,
        ],
      );

      const txId = createId();
      await tx.run(
        `INSERT INTO mf_transactions (
          id, mf_id, amount_paise, transaction_date, transaction_type,
          notes, source, historical_installment_count, historical_period_start,
          historical_period_end, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'lumpsum', ?, 'initial', NULL, NULL, NULL, ?, ?)`,
        [
          txId,
          id,
          input.amountPaise,
          input.startDate,
          input.notes?.trim() || null,
          timestamp,
          timestamp,
        ],
      );

      await tx.run(
        `INSERT INTO mf_valuations (
          id, mf_id, current_value_paise, total_invested_paise, valuation_date, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [createId(), id, input.amountPaise, input.amountPaise, input.startDate, timestamp],
      );

      await logInvestmentActivity(tx, {
        module: 'mf',
        investmentId: id,
        action: 'created',
        title: input.name.trim(),
        amountPaise: input.amountPaise,
        activityDate: input.startDate,
      });
    } else {
      // SIP
      const historical = calculateHistoricalSipInstallments(
        input.startDate,
        input.amountPaise,
        today,
      );
      const initialAmountPaise = historical.consolidatedAmountPaise;
      const initialValuationDate = historical.lastCompletedDate ?? input.startDate;

      await tx.run(
        `INSERT INTO mutual_funds (
          id, name, category, investment_type, start_date, initial_amount_paise,
          current_value_paise, valuation_date, notes, status, closure_date, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`,
        [
          id,
          input.name.trim(),
          input.category,
          'sip',
          input.startDate,
          initialAmountPaise,
          initialAmountPaise,
          initialValuationDate,
          input.notes?.trim() || null,
          timestamp,
          timestamp,
        ],
      );

      if (historical.count > 0) {
        const txId = createId();
        const note =
          historical.count > 1
            ? `Historical SIP (${historical.count} installments)`
            : 'Initial SIP installment';
        const source = historical.count > 1 ? 'historical_sip' : 'initial_sip';

        await tx.run(
          `INSERT INTO mf_transactions (
            id, mf_id, amount_paise, transaction_date, transaction_type,
            notes, source, historical_installment_count, historical_period_start,
            historical_period_end, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'sip', ?, ?, ?, ?, ?, ?, ?)`,
          [
            txId,
            id,
            historical.consolidatedAmountPaise,
            input.startDate,
            note,
            source,
            historical.count > 1 ? historical.count : null,
            historical.count > 1 ? historical.periodStart : null,
            historical.count > 1 ? historical.periodEnd : null,
            timestamp,
            timestamp,
          ],
        );

        await tx.run(
          `INSERT INTO mf_valuations (
            id, mf_id, current_value_paise, total_invested_paise, valuation_date, created_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            createId(),
            id,
            historical.consolidatedAmountPaise,
            historical.consolidatedAmountPaise,
            initialValuationDate,
            timestamp,
          ],
        );

        await logInvestmentActivity(tx, {
          module: 'mf',
          investmentId: id,
          action: 'created',
          title: input.name.trim(),
          amountPaise: historical.consolidatedAmountPaise,
          activityDate: input.startDate,
        });
      }

      const scheduleId = createId();
      const nextDue =
        nextMonthlySipDueDate(
          input.startDate,
          historical.lastCompletedDate ? addDays(historical.lastCompletedDate, 1) : input.startDate,
          input.endDate,
        ) ?? input.startDate;

      await tx.run(
        `INSERT INTO mf_recurring_schedules (
          id, mf_id, amount_paise, frequency, start_date, end_date, next_due_date,
          status, reminder_enabled, schedule_generated_through, created_at, updated_at
        ) VALUES (?, ?, ?, 'monthly', ?, ?, ?, 'active', ?, ?, ?, ?)`,
        [
          scheduleId,
          id,
          input.amountPaise,
          input.startDate,
          input.endDate || null,
          nextDue,
          input.reminderEnabled ? 1 : 0,
          historical.lastCompletedDate,
          timestamp,
          timestamp,
        ],
      );

      await logInvestmentActivity(tx, {
        module: 'mf',
        investmentId: id,
        action: 'created',
        title: input.name.trim(),
        amountPaise: input.amountPaise,
        activityDate: input.startDate,
      });

      // Generate pending entry if due on or before today
      await generateDueMutualFundPendingInTransaction(tx, today);
    }
  });

  await notifyDataChanged('investments');
  return getMutualFund(db, id);
}

async function generateDueMutualFundPendingInTransaction(
  tx: DbClient,
  today: string,
): Promise<void> {
  const schedules = await tx.all<MutualFundScheduleRow>(
    `SELECT s.* FROM mf_recurring_schedules s
     JOIN mutual_funds f ON f.id = s.mf_id
     WHERE s.status = 'active' AND f.status = 'active'`,
  );

  for (const schedule of schedules) {
    const dates = listScheduledSipDates(
      schedule.start_date,
      today,
      schedule.schedule_generated_through,
      schedule.end_date,
    );

    if (dates.length === 0) continue;

    for (const scheduledDate of dates) {
      const existing = await tx.get<{ id: string }>(
        'SELECT id FROM mf_pending_entries WHERE mf_id = ? AND scheduled_date = ?',
        [schedule.mf_id, scheduledDate],
      );
      if (!existing) {
        const pendingId = createId();
        const timestamp = nowIso();
        await tx.run(
          `INSERT INTO mf_pending_entries (
            id, mf_id, recurring_schedule_id, amount_paise, scheduled_date, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
          [
            pendingId,
            schedule.mf_id,
            schedule.id,
            schedule.amount_paise,
            scheduledDate,
            timestamp,
            timestamp,
          ],
        );
      }
    }

    const lastDate = dates[dates.length - 1];
    const nextDue = nextMonthlySipDueDate(
      schedule.start_date,
      addDays(lastDate, 1),
      schedule.end_date,
    );

    await tx.run(
      `UPDATE mf_recurring_schedules SET
        schedule_generated_through = ?,
        next_due_date = ?,
        status = ?,
        updated_at = ?
       WHERE id = ?`,
      [
        lastDate,
        nextDue ?? schedule.next_due_date,
        nextDue === null && schedule.end_date ? 'completed' : 'active',
        nowIso(),
        schedule.id,
      ],
    );
  }
}

export async function generateDueMutualFundPending(
  db: DbClient,
  today = toLocalDateString(),
): Promise<void> {
  await db.withExclusiveTransaction((tx) => generateDueMutualFundPendingInTransaction(tx, today));
}

export async function acceptMutualFundPending(
  db: DbClient,
  pendingId: string,
  actualDate = toLocalDateString(),
): Promise<void> {
  if (!isLocalDateString(actualDate) || actualDate > toLocalDateString()) {
    throw new ValidationError('Transaction date must be valid and cannot be in the future.');
  }

  await db.withExclusiveTransaction(async (tx) => {
    const pending = await tx.get<MutualFundPendingRow>(
      'SELECT * FROM mf_pending_entries WHERE id = ?',
      [pendingId],
    );
    if (!pending) throw new ValidationError('Pending SIP entry not found.');
    if (pending.status !== 'pending') throw new ValidationError('This entry is no longer pending.');

    const fund = await getMutualFund(tx, pending.mf_id);
    const timestamp = nowIso();
    const txId = createId();

    await tx.run(
      `INSERT INTO mf_transactions (
        id, mf_id, amount_paise, transaction_date, transaction_type,
        notes, source, historical_installment_count, historical_period_start,
        historical_period_end, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'sip', ?, 'recurring_pending', NULL, NULL, NULL, ?, ?)`,
      [
        txId,
        fund.id,
        pending.amount_paise,
        actualDate,
        `SIP installment for ${pending.scheduled_date}`,
        timestamp,
        timestamp,
      ],
    );

    await tx.run('UPDATE mf_pending_entries SET status = "accepted", updated_at = ? WHERE id = ?', [
      timestamp,
      pendingId,
    ]);

    // Update fund current value and record valuation
    const newCurrentValue = fund.currentValuePaise + pending.amount_paise;
    const allTxs = await tx.all<{ amount_paise: number }>(
      'SELECT amount_paise FROM mf_transactions WHERE mf_id = ?',
      [fund.id],
    );
    const totalInvested = allTxs.reduce((sum, row) => sum + row.amount_paise, 0);

    await tx.run(
      'UPDATE mutual_funds SET current_value_paise = ?, valuation_date = ?, updated_at = ? WHERE id = ?',
      [newCurrentValue, actualDate, timestamp, fund.id],
    );

    await tx.run(
      `INSERT INTO mf_valuations (
        id, mf_id, current_value_paise, total_invested_paise, valuation_date, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
      [createId(), fund.id, newCurrentValue, totalInvested, actualDate, timestamp],
    );

    await logInvestmentActivity(tx, {
      module: 'mf',
      investmentId: fund.id,
      action: 'instalment',
      title: fund.name,
      amountPaise: pending.amount_paise,
      activityDate: actualDate,
    });
  });

  await notifyDataChanged('investments');
}

export async function updateMutualFundPending(
  db: DbClient,
  pendingId: string,
  input: { amountPaise: number; scheduledDate: string },
): Promise<void> {
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new ValidationError('Amount must be greater than zero.');
  }
  if (!isLocalDateString(input.scheduledDate)) {
    throw new ValidationError('Scheduled date must be valid.');
  }

  await db.run(
    'UPDATE mf_pending_entries SET amount_paise = ?, scheduled_date = ?, updated_at = ? WHERE id = ? AND status = "pending"',
    [input.amountPaise, input.scheduledDate, nowIso(), pendingId],
  );
  await notifyDataChanged();
}

export async function deleteMutualFundPending(db: DbClient, pendingId: string): Promise<void> {
  await db.run('DELETE FROM mf_pending_entries WHERE id = ?', [pendingId]);
  await notifyDataChanged('investments');
}

export async function setMutualFundSipPaused(
  db: DbClient,
  mfId: string,
  paused: boolean,
  today = toLocalDateString(),
): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    const fund = await getMutualFund(tx, mfId);
    if (fund.status === 'closed') {
      throw new ValidationError('A closed mutual fund cannot be paused or resumed.');
    }

    const schedule = await tx.get<MutualFundScheduleRow>(
      'SELECT * FROM mf_recurring_schedules WHERE mf_id = ?',
      [mfId],
    );
    if (!schedule) throw new ValidationError('No SIP schedule found for this fund.');

    const newStatus = paused ? 'paused' : 'active';
    const resumeThrough = addDays(today, -1);
    const generatedThrough =
      !paused &&
      (!schedule.schedule_generated_through || schedule.schedule_generated_through < resumeThrough)
        ? resumeThrough
        : schedule.schedule_generated_through;

    const nextDue = !paused
      ? nextMonthlySipDueDate(schedule.start_date, today, schedule.end_date)
      : schedule.next_due_date;

    await tx.run(
      'UPDATE mf_recurring_schedules SET status = ?, schedule_generated_through = ?, next_due_date = ?, updated_at = ? WHERE id = ?',
      [newStatus, generatedThrough, nextDue ?? schedule.next_due_date, nowIso(), schedule.id],
    );

    await tx.run('UPDATE mutual_funds SET status = ?, updated_at = ? WHERE id = ?', [
      newStatus,
      nowIso(),
      mfId,
    ]);

    if (!paused) {
      await generateDueMutualFundPendingInTransaction(tx, today);
    }
  });

  await notifyDataChanged('investments');
}

export async function setMutualFundNotificationsEnabled(
  db: DbClient,
  mfId: string,
  enabled: boolean,
): Promise<void> {
  await db.run(
    'UPDATE mf_recurring_schedules SET reminder_enabled = ?, updated_at = ? WHERE mf_id = ?',
    [enabled ? 1 : 0, nowIso(), mfId],
  );
  await notifyDataChanged('investments');
}

export async function addMutualFundInvestment(
  db: DbClient,
  mfId: string,
  input: {
    amountPaise: number;
    transactionDate: string;
    transactionType: MutualFundTransactionType;
    notes?: string | null;
  },
): Promise<void> {
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new ValidationError('Investment amount must be greater than zero.');
  }
  if (!isLocalDateString(input.transactionDate) || input.transactionDate > toLocalDateString()) {
    throw new ValidationError('Investment date cannot be in the future.');
  }

  await db.withExclusiveTransaction(async (tx) => {
    const fund = await getMutualFund(tx, mfId);
    if (fund.status === 'closed') {
      throw new ValidationError('Cannot add investment to a closed mutual fund.');
    }

    const timestamp = nowIso();
    const txId = createId();

    await tx.run(
      `INSERT INTO mf_transactions (
        id, mf_id, amount_paise, transaction_date, transaction_type,
        notes, source, historical_installment_count, historical_period_start,
        historical_period_end, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'manual', NULL, NULL, NULL, ?, ?)`,
      [
        txId,
        mfId,
        input.amountPaise,
        input.transactionDate,
        input.transactionType,
        input.notes?.trim() || null,
        timestamp,
        timestamp,
      ],
    );

    const allTxs = await tx.all<{ amount_paise: number }>(
      'SELECT amount_paise FROM mf_transactions WHERE mf_id = ?',
      [mfId],
    );
    const totalInvested = allTxs.reduce((sum, row) => sum + row.amount_paise, 0);
    const newCurrentValue = fund.currentValuePaise + input.amountPaise;

    await tx.run(
      'UPDATE mutual_funds SET current_value_paise = ?, valuation_date = ?, updated_at = ? WHERE id = ?',
      [newCurrentValue, input.transactionDate, timestamp, mfId],
    );

    await tx.run(
      `INSERT INTO mf_valuations (
        id, mf_id, current_value_paise, total_invested_paise, valuation_date, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
      [createId(), mfId, newCurrentValue, totalInvested, input.transactionDate, timestamp],
    );

    await logInvestmentActivity(tx, {
      module: 'mf',
      investmentId: mfId,
      action: 'investment',
      title: fund.name,
      amountPaise: input.amountPaise,
      activityDate: input.transactionDate,
    });
  });

  await notifyDataChanged('investments');
}

export async function deleteMutualFundTransaction(
  db: DbClient,
  transactionId: string,
): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    const txRow = await tx.get<MutualFundTransactionRow>(
      'SELECT * FROM mf_transactions WHERE id = ?',
      [transactionId],
    );
    if (!txRow) throw new ValidationError('Transaction not found.');

    await tx.run('DELETE FROM mf_transactions WHERE id = ?', [transactionId]);

    const remainingTxs = await tx.all<{ amount_paise: number }>(
      'SELECT amount_paise FROM mf_transactions WHERE mf_id = ?',
      [txRow.mf_id],
    );
    const newTotalInvested = remainingTxs.reduce((sum, row) => sum + row.amount_paise, 0);
    const fund = await getMutualFund(tx, txRow.mf_id);

    // Adjust currentValue: if no investments remain, value is 0; otherwise subtract deleted amount (non-negative)
    const adjustedCurrentValue =
      newTotalInvested === 0 ? 0 : Math.max(0, fund.currentValuePaise - txRow.amount_paise);
    await tx.run('UPDATE mutual_funds SET current_value_paise = ?, updated_at = ? WHERE id = ?', [
      adjustedCurrentValue,
      nowIso(),
      txRow.mf_id,
    ]);
  });

  await notifyDataChanged();
}

export async function updateMutualFundValuation(
  db: DbClient,
  mfId: string,
  currentValuePaise: number,
  valuationDate = toLocalDateString(),
): Promise<void> {
  if (!Number.isSafeInteger(currentValuePaise) || currentValuePaise < 0) {
    throw new ValidationError('Current value must be zero or greater.');
  }
  if (!isLocalDateString(valuationDate)) {
    throw new ValidationError('Valuation date must be valid.');
  }

  await db.withExclusiveTransaction(async (tx) => {
    const fund = await getMutualFund(tx, mfId);
    if (fund.status === 'closed') {
      throw new ValidationError('Cannot update valuation of a closed mutual fund.');
    }

    const allTxs = await tx.all<{ amount_paise: number }>(
      'SELECT amount_paise FROM mf_transactions WHERE mf_id = ?',
      [mfId],
    );
    const totalInvested = allTxs.reduce((sum, row) => sum + row.amount_paise, 0);
    const timestamp = nowIso();

    await tx.run(
      `INSERT INTO mf_valuations (
        id, mf_id, current_value_paise, total_invested_paise, valuation_date, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)`,
      [createId(), mfId, currentValuePaise, totalInvested, valuationDate, timestamp],
    );

    await tx.run(
      'UPDATE mutual_funds SET current_value_paise = ?, valuation_date = ?, updated_at = ? WHERE id = ?',
      [currentValuePaise, valuationDate, timestamp, mfId],
    );

    await logInvestmentActivity(tx, {
      module: 'mf',
      investmentId: mfId,
      action: 'valuation',
      title: fund.name,
      amountPaise: currentValuePaise,
      activityDate: valuationDate,
    });
  });

  await notifyDataChanged('investments');
}

export async function updateMutualFund(
  db: DbClient,
  mfId: string,
  input: MutualFundInput,
): Promise<MutualFund> {
  const validation = validateMutualFundInput(input);
  if (validation) throw new ValidationError(validation);

  await db.withExclusiveTransaction(async (tx) => {
    const existing = await getMutualFund(tx, mfId);
    if (existing.status === 'closed') {
      throw new ValidationError('A closed mutual fund cannot be edited.');
    }
    if (existing.status !== 'active') {
      throw new ValidationError('Only active mutual funds can be edited.');
    }

    const timestamp = nowIso();
    const trimmedName = input.name.trim();
    const trimmedNotes = input.notes?.trim() || null;

    if (existing.investmentType === 'sip') {
      // 1. Update SIP schedule's configured monthly amount
      const schedule = await tx.get<MutualFundScheduleRow>(
        'SELECT * FROM mf_recurring_schedules WHERE mf_id = ?',
        [mfId],
      );
      if (schedule) {
        await tx.run(
          'UPDATE mf_recurring_schedules SET amount_paise = ?, updated_at = ? WHERE id = ?',
          [input.amountPaise, timestamp, schedule.id],
        );
      }

      // 2. Update existing pending SIP entries for this SIP to the new amount
      await tx.run(
        'UPDATE mf_pending_entries SET amount_paise = ?, updated_at = ? WHERE mf_id = ? AND status = "pending"',
        [input.amountPaise, timestamp, mfId],
      );

      // 3. Update mutual fund details (name, category, notes).
      // Do NOT modify already accepted SIP transactions.
      // Do NOT modify historical MF transactions.
      // Do NOT modify historical valuation snapshots.
      // Do NOT change the fund's current valuation merely because the monthly SIP amount changed.
      await tx.run(
        'UPDATE mutual_funds SET name = ?, category = ?, notes = ?, updated_at = ? WHERE id = ?',
        [trimmedName, input.category, trimmedNotes, timestamp, mfId],
      );
    } else {
      // Lumpsum
      const delta = input.amountPaise - existing.initialAmountPaise;

      if (delta !== 0) {
        // Update the initial transaction representing the original lumpsum investment
        const initialTx = await tx.get<{ id: string }>(
          `SELECT id FROM mf_transactions 
           WHERE mf_id = ? AND (source = 'initial' OR transaction_type = 'lumpsum')
           ORDER BY (source = 'initial') DESC, transaction_date ASC, created_at ASC 
           LIMIT 1`,
          [mfId],
        );
        if (initialTx) {
          await tx.run('UPDATE mf_transactions SET amount_paise = ?, updated_at = ? WHERE id = ?', [
            input.amountPaise,
            timestamp,
            initialTx.id,
          ]);
        }
      }

      const newCurrentValue =
        delta !== 0 ? Math.max(0, existing.currentValuePaise + delta) : existing.currentValuePaise;

      await tx.run(
        'UPDATE mutual_funds SET name = ?, category = ?, initial_amount_paise = ?, current_value_paise = ?, notes = ?, updated_at = ? WHERE id = ?',
        [
          trimmedName,
          input.category,
          input.amountPaise,
          newCurrentValue,
          trimmedNotes,
          timestamp,
          mfId,
        ],
      );
    }
  });

  await notifyDataChanged('investments');
  return getMutualFund(db, mfId);
}

export async function closeMutualFund(
  db: DbClient,
  mfId: string,
  closureDate = toLocalDateString(),
): Promise<MutualFund> {
  if (!isLocalDateString(closureDate) || closureDate > toLocalDateString()) {
    throw new ValidationError('Closure date must be valid and cannot be in the future.');
  }

  await db.withExclusiveTransaction(async (tx) => {
    const existing = await getMutualFund(tx, mfId);
    if (existing.status === 'closed') {
      throw new ValidationError('This mutual fund is already closed.');
    }

    const timestamp = nowIso();

    await tx.run(
      'UPDATE mutual_funds SET status = "closed", closure_date = ?, updated_at = ? WHERE id = ?',
      [closureDate, timestamp, mfId],
    );

    await tx.run(
      'UPDATE mf_recurring_schedules SET status = "closed", updated_at = ? WHERE mf_id = ?',
      [timestamp, mfId],
    );

    await tx.run('DELETE FROM mf_pending_entries WHERE mf_id = ? AND status = "pending"', [mfId]);

    await logInvestmentActivity(tx, {
      module: 'mf',
      investmentId: mfId,
      action: 'closed',
      title: existing.name,
      activityDate: closureDate,
    });
  });

  await notifyDataChanged('investments');
  return getMutualFund(db, mfId);
}

export async function deleteMutualFund(db: DbClient, mfId: string): Promise<void> {
  await db.withExclusiveTransaction(async (tx) => {
    await getMutualFund(tx, mfId);
    await tx.run('DELETE FROM mf_valuations WHERE mf_id = ?', [mfId]);
    await tx.run('DELETE FROM mf_pending_entries WHERE mf_id = ?', [mfId]);
    await tx.run('DELETE FROM mf_recurring_schedules WHERE mf_id = ?', [mfId]);
    await tx.run('DELETE FROM mf_transactions WHERE mf_id = ?', [mfId]);
    await tx.run('DELETE FROM investment_activities WHERE module = "mf" AND investment_id = ?', [
      mfId,
    ]);
    await tx.run('DELETE FROM mutual_funds WHERE id = ?', [mfId]);
  });

  await notifyDataChanged('investments');
}
