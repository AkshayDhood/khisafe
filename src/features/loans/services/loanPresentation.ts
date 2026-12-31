import {
  getLoanEmiInstallmentStatus,
  type LoanEmiInstallmentStatus,
} from '../../../core/database/repositories/loanEmi';
import { loanOutstanding } from '../../home/services/accounting';
import type {
  Account,
  Loan,
  LoanActivity,
  LoanEmiEntry,
  LoanEmiSchedule,
  LoanRepayment,
} from '../../../shared/types/domain';
import { addMonths, parseLocalDate } from '../../../shared/utils/dates';
import { addPaise } from '../../../shared/utils/money';

export type LoanStatus = 'active' | 'overdue' | 'settled';

export type LoanPortfolioSummary = {
  totalBorrowedPrincipalPaise: number;
  totalLentPrincipalPaise: number;
  borrowedOutstandingPaise: number;
  lentOutstandingPaise: number;
  borrowedCount: number;
  lentCount: number;
  activeBorrowedCount: number;
  activeLentCount: number;
  overdueBorrowedCount: number;
  overdueLentCount: number;
};

export type LoanEmiScheduleItemView = {
  id: string;
  scheduledDate: string;
  amountPaise: number;
  paidPaise: number;
  remainingPaise: number;
  instalmentCount: number;
  periodStartDate: string;
  periodEndDate: string;
  isConsolidated: boolean;
  status: LoanEmiInstallmentStatus;
  isProjected: boolean;
};

export type LoanEmiSummaryView = {
  schedule: LoanEmiSchedule | null;
  effectiveEmiAmountPaise: number;
  nextDueDate: string | null;
  paidCount: number;
  overdueCount: number;
  pendingCount: number;
  totalGeneratedCount: number;
  entries: LoanEmiScheduleItemView[];
  upcomingProjected: LoanEmiScheduleItemView[];
};

export type LoanTimelineEventKind =
  | 'created'
  | 'additional_amount'
  | 'repayment'
  | 'emi_payment'
  | 'settled';

export type LoanTimelineEvent = {
  id: string;
  kind: LoanTimelineEventKind;
  title: string;
  subtitle: string | null;
  localDate: string;
  sortKey: string;
  amountPaise: number | null;
};

export function resolveLoanStatus(
  loan: Loan,
  outstandingPaise: number,
  emiEntries: readonly LoanEmiEntry[],
  repayments: LoanRepayment[],
  currentDate: string,
): LoanStatus {
  if (loan.isSettled || outstandingPaise <= 0) return 'settled';
  if (loan.dueDate && loan.dueDate < currentDate && outstandingPaise > 0) return 'overdue';
  const hasOverdueEmi = emiEntries.some(
    (entry) =>
      entry.loanId === loan.id &&
      getLoanEmiInstallmentStatus(entry, repayments, currentDate) === 'overdue',
  );
  return hasOverdueEmi ? 'overdue' : 'active';
}

export function getLoanRepaymentProgress(
  principalPaise: number,
  repaidPaise: number,
  isSettled: boolean,
): { ratio: number; percent: number } {
  if (isSettled) return { ratio: 1, percent: 100 };
  if (principalPaise <= 0) return { ratio: 0, percent: 0 };
  const raw = Math.max(0, Math.min(1, repaidPaise / principalPaise));
  return {
    ratio: raw,
    percent: Math.round(raw * 100),
  };
}

export function computeLoanPortfolioSummary(
  loans: readonly Loan[],
  repayments: LoanRepayment[],
  emiEntries: readonly LoanEmiEntry[],
  currentDate: string,
): LoanPortfolioSummary {
  let totalBorrowedPrincipalPaise = 0;
  let totalLentPrincipalPaise = 0;
  let borrowedOutstandingPaise = 0;
  let lentOutstandingPaise = 0;
  let borrowedCount = 0;
  let lentCount = 0;
  let activeBorrowedCount = 0;
  let activeLentCount = 0;
  let overdueBorrowedCount = 0;
  let overdueLentCount = 0;

  for (const loan of loans) {
    const loanRepayments = repayments.filter((item) => item.loanId === loan.id);
    const outstanding = Math.max(0, loanOutstanding(loan, loanRepayments));
    const status = resolveLoanStatus(loan, outstanding, emiEntries, loanRepayments, currentDate);

    if (loan.direction === 'borrowed') {
      borrowedCount += 1;
      totalBorrowedPrincipalPaise = addPaise(totalBorrowedPrincipalPaise, loan.principalPaise);
      borrowedOutstandingPaise = addPaise(borrowedOutstandingPaise, outstanding);
      if (status !== 'settled') activeBorrowedCount += 1;
      if (status === 'overdue') overdueBorrowedCount += 1;
    } else if (loan.direction === 'lent') {
      lentCount += 1;
      totalLentPrincipalPaise = addPaise(totalLentPrincipalPaise, loan.principalPaise);
      lentOutstandingPaise = addPaise(lentOutstandingPaise, outstanding);
      if (status !== 'settled') activeLentCount += 1;
      if (status === 'overdue') overdueLentCount += 1;
    }
  }

  return {
    totalBorrowedPrincipalPaise,
    totalLentPrincipalPaise,
    borrowedOutstandingPaise,
    lentOutstandingPaise,
    borrowedCount,
    lentCount,
    activeBorrowedCount,
    activeLentCount,
    overdueBorrowedCount,
    overdueLentCount,
  };
}

