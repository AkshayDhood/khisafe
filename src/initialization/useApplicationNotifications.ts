import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { onDataChanged } from '../core/database/initialization/notify';
import { syncNotifications } from '../core/notifications/notifications';
import {
  getAppSettings,
  generateDueLoanEmiEntries,
  listCategories,
  listNotificationLoans,
  listNotificationLoanEmiSchedules,
  listLoanEmiEntries,
  listNotificationMutualFundPendingEntries,
  listNotificationMutualFunds,
  listNotificationMutualFundSchedules,
  listNotificationRecurring,
  listNotificationRecurringDepositPending,
  listNotificationRecurringDeposits,
  listNotificationRepayments,
} from '../core/database/repositories';
import { buildRecurringDepositReminders } from '../features/investments/services/recurringDeposits';
import { buildMutualFundReminders } from '../features/investments/services/mutualFunds';
import { buildLoanEmiReminders } from '../core/database/repositories/loanEmi';
import { toLocalDateString } from '../shared/utils/dates';
import {
  getAllVaultSettings,
  getVaultItemWithDecryptedFields,
  isVaultExplicitlyLocked,
  isVaultUnlocked,
  listVaultItems,
  validateVaultReminderFields,
} from '../core/vault';
import type {
  BirthdayReminderInput,
  VaultReminderInput,
  VaultReminderReconciliation,
} from '../core/notifications/notificationReminders';

