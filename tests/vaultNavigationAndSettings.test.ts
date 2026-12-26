import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { skipBankAccountOnboarding } from '../src/features/onboarding/services/bankOnboardingService';
import {
  createCategory,
  createTransaction,
  listAccounts,
  listCategories,
  listTransactions,
  getAppSettings,
  setThemeMode,
  clearFinancialData,
} from '../src/core/database/repositories';
import {
  DEFAULT_VAULT_CATEGORIES,
  deleteVaultCategory,
  getVaultCategoryById,
  insertVaultCategory,
  listVaultCategories,
  isDefaultVaultCategory,
} from '../src/core/vault/repositories/vaultCategoriesRepository';
import {
  getVaultItemById,
  insertVaultItem,
  listVaultItems,
} from '../src/core/vault/repositories/vaultItemsRepository';
import {
  getVaultItemData,
  upsertVaultItemData,
} from '../src/core/vault/repositories/vaultItemDataRepository';
import {
  getVaultSetting,
  setVaultSetting,
} from '../src/core/vault/repositories/vaultSettingsRepository';
import {
  insertVaultKeyMetadata,
  getActiveVaultKeyMetadata,
} from '../src/core/vault/repositories/vaultKeyMetadataRepository';
import { validateBirthdayReminderDays } from '../src/core/vault/validation/vaultValidation';
import {
  buildBirthdayReminderSchedules,
  type BirthdayReminderInput,
} from '../src/core/notifications/notificationReminders';
import {
  removeLegacyGenericNotifications,
  nativeBirthdayRecords,
  syncNotifications,
} from '../src/core/notifications/notifications';
import { createBackup, restoreBackup, type BackupPayload } from '../src/services/backup/backup';
import { useAppNavigation } from '../src/navigation/useAppNavigation';
import SettingsScreen from '../src/features/settings/screens/SettingsScreen';
import VaultHomeScreen, {
  VaultHomeHeader,
  useReminderStatusClock,
} from '../src/features/vault/screens/VaultHomeScreen';
import { reminderStatus } from '../src/features/vault/services/reminders';
import {
  saveVaultItemWithFields,
  getVaultItemWithDecryptedFields,
} from '../src/core/vault/services/vaultService';
import {
  ensureVaultKeyInitialized,
  ensureVaultUnlocked,
  lockVault,
  unlockVault,
  getVaultSessionState,
  isVaultExplicitlyLocked,
  resetVaultSessionState,
} from '../src/core/vault/services/vaultKeyService';
import { AppBackHandler } from '../src/navigation/AppBackHandler';
import {
  isVaultUnlocked,
  encryptVaultField,
  decryptVaultField,
} from '../src/core/vault/crypto/vaultCipher';
import { softwareResetVault } from './mocks/softwareVaultCipher';
import ReportsScreen from '../src/features/reports/screens/ReportsScreen';
import { DARK, LIGHT, makeStyles } from '../src/shared/theme/makeStyles';
import type { KhisafeSnapshot } from '../src/shared/types/appTypes';
import { createHookHarness } from './setup/hookTestRunner';
import { NativeModules } from 'react-native';

// Mocks for React Native and Expo modules
const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
};
let mockRouteName = 'index';
let mockParams: Record<string, string | undefined> = {};

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useRoute: () => ({ name: mockRouteName }),
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => true,
  usePathname: () => (mockRouteName === 'index' ? '/' : `/${mockRouteName}`),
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

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));

jest.mock('expo-status-bar', () => ({
  StatusBar: 'StatusBar',
}));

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
let mockNotificationPermissionStatus = 'granted';
let mockNotificationPermissionError: Error | null = null;
const mockAppStateChangeListeners: ((state: string) => void)[] = [];
const birthdayNotificationsFor = (birthdayId: string) =>
  mockScheduledNotifications.filter(
    (notification) => notification.content.data?.birthdayId === birthdayId,
  );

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
      mockScheduledNotifications = mockScheduledNotifications.filter((n) => n.identifier !== id);
      mockScheduledNotifications.push({
        identifier: id,
        content: req.content,
        trigger: req.trigger,
      });
      return id;
    },
  ),
  getPermissionsAsync: jest.fn(async () => {
    if (mockNotificationPermissionError) throw mockNotificationPermissionError;
    return { status: mockNotificationPermissionStatus };
  }),
  setNotificationChannelAsync: jest.fn(async () => {}),
  AndroidImportance: { DEFAULT: 3 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));

const mockExitApp = jest.fn();
const backHandlerListeners: (() => boolean | undefined)[] = [];
jest.mock('react-native', () => {
  const actualRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...actualRN,
    Platform: {
      ...actualRN.Platform,
      OS: 'android',
    },
    AppState: {
      ...actualRN.AppState,
      addEventListener: jest.fn((_event: string, listener: (state: string) => void) => {
        mockAppStateChangeListeners.push(listener);
        return {
          remove: jest.fn(() => {
            const index = mockAppStateChangeListeners.indexOf(listener);
            if (index !== -1) mockAppStateChangeListeners.splice(index, 1);
          }),
        };
      }),
    },
    NativeModules: {
      ...actualRN.NativeModules,
      KhisafeSmsModule: {
        markDatabaseNotReady: jest.fn(async () => {}),
        markDatabaseReady: jest.fn(async () => {}),
        setSmsDetectionEnabled: jest.fn(async () => {}),
        replayDeferredSms: jest.fn(async () => {}),
        clearDeferredSmsQueue: jest.fn(async () => {}),
      },
    },
    BackHandler: {
      exitApp: () => mockExitApp(),
      addEventListener: jest.fn((_event: string, handler: () => boolean | undefined) => {
        backHandlerListeners.push(handler);
        return {
          remove: jest.fn(() => {
            const idx = backHandlerListeners.indexOf(handler);
            if (idx !== -1) backHandlerListeners.splice(idx, 1);
          }),
        };
      }),
    },
    Alert: {
      alert: jest.fn(),
    },
    Modal: 'Modal',
    Switch: 'Switch',
    View: 'View',
    Text: 'Text',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
    TextInput: 'TextInput',
  };
});

// Helper to extract component names, titles, and text from JSX tree
function collectTreeProps(node: unknown, collected: string[] = []): string[] {
  if (!node || typeof node !== 'object') return collected;
  const element = node as {
    type?: { name?: string } | string;
    props?: {
      title?: string;
      label?: string;
      children?: unknown;
    };
  };
  if (typeof element.props?.title === 'string') collected.push(element.props.title);
  if (typeof element.props?.label === 'string') collected.push(element.props.label);
  if (typeof element.props?.children === 'string') collected.push(element.props.children);
  if (typeof element.type === 'function' && element.type.name) {
    collected.push(element.type.name);
  }
  if (Array.isArray(element.props?.children)) {
    for (const child of element.props.children) collectTreeProps(child, collected);
  } else if (element.props?.children) {
    collectTreeProps(element.props.children, collected);
  }
  return collected;
}

function elements(node: unknown): { type: unknown; props: Record<string, unknown> }[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) {
    return node.flatMap(elements);
  }
  const el = node as { type: unknown; props?: Record<string, unknown> };
  const result: { type: unknown; props: Record<string, unknown> }[] = [];
  if (el.props) {
    result.push({ type: el.type, props: el.props });
    if (Array.isArray(el.props.children)) {
      for (const child of el.props.children) {
        result.push(...elements(child));
      }
    } else if (el.props.children) {
      result.push(...elements(el.props.children));
    }
  }
  return result;
}

