import { afterEach, describe, expect, it, jest } from '@jest/globals';
import * as Notifications from 'expo-notifications';
import { NativeModules, Platform } from 'react-native';
import * as expoClient from '../src/core/database/connection/expoClient';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { setNotificationsEnabled } from '../src/core/database/repositories/settings';
import { listAccounts } from '../src/core/database/repositories/accounts';
import { createLoan } from '../src/core/database/repositories/loans';
import * as loanEmi from '../src/core/database/repositories/loanEmi';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import * as notificationService from '../src/core/notifications/notifications';
import type { VaultReminderInput } from '../src/core/notifications/notificationReminders';
import * as vault from '../src/core/vault';
import { useApplicationNotifications } from '../src/initialization/useApplicationNotifications';
import { createHookHarness } from './setup/hookTestRunner';
import * as dateUtils from '../src/shared/utils/dates';
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  NativeModules: {},
  AppState: { currentState: 'active', addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));
jest.mock('expo-notifications', () => ({
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  scheduleNotificationAsync: jest.fn(async () => 'scheduled'),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  AndroidImportance: { DEFAULT: 3 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));
jest.mock('../src/core/vault', () => ({
  ...jest.requireActual<typeof import('../src/core/vault')>('../src/core/vault'),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const item: vault.VaultItem = {
  id: 'reminder',
  type: 'REMINDER',
  title: 'Private',
  categoryId: null,
  isArchived: false,
  isDeleted: false,
  deletedAt: null,
  createdAt: '',
  updatedAt: '',
};

function fields(title: string): Record<string, string> {
  return {
    reminder_title: title,
    reminder_date: '2099-12-01',
    reminder_time: '09:00',
    notification_enabled: '1',
    advance_notification_enabled: '0',
  };
}

const reminder: VaultReminderInput = {
  reminderId: item.id,
  title: 'private title',
  reminderDate: '2099-12-01',
  reminderTime: '09:00',
  notificationEnabled: true,
  advanceNotificationEnabled: false,
  advanceDays: 1,
  completedAt: null,
};

describe('notification lock lifecycle', () => {
  afterEach(() => {
    vault.clearDecryptedVaultCache();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('still generates due EMIs when notification cleanup fails', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await setNotificationsEnabled(db, true);
    jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const mockedVault = jest.requireMock<typeof import('../src/core/vault')>('../src/core/vault');
    jest.spyOn(mockedVault, 'listVaultItems').mockResolvedValue([]);
    jest.spyOn(mockedVault, 'isVaultUnlocked').mockResolvedValue(false);
    jest
      .spyOn(notificationService, 'syncNotifications')
      .mockRejectedValue(
        new notificationService.LegacyNotificationCleanupError('Generic reminder cleanup failed'),
      );
    const generated = deferred<void>();
    const generate = jest
      .spyOn(loanEmi, 'generateDueLoanEmiEntries')
      .mockImplementation(async () => {
        generated.resolve();
        return 0;
      });

    const reported = deferred<void>();
    const onError = jest.fn((_message: string | null) => reported.resolve());
    const harness = createHookHarness(() => useApplicationNotifications(true, onError), undefined);
    try {
      await generated.promise;
      await reported.promise;
      expect(generate).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith('Generic reminder cleanup failed');
    } finally {
      harness.unmount();
    }
  });

  it('discards reminder loading across lock and schedules a fresh result after unlock', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await setNotificationsEnabled(db, true);
    jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const mockedVault = jest.requireMock<typeof import('../src/core/vault')>('../src/core/vault');
    jest
      .spyOn(mockedVault, 'listVaultItems')
      .mockImplementation(async (_db, options) => (options?.type === 'REMINDER' ? [item] : []));
    jest.spyOn(mockedVault, 'isVaultUnlocked').mockResolvedValue(true);
    jest.spyOn(mockedVault, 'isVaultExplicitlyLocked').mockReturnValue(false);
    const old = deferred<Awaited<ReturnType<typeof vault.getVaultItemWithDecryptedFields>>>();
    const loading = deferred<void>();
    jest
      .spyOn(mockedVault, 'getVaultItemWithDecryptedFields')
      .mockImplementationOnce(() => {
        loading.resolve();
        return old.promise;
      })
      .mockResolvedValue({ item, fields: fields('new title') });
    const originalSync = notificationService.syncNotifications;
    const finished = [deferred<void>(), deferred<void>()];
    let runs = 0;
    const syncSpy = jest
      .spyOn(notificationService, 'syncNotifications')
      .mockImplementation((...args) => {
        const result = originalSync(...args);
        const completion = finished[runs++];
        void result.then(() => completion.resolve());
        return result;
      });
    const onError = jest.fn();
    const harness = createHookHarness(
      (active: boolean) => useApplicationNotifications(active, onError),
      true as boolean,
    );
    try {
      await loading.promise;
      vault.clearDecryptedVaultCache();
      harness.rerender(false);
      old.resolve({ item, fields: fields('old title') });
      await finished[0].promise;
      expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
      expect(syncSpy).toHaveBeenCalledTimes(1);
      harness.rerender(true);
      await finished[1].promise;
      expect(syncSpy).toHaveBeenCalledTimes(2);
      const requests = jest.mocked(Notifications.scheduleNotificationAsync).mock.calls;
      expect(requests).toHaveLength(1);
      expect(requests[0][0].content.body).toBe('new title – Due today');
      expect(requests[0][0].content.data?.reminderId).toBe(item.id);
      expect(JSON.stringify(requests)).toContain('new title');
      expect(JSON.stringify(requests)).not.toContain('old title');
      expect(onError).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }
  });

  it('continues finance scheduling and EMI generation after stale Vault loading without duplicates', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await setNotificationsEnabled(db, true);
    const account = (await listAccounts(db)).find((candidate) => candidate.type === 'cash')!;
    const loan = await createLoan(db, {
      direction: 'lent',
      personName: 'Finance reminder',
      principalPaise: 100000,
      localDate: '2026-01-01',
      dueDate: '2099-12-20',
      accountId: account.id,
    });
    await loanEmi.saveLoanEmiSchedule(
      db,
      loan.id,
      {
        amountPaise: 10000,
        frequency: 'monthly',
        startDate: '2026-02-01',
        onDayNotification: false,
        advanceNotification: false,
        advanceDays: 1,
      },
      '2026-01-01',
    );
    jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue('2026-03-01');
    jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const scheduled: Notifications.NotificationRequest[] = [];
    const originalList = jest
      .mocked(Notifications.getAllScheduledNotificationsAsync)
      .getMockImplementation();
    const originalSchedule = jest
      .mocked(Notifications.scheduleNotificationAsync)
      .getMockImplementation();
    jest
      .spyOn(Notifications, 'getAllScheduledNotificationsAsync')
      .mockImplementation(async () => scheduled);
    jest.spyOn(Notifications, 'scheduleNotificationAsync').mockImplementation(async (request) => {
      const identifier = `scheduled-${scheduled.length}`;
      scheduled.push({
        identifier,
        content: {
          title: request.content.title ?? null,
          subtitle: request.content.subtitle ?? null,
          body: request.content.body ?? null,
          categoryIdentifier: null,
          sound: null,
          threadIdentifier: null,
          data: request.content.data ?? {},
        },
        trigger: null,
      });
      return identifier;
    });
    const mockedVault = jest.requireMock<typeof import('../src/core/vault')>('../src/core/vault');
    jest
      .spyOn(mockedVault, 'listVaultItems')
      .mockImplementation(async (_db, options) => (options?.type === 'REMINDER' ? [item] : []));
    jest.spyOn(mockedVault, 'isVaultUnlocked').mockResolvedValue(true);
    jest.spyOn(mockedVault, 'isVaultExplicitlyLocked').mockReturnValue(false);
    const old = deferred<Awaited<ReturnType<typeof vault.getVaultItemWithDecryptedFields>>>();
    const loading = deferred<void>();
    const fresh = deferred<Awaited<ReturnType<typeof vault.getVaultItemWithDecryptedFields>>>();
    const freshLoading = deferred<void>();
    jest
      .spyOn(mockedVault, 'getVaultItemWithDecryptedFields')
      .mockImplementationOnce(() => {
        loading.resolve();
        return old.promise;
      })
      .mockImplementationOnce(() => {
        freshLoading.resolve();
        return fresh.promise;
      });
    const generated = [deferred<void>(), deferred<void>()];
    const generate = loanEmi.generateDueLoanEmiEntries;
    let runs = 0;
    jest.spyOn(loanEmi, 'generateDueLoanEmiEntries').mockImplementation(async (...args) => {
      const result = await generate(...args);
      generated[runs++].resolve();
      return result;
    });
    const onError = jest.fn();
    const harness = createHookHarness(
      (active: boolean) => useApplicationNotifications(active, onError),
      true as boolean,
    );
    try {
      await loading.promise;
      vault.clearDecryptedVaultCache();
      harness.rerender(false);
      harness.rerender(true);
      await generated[0].promise;
      await freshLoading.promise;
      expect(
        scheduled.filter((request) => request.content.data?.reminderType === 'loan_due'),
      ).toHaveLength(1);
      expect(
        scheduled.some((request) => request.content.data?.reminderType === 'vault_reminder'),
      ).toBe(false);
      expect(await loanEmi.listLoanEmiEntries(db, loan.id)).not.toHaveLength(0);

      old.resolve({ item, fields: fields('old title') });
      fresh.resolve({ item, fields: fields('new title') });
      await generated[1].promise;
      expect(
        scheduled.filter((request) => request.content.data?.reminderType === 'loan_due'),
      ).toHaveLength(1);
      expect(JSON.stringify(scheduled)).not.toContain('old title');
      expect(JSON.stringify(scheduled)).toContain('new title');
      expect(
        scheduled.filter((request) => request.content.data?.reminderType === 'vault_reminder'),
      ).toHaveLength(1);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
      if (originalList) {
        jest
          .mocked(Notifications.getAllScheduledNotificationsAsync)
          .mockImplementation(originalList);
      }
      if (originalSchedule) {
        jest.mocked(Notifications.scheduleNotificationAsync).mockImplementation(originalSchedule);
      }
    }
  });

  it('invalidates an in-progress hook sync immediately before submitting private reminders', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await setNotificationsEnabled(db, true);
    jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const mockedVault = jest.requireMock<typeof import('../src/core/vault')>('../src/core/vault');
    jest
      .spyOn(mockedVault, 'listVaultItems')
      .mockImplementation(async (_db, options) => (options?.type === 'REMINDER' ? [item] : []));
    jest.spyOn(mockedVault, 'isVaultUnlocked').mockResolvedValue(true);
    jest.spyOn(mockedVault, 'isVaultExplicitlyLocked').mockReturnValue(false);
    jest
      .spyOn(mockedVault, 'getVaultItemWithDecryptedFields')
      .mockResolvedValue({ item, fields: fields('private title') });
    const reached = deferred<void>();
    const permission = deferred<Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>>();
    jest.spyOn(Notifications, 'getPermissionsAsync').mockImplementationOnce(() => {
      reached.resolve();
      return permission.promise;
    });
    const originalSync = notificationService.syncNotifications;
    const finished = [deferred<void>(), deferred<void>()];
    let runs = 0;
    const syncSpy = jest
      .spyOn(notificationService, 'syncNotifications')
      .mockImplementation((...args) => {
        const result = originalSync(...args);
        const completion = finished[runs++];
        void result.then(() => completion.resolve());
        return result;
      });
    const onError = jest.fn();
    const harness = createHookHarness(
      (active: boolean) => useApplicationNotifications(active, onError),
      true as boolean,
    );
    try {
      await reached.promise;
      vault.clearDecryptedVaultCache();
      harness.rerender(false);
      harness.rerender(true);
      permission.resolve({ status: 'granted' } as Awaited<
        ReturnType<typeof Notifications.getPermissionsAsync>
      >);
      await finished[0].promise;
      expect(syncSpy).toHaveBeenCalledTimes(1);
      expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
      expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
      await finished[1].promise;
      expect(syncSpy).toHaveBeenCalledTimes(2);
      expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }
  });

  it('rechecks the guard at scheduling while preserving finance and existing reminders', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    jest.spyOn(Notifications, 'getAllScheduledNotificationsAsync').mockResolvedValueOnce([
      {
        identifier: 'existing-vault',
        content: {
          title: null,
          subtitle: null,
          body: 'Existing reminder – Due today',
          categoryIdentifier: null,
          sound: null,
          threadIdentifier: null,
          data: { reminderType: 'vault_reminder', reminderId: 'old' },
        },
        trigger: null,
      },
      {
        identifier: 'existing-birthday',
        content: {
          title: null,
          subtitle: null,
          body: "Today is Asha's birthday!",
          categoryIdentifier: null,
          sound: null,
          threadIdentifier: null,
          data: { reminderType: 'birthday', birthdayId: 'old' },
        },
        trigger: null,
      },
    ]);
    const reachedPermission = deferred<void>();
    const permission = deferred<Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>>();
    jest.spyOn(Notifications, 'getPermissionsAsync').mockImplementationOnce(() => {
      reachedPermission.resolve();
      return permission.promise;
    });
    let active = true;
    const loan = {
      id: 'loan',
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
    const birthdays = [
      {
        birthdayId: 'birthday',
        name: 'private birthday',
        birthDate: '1990-12-20',
        reminderDaysBefore: 1,
        reminderEnabled: true,
      },
    ];
    const run = notificationService.syncNotifications(
      db,
      [loan],
      [],
      [],
      new Map(),
      true,
      '09:00',
      [],
      [],
      birthdays,
      true,
      [],
      [reminder],
      () => active,
    );
    await reachedPermission.promise;
    active = false;
    permission.resolve({ status: 'granted' } as Awaited<
      ReturnType<typeof Notifications.getPermissionsAsync>
    >);
    await run;
    let requests = jest.mocked(Notifications.scheduleNotificationAsync).mock.calls;
    expect(requests.some(([request]) => request.content.data?.reminderType === 'loan_due')).toBe(
      true,
    );
    expect(
      requests.some(([request]) => request.content.data?.reminderType === 'vault_reminder'),
    ).toBe(false);
    expect(requests.some(([request]) => request.content.data?.reminderType === 'birthday')).toBe(
      false,
    );
    expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();

    active = true;
    await notificationService.syncNotifications(
      db,
      [],
      [],
      [],
      new Map(),
      true,
      '09:00',
      [],
      [],
      birthdays,
      true,
      [],
      [reminder],
      () => active,
    );
    requests = jest.mocked(Notifications.scheduleNotificationAsync).mock.calls;
    expect(
      requests.some(([request]) => request.content.data?.reminderType === 'vault_reminder'),
    ).toBe(true);
    expect(requests.some(([request]) => request.content.data?.reminderType === 'birthday')).toBe(
      true,
    );
  });

  it('does not submit native birthday schedules from a stale run', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const nativeSync = jest.fn(async (_records: { name: string }[]) => undefined);
    const modules = NativeModules as typeof NativeModules & {
      KhisafeBirthdayNotifications?: { syncBirthdaySchedules: typeof nativeSync };
    };
    const originalPlatform = Platform.OS;
    Platform.OS = 'android';
    modules.KhisafeBirthdayNotifications = { syncBirthdaySchedules: nativeSync };
    const reached = deferred<void>();
    const scheduled =
      deferred<Awaited<ReturnType<typeof Notifications.getAllScheduledNotificationsAsync>>>();
    jest.spyOn(Notifications, 'getAllScheduledNotificationsAsync').mockImplementationOnce(() => {
      reached.resolve();
      return scheduled.promise;
    });
    let active = true;
    const birthdays = [
      {
        birthdayId: 'birthday',
        name: 'private birthday',
        birthDate: '1990-12-20',
        reminderDaysBefore: 1,
        reminderEnabled: true,
      },
    ];
    try {
      const run = notificationService.syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '09:00',
        [],
        [],
        birthdays,
        true,
        [],
        null,
        () => active,
      );
      await reached.promise;
      active = false;
      scheduled.resolve([]);
      await run;
      expect(nativeSync).not.toHaveBeenCalled();
      active = true;
      await notificationService.syncNotifications(
        db,
        [],
        [],
        [],
        new Map(),
        true,
        '09:00',
        [],
        [],
        birthdays,
        true,
        [],
        null,
        () => active,
      );
      expect(nativeSync).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ birthdayId: 'birthday' })]),
      );
      expect(JSON.stringify(nativeSync.mock.calls)).toContain('private birthday');
      expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith(
        'vault-reminders',
        expect.objectContaining({ lockscreenVisibility: 1 }),
      );
    } finally {
      Platform.OS = originalPlatform;
      delete modules.KhisafeBirthdayNotifications;
    }
  });

  it('does not schedule reminders when notifications are disabled', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await notificationService.syncNotifications(
      db,
      [],
      [],
      [],
      new Map(),
      false,
      '09:00',
      [],
      [],
      null,
      true,
      [],
      [reminder],
    );
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('does not load Vault reminders when the notification setting is disabled', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await setNotificationsEnabled(db, false);
    jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const mockedVault = jest.requireMock<typeof import('../src/core/vault')>('../src/core/vault');
    const list = jest.spyOn(mockedVault, 'listVaultItems');
    const originalSync = notificationService.syncNotifications;
    const finished = deferred<void>();
    jest.spyOn(notificationService, 'syncNotifications').mockImplementation((...args) => {
      const result = originalSync(...args);
      void result.then(() => finished.resolve());
      return result;
    });
    const harness = createHookHarness(
      () => useApplicationNotifications(true, jest.fn()),
      undefined,
    );
    try {
      await finished.promise;
      expect(list).not.toHaveBeenCalled();
      expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
    } finally {
      harness.unmount();
    }
  });
});
