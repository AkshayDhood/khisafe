import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { getDatabase as openDatabase } from '../../database/expoClient';
import { onDataChanged as subscribeToData } from '../../database/notify';
import {
  getAppSettings,
  getOverallMonthlyBudget,
  listAccounts,
  listBudgets,
  listCategories,
  listLoans,
  listPendingSmsTransactions,
  listRecurring,
  listRepayments,
  listTransactions,
} from '../../database/repositories';
import { toLocalDateString, yearMonthOf } from '../../domain/dates';
import { shouldShowLoadingFeedback } from '../../domain/loadingState';
import { createPendingSmsRefreshCoordinator } from '../../domain/smsReviewNavigation';
import { subscribeToPendingSmsChanges } from '../services/pendingSmsEvents';
import type { PaisaSnapshot } from '../core/appTypes';

let cachedSnapshot: PaisaSnapshot | null = null;

export function usePaisaSnapshot() {
  const [snapshot, setSnapshot] = useState<PaisaSnapshot | null>(cachedSnapshot);
  const [busy, setBusy] = useState(!cachedSnapshot);
  const [showSlowLoading, setShowSlowLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [smsPermissionGranted, setSmsPermissionGranted] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const db = await openDatabase();
      const currentMonth = yearMonthOf(toLocalDateString());
      const [
        accounts,
        categories,
        transactions,
        loans,
        repayments,
        budgets,
        overallMonthlyBudgetPaise,
        recurring,
        settings,
        pendingSmsTransactions,
      ] = await Promise.all([
        listAccounts(db),
        listCategories(db),
        listTransactions(db),
        listLoans(db),
        listRepayments(db),
        listBudgets(db),
        getOverallMonthlyBudget(db, currentMonth),
        listRecurring(db),
        getAppSettings(db),
        listPendingSmsTransactions(db),
      ]);
      const permissionGranted =
        Platform.OS === 'android' &&
        await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS);
      setSmsPermissionGranted(permissionGranted);
      const nextSnapshot: PaisaSnapshot = {
        accounts,
        categories,
        transactions,
        loans,
        repayments,
        budgets,
        overallMonthlyBudgetPaise,
        recurring,
        themeMode: settings.themeMode,
        hideAmounts: settings.hideAmounts,
        defaultExpenseAccountId: settings.defaultExpenseAccountId,
        defaultIncomeAccountId: settings.defaultIncomeAccountId,
        smsDetectionEnabled: settings.smsDetectionEnabled,
        smsLastReceivedAt: settings.smsLastReceivedAt ?? null,
        smsLastProcessingStatus: settings.smsLastProcessingStatus ?? null,
        smsLastFailureReason: settings.smsLastFailureReason ?? null,
        loanDueNotificationsEnabled: settings.loanDueNotificationsEnabled,
        loanDueReminderTime: settings.loanDueReminderTime,
        pendingSmsTransactions,
      };
      cachedSnapshot = nextSnapshot;
      setSnapshot(nextSnapshot);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load your expense data');
    } finally {
      setBusy(false);
    }
  }, []);

  const refreshCoordinatorRef = useRef<ReturnType<typeof createPendingSmsRefreshCoordinator> | null>(null);
  if (!refreshCoordinatorRef.current) {
    refreshCoordinatorRef.current = createPendingSmsRefreshCoordinator(refresh);
  }
  const refreshCoordinator = refreshCoordinatorRef.current;

  useEffect(() => {
    void Promise.resolve().then(() => refreshCoordinator.request());
    const unsubscribe = subscribeToData(() => refreshCoordinator.request());
    return unsubscribe;
  }, [refreshCoordinator]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshCoordinator.request();
    });
    return () => subscription.remove();
  }, [refreshCoordinator]);

  useEffect(() => {
    let active = true;
    const subscription = subscribeToPendingSmsChanges(() => {
      if (active) void refreshCoordinator.request();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [refreshCoordinator]);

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

  return {
    snapshot,
    busy,
    showSlowLoading,
    error,
    setError,
    smsPermissionGranted,
    setSmsPermissionGranted,
    refresh: () => refreshCoordinator.request(),
  };
}
