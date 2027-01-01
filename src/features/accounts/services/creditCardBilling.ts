import { parseLocalDate, toLocalDateString, addDays } from '../../../shared/utils/dates';
import { ValidationError } from '../../../shared/utils/validation';
import type { Account, AccountType, CreditCardBillReminder } from '../../../shared/types/domain';

export const DEFAULT_CREDIT_CARD_REMINDER_DAYS = 3;
export const MIN_BILLING_DAY = 1;
export const MAX_BILLING_DAY = 31;
export const MIN_REMINDER_DAYS_BEFORE = 1;
export const MAX_REMINDER_DAYS_BEFORE = 7;
export const CREDIT_CARD_BILLING_CYCLE_HORIZON = 2;

export type CreditCardBillingConfig = {
  billingCycleClosingDay: number | null;
  paymentDueDay: number | null;
  advanceReminderEnabled: boolean;
  reminderDaysBefore: number;
  dueDateReminderEnabled: boolean;
};

export type CreditCardBillingInput = {
  billingCycleClosingDay?: number | null;
  paymentDueDay?: number | null;
  advanceReminderEnabled?: boolean;
  reminderDaysBefore?: number;
  dueDateReminderEnabled?: boolean;
};

export type CreditCardBillingCycle = {
  statementClosingDate: string;
  paymentDueDate: string;
};

export const DEFAULT_BILLING_CONFIG: CreditCardBillingConfig = {
  billingCycleClosingDay: null,
  paymentDueDay: null,
  advanceReminderEnabled: false,
  reminderDaysBefore: DEFAULT_CREDIT_CARD_REMINDER_DAYS,
  dueDateReminderEnabled: false,
};

function validateOptionalBillingDay(
  value: number | null | undefined,
  label: string,
): number | null {
  if (value === null || value === undefined) return null;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_BILLING_DAY ||
    value > MAX_BILLING_DAY
  ) {
    throw new ValidationError(`${label} must be between ${MIN_BILLING_DAY} and ${MAX_BILLING_DAY}`);
  }
  return value;
}

export function validateReminderDaysBefore(value: number | undefined): number {
  if (value === undefined) return DEFAULT_CREDIT_CARD_REMINDER_DAYS;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_REMINDER_DAYS_BEFORE ||
    value > MAX_REMINDER_DAYS_BEFORE
  ) {
    throw new ValidationError(
      `Advance reminder interval must be between ${MIN_REMINDER_DAYS_BEFORE} and ${MAX_REMINDER_DAYS_BEFORE} days`,
    );
  }
  return value;
}

export function normalizeCreditCardBillingConfig(
  accountType: AccountType,
  input: CreditCardBillingInput,
  fallback?: CreditCardBillingConfig,
): CreditCardBillingConfig {
  if (accountType !== 'credit_card') {
    return { ...DEFAULT_BILLING_CONFIG };
  }

  const closingDay =
    input.billingCycleClosingDay !== undefined
      ? validateOptionalBillingDay(input.billingCycleClosingDay, 'Statement closing day')
      : (fallback?.billingCycleClosingDay ?? null);
  const dueDay =
    input.paymentDueDay !== undefined
      ? validateOptionalBillingDay(input.paymentDueDay, 'Payment due day')
      : (fallback?.paymentDueDay ?? null);
  const advanceReminderEnabled =
    input.advanceReminderEnabled !== undefined
      ? Boolean(input.advanceReminderEnabled)
      : (fallback?.advanceReminderEnabled ?? false);
  const reminderDaysBefore =
    input.reminderDaysBefore !== undefined
      ? validateReminderDaysBefore(input.reminderDaysBefore)
      : validateReminderDaysBefore(fallback?.reminderDaysBefore);
  const dueDateReminderEnabled =
    input.dueDateReminderEnabled !== undefined
      ? Boolean(input.dueDateReminderEnabled)
      : (fallback?.dueDateReminderEnabled ?? false);

  return {
    billingCycleClosingDay: closingDay,
    paymentDueDay: dueDay,
    advanceReminderEnabled,
    reminderDaysBefore,
    dueDateReminderEnabled,
  };
}

/**
 * Returns a local YYYY-MM-DD date clamped to the last valid day of (year, monthIndex).
 * monthIndex is 0-based (0 = January, 11 = December) and may overflow across years.
 */
export function clampDayToMonth(year: number, monthIndex: number, day: number): string {
  const normalizedYear = year + Math.floor(monthIndex / 12);
  const normalizedMonth = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(normalizedYear, normalizedMonth + 1, 0).getDate();
  const clampedDay = Math.min(day, lastDay);
  const date = new Date(0);
  date.setFullYear(normalizedYear, normalizedMonth, clampedDay);
  date.setHours(0, 0, 0, 0);
  return toLocalDateString(date);
}

/**
 * Computes the statement closing date and matching payment due date for a statement closing month.
 * Determines the payment month from the configured day relationship so short-month clamping
 * cannot collapse consecutive cycles onto the same payment due date:
 * - If payment due day <= statement closing day, due date belongs to the following month.
 * - If payment due day > statement closing day, due date belongs to the same month.
 * Both dates are clamped to the last valid local calendar day of their respective months.
 */
