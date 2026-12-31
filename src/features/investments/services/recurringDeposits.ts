import { addDays, addMonths, isLocalDateString, parseLocalDate } from '../../../shared/utils/dates';
import type {
  InvestmentActivity,
  RecurringDeposit,
  RecurringDepositFrequency,
  RecurringDepositInput,
  RecurringDepositInstalmentInput,
  RecurringDepositPending,
  RecurringDepositStatus,
  RecurringDepositTransaction,
} from '../../../shared/types/domain';
import { ValidationError } from '../../../shared/utils/validation';
import { calculateMaturityDate, compoundedValuePaise } from './fixedDeposits';

export { calculateMaturityDate };

const MAX_SCHEDULE_ENTRIES = 20_000;

const FREQUENCY_STEP: Record<
  RecurringDepositFrequency,
  { days?: number; months?: number; label: string }
> = {
  daily: { days: 1, label: 'Daily' },
  weekly: { days: 7, label: 'Weekly' },
  monthly: { months: 1, label: 'Monthly' },
  quarterly: { months: 3, label: 'Quarterly' },
  half_yearly: { months: 6, label: 'Half-yearly' },
  yearly: { months: 12, label: 'Yearly' },
};

export type RecurringDepositCalculation = {
  status: RecurringDepositStatus;
  principalPaise: number;
  accumulatedInterestPaise: number;
  portfolioValuePaise: number;
  instalmentCount: number;
  remainingDays: number;
};

type InvestmentSummary = {
  portfolioValuePaise: number;
  investedPaise: number;
  interestPaise: number;
  activeCount: number;
};

export type RecurringDepositReminder = { rdId: string; bankName: string; date: string };

export function recurringDepositFrequencyLabel(frequency: RecurringDepositFrequency): string {
  return FREQUENCY_STEP[frequency].label;
}

function scheduledInstalmentDate(
  startDate: string,
  frequency: RecurringDepositFrequency,
  index: number,
): string {
  const step = FREQUENCY_STEP[frequency];
  return step.days
    ? addDays(startDate, step.days * index)
    : addMonths(startDate, (step.months ?? 1) * index);
}

/** Scheduled instalment dates in (afterDate, throughDate], always before maturity. */
export function listScheduledInstalmentDates(
  rd: Pick<RecurringDepositInput, 'startDate' | 'instalmentFrequency' | 'maturityDate'>,
  throughDate: string,
  afterDate: string | null = null,
): string[] {
  const dates: string[] = [];
  for (let index = 0; index < MAX_SCHEDULE_ENTRIES; index += 1) {
    const date = scheduledInstalmentDate(rd.startDate, rd.instalmentFrequency, index);
    if (date >= rd.maturityDate || date > throughDate) break;
    if (afterDate === null || date > afterDate) dates.push(date);
  }
  return dates;
}

function nextScheduledInstalmentDate(
  rd: Pick<RecurringDepositInput, 'startDate' | 'instalmentFrequency' | 'maturityDate'>,
  fromDate: string,
): string | null {
  for (let index = 0; index < MAX_SCHEDULE_ENTRIES; index += 1) {
    const date = scheduledInstalmentDate(rd.startDate, rd.instalmentFrequency, index);
    if (date >= rd.maturityDate) return null;
    if (date >= fromDate) return date;
  }
  return null;
}

export function validateRecurringDeposit(input: RecurringDepositInput): string | null {
  if (!input || typeof input !== 'object') return 'Recurring deposit details are required.';
  if (typeof input.bankName !== 'string' || !input.bankName.trim()) {
    return 'Bank or institution name is required.';
  }
  if (!Number.isSafeInteger(input.instalmentPaise) || input.instalmentPaise <= 0) {
    return 'Instalment amount must be greater than zero.';
  }
  if (!(input.instalmentFrequency in FREQUENCY_STEP)) return 'Choose an instalment frequency.';
  if (!Number.isFinite(input.interestRate) || input.interestRate < 0) {
    return 'Enter a valid non-negative annual interest rate.';
  }
  if (!isLocalDateString(input.startDate)) return 'Enter a valid start date.';
  const { years, months, days } = input.tenure ?? {};
  if (
    ![years, months, days].every((value) => Number.isInteger(value) && value >= 0) ||
    years + months + days <= 0
  ) {
    return 'Tenure must be a positive number of years, months, or days.';
  }
  if (!isLocalDateString(input.maturityDate) || input.maturityDate <= input.startDate) {
    return 'Maturity date must be after the start date.';
  }
  if (!['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(input.compoundingFrequency)) {
    return 'Choose a compounding frequency.';
  }
  return null;
}

export function requireValidRecurringDeposit(input: RecurringDepositInput): void {
  const error = validateRecurringDeposit(input);
  if (error) throw new ValidationError(error);
}

export function validateRecurringDepositInstalment(
  rd: Pick<RecurringDeposit, 'startDate' | 'maturityDate'>,
  input: RecurringDepositInstalmentInput,
  today: string,
): string | null {
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    return 'Instalment amount must be greater than zero.';
  }
  if (!isLocalDateString(input.localDate)) return 'Enter a valid date.';
  if (input.localDate < rd.startDate) return 'Date cannot be before the RD start date.';
  if (input.localDate >= rd.maturityDate) return 'Date must be before the RD maturity date.';
  if (input.localDate > today) return 'Date cannot be in the future.';
  return null;
}

