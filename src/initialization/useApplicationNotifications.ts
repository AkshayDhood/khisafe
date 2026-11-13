import { useEffect } from 'react';

import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { syncLoanDueNotifications } from '../core/notifications/loanDueNotifications';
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
          snapshot.loanDueNotificationsEnabled,
          snapshot.loanDueReminderTime,
        ),
      )
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : 'Could not schedule reminders'),
      );
  }, [snapshot, setError]);
}
