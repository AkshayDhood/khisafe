import type { RecurringTransaction } from '../../../shared/types/domain';

export function hasHomeRecurringReminders(recurring: RecurringTransaction[]): boolean {
  return recurring.length > 0;
}

export function getHomeRecurringReminderPreview(
  recurring: RecurringTransaction[],
): RecurringTransaction[] {
  return recurring.slice(0, 3);
}
