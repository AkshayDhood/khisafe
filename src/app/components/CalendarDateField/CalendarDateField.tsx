import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import Button from '../../../shared/components/Button/Button';
import {
  formatDisplayDate,
  parseDateInput,
  safeLocalDate,
  toLocalDateString,
} from '../../../shared/utils/dates';

export default function CalendarDateField({
  value,
  onChange,
  label,
  allowClear = true,
  allowFuture = false,
  disabled = false,
  colors,
  styles,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  allowClear?: boolean;
  allowFuture?: boolean;
  disabled?: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
}) {
  const [visible, setVisible] = useState(false);
  const today = toLocalDateString();
  const selectedDate = (() => {
    try {
      return safeLocalDate(parseDateInput(value), today);
    } catch {
      return today;
    }
  })();
  const [month, setMonth] = useState(selectedDate.slice(0, 7));
  const [yearText, monthText] = month.split('-');
  const year = Number(yearText);
  const monthIndex = Number(monthText) - 1;
  const monthStart = new Date(year, monthIndex, 1);
  const offset = (monthStart.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const days = Array.from({ length: 42 }, (_, index) => {
    const day = index - offset + 1;
    return day > 0 && day <= daysInMonth ? day : null;
  });

  return (
    <>
      <View style={styles.datePickerField}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ disabled }}
          disabled={disabled}
          style={[styles.datePickerButton, disabled && { opacity: 0.6 }]}
          onPress={() => {
            setMonth(selectedDate.slice(0, 7));
            setVisible(true);
          }}
        >
          <MaterialCommunityIcons name="calendar-month-outline" size={18} color={colors.accent} />
          <Text numberOfLines={1} style={styles.datePickerText}>
            {value || label}
          </Text>
        </Pressable>
        {allowClear && value && !disabled ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear date"
            style={styles.dateClearButton}
            onPress={() => onChange('')}
          >
            <MaterialCommunityIcons name="close" size={18} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        onRequestClose={() => setVisible(false)}
      >
        <View style={styles.calendarBackdrop}>
          <View style={styles.calendarCard}>
            <View style={styles.rowBetween}>
              <Pressable
                style={styles.iconButton}
                accessibilityLabel="Previous month"
                onPress={() =>
                  setMonth(toLocalDateString(new Date(year, monthIndex - 1, 1)).slice(0, 7))
                }
              >
                <MaterialCommunityIcons name="chevron-left" size={24} color={colors.text} />
              </Pressable>
              <Text style={styles.rowTitle}>
                {new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(
                  monthStart,
                )}
              </Text>
              <Pressable
                style={styles.iconButton}
                accessibilityLabel="Next month"
                disabled={!allowFuture && month >= today.slice(0, 7)}
                onPress={() => {
                  if (allowFuture || month < today.slice(0, 7)) {
                    setMonth(toLocalDateString(new Date(year, monthIndex + 1, 1)).slice(0, 7));
                  }
                }}
              >
                <MaterialCommunityIcons name="chevron-right" size={24} color={colors.text} />
              </Pressable>
            </View>
            <View style={styles.calendarGrid}>
              {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => (
                <Text key={`${day}-${index}`} style={styles.calendarWeekday}>
                  {day}
                </Text>
              ))}
              {days.map((day, index) => {
                if (day === null)
                  return <View key={`empty-${index}`} style={styles.calendarDayCell} />;
                const date = toLocalDateString(new Date(year, monthIndex, day));
                const selected = date === selectedDate;
                const future = date > today;
                return (
                  <Pressable
                    key={date}
                    accessibilityRole="button"
                    accessibilityLabel={formatDisplayDate(date)}
                    accessibilityState={{ selected, disabled: !allowFuture && future }}
                    disabled={!allowFuture && future}
                    style={[
                      styles.calendarDayCell,
                      selected && styles.calendarSelectedDay,
                      date === today && !selected && styles.calendarTodayDay,
                      !allowFuture && future && { opacity: 0.35 },
                    ]}
                    onPress={() => {
                      onChange(formatDisplayDate(date));
                      setVisible(false);
                    }}
                  >
                    <Text
                      style={[styles.calendarDayText, selected && styles.calendarSelectedDayText]}
                    >
                      {day}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Button
              label="Cancel"
              secondary
              onPress={() => setVisible(false)}
              styles={styles}
              colors={colors}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}
