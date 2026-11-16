import { useCallback, useEffect, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import {
  getDatabase as openDatabase,
  resetDatabaseConnection,
} from '../../../core/database/connection/expoClient';
import { onDataChanged as subscribeToData } from '../../../core/database/initialization/notify';
import {
  getAppSettings,
  getOverallMonthlyBudget,
  listAccounts,
  listBudgets,
  listCategories,
  generateDueRecurringDepositPending,
  listFixedDeposits,
  listInvestmentActivities,
  listInvestmentModules,
  listRecurringDepositPending,
  listRecurringDeposits,
  listRecurringDepositTransactions,
  listLoans,
  listPendingSmsTransactions,
  listRecurring,
  listRepayments,
  listTransactions,
} from '../../../core/database/repositories';
import { toLocalDateString, yearMonthOf } from '../../../shared/utils/dates';
import { shouldShowLoadingFeedback } from '../../../shared/utils/loadingState';
import { createPendingSmsRefreshCoordinator } from '../../sms-import/utils/smsReviewNavigation';
import { subscribeToPendingSmsChanges } from '../../../services/pendingSmsEvents';
import { requestDeferredSmsReplay } from '../../../core/database/connection/databaseReadiness';
import type { PaisaSnapshot } from '../../../shared/types/appTypes';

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
      await generateDueRecurringDepositPending(db, toLocalDateString());
      const [
        accounts,
        categories,
        transactions,
        loans,
        fixedDeposits,
        repayments,
        budgets,
        overallMonthlyBudgetPaise,
        recurring,
        settings,
        pendingSmsTransactions,
        recurringDeposits,
        rdTransactions,
        rdPending,
        investmentModules,
        investmentActivities,
      ] = await Promise.all([
        listAccounts(db),
        listCategories(db),
        listTransactions(db),
        listLoans(db),
        listFixedDeposits(db),
        listRepayments(db),
        listBudgets(db),
        getOverallMonthlyBudget(db, currentMonth),
        listRecurring(db),
        getAppSettings(db),
        listPendingSmsTransactions(db),
        listRecurringDeposits(db),
        listRecurringDepositTransactions(db),
        listRecurringDepositPending(db),
        listInvestmentModules(db),
        listInvestmentActivities(db),
      ]);
      const permissionGranted =
        Platform.OS === 'android' &&
        (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS));
      setSmsPermissionGranted(permissionGranted);
      const nextSnapshot: PaisaSnapshot = {
        accounts,
        categories,
        transactions,
        loans,
        fixedDeposits,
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
        notificationsEnabled: settings.notificationsEnabled,
        notificationTime: settings.notificationTime,
        pendingSmsTransactions,
        recurringDeposits,
        rdTransactions,
        rdPending,
        investmentModules,
        investmentActivities,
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

  const [refreshCoordinator] = useState(() => createPendingSmsRefreshCoordinator(refresh));

  useEffect(() => {
    void Promise.resolve().then(() => refreshCoordinator.request());
    const unsubscribe = subscribeToData(() => refreshCoordinator.request());
    return unsubscribe;
  }, [refreshCoordinator]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void requestDeferredSmsReplay().catch(() => {
          console.error('[paisa-sms] deferred replay request failed');
        });
        void refreshCoordinator.request();
      }
    });
    return () => subscription.remove();
  }, [refreshCoordinator]);

  useEffect(() => {
    const subscription = subscribeToPendingSmsChanges(async () => {
      await resetDatabaseConnection();
      void refreshCoordinator.request();
    });
    return () => {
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
