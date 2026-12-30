import { describe, expect, it } from '@jest/globals';
import {
  collectUniqueRecordIds,
  isValidLocalDate,
  isValidOptionalLocalDate,
} from '../src/services/backup/backupValidation';
import { isValidBackfillDeviceSettingValue } from '../src/services/backup/backupSettings';
import { ValidationError } from '../src/shared/utils/validation';

describe('backup validation primitives', () => {
  it('collects unique record IDs and rejects duplicates', () => {
    expect([...collectUniqueRecordIds([{ id: 'a' }, { id: 'b' }], 'account')]).toEqual(['a', 'b']);
    expect(() => collectUniqueRecordIds([{ id: 'a' }, { id: 'a' }], 'account')).toThrow(
      ValidationError,
    );
  });

  it('validates local and optional local dates', () => {
    expect(isValidLocalDate('2026-12-30')).toBe(true);
    expect(isValidLocalDate('2026-02-30')).toBe(false);
    expect(isValidOptionalLocalDate(null)).toBe(true);
    expect(isValidOptionalLocalDate('2026-12-30')).toBe(true);
  });

  it('preserves backup setting backfill rules', () => {
    expect(isValidBackfillDeviceSettingValue('theme_mode', 'dark', new Set(), new Set())).toBe(
      true,
    );
    expect(
      isValidBackfillDeviceSettingValue('notification_time', '18:30', new Set(), new Set()),
    ).toBe(true);
    expect(
      isValidBackfillDeviceSettingValue(
        'default_account_id',
        'account-1',
        new Set(['account-1']),
        new Set(),
      ),
    ).toBe(true);
  });
});
