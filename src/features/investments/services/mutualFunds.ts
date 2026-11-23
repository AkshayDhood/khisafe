import { addMonths, isLocalDateString } from '../../../shared/utils/dates';
import type {
  MutualFund,
  MutualFundCategory,
  MutualFundInput,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundReminder,
  MutualFundTransaction,
} from '../../../shared/types/domain';
import { MF_CATEGORIES } from '../../../shared/types/domain';

export const MF_CATEGORY_LABELS: Record<MutualFundCategory, string> = {
  large_cap: 'Large Cap',
  mid_cap: 'Mid Cap',
  small_cap: 'Small Cap',
  flexi_cap: 'Flexi Cap',
  multi_cap: 'Multi Cap',
  index_fund: 'Index Fund',
  elss: 'ELSS',
  debt: 'Debt Fund',
  hybrid: 'Hybrid Fund',
  other: 'Other',
};

export const MF_CATEGORY_OPTIONS = MF_CATEGORIES.map((category) => ({
  label: MF_CATEGORY_LABELS[category],
  value: category,
}));

export type MutualFundCalculation = {
  totalInvestedPaise: number;
  currentValuePaise: number;
  returnsPaise: number;
  returnPercentage: number;
};

export type MutualFundsSummary = {
  totalInvestedPaise: number;
  totalCurrentValuePaise: number;
  absoluteReturnsPaise: number;
  returnPercentage: number;
  activeFundCount: number;
  activeSipCount: number;
  monthlySipCommitmentPaise: number;
  pendingSipCount: number;
  pendingSipAmountPaise: number;
};

export function calculateMutualFundReturns(
  totalInvestedPaise: number,
  currentValuePaise: number,
): { returnsPaise: number; returnPercentage: number } {
  const returnsPaise = currentValuePaise - totalInvestedPaise;
  const returnPercentage = totalInvestedPaise > 0 ? (returnsPaise / totalInvestedPaise) * 100 : 0;
  return { returnsPaise, returnPercentage };
}

export function calculateMutualFund(
  fund: MutualFund,
  transactions: MutualFundTransaction[],
): MutualFundCalculation {
  const totalInvestedPaise = transactions.reduce((sum, tx) => sum + tx.amountPaise, 0);
  const currentValuePaise = fund.currentValuePaise;
  const { returnsPaise, returnPercentage } = calculateMutualFundReturns(
    totalInvestedPaise,
    currentValuePaise,
  );
  return {
    totalInvestedPaise,
    currentValuePaise,
    returnsPaise,
    returnPercentage,
  };
}

export function summarizeMutualFunds(
  funds: MutualFund[],
  transactions: MutualFundTransaction[],
  schedules: MutualFundRecurringSchedule[],
  pending: MutualFundPendingEntry[],
): MutualFundsSummary {
  const activeFunds = funds.filter((f) => f.status !== 'closed');
  const activeFundIds = new Set(activeFunds.map((f) => f.id));

  const totalInvestedPaise = transactions
    .filter((tx) => activeFundIds.has(tx.mfId))
    .reduce((sum, tx) => sum + tx.amountPaise, 0);

  const totalCurrentValuePaise = activeFunds.reduce((sum, f) => sum + f.currentValuePaise, 0);

  const { returnsPaise: absoluteReturnsPaise, returnPercentage } = calculateMutualFundReturns(
    totalInvestedPaise,
    totalCurrentValuePaise,
  );

  const activeSips = schedules.filter((s) => s.status === 'active' && activeFundIds.has(s.mfId));
  const monthlySipCommitmentPaise = activeSips.reduce((sum, s) => sum + s.amountPaise, 0);

  const activePending = pending.filter((p) => p.status === 'pending' && activeFundIds.has(p.mfId));
  const pendingSipCount = activePending.length;
  const pendingSipAmountPaise = activePending.reduce((sum, p) => sum + p.amountPaise, 0);

  return {
    totalInvestedPaise,
    totalCurrentValuePaise,
    absoluteReturnsPaise,
    returnPercentage,
    activeFundCount: activeFunds.length,
    activeSipCount: activeSips.length,
    monthlySipCommitmentPaise,
    pendingSipCount,
    pendingSipAmountPaise,
  };
}

export type HistoricalSipCalculation = {
  count: number;
  consolidatedAmountPaise: number;
  periodStart: string | null;
  periodEnd: string | null;
  lastCompletedDate: string | null;
};