export function formatLoanDuration(startDate: string, endDate: string | null): string | null {
  if (!endDate) return null;
  try {
    const start = parseLocalDate(startDate);
    const end = parseLocalDate(endDate);
    const diffDays = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    if (diffDays <= 0) return null;
    if (diffDays < 30) {
      return `${diffDays} day${diffDays === 1 ? '' : 's'}`;
    }
    const totalMonths = Math.round(diffDays / 30.4375);
    const years = Math.floor(totalMonths / 12);
    const months = totalMonths % 12;
    if (years > 0 && months > 0) {
      return `${years} yr${years === 1 ? '' : 's'} ${months} mo`;
    }
    if (years > 0) {
      return `${years} year${years === 1 ? '' : 's'}`;
    }
    return `${months} month${months === 1 ? '' : 's'}`;
  } catch {
    return null;
  }
}

export function getPersonInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

export function buildLoanEmiSummary(
  loan: Loan,
  outstandingPaise: number,
  schedule: LoanEmiSchedule | null,
  emiEntries: readonly LoanEmiEntry[],
  repayments: LoanRepayment[],
  currentDate: string,
): LoanEmiSummaryView | null {
  const loanEntries = emiEntries
    .filter((entry) => entry.loanId === loan.id)
    .sort((left, right) => left.scheduledDate.localeCompare(right.scheduledDate));

  if (!schedule && loanEntries.length === 0) return null;

  const entryViews: LoanEmiScheduleItemView[] = loanEntries.map((entry) => {
    const paidPaise = repayments
      .filter((item) => item.emiEntryId === entry.id)
      .reduce((sum, item) => addPaise(sum, item.amountPaise), 0);
    const remainingPaise = Math.max(0, entry.amountPaise - paidPaise);
    const status = getLoanEmiInstallmentStatus(entry, repayments, currentDate);
    return {
      id: entry.id,
      scheduledDate: entry.scheduledDate,
      amountPaise: entry.amountPaise,
      paidPaise,
      remainingPaise,
      instalmentCount: entry.instalmentCount,
      periodStartDate: entry.periodStartDate,
      periodEndDate: entry.periodEndDate,
      isConsolidated: entry.isConsolidated,
      status,
      isProjected: false,
    };
  });

  const paidCount = entryViews.filter((item) => item.status === 'paid').length;
  const overdueCount = entryViews.filter((item) => item.status === 'overdue').length;
  const generatedPendingCount = entryViews.filter((item) => item.status === 'pending').length;

  const upcomingProjected: LoanEmiScheduleItemView[] = [];
  if (schedule && schedule.isActive && !loan.isSettled && outstandingPaise > 0) {
    const unpaidGeneratedTotal = entryViews.reduce((sum, item) => sum + item.remainingPaise, 0);
    let remainingToProject = Math.max(0, outstandingPaise - unpaidGeneratedTotal);
    const existingDates = new Set(entryViews.map((item) => item.scheduledDate));
    let cursorDate = schedule.nextDueDate;
    let index = 0;

    while (remainingToProject > 0 && index < 60) {
      if (!existingDates.has(cursorDate)) {
        const instalmentAmount = Math.min(schedule.amountPaise, remainingToProject);
        upcomingProjected.push({
          id: `projected:${schedule.id}:${cursorDate}`,
          scheduledDate: cursorDate,
          amountPaise: instalmentAmount,
          paidPaise: 0,
          remainingPaise: instalmentAmount,
          instalmentCount: 1,
          periodStartDate: cursorDate,
          periodEndDate: cursorDate,
          isConsolidated: false,
          status: 'pending',
          isProjected: true,
        });
        remainingToProject = Math.max(0, remainingToProject - instalmentAmount);
      }
      cursorDate = addMonths(schedule.nextDueDate, index + 1);
      index += 1;
    }
  }

  const effectiveEmiAmountPaise = schedule
    ? outstandingPaise > 0
      ? Math.min(schedule.amountPaise, outstandingPaise)
      : schedule.amountPaise
    : (entryViews[entryViews.length - 1]?.amountPaise ?? 0);

  const nextOverdue = entryViews.find((item) => item.status === 'overdue');
  const nextPendingEntry = entryViews.find((item) => item.status === 'pending');
  const nextDueDate =
    schedule && schedule.isActive && !loan.isSettled && outstandingPaise > 0
      ? (nextOverdue?.scheduledDate ?? nextPendingEntry?.scheduledDate ?? schedule.nextDueDate)
      : (nextOverdue?.scheduledDate ?? nextPendingEntry?.scheduledDate ?? null);

  return {
    schedule,
    effectiveEmiAmountPaise,
    nextDueDate,
    paidCount,
    overdueCount,
    pendingCount: generatedPendingCount + upcomingProjected.length,
    totalGeneratedCount: entryViews.length,
    entries: entryViews,
    upcomingProjected,
  };
}

