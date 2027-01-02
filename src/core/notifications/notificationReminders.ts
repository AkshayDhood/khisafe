import { loanOutstanding } from '../../features/home/services/accounting';
import { addDays, parseLocalDate } from '../../shared/utils/dates';
import { validateBirthdayReminderDays } from '../vault/validation/vaultValidation';
import type { RecurringDepositReminder } from '../../features/investments/services/recurringDeposits';
import type {
  CreditCardBillReminder,
  Loan,
  LoanEmiReminder,
  LoanRepayment,
  MutualFundReminder,
  RecurringTransaction,
} from '../../shared/types/domain';

type LoanDueSchedule = {
  key: string;
  loanId: string;
  dueDate: string;
  triggerDate: Date;
  isCatchUp?: boolean;
};

type RecurringTransactionSchedule = {
  key: string;
  recurringId: string;
  date: string;
  triggerDate: Date;
  categoryName: string;
  isCatchUp?: boolean;
};

type RDInstallmentSchedule = {
  key: string;
  rdId: string;
  date: string;
  triggerDate: Date;
  bankName: string;
  isCatchUp?: boolean;
};

type MFSipSchedule = {
  key: string;
  mfId: string;
  date: string;
  triggerDate: Date;
  fundName: string;
  isCatchUp?: boolean;
};

type LoanEmiSchedule = {
  key: string;
  loanId: string;
  scheduleId: string;
  date: string;
  dueDate: string;
  triggerDate: Date;
  personName: string;
  kind: 'on_day' | 'advance';
  reminderDays: number;
  isCatchUp?: boolean;
};

export type BirthdayReminderInput = {
  birthdayId: string;
  name: string;
  birthDate: string;
  reminderDaysBefore: number;
  reminderEnabled: boolean;
  birthdayDayEnabled?: boolean;
};

export type VaultReminderInput = {
  reminderId: string;
  title: string;
  reminderDate: string;
  reminderTime: string;
  notificationEnabled: boolean;
  advanceNotificationEnabled: boolean;
  advanceDays: number;
  completedAt: string | null;
};

export type VaultReminderReconciliation =
  | { status: 'unavailable' }
  | { status: 'complete'; reminders: VaultReminderInput[] }
  | {
      status: 'partial';
      reminders: VaultReminderInput[];
      unreadableReminderIds: string[];
    };

export type VaultReminderSchedule = {
  key: string;
  reminderId: string;
  title: string;
  date: string;
  dueDate: string;
  time: string;
  kind: 'main' | 'advance';
  daysUntilDue: number;
  triggerDate: Date;
  isCatchUp?: boolean;
};

type BirthdayReminderSchedule = {
  key: string;
  birthdayId: string;
  name: string;
  reminderDate: string;
  birthdayDate: string;
  daysBefore: number;
  kind: 'birthday_day' | 'advance';
  triggerDate: Date;
  isCatchUp?: boolean;
};

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function calendarDaysBetween(fromDate: string, toDate: string): number {
  const from = parseLocalDate(fromDate);
  const to = parseLocalDate(toDate);
  const utcFrom = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const utcTo = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((utcTo - utcFrom) / 86_400_000);
}

export function formatVaultReminderMessage(
  title: string,
  kind: 'main' | 'advance',
  daysUntilDue: number,
): string {
  if (kind === 'advance' && daysUntilDue > 0) {
    return `${title} – Due in ${daysUntilDue} day${daysUntilDue === 1 ? '' : 's'}`;
  }
  return `${title} – Due today`;
}

