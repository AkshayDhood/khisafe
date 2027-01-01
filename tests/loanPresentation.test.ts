import { describe, expect, it } from '@jest/globals';
import {
  buildLoanEmiSummary,
  buildLoanTimeline,
  computeLoanPortfolioSummary,
  formatLoanDuration,
  getLoanRepaymentProgress,
  getPersonInitials,
  resolveLoanStatus,
} from '../src/features/loans/services/loanPresentation';
import type {
  Account,
  Loan,
  LoanActivity,
  LoanEmiEntry,
  LoanEmiSchedule,
  LoanRepayment,
} from '../src/shared/types/domain';

const TS = '2026-12-01T10:00:00.000Z';

function makeLoan(overrides: Partial<Loan> = {}): Loan {
  return {
    id: 'l-1',
    direction: 'borrowed',
    personName: 'Alice Smith',
    principalPaise: 100000,
    localDate: '2026-11-01',
    dueDate: '2027-01-01',
    accountId: 'acc-1',
    notes: null,
    isSettled: false,
    createdAt: TS,
    updatedAt: TS,
    ...overrides,
  };
}

function makeEmiEntry(overrides: Partial<LoanEmiEntry> = {}): LoanEmiEntry {
  return {
    id: 'emi-1',
    loanId: 'l-1',
    scheduleId: 'sch-1',
    stableKey: 'k-1',
    scheduledDate: '2026-12-01',
    amountPaise: 25000,
    instalmentCount: 1,
    periodStartDate: '2026-11-01',
    periodEndDate: '2026-12-01',
    isConsolidated: false,
    createdAt: TS,
    ...overrides,
  };
}

