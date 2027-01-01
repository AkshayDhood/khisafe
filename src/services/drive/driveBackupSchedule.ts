/**
 * Calendar-based monthly schedule for Google Drive Automatic Backup.
 *
 * Fixed schedule: 1st day of every month at 8:30 AM in the device's local timezone.
 * Missed schedule policy: skipped occurrences are never caught up; the next scheduled
 * run is always the next first-of-month 8:30 AM occurrence strictly after `from`.
 */

export const AUTO_BACKUP_DAY_OF_MONTH = 1;
export const AUTO_BACKUP_HOUR = 8;
export const AUTO_BACKUP_MINUTE = 30;

export function nextMonthlyBackupDate(from: Date = new Date()): Date {
  const candidate = new Date(
    from.getFullYear(),
    from.getMonth(),
    AUTO_BACKUP_DAY_OF_MONTH,
    AUTO_BACKUP_HOUR,
    AUTO_BACKUP_MINUTE,
    0,
    0,
  );
  if (candidate.getTime() > from.getTime()) {
    return candidate;
  }
  return new Date(
    from.getFullYear(),
    from.getMonth() + 1,
    AUTO_BACKUP_DAY_OF_MONTH,
    AUTO_BACKUP_HOUR,
    AUTO_BACKUP_MINUTE,
    0,
    0,
  );
}

export function monthlyBackupPeriod(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function isBackupDue(nextScheduledAt: string | null, now: Date = new Date()): boolean {
  if (!nextScheduledAt) return false;
  const scheduledMs = Date.parse(nextScheduledAt);
  return Number.isFinite(scheduledMs) && scheduledMs <= now.getTime();
}