export function buildLoanTimeline(
  loan: Loan,
  repayments: readonly LoanRepayment[],
  activities: readonly LoanActivity[],
  accountMap: ReadonlyMap<string, Account>,
): LoanTimelineEvent[] {
  const events: LoanTimelineEvent[] = [];

  const createdAccount = accountMap.get(loan.accountId)?.name ?? null;
  events.push({
    id: `created:${loan.id}`,
    kind: 'created',
    title: loan.direction === 'borrowed' ? 'Loan borrowed' : 'Loan lent',
    subtitle: createdAccount
      ? `${loan.personName} · ${createdAccount}`
      : loan.personName,
    localDate: loan.localDate,
    sortKey: `${loan.localDate}T${loan.createdAt.slice(11) || '00:00:00.000Z'}`,
    amountPaise: loan.principalPaise,
  });

  for (const activity of activities) {
    if (activity.loanId !== loan.id) continue;
    const cleanNote = activity.note?.replace(/^Additional amount:?\s*/i, '').trim() || null;
    const accountName = activity.accountId
      ? (accountMap.get(activity.accountId)?.name ?? null)
      : null;
    events.push({
      id: `activity:${activity.id}`,
      kind: 'additional_amount',
      title: loan.direction === 'borrowed' ? 'Additional amount borrowed' : 'Additional amount lent',
      subtitle: cleanNote || accountName || null,
      localDate: activity.localDate,
      sortKey: `${activity.localDate}T${activity.createdAt.slice(11) || '12:00:00.000Z'}`,
      amountPaise: activity.amountPaise,
    });
  }

  for (const repayment of repayments) {
    if (repayment.loanId !== loan.id) continue;
    const isEmi = Boolean(repayment.emiEntryId);
    const accountName = repayment.accountId
      ? (accountMap.get(repayment.accountId)?.name ?? null)
      : null;
    const subtitleParts = [repayment.note?.trim() || null, accountName].filter(Boolean);
    events.push({
      id: `repayment:${repayment.id}`,
      kind: isEmi ? 'emi_payment' : 'repayment',
      title: isEmi
        ? 'EMI payment recorded'
        : loan.direction === 'borrowed'
          ? 'Repayment paid'
          : 'Repayment received',
      subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : null,
      localDate: repayment.localDate,
      sortKey: `${repayment.localDate}T${repayment.createdAt.slice(11) || '12:00:00.000Z'}`,
      amountPaise: repayment.amountPaise,
    });
  }

  if (loan.isSettled) {
    const settledDate = loan.updatedAt ? loan.updatedAt.slice(0, 10) : loan.localDate;
    events.push({
      id: `settled:${loan.id}`,
      kind: 'settled',
      title: 'Loan settled',
      subtitle: 'Full balance cleared',
      localDate: settledDate,
      sortKey: `${settledDate}T${loan.updatedAt.slice(11) || '23:59:59.999Z'}`,
      amountPaise: null,
    });
  }

  return events.sort((left, right) => right.sortKey.localeCompare(left.sortKey));
}
