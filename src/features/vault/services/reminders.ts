import { parseLocalDate } from '../../../shared/utils/dates';
import { ValidationError } from '../../../shared/utils/validation';

export type VaultReminderStatus = 'upcoming' | 'overdue' | 'completed';

export function reminderDateTime(date: string, time: string): Date {
  const scheduled = parseLocalDate(date);
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new ValidationError('Enter a valid reminder time');
  scheduled.setHours(Number(match[1]), Number(match[2]), 0, 0);
  return scheduled;
}

export function reminderStatus(
  reminderDate: string,
  reminderTime: string,
  completedAt: string | null,
  now = new Date(),
): VaultReminderStatus {
  if (completedAt) return 'completed';
  return reminderDateTime(reminderDate, reminderTime).getTime() > now.getTime()
    ? 'upcoming'
    : 'overdue';
}

export function validateReminderAdvanceDays(days: number): number {
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    throw new ValidationError('Advance reminder days must be between 1 and 30');
  }
  return days;
}
