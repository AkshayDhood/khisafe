import { useEffect, useRef } from 'react';
import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { onDataChanged } from '../core/database/initialization/notify';
import { syncNotifications } from '../core/notifications/notifications';
import {
  getAppSettings,
  generateDueLoanEmiEntries,
  listCategories,
  listLoans,
  listLoanEmiSchedules,
  listMutualFundPendingEntries,
  listMutualFunds,
  listMutualFundSchedules,
  listRecurring,
  listRecurringDepositPending,
  listRecurringDeposits,
  listRepayments,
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
} from '../core/vault';
import type { BirthdayReminderInput } from '../core/notifications/notificationReminders';

export function useApplicationNotifications(
  active: boolean,
  setError: (message: string | null) => void,
) {
  const syncingRef = useRef(false);

  useEffect(() => {
    if (!active) return;

    const performSync = async () => {
      if (syncingRef.current) return;
      syncingRef.current = true;
      try {
        const db = await openDatabase();
        const settings = await getAppSettings(db);
        if (!settings.notificationsEnabled) {
          await syncNotifications(db, [], [], [], new Map(), false, settings.notificationTime);
          return;
        }
        await generateDueLoanEmiEntries(db);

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
          emiSchedules,
        ] = await Promise.all([
          listCategories(db),
          listLoans(db),
          listRepayments(db),
          listRecurring(db),
          listRecurringDeposits(db),
          listRecurringDepositPending(db),
          listMutualFunds(db),
          listMutualFundSchedules(db),
          listMutualFundPendingEntries(db),
          getAllVaultSettings(db),
          listVaultItems(db, { type: 'BIRTHDAY', includeArchived: false, includeDeleted: false }),
          listLoanEmiSchedules(db),
        ]);

        const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
        const today = toLocalDateString();

        let birthdayReminders: BirthdayReminderInput[] | null = null;
        const isExplicitlyLocked = isVaultExplicitlyLocked();
        const vaultUnlocked = !isExplicitlyLocked && (await isVaultUnlocked());
        if (vaultUnlocked) {
          const reminders: BirthdayReminderInput[] = [];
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
          birthdayReminders = reminders;
        } else {
          birthdayReminders = null;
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
          buildLoanEmiReminders({
            loans,
            schedules: emiSchedules,
            today,
            globalEnabled: settings.notificationsEnabled,
          }),
        );
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not schedule reminders');
      } finally {
        syncingRef.current = false;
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

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubscribe();
    };
  }, [active, setError]);
}
