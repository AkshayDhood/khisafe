import { useCallback, useEffect, useRef, useState } from 'react';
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
  generateDueMutualFundPending,
  listFixedDeposits,
  listInvestmentActivities,
  listInvestmentModules,
  listMutualFunds,
  listMutualFundTransactions,
  listMutualFundSchedules,
  listMutualFundPendingEntries,
  listMutualFundValuations,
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
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';

export function useKhisafeSnapshot() {
  const [snapshot, setSnapshot] = useState<KhisafeSnapshot | null>(null);
  const [busy, setBusy] = useState(true);
  const [showSlowLoading, setShowSlowLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [smsPermissionGranted, setSmsPermissionGranted] = useState(false);
  const [snapshotComplete, setSnapshotComplete] = useState(false);
  const [investmentError, setInvestmentError] = useState<string | null>(null);
  const refreshVersion = useRef(0);
  const refreshCoordinator = useRef<ReturnType<typeof createPendingSmsRefreshCoordinator> | null>(
    null,
  );

  const refresh = useCallback(async () => {
    const version = refreshVersion.current;
    setSnapshotComplete(false);
    setInvestmentError(null);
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
        permissionGranted,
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
        Platform.OS === 'android'
          ? PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS)
          : Promise.resolve(false),
      ]);
      if (version !== refreshVersion.current) return;
      setSmsPermissionGranted(permissionGranted);
      const homeSnapshot = {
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
        smsAutoAddTransactionsEnabled: settings.smsAutoAddTransactionsEnabled,
        smsLastReceivedAt: settings.smsLastReceivedAt ?? null,
        smsLastProcessingStatus: settings.smsLastProcessingStatus ?? null,
        smsLastFailureReason: settings.smsLastFailureReason ?? null,
        notificationsEnabled: settings.notificationsEnabled,
        notificationTime: settings.notificationTime,
        pendingSmsTransactions,
      };
      setSnapshot((previous) =>
        version === refreshVersion.current
          ? { ...homeSnapshot, investments: previous?.investments ?? null }
          : previous,
      );
      setError(null);
      setBusy((previous) => (version === refreshVersion.current ? false : previous));

      await generateDueRecurringDepositPending(db, toLocalDateString());
      await generateDueMutualFundPending(db, toLocalDateString());
      if (version !== refreshVersion.current) return;
      const [
        fixedDeposits,
        recurringDeposits,
        rdTransactions,
        rdPending,
        mutualFunds,
        mfTransactions,
        mfSchedules,
        mfPending,
        mfValuations,
        investmentModules,
        investmentActivities,
      ] = await Promise.all([
        listFixedDeposits(db),
        listRecurringDeposits(db),
        listRecurringDepositTransactions(db),
        listRecurringDepositPending(db),
        listMutualFunds(db),
        listMutualFundTransactions(db),
        listMutualFundSchedules(db),
        listMutualFundPendingEntries(db),
        listMutualFundValuations(db),
        listInvestmentModules(db),
        listInvestmentActivities(db),
      ]);
      if (version !== refreshVersion.current) return;
      setSnapshot((previous) =>
        previous && version === refreshVersion.current
          ? {
              ...previous,
              investments: {
                fixedDeposits,
                recurringDeposits,
                rdTransactions,
                rdPending,
                mutualFunds,
                mfTransactions,
                mfSchedules,
                mfPending,
                mfValuations,
                investmentModules,
                investmentActivities,
              },
            }
          : previous,
      );
      setSnapshotComplete(version === refreshVersion.current);
    } catch (cause) {
      if (version === refreshVersion.current) {
        const message = cause instanceof Error ? cause.message : 'Could not load your expense data';
        setError(message);
        setInvestmentError(message);
      }
    } finally {
      setBusy((previous) => (version === refreshVersion.current ? false : previous));
    }
  }, []);

  const requestRefresh = useCallback(() => {
    refreshVersion.current += 1;
    return refreshCoordinator.current?.request() ?? Promise.resolve();
  }, []);

  useEffect(() => {
    const coordinator = createPendingSmsRefreshCoordinator(refresh);
    refreshCoordinator.current = coordinator;

    return () => {
      refreshCoordinator.current = null;
    };
  }, [refresh]);

  useEffect(() => {
    if (!refreshCoordinator.current) return;

    void Promise.resolve().then(() => requestRefresh());
    const unsubscribe = subscribeToData(() => requestRefresh());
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
      refreshVersion.current += 1;
      await resetDatabaseConnection();
      void requestRefresh();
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

  return {
    snapshot,
    busy,
    showSlowLoading,
    error,
    setError,
    smsPermissionGranted,
    setSmsPermissionGranted,
    snapshotComplete,
    investmentError,
    refresh: requestRefresh,
  };
}
