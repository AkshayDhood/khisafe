import { describe, expect, it } from '@jest/globals';
import {
  isBackupDue,
  monthlyBackupPeriod,
  nextMonthlyBackupDate,
  MONTHLY_BACKUP_WORK_INTERVAL_MINUTES,
  shouldResumePendingAutomaticBackup,
} from '../src/services/drive/driveBackupSchedule';
import { DEFAULT_DRIVE_BACKUP_METADATA } from '../src/services/drive/driveBackupState';

describe('Google Drive monthly backup schedule', () => {
  it('uses the first day of the next month in UTC after the configured monthly run', () => {
    expect(nextMonthlyBackupDate(new Date('2026-03-01T02:59:59.000Z')).toISOString()).toBe(
      '2026-03-01T03:00:00.000Z',
    );
    expect(nextMonthlyBackupDate(new Date('2026-03-01T03:00:00.000Z')).toISOString()).toBe(
      '2026-04-01T03:00:00.000Z',
    );
    expect(monthlyBackupPeriod(new Date('2026-03-01T03:00:00.000Z'))).toBe('2026-03');
  });

  it('marks a scheduled run due and rejects missing or invalid schedule dates', () => {
    const now = new Date('2026-04-01T03:00:00.000Z');
    expect(isBackupDue('2026-04-01T03:00:00.000Z', now)).toBe(true);
    expect(isBackupDue('2026-04-01T03:00:01.000Z', now)).toBe(false);
    expect(isBackupDue('2025-01-01T03:00:00.000Z', now)).toBe(true);
    expect(isBackupDue(null, now)).toBe(false);
    expect(isBackupDue('not-a-date', now)).toBe(false);
    expect(MONTHLY_BACKUP_WORK_INTERVAL_MINUTES).toBe(43_200);
  });

  it('rejects monthly days that cannot safely exist in every month', () => {
    expect(() => nextMonthlyBackupDate(new Date('2026-01-01T00:00:00.000Z'), 29)).toThrow(
      'Monthly backup day must be between 1 and 28.',
    );
  });

  it('keeps Vault-locked scheduled backups pending until unlock, then allows a retry', () => {
    const pending = {
      ...DEFAULT_DRIVE_BACKUP_METADATA,
      account: { id: 'google-user', email: 'user@example.com' },
      automaticBackupEnabled: true,
      pendingPeriod: '2026-04',
      status: 'vault_unlock_required' as const,
    };

    expect(shouldResumePendingAutomaticBackup(pending, false)).toBe(false);
    expect(shouldResumePendingAutomaticBackup(pending, true)).toBe(true);
    expect(shouldResumePendingAutomaticBackup({ ...pending, status: 'success' }, true)).toBe(false);
  });
});
