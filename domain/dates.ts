const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function toLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseLocalDate(value: string): Date {
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    throw new Error(`Invalid local date: ${value}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new Error(`Invalid local date: ${value}`);
  }
  return date;
}

export function isLocalDateString(value: string): boolean {
  try {
    parseLocalDate(value);
    return true;
  } catch {
    return false;
  }
}

export function compareLocalDates(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

export function isFutureLocalDate(localDate: string, today = toLocalDateString()): boolean {
  return compareLocalDates(localDate, today) > 0;
}

export function isDateInRange(localDate: string, start: string, end: string): boolean {
  return compareLocalDates(localDate, start) >= 0 && compareLocalDates(localDate, end) <= 0;
}

export function startOfMonth(localDate: string): string {
  const date = parseLocalDate(localDate);
  return toLocalDateString(new Date(date.getFullYear(), date.getMonth(), 1));
}

export function endOfMonth(localDate: string): string {
  const date = parseLocalDate(localDate);
  return toLocalDateString(new Date(date.getFullYear(), date.getMonth() + 1, 0));
}

export function yearMonthOf(localDate: string): string {
  return localDate.slice(0, 7);
}

export function monthRangeFromYearMonth(yearMonth: string): { start: string; end: string } {
  const [year, month] = yearMonth.split('-').map((part) => Number(part));
  const start = toLocalDateString(new Date(year, month - 1, 1));
  return { start, end: endOfMonth(start) };
}

export function startOfIsoWeek(localDate: string): string {
  const date = parseLocalDate(localDate);
  const day = date.getDay();
  const offset = day === 0 ? 6 : day - 1;
  date.setDate(date.getDate() - offset);
  return toLocalDateString(date);
}

export function endOfIsoWeek(localDate: string): string {
  const start = parseLocalDate(startOfIsoWeek(localDate));
  start.setDate(start.getDate() + 6);
  return toLocalDateString(start);
}

export function startOfYear(localDate: string): string {
  const date = parseLocalDate(localDate);
  return toLocalDateString(new Date(date.getFullYear(), 0, 1));
}

export function endOfYear(localDate: string): string {
  const date = parseLocalDate(localDate);
  return toLocalDateString(new Date(date.getFullYear(), 11, 31));
}

export function addDays(localDate: string, days: number): string {
  const date = parseLocalDate(localDate);
  date.setDate(date.getDate() + days);
  return toLocalDateString(date);
}

export function addMonths(localDate: string, months: number): string {
  const date = parseLocalDate(localDate);
  const day = date.getDate();
  date.setMonth(date.getMonth() + months);
  if (date.getDate() !== day) {
    date.setDate(0);
  }
  return toLocalDateString(date);
}

export function addYears(localDate: string, years: number): string {
  const date = parseLocalDate(localDate);
  date.setFullYear(date.getFullYear() + years);
  return toLocalDateString(date);
}

export function formatDisplayDate(localDate: string): string {
  const date = parseLocalDate(localDate);
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function safeLocalDate(
  value: string | null | undefined,
  fallback = toLocalDateString(),
): string {
  try {
    parseLocalDate(value ?? '');
    return value!;
  } catch {
    parseLocalDate(fallback);
    return fallback;
  }
}

export function parseDateInput(value: string): string {
  const trimmed = value.trim();
  if (DATE_PATTERN.test(trimmed)) {
    parseLocalDate(trimmed);
    return trimmed;
  }
  const match = /^(\d{1,2})[-/ ]([A-Za-z]{3,9})[-/ ](\d{2}|\d{4})$/.exec(trimmed);
  const months = [
    'jan',
    'feb',
    'mar',
    'apr',
    'may',
    'jun',
    'jul',
    'aug',
    'sep',
    'oct',
    'nov',
    'dec',
  ];
  const fullMonths = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ];
  if (match) {
    const monthName = match[2].toLowerCase();
    const month = months.findIndex(
      (abbreviation, index) =>
        monthName === abbreviation ||
        monthName === `${abbreviation}t` ||
        monthName === fullMonths[index],
    );
    if (month < 0) {
      throw new Error('Enter a valid month abbreviation');
    }
    const year = match[3].length === 2 ? `20${match[3]}` : match[3];
    const localDate = `${year}-${String(month + 1).padStart(2, '0')}-${match[1].padStart(2, '0')}`;
    parseLocalDate(localDate);
    return localDate;
  }

  const numeric = /^(\d{1,2})[./ -](\d{1,2})[./ -](\d{2}|\d{4})$/.exec(trimmed);
  if (!numeric) {
    throw new Error('Enter a date as DD MMM YYYY or DD MM YYYY, for example 02 Nov 2026');
  }
  const yearValue = Number(numeric[3]);
  const year = numeric[3].length === 2 ? 2000 + yearValue : yearValue;
  const localDate = `${String(year).padStart(4, '0')}-${numeric[2].padStart(2, '0')}-${numeric[1].padStart(2, '0')}`;
  parseLocalDate(localDate);
  return localDate;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function normalizeLocalTime(
  value: string | null | undefined,
  fallback = '00:00',
): string | null {
  if (!value?.trim()) return null;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) throw new Error('Enter a valid time in HH:mm format');
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) throw new Error('Enter a valid time in HH:mm format');
  const seconds = match[3] ? Number(match[3]) : 0;
  if (seconds > 59) throw new Error('Enter a valid time in HH:mm format');
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatLocalTime12(value: string | null | undefined): string {
  if (!value) return '';
  try {
    const normalized = normalizeLocalTime(value);
    if (!normalized) return '';
    const [hourText, minuteText] = normalized.split(':');
    const hour = Number(hourText);
    const suffix = hour >= 12 ? 'PM' : 'AM';
    const displayHour = hour % 12 || 12;
    return `${String(displayHour).padStart(2, '0')}:${minuteText} ${suffix}`;
  } catch {
    return '';
  }
}

export function parseLocalTime12(value: string): string {
  const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(value.trim());
  if (!match) throw new Error('Enter a time such as 02:30 PM');
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 1 || hour > 12 || minute > 59) throw new Error('Enter a valid 12-hour time');
  const suffix = match[3].toUpperCase();
  if (suffix === 'AM') hour = hour === 12 ? 0 : hour;
  else hour = hour === 12 ? 12 : hour + 12;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function transactionDatetime(
  localDate: string,
  localTime: string | null | undefined,
): string {
  return `${localDate}T${normalizeLocalTime(localTime) ?? '00:00:00'}`;
}
