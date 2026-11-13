import { describe, expect, it } from '@jest/globals';
import { DARK, LIGHT, makeStyles } from '../src/shared/theme/makeStyles';

describe('shared transaction date and time field layout', () => {
  it.each([LIGHT, DARK])(
    'allocates 60 percent to the calendar and 40 percent to the time control',
    (theme) => {
      const styles = makeStyles(theme);
      expect(styles.dateTimeDateField.flex).toBe(3);
      expect(styles.dateTimeTimeField.flex).toBe(2);
      expect(styles.dateTimeDateField.minWidth).toBe(0);
      expect(styles.dateTimeTimeField.minWidth).toBe(0);
      expect(styles.dateTimeTimeField.justifyContent).toBe('center');
      expect(styles.dateTimeTimeField.paddingHorizontal).toBe(10);
      expect(styles.timePickerIcon.marginRight).toBe(5);

      for (const screenWidth of [320, 360, 412]) {
        const rowWidth = screenWidth - 36;
        const availableWidth = rowWidth - 8;
        const dateWidth = (availableWidth * styles.dateTimeDateField.flex) / 5;
        const timeWidth = (availableWidth * styles.dateTimeTimeField.flex) / 5;
        expect(dateWidth / availableWidth).toBeCloseTo(0.6);
        expect(timeWidth / availableWidth).toBeCloseTo(0.4);
      }
    },
  );
});
