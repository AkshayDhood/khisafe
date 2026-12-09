import type { DriveBackupMetadata } from './driveBackupState';

export const MONTHLY_BACKUP_WORK_INTERVAL_MINUTES = 30 * 24 * 60;

export function nextMonthlyBackupDate(from: Date, dayOfMonth = 1): Date {
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) {
    throw new Error('Monthly backup day must be between 1 and 28.');
  }

  const currentMonthDate = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), dayOfMonth, 3, 0, 0, 0),
  );
  if (currentMonthDate.getTime() > from.getTime()) return currentMonthDate;

  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, dayOfMonth, 3, 0, 0, 0));
}

export function monthlyBackupPeriod(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function isBackupDue(nextScheduledAt: string | null, now: Date): boolean {
  return Boolean(nextScheduledAt && Date.parse(nextScheduledAt) <= now.getTime());
}

export function shouldResumePendingAutomaticBackup(
  metadata: DriveBackupMetadata,
  appUnlocked: boolean,
): boolean {
  return (
    appUnlocked &&
    metadata.automaticBackupEnabled &&
    Boolean(metadata.pendingPeriod) &&
    (metadata.status === 'pending' || metadata.status === 'vault_unlock_required')
  );
}
