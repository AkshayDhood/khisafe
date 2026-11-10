import { describe, expect, it } from '@jest/globals';
import {
  formatDisplayDate,
  formatLocalTime12,
  isFutureLocalDate,
  parseDateInput,
  parseLocalDate,
  parseLocalTime12,
  safeLocalDate,
  transactionDatetime,
} from '../src/shared/utils/dates';

describe('transaction date input', () => {
  it('centralizes future local-date checks without timezone conversion', () => {
    expect(isFutureLocalDate('2026-11-07', '2026-11-07')).toBe(false);
    expect(isFutureLocalDate('2026-11-06', '2026-11-07')).toBe(false);
    expect(isFutureLocalDate('2026-11-08', '2026-11-07')).toBe(true);
    expect(isFutureLocalDate('2028-02-29', '2028-02-28')).toBe(true);
    expect(isFutureLocalDate('2027-01-01', '2026-12-31')).toBe(true);
  });

  it.each([
    ['29 Sep 2026', '2026-09-29'],
    ['29-Sep-2026', '2026-09-29'],
    ['29 September 2026', '2026-09-29'],
    ['29-09-2026', '2026-09-29'],
    ['29 09 2026', '2026-09-29'],
    ['29/09/26', '2026-09-29'],
    ['2026-09-29', '2026-09-29'],
  ])('parses %s to local ISO date', (input, expected) => {
    expect(parseDateInput(input)).toBe(expected);
  });

  it('round-trips an unchanged system display date and falls back for invalid SMS dates', () => {
    expect(parseDateInput(formatDisplayDate('2026-09-29'))).toBe('2026-09-29');
    expect(safeLocalDate('not-a-date', '2026-09-29')).toBe('2026-09-29');
    expect(() => parseLocalDate('2026-02-29')).toThrow('Invalid local date');
    expect(() => parseDateInput('31 02 2026')).toThrow('Invalid local date');
  });

  it('combines local date and 12-hour time into a canonical sortable datetime', () => {
    expect(parseLocalTime12('12:30 AM')).toBe('00:30');
    expect(parseLocalTime12('02:30 PM')).toBe('14:30');
    expect(formatLocalTime12('00:05')).toBe('12:05 AM');
    expect(formatLocalTime12('23:59')).toBe('11:59 PM');
    expect(transactionDatetime('2026-11-06', '14:30')).toBe('2026-11-06T14:30:00');
    expect(() => parseLocalTime12('13:30 PM')).toThrow();
    expect(() => parseLocalTime12('11:70 AM')).toThrow();
  });
});
