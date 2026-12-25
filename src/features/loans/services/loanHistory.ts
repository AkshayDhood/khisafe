import type { Loan, LoanActivity, LoanRepayment } from '../../../shared/types/domain';

export function visibleLoanHistory<T>(records: T[], expanded: boolean): T[] {
  return expanded ? records : records.slice(0, 2);
}

function toTimestampMs(value: string | null | undefined): number {
  if (!value?.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Returns the latest activity timestamp (ms) for a loan across:
 *  - loan creation (`createdAt`)
 *  - loan updates / settlement (`updatedAt`)
 *  - repayments (`repayment.createdAt`)
 *  - additional amounts (`activity.createdAt`)
 */
export function getLoanLatestActivityMs(
  loan: Loan,
  repayments: readonly LoanRepayment[],
  activities: readonly LoanActivity[],
): number {
  let latest = Math.max(toTimestampMs(loan.createdAt), toTimestampMs(loan.updatedAt));
  for (const repayment of repayments) {
    if (repayment.loanId !== loan.id) continue;
    const ms = toTimestampMs(repayment.createdAt);
    if (ms > latest) latest = ms;
  }
  for (const activity of activities) {
    if (activity.loanId !== loan.id) continue;
    const ms = toTimestampMs(activity.createdAt);
    if (ms > latest) latest = ms;
  }
  return latest;
}

/**
 * Sorts loans in descending order by each loan's most recent activity.
 * Deterministic tie-breaking: `localDate` DESC, `createdAt` DESC, `id` ASC.
 */
export function sortLoansByLatestActivity(
  loans: readonly Loan[],
  repayments: readonly LoanRepayment[],
  activities: readonly LoanActivity[],
): Loan[] {
  const latestByLoanId = new Map<string, number>();
  for (const loan of loans) {
    latestByLoanId.set(
      loan.id,
      Math.max(toTimestampMs(loan.createdAt), toTimestampMs(loan.updatedAt)),
    );
  }
  for (const repayment of repayments) {
    const current = latestByLoanId.get(repayment.loanId);
    if (current === undefined) continue;
    const ms = toTimestampMs(repayment.createdAt);
    if (ms > current) latestByLoanId.set(repayment.loanId, ms);
  }
  for (const activity of activities) {
    const current = latestByLoanId.get(activity.loanId);
    if (current === undefined) continue;
    const ms = toTimestampMs(activity.createdAt);
    if (ms > current) latestByLoanId.set(activity.loanId, ms);
  }

  return [...loans].sort((left, right) => {
    const diff = (latestByLoanId.get(right.id) ?? 0) - (latestByLoanId.get(left.id) ?? 0);
    if (diff !== 0) return diff;
    if (right.localDate !== left.localDate) {
      return right.localDate.localeCompare(left.localDate);
    }
    const createdDiff = toTimestampMs(right.createdAt) - toTimestampMs(left.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return left.id.localeCompare(right.id);
  });
}
