import { useEffect, useLayoutEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { onDataChanged } from '../core/database/initialization/notify';
import {
  getNextScheduledRetryDelayMs,
  syncNotifications,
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
import { getVaultItemWithFields, listVaultItems, validateVaultReminderFields } from '../core/vault';
import type {
  BirthdayReminderInput,
  ReminderWindowSchedule,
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
  const lifecycleRef = useRef(0);
  const performSyncRef = useRef<(() => Promise<void>) | null>(null);

  useLayoutEffect(() => {
    activeRef.current = active;
    lifecycleRef.current += 1;
    return () => {
      activeRef.current = false;
      lifecycleRef.current += 1;
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const lifecycle = lifecycleRef.current;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNextRetryIfNeeded = async (db: Awaited<ReturnType<typeof openDatabase>>) => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (!activeRef.current || lifecycleRef.current !== lifecycle) return;
      try {
        const delayMs = await getNextScheduledRetryDelayMs(db);
        if (delayMs === null || !activeRef.current || lifecycleRef.current !== lifecycle) return;
        retryTimer = setTimeout(
          () => {
            retryTimer = null;
            void performSyncRef.current?.();
          },
          Math.max(1_000, delayMs),
        );
      } catch (cause) {
        console.warn(
          `[Notifications] Could not schedule next retry timer: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
    };

    const performSync = async (): Promise<void> => {
      if (!activeRef.current || lifecycleRef.current !== lifecycle) return;
      if (syncingRef.current) {
        dirtyRef.current = true;
        return;
      }
      syncingRef.current = true;
      dirtyRef.current = false;
      const isCurrentRun = () => activeRef.current && lifecycleRef.current === lifecycle;
      let syncDb: Awaited<ReturnType<typeof openDatabase>> | null = null;
      let shouldScheduleRetry = false;
      try {
        const db = await openDatabase();
        syncDb = db;
        const settings = await getAppSettings(db);
        if (!settings.notificationsEnabled) {
          if (retryTimer) {
            clearTimeout(retryTimer);
            retryTimer = null;
          }
          await syncNotifications(db, [], [], [], new Map(), false, settings.notificationTime);
          return;
        }
        shouldScheduleRetry = true;
        const categoryReadErrors: string[] = [];
        const safeRead = async <T>(label: string, fn: () => Promise<T>): Promise<T | null> => {
          try {
            return await fn();
          } catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause);
            console.warn(`[Notifications] Failed to load ${label}: ${detail}`);
            categoryReadErrors.push(`Could not load ${label}: ${detail}`);
            return null;
          }
        };
        const emiGeneration = await safeRead('due loan EMI entries', () =>
          generateDueLoanEmiEntries(db),
        );
        const today = toLocalDateString();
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
          birthdayItems,
          reminderItems,
        ] = await Promise.all([
          safeRead('accounts', () => listAccounts(db, false)),
          safeRead('categories', () => listCategories(db)),
          safeRead('loans', () => listNotificationLoans(db, today)),
          safeRead('loan repayments', () => listNotificationRepayments(db, today)),
          safeRead('recurring transactions', () => listNotificationRecurring(db)),
          safeRead('recurring deposits', () => listNotificationRecurringDeposits(db)),
          safeRead('RD pending entries', () => listNotificationRecurringDepositPending(db)),
          safeRead('mutual funds', () => listNotificationMutualFunds(db)),
          safeRead('MF schedules', () => listNotificationMutualFundSchedules(db)),
          safeRead('MF pending entries', () => listNotificationMutualFundPendingEntries(db)),
          safeRead('loan EMI schedules', () => listNotificationLoanEmiSchedules(db)),
          safeRead('loan EMI entries', () => listLoanEmiEntries(db)),
          safeRead('birthday reminders', () =>
            listVaultItems(db, {
              type: 'BIRTHDAY',
              includeArchived: false,
              includeDeleted: false,
            }),
          ),
          safeRead('Vault reminders', () =>
            listVaultItems(db, {
              type: 'REMINDER',
              includeArchived: false,
              includeDeleted: false,
            }),
          ),
        ]);

        const failedFinanceTypes = new Set<ReminderWindowSchedule['type']>();
        if (loans === null || repayments === null) {
          failedFinanceTypes.add('loan_due');
          failedFinanceTypes.add('loan_emi');
        }
        if (emiGeneration === null || emiSchedules === null || emiEntries === null) {
          failedFinanceTypes.add('loan_emi');
        }
        if (accounts === null) {
          failedFinanceTypes.add('credit_card_bill_advance');
          failedFinanceTypes.add('credit_card_bill_due');
        }
        if (recurring === null || categories === null) {
          failedFinanceTypes.add('recurring_reminder');
        }
        if (recurringDeposits === null || rdPending === null) {
          failedFinanceTypes.add('rd_instalment');
        }
        if (mutualFunds === null || mfSchedules === null || mfPending === null) {
          failedFinanceTypes.add('mf_sip');
        }

        const safeAccounts = accounts ?? [];
        const safeCategories = categories ?? [];
        const safeLoans = loans ?? [];
        const safeRepayments = repayments ?? [];
        const safeRecurring = recurring ?? [];
        const safeRecurringDeposits = recurringDeposits ?? [];
        const safeRdPending = rdPending ?? [];
        const safeMutualFunds = mutualFunds ?? [];
        const safeMfSchedules = mfSchedules ?? [];
        const safeMfPending = mfPending ?? [];
        const safeEmiSchedules = emiSchedules ?? [];
        const safeEmiEntries = emiEntries ?? [];

        const categoryNames = new Map(safeCategories.map((c) => [c.id, c.name]));
        const now = new Date();
        const emiReminders = failedFinanceTypes.has('loan_emi')
          ? []
          : buildLoanEmiReminders({
              loans: safeLoans,
              schedules: safeEmiSchedules,
              entries: safeEmiEntries,
              repayments: safeRepayments,
              today,
              globalEnabled: settings.notificationsEnabled,
            });
        const creditCardBillReminders = failedFinanceTypes.has('credit_card_bill_due')
          ? []
          : buildCreditCardBillReminders({
              accounts: safeAccounts,
              today,
              now,
              time: settings.notificationTime,
              globalEnabled: settings.notificationsEnabled,
              includeSameDayCatchUp: true,
            });

        let birthdayReminders: BirthdayReminderInput[] | null = null;
        let vaultReminders: VaultReminderReconciliation = { status: 'unavailable' };

        if (birthdayItems && isCurrentRun()) {
          const reminders: BirthdayReminderInput[] = [];
          for (const item of birthdayItems) {
            try {
              const data = await getVaultItemWithFields(db, item.id);
              if (!isCurrentRun()) break;
              if (data) {
                const birthDate = data.fields.birth_date ?? '';
                const parsedReminderDays = parseInt(data.fields.reminder_days_before ?? '1', 10);
                const reminderDaysBefore =
                  Number.isFinite(parsedReminderDays) && parsedReminderDays >= 1
                    ? parsedReminderDays
                    : 1;
                const reminderEnabled = data.fields.reminder_enabled !== '0';
                const birthdayDayEnabled = data.fields.birthday_day_enabled === '1';
                if (birthDate) {
                  reminders.push({
                    birthdayId: item.id,
                    name: item.title,
                    birthDate,
                    reminderDaysBefore,
                    reminderEnabled,
                    birthdayDayEnabled,
                  });
                }
              }
            } catch (cause) {
              console.warn(
                `[Notifications] Failed to read birthday item ${item.id}: ${
                  cause instanceof Error ? cause.message : String(cause)
                }`,
              );
            }
          }
          if (isCurrentRun()) {
            birthdayReminders = reminders;
          }
        }

        if (reminderItems && isCurrentRun()) {
          const notificationReminders: VaultReminderInput[] = [];
          const unreadableReminderIds: string[] = [];
          for (const item of reminderItems) {
            if (!isCurrentRun()) break;
            try {
              const data = await getVaultItemWithFields(db, item.id);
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
              console.warn(
                `[Notifications] Failed to read Vault reminder ${item.id}: ${
                  cause instanceof Error ? cause.message : String(cause)
                }`,
              );
              unreadableReminderIds.push(item.id);
            }
          }
          if (isCurrentRun()) {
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

        await syncNotifications(
          db,
          safeLoans,
          safeRepayments,
          safeRecurring,
          categoryNames,
          settings.notificationsEnabled,
          settings.notificationTime,
          failedFinanceTypes.has('rd_instalment')
            ? []
            : buildRecurringDepositReminders({
                deposits: safeRecurringDeposits,
                pending: safeRdPending,
                today,
                globalEnabled: settings.notificationsEnabled,
              }),
          failedFinanceTypes.has('mf_sip')
            ? []
            : buildMutualFundReminders({
                funds: safeMutualFunds,
                schedules: safeMfSchedules,
                pending: safeMfPending,
                today,
                globalEnabled: settings.notificationsEnabled,
              }),
          birthdayReminders,
          settings.notificationsEnabled,
          emiReminders,
          vaultReminders,
          isCurrentRun,
          creditCardBillReminders,
          failedFinanceTypes,
        );
        if (categoryReadErrors.length > 0) {
          throw new Error(categoryReadErrors[0]);
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not schedule reminders');
      } finally {
        syncingRef.current = false;
        if (syncDb && shouldScheduleRetry && activeRef.current) {
          void scheduleNextRetryIfNeeded(syncDb);
        }
        if (dirtyRef.current && activeRef.current) {
          dirtyRef.current = false;
          void Promise.resolve().then(() => performSyncRef.current?.());
        }
      }
    };

    performSyncRef.current = performSync;
    void performSync();

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = onDataChanged(
      (event) => {
        const isGlobalChange = event === 'all' || (Array.isArray(event) && event.includes('all'));
        if (isGlobalChange) {
          if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
          }
          void performSync();
          return;
        }
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          void performSync();
        }, 300);
      },
      ['accounts', 'loans', 'recurring', 'investments', 'settings', 'all', 'vault'],
    );
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void performSync();
    });
    const receivedSubscription = Notifications.addNotificationReceivedListener?.(() => {
      void performSync();
    });

    return () => {
      if (performSyncRef.current === performSync) performSyncRef.current = null;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (retryTimer) clearTimeout(retryTimer);
      appStateSubscription.remove();
      receivedSubscription?.remove();
      unsubscribe();
    };
  }, [active, setError]);
}
