import { describe, expect, it } from '@jest/globals';
import {
  AUTO_BACKUP_DAY_OF_MONTH,
  AUTO_BACKUP_HOUR,
  AUTO_BACKUP_MINUTE,
  isBackupDue,
  monthlyBackupPeriod,
  nextMonthlyBackupDate,
} from '../src/services/drive/driveBackupSchedule';

describe('Google Drive monthly backup schedule (local timezone)', () => {
  it('uses the 1st of the month at 8:30 AM local time', () => {
    expect(AUTO_BACKUP_DAY_OF_MONTH).toBe(1);
    expect(AUTO_BACKUP_HOUR).toBe(8);
    expect(AUTO_BACKUP_MINUTE).toBe(30);

    const before = new Date(2026, 2, 1, 8, 29, 59, 0);
    const sameMonth = nextMonthlyBackupDate(before);
    expect(sameMonth.getFullYear()).toBe(2026);
    expect(sameMonth.getMonth()).toBe(2);
    expect(sameMonth.getDate()).toBe(1);
    expect(sameMonth.getHours()).toBe(8);
    expect(sameMonth.getMinutes()).toBe(30);

    const atSchedule = new Date(2026, 2, 1, 8, 30, 0, 0);
    const nextMonth = nextMonthlyBackupDate(atSchedule);
    expect(nextMonth.getFullYear()).toBe(2026);
    expect(nextMonth.getMonth()).toBe(3);
    expect(nextMonth.getDate()).toBe(1);
    expect(nextMonth.getHours()).toBe(8);
    expect(nextMonth.getMinutes()).toBe(30);
  });

  it('handles year rollover and February/leap years', () => {
    const dec = new Date(2027, 11, 15, 10, 0, 0, 0);
    const jan = nextMonthlyBackupDate(dec);
    expect(jan.getFullYear()).toBe(2028);
    expect(jan.getMonth()).toBe(0);
    expect(jan.getDate()).toBe(1);

    const leapFeb = new Date(2028, 1, 29, 12, 0, 0, 0);
    const mar = nextMonthlyBackupDate(leapFeb);
    expect(mar.getFullYear()).toBe(2028);
    expect(mar.getMonth()).toBe(2);
    expect(mar.getDate()).toBe(1);
  });

  it('formats monthlyBackupPeriod in local YYYY-MM', () => {
    expect(monthlyBackupPeriod(new Date(2026, 0, 1, 8, 30, 0, 0))).toBe('2026-01');
    expect(monthlyBackupPeriod(new Date(2026, 11, 31, 23, 59, 0, 0))).toBe('2026-12');
  });

  it('evaluates isBackupDue safely for valid, null, and invalid dates', () => {
    const now = new Date('2026-04-01T08:30:00.000Z');
    expect(isBackupDue('2026-04-01T08:30:00.000Z', now)).toBe(true);
    expect(isBackupDue('2026-04-01T08:30:01.000Z', now)).toBe(false);
    expect(isBackupDue(null, now)).toBe(false);
    expect(isBackupDue('not-a-date', now)).toBe(false);
  });
});