export function buildVaultReminderSchedules(input: {
  reminders: VaultReminderInput[];
  now: Date;
  today?: string;
  includeSameDayCatchUp?: boolean;
}): VaultReminderSchedule[] {
  const plans: VaultReminderSchedule[] = [];
  const today =
    input.today ??
    `${input.now.getFullYear()}-${String(input.now.getMonth() + 1).padStart(2, '0')}-${String(input.now.getDate()).padStart(2, '0')}`;
  for (const reminder of input.reminders) {
    if (!reminder.notificationEnabled || reminder.completedAt) continue;
    const mainDate = parseLocalDate(reminder.reminderDate);
    const parsedTime = parseReminderTime(reminder.reminderTime);
    if (!parsedTime) continue;
    mainDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
    const mainIsFuture = mainDate.getTime() > input.now.getTime();
    const mainIsCatchUp = Boolean(
      input.includeSameDayCatchUp && !mainIsFuture && reminder.reminderDate === today,
    );
    if (mainIsFuture || mainIsCatchUp) {
      plans.push({
        key: `vault_reminder:${reminder.reminderId}:main`,
        reminderId: reminder.reminderId,
        title: reminder.title,
        date: reminder.reminderDate,
        dueDate: reminder.reminderDate,
        time: reminder.reminderTime,
        kind: 'main',
        daysUntilDue: 0,
        triggerDate: mainDate,
        isCatchUp: mainIsCatchUp || undefined,
      });
      if (reminder.advanceNotificationEnabled) {
        const advanceDate = addDays(
          reminder.reminderDate,
          -validateReminderAdvance(reminder.advanceDays),
        );
        const advanceTrigger = parseLocalDate(advanceDate);
        advanceTrigger.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
        const advanceIsFuture = advanceTrigger.getTime() > input.now.getTime();
        const advanceIsCatchUp = Boolean(
          input.includeSameDayCatchUp && !advanceIsFuture && advanceDate === today,
        );
        if (advanceIsFuture || advanceIsCatchUp) {
          plans.push({
            key: `vault_reminder:${reminder.reminderId}:advance`,
            reminderId: reminder.reminderId,
            title: reminder.title,
            date: advanceDate,
            dueDate: reminder.reminderDate,
            time: reminder.reminderTime,
            kind: 'advance',
            daysUntilDue: calendarDaysBetween(advanceDate, reminder.reminderDate),
            triggerDate: advanceTrigger,
            isCatchUp: advanceIsCatchUp || undefined,
          });
        }
      }
    }
  }
  return plans;
}

function validateReminderAdvance(days: number): number {
  if (!Number.isInteger(days) || days < 1 || days > 30) return 1;
  return days;
}

export function buildBirthdayReminderSchedules(input: {
  birthdays: BirthdayReminderInput[];
  time: string;
  today: string;
  now: Date;
  globalEnabled: boolean;
  birthdayNotificationsEnabled: boolean;
  includeSameDayCatchUp?: boolean;
}): BirthdayReminderSchedule[] {
  if (!input.globalEnabled || !input.birthdayNotificationsEnabled) {
    return [];
  }

  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  const schedules: BirthdayReminderSchedule[] = [];

  for (const item of input.birthdays) {
    const birthdayDayEnabled = item.birthdayDayEnabled === true;
    const advanceEnabled = item.reminderEnabled && item.reminderDaysBefore > 0;
    if (!advanceEnabled && !birthdayDayEnabled) continue;
    const daysBefore = advanceEnabled ? validateBirthdayReminderDays(item.reminderDaysBefore) : 1;
    const parts = item.birthDate.split('-');
    const month = Number(parts[parts.length - 2]);
    const day = Number(parts[parts.length - 1]);
    if (!month || !day || month < 1 || month > 12 || day < 1 || day > 31) continue;

    const currentYear = Number(input.today.slice(0, 4));
    let occurrencesForThisBirthday = 0;

    for (const year of [currentYear, currentYear + 1, currentYear + 2]) {
      let actualDay = day;
      if (month === 2 && day === 29 && !isLeapYear(year)) {
        actualDay = 28;
      }
      const paddedMonth = String(month).padStart(2, '0');
      const paddedDay = String(actualDay).padStart(2, '0');
      const birthdayDate = `${year}-${paddedMonth}-${paddedDay}`;
      const reminderDate = advanceEnabled ? addDays(birthdayDate, -daysBefore) : '';

      const addPlan = (
        kind: BirthdayReminderSchedule['kind'],
        notificationDate: string,
      ): boolean => {
        const triggerDate = parseLocalDate(notificationDate);
        triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
        if (notificationDate < input.today) return false;
        const isPastTimeToday =
          notificationDate === input.today && triggerDate.getTime() <= input.now.getTime();
        if (isPastTimeToday && !input.includeSameDayCatchUp) return false;
        schedules.push({
          key: `${item.birthdayId}:${kind}:${notificationDate}`,
          birthdayId: item.birthdayId,
          name: item.name,
          reminderDate: notificationDate,
          birthdayDate,
          daysBefore: kind === 'birthday_day' ? 0 : daysBefore,
          kind,
          triggerDate,
          isCatchUp: isPastTimeToday || undefined,
        });
        return true;
      };

      if (birthdayDayEnabled) addPlan('birthday_day', birthdayDate);
      if (advanceEnabled && reminderDate) addPlan('advance', reminderDate);
      if (birthdayDate > input.today) {
        occurrencesForThisBirthday++;
      } else if (birthdayDate === input.today) {
        occurrencesForThisBirthday++;
      }
      if (occurrencesForThisBirthday >= 2) {
        break;
      }
    }
  }

  return schedules;
}

