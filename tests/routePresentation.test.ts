import { describe, expect, it } from '@jest/globals';
import { getAppPagePresentation } from '../src/navigation/routeState';

describe('app page presentation', () => {
  it('preserves widget, detail, and tab presentation labels', () => {
    expect(
      getAppPagePresentation({
        tab: 'home',
        isWidgetAddRoute: true,
        showTransactions: false,
        showAccountDetails: false,
        showLoansDetails: false,
        showPendingTransactions: false,
        showRecurringReminders: false,
        showRdPending: false,
        showInvestmentActivity: false,
      }),
    ).toEqual({ title: 'Add transaction', eyebrow: 'PREFERENCES' });

    expect(
      getAppPagePresentation({
        tab: 'investments',
        isWidgetAddRoute: false,
        showTransactions: false,
        showAccountDetails: false,
        showLoansDetails: false,
        showPendingTransactions: false,
        showRecurringReminders: false,
        showRdPending: true,
        showInvestmentActivity: false,
      }),
    ).toEqual({ title: 'Pending installments', eyebrow: 'WEALTH & GROWTH' });
  });
});