export function calculateRecurringDeposit(
  rd: RecurringDeposit,
  transactions: RecurringDepositTransaction[],
  asOfDate: string,
): RecurringDepositCalculation {
  parseLocalDate(asOfDate);
  const own = transactions.filter((transaction) => transaction.rdId === rd.id);
  const status: RecurringDepositStatus = rd.closureDate
    ? 'closed'
    : asOfDate < rd.startDate
      ? 'upcoming'
      : asOfDate >= rd.maturityDate
        ? 'matured'
        : 'active';
  const endDate = [asOfDate, rd.maturityDate, rd.closureDate ?? asOfDate].reduce((min, date) =>
    date < min ? date : min,
  );
  let principalPaise = 0;
  let valuePaise = 0;
  for (const transaction of own) {
    principalPaise += transaction.amountPaise;
    valuePaise += compoundedValuePaise(
      transaction.amountPaise,
      transaction.localDate,
      endDate,
      rd.interestRate,
      rd.compoundingFrequency,
    );
  }
  return {
    status,
    principalPaise,
    accumulatedInterestPaise: Math.max(0, valuePaise - principalPaise),
    portfolioValuePaise: Math.max(valuePaise, principalPaise),
    instalmentCount: own.length,
    remainingDays:
      status === 'active' || status === 'upcoming'
        ? Math.max(
            0,
            Math.round(
              (parseLocalDate(rd.maturityDate).getTime() - parseLocalDate(asOfDate).getTime()) /
                86_400_000,
            ),
          )
        : 0,
  };
}

export function summarizeRecurringDeposits(
  deposits: RecurringDeposit[],
  transactions: RecurringDepositTransaction[],
  asOfDate: string,
): InvestmentSummary {
  const summary: InvestmentSummary = {
    portfolioValuePaise: 0,
    investedPaise: 0,
    interestPaise: 0,
    activeCount: 0,
  };
  for (const rd of deposits) {
    const calculation = calculateRecurringDeposit(rd, transactions, asOfDate);
    if (calculation.status !== 'active' && calculation.status !== 'upcoming') continue;
    summary.activeCount += 1;
    summary.investedPaise += calculation.principalPaise;
    summary.interestPaise += calculation.accumulatedInterestPaise;
    summary.portfolioValuePaise += calculation.portfolioValuePaise;
  }
  return summary;
}

export function combineInvestmentSummaries(...summaries: InvestmentSummary[]): InvestmentSummary {
  return summaries.reduce(
    (total, item) => ({
      portfolioValuePaise: total.portfolioValuePaise + item.portfolioValuePaise,
      investedPaise: total.investedPaise + item.investedPaise,
      interestPaise: total.interestPaise + item.interestPaise,
      activeCount: total.activeCount + item.activeCount,
    }),
    { portfolioValuePaise: 0, investedPaise: 0, interestPaise: 0, activeCount: 0 },
  );
}

export function sortPendingByDate(pending: RecurringDepositPending[]): RecurringDepositPending[] {
  return [...pending].sort(
    (left, right) =>
      left.scheduledDate.localeCompare(right.scheduledDate) || left.id.localeCompare(right.id),
  );
}

/** Both the global notification setting and the RD's own toggle must be enabled. */
function recurringDepositNotificationsActive(
  globalEnabled: boolean,
  rd: Pick<RecurringDeposit, 'notificationsEnabled' | 'closureDate' | 'isPaused'>,
): boolean {
  return globalEnabled && rd.notificationsEnabled && !rd.closureDate && !rd.isPaused;
}

export function buildRecurringDepositReminders(input: {
  deposits: RecurringDeposit[];
  pending: RecurringDepositPending[];
  today: string;
  globalEnabled: boolean;
}): RecurringDepositReminder[] {
  const reminders: RecurringDepositReminder[] = [];
  for (const rd of input.deposits) {
    if (!recurringDepositNotificationsActive(input.globalEnabled, rd)) continue;
    const dates = new Set<string>();
    if (input.pending.some((entry) => entry.rdId === rd.id)) dates.add(input.today);
    const next = nextScheduledInstalmentDate(rd, input.today);
    if (next) dates.add(next);
    for (const date of dates) reminders.push({ rdId: rd.id, bankName: rd.bankName, date });
  }
  return reminders;
}

export function investmentActivityLabel(activity: InvestmentActivity): string {
  if (activity.module === 'mf') {
    if (activity.action === 'instalment') return `MF SIP · ${activity.title}`;
    if (activity.action === 'investment') return `MF investment · ${activity.title}`;
    if (activity.action === 'valuation') return `MF valuation · ${activity.title}`;
    if (activity.action === 'closed') return `MF closed · ${activity.title}`;
    return `MF added · ${activity.title}`;
  }
  const module = activity.module === 'fd' ? 'FD' : 'RD';
  if (activity.action === 'instalment') return `${module} instalment · ${activity.title}`;
  if (activity.action === 'closed') return `${module} closed · ${activity.title}`;
  return `${module} added · ${activity.title}`;
}
