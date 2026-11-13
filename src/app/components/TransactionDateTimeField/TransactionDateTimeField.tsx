import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { formatLocalTime12, parseLocalTime12 } from '../../../shared/utils/dates';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import CalendarDateField from '../CalendarDateField/CalendarDateField';

type TimePart = 'hour' | 'minute' | 'period';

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
  const [selecting, setSelecting] = useState<TimePart | null>(null);
  const formattedTime = formatLocalTime12(time) || '12:00 AM';
  const [, hourText, minuteText, period] = /^(\d{2}):(\d{2}) (AM|PM)$/.exec(formattedTime) ?? [];
  const hour = Number(hourText) || 12;
  const minute = Number(minuteText) || 0;
  const meridiem = period === 'PM' ? 'PM' : 'AM';
  const options =
    selecting === 'hour'
      ? Array.from({ length: 12 }, (_, index) => String(index + 1))
      : selecting === 'minute'
        ? Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'))
        : ['AM', 'PM'];

  const updateTime = (nextValue: string) => {
    const nextHour = selecting === 'hour' ? Number(nextValue) : hour;
    const nextMinute = selecting === 'minute' ? Number(nextValue) : minute;
    const nextPeriod = selecting === 'period' ? nextValue : meridiem;
    onTimeChange(
      parseLocalTime12(
        `${String(nextHour).padStart(2, '0')}:${String(nextMinute).padStart(2, '0')} ${nextPeriod}`,
      ),
    );
    setSelecting(null);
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
        <View style={styles.dateTimeTimeField}>
          <MaterialCommunityIcons
            name="clock-outline"
            size={14}
            color={colors.accent}
            style={styles.timePickerIcon}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Select hour"
            style={styles.timePickerValue}
            onPress={() => setSelecting('hour')}
          >
            <Text style={styles.timePickerValueText}>{hour}</Text>
          </Pressable>
          <Text style={styles.timePickerSeparator}>:</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Select minute"
            style={styles.timePickerValue}
            onPress={() => setSelecting('minute')}
          >
            <Text style={styles.timePickerValueText}>{String(minute).padStart(2, '0')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Select AM or PM"
            style={styles.timePickerPeriod}
            onPress={() => setSelecting('period')}
          >
            <Text style={styles.timePickerValueText}>{meridiem}</Text>
            <MaterialCommunityIcons name="chevron-down" size={12} color={colors.muted} />
          </Pressable>
        </View>
      </View>
      <Modal
        visible={selecting !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelecting(null)}
      >
        <View style={styles.calendarBackdrop}>
          <View style={styles.timePickerCard}>
            <Text style={styles.rowTitle}>
              {selecting === 'hour'
                ? 'Select hour'
                : selecting === 'minute'
                  ? 'Select minute'
                  : 'Select AM or PM'}
            </Text>
            <ScrollView style={styles.timePickerOptionList} keyboardShouldPersistTaps="handled">
              {options.map((option) => {
                const selected =
                  (selecting === 'hour' && Number(option) === hour) ||
                  (selecting === 'minute' && Number(option) === minute) ||
                  (selecting === 'period' && option === meridiem);
                return (
                  <Pressable
                    key={option}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    style={[styles.timePickerOption, selected && styles.timePickerOptionSelected]}
                    onPress={() => updateTime(option)}
                  >
                    <Text
                      style={[
                        styles.timePickerOptionText,
                        selected && styles.timePickerOptionSelectedText,
                      ]}
                    >
                      {option}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              style={styles.timePickerCancel}
              onPress={() => setSelecting(null)}
            >
              <Text style={styles.timePickerCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}