export function computeBillingCycleForStatementMonth(
  year: number,
  monthIndex: number,
  closingDay: number,
  dueDay: number,
): CreditCardBillingCycle {
  const statementClosingDate = clampDayToMonth(year, monthIndex, closingDay);
  const dueMonthIndex = dueDay <= closingDay ? monthIndex + 1 : monthIndex;
  const paymentDueDate = clampDayToMonth(year, dueMonthIndex, dueDay);
  return { statementClosingDate, paymentDueDate };
}

function parseTimeString(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

function isTriggerInFuture(
  localDate: string,
  parsedTime: { hour: number; minute: number },
  today: string,
  now: Date,
): boolean {
  if (localDate < today) return false;
  if (localDate > today) return true;
  const trigger = parseLocalDate(localDate);
  trigger.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
  return trigger.getTime() > now.getTime();
}

/**
 * Returns the next `cycleCount` upcoming billing cycles whose payment due date is >= today.
 */
export function getUpcomingCreditCardBillingCycles(input: {
  billingCycleClosingDay: number;
  paymentDueDay: number;
  today: string;
  cycleCount?: number;
}): CreditCardBillingCycle[] {
  const cycleCount = input.cycleCount ?? CREDIT_CARD_BILLING_CYCLE_HORIZON;
  if (cycleCount <= 0) return [];
  const todayDate = parseLocalDate(input.today);
  const startYear = todayDate.getFullYear();
  const startMonth = todayDate.getMonth();

  const cycles: CreditCardBillingCycle[] = [];
  // Begin 1 month prior so a statement closed last month with a due date >= today is included.
  for (let offset = -1; offset < cycleCount + 3 && cycles.length < cycleCount; offset += 1) {
    const cycle = computeBillingCycleForStatementMonth(
      startYear,
      startMonth + offset,
      input.billingCycleClosingDay,
      input.paymentDueDay,
    );
    if (cycle.paymentDueDate >= input.today) {
      cycles.push(cycle);
    }
  }
  return cycles;
}

export function buildCreditCardBillReminders(input: {
  accounts: Account[];
  today: string;
  now: Date;
  time: string;
  globalEnabled: boolean;
  cycleCount?: number;
  includeSameDayCatchUp?: boolean;
}): CreditCardBillReminder[] {
  if (!input.globalEnabled) return [];
  const parsedTime = parseTimeString(input.time);
  if (!parsedTime) return [];

  const cycleCount = input.cycleCount ?? CREDIT_CARD_BILLING_CYCLE_HORIZON;
  if (cycleCount <= 0) return [];

  const todayDate = parseLocalDate(input.today);
  const startYear = todayDate.getFullYear();
  const startMonth = todayDate.getMonth();

  const reminders: CreditCardBillReminder[] = [];

  for (const account of input.accounts) {
    if (account.type !== 'credit_card' || account.isArchived) continue;
    if (account.billingCycleClosingDay == null || account.paymentDueDay == null) continue;
    if (!account.advanceReminderEnabled && !account.dueDateReminderEnabled) continue;

    const daysBefore = validateReminderDaysBefore(account.reminderDaysBefore);
    let scheduledCycles = 0;

    for (let offset = -1; offset < cycleCount + 4 && scheduledCycles < cycleCount; offset += 1) {
      const cycle = computeBillingCycleForStatementMonth(
        startYear,
        startMonth + offset,
        account.billingCycleClosingDay,
        account.paymentDueDay,
      );
      if (cycle.paymentDueDate < input.today) continue;

      const cycleReminders: CreditCardBillReminder[] = [];

      if (account.advanceReminderEnabled) {
        const advanceDate = addDays(cycle.paymentDueDate, -daysBefore);
        if (
          isTriggerInFuture(advanceDate, parsedTime, input.today, input.now) ||
          (input.includeSameDayCatchUp && advanceDate === input.today)
        ) {
          cycleReminders.push({
            accountId: account.id,
            accountName: account.name,
            statementClosingDate: cycle.statementClosingDate,
            dueDate: cycle.paymentDueDate,
            notificationDate: advanceDate,
            kind: 'advance',
            reminderDays: daysBefore,
          });
        }
      }

      if (account.dueDateReminderEnabled) {
        if (
          isTriggerInFuture(cycle.paymentDueDate, parsedTime, input.today, input.now) ||
          (input.includeSameDayCatchUp && cycle.paymentDueDate === input.today)
        ) {
          cycleReminders.push({
            accountId: account.id,
            accountName: account.name,
            statementClosingDate: cycle.statementClosingDate,
            dueDate: cycle.paymentDueDate,
            notificationDate: cycle.paymentDueDate,
            kind: 'on_day',
            reminderDays: 0,
          });
        }
      }

      if (cycleReminders.length > 0) {
        reminders.push(...cycleReminders);
        scheduledCycles += 1;
      }
    }
  }

  return reminders;
}
