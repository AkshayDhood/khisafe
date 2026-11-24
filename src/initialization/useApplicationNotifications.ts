import { useEffect } from 'react';

import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { syncNotifications } from '../core/notifications/notifications';
import { buildRecurringDepositReminders } from '../features/investments/services/recurringDeposits';
import { buildMutualFundReminders } from '../features/investments/services/mutualFunds';
import { toLocalDateString } from '../shared/utils/dates';
import type { KhisafeSnapshot } from '../shared/types/appTypes';

export function useApplicationNotifications(
  snapshot: KhisafeSnapshot | null,
  setError: (message: string | null) => void,
) {
  useEffect(() => {
    if (!snapshot?.investments) return;
    const { investments } = snapshot;
    const categoryNames = new Map(
      snapshot.categories.map((category) => [category.id, category.name]),
    );
    void openDatabase()
      .then((db) =>
        syncNotifications(
          db,
          snapshot.loans,
          snapshot.repayments,
          snapshot.recurring,
          categoryNames,
          snapshot.notificationsEnabled,
          snapshot.notificationTime,
          buildRecurringDepositReminders({
            deposits: investments.recurringDeposits,
            pending: investments.rdPending,
            today: toLocalDateString(),
            globalEnabled: snapshot.notificationsEnabled,
          }),
          buildMutualFundReminders({
            funds: investments.mutualFunds,
            schedules: investments.mfSchedules,
            pending: investments.mfPending,
            today: toLocalDateString(),
            globalEnabled: snapshot.notificationsEnabled,
          }),
        ),
      )
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : 'Could not schedule reminders'),
      );
  }, [snapshot, setError]);
}