/**
 * Calculates historical installments strictly in the past (< today).
 * If startDate is in the past, each month on that day up to the last completed date < today is counted.
 */
export function calculateHistoricalSipInstallments(
  startDate: string,
  monthlyAmountPaise: number,
  today: string,
): HistoricalSipCalculation {
  if (startDate > today) {
    return {
      count: 0,
      consolidatedAmountPaise: 0,
      periodStart: null,
      periodEnd: null,
      lastCompletedDate: null,
    };
  }

  let count = 0;
  let lastDate = startDate;

  for (let index = 0; index < 20_000; index += 1) {
    const date = addMonths(startDate, index);
    if (date <= today) {
      count += 1;
      lastDate = date;
    } else {
      break;
    }
  }

  if (count === 0) {
    return {
      count: 0,
      consolidatedAmountPaise: 0,
      periodStart: null,
      periodEnd: null,
      lastCompletedDate: null,
    };
  }

  return {
    count,
    consolidatedAmountPaise: count * monthlyAmountPaise,
    periodStart: startDate,
    periodEnd: lastDate,
    lastCompletedDate: lastDate,
  };
}

/**
 * Finds next monthly scheduled date >= fromDate, optionally bounded by endDate.
 */
export function nextMonthlySipDueDate(
  startDate: string,
  fromDate: string,
  endDate?: string | null,
): string | null {
  for (let index = 0; index < 20_000; index += 1) {
    const date = addMonths(startDate, index);
    if (endDate && date > endDate) return null;
    if (date >= fromDate) return date;
  }
  return null;
}

/**
 * Lists monthly scheduled dates in (afterDate, throughDate], not exceeding endDate.
 */
export function listScheduledSipDates(
  startDate: string,
  throughDate: string,
  afterDate: string | null = null,
  endDate?: string | null,
): string[] {
  const dates: string[] = [];
  for (let index = 0; index < 20_000; index += 1) {
    const date = addMonths(startDate, index);
    if (endDate && date > endDate) break;
    if (date > throughDate) break;
    if (afterDate === null || date > afterDate) {
      dates.push(date);
    }
  }
  return dates;
}

export function validateMutualFundInput(input: MutualFundInput): string | null {
  if (!input || typeof input !== 'object') return 'Mutual fund details are required.';
  if (typeof input.name !== 'string' || !input.name.trim()) {
    return 'Fund name is required.';
  }
  if (!input.category || !MF_CATEGORIES.includes(input.category)) {
    return 'Valid fund category is required.';
  }
  if (input.investmentType !== 'lumpsum' && input.investmentType !== 'sip') {
    return 'Choose an investment type.';
  }
  if (!isLocalDateString(input.startDate)) {
    return 'Investment date must be a valid date.';
  }
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
    return 'Investment amount must be greater than zero.';
  }
  if (input.endDate && (!isLocalDateString(input.endDate) || input.endDate <= input.startDate)) {
    return 'End date must be after start date.';
  }
  return null;
}

export function mutualFundNotificationsActive(
  globalEnabled: boolean,
  fund: Pick<MutualFund, 'status'>,
  schedule: Pick<MutualFundRecurringSchedule, 'status' | 'reminderEnabled'>,
): boolean {
  return (
    globalEnabled &&
    Boolean(schedule.reminderEnabled) &&
    fund.status === 'active' &&
    schedule.status === 'active'
  );
}

export function buildMutualFundReminders(input: {
  funds: MutualFund[];
  schedules: MutualFundRecurringSchedule[];
  pending: MutualFundPendingEntry[];
  today: string;
  globalEnabled: boolean;
}): MutualFundReminder[] {
  const reminders: MutualFundReminder[] = [];
  if (!input.globalEnabled) return reminders;

  for (const schedule of input.schedules) {
    const fund = input.funds.find((f) => f.id === schedule.mfId);
    if (!fund || !mutualFundNotificationsActive(input.globalEnabled, fund, schedule)) {
      continue;
    }

    const dates = new Set<string>();
    if (input.pending.some((p) => p.mfId === fund.id && p.status === 'pending')) {
      dates.add(input.today);
    }
    if (schedule.nextDueDate && schedule.nextDueDate >= input.today) {
      dates.add(schedule.nextDueDate);
    }

    for (const date of dates) {
      reminders.push({ mfId: fund.id, fundName: fund.name, date });
    }
  }

  return reminders;
}
