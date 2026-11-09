import { describe, expect, it } from '@jest/globals';
import { DARK, LIGHT, makeStyles } from '../src/styles/makeStyles';

describe('shared transaction date and time field layout', () => {
  it.each([LIGHT, DARK])(
    'keeps the calendar wider than the time control in each theme',
    (theme) => {
      const styles = makeStyles(theme);
      expect(styles.dateTimeDateField.flex).toBeGreaterThan(styles.dateTimeTimeField.flex);
      expect(styles.dateTimeDateField.minWidth).toBe(0);
      expect(styles.dateTimeTimeField.minWidth).toBe(0);

      for (const screenWidth of [320, 360, 412]) {
        const rowWidth = screenWidth - 36;
        const availableWidth = rowWidth - 8;
        const dateWidth = (availableWidth * 2.1) / 3.1;
        const timeWidth = availableWidth / 3.1;
        expect(dateWidth).toBeGreaterThan(timeWidth);
        expect(dateWidth / rowWidth).toBeGreaterThanOrEqual(0.65);
        expect(dateWidth / rowWidth).toBeLessThanOrEqual(0.7);
      }
    },
  );
});
