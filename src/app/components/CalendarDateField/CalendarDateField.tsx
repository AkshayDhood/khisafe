import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import type { makeStyles, Palette } from '../../../shared/theme/makeStyles';
import {
  formatDisplayDate,
  parseDateInput,
  safeLocalDate,
  toLocalDateString,
} from '../../../shared/utils/dates';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export default function CalendarDateField({
  value,
  onChange,
  label,
  allowClear = true,
  allowFuture = false,
  minDate,
  disabled = false,
  colors,
  styles,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  allowClear?: boolean;
  allowFuture?: boolean;
  minDate?: string;
  disabled?: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
}) {
  const [visible, setVisible] = useState(false);
  const [viewMode, setViewMode] = useState<'calendar' | 'month' | 'year'>('calendar');
  const today = toLocalDateString();
  const selectedDate = (() => {
    try {
      const parsed = safeLocalDate(
        parseDateInput(value),
        minDate && minDate > today ? minDate : today,
      );
      return minDate && parsed < minDate ? minDate : parsed;
    } catch {
      return minDate && minDate > today ? minDate : today;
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

  // Generates selectable years in descending order from the current year down to 1900 (no future years)
  const currentYear = new Date().getFullYear();
  const selectableYears = useMemo(() => {
    const years: number[] = [];
    for (let y = currentYear; y >= 1900; y--) {
      years.push(y);
    }
    return years;
  }, [currentYear]);

  const handleOpen = () => {
    setMonth(selectedDate.slice(0, 7));
    setViewMode('calendar');
    setVisible(true);
  };

  const handlePrevMonth = () => {
    const prevMonthIndex = monthIndex === 0 ? 11 : monthIndex - 1;
    const prevYear = monthIndex === 0 ? year - 1 : year;
    const padded = String(prevMonthIndex + 1).padStart(2, '0');
    setMonth(`${prevYear}-${padded}`);
  };

  const handleNextMonth = () => {
    if (!allowFuture && month >= today.slice(0, 7)) return;
    const nextMonthIndex = monthIndex === 11 ? 0 : monthIndex + 1;
    const nextYear = monthIndex === 11 ? year + 1 : year;
    const padded = String(nextMonthIndex + 1).padStart(2, '0');
    setMonth(`${nextYear}-${padded}`);
  };

  const handleSelectMonth = (newIndex: number) => {
    const padded = String(newIndex + 1).padStart(2, '0');
    setMonth(`${year}-${padded}`);
    setViewMode('calendar');
  };

  const handleSelectYear = (newYear: number) => {
    const padded = String(monthIndex + 1).padStart(2, '0');
    setMonth(`${newYear}-${padded}`);
    setViewMode('calendar');
  };

  return (
    <>
      <View style={styles.datePickerField}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ disabled }}
          disabled={disabled}
          style={[styles.datePickerButton, disabled && { opacity: 0.6 }]}
          onPress={handleOpen}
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
        <Pressable
          style={styles.calendarBackdrop}
          onPress={() => setVisible(false)}
          accessibilityRole="button"
          accessibilityLabel="Close date picker"
        >
          <Pressable style={styles.calendarCard} onPress={(e) => e.stopPropagation()}>
            {/* Header: Chevrons and interactive Month / Year buttons */}
            <View style={styles.rowBetween}>
              <Pressable
                style={styles.iconButton}
                accessibilityLabel="Previous month"
                onPress={handlePrevMonth}
              >
                <MaterialCommunityIcons name="chevron-left" size={24} color={colors.text} />
              </Pressable>

              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Select month"
                  accessibilityState={{ selected: viewMode === 'month' }}
                  style={{
                    paddingVertical: 5,
                    paddingHorizontal: 8,
                    borderRadius: 8,
                    backgroundColor: viewMode === 'month' ? colors.accentSoft : 'transparent',
                  }}
                  onPress={() => setViewMode((prev) => (prev === 'month' ? 'calendar' : 'month'))}
                >
                  <Text
                    style={[
                      styles.rowTitle,
                      viewMode === 'month' && { color: colors.accent, fontWeight: '800' },
                    ]}
                  >
                    {MONTH_NAMES[monthIndex]}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Select year"
                  accessibilityState={{ selected: viewMode === 'year' }}
                  style={{
                    paddingVertical: 5,
                    paddingHorizontal: 8,
                    borderRadius: 8,
                    backgroundColor: viewMode === 'year' ? colors.accentSoft : 'transparent',
                  }}
                  onPress={() => setViewMode((prev) => (prev === 'year' ? 'calendar' : 'year'))}
                >
                  <Text
                    style={[
                      styles.rowTitle,
                      viewMode === 'year' && { color: colors.accent, fontWeight: '800' },
                    ]}
                  >
                    {year}
                  </Text>
                </Pressable>
              </View>

              <Pressable
                style={[
                  styles.iconButton,
                  !allowFuture && month >= today.slice(0, 7) && { opacity: 0.35 },
                ]}
                accessibilityLabel="Next month"
                disabled={!allowFuture && month >= today.slice(0, 7)}
                onPress={handleNextMonth}
              >
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={24}
                  color={!allowFuture && month >= today.slice(0, 7) ? colors.muted : colors.text}
                />
              </Pressable>
            </View>

            {/* View Mode 1: Month Selection Grid */}
            {viewMode === 'month' && (
              <View style={{ paddingVertical: 10 }}>
                <Text style={[styles.eyebrow, { textAlign: 'center', marginBottom: 10 }]}>
                  SELECT MONTH
                </Text>
                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                  }}
                >
                  {SHORT_MONTH_NAMES.map((name, idx) => {
                    const isSelected = idx === monthIndex;
                    return (
                      <Pressable
                        key={name}
                        accessibilityRole="button"
                        accessibilityLabel={`Month ${MONTH_NAMES[idx]}`}
                        accessibilityState={{ selected: isSelected }}
                        style={{
                          width: '31%',
                          height: 44,
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 12,
                          marginVertical: 4,
                          backgroundColor: isSelected ? colors.accentFill : colors.surfaceAlt,
                          borderWidth: isSelected ? 0 : 1,
                          borderColor: colors.border,
                        }}
                        onPress={() => handleSelectMonth(idx)}
                      >
                        <Text
                          style={{
                            color: isSelected ? colors.onAccent : colors.text,
                            fontWeight: isSelected ? '800' : '600',
                            fontSize: 13,
                          }}
                        >
                          {name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            {/* View Mode 2: Direct Year Selection Grid */}
            {viewMode === 'year' && (
              <View style={{ paddingVertical: 10 }}>
                <Text style={[styles.eyebrow, { textAlign: 'center', marginBottom: 10 }]}>
                  SELECT YEAR
                </Text>
                <ScrollView
                  style={{ maxHeight: 220 }}
                  showsVerticalScrollIndicator={true}
                  contentContainerStyle={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                  }}
                >
                  {selectableYears.map((y) => {
                    const isSelected = y === year;
                    return (
                      <Pressable
                        key={y}
                        accessibilityRole="button"
                        accessibilityLabel={`Year ${y}`}
                        accessibilityState={{ selected: isSelected }}
                        style={{
                          width: '23%',
                          height: 38,
                          alignItems: 'center',
                          justifyContent: 'center',
                          borderRadius: 10,
                          marginVertical: 3,
                          backgroundColor: isSelected ? colors.accentFill : colors.surfaceAlt,
                          borderWidth: isSelected ? 0 : 1,
                          borderColor: colors.border,
                        }}
                        onPress={() => handleSelectYear(y)}
                      >
                        <Text
                          style={{
                            color: isSelected ? colors.onAccent : colors.text,
                            fontWeight: isSelected ? '800' : '500',
                            fontSize: 13,
                          }}
                        >
                          {y}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            {/* View Mode 3: Date Grid (Default) */}
            {viewMode === 'calendar' && (
              <View style={styles.calendarGrid}>
                {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => (
                  <Text key={`${day}-${index}`} style={styles.calendarWeekday}>
                    {day}
                  </Text>
                ))}
                {days.map((day, index) => {
                  if (day === null) {
                    return <View key={`empty-${index}`} style={styles.calendarDayCell} />;
                  }
                  const date = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                  const selected = date === selectedDate;
                  const future = date > today;
                  const beforeMin = minDate ? date < minDate : false;
                  const isDisabled = (!allowFuture && future) || beforeMin;
                  return (
                    <Pressable
                      key={date}
                      accessibilityRole="button"
                      accessibilityLabel={formatDisplayDate(date)}
                      accessibilityState={{ selected, disabled: isDisabled }}
                      disabled={isDisabled}
                      style={[
                        styles.calendarDayCell,
                        selected && styles.calendarSelectedDay,
                        date === today && !selected && styles.calendarTodayDay,
                        isDisabled && { opacity: 0.35 },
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
            )}

            <Pressable
              style={[styles.cancelButton, { marginTop: 12 }]}
              onPress={() => setVisible(false)}
              accessibilityRole="button"
              accessibilityLabel="Cancel date picker"
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}
