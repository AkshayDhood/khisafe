import { useEffect, useLayoutEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { onDataChanged } from '../core/database/initialization/notify';
import {
  removeLegacyGenericNotifications,
  syncNotifications,
  LegacyNotificationCleanupError,
} from '../core/notifications/notifications';
import {
  getAppSettings,
  generateDueLoanEmiEntries,
  listAccounts,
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
import { buildCreditCardBillReminders } from '../features/accounts/services/creditCardBilling';
import { buildRecurringDepositReminders } from '../features/investments/services/recurringDeposits';
import { buildMutualFundReminders } from '../features/investments/services/mutualFunds';
import { buildLoanEmiReminders } from '../core/database/repositories/loanEmi';
import { toLocalDateString } from '../shared/utils/dates';
import {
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
import {
  getVaultCacheGeneration,
  subscribeToVaultCacheInvalidation,
} from '../core/vault/services/vaultCacheService';

export function useApplicationNotifications(
  active: boolean,
  setError: (message: string | null) => void,
) {
  const syncingRef = useRef(false);
  const dirtyRef = useRef(false);
  const activeRef = useRef(false);
  const lifecycleRef = useRef(0);
  const performSyncRef = useRef<(() => Promise<void>) | null>(null);
  const invalidateVaultWorkRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    activeRef.current = active;
    lifecycleRef.current += 1;
    return () => {
      activeRef.current = false;
      lifecycleRef.current += 1;
      invalidateVaultWorkRef.current?.();
    };
  }, [active]);

  useEffect(() => {
    let mounted = true;
    const cleanup = async () => {
      try {
        await removeLegacyGenericNotifications();
      } catch {
        if (mounted) setError('Could not remove generic reminder schedules');
      }
    };
    void cleanup();
    return () => {
      mounted = false;
    };
  }, [setError]);

  useEffect(() => {
    if (!active) return;
    const lifecycle = lifecycleRef.current;

    const performSync = async (): Promise<void> => {
      if (!activeRef.current || lifecycleRef.current !== lifecycle) return;
      if (syncingRef.current) {
        dirtyRef.current = true;
        return;
      }
      syncingRef.current = true;
      dirtyRef.current = false;
      const cacheGeneration = getVaultCacheGeneration();
      const isCurrentRun = () =>
        activeRef.current &&
        lifecycleRef.current === lifecycle &&
        getVaultCacheGeneration() === cacheGeneration;
      const isVaultContentCurrent = () => isCurrentRun() && !isVaultExplicitlyLocked();
      let invalidateVaultWork!: () => void;
      const vaultInvalidated = new Promise<void>((resolve) => {
        invalidateVaultWork = resolve;
      });
      invalidateVaultWorkRef.current = invalidateVaultWork;
      const unsubscribeInvalidation = subscribeToVaultCacheInvalidation(invalidateVaultWork);
      const waitForVault = async <T>(work: Promise<T>): Promise<{ value: T } | null> => {
        const result = await Promise.race([
          work.then((value) => ({ value })),
          vaultInvalidated.then(() => null),
        ]);
        return isVaultContentCurrent() ? result : null;
      };
      try {
        const db = await openDatabase();
        const settings = await getAppSettings(db);
        if (!settings.notificationsEnabled) {
          await syncNotifications(db, [], [], [], new Map(), false, settings.notificationTime);
          return;
        }
        const vaultItemsPromise = isVaultContentCurrent()
          ? Promise.all([
              listVaultItems(db, {
                type: 'BIRTHDAY',
                includeArchived: false,
                includeDeleted: false,
              }),
              listVaultItems(db, {
                type: 'REMINDER',
                includeArchived: false,
                includeDeleted: false,
              }),
            ]).catch(() => {
              console.warn('[notifications] vault_items_read_failed');
              return null;
            })
          : Promise.resolve(null);
        const [
          accounts,
          categories,
          loans,
          repayments,
          recurring,
          recurringDeposits,
          rdPending,
          mutualFunds,
          mfSchedules,
          mfPending,
          emiSchedules,
          emiEntries,
        ] = await Promise.all([
          listAccounts(db, false),
          listCategories(db),
          listNotificationLoans(db, toLocalDateString()),
          listNotificationRepayments(db, toLocalDateString()),
          listNotificationRecurring(db),
          listNotificationRecurringDeposits(db),
          listNotificationRecurringDepositPending(db),
          listNotificationMutualFunds(db),
          listNotificationMutualFundSchedules(db),
          listNotificationMutualFundPendingEntries(db),
          listNotificationLoanEmiSchedules(db),
          listLoanEmiEntries(db),
        ]);

        const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
        const today = toLocalDateString();
        const now = new Date();
        const emiReminders = buildLoanEmiReminders({
          loans,
          schedules: emiSchedules,
          entries: emiEntries,
          repayments,
          today,
          globalEnabled: settings.notificationsEnabled,
        });
        const creditCardBillReminders = buildCreditCardBillReminders({
          accounts,
          today,
          now,
          time: settings.notificationTime,
          globalEnabled: settings.notificationsEnabled,
        });

        let birthdayReminders: BirthdayReminderInput[] | null = null;
        let vaultReminders: VaultReminderReconciliation = { status: 'unavailable' };
        const vaultItems = isVaultContentCurrent()
          ? (await waitForVault(vaultItemsPromise))?.value
          : null;
        const isExplicitlyLocked = isVaultExplicitlyLocked();
        const vaultUnlocked =
          vaultItems &&
          isVaultContentCurrent() &&
          !isExplicitlyLocked &&
          (await waitForVault(isVaultUnlocked()))?.value;
        if (vaultItems && vaultUnlocked && isVaultContentCurrent()) {
          const [birthdayItems, reminderItems] = vaultItems;
          const reminders: BirthdayReminderInput[] = [];
          const notificationReminders: VaultReminderInput[] = [];
          const unreadableReminderIds: string[] = [];
          for (const item of birthdayItems) {
            try {
              const result = await waitForVault(getVaultItemWithDecryptedFields(db, item.id));
              if (!result) break;
              const data = result.value;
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
              if (!isVaultContentCurrent()) break;
              // Gracefully handle item read failure
            }
          }
          for (const item of reminderItems) {
            if (!isVaultContentCurrent()) break;
            try {
              const result = await waitForVault(getVaultItemWithDecryptedFields(db, item.id));
              if (!result) break;
              const data = result.value;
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
            } catch {
              if (!isVaultContentCurrent()) break;
              unreadableReminderIds.push(item.id);
              console.warn('[notifications] vault_reminder_read_failed');
            }
          }
          if (isVaultContentCurrent()) {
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
        }

        let notificationError: unknown = null;
        try {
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
            settings.notificationsEnabled,
            emiReminders,
            vaultReminders,
            isVaultContentCurrent,
            creditCardBillReminders,
          );
        } catch (cause) {
          if (!(cause instanceof LegacyNotificationCleanupError)) throw cause;
          notificationError = cause;
        }
        await generateDueLoanEmiEntries(db);
        if (notificationError) throw notificationError;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not schedule reminders');
      } finally {
        unsubscribeInvalidation();
        if (invalidateVaultWorkRef.current === invalidateVaultWork) {
          invalidateVaultWorkRef.current = null;
        }
        syncingRef.current = false;
        if (dirtyRef.current && activeRef.current) {
          dirtyRef.current = false;
          void Promise.resolve().then(() => performSyncRef.current?.());
        }
      }
    };

    performSyncRef.current = performSync;
    void performSync();

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = onDataChanged(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void performSync();
      }, 300);
    }, ['accounts', 'loans', 'recurring', 'investments', 'settings', 'all', 'vault']);
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void performSync();
    });
    const receivedSubscription = Notifications.addNotificationReceivedListener?.(() => {
      void performSync();
    });

    return () => {
      if (performSyncRef.current === performSync) performSyncRef.current = null;
      if (debounceTimer) clearTimeout(debounceTimer);
      appStateSubscription.remove();
      receivedSubscription?.remove();
      unsubscribe();
    };
  }, [active, setError]);
}
