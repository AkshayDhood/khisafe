import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import {
  getDatabase as openDatabase,
  resetDatabaseConnection,
} from '../../../core/database/connection/expoClient';
import {
  notifyDataChanged,
  onDataChanged as subscribeToData,
  type DataChangeEvent,
} from '../../../core/database/initialization/notify';
import {
  getAppSettings,
  getLastUsedAccountsByPaymentMethod,
  listCategories,
  repairAccountAndCreditCardDefaults,
  type RememberedPaymentMethod,
} from '../../../core/database/repositories';
import { loadDashboardSharedData } from '../../../core/data/financeLoaders';
import { listPendingTransactions } from '../../../core/database/repositories/smsReview';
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
  const fullRefreshVersion = useRef(0);
  const isFullRefreshRunning = useRef(false);
  const isLockedRef = useRef(false);
  const latestSnapshotRef = useRef<KhisafeSnapshot | null>(null);
  const snapshotDateRef = useRef<string | null>(null);
  const lastRefreshErrorRef = useRef<unknown>(null);
  const refreshCoordinator = useRef<ReturnType<typeof createPendingSmsRefreshCoordinator> | null>(
    null,
  );
  const smsRefreshCoordinator = useRef<ReturnType<
    typeof createPendingSmsRefreshCoordinator
  > | null>(null);

  const performRefresh = useCallback(async (throwOnError = false) => {
    if (isLockedRef.current) return;
    const version = ++refreshVersion.current;
    fullRefreshVersion.current = version;
    isFullRefreshRunning.current = true;
    try {
      const db = await openDatabase();
      const currentDate = toLocalDateString();
      const currentMonth = yearMonthOf(currentDate);
      const [
        sharedData,
        categories,
        settings,
        lastUsedAccountsByPaymentMethod,
        pendingTransactions,
        phoneSmsPermissionGranted,
      ] = await Promise.all([
        loadDashboardSharedData(db, currentMonth),
        listCategories(db),
        getAppSettings(db),
        getLastUsedAccountsByPaymentMethod(db),
        listPendingTransactions(db),
        Platform.OS === 'android'
          ? PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS)
          : Promise.resolve(false),
      ]);
      const { accounts, budgets, overallMonthlyBudgetPaise, recurring } = sharedData;
      if (version !== refreshVersion.current || isLockedRef.current) return;
      if (settings.bankAccountOnboardingCompleted && settings.creditCardOnboardingCompleted) {
        const hasValidDefaultAccount = Boolean(
          settings.defaultAccountId &&
          accounts.some(
            (a) => a.id === settings.defaultAccountId && !a.isArchived && a.type !== 'credit_card',
          ),
        );
        const hasValidDefaultCard = Boolean(
          settings.defaultCreditCardId &&
          accounts.some(
            (a) =>
              a.id === settings.defaultCreditCardId && !a.isArchived && a.type === 'credit_card',
          ),
        );
        if (!hasValidDefaultAccount || !hasValidDefaultCard) {
          await repairAccountAndCreditCardDefaults(db, { createMissingFallbacks: true });
        }
      }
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
        defaultCreditCardId: settings.defaultCreditCardId,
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
        pendingTransactions,
        investments: null,
      };

      latestSnapshotRef.current = baseSnapshot;
      snapshotDateRef.current = currentDate;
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
    } finally {
      if (fullRefreshVersion.current === version) {
        isFullRefreshRunning.current = false;
      }
    }
  }, []);

  const performSmsRefresh = useCallback(async () => {
    if (isLockedRef.current) return;
    if (isFullRefreshRunning.current) {
      await (refreshCoordinator.current?.request() ?? performRefresh());
      return;
    }
    if (!latestSnapshotRef.current) {
      await performRefresh();
      return;
    }

    const version = ++refreshVersion.current;
    try {
      const db = await openDatabase();
      const [settings, pendingTransactions, phoneSmsPermissionGranted] = await Promise.all([
        getAppSettings(db),
        listPendingTransactions(db),
        Platform.OS === 'android'
          ? PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS)
          : Promise.resolve(false),
      ]);
      if (version !== refreshVersion.current || isLockedRef.current) return;
      const currentSnapshot = latestSnapshotRef.current;
      if (!currentSnapshot) return;

      const nextSnapshot = {
        ...currentSnapshot,
        smsDetectionEnabled: settings.smsDetectionEnabled,
        smsAutoAddTransactionsEnabled: settings.smsAutoAddTransactionsEnabled,
        smsLastReceivedAt: settings.smsLastReceivedAt ?? null,
        smsLastProcessingStatus: settings.smsLastProcessingStatus ?? null,
        smsLastFailureReason: settings.smsLastFailureReason ?? null,
        pendingTransactions,
      };
      latestSnapshotRef.current = nextSnapshot;
      setSnapshot(nextSnapshot);
      setSmsPermissionGranted(phoneSmsPermissionGranted && settings.smsDetectionEnabled);
      lastRefreshErrorRef.current = null;
      setError(null);
    } catch (cause) {
      lastRefreshErrorRef.current = cause;
      setError(cause instanceof Error ? cause.message : 'Could not load your expense data');
    }
  }, [performRefresh]);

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
    const smsCoordinator = createPendingSmsRefreshCoordinator(performSmsRefresh);
    smsRefreshCoordinator.current = smsCoordinator;

    return () => {
      coordinator.stop();
      smsCoordinator.stop();
      refreshCoordinator.current = null;
      smsRefreshCoordinator.current = null;
    };
  }, [performSmsRefresh, refresh]);

  useEffect(() => {
    if (!refreshCoordinator.current) return;

    void requestRefresh();
    const unsubscribe = subscribeToData(
      (event?: DataChangeEvent) => {
        const scopes = event === undefined ? [] : typeof event === 'string' ? [event] : event;
        if (
          scopes.length > 0 &&
          scopes.every(
            (scope) => scope === 'sms' || scope === 'pending' || scope === 'transactions',
          )
        ) {
          return smsRefreshCoordinator.current?.request() ?? performSmsRefresh();
        }
        return requestRefresh();
      },
      ['accounts', 'categories', 'budgets', 'recurring', 'settings', 'sms', 'pending', 'all'],
    );
    return unsubscribe;
  }, [performSmsRefresh, requestRefresh]);

  useEffect(() => {
    let wasBackgrounded = false;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        wasBackgrounded = true;
      } else if (state === 'active' && wasBackgrounded) {
        wasBackgrounded = false;
        void requestDeferredSmsReplay().catch(() => {
          console.error('[khisafe-sms] deferred replay request failed');
        });
        return (async () => {
          await notifyDataChanged(['sms', 'pending', 'transactions']);
          if (!isLockedRef.current && snapshotDateRef.current !== toLocalDateString()) {
            await requestRefresh();
          }
        })().catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : 'Could not reconcile background data');
        });
      }
    });
    return () => subscription.remove();
  }, [requestRefresh]);

  useEffect(() => {
    const subscription = subscribeToPendingSmsChanges(async () => {
      await resetDatabaseConnection();
      await notifyDataChanged(['sms', 'pending', 'transactions']);
    });
    return () => {
      subscription.remove();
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

  const clearSensitiveData = useCallback(() => {
    ++refreshVersion.current;
    fullRefreshVersion.current = 0;
    isFullRefreshRunning.current = false;
    const current = latestSnapshotRef.current;
    if (!current) {
      setSnapshot(null);
      return;
    }
    const redactedSnapshot: KhisafeSnapshot = {
      ...current,
      accounts: [],
      categories: [],
      transactions: [],
      loans: [],
      repayments: [],
      budgets: [],
      overallMonthlyBudgetPaise: null,
      recurring: [],
      defaultAccountId: null,
      defaultCreditCardId: null,
      defaultExpenseAccountId: null,
      defaultIncomeAccountId: null,
      lastUsedAccountsByPaymentMethod: undefined,
      smsLastReceivedAt: null,
      smsLastProcessingStatus: null,
      smsLastFailureReason: null,
      pendingTransactions: [],
      investments: null,
    };
    latestSnapshotRef.current = redactedSnapshot;
    setSnapshot(redactedSnapshot);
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
      const current = latestSnapshotRef.current;
      if (
        isLockedRef.current ||
        !current?.lastUsedAccountsByPaymentMethod ||
        current.lastUsedAccountsByPaymentMethod[paymentMethod] === accountId
      ) {
        return;
      }
      const next = {
        ...current,
        lastUsedAccountsByPaymentMethod: {
          ...current.lastUsedAccountsByPaymentMethod,
          [paymentMethod]: accountId,
        },
      };
      latestSnapshotRef.current = next;
      setSnapshot(next);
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
