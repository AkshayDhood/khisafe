import { describe, expect, it } from '@jest/globals';
import { getNotificationRoute } from '../src/navigation/notificationRouting';

describe('notification routing', () => {
  it('routes bank SMS, recurring reminder, and loan due taps to their screens', () => {
    expect(getNotificationRoute({ type: 'bank_sms_transaction', id: 'pending-1' })).toEqual({
      pathname: '/pending-transactions',
      params: { id: 'pending-1' },
    });
    expect(getNotificationRoute({ type: 'bank_sms_transaction' })).toBe('/pending-transactions');
    expect(
      getNotificationRoute({ type: 'bank_sms_transaction', pendingSmsId: 'pending-2' }),
    ).toEqual({ pathname: '/pending-transactions', params: { id: 'pending-2' } });
    expect(getNotificationRoute({ reminderType: 'recurring_reminder' })).toBe(
      '/recurring-reminders',
    );
    expect(getNotificationRoute({ reminderType: 'loan_due' })).toBe('/loans');
    expect(
      getNotificationRoute({ reminderType: 'credit_card_bill_advance', accountId: 'card-1' }),
    ).toEqual({ pathname: '/account-details', params: { id: 'card-1' } });
    expect(
      getNotificationRoute({ reminderType: 'credit_card_bill_due', accountId: 'card-2' }),
    ).toEqual({ pathname: '/account-details', params: { id: 'card-2' } });
    expect(getNotificationRoute({ reminderType: 'credit_card_bill_due' })).toBe('/accounts');
    expect(
      getNotificationRoute({ reminderType: 'vault_reminder', reminderId: 'reminder-1' }),
    ).toEqual({ pathname: '/vault', params: { id: 'reminder-1' } });
    expect(getNotificationRoute({ type: 'bank_sms_transaction_added' })).toBe('/transactions');
  });

  it('ignores notifications without a supported destination', () => {
    expect(getNotificationRoute(null)).toBeNull();
    expect(getNotificationRoute({ type: 'other' })).toBeNull();
  });
});
