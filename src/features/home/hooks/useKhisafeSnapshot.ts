import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import {
  getDatabase as openDatabase,
  resetDatabaseConnection,
} from '../../../core/database/connection/expoClient';
import {
  notifyDataChanged,
  onDataChanged as subscribeToData,
} from '../../../core/database/initialization/notify';
import {
  getAppSettings,
  getLastUsedAccountsByPaymentMethod,
  getOverallMonthlyBudget,
  listAccounts,
  listBudgets,
  listCategories,
  listRecurring,
  type RememberedPaymentMethod,
} from '../../../core/database/repositories';
import { listPendingSmsTransactions } from '../../../core/database/repositories/smsReview';
import { toLocalDateString, yearMonthOf } from '../../../shared/utils/dates';
import { shouldShowLoadingFeedback } from '../../../shared/utils/loadingState';
import { createPendingSmsRefreshCoordinator } from '../../sms-import/utils/smsReviewNavigation';
import { subscribeToPendingSmsChanges } from '../../../services/pendingSmsEvents';
import { requestDeferredSmsReplay } from '../../../core/database/connection/databaseReadiness';
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';

export function useKhisafeSnapshot() {
  const [snapshot, setSnapshot] = useState<KhisafeSnapshot | null>(null);
  const [busy, setBusy] = useState(true);
  const [showSlowLoading, setShowSlowLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [smsPermissionGranted, setSmsPermissionGranted] = useState(false);
  const [snapshotComplete, setSnapshotComplete] = useState(false);
  const refreshVersion = useRef(0);
  const isLockedRef = useRef(false);
  const latestSnapshotRef = useRef<KhisafeSnapshot | null>(null);
  const lastRefreshErrorRef = useRef<unknown>(null);
  const refreshCoordinator = useRef<ReturnType<typeof createPendingSmsRefreshCoordinator> | null>(
    null,
  );

  const performRefresh = useCallback(async (throwOnError = false) => {
    if (isLockedRef.current) return;
    const version = ++refreshVersion.current;
    try {
      const db = await openDatabase();
      const currentMonth = yearMonthOf(toLocalDateString());
      const [
        accounts,
        categories,
        budgets,
        overallMonthlyBudgetPaise,
        recurring,
        settings,
        lastUsedAccountsByPaymentMethod,
        pendingSmsTransactions,
        phoneSmsPermissionGranted,
      ] = await Promise.all([
        listAccounts(db),
        listCategories(db),
        listBudgets(db),
        getOverallMonthlyBudget(db, currentMonth),
        listRecurring(db),
        getAppSettings(db),
        getLastUsedAccountsByPaymentMethod(db),
        listPendingSmsTransactions(db),
        Platform.OS === 'android'
          ? PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS)
          : Promise.resolve(false),
      ]);
      if (version !== refreshVersion.current || isLockedRef.current) return;
      const smsPermission = phoneSmsPermissionGranted && settings.smsDetectionEnabled;
      setSmsPermissionGranted(smsPermission);

      const baseSnapshot: KhisafeSnapshot = {
        accounts,
        categories,
        transactions: [],
        loans: [],
        repayments: [],
        budgets,
        overallMonthlyBudgetPaise,
        recurring,
        themeMode: settings.themeMode,
        hideAmounts: settings.hideAmounts,
        defaultAccountId: settings.defaultAccountId,
        defaultExpenseAccountId: settings.defaultExpenseAccountId,
        defaultIncomeAccountId: settings.defaultIncomeAccountId,
        lastUsedAccountsByPaymentMethod,
        bankAccountOnboardingCompleted: settings.bankAccountOnboardingCompleted,
        creditCardOnboardingCompleted: settings.creditCardOnboardingCompleted,
        smsDetectionEnabled: settings.smsDetectionEnabled,
        smsAutoAddTransactionsEnabled: settings.smsAutoAddTransactionsEnabled,
        smsLastReceivedAt: settings.smsLastReceivedAt ?? null,
        smsLastProcessingStatus: settings.smsLastProcessingStatus ?? null,
        smsLastFailureReason: settings.smsLastFailureReason ?? null,
        notificationsEnabled: settings.notificationsEnabled,
        notificationTime: settings.notificationTime,
        pendingSmsTransactions,
        investments: null,
      };

      latestSnapshotRef.current = baseSnapshot;
      lastRefreshErrorRef.current = null;
      setSnapshot(baseSnapshot);
      setError(null);
      setSnapshotComplete(true);
      setBusy(false);
    } catch (cause) {
      lastRefreshErrorRef.current = cause;
      if (version === refreshVersion.current) {
        const message = cause instanceof Error ? cause.message : 'Could not load your expense data';
        setError(message);
        setBusy(false);
      }
      if (throwOnError) {
        throw cause;
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    await performRefresh(false);
  }, [performRefresh]);

  const requestRefresh = useCallback(
    async (options?: { throwOnError?: boolean }) => {
      await (refreshCoordinator.current?.request() ?? performRefresh(false));
      if (!options?.throwOnError) {
        return;
      }
      if (lastRefreshErrorRef.current) {
        throw lastRefreshErrorRef.current;
      }
      if (!latestSnapshotRef.current?.bankAccountOnboardingCompleted) {
        await performRefresh(true);
        if (!latestSnapshotRef.current?.bankAccountOnboardingCompleted) {
          throw new Error('Could not confirm bank account setup completion. Please try again.');
        }
      }
    },
    [performRefresh],
  );

  useEffect(() => {
    const coordinator = createPendingSmsRefreshCoordinator(refresh);
    refreshCoordinator.current = coordinator;

    return () => {
      coordinator.stop();
      refreshCoordinator.current = null;
    };
  }, [refresh]);

  useEffect(() => {
    if (!refreshCoordinator.current) return;

    void requestRefresh();
    const unsubscribe = subscribeToData(() => {
      void requestRefresh();
    }, ['accounts', 'categories', 'budgets', 'recurring', 'settings', 'sms', 'all']);
    return unsubscribe;
  }, [requestRefresh]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void requestDeferredSmsReplay().catch(() => {
          console.error('[khisafe-sms] deferred replay request failed');
        });
        void requestRefresh();
      }
    });
    return () => subscription.remove();
  }, [requestRefresh]);

  useEffect(() => {
    const subscription = subscribeToPendingSmsChanges(async () => {
      await resetDatabaseConnection();
      void requestRefresh();
      await notifyDataChanged('sms');
      await notifyDataChanged('transactions');
    });
    return () => {
      subscription.remove();
    };
  }, [requestRefresh]);

  useEffect(() => {
    if (!busy) {
      const timer = setTimeout(() => setShowSlowLoading(false), 0);
      return () => clearTimeout(timer);
    }
    const startedAt = Date.now();
    const timer = setTimeout(() => {
      setShowSlowLoading(shouldShowLoadingFeedback(true, startedAt, Date.now()));
    }, 400);
    return () => clearTimeout(timer);
  }, [busy]);

  const clearSensitiveData = useCallback(() => {
    ++refreshVersion.current;
    setSnapshot((prev) =>
      prev
        ? {
            ...prev,
            accounts: [],
            categories: [],
            budgets: [],
            recurring: [],
          }
        : null,
    );
  }, []);

  const setLocked = useCallback(
    (locked: boolean) => {
      if (isLockedRef.current === locked) return;
      isLockedRef.current = locked;
      if (locked) {
        clearSensitiveData();
      } else {
        void requestRefresh();
      }
    },
    [clearSensitiveData, requestRefresh],
  );

  const updateLastUsedAccountInSnapshot = useCallback(
    (paymentMethod: RememberedPaymentMethod, accountId: string | null) => {
      setSnapshot((prev) => {
        if (
          !prev ||
          !prev.lastUsedAccountsByPaymentMethod ||
          prev.lastUsedAccountsByPaymentMethod[paymentMethod] === accountId
        ) {
          return prev;
        }
        const next = {
          ...prev,
          lastUsedAccountsByPaymentMethod: {
            ...prev.lastUsedAccountsByPaymentMethod,
            [paymentMethod]: accountId,
          },
        };
        latestSnapshotRef.current = next;
        return next;
      });
    },
    [],
  );

  return {
    snapshot,
    busy,
    showSlowLoading,
    error,
    setError,
    smsPermissionGranted,
    setSmsPermissionGranted,
    snapshotComplete,
    refresh: requestRefresh,
    updateLastUsedAccountInSnapshot,
    clearSensitiveData,
    setLocked,
  };
}
