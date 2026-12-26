import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createHookHarness } from './setup/hookTestRunner';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  addRepayment,
  buildLoanEmiReminders,
  createLoan,
  generateDueLoanEmiEntries,
  getAppSettings,
  getLoan,
  getLoanEmiInstallmentStatus,
  getLoanEmiSchedule,
  listAccounts,
  listLoanEmiEntries,
  listRepayments,
  saveLoanEmiSchedule,
  setNotificationTime,
  updateLoan,
  validateLoanEmiInput,
} from '../src/core/database/repositories';
import { loanOutstanding } from '../src/features/home/services/accounting';
import {
  buildBirthdayReminderSchedules,
  buildVaultReminderSchedules,
  calendarDaysBetween,
  formatVaultReminderMessage,
  type VaultReminderInput,
} from '../src/core/notifications/notificationReminders';
import { syncNotifications } from '../src/core/notifications/notifications';
import { validateBirthdayReminderDays } from '../src/core/vault/validation/vaultValidation';
import { validateReminderAdvanceDays } from '../src/features/vault/services/reminders';
import {
  clampNumericSelectorValue,
  sanitizeNumericSelectorInput,
} from '../src/app/components/NumericSelector/NumericSelector';
import SectionHeading from '../src/shared/components/SectionHeading/SectionHeading';
import SettingsScreen from '../src/features/settings/screens/SettingsScreen';
import { LIGHT, makeStyles } from '../src/shared/theme/makeStyles';
import type { KhisafeSnapshot } from '../src/shared/types/appTypes';

interface ScheduledNotificationMock {
  identifier: string;
  content: {
    title?: string;
    body?: string;
    data?: Record<string, unknown>;
  };
  trigger: unknown;
}

let mockScheduledNotifications: ScheduledNotificationMock[] = [];

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => true),
}));

