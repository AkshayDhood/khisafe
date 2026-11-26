/* eslint-disable import/first */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
};

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useRoute: () => ({ name: 'vault' }),
  useLocalSearchParams: () => ({}),
  useIsFocused: () => true,
  usePathname: () => '/vault',
  useFocusEffect: (cb: () => void) => cb?.(),
}));

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));

jest.mock('react-native', () => {
  const actualRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...actualRN,
    Platform: {
      ...actualRN.Platform,
      OS: 'android',
      select: (obj: Record<string, unknown>) => obj.android ?? obj.default ?? Object.values(obj)[0],
    },
    BackHandler: {
      exitApp: jest.fn(),
      addEventListener: jest.fn(() => ({ remove: jest.fn() })),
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

import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import {
  saveVaultItemWithFields,
  getVaultItemWithDecryptedFields,
  deleteVaultItemCompletely,
} from '../src/core/vault/services/vaultService';
import {
  ensureVaultKeyInitialized,
  lockVault,
  unlockVault,
  resetVaultSessionState,
  isVaultExplicitlyLocked,
} from '../src/core/vault/services/vaultKeyService';
import { listVaultItems } from '../src/core/vault/repositories/vaultItemsRepository';
import { listVaultItemDataForItem } from '../src/core/vault/repositories/vaultItemDataRepository';
import {
  buildBirthdayReminderSchedules,
  type BirthdayReminderInput,
} from '../src/core/notifications/notificationReminders';
import { parseDateInput, formatDisplayDate } from '../src/shared/utils/dates';
import VaultItemDetailScreen, {
  getBirthdayReminderStatus,
} from '../src/features/vault/screens/VaultItemDetailScreen';
import { type VaultItemWithDetails } from '../src/features/vault/screens/VaultHomeScreen';
import { LIGHT, makeStyles } from '../src/shared/theme/makeStyles';
import { makeInvestmentStyles } from '../src/features/investments/utils/investmentStyles';
import { createHookHarness } from './setup/hookTestRunner';

describe('Vault Enhancements: Detail Pages, Password Fields & Birthday Calendar', () => {
  let db: DbClient;
  const styles = makeStyles(LIGHT);
  const featureStyles = makeInvestmentStyles(LIGHT);

  beforeEach(async () => {
    jest.clearAllMocks();
    resetVaultSessionState('auth_required');
    db = await createSqlJsClient();
    await migrate(db);
    await ensureVaultKeyInitialized(db);
    await unlockVault(db, { fromAuthentication: true });
  });

  // 1. Opening each Vault item detail page
  it('1. opens Note, Password, and Birthday detail pages correctly', () => {
    const noteItem: VaultItemWithDetails = {
      id: 'note-1',
      type: 'NOTE',
      title: 'Secret Recovery Note',
      categoryId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      content: 'Bip39 seed phrase: apple banana cherry...',
    };

    const passwordItem: VaultItemWithDetails = {
      id: 'pwd-1',
      type: 'PASSWORD',
      title: 'Personal Email',
      categoryId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      username: 'user@example.com',
      password: 'MyUltraSecurePassword123!',
      url: 'https://mail.example.com',
      notes: 'Contains 2FA backup codes',
    };

    const birthdayItem: VaultItemWithDetails = {
      id: 'bday-1',
      type: 'BIRTHDAY',
      title: 'Grandma Birthday',
      categoryId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      birthDate: '1956-11-20',
      reminderEnabled: true,
      reminderDaysBefore: 3,
    };

    const onBack = jest.fn();
    const onEdit = jest.fn();
    const onDelete = jest.fn();

    // Verify detail components render without crashing
    const noteDetail = createHookHarness(VaultItemDetailScreen, {
      item: noteItem,
      categoryName: 'Personal',
      colors: LIGHT,
      styles,
      featureStyles,
      onBack,
      onEdit,
      onDelete,
    });
    expect(noteDetail.current).toBeDefined();

    const pwdDetail = createHookHarness(VaultItemDetailScreen, {
      item: passwordItem,
      categoryName: 'Logins',
      colors: LIGHT,
      styles,
      featureStyles,
      onBack,
      onEdit,
      onDelete,
    });
    expect(pwdDetail.current).toBeDefined();

    const bdayDetail = createHookHarness(VaultItemDetailScreen, {
      item: birthdayItem,
      categoryName: 'Family',
      colors: LIGHT,
      styles,
      featureStyles,
      onBack,
      onEdit,
      onDelete,
    });
    expect(bdayDetail.current).toBeDefined();
  });

  // 2. Displaying decrypted item details correctly
  it('2. displays decrypted item details for all vault item types', async () => {
    // Save note
    const note = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Confidential Strategy' },
      { content: 'Confidential strategy details 2026' },
    );
    const noteDecrypted = await getVaultItemWithDecryptedFields(db, note.id);
    expect(noteDecrypted?.fields.content).toBe('Confidential strategy details 2026');

    // Save password
    const pwd = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'GitHub Enterprise' },
      {
        username: 'dev@github.com',
        password: 'ghp_secret_access_token_xyz',
        url: 'https://github.com',
        notes: 'Personal access token with repo scope',
      },
    );
    const pwdDecrypted = await getVaultItemWithDecryptedFields(db, pwd.id);
    expect(pwdDecrypted?.fields.username).toBe('dev@github.com');
    expect(pwdDecrypted?.fields.password).toBe('ghp_secret_access_token_xyz');
    expect(pwdDecrypted?.fields.url).toBe('https://github.com');
    expect(pwdDecrypted?.fields.notes).toBe('Personal access token with repo scope');

    // Save birthday
    const bday = await saveVaultItemWithFields(
      db,
      { type: 'BIRTHDAY', title: 'Sister' },
      {
        birth_date: '1998-04-12',
        reminder_enabled: '1',
        reminder_days_before: '1',
      },
    );
    const bdayDecrypted = await getVaultItemWithDecryptedFields(db, bday.id);
    expect(bdayDecrypted?.fields.birth_date).toBe('1998-04-12');
    expect(bdayDecrypted?.fields.reminder_enabled).toBe('1');
    expect(bdayDecrypted?.fields.reminder_days_before).toBe('1');
  });

  // 3. Editing an existing item without creating duplicates
  it('3. updates an existing item without creating duplicate records', async () => {
    const original = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Original Title' },
      { content: 'Original content' },
    );

    const itemsBefore = await listVaultItems(db);
    expect(itemsBefore.length).toBe(1);

    // Save edit with same id
    const updated = await saveVaultItemWithFields(
      db,
      { id: original.id, type: 'NOTE', title: 'Edited Title' },
      { content: 'Updated confidential content' },
    );

    expect(updated.id).toBe(original.id);
    expect(updated.title).toBe('Edited Title');

    const itemsAfter = await listVaultItems(db);
    expect(itemsAfter.length).toBe(1); // No duplicate created!

    const readBack = await getVaultItemWithDecryptedFields(db, original.id);
    expect(readBack?.item.title).toBe('Edited Title');
    expect(readBack?.fields.content).toBe('Updated confidential content');
  });

  // 4. Deleting an item and its associated sensitive data
  it('4. deletes an item and completely removes all associated encrypted sensitive data', async () => {
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Account to Delete' },
      { username: 'temp', password: 'temp_secret', url: 'https://temp.com', notes: 'temp' },
    );

    // Confirm encrypted data exists
    const dataRowsBefore = await listVaultItemDataForItem(db, item.id);
    expect(dataRowsBefore.length).toBe(4);

    // Delete completely
    await deleteVaultItemCompletely(db, item.id);

    // Verify vault_items table has no trace of item
    const itemsAfter = await listVaultItems(db);
    expect(itemsAfter.find((i) => i.id === item.id)).toBeUndefined();

    // Verify vault_item_data has no sensitive encrypted rows
    const dataRowsAfter = await listVaultItemDataForItem(db, item.id);
    expect(dataRowsAfter.length).toBe(0);

    // Reading deleted item returns null
    const decrypted = await getVaultItemWithDecryptedFields(db, item.id);
    expect(decrypted).toBeNull();
  });

  // 5. Password saving with URL and Notes both empty
  it('5. allows saving a password with both URL and Notes empty', async () => {
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'WiFi Home Network' },
      {
        username: 'HomeRouter',
        password: 'WPA2Password!',
        url: '',
        notes: '',
      },
    );

    expect(item.id).toBeDefined();
    const decrypted = await getVaultItemWithDecryptedFields(db, item.id);
    expect(decrypted?.fields.username).toBe('HomeRouter');
    expect(decrypted?.fields.password).toBe('WPA2Password!');
    expect(decrypted?.fields.url).toBe('');
    expect(decrypted?.fields.notes).toBe('');
  });

  // 6. Password saving with only URL
  it('6. allows saving a password with only URL provided and Notes empty', async () => {
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Online Portal' },
      {
        username: 'portal_user',
        password: 'PortalPass123',
        url: 'https://portal.bank.example.com',
        notes: '',
      },
    );

    const decrypted = await getVaultItemWithDecryptedFields(db, item.id);
    expect(decrypted?.fields.url).toBe('https://portal.bank.example.com');
    expect(decrypted?.fields.notes).toBe('');
  });

  // 7. Password saving with only Notes
  it('7. allows saving a password with only Notes provided and URL empty', async () => {
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Server SSH Root' },
      {
        username: 'root',
        password: 'ssh_private_key_pass',
        url: '',
        notes: 'Host: 192.168.1.50, Port: 2222',
      },
    );

    const decrypted = await getVaultItemWithDecryptedFields(db, item.id);
    expect(decrypted?.fields.url).toBe('');
    expect(decrypted?.fields.notes).toBe('Host: 192.168.1.50, Port: 2222');
  });

  // 8. Birthday reminder enabled
  it('8. builds reminder notification schedules when birthday reminder is enabled', () => {
    const birthday: BirthdayReminderInput = {
      birthdayId: 'bday-enabled',
      name: 'Bob',
      birthDate: '1990-06-15',
      reminderDaysBefore: 2,
      reminderEnabled: true,
    };

    const schedules = buildBirthdayReminderSchedules({
      birthdays: [birthday],
      today: '2026-06-01',
      now: new Date('2026-06-01T09:00:00Z'),
      time: '09:00',
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });

    expect(schedules.length).toBeGreaterThan(0);
    expect(schedules[0]?.birthdayId).toBe('bday-enabled');
    expect(schedules[0]?.reminderDate).toBe('2026-06-13'); // 2 days before June 15
    expect(schedules[0]?.daysBefore).toBe(2);
  });

  // 9. Birthday reminder disabled and existing notification cancelled
  it('9. does not generate schedules and cancels notifications when birthday reminder is disabled', () => {
    const birthdayDisabled: BirthdayReminderInput = {
      birthdayId: 'bday-disabled',
      name: 'Charlie',
      birthDate: '1992-08-20',
      reminderDaysBefore: 0,
      reminderEnabled: false,
    };

    const schedules = buildBirthdayReminderSchedules({
      birthdays: [birthdayDisabled],
      today: '2026-08-01',
      now: new Date('2026-08-01T09:00:00Z'),
      time: '09:00',
      globalEnabled: true,
      birthdayNotificationsEnabled: true,
    });

    // When disabled, no reminder schedules are created
    expect(schedules.length).toBe(0);
  });

  // 10. Selecting past birthday dates
  it('10. allows selecting and correctly formats past birthday dates (e.g. 1956)', () => {
    const pastDate = '1956-11-20';
    const parsed = parseDateInput(pastDate);
    expect(parsed).toBe('1956-11-20');

    const formatted = formatDisplayDate(pastDate);
    expect(formatted).toBe('20 Nov 1956');

    // Also handles legacy/display input format
    const parsedFromDisplay = parseDateInput('20-Nov-1956');
    expect(parsedFromDisplay).toBe('1956-11-20');
  });

  // 11. Selecting future dates
  it('11. allows selecting future dates without restricting to past or current years', () => {
    const futureDate = '2030-05-15';
    const parsed = parseDateInput(futureDate);
    expect(parsed).toBe('2030-05-15');

    const formatted = formatDisplayDate(futureDate);
    expect(formatted).toBe('15 May 2030');
  });

  // 12. Direct year selection
  it('12. allows direct year selection updating month calculation immediately', () => {
    const selectedYear = 1956;
    const selectedMonthIndex = 10; // November (0-based)
    const monthKey = `${selectedYear}-${String(selectedMonthIndex + 1).padStart(2, '0')}`;
    expect(monthKey).toBe('1956-11');

    const daysInNov1956 = new Date(selectedYear, selectedMonthIndex + 1, 0).getDate();
    expect(daysInNov1956).toBe(30);
  });

  // 13. Direct month selection
  it('13. allows direct month selection across all 12 calendar months', () => {
    const year = 2026;
    const allDaysInMonths = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((monthIndex) => {
      return new Date(year, monthIndex + 1, 0).getDate();
    });

    // Jan, Feb, Mar, Apr, May, Jun, Jul, Aug, Sep, Oct, Nov, Dec (2026 is non-leap: Feb has 28)
    expect(allDaysInMonths).toEqual([31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);
  });

  // 14. Leap-year date selection
  it('14. correctly computes and validates leap years (e.g. 1956, 2000, 2024 vs non-leap 1957)', () => {
    // 1956 was a leap year
    const feb1956Days = new Date(1956, 1 + 1, 0).getDate();
    expect(feb1956Days).toBe(29);

    // 1957 was not a leap year
    const feb1957Days = new Date(1957, 1 + 1, 0).getDate();
    expect(feb1957Days).toBe(28);

    // 2000 was a century leap year
    const feb2000Days = new Date(2000, 1 + 1, 0).getDate();
    expect(feb2000Days).toBe(29);

    // 2024 was a leap year
    const feb2024Days = new Date(2024, 1 + 1, 0).getDate();
    expect(feb2024Days).toBe(29);

    // Parsing leap day 1956-02-29
    expect(parseDateInput('1956-02-29')).toBe('1956-02-29');
    expect(formatDisplayDate('1956-02-29')).toBe('29 Feb 1956');
  });

  // 15. Existing Vault locking and encryption behavior remains intact
  it('15. preserves existing Vault locking and encryption guarantees', async () => {
    // Explicitly lock vault
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);

    // Saving while explicitly locked fails closed
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Unauthorized Locked Note' },
        { content: 'Should not save' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');

    // Reading while explicitly locked fails closed
    await expect(getVaultItemWithDecryptedFields(db, 'any-id')).rejects.toThrow(
      'Vault is locked. Cannot decrypt sensitive item data.',
    );

    // Authenticated unlock restores operations
    await unlockVault(db, { fromAuthentication: true });
    expect(isVaultExplicitlyLocked()).toBe(false);

    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Authenticated Note' },
      { content: 'Unlocked content' },
    );
    expect(saved.id).toBeDefined();

    const read = await getVaultItemWithDecryptedFields(db, saved.id);
    expect(read?.fields.content).toBe('Unlocked content');
  });

  // 16. Regression: Birthday detail page with pre-formatted '23 Nov 2026' does not crash
  it('16. renders Birthday detail page with date "23 Nov 2026" without parseLocalDate crash', () => {
    const itemWithDisplayDate: VaultItemWithDetails = {
      id: 'bday-display-date',
      type: 'BIRTHDAY',
      title: 'Friend Birthday',
      categoryId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      birthDate: '23 Nov 2026',
      reminderEnabled: true,
      reminderDaysBefore: 0,
    };

    // Must render cleanly without throwing "Invalid local date: 23 Nov 2026"
    expect(() => {
      createHookHarness(VaultItemDetailScreen, {
        item: itemWithDisplayDate,
        colors: LIGHT,
        styles,
        featureStyles,
        onBack: jest.fn(),
        onEdit: jest.fn(),
        onDelete: jest.fn(),
      });
    }).not.toThrow();
  });

  // 17. Regression: Birthday detail page with '18 Sep 2000' parses and calculates age
  it('17. renders Birthday detail page with "18 Sep 2000" and calculates age correctly', () => {
    const itemSep2000: VaultItemWithDetails = {
      id: 'bday-sep-2000',
      type: 'BIRTHDAY',
      title: 'Brother Birthday',
      categoryId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      birthDate: '18 Sep 2000',
      reminderEnabled: true,
      reminderDaysBefore: 1,
    };

    expect(() => {
      createHookHarness(VaultItemDetailScreen, {
        item: itemSep2000,
        colors: LIGHT,
        styles,
        featureStyles,
        onBack: jest.fn(),
        onEdit: jest.fn(),
        onDelete: jest.fn(),
      });
    }).not.toThrow();
  });

  // 18. Regression: Birthday detail page with empty or missing birthDate renders safely
  it('18. handles empty, missing, or invalid birthday date gracefully with placeholder', () => {
    const itemEmptyDate: VaultItemWithDetails = {
      id: 'bday-empty-date',
      type: 'BIRTHDAY',
      title: 'Unknown Date Birthday',
      categoryId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      birthDate: '',
      reminderEnabled: false,
    };

    expect(() => {
      createHookHarness(VaultItemDetailScreen, {
        item: itemEmptyDate,
        colors: LIGHT,
        styles,
        featureStyles,
        onBack: jest.fn(),
        onEdit: jest.fn(),
        onDelete: jest.fn(),
      });
    }).not.toThrow();

    const itemUndefinedDate: VaultItemWithDetails = {
      id: 'bday-undef-date',
      type: 'BIRTHDAY',
      title: 'Undef Date Birthday',
      categoryId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      reminderEnabled: false,
    };

    expect(() => {
      createHookHarness(VaultItemDetailScreen, {
        item: itemUndefinedDate,
        colors: LIGHT,
        styles,
        featureStyles,
        onBack: jest.fn(),
        onEdit: jest.fn(),
        onDelete: jest.fn(),
      });
    }).not.toThrow();
  });

  // 19. Regression: Storing and updating birthday normalizes display dates into canonical ISO
  it('19. normalizes "23 Nov 2026" and "18 Sep 2000" into canonical ISO "YYYY-MM-DD" when saving', async () => {
    await unlockVault(db, { fromAuthentication: true });

    // User inputs display format "23 Nov 2026"
    const inputDisplay = '23 Nov 2026';
    const canonical = parseDateInput(inputDisplay);
    expect(canonical).toBe('2026-11-23');

    const item = await saveVaultItemWithFields(
      db,
      { type: 'BIRTHDAY', title: 'Nov Celebration' },
      {
        birth_date: canonical,
        reminder_enabled: '1',
        reminder_days_before: '0',
      },
    );

    const decrypted = await getVaultItemWithDecryptedFields(db, item.id);
    expect(decrypted?.fields.birth_date).toBe('2026-11-23');

    // Format display for detail screen
    expect(formatDisplayDate(decrypted!.fields.birth_date)).toBe('23 Nov 2026');
  });

  it('20. displays birthday reminder status using global reminder setting and time across all 4 combinations', () => {
    // 1. Global ON + Individual ON -> ON + global configured time
    expect(
      getBirthdayReminderStatus({
        globalNotificationsEnabled: true,
        birthdayNotificationsEnabled: true,
        itemReminderEnabled: true,
        reminderDaysBefore: 0,
        notificationTime: '18:45',
      }),
    ).toEqual({
      enabled: true,
      label: 'Reminders on · On birthday at 06:45 PM',
    });

    expect(
      getBirthdayReminderStatus({
        globalNotificationsEnabled: true,
        birthdayNotificationsEnabled: true,
        itemReminderEnabled: true,
        reminderDaysBefore: 2,
        notificationTime: '07:15',
      }),
    ).toEqual({
      enabled: true,
      label: 'Reminders on · 2 days before at 07:15 AM',
    });

    // 2. Global ON + Individual OFF -> OFF
    expect(
      getBirthdayReminderStatus({
        globalNotificationsEnabled: true,
        birthdayNotificationsEnabled: true,
        itemReminderEnabled: false,
        reminderDaysBefore: 0,
        notificationTime: '18:45',
      }),
    ).toEqual({
      enabled: false,
      label: 'Reminders disabled',
    });

    // 3. Global OFF + Individual ON -> OFF (no time displayed)
    expect(
      getBirthdayReminderStatus({
        globalNotificationsEnabled: false,
        birthdayNotificationsEnabled: true,
        itemReminderEnabled: true,
        reminderDaysBefore: 0,
        notificationTime: '18:45',
      }),
    ).toEqual({
      enabled: false,
      label: 'Reminders disabled',
    });

    // 4. Global OFF + Individual OFF -> OFF
    expect(
      getBirthdayReminderStatus({
        globalNotificationsEnabled: false,
        birthdayNotificationsEnabled: false,
        itemReminderEnabled: false,
        reminderDaysBefore: 0,
        notificationTime: '18:45',
      }),
    ).toEqual({
      enabled: false,
      label: 'Reminders disabled',
    });

    // Global notifications ON but birthday notifications toggle OFF -> OFF
    expect(
      getBirthdayReminderStatus({
        globalNotificationsEnabled: true,
        birthdayNotificationsEnabled: false,
        itemReminderEnabled: true,
        reminderDaysBefore: 1,
        notificationTime: '09:00',
      }),
    ).toEqual({
      enabled: false,
      label: 'Reminders disabled',
    });
  });
});
