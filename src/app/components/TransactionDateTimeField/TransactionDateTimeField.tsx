import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { formatLocalTime12, parseLocalTime12 } from '../../../../domain/dates';
import type { Palette } from '../../../styles/makeStyles';
import { makeStyles } from '../../../styles/makeStyles';
import CalendarDateField from '../CalendarDateField/CalendarDateField';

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
  const [timeText, setTimeText] = useState(formatLocalTime12(time) || '12:00 AM');
  const [timeError, setTimeError] = useState(false);

  const commitTime = () => {
    try {
      const normalized = parseLocalTime12(timeText);
      setTimeError(false);
      setTimeText(formatLocalTime12(normalized));
      onTimeChange(normalized);
    } catch {
      setTimeError(true);
      setTimeText(formatLocalTime12(time) || '12:00 AM');
    }
  };

  return (
    <View>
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
        <View style={[styles.dateTimeTimeField, timeError && styles.dateTimeTimeFieldError]}>
          <MaterialCommunityIcons name="clock-outline" size={18} color={colors.accent} />
          <TextInput
            value={timeText}
            onChangeText={(value) => {
              setTimeError(false);
              setTimeText(value.toUpperCase());
            }}
            onBlur={commitTime}
            onSubmitEditing={commitTime}
            autoCapitalize="characters"
            accessibilityLabel="Transaction time"
            placeholder="02:30 PM"
            placeholderTextColor={colors.muted}
            style={styles.dateTimeTimeInput}
          />
        </View>
      </View>
      {timeError ? (
        <Text style={[styles.errorText, { marginTop: 6 }]}>
          Enter a valid 12-hour time such as 02:30 PM.
        </Text>
      ) : null}
    </View>
  );
}
