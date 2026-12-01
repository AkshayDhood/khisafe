import {
  addDays,
  addMonths,
  isLocalDateString,
  nowIso,
  toLocalDateString,
} from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import type {
  LoanEmiEntry,
  LoanEmiInput,
  LoanEmiReminder,
  LoanEmiSchedule,
  LoanRepayment,
} from '../../../shared/types/domain';
import { ValidationError } from '../../../shared/utils/validation';
import type { DbClient } from '../connection/adapter';
import {
  mapLoanEmiEntry,
  mapLoanEmiSchedule,
  type LoanEmiEntryRow,
  type LoanEmiScheduleRow,
} from '../mappers';
import { notifyDataChanged } from '../initialization/notify';

const MAX_SCHEDULE_ENTRIES = 20_000;

export function validateLoanEmiInput(input: LoanEmiInput): string | null {
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    return 'EMI amount must be greater than zero.';
  }
  if (input.frequency !== 'monthly') return 'EMI frequency must be monthly.';
  if (!isLocalDateString(input.startDate)) return 'Enter a valid EMI start date.';
  if (!Number.isInteger(input.advanceDays) || input.advanceDays < 1 || input.advanceDays > 28) {
    return 'Advance reminder must be between 1 and 28 days.';
  }
  return null;
}

export function listLoanEmiDates(
  startDate: string,
  throughDate: string,
  afterDate: string | null = null,
): string[] {
  const dates: string[] = [];
  for (let index = 0; index < MAX_SCHEDULE_ENTRIES; index += 1) {
    const date = addMonths(startDate, index);
    if (date > throughDate) break;
    if (afterDate === null || date > afterDate) dates.push(date);
  }
  return dates;
}

export function nextLoanEmiDate(
  startDate: string,
  fromDate: string,
  afterExistingDate: string | null = null,
): string {
  const floor =
    afterExistingDate && afterExistingDate >= fromDate ? addDays(afterExistingDate, 1) : fromDate;
  for (let index = 0; index < MAX_SCHEDULE_ENTRIES; index += 1) {
    const date = addMonths(startDate, index);
    if (date >= floor) return date;
  }
  throw new ValidationError('Could not calculate the next EMI due date.');
}

export async function listLoanEmiSchedules(db: DbClient): Promise<LoanEmiSchedule[]> {
  const rows = await db.all<LoanEmiScheduleRow>(
    'SELECT * FROM loan_emi_schedules ORDER BY start_date, created_at',
  );
  return rows.map(mapLoanEmiSchedule);
}

export async function listNotificationLoanEmiSchedules(db: DbClient): Promise<LoanEmiSchedule[]> {
  const rows = await db.all<LoanEmiScheduleRow>(
    `SELECT s.*
     FROM loan_emi_schedules s
     JOIN loans l ON l.id = s.loan_id
     WHERE s.is_active = 1 AND l.is_settled = 0`,
  );
  return rows.map(mapLoanEmiSchedule);
}

export async function getLoanEmiSchedule(
  db: DbClient,
  loanId: string,
): Promise<LoanEmiSchedule | undefined> {
  const row = await db.get<LoanEmiScheduleRow>(
    'SELECT * FROM loan_emi_schedules WHERE loan_id = ?',
    [loanId],
  );
  return row ? mapLoanEmiSchedule(row) : undefined;
}

export async function listLoanEmiEntries(db: DbClient, loanId?: string): Promise<LoanEmiEntry[]> {
  const rows = loanId
    ? await db.all<LoanEmiEntryRow>(
        'SELECT * FROM loan_emi_entries WHERE loan_id = ? ORDER BY scheduled_date DESC, created_at DESC',
        [loanId],
      )
    : await db.all<LoanEmiEntryRow>(
        'SELECT * FROM loan_emi_entries ORDER BY scheduled_date DESC, created_at DESC',
      );
  return rows.map(mapLoanEmiEntry);
}

