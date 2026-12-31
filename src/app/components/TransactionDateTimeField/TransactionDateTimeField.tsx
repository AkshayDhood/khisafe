import { View } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import CalendarDateField from '../CalendarDateField/CalendarDateField';
import TimePickerField from '../TimePickerField/TimePickerField';

export default function TransactionDateTimeField({
  date,
  time,
  onDateChange,
  onTimeChange,
  colors,
  styles,
}: {
  date: string;
  time: string;
  onDateChange: (value: string) => void;
  onTimeChange: (value: string) => void;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.dateTimeFieldRow}>
      <View style={styles.dateTimeDateField}>
        <CalendarDateField
          value={date}
          onChange={onDateChange}
          label="Select date"
          allowClear={false}
          colors={colors}
          styles={styles}
        />
      </View>
      <TimePickerField
        value={time || '00:00'}
        onChange={onTimeChange}
        colors={colors}
        styles={styles}
        compact
      />
    </View>
  );
}
