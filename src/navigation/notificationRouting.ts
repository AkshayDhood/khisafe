export type NotificationRoute =
  | '/sms-review'
  | { pathname: '/sms-review'; params: { id: string } }
  | '/transactions'
  | '/recurring-reminders'
  | '/rd-pending'
  | '/loans';

export function getNotificationRoute(
  data: Record<string, unknown> | null | undefined,
): NotificationRoute | null {
  const type = data?.notificationType ?? data?.reminderType ?? data?.type;
  switch (type) {
    case 'bank_sms_transaction': {
      const id = data?.id ?? data?.pendingSmsId;
      return typeof id === 'string' ? { pathname: '/sms-review', params: { id } } : '/sms-review';
    }
    case 'bank_sms_transaction_added':
      return '/transactions';
    case 'recurring_reminder':
      return '/recurring-reminders';
    case 'rd_instalment':
      return '/rd-pending';
    case 'loan_due':
      return '/loans';
    default:
      return null;
  }
}
