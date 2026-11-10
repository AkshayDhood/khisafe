import { loanOutstanding } from '../../home/services/accounting';
import { parseLocalDate } from '../../../shared/utils/dates';
import type { Loan, LoanRepayment } from '../../../shared/types/domain';

export type LoanDueSchedule = {
  key: string;
  loanId: string;
  dueDate: string;
  triggerDate: Date;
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
