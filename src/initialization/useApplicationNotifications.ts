import { useEffect } from 'react';

import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { syncLoanDueNotifications } from '../core/notifications/loanDueNotifications';
import { buildRecurringDepositReminders } from '../features/investments/services/recurringDeposits';
import { toLocalDateString } from '../shared/utils/dates';
import type { PaisaSnapshot } from '../shared/types/appTypes';

export function useApplicationNotifications(
  snapshot: PaisaSnapshot | null,
  setError: (message: string | null) => void,
) {
  useEffect(() => {
    if (!snapshot) return;
    const categoryNames = new Map(
      snapshot.categories.map((category) => [category.id, category.name]),
    );
    void openDatabase()
      .then((db) =>
        syncLoanDueNotifications(
          db,
          snapshot.loans,
          snapshot.repayments,
          snapshot.recurring,
          categoryNames,
          snapshot.notificationsEnabled,
          snapshot.notificationTime,
          buildRecurringDepositReminders({
            deposits: snapshot.recurringDeposits,
            pending: snapshot.rdPending,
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
