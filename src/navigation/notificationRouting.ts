type NotificationRoute =
  | '/pending-transactions'
  | { pathname: '/pending-transactions'; params: { id: string } }
  | '/transactions'
  | '/recurring-reminders'
  | '/rd-pending'
  | '/loans'
  | '/accounts'
  | { pathname: '/account-details'; params: { id: string } }
  | '/investments'
  | { pathname: '/investments'; params: { open: string } }
  | '/vault'
  | VaultReminderRoute;
type VaultReminderRoute = { pathname: '/vault'; params: { id: string } };

export function getNotificationRoute(
  data: Record<string, unknown> | null | undefined,
): NotificationRoute | null {
  const type = data?.notificationType ?? data?.reminderType ?? data?.type;
  switch (type) {
    case 'bank_sms_transaction': {
      const id = data?.id ?? data?.pendingTransactionId ?? data?.pendingSmsId;
      return typeof id === 'string'
        ? { pathname: '/pending-transactions', params: { id } }
        : '/pending-transactions';
    }
    case 'bank_sms_transaction_added':
      return '/transactions';
    case 'recurring_reminder':
      return '/recurring-reminders';
    case 'rd_instalment':
      return '/rd-pending';
    case 'loan_due':
    case 'loan_emi':
      return '/loans';
    case 'credit_card_bill_advance':
    case 'credit_card_bill_due': {
      const accountId = typeof data?.accountId === 'string' ? data.accountId : null;
      return accountId ? { pathname: '/account-details', params: { id: accountId } } : '/accounts';
    }
    case 'mf_sip': {
      const mfId = typeof data?.mfId === 'string' ? data.mfId : null;
      return mfId ? { pathname: '/investments', params: { open: `mf:${mfId}` } } : '/investments';
    }
    case 'birthday':
      return '/vault';
    case 'vault_reminder': {
      const reminderId = typeof data?.reminderId === 'string' ? data.reminderId : null;
      return reminderId ? { pathname: '/vault', params: { id: reminderId } } : '/vault';
    }
    default:
      return null;
  }
}
