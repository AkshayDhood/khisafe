import { useCallback, useEffect, useState } from 'react';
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
import {
  PENDING_SMS_REFRESH_INTERVAL_MS,
  pendingSmsReviewsChanged,
} from '../../domain/smsReviewNavigation';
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

  useEffect(() => {
    void Promise.resolve().then(refresh);
    const unsubscribe = subscribeToData(() => refresh());
    return unsubscribe;
  }, [refresh]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  useEffect(() => {
    let active = true;
    let updating = false;
    const refreshPendingSms = async () => {
      // Native SMS writes do not pass through the JS database notification
      // registry. Query once per refresh interval so foreground inserts are
      // observed even when the app is open.
      if (updating) return;
      updating = true;
      try {
        const db = await openDatabase();
        const [settings, pending] = await Promise.all([
          getAppSettings(db),
          listPendingSmsTransactions(db),
        ]);
        if (!active) return;
        setSnapshot((current) => {
          if (!current) return current;
          const pendingChanged = pendingSmsReviewsChanged(
            current.pendingSmsTransactions,
            pending,
          );
          const settingsChanged =
            current.smsDetectionEnabled !== settings.smsDetectionEnabled ||
            current.smsLastReceivedAt !== (settings.smsLastReceivedAt ?? null) ||
            current.smsLastProcessingStatus !== (settings.smsLastProcessingStatus ?? null) ||
            current.smsLastFailureReason !== (settings.smsLastFailureReason ?? null);
          if (!pendingChanged && !settingsChanged) return current;
          const next: PaisaSnapshot = {
            ...current,
            smsDetectionEnabled: settings.smsDetectionEnabled,
            smsLastReceivedAt: settings.smsLastReceivedAt ?? null,
            smsLastProcessingStatus: settings.smsLastProcessingStatus ?? null,
            smsLastFailureReason: settings.smsLastFailureReason ?? null,
            pendingSmsTransactions: pending,
          };
          cachedSnapshot = next;
          return next;
        });
      } catch (cause) {
        if (active) {
          setError(cause instanceof Error ? cause.message : 'Could not refresh bank transaction reviews');
        }
      } finally {
        updating = false;
      }
    };
    void refreshPendingSms();
    const timer = setInterval(() => void refreshPendingSms(), PENDING_SMS_REFRESH_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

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
    refresh,
  };
}
