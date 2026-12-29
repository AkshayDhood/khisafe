import { MaterialCommunityIcons } from '@expo/vector-icons';
import { File, Paths } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  addRepayment,
  addLoanAmount,
  createAccount,
  deriveCustomInstitutionCode,
  createCategory,
  createLoan,
  createRecurring,
  createTransaction,
  getTransaction,
  listTransactions,
  listRefundableExpenses,
  findMatchingRefundExpense,
  type RefundableExpenseItem,
  hasDuplicateTransaction,
  createFixedDeposit,
  closeFixedDepositEarly,
  clearAllFinanceData,
  clearAllVaultData,
  deleteLoan,
  deleteRepayment,
  deleteTransaction,
  deleteFixedDeposit,
  recordRecurringOccurrence,
  setLoanSettled,
  LoanDeletionValidationError,
  settleLoan,
  REMEMBERED_PAYMENT_METHODS,
  setLastUsedAccountForPaymentMethod,
  setNotificationsEnabled,
  setNotificationTime,
  setSmsDetectionEnabled,
  setThemeMode,
  type RememberedPaymentMethod,
  rejectPendingTransaction,
  saveMonthlyBudget,
  approvePendingTransaction,
  updatePendingTransaction,
  updateAccount,
  updateCategory,
  updateTransaction,
  updateFixedDeposit,
  updateLoan,
  validateLoanEmiInput,
  reinvestFixedDeposit,
  addInvestmentModule,
  createRecurringDeposit,
  updateRecurringDeposit,
  deleteRecurringDeposit,
  closeRecurringDeposit,
  setRecurringDepositNotificationsEnabled,
  setRecurringDepositPaused,
  addRecurringDepositInstalment,
  acceptRecurringDepositPending,
  updateRecurringDepositPending,
  skipRecurringDepositPending,
  deleteRecurringDepositTransaction,
  createMutualFund,
  deleteMutualFund,
  closeMutualFund,
  setMutualFundSipPaused,
  setMutualFundNotificationsEnabled,
  addMutualFundInvestment,
  updateMutualFundValuation,
  deleteMutualFundTransaction,
  updateMutualFund,
  acceptMutualFundPending,
  updateMutualFundPending,
  deleteMutualFundPending,
} from '../core/database/repositories';
import type { DbClient } from '../core/database/connection/adapter';
import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { isSqliteBusyError } from '../core/database/connection/sqliteBusy';
import {
  computeAccountBalance,
  creditCardDues,
  incomeExpenseTotals,
  inYearMonth,
  loanOutstanding,
  loanTotals,
  repaymentsWithRemainingBalance,
} from '../features/home/services/accounting';
import {
  addDays,
  addMonths,
  endOfIsoWeek,
  endOfMonth,
  endOfYear,
  formatDisplayDate,
  parseDateInput,
  startOfIsoWeek,
  startOfMonth,
  startOfYear,
  toLocalDateString,
  yearMonthOf,
} from '../shared/utils/dates';
import { formatPaise } from '../shared/utils/format';
import {
  accountsForTransactionKind,
  getInitialTransactionFilters,
  normalizeTransactionAccountFilter,
  transactionAccountDisplay,
  transactionDisplaySign,
  type TransactionKindFilter,
} from '../features/transactions/utils/transactionFilters';
import { CATEGORY_COLORS, ICON_IDS } from '../shared/utils/icons';
import { parseRupeeInput, paiseToRupeeInput } from '../shared/utils/money';
import { monthlyBudgetFormValues } from '../features/budgets/helpers/budgetPresentation';
import {
  isPendingTransactionReady,
  resolvePendingTransactionTarget,
  resolvePendingRefundCategoryId,
  shouldBlockForLoading,
} from '../features/pending-transactions/utils/pendingTransactionNavigation';
import SmsPageHeader from '../features/sms-import/screens/SmsPageHeader';
import {
  getRecurringTransactionDefaults,
  getTransactionDefaults,
} from '../features/transactions/utils/transactionDefaults';
import {
  suggestCreditCardAccountId,
  suggestSmsAccountId,
} from '../features/sms-import/services/smsAccountSuggestion';
import type {
  Account,
  AccountType,
  Category,
  CategoryKind,
  DateRange,
  FixedDepositInput,
  FixedDepositForeclosureInput,
  LedgerTransaction,
  Loan,
  PendingTransaction,
  PendingTransactionType,
  PaymentMethod,
  RecurringDepositInstalmentInput,
  RecurringFrequency,
  RecurringTransaction,
  TransactionType,
  ThemeMode,
} from '../shared/types/domain';
import type { ConfirmPendingTransactionInput } from '../core/database/repositories/smsReview';
import {
  PostCommitCleanupError,
  createBackup,
  hasPortableVaultItems,
  parseAndValidateBackup,
  restoreBackup,
  restorePortableBackupWithVaultReset,
  type BackupPayload,
} from '../services/backup/backup';
import { saveExport } from '../services/export/saveExport';
import { requestNotificationPermission } from '../core/notifications/notifications';
import { requireNotFutureTransactionDate, ValidationError } from '../shared/utils/validation';
import {
  transactionFormOptionsFromFields,
  validateLoanSettlementForm,
  validateAdditionalLoanAmountForm,
  validateRepaymentForm,
  validateTransactionForm,
} from '../features/transactions/validation/formValidation';
import type { FormField, FormRequest } from '../shared/types/appTypes';
import type { useKhisafeSnapshot } from '../features/home/hooks/useKhisafeSnapshot';
import {
  executeRetryVaultUnlock,
  type useBiometricLock,
} from '../core/security/hooks/useBiometricLock';
import { iconForCategory, labelForType, smsStatusMessage } from '../shared/presentation';
import { useWidgetAddNavigation, type useAppNavigation } from '../navigation/useAppNavigation';
import HeaderActions from '../shared/components/HeaderActions/HeaderActions';
import {
  sortLoansByLatestActivity,
  visibleLoanHistory,
} from '../features/loans/services/loanHistory';
import { useHomeData } from '../features/home/hooks/useHomeData';
import { usePaginatedTransactions } from '../features/transactions/hooks/usePaginatedTransactions';
import { useReportsData } from '../features/reports/hooks/useReportsData';
import { useLoansData } from '../features/loans/hooks/useLoansData';
import { useInvestmentsData } from '../features/investments/hooks/useInvestmentsData';
import { usePendingTransactions } from '../features/pending-transactions/hooks/usePendingTransactions';
import { makeStyles } from '../shared/theme/makeStyles';
import { useTheme } from '../shared/theme/ThemeProvider';
import { showAppAlert } from '../shared/components/AppDialog';
import Button from '../shared/components/Button/Button';
import Card from '../shared/components/Card/Card';
import CalendarDateField from '../app/components/CalendarDateField/CalendarDateField';
import Chip from '../shared/components/Chip/Chip';
import EmptyState from '../shared/components/EmptyState/EmptyState';
import FormSheet from '../app/components/FormSheet/FormSheet';
import MetricCard from '../shared/components/MetricCard/MetricCard';
import MoneyAmount from '../shared/components/MoneyAmount/MoneyAmount';
import SectionHeading from '../shared/components/SectionHeading/SectionHeading';
import HomeScreen, { HomeLoading } from '../features/home/screens/HomeScreen';
import InvestmentsScreen from '../features/investments/screens/InvestmentsScreen';
import RdPendingScreen from '../features/investments/screens/RdPendingScreen';
import InvestmentActivityScreen from '../features/investments/screens/InvestmentActivityScreen';
import { makeInvestmentStyles } from '../features/investments/utils/investmentStyles';
import ReportsScreen, { type ReportPeriod } from '../features/reports/screens/ReportsScreen';
import ProgressBar from '../shared/components/Charts/ProgressBar';
import SettingsScreen from '../features/settings/screens/SettingsScreen';
import {
  AccountsSettingsCard,
  CategoriesSettingsCard,
  RecurringRemindersList,
} from '../features/settings/screens/SettingsManagementCards';
import VaultHomeScreen, {
  type VaultItemWithDetails,
} from '../features/vault/screens/VaultHomeScreen';
import {
  classifyVaultError,
  getVaultRecoveryInfo,
  getVaultSessionState,
  isVaultRecoveryRequired,
  listVaultCategories,
  insertVaultCategory,
  updateVaultCategory,
  deleteVaultCategory,
  listVaultItems,
  saveVaultItemWithFields,
  getVaultItemWithDecryptedFields,
  deleteVaultItemCompletely,
  ensureVaultUnlocked,
  isVaultUnlocked,
  isVaultExplicitlyLocked,
  resetVaultExplicitly,
  unlockVault,
  validateBirthdayReminderDays,
  seedVaultCategoriesIfEmpty,
  isDefaultVaultCategory,
  type VaultCategory,
  type VaultItemType,
  type VaultRecoveryInfo,
} from '../core/vault';
import { onDataChanged, notifyDataChanged } from '../core/database/initialization/notify';
import { PAYMENT_OPTIONS, ACCOUNT_OPTIONS, TRANSACTION_OPTIONS } from '../shared/utils/constants';
import { PREDEFINED_INDIAN_BANKS, findPredefinedBankByCode } from '../shared/constants/indianBanks';
import BottomNavigation from '../shared/components/BottomNavigation/BottomNavigation';
import BankOnboardingScreen from '../features/onboarding/screens/BankOnboardingScreen';
import { shouldShowBankOnboarding } from '../features/onboarding/services/bankOnboardingService';
import CreditCardOnboardingScreen from '../features/onboarding/screens/CreditCardOnboardingScreen';
import { shouldShowCreditCardOnboarding } from '../features/onboarding/services/creditCardOnboardingService';
import {
  formatAccountSubtitle,
  formatAccountTransactionDirection,
} from '../features/home/services/accountOverview';
import { useFinanceDataStore } from '../providers/FinanceDataContext';
import { useGoogleDriveBackup } from '../providers/GoogleDriveBackupContext';
import { useGoogleGmail } from '../providers/GoogleGmailContext';
import {
  clearDecryptedVaultCache,
  getVaultCacheGeneration,
  subscribeToVaultCacheInvalidation,
} from '../core/vault/services/vaultCacheService';

let didCleanStaleExportFiles = false;

