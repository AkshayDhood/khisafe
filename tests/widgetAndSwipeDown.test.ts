import { describe, expect, it } from '@jest/globals';
import { shouldOpenWidgetAdd } from '../src/navigation/routeState';
import { visibleLoanHistory } from '../src/features/loans/services/loanHistory';
import {
  shouldDismissSheet,
  shouldStartSheetSwipe,
} from '../src/app/components/FormSheet/useSheetSwipe';

describe('widget transaction request', () => {
  it('only opens once on the focused, unlocked widget screen after data loads', () => {
    expect(shouldOpenWidgetAdd(false, true, true, false, false)).toBe(false);
    expect(shouldOpenWidgetAdd(true, false, true, false, false)).toBe(false);
    expect(shouldOpenWidgetAdd(true, true, false, false, false)).toBe(false);
    expect(shouldOpenWidgetAdd(true, true, true, true, false)).toBe(false);
    expect(shouldOpenWidgetAdd(true, true, true, false, false)).toBe(true);
    expect(shouldOpenWidgetAdd(true, true, true, false, true)).toBe(false);
  });
});

describe('loan history display', () => {
  it('limits each history without changing its order or stored records', () => {
    const records = [{ id: 3 }, { id: 2 }, { id: 1 }];
    expect(visibleLoanHistory(records, false)).toEqual(records.slice(0, 2));
    expect(visibleLoanHistory(records, true)).toEqual(records);
    expect(records).toHaveLength(3);
    expect(visibleLoanHistory(records.slice(0, 1), false)).toEqual([records[0]]);
  });
});

describe('sheet swipe thresholds', () => {
  it('ignores horizontal or small movements and dismisses intentional downward swipes', () => {
    expect(shouldStartSheetSwipe(20, 15)).toBe(false);
    expect(shouldStartSheetSwipe(0, -50)).toBe(false);
    expect(shouldStartSheetSwipe(3, 13)).toBe(true);
    expect(shouldDismissSheet(34, 3)).toBe(false);
    expect(shouldDismissSheet(35, 1)).toBe(true);
    expect(shouldDismissSheet(79, 0.1)).toBe(false);
    expect(shouldDismissSheet(80, 0.1)).toBe(true);
  });
});