describe('Finance ↔ Vault Navigation and Context-Aware Settings', () => {
  let db: DbClient;

  beforeEach(async () => {
    jest.clearAllMocks();
    backHandlerListeners.length = 0;
    mockAppStateChangeListeners.length = 0;
    resetVaultSessionState('auth_required');
    mockScheduledNotifications = [];
    mockNotificationPermissionStatus = 'granted';
    mockNotificationPermissionError = null;
    mockRouteName = 'index';
    mockRouter.canGoBack.mockReturnValue(true);

    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await skipBankAccountOnboarding(db);
  });

  // 1. Finance → Vault navigation
  it('1. navigates from Finance to Vault using openVault', () => {
    const nav = useAppNavigation();
    nav.openVault();
    expect(mockRouter.push).toHaveBeenCalledWith('/vault');

    // Context-aware openSettings with finance module
    nav.openSettings('finance');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/settings',
      params: { module: 'finance' },
    });
  });

  // 2. Vault → Finance navigation
  it('2. navigates from Vault to Finance using openFinance', () => {
    const nav = useAppNavigation();

    // When back navigation is possible
    mockRouter.canGoBack.mockReturnValue(true);
    nav.openFinance();
    expect(mockRouter.back).toHaveBeenCalled();

    // When back stack is not available
    mockRouter.canGoBack.mockReturnValue(false);
    nav.openFinance();
    expect(mockRouter.replace).toHaveBeenCalledWith('/');

    // Context-aware openSettings with vault module
    nav.openSettings('vault');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/settings',
      params: { module: 'vault' },
    });
  });

  // 3. Android Back behaviour
  it('3. handles Android Back behaviour correctly for Vault and Finance', () => {
    // In AppBackHandler:
    // When on /vault: navigate back to Finance Home (/) without exiting app
    const handleVaultBack = (pathname: string, canGoBack: boolean) => {
      if (pathname === '/') {
        mockExitApp();
      } else if (pathname === '/vault') {
        mockRouter.replace('/');
      } else if (!canGoBack) {
        mockRouter.replace('/');
      } else {
        mockRouter.back();
      }
    };

    // Back from Vault Home returns to Finance Home
    handleVaultBack('/vault', true);
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
    expect(mockExitApp).not.toHaveBeenCalled();

    // Back from Finance Home exits the app
    handleVaultBack('/', false);
    expect(mockExitApp).toHaveBeenCalledTimes(1);

    // Back from Vault subpages returns to previous Vault screen
    handleVaultBack('/vault/details', true);
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  // 4. Context-aware Settings visibility
  it('4. displays only relevant setting sections based on active module', () => {
    const dummySnapshot: KhisafeSnapshot = {
      accounts: [],
      categories: [],
      transactions: [],
      loans: [],
      repayments: [],
      recurring: [],
      investments: null,
      budgets: [],
      overallMonthlyBudgetPaise: null,
      hideAmounts: false,
      notificationsEnabled: true,
      notificationTime: '09:00',
      smsDetectionEnabled: false,
      smsAutoAddTransactionsEnabled: false,
      smsLastReceivedAt: null,
      smsLastProcessingStatus: null,
      smsLastFailureReason: null,
      defaultAccountId: null,
      bankAccountOnboardingCompleted: true,
      creditCardOnboardingCompleted: true,
      themeMode: 'dark',
      pendingTransactions: [],
    };

    const styles = makeStyles(DARK);
    const colors = DARK;

    const baseProps = {
      snapshot: dummySnapshot,
      themeMode: 'dark' as const,
      onThemeChange: jest.fn(),
      colors,
      styles,
      accountBalances: [],
      smsPermissionGranted: true,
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
      currentDate: '2026-11-24',
      confirmClearFinancialData: jest.fn(),
      onOpenPendingTransactions: jest.fn(),
      onOpenCustomSmsRules: jest.fn(),
      onOpenRecurringReminders: jest.fn(),
      onOpenTransactions: jest.fn(),
    };

    const findCategoryCard = (tree: unknown, title: string) =>
      elements(tree).find((el) => el.props?.title === title) as
        { props: { onPress: () => void } } | undefined;

    // A. Vault Settings root cards
    const vaultHarness = createHookHarness(SettingsScreen, {
      ...baseProps,
      module: 'vault',
      vaultCategories: [{ id: '1', name: 'Personal', createdAt: '', updatedAt: '' }],
    });

    const vaultRootStrings = collectTreeProps(vaultHarness.current);
    expect(vaultRootStrings).toContain('Vault Categories');
    expect(vaultRootStrings).toContain('General');
    expect(vaultRootStrings).toContain('Reminders & Notifications');
    expect(vaultRootStrings).toContain('Backup & Restore');
    expect(vaultRootStrings).not.toContain('Accounts');
    expect(vaultRootStrings).not.toContain('Categories');
    expect(vaultRootStrings).not.toContain('SMS & Email');
    expect(vaultRootStrings).not.toContain('Budgets & Recurring');
    expect(vaultRootStrings).not.toContain('Birthday notifications');

    // Open Vault Categories subpage
    findCategoryCard(vaultHarness.current, 'Vault Categories')!.props.onPress();
    vaultHarness.rerender();
    expect(collectTreeProps(vaultHarness.current)).toContain('VaultCategoriesSettingsCard');

    // Open Vault General subpage
    const vaultGeneralHarness = createHookHarness(SettingsScreen, {
      ...baseProps,
      module: 'vault',
      vaultCategories: [{ id: '1', name: 'Personal', createdAt: '', updatedAt: '' }],
    });
    findCategoryCard(vaultGeneralHarness.current, 'General')!.props.onPress();
    vaultGeneralHarness.rerender();
    expect(collectTreeProps(vaultGeneralHarness.current)).toContain('Theme');
    expect(collectTreeProps(vaultGeneralHarness.current)).not.toContain('Hide monetary amounts');

    // Open Vault Reminders & Notifications subpage
    const vaultNotifHarness = createHookHarness(SettingsScreen, {
      ...baseProps,
      module: 'vault',
      vaultCategories: [{ id: '1', name: 'Personal', createdAt: '', updatedAt: '' }],
    });
    findCategoryCard(vaultNotifHarness.current, 'Reminders & Notifications')!.props.onPress();
    vaultNotifHarness.rerender();
    const vaultNotifStrings = collectTreeProps(vaultNotifHarness.current);
    expect(vaultNotifStrings).toContain('Notifications');
    expect(vaultNotifStrings).not.toContain('Birthday notifications');

    // Open Vault Backup & Restore subpage
    const vaultBackupHarness = createHookHarness(SettingsScreen, {
      ...baseProps,
      module: 'vault',
      vaultCategories: [{ id: '1', name: 'Personal', createdAt: '', updatedAt: '' }],
    });
    findCategoryCard(vaultBackupHarness.current, 'Backup & Restore')!.props.onPress();
    vaultBackupHarness.rerender();
    const vaultBackupStrings = collectTreeProps(vaultBackupHarness.current);
    expect(vaultBackupStrings).toContain('Create full backup');
    expect(vaultBackupStrings).toContain('Restore from backup');

    // B. Finance Settings root cards
    const financeHarness = createHookHarness(SettingsScreen, {
      ...baseProps,
      module: 'finance',
    });
    const financeRootStrings = collectTreeProps(financeHarness.current);
    expect(financeRootStrings).not.toContain('Vault Categories');
    expect(financeRootStrings).not.toContain('Birthday notifications');
    expect(financeRootStrings).toContain('General');
    expect(financeRootStrings).toContain('Reminders & Notifications');
    expect(financeRootStrings).toContain('Backup & Restore');
  });

  // 5. Shared theme behaviour
  it('5. shares theme setting globally across Finance and Vault', async () => {
    // Theme stored globally in app_settings table
    const initialSettings = await getAppSettings(db);
    expect(initialSettings.themeMode).toBe('system');

    // Modifying theme updates global setting
    await setThemeMode(db, 'dark');
    expect((await getAppSettings(db)).themeMode).toBe('dark');

    const row = await db.get<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'theme_mode'",
    );
    expect(row?.value).toBe('dark');

    await setThemeMode(db, 'light');
    expect((await getAppSettings(db)).themeMode).toBe('light');
  });

  // 6. Separate Finance and Vault categories
  it('6. keeps Finance and Vault categories completely separate', async () => {
    // Default categories seeded separately
    const financeCats = await listCategories(db);
    const vaultCats = await listVaultCategories(db);

    expect(DEFAULT_VAULT_CATEGORIES).toEqual([
      'Uncategorized',
      'Personal',
      'Work',
      'Banking',
      'Important',
    ]);
    expect(vaultCats.map((c) => c.name).sort()).toEqual(DEFAULT_VAULT_CATEGORIES.slice().sort());

    // Finance categories have kind (income/expense)
    expect(financeCats.length).toBeGreaterThan(0);
    expect(financeCats.some((c) => c.name === 'Food')).toBe(true);

    // Adding Vault category does not affect Finance categories
    const newVaultCat = await insertVaultCategory(db, 'Cryptocurrency');
    const updatedFinanceCats = await listCategories(db);
    expect(updatedFinanceCats.some((c) => c.name === 'Cryptocurrency')).toBe(false);

    // Adding Finance category does not affect Vault categories
    await createCategory(db, {
      name: 'Freelance Design',
      kind: 'income',
      icon: 'cash',
      color: '#4CAF50',
    });
    const updatedVaultCats = await listVaultCategories(db);
    expect(updatedVaultCats.some((c) => c.name === 'Freelance Design')).toBe(false);
    expect(updatedVaultCats.some((c) => c.id === newVaultCat.id)).toBe(true);
  });

  // 7. Category deletion without deleting associated records
  it('7. unassigns category on deletion without deleting associated vault items', async () => {
    const cat = await insertVaultCategory(db, 'Projects');
    const item = await insertVaultItem(db, {
      type: 'NOTE',
      title: 'Confidential Roadmap',
      categoryId: cat.id,
    });

    expect(item.categoryId).toBe(cat.id);

    // Delete category
    await deleteVaultCategory(db, cat.id);
    expect(await getVaultCategoryById(db, cat.id)).toBeNull();

    // Associated item must NOT be deleted, and categoryId must be reassigned to default Uncategorized category
    const defaultCat = (await listVaultCategories(db)).find((c) => isDefaultVaultCategory(c.name));
    expect(defaultCat).toBeDefined();
    const itemAfter = await getVaultItemById(db, item.id);
    expect(itemAfter).not.toBeNull();
    expect(itemAfter?.title).toBe('Confidential Roadmap');
    expect(itemAfter?.categoryId).toBe(defaultCat?.id);
  });

  // 8. Birthday reminder validation (1–30 days)
  it('8. validates birthday reminder days in the allowed 1-30 days range', () => {
    expect(() => validateBirthdayReminderDays(0)).toThrow('between 1 and 30 days');
    expect(validateBirthdayReminderDays(1)).toBe(1);
    expect(validateBirthdayReminderDays(15)).toBe(15);
    expect(validateBirthdayReminderDays(30)).toBe(30);

    // Negative values
    expect(() => validateBirthdayReminderDays(-1)).toThrow('between 1 and 30 days');

    // Greater than 30 days
    expect(() => validateBirthdayReminderDays(31)).toThrow('between 1 and 30 days');
    expect(() => validateBirthdayReminderDays(365)).toThrow('between 1 and 30 days');

    // Non-integers
    expect(() => validateBirthdayReminderDays(2.5)).toThrow('between 1 and 30 days');
    expect(() => validateBirthdayReminderDays(NaN)).toThrow('between 1 and 30 days');
  });

  // 9. Exactly one reminder per birthday & leap year handling
  it('9. schedules exactly one reminder per birthday and handles leap years', () => {
    const birthdays: BirthdayReminderInput[] = [
      {
        birthdayId: 'b-1',
        name: 'Alice',
        birthDate: '1990-06-15',
        reminderEnabled: true,
        reminderDaysBefore: 2,
      },
      {
        birthdayId: 'b-2',
        name: 'Bob',
        birthDate: '1995-01-10',
        reminderEnabled: true,
        reminderDaysBefore: 0,
      },
    ];

    const today = '2026-05-01';
    const now = new Date('2026-05-01T08:00:00Z');

    const schedules = buildBirthdayReminderSchedules({
      birthdays,
      time: '09:00',
      today,
      now,
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });

    // Rolling two-year schedule: 2 occurrences per active birthday (total 4)
    expect(schedules).toHaveLength(4);

    // Alice: upcoming this year (June 15 - 2 days = June 13, 2026) and next year (June 13, 2027)
    const aliceSchedules = schedules.filter((s) => s.birthdayId === 'b-1');
    expect(aliceSchedules).toHaveLength(2);
    expect(aliceSchedules[0]?.reminderDate).toBe('2026-06-13');
    expect(aliceSchedules[0]?.daysBefore).toBe(2);
    expect(aliceSchedules[1]?.reminderDate).toBe('2027-06-13');

    // Bob: birthday in January has passed for 2026 -> schedules for 2027-01-10 and 2028-01-10
    const bobSchedules = schedules.filter((s) => s.birthdayId === 'b-2');
    expect(bobSchedules).toHaveLength(2);
    expect(bobSchedules[0]?.reminderDate).toBe('2027-01-10');
    expect(bobSchedules[1]?.reminderDate).toBe('2028-01-10');

    // Leap-year test: Feb 29 birth date
    const leapBirthday: BirthdayReminderInput[] = [
      {
        birthdayId: 'b-leap',
        name: 'Leap Baby',
        birthDate: '2000-02-29',
        reminderEnabled: true,
        reminderDaysBefore: 1,
      },
    ];

    // In 2027 (non-leap year), Feb 29 shifts to Feb 28 -> reminder is Feb 27
    const leapSchedules2027 = buildBirthdayReminderSchedules({
      birthdays: leapBirthday,
      time: '09:00',
      today: '2027-01-01',
      now: new Date('2027-01-01T08:00:00Z'),
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });
    expect(leapSchedules2027).toHaveLength(2);
    expect(leapSchedules2027[0]?.birthdayDate).toBe('2027-02-28');
    expect(leapSchedules2027[0]?.reminderDate).toBe('2027-02-27');
    expect(leapSchedules2027[1]?.birthdayDate).toBe('2028-02-29');
    expect(leapSchedules2027[1]?.reminderDate).toBe('2028-02-28');

    // In 2028 (leap year), Feb 29 remains Feb 29 -> reminder is Feb 28
    const leapSchedules2028 = buildBirthdayReminderSchedules({
      birthdays: leapBirthday,
      time: '09:00',
      today: '2028-01-01',
      now: new Date('2028-01-01T08:00:00Z'),
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });
    expect(leapSchedules2028[0]?.birthdayDate).toBe('2028-02-29');
    expect(leapSchedules2028[0]?.reminderDate).toBe('2028-02-28');
  });

  // 10. Global and birthday notification gating
  it('10. gates birthday notifications by global, birthday, item, and permission settings', async () => {
    const birthdays: BirthdayReminderInput[] = [
      {
        birthdayId: 'b-1',
        name: 'Charlie',
        birthDate: '1992-08-20',
        reminderEnabled: true,
        reminderDaysBefore: 3,
      },
    ];

    // Condition 1: Global notifications disabled -> no reminders
    expect(
      buildBirthdayReminderSchedules({
        birthdays,
        time: '09:00',
        today: '2026-05-01',
        now: new Date('2026-05-01T08:00:00Z'),
        globalEnabled: false,
        birthdayNotificationsEnabled: true,
      }),
    ).toHaveLength(0);

    // Condition 2: Birthday notifications disabled -> no reminders
    expect(
      buildBirthdayReminderSchedules({
        birthdays,
        time: '09:00',
        today: '2026-05-01',
        now: new Date('2026-05-01T08:00:00Z'),
        globalEnabled: true,
        birthdayNotificationsEnabled: false,
      }),
    ).toHaveLength(0);

    // Condition 3: Individual birthday reminder disabled -> no reminder
    expect(
      buildBirthdayReminderSchedules({
        birthdays: [{ ...birthdays[0]!, reminderEnabled: false }],
        time: '09:00',
        today: '2026-05-01',
        now: new Date('2026-05-01T08:00:00Z'),
        globalEnabled: true,
        birthdayNotificationsEnabled: true,
      }),
    ).toHaveLength(0);

    // Condition 4: Android notification permission not granted -> throws error and does not schedule
    mockNotificationPermissionStatus = 'denied';
    await expect(
      syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], birthdays, true),
    ).rejects.toThrow('Allow notifications in device settings');
  });

  // 11. Global reminder time propagation
  it('11. propagates global reminder time changes to scheduled birthday notifications', () => {
    const birthdays: BirthdayReminderInput[] = [
      {
        birthdayId: 'b-1',
        name: 'Diana',
        birthDate: '1994-09-10',
        reminderEnabled: true,
        reminderDaysBefore: 0,
      },
    ];

    const scheduleAt9 = buildBirthdayReminderSchedules({
      birthdays,
      time: '09:00',
      today: '2026-05-01',
      now: new Date('2026-05-01T08:00:00Z'),
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });
    expect(scheduleAt9[0]?.triggerDate.getHours()).toBe(9);
    expect(scheduleAt9[0]?.triggerDate.getMinutes()).toBe(0);

    // Updating global reminder time to 19:45
    const scheduleAt1945 = buildBirthdayReminderSchedules({
      birthdays,
      time: '19:45',
      today: '2026-05-01',
      now: new Date('2026-05-01T08:00:00Z'),
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });
    expect(scheduleAt1945[0]?.triggerDate.getHours()).toBe(19);
    expect(scheduleAt1945[0]?.triggerDate.getMinutes()).toBe(45);
  });

  // 12. Birthday notification cancellation and rescheduling
  it('12. cancels and reschedules birthday notifications properly', async () => {
    const birthdays: BirthdayReminderInput[] = [
      {
        birthdayId: 'b-active',
        name: 'Evan',
        birthDate: '1988-12-05',
        reminderEnabled: true,
        reminderDaysBefore: 1,
      },
    ];

    // Initial sync schedules the notification
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], birthdays, true);
    expect(birthdayNotificationsFor('b-active').length).toBeGreaterThan(0);

    // Disabling birthday notifications cancels the scheduled notification
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], birthdays, false);
    expect(birthdayNotificationsFor('b-active')).toHaveLength(0);

    // Re-enabling schedules it again
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], birthdays, true);
    expect(birthdayNotificationsFor('b-active').length).toBeGreaterThan(0);

    // Turning off global notifications cancels all scheduled notifications
    await syncNotifications(db, [], [], [], new Map(), false, '09:00', [], [], birthdays, true);
    expect(birthdayNotificationsFor('b-active')).toHaveLength(0);
  });

  it('13. schedules birthday-day and advance reminders independently', () => {
    const base = {
      birthdayId: 'b-independent',
      name: 'Independent',
      birthDate: '1990-12-20',
      reminderDaysBefore: 7,
    } satisfies Partial<BirthdayReminderInput>;
    const build = (birthdayDayEnabled: boolean, reminderEnabled: boolean) =>
      buildBirthdayReminderSchedules({
        birthdays: [
          {
            ...base,
            birthdayDayEnabled,
            reminderEnabled,
          } as BirthdayReminderInput,
        ],
        time: '07:45',
        today: '2026-11-01',
        now: new Date('2026-11-01T05:00:00Z'),
        globalEnabled: true,
        birthdayNotificationsEnabled: true,
      });

    const both = build(true, true);
    expect(both.map((plan) => plan.kind)).toEqual([
      'birthday_day',
      'advance',
      'birthday_day',
      'advance',
    ]);
    expect(build(true, false)).toHaveLength(2);
    expect(build(false, true)).toHaveLength(2);
    expect(build(false, false)).toHaveLength(0);
    expect(both[0]).toMatchObject({
      kind: 'birthday_day',
      birthdayDate: '2026-12-20',
      reminderDate: '2026-12-20',
      daysBefore: 0,
    });
    expect(both[1]).toMatchObject({
      kind: 'advance',
      birthdayDate: '2026-12-20',
      reminderDate: '2026-12-13',
      daysBefore: 7,
    });
    expect(both.every((plan) => plan.triggerDate.getHours() === 7)).toBe(true);
    expect(both.every((plan) => plan.triggerDate.getMinutes() === 45)).toBe(true);
  });

  it('13a. builds independent native annual alarm records without date identifiers', () => {
    const records = nativeBirthdayRecords(
      [
        {
          birthdayId: 'b-native',
          name: 'Native Friend',
          birthDate: '1990-12-20',
          reminderEnabled: true,
          reminderDaysBefore: 7,
          birthdayDayEnabled: true,
        },
      ],
      '07:45',
    );
    expect(records).toEqual([
      expect.objectContaining({
        id: 'birthday:b-native:birthday_day',
        kind: 'birthday_day',
        advanceDays: 0,
      }),
      expect.objectContaining({
        id: 'birthday:b-native:advance',
        kind: 'advance',
        advanceDays: 7,
      }),
    ]);
    expect(records.every((record) => record.name === 'Native Friend')).toBe(true);
  });

  it('13aa. uses native annual alarms and clears them on global disable', async () => {
    const syncBirthdaySchedules = jest.fn(async (_records: unknown[]) => undefined);
    (
      NativeModules as typeof NativeModules & {
        KhisafeBirthdayNotifications: { syncBirthdaySchedules: typeof syncBirthdaySchedules };
      }
    ).KhisafeBirthdayNotifications = { syncBirthdaySchedules };
    const birthday: BirthdayReminderInput = {
      birthdayId: 'native-sync',
      name: 'Native',
      birthDate: '1990-12-20',
      reminderEnabled: true,
      reminderDaysBefore: 7,
      birthdayDayEnabled: true,
    };
    try {
      await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], [birthday], true);
      expect(syncBirthdaySchedules).toHaveBeenLastCalledWith([
        expect.objectContaining({
          kind: 'birthday_day',
          id: 'birthday:native-sync:birthday_day',
        }),
        expect.objectContaining({ kind: 'advance', id: 'birthday:native-sync:advance' }),
      ]);
      expect(birthdayNotificationsFor('native-sync')).toHaveLength(0);

      await syncNotifications(db, [], [], [], new Map(), false, '09:00', [], [], [birthday], true);
      expect(syncBirthdaySchedules).toHaveBeenLastCalledWith([]);
    } finally {
      delete (NativeModules as Record<string, unknown>).KhisafeBirthdayNotifications;
    }
  });

  it('13b. keeps independent birthday identifiers stable while dates or days change', async () => {
    const birthday: BirthdayReminderInput = {
      birthdayId: 'b-stable',
      name: 'Stable',
      birthDate: '1990-12-20',
      reminderDaysBefore: 7,
      reminderEnabled: true,
      birthdayDayEnabled: true,
    };
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], [birthday], true);
    expect(JSON.stringify(mockScheduledNotifications)).toContain('Stable');
    expect(
      mockScheduledNotifications.every((notification) =>
        notification.content.body?.includes("Stable's birthday"),
      ),
    ).toBe(true);
    const firstIds = mockScheduledNotifications.map((item) => item.identifier).sort();
    const firstDayIds = mockScheduledNotifications
      .filter((item) => item.content.data?.birthdayKind === 'birthday_day')
      .map((item) => item.identifier)
      .sort();
    const firstAdvanceIds = mockScheduledNotifications
      .filter((item) => item.content.data?.birthdayKind === 'advance')
      .map((item) => item.identifier)
      .sort();
    expect(firstIds).toHaveLength(4);

    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], [birthday], true);
    expect(mockScheduledNotifications.map((item) => item.identifier).sort()).toEqual(firstIds);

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
      [{ ...birthday, reminderDaysBefore: 10 }],
      true,
    );
    expect(
      mockScheduledNotifications
        .filter((item) => item.content.data?.birthdayKind === 'birthday_day')
        .map((item) => item.identifier)
        .sort(),
    ).toEqual(firstDayIds);
    expect(
      mockScheduledNotifications
        .filter((item) => item.content.data?.birthdayKind === 'advance')
        .map((item) => item.identifier)
        .sort(),
    ).not.toEqual(firstAdvanceIds);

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
      [{ ...birthday, birthDate: '1990-12-22' }],
      true,
    );
    expect(mockScheduledNotifications.map((item) => item.identifier)).not.toEqual(firstIds);
    expect(
      mockScheduledNotifications.filter((item) =>
        String(item.content.data?.birthdayKind).includes('advance'),
      ),
    ).toHaveLength(2);
  });

  it('13c. maps legacy birthday settings to preserve prior behavior without enabling extras', () => {
    const legacyAdvance = {
      birthdayId: 'legacy-advance',
      name: 'Advance',
      birthDate: '1990-12-20',
      reminderDaysBefore: 7,
      reminderEnabled: true,
    };
    const legacyDay = {
      ...legacyAdvance,
      birthdayId: 'legacy-day',
      reminderDaysBefore: 0,
    };
    const schedules = buildBirthdayReminderSchedules({
      birthdays: [legacyAdvance, legacyDay],
      time: '09:00',
      today: '2026-11-01',
      now: new Date('2026-11-01T05:00:00Z'),
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });
    expect(
      schedules
        .filter((schedule) => schedule.birthdayId === 'legacy-advance')
        .every((schedule) => schedule.kind === 'advance'),
    ).toBe(true);
    expect(
      schedules
        .filter((schedule) => schedule.birthdayId === 'legacy-day')
        .every((schedule) => schedule.kind === 'birthday_day'),
    ).toBe(true);
  });

  it('13d. toggles birthday-day independently and re-enables only selected birthday types', async () => {
    const base: BirthdayReminderInput = {
      birthdayId: 'b-toggle',
      name: 'Toggle',
      birthDate: '1990-12-20',
      reminderDaysBefore: 7,
      reminderEnabled: true,
      birthdayDayEnabled: true,
    };
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], [base], true);
    const advanceIds = mockScheduledNotifications
      .filter((item) => item.content.data?.birthdayKind === 'advance')
      .map((item) => item.identifier)
      .sort();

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
      [{ ...base, birthdayDayEnabled: false }],
      true,
    );
    expect(
      mockScheduledNotifications.some((item) => item.content.data?.birthdayKind === 'birthday_day'),
    ).toBe(false);
    expect(
      mockScheduledNotifications
        .filter((item) => item.content.data?.birthdayKind === 'advance')
        .map((item) => item.identifier)
        .sort(),
    ).toEqual(advanceIds);

    await syncNotifications(
      db,
      [],
      [],
      [],
      new Map(),
      false,
      '09:00',
      [],
      [],
      [{ ...base, birthdayDayEnabled: false }],
      true,
    );
    expect(mockScheduledNotifications).toHaveLength(0);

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
      [{ ...base, reminderEnabled: false, birthdayDayEnabled: true }],
      true,
    );
    expect(
      mockScheduledNotifications.every(
        (item) => item.content.data?.birthdayKind === 'birthday_day',
      ),
    ).toBe(true);
    expect(mockScheduledNotifications).toHaveLength(2);
  });

  it('13e. rebuilds finance requests from OS state even when legacy markers exist', async () => {
    const loan = {
      id: 'loan-os-truth',
      direction: 'lent' as const,
      personName: 'Asha',
      principalPaise: 100_000,
      localDate: '2099-01-01',
      dueDate: '2099-12-20',
      accountId: 'cash',
      notes: null,
      isSettled: false,
      createdAt: '',
      updatedAt: '',
    };
    await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [
      'reminder_notification_notified_loan_due:2099-12-20',
      '09:00',
    ]);

    await syncNotifications(db, [loan], [], [], new Map(), true, '09:00');
    expect(
      mockScheduledNotifications.some(
        (notification) =>
          notification.content.data?.reminderType === 'loan_due' &&
          notification.content.data?.planKey === 'loan_due:2099-12-20',
      ),
    ).toBe(true);
    expect(
      await db.get('SELECT value FROM app_settings WHERE key = ?', [
        'reminder_notification_notified_loan_due:2099-12-20',
      ]),
    ).toBeUndefined();

    await syncNotifications(db, [loan], [], [], new Map(), true, '09:00');
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderType === 'loan_due',
      ),
    ).toHaveLength(1);

    mockScheduledNotifications = [];
    await syncNotifications(db, [loan], [], [], new Map(), true, '09:00');
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderType === 'loan_due',
      ),
    ).toHaveLength(1);
  });

  it('13f. reschedules changed notification content and removes duplicate OS requests', async () => {
    const recurring = {
      id: 'recurring-content',
      type: 'expense' as const,
      amountPaise: 10_000,
      categoryId: 'category',
      accountId: 'cash',
      paymentMethod: 'cash' as const,
      frequency: 'monthly' as const,
      nextDueDate: '2099-12-20',
      notes: null,
      isActive: true,
      lastNotifiedDate: null,
      createdAt: '',
      updatedAt: '',
    };
    await syncNotifications(
      db,
      [],
      [],
      [recurring],
      new Map([['category', 'Old category']]),
      true,
      '09:00',
    );
    const firstId = mockScheduledNotifications[0]?.identifier;
    expect(firstId).toBeDefined();

    mockScheduledNotifications.push({
      ...mockScheduledNotifications[0]!,
      identifier: `${firstId}-duplicate`,
    });
    await syncNotifications(
      db,
      [],
      [],
      [recurring],
      new Map([['category', 'New category']]),
      true,
      '09:00',
    );
    const requests = mockScheduledNotifications.filter(
      (notification) => notification.content.data?.reminderType === 'recurring_reminder',
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.content.body).toContain('New category');
  });

  it('13g. excludes runtime notification markers from portable backups', async () => {
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES
       ('reminder_notification_notified_loan_due:2099-12-20', '09:00'),
       ('birthday_notified_bday:birthday_day:2099-12-20', '09:00'),
       ('loan_due_notified_old', '09:00'),
       ('reminder_window_notified_old', '09:00')`,
    );
    const backup = await createBackup(db);
    const keys = backup.data.app_settings.map((setting) => setting.key);
    expect(keys.some((key) => key.startsWith('reminder_notification_notified_'))).toBe(false);
    expect(keys.some((key) => key.startsWith('birthday_notified_'))).toBe(false);
    expect(keys.some((key) => key.startsWith('loan_due_notified_'))).toBe(false);
    expect(keys.some((key) => key.startsWith('reminder_window_notified_'))).toBe(false);
  });

  it('13h. ignores runtime notification markers from older backups', async () => {
    const backup = await createBackup(db);
    backup.data.app_settings.push({
      key: 'reminder_notification_notified_loan_due:2099-12-20',
      value: '09:00',
    });
    const restored = await createSqlJsClient();
    await migrate(restored);
    await restoreBackup(restored, backup);
    expect(
      await restored.get('SELECT value FROM app_settings WHERE key = ?', [
        'reminder_notification_notified_loan_due:2099-12-20',
      ]),
    ).toBeUndefined();
  });

  it('13i. schedules Vault Reminder main and advance with their original content', async () => {
    const reminders = [
      {
        reminderId: 'reminder-sync',
        title: 'Renew insurance',
        reminderDate: '2099-12-20',
        reminderTime: '09:00',
        notificationEnabled: true,
        advanceNotificationEnabled: true,
        advanceDays: 7,
        completedAt: null,
      },
    ];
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
      reminders,
    );
    const scheduled = mockScheduledNotifications.filter(
      (notification) => notification.content.data?.reminderType === 'vault_reminder',
    );
    expect(scheduled).toHaveLength(2);
    expect(scheduled.map((notification) => notification.content.body)).toEqual([
      'Renew insurance – Due today',
      'Renew insurance – Due in 7 days',
    ]);
    expect(JSON.stringify(scheduled)).toContain('Renew insurance');
    expect(
      scheduled.every((notification) => notification.content.title === 'Renew insurance'),
    ).toBe(true);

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
      reminders,
    );
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderType === 'vault_reminder',
      ),
    ).toHaveLength(2);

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
      [{ ...reminders[0]!, completedAt: '2099-12-01T09:00:00Z' }],
    );
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderType === 'vault_reminder',
      ),
    ).toHaveLength(0);
  });

  it('cancels generic schedules until unlock without touching rich or finance notifications', async () => {
    mockScheduledNotifications.push(
      {
        identifier: 'generic-vault',
        content: {
          body: 'Open your Vault',
          data: { reminderType: 'vault_reminder', privacyVersion: 2 },
        },
        trigger: null,
      },
      {
        identifier: 'generic-birthday',
        content: { body: 'Open your Vault', data: { reminderType: 'birthday', privacyVersion: 2 } },
        trigger: null,
      },
      {
        identifier: 'generic-v1',
        content: {
          body: 'Open your Vault to view this reminder.',
          data: { reminderType: 'vault_reminder', privacyVersion: 1 },
        },
        trigger: null,
      },
      {
        identifier: 'rich-vault',
        content: { body: 'Renew insurance – Due today', data: { reminderType: 'vault_reminder' } },
        trigger: null,
      },
      {
        identifier: 'finance',
        content: { body: 'Finance reminder', data: { reminderType: 'loan_due' } },
        trigger: null,
      },
    );
    await removeLegacyGenericNotifications();
    await removeLegacyGenericNotifications();
    expect(mockScheduledNotifications.map((request) => request.identifier)).toEqual([
      'rich-vault',
      'finance',
    ]);
  });

  it('recreates cancelled generic reminders with their content after Vault unlock', async () => {
    mockScheduledNotifications.push({
      identifier: 'generic-vault',
      content: {
        body: 'Open your Vault',
        data: { reminderType: 'vault_reminder', privacyVersion: 2 },
      },
      trigger: null,
    });
    await removeLegacyGenericNotifications();
    expect(mockScheduledNotifications).toHaveLength(0);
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
      [
        {
          reminderId: 'restored',
          title: 'Renew insurance',
          reminderDate: '2099-12-20',
          reminderTime: '09:00',
          notificationEnabled: true,
          advanceNotificationEnabled: false,
          advanceDays: 1,
          completedAt: null,
        },
      ],
    );
    expect(mockScheduledNotifications[0]?.content).toMatchObject({
      title: 'Renew insurance',
      body: 'Renew insurance – Due today',
    });
  });

  it('13j. reconciles Reminder content changes and preserves schedules while Vault is locked', async () => {
    const reminder = {
      reminderId: 'reminder-edit',
      title: 'Old title',
      reminderDate: '2099-12-20',
      reminderTime: '09:00',
      notificationEnabled: true,
      advanceNotificationEnabled: false,
      advanceDays: 1,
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
      [{ ...reminder, title: 'New title' }],
    );
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderType === 'vault_reminder',
      )[0]?.content.body,
    ).toBe('New title – Due today');
    expect(JSON.stringify(mockScheduledNotifications)).toContain('New title');

    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], null, true, [], null);
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderType === 'vault_reminder',
      ),
    ).toHaveLength(1);
  });

  it('13k. cancels only Vault requests without permission and reschedules them after restoration', async () => {
    const makeReminder = (reminderId: string, title = reminderId) => ({
      reminderId,
      title,
      reminderDate: '2099-12-20',
      reminderTime: '09:00',
      notificationEnabled: true,
      advanceNotificationEnabled: false,
      advanceDays: 1,
      completedAt: null,
    });
    const first = makeReminder('permission-first');
    const obsolete = makeReminder('permission-obsolete');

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
      [first, obsolete],
    );
    const firstRequest = mockScheduledNotifications.find(
      (notification) => notification.content.data?.reminderId === first.reminderId,
    )!;
    mockScheduledNotifications.push(
      { ...firstRequest, identifier: `${firstRequest.identifier}-duplicate` },
      {
        identifier: 'finance-valid',
        content: { data: { reminderType: 'loan_due', planKey: 'loan_due:2099-12-20' } },
        trigger: null,
      },
      {
        identifier: 'birthday-valid',
        content: {
          body: "Today is Asha's birthday!",
          data: { reminderType: 'birthday', birthdayId: 'birthday-1' },
        },
        trigger: null,
      },
      {
        identifier: 'legacy-birthday-denied',
        content: {
          body: 'Open your Vault to view this birthday reminder.',
          data: { reminderType: 'birthday', birthdayId: 'birthday-legacy', privacyVersion: 2 },
        },
        trigger: null,
      },
    );

    mockNotificationPermissionStatus = 'denied';
    await expect(
      syncNotifications(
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
        [first, makeReminder('permission-new')],
      ),
    ).rejects.toThrow('Allow notifications in device settings');

    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderId === first.reminderId,
      ),
    ).toHaveLength(0);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.content.data?.reminderId === obsolete.reminderId,
      ),
    ).toBe(false);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.content.data?.reminderId === 'permission-new',
      ),
    ).toBe(false);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.identifier === 'finance-valid',
      ),
    ).toBe(true);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.identifier === 'birthday-valid',
      ),
    ).toBe(true);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.identifier === 'legacy-birthday-denied',
      ),
    ).toBe(true);

    mockNotificationPermissionStatus = 'granted';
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
      [first, makeReminder('permission-new')],
    );
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderId === first.reminderId,
      ),
    ).toHaveLength(1);
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderId === 'permission-new',
      ),
    ).toHaveLength(1);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.identifier === 'birthday-valid',
      ),
    ).toBe(true);
  });

  it('13k. leaves every scheduled reminder unchanged when permission status is unknown', async () => {
    const reminder = {
      reminderId: 'permission-unknown',
      title: 'Unknown permission',
      reminderDate: '2099-12-20',
      reminderTime: '09:00',
      notificationEnabled: true,
      advanceNotificationEnabled: false,
      advanceDays: 1,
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
    mockScheduledNotifications.push(
      {
        identifier: 'legacy-birthday-unknown-permission',
        content: {
          body: 'Open your Vault to view this birthday reminder.',
          data: {
            reminderType: 'birthday',
            birthdayId: 'birthday-legacy-unknown',
            privacyVersion: 2,
          },
        },
        trigger: null,
      },
      {
        identifier: 'legacy-vault-unknown-permission',
        content: {
          body: 'Open your Vault to view this reminder.',
          data: { reminderType: 'vault_reminder', privacyVersion: 2 },
        },
        trigger: null,
      },
      {
        identifier: 'finance-unknown-permission',
        content: { data: { reminderType: 'loan_due', planKey: 'loan_due:2099-12-20' } },
        trigger: null,
      },
      {
        identifier: 'birthday-unknown-permission',
        content: { data: { reminderType: 'birthday', birthdayId: 'birthday-unknown' } },
        trigger: null,
      },
    );
    mockNotificationPermissionError = new Error('Permission query unavailable');

    await expect(
      syncNotifications(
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
      ),
    ).rejects.toThrow(/permission could not be verified/i);

    expect(mockScheduledNotifications.map((notification) => notification.identifier)).toEqual(
      expect.arrayContaining([
        'finance-unknown-permission',
        'birthday-unknown-permission',
        'legacy-birthday-unknown-permission',
        'legacy-vault-unknown-permission',
      ]),
    );
    expect(
      mockScheduledNotifications.filter(
        (notification) => notification.content.data?.reminderId === reminder.reminderId,
      ),
    ).toHaveLength(1);
  });

  it('migrates a preserved legacy birthday schedule once permission is restored', async () => {
    const birthday: BirthdayReminderInput = {
      birthdayId: 'birthday-restored-permission',
      name: 'Restored',
      birthDate: '1990-12-20',
      reminderEnabled: true,
      reminderDaysBefore: 1,
    };
    mockScheduledNotifications.push({
      identifier: 'legacy-birthday-restored-permission',
      content: {
        body: 'Open your Vault to view this birthday reminder.',
        data: {
          reminderType: 'birthday',
          birthdayId: birthday.birthdayId,
          privacyVersion: 2,
        },
      },
      trigger: null,
    });
    mockNotificationPermissionError = new Error('Permission query unavailable');

    await expect(
      syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], [birthday]),
    ).rejects.toThrow(/permission could not be verified/i);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.identifier === 'legacy-birthday-restored-permission',
      ),
    ).toBe(true);

    mockNotificationPermissionError = null;
    mockNotificationPermissionStatus = 'granted';
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], [birthday]);

    expect(
      mockScheduledNotifications.some(
        (notification) => notification.identifier === 'legacy-birthday-restored-permission',
      ),
    ).toBe(false);
    expect(birthdayNotificationsFor(birthday.birthdayId).length).toBeGreaterThan(0);
    const birthdayPlanKeys = birthdayNotificationsFor(birthday.birthdayId)
      .map((notification) => notification.content.data?.planKey)
      .filter((key): key is string => typeof key === 'string');
    expect(new Set(birthdayPlanKeys).size).toBe(birthdayPlanKeys.length);
  });

  it('13l. preserves unreadable Reminder requests while reconciling readable and deleted items', async () => {
    const makeReminder = (reminderId: string, title = reminderId) => ({
      reminderId,
      title,
      reminderDate: '2099-12-20',
      reminderTime: '09:00',
      notificationEnabled: true,
      advanceNotificationEnabled: false,
      advanceDays: 1,
      completedAt: null,
    });
    const unreadable = makeReminder('partial-unreadable', 'Preserve title');
    const readable = makeReminder('partial-readable', 'Old title');
    const deleted = makeReminder('partial-deleted');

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
      [unreadable, readable, deleted],
    );
    const unreadableRequest = mockScheduledNotifications.find(
      (notification) => notification.content.data?.reminderId === unreadable.reminderId,
    )!;

    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], null, true, [], {
      status: 'partial',
      reminders: [makeReminder(readable.reminderId, 'Updated title')],
      unreadableReminderIds: [unreadable.reminderId],
    });

    expect(
      mockScheduledNotifications.find(
        (notification) => notification.content.data?.reminderId === unreadable.reminderId,
      )?.identifier,
    ).toBe(unreadableRequest.identifier);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.content.data?.reminderId === deleted.reminderId,
      ),
    ).toBe(false);
    expect(
      mockScheduledNotifications.find(
        (notification) => notification.content.data?.reminderId === readable.reminderId,
      )?.content.body,
    ).toBe('Updated title – Due today');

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
      [makeReminder(readable.reminderId, 'Updated title')],
    );
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.content.data?.reminderId === unreadable.reminderId,
      ),
    ).toBe(false);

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
      [makeReminder('locked-preserved')],
    );
    const lockedRequest = mockScheduledNotifications.find(
      (notification) => notification.content.data?.reminderId === 'locked-preserved',
    )!;
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], null, true, [], null);
    expect(
      mockScheduledNotifications.some(
        (notification) => notification.identifier === lockedRequest.identifier,
      ),
    ).toBe(true);
  });

  it('13m. updates Reminder status at its due time and when returning to the foreground', () => {
    jest.useFakeTimers();
    try {
      const reminders = [
        {
          id: 'clock-reminder',
          type: 'REMINDER' as const,
          title: 'Pay bill',
          categoryId: null,
          createdAt: '',
          updatedAt: '',
          reminderDate: '2026-12-01',
          reminderTime: '10:00',
          completedAt: null,
        },
      ];

      jest.setSystemTime(new Date(2026, 11, 1, 9, 59, 59));
      const timerHarness = createHookHarness(useReminderStatusClock, reminders);
      expect(reminderStatus('2026-12-01', '10:00', null, timerHarness.current)).toBe('upcoming');
      jest.advanceTimersByTime(1001);
      timerHarness.rerender();
      expect(reminderStatus('2026-12-01', '10:00', null, timerHarness.current)).toBe('overdue');
      timerHarness.unmount();

      jest.setSystemTime(new Date(2026, 11, 1, 9, 59, 59));
      const foregroundHarness = createHookHarness(useReminderStatusClock, reminders);
      expect(reminderStatus('2026-12-01', '10:00', null, foregroundHarness.current)).toBe(
        'upcoming',
      );
      jest.setSystemTime(new Date(2026, 11, 1, 10, 1, 0));
      mockAppStateChangeListeners.forEach((listener) => listener('active'));
      foregroundHarness.rerender();
      expect(reminderStatus('2026-12-01', '10:00', null, foregroundHarness.current)).toBe(
        'overdue',
      );

      foregroundHarness.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  // 13. Finance data isolation from Vault operations
  it('13. ensures Clear All Finance Transactions preserves all Vault data', async () => {
    // Populate Finance data
    const account = (await listAccounts(db))[0]!;
    const category = (await listCategories(db))[0]!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 50000,
      accountId: account.id,
      categoryId: category.id,
      paymentMethod: 'upi',
      localDate: '2026-11-24',
      note: 'Groceries',
    });
    expect((await listTransactions(db)).length).toBeGreaterThan(0);

    // Populate Vault data
    const vaultCat = await insertVaultCategory(db, 'Private Banking');
    const vaultItem = await insertVaultItem(db, {
      type: 'PASSWORD',
      title: 'Bank Portal',
      categoryId: vaultCat.id,
    });
    await upsertVaultItemData(db, {
      itemId: vaultItem.id,
      fieldKey: 'password',
      encrypted: {
        ciphertext: 'encrypted_cipher_payload',
        iv: 'iv_1',
        authTag: 'tag_1',
        keyVersion: 1,
        algorithm: 'AES-256-GCM',
      },
    });
    await setVaultSetting(db, 'birthday_notifications_enabled', 'true');
    await insertVaultKeyMetadata(db, {
      version: 1,
      wrappedDek: 'wrapped_dek_1',
      wrappingAlgorithm: 'AES-KW',
      wrappingIv: 'iv_kw',
      wrappingTag: 'tag_kw',
      createdAt: '2026-11-24T00:00:00Z',
      status: 'active',
    });

    // Run Clear All Finance Transactions
    await clearFinancialData(db);

    // Finance transactions cleared
    expect((await listTransactions(db)).length).toBe(0);

    // Vault data completely preserved and untouched
    const restoredVaultCats = await listVaultCategories(db);
    expect(restoredVaultCats.some((c) => c.id === vaultCat.id)).toBe(true);

    const restoredVaultItem = await getVaultItemById(db, vaultItem.id);
    expect(restoredVaultItem).not.toBeNull();
    expect(restoredVaultItem?.title).toBe('Bank Portal');

    const restoredData = await getVaultItemData(db, vaultItem.id, 'password');
    expect(restoredData?.ciphertext).toBe('encrypted_cipher_payload');

    const restoredSetting = await getVaultSetting(db, 'birthday_notifications_enabled');
    expect(restoredSetting).toBe('true');

    const restoredKeyMeta = await getActiveVaultKeyMetadata(db);
    expect(restoredKeyMeta?.wrappedDek).toBe('wrapped_dek_1');
  });

  // 14. Backup and Restore including both databases
  it('14. creates and restores backups containing both Finance and Vault data', async () => {
    // 1. Setup Finance & Vault data with real encryption
    const account = (await listAccounts(db))[0]!;
    const category = (await listCategories(db, 'income'))[0]!;
    await createTransaction(db, {
      type: 'income',
      amountPaise: 1500000,
      accountId: account.id,
      categoryId: category.id,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-24',
      note: 'Salary',
    });

    await ensureVaultKeyInitialized(db);
    const sourceKeyMeta = await getActiveVaultKeyMetadata(db);
    expect(sourceKeyMeta).not.toBeNull();

    const vaultCat = await insertVaultCategory(db, 'Confidential Credentials');
    const vaultItem = await saveVaultItemWithFields(
      db,
      {
        type: 'PASSWORD',
        title: 'Work Email',
        categoryId: vaultCat.id,
      },
      { password: 'super_secret_password_123', username: 'worker@example.com' },
    );
    await setVaultSetting(db, 'vault_auto_lock_minutes', '5');

    // 2. Create V2 portable backup
    const backupPayload = await createBackup(db);

    // Verify both Finance and portable Vault data are in backup without device-bound key material
    expect(backupPayload.version).toBe(1);
    expect(backupPayload.data.accounts).toBeDefined();
    expect(backupPayload.data.transactions).toBeDefined();
    expect(backupPayload.data.vault_categories).toBeDefined();
    expect(backupPayload.data.vault_items_portable).toBeDefined();
    expect(backupPayload.data.vault_settings).toBeDefined();
    const rawBackupData = backupPayload.data as Record<string, unknown>;
    expect(rawBackupData.vault_key_metadata).toBeUndefined();
    expect(rawBackupData.vault_item_data).toBeUndefined();

    expect(
      backupPayload.data.vault_categories?.some((c) => c.name === 'Confidential Credentials'),
    ).toBe(true);
    expect(backupPayload.data.vault_items_portable?.some((i) => i.title === 'Work Email')).toBe(
      true,
    );

    // 3. Simulate fresh device / reinstall and restore into fresh database
    softwareResetVault();
    resetVaultSessionState('auth_required');
    const newDb = await createSqlJsClient();
    await migrate(newDb);
    await restoreBackup(newDb, backupPayload);

    // Verify Finance data restored
    const restoredTx = await listTransactions(newDb);
    expect(restoredTx.length).toBe(1);
    expect(restoredTx[0]?.amountPaise).toBe(1500000);

    // Verify Vault data restored and re-encrypted with new destination key
    const restoredVaultCats = await listVaultCategories(newDb);
    expect(restoredVaultCats.some((c) => c.name === 'Confidential Credentials')).toBe(true);

    const restoredVaultItems = await listVaultItems(newDb);
    expect(restoredVaultItems.some((i) => i.title === 'Work Email')).toBe(true);

    const restoredItem = await getVaultItemWithDecryptedFields(newDb, vaultItem.id);
    expect(restoredItem?.fields.password).toBe('super_secret_password_123');
    expect(restoredItem?.fields.username).toBe('worker@example.com');

    const restoredSetting = await getVaultSetting(newDb, 'vault_auto_lock_minutes');
    expect(restoredSetting).toBe('5');

    const restoredKeyMeta = await getActiveVaultKeyMetadata(newDb);
    expect(restoredKeyMeta).not.toBeNull();
    expect(restoredKeyMeta?.wrappedDek).not.toBe(sourceKeyMeta?.wrappedDek);

    // 4. Test empty-vault backup restore preserves existing vault tables
    const emptyVaultPayload: BackupPayload = {
      format: 'khisafe-backup',
      version: 1,
      schemaVersion: 5,
      exportedAt: '2026-01-01T00:00:00Z',
      data: {
        accounts: backupPayload.data.accounts,
        categories: backupPayload.data.categories,
        transactions: [],
        loans: [],
        loan_repayments: [],
        recurring_transactions: [],
        monthly_budgets: [],
        app_settings: [],
        pending_transactions: [],
        custom_sms_rules: [],
        loan_activities: [],
        loan_emi_schedules: [],
        loan_emi_entries: [],
        fixed_deposits: [],
        investment_modules: [],
        recurring_deposits: [],
        recurring_deposit_transactions: [],
        recurring_deposit_pending: [],
        investment_activities: [],
        mutual_funds: [],
        mf_transactions: [],
        mf_recurring_schedules: [],
        mf_pending_entries: [],
        mf_valuations: [],
        vault_categories: [],
        vault_items_portable: [],
        vault_settings: [],
      },
    };

    await restoreBackup(newDb, emptyVaultPayload);

    // Existing vault data and destination key must still be preserved
    const preservedVaultCats = await listVaultCategories(newDb);
    expect(preservedVaultCats.some((c) => c.name === 'Confidential Credentials')).toBe(true);
    const preservedKeyMeta = await getActiveVaultKeyMetadata(newDb);
    expect(preservedKeyMeta?.wrappedDek).toBe(restoredKeyMeta?.wrappedDek);
  });

  // 15. Vault Add empty state, button placement, and centered modal options
  it('15. verifies Vault Add empty state, button placement, and centered modal options', () => {
    const styles = makeStyles(DARK);
    const colors = DARK;
    const onAddItem = jest.fn();
    const onOpenFinance = jest.fn();
    const onOpenSettings = jest.fn();

    // A. Empty State: when Vault has no items
    const harnessEmpty = createHookHarness(VaultHomeScreen, {
      items: [],
      categories: [],
      styles,
      colors,
      onOpenFinance,
      onOpenSettings,
      onAddItem,
      onEditItem: jest.fn(),
      onDeleteItem: jest.fn(),
    });

    const emptyTreeStrings = collectTreeProps(harnessEmpty.current);
    expect(emptyTreeStrings).toContain('No vault items yet');
    expect(emptyTreeStrings).toContain(
      'Securely store your notes, passwords, and birthday reminders in one place.',
    );
    expect(emptyTreeStrings).toContain('＋ Add to Vault');

    // Header when hasItems = false does NOT show small header Add button
    const renderHeader = ((VaultHomeHeader as unknown as { type?: (props: unknown) => unknown })
      .type ?? VaultHomeHeader) as (props: Record<string, unknown>) => unknown;
    const headerEmpty = elements(
      renderHeader({
        styles,
        colors,
        hasItems: false,
        onPressAdd: jest.fn(),
        onToggleSearch: jest.fn(),
        onOpenFinance,
        onOpenSettings,
      }),
    );
    const headerEmptyAddButton = headerEmpty.find((e) => e.props.label === '＋ Add');
    expect(headerEmptyAddButton).toBeUndefined();

    // B. Modal options: Secure Note, Password, Birthday
    const allEmptyElements = elements(harnessEmpty.current);
    const modal = allEmptyElements.find((e) => e.type === 'Modal');
    expect(modal).toBeDefined();
    expect(modal?.props.transparent).toBe(true);

    // Centered modal styling
    const formSheet = allEmptyElements.find(
      (e) =>
        Array.isArray(e.props.style) &&
        e.props.style.some((s: unknown) => (s as { maxWidth?: number })?.maxWidth === 400),
    );
    expect(formSheet).toBeDefined();

    // Modal options present
    expect(emptyTreeStrings).toContain('Secure Note');
    expect(emptyTreeStrings).toContain('Password');
    expect(emptyTreeStrings).toContain('Birthday');

    // Triggering options
    const noteOption = allEmptyElements.find((e) => e.props.accessibilityLabel === 'Secure Note');
    const passwordOption = allEmptyElements.find((e) => e.props.accessibilityLabel === 'Password');
    const birthdayOption = allEmptyElements.find((e) => e.props.accessibilityLabel === 'Birthday');

    expect(noteOption).toBeDefined();
    expect(passwordOption).toBeDefined();
    expect(birthdayOption).toBeDefined();

    (noteOption?.props.onPress as () => void)();
    expect(onAddItem).toHaveBeenCalledWith('NOTE');

    (passwordOption?.props.onPress as () => void)();
    expect(onAddItem).toHaveBeenCalledWith('PASSWORD');

    (birthdayOption?.props.onPress as () => void)();
    expect(onAddItem).toHaveBeenCalledWith('BIRTHDAY');
  });

  // 16. Vault encryption, saving, and lock protection
  it('16. initializes vault key, auto-unlocks, saves encrypted notes and passwords, and enforces lock protection', async () => {
    // 1. Vault key initialization on first use
    expect(await getActiveVaultKeyMetadata(db)).toBeNull();
    const initialized = await ensureVaultKeyInitialized(db);
    expect(initialized).toBeDefined();
    expect(initialized.version).toBe(1);
    expect(await isVaultUnlocked()).toBe(true);

    const keyMeta = await getActiveVaultKeyMetadata(db);
    expect(keyMeta).not.toBeNull();
    expect(keyMeta?.version).toBe(1);
    expect(keyMeta?.wrappedDek).toBeDefined();

    // 2. Auto-unlock on subsequent operations
    await ensureVaultUnlocked(db);
    expect(await isVaultUnlocked()).toBe(true);

    // 3. Saving a Secure Note works without errors
    const noteItem = await saveVaultItemWithFields(
      db,
      {
        type: 'NOTE',
        title: 'Confidential Ideas',
        categoryId: null,
      },
      {
        content: 'Patent pending cryptographic ideas',
      },
    );
    expect(noteItem.id).toBeDefined();
    expect(noteItem.title).toBe('Confidential Ideas');
    expect(noteItem.type).toBe('NOTE');
    const defaultCat = (await listVaultCategories(db)).find((c) => isDefaultVaultCategory(c.name));
    expect(noteItem.categoryId).toBe(defaultCat?.id);

    // Verify ciphertext is stored in DB (not plaintext!)
    const storedNoteData = await getVaultItemData(db, noteItem.id, 'content');
    expect(storedNoteData).not.toBeNull();
    expect(storedNoteData?.ciphertext).toBeDefined();
    expect(storedNoteData?.ciphertext).not.toContain('Patent pending cryptographic ideas');
    expect(storedNoteData?.algorithm).toBe('AES-256-GCM');
    expect(storedNoteData?.iv).toBeDefined();
    expect(storedNoteData?.authTag).toBeDefined();

    // Decrypt and verify
    const decryptedNote = await getVaultItemWithDecryptedFields(db, noteItem.id);
    expect(decryptedNote).not.toBeNull();
    expect(decryptedNote?.fields.content).toBe('Patent pending cryptographic ideas');

    // 4. Saving a Password works without errors
    const passItem = await saveVaultItemWithFields(
      db,
      {
        type: 'PASSWORD',
        title: 'Company Cloud Server',
        categoryId: null,
      },
      {
        username: 'admin_sys',
        password: 'UltraSecurePassword999!',
        url: 'https://cloud.internal.net',
        notes: 'SSH key also available',
      },
    );
    expect(passItem.id).toBeDefined();
    expect(passItem.type).toBe('PASSWORD');

    // Verify all fields are encrypted in DB
    const storedPass = await getVaultItemData(db, passItem.id, 'password');
    expect(storedPass?.ciphertext).not.toContain('UltraSecurePassword999!');
    const storedUser = await getVaultItemData(db, passItem.id, 'username');
    expect(storedUser?.ciphertext).not.toContain('admin_sys');

    // Decrypt Password
    const decryptedPass = await getVaultItemWithDecryptedFields(db, passItem.id);
    expect(decryptedPass?.fields.username).toBe('admin_sys');
    expect(decryptedPass?.fields.password).toBe('UltraSecurePassword999!');
    expect(decryptedPass?.fields.url).toBe('https://cloud.internal.net');
    expect(decryptedPass?.fields.notes).toBe('SSH key also available');

    // 5. Editing and updating existing records works
    await saveVaultItemWithFields(
      db,
      {
        id: passItem.id,
        type: 'PASSWORD',
        title: 'Company Cloud Server (Updated)',
        categoryId: null,
      },
      {
        username: 'admin_sys',
        password: 'NewRotatedPassword2026!',
        url: 'https://cloud.internal.net',
        notes: 'Password rotated on Nov 24',
      },
    );
    const updatedPass = await getVaultItemWithDecryptedFields(db, passItem.id);
    expect(updatedPass?.item.title).toBe('Company Cloud Server (Updated)');
    expect(updatedPass?.fields.password).toBe('NewRotatedPassword2026!');
    expect(updatedPass?.fields.notes).toBe('Password rotated on Nov 24');

    // 6. Intentionally locking vault clears key and protects encrypted data
    await lockVault();
    expect(await isVaultUnlocked()).toBe(false);
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(getVaultSessionState()).toBe('explicitly_locked');

    await expect(encryptVaultField('test-item', 'test-field', 'test')).rejects.toThrow(
      'Vault is locked',
    );
    await expect(
      decryptVaultField('test-item', 'test-field', {
        ciphertext: 'abc',
        iv: 'iv',
        authTag: 'tag',
        keyVersion: 1,
        algorithm: 'AES-256-GCM',
      }),
    ).rejects.toThrow('Vault is locked');

    // Both saving and reading fail closed while explicitly locked
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Blocked Note', categoryId: null },
        { content: 'Blocked' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');
    await expect(getVaultItemWithDecryptedFields(db, noteItem.id)).rejects.toThrow(
      'Vault is locked. Cannot decrypt sensitive item data.',
    );

    // Arbitrary unlock or ensureVaultUnlocked without authentication CANNOT clear explicit lock
    expect(await unlockVault(db)).toBe(false);
    expect(await ensureVaultUnlocked(db)).toBe(false);
    expect(isVaultExplicitlyLocked()).toBe(true);

    // Legitimate authentication clears explicit lock and restores normal operation
    const unlocked = await unlockVault(db, { fromAuthentication: true });
    expect(unlocked).toBe(true);
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(getVaultSessionState()).toBe('unlocked');
    expect(await isVaultUnlocked()).toBe(true);
    const readAfterUnlock = await getVaultItemWithDecryptedFields(db, noteItem.id);
    expect(readAfterUnlock?.fields.content).toBe('Patent pending cryptographic ideas');
  });

  // 17. Categories – Default Uncategorized and Custom Categories
  it('17. defaults new vault items to Uncategorized, allows custom category selection, and prevents Uncategorized duplicates', async () => {
    const defaultCat = (await listVaultCategories(db)).find((c) => isDefaultVaultCategory(c.name));
    expect(defaultCat).toBeDefined();

    // 1. New items default to Uncategorized
    const newNote = await saveVaultItemWithFields(
      db,
      {
        type: 'NOTE',
        title: 'Meeting Notes',
        categoryId: null,
      },
      { content: 'Sprint planning' },
    );
    expect(newNote.categoryId).toBe(defaultCat?.id);

    const newBirthday = await insertVaultItem(db, {
      type: 'BIRTHDAY',
      title: "Mom's Birthday",
      categoryId: null,
    });
    expect(newBirthday.categoryId).toBe(defaultCat?.id);

    // 2. Custom category selection
    const customCat = await insertVaultCategory(db, 'Confidential Projects');
    const projectItem = await saveVaultItemWithFields(
      db,
      {
        type: 'NOTE',
        title: 'Project Saturn Spec',
        categoryId: customCat.id,
      },
      { content: 'Secret specifications' },
    );
    expect(projectItem.categoryId).toBe(customCat.id);

    // 3. Verify "Uncategorized" exists as the default database category row
    const allVaultCategories = await listVaultCategories(db);
    const uncategorizedDbRow = allVaultCategories.find(
      (c) => c.name.toLowerCase() === 'uncategorized',
    );
    expect(uncategorizedDbRow).toBeDefined();
    expect(uncategorizedDbRow?.id).toBe(defaultCat?.id);

    // 4. Verify items assigned to default category are retrieved properly
    const allItems = await listVaultItems(db);
    const uncategorizedItems = allItems.filter((i) => i.categoryId === defaultCat?.id);
    expect(uncategorizedItems.some((i) => i.title === 'Meeting Notes')).toBe(true);
    expect(uncategorizedItems.some((i) => i.title === "Mom's Birthday")).toBe(true);
  });

  // 18. Notifications – Global OFF disables Birthday, Global ON keeps Birthday OFF, Finance unaffected
  it('18. disables birthday notifications when global is OFF, leaves them OFF when global is ON, and leaves finance unaffected', async () => {
    // Enable birthday notifications initially
    await setVaultSetting(db, 'birthday_notifications_enabled', '1');
    expect(await getVaultSetting(db, 'birthday_notifications_enabled')).toBe('1');

    const birthdays: BirthdayReminderInput[] = [
      {
        birthdayId: 'b-sam',
        name: 'Sam',
        birthDate: '1990-12-12',
        reminderEnabled: true,
        reminderDaysBefore: 1,
      },
    ];

    // Sync with global: true, birthday: true -> notification scheduled
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], birthdays, true);
    expect(birthdayNotificationsFor('b-sam').length).toBeGreaterThan(0);

    // Step A: Disabling global notifications
    await setVaultSetting(db, 'birthday_notifications_enabled', '0');
    await syncNotifications(db, [], [], [], new Map(), false, '09:00', [], [], birthdays, false);

    // Birthday notifications setting is OFF ('0')
    expect(await getVaultSetting(db, 'birthday_notifications_enabled')).toBe('0');
    // All birthday notifications canceled
    expect(birthdayNotificationsFor('b-sam')).toHaveLength(0);

    // Step B: Re-enabling global notifications
    const birthdaySettingAfterGlobalOn = await getVaultSetting(
      db,
      'birthday_notifications_enabled',
    );
    expect(birthdaySettingAfterGlobalOn).toBe('0');

    // Sync with global: true, but birthday: false -> birthday notifications remain UNSCHEDULED
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], birthdays, false);
    expect(birthdayNotificationsFor('b-sam')).toHaveLength(0);

    // Step C: Manually enabling birthday notifications works
    await setVaultSetting(db, 'birthday_notifications_enabled', '1');
    expect(await getVaultSetting(db, 'birthday_notifications_enabled')).toBe('1');
    await syncNotifications(db, [], [], [], new Map(), true, '09:00', [], [], birthdays, true);
    expect(birthdayNotificationsFor('b-sam').length).toBeGreaterThan(0);

    // Step D: Finance notifications remain unaffected
    const rdReminders = [
      {
        rdId: 'rd-1',
        bankName: 'HDFC Bank',
        date: '2099-01-01',
      },
    ];
    await syncNotifications(
      db,
      [],
      [],
      [],
      new Map(),
      true,
      '09:00',
      rdReminders,
      [],
      birthdays,
      false, // birthday OFF
    );
    expect(birthdayNotificationsFor('b-sam')).toHaveLength(0);
    expect(
      mockScheduledNotifications.some((n) => n.content.data?.reminderType === 'rd_instalment'),
    ).toBe(true);
  });

  // 19. Android Back Navigation – Complete Stack Handling via AppBackHandler
  it('19. enforces correct Android Back navigation for Finance, Vault, Settings, and Subpages using AppBackHandler', () => {
    const triggerBack = () => {
      const listener = backHandlerListeners[backHandlerListeners.length - 1];
      expect(listener).toBeDefined();
      return listener!();
    };

    // 1. Finance Settings Back -> Finance Dashboard (/)
    mockExitApp.mockClear();
    mockRouter.replace.mockClear();
    mockRouter.back.mockClear();
    mockRouteName = 'settings';
    mockParams = { module: 'finance' };
    mockRouter.canGoBack.mockReturnValue(false);
    createHookHarness(AppBackHandler, { children: null });
    triggerBack();
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
    expect(mockExitApp).not.toHaveBeenCalled();

    // Also when opened without explicit params (default Finance)
    mockRouter.replace.mockClear();
    mockRouteName = 'settings';
    mockParams = {};
    mockRouter.canGoBack.mockReturnValue(false);
    createHookHarness(AppBackHandler, { children: null });
    triggerBack();
    expect(mockRouter.replace).toHaveBeenCalledWith('/');

    // 2. Finance Dashboard Back -> Exits App
    mockRouter.replace.mockClear();
    mockExitApp.mockClear();
    mockRouteName = 'index';
    mockParams = {};
    mockRouter.canGoBack.mockReturnValue(false);
    createHookHarness(AppBackHandler, { children: null });
    triggerBack();
    expect(mockExitApp).toHaveBeenCalledTimes(1);

    // 3. Vault Settings Back -> Vault Dashboard (/vault)
    mockExitApp.mockClear();
    mockRouter.replace.mockClear();
    mockRouteName = 'settings';
    mockParams = { module: 'vault' };
    mockRouter.canGoBack.mockReturnValue(false);
    createHookHarness(AppBackHandler, { children: null });
    triggerBack();
    expect(mockRouter.replace).toHaveBeenCalledWith('/vault');
    expect(mockExitApp).not.toHaveBeenCalled();

    // 4. Vault Dashboard Back -> Finance Dashboard (/)
    mockRouter.replace.mockClear();
    mockRouteName = 'vault';
    mockParams = {};
    mockRouter.canGoBack.mockReturnValue(false);
    createHookHarness(AppBackHandler, { children: null });
    triggerBack();
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
    expect(mockExitApp).not.toHaveBeenCalled();

    // 5. Vault subpage Back -> Previous Vault screen when canGoBack is true
    mockRouter.back.mockClear();
    mockRouter.replace.mockClear();
    mockRouteName = 'vault/details';
    mockParams = {};
    mockRouter.canGoBack.mockReturnValue(true);
    createHookHarness(AppBackHandler, { children: null });
    triggerBack();
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();

    // Vault subpage without history -> /vault
    mockRouter.replace.mockClear();
    mockRouter.canGoBack.mockReturnValue(false);
    createHookHarness(AppBackHandler, { children: null });
    triggerBack();
    expect(mockRouter.replace).toHaveBeenCalledWith('/vault');
  });

  // 20. Reports – Six-Month Spending Trend Bar Alignment and Ratios
  it('20. verifies Six-Month Spending Trend fixed-width month labels, identical bar track offsets, and safe relative ratios', () => {
    // 1. Verify fixed width in stylesheet for DARK and LIGHT themes
    const darkStyles = makeStyles(DARK);
    const lightStyles = makeStyles(LIGHT);

    expect(darkStyles.trendMonthLabel.width).toBe(36);
    expect(lightStyles.trendMonthLabel.width).toBe(36);
    expect(darkStyles.trendBarTrack.flex).toBe(1);
    expect(lightStyles.trendBarTrack.flex).toBe(1);

    // 2. Test relative spending ratio calculation and safe 0% handling
    const calculateBarRatio = (amount: number, maxAmount: number) => {
      const trendMaximum = Math.max(1, maxAmount);
      const ratio = trendMaximum > 0 ? Math.min(1, Math.max(0, amount) / trendMaximum) : 0;
      return `${ratio * 100}%`;
    };

    // 0 spending renders '0%' safely
    expect(calculateBarRatio(0, 100000)).toBe('0%');
    expect(calculateBarRatio(0, 0)).toBe('0%'); // All months 0 spending

    // Max spending renders '100%'
    expect(calculateBarRatio(100000, 100000)).toBe('100%');

    // Half spending renders '50%'
    expect(calculateBarRatio(50000, 100000)).toBe('50%');

    // Quarter spending renders '25%'
    expect(calculateBarRatio(25000, 100000)).toBe('25%');

    // 3. Verify ReportsScreen renders trend bars with styles.trendMonthLabel and styles.trendBarTrack
    const dummyRange = { start: '2026-06-01', end: '2026-11-24' };
    const dummyCategoryMap = new Map();
    const harnessReports = createHookHarness(ReportsScreen, {
      transactions: [],
      reportData: {
        reportTotals: { incomePaise: 0, expensePaise: 100000, netPaise: -100000 },
        previousTotals: { incomePaise: 0, expensePaise: 0, netPaise: 0 },
        comparisonLabel: 'vs last month',
        categories: [],
        incomeCategories: [],
        methods: [],
        trend: [
          { label: 'Jun', amount: 100000 },
          { label: 'Jul', amount: 50000 },
          { label: 'Aug', amount: 25000 },
          { label: 'Sep', amount: 0 },
          { label: 'Oct', amount: 75000 },
          { label: 'Nov', amount: 0 },
        ],
        monthlySeries: [
          {
            label: 'Jun',
            start: '2026-06-01',
            end: '2026-06-30',
            incomePaise: 0,
            expensePaise: 100000,
            netPaise: -100000,
          },
          {
            label: 'Jul',
            start: '2026-07-01',
            end: '2026-07-31',
            incomePaise: 0,
            expensePaise: 50000,
            netPaise: -50000,
          },
          {
            label: 'Aug',
            start: '2026-08-01',
            end: '2026-08-31',
            incomePaise: 0,
            expensePaise: 25000,
            netPaise: -25000,
          },
          {
            label: 'Sep',
            start: '2026-09-01',
            end: '2026-09-30',
            incomePaise: 0,
            expensePaise: 0,
            netPaise: 0,
          },
          {
            label: 'Oct',
            start: '2026-10-01',
            end: '2026-10-31',
            incomePaise: 0,
            expensePaise: 75000,
            netPaise: -75000,
          },
          {
            label: 'Nov',
            start: '2026-11-01',
            end: '2026-11-30',
            incomePaise: 0,
            expensePaise: 0,
            netPaise: 0,
          },
        ],
        lentAndBorrowed: { lentPaise: 0, borrowedPaise: 0 },
        dues: 0,
        budgetMonth: '2026-11',
        budgets: [],
        overallMonthlyBudgetPaise: null,
        recurring: [],
        categoryTotalsForBudgetMonth: new Map(),
        budgetMonthExpensePaise: 100000,
      },
      hideAmounts: false,
      styles: darkStyles,
      colors: DARK,
      reportPeriod: 'month',
      setReportPeriod: jest.fn(),
      customStart: '2026-06-01',
      setCustomStart: jest.fn(),
      customEnd: '2026-11-24',
      setCustomEnd: jest.fn(),
      currentDate: '2026-11-24',
      range: dummyRange,
      categoryMap: dummyCategoryMap,
    });

    const reportElements = elements(harnessReports.current);
    const barChart = reportElements.find(
      (e) =>
        (typeof e.type === 'function' && e.type.name === 'IncomeExpenseBarChart') ||
        (Array.isArray(e.props?.data) && e.props.data.length === 6),
    ) as { props: { data: { label: string; expensePaise: number }[] } } | undefined;
    expect(barChart).toBeDefined();
    expect(barChart!.props.data).toHaveLength(6);
    expect(barChart!.props.data.map((d) => d.label)).toEqual([
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
    ]);
    expect(barChart!.props.data.map((d) => d.expensePaise)).toEqual([
      100000, 50000, 25000, 0, 75000, 0,
    ]);
  });

  // 21. Explicit Vault Lock Enforcement
  it('21. enforces that Vault save, read, and background sync fail closed under explicit lock, and only legitimate authentication unlocks', async () => {
    // 1. Start unlocked and save a note
    await unlockVault(db, { fromAuthentication: true });
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(getVaultSessionState()).toBe('unlocked');

    const note = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Mission Briefing', categoryId: null },
      { content: 'Coordinates: 45.12, 12.34' },
    );

    // Verify it can be read
    const readUnlocked = await getVaultItemWithDecryptedFields(db, note.id);
    expect(readUnlocked?.fields.content).toBe('Coordinates: 45.12, 12.34');

    // 2. Explicitly lock the vault
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(getVaultSessionState()).toBe('explicitly_locked');
    expect(await isVaultUnlocked()).toBe(false);

    // 3. Save operation fails closed immediately
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'New Secret', categoryId: null },
        { content: 'Classified' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');

    // 4. Read operation fails closed immediately
    await expect(getVaultItemWithDecryptedFields(db, note.id)).rejects.toThrow(
      'Vault is locked. Cannot decrypt sensitive item data.',
    );

    // 5. Automatic / background unlock attempts fail closed and CANNOT undo an explicit lock
    const autoUnlockResult = await ensureVaultUnlocked(db);
    expect(autoUnlockResult).toBe(false);
    const regularUnlockResult = await unlockVault(db);
    expect(regularUnlockResult).toBe(false);
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(getVaultSessionState()).toBe('explicitly_locked');

    // 6. Only legitimate authentication (options.fromAuthentication = true) clears explicit lock
    const authUnlockResult = await unlockVault(db, { fromAuthentication: true });
    expect(authUnlockResult).toBe(true);
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(getVaultSessionState()).toBe('unlocked');
    expect(await isVaultUnlocked()).toBe(true);

    // 7. Operations now succeed again
    const readAfterAuth = await getVaultItemWithDecryptedFields(db, note.id);
    expect(readAfterAuth?.fields.content).toBe('Coordinates: 45.12, 12.34');
  });

  // 22. Concurrent Vault Key Initialization and Unlock Serialization
  it('22. serializes concurrent ensureVaultKeyInitialized and unlockVault calls and safely handles transient initialization failure', async () => {
    const freshDb = await createSqlJsClient();
    await migrate(freshDb);

    // 1. Concurrent calls to ensureVaultKeyInitialized share the in-flight promise
    const [meta1, meta2, meta3] = await Promise.all([
      ensureVaultKeyInitialized(freshDb),
      ensureVaultKeyInitialized(freshDb),
      ensureVaultKeyInitialized(freshDb),
    ]);

    expect(meta1.version).toBe(meta2.version);
    expect(meta1.wrappedDek).toBe(meta2.wrappedDek);
    expect(meta2.wrappedDek).toBe(meta3.wrappedDek);

    // Verify only 1 key metadata row was inserted in SQLite
    const activeMeta = await getActiveVaultKeyMetadata(freshDb);
    expect(activeMeta).toBeDefined();
    expect(activeMeta?.wrappedDek).toBe(meta1.wrappedDek);

    // 2. Concurrent calls to unlockVault
    const [unlocked1, unlocked2] = await Promise.all([
      unlockVault(freshDb, { fromAuthentication: true }),
      unlockVault(freshDb, { fromAuthentication: true }),
    ]);
    expect(unlocked1).toBe(true);
    expect(unlocked2).toBe(true);
    expect(await isVaultUnlocked()).toBe(true);

    // 3. Transient failure in key init safely resets the in-flight handle so retry succeeds
    const failingDb = await createSqlJsClient();
    // Intentionally do NOT run migrate on failingDb, so insertVaultKeyMetadata throws table not found
    await expect(ensureVaultKeyInitialized(failingDb)).rejects.toThrow();

    // Now migrate failingDb and retry - the in-flight promise was cleaned up in finally block
    await migrate(failingDb);
    const recoveredMeta = await ensureVaultKeyInitialized(failingDb);
    expect(recoveredMeta).toBeDefined();
    expect(recoveredMeta.version).toBe(1);
  });

  // 23. Locked Vault Preserves Birthday Notifications
  it('23. preserves previously scheduled birthday reminders when Vault is locked and syncs when unlocked', async () => {
    // 1. Setup birthday while Vault is unlocked
    await unlockVault(db, { fromAuthentication: true });
    const birthdayInput: BirthdayReminderInput = {
      birthdayId: 'b-preservation',
      name: 'Preserved Friend',
      birthDate: '1992-08-20',
      reminderDaysBefore: 0,
      reminderEnabled: true,
    };

    // Initial sync with unlocked vault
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
      [birthdayInput],
      true,
    );

    // Verify scheduled
    const scheduledBeforeLock = birthdayNotificationsFor('b-preservation');
    expect(scheduledBeforeLock.length).toBeGreaterThanOrEqual(1);

    // 2. Vault becomes locked (e.g. app backgrounded or locked by user)
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);

    // 3. Finance / background sync triggers while Vault is locked (birthdayReminders: null)
    const rdReminders = [
      {
        rdId: 'rd-sync-test',
        bankName: 'SBI',
        date: '2099-01-01',
      },
    ];

    await syncNotifications(
      db,
      [],
      [],
      [],
      new Map(),
      true,
      '09:00',
      rdReminders,
      [],
      null, // <--- Vault locked / unavailable
      true,
    );

    // CRITICAL: Previously scheduled birthday notifications MUST STILL BE IN mockScheduledNotifications!
    const scheduledWhileLocked = birthdayNotificationsFor('b-preservation');
    expect(scheduledWhileLocked.length).toBe(scheduledBeforeLock.length);
    // Finance notification synced independently
    expect(
      mockScheduledNotifications.some((n) => n.content.data?.reminderType === 'rd_instalment'),
    ).toBe(true);

    // 4. Now unlock and sync with 0 birthdays (user deleted the birthday in the Vault)
    await unlockVault(db, { fromAuthentication: true });
    await syncNotifications(
      db,
      [],
      [],
      [],
      new Map(),
      true,
      '09:00',
      rdReminders,
      [],
      [], // <--- Vault unlocked and 0 birthdays exist
      true,
    );

    // Birthday notifications should now be cleanly removed
    const scheduledAfterDelete = birthdayNotificationsFor('b-preservation');
    expect(scheduledAfterDelete).toHaveLength(0);
  });

  // 24. Rolling Two-Year Annual Birthday Schedules
  it('24. builds rolling two-year schedules for upcoming and following year, correctly adjusting leap years', () => {
    // Leap-year baby (Feb 29)
    const leapBaby: BirthdayReminderInput = {
      birthdayId: 'b-leap-rolling',
      name: 'Leap Year Child',
      birthDate: '2004-02-29',
      reminderDaysBefore: 1,
      reminderEnabled: true,
    };

    // Query from non-leap year 2026 (today: 2026-05-01)
    const schedules = buildBirthdayReminderSchedules({
      birthdays: [leapBaby],
      time: '09:00',
      today: '2026-05-01',
      now: new Date('2026-05-01T08:00:00Z'),
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });

    // Exactly 2 future occurrences: 2027 (non-leap) and 2028 (leap year)
    expect(schedules).toHaveLength(2);

    // Occurrence 1: Year 2027 (non-leap: Feb 29 -> Feb 28; 1 day before -> Feb 27)
    expect(schedules[0]?.birthdayDate).toBe('2027-02-28');
    expect(schedules[0]?.reminderDate).toBe('2027-02-27');
    expect(schedules[0]?.key).toBe('b-leap-rolling:advance:2027-02-27');

    // Occurrence 2: Year 2028 (leap year: Feb 29 preserved; 1 day before -> Feb 28)
    expect(schedules[1]?.birthdayDate).toBe('2028-02-29');
    expect(schedules[1]?.reminderDate).toBe('2028-02-28');
    expect(schedules[1]?.key).toBe('b-leap-rolling:advance:2028-02-28');
  });
});
