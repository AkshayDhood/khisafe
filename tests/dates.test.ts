import { describe, expect, it } from '@jest/globals';
import { formatDisplayDate, parseDateInput, parseLocalDate, safeLocalDate } from '../domain/dates';

describe('transaction date input', () => {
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
});
