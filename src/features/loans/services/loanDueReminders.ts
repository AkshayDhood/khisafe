import { loanOutstanding } from '../../home/services/accounting';
import { parseLocalDate } from '../../../shared/utils/dates';
import type { RecurringDepositReminder } from '../../investments/services/recurringDeposits';
import type { Loan, LoanRepayment, RecurringTransaction } from '../../../shared/types/domain';

export type LoanDueSchedule = {
  key: string;
  loanId: string;
  dueDate: string;
  triggerDate: Date;
};

export type ReminderWindowSchedule = {
  key: string;
  type: 'loan_due' | 'recurring_reminder' | 'rd_instalment';
  triggerDate: Date;
  loanIds: string[];
  recurringIds: string[];
  recurringCategoryNames: string[];
  rdIds: string[];
  rdBankNames: string[];
};

export function parseReminderTime(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

export function shouldScheduleLoanDueReminder(
  time: string,
  scheduledTime: string | null,
  notifiedTime: string | null,
): boolean {
  return scheduledTime !== time && notifiedTime !== time;
}

export function buildLoanDueSchedules(input: {
  loans: Loan[];
  repayments: LoanRepayment[];
  time: string;
  today: string;
  now: Date;
}): LoanDueSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];
  parseLocalDate(input.today);
  return input.loans.flatMap((loan) => {
    if (!loan.dueDate || loan.dueDate < input.today || loan.isSettled) return [];
    const loanRepayments = input.repayments.filter((repayment) => repayment.loanId === loan.id);
    if (loanOutstanding(loan, loanRepayments) <= 0) return [];
    const due = parseLocalDate(loan.dueDate);
    due.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
    if (loan.dueDate === input.today && due.getTime() <= input.now.getTime()) {
      due.setTime(input.now.getTime() + 60_000);
    }
    return [
      {
        key: `${loan.id}:${loan.dueDate}`,
        loanId: loan.id,
        dueDate: loan.dueDate,
        triggerDate: due,
      },
    ];
  });
}

export function buildReminderWindowSchedules(input: {
  loans: Loan[];
  repayments: LoanRepayment[];
  recurring: RecurringTransaction[];
  categoryNames: Map<string, string>;
  rdReminders?: RecurringDepositReminder[];
  time: string;
  today: string;
  now: Date;
}): ReminderWindowSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  const windows = new Map<string, ReminderWindowSchedule>();
  const addToWindow = (
    date: string,
    triggerDate: Date,
    kind: ReminderWindowSchedule['type'],
    id: string,
    categoryName?: string,
  ) => {
    const windowKey = `${kind}:${date}`;
    const window = windows.get(windowKey) ?? {
      key: date,
      type: kind,
      triggerDate,
      loanIds: [],
      recurringIds: [],
      recurringCategoryNames: [],
      rdIds: [],
      rdBankNames: [],
    };
    if (kind === 'loan_due') window.loanIds.push(id);
    else if (kind === 'rd_instalment') {
      window.rdIds.push(id);
      if (categoryName) window.rdBankNames.push(categoryName);
    } else {
      window.recurringIds.push(id);
      if (categoryName) window.recurringCategoryNames.push(categoryName);
    }
    windows.set(windowKey, window);
  };

  for (const plan of buildLoanDueSchedules(input)) {
    addToWindow(plan.dueDate, plan.triggerDate, 'loan_due', plan.loanId);
  }

  for (const item of input.recurring) {
    if (!item.isActive) continue;
    const date = item.nextDueDate < input.today ? input.today : item.nextDueDate;
    const triggerDate = parseLocalDate(date);
    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
    if (date === input.today && triggerDate.getTime() <= input.now.getTime()) {
      triggerDate.setTime(input.now.getTime() + 60_000);
    }
    addToWindow(
      date,
      triggerDate,
      'recurring_reminder',
      item.id,
      input.categoryNames.get(item.categoryId) ?? 'Transaction',
    );
  }

  for (const reminder of input.rdReminders ?? []) {
    if (reminder.date < input.today) continue;
    const triggerDate = parseLocalDate(reminder.date);
    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
    if (reminder.date === input.today && triggerDate.getTime() <= input.now.getTime()) {
      triggerDate.setTime(input.now.getTime() + 60_000);
    }
    addToWindow(reminder.date, triggerDate, 'rd_instalment', reminder.rdId, reminder.bankName);
  }

  return [...windows.values()].sort(
    (left, right) => left.key.localeCompare(right.key) || left.type.localeCompare(right.type),
  );
}
