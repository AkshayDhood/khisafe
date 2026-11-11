export type NotificationRoute =
  | '/sms-review'
  | { pathname: '/sms-review'; params: { id: string } }
  | '/recurring-reminders'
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
    case 'recurring_reminder':
      return '/recurring-reminders';
    case 'loan_due':
      return '/loans';
    default:
      return null;
  }
}
