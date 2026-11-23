import { loanOutstanding } from '../../features/home/services/accounting';
import { parseLocalDate } from '../../shared/utils/dates';
import type { RecurringDepositReminder } from '../../features/investments/services/recurringDeposits';
import type {
  Loan,
  LoanRepayment,
  MutualFundReminder,
  RecurringTransaction,
} from '../../shared/types/domain';

export type LoanDueSchedule = {
  key: string;
  loanId: string;
  dueDate: string;
  triggerDate: Date;
};

export type RecurringTransactionSchedule = {
  key: string;
  recurringId: string;
  date: string;
  triggerDate: Date;
  categoryName: string;
};

export type RDInstallmentSchedule = {
  key: string;
  rdId: string;
  date: string;
  triggerDate: Date;
  bankName: string;
};

export type MFSipSchedule = {
  key: string;
  mfId: string;
  date: string;
  triggerDate: Date;
  fundName: string;
};

export type ReminderWindowSchedule = {
  key: string;
  type: 'loan_due' | 'recurring_reminder' | 'rd_instalment' | 'mf_sip';
  triggerDate: Date;
  loanIds: string[];
  recurringIds: string[];
  recurringCategoryNames: string[];
  rdIds: string[];
  rdBankNames: string[];
  mfIds: string[];
  mfFundNames: string[];
};

export function parseReminderTime(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

export function shouldScheduleReminder(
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

export function buildRecurringTransactionSchedules(input: {
  recurring: RecurringTransaction[];
  categoryNames: Map<string, string>;
  time: string;
  today: string;
  now: Date;
}): RecurringTransactionSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  return input.recurring.flatMap((item) => {
    if (!item.isActive) return [];

    const date = item.nextDueDate < input.today ? input.today : item.nextDueDate;
    const triggerDate = parseLocalDate(date);

    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);

    if (date === input.today && triggerDate.getTime() <= input.now.getTime()) {
      triggerDate.setTime(input.now.getTime() + 60_000);
    }

    return [
      {
        key: `${item.id}:${date}`,
        recurringId: item.id,
        date,
        triggerDate,
        categoryName: input.categoryNames.get(item.categoryId) ?? 'Transaction',
      },
    ];
  });
}

export function buildRDInstallmentSchedules(input: {
  rdReminders?: RecurringDepositReminder[];
  time: string;
  today: string;
  now: Date;
}): RDInstallmentSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  return (input.rdReminders ?? []).flatMap((reminder) => {
    if (reminder.date < input.today) return [];

    const triggerDate = parseLocalDate(reminder.date);
    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);

    if (reminder.date === input.today && triggerDate.getTime() <= input.now.getTime()) {
      triggerDate.setTime(input.now.getTime() + 60_000);
    }

    return [
      {
        key: `${reminder.rdId}:${reminder.date}`,
        rdId: reminder.rdId,
        date: reminder.date,
        triggerDate,
        bankName: reminder.bankName,
      },
    ];
  });
}

export function buildMFSipSchedules(input: {
  mfReminders?: MutualFundReminder[];
  time: string;
  today: string;
  now: Date;
}): MFSipSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  return (input.mfReminders ?? []).flatMap((reminder) => {
    if (reminder.date < input.today) return [];

    const triggerDate = parseLocalDate(reminder.date);
    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);

    if (reminder.date === input.today && triggerDate.getTime() <= input.now.getTime()) {
      triggerDate.setTime(input.now.getTime() + 60_000);
    }

    return [
      {
        key: `${reminder.mfId}:${reminder.date}`,
        mfId: reminder.mfId,
        date: reminder.date,
        triggerDate,
        fundName: reminder.fundName,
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
  mfReminders?: MutualFundReminder[];
  time: string;
  today: string;
  now: Date;
}): ReminderWindowSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  const windows = new Map<string, ReminderWindowSchedule>();

  for (const plan of buildLoanDueSchedules(input)) {
    addToWindow(windows, plan.dueDate, plan.triggerDate, 'loan_due', plan.loanId);
  }

  for (const item of buildRecurringTransactionSchedules(input)) {
    addToWindow(
      windows,
      item.date,
      item.triggerDate,
      'recurring_reminder',
      item.recurringId,
      item.categoryName,
    );
  }

  for (const reminder of buildRDInstallmentSchedules(input)) {
    addToWindow(
      windows,
      reminder.date,
      reminder.triggerDate,
      'rd_instalment',
      reminder.rdId,
      reminder.bankName,
    );
  }

  for (const reminder of buildMFSipSchedules(input)) {
    addToWindow(
      windows,
      reminder.date,
      reminder.triggerDate,
      'mf_sip',
      reminder.mfId,
      reminder.fundName,
    );
  }

  return [...windows.values()].sort(
    (left, right) => left.key.localeCompare(right.key) || left.type.localeCompare(right.type),
  );
}

function addToWindow(
  windows: Map<string, ReminderWindowSchedule>,
  date: string,
  triggerDate: Date,
  kind: ReminderWindowSchedule['type'],
  id: string,
  categoryName?: string,
) {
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
    mfIds: [],
    mfFundNames: [],
  };

  if (kind === 'loan_due') {
    window.loanIds.push(id);
  } else if (kind === 'rd_instalment') {
    window.rdIds.push(id);
    if (categoryName) window.rdBankNames.push(categoryName);
  } else if (kind === 'mf_sip') {
    window.mfIds.push(id);
    if (categoryName) window.mfFundNames.push(categoryName);
  } else {
    window.recurringIds.push(id);
    if (categoryName) window.recurringCategoryNames.push(categoryName);
  }

  windows.set(windowKey, window);
}
