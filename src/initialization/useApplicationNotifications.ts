import { useEffect, useRef } from 'react';
import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { onDataChanged } from '../core/database/initialization/notify';
import { syncNotifications } from '../core/notifications/notifications';
import {
  getAppSettings,
  listCategories,
  listLoans,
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
import { toLocalDateString } from '../shared/utils/dates';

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
        if (!settings.notificationsEnabled) return;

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
        ]);

        const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
        const today = toLocalDateString();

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
    }, ['loans', 'recurring', 'investments', 'settings', 'all']);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubscribe();
    };
  }, [active, setError]);
}