export async function saveLoanEmiSchedule(
  db: DbClient,
  loanId: string,
  input: LoanEmiInput,
  today = toLocalDateString(),
): Promise<LoanEmiSchedule> {
  const error = validateLoanEmiInput(input);
  if (error) throw new ValidationError(error);

  let changed = false;
  await db.withExclusiveTransaction(async (tx) => {
    const loan = await tx.get<{ id: string }>('SELECT id FROM loans WHERE id = ?', [loanId]);
    if (!loan) throw new ValidationError('Loan not found');

    const existingRow = await tx.get<LoanEmiScheduleRow>(
      'SELECT * FROM loan_emi_schedules WHERE loan_id = ?',
      [loanId],
    );
    const timestamp = nowIso();
    if (!existingRow) {
      const id = `loan:${loanId}`;
      const missedDates =
        input.startDate < today ? listLoanEmiDates(input.startDate, addDays(today, -1)) : [];
      const consolidatedAmount = input.amountPaise * missedDates.length;
      if (missedDates.length > 0 && !Number.isSafeInteger(consolidatedAmount)) {
        throw new ValidationError('Consolidated missed EMI amount is too large.');
      }
      const nextDueDate =
        input.startDate < today
          ? nextLoanEmiDate(input.startDate, addDays(today, 1))
          : nextLoanEmiDate(input.startDate, today);
      await tx.run(
        `INSERT INTO loan_emi_schedules (
          id, loan_id, amount_paise, frequency, start_date, next_due_date,
          on_day_notification, advance_notification, advance_days, is_active,
          generated_through, created_at, updated_at
        ) VALUES (?, ?, ?, 'monthly', ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [
          id,
          loanId,
          input.amountPaise,
          input.startDate,
          nextDueDate,
          input.onDayNotification ? 1 : 0,
          input.advanceNotification ? 1 : 0,
          input.advanceDays,
          missedDates.length ? missedDates[missedDates.length - 1] : null,
          timestamp,
          timestamp,
        ],
      );
      if (missedDates.length > 0) {
        const periodStart = missedDates[0];
        const periodEnd = missedDates[missedDates.length - 1];
        await insertEmiEntry(tx, {
          id: createId(),
          loanId,
          scheduleId: id,
          stableKey: `${id}:consolidated:${periodStart}:${periodEnd}`,
          scheduledDate: periodEnd,
          amountPaise: consolidatedAmount,
          instalmentCount: missedDates.length,
          periodStartDate: periodStart,
          periodEndDate: periodEnd,
          isConsolidated: true,
          createdAt: timestamp,
        });
      }
    } else {
      const existing = mapLoanEmiSchedule(existingRow);
      const lastEntry = await tx.get<{ scheduled_date: string }>(
        `SELECT scheduled_date FROM loan_emi_entries
         WHERE schedule_id = ? ORDER BY scheduled_date DESC LIMIT 1`,
        [existing.id],
      );
      const startChanged = existing.startDate !== input.startDate;
      const nextDueDate = startChanged
        ? nextLoanEmiDate(input.startDate, today, lastEntry?.scheduled_date ?? null)
        : existing.isActive
          ? existing.nextDueDate
          : nextLoanEmiDate(input.startDate, today, lastEntry?.scheduled_date ?? null);
      await tx.run(
        `UPDATE loan_emi_schedules SET
          amount_paise = ?, frequency = 'monthly', start_date = ?, next_due_date = ?,
          on_day_notification = ?, advance_notification = ?, advance_days = ?,
          is_active = 1, updated_at = ?
         WHERE id = ?`,
        [
          input.amountPaise,
          input.startDate,
          nextDueDate,
          input.onDayNotification ? 1 : 0,
          input.advanceNotification ? 1 : 0,
          input.advanceDays,
          timestamp,
          existing.id,
        ],
      );
    }
    changed = true;
  });

  if (changed) await generateDueLoanEmiEntries(db, today, loanId);
  const schedule = await getLoanEmiSchedule(db, loanId);
  if (!schedule) throw new Error('Failed to save EMI schedule');
  await notifyDataChanged('loans');
  return schedule;
}

export async function disableLoanEmiSchedule(db: DbClient, loanId: string): Promise<void> {
  await db.run('UPDATE loan_emi_schedules SET is_active = 0, updated_at = ? WHERE loan_id = ?', [
    nowIso(),
    loanId,
  ]);
  await notifyDataChanged('loans');
}

async function insertEmiEntry(db: DbClient, entry: LoanEmiEntry): Promise<void> {
  await db.run(
    `INSERT OR IGNORE INTO loan_emi_entries (
      id, loan_id, schedule_id, stable_key, scheduled_date, amount_paise,
      instalment_count, period_start_date, period_end_date, is_consolidated, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.id,
      entry.loanId,
      entry.scheduleId,
      entry.stableKey,
      entry.scheduledDate,
      entry.amountPaise,
      entry.instalmentCount,
      entry.periodStartDate,
      entry.periodEndDate,
      entry.isConsolidated ? 1 : 0,
      entry.createdAt,
    ],
  );
}

export async function generateDueLoanEmiEntries(
  db: DbClient,
  today = toLocalDateString(),
  loanId?: string,
): Promise<number> {
  let generated = 0;
  await db.withExclusiveTransaction(async (tx) => {
    const params: (string | number)[] = [today];
    const loanClause = loanId ? ' AND s.loan_id = ?' : '';
    if (loanId) params.push(loanId);
    const rows = await tx.all<LoanEmiScheduleRow>(
      `SELECT s.* FROM loan_emi_schedules s
       JOIN loans l ON l.id = s.loan_id
       WHERE s.is_active = 1 AND l.is_settled = 0 AND s.next_due_date <= ?${loanClause}`,
      params,
    );
    for (const row of rows) {
      const schedule = mapLoanEmiSchedule(row);
      let dueDate = schedule.nextDueDate;
      let lastGeneratedDate = schedule.generatedThrough;
      while (dueDate <= today) {
        lastGeneratedDate = dueDate;
        const before = await tx.get<{ count: number }>(
          'SELECT COUNT(*) AS count FROM loan_emi_entries WHERE schedule_id = ? AND scheduled_date = ?',
          [schedule.id, dueDate],
        );
        await insertEmiEntry(tx, {
          id: createId(),
          loanId: schedule.loanId,
          scheduleId: schedule.id,
          stableKey: `${schedule.id}:${dueDate}`,
          scheduledDate: dueDate,
          amountPaise: schedule.amountPaise,
          instalmentCount: 1,
          periodStartDate: dueDate,
          periodEndDate: dueDate,
          isConsolidated: false,
          createdAt: nowIso(),
        });
        const after = await tx.get<{ count: number }>(
          'SELECT COUNT(*) AS count FROM loan_emi_entries WHERE schedule_id = ? AND scheduled_date = ?',
          [schedule.id, dueDate],
        );
        if ((after?.count ?? 0) > (before?.count ?? 0)) generated += 1;
        const nextDate = nextLoanEmiDate(schedule.startDate, addDays(dueDate, 1));
        dueDate = nextDate;
      }
      await tx.run(
        'UPDATE loan_emi_schedules SET next_due_date = ?, generated_through = ?, updated_at = ? WHERE id = ?',
        [dueDate, lastGeneratedDate, nowIso(), schedule.id],
      );
    }
  });
  if (generated > 0) await notifyDataChanged('loans');
  return generated;
}

export function buildLoanEmiReminders(input: {
  loans: {
    id: string;
    personName: string;
    direction: 'lent' | 'borrowed' | 'settled';
    isSettled: boolean;
  }[];
  schedules: LoanEmiSchedule[];
  entries?: LoanEmiEntry[];
  repayments?: LoanRepayment[];
  today: string;
  globalEnabled: boolean;
}): LoanEmiReminder[] {
  if (!input.globalEnabled) return [];
  const loans = new Map(input.loans.map((loan) => [loan.id, loan]));
  const reminders: LoanEmiReminder[] = [];
  for (const schedule of input.schedules) {
    const loan = loans.get(schedule.loanId);
    if (!loan || loan.direction === 'settled' || loan.isSettled || !schedule.isActive) continue;
    const base = {
      loanId: loan.id,
      scheduleId: schedule.id,
      personName: loan.personName,
      direction: loan.direction,
      dueDate: schedule.nextDueDate,
      amountPaise: schedule.amountPaise,
    };
    const onDayDueDate =
      schedule.generatedThrough === input.today ? input.today : schedule.nextDueDate;
    const todayEntry = input.entries?.find(
      (entry) => entry.scheduleId === schedule.id && entry.scheduledDate === onDayDueDate,
    );
    const paidAmount =
      todayEntry && input.repayments
        ? input.repayments
            .filter((repayment) => repayment.emiEntryId === todayEntry.id)
            .reduce((sum, repayment) => sum + repayment.amountPaise, 0)
        : 0;
    const onDayOutstanding =
      !todayEntry || !Number.isFinite(paidAmount) || paidAmount < todayEntry.amountPaise;
    if (
      schedule.onDayNotification &&
      onDayOutstanding &&
      onDayDueDate &&
      onDayDueDate === input.today
    ) {
      reminders.push({
        ...base,
        dueDate: onDayDueDate,
        notificationDate: onDayDueDate,
        kind: 'on_day',
        reminderDays: 0,
      });
    } else if (schedule.onDayNotification && schedule.nextDueDate > input.today) {
      reminders.push({
        ...base,
        notificationDate: schedule.nextDueDate,
        kind: 'on_day',
        reminderDays: 0,
      });
    }
    if (schedule.advanceNotification) {
      const notificationDate = addDays(schedule.nextDueDate, -schedule.advanceDays);
      if (notificationDate >= input.today) {
        reminders.push({
          ...base,
          notificationDate,
          kind: 'advance',
          reminderDays: schedule.advanceDays,
        });
      }
    }
  }
  return reminders;
}