export function useApplicationNotifications(
  active: boolean,
  setError: (message: string | null) => void,
) {
  const syncingRef = useRef(false);
  const dirtyRef = useRef(false);
  const activeRef = useRef(false);

  useEffect(() => {
    activeRef.current = active;
    if (!active) return;

    const performSync = async (): Promise<void> => {
      if (syncingRef.current) {
        dirtyRef.current = true;
        return;
      }
      syncingRef.current = true;
      dirtyRef.current = false;
      try {
        const db = await openDatabase();
        const settings = await getAppSettings(db);
        if (!settings.notificationsEnabled) {
          await syncNotifications(db, [], [], [], new Map(), false, settings.notificationTime);
          return;
        }
        const [
          categories,
          loans,
          repayments,
          recurring,
          recurringDeposits,
          rdPending,
          mutualFunds,
          mfSchedules,
          mfPending,
          vaultSettings,
          birthdayItems,
          reminderItems,
          emiSchedules,
          emiEntries,
        ] = await Promise.all([
          listCategories(db),
          listNotificationLoans(db, toLocalDateString()),
          listNotificationRepayments(db, toLocalDateString()),
          listNotificationRecurring(db),
          listNotificationRecurringDeposits(db),
          listNotificationRecurringDepositPending(db),
          listNotificationMutualFunds(db),
          listNotificationMutualFundSchedules(db),
          listNotificationMutualFundPendingEntries(db),
          getAllVaultSettings(db),
          listVaultItems(db, { type: 'BIRTHDAY', includeArchived: false, includeDeleted: false }),
          listVaultItems(db, { type: 'REMINDER', includeArchived: false, includeDeleted: false }),
          listNotificationLoanEmiSchedules(db),
          listLoanEmiEntries(db),
        ]);

        const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
        const today = toLocalDateString();
        const emiReminders = buildLoanEmiReminders({
          loans,
          schedules: emiSchedules,
          entries: emiEntries,
          repayments,
          today,
          globalEnabled: settings.notificationsEnabled,
        });

        let birthdayReminders: BirthdayReminderInput[] | null = null;
        let vaultReminders: VaultReminderReconciliation = { status: 'unavailable' };
        const isExplicitlyLocked = isVaultExplicitlyLocked();
        const vaultUnlocked = !isExplicitlyLocked && (await isVaultUnlocked());
        if (vaultUnlocked) {
          const reminders: BirthdayReminderInput[] = [];
          const notificationReminders: VaultReminderInput[] = [];
          const unreadableReminderIds: string[] = [];
          for (const item of birthdayItems) {
            try {
              const data = await getVaultItemWithDecryptedFields(db, item.id);
              if (data) {
                const birthDate = data.fields.birth_date ?? data.fields.date_of_birth ?? '';
                const legacyReminderDays = parseInt(data.fields.reminder_days_before ?? '0', 10);
                const legacyReminderEnabled = data.fields.reminder_enabled !== '0';
                const reminderDaysBefore =
                  Number.isFinite(legacyReminderDays) && legacyReminderDays >= 1
                    ? legacyReminderDays
                    : 1;
                const reminderEnabled =
                  data.fields.reminder_enabled !== undefined
                    ? legacyReminderEnabled && legacyReminderDays !== 0
                    : true;
                const birthdayDayEnabled =
                  data.fields.birthday_day_enabled !== undefined
                    ? data.fields.birthday_day_enabled !== '0'
                    : legacyReminderEnabled && legacyReminderDays === 0;
                if (birthDate) {
                  reminders.push({
                    birthdayId: item.id,
                    name: item.title,
                    birthDate,
                    reminderDaysBefore: isNaN(reminderDaysBefore) ? 0 : reminderDaysBefore,
                    reminderEnabled,
                    birthdayDayEnabled,
                  });
                }
              }
            } catch {
              // Gracefully handle item read failure
            }
          }
          for (const item of reminderItems) {
            try {
              const data = await getVaultItemWithDecryptedFields(db, item.id);
              const fields = data?.fields;
              if (!fields) throw new Error('Vault Reminder data was unavailable');
              validateVaultReminderFields(fields);
              notificationReminders.push({
                reminderId: item.id,
                title: fields.reminder_title,
                reminderDate: fields.reminder_date,
                reminderTime: fields.reminder_time,
                notificationEnabled: fields.notification_enabled !== '0',
                advanceNotificationEnabled: fields.advance_notification_enabled === '1',
                advanceDays: parseInt(fields.advance_days ?? '1', 10),
                completedAt: fields.completed_at || null,
              });
            } catch (cause) {
              unreadableReminderIds.push(item.id);
              console.warn(
                '[notifications] vault_reminder_read_failed',
                item.id,
                cause instanceof Error ? cause.message : 'unknown error',
              );
            }
          }
          birthdayReminders = reminders;
          vaultReminders =
            unreadableReminderIds.length > 0
              ? {
                  status: 'partial',
                  reminders: notificationReminders,
                  unreadableReminderIds,
                }
              : { status: 'complete', reminders: notificationReminders };
        }

        const birthdayNotificationsEnabled = vaultSettings.birthday_notifications_enabled === '1';

        await syncNotifications(
          db,
          loans,
          repayments,
          recurring,
          categoryNames,
          settings.notificationsEnabled,
          settings.notificationTime,
          buildRecurringDepositReminders({
            deposits: recurringDeposits,
            pending: rdPending,
            today,
            globalEnabled: settings.notificationsEnabled,
          }),
          buildMutualFundReminders({
            funds: mutualFunds,
            schedules: mfSchedules,
            pending: mfPending,
            today,
            globalEnabled: settings.notificationsEnabled,
          }),
          birthdayReminders,
          birthdayNotificationsEnabled,
          emiReminders,
          vaultReminders,
        );
        await generateDueLoanEmiEntries(db);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not schedule reminders');
      } finally {
        syncingRef.current = false;
        if (dirtyRef.current && activeRef.current) {
          dirtyRef.current = false;
          void Promise.resolve().then(performSync);
        }
      }
    };

    void performSync();

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = onDataChanged(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void performSync();
      }, 300);
    }, ['loans', 'recurring', 'investments', 'settings', 'all', 'vault']);
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void performSync();
    });
    const receivedSubscription = Notifications.addNotificationReceivedListener?.(() => {
      void performSync();
    });

    return () => {
      activeRef.current = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      appStateSubscription.remove();
      receivedSubscription?.remove();
      unsubscribe();
    };
  }, [active, setError]);
}
