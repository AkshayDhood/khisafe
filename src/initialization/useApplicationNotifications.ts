import { useEffect } from 'react';

import { getDatabase as openDatabase } from '../../database/expoClient';
import { syncLoanDueNotifications } from '../../services/loanDueNotifications';
import { syncRecurringNotifications } from '../../services/recurringNotifications';
import type { PaisaSnapshot } from '../core/appTypes';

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