export type ReminderWindowSchedule = {
  key: string;
  type:
    | 'loan_due'
    | 'loan_emi'
    | 'recurring_reminder'
    | 'rd_instalment'
    | 'mf_sip'
    | 'credit_card_bill_advance'
    | 'credit_card_bill_due';
  triggerDate: Date;
  isCatchUp?: boolean;
  loanIds: string[];
  recurringIds: string[];
  recurringCategoryNames: string[];
  rdIds: string[];
  rdBankNames: string[];
  mfIds: string[];
  mfFundNames: string[];
  loanEmiIds: string[];
  loanEmiKinds: ('on_day' | 'advance')[];
  loanEmiNames: string[];
  loanEmiDueDates: string[];
  loanEmiReminderDays: number[];
  creditCardAccountIds: string[];
  creditCardAccountNames: string[];
  creditCardDueDates: string[];
  creditCardReminderDays: number[];
};

export function parseReminderTime(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

export function buildLoanDueSchedules(input: {
  loans: Loan[];
  repayments: LoanRepayment[];
  time: string;
  today: string;
  now: Date;
  includeSameDayCatchUp?: boolean;
}): LoanDueSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  parseLocalDate(input.today);

  return input.loans.flatMap((loan) => {
    if (!loan.dueDate || loan.dueDate < input.today || loan.isSettled) return [];

    const loanRepayments = input.repayments.filter((repayment) => repayment.loanId === loan.id);

    if (loanOutstanding(loan, loanRepayments) <= 0) return [];

    const due = parseLocalDate(loan.dueDate);

    due.setHours(parsedTime.hour, parsedTime.minute, 0, 0);

    const isPastTimeToday = loan.dueDate === input.today && due.getTime() <= input.now.getTime();
    if (isPastTimeToday && !input.includeSameDayCatchUp) return [];

    return [
      {
        key: `${loan.id}:${loan.dueDate}`,
        loanId: loan.id,
        dueDate: loan.dueDate,
        triggerDate: due,
        isCatchUp: isPastTimeToday || undefined,
      },
    ];
  });
}

function buildRecurringTransactionSchedules(input: {
  recurring: RecurringTransaction[];
  categoryNames: Map<string, string>;
  time: string;
  today: string;
  now: Date;
  includeSameDayCatchUp?: boolean;
}): RecurringTransactionSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  return input.recurring.flatMap((item) => {
    if (!item.isActive) return [];

    const date = item.nextDueDate < input.today ? input.today : item.nextDueDate;
    const triggerDate = parseLocalDate(date);

    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);

    const isPastTimeToday = date === input.today && triggerDate.getTime() <= input.now.getTime();
    if (isPastTimeToday && !input.includeSameDayCatchUp) return [];

    return [
      {
        key: `${item.id}:${date}`,
        recurringId: item.id,
        date,
        triggerDate,
        categoryName: input.categoryNames.get(item.categoryId) ?? 'Transaction',
        isCatchUp: isPastTimeToday || undefined,
      },
    ];
  });
}

function buildRDInstallmentSchedules(input: {
  rdReminders?: RecurringDepositReminder[];
  time: string;
  today: string;
  now: Date;
  includeSameDayCatchUp?: boolean;
}): RDInstallmentSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  return (input.rdReminders ?? []).flatMap((reminder) => {
    if (reminder.date < input.today) return [];

    const triggerDate = parseLocalDate(reminder.date);
    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);

    const isPastTimeToday =
      reminder.date === input.today && triggerDate.getTime() <= input.now.getTime();
    if (isPastTimeToday && !input.includeSameDayCatchUp) return [];

    return [
      {
        key: `${reminder.rdId}:${reminder.date}`,
        rdId: reminder.rdId,
        date: reminder.date,
        triggerDate,
        bankName: reminder.bankName,
        isCatchUp: isPastTimeToday || undefined,
      },
    ];
  });
}

