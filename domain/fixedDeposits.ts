import { addDays, addMonths, isLocalDateString, parseLocalDate } from './dates';
import type { FixedDeposit, FixedDepositInput } from './types';
import { ValidationError } from './validation';

const COMPOUNDING_MONTHS = {
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
} as const;

const PAYOUT_MONTHS = {
  cumulative: null,
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
} as const;

export type FixedDepositCalculation = {
  status: 'upcoming' | 'active' | 'matured';
  currentValuePaise: number;
  accumulatedInterestPaise: number;
  accruedUnpaidInterestPaise: number;
  paidInterestPaise: number;
  expectedMaturityAmountPaise: number;
  remainingDays: number;
};

export type FixedDepositSummary = {
  principalPaise: number;
  accumulatedInterestPaise: number;
  totalValuePaise: number;
  activeCount: number;
  maturedCount: number;
};

export function calculateMaturityDate(
  startDate: string,
  tenure: FixedDepositInput['tenure'],
): string {
  const months = tenure.years * 12 + tenure.months;
  return addDays(addMonths(startDate, months), tenure.days);
}

export function validateFixedDeposit(input: FixedDepositInput): string | null {
  if (!input || typeof input !== 'object') return 'Fixed deposit details are required.';
  if (typeof input.bankName !== 'string' || !input.bankName.trim()) {
    return 'Bank name is required.';
  }
  if (!Number.isSafeInteger(input.principalPaise) || input.principalPaise <= 0) {
    return 'Principal amount must be greater than zero.';
  }
  if (!Number.isFinite(input.interestRate) || input.interestRate < 0) {
    return 'Enter a valid non-negative annual interest rate.';
  }
  if (!isLocalDateString(input.startDate)) return 'Enter a valid start date.';
  if (
    !input.tenure ||
    !Number.isInteger(input.tenure.years) ||
    !Number.isInteger(input.tenure.months) ||
    !Number.isInteger(input.tenure.days) ||
    input.tenure.years < 0 ||
    input.tenure.months < 0 ||
    input.tenure.days < 0 ||
    input.tenure.years + input.tenure.months + input.tenure.days <= 0
  ) {
    return 'Tenure must be a positive number of years, months, or days.';
  }
  if (!isLocalDateString(input.maturityDate)) return 'Enter a valid maturity date.';
  if (input.maturityDate <= input.startDate) {
    return 'Maturity date must be after the start date.';
  }
  if (!['cumulative', 'monthly', 'quarterly', 'half_yearly'].includes(input.payoutType)) {
    return 'Choose an interest payout type.';
  }
  if (!['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(input.compoundingFrequency)) {
    return 'Choose a compounding frequency.';
  }
  return null;
}

export function requireValidFixedDeposit(input: FixedDepositInput): void {
  const error = validateFixedDeposit(input);
  if (error) throw new ValidationError(error);
}

function daysBetween(start: string, end: string): number {
  const left = parseLocalDate(start);
  const right = parseLocalDate(end);
  return Math.round((Date.UTC(right.getFullYear(), right.getMonth(), right.getDate()) -
    Date.UTC(left.getFullYear(), left.getMonth(), left.getDate())) / 86_400_000);
}

function simpleInterest(amountPaise: number, from: string, to: string, rate: number): number {
  let accrued = 0;
  let cursor = from;
  while (cursor < to) {
    const year = Number(cursor.slice(0, 4));
    const nextYear = `${String(year + 1).padStart(4, '0')}-01-01`;
    const segmentEnd = nextYear < to ? nextYear : to;
    const denominator = new Date(year, 1, 29).getMonth() === 1 ? 366 : 365;
    accrued += (amountPaise * (rate / 100) * daysBetween(cursor, segmentEnd)) / denominator;
    cursor = segmentEnd;
  }
  return accrued;
}

function roundPaise(amount: number): number {
  return Math.round(amount);
}

function remainingDays(from: string, to: string): number {
  return Math.max(0, daysBetween(from, to));
}

export function calculateFixedDeposit(
  deposit: FixedDeposit,
  asOfDate: string,
): FixedDepositCalculation {
  requireValidFixedDeposit(deposit);
  parseLocalDate(asOfDate);
  const status =
    asOfDate < deposit.startDate
      ? 'upcoming'
      : asOfDate >= deposit.maturityDate
        ? 'matured'
        : 'active';
  const endDate = asOfDate < deposit.startDate
    ? deposit.startDate
    : asOfDate < deposit.maturityDate
      ? asOfDate
      : deposit.maturityDate;
  const maturity = calculateAtDate(deposit, deposit.maturityDate);
  const current = asOfDate < deposit.startDate
    ? { value: deposit.principalPaise, paid: 0, unpaid: 0 }
    : calculateAtDate(deposit, endDate);

  return {
    status,
    currentValuePaise: roundPaise(current.value),
    accumulatedInterestPaise: Math.max(0, roundPaise(current.paid + current.unpaid)),
    accruedUnpaidInterestPaise: Math.max(0, roundPaise(current.unpaid)),
    paidInterestPaise: Math.max(0, roundPaise(current.paid)),
    expectedMaturityAmountPaise: roundPaise(maturity.value),
    remainingDays: status === 'matured' ? 0 : remainingDays(asOfDate, deposit.maturityDate),
  };
}

function calculateAtDate(
  deposit: FixedDeposit,
  endDate: string,
): { value: number; paid: number; unpaid: number } {
  const principal = deposit.principalPaise;
  if (endDate <= deposit.startDate) return { value: principal, paid: 0, unpaid: 0 };

  const payoutMonths = PAYOUT_MONTHS[deposit.payoutType];
  if (payoutMonths === null) {
    const compoundMonths = COMPOUNDING_MONTHS[deposit.compoundingFrequency];
    const periodsPerYear = 12 / compoundMonths;
    let balance = principal;
    let period = 1;
    let lastBoundary = deposit.startDate;
    let boundary = addMonths(deposit.startDate, period * compoundMonths);
    while (boundary <= endDate) {
      balance = roundPaise(balance * (1 + deposit.interestRate / 100 / periodsPerYear));
      lastBoundary = boundary;
      period += 1;
      boundary = addMonths(deposit.startDate, period * compoundMonths);
    }
    balance += simpleInterest(balance, lastBoundary, endDate, deposit.interestRate);
    const value = roundPaise(balance);
    return { value, paid: 0, unpaid: value - principal };
  }

  let value = principal;
  let paid = 0;
  let payoutIndex = 1;
  let nextPayout = addMonths(deposit.startDate, payoutIndex * payoutMonths);
  let lastPayout = deposit.startDate;
  while (nextPayout <= endDate) {
    paid += roundPaise(simpleInterest(principal, lastPayout, nextPayout, deposit.interestRate));
    lastPayout = nextPayout;
    payoutIndex += 1;
    nextPayout = addMonths(deposit.startDate, payoutIndex * payoutMonths);
  }
  const unpaid = roundPaise(simpleInterest(principal, lastPayout, endDate, deposit.interestRate));
  const roundedValue = principal + unpaid;
  return {
    value: roundedValue,
    paid: roundPaise(paid),
    unpaid,
  };
}

export function summarizeFixedDeposits(
  deposits: FixedDeposit[],
  asOfDate: string,
): FixedDepositSummary {
  return deposits.reduce<FixedDepositSummary>(
    (summary, deposit) => {
      const calculation = calculateFixedDeposit(deposit, asOfDate);
      summary.principalPaise += deposit.principalPaise;
      summary.accumulatedInterestPaise += calculation.accumulatedInterestPaise;
      if (calculation.status === 'matured') summary.maturedCount += 1;
      if (calculation.status === 'active') summary.activeCount += 1;
      summary.totalValuePaise =
        summary.principalPaise + summary.accumulatedInterestPaise;
      return summary;
    },
    {
      principalPaise: 0,
      accumulatedInterestPaise: 0,
      totalValuePaise: 0,
      activeCount: 0,
      maturedCount: 0,
    },
  );
}
