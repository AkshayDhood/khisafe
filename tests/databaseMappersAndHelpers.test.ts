import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { NativeModules, Platform } from 'react-native';
import {
  mapAccount,
  mapBudget,
  mapCategory,
  mapFixedDeposit,
  mapInvestmentActivity,
  mapLoan,
  mapLoanActivity,
  mapLoanEmiEntry,
  mapLoanEmiSchedule,
  mapMutualFund,
  mapMutualFundPending,
  mapMutualFundSchedule,
  mapMutualFundTransaction,
  mapMutualFundValuation,
  mapRecurring,
  mapRecurringDeposit,
  mapRecurringDepositPending,
  mapRecurringDepositTransaction,
  mapRepayment,
  mapTransaction,
} from '../src/core/database/mappers';
import { refreshWidgetAfterCommit } from '../src/core/database/repositories/widgetRefresh';
import {
  isPendingTransactionReady,
  pendingTransactionCount,
  pendingTransactionsChanged,
  resolvePendingRefundCategoryId,
  resolvePendingTransactionTarget,
  shouldBlockForLoading,
} from '../src/features/pending-transactions/utils/pendingTransactionNavigation';
import { subscribeToPendingSmsChanges } from '../src/services/pendingSmsEvents';

const TS = '2026-12-30T10:00:00.000Z';

