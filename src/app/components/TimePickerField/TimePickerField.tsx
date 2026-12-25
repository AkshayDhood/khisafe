import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { formatLocalTime12, parseLocalTime12 } from '../../../shared/utils/dates';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';

type TimePart = 'hour' | 'minute' | 'period';

export default function TimePickerField({
  value,
  onChange,
  colors,
  styles,
  compact = false,
}: {
  value: string;
  onChange: (value: string) => void;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  compact?: boolean;
}) {
  const [selecting, setSelecting] = useState<TimePart | null>(null);
  const formattedTime = formatLocalTime12(value) || '09:00 AM';
  const [, hourText, minuteText, period] = /^(\d{2}):(\d{2}) (AM|PM)$/.exec(formattedTime) ?? [];
  const hour = Number(hourText) || 9;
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
    onChange(
      parseLocalTime12(
        `${String(nextHour).padStart(2, '0')}:${String(nextMinute).padStart(2, '0')} ${nextPeriod}`,
      ),
    );
    setSelecting(null);
  };

  const textStyle = compact
    ? styles.timePickerValueText
    : [styles.timePickerValueText, { fontSize: 14 }];

  return (
    <>
      <View
        style={[
          styles.dateTimeTimeField,
          !compact && {
            flex: 0,
            justifyContent: 'flex-start',
            paddingHorizontal: 14,
            minHeight: 44,
            gap: 4,
          },
        ]}
      >
        <MaterialCommunityIcons
          name="clock-outline"
          size={compact ? 14 : 18}
          color={colors.accent}
          style={styles.timePickerIcon}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Select hour"
          style={styles.timePickerValue}
          onPress={() => setSelecting('hour')}
        >
          <Text style={textStyle}>{hour}</Text>
        </Pressable>
        <Text
          style={
            compact ? styles.timePickerSeparator : [styles.timePickerSeparator, { fontSize: 14 }]
          }
        >
          :
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Select minute"
          style={styles.timePickerValue}
          onPress={() => setSelecting('minute')}
        >
          <Text style={textStyle}>{String(minute).padStart(2, '0')}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Select AM or PM"
          style={styles.timePickerPeriod}
          onPress={() => setSelecting('period')}
        >
          <Text style={textStyle}>{meridiem}</Text>
          <MaterialCommunityIcons
            name="chevron-down"
            size={compact ? 12 : 16}
            color={colors.muted}
          />
        </Pressable>
      </View>
      <Modal
        visible={selecting !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelecting(null)}
      >
        <Pressable
          style={styles.calendarBackdrop}
          onPress={() => setSelecting(null)}
          accessibilityRole="button"
          accessibilityLabel="Close time picker"
        >
          <Pressable style={styles.timePickerCard} onPress={(e) => e.stopPropagation()}>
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
                    accessibilityLabel={option}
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
              style={styles.timePickerCancel}
              onPress={() => setSelecting(null)}
              accessibilityRole="button"
              accessibilityLabel="Cancel time picker"
            >
              <Text style={styles.timePickerCancelText}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}
