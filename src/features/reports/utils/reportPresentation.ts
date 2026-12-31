import type { ReportsData, ReportsMonthlyPoint } from '../../../core/data/financeLoaders';
import { incomeExpenseTotals } from '../../home/services/accounting';
import type { LedgerTransaction } from '../../../shared/types/domain';
import {
  addMonths,
  endOfMonth,
  parseDateInput,
  parseLocalDate,
  startOfMonth,
} from '../../../shared/utils/dates';

export function computeDeltaPercent(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 100);
}

export function isValidReportCustomRange(
  customStart: string,
  customEnd: string,
  currentDate: string,
): boolean {
  try {
    const start = parseDateInput(customStart);
    const end = parseDateInput(customEnd);
    return start <= end && start <= currentDate && end <= currentDate;
  } catch {
    return false;
  }
}

export function buildReportMonthlySeries(
  reportData: ReportsData | null | undefined,
  transactions: LedgerTransaction[],
  currentDate: string,
): ReportsMonthlyPoint[] {
  if (reportData?.monthlySeries?.length) return reportData.monthlySeries;
  return Array.from({ length: 6 }, (_, index) => {
    const monthStart = addMonths(startOfMonth(currentDate), index - 5);
    const monthEnd = endOfMonth(monthStart);
    const totals = incomeExpenseTotals(transactions, {
      start: monthStart,
      end: monthEnd,
    });
    return {
      label: new Intl.DateTimeFormat('en-IN', { month: 'short' }).format(
        parseLocalDate(monthStart),
      ),
      start: monthStart,
      end: monthEnd,
      incomePaise: totals.incomePaise,
      expensePaise: totals.expensePaise,
      netPaise: totals.netPaise,
    };
  });
}

export function calculateAverageMonthlySavings(
  monthlySeries: readonly ReportsMonthlyPoint[],
): number | null {
  const activeMonths = monthlySeries.filter(
    (item) => item.incomePaise > 0 || item.expensePaise > 0,
  );
  if (activeMonths.length === 0) return null;
  const totalNet = activeMonths.reduce((sum, item) => sum + item.netPaise, 0);
  return Math.round(totalNet / activeMonths.length);
}

export function calculateSavingsRate(incomePaise: number, expensePaise: number): number | null {
  if (incomePaise <= 0) return null;
  return Math.round(((incomePaise - expensePaise) / incomePaise) * 100);
}