function buildMFSipSchedules(input: {
  mfReminders?: MutualFundReminder[];
  time: string;
  today: string;
  now: Date;
  includeSameDayCatchUp?: boolean;
}): MFSipSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  return (input.mfReminders ?? []).flatMap((reminder) => {
    if (reminder.date < input.today) return [];

    const triggerDate = parseLocalDate(reminder.date);
    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);

    const isPastTimeToday =
      reminder.date === input.today && triggerDate.getTime() <= input.now.getTime();
    if (isPastTimeToday && !input.includeSameDayCatchUp) return [];

    return [
      {
        key: `${reminder.mfId}:${reminder.date}`,
        mfId: reminder.mfId,
        date: reminder.date,
        triggerDate,
        fundName: reminder.fundName,
        isCatchUp: isPastTimeToday || undefined,
      },
    ];
  });
}

function buildLoanEmiSchedules(input: {
  reminders?: LoanEmiReminder[];
  time: string;
  today: string;
  now: Date;
  includeSameDayCatchUp?: boolean;
}): LoanEmiSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];
  return (input.reminders ?? []).flatMap((reminder) => {
    if (reminder.notificationDate < input.today) return [];
    const triggerDate = parseLocalDate(reminder.notificationDate);
    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
    const isPastTimeToday =
      reminder.notificationDate === input.today && triggerDate.getTime() <= input.now.getTime();
    if (isPastTimeToday && !input.includeSameDayCatchUp) return [];
    return [
      {
        key: `${reminder.scheduleId}:${reminder.kind}:${reminder.notificationDate}`,
        loanId: reminder.loanId,
        scheduleId: reminder.scheduleId,
        date: reminder.notificationDate,
        dueDate: reminder.dueDate,
        triggerDate,
        personName: reminder.personName,
        kind: reminder.kind,
        reminderDays: reminder.reminderDays,
        isCatchUp: isPastTimeToday || undefined,
      },
    ];
  });
}

type CreditCardBillSchedule = {
  key: string;
  type: 'credit_card_bill_advance' | 'credit_card_bill_due';
  accountId: string;
  accountName: string;
  dueDate: string;
  notificationDate: string;
  reminderDays: number;
  triggerDate: Date;
  isCatchUp?: boolean;
};

function buildCreditCardBillSchedules(input: {
  reminders?: CreditCardBillReminder[];
  time: string;
  today: string;
  now: Date;
  includeSameDayCatchUp?: boolean;
}): CreditCardBillSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  return (input.reminders ?? []).flatMap((reminder) => {
    if (reminder.notificationDate < input.today) return [];
    const triggerDate = parseLocalDate(reminder.notificationDate);
    triggerDate.setHours(parsedTime.hour, parsedTime.minute, 0, 0);
    const isPastTimeToday =
      reminder.notificationDate === input.today && triggerDate.getTime() <= input.now.getTime();
    if (isPastTimeToday && !input.includeSameDayCatchUp) return [];
    return [
      {
        key: `${reminder.accountId}:${reminder.kind}:${reminder.dueDate}`,
        type: reminder.kind === 'advance' ? 'credit_card_bill_advance' : 'credit_card_bill_due',
        accountId: reminder.accountId,
        accountName: reminder.accountName,
        dueDate: reminder.dueDate,
        notificationDate: reminder.notificationDate,
        reminderDays: reminder.reminderDays,
        triggerDate,
        isCatchUp: isPastTimeToday || undefined,
      },
    ];
  });
}