describe('loanPresentation service', () => {
  it('resolves loan status for settled, due-date overdue, EMI overdue, and active loans', () => {
    expect(resolveLoanStatus(makeLoan({ isSettled: true }), 0, [], [], '2026-12-30')).toBe(
      'settled',
    );
    expect(
      resolveLoanStatus(makeLoan({ dueDate: '2026-12-01' }), 50000, [], [], '2026-12-30'),
    ).toBe('overdue');
    expect(resolveLoanStatus(makeLoan({ dueDate: '2026-12-01' }), 0, [], [], '2026-12-30')).toBe(
      'active',
    );
    expect(
      resolveLoanStatus(
        makeLoan({ dueDate: '2027-05-01' }),
        50000,
        [makeEmiEntry({ scheduledDate: '2026-12-01' })],
        [],
        '2026-12-30',
      ),
    ).toBe('overdue');
    expect(
      resolveLoanStatus(makeLoan({ dueDate: '2027-05-01' }), 50000, [], [], '2026-12-30'),
    ).toBe('active');
  });

  it('computes repayment progress with clamping and zero-principal guard', () => {
    expect(getLoanRepaymentProgress(100000, 0, true)).toEqual({ ratio: 1, percent: 100 });
    expect(getLoanRepaymentProgress(0, 500, false)).toEqual({ ratio: 0, percent: 0 });
    expect(getLoanRepaymentProgress(100000, 25000, false)).toEqual({ ratio: 0.25, percent: 25 });
    expect(getLoanRepaymentProgress(100000, 150000, false)).toEqual({ ratio: 1, percent: 100 });
    expect(getLoanRepaymentProgress(100000, -100, false)).toEqual({ ratio: 0, percent: 0 });
  });

  it('computes portfolio summary across borrowed, lent, overdue, and settled loans', () => {
    const loans: Loan[] = [
      makeLoan({
        id: 'b-active',
        direction: 'borrowed',
        principalPaise: 100000,
        dueDate: '2027-03-01',
      }),
      makeLoan({
        id: 'b-over',
        direction: 'borrowed',
        principalPaise: 50000,
        dueDate: '2026-12-01',
      }),
      makeLoan({ id: 'l-settled', direction: 'lent', principalPaise: 30000, isSettled: true }),
      makeLoan({ id: 'l-active', direction: 'lent', principalPaise: 40000, dueDate: '2027-02-01' }),
    ];
    const repayments: LoanRepayment[] = [
      {
        id: 'r-1',
        loanId: 'b-active',
        amountPaise: 20000,
        localDate: '2026-12-10',
        accountId: 'acc-1',
        note: null,
        createdAt: TS,
      },
      {
        id: 'r-2',
        loanId: 'l-settled',
        amountPaise: 30000,
        localDate: '2026-12-15',
        accountId: 'acc-1',
        note: null,
        createdAt: TS,
      },
    ];
    const summary = computeLoanPortfolioSummary(loans, repayments, [], '2026-12-30');
    expect(summary).toEqual({
      totalBorrowedPrincipalPaise: 150000,
      totalLentPrincipalPaise: 70000,
      borrowedOutstandingPaise: 130000,
      lentOutstandingPaise: 40000,
      borrowedCount: 2,
      lentCount: 2,
      activeBorrowedCount: 2,
      activeLentCount: 1,
      overdueBorrowedCount: 1,
      overdueLentCount: 0,
    });
  });

  it('formats durations and initials safely including invalid/empty edge cases', () => {
    expect(formatLoanDuration('2026-12-01', null)).toBeNull();
    expect(formatLoanDuration('2026-12-10', '2026-12-01')).toBeNull();
    expect(formatLoanDuration('2026-12-01', '2026-12-02')).toBe('1 day');
    expect(formatLoanDuration('2026-12-01', '2026-12-11')).toBe('10 days');
    expect(formatLoanDuration('2026-01-01', '2026-04-01')).toBe('3 months');
    expect(formatLoanDuration('2026-01-01', '2027-01-01')).toBe('1 year');
    expect(formatLoanDuration('2026-01-01', '2028-04-01')).toBe('2 yrs 3 mo');
    expect(formatLoanDuration('bad', '2027-01-01')).toBeNull();

    expect(getPersonInitials('')).toBe('?');
    expect(getPersonInitials('Alice')).toBe('AL');
    expect(getPersonInitials('Alice Smith')).toBe('AS');
    expect(getPersonInitials('  bob   jones  ')).toBe('BJ');
  });

  it('builds EMI summaries with projected instalments and handles missing schedule', () => {
    const loan = makeLoan();
    expect(buildLoanEmiSummary(loan, 100000, null, [], [], '2026-12-30')).toBeNull();

    const schedule: LoanEmiSchedule = {
      id: 'sch-1',
      loanId: 'l-1',
      amountPaise: 25000,
      frequency: 'monthly',
      startDate: '2026-12-01',
      nextDueDate: '2027-01-01',
      onDayNotification: true,
      advanceNotification: false,
      advanceDays: 3,
      isActive: true,
      generatedThrough: '2026-12-01',
      createdAt: TS,
      updatedAt: TS,
    };
    const entries = [
      makeEmiEntry({ id: 'emi-1', scheduledDate: '2026-12-01', amountPaise: 25000 }),
    ];
    const repayments: LoanRepayment[] = [
      {
        id: 'r-emi',
        loanId: 'l-1',
        amountPaise: 25000,
        localDate: '2026-12-01',
        accountId: 'acc-1',
        note: null,
        emiEntryId: 'emi-1',
        createdAt: TS,
      },
    ];
    const view = buildLoanEmiSummary(loan, 60000, schedule, entries, repayments, '2026-12-30');
    expect(view).not.toBeNull();
    expect(view!.paidCount).toBe(1);
    expect(view!.overdueCount).toBe(0);
    expect(view!.upcomingProjected).toHaveLength(3);
    expect(view!.upcomingProjected[2].amountPaise).toBe(10000);
    expect(view!.nextDueDate).toBe('2027-01-01');
  });

  it('builds descending loan timeline including creation, additional amount, repayment, EMI, and settlement', () => {
    const loan = makeLoan({ isSettled: true, updatedAt: '2026-12-25T12:00:00.000Z' });
    const accounts = new Map<string, Account>([
      [
        'acc-1',
        {
          id: 'acc-1',
          name: 'HDFC',
          type: 'bank',
          openingBalancePaise: 0,
          creditLimitPaise: null,
          isArchived: false,
          institutionCode: 'HDFC',
          institutionName: 'HDFC Bank',
          lastFourDigits: '1234',
          billingCycleClosingDay: null,
          paymentDueDay: null,
          advanceReminderEnabled: false,
          reminderDaysBefore: 3,
          dueDateReminderEnabled: false,
          createdAt: TS,
          updatedAt: TS,
        },
      ],
    ]);
    const activities: LoanActivity[] = [
      {
        id: 'act-1',
        loanId: 'l-1',
        kind: 'additional_amount',
        amountPaise: 10000,
        localDate: '2026-11-10',
        accountId: 'acc-1',
        note: 'Additional amount: Extra cash',
        createdAt: TS,
      },
    ];
    const repayments: LoanRepayment[] = [
      {
        id: 'r-1',
        loanId: 'l-1',
        amountPaise: 50000,
        localDate: '2026-11-20',
        accountId: 'acc-1',
        note: 'Bank',
        createdAt: TS,
      },
      {
        id: 'r-2',
        loanId: 'l-1',
        amountPaise: 60000,
        localDate: '2026-12-01',
        accountId: 'acc-1',
        note: null,
        emiEntryId: 'emi-1',
        createdAt: TS,
      },
    ];
    const timeline = buildLoanTimeline(loan, repayments, activities, accounts);
    expect(timeline.map((e) => e.kind)).toEqual([
      'settled',
      'emi_payment',
      'repayment',
      'additional_amount',
      'created',
    ]);
    expect(timeline.find((e) => e.kind === 'additional_amount')?.subtitle).toBe('Extra cash');
  });
});