export default function KhisafeMainContent({
  widgetAddScreen = false,
  inTabNavigator = false,
  navigation,
  snapshotState,
  biometric,
}: {
  widgetAddScreen?: boolean;
  inTabNavigator?: boolean;
  navigation: ReturnType<typeof useAppNavigation>;
  snapshotState: ReturnType<typeof useKhisafeSnapshot>;
  biometric: ReturnType<typeof useBiometricLock>;
}) {
  const { themeMode, colors, isDark, updateTheme } = useTheme();
  const insets = useSafeAreaInsets();
  const store = useFinanceDataStore();
  const driveBackup = useGoogleDriveBackup();
  const gmail = useGoogleGmail();
  const { pathname, isFocused } = navigation;
  const {
    id: routeItemId,
    path: redirectionPath,
    filter: transactionRouteFilter,
    date: transactionRouteDate,
    categoryId: transactionRouteCategoryId,
    start: transactionRouteStart,
    end: transactionRouteEnd,
    open: investmentOpen,
  } = navigation.params;
  const currentDate = toLocalDateString();
  const initialTransactionFilters = getInitialTransactionFilters(
    pathname === '/transactions' ? transactionRouteFilter : undefined,
    pathname === '/transactions' ? transactionRouteDate : undefined,
    currentDate,
    pathname === '/transactions'
      ? {
          categoryId: transactionRouteCategoryId,
          start: transactionRouteStart,
          end: transactionRouteEnd,
        }
      : undefined,
  );
  const {
    snapshot,
    busy,
    error,
    setError,
    smsPermissionGranted,
    setSmsPermissionGranted,
    refresh,
    updateLastUsedAccountInSnapshot,
  } = snapshotState;
  const { locked, unlock, vaultFailure, setVaultFailure } = biometric;
  const [form, setForm] = useState<(FormRequest & { vaultForm?: boolean }) | null>(null);
  const [search, setSearch] = useState('');
  const [transactionTypeFilter, setTransactionTypeFilter] = useState<TransactionKindFilter>(
    () => initialTransactionFilters.kind,
  );
  const [transactionCategoryFilter, setTransactionCategoryFilter] = useState(
    () => initialTransactionFilters.categoryId,
  );
  const [transactionAccountFilter, setTransactionAccountFilter] = useState('all');
  const [transactionStart, setTransactionStart] = useState(() =>
    formatDisplayDate(initialTransactionFilters.start),
  );
  const [transactionEnd, setTransactionEnd] = useState(() =>
    formatDisplayDate(initialTransactionFilters.end),
  );
  const lastAppliedTxRouteKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (pathname !== '/transactions') {
      lastAppliedTxRouteKeyRef.current = null;
      return;
    }
    const routeKey = JSON.stringify({
      filter: Array.isArray(transactionRouteFilter)
        ? transactionRouteFilter[0]
        : (transactionRouteFilter ?? null),
      date: Array.isArray(transactionRouteDate)
        ? transactionRouteDate[0]
        : (transactionRouteDate ?? null),
      categoryId: Array.isArray(transactionRouteCategoryId)
        ? transactionRouteCategoryId[0]
        : (transactionRouteCategoryId ?? null),
      start: Array.isArray(transactionRouteStart)
        ? transactionRouteStart[0]
        : (transactionRouteStart ?? null),
      end: Array.isArray(transactionRouteEnd)
        ? transactionRouteEnd[0]
        : (transactionRouteEnd ?? null),
    });
    if (lastAppliedTxRouteKeyRef.current === routeKey) return;
    lastAppliedTxRouteKeyRef.current = routeKey;
    const hasRoutePreset = Boolean(
      transactionRouteFilter ||
      transactionRouteDate ||
      transactionRouteCategoryId ||
      transactionRouteStart ||
      transactionRouteEnd,
    );
    if (!hasRoutePreset) return;
    const nextFilters = getInitialTransactionFilters(
      transactionRouteFilter,
      transactionRouteDate,
      currentDate,
      {
        categoryId: transactionRouteCategoryId,
        start: transactionRouteStart,
        end: transactionRouteEnd,
      },
    );
    setTransactionTypeFilter(nextFilters.kind);
    setTransactionCategoryFilter(nextFilters.categoryId);
    setTransactionAccountFilter('all');
    setTransactionStart(formatDisplayDate(nextFilters.start));
    setTransactionEnd(formatDisplayDate(nextFilters.end));
    setMinimumAmount('');
    setMaximumAmount('');
    setSearch('');
  }, [
    pathname,
    currentDate,
    transactionRouteFilter,
    transactionRouteDate,
    transactionRouteCategoryId,
    transactionRouteStart,
    transactionRouteEnd,
  ]);
  const [minimumAmount, setMinimumAmount] = useState('');
  const [maximumAmount, setMaximumAmount] = useState('');
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [showAllBudgets, setShowAllBudgets] = useState(false);
  const [nestedInvestment, setNestedInvestment] = useState(() => {
    const target = Array.isArray(investmentOpen) ? investmentOpen[0] : investmentOpen;
    return target === 'fd' || target === 'rd' || target === 'mf' || !!target?.match(/^(fd|rd|mf):/);
  });
  const [expandedRepaymentLoans, setExpandedRepaymentLoans] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [expandedAdditionalLoans, setExpandedAdditionalLoans] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [reportPeriod, setReportPeriod] = useState<ReportPeriod>('month');
  const [customStart, setCustomStart] = useState(
    formatDisplayDate(startOfMonth(toLocalDateString())),
  );
  const [customEnd, setCustomEnd] = useState(formatDisplayDate(toLocalDateString()));
  const [processingPendingIds, setProcessingPendingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [showFullBalance, setShowFullBalance] = useState(false);
  const processingPendingIdsRef = useRef(new Set<string>());
  const {
    showTransactions,
    showAccountDetails,
    showLoansDetails,
    showPendingTransactions,
    showRecurringReminders,
    showRdPending,
    showInvestmentActivity,
    showAccounts,
    showCategories,
    isWidgetAddRoute,
    showVault,
    tab,
  } = navigation;

  const [vaultCategories, setVaultCategories] = useState<VaultCategory[]>(
    () => store?.vaultData?.categories ?? [],
  );
  const [vaultItems, setVaultItems] = useState<VaultItemWithDetails[]>(
    () => store?.vaultData?.items ?? [],
  );
  const [vaultLoaded, setVaultLoaded] = useState(() => Boolean(store?.vaultData));
  const [vaultUnlocked, setVaultUnlocked] = useState<boolean>(
    () => store?.vaultData?.unlocked ?? false,
  );
  const [vaultRecoveryInfo, setVaultRecoveryInfo] = useState<VaultRecoveryInfo | null>(
    () => store?.vaultData?.recoveryInfo ?? getVaultRecoveryInfo(),
  );
  const [vaultDecryptErrorCount, setVaultDecryptErrorCount] = useState<number>(
    () => store?.vaultData?.decryptionFailureCount ?? 0,
  );
  const [vaultRecoveryBusy, setVaultRecoveryBusy] = useState(false);
  const vaultRecoveryBusyRef = useRef(false);
  const vaultRefreshRef = useRef({ generation: 0, locked, mounted: true });
  const [restoringDriveBackup, setRestoringDriveBackup] = useState(false);
  const restoringDriveBackupRef = useRef(false);
  const [restoringLocalBackup, setRestoringLocalBackup] = useState(false);
  const restoringLocalBackupRef = useRef(false);

  const clearVaultState = useCallback(
    (failure: VaultRecoveryInfo | null) => {
      setVaultCategories([]);
      setVaultItems([]);
      setVaultLoaded(true);
      setVaultUnlocked(false);
      setVaultRecoveryInfo(failure);
      setVaultDecryptErrorCount(0);
      setForm((current) => (current?.vaultForm ? null : current));
      store?.setVaultResult({
        categories: [],
        items: [],
        unlocked: false,
        recoveryInfo: failure,
        decryptionFailureCount: 0,
      });
    },
    [setForm, store],
  );

  useLayoutEffect(() => {
    const state = vaultRefreshRef.current;
    state.mounted = true;
    const unsubscribe = subscribeToVaultCacheInvalidation(() => {
      if (!state.mounted) return;
      state.generation += 1;
      clearVaultState(getVaultRecoveryInfo());
    });
    return () => {
      unsubscribe();
      state.mounted = false;
      state.generation += 1;
    };
  }, [clearVaultState]);

  useLayoutEffect(() => {
    const state = vaultRefreshRef.current;
    if (state.locked !== locked) {
      state.locked = locked;
      state.generation += 1;
    }
  }, [locked]);

  useEffect(() => {
    if (!locked) return;
    setVaultCategories([]);
    setVaultItems([]);
    setVaultLoaded(false);
    setVaultUnlocked(false);
    setVaultDecryptErrorCount(0);
  }, [locked]);

  useEffect(() => {
    if (!store) return;
    return store.subscribe('vault', () => {
      if (!store.vaultData || vaultRefreshRef.current.locked) {
        setVaultCategories([]);
        setVaultItems([]);
        setVaultLoaded(false);
        setVaultUnlocked(false);
        setVaultRecoveryInfo(getVaultRecoveryInfo());
        setVaultDecryptErrorCount(0);
      } else {
        setVaultCategories(store.vaultData.categories);
        setVaultItems(store.vaultData.items);
        setVaultLoaded(true);
        setVaultUnlocked(store.vaultData.unlocked);
        setVaultRecoveryInfo(store.vaultData.recoveryInfo ?? null);
        setVaultDecryptErrorCount(store.vaultData.decryptionFailureCount ?? 0);
      }
    });
  }, [store]);

  const refreshVaultData = useCallback(async () => {
    const state = vaultRefreshRef.current;
    if (state.locked || !state.mounted) return;
    const generation = ++state.generation;
    const cacheGeneration = getVaultCacheGeneration();
    const isLatest = () =>
      state.mounted && !state.locked && state.generation === generation && !store?.locked;
    const clearFailedRefresh = (failure: VaultRecoveryInfo) => {
      if (
        !isLatest() ||
        (cacheGeneration !== getVaultCacheGeneration() &&
          getVaultSessionState() !== 'recovery_required')
      ) {
        return;
      }
      clearDecryptedVaultCache();
      clearVaultState(failure);
    };
    const isCurrent = () => {
      if (!isLatest()) return false;
      if (cacheGeneration === getVaultCacheGeneration()) return true;
      const failure = getVaultRecoveryInfo();
      if (getVaultSessionState() === 'recovery_required' && failure?.recoveryRequired) {
        clearFailedRefresh(failure);
      }
      return false;
    };
    try {
      const db = await openDatabase();
      if (!isCurrent()) return;
      await seedVaultCategoriesIfEmpty(db);
      const [cats, items] = await Promise.all([
        listVaultCategories(db),
        listVaultItems(db, { includeArchived: false, includeDeleted: false }),
      ]);
      if (!isCurrent()) return;

      if (!locked && !isVaultExplicitlyLocked()) {
        try {
          await ensureVaultUnlocked(db);
        } catch (unlockError) {
          clearFailedRefresh(classifyVaultError(unlockError));
          return;
        }
      }

      const sessionState = getVaultSessionState();
      const effectiveRecoveryInfo =
        (sessionState === 'recovery_required' ? getVaultRecoveryInfo() : null) ??
        (vaultFailure?.recoveryRequired ? vaultFailure : null);
      if (effectiveRecoveryInfo?.recoveryRequired) {
        clearFailedRefresh(effectiveRecoveryInfo);
        return;
      }

      const unlocked =
        !locked &&
        !isVaultExplicitlyLocked() &&
        sessionState !== 'recovery_required' &&
        !effectiveRecoveryInfo?.recoveryRequired &&
        (await isVaultUnlocked());

      let decryptFailureCount = 0;
      let resolvedItems: VaultItemWithDetails[];
      if (unlocked) {
        const itemsWithDetails: VaultItemWithDetails[] = [];
        for (const item of items) {
          if (!isCurrent()) return;
          try {
            const data = await getVaultItemWithDecryptedFields(db, item.id);
            const rawBirthDate = data?.fields.birth_date ?? data?.fields.date_of_birth;
            let normalizedBirthDate = rawBirthDate;
            if (rawBirthDate?.trim()) {
              try {
                normalizedBirthDate = parseDateInput(rawBirthDate.trim());
              } catch {
                normalizedBirthDate = rawBirthDate;
              }
            }
            itemsWithDetails.push({
              ...item,
              title:
                item.type === 'REMINDER' ? (data?.fields.reminder_title ?? item.title) : item.title,
              content: data?.fields.content,
              username: data?.fields.username,
              password: data?.fields.password,
              url: data?.fields.url,
              notes: data?.fields.notes,
              birthDate: normalizedBirthDate,
              reminderDaysBefore:
                data?.fields.reminder_days_before !== undefined
                  ? parseInt(data.fields.reminder_days_before, 10)
                  : 0,
              reminderEnabled:
                data?.fields.reminder_enabled !== '0' &&
                parseInt(data?.fields.reminder_days_before ?? '0', 10) !== 0,
              birthdayDayEnabled:
                data?.fields.birthday_day_enabled !== undefined
                  ? data.fields.birthday_day_enabled !== '0'
                  : data?.fields.reminder_enabled !== '0' &&
                    parseInt(data?.fields.reminder_days_before ?? '0', 10) === 0,
              reminderDate: data?.fields.reminder_date,
              reminderTime: data?.fields.reminder_time,
              notificationEnabled: data?.fields.notification_enabled !== '0',
              advanceNotificationEnabled: data?.fields.advance_notification_enabled === '1',
              advanceDays:
                data?.fields.advance_days !== undefined
                  ? parseInt(data.fields.advance_days, 10)
                  : 1,
              completedAt: data?.fields.completed_at || null,
            });
          } catch (itemError) {
            decryptFailureCount += 1;
            const itemFailure = classifyVaultError(itemError);
            itemsWithDetails.push({
              ...item,
              decryptError: itemFailure.message,
            });
            if (itemFailure.recoveryRequired) {
              clearFailedRefresh(itemFailure);
              return;
            }
          }
        }
        resolvedItems = itemsWithDetails;
      } else {
        // Strict lock & recovery enforcement: never expose decrypted fields while locked or recovering.
        resolvedItems = items.map((i) => ({ ...i }));
      }
      if (!isCurrent() || (unlocked && isVaultExplicitlyLocked())) return;
      setVaultCategories(cats);
      setVaultItems(resolvedItems);
      setVaultLoaded(true);
      setVaultUnlocked(unlocked);
      setVaultRecoveryInfo(effectiveRecoveryInfo);
      setVaultDecryptErrorCount(decryptFailureCount);
      store?.setVaultResult({
        categories: cats,
        items: resolvedItems,
        unlocked,
        recoveryInfo: effectiveRecoveryInfo,
        decryptionFailureCount: decryptFailureCount,
      });
    } catch (err) {
      const classified = classifyVaultError(err);
      if (!isLatest()) return;
      console.warn('[vault] load error', classified.code);
      clearFailedRefresh(classified);
    }
  }, [locked, store, vaultFailure, clearVaultState]);

  useEffect(() => {
    if (showVault || tab === 'settings') {
      if (!store?.vaultData || store.vaultStale || vaultFailure) {
        void refreshVaultData();
      }
    }
  }, [locked, refreshVaultData, showVault, store, tab, vaultFailure]);

  useEffect(() => {
    if (!showVault && tab !== 'settings') return;
    const unsubscribe = onDataChanged(() => {
      return refreshVaultData();
    }, ['vault', 'all']);
    return () => unsubscribe();
  }, [refreshVaultData, showVault, tab]);

  const styles = useMemo(() => makeStyles(colors), [colors]);
  const investmentFeatureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);

  const openForm = useCallback(
    (
      title: string,
      fields: FormField[],
      onSubmit: FormRequest['onSubmit'],
      options?: Pick<
        FormRequest,
        | 'description'
        | 'submitLabel'
        | 'secondaryActionLabel'
        | 'onSecondaryAction'
        | 'initialValues'
        | 'transactionForm'
        | 'pendingTransactionForm'
        | 'requireExplicitPendingSelections'
        | 'accountSelection'
        | 'refundPicker'
        | 'validate'
        | 'validateSecondary'
      > & { vaultForm?: boolean },
    ) => {
      setForm({ key: Date.now(), title, fields, onSubmit, ...options });
    },
    [setForm],
  );

  const openVaultForm = useCallback(
    (...[title, fields, onSubmit, options]: Parameters<typeof openForm>) => {
      openForm(title, fields, onSubmit, { ...options, vaultForm: true });
    },
    [openForm],
  );

  const dbAction = useCallback(async (action: (db: DbClient) => Promise<void>) => {
    try {
      await action(await openDatabase());
      return true;
    } catch (cause) {
      if (cause instanceof LoanDeletionValidationError) {
        showAppAlert('Cannot delete loan', cause.message);
      } else if (cause instanceof ValidationError) {
        showAppAlert('Please check the details', cause.message);
      } else if (isSqliteBusyError(cause)) {
        showAppAlert('Could not update safely', 'The local database is busy. Please try again.');
      } else {
        showAppAlert(
          'Could not update safely',
          'The transaction could not be deleted or changed. No partial update was saved.',
        );
      }
      return false;
    }
  }, []);

  const toggleSmsDetection = async (enabled: boolean) => {
    if (!enabled) {
      await dbAction((db) => setSmsDetectionEnabled(db, false));
      return;
    }
    if (Platform.OS !== 'android') {
      showAppAlert('Android only', 'Incoming bank SMS detection is available on Android.');
      return;
    }
    try {
      const permission = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
        {
          title: 'Allow bank transaction SMS detection',
          message:
            'Khisafe uses this permission only to parse incoming bank transaction alerts on this phone. It does not read your inbox or save message text or OTPs.',
          buttonPositive: 'Allow',
          buttonNegative: 'Not now',
        },
      );
      const granted = permission === PermissionsAndroid.RESULTS.GRANTED;
      setSmsPermissionGranted(granted);
      if (!granted) {
        showAppAlert(
          'Permission not granted',
          permission === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN
            ? 'Allow SMS permission in Android app settings before enabling transaction detection.'
            : 'Transaction SMS detection remains off until you allow SMS permission.',
        );
        return;
      }
      if (Number(Platform.Version) >= 33) {
        const notificationPermission = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
        );
        if (notificationPermission !== PermissionsAndroid.RESULTS.GRANTED) {
          showAppAlert(
            'Notifications disabled',
            'SMS detection can still be enabled, but Khisafe will not notify you when a bank alert is ready for review.',
          );
        }
      }
      await dbAction((db) => setSmsDetectionEnabled(db, true));
    } catch (cause) {
      Alert.alert(
        'Could not enable SMS detection',
        cause instanceof Error ? cause.message : 'Please try again.',
      );
    }
  };

  const toggleNotifications = async (enabled: boolean) => {
    if (!enabled) {
      await dbAction((db) => setNotificationsEnabled(db, false));
      return;
    }
    try {
      if (!(await requestNotificationPermission())) {
        Alert.alert(
          'Notifications unavailable',
          'Allow notifications in device settings to receive reminders.',
        );
        return;
      }
      await dbAction((db) => setNotificationsEnabled(db, true));
    } catch (cause) {
      Alert.alert(
        'Notifications unavailable',
        cause instanceof Error ? cause.message : 'Could not request notification permission.',
      );
    }
  };

  const editNotificationTime = () => {
    if (!snapshot) return;
    openForm(
      'Notification time',
      [{ key: 'time', label: 'Daily reminder time', isTime: true }],
      async (values) => {
        await setNotificationTime(await openDatabase(), values.time?.trim() ?? '');
      },
      {
        submitLabel: 'Save time',
        initialValues: { time: snapshot.notificationTime },
      },
    );
  };

  const confirmClearFinancialData = () => {
    showAppAlert(
      'Clear all finance data?',
      'This permanently deletes all accounts, transactions, categories, budgets, recurring transactions, pending SMS/email items, SMS rules, loans, repayments, EMI schedules, fixed deposits, recurring deposits, mutual funds, and finance-specific preferences.\n\nDefault accounts and categories will be recreated. Your Vault data (items, categories, reminders, encrypted fields, and encryption keys) and app/device preferences will NOT be affected.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear finance data',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              const cleared = await dbAction(clearAllFinanceData);
              if (!cleared) return;
              clearHomeData();
              clearTransactions();
              clearReports();
              clearLoans();
              clearInvestments();
              clearPendingTransactions();
              await refresh();
            })();
          },
        },
      ],
      { variant: 'destructive' },
    );
  };

  const confirmClearVaultData = () => {
    showAppAlert(
      'Clear all Vault data?',
      'This permanently deletes all Vault items (notes, passwords, birthdays, reminders), encrypted Vault fields, custom Vault categories, and Vault settings on this device. Your Vault will return to its clean initial state.\n\nYour finance accounts, transactions, budgets, loans, investments, and device preferences will NOT be affected.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear Vault data',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              const cleared = await dbAction(clearAllVaultData);
              if (!cleared) return;
              clearDecryptedVaultCache();
              setVaultDecryptErrorCount(0);
              if (store) {
                store.vaultData = null;
                store.vaultStale = true;
              }
              await refreshVaultData();
            })();
          },
        },
      ],
      { variant: 'destructive' },
    );
  };

  async function startTransactionForm(transaction?: LedgerTransaction): Promise<void> {
    if (!snapshot) return;
    const accounts = snapshot.accounts.filter((account) => !account.isArchived);
    const defaults = getTransactionDefaults({
      transactions:
        homeData.data?.recentTransactions ?? store?.recentCache?.items ?? snapshot.transactions,
      categories: snapshot.categories,
      accounts,
      defaultAccountId: snapshot.defaultAccountId,
      defaultCreditCardId: snapshot.defaultCreditCardId,
      lastUsedAccountsByPaymentMethod: snapshot.lastUsedAccountsByPaymentMethod,
    });
    let initialRefundExpense: RefundableExpenseItem | null = null;
    if (transaction?.type === 'refund' && transaction.linkedTransactionId) {
      try {
        const db = await openDatabase();
        const linked = await getTransaction(db, transaction.linkedTransactionId);
        if (linked) {
          const existingRefunds = await listTransactions(db, {
            types: ['refund'],
            linkedTransactionId: linked.id,
          });
          const refundedPaise = existingRefunds.reduce((sum, r) => sum + r.amountPaise, 0);
          initialRefundExpense = {
            ...linked,
            refundedPaise,
            remainingRefundablePaise: Math.max(0, linked.amountPaise - refundedPaise),
          };
        }
      } catch {
        initialRefundExpense = null;
      }
    }
    const categoryNames = new Map(snapshot.categories.map((c) => [c.id, c.name]));
    const type = transaction?.type ?? defaults.type;
    const getCategories = (value: string) => {
      if (value === 'income')
        return snapshot.categories.filter((item) => item.kind === 'income' && !item.isArchived);
      if (value === 'expense' || value === 'refund') {
        return snapshot.categories.filter((item) => item.kind === 'expense' && !item.isArchived);
      }
      return [];
    };
    const initialCategory =
      transaction?.categoryId ?? defaults.categoryId ?? getCategories(type)[0]?.id ?? '';
    const fields: FormField[] = [
      ...(!transaction ? [{ key: 'type', label: 'Type', options: TRANSACTION_OPTIONS }] : []),
      { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'decimal-pad' },
      {
        key: 'linkedTransactionId',
        label: 'Original expense (optional)',
      },
      { key: 'paymentMethod', label: 'Payment method', options: PAYMENT_OPTIONS },
      {
        key: 'accountId',
        label: 'Account',
        options: accounts.map((item) => ({ label: item.name, value: item.id, type: item.type })),
      },
      {
        key: 'counterpartyAccountId',
        label: 'To account',
        options: accounts.map((item) => ({ label: item.name, value: item.id, type: item.type })),
      },
      {
        key: 'categoryId',
        label: 'Category',
        options: snapshot.categories
          .filter((item) => !item.isArchived)
          .map((item) => ({ label: item.name, value: item.id, type: item.kind })),
      },
      {
        key: 'localDate',
        label: 'Date (DD MMM YYYY)',
        placeholder: formatDisplayDate(toLocalDateString()),
      },
      {
        key: 'localTime',
        label: 'Time (HH:mm)',
        placeholder: new Date().toTimeString().slice(0, 5),
      },
      { key: 'merchant', label: 'Merchant / payee', placeholder: 'Optional' },
      { key: 'note', label: 'Note (optional)', placeholder: 'Add a note', multiline: true },
    ];
    const validate = (values: Record<string, string>) =>
      validateTransactionForm(
        values,
        transactionFormOptionsFromFields(fields),
        toLocalDateString(),
      );
    openForm(
      transaction ? 'Edit transaction' : 'Add transaction',
      fields,
      async (values) => {
        const validationError = validate(values);
        if (validationError) throw new ValidationError(validationError);
        const db = await openDatabase();
        const currentType = (transaction?.type ?? values.type ?? 'expense') as TransactionType;
        const linkedId = currentType === 'refund' ? values.linkedTransactionId || null : null;
        const input = {
          type: currentType,
          amountPaise: parseRupeeInput(values.amount),
          categoryId:
            ['income', 'expense'].includes(currentType) || (currentType === 'refund' && !linkedId)
              ? values.categoryId || transaction?.categoryId || null
              : null,
          accountId: values.accountId || null,
          counterpartyAccountId: values.counterpartyAccountId || null,
          paymentMethod: (values.paymentMethod as PaymentMethod) || null,
          localDate: parseDateInput(values.localDate),
          localTime: values.localTime?.trim() || null,
          note: values.note?.trim() || null,
          merchant: values.merchant?.trim() || null,
          ...(currentType === 'refund' ? { linkedTransactionId: linkedId } : {}),
        };
        requireNotFutureTransactionDate(input.type, input.localDate, toLocalDateString());
        if (transaction) {
          await updateTransaction(db, transaction.id, input);
        } else {
          await createTransaction(db, input);
        }
        if (
          (currentType === 'income' || currentType === 'expense' || currentType === 'refund') &&
          input.accountId &&
          input.paymentMethod &&
          (REMEMBERED_PAYMENT_METHODS as readonly string[]).includes(input.paymentMethod)
        ) {
          const rememberedMethod = input.paymentMethod as RememberedPaymentMethod;
          await setLastUsedAccountForPaymentMethod(db, rememberedMethod, input.accountId, {
            notify: false,
          });
          updateLastUsedAccountInSnapshot(rememberedMethod, input.accountId);
        }
      },
      {
        transactionForm: true,
        accountSelection: {
          accounts,
          defaultAccountId: snapshot.defaultAccountId,
          defaultCreditCardId: snapshot.defaultCreditCardId,
          lastUsedAccountsByPaymentMethod: snapshot.lastUsedAccountsByPaymentMethod,
        },
        refundPicker: {
          categoryNames,
          initialSelectedExpense: initialRefundExpense,
          loadExpenses: async ({ search, offset, limit }) =>
            listRefundableExpenses(await openDatabase(), { search, offset, limit }),
        },
        validate,
        description:
          'Amounts are stored as whole paise. Transfers and card payments are not counted as spending.',
        submitLabel: transaction ? 'Save changes' : 'Save transaction',
        initialValues: {
          ...(transaction
            ? {
                amount: paiseToRupeeInput(transaction.amountPaise),
                type: transaction.type,
                categoryId: initialCategory,
                linkedTransactionId: transaction.linkedTransactionId ?? '',
                accountId: transaction.accountId ?? '',
                counterpartyAccountId: transaction.counterpartyAccountId ?? '',
                paymentMethod: transaction.paymentMethod ?? 'cash',
                localDate: formatDisplayDate(transaction.localDate),
                localTime: transaction.localTime ?? '',
                merchant: transaction.merchant ?? '',
                note: transaction.note ?? '',
              }
            : {
                type: type,
                amount: '',
                categoryId: initialCategory,
                linkedTransactionId: '',
                accountId: defaults.accountId,
                counterpartyAccountId:
                  type === 'credit_card_payment' ? (snapshot.defaultCreditCardId ?? '') : '',
                paymentMethod: defaults.paymentMethod,
                localDate: formatDisplayDate(toLocalDateString()),
                localTime: new Date().toTimeString().slice(0, 5),
                merchant: '',
                note: '',
              }),
        },
      },
    );
  }

  useEffect(() => {
    if (didCleanStaleExportFiles) return;
    didCleanStaleExportFiles = true;
    try {
      for (const entry of Paths.cache.list()) {
        if (
          entry instanceof File &&
          (/^khisafe-\d{4}-\d{2}-\d{2}\.json$/.test(entry.name) ||
            /^expense-transactions-\d{4}-\d{2}-\d{2}\.csv$/.test(entry.name))
        ) {
          entry.delete();
        }
      }
    } catch {
      console.warn('[khisafe-export] stale_file_cleanup_failed');
    }
  }, []);

  useWidgetAddNavigation(
    widgetAddScreen,
    isWidgetAddRoute,
    isFocused,
    !!snapshot,
    locked,
    startTransactionForm,
  );

  const navigateToTransactionPreset = (preset: 'today-spending' | 'credit-card-dues') =>
    navigation.openTransactionPreset(preset, currentDate);

  const navigateToLoansDetails = (path: 'lent' | 'borrowed' | 'settled') =>
    navigation.openLoansDetailsPreset(path);

  const currentMonth = yearMonthOf(currentDate);
  const monthRange: DateRange = {
    start: startOfMonth(currentDate),
    end: endOfMonth(currentDate),
  };

  const reportRange: DateRange = (() => {
    if (reportPeriod === 'day') return { start: currentDate, end: currentDate };
    if (reportPeriod === 'week')
      return { start: startOfIsoWeek(currentDate), end: endOfIsoWeek(currentDate) };
    if (reportPeriod === 'last_month') {
      const prevStart = addMonths(startOfMonth(currentDate), -1);
      return { start: prevStart, end: endOfMonth(prevStart) };
    }
    if (reportPeriod === 'last_3_months') {
      return { start: addMonths(startOfMonth(currentDate), -2), end: currentDate };
    }
    if (reportPeriod === 'last_6_months') {
      return { start: addMonths(startOfMonth(currentDate), -5), end: currentDate };
    }
    if (reportPeriod === 'year')
      return { start: startOfYear(currentDate), end: endOfYear(currentDate) };
    if (reportPeriod === 'custom') {
      try {
        const start = parseDateInput(customStart);
        const end = parseDateInput(customEnd);
        return start <= end && start <= currentDate && end <= currentDate
          ? { start, end }
          : monthRange;
      } catch {
        return monthRange;
      }
    }
    return monthRange;
  })();

  const selectedAccountId =
    showAccountDetails && typeof navigation.params.id === 'string'
      ? navigation.params.id
      : showAccountDetails && Array.isArray(navigation.params.id)
        ? navigation.params.id[0]
        : undefined;
  const accountFilterOptions = useMemo(
    () => accountsForTransactionKind(snapshot?.accounts ?? [], transactionTypeFilter),
    [snapshot?.accounts, transactionTypeFilter],
  );

  useEffect(() => {
    setTransactionAccountFilter((current) =>
      normalizeTransactionAccountFilter(current, snapshot?.accounts ?? [], transactionTypeFilter),
    );
  }, [snapshot?.accounts, transactionTypeFilter]);

  const homeData = useHomeData(!locked && isFocused && pathname === '/');
  const paginatedTransactions = usePaginatedTransactions(
    !locked &&
      isFocused &&
      (showTransactions || (showAccountDetails && Boolean(selectedAccountId))),
    snapshot?.categories ?? [],
    snapshot?.accounts ?? [],
    currentDate,
    showAccountDetails
      ? {
          search: '',
          kind: 'all',
          categoryId: 'all',
          accountId: selectedAccountId,
          start: '',
          end: '',
          minimumAmount: '',
          maximumAmount: '',
        }
      : {
          search,
          kind: transactionTypeFilter,
          categoryId: transactionCategoryFilter,
          accountId: transactionAccountFilter === 'all' ? undefined : transactionAccountFilter,
          start: transactionStart,
          end: transactionEnd,
          minimumAmount,
          maximumAmount,
        },
  );
  const reportsData = useReportsData(
    !locked && isFocused && tab === 'reports',
    reportRange,
    currentDate,
  );
  const loansData = useLoansData(!locked && isFocused && (tab === 'loans' || showLoansDetails));
  const investmentsData = useInvestmentsData(
    !locked && isFocused && (tab === 'investments' || showRdPending || showInvestmentActivity),
  );
  const pendingTransactionsData = usePendingTransactions(
    !locked && isFocused && showPendingTransactions,
  );

  const { clearData: clearHomeData } = homeData;
  const { clearData: clearTransactions } = paginatedTransactions;
  const { clearData: clearReports } = reportsData;
  const { clearData: clearLoans } = loansData;
  const { clearData: clearInvestments } = investmentsData;
  const { clearData: clearPendingTransactions } = pendingTransactionsData;

  useEffect(() => {
    if (locked) {
      clearHomeData();
      clearTransactions();
      clearReports();
      clearLoans();
      clearInvestments();
      clearPendingTransactions();
      setForm(null);
      setShowFullBalance(false);
    }
  }, [
    locked,
    clearHomeData,
    clearTransactions,
    clearReports,
    clearLoans,
    clearInvestments,
    clearPendingTransactions,
  ]);

  const transactions = snapshot?.transactions ?? null;
  const totals =
    homeData.data?.totals ??
    (transactions
      ? incomeExpenseTotals(transactions, {
          start: startOfMonth(currentDate),
          end: endOfMonth(currentDate),
        })
      : null);
  const dailyTotals =
    homeData.data?.dailyTotals ??
    (transactions
      ? incomeExpenseTotals(transactions, { start: currentDate, end: currentDate })
      : null);
  const currentMonthTransactions = transactions
    ? transactions.filter((item) => inYearMonth(item.localDate, currentMonth))
    : [];
  const accountBalances =
    homeData.data?.accountBalances ??
    (snapshot
      ? snapshot.accounts.map((account) => ({
          account,
          balance: computeAccountBalance(account, currentMonthTransactions, snapshot.loans),
        }))
      : []);
  const lentAndBorrowed = loansData.data
    ? loanTotals(loansData.data.loans, loansData.data.repayments)
    : snapshot
      ? loanTotals(snapshot.loans, snapshot.repayments)
      : { lentPaise: 0, borrowedPaise: 0 };
  const dues =
    homeData.data?.dues ??
    (snapshot ? creditCardDues(snapshot.accounts, snapshot.transactions, snapshot.loans) : 0);
  const categoryMap = useMemo(
    () => new Map(snapshot?.categories.map((category) => [category.id, category]) ?? []),
    [snapshot?.categories],
  );
  const accountMap = useMemo(
    () => new Map(snapshot?.accounts.map((account) => [account.id, account]) ?? []),
    [snapshot?.accounts],
  );
  const loanDirectionMap: ReadonlyMap<string, 'lent' | 'borrowed' | 'settled'> =
    (loansData.data?.loanDirectionMap && loansData.data.loanDirectionMap.size > 0
      ? loansData.data.loanDirectionMap
      : undefined) ??
    (paginatedTransactions.loanDirectionMap.size > 0
      ? paginatedTransactions.loanDirectionMap
      : undefined) ??
    homeData.data?.loanDirectionMap ??
    new Map();
  const activeTransactions = paginatedTransactions.transactions;

  async function exportFile(filename: string, content: string, mimeType: string): Promise<void> {
    try {
      const saved = await saveExport(filename, content, mimeType);
      if (saved && Platform.OS === 'android') {
        Alert.alert('Export saved', 'The file was saved to your selected location.');
      }
    } catch (cause) {
      Alert.alert(
        'Export failed',
        cause instanceof Error ? cause.message : 'Could not create the export file',
      );
    }
  }

  async function exportBackup(): Promise<void> {
    Alert.alert(
      'Export unencrypted backup?',
      'This backup contains your financial records and Vault items in readable (plaintext) form so it can be restored on another device. Anyone who obtains this file can read its contents. Store and share it securely.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Export backup',
          onPress: () => {
            void (async () => {
              try {
                const db = await openDatabase();
                const payload = await db.withTransaction((transactionDb) =>
                  createBackup(transactionDb),
                );
                await exportFile(
                  `khisafe-${currentDate}.json`,
                  JSON.stringify(payload, null, 2),
                  'application/json',
                );
              } catch (cause) {
                Alert.alert(
                  'Backup failed',
                  cause instanceof Error ? cause.message : 'Could not create backup',
                );
              }
            })();
          },
        },
      ],
    );
  }

  function toUserReadableLocalRestoreError(cause: unknown): string {
    const raw = cause instanceof Error ? cause.message.trim() : '';
    if (!raw) return 'The selected backup could not be restored. Please try again.';
    const lower = raw.toLowerCase();
    if (
      lower.includes('sql') ||
      lower.includes('sqlite') ||
      lower.includes('pragma') ||
      lower.includes('constraint failed') ||
      lower.includes('syntax error') ||
      lower.includes('cipher') ||
      lower.includes('auth_tag') ||
      lower.includes('wrapped_dek') ||
      lower.includes('keystore') ||
      raw.includes('\n    at ')
    ) {
      return 'The backup could not be restored due to a data or security check error. Your existing data was kept safe.';
    }
    return raw;
  }

  async function importBackup(): Promise<void> {
    if (restoringLocalBackupRef.current || restoringDriveBackupRef.current) return;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/json'],
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const selectedFile = new File(result.assets[0].uri);
      let backup: ReturnType<typeof parseAndValidateBackup>;
      try {
        backup = parseAndValidateBackup(selectedFile.textSync());
      } finally {
        try {
          if (selectedFile.uri.startsWith(Paths.cache.uri) && selectedFile.exists) {
            selectedFile.delete();
          }
        } catch {
          console.warn('[khisafe-import] temporary_file_cleanup_failed');
        }
      }
      showAppAlert(
        'Merge backup data?',
        'Restoring merges accounts, transactions, budgets, loans, investments, and Vault items from the backup: matching records are updated, backup-only records are added, and existing local-only records are preserved. Records absent from the backup are not deleted.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Restore backup',
            onPress: () => {
              if (restoringLocalBackupRef.current || restoringDriveBackupRef.current) return;
              restoringLocalBackupRef.current = true;
              setRestoringLocalBackup(true);
              let completionShown = false;
              const showOnce = (
                title: string,
                message: string,
                variant: 'success' | 'error' | 'warning',
              ) => {
                if (completionShown) return;
                completionShown = true;
                showAppAlert(title, message, [{ text: 'OK' }], { variant });
              };
              void (async () => {
                let dbRestoreCommitted = false;
                try {
                  await updateTheme((db) => restoreBackup(db, backup));
                  dbRestoreCommitted = true;
                  setVaultFailure(null);
                  try {
                    await refresh();
                    await refreshVaultData();
                  } catch {
                    // Database restore already succeeded; do not report restore failure on UI refresh error.
                  }
                  showOnce(
                    'Restore Completed',
                    'Your backup has been restored successfully.',
                    'success',
                  );
                } catch (cause) {
                  if (dbRestoreCommitted || cause instanceof PostCommitCleanupError) {
                    setVaultFailure(null);
                    setVaultRecoveryInfo(null);
                    try {
                      await refresh();
                      await refreshVaultData();
                    } catch {
                      // Database restore already succeeded; keep completion feedback accurate.
                    }
                    showOnce(
                      'Restore Completed',
                      'Your backup has been restored successfully.',
                      'success',
                    );
                    return;
                  }
                  setVaultRecoveryInfo(getVaultRecoveryInfo());
                  try {
                    await refresh();
                    await refreshVaultData();
                  } catch {
                    // Ignore refresh error while surfacing the original restore failure.
                  }
                  showOnce('Restore Failed', toUserReadableLocalRestoreError(cause), 'error');
                } finally {
                  restoringLocalBackupRef.current = false;
                  setRestoringLocalBackup(false);
                }
              })();
            },
          },
        ],
        { variant: 'confirm' },
      );
    } catch (cause) {
      showAppAlert('Restore Failed', toUserReadableLocalRestoreError(cause), [{ text: 'OK' }], {
        variant: 'error',
      });
    }
  }

  async function restoreDriveBackup(backup: BackupPayload): Promise<void> {
    if (restoringDriveBackupRef.current || restoringLocalBackupRef.current) {
      throw new Error('Another restore operation is already in progress.');
    }
    restoringDriveBackupRef.current = true;
    setRestoringDriveBackup(true);
    try {
      await updateTheme((db) => restoreBackup(db, backup, { mode: 'replace', confirmed: true }));
      setVaultFailure(null);
      setVaultRecoveryInfo(null);
      setVaultDecryptErrorCount(0);
      await refresh();
      await refreshVaultData();
    } catch (cause) {
      if (cause instanceof PostCommitCleanupError) {
        setVaultFailure(null);
        setVaultRecoveryInfo(null);
        setVaultDecryptErrorCount(0);
        await refresh();
        await refreshVaultData();
        throw cause;
      }
      setVaultRecoveryInfo(getVaultRecoveryInfo());
      await refresh();
      await refreshVaultData();
      throw cause;
    } finally {
      restoringDriveBackupRef.current = false;
      setRestoringDriveBackup(false);
    }
  }

  async function retryVaultUnlock(resumePendingBackup = true): Promise<boolean> {
    if (vaultRecoveryBusyRef.current) return false;
    vaultRecoveryBusyRef.current = true;
    setVaultRecoveryBusy(true);
    try {
      const unlocked = await executeRetryVaultUnlock({
        locked,
        recoveryInfo: vaultRecoveryInfo,
        unlockWithAuth: unlock,
        unlockVaultSession: (db) => unlockVault(db, { fromAuthentication: true }),
        openDb: openDatabase,
        onFailure: (classified) => {
          setVaultRecoveryInfo(classified);
          if (classified.recoveryRequired) {
            setVaultFailure(classified);
          }
        },
        onResolved: refreshVaultData,
      });
      if (unlocked && resumePendingBackup && !locked) {
        await driveBackup?.resumePendingAutomaticBackup();
      }
      return unlocked;
    } finally {
      vaultRecoveryBusyRef.current = false;
      setVaultRecoveryBusy(false);
    }
  }

  async function restoreVaultFromRecovery(): Promise<void> {
    if (vaultRecoveryBusyRef.current) return;
    vaultRecoveryBusyRef.current = true;
    setVaultRecoveryBusy(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/json'],
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const selectedFile = new File(result.assets[0].uri);
      let backup: ReturnType<typeof parseAndValidateBackup>;
      try {
        backup = parseAndValidateBackup(selectedFile.textSync());
      } finally {
        try {
          if (selectedFile.uri.startsWith(Paths.cache.uri) && selectedFile.exists) {
            selectedFile.delete();
          }
        } catch {
          console.warn('[khisafe-import] temporary_file_cleanup_failed');
        }
      }

      if (!hasPortableVaultItems(backup)) {
        Alert.alert(
          'No portable Vault data found',
          'This backup only contains finance records. You can restore finance-only backups in Settings without affecting your Vault.',
        );
        return;
      }

      const needsExplicitReplace =
        isVaultRecoveryRequired() || Boolean(vaultRecoveryInfo?.recoveryRequired);
      Alert.alert(
        needsExplicitReplace ? 'Replace unrecoverable Vault?' : 'Merge backup data?',
        needsExplicitReplace
          ? 'This backup contains portable Vault data. Replacing the unrecoverable Vault removes locked items that can no longer be decrypted, merges finance records, restores Vault items from the backup, and creates a new Vault key.'
          : 'Restoring merges accounts, transactions, budgets, loans, investments, and Vault items from the backup while preserving existing local records and device settings.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: needsExplicitReplace ? 'Replace & Restore' : 'Restore backup',
            style: needsExplicitReplace ? 'destructive' : undefined,
            onPress: () => {
              if (vaultRecoveryBusyRef.current) return;
              vaultRecoveryBusyRef.current = true;
              setVaultRecoveryBusy(true);
              void (async () => {
                try {
                  await updateTheme((db) =>
                    needsExplicitReplace
                      ? restorePortableBackupWithVaultReset(db, backup, { confirmed: true })
                      : restoreBackup(db, backup),
                  );
                  setVaultFailure(null);
                  setVaultRecoveryInfo(null);
                  setVaultDecryptErrorCount(0);
                  await refresh();
                  await refreshVaultData();
                } catch (cause) {
                  if (cause instanceof PostCommitCleanupError) {
                    setVaultFailure(null);
                    setVaultRecoveryInfo(null);
                    setVaultDecryptErrorCount(0);
                    await refresh();
                    await refreshVaultData();
                    Alert.alert('Vault restored', cause.message);
                    return;
                  }
                  setVaultRecoveryInfo(getVaultRecoveryInfo());
                  Alert.alert(
                    'Vault recovery restore failed',
                    cause instanceof Error ? cause.message : 'Please try again.',
                  );
                  await refreshVaultData();
                } finally {
                  vaultRecoveryBusyRef.current = false;
                  setVaultRecoveryBusy(false);
                }
              })();
            },
          },
        ],
      );
    } catch (cause) {
      Alert.alert(
        'Backup could not be read',
        cause instanceof Error ? cause.message : 'Backup file is invalid.',
      );
    } finally {
      vaultRecoveryBusyRef.current = false;
      setVaultRecoveryBusy(false);
    }
  }

  function resetVaultWithConfirmation(): void {
    if (vaultRecoveryBusyRef.current) return;
    Alert.alert(
      'Reset Vault permanently?',
      'This permanently deletes all encrypted Vault notes, passwords, birthdays, and Vault key metadata on this device. Your finance accounts, transactions, loans, budgets, and investments will NOT be affected.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset Vault',
          style: 'destructive',
          onPress: () => {
            if (vaultRecoveryBusyRef.current) return;
            vaultRecoveryBusyRef.current = true;
            setVaultRecoveryBusy(true);
            void (async () => {
              try {
                await updateTheme((db) => resetVaultExplicitly(db, { confirmed: true }));
                setVaultFailure(null);
                setVaultRecoveryInfo(null);
                setVaultDecryptErrorCount(0);
                if (store) {
                  store.vaultData = null;
                  store.vaultStale = true;
                }
                await notifyDataChanged('vault');
                await refreshVaultData();
              } catch (cause) {
                Alert.alert(
                  'Reset Vault failed',
                  cause instanceof Error ? cause.message : 'Could not reset Vault.',
                );
              } finally {
                vaultRecoveryBusyRef.current = false;
                setVaultRecoveryBusy(false);
              }
            })();
          },
        },
      ],
    );
  }

  const resolveAccountBankMetadata = (
    type: AccountType,
    values: Record<string, string>,
  ): {
    institutionCode: string | null;
    institutionName: string | null;
    lastFourDigits: string | null;
  } => {
    const lastFourDigits =
      type === 'bank' || type === 'credit_card' ? values.lastFourDigits?.trim() || null : null;
    if (type !== 'bank') {
      return { institutionCode: null, institutionName: null, lastFourDigits };
    }
    const preset = values.bankPreset?.trim() ?? '';
    if (!preset) {
      return { institutionCode: null, institutionName: null, lastFourDigits };
    }
    if (preset === '__CUSTOM__') {
      const customName = values.customInstitutionName?.trim() ?? '';
      if (!customName) {
        throw new Error('Enter a bank or institution name');
      }
      const code = deriveCustomInstitutionCode(customName);
      const predefined = findPredefinedBankByCode(code);
      return {
        institutionCode: predefined ? predefined.institutionCode : code,
        institutionName: predefined ? predefined.institutionName : customName,
        lastFourDigits,
      };
    }
    const predefined = findPredefinedBankByCode(preset);
    if (predefined) {
      return {
        institutionCode: predefined.institutionCode,
        institutionName: predefined.institutionName,
        lastFourDigits,
      };
    }
    return { institutionCode: preset, institutionName: preset, lastFourDigits };
  };

  const bankPresetOptions = [
    { label: 'Generic (no bank)', value: '' },
    ...PREDEFINED_INDIAN_BANKS.map((bank) => ({
      label: bank.shortName,
      value: bank.institutionCode,
    })),
    { label: 'Other bank', value: '__CUSTOM__' },
  ];

  const addAccount = () =>
    openForm(
      'Add account',
      [
        { key: 'type', label: 'Account type', options: ACCOUNT_OPTIONS },
        {
          key: 'bankPreset',
          label: 'Bank (optional)',
          options: bankPresetOptions,
          isVisible: (values) => values.type === 'bank',
        },
        {
          key: 'customInstitutionName',
          label: 'Bank / institution name',
          placeholder: 'e.g. Federal Bank',
          isVisible: (values) => values.type === 'bank' && values.bankPreset === '__CUSTOM__',
        },
        { key: 'name', label: 'Account name', placeholder: 'e.g. Main bank' },
        {
          key: 'lastFourDigits',
          label: 'Last 4 digits (optional)',
          placeholder: '1234',
          keyboardType: 'numeric',
          isVisible: (values) => values.type === 'bank' || values.type === 'credit_card',
        },
        {
          key: 'openingBalance',
          label: 'Opening balance (₹)',
          placeholder: '0.00',
          keyboardType: 'decimal-pad',
        },
        {
          key: 'creditLimit',
          label: 'Credit limit (₹, optional)',
          placeholder: '0.00',
          keyboardType: 'decimal-pad',
          isVisible: (values) => values.type === 'credit_card',
        },
        {
          key: 'billingCycleClosingDay',
          label: 'Statement closing day (optional)',
          numericRange: { min: 1, max: 31, unitLabel: 'of month' },
          isVisible: (values) => values.type === 'credit_card',
        },
        {
          key: 'paymentDueDay',
          label: 'Payment due day (optional)',
          numericRange: { min: 1, max: 31, unitLabel: 'of month' },
          isVisible: (values) => values.type === 'credit_card',
        },
        {
          key: 'advanceReminderEnabled',
          label: 'Advance payment reminder',
          placeholder: 'Notify before the payment due day',
          isToggle: true,
          isVisible: (values) => values.type === 'credit_card',
        },
        {
          key: 'ccReminderDaysBefore',
          label: 'Days before due day',
          numericRange: { min: 1, max: 7, unitLabel: 'days before' },
          isVisible: (values) =>
            values.type === 'credit_card' && values.advanceReminderEnabled === '1',
        },
        {
          key: 'dueDateReminderEnabled',
          label: 'Payment due-date reminder',
          placeholder: 'Notify on the actual payment due day',
          isToggle: true,
          isVisible: (values) => values.type === 'credit_card',
        },
      ],
      async (values) => {
        const db = await openDatabase();
        const type = values.type as AccountType;
        const metadata = resolveAccountBankMetadata(type, values);
        const resolvedName = values.name?.trim() || metadata.institutionName || '';
        const parseDay = (raw?: string) => {
          const trimmed = raw?.trim() ?? '';
          return trimmed ? Number(trimmed) : null;
        };
        const parseDaysBefore = (raw?: string) => {
          const trimmed = raw?.trim() ?? '';
          return trimmed ? Number(trimmed) : 3;
        };
        await createAccount(db, {
          name: resolvedName,
          type,
          openingBalancePaise: parseRupeeInput(values.openingBalance || '0', true),
          creditLimitPaise:
            type === 'credit_card' && values.creditLimit
              ? parseRupeeInput(values.creditLimit, true)
              : null,
          institutionCode: metadata.institutionCode,
          institutionName: metadata.institutionName,
          lastFourDigits: metadata.lastFourDigits,
          billingCycleClosingDay:
            type === 'credit_card' ? parseDay(values.billingCycleClosingDay) : null,
          paymentDueDay: type === 'credit_card' ? parseDay(values.paymentDueDay) : null,
          advanceReminderEnabled: type === 'credit_card' && values.advanceReminderEnabled === '1',
          reminderDaysBefore:
            type === 'credit_card' ? parseDaysBefore(values.ccReminderDaysBefore) : 3,
          dueDateReminderEnabled: type === 'credit_card' && values.dueDateReminderEnabled === '1',
        });
      },
      {
        submitLabel: 'Add account',
        initialValues: {
          type: 'cash',
          bankPreset: '',
          customInstitutionName: '',
          lastFourDigits: '',
          openingBalance: '0',
          creditLimit: '',
          billingCycleClosingDay: '',
          paymentDueDay: '',
          advanceReminderEnabled: '0',
          ccReminderDaysBefore: '3',
          dueDateReminderEnabled: '0',
        },
      },
    );

  const addCategory = () =>
    openForm(
      'Add category',
      [
        { key: 'name', label: 'Category name', placeholder: 'Enter a name' },
        {
          key: 'kind',
          label: 'Category type',
          options: [
            { label: 'Expense', value: 'expense' },
            { label: 'Income', value: 'income' },
          ],
        },
        { key: 'icon', label: 'Icon', options: ICON_IDS.map((value) => ({ label: value, value })) },
        {
          key: 'color',
          label: 'Color',
          options: CATEGORY_COLORS.map((value) => ({ label: value, value })),
        },
      ],
      async (values) => {
        const db = await openDatabase();
        await createCategory(db, {
          name: values.name,
          kind: values.kind as CategoryKind,
          icon: values.icon,
          color: values.color,
        });
      },
      {
        submitLabel: 'Add category',
        initialValues: { kind: 'expense', icon: 'other', color: CATEGORY_COLORS[0] },
      },
    );

  const addBudget = () => {
    if (!snapshot) return;
    const savedCategoryIds = new Set(snapshot.budgets.map((budget) => budget.categoryId));
    const expenseCategories = snapshot.categories.filter(
      (item) => item.kind === 'expense' && (!item.isArchived || savedCategoryIds.has(item.id)),
    );
    openForm(
      'Edit monthly budget',
      [
        {
          key: 'overall',
          label: 'Overall monthly cap (₹)',
          placeholder: 'Optional',
          keyboardType: 'decimal-pad',
        },
        ...expenseCategories.map((category) => ({
          key: `budget:${category.id}`,
          label: `${category.name}${category.isArchived ? ' (archived)' : ''} budget (₹)`,
          placeholder: 'Optional',
          keyboardType: 'decimal-pad' as const,
        })),
      ],
      async (values) => {
        const db = await openDatabase();
        const overall = values.overall?.trim();
        await saveMonthlyBudget(db, {
          yearMonth: currentMonth,
          overallAmountPaise: overall ? parseRupeeInput(overall) : null,
          categoryBudgets: expenseCategories.map((category) => {
            const amount = values[`budget:${category.id}`]?.trim();
            return {
              categoryId: category.id,
              amountPaise: amount ? parseRupeeInput(amount) : null,
            };
          }),
        });
      },
      {
        description: `Budget for ${new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(new Date())}. Leave a field blank to remove its limit.`,
        submitLabel: 'Save budget',
        initialValues: monthlyBudgetFormValues(
          snapshot.budgets,
          snapshot.overallMonthlyBudgetPaise,
        ),
      },
    );
  };

  const validateLoanFormWithEmi = (values: Record<string, string>): string | null => {
    if (!values.personName?.trim()) return "Person's name is required";
    let principalPaise = 0;
    try {
      principalPaise = parseRupeeInput(values.amount ?? '');
    } catch {
      return 'Enter a valid principal amount';
    }
    if (principalPaise <= 0) return 'Principal must be greater than zero';
    let loanLocalDate = currentDate;
    try {
      loanLocalDate = values.localDate?.trim() ? parseDateInput(values.localDate) : currentDate;
    } catch {
      return 'Enter a valid loan date';
    }
    if (values.emiEnabled === '1') {
      let emiAmountPaise = 0;
      try {
        emiAmountPaise = parseRupeeInput(values.emiAmount ?? '');
      } catch {
        return 'Enter a valid EMI amount';
      }
      let emiStartDate = '';
      try {
        emiStartDate = parseDateInput(values.emiStartDate ?? '');
      } catch {
        return 'Enter a valid EMI start date';
      }
      const advanceEnabled = values.emiAdvance === '1';
      let advanceDays = 1;
      if (advanceEnabled) {
        const rawDays = values.emiAdvanceDays?.trim() ?? '';
        if (!/^\d+$/.test(rawDays)) {
          return 'Enter advance reminder days between 1 and 28.';
        }
        advanceDays = Number(rawDays);
      }
      return validateLoanEmiInput(
        {
          amountPaise: emiAmountPaise,
          frequency: 'monthly',
          startDate: emiStartDate,
          onDayNotification: values.emiOnDay === '1',
          advanceNotification: advanceEnabled,
          advanceDays,
        },
        { loanLocalDate, principalPaise },
      );
    }
    return null;
  };

  const addLoan = (direction: 'lent' | 'borrowed') => {
    if (!snapshot) return;
    const accounts = snapshot.accounts.filter(
      (item) => !item.isArchived && item.type !== 'credit_card',
    );
    openForm(
      direction === 'lent' ? 'Add Money Lent' : 'Add Money Borrowed',
      [
        { key: 'personName', label: "Person's name", placeholder: 'Name' },
        { key: 'amount', label: 'Principal (₹)', placeholder: '0.00', keyboardType: 'decimal-pad' },
        {
          key: 'accountId',
          label: 'Account',
          options: accounts.map((item) => ({ label: item.name, value: item.id })),
        },
        {
          key: 'localDate',
          label: 'Date (DD MMM YYYY)',
          placeholder: formatDisplayDate(currentDate),
        },
        { key: 'dueDate', label: 'Due date (optional, DD MMM YYYY)', placeholder: 'DD MMM YYYY' },
        {
          key: 'emiEnabled',
          label: 'EMI-based loan',
          placeholder: 'Create recurring monthly EMI entries for this loan',
          isToggle: true,
        },
        {
          key: 'emiAmount',
          label: 'EMI amount (₹)',
          placeholder: '0.00',
          keyboardType: 'decimal-pad',
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiStartDate',
          label: 'EMI start date',
          placeholder: 'EMI start date',
          allowFuture: true,
          minDate: (values) => {
            try {
              return addMonths(parseDateInput(values.localDate || currentDate), 1);
            } catch {
              return addMonths(currentDate, 1);
            }
          },
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiFrequency',
          label: 'EMI frequency',
          options: [{ label: 'Monthly', value: 'monthly' }],
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiOnDay',
          label: 'Notify on EMI due date',
          placeholder: 'Send a reminder on the actual due date',
          isToggle: true,
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiAdvance',
          label: 'Advance EMI reminder',
          placeholder: 'Send a reminder before the EMI due date',
          isToggle: true,
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiAdvanceDays',
          label: 'Advance reminder days',
          numericRange: { min: 1, max: 28, unitLabel: 'days before' },
          isVisible: (values) => values.emiEnabled === '1' && values.emiAdvance === '1',
        },
        {
          key: 'notes',
          label: 'Comment (optional)',
          placeholder: 'Add a comment',
          multiline: true,
        },
      ],
      async (values) => {
        const db = await openDatabase();
        await createLoan(db, {
          direction,
          personName: values.personName,
          principalPaise: parseRupeeInput(values.amount),
          localDate: values.localDate ? parseDateInput(values.localDate) : currentDate,
          dueDate: values.dueDate?.trim() ? parseDateInput(values.dueDate) : null,
          accountId: values.accountId,
          notes: values.notes?.trim() || null,
          emi:
            values.emiEnabled === '1'
              ? {
                  amountPaise: parseRupeeInput(values.emiAmount),
                  frequency: 'monthly',
                  startDate: parseDateInput(values.emiStartDate),
                  onDayNotification: values.emiOnDay === '1',
                  advanceNotification: values.emiAdvance === '1',
                  advanceDays: values.emiAdvance === '1' ? Number(values.emiAdvanceDays) : 1,
                }
              : null,
        });
      },
      {
        submitLabel: 'Save loan',
        validate: validateLoanFormWithEmi,
        initialValues: {
          direction,
          localDate: formatDisplayDate(currentDate),
          accountId: accounts[0]?.id ?? '',
          emiEnabled: '0',
          emiStartDate: formatDisplayDate(addMonths(currentDate, 1)),
          emiFrequency: 'monthly',
          emiOnDay: '1',
          emiAdvance: '0',
          emiAdvanceDays: '',
        },
      },
    );
  };

  const editLoanForm = (loan: Loan) => {
    const schedule = loansData.data?.emiSchedules.find((item) => item.loanId === loan.id);
    openForm(
      'Edit loan',
      [
        {
          key: 'direction',
          label: 'Loan type',
          options: [
            { label: 'Money lent', value: 'lent' },
            { label: 'Money borrowed', value: 'borrowed' },
          ],
        },
        { key: 'personName', label: "Person's name", placeholder: 'Name' },
        { key: 'amount', label: 'Principal (₹)', placeholder: '0.00', keyboardType: 'decimal-pad' },
        { key: 'localDate', label: 'Date (DD MMM YYYY)', placeholder: 'DD MMM YYYY' },
        { key: 'dueDate', label: 'Due date (optional, DD MMM YYYY)', placeholder: 'DD MMM YYYY' },
        {
          key: 'emiEnabled',
          label: 'EMI-based loan',
          placeholder: 'Enable or disable future EMI generation',
          isToggle: true,
        },
        {
          key: 'emiAmount',
          label: 'EMI amount (₹)',
          placeholder: '0.00',
          keyboardType: 'decimal-pad',
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiStartDate',
          label: 'EMI start date',
          placeholder: 'EMI start date',
          allowFuture: true,
          minDate: (values) => {
            try {
              return addMonths(parseDateInput(values.localDate || loan.localDate), 1);
            } catch {
              return addMonths(loan.localDate, 1);
            }
          },
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiFrequency',
          label: 'EMI frequency',
          options: [{ label: 'Monthly', value: 'monthly' }],
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiOnDay',
          label: 'Notify on EMI due date',
          isToggle: true,
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiAdvance',
          label: 'Advance EMI reminder',
          isToggle: true,
          isVisible: (values) => values.emiEnabled === '1',
        },
        {
          key: 'emiAdvanceDays',
          label: 'Advance reminder days',
          numericRange: { min: 1, max: 28, unitLabel: 'days before' },
          isVisible: (values) => values.emiEnabled === '1' && values.emiAdvance === '1',
        },
        {
          key: 'notes',
          label: 'Comment (optional)',
          placeholder: 'Add a comment',
          multiline: true,
        },
      ],
      async (values) => {
        await updateLoan(await openDatabase(), loan.id, {
          direction: values.direction as 'lent' | 'borrowed',
          personName: values.personName,
          principalPaise: parseRupeeInput(values.amount),
          localDate: parseDateInput(values.localDate),
          dueDate: values.dueDate?.trim() ? parseDateInput(values.dueDate) : null,
          notes: values.notes?.trim() || null,
          emi:
            values.emiEnabled === '1'
              ? {
                  amountPaise: parseRupeeInput(values.emiAmount),
                  frequency: 'monthly',
                  startDate: parseDateInput(values.emiStartDate),
                  onDayNotification: values.emiOnDay === '1',
                  advanceNotification: values.emiAdvance === '1',
                  advanceDays: values.emiAdvance === '1' ? Number(values.emiAdvanceDays) : 1,
                }
              : null,
        });
      },
      {
        submitLabel: 'Save changes',
        validate: validateLoanFormWithEmi,
        initialValues: {
          direction: loan.direction,
          personName: loan.personName,
          amount: paiseToRupeeInput(loan.principalPaise),
          localDate: formatDisplayDate(loan.localDate),
          dueDate: loan.dueDate ? formatDisplayDate(loan.dueDate) : '',
          notes: loan.notes ?? '',
          emiEnabled: schedule?.isActive ? '1' : '0',
          emiAmount: schedule ? paiseToRupeeInput(schedule.amountPaise) : '',
          emiStartDate: formatDisplayDate(schedule?.startDate ?? addMonths(loan.localDate, 1)),
          emiFrequency: 'monthly',
          emiOnDay: schedule?.onDayNotification === false ? '0' : '1',
          emiAdvance: schedule?.advanceNotification ? '1' : '0',
          emiAdvanceDays: schedule?.advanceNotification ? String(schedule.advanceDays) : '',
        },
      },
    );
  };

  const addRepaymentForm = (loan: Loan) => {
    if (!snapshot) return;
    const accounts = snapshot.accounts.filter(
      (item) => !item.isArchived && item.type !== 'credit_card',
    );
    const accountIds = accounts.map((item) => item.id);
    const activeRepayments = loansData.data?.repayments ?? snapshot.repayments;
    const emiEntries = loansData.data?.emiEntries ?? [];
    const outstandingPaise = loanOutstanding(
      loan,
      activeRepayments.filter((repayment) => repayment.loanId === loan.id),
    );
    const validate = (values: Record<string, string>) =>
      validateRepaymentForm(values, accountIds, outstandingPaise, toLocalDateString());
    const validateSettlement = (values: Record<string, string>) =>
      validateLoanSettlementForm(values, accountIds, toLocalDateString());
    openForm(
      'Record repayment',
      [
        {
          key: 'emiEntryId',
          label: 'Apply to EMI (optional)',
          options: [
            { label: 'General repayment', value: '' },
            ...emiEntries
              .filter((entry) => {
                if (entry.loanId !== loan.id) return false;
                const paid = activeRepayments
                  .filter((repayment) => repayment.emiEntryId === entry.id)
                  .reduce((sum, repayment) => sum + repayment.amountPaise, 0);
                return paid < entry.amountPaise;
              })
              .map((entry) => {
                const paid = activeRepayments
                  .filter((repayment) => repayment.emiEntryId === entry.id)
                  .reduce((sum, repayment) => sum + repayment.amountPaise, 0);
                const remainingForEntry = Math.min(entry.amountPaise - paid, outstandingPaise);
                return {
                  label: `${formatDisplayDate(entry.scheduledDate)} · ${formatPaise(
                    remainingForEntry,
                    snapshot.hideAmounts,
                  )}`,
                  value: entry.id,
                };
              }),
          ],
        },
        { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'decimal-pad' },
        {
          key: 'accountId',
          label: 'Account',
          options: accounts.map((item) => ({ label: item.name, value: item.id })),
        },
        {
          key: 'localDate',
          label: 'Date (DD MMM YYYY)',
          placeholder: formatDisplayDate(currentDate),
        },
        { key: 'note', label: 'Note (optional)', placeholder: 'Add a note' },
      ],
      async (values) => {
        const validationError = validate(values);
        if (validationError) throw new ValidationError(validationError);
        const db = await openDatabase();
        await addRepayment(db, {
          loanId: loan.id,
          amountPaise: parseRupeeInput(values.amount),
          accountId: values.accountId,
          localDate: parseDateInput(values.localDate),
          note: values.note?.trim() || null,
          emiEntryId: values.emiEntryId || null,
        });
      },
      {
        submitLabel: 'Save repayment',
        validate,
        validateSecondary: validateSettlement,
        secondaryActionLabel: 'Settle remaining balance',
        onSecondaryAction: async (values) => {
          const validationError = validateSettlement(values);
          if (validationError) throw new ValidationError(validationError);
          await settleLoan(await openDatabase(), {
            loanId: loan.id,
            accountId: values.accountId ?? '',
            localDate: parseDateInput(values.localDate),
            note: values.note?.trim() || 'Loan settlement',
          });
        },
        initialValues: {
          emiEntryId: '',
          localDate: formatDisplayDate(currentDate),
          accountId: accounts[0]?.id ?? '',
        },
      },
    );
  };

  const addLoanAmountForm = (loan: Loan) => {
    if (!snapshot) return;
    const accounts = snapshot.accounts.filter(
      (item) => !item.isArchived && item.type !== 'credit_card',
    );
    const accountIds = accounts.map((item) => item.id);
    const validate = (values: Record<string, string>) =>
      validateAdditionalLoanAmountForm(values, accountIds, toLocalDateString());
    openForm(
      loan.direction === 'borrowed' ? 'Add borrowed amount' : 'Add loan amount',
      [
        { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'decimal-pad' },
        {
          key: 'accountId',
          label: 'Account',
          options: accounts.map((item) => ({ label: item.name, value: item.id })),
        },
        {
          key: 'localDate',
          label: 'Date (DD MMM YYYY)',
          placeholder: formatDisplayDate(currentDate),
        },
        { key: 'note', label: 'Note (optional)', placeholder: 'Add a note' },
      ],
      async (values) => {
        const validationError = validate(values);
        if (validationError) throw new ValidationError(validationError);
        await addLoanAmount(await openDatabase(), {
          loanId: loan.id,
          amountPaise: parseRupeeInput(values.amount),
          accountId: values.accountId,
          localDate: parseDateInput(values.localDate),
          note: values.note?.trim() || null,
        });
      },
      {
        submitLabel: loan.direction === 'borrowed' ? 'Add borrowed amount' : 'Add amount',
        validate,
        initialValues: {
          localDate: formatDisplayDate(currentDate),
          accountId: accounts.some((item) => item.id === loan.accountId)
            ? loan.accountId
            : (accounts[0]?.id ?? ''),
        },
      },
    );
  };

  const editPendingTransaction = async (item: PendingTransaction) => {
    if (!snapshot) return;
    const activeAccounts = snapshot.accounts.filter((account) => !account.isArchived);
    let initialRefundExpense: RefundableExpenseItem | null = null;
    if (item.linkedTransactionId) {
      try {
        const db = await openDatabase();
        const linked = await getTransaction(db, item.linkedTransactionId);
        if (linked) {
          const existingRefunds = await listTransactions(db, {
            types: ['refund'],
            linkedTransactionId: linked.id,
          });
          const refundedPaise = existingRefunds.reduce((sum, r) => sum + r.amountPaise, 0);
          initialRefundExpense = {
            ...linked,
            refundedPaise,
            remainingRefundablePaise: Math.max(0, linked.amountPaise - refundedPaise),
          };
        }
      } catch {
        initialRefundExpense = null;
      }
    }
    const categoryNames = new Map(snapshot.categories.map((c) => [c.id, c.name]));
    const initialType = item.type;
    const initialCategory =
      item.categoryId ??
      (initialType === 'income'
        ? snapshot.categories.find((category) => category.kind === 'income' && !category.isArchived)
            ?.id
        : initialType === 'refund'
          ? (initialRefundExpense?.categoryId ?? '')
          : snapshot.categories.find(
              (category) => category.kind === 'expense' && !category.isArchived,
            )?.id);
    const fields: FormField[] = [
      { key: 'type', label: 'Transaction type', options: TRANSACTION_OPTIONS },
      { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'decimal-pad' },
      { key: 'paymentMethod', label: 'Payment method', options: PAYMENT_OPTIONS },
      {
        key: 'linkedTransactionId',
        label: 'Original expense (optional)',
      },
      {
        key: 'accountId',
        label:
          item.type === 'transfer'
            ? 'From account'
            : item.type === 'credit_card_payment'
              ? 'Pay from account'
              : 'Account',
        options: activeAccounts.map((account) => ({
          label: account.name,
          value: account.id,
          type: account.type,
        })),
      },
      {
        key: 'counterpartyAccountId',
        label: item.type === 'credit_card_payment' ? 'Credit card' : 'To account',
        options: activeAccounts.map((account) => ({
          label: account.name,
          value: account.id,
          type: account.type,
        })),
      },
      {
        key: 'categoryId',
        label: 'Category',
        options: snapshot.categories
          .filter((category) => !category.isArchived)
          .map((category) => ({ label: category.name, value: category.id, type: category.kind })),
      },
      {
        key: 'localDate',
        label: 'Date (DD MMM YYYY)',
        placeholder: formatDisplayDate(item.localDate),
      },
      { key: 'localTime', label: 'Time (HH:mm:ss)', placeholder: item.localTime ?? '' },
      { key: 'merchant', label: 'Merchant / payee', placeholder: 'Optional' },
    ];
    openForm(
      'Edit pending transaction',
      fields,
      async (values) => {
        const type = (values.type ?? item.type) as PendingTransactionType;
        const input: ConfirmPendingTransactionInput = {
          type,
          amountPaise: parseRupeeInput(values.amount),
          localDate: values.localDate ? parseDateInput(values.localDate) : item.localDate,
          localTime: values.localTime?.trim() || null,
          merchant: values.merchant?.trim() || null,
          paymentMethod:
            item.source === 'email'
              ? (values.paymentMethod as PaymentMethod) || null
              : ['income', 'expense', 'refund'].includes(type)
                ? (values.paymentMethod as PaymentMethod) || null
                : null,
          categoryId:
            ['income', 'expense'].includes(type) ||
            (type === 'refund' && !values.linkedTransactionId)
              ? values.categoryId || null
              : null,
          accountId: values.accountId || null,
          counterpartyAccountId: ['transfer', 'credit_card_payment'].includes(type)
            ? values.counterpartyAccountId || null
            : null,
          linkedTransactionId: type === 'refund' ? values.linkedTransactionId || null : null,
        };
        await updatePendingTransaction(await openDatabase(), item.id, input);
        await refresh();
      },
      {
        transactionForm: true,
        pendingTransactionForm: true,
        requireExplicitPendingSelections: item.source === 'email',
        refundPicker: {
          categoryNames,
          initialSelectedExpense: initialRefundExpense,
          loadExpenses: async ({ search, offset, limit }) =>
            listRefundableExpenses(await openDatabase(), { search, offset, limit }),
        },
        description:
          'Only parsed transaction details are kept. Review the amount, account, category, and refund link before confirming.',
        submitLabel: 'Save review details',
        initialValues: {
          type: initialType,
          amount: paiseToRupeeInput(item.amountPaise),
          categoryId: initialCategory ?? '',
          linkedTransactionId: item.linkedTransactionId ?? '',
          accountId:
            item.accountId ??
            suggestSmsAccountId(activeAccounts, {
              type: item.type,
              paymentMethod: item.paymentMethod,
              maskedAccount: item.maskedAccount,
              institutionCode: item.institutionCode ?? null,
              matchText: item.merchant ?? null,
              defaultAccountId: snapshot.defaultAccountId,
              defaultCreditCardId: snapshot.defaultCreditCardId,
            }) ??
            '',
          paymentMethod:
            item.source === 'sms'
              ? (item.paymentMethod ?? 'bank_transfer')
              : ['income', 'expense', 'refund'].includes(initialType)
                ? (item.paymentMethod ?? '')
                : '',
          counterpartyAccountId:
            item.counterpartyAccountId ??
            (item.type === 'credit_card_payment'
              ? (suggestCreditCardAccountId(
                  activeAccounts,
                  item.maskedAccount,
                  item.institutionCode ?? null,
                  item.merchant ?? null,
                  snapshot.defaultCreditCardId,
                ) ?? '')
              : item.type === 'transfer' && item.source === 'sms'
                ? activeAccounts.find(
                    (account) => account.type !== 'credit_card' && account.id !== item.accountId,
                  )?.id
                : undefined) ??
            '',
          localDate: formatDisplayDate(item.localDate),
          localTime: item.localTime ?? '',
          merchant: item.merchant ?? '',
        },
      },
    );
  };

  const pendingTransactionInput = (item: PendingTransaction): ConfirmPendingTransactionInput => {
    if (!snapshot) {
      throw new Error('Your data is still loading');
    }
    const accountId =
      item.accountId ??
      suggestSmsAccountId(snapshot.accounts, {
        type: item.type,
        paymentMethod: item.paymentMethod,
        maskedAccount: item.maskedAccount,
        institutionCode: item.institutionCode ?? null,
        matchText: item.merchant ?? null,
        defaultAccountId: snapshot.defaultAccountId,
        defaultCreditCardId: snapshot.defaultCreditCardId,
      });
    const counterpartyAccountId =
      item.counterpartyAccountId ??
      (item.type === 'credit_card_payment'
        ? suggestCreditCardAccountId(
            snapshot.accounts,
            item.maskedAccount,
            item.institutionCode ?? null,
            item.merchant ?? null,
            snapshot.defaultCreditCardId,
          )
        : item.type === 'transfer' && item.source === 'sms'
          ? snapshot.accounts.find(
              (account) =>
                !account.isArchived && account.type !== 'credit_card' && account.id !== accountId,
            )?.id
          : null) ??
      null;
    const linkedTransactionId = item.linkedTransactionId ?? null;
    const categoryId =
      item.type === 'refund'
        ? resolvePendingRefundCategoryId(item.categoryId, snapshot.categories)
        : (item.categoryId ??
          snapshot.categories.find(
            (category) =>
              !category.isArchived &&
              category.kind === (item.type === 'income' ? 'income' : 'expense'),
          )?.id ??
          null);
    const account = snapshot.accounts.find((candidate) => candidate.id === accountId);
    return {
      type: item.type,
      amountPaise: item.amountPaise,
      localDate: item.localDate,
      localTime: item.localTime,
      merchant: item.merchant,
      paymentMethod:
        item.source === 'email'
          ? ['income', 'expense', 'refund'].includes(item.type)
            ? item.paymentMethod
            : null
          : ['income', 'expense', 'refund'].includes(item.type)
            ? (item.paymentMethod ?? (account?.type === 'cash' ? 'cash' : 'bank_transfer'))
            : null,
      categoryId:
        ['income', 'expense'].includes(item.type) ||
        (item.type === 'refund' && !linkedTransactionId)
          ? categoryId
          : null,
      accountId,
      counterpartyAccountId,
      linkedTransactionId,
    };
  };

  const pendingTransactionIsReady = (input: ConfirmPendingTransactionInput): boolean =>
    isPendingTransactionReady(input);

  const runPendingTransactionAction = (
    id: string,
    action: (db: DbClient) => Promise<void>,
  ): Promise<boolean> => {
    if (processingPendingIdsRef.current.has(id)) return Promise.resolve(false);
    processingPendingIdsRef.current.add(id);
    setProcessingPendingIds(new Set(processingPendingIdsRef.current));
    return dbAction(action).finally(() => {
      processingPendingIdsRef.current.delete(id);
      setProcessingPendingIds(new Set(processingPendingIdsRef.current));
    });
  };

  const confirmPendingTransaction = async (item: PendingTransaction) => {
    let input: ConfirmPendingTransactionInput;
    try {
      input = pendingTransactionInput(item);
    } catch (cause) {
      Alert.alert(
        'Could not confirm',
        cause instanceof Error ? cause.message : 'Please try again.',
      );
      return;
    }
    if (input.type === 'refund' && !input.linkedTransactionId) {
      try {
        const db = await openDatabase();
        const matchingExpense = await findMatchingRefundExpense(
          db,
          input.amountPaise,
          input.localDate,
        );
        if (matchingExpense) {
          input.linkedTransactionId = matchingExpense.id;
          if (!input.categoryId) {
            input.categoryId = matchingExpense.categoryId;
          }
        }
      } catch {
        // Fall back to ready check below
      }
    }
    if (!pendingTransactionIsReady(input)) {
      Alert.alert(
        'Complete the review',
        input.type === 'refund' && !input.linkedTransactionId && !input.categoryId
          ? 'Tap Edit to select the original expense or choose an active expense category for this refund.'
          : 'Tap Edit to select the required accounts, category, or original expense.',
      );
      return;
    }
    let duplicate = false;
    try {
      const db = await openDatabase();
      duplicate = await hasDuplicateTransaction(db, {
        type: input.type,
        amountPaise: input.amountPaise,
        localDate: input.localDate,
        accountId: input.accountId,
      });
    } catch {
      duplicate = false;
    }
    duplicate =
      duplicate ||
      pendingTransactionsData.pendingTransactions.some(
        (pending) =>
          pending.id !== item.id &&
          pending.type === input.type &&
          pending.amountPaise === input.amountPaise &&
          pending.localDate === input.localDate &&
          Boolean(input.accountId && pending.accountId === input.accountId),
      );
    const save = (allowPossibleDuplicate = false) => {
      let approvalResult: 'approved' | 'possible_duplicate' = 'approved';
      void runPendingTransactionAction(item.id, async (db) => {
        approvalResult = await approvePendingTransaction(
          db,
          item.id,
          input,
          allowPossibleDuplicate,
        );
      }).then((succeeded) => {
        if (succeeded && approvalResult === 'possible_duplicate') {
          Alert.alert(
            'Possible duplicate',
            'A pending or completed transaction with the same type, amount, date, and account may already exist.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Save anyway', onPress: () => save(true) },
            ],
          );
        }
      });
    };
    if (duplicate) {
      Alert.alert(
        'Possible duplicate',
        'A pending or completed transaction with the same type, amount, date, and account may already exist.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Save anyway', onPress: () => save(true) },
        ],
      );
    } else {
      save();
    }
  };

  const renderPendingTransactions = () => {
    if (!snapshot) return null;
    const pendingList = pendingTransactionsData.pendingTransactions;
    const target = resolvePendingTransactionTarget(pendingList, routeItemId);
    const pendingItems = routeItemId && target ? [target] : pendingList;
    const targetWasRemoved = Boolean(routeItemId && !pendingTransactionsData.loading && !target);
    const smsPendingItems = pendingItems.filter((item) => item.source === 'sms');
    const emailPendingItems = pendingItems.filter((item) => item.source === 'email');

    const renderPendingItemCard = (item: (typeof pendingItems)[number]) => {
      const input = pendingTransactionInput(item);
      const duplicate =
        (homeData.data?.recentTransactions ?? snapshot.transactions).some(
          (transaction) =>
            transaction.type === input.type &&
            transaction.amountPaise === input.amountPaise &&
            transaction.localDate === input.localDate &&
            (!input.accountId || transaction.accountId === input.accountId),
        ) ||
        pendingList.some(
          (pending) =>
            pending.id !== item.id &&
            pending.type === input.type &&
            pending.amountPaise === input.amountPaise &&
            pending.localDate === input.localDate &&
            Boolean(input.accountId && pending.accountId === input.accountId),
        );
      const account = snapshot.accounts.find((candidate) => candidate.id === input.accountId);
      const category = input.categoryId
        ? snapshot.categories.find((candidate) => candidate.id === input.categoryId)
        : undefined;
      const isProcessing = processingPendingIds.has(item.id);
      return (
        <Card key={item.id} styles={styles}>
          <View style={styles.rowBetween}>
            <MoneyAmount
              amountPaise={item.amountPaise}
              hideAmounts={snapshot.hideAmounts}
              style={styles.sectionTitle}
            />
            <Text style={styles.smallMuted}>
              {formatDisplayDate(item.localDate)}
              {item.localTime ? ` · ${item.localTime}` : ''}
            </Text>
          </View>
          <Text style={styles.smallMuted}>
            {(() => {
              const sources = item.sources?.length ? item.sources : [item.source];
              const hasSms = sources.includes('sms');
              const hasEmail = sources.includes('email');
              if (hasSms && hasEmail) return 'SMS + Email';
              return hasSms ? 'SMS' : 'Email';
            })()}
          </Text>
          <Text style={styles.bodyText}>{item.merchant ?? labelForType(item.type)}</Text>
          <Text style={styles.smallMuted}>
            Suggested: {labelForType(item.type)} · {account?.name ?? 'Choose an account'} ·
            Confidence {item.confidence}%
            {item.maskedAccount ? ` · Account ${item.maskedAccount}` : ''}
            {item.referenceId ? ` · Ref ${item.referenceId}` : ''}
            {duplicate ? ' · Possible duplicate' : ''}
          </Text>
          <Text style={styles.smallMuted}>
            {category ? `${category.name} · ` : ''}
            {input.paymentMethod?.replace('_', ' ') ?? 'Choose payment method'}
          </Text>
          {item.confidence < 75 ? (
            <Text style={styles.smallMuted}>
              Low confidence — verify the details before confirming.
            </Text>
          ) : null}
          <View style={styles.loanActions}>
            <Button
              label="Accept"
              // This handler runs on user interaction; the ref prevents duplicate processing.
              // eslint-disable-next-line react-hooks/refs
              onPress={() => confirmPendingTransaction(item)}
              disabled={isProcessing}
              styles={styles}
              colors={colors}
            />
            <Button
              label="Edit"
              secondary
              onPress={() => editPendingTransaction(item)}
              disabled={isProcessing}
              styles={styles}
              colors={colors}
            />
            <Button
              label="Delete"
              secondary
              onPress={() =>
                runPendingTransactionAction(item.id, (db) => rejectPendingTransaction(db, item.id))
              }
              disabled={isProcessing}
              styles={styles}
              colors={colors}
            />
          </View>
        </Card>
      );
    };

    return (
      <View style={styles.flex}>
        <SmsPageHeader
          title="Pending Transactions"
          backLabel="Back to settings"
          styles={styles}
          colors={colors}
        />
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.bodyText}>
            Review detected transactions before they enter your ledger. Message bodies and
            attachments are not stored.
          </Text>
          {targetWasRemoved ? (
            <Text style={styles.smallMuted}>
              This pending transaction has already been reviewed or removed.
            </Text>
          ) : null}
          {pendingItems.length === 0 ? (
            <>
              <Text style={styles.smallMuted}>
                SMS status: {smsStatusMessage(snapshot.smsLastProcessingStatus)}
              </Text>
              <Text style={styles.smallMuted}>
                Email status:{' '}
                {!gmail || !gmail.state.account
                  ? 'Reconnect required'
                  : !gmail.detectionEnabled
                    ? 'Off (disabled)'
                    : gmail.state.status === 'reconnect_required'
                      ? 'Permission required'
                      : gmail.syncing
                        ? 'Syncing…'
                        : gmail.state.status === 'failed'
                          ? `Last sync failed${gmail.state.lastErrorCategory ? ` (${gmail.state.lastErrorCategory})` : ''}`
                          : gmail.state.lastSuccessfulAt
                            ? `Last synced ${new Date(gmail.state.lastSuccessfulAt).toLocaleString()}`
                            : 'Active (read-only)'}
              </Text>
              <EmptyState
                title={targetWasRemoved ? 'Review item unavailable' : 'No transactions to review'}
                body={
                  targetWasRemoved
                    ? 'It is no longer in the pending review queue.'
                    : 'New detected transactions will appear here for review.'
                }
              />
            </>
          ) : (
            <>
              <SectionHeading
                title={`SMS Transactions (${smsPendingItems.length})`}
                styles={styles}
              />
              <Text style={styles.smallMuted}>
                SMS status: {smsStatusMessage(snapshot.smsLastProcessingStatus)}
              </Text>
              {smsPendingItems.length === 0 ? (
                <Text style={styles.smallMuted}>No pending SMS transactions.</Text>
              ) : (
                smsPendingItems.map(renderPendingItemCard)
              )}

              <SectionHeading
                title={`Email Transactions (${emailPendingItems.length})`}
                styles={styles}
              />
              <Text style={styles.smallMuted}>
                Email status:{' '}
                {!gmail || !gmail.state.account
                  ? 'Reconnect required'
                  : !gmail.detectionEnabled
                    ? 'Off (disabled)'
                    : gmail.state.status === 'reconnect_required'
                      ? 'Permission required'
                      : gmail.syncing
                        ? 'Syncing…'
                        : gmail.state.status === 'failed'
                          ? `Last sync failed${gmail.state.lastErrorCategory ? ` (${gmail.state.lastErrorCategory})` : ''}`
                          : gmail.state.lastSuccessfulAt
                            ? `Last synced ${new Date(gmail.state.lastSuccessfulAt).toLocaleString()}`
                            : 'Active (read-only)'}
              </Text>
              {emailPendingItems.length === 0 ? (
                <Text style={styles.smallMuted}>No pending email transactions.</Text>
              ) : (
                emailPendingItems.map(renderPendingItemCard)
              )}
            </>
          )}
          {targetWasRemoved ? (
            <Button
              label="View all pending transactions"
              secondary
              onPress={navigation.showAllPendingTransactions}
              styles={styles}
              colors={colors}
            />
          ) : null}
        </ScrollView>
      </View>
    );
  };

  const addRecurring = () => {
    if (!snapshot) return;
    const expenseCategories = snapshot.categories.filter(
      (item) => item.kind === 'expense' && !item.isArchived,
    );
    const accounts = snapshot.accounts.filter(
      (item) => !item.isArchived && item.type !== 'credit_card',
    );
    openForm(
      'Add recurring reminder',
      [
        {
          key: 'type',
          label: 'Transaction type',
          options: [
            { label: 'Expense', value: 'expense' },
            { label: 'Income', value: 'income' },
          ],
        },
        { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'decimal-pad' },
        {
          key: 'categoryId',
          label: 'Category',
          options: snapshot.categories
            .filter((item) => !item.isArchived)
            .map((item) => ({
              label: `${item.name} (${item.kind})`,
              value: item.id,
              type: item.kind,
            })),
        },
        {
          key: 'accountId',
          label: 'Account',
          options: accounts.map((item) => ({ label: item.name, value: item.id })),
        },
        { key: 'paymentMethod', label: 'Payment method', options: PAYMENT_OPTIONS },
        {
          key: 'frequency',
          label: 'Frequency',
          options: ['daily', 'weekly', 'monthly', 'yearly'].map((value) => ({
            label: value,
            value,
          })),
        },
        {
          key: 'nextDueDate',
          label: 'Next due date (DD MMM YYYY)',
          placeholder: formatDisplayDate(currentDate),
        },
        { key: 'notes', label: 'Note (optional)', placeholder: 'Add a note' },
      ],
      async (values) => {
        const db = await openDatabase();
        if (!(await requestNotificationPermission())) {
          throw new Error('Allow notifications to set a recurring reminder');
        }
        await createRecurring(db, {
          type: values.type as 'income' | 'expense',
          amountPaise: parseRupeeInput(values.amount),
          categoryId: values.categoryId,
          accountId: values.accountId,
          paymentMethod: values.paymentMethod as PaymentMethod,
          frequency: values.frequency as RecurringFrequency,
          nextDueDate: values.nextDueDate ? parseDateInput(values.nextDueDate) : currentDate,
          notes: values.notes?.trim() || null,
        });
      },
      {
        submitLabel: 'Save reminder',
        initialValues: (() => {
          const recurringDefaults = getRecurringTransactionDefaults(accounts);
          return {
            type: 'expense',
            categoryId: expenseCategories[0]?.id ?? '',
            accountId: recurringDefaults.accountId,
            paymentMethod: recurringDefaults.paymentMethod,
            frequency: 'monthly',
            nextDueDate: formatDisplayDate(currentDate),
          };
        })(),
      },
    );
  };

  const editAccount = (account: Account) => {
    const predefined = account.institutionCode
      ? findPredefinedBankByCode(account.institutionCode)
      : undefined;
    const initialBankPreset =
      account.type === 'bank'
        ? predefined
          ? predefined.institutionCode
          : account.institutionCode
            ? '__CUSTOM__'
            : ''
        : '';

    return openForm(
      `Edit ${account.name}`,
      [
        { key: 'name', label: 'Account name' },
        ...(account.type === 'bank'
          ? [
              {
                key: 'bankPreset',
                label: 'Bank (optional)',
                options: bankPresetOptions,
              },
              {
                key: 'customInstitutionName',
                label: 'Bank / institution name',
                placeholder: 'e.g. Federal Bank',
                isVisible: (values: Record<string, string>) => values.bankPreset === '__CUSTOM__',
              },
            ]
          : []),
        ...(account.type === 'bank' || account.type === 'credit_card'
          ? [
              {
                key: 'lastFourDigits',
                label: 'Last 4 digits (optional)',
                placeholder: '1234',
                keyboardType: 'numeric' as const,
              },
            ]
          : []),
        { key: 'openingBalance', label: 'Opening balance (₹)', keyboardType: 'decimal-pad' },
        ...(account.type === 'credit_card'
          ? [
              {
                key: 'creditLimit',
                label: 'Credit limit (₹)',
                keyboardType: 'decimal-pad' as const,
              },
              {
                key: 'billingCycleClosingDay',
                label: 'Statement closing day (optional)',
                numericRange: { min: 1, max: 31, unitLabel: 'of month' },
              },
              {
                key: 'paymentDueDay',
                label: 'Payment due day (optional)',
                numericRange: { min: 1, max: 31, unitLabel: 'of month' },
              },
              {
                key: 'advanceReminderEnabled',
                label: 'Advance payment reminder',
                placeholder: 'Notify before the payment due day',
                isToggle: true,
              },
              {
                key: 'ccReminderDaysBefore',
                label: 'Days before due day',
                numericRange: { min: 1, max: 7, unitLabel: 'days before' },
                isVisible: (values: Record<string, string>) =>
                  values.advanceReminderEnabled === '1',
              },
              {
                key: 'dueDateReminderEnabled',
                label: 'Payment due-date reminder',
                placeholder: 'Notify on the actual payment due day',
                isToggle: true,
              },
            ]
          : []),
      ],
      async (values) => {
        const db = await openDatabase();
        const metadata = resolveAccountBankMetadata(account.type, values);
        const parseDay = (raw?: string) => {
          const trimmed = raw?.trim() ?? '';
          return trimmed ? Number(trimmed) : null;
        };
        const parseDaysBefore = (raw?: string) => {
          const trimmed = raw?.trim() ?? '';
          return trimmed ? Number(trimmed) : 3;
        };
        await updateAccount(db, account.id, {
          name: values.name,
          openingBalancePaise: parseRupeeInput(values.openingBalance, true),
          creditLimitPaise:
            account.type === 'credit_card'
              ? parseRupeeInput(values.creditLimit || '0', true)
              : null,
          institutionCode:
            account.type === 'bank' ? metadata.institutionCode : account.institutionCode,
          institutionName:
            account.type === 'bank' ? metadata.institutionName : account.institutionName,
          lastFourDigits: metadata.lastFourDigits,
          billingCycleClosingDay:
            account.type === 'credit_card' ? parseDay(values.billingCycleClosingDay) : null,
          paymentDueDay: account.type === 'credit_card' ? parseDay(values.paymentDueDay) : null,
          advanceReminderEnabled:
            account.type === 'credit_card' && values.advanceReminderEnabled === '1',
          reminderDaysBefore:
            account.type === 'credit_card' ? parseDaysBefore(values.ccReminderDaysBefore) : 3,
          dueDateReminderEnabled:
            account.type === 'credit_card' && values.dueDateReminderEnabled === '1',
        });
      },
      {
        submitLabel: 'Save account',
        initialValues: {
          name: account.name,
          bankPreset: initialBankPreset,
          customInstitutionName:
            initialBankPreset === '__CUSTOM__' ? (account.institutionName ?? '') : '',
          lastFourDigits: account.lastFourDigits ?? '',
          openingBalance: paiseToRupeeInput(account.openingBalancePaise),
          creditLimit:
            account.creditLimitPaise == null ? '' : paiseToRupeeInput(account.creditLimitPaise),
          billingCycleClosingDay:
            account.billingCycleClosingDay == null ? '' : String(account.billingCycleClosingDay),
          paymentDueDay: account.paymentDueDay == null ? '' : String(account.paymentDueDay),
          advanceReminderEnabled: account.advanceReminderEnabled ? '1' : '0',
          ccReminderDaysBefore: String(account.reminderDaysBefore),
          dueDateReminderEnabled: account.dueDateReminderEnabled ? '1' : '0',
        },
      },
    );
  };

  const editCategory = (category: Category) =>
    openForm(
      `Edit ${category.name}`,
      [
        { key: 'name', label: 'Category name' },
        { key: 'icon', label: 'Icon', options: ICON_IDS.map((value) => ({ label: value, value })) },
        {
          key: 'color',
          label: 'Color',
          options: CATEGORY_COLORS.map((value) => ({ label: value, value })),
        },
      ],
      async (values) => {
        const db = await openDatabase();
        await updateCategory(db, category.id, {
          name: values.name,
          icon: values.icon,
          color: values.color,
        });
      },
      {
        submitLabel: 'Save category',
        initialValues: { name: category.name, icon: category.icon, color: category.color },
      },
    );

  const confirmRecurring = (item: RecurringTransaction) => {
    Alert.alert(
      'Create this transaction?',
      `${item.type === 'expense' ? 'Expense' : 'Income'} of ${formatPaise(item.amountPaise, snapshot?.hideAmounts)} from ${item.nextDueDate}.`,
      [
        { text: 'Not now', style: 'cancel' },
        {
          text: 'Create transaction',
          onPress: () =>
            void dbAction((db) =>
              recordRecurringOccurrence(db, item.id, item.nextDueDate).then(() => undefined),
            ),
        },
      ],
    );
  };

  const addVaultCategory = useCallback(() => {
    openVaultForm(
      'Add vault category',
      [{ key: 'name', label: 'Category name', placeholder: 'Enter name' }],
      async (values) => {
        const db = await openDatabase();
        await insertVaultCategory(db, values.name);
        await refreshVaultData();
        await notifyDataChanged('vault');
      },
      {
        submitLabel: 'Add category',
        validate: (values) => {
          if (!values.name?.trim()) return 'Category name is required';
          if (isDefaultVaultCategory(values.name)) {
            return 'Category "Uncategorized" already exists as the default category';
          }
          return null;
        },
      },
    );
  }, [openVaultForm, refreshVaultData]);

  const editVaultCategory = useCallback(
    (category: VaultCategory) => {
      if (isDefaultVaultCategory(category.name)) return;
      openVaultForm(
        'Edit vault category',
        [{ key: 'name', label: 'Category name' }],
        async (values) => {
          const db = await openDatabase();
          await updateVaultCategory(db, category.id, values.name);
          await refreshVaultData();
          await notifyDataChanged('vault');
        },
        {
          submitLabel: 'Save category',
          initialValues: { name: category.name },
          validate: (values) => {
            if (!values.name?.trim()) return 'Category name is required';
            if (isDefaultVaultCategory(values.name)) {
              return 'Cannot rename category to "Uncategorized"';
            }
            return null;
          },
        },
      );
    },
    [openVaultForm, refreshVaultData],
  );

  const deleteVaultCategoryAction = useCallback(
    (category: VaultCategory) => {
      void dbAction(async (db) => {
        await deleteVaultCategory(db, category.id);
        await refreshVaultData();
        await notifyDataChanged('vault');
      });
    },
    [dbAction, refreshVaultData],
  );

  const addVaultItem = (type?: VaultItemType) => {
    const itemType = type ?? 'NOTE';
    const defaultCat = vaultCategories.find((c) => isDefaultVaultCategory(c.name));
    const defaultCatId = defaultCat?.id ?? '';
    const categoryOptions = vaultCategories.map((c) => ({ label: c.name, value: c.id }));

    if (itemType === 'NOTE') {
      openVaultForm(
        'Add Secure Note',
        [
          { key: 'title', label: 'Title', placeholder: 'Note title' },
          {
            key: 'categoryId',
            label: 'Category',
            options: categoryOptions,
          },
          { key: 'content', label: 'Content', placeholder: 'Secret notes…', multiline: true },
        ],
        async (values) => {
          const db = await openDatabase();
          await saveVaultItemWithFields(
            db,
            {
              type: 'NOTE',
              title: values.title,
              categoryId: values.categoryId || defaultCatId || null,
            },
            { content: values.content ?? '' },
          );
          await refreshVaultData();
          await notifyDataChanged('vault');
        },
        {
          submitLabel: 'Save Note',
          initialValues: { categoryId: defaultCatId },
          validate: (values) => (!values.title?.trim() ? 'Title is required' : null),
        },
      );
    } else if (itemType === 'PASSWORD') {
      openVaultForm(
        'Add Password',
        [
          { key: 'title', label: 'Account / Title', placeholder: 'e.g. Google, GitHub, WiFi' },
          {
            key: 'categoryId',
            label: 'Category',
            options: categoryOptions,
          },
          { key: 'username', label: 'Username / Email', placeholder: 'user@example.com' },
          { key: 'password', label: 'Password', placeholder: 'Password' },
          { key: 'url', label: 'Website / App URL (optional)', placeholder: 'https://' },
          {
            key: 'notes',
            label: 'Notes (optional)',
            placeholder: 'Additional info',
            multiline: true,
          },
        ],
        async (values) => {
          const db = await openDatabase();
          await saveVaultItemWithFields(
            db,
            {
              type: 'PASSWORD',
              title: values.title.trim(),
              categoryId: values.categoryId || defaultCatId || null,
            },
            {
              username: values.username?.trim() ?? '',
              password: values.password ?? '',
              url: values.url?.trim() ?? '',
              notes: values.notes?.trim() ?? '',
            },
          );
          await refreshVaultData();
          await notifyDataChanged('vault');
        },
        {
          submitLabel: 'Save Password',
          initialValues: {
            categoryId: defaultCatId,
            username: '',
            password: '',
            url: '',
            notes: '',
          },
          validate: (values) => {
            if (!values.title?.trim()) return 'Account / Title is required';
            if (!values.password?.trim()) return 'Password is required';
            return null;
          },
        },
      );
    } else if (itemType === 'BIRTHDAY') {
      openVaultForm(
        'Add Birthday',
        [
          { key: 'title', label: 'Person name', placeholder: 'e.g. John Doe' },
          {
            key: 'categoryId',
            label: 'Category',
            options: categoryOptions,
          },
          {
            key: 'birthDate',
            label: 'Date of Birth',
            placeholder: 'Select birthday',
            allowFuture: true,
          },
          {
            key: 'birthdayDayEnabled',
            label: 'Notify on birthday',
            isToggle: true,
          },
          {
            key: 'reminderEnabled',
            label: 'Advance birthday reminder',
            isToggle: true,
          },
          {
            key: 'reminderDaysBefore',
            label: 'Reminder days before',
            numericRange: { min: 1, max: 30, unitLabel: 'days before' },
          },
        ],
        async (values) => {
          const db = await openDatabase();
          const isReminderOn = values.reminderEnabled !== '0' && values.reminderEnabled !== 'false';
          const daysBefore = isReminderOn ? parseInt(values.reminderDaysBefore ?? '0', 10) : 1;
          if (isReminderOn) {
            validateBirthdayReminderDays(daysBefore);
          }
          let birthDateValue = values.birthDate?.trim() ?? '';
          try {
            birthDateValue = parseDateInput(birthDateValue);
          } catch {
            // Preserve entered value
          }
          await saveVaultItemWithFields(
            db,
            {
              type: 'BIRTHDAY',
              title: values.title.trim(),
              categoryId: values.categoryId || defaultCatId || null,
            },
            {
              birth_date: birthDateValue,
              reminder_enabled: isReminderOn ? '1' : '0',
              reminder_days_before: String(daysBefore),
              birthday_day_enabled:
                values.birthdayDayEnabled !== '0' && values.birthdayDayEnabled !== 'false'
                  ? '1'
                  : '0',
            },
          );
          await refreshVaultData();
          await notifyDataChanged('vault');
        },
        {
          submitLabel: 'Save Birthday',
          initialValues: {
            categoryId: defaultCatId,
            birthdayDayEnabled: '1',
            reminderEnabled: '0',
            reminderDaysBefore: '',
          },
          validate: (values) => {
            if (!values.title?.trim()) return 'Name is required';
            if (!values.birthDate?.trim()) return 'Date of birth is required';
            const isReminderOn =
              values.reminderEnabled !== '0' && values.reminderEnabled !== 'false';
            if (isReminderOn) {
              const rawDays = values.reminderDaysBefore?.trim() ?? '';
              const days = /^\d+$/.test(rawDays) ? Number(rawDays) : NaN;
              if (isNaN(days) || days < 1 || days > 30) {
                return 'Reminder days before must be between 1 and 30';
              }
            }
            return null;
          },
        },
      );
    } else if (itemType === 'REMINDER') {
      openVaultForm(
        'Add Reminder',
        [
          { key: 'title', label: 'Title', placeholder: 'e.g. Renew insurance' },
          {
            key: 'categoryId',
            label: 'Category',
            options: categoryOptions,
          },
          {
            key: 'reminderDate',
            label: 'Reminder date',
            placeholder: 'Select date',
            allowFuture: true,
          },
          {
            key: 'reminderTime',
            label: 'Reminder time',
            isTime: true,
          },
          { key: 'notes', label: 'Notes (optional)', multiline: true },
          {
            key: 'notificationEnabled',
            label: 'Enable reminder notification',
            isToggle: true,
          },
          {
            key: 'advanceNotificationEnabled',
            label: 'Advance notification',
            isToggle: true,
            isVisible: (values) => values.notificationEnabled === '1',
          },
          {
            key: 'advanceDays',
            label: 'Days before',
            numericRange: { min: 1, max: 30, unitLabel: 'days before' },
            isVisible: (values) =>
              values.notificationEnabled === '1' && values.advanceNotificationEnabled === '1',
          },
        ],
        async (values) => {
          const reminderDate = parseDateInput(values.reminderDate);
          if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(values.reminderTime?.trim() ?? '')) {
            throw new ValidationError('Enter reminder time as HH:mm');
          }
          await saveVaultItemWithFields(
            await openDatabase(),
            {
              type: 'REMINDER',
              title: 'Reminder',
              categoryId: values.categoryId || defaultCatId || null,
            },
            {
              reminder_title: values.title.trim(),
              notes: values.notes?.trim() ?? '',
              reminder_date: reminderDate,
              reminder_time: values.reminderTime.trim(),
              notification_enabled: values.notificationEnabled === '1' ? '1' : '0',
              advance_notification_enabled:
                values.notificationEnabled === '1' && values.advanceNotificationEnabled === '1'
                  ? '1'
                  : '0',
              advance_days:
                values.notificationEnabled === '1' && values.advanceNotificationEnabled === '1'
                  ? values.advanceDays.trim()
                  : '1',
              completed_at: '',
            },
          );
          await refreshVaultData();
          await notifyDataChanged('vault');
        },
        {
          submitLabel: 'Save Reminder',
          initialValues: {
            categoryId: defaultCatId,
            reminderDate: formatDisplayDate(currentDate),
            reminderTime: '09:00',
            notificationEnabled: '1',
            advanceNotificationEnabled: '0',
            advanceDays: '',
          },
          validate: (values) => {
            if (!values.title?.trim()) return 'Title is required';
            if (!values.reminderDate?.trim()) return 'Reminder date is required';
            if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(values.reminderTime?.trim() ?? '')) {
              return 'Enter reminder time as HH:mm';
            }
            if (
              values.notificationEnabled === '1' &&
              values.advanceNotificationEnabled === '1' &&
              (!/^\d+$/.test(values.advanceDays?.trim() ?? '') ||
                Number(values.advanceDays) < 1 ||
                Number(values.advanceDays) > 30)
            ) {
              return 'Advance reminder days must be between 1 and 30';
            }
            return null;
          },
        },
      );
    }
  };

  const editVaultItem = useCallback(
    (item: VaultItemWithDetails) => {
      const defaultCat = vaultCategories.find((c) => isDefaultVaultCategory(c.name));
      const defaultCatId = defaultCat?.id ?? '';
      const categoryOptions = vaultCategories.map((c) => ({ label: c.name, value: c.id }));
      const initialCategoryId = item.categoryId ?? defaultCatId;

      if (item.type === 'NOTE') {
        openVaultForm(
          'Edit Secure Note',
          [
            { key: 'title', label: 'Title' },
            {
              key: 'categoryId',
              label: 'Category',
              options: categoryOptions,
            },
            { key: 'content', label: 'Content', multiline: true },
          ],
          async (values) => {
            const db = await openDatabase();
            await saveVaultItemWithFields(
              db,
              {
                id: item.id,
                type: 'NOTE',
                title: values.title,
                categoryId: values.categoryId || defaultCatId || null,
              },
              { content: values.content ?? '' },
            );
            await refreshVaultData();
            await notifyDataChanged('vault');
          },
          {
            submitLabel: 'Save Note',
            initialValues: {
              title: item.title,
              categoryId: initialCategoryId,
              content: item.content ?? '',
            },
            validate: (values) => (!values.title?.trim() ? 'Title is required' : null),
          },
        );
      } else if (item.type === 'PASSWORD') {
        openVaultForm(
          'Edit Password',
          [
            { key: 'title', label: 'Account / Title' },
            {
              key: 'categoryId',
              label: 'Category',
              options: categoryOptions,
            },
            { key: 'username', label: 'Username / Email' },
            { key: 'password', label: 'Password' },
            { key: 'url', label: 'Website / App URL (optional)' },
            { key: 'notes', label: 'Notes (optional)', multiline: true },
          ],
          async (values) => {
            const db = await openDatabase();
            await saveVaultItemWithFields(
              db,
              {
                id: item.id,
                type: 'PASSWORD',
                title: values.title.trim(),
                categoryId: values.categoryId || defaultCatId || null,
              },
              {
                username: values.username?.trim() ?? '',
                password: values.password ?? '',
                url: values.url?.trim() ?? '',
                notes: values.notes?.trim() ?? '',
              },
            );
            await refreshVaultData();
            await notifyDataChanged('vault');
          },
          {
            submitLabel: 'Save Password',
            initialValues: {
              title: item.title,
              categoryId: initialCategoryId,
              username: item.username ?? '',
              password: item.password ?? '',
              url: item.url ?? '',
              notes: item.notes ?? '',
            },
            validate: (values) => {
              if (!values.title?.trim()) return 'Account / Title is required';
              if (!values.password?.trim()) return 'Password is required';
              return null;
            },
          },
        );
      } else if (item.type === 'BIRTHDAY') {
        openVaultForm(
          'Edit Birthday',
          [
            { key: 'title', label: 'Person name' },
            {
              key: 'categoryId',
              label: 'Category',
              options: categoryOptions,
            },
            {
              key: 'birthDate',
              label: 'Date of Birth',
              placeholder: 'Select birthday',
              allowFuture: true,
            },
            {
              key: 'birthdayDayEnabled',
              label: 'Notify on birthday',
              isToggle: true,
            },
            {
              key: 'reminderEnabled',
              label: 'Advance birthday reminder',
              isToggle: true,
            },
            {
              key: 'reminderDaysBefore',
              label: 'Reminder days before',
              numericRange: { min: 1, max: 30, unitLabel: 'days before' },
            },
          ],
          async (values) => {
            const db = await openDatabase();
            const isReminderOn =
              values.reminderEnabled !== '0' && values.reminderEnabled !== 'false';
            const daysBefore = isReminderOn
              ? parseInt(values.reminderDaysBefore ?? '0', 10)
              : item.reminderDaysBefore && item.reminderDaysBefore >= 1
                ? item.reminderDaysBefore
                : 1;
            if (isReminderOn) {
              validateBirthdayReminderDays(daysBefore);
            }
            let birthDateValue = values.birthDate?.trim() ?? '';
            try {
              birthDateValue = parseDateInput(birthDateValue);
            } catch {
              // Preserve entered value
            }
            await saveVaultItemWithFields(
              db,
              {
                id: item.id,
                type: 'BIRTHDAY',
                title: values.title.trim(),
                categoryId: values.categoryId || defaultCatId || null,
              },
              {
                birth_date: birthDateValue,
                reminder_enabled: isReminderOn ? '1' : '0',
                reminder_days_before: String(daysBefore),
                birthday_day_enabled:
                  values.birthdayDayEnabled !== '0' && values.birthdayDayEnabled !== 'false'
                    ? '1'
                    : '0',
              },
            );
            await refreshVaultData();
            await notifyDataChanged('vault');
          },
          {
            submitLabel: 'Save Birthday',
            initialValues: {
              title: item.title,
              categoryId: initialCategoryId,
              birthDate: item.birthDate
                ? (() => {
                    try {
                      return formatDisplayDate(parseDateInput(item.birthDate));
                    } catch {
                      return item.birthDate;
                    }
                  })()
                : '',
              reminderEnabled: item.reminderEnabled === false ? '0' : '1',
              birthdayDayEnabled: item.birthdayDayEnabled ? '1' : '0',
              reminderDaysBefore:
                item.reminderDaysBefore && item.reminderDaysBefore >= 1
                  ? String(item.reminderDaysBefore)
                  : '',
            },
            validate: (values) => {
              if (!values.title?.trim()) return 'Name is required';
              if (!values.birthDate?.trim()) return 'Date of birth is required';
              const isReminderOn =
                values.reminderEnabled !== '0' && values.reminderEnabled !== 'false';
              if (isReminderOn) {
                const rawDays = values.reminderDaysBefore?.trim() ?? '';
                const days = /^\d+$/.test(rawDays) ? Number(rawDays) : NaN;
                if (isNaN(days) || days < 1 || days > 30) {
                  return 'Reminder days before must be between 1 and 30';
                }
              }
              return null;
            },
          },
        );
      } else if (item.type === 'REMINDER') {
        openVaultForm(
          'Edit Reminder',
          [
            { key: 'title', label: 'Title' },
            {
              key: 'categoryId',
              label: 'Category',
              options: categoryOptions,
            },
            {
              key: 'reminderDate',
              label: 'Reminder date',
              allowFuture: true,
            },
            { key: 'reminderTime', label: 'Reminder time', isTime: true },
            { key: 'notes', label: 'Notes (optional)', multiline: true },
            {
              key: 'notificationEnabled',
              label: 'Enable reminder notification',
              isToggle: true,
            },
            {
              key: 'advanceNotificationEnabled',
              label: 'Advance notification',
              isToggle: true,
              isVisible: (values) => values.notificationEnabled === '1',
            },
            {
              key: 'advanceDays',
              label: 'Days before',
              numericRange: { min: 1, max: 30, unitLabel: 'days before' },
              isVisible: (values) =>
                values.notificationEnabled === '1' && values.advanceNotificationEnabled === '1',
            },
          ],
          async (values) => {
            if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(values.reminderTime?.trim() ?? '')) {
              throw new ValidationError('Enter reminder time as HH:mm');
            }
            await saveVaultItemWithFields(
              await openDatabase(),
              {
                id: item.id,
                type: 'REMINDER',
                title: 'Reminder',
                categoryId: values.categoryId || defaultCatId || null,
              },
              {
                reminder_title: values.title.trim(),
                notes: values.notes?.trim() ?? '',
                reminder_date: parseDateInput(values.reminderDate),
                reminder_time: values.reminderTime.trim(),
                notification_enabled: values.notificationEnabled === '1' ? '1' : '0',
                advance_notification_enabled:
                  values.notificationEnabled === '1' && values.advanceNotificationEnabled === '1'
                    ? '1'
                    : '0',
                advance_days:
                  values.notificationEnabled === '1' && values.advanceNotificationEnabled === '1'
                    ? values.advanceDays.trim()
                    : String(item.advanceDays ?? 1),
                completed_at: item.completedAt ?? '',
              },
            );
            await refreshVaultData();
            await notifyDataChanged('vault');
          },
          {
            submitLabel: 'Save Reminder',
            initialValues: {
              title: item.title,
              categoryId: initialCategoryId,
              reminderDate: item.reminderDate ? formatDisplayDate(item.reminderDate) : '',
              reminderTime: item.reminderTime ?? '09:00',
              notes: item.notes ?? '',
              notificationEnabled: item.notificationEnabled === false ? '0' : '1',
              advanceNotificationEnabled: item.advanceNotificationEnabled ? '1' : '0',
              advanceDays: item.advanceDays ? String(item.advanceDays) : '',
            },
            validate: (values) => {
              if (!values.title?.trim()) return 'Title is required';
              if (!values.reminderDate?.trim()) return 'Reminder date is required';
              if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(values.reminderTime?.trim() ?? '')) {
                return 'Enter reminder time as HH:mm';
              }
              if (
                values.notificationEnabled === '1' &&
                values.advanceNotificationEnabled === '1' &&
                (!/^\d+$/.test(values.advanceDays?.trim() ?? '') ||
                  Number(values.advanceDays) < 1 ||
                  Number(values.advanceDays) > 30)
              ) {
                return 'Advance reminder days must be between 1 and 30';
              }
              return null;
            },
          },
        );
      }
    },
    [openVaultForm, refreshVaultData, vaultCategories],
  );

  const deleteVaultItem = useCallback(
    (item: VaultItemWithDetails) => {
      void dbAction(async (db) => {
        await deleteVaultItemCompletely(db, item.id);
        await refreshVaultData();
        await notifyDataChanged('vault');
      });
    },
    [dbAction, refreshVaultData],
  );

  const completeReminder = useCallback(
    (item: VaultItemWithDetails) => {
      void dbAction(async (db) => {
        await saveVaultItemWithFields(
          db,
          {
            id: item.id,
            type: 'REMINDER',
            title: 'Reminder',
            categoryId: item.categoryId,
          },
          {
            reminder_title: item.title,
            notes: item.notes ?? '',
            reminder_date: item.reminderDate ?? '',
            reminder_time: item.reminderTime ?? '',
            notification_enabled: item.notificationEnabled === false ? '0' : '1',
            advance_notification_enabled: item.advanceNotificationEnabled ? '1' : '0',
            advance_days: String(item.advanceDays ?? 1),
            completed_at: new Date().toISOString(),
          },
        );
        await refreshVaultData();
        await notifyDataChanged('vault');
      });
    },
    [dbAction, refreshVaultData],
  );

  const rescheduleReminder = (item: VaultItemWithDetails) => {
    const presets = [
      { label: 'Tomorrow', days: 1 },
      { label: 'In 3 days', days: 3 },
      { label: 'Next week', days: 7 },
    ];
    openVaultForm(
      'Reschedule Reminder',
      [
        {
          key: 'preset',
          label: 'Quick choice',
          options: [
            ...presets.map((preset) => ({ label: preset.label, value: String(preset.days) })),
            { label: 'Custom', value: 'custom' },
          ],
        },
        {
          key: 'reminderDate',
          label: 'Reminder date',
          allowFuture: true,
          isVisible: (values) => values.preset === 'custom',
        },
        { key: 'reminderTime', label: 'Reminder time', isTime: true },
      ],
      async (values) => {
        const selected = values.preset;
        const date =
          selected === 'custom'
            ? parseDateInput(values.reminderDate)
            : addDays(currentDate, Number(selected));
        if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(values.reminderTime?.trim() ?? '')) {
          throw new ValidationError('Enter reminder time as HH:mm');
        }
        await saveVaultItemWithFields(
          await openDatabase(),
          {
            id: item.id,
            type: 'REMINDER',
            title: 'Reminder',
            categoryId: item.categoryId,
          },
          {
            reminder_title: item.title,
            notes: item.notes ?? '',
            reminder_date: date,
            reminder_time: values.reminderTime.trim(),
            notification_enabled: item.notificationEnabled === false ? '0' : '1',
            advance_notification_enabled: item.advanceNotificationEnabled ? '1' : '0',
            advance_days: String(item.advanceDays ?? 1),
            completed_at: '',
          },
        );
        await refreshVaultData();
        await notifyDataChanged('vault');
      },
      {
        submitLabel: 'Reschedule',
        initialValues: {
          preset: '1',
          reminderDate: item.reminderDate ? formatDisplayDate(item.reminderDate) : '',
          reminderTime: item.reminderTime ?? '09:00',
        },
      },
    );
  };

  const startTransactionFormRef = useRef(startTransactionForm);
  useEffect(() => {
    startTransactionFormRef.current = startTransactionForm;
  });

  useEffect(() => {
    if (!store || !inTabNavigator || !isFocused) return;
    store.registerAddTransaction(() => {
      void startTransactionFormRef.current();
    });
  }, [inTabNavigator, isFocused, store]);

  useEffect(() => {
    if (!store || !inTabNavigator) return;
    if (tab === 'investments' && isFocused) {
      store.setNestedInvestment(nestedInvestment);
    } else if (isFocused) {
      store.setNestedInvestment(false);
    }
  }, [inTabNavigator, isFocused, nestedInvestment, store, tab]);

  if (locked) {
    return (
      <View
        style={[
          styles.centered,
          !inTabNavigator && {
            paddingTop: insets.top + 28,
            paddingBottom: insets.bottom + 28,
            paddingLeft: insets.left + 28,
            paddingRight: insets.right + 28,
          },
        ]}
      >
        <View
          style={{
            width: 84,
            height: 84,
            borderRadius: 28,
            backgroundColor: colors.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 4,
          }}
        >
          <MaterialCommunityIcons name="shield-lock-outline" size={44} color={colors.accent} />
        </View>
        <Text style={styles.title}>Khisafe is locked</Text>
        <Text style={styles.muted}>Authenticate to see your financial information.</Text>
        <Button label="Unlock" onPress={() => void unlock()} styles={styles} colors={colors} />
      </View>
    );
  }

  if (
    (tab === 'investments' || showRdPending || showInvestmentActivity) &&
    investmentsData.error &&
    investmentsData.data === null
  ) {
    return (
      <View
        style={[
          styles.centered,
          !inTabNavigator && {
            paddingTop: insets.top + 28,
            paddingBottom: insets.bottom + 28,
            paddingLeft: insets.left + 28,
            paddingRight: insets.right + 28,
          },
        ]}
      >
        <Text style={styles.title}>Could not load investments</Text>
        <Text style={styles.errorText}>{investmentsData.error}</Text>
        <Button
          label="Retry"
          onPress={() => {
            void investmentsData.refresh();
          }}
          styles={styles}
          colors={colors}
        />
      </View>
    );
  }

  const safeAreaInsetsStyle = !inTabNavigator
    ? {
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }
    : undefined;

  if (shouldBlockForLoading(busy, snapshot !== null)) {
    return (
      <View
        style={[
          styles.centered,
          !inTabNavigator && {
            paddingTop: insets.top + 28,
            paddingBottom: insets.bottom + 28,
            paddingLeft: insets.left + 28,
            paddingRight: insets.right + 28,
          },
        ]}
        accessibilityLabel="Loading Khisafe"
        accessibilityState={{ busy: true }}
      >
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={styles.muted}>Preparing Khisafe...</Text>
      </View>
    );
  }

  if (snapshot !== null && widgetAddScreen && isWidgetAddRoute && !form) {
    const showHomeLoading = pathname === '/';

    const detailRoutes = [
      { condition: isWidgetAddRoute, title: 'Add transaction' },
      { condition: showTransactions, title: 'Transactions' },
      { condition: showAccountDetails, title: 'Account Details' },
      { condition: showLoansDetails, title: 'Loan Details' },
      { condition: showPendingTransactions, title: 'Pending Transactions' },
      { condition: showRecurringReminders, title: 'Recurring Reminders' },
      { condition: showRdPending, title: 'Pending installments' },
      { condition: showInvestmentActivity, title: 'Recent Activity' },
    ];

    const detailTitle = detailRoutes.find(({ condition }) => condition)?.title;
    const isDetailPage = detailRoutes.some(({ condition }) => condition);
    const tabTitles: Record<string, string> = {
      reports: 'Reports',
      loans: 'Loans',
      investments: 'Investments',
      settings: 'Settings',
    };

    const title = detailTitle ?? tabTitles[tab] ?? tabTitles.settings;
    const tabEyebrows: Record<string, string> = {
      reports: 'INSIGHTS',
      loans: 'LENDING & BORROWING',
      investments: 'WEALTH & GROWTH',
    };

    const eyebrow = tabEyebrows[tab] ?? 'PREFERENCES';
    return (
      <View style={[styles.appRoot, safeAreaInsetsStyle]}>
        {showHomeLoading ? (
          <HomeLoading styles={styles} colors={colors} />
        ) : (
          <View
            style={styles.flex}
            accessibilityLabel={`Loading ${title}`}
            accessibilityState={{ busy: true }}
          >
            {isDetailPage ? (
              isWidgetAddRoute ||
              showTransactions ||
              showAccountDetails ||
              showLoansDetails ||
              showRecurringReminders ? (
                <View style={styles.transactionHeader}>
                  <Pressable
                    style={styles.headerIcon}
                    onPress={isWidgetAddRoute ? navigation.closeWidgetAdd : navigation.goBack}
                    accessibilityLabel="Back"
                  >
                    <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
                  </Pressable>
                  <Text style={styles.pageTitle}>{title}</Text>
                  {isWidgetAddRoute ? (
                    <View style={styles.headerIconSpacer} />
                  ) : (
                    <Pressable style={styles.headerIcon} disabled accessibilityLabel="Add">
                      <MaterialCommunityIcons name="plus" size={24} color={colors.accent} />
                    </Pressable>
                  )}
                </View>
              ) : (
                <SmsPageHeader
                  title={title}
                  backLabel={showPendingTransactions ? 'Back to settings' : 'Back to investments'}
                  styles={styles}
                  colors={colors}
                />
              )
            ) : null}
            <ScrollView contentContainerStyle={styles.content}>
              {!isDetailPage && !(tab === 'investments' && nestedInvestment) && (
                <View style={styles.header}>
                  <View>
                    <Text style={styles.eyebrow}>{eyebrow}</Text>
                    <Text style={styles.pageTitle}>{title}</Text>
                  </View>
                </View>
              )}
              {snapshot === null &&
                [0, 1, 2].map((item) => (
                  <View key={item} style={styles.card}>
                    <View
                      style={{
                        backgroundColor: colors.surfaceAlt,
                        borderRadius: 6,
                        width: '75%',
                        height: 16,
                      }}
                    />
                    <View
                      style={{
                        backgroundColor: colors.surfaceAlt,
                        borderRadius: 6,
                        width: '50%',
                        height: 12,
                        marginTop: 10,
                      }}
                    />
                  </View>
                ))}
            </ScrollView>
          </View>
        )}
        {!inTabNavigator && !isDetailPage && (
          <BottomNavigation
            navigation={navigation}
            styles={styles}
            onAdd={() => startTransactionForm()}
            disabled
          />
        )}
      </View>
    );
  }

  if (!snapshot) {
    return (
      <View
        style={[
          styles.centered,
          !inTabNavigator && {
            paddingTop: insets.top + 28,
            paddingBottom: insets.bottom + 28,
            paddingLeft: insets.left + 28,
            paddingRight: insets.right + 28,
          },
        ]}
      >
        <Text style={styles.title}>Could not open your data</Text>
        <Text style={styles.errorText}>{error ?? 'Please try again.'}</Text>
        <Button label="Retry" onPress={() => void refresh()} styles={styles} colors={colors} />
      </View>
    );
  }

  if (
    shouldShowBankOnboarding({
      locked,
      busy,
      snapshot,
      widgetAddScreen,
      isWidgetAddRoute,
    })
  ) {
    return (
      <BankOnboardingScreen
        colors={colors}
        styles={styles}
        insets={insets}
        inTabNavigator={inTabNavigator}
        openDatabase={openDatabase}
        onComplete={async () => {
          await refresh({ throwOnError: true });
        }}
      />
    );
  }
  if (
    shouldShowCreditCardOnboarding({
      locked,
      busy,
      snapshot,
      widgetAddScreen,
      isWidgetAddRoute,
    })
  ) {
    return (
      <CreditCardOnboardingScreen
        colors={colors}
        styles={styles}
        insets={insets}
        inTabNavigator={inTabNavigator}
        openDatabase={openDatabase}
        onComplete={async () => {
          await refresh({ throwOnError: true });
        }}
      />
    );
  }

  const renderTransactionList = (
    items: LedgerTransaction[],
    compact = false,
    scopedAccountId?: string,
  ) => (
    <View>
      {items.length === 0 ? (
        <EmptyState title="No transactions yet" body="Your income and spending will appear here." />
      ) : (
        items.map((item) => {
          const category = item.categoryId ? categoryMap.get(item.categoryId) : undefined;
          const loanDirection = item.loanId ? loanDirectionMap.get(item.loanId) : undefined;
          const scopedDirection = scopedAccountId
            ? formatAccountTransactionDirection(item, scopedAccountId, accountMap)
            : { label: null };
          const sign =
            scopedDirection.signOverride ?? transactionDisplaySign(item.type, loanDirection);
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${labelForType(item.type)}, ${formatPaise(item.amountPaise, snapshot.hideAmounts)}. Tap to edit.`}
              style={({ pressed }) => [
                styles.transactionRow,
                compact && styles.compactRow,
                pressed && { opacity: 0.78 },
              ]}
              onPress={() => {
                if (
                  item.type === 'loan_given' ||
                  item.type === 'loan_received' ||
                  item.type === 'loan_repayment'
                ) {
                  Alert.alert(
                    'Loan record',
                    'Manage loan records and repayments from the Loans tab.',
                  );
                } else {
                  startTransactionForm(item);
                }
              }}
            >
              <View
                style={[styles.categoryDot, { backgroundColor: category?.color ?? colors.accent }]}
              >
                <MaterialCommunityIcons
                  name={iconForCategory(category?.icon)}
                  size={18}
                  color="#FFFFFF"
                />
              </View>
              <View style={styles.transactionDescription}>
                <Text numberOfLines={1} style={styles.rowTitle}>
                  {scopedDirection.label ??
                    category?.name ??
                    item.merchant ??
                    labelForType(item.type)}
                </Text>
                <Text numberOfLines={1} style={styles.smallMuted}>
                  {formatDisplayDate(item.localDate)} ·{' '}
                  {transactionAccountDisplay(item, accountMap)}
                  {item.localTime ? ` · ${item.localTime}` : ''}
                  {item.merchant && item.merchant !== category?.name ? ` · ${item.merchant}` : ''}
                  {item.note ? ` · ${item.note}` : ''}
                </Text>
              </View>
              <MoneyAmount
                amountPaise={item.amountPaise}
                hideAmounts={snapshot.hideAmounts}
                prefix={sign === '-' ? '−' : sign}
                style={[
                  styles.amount,
                  sign === '+' && styles.positive,
                  sign === '-' && styles.negative,
                ]}
              />
              {item.type !== 'loan_given' &&
                item.type !== 'loan_received' &&
                item.type !== 'loan_repayment' && (
                  <Pressable
                    style={styles.iconButton}
                    accessibilityRole="button"
                    accessibilityLabel="Delete transaction"
                    onPress={(event) => {
                      event.stopPropagation();
                      Alert.alert(
                        'Delete transaction?',
                        'This cannot be undone. Linked refunds and loan records are protected.',
                        [
                          { text: 'Cancel', style: 'cancel' },
                          {
                            text: 'Delete',
                            style: 'destructive',
                            onPress: () => void dbAction((db) => deleteTransaction(db, item.id)),
                          },
                        ],
                      );
                    }}
                  >
                    <MaterialCommunityIcons name="delete-outline" size={18} color={colors.muted} />
                  </Pressable>
                )}
            </Pressable>
          );
        })
      )}
    </View>
  );

  const renderLoans = () => {
    const activeLoans = loansData.data?.loans ?? snapshot.loans;
    const activeRepayments = loansData.data?.repayments ?? snapshot.repayments;
    const activeLoanActivities = loansData.data?.loanActivities ?? [];
    const activeEmiSchedules = loansData.data?.emiSchedules ?? [];
    const activeEmiEntries = loansData.data?.emiEntries ?? [];
    const renderLoanGroup = (direction: Loan['direction'] | 'settled', title: string) => {
      const loans = sortLoansByLatestActivity(
        activeLoans.filter((item) => {
          return direction === 'settled'
            ? item.isSettled
            : item.direction === direction && !item.isSettled;
        }),
        activeRepayments,
        activeLoanActivities,
      );
      const shownLoans = showLoansDetails || direction === 'settled' ? loans : loans.slice(0, 3);

      let loansEmptyTitle: string, loansEmptyBody: string;
      switch (direction) {
        case 'settled':
          loansEmptyTitle = 'No settled loans';
          loansEmptyBody = 'Fully repaid loans will appear here.';
          break;
        case 'lent':
          loansEmptyTitle = 'No lent loans';
          loansEmptyBody = 'Add a loan to track repayments and outstanding balances.';
          break;
        case 'borrowed':
          loansEmptyTitle = 'No borrowed loans';
          loansEmptyBody = 'Add a loan to track repayments and outstanding balances.';
          break;
      }

      return (
        <Card styles={styles} style={styles.loanSectionCard}>
          <SectionHeading
            title={title}
            divider
            compact
            actionLabel={
              !showLoansDetails && direction !== 'settled' && loans.length > 3
                ? 'See all'
                : undefined
            }
            onAction={() => navigateToLoansDetails(direction)}
            onAdd={
              direction === 'lent' || direction === 'borrowed'
                ? () => addLoan(direction)
                : undefined
            }
            addAccessibilityLabel={
              direction === 'lent'
                ? 'Add Money Lent'
                : direction === 'borrowed'
                  ? 'Add Money Borrowed'
                  : undefined
            }
            styles={styles}
          />
          {loans.length === 0 ? (
            <EmptyState title={loansEmptyTitle} body={loansEmptyBody} />
          ) : (
            shownLoans.map((loan, loanIndex) => {
              const repayments = activeRepayments.filter((item) => item.loanId === loan.id);
              const repaymentsWithBalance = repaymentsWithRemainingBalance(loan, repayments);
              const outstanding = loanOutstanding(loan, repayments);
              const addedAmountTransactions = activeLoanActivities.filter(
                (activity) => activity.loanId === loan.id,
              );
              const emiSchedule = activeEmiSchedules.find(
                (schedule) => schedule.loanId === loan.id && schedule.isActive,
              );
              const emiEntries = activeEmiEntries.filter((entry) => entry.loanId === loan.id);
              const missedEntries = emiEntries.filter((entry) => entry.isConsolidated);
              const overdue = loan.dueDate && loan.dueDate < currentDate && outstanding > 0;
              const settled = loan.isSettled;
              const historyExpanded = expandedRepaymentLoans.has(loan.id);
              const additionalExpanded = expandedAdditionalLoans.has(loan.id);
              const shownAdditional = visibleLoanHistory(
                addedAmountTransactions,
                additionalExpanded,
              );
              const shownRepayments = visibleLoanHistory(repaymentsWithBalance, historyExpanded);
              const settledAmount = repayments.reduce(
                (total, repayment) => total + repayment.amountPaise,
                0,
              );
              return (
                <View
                  key={loan.id}
                  style={[styles.loanCard, loanIndex === 0 ? { borderTopWidth: 0 } : null]}
                >
                  <View style={styles.rowBetween}>
                    <View>
                      <Text style={styles.rowTitle}>{loan.personName}</Text>
                      {direction === 'settled' ? (
                        <Text style={styles.smallMuted}>
                          {loan.direction === 'lent' ? 'Loaned' : 'Borrowed'}
                        </Text>
                      ) : null}
                      <Text style={styles.smallMuted}>
                        Started {formatDisplayDate(loan.localDate)}
                        {loan.dueDate ? ` · Due ${formatDisplayDate(loan.dueDate)}` : ''}
                      </Text>
                      {emiSchedule ? (
                        <Text style={styles.smallMuted}>
                          EMI{' '}
                          {formatPaise(
                            Math.min(emiSchedule.amountPaise, outstanding),
                            snapshot.hideAmounts,
                          )}{' '}
                          · Monthly · Next {formatDisplayDate(emiSchedule.nextDueDate)}
                        </Text>
                      ) : null}
                    </View>
                    <Text
                      style={[
                        styles.statusTag,
                        settled
                          ? styles.settledTag
                          : overdue
                            ? styles.overdueTag
                            : styles.activeTag,
                      ]}
                    >
                      {settled ? 'Settled' : overdue ? 'Overdue' : 'Active'}
                    </Text>
                  </View>
                  <View style={styles.rowBetween}>
                    <View>
                      <Text style={styles.smallMuted}>
                        {settled ? 'Original amount' : 'Outstanding'}
                      </Text>
                      <MoneyAmount
                        amountPaise={settled ? loan.principalPaise : outstanding}
                        hideAmounts={snapshot.hideAmounts}
                        align="start"
                        style={styles.loanAmount}
                      />
                    </View>
                    <View style={styles.loanActions}>
                      <Button
                        compact
                        secondary
                        label="+ Add Amount"
                        onPress={() => addLoanAmountForm(loan)}
                        styles={styles}
                        colors={colors}
                      />
                      <Button
                        compact
                        secondary
                        label="Edit"
                        onPress={() => editLoanForm(loan)}
                        styles={styles}
                        colors={colors}
                      />
                      {outstanding > 0 && !loan.isSettled && (
                        <Button
                          small
                          label="Repayment"
                          onPress={() => addRepaymentForm(loan)}
                          styles={styles}
                          colors={colors}
                        />
                      )}
                      {settled && (
                        <Button
                          small
                          secondary
                          label="Reopen"
                          onPress={() => void dbAction((db) => setLoanSettled(db, loan.id, false))}
                          styles={styles}
                          colors={colors}
                        />
                      )}
                    </View>
                  </View>
                  {settled ? (
                    <Text style={styles.smallMuted}>
                      Settled amount: {formatPaise(settledAmount, snapshot.hideAmounts)}
                    </Text>
                  ) : null}
                  {loan.notes ? <Text style={styles.smallMuted}>{loan.notes}</Text> : null}
                  {emiSchedule ? (
                    <Text style={styles.smallMuted}>
                      Due-date notification: {emiSchedule.onDayNotification ? 'On' : 'Off'} ·
                      Advance reminder:{' '}
                      {emiSchedule.advanceNotification
                        ? `${emiSchedule.advanceDays} day${emiSchedule.advanceDays === 1 ? '' : 's'} before`
                        : 'Off'}
                    </Text>
                  ) : null}
                  {missedEntries.length > 0 ? (
                    <Text style={styles.smallMuted}>
                      Consolidated missed EMI:{' '}
                      {formatPaise(
                        missedEntries.reduce((total, entry) => total + entry.amountPaise, 0),
                        snapshot.hideAmounts,
                      )}{' '}
                      across{' '}
                      {missedEntries.reduce((total, entry) => total + entry.instalmentCount, 0)}{' '}
                      instalments
                    </Text>
                  ) : null}
                  {!showLoansDetails &&
                  (repayments.length > 0 || addedAmountTransactions.length > 0) ? (
                    <Pressable
                      style={styles.cancelButton}
                      accessibilityRole="button"
                      onPress={() => navigateToLoansDetails(direction)}
                    >
                      <Text style={styles.cancelText}>View history</Text>
                    </Pressable>
                  ) : null}
                  {showLoansDetails && addedAmountTransactions.length > 0 ? (
                    <View style={styles.repaymentHistory}>
                      <Text style={styles.formLabel}>
                        {loan.direction === 'borrowed'
                          ? 'Additional borrowed history'
                          : 'Additional amount history'}
                      </Text>
                      {shownAdditional.map((transaction) => (
                        <View key={transaction.id} style={styles.repaymentRow}>
                          <View style={styles.transactionDescription}>
                            <Text style={styles.rowTitle}>
                              {formatDisplayDate(transaction.localDate)}
                            </Text>
                            <Text style={styles.smallMuted}>
                              {transaction.note?.replace(/^Additional amount:?\s*/, '') ||
                                accountMap.get(transaction.accountId ?? '')?.name ||
                                'Additional amount'}
                            </Text>
                          </View>
                          <MoneyAmount
                            amountPaise={transaction.amountPaise}
                            hideAmounts={snapshot.hideAmounts}
                            style={styles.amount}
                          />
                        </View>
                      ))}
                      {addedAmountTransactions.length > 2 ? (
                        <Pressable
                          style={styles.cancelButton}
                          onPress={() =>
                            setExpandedAdditionalLoans((current) => {
                              const next = new Set(current);
                              if (next.has(loan.id)) next.delete(loan.id);
                              else next.add(loan.id);
                              return next;
                            })
                          }
                          accessibilityRole="button"
                        >
                          <Text style={styles.cancelText}>
                            {additionalExpanded ? 'Show less' : 'See All'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                  {showLoansDetails && repayments.length > 0 && (
                    <View style={styles.repaymentHistory}>
                      <Text style={styles.formLabel}>Repayment history</Text>
                      {shownRepayments.map((repayment) => (
                        <View key={repayment.id} style={styles.repaymentRow}>
                          <View style={styles.transactionDescription}>
                            <Text style={styles.rowTitle}>
                              {formatDisplayDate(repayment.localDate)}
                            </Text>
                            <Text style={styles.smallMuted}>
                              {repayment.note ||
                                (repayment.accountId
                                  ? accountMap.get(repayment.accountId)?.name
                                  : undefined) ||
                                'Repayment account'}
                            </Text>
                            <Text style={styles.smallMuted}>
                              Remaining balance:{' '}
                              {formatPaise(repayment.remainingBalancePaise, snapshot.hideAmounts)}
                            </Text>
                          </View>
                          <MoneyAmount
                            amountPaise={repayment.amountPaise}
                            hideAmounts={snapshot.hideAmounts}
                            style={styles.amount}
                          />
                          <Pressable
                            style={styles.iconButton}
                            accessibilityLabel="Delete repayment"
                            onPress={() =>
                              Alert.alert(
                                'Delete repayment?',
                                'The outstanding loan balance will be recalculated.',
                                [
                                  { text: 'Cancel', style: 'cancel' },
                                  {
                                    text: 'Delete',
                                    style: 'destructive',
                                    onPress: () =>
                                      void dbAction((db) => deleteRepayment(db, repayment.id)),
                                  },
                                ],
                              )
                            }
                          >
                            <MaterialCommunityIcons
                              name="delete-outline"
                              size={19}
                              color={colors.danger}
                            />
                          </Pressable>
                        </View>
                      ))}
                      {repaymentsWithBalance.length > 2 ? (
                        <Pressable
                          style={styles.cancelButton}
                          onPress={() =>
                            setExpandedRepaymentLoans((current) => {
                              const next = new Set(current);
                              if (next.has(loan.id)) next.delete(loan.id);
                              else next.add(loan.id);
                              return next;
                            })
                          }
                          accessibilityRole="button"
                        >
                          <Text style={styles.cancelText}>
                            {historyExpanded ? 'Show less' : 'See All'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  )}
                  <Pressable
                    style={styles.loanDelete}
                    onPress={() =>
                      Alert.alert(
                        'Delete loan?',
                        'Loans with repayment or EMI history cannot be deleted.',
                        [
                          { text: 'Cancel', style: 'cancel' },
                          {
                            text: 'Delete',
                            style: 'destructive',
                            onPress: () => void dbAction((db) => deleteLoan(db, loan.id)),
                          },
                        ],
                      )
                    }
                    accessibilityRole="button"
                  >
                    <Text style={styles.smallMuted}>Delete loan</Text>
                  </Pressable>
                </View>
              );
            })
          )}
        </Card>
      );
    };

    const loansDetailsTitle =
      redirectionPath === 'lent'
        ? 'Money lent'
        : redirectionPath === 'borrowed'
          ? 'Money borrowed'
          : 'Settled';
    return (
      <View style={styles.flex}>
        {showLoansDetails ? (
          <View style={styles.transactionHeader}>
            <Pressable
              style={styles.headerIcon}
              onPress={navigation.goBack}
              accessibilityLabel="Back"
            >
              <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
            </Pressable>
            <Text style={styles.pageTitle}>{loansDetailsTitle}</Text>
            <HeaderActions
              styles={styles}
              colors={colors}
              onOpenVault={navigation.openVault}
              onOpenSettings={() => navigation.openSettings('finance')}
            />
          </View>
        ) : null}
        <ScrollView contentContainerStyle={styles.content}>
          {!showLoansDetails ? (
            <>
              <View style={styles.header}>
                <View>
                  <Text style={styles.eyebrow}>LENDING & BORROWING</Text>
                  <Text style={styles.pageTitle}>Loans</Text>
                </View>
                <HeaderActions
                  styles={styles}
                  colors={colors}
                  onOpenVault={navigation.openVault}
                  onOpenSettings={() => navigation.openSettings('finance')}
                />
              </View>
              <View style={styles.metricGrid}>
                <MetricCard
                  title="Money lent"
                  amountPaise={lentAndBorrowed.lentPaise}
                  hideAmounts={snapshot.hideAmounts}
                  icon="arrow-up-right"
                  styles={styles}
                />
                <MetricCard
                  title="Money borrowed"
                  amountPaise={lentAndBorrowed.borrowedPaise}
                  hideAmounts={snapshot.hideAmounts}
                  icon="arrow-down-left"
                  styles={styles}
                />
              </View>
            </>
          ) : null}
          {loansData.loading && !loansData.data ? (
            [0, 1].map((item) => (
              <Card key={item} styles={styles}>
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '70%',
                    height: 16,
                  }}
                />
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '45%',
                    height: 12,
                    marginTop: 10,
                  }}
                />
              </Card>
            ))
          ) : (
            <>
              {showLoansDetails
                ? redirectionPath === 'lent' && renderLoanGroup('lent', 'Money lent')
                : renderLoanGroup('lent', 'Money lent')}
              {showLoansDetails
                ? redirectionPath === 'borrowed' && renderLoanGroup('borrowed', 'Money borrowed')
                : renderLoanGroup('borrowed', 'Money borrowed')}
              {showLoansDetails
                ? redirectionPath === 'settled' && renderLoanGroup('settled', 'Settled')
                : renderLoanGroup('settled', 'Settled')}
            </>
          )}
        </ScrollView>
      </View>
    );
  };

  const rdActions = {
    onAcceptPending: async (id: string) => {
      await acceptRecurringDepositPending(await openDatabase(), id);
      await investmentsData.refreshIfStale();
    },
    onEditPending: async (id: string, input: RecurringDepositInstalmentInput) => {
      await updateRecurringDepositPending(await openDatabase(), id, input);
      await investmentsData.refreshIfStale();
    },
    onSkipPending: async (id: string) => {
      await skipRecurringDepositPending(await openDatabase(), id);
      await investmentsData.refreshIfStale();
    },
  };

  const renderRdPending = () => {
    const activeInvestments = investmentsData.data ?? snapshot?.investments;
    if (!activeInvestments) {
      return (
        <View style={styles.flex}>
          <SmsPageHeader
            title="Pending installments"
            backLabel="Back to investments"
            styles={styles}
            colors={colors}
          />
          <ScrollView contentContainerStyle={styles.content}>
            {[0, 1].map((item) => (
              <Card key={item} styles={styles}>
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '70%',
                    height: 16,
                  }}
                />
              </Card>
            ))}
          </ScrollView>
        </View>
      );
    }
    const rdId = Array.isArray(routeItemId) ? routeItemId[0] : routeItemId;
    return (
      <RdPendingScreen
        pending={
          rdId
            ? activeInvestments.rdPending.filter((item) => item.rdId === rdId)
            : activeInvestments.rdPending
        }
        deposits={activeInvestments.recurringDeposits}
        hideAmounts={snapshot.hideAmounts}
        colors={colors}
        styles={styles}
        featureStyles={investmentFeatureStyles}
        onAccept={rdActions.onAcceptPending}
        onEdit={rdActions.onEditPending}
        onSkip={rdActions.onSkipPending}
      />
    );
  };

  const renderInvestmentActivity = () => {
    const activeInvestments = investmentsData.data ?? snapshot?.investments;
    if (!activeInvestments) {
      return (
        <View style={styles.flex}>
          <SmsPageHeader
            title="Recent Activity"
            backLabel="Back to investments"
            styles={styles}
            colors={colors}
          />
          <ScrollView contentContainerStyle={styles.content}>
            {[0, 1].map((item) => (
              <Card key={item} styles={styles}>
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '70%',
                    height: 16,
                  }}
                />
              </Card>
            ))}
          </ScrollView>
        </View>
      );
    }
    return (
      <InvestmentActivityScreen
        activities={activeInvestments.investmentActivities}
        hideAmounts={snapshot.hideAmounts}
        colors={colors}
        styles={styles}
        featureStyles={investmentFeatureStyles}
        onSelect={navigation.openInvestment}
      />
    );
  };

  const investments = investmentsData.data ?? snapshot.investments;
  const refreshInvestments = async () => {
    await investmentsData.refreshIfStale();
  };
  const renderInvestments = () =>
    investments ? (
      <InvestmentsScreen
        key={Array.isArray(investmentOpen) ? investmentOpen[0] : (investmentOpen ?? 'home')}
        openTarget={Array.isArray(investmentOpen) ? investmentOpen[0] : investmentOpen}
        onNestedChange={setNestedInvestment}
        modules={investments.investmentModules}
        activities={investments.investmentActivities}
        recurringDeposits={investments.recurringDeposits}
        rdTransactions={investments.rdTransactions}
        rdPending={investments.rdPending}
        mutualFunds={investments.mutualFunds}
        mfTransactions={investments.mfTransactions}
        mfSchedules={investments.mfSchedules}
        mfPending={investments.mfPending}
        mfValuations={investments.mfValuations}
        globalNotificationsEnabled={snapshot.notificationsEnabled}
        onOpenVault={navigation.openVault}
        onOpenSettings={() => navigation.openSettings('finance')}
        onAddModule={async (module) => {
          await addInvestmentModule(await openDatabase(), module);
          await refreshInvestments();
        }}
        onSeeAllActivity={navigation.openInvestmentActivity}
        onSelectActivity={navigation.openInvestment}
        onCreateRd={async (input) => {
          await createRecurringDeposit(await openDatabase(), input);
          await refreshInvestments();
        }}
        onUpdateRd={async (id, input) => {
          await updateRecurringDeposit(await openDatabase(), id, input);
          await refreshInvestments();
        }}
        onDeleteRd={async (id) => {
          await deleteRecurringDeposit(await openDatabase(), id);
          await refreshInvestments();
        }}
        onCloseRd={async (id) => {
          await closeRecurringDeposit(await openDatabase(), id);
          await refreshInvestments();
        }}
        onTogglePause={async (id, paused) => {
          await setRecurringDepositPaused(await openDatabase(), id, paused);
          await refreshInvestments();
        }}
        onAddInstalment={async (id, input) => {
          await addRecurringDepositInstalment(await openDatabase(), id, input);
          await refreshInvestments();
        }}
        onToggleNotifications={async (id, enabled) => {
          await setRecurringDepositNotificationsEnabled(await openDatabase(), id, enabled);
          await refreshInvestments();
        }}
        onDeleteTransaction={async (id) => {
          await deleteRecurringDepositTransaction(await openDatabase(), id);
          await refreshInvestments();
        }}
        onSeeAllPending={navigation.openRdPending}
        {...rdActions}
        onCreateMf={async (input) => {
          await createMutualFund(await openDatabase(), input);
          await refreshInvestments();
        }}
        onDeleteMf={async (id) => {
          await deleteMutualFund(await openDatabase(), id);
          await refreshInvestments();
        }}
        onCloseMf={async (id) => {
          await closeMutualFund(await openDatabase(), id);
          await refreshInvestments();
        }}
        onToggleMfPause={async (id, paused) => {
          await setMutualFundSipPaused(await openDatabase(), id, paused);
          await refreshInvestments();
        }}
        onToggleMfNotifications={async (id, enabled) => {
          await setMutualFundNotificationsEnabled(await openDatabase(), id, enabled);
          await refreshInvestments();
        }}
        onAddMfInvestment={async (id, input) => {
          await addMutualFundInvestment(await openDatabase(), id, input);
          await refreshInvestments();
        }}
        onUpdateMfValuation={async (id, currentValuePaise, valuationDate) => {
          await updateMutualFundValuation(
            await openDatabase(),
            id,
            currentValuePaise,
            valuationDate,
          );
          await refreshInvestments();
        }}
        onDeleteMfTransaction={async (id) => {
          await deleteMutualFundTransaction(await openDatabase(), id);
          await refreshInvestments();
        }}
        onAcceptMfPending={async (id) => {
          await acceptMutualFundPending(await openDatabase(), id);
          await refreshInvestments();
        }}
        onEditMfPending={async (id, input) => {
          await updateMutualFundPending(await openDatabase(), id, input);
          await refreshInvestments();
        }}
        onDeleteMfPending={async (id) => {
          await deleteMutualFundPending(await openDatabase(), id);
          await refreshInvestments();
        }}
        onSkipMfPending={async (id) => {
          await deleteMutualFundPending(await openDatabase(), id);
          await refreshInvestments();
        }}
        onUpdateMf={async (id, input) => {
          await updateMutualFund(await openDatabase(), id, input);
          await refreshInvestments();
        }}
        deposits={investments.fixedDeposits}
        hideAmounts={snapshot.hideAmounts}
        colors={colors}
        styles={styles}
        onCreate={async (input: FixedDepositInput) => {
          await createFixedDeposit(await openDatabase(), input);
          await refreshInvestments();
        }}
        onUpdate={async (id, input) => {
          await updateFixedDeposit(await openDatabase(), id, input);
          await refreshInvestments();
        }}
        onDelete={async (id) => {
          await deleteFixedDeposit(await openDatabase(), id);
          await refreshInvestments();
        }}
        onCloseEarly={async (id, input: FixedDepositForeclosureInput) => {
          await closeFixedDepositEarly(await openDatabase(), id, input);
          await refreshInvestments();
        }}
        onReinvest={async (id, input: FixedDepositInput) => {
          await reinvestFixedDeposit(await openDatabase(), id, input);
          await refreshInvestments();
        }}
      />
    ) : (
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>WEALTH & GROWTH</Text>
            <Text style={styles.pageTitle}>Investments</Text>
          </View>
        </View>
        {[0, 1, 2].map((item) => (
          <View key={item} style={styles.card}>
            <View
              style={{
                backgroundColor: colors.surfaceAlt,
                borderRadius: 6,
                width: '75%',
                height: 16,
              }}
            />
            <View
              style={{
                backgroundColor: colors.surfaceAlt,
                borderRadius: 6,
                width: '50%',
                height: 12,
                marginTop: 10,
              }}
            />
          </View>
        ))}
      </ScrollView>
    );

  const renderRecurringReminders = () => (
    <View style={styles.flex}>
      <View style={styles.transactionHeader}>
        <Pressable style={styles.headerIcon} onPress={navigation.goBack} accessibilityLabel="Back">
          <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.pageTitle}>Recurring Reminders</Text>
        <Pressable
          style={styles.headerIcon}
          onPress={addRecurring}
          accessibilityLabel="Add recurring reminder"
        >
          <MaterialCommunityIcons name="plus" size={24} color={colors.accent} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {snapshot.recurring.length === 0 ? (
          <RecurringRemindersList
            items={snapshot.recurring}
            categories={snapshot.categories}
            hideAmounts={snapshot.hideAmounts}
            currentDate={currentDate}
            styles={styles}
            colors={colors}
            dbAction={dbAction}
            onConfirmRecurring={confirmRecurring}
          />
        ) : (
          <Card styles={styles}>
            <RecurringRemindersList
              items={snapshot.recurring}
              categories={snapshot.categories}
              hideAmounts={snapshot.hideAmounts}
              currentDate={currentDate}
              styles={styles}
              colors={colors}
              dbAction={dbAction}
              onConfirmRecurring={confirmRecurring}
            />
          </Card>
        )}
      </ScrollView>
    </View>
  );

  return (
    <View style={[styles.appRoot, safeAreaInsetsStyle]}>
      {error ? (
        <Pressable style={styles.errorBanner} onPress={() => setError(null)}>
          <Text style={styles.errorBannerText}>{error} · Tap to dismiss</Text>
        </Pressable>
      ) : null}
      <View style={styles.screen}>
        {showRecurringReminders ? (
          renderRecurringReminders()
        ) : showAccounts ? (
          <View style={styles.flex}>
            <SmsPageHeader
              title="Accounts"
              backLabel="Back to settings"
              styles={styles}
              colors={colors}
            />
            <ScrollView contentContainerStyle={styles.content}>
              <AccountsSettingsCard
                snapshot={snapshot}
                styles={styles}
                colors={colors}
                accountBalances={accountBalances}
                dbAction={dbAction}
                addAccount={addAccount}
                editAccount={editAccount}
                onOpenTransactions={navigation.openTransactions}
                openDatabase={openDatabase}
              />
            </ScrollView>
          </View>
        ) : showCategories ? (
          <View style={styles.flex}>
            <SmsPageHeader
              title="Categories"
              backLabel="Back to settings"
              styles={styles}
              colors={colors}
            />
            <ScrollView contentContainerStyle={styles.content}>
              <CategoriesSettingsCard
                snapshot={snapshot}
                styles={styles}
                colors={colors}
                dbAction={dbAction}
                addCategory={addCategory}
                editCategory={editCategory}
              />
            </ScrollView>
          </View>
        ) : showRdPending ? (
          renderRdPending()
        ) : showInvestmentActivity ? (
          renderInvestmentActivity()
        ) : showPendingTransactions ? (
          renderPendingTransactions()
        ) : showAccountDetails ? (
          (() => {
            const selectedAccount = selectedAccountId
              ? accountMap.get(selectedAccountId)
              : undefined;
            const selectedBalanceRaw =
              accountBalances.find((item) => item.account.id === selectedAccountId)?.balance ?? 0;
            const isCreditCard = selectedAccount?.type === 'credit_card';
            const displayBalance = isCreditCard
              ? Math.max(0, selectedBalanceRaw)
              : selectedBalanceRaw;
            return (
              <View style={styles.flex}>
                <View style={styles.transactionHeader}>
                  <Pressable
                    style={styles.headerIcon}
                    onPress={navigation.goBack}
                    accessibilityLabel="Back"
                  >
                    <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
                  </Pressable>
                  <Text numberOfLines={1} style={styles.pageTitle}>
                    {selectedAccount?.name ?? 'Account Details'}
                  </Text>
                  <Pressable
                    style={styles.headerIcon}
                    onPress={() => startTransactionForm()}
                    accessibilityLabel="Add transaction"
                  >
                    <MaterialCommunityIcons name="plus" size={24} color={colors.accent} />
                  </Pressable>
                </View>
                <FlatList
                  data={paginatedTransactions.transactions}
                  keyExtractor={(item) => item.id}
                  contentContainerStyle={[styles.content, { paddingBottom: 32 }]}
                  ListHeaderComponent={
                    selectedAccount ? (
                      <Card styles={styles} style={{ gap: 12 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                          <View
                            style={{
                              width: 44,
                              height: 44,
                              borderRadius: 14,
                              backgroundColor: colors.accentSoft,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <MaterialCommunityIcons
                              name={
                                isCreditCard
                                  ? 'credit-card-outline'
                                  : selectedAccount.type === 'cash'
                                    ? 'wallet-outline'
                                    : 'bank-outline'
                              }
                              size={22}
                              color={colors.accent}
                            />
                          </View>
                          <View style={styles.transactionDescription}>
                            <Text style={styles.sectionTitle} numberOfLines={1}>
                              {selectedAccount.name}
                              {selectedAccount.isArchived ? ' · Archived' : ''}
                            </Text>
                            <Text style={styles.smallMuted}>
                              {formatAccountSubtitle(selectedAccount)}
                            </Text>
                          </View>
                        </View>
                        <View
                          style={{
                            borderTopWidth: 1,
                            borderTopColor: colors.border,
                            paddingTop: 12,
                            gap: 8,
                          }}
                        >
                          <View style={styles.rowBetween}>
                            <Text style={styles.smallMuted}>
                              {isCreditCard ? 'Outstanding due' : 'Current balance'}
                            </Text>
                            <MoneyAmount
                              amountPaise={displayBalance}
                              hideAmounts={snapshot.hideAmounts}
                              style={[styles.pageTitle, { fontSize: 22 }]}
                            />
                          </View>
                          {isCreditCard && (selectedAccount.creditLimitPaise ?? 0) > 0
                            ? (() => {
                                const limit = selectedAccount.creditLimitPaise!;
                                const available = Math.max(0, limit - displayBalance);
                                const ratio = displayBalance / limit;
                                return (
                                  <View style={{ gap: 6, marginTop: 2 }}>
                                    <ProgressBar
                                      ratio={ratio}
                                      trackColor={colors.surfaceAlt}
                                      fillColor={
                                        ratio >= 0.8
                                          ? colors.danger
                                          : ratio >= 0.5
                                            ? colors.warning
                                            : colors.accent
                                      }
                                      height={6}
                                    />
                                    <View style={styles.rowBetween}>
                                      <Text style={styles.smallMuted}>
                                        {Math.round(ratio * 100)}% used of{' '}
                                        {formatPaise(limit, snapshot.hideAmounts)}
                                      </Text>
                                      <Text style={styles.smallMuted}>
                                        Avail {formatPaise(available, snapshot.hideAmounts)}
                                      </Text>
                                    </View>
                                  </View>
                                );
                              })()
                            : null}
                        </View>
                      </Card>
                    ) : (
                      <EmptyState
                        title="Account not found"
                        body="This account is no longer available."
                      />
                    )
                  }
                  renderItem={({ item }) => (
                    <Card styles={styles}>
                      {renderTransactionList([item], false, selectedAccountId)}
                    </Card>
                  )}
                  ListEmptyComponent={
                    paginatedTransactions.loading ? (
                      <Card styles={styles}>
                        <Text style={styles.muted}>Loading account history...</Text>
                      </Card>
                    ) : selectedAccount ? (
                      <Card styles={styles}>
                        <EmptyState
                          title="No transactions yet"
                          body="Transactions involving this account will appear here."
                        />
                      </Card>
                    ) : undefined
                  }
                  onEndReached={() => {
                    if (paginatedTransactions.hasMore && !paginatedTransactions.loading) {
                      void paginatedTransactions.loadMore();
                    }
                  }}
                  onEndReachedThreshold={0.4}
                />
              </View>
            );
          })()
        ) : showLoansDetails ? (
          renderLoans()
        ) : showTransactions ? (
          <View style={styles.flex}>
            <View style={styles.transactionHeader}>
              <Pressable
                style={styles.headerIcon}
                onPress={navigation.goBack}
                accessibilityLabel="Back"
              >
                <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
              </Pressable>
              <Text style={styles.pageTitle}>Transactions</Text>
              <Pressable
                style={styles.headerIcon}
                onPress={() => startTransactionForm()}
                accessibilityLabel="Add transaction"
              >
                <MaterialCommunityIcons name="plus" size={24} color={colors.accent} />
              </Pressable>
            </View>
            <View style={styles.transactionFilters}>
              <View style={{ position: 'relative', justifyContent: 'center' }}>
                <TextInput
                  style={[styles.searchInput, { paddingRight: search ? 42 : 14 }]}
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Search notes, merchants, categories, accounts"
                  placeholderTextColor={colors.muted}
                  accessibilityLabel="Search transactions"
                />
                {search ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Clear transaction search"
                    onPress={() => setSearch('')}
                    style={{
                      position: 'absolute',
                      right: 6,
                      width: 34,
                      height: 34,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <MaterialCommunityIcons name="close-circle" size={18} color={colors.muted} />
                  </Pressable>
                ) : null}
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.filterRow}
              >
                <Chip
                  label="All"
                  selected={transactionTypeFilter === 'all'}
                  onPress={() => {
                    setTransactionTypeFilter('all');
                    setTransactionAccountFilter((current) =>
                      normalizeTransactionAccountFilter(current, snapshot.accounts, 'all'),
                    );
                  }}
                  styles={styles}
                />
                <Chip
                  label="Expense"
                  selected={transactionTypeFilter === 'expense'}
                  onPress={() => {
                    setTransactionTypeFilter('expense');
                    setTransactionAccountFilter((current) =>
                      normalizeTransactionAccountFilter(current, snapshot.accounts, 'expense'),
                    );
                  }}
                  styles={styles}
                />
                <Chip
                  label="Income"
                  selected={transactionTypeFilter === 'income'}
                  onPress={() => {
                    setTransactionTypeFilter('income');
                    setTransactionAccountFilter((current) =>
                      normalizeTransactionAccountFilter(current, snapshot.accounts, 'income'),
                    );
                  }}
                  styles={styles}
                />
                <Chip
                  label="Loans"
                  selected={transactionTypeFilter === 'loans'}
                  onPress={() => {
                    setTransactionTypeFilter('loans');
                    setTransactionAccountFilter((current) =>
                      normalizeTransactionAccountFilter(current, snapshot.accounts, 'loans'),
                    );
                  }}
                  styles={styles}
                />
                <Chip
                  label="Credit card dues"
                  selected={transactionTypeFilter === 'credit_card_dues'}
                  onPress={() => {
                    setTransactionTypeFilter('credit_card_dues');
                    setTransactionAccountFilter((current) =>
                      normalizeTransactionAccountFilter(
                        current,
                        snapshot.accounts,
                        'credit_card_dues',
                      ),
                    );
                  }}
                  styles={styles}
                />
              </ScrollView>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.filterRow}
              >
                <Chip
                  label="All accounts"
                  selected={transactionAccountFilter === 'all'}
                  onPress={() => setTransactionAccountFilter('all')}
                  styles={styles}
                />
                {accountFilterOptions.map((account) => (
                  <Chip
                    key={account.id}
                    label={account.name}
                    selected={transactionAccountFilter === account.id}
                    onPress={() => setTransactionAccountFilter(account.id)}
                    styles={styles}
                  />
                ))}
              </ScrollView>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.filterRow}
              >
                <Chip
                  label="Any category"
                  selected={transactionCategoryFilter === 'all'}
                  onPress={() => setTransactionCategoryFilter('all')}
                  styles={styles}
                />
                {snapshot.categories.map((category) => (
                  <Chip
                    key={category.id}
                    label={category.name}
                    selected={transactionCategoryFilter === category.id}
                    onPress={() => setTransactionCategoryFilter(category.id)}
                    styles={styles}
                  />
                ))}
              </ScrollView>
              <View style={styles.amountFilterRow}>
                <TextInput
                  style={[styles.searchInput, styles.amountFilterInput]}
                  value={minimumAmount}
                  onChangeText={setMinimumAmount}
                  placeholder="Min ₹"
                  placeholderTextColor={colors.muted}
                  keyboardType="decimal-pad"
                  accessibilityLabel="Minimum transaction amount"
                />
                <TextInput
                  style={[styles.searchInput, styles.amountFilterInput]}
                  value={maximumAmount}
                  onChangeText={setMaximumAmount}
                  placeholder="Max ₹"
                  placeholderTextColor={colors.muted}
                  keyboardType="decimal-pad"
                  accessibilityLabel="Maximum transaction amount"
                />
              </View>
              <View style={styles.dateFilterRow}>
                <CalendarDateField
                  value={transactionStart}
                  onChange={setTransactionStart}
                  label="From"
                  allowClear={false}
                  colors={colors}
                  styles={styles}
                />
                <CalendarDateField
                  value={transactionEnd}
                  onChange={setTransactionEnd}
                  label="To"
                  allowClear={false}
                  colors={colors}
                  styles={styles}
                />
              </View>
            </View>
            <FlatList
              data={activeTransactions}
              keyExtractor={(item) => item.id}
              renderItem={({ item, index }) => {
                const showDateHeader =
                  index === 0 || activeTransactions[index - 1]?.localDate !== item.localDate;
                return (
                  <View>
                    {showDateHeader ? (
                      <View style={styles.dateSeparator}>
                        <Text style={styles.dateSeparatorText}>
                          {item.localDate === currentDate
                            ? 'Today'
                            : item.localDate === addDays(currentDate, -1)
                              ? 'Yesterday'
                              : formatDisplayDate(item.localDate)}
                        </Text>
                      </View>
                    ) : null}
                    {renderTransactionList([item])}
                  </View>
                );
              }}
              ListEmptyComponent={
                paginatedTransactions.loading ? (
                  <View style={{ paddingTop: 12 }}>
                    <View style={[styles.card, { padding: 24, alignItems: 'center', gap: 10 }]}>
                      <Text style={styles.muted}>Loading transactions…</Text>
                    </View>
                  </View>
                ) : (
                  renderTransactionList([])
                )
              }
              contentContainerStyle={styles.transactionResults}
              initialNumToRender={15}
              maxToRenderPerBatch={10}
              windowSize={7}
              removeClippedSubviews={false}
              onEndReached={() => {
                if (paginatedTransactions.hasMore && !paginatedTransactions.loading) {
                  void paginatedTransactions.loadMore();
                }
              }}
              onEndReachedThreshold={0.5}
            />
          </View>
        ) : (
          <View style={styles.flex}>
            {showVault ? (
              <VaultHomeScreen
                initialSelectedId={
                  typeof navigation.params.id === 'string' ? navigation.params.id : null
                }
                items={vaultItems}
                categories={vaultCategories}
                loading={!vaultLoaded}
                unlocked={vaultUnlocked}
                recoveryInfo={vaultRecoveryInfo}
                recoveryBusy={vaultRecoveryBusy}
                decryptFailureCount={vaultDecryptErrorCount}
                notificationsEnabled={snapshot.notificationsEnabled}
                notificationTime={snapshot.notificationTime}
                styles={styles}
                colors={colors}
                onOpenFinance={navigation.openFinance}
                onOpenSettings={() => navigation.openSettings('vault')}
                onAddItem={addVaultItem}
                onEditItem={editVaultItem}
                onDeleteItem={deleteVaultItem}
                onCompleteReminder={completeReminder}
                onRescheduleReminder={rescheduleReminder}
                onRetryUnlock={() => void retryVaultUnlock()}
                onRestoreFromBackup={() => void restoreVaultFromRecovery()}
                onResetVault={resetVaultWithConfirmation}
              />
            ) : tab === 'home' ? (
              homeData.data === null ? (
                <HomeLoading styles={styles} colors={colors} />
              ) : (
                <HomeScreen
                  snapshot={snapshot}
                  styles={styles}
                  colors={colors}
                  accountBalances={accountBalances}
                  totals={totals}
                  dailyTotals={dailyTotals}
                  dues={dues}
                  lentAndBorrowed={lentAndBorrowed}
                  monthRange={monthRange}
                  currentDate={currentDate}
                  categoryMap={categoryMap}
                  showAllCategories={showAllCategories}
                  showAllBudgets={showAllBudgets}
                  showFullBalance={showFullBalance}
                  toggleShowAllCategories={() => setShowAllCategories((shown) => !shown)}
                  toggleShowAllBudgets={() => setShowAllBudgets((shown) => !shown)}
                  toggleShowFullBalance={() => setShowFullBalance((shown) => !shown)}
                  navigateToTransactionPreset={navigateToTransactionPreset}
                  navigateToLoansDetails={navigateToLoansDetails}
                  confirmRecurring={confirmRecurring}
                  addBudget={addBudget}
                  onOpenTransactions={navigation.openTransactions}
                  onOpenVault={navigation.openVault}
                  onOpenSettings={() => navigation.openSettings('finance')}
                  onOpenPendingTransactions={navigation.openPendingTransactions}
                  onManageRecurring={navigation.openRecurringReminders}
                  renderTransactionList={renderTransactionList}
                  categoryTotals={homeData.data?.categoryTotals}
                  recentTransactions={homeData.data?.recentTransactions}
                  pendingTransactionCount={homeData.data?.pendingTransactionCount}
                />
              )
            ) : tab === 'reports' ? (
              <ReportsScreen
                transactions={snapshot.transactions}
                reportData={reportsData.data}
                loading={reportsData.loading}
                hideAmounts={snapshot.hideAmounts}
                styles={styles}
                colors={colors}
                reportPeriod={reportPeriod}
                setReportPeriod={setReportPeriod}
                customStart={customStart}
                setCustomStart={setCustomStart}
                customEnd={customEnd}
                setCustomEnd={setCustomEnd}
                currentDate={currentDate}
                range={reportRange}
                categoryMap={categoryMap}
                lentAndBorrowed={reportsData.data?.lentAndBorrowed ?? lentAndBorrowed}
                dues={reportsData.data?.dues ?? dues}
                accountBalances={accountBalances}
                onOpenAccount={navigation.openAccountDetails}
                onOpenCategoryTransactions={(categoryId, targetRange, kind) => {
                  navigation.openCategoryTransactions({
                    categoryId,
                    kind,
                    start: targetRange.start,
                    end: targetRange.end,
                    today: currentDate,
                  });
                }}
                onOpenVault={navigation.openVault}
                onOpenSettings={() => navigation.openSettings('finance')}
              />
            ) : tab === 'loans' ? (
              renderLoans()
            ) : tab === 'investments' ? (
              renderInvestments()
            ) : (
              <SettingsScreen
                snapshot={snapshot}
                themeMode={themeMode}
                module={navigation.params?.module === 'vault' ? 'vault' : 'finance'}
                vaultCategories={vaultCategories}
                addVaultCategory={addVaultCategory}
                editVaultCategory={editVaultCategory}
                deleteVaultCategory={deleteVaultCategoryAction}
                onThemeChange={(mode: ThemeMode) => {
                  void (async () => {
                    try {
                      await updateTheme((db) => setThemeMode(db, mode), mode);
                      await refresh();
                    } catch (cause) {
                      Alert.alert(
                        'Theme update incomplete',
                        `The theme may have changed, but could not be fully saved: ${
                          cause instanceof Error ? cause.message : 'Please try again.'
                        }`,
                      );
                      await refresh();
                    }
                  })();
                }}
                colors={colors}
                styles={styles}
                accountBalances={accountBalances}
                smsPermissionGranted={smsPermissionGranted}
                dbAction={dbAction}
                toggleSmsDetection={toggleSmsDetection}
                toggleNotifications={toggleNotifications}
                editNotificationTime={editNotificationTime}
                addBudget={addBudget}
                addRecurring={addRecurring}
                confirmRecurring={confirmRecurring}
                addAccount={addAccount}
                editAccount={editAccount}
                addCategory={addCategory}
                editCategory={editCategory}
                exportBackup={exportBackup}
                importBackup={importBackup}
                driveBackup={driveBackup}
                gmail={gmail}
                onRequestVaultUnlock={retryVaultUnlock}
                restoreDriveBackup={restoreDriveBackup}
                restoringBackup={restoringDriveBackup}
                restoringLocalBackup={restoringLocalBackup}
                exportFile={exportFile}
                openDatabase={openDatabase}
                currentDate={currentDate}
                confirmClearFinancialData={confirmClearFinancialData}
                confirmClearVaultData={confirmClearVaultData}
                onOpenPendingTransactions={navigation.openPendingTransactions}
                onOpenCustomSmsRules={navigation.openCustomSmsRules}
                onOpenRecurringReminders={navigation.openRecurringReminders}
                onOpenTransactions={navigation.openTransactions}
                onOpenAccounts={navigation.openAccounts}
                onOpenCategories={navigation.openCategories}
              />
            )}
          </View>
        )}
      </View>
      {!inTabNavigator &&
        !showTransactions &&
        !showAccountDetails &&
        !showLoansDetails &&
        !showPendingTransactions &&
        !showRecurringReminders &&
        !showAccounts &&
        !showCategories &&
        !showRdPending &&
        !showInvestmentActivity &&
        !showVault &&
        !(tab === 'investments' && nestedInvestment) && (
          <BottomNavigation
            navigation={navigation}
            styles={styles}
            onAdd={() => startTransactionForm()}
          />
        )}
      {form && (
        <FormSheet
          key={form.key}
          request={form}
          colors={colors}
          styles={styles}
          onClose={() => {
            setForm(null);
            if (widgetAddScreen && isWidgetAddRoute) {
              navigation.closeWidgetAdd();
            }
          }}
        />
      )}
      {(() => {
        if (!isFocused) return null;
        const isDriveDownloading = Boolean(
          driveBackup?.busy && driveBackup.operationType === 'restore',
        );
        const modalMessage = restoringLocalBackup
          ? 'Restoring local backup…'
          : restoringDriveBackup
            ? 'Restoring Google Drive backup…'
            : isDriveDownloading
              ? driveBackup?.operationStage === 'downloading'
                ? 'Downloading backup…'
                : driveBackup?.operationStage === 'verifying'
                  ? 'Verifying backup…'
                  : 'Preparing restore…'
              : null;
        if (!modalMessage) return null;
        return (
          <Modal
            transparent
            animationType="fade"
            presentationStyle="overFullScreen"
            visible={Boolean(modalMessage)}
            onRequestClose={() => {}}
          >
            <View
              style={{
                flex: 1,
                backgroundColor: isDark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(19, 32, 30, 0.42)',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 24,
              }}
              accessibilityLabel={modalMessage}
              accessibilityState={{ busy: true }}
            >
              <View
                style={{
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  borderWidth: 1,
                  borderRadius: 22,
                  paddingVertical: 26,
                  paddingHorizontal: 28,
                  alignItems: 'center',
                  gap: 14,
                  width: '100%',
                  maxWidth: 320,
                  elevation: 10,
                  shadowColor: '#000000',
                  shadowRadius: 20,
                  shadowOffset: { width: 0, height: 10 },
                }}
              >
                <ActivityIndicator size="large" color={colors.accent} />
                <Text style={[styles.rowTitle, { fontSize: 16, textAlign: 'center' }]}>
                  {modalMessage}
                </Text>
              </View>
            </View>
          </Modal>
        );
      })()}
    </View>
  );
}