export function buildReminderWindowSchedules(input: {
  loans: Loan[];
  repayments: LoanRepayment[];
  recurring: RecurringTransaction[];
  categoryNames: Map<string, string>;
  rdReminders?: RecurringDepositReminder[];
  mfReminders?: MutualFundReminder[];
  emiReminders?: LoanEmiReminder[];
  creditCardBillReminders?: CreditCardBillReminder[];
  time: string;
  today: string;
  now: Date;
  includeSameDayCatchUp?: boolean;
}): ReminderWindowSchedule[] {
  const parsedTime = parseReminderTime(input.time);
  if (!parsedTime) return [];

  const windows = new Map<string, ReminderWindowSchedule>();

  for (const plan of buildLoanDueSchedules(input)) {
    addToWindow(
      windows,
      plan.dueDate,
      plan.triggerDate,
      'loan_due',
      plan.loanId,
      undefined,
      undefined,
      undefined,
      undefined,
      plan.isCatchUp,
    );
  }

  for (const reminder of buildLoanEmiSchedules({
    reminders: input.emiReminders,
    time: input.time,
    today: input.today,
    now: input.now,
    includeSameDayCatchUp: input.includeSameDayCatchUp,
  })) {
    addToWindow(
      windows,
      reminder.date,
      reminder.triggerDate,
      'loan_emi',
      reminder.loanId,
      reminder.personName,
      reminder.kind,
      reminder.dueDate,
      reminder.reminderDays,
      reminder.isCatchUp,
    );
  }

  for (const item of buildRecurringTransactionSchedules(input)) {
    addToWindow(
      windows,
      item.date,
      item.triggerDate,
      'recurring_reminder',
      item.recurringId,
      item.categoryName,
      undefined,
      undefined,
      undefined,
      item.isCatchUp,
    );
  }

  for (const reminder of buildRDInstallmentSchedules(input)) {
    addToWindow(
      windows,
      reminder.date,
      reminder.triggerDate,
      'rd_instalment',
      reminder.rdId,
      reminder.bankName,
      undefined,
      undefined,
      undefined,
      reminder.isCatchUp,
    );
  }

  for (const reminder of buildMFSipSchedules(input)) {
    addToWindow(
      windows,
      reminder.date,
      reminder.triggerDate,
      'mf_sip',
      reminder.mfId,
      reminder.fundName,
      undefined,
      undefined,
      undefined,
      reminder.isCatchUp,
    );
  }

  for (const reminder of buildCreditCardBillSchedules({
    reminders: input.creditCardBillReminders,
    time: input.time,
    today: input.today,
    now: input.now,
    includeSameDayCatchUp: input.includeSameDayCatchUp,
  })) {
    const windowKey = `${reminder.type}:${reminder.key}`;
    windows.set(windowKey, {
      key: reminder.key,
      type: reminder.type,
      triggerDate: reminder.triggerDate,
      isCatchUp: reminder.isCatchUp,
      loanIds: [],
      recurringIds: [],
      recurringCategoryNames: [],
      rdIds: [],
      rdBankNames: [],
      mfIds: [],
      mfFundNames: [],
      loanEmiIds: [],
      loanEmiKinds: [],
      loanEmiNames: [],
      loanEmiDueDates: [],
      loanEmiReminderDays: [],
      creditCardAccountIds: [reminder.accountId],
      creditCardAccountNames: [reminder.accountName],
      creditCardDueDates: [reminder.dueDate],
      creditCardReminderDays: [reminder.reminderDays],
    });
  }

  return [...windows.values()].sort(
    (left, right) => left.key.localeCompare(right.key) || left.type.localeCompare(right.type),
  );
}

function addToWindow(
  windows: Map<string, ReminderWindowSchedule>,
  date: string,
  triggerDate: Date,
  kind: ReminderWindowSchedule['type'],
  id: string,
  categoryName?: string,
  emiKind?: 'on_day' | 'advance',
  emiDueDate?: string,
  emiReminderDays?: number,
  isCatchUp?: boolean,
) {
  const reminderKey = kind === 'loan_emi' ? `${emiKind ?? 'on_day'}:${date}` : date;
  const windowKey = `${kind}:${reminderKey}`;

  const window = windows.get(windowKey) ?? {
    key: reminderKey,
    type: kind,
    triggerDate,
    isCatchUp: isCatchUp || undefined,
    loanIds: [],
    recurringIds: [],
    recurringCategoryNames: [],
    rdIds: [],
    rdBankNames: [],
    mfIds: [],
    mfFundNames: [],
    loanEmiIds: [],
    loanEmiKinds: [],
    loanEmiNames: [],
    loanEmiDueDates: [],
    loanEmiReminderDays: [],
    creditCardAccountIds: [],
    creditCardAccountNames: [],
    creditCardDueDates: [],
    creditCardReminderDays: [],
  };
  if (isCatchUp) {
    window.isCatchUp = true;
  }

  if (kind === 'loan_due') {
    window.loanIds.push(id);
  } else if (kind === 'loan_emi') {
    window.loanEmiIds.push(id);
    if (categoryName) window.loanEmiNames.push(categoryName);
    if (emiKind) window.loanEmiKinds.push(emiKind);
    if (emiDueDate) window.loanEmiDueDates.push(emiDueDate);
    if (emiReminderDays != null) window.loanEmiReminderDays.push(emiReminderDays);
  } else if (kind === 'rd_instalment') {
    window.rdIds.push(id);
    if (categoryName) window.rdBankNames.push(categoryName);
  } else if (kind === 'mf_sip') {
    window.mfIds.push(id);
    if (categoryName) window.mfFundNames.push(categoryName);
  } else {
    window.recurringIds.push(id);
    if (categoryName) window.recurringCategoryNames.push(categoryName);
  }

  windows.set(windowKey, window);
}