jest.mock('expo-notifications', () => ({
  getAllScheduledNotificationsAsync: jest.fn(async () => [...mockScheduledNotifications]),
  cancelScheduledNotificationAsync: jest.fn(async (id: string) => {
    mockScheduledNotifications = mockScheduledNotifications.filter((n) => n.identifier !== id);
  }),
  scheduleNotificationAsync: jest.fn(
    async (req: {
      identifier?: string;
      content: { title?: string; body?: string; data?: Record<string, unknown> };
      trigger: unknown;
    }) => {
      const id = req.identifier || `notif-${Date.now()}-${Math.random()}`;
      mockScheduledNotifications.push({
        identifier: id,
        content: req.content,
        trigger: req.trigger,
      });
      return id;
    },
  ),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  setNotificationChannelAsync: jest.fn(async () => {}),
  AndroidImportance: { DEFAULT: 3 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));

function collectTreeProps(node: unknown): string[] {
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(collectTreeProps);
  if (typeof node === 'object') {
    const record = node as {
      type?: unknown;
      props?: Record<string, unknown>;
    };
    const results: string[] = [];
    if (typeof record.type === 'function' && record.type.name) {
      results.push(record.type.name);
    } else if (typeof record.type === 'string') {
      results.push(record.type);
    }
    if (record.props) {
      for (const [key, value] of Object.entries(record.props)) {
        if (key === 'styles' || key === 'colors' || typeof value === 'function') continue;
        results.push(...collectTreeProps(value));
      }
    }
    return results;
  }
  return [];
}

describe('Loans, EMI & Vault Notification Improvements', () => {
  let db: DbClient;
  let accountId: string;

  beforeEach(async () => {
    mockScheduledNotifications = [];
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    accountId = (await listAccounts(db)).find((account) => account.type === 'cash')!.id;
  });

  describe('1. SectionHeading Add (+) Buttons', () => {
    it('renders + button beside section heading with separate callbacks for lent and borrowed', () => {
      const styles = makeStyles(LIGHT);
      const onAddLent = jest.fn();
      const onAddBorrowed = jest.fn();

      const lentHeading = SectionHeading({
        title: 'Money lent',
        onAdd: onAddLent,
        addAccessibilityLabel: 'Add Money Lent',
        styles,
      });
      const borrowedHeading = SectionHeading({
        title: 'Money borrowed',
        onAdd: onAddBorrowed,
        addAccessibilityLabel: 'Add Money Borrowed',
        styles,
      });

      expect(collectTreeProps(lentHeading)).toContain('Add Money Lent');
      expect(collectTreeProps(borrowedHeading)).toContain('Add Money Borrowed');
    });
  });

  describe('2. EMI Validation & Schedule Behavior', () => {
    it('rejects EMI first due date less than one calendar month after loan date', async () => {
      await expect(
        createLoan(db, {
          direction: 'lent',
          personName: 'Asha',
          principalPaise: 1_000_000,
          localDate: '2026-01-15',
          accountId,
          emi: {
            amountPaise: 200_000,
            frequency: 'monthly',
            startDate: '2026-02-14',
            onDayNotification: true,
            advanceNotification: false,
            advanceDays: 1,
          },
        }),
      ).rejects.toThrow('First EMI due date must be at least one month after the loan date.');

      // Exact 1 calendar month (including month-end Jan 31 -> Feb 28) succeeds
      const monthEndLoan = await createLoan(db, {
        direction: 'borrowed',
        personName: 'Ravi',
        principalPaise: 1_000_000,
        localDate: '2026-01-31',
        accountId,
        emi: {
          amountPaise: 200_000,
          frequency: 'monthly',
          startDate: '2026-02-28',
          onDayNotification: true,
          advanceNotification: false,
          advanceDays: 1,
        },
      });
      expect(monthEndLoan.id).toBeTruthy();

      // Editing an existing EMI loan enforces the same one-month minimum rule
      await expect(
        updateLoan(db, monthEndLoan.id, {
          personName: 'Ravi',
          direction: 'borrowed',
          localDate: '2026-01-31',
          principalPaise: 1_000_000,
          emi: {
            amountPaise: 200_000,
            frequency: 'monthly',
            startDate: '2026-02-20',
            onDayNotification: true,
            advanceNotification: false,
            advanceDays: 1,
          },
        }),
      ).rejects.toThrow('First EMI due date must be at least one month after the loan date.');
    });

    it('rejects EMI amount exceeding original loan principal', async () => {
      await expect(
        createLoan(db, {
          direction: 'lent',
          personName: 'Asha',
          principalPaise: 500_000,
          localDate: '2026-01-01',
          accountId,
          emi: {
            amountPaise: 600_000,
            frequency: 'monthly',
            startDate: '2026-02-01',
            onDayNotification: true,
            advanceNotification: false,
            advanceDays: 1,
          },
        }),
      ).rejects.toThrow('EMI amount cannot exceed the original loan amount.');
    });

    it('caps final EMI to remaining balance, prevents negative balance and duplicate EMI payments, and stops reminders when settled', async () => {
      const loan = await createLoan(db, {
        direction: 'lent',
        personName: 'Kiran',
        principalPaise: 1_000_000, // ₹10,000
        localDate: '2026-01-01',
        accountId,
      });
      await saveLoanEmiSchedule(
        db,
        loan.id,
        {
          amountPaise: 400_000, // ₹4,000
          frequency: 'monthly',
          startDate: '2026-02-01',
          onDayNotification: true,
          advanceNotification: true,
          advanceDays: 5,
        },
        '2026-01-15',
      );

      // Generate 1st, 2nd, and 3rd (final) EMI entries: 4,000 + 4,000 + 2,000
      await generateDueLoanEmiEntries(db, '2026-04-01', loan.id);
      const entries = (await listLoanEmiEntries(db, loan.id)).sort((a, b) =>
        a.scheduledDate.localeCompare(b.scheduledDate),
      );
      expect(entries.map((e) => e.amountPaise)).toEqual([400_000, 400_000, 200_000]);

      // Pay 1st EMI
      await addRepayment(db, {
        loanId: loan.id,
        emiEntryId: entries[0]!.id,
        amountPaise: entries[0]!.amountPaise,
        localDate: '2026-02-01',
        accountId,
        note: 'EMI 1',
      });

      // Duplicate payment for the same EMI installment is prevented
      await expect(
        addRepayment(db, {
          loanId: loan.id,
          emiEntryId: entries[0]!.id,
          amountPaise: 100,
          localDate: '2026-02-02',
          accountId,
          note: 'Duplicate',
        }),
      ).rejects.toThrow('EMI payment cannot exceed the remaining EMI amount');

      // Installment states: 1st paid, 2nd overdue (as of 2026-03-15), 3rd pending (as of 2026-03-15)
      const repaymentsAfter1 = await listRepayments(db, loan.id);
      expect(getLoanEmiInstallmentStatus(entries[0]!, repaymentsAfter1, '2026-03-15')).toBe('paid');
      expect(getLoanEmiInstallmentStatus(entries[1]!, repaymentsAfter1, '2026-03-15')).toBe(
        'overdue',
      );
      expect(getLoanEmiInstallmentStatus(entries[2]!, repaymentsAfter1, '2026-03-15')).toBe(
        'pending',
      );
      expect(loanOutstanding(loan, repaymentsAfter1)).toBe(600_000);

      // Pay 2nd and 3rd (final) EMI
      await addRepayment(db, {
        loanId: loan.id,
        emiEntryId: entries[1]!.id,
        amountPaise: entries[1]!.amountPaise,
        localDate: '2026-03-01',
        accountId,
        note: 'EMI 2',
      });
      await addRepayment(db, {
        loanId: loan.id,
        emiEntryId: entries[2]!.id,
        amountPaise: entries[2]!.amountPaise,
        localDate: '2026-04-01',
        accountId,
        note: 'EMI 3 (final)',
      });

      const updatedLoan = (await getLoan(db, loan.id))!;
      const allRepayments = await listRepayments(db, loan.id);
      expect(loanOutstanding(updatedLoan, allRepayments)).toBe(0);
      expect(updatedLoan.isSettled).toBe(true);
      expect((await getLoanEmiSchedule(db, loan.id))?.isActive).toBe(false);

      // No future reminders once settled
      expect(
        buildLoanEmiReminders({
          loans: [updatedLoan],
          schedules: [(await getLoanEmiSchedule(db, loan.id))!],
          entries,
          repayments: allRepayments,
          today: '2026-04-01',
          globalEnabled: true,
        }),
      ).toEqual([]);
    });

    it('enforces 1-28 range for EMI advance reminder days', () => {
      expect(
        validateLoanEmiInput({
          amountPaise: 100_000,
          frequency: 'monthly',
          startDate: '2026-02-01',
          onDayNotification: true,
          advanceNotification: true,
          advanceDays: 0,
        }),
      ).toBe('Advance reminder must be between 1 and 28 days.');
      expect(
        validateLoanEmiInput({
          amountPaise: 100_000,
          frequency: 'monthly',
          startDate: '2026-02-01',
          onDayNotification: true,
          advanceNotification: true,
          advanceDays: 29,
        }),
      ).toBe('Advance reminder must be between 1 and 28 days.');
      expect(sanitizeNumericSelectorInput('45', 1, 28)).toBe('28');
      expect(clampNumericSelectorValue(0, 1, 28)).toBe(1);
    });
  });

  describe('3 & 4. Vault Settings & Birthday Notifications', () => {
    it('does not render separate global Birthday notifications toggle in Vault Settings', () => {
      const styles = makeStyles(LIGHT);
      const snapshot: KhisafeSnapshot = {
        accounts: [],
        categories: [],
        transactions: [],
        loans: [],
        investments: null,
        repayments: [],
        budgets: [],
        overallMonthlyBudgetPaise: null,
        recurring: [],
        themeMode: 'light',
        hideAmounts: false,
        defaultAccountId: null,
        bankAccountOnboardingCompleted: true,
        creditCardOnboardingCompleted: true,
        smsDetectionEnabled: false,
        smsAutoAddTransactionsEnabled: false,
        smsLastReceivedAt: null,
        smsLastProcessingStatus: null,
        smsLastFailureReason: null,
        notificationsEnabled: true,
        notificationTime: '09:00',
        pendingTransactions: [],
      };
      const harness = createHookHarness(SettingsScreen, {
        snapshot,
        themeMode: 'light',
        onThemeChange: jest.fn(),
        colors: LIGHT,
        styles,
        accountBalances: [],
        smsPermissionGranted: false,
        dbAction: jest.fn(async () => true),
        toggleSmsDetection: jest.fn(),
        toggleNotifications: jest.fn(),
        editNotificationTime: jest.fn(),
        addBudget: jest.fn(),
        addAccount: jest.fn(),
        editAccount: jest.fn(),
        addCategory: jest.fn(),
        editCategory: jest.fn(),
        exportBackup: jest.fn(async () => {}),
        importBackup: jest.fn(async () => {}),
        exportFile: jest.fn(async () => {}),
        openDatabase: jest.fn(async () => db),
        currentDate: '2026-12-04',
        confirmClearFinancialData: jest.fn(),
        onOpenPendingTransactions: jest.fn(),
        onOpenCustomSmsRules: jest.fn(),
        onOpenRecurringReminders: jest.fn(),
        onOpenTransactions: jest.fn(),
        module: 'vault',
        vaultCategories: [],
      });

      const findByTitle = (
        node: unknown,
        title: string,
      ): { props: { onPress?: () => void } } | undefined => {
        if (!node || typeof node !== 'object') return undefined;
        if (Array.isArray(node)) {
          for (const item of node) {
            const found = findByTitle(item, title);
            if (found) return found;
          }
          return undefined;
        }
        const record = node as {
          props?: { title?: unknown; onPress?: () => void; children?: unknown };
        };
        if (record.props?.title === title) return record as { props: { onPress?: () => void } };
        return findByTitle(record.props?.children, title);
      };
      const notificationsCard = findByTitle(harness.current, 'Reminders & Notifications');
      expect(notificationsCard).toBeDefined();
      notificationsCard!.props.onPress?.();
      harness.rerender();

      const treeStrings = collectTreeProps(harness.current);
      expect(treeStrings).toContain('Enable notifications');
      expect(treeStrings).not.toContain('Birthday notifications');
    });

    it('follows the 2-control truth table for birthday notifications (Global x Birthday item)', () => {
      const birthdayOn = {
        birthdayId: 'b1',
        name: 'Alice',
        birthDate: '1995-12-20',
        reminderDaysBefore: 3,
        reminderEnabled: true,
        birthdayDayEnabled: true,
      };
      const birthdayOff = {
        ...birthdayOn,
        reminderEnabled: false,
        birthdayDayEnabled: false,
      };
      const base = {
        time: '09:00',
        today: '2026-12-04',
        now: new Date('2026-12-04T08:00:00'),
        birthdayNotificationsEnabled: true,
      };

      // ON + ON => Enabled
      expect(
        buildBirthdayReminderSchedules({ ...base, birthdays: [birthdayOn], globalEnabled: true }),
      ).toHaveLength(4); // 2 years x (birthday_day + advance)
      // ON + OFF => Disabled
      expect(
        buildBirthdayReminderSchedules({ ...base, birthdays: [birthdayOff], globalEnabled: true }),
      ).toHaveLength(0);
      // OFF + ON => Disabled
      expect(
        buildBirthdayReminderSchedules({ ...base, birthdays: [birthdayOn], globalEnabled: false }),
      ).toHaveLength(0);
      // OFF + OFF => Disabled
      expect(
        buildBirthdayReminderSchedules({ ...base, birthdays: [birthdayOff], globalEnabled: false }),
      ).toHaveLength(0);
    });

    it('validates 1-30 for birthday advance reminder and cancels advance when disabled', async () => {
      expect(validateBirthdayReminderDays(1)).toBe(1);
      expect(validateBirthdayReminderDays(30)).toBe(30);
      expect(() => validateBirthdayReminderDays(0)).toThrow();
      expect(() => validateBirthdayReminderDays(31)).toThrow();
      expect(sanitizeNumericSelectorInput('99', 1, 30)).toBe('30');

      await syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '09:00',
        [],
        [],
        [
          {
            birthdayId: 'b-adv',
            name: 'Bob',
            birthDate: '1990-12-25',
            reminderDaysBefore: 5,
            reminderEnabled: true,
            birthdayDayEnabled: true,
          },
        ],
        true,
      );
      expect(
        mockScheduledNotifications.filter((n) => n.content.data?.birthdayId === 'b-adv').length,
      ).toBeGreaterThanOrEqual(2);

      // Disable advance reminder -> only birthday_day remains
      await syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '09:00',
        [],
        [],
        [
          {
            birthdayId: 'b-adv',
            name: 'Bob',
            birthDate: '1990-12-25',
            reminderDaysBefore: 5,
            reminderEnabled: false,
            birthdayDayEnabled: true,
          },
        ],
        true,
      );
      const remaining = mockScheduledNotifications.filter(
        (n) => n.content.data?.birthdayId === 'b-adv',
      );
      expect(remaining.every((n) => n.content.data?.birthdayKind === 'birthday_day')).toBe(true);
    });
  });

  describe('5 & 6. Vault Reminders Messages & Rescheduling', () => {
    it('formats advance and due-date notifications using local calendar dates', () => {
      expect(calendarDaysBetween('2026-12-18', '2026-12-20')).toBe(2);
      expect(calendarDaysBetween('2026-12-15', '2026-12-20')).toBe(5);
      expect(calendarDaysBetween('2026-12-10', '2026-12-20')).toBe(10);

      expect(formatVaultReminderMessage('Electricity Bill', 'advance', 2)).toBe(
        'Electricity Bill – Due in 2 days',
      );
      expect(formatVaultReminderMessage('Insurance Payment', 'advance', 5)).toBe(
        'Insurance Payment – Due in 5 days',
      );
      expect(formatVaultReminderMessage('Document Renewal', 'advance', 10)).toBe(
        'Document Renewal – Due in 10 days',
      );
      expect(formatVaultReminderMessage('Electricity Bill', 'main', 0)).toBe(
        'Electricity Bill – Due today',
      );
    });

    it('schedules distinct messages for advance vs due-date, reschedules on edit, and cancels on complete/delete', async () => {
      const reminder: VaultReminderInput = {
        reminderId: 'rem-1',
        title: 'Electricity Bill',
        reminderDate: '2099-12-20',
        reminderTime: '09:00',
        notificationEnabled: true,
        advanceNotificationEnabled: true,
        advanceDays: 2,
        completedAt: null,
      };

      await syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '09:00',
        [],
        [],
        null,
        true,
        [],
        [reminder],
      );
      const scheduled = mockScheduledNotifications.filter(
        (n) => n.content.data?.reminderType === 'vault_reminder',
      );
      expect(scheduled).toHaveLength(2);
      expect(scheduled.map((n) => n.content.body).sort()).toEqual([
        'Electricity Bill – Due in 2 days',
        'Electricity Bill – Due today',
      ]);

      // Edit advanceDays from 2 -> 5 -> reschedules with updated message
      await syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '09:00',
        [],
        [],
        null,
        true,
        [],
        [{ ...reminder, advanceDays: 5 }],
      );
      const rescheduled = mockScheduledNotifications.filter(
        (n) => n.content.data?.reminderType === 'vault_reminder',
      );
      expect(rescheduled).toHaveLength(2);
      expect(rescheduled.map((n) => n.content.body).sort()).toEqual([
        'Electricity Bill – Due in 5 days',
        'Electricity Bill – Due today',
      ]);

      // Complete reminder -> cancels both
      await syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '09:00',
        [],
        [],
        null,
        true,
        [],
        [{ ...reminder, completedAt: '2099-12-01T10:00:00Z' }],
      );
      expect(
        mockScheduledNotifications.filter((n) => n.content.data?.reminderType === 'vault_reminder'),
      ).toHaveLength(0);

      // Validates 1-30
      expect(validateReminderAdvanceDays(1)).toBe(1);
      expect(validateReminderAdvanceDays(30)).toBe(30);
      expect(() => validateReminderAdvanceDays(0)).toThrow();
      expect(() => validateReminderAdvanceDays(31)).toThrow();
    });
  });

  describe('7. Notification Timing Persistence & Idempotency', () => {
    it('persists selected notification time, uses local time, and avoids duplicate notifications on repeated syncs', async () => {
      await setNotificationTime(db, '18:45');
      expect((await getAppSettings(db)).notificationTime).toBe('18:45');

      const reminder: VaultReminderInput = {
        reminderId: 'rem-time',
        title: 'Rent',
        reminderDate: '2099-12-20',
        reminderTime: '18:45',
        notificationEnabled: true,
        advanceNotificationEnabled: true,
        advanceDays: 3,
        completedAt: null,
      };
      const plans = buildVaultReminderSchedules({
        reminders: [reminder],
        now: new Date('2099-12-01T00:00:00'),
      });
      expect(plans[0]?.triggerDate.getHours()).toBe(18);
      expect(plans[0]?.triggerDate.getMinutes()).toBe(45);

      await syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '18:45',
        [],
        [],
        null,
        true,
        [],
        [reminder],
      );
      await syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '18:45',
        [],
        [],
        null,
        true,
        [],
        [reminder],
      );
      expect(
        mockScheduledNotifications.filter((n) => n.content.data?.reminderId === 'rem-time'),
      ).toHaveLength(2);
    });
  });
});
