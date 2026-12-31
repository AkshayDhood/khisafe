import { describe, expect, it } from '@jest/globals';
import {
  calculateAverageMonthlySavings,
  calculateSavingsRate,
  computeDeltaPercent,
  isValidReportCustomRange,
} from '../src/features/reports/utils/reportPresentation';

describe('report presentation helpers', () => {
  it('preserves delta percentage rounding and zero-base behavior', () => {
    expect(computeDeltaPercent(125, 100)).toBe(25);
    expect(computeDeltaPercent(33, 100)).toBe(-67);
    expect(computeDeltaPercent(100, 0)).toBeNull();
  });

  it('preserves custom range validation', () => {
    expect(isValidReportCustomRange('01 Jan 2026', '31 Jan 2026', '2026-12-30')).toBe(true);
    expect(isValidReportCustomRange('31 Jan 2026', '01 Jan 2026', '2026-12-30')).toBe(false);
    expect(isValidReportCustomRange('01 Jan 2027', '31 Jan 2027', '2026-12-30')).toBe(false);
  });

  it('preserves savings-rate and average-month calculations', () => {
    expect(calculateSavingsRate(1000, 750)).toBe(25);
    expect(calculateSavingsRate(0, 100)).toBeNull();
    expect(
      calculateAverageMonthlySavings([
        {
          label: 'Jan',
          start: '2026-01-01',
          end: '2026-01-31',
          incomePaise: 0,
          expensePaise: 0,
          netPaise: 0,
        },
        {
          label: 'Feb',
          start: '2026-02-01',
          end: '2026-02-28',
          incomePaise: 1000,
          expensePaise: 600,
          netPaise: 400,
        },
        {
          label: 'Mar',
          start: '2026-03-01',
          end: '2026-03-31',
          incomePaise: 800,
          expensePaise: 500,
          netPaise: 300,
        },
      ]),
    ).toBe(350);
  });
});
