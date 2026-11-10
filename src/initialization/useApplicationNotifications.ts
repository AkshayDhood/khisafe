import { useEffect } from 'react';

import { getDatabase as openDatabase } from '../core/database/expoClient';
import { syncLoanDueNotifications } from '../core/notifications/loanDueNotifications';
import { syncRecurringNotifications } from '../core/notifications/recurringNotifications';
import type { PaisaSnapshot } from '../shared/types/appTypes';

export function useApplicationNotifications(
  snapshot: PaisaSnapshot | null,
  setError: (message: string | null) => void,
) {
  useEffect(() => {
    if (!snapshot) return;
    void syncRecurringNotifications(
      snapshot.recurring,
      new Map(snapshot.categories.map((category) => [category.id, category.name])),
    ).catch((cause: unknown) =>
      setError(cause instanceof Error ? cause.message : 'Could not schedule local reminders'),
    );
  }, [snapshot, setError]);

  useEffect(() => {
    if (!snapshot) return;
    void openDatabase()
      .then((db) =>
        syncLoanDueNotifications(
          db,
          snapshot.loans,
          snapshot.repayments,
          snapshot.loanDueNotificationsEnabled,
          snapshot.loanDueReminderTime,
        ),
      )
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : 'Could not schedule loan due reminders'),
      );
  }, [snapshot, setError]);
}