describe('database row mappers', () => {
  it('maps core account, category, transaction, budget, and recurring rows cleanly', () => {
    expect(
      mapAccount({
        id: 'a1',
        name: 'HDFC',
        type: 'bank',
        opening_balance_paise: 1000,
        credit_limit_paise: null,
        is_archived: 1,
        institution_code: 'HDFC',
        institution_name: 'HDFC Bank',
        last_four_digits: '1234',
        billing_cycle_closing_day: null,
        payment_due_day: null,
        advance_reminder_enabled: 1,
        reminder_days_before: 3,
        due_date_reminder_enabled: 0,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({
      id: 'a1',
      openingBalancePaise: 1000,
      isArchived: true,
      advanceReminderEnabled: true,
      dueDateReminderEnabled: false,
      lastFourDigits: '1234',
    });

    expect(
      mapCategory({
        id: 'c1',
        name: 'Food',
        kind: 'expense',
        icon: 'fast-food',
        color: '#fff',
        is_archived: 0,
        sort_order: 2,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ id: 'c1', isArchived: false, sortOrder: 2 });

    expect(
      mapTransaction({
        id: 't1',
        type: 'expense',
        amount_paise: 5000,
        category_id: 'c1',
        account_id: 'a1',
        counterparty_account_id: null,
        payment_method: 'upi',
        local_date: '2026-12-30',
        local_time: '12:00',
        note: 'lunch',
        merchant: 'Cafe',
        linked_transaction_id: null,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ amountPaise: 5000, localTime: '12:00', transactionDatetime: null });

    expect(
      mapBudget({
        id: 'b1',
        category_id: 'c1',
        year_month: '2026-12',
        amount_paise: 9000,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ categoryId: 'c1', yearMonth: '2026-12', amountPaise: 9000 });

    expect(
      mapRecurring({
        id: 'r1',
        type: 'expense',
        amount_paise: 1000,
        category_id: 'c1',
        account_id: 'a1',
        payment_method: 'upi',
        frequency: 'monthly',
        next_due_date: '2027-01-01',
        notes: null,
        is_active: 1,
        last_notified_date: null,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ isActive: true, nextDueDate: '2027-01-01' });
  });

  it('maps loan, FD, RD, activity, and mutual fund rows with boolean and nested coercions', () => {
    expect(
      mapLoan({
        id: 'l1',
        direction: 'lent',
        person_name: 'Alex',
        principal_paise: 50000,
        local_date: '2026-12-01',
        due_date: null,
        account_id: 'a1',
        notes: null,
        is_settled: 1,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ personName: 'Alex', isSettled: true });

    expect(
      mapRepayment({
        id: 'rp1',
        loan_id: 'l1',
        amount_paise: 1000,
        local_date: '2026-12-10',
        account_id: 'a1',
        note: null,
        created_at: TS,
      }),
    ).toMatchObject({ loanId: 'l1', emiEntryId: null });

    expect(
      mapLoanActivity({
        id: 'la1',
        loan_id: 'l1',
        kind: 'additional_amount',
        amount_paise: 2000,
        local_date: '2026-12-12',
        account_id: null,
        note: null,
        created_at: TS,
      }),
    ).toMatchObject({ kind: 'additional_amount', amountPaise: 2000 });

    expect(
      mapLoanEmiSchedule({
        id: 'es1',
        loan_id: 'l1',
        amount_paise: 5000,
        frequency: 'monthly',
        start_date: '2026-12-01',
        next_due_date: '2027-01-01',
        on_day_notification: 1,
        advance_notification: 0,
        advance_days: 3,
        is_active: 1,
        generated_through: null,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ onDayNotification: true, advanceNotification: false, isActive: true });

    expect(
      mapLoanEmiEntry({
        id: 'ee1',
        loan_id: 'l1',
        schedule_id: 'es1',
        stable_key: 'k1',
        scheduled_date: '2027-01-01',
        amount_paise: 5000,
        instalment_count: 1,
        period_start_date: '2026-12-01',
        period_end_date: '2027-01-01',
        is_consolidated: 0,
        created_at: TS,
      }),
    ).toMatchObject({ isConsolidated: false, instalmentCount: 1 });

    expect(
      mapFixedDeposit({
        id: 'fd1',
        bank_name: 'SBI',
        principal_paise: 100000,
        interest_rate: 7.1,
        start_date: '2026-01-01',
        tenure_years: 1,
        tenure_months: 2,
        tenure_days: 3,
        maturity_date: '2027-03-04',
        payout_type: 'cumulative',
        compounding_frequency: 'quarterly',
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ tenure: { years: 1, months: 2, days: 3 }, closureDate: null });

    expect(
      mapRecurringDeposit({
        id: 'rd1',
        bank_name: 'HDFC',
        instalment_paise: 5000,
        instalment_frequency: 'monthly',
        interest_rate: 6.5,
        start_date: '2026-01-01',
        tenure_years: 2,
        tenure_months: 0,
        tenure_days: 0,
        maturity_date: '2028-01-01',
        compounding_frequency: 'quarterly',
        notifications_enabled: 1,
        closure_date: null,
        schedule_generated_through: null,
        notes: null,
        is_paused: 0,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({
      notificationsEnabled: true,
      isPaused: false,
      tenure: { years: 2, months: 0, days: 0 },
    });

    expect(
      mapRecurringDepositTransaction({
        id: 'rdt1',
        rd_id: 'rd1',
        amount_paise: 5000,
        local_date: '2026-02-01',
        scheduled_date: '2026-02-01',
        created_at: TS,
      }),
    ).toMatchObject({ rdId: 'rd1', amountPaise: 5000 });

    expect(
      mapRecurringDepositPending({
        id: 'rdp1',
        rd_id: 'rd1',
        scheduled_date: '2026-03-01',
        amount_paise: 5000,
        created_at: TS,
      }),
    ).toMatchObject({ rdId: 'rd1', scheduledDate: '2026-03-01' });

    expect(
      mapInvestmentActivity({
        id: 'ia1',
        module: 'fd',
        investment_id: 'fd1',
        ref_id: null,
        action: 'created',
        title: 'Created FD',
        amount_paise: 100000,
        activity_date: '2026-01-01',
        created_at: TS,
      }),
    ).toMatchObject({ module: 'fd', action: 'created' });

    expect(
      mapMutualFund({
        id: 'mf1',
        name: 'Index Fund',
        category: 'index_fund',
        investment_type: 'sip',
        start_date: '2026-01-01',
        initial_amount_paise: 10000,
        current_value_paise: 12000,
        valuation_date: '2026-12-01',
        notes: null,
        status: 'active',
        closure_date: null,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ investmentType: 'sip', currentValuePaise: 12000 });

    expect(
      mapMutualFundTransaction({
        id: 'mft1',
        mf_id: 'mf1',
        amount_paise: 10000,
        transaction_date: '2026-01-01',
        transaction_type: 'sip',
        notes: null,
        source: null,
        historical_installment_count: null,
        historical_period_start: null,
        historical_period_end: null,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ mfId: 'mf1', transactionType: 'sip' });

    expect(
      mapMutualFundSchedule({
        id: 'mfs1',
        mf_id: 'mf1',
        amount_paise: 10000,
        frequency: 'monthly',
        start_date: '2026-01-01',
        end_date: null,
        next_due_date: '2027-01-01',
        status: 'active',
        reminder_enabled: 1,
        schedule_generated_through: null,
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ reminderEnabled: true });

    expect(
      mapMutualFundPending({
        id: 'mfp1',
        mf_id: 'mf1',
        recurring_schedule_id: 'mfs1',
        amount_paise: 10000,
        scheduled_date: '2027-01-01',
        status: 'pending',
        created_at: TS,
        updated_at: TS,
      }),
    ).toMatchObject({ recurringScheduleId: 'mfs1', status: 'pending' });

    expect(
      mapMutualFundValuation({
        id: 'mfv1',
        mf_id: 'mf1',
        current_value_paise: 12000,
        total_invested_paise: 10000,
        valuation_date: '2026-12-01',
        created_at: TS,
      }),
    ).toMatchObject({ currentValuePaise: 12000, totalInvestedPaise: 10000 });
  });
});

describe('widgetRefresh and pendingSmsEvents', () => {
  const originalWidget = NativeModules.WidgetModule;
  const originalOs = Platform.OS;

  afterEach(() => {
    NativeModules.WidgetModule = originalWidget;
    Platform.OS = originalOs;
  });

  it('treats widget refresh as best-effort across missing module, sync throw, and rejected promise', async () => {
    NativeModules.WidgetModule = undefined;
    expect(() => refreshWidgetAfterCommit()).not.toThrow();

    NativeModules.WidgetModule = {
      refreshWidget: () => {
        throw new Error('sync boom');
      },
    };
    expect(() => refreshWidgetAfterCommit()).not.toThrow();

    const rejected = jest.fn(async () => {
      throw new Error('async boom');
    });
    NativeModules.WidgetModule = { refreshWidget: rejected };
    expect(() => refreshWidgetAfterCommit()).not.toThrow();
    await Promise.resolve();
    expect(rejected).toHaveBeenCalledTimes(1);
  });

  it('returns a no-op subscription on non-Android platforms', () => {
    Platform.OS = 'ios';
    const sub = subscribeToPendingSmsChanges(() => undefined);
    expect(() => sub.remove()).not.toThrow();
  });
});

describe('pendingTransactionNavigation helpers', () => {
  it('resolves valid expense refund categories and detects pending readiness', () => {
    const categories = [
      { id: 'exp-1', kind: 'expense', isArchived: false },
      { id: 'exp-arch', kind: 'expense', isArchived: true },
      { id: 'inc-1', kind: 'income', isArchived: false },
    ];
    expect(resolvePendingRefundCategoryId('exp-1', categories)).toBe('exp-1');
    expect(resolvePendingRefundCategoryId('exp-arch', categories)).toBeNull();
    expect(resolvePendingRefundCategoryId('inc-1', categories)).toBeNull();
    expect(resolvePendingRefundCategoryId(null, categories)).toBeNull();

    expect(
      isPendingTransactionReady({
        type: 'expense',
        accountId: 'a1',
        categoryId: 'exp-1',
        paymentMethod: 'upi',
        linkedTransactionId: null,
        counterpartyAccountId: null,
      }),
    ).toBe(true);
    expect(
      isPendingTransactionReady({
        type: 'expense',
        accountId: 'a1',
        categoryId: null,
        paymentMethod: 'upi',
        linkedTransactionId: null,
        counterpartyAccountId: null,
      }),
    ).toBe(false);
    expect(
      isPendingTransactionReady({
        type: 'refund',
        accountId: 'a1',
        categoryId: null,
        paymentMethod: 'upi',
        linkedTransactionId: 'tx-1',
        counterpartyAccountId: null,
      }),
    ).toBe(true);
    expect(
      isPendingTransactionReady({
        type: 'transfer',
        accountId: 'a1',
        categoryId: null,
        paymentMethod: null,
        linkedTransactionId: null,
        counterpartyAccountId: null,
      }),
    ).toBe(false);
  });

  it('detects list changes, target resolution, count, and loading gate', () => {
    const a = [{ id: '1', updatedAt: TS }];
    const b = [{ id: '1', updatedAt: '2026-12-30T11:00:00.000Z' }];
    expect(pendingTransactionCount(a)).toBe(1);
    expect(pendingTransactionsChanged(a, [{ id: '1', updatedAt: TS }])).toBe(false);
    expect(pendingTransactionsChanged(a, b)).toBe(true);
    expect(resolvePendingTransactionTarget(a, ['1', '2'])).toEqual(a[0]);
    expect(resolvePendingTransactionTarget(a, 'missing')).toBeNull();
    expect(shouldBlockForLoading(true, false)).toBe(true);
    expect(shouldBlockForLoading(true, true)).toBe(false);
  });
});
