import { MaterialCommunityIcons } from '@expo/vector-icons';
import { File, Paths } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import { useLocalSearchParams, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView,
  Modal,
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  type StyleProp,
  type TextStyle,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  addRepayment,
  archiveAccount,
  archiveCategory,
  createAccount,
  createCategory,
  createLoan,
  createRecurring,
  createTransaction,
  clearFinancialData,
  deleteLoan,
  deleteRepayment,
  deleteRecurring,
  deleteTransaction,
  getAppSettings,
  getOverallMonthlyBudget,
  listAccounts,
  listBudgets,
  listCategories,
  listLoans,
  listRecurring,
  listRepayments,
  listTransactions,
  recordRecurringOccurrence,
  setDefaultExpenseAccount,
  setHideAmounts,
  setLoanSettled,
  settleLoan,
  setLoanDueNotificationsEnabled,
  setLoanDueReminderTime,
  setSmsDetectionEnabled,
  deletePendingSmsTransaction,
  setThemeMode,
  saveMonthlyBudget,
  confirmPendingSmsTransaction,
  listPendingSmsTransactions,
  updatePendingSmsTransaction,
  updateAccount,
  updateCategory,
  updateTransaction,
} from './database/repositories';
import type { DbClient } from './database/adapter';
import { getDatabase as openDatabase } from './database/expoClient';
import { onDataChanged as subscribeToData } from './database/notify';
import {
  budgetProgress,
  categoryExpenseTotals,
  computeAccountBalance,
  creditCardDues,
  incomeExpenseTotals,
  loanOutstanding,
  loanTotals,
  paymentMethodBreakdown,
  remainingRefundable,
  repaymentsWithRemainingBalance,
} from './domain/accounting';
import {
  endOfIsoWeek,
  endOfMonth,
  endOfYear,
  formatDisplayDate,
  parseDateInput,
  parseLocalDate,
  safeLocalDate,
  addMonths,
  startOfIsoWeek,
  startOfMonth,
  startOfYear,
  toLocalDateString,
  yearMonthOf,
} from './domain/dates';
import { formatPaise, formatPaiseCompact } from './domain/format';
import { filterTransactions, transactionDisplaySign, type TransactionKindFilter } from './domain/transactionFilters';
import { ICON_IDS } from './domain/icons';
import { parseRupeeInput, paiseToRupeeInput } from './domain/money';
import { monthlyBudgetFormValues, monthlyBudgetPreview, shouldShowOverallBudget } from './domain/budgetPresentation';
import { shouldShowLoadingFeedback } from './domain/loadingState';
import {
  PENDING_SMS_REFRESH_INTERVAL_MS,
  pendingSmsReviewCount,
  pendingSmsReviewsChanged,
  resolvePendingSmsReviewTarget,
  shouldBlockForLoading,
} from './domain/smsReviewNavigation';
import { getTransactionDefaults } from './domain/transactionDefaults';
import { suggestSmsAccountId } from './domain/smsAccountSuggestion';
import type {
  Account,
  AccountType,
  Category,
  CategoryKind,
  DateRange,
  LedgerTransaction,
  Loan,
  LoanRepayment,
  MonthlyBudget,
  PaymentMethod,
  RecurringFrequency,
  RecurringTransaction,
  ThemeMode,
  TransactionType,
} from './domain/types';
import type {
  ConfirmPendingSmsInput,
  PendingSmsTransaction,
  SmsTransactionType,
} from './database/repositories/smsReview';
import { authenticateUnlock, getBiometricStatus, setBiometricLockEnabled } from './services/biometric';
import { createBackup, parseAndValidateBackup, restoreBackup } from './services/backup';
import { exportTransactionsCsv } from './services/csv';
import {
  requestRecurringReminderPermission,
  syncRecurringNotifications,
} from './services/recurringNotifications';
import {
  requestLoanDueNotificationPermission,
  syncLoanDueNotifications,
} from './services/loanDueNotifications';
import { requireNotFutureTransactionDate, ValidationError } from './domain/validation';
import {
  transactionFormOptionsFromFields,
  validateLoanSettlementForm,
  validateRepaymentForm,
  validateTransactionForm,
} from './domain/formValidation';

type Snapshot = {
  accounts: Account[];
  categories: Category[];
  transactions: LedgerTransaction[];
  loans: Loan[];
  repayments: LoanRepayment[];
  budgets: MonthlyBudget[];
  overallMonthlyBudgetPaise: number | null;
  recurring: RecurringTransaction[];
  themeMode: ThemeMode;
  hideAmounts: boolean;
  defaultExpenseAccountId: string | null;
  defaultIncomeAccountId: string | null;
  smsDetectionEnabled: boolean;
  smsLastReceivedAt: string | null;
  smsLastProcessingStatus: string | null;
  smsLastFailureReason: string | null;
  loanDueNotificationsEnabled: boolean;
  loanDueReminderTime: string;
  pendingSmsTransactions: PendingSmsTransaction[];
};
let cachedSnapshot: Snapshot | null = null;
let sharedBiometricEnabled = false;
let sharedUnlocked = false;

type Choice = { label: string; value: string; type?: string };
type FormField = {
  key: string;
  label: string;
  placeholder?: string;
  keyboardType?: 'default' | 'numeric';
  options?: Choice[];
  multiline?: boolean;
};
type FormRequest = {
  key: number;
  title: string;
  transactionForm?: boolean;
  smsReviewForm?: boolean;
  description?: string;
  submitLabel?: string;
  secondaryActionLabel?: string;
  fields: FormField[];
  initialValues?: Record<string, string>;
  onSubmit: (values: Record<string, string>) => Promise<void>;
  onSecondaryAction?: (values: Record<string, string>) => Promise<void>;
  validate?: (values: Record<string, string>) => string | null;
  validateSecondary?: (values: Record<string, string>) => string | null;
};
type Tab = 'home' | 'reports' | 'loans' | 'settings';

const PAYMENT_OPTIONS: Choice[] = [
  { label: 'Cash', value: 'cash' },
  { label: 'UPI', value: 'upi' },
  { label: 'Debit card', value: 'debit_card' },
  { label: 'Credit card', value: 'credit_card' },
  { label: 'Bank transfer', value: 'bank_transfer' },
  { label: 'Other', value: 'other' },
];

const ACCOUNT_OPTIONS: Choice[] = [
  { label: 'Cash', value: 'cash' },
  { label: 'Bank', value: 'bank' },
  { label: 'Savings', value: 'savings' },
  { label: 'Credit card', value: 'credit_card' },
];

const TRANSACTION_OPTIONS: Choice[] = [
  { label: 'Expense', value: 'expense' },
  { label: 'Income', value: 'income' },
  { label: 'Transfer', value: 'transfer' },
  { label: 'Card payment', value: 'credit_card_payment' },
  { label: 'Refund', value: 'refund' },
];
const SMS_TRANSACTION_OPTIONS: Choice[] = [
  { label: 'Expense', value: 'expense' },
  { label: 'Income', value: 'income' },
  { label: 'Transfer', value: 'transfer' },
  { label: 'Card payment', value: 'credit_card_payment' },
  { label: 'Refund', value: 'refund' },
];

const COLOR_OPTIONS = ['#0F766E', '#B45309', '#B91C1C', '#1D4ED8', '#7C3AED', '#BE185D', '#0E7490'];
let biometricCheckedAtStartup = false;

export default function App() {
  const systemScheme = useColorScheme();
  const pathname = usePathname();
  const router = useRouter();
  const { id: pendingSmsId } = useLocalSearchParams<{ id?: string | string[] }>();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(cachedSnapshot);
  const [form, setForm] = useState<FormRequest | null>(null);
  const [search, setSearch] = useState('');
  const [transactionTypeFilter, setTransactionTypeFilter] = useState<TransactionKindFilter>('all');
  const [transactionCategoryFilter, setTransactionCategoryFilter] = useState('all');
  const [transactionStart, setTransactionStart] = useState(formatDisplayDate(startOfMonth(toLocalDateString())));
  const [transactionEnd, setTransactionEnd] = useState(formatDisplayDate(toLocalDateString()));
  const [minimumAmount, setMinimumAmount] = useState('');
  const [maximumAmount, setMaximumAmount] = useState('');
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [showAllBudgets, setShowAllBudgets] = useState(false);
  const [showAllGivenLoans, setShowAllGivenLoans] = useState(false);
  const [showAllTakenLoans, setShowAllTakenLoans] = useState(false);
  const [reportPeriod, setReportPeriod] = useState<'day' | 'week' | 'month' | 'year' | 'custom'>('month');
  const [customStart, setCustomStart] = useState(formatDisplayDate(startOfMonth(toLocalDateString())));
  const [customEnd, setCustomEnd] = useState(formatDisplayDate(toLocalDateString()));
  const [busy, setBusy] = useState(!cachedSnapshot);
  const [showSlowLoading, setShowSlowLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(() => sharedBiometricEnabled && !sharedUnlocked);
  const [biometricEnabled, setBiometricEnabled] = useState(sharedBiometricEnabled);
  const [smsPermissionGranted, setSmsPermissionGranted] = useState(false);
  const [processingSmsIds, setProcessingSmsIds] = useState<ReadonlySet<string>>(() => new Set());
  const processingSmsIdsRef = useRef(new Set<string>());
  const showTransactions = pathname === '/transactions';
  const showSmsReview = pathname === '/sms-review';
  const isWidgetAddRoute = pathname === '/add';
  const tab: Tab = pathname === '/reports' ? 'reports' : pathname === '/loans' ? 'loans' : pathname === '/settings' || showSmsReview ? 'settings' : 'home';

  const refresh = useCallback(async () => {
    try {
      const db = await openDatabase();
      const currentMonth = yearMonthOf(toLocalDateString());
      const [accounts, categories, transactions, loans, repayments, budgets, overallMonthlyBudgetPaise, recurring, settings, pendingSmsTransactions] =
        await Promise.all([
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
        (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS));
      setSmsPermissionGranted(permissionGranted);
      const nextSnapshot: Snapshot = {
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
    if (Platform.OS === 'web') return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, PENDING_SMS_REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    let active = true;
    let updating = false;
    const refreshPendingSms = async () => {
      if (Platform.OS !== 'web' && AppState.currentState !== 'active') return;
      if (updating) return;
      updating = true;
      try {
        const db = await openDatabase();
        const [settings, pending] = await Promise.all([
          getAppSettings(db),
          showSmsReview || pathname === '/settings'
            ? listPendingSmsTransactions(db)
            : Promise.resolve(null),
        ]);
        if (active) {
          if (Platform.OS === 'android') {
            setSmsPermissionGranted(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS));
          }
          setSnapshot((current) => {
            if (!current) return current;
            const pendingChanged = pending !== null &&
              pendingSmsReviewsChanged(current.pendingSmsTransactions, pending);
            const settingsChanged =
              current.smsDetectionEnabled !== settings.smsDetectionEnabled ||
              current.smsLastReceivedAt !== (settings.smsLastReceivedAt ?? null) ||
              current.smsLastProcessingStatus !== (settings.smsLastProcessingStatus ?? null) ||
              current.smsLastFailureReason !== (settings.smsLastFailureReason ?? null);
            if (!pendingChanged && !settingsChanged) return current;
            const next: Snapshot = {
              ...current,
              smsDetectionEnabled: settings.smsDetectionEnabled,
              smsLastReceivedAt: settings.smsLastReceivedAt ?? null,
              smsLastProcessingStatus: settings.smsLastProcessingStatus ?? null,
              smsLastFailureReason: settings.smsLastFailureReason ?? null,
              ...(pending ? { pendingSmsTransactions: pending } : {}),
            };
            cachedSnapshot = next;
            return next;
          });
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not refresh bank transaction reviews');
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
  }, [pathname, showSmsReview, snapshot?.smsDetectionEnabled]);

  useEffect(() => {
    if (!snapshot) return;
    void syncRecurringNotifications(
      snapshot.recurring,
      new Map(snapshot.categories.map((category) => [category.id, category.name])),
    ).catch((cause: unknown) =>
      setError(cause instanceof Error ? cause.message : 'Could not schedule local reminders'),
    );
  }, [snapshot]);

  useEffect(() => {
    if (!busy) {
      setShowSlowLoading(false);
      return;
    }
    const startedAt = Date.now();
    const timer = setTimeout(() => {
      setShowSlowLoading(shouldShowLoadingFeedback(true, startedAt, Date.now()));
    }, 400);
    return () => clearTimeout(timer);
  }, [busy]);

  useEffect(() => {
    if (!snapshot) return;
    void openDatabase()
      .then((db) => syncLoanDueNotifications(
        db,
        snapshot.loans,
        snapshot.repayments,
        snapshot.loanDueNotificationsEnabled,
        snapshot.loanDueReminderTime,
      ))
      .catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : 'Could not schedule loan due reminders'),
      );
  }, [snapshot]);

  useEffect(() => {
    if (biometricCheckedAtStartup) return;
    biometricCheckedAtStartup = true;
    let active = true;
    void getBiometricStatus()
      .then(async (status) => {
        if (!active) return;
        setBiometricEnabled(status.enabled);
        sharedBiometricEnabled = status.enabled;
        if (status.enabled) {
          sharedUnlocked = false;
          setLocked(true);
          const unlocked = await authenticateUnlock();
          if (active && unlocked) {
            sharedUnlocked = true;
            setLocked(false);
          }
        }
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Biometric status unavailable'));
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!biometricEnabled) return;
    let wasBackgrounded = false;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        wasBackgrounded = true;
      } else if (wasBackgrounded) {
        wasBackgrounded = false;
        sharedUnlocked = false;
        setLocked(true);
        void authenticateUnlock()
          .then((unlocked) => {
            sharedUnlocked = unlocked;
            setLocked(!unlocked);
          })
          .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Could not unlock app'));
      }
    });
    return () => subscription.remove();
  }, [biometricEnabled]);

  const isDark = snapshot?.themeMode === 'dark' || (snapshot?.themeMode === 'system' && systemScheme === 'dark');
  const colors = isDark ? DARK : LIGHT;
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const openForm = useCallback(
    (
      title: string,
      fields: FormField[],
      onSubmit: FormRequest['onSubmit'],
      options?: Pick<FormRequest, 'description' | 'submitLabel' | 'secondaryActionLabel' | 'onSecondaryAction' | 'initialValues' | 'transactionForm' | 'smsReviewForm' | 'validate' | 'validateSecondary'>,
    ) => {
      setForm({ key: Date.now(), title, fields, onSubmit, ...options });
    },
    [],
  );

  const dbAction = useCallback(async (action: (db: DbClient) => Promise<void>) => {
    try {
      await action(await openDatabase());
      await refresh();
      return true;
    } catch (cause) {
      Alert.alert('Could not save', cause instanceof Error ? cause.message : 'Please try again.');
      return false;
    }
  }, [refresh]);

  const toggleSmsDetection = async (enabled: boolean) => {
    if (!enabled) {
      await dbAction((db) => setSmsDetectionEnabled(db, false));
      return;
    }
    if (Platform.OS !== 'android') {
      Alert.alert('Android only', 'Incoming bank SMS detection is available on Android.');
      return;
    }
    try {
      const permission = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
        {
          title: 'Allow bank transaction SMS detection',
          message:
            'Paisa uses this permission only to parse incoming bank transaction alerts on this phone. It does not read your inbox or save message text or OTPs.',
          buttonPositive: 'Allow',
          buttonNegative: 'Not now',
        },
      );
      const granted = permission === PermissionsAndroid.RESULTS.GRANTED;
      setSmsPermissionGranted(granted);
      if (!granted) {
        Alert.alert(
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
          Alert.alert(
            'Notifications disabled',
            'SMS detection can still be enabled, but Paisa will not notify you when a bank alert is ready for review.',
          );
        }
      }
      await dbAction((db) => setSmsDetectionEnabled(db, true));
    } catch (cause) {
      Alert.alert('Could not enable SMS detection', cause instanceof Error ? cause.message : 'Please try again.');
    }
  };

  const toggleLoanDueNotifications = async (enabled: boolean) => {
    if (!enabled) {
      await dbAction((db) => setLoanDueNotificationsEnabled(db, false));
      return;
    }
    try {
      if (!(await requestLoanDueNotificationPermission())) {
        Alert.alert('Notifications unavailable', 'Allow notifications in device settings to receive loan due reminders.');
        return;
      }
      await dbAction((db) => setLoanDueNotificationsEnabled(db, true));
    } catch (cause) {
      Alert.alert('Notifications unavailable', cause instanceof Error ? cause.message : 'Could not request notification permission.');
    }
  };

  const editLoanDueReminderTime = () => {
    if (!snapshot) return;
    openForm(
      'Loan reminder time',
      [{ key: 'time', label: 'Daily time (24-hour HH:mm)', placeholder: '09:00' }],
      async (values) => {
        await setLoanDueReminderTime(await openDatabase(), values.time?.trim() ?? '');
      },
      {
        submitLabel: 'Save time',
        initialValues: { time: snapshot.loanDueReminderTime },
      },
    );
  };

  const confirmClearFinancialData = () => {
    Alert.alert(
      'Clear all financial data?',
      'This permanently deletes transactions, loans, repayments, budgets, reminders, pending SMS reviews, and custom account/category data. Default accounts and categories will be recreated; app preferences and the database schema will be kept.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear data',
          style: 'destructive',
          onPress: () => void dbAction(clearFinancialData),
        },
      ],
    );
  };

  function startTransactionForm(transaction?: LedgerTransaction): void {
      if (!snapshot) return;
      const accounts = snapshot.accounts.filter((account) => !account.isArchived);
      const defaults = getTransactionDefaults({
        transactions: snapshot.transactions,
        categories: snapshot.categories,
        accounts,
        defaultExpenseAccountId: snapshot.defaultExpenseAccountId,
        defaultIncomeAccountId: snapshot.defaultIncomeAccountId,
      });
      const type = transaction?.type ?? defaults.type;
      const getCategories = (value: string) => {
        if (value === 'income') return snapshot.categories.filter((item) => item.kind === 'income' && !item.isArchived);
        if (value === 'expense' || value === 'refund') {
          return snapshot.categories.filter((item) => item.kind === 'expense' && !item.isArchived);
        }
        return [];
      };
      const initialCategory = transaction?.categoryId ?? defaults.categoryId ?? getCategories(type)[0]?.id ?? '';
      const refundableExpenses = snapshot.transactions
        .filter((item) => item.type === 'expense' && remainingRefundable(item, snapshot.transactions) > 0);
      const fields: FormField[] = [
        ...(!transaction ? [{ key: 'type', label: 'Type', options: TRANSACTION_OPTIONS }] : []),
        { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'numeric' },
        {
          key: 'categoryId',
          label: 'Category',
          options: snapshot.categories
            .filter((item) => !item.isArchived)
            .map((item) => ({ label: item.name, value: item.id, type: item.kind })),
        },
        {
          key: 'linkedTransactionId',
          label: 'Original expense',
          options: refundableExpenses.map((item) => ({
            label: `${snapshot.categories.find((category) => category.id === item.categoryId)?.name ?? 'Expense'} · ${formatDisplayDate(item.localDate)}`,
            value: item.id,
          })),
        },
        { key: 'accountId', label: 'Account', options: accounts.map((item) => ({ label: item.name, value: item.id, type: item.type })) },
        {
          key: 'counterpartyAccountId',
          label: 'To account',
          options: accounts.map((item) => ({ label: item.name, value: item.id, type: item.type })),
        },
        { key: 'paymentMethod', label: 'Payment method', options: PAYMENT_OPTIONS },
        { key: 'localDate', label: 'Date (DD MMM YYYY)', placeholder: formatDisplayDate(toLocalDateString()) },
        { key: 'localTime', label: 'Time (HH:mm)', placeholder: new Date().toTimeString().slice(0, 5) },
        { key: 'merchant', label: 'Merchant / payee', placeholder: 'Optional' },
        { key: 'note', label: 'Note (optional)', placeholder: 'Add a note', multiline: true },
      ];
      const validate = (values: Record<string, string>) =>
        validateTransactionForm(values, transactionFormOptionsFromFields(fields), toLocalDateString());
      openForm(
        transaction ? 'Edit transaction' : 'Add transaction',
        fields,
        async (values) => {
          const validationError = validate(values);
          if (validationError) throw new ValidationError(validationError);
          const db = await openDatabase();
          const input = {
            type: (transaction?.type ?? values.type ?? 'expense') as TransactionType,
            amountPaise: parseRupeeInput(values.amount),
            categoryId: ['income', 'expense'].includes(transaction?.type ?? values.type ?? 'expense')
              ? values.categoryId || transaction?.categoryId || null
              : null,
            accountId: values.accountId || null,
            counterpartyAccountId: values.counterpartyAccountId || null,
            paymentMethod: (values.paymentMethod as PaymentMethod) || null,
            localDate: parseDateInput(values.localDate),
            localTime: values.localTime?.trim() || null,
            note: values.note?.trim() || null,
            merchant: values.merchant?.trim() || null,
            ...((transaction?.type ?? values.type) === 'refund'
              ? { linkedTransactionId: values.linkedTransactionId || transaction?.linkedTransactionId || null }
              : {}),
          };
          requireNotFutureTransactionDate(input.type, input.localDate, toLocalDateString());
          if (transaction) {
            await updateTransaction(db, transaction.id, input);
          } else {
            await createTransaction(db, input);
          }
        },
        {
          transactionForm: true,
          smsReviewForm: true,
          validate,
          description: 'Amounts are stored as whole paise. Transfers and card payments are not counted as spending.',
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
                  linkedTransactionId: refundableExpenses[0]?.id ?? '',
                  accountId: defaults.accountId,
                  counterpartyAccountId: '',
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
    if (isWidgetAddRoute && snapshot && !form) {
      startTransactionForm();
    }
  }, [isWidgetAddRoute, snapshot, form]);

  const currentDate = toLocalDateString();
  const currentMonth = yearMonthOf(currentDate);
  const monthRange: DateRange = { start: startOfMonth(currentDate), end: endOfMonth(currentDate) };
  const totals = snapshot ? incomeExpenseTotals(snapshot.transactions, monthRange) : null;
  const dailyTotals = snapshot
    ? incomeExpenseTotals(snapshot.transactions, { start: currentDate, end: currentDate })
    : null;
  const accountBalances = snapshot
    ? snapshot.accounts.map((account) => ({
        account,
        balance: computeAccountBalance(account, snapshot.transactions, snapshot.loans),
      }))
    : [];
  const lentAndBorrowed = snapshot ? loanTotals(snapshot.loans, snapshot.repayments) : { lentPaise: 0, borrowedPaise: 0 };
  const dues = snapshot ? creditCardDues(snapshot.accounts, snapshot.transactions, snapshot.loans) : 0;
  const categoryMap = useMemo(() => new Map(snapshot?.categories.map((category) => [category.id, category]) ?? []), [snapshot]);
  const accountMap = useMemo(() => new Map(snapshot?.accounts.map((account) => [account.id, account]) ?? []), [snapshot]);

  async function exportFile(filename: string, content: string, mimeType: string): Promise<void> {
    try {
      const file = new File(Paths.cache, filename);
      await file.write(content);
      if (!(await Sharing.isAvailableAsync())) {
        throw new Error('Sharing is not available on this device');
      }
      await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: `Share ${filename}` });
    } catch (cause) {
      Alert.alert('Export failed', cause instanceof Error ? cause.message : 'Could not create the export file');
    }
  }

  async function exportBackup(): Promise<void> {
    const db = await openDatabase();
    const payload = await createBackup(db);
    await exportFile(`paisa-${currentDate}.json`, JSON.stringify(payload, null, 2), 'application/json');
  }

  async function importBackup(): Promise<void> {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/json'],
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const selectedFile = new File(result.assets[0].uri);
      const backup = parseAndValidateBackup(selectedFile.textSync());
      Alert.alert('Replace local data?', 'Restoring replaces all current accounts and transactions.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restore backup',
          style: 'destructive',
          onPress: () => void dbAction((db) => restoreBackup(db, backup)),
        },
      ]);
    } catch (cause) {
      Alert.alert('Restore failed', cause instanceof Error ? cause.message : 'Backup could not be read');
    }
  }

  const addAccount = () =>
    openForm(
      'Add account',
      [
        { key: 'name', label: 'Account name', placeholder: 'e.g. Main bank' },
        { key: 'type', label: 'Account type', options: ACCOUNT_OPTIONS },
        { key: 'openingBalance', label: 'Opening balance (₹)', placeholder: '0.00', keyboardType: 'numeric' },
        { key: 'creditLimit', label: 'Credit limit (₹, optional)', placeholder: '0.00', keyboardType: 'numeric' },
      ],
      async (values) => {
        const db = await openDatabase();
        await createAccount(db, {
          name: values.name,
          type: values.type as AccountType,
          openingBalancePaise: parseRupeeInput(values.openingBalance || '0', true),
          creditLimitPaise: values.type === 'credit_card' && values.creditLimit
            ? parseRupeeInput(values.creditLimit, true)
            : null,
        });
      },
      { submitLabel: 'Add account', initialValues: { type: 'cash', openingBalance: '0', creditLimit: '' } },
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
        { key: 'color', label: 'Color', options: COLOR_OPTIONS.map((value) => ({ label: '●', value })) },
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
        initialValues: { kind: 'expense', icon: 'other', color: COLOR_OPTIONS[0] },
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
        { key: 'overall', label: 'Overall monthly cap (₹)', placeholder: 'Optional', keyboardType: 'numeric' },
        ...expenseCategories.map((category) => ({
          key: `budget:${category.id}`,
          label: `${category.name}${category.isArchived ? ' (archived)' : ''} budget (₹)`,
          placeholder: 'Optional',
          keyboardType: 'numeric' as const,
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
            return { categoryId: category.id, amountPaise: amount ? parseRupeeInput(amount) : null };
          }),
        });
      },
      {
        description: `Budget for ${new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(new Date())}. Leave a field blank to remove its limit.`,
        submitLabel: 'Save budget',
        initialValues: monthlyBudgetFormValues(snapshot.budgets, snapshot.overallMonthlyBudgetPaise),
      },
    );
  };

  const addLoan = () => {
    if (!snapshot) return;
    const accounts = snapshot.accounts.filter((item) => !item.isArchived && item.type !== 'credit_card');
    openForm(
      'Add loan',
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
        { key: 'amount', label: 'Principal (₹)', placeholder: '0.00', keyboardType: 'numeric' },
        { key: 'accountId', label: 'Account', options: accounts.map((item) => ({ label: item.name, value: item.id })) },
        { key: 'localDate', label: 'Date (DD MMM YYYY)', placeholder: formatDisplayDate(currentDate) },
        { key: 'dueDate', label: 'Due date (optional, DD MMM YYYY)', placeholder: 'DD MMM YYYY' },
        { key: 'notes', label: 'Comment (optional)', placeholder: 'Add a comment', multiline: true },
      ],
      async (values) => {
        const db = await openDatabase();
        await createLoan(db, {
          direction: values.direction as 'lent' | 'borrowed',
          personName: values.personName,
          principalPaise: parseRupeeInput(values.amount),
          localDate: values.localDate ? parseDateInput(values.localDate) : currentDate,
          dueDate: values.dueDate?.trim() ? parseDateInput(values.dueDate) : null,
          accountId: values.accountId,
          notes: values.notes?.trim() || null,
        });
      },
      {
        submitLabel: 'Save loan',
        initialValues: {
          direction: 'lent',
          localDate: formatDisplayDate(currentDate),
          accountId: accounts[0]?.id ?? '',
        },
      },
    );
  };

  const addRepaymentForm = (loan: Loan) => {
    if (!snapshot) return;
    const accounts = snapshot.accounts.filter((item) => !item.isArchived && item.type !== 'credit_card');
    const accountIds = accounts.map((item) => item.id);
    const outstandingPaise = loanOutstanding(
      loan,
      snapshot.repayments.filter((repayment) => repayment.loanId === loan.id),
    );
    const validate = (values: Record<string, string>) =>
      validateRepaymentForm(values, accountIds, outstandingPaise, toLocalDateString());
    const validateSettlement = (values: Record<string, string>) =>
      validateLoanSettlementForm(values, accountIds, toLocalDateString());
    openForm(
      'Record repayment',
      [
        { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'numeric' },
        { key: 'accountId', label: 'Account', options: accounts.map((item) => ({ label: item.name, value: item.id })) },
        { key: 'localDate', label: 'Date (DD MMM YYYY)', placeholder: formatDisplayDate(currentDate) },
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
        initialValues: { localDate: formatDisplayDate(currentDate), accountId: accounts[0]?.id ?? '' },
      },
    );
  };

  const editSmsReviewItem = (item: PendingSmsTransaction) => {
    if (!snapshot) return;
    const activeAccounts = snapshot.accounts.filter((account) => !account.isArchived);
    const refundableExpenses = snapshot.transactions
      .filter((transaction) => transaction.type === 'expense' && remainingRefundable(transaction, snapshot.transactions) > 0);
    const initialType = item.type;
    const matchingRefund = refundableExpenses.find(
      (transaction) =>
        transaction.id === item.linkedTransactionId ||
        (transaction.amountPaise === item.amountPaise &&
          transaction.localDate === item.localDate &&
          remainingRefundable(transaction, snapshot.transactions) >= item.amountPaise),
    );
    const initialCategory =
      item.categoryId ??
      (initialType === 'income'
        ? snapshot.categories.find((category) => category.kind === 'income' && !category.isArchived)?.id
        : initialType === 'refund'
          ? matchingRefund?.categoryId
          : snapshot.categories.find((category) => category.kind === 'expense' && !category.isArchived)?.id);
    const fields: FormField[] = [
      { key: 'type', label: 'Transaction type', options: SMS_TRANSACTION_OPTIONS },
      { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'numeric' },
      {
        key: 'categoryId',
        label: 'Category',
        options: snapshot.categories
          .filter((category) => !category.isArchived)
          .map((category) => ({ label: category.name, value: category.id, type: category.kind })),
      },
      {
        key: 'linkedTransactionId',
        label: 'Original expense',
        options: refundableExpenses.map((transaction) => ({
          label: `${transaction.merchant ?? 'Expense'} · ${formatDisplayDate(transaction.localDate)}`,
          value: transaction.id,
        })),
      },
      {
        key: 'accountId',
        label: item.type === 'transfer' ? 'From account' : item.type === 'credit_card_payment' ? 'Pay from account' : 'Account',
        options: activeAccounts.map((account) => ({ label: account.name, value: account.id, type: account.type })),
      },
      {
        key: 'counterpartyAccountId',
        label: item.type === 'credit_card_payment' ? 'Credit card' : 'To account',
        options: activeAccounts.map((account) => ({ label: account.name, value: account.id, type: account.type })),
      },
      { key: 'paymentMethod', label: 'Payment method', options: PAYMENT_OPTIONS },
      { key: 'localDate', label: 'Date (DD MMM YYYY)', placeholder: formatDisplayDate(item.localDate) },
      { key: 'localTime', label: 'Time (HH:mm:ss)', placeholder: item.localTime ?? '' },
      { key: 'merchant', label: 'Merchant / payee', placeholder: 'Optional' },
    ];
    openForm(
      'Edit bank SMS transaction',
      fields,
      async (values) => {
        const type = (values.type ?? item.type) as SmsTransactionType;
        const input: ConfirmPendingSmsInput = {
          type,
          amountPaise: parseRupeeInput(values.amount),
          localDate: values.localDate ? parseDateInput(values.localDate) : item.localDate,
          localTime: values.localTime?.trim() || null,
          merchant: values.merchant?.trim() || null,
          paymentMethod: ['income', 'expense', 'refund'].includes(type)
            ? (values.paymentMethod as PaymentMethod) || null
            : null,
          categoryId: ['income', 'expense'].includes(type)
            ? values.categoryId || null
            : null,
          accountId: values.accountId || null,
          counterpartyAccountId: ['transfer', 'credit_card_payment'].includes(type)
            ? values.counterpartyAccountId || null
            : null,
          linkedTransactionId: type === 'refund' ? values.linkedTransactionId || null : null,
        };
        await updatePendingSmsTransaction(await openDatabase(), item.id, input);
        await refresh();
      },
      {
        transactionForm: true,
        smsReviewForm: true,
        description: 'Only parsed transaction details are kept. Review the amount, account, category, and refund link before confirming.',
        submitLabel: 'Save review details',
        initialValues: {
          type: initialType,
          amount: paiseToRupeeInput(item.amountPaise),
          categoryId: initialCategory ?? '',
          linkedTransactionId: matchingRefund?.id ?? '',
          accountId: item.accountId ?? suggestSmsAccountId(activeAccounts, {
            type: item.type,
            paymentMethod: item.paymentMethod,
            maskedAccount: item.maskedAccount,
            defaultIncomeAccountId: snapshot.defaultIncomeAccountId,
            defaultExpenseAccountId: snapshot.defaultExpenseAccountId,
          }) ?? '',
          paymentMethod: item.paymentMethod ?? 'bank_transfer',
          counterpartyAccountId:
            item.counterpartyAccountId ??
            (item.type === 'credit_card_payment'
              ? suggestCreditCardAccountId(activeAccounts, item.maskedAccount) ?? ''
              : item.type === 'transfer'
                ? activeAccounts.find((account) => account.type !== 'credit_card' && account.id !== item.accountId)?.id
                : undefined) ??
            '',
          localDate: formatDisplayDate(item.localDate),
          localTime: item.localTime ?? '',
          merchant: item.merchant ?? '',
        },
      },
    );
  };

  const smsConfirmationInput = (item: PendingSmsTransaction): ConfirmPendingSmsInput => {
    if (!snapshot) {
      throw new Error('Your data is still loading');
    }
    const accountId = item.accountId ?? suggestSmsAccountId(snapshot.accounts, {
      type: item.type,
      paymentMethod: item.paymentMethod,
      maskedAccount: item.maskedAccount,
      defaultIncomeAccountId: snapshot.defaultIncomeAccountId,
      defaultExpenseAccountId: snapshot.defaultExpenseAccountId,
    });
    const counterpartyAccountId = item.counterpartyAccountId ??
      (item.type === 'credit_card_payment'
        ? suggestCreditCardAccountId(snapshot.accounts, item.maskedAccount)
        : item.type === 'transfer'
          ? snapshot.accounts.find((account) => !account.isArchived && account.type !== 'credit_card' && account.id !== accountId)?.id
          : null) ?? null;
    const matchingRefunds = snapshot.transactions.filter(
      (transaction) =>
        transaction.type === 'expense' &&
        transaction.amountPaise === item.amountPaise &&
        transaction.localDate === item.localDate &&
        remainingRefundable(transaction, snapshot.transactions) >= item.amountPaise,
    );
    const linkedTransactionId =
      item.linkedTransactionId ?? (matchingRefunds.length === 1 ? matchingRefunds[0]?.id ?? null : null);
    const linkedExpense = linkedTransactionId
      ? snapshot.transactions.find((transaction) => transaction.id === linkedTransactionId)
      : undefined;
    const categoryId =
      item.type === 'refund'
        ? linkedExpense?.categoryId ?? item.categoryId
        : item.categoryId ??
          snapshot.categories.find(
            (category) =>
              !category.isArchived &&
              category.kind === (item.type === 'income' ? 'income' : 'expense'),
          )?.id ??
          null;
    const account = snapshot.accounts.find((candidate) => candidate.id === accountId);
    return {
      type: item.type,
      amountPaise: item.amountPaise,
      localDate: item.localDate,
      localTime: item.localTime,
      merchant: item.merchant,
      paymentMethod: ['income', 'expense', 'refund'].includes(item.type)
        ? item.paymentMethod ?? (account?.type === 'cash' ? 'cash' : 'bank_transfer')
        : null,
      categoryId: ['income', 'expense'].includes(item.type) ? categoryId : null,
      accountId,
      counterpartyAccountId,
      linkedTransactionId,
    };
  };

  const smsReviewIsReady = (input: ConfirmPendingSmsInput): boolean => {
    if (!input.accountId) return false;
    if ((input.type === 'income' || input.type === 'expense') && !input.categoryId) return false;
    if ((input.type === 'income' || input.type === 'expense') && !input.paymentMethod) return false;
    if (input.type === 'refund' && !input.linkedTransactionId) return false;
    if ((input.type === 'transfer' || input.type === 'credit_card_payment') && !input.counterpartyAccountId) return false;
    return true;
  };

  const runPendingSmsAction = (id: string, action: (db: DbClient) => Promise<void>) => {
    if (processingSmsIdsRef.current.has(id)) return;
    processingSmsIdsRef.current.add(id);
    setProcessingSmsIds(new Set(processingSmsIdsRef.current));
    void dbAction(action).finally(() => {
      processingSmsIdsRef.current.delete(id);
      setProcessingSmsIds(new Set(processingSmsIdsRef.current));
    });
  };

  const confirmSmsReviewItem = (item: PendingSmsTransaction) => {
    let input: ConfirmPendingSmsInput;
    try {
      input = smsConfirmationInput(item);
    } catch (cause) {
      Alert.alert('Could not confirm', cause instanceof Error ? cause.message : 'Please try again.');
      return;
    }
    if (!smsReviewIsReady(input)) {
      Alert.alert('Complete the review', 'Tap Edit to select the required accounts, category, or original expense.');
      return;
    }
    const duplicate = snapshot?.transactions.some(
      (transaction) =>
        transaction.type === input.type &&
        transaction.amountPaise === input.amountPaise &&
        transaction.localDate === input.localDate &&
        (!input.accountId || transaction.accountId === input.accountId),
    );
    const save = () => runPendingSmsAction(item.id, (db) => confirmPendingSmsTransaction(db, item.id, input));
    if (duplicate) {
      Alert.alert(
        'Possible duplicate',
        'A transaction with the same type, amount, date, and account is already recorded.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Save anyway', onPress: save },
        ],
      );
    } else {
      save();
    }
  };

  const renderSmsReview = () => {
    if (!snapshot) return null;
    const target = resolvePendingSmsReviewTarget(snapshot.pendingSmsTransactions, pendingSmsId);
    const pendingItems = pendingSmsId
      ? (target ? [target] : [])
      : snapshot.pendingSmsTransactions;
    const targetWasRemoved = Boolean(pendingSmsId && !target);
    return (
      <View style={styles.flex}>
      <View style={styles.transactionHeader}>
        <Pressable style={styles.headerIcon} onPress={() => router.back()} accessibilityLabel="Back to settings">
          <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.pageTitle}>Bank SMS review</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.bodyText}>
          Confirm each parsed alert before it enters your ledger. Message text and OTPs are not stored.
        </Text>
        {targetWasRemoved ? (
          <Text style={styles.smallMuted}>This SMS item has already been reviewed or removed.</Text>
        ) : null}
        {pendingItems.length === 0 ? (
          <EmptyState
            title={targetWasRemoved ? 'Review item unavailable' : 'No transactions to review'}
            body={targetWasRemoved ? 'It is no longer in the pending review queue.' : 'New parsed bank alerts will appear here while detection is enabled.'}
          />
        ) : (
          pendingItems.map((item) => {
            const input = smsConfirmationInput(item);
            const duplicate = snapshot.transactions.some(
              (transaction) =>
                transaction.type === input.type &&
                transaction.amountPaise === input.amountPaise &&
                transaction.localDate === input.localDate &&
                (!input.accountId || transaction.accountId === input.accountId),
            );
            const account = snapshot.accounts.find((candidate) => candidate.id === input.accountId);
            const category = input.categoryId
              ? snapshot.categories.find((candidate) => candidate.id === input.categoryId)
              : undefined;
            const isProcessing = processingSmsIds.has(item.id);
            return (
              <Card key={item.id} styles={styles}>
                <View style={styles.rowBetween}>
                  <MoneyAmount amountPaise={item.amountPaise} hideAmounts={snapshot.hideAmounts} style={styles.sectionTitle} />
                  <Text style={styles.smallMuted}>{formatDisplayDate(item.localDate)}{item.localTime ? ` · ${item.localTime}` : ''}</Text>
                </View>
                <Text style={styles.bodyText}>
                  {item.merchant ?? labelForType(item.type)}
                </Text>
                <Text style={styles.smallMuted}>
                  Suggested: {labelForType(item.type)} · {account?.name ?? 'Choose an account'} · Confidence {item.confidence}%
                  {item.maskedAccount ? ` · Account ${item.maskedAccount}` : ''}
                  {item.referenceId ? ` · Ref ${item.referenceId}` : ''}
                  {duplicate ? ' · Possible duplicate' : ''}
                </Text>
                <Text style={styles.smallMuted}>
                  {category ? `${category.name} · ` : ''}
                  {input.paymentMethod?.replace('_', ' ') ?? 'Choose payment method'}
                </Text>
                {item.confidence < 75 ? (
                  <Text style={styles.smallMuted}>Low confidence — verify the details before confirming.</Text>
                ) : null}
                <View style={styles.loanActions}>
                  <Button label="Accept" onPress={() => confirmSmsReviewItem(item)} disabled={isProcessing} styles={styles} colors={colors} />
                  <Button label="Edit" secondary onPress={() => editSmsReviewItem(item)} disabled={isProcessing} styles={styles} colors={colors} />
                  <Button
                    label="Delete"
                    secondary
                    onPress={() => runPendingSmsAction(item.id, (db) => deletePendingSmsTransaction(db, item.id))}
                    disabled={isProcessing}
                    styles={styles}
                    colors={colors}
                  />
                </View>
              </Card>
            );
          })
        )}
        {targetWasRemoved ? (
          <Button label="View all pending reviews" secondary onPress={() => router.replace('/sms-review')} styles={styles} colors={colors} />
        ) : null}
      </ScrollView>
      </View>
    );
  };

  const addRecurring = () => {
    if (!snapshot) return;
    const expenseCategories = snapshot.categories.filter((item) => item.kind === 'expense' && !item.isArchived);
    const accounts = snapshot.accounts.filter((item) => !item.isArchived && item.type !== 'credit_card');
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
        { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'numeric' },
        {
          key: 'categoryId',
          label: 'Category',
          options: snapshot.categories
            .filter((item) => !item.isArchived)
            .map((item) => ({ label: `${item.name} (${item.kind})`, value: item.id, type: item.kind })),
        },
        { key: 'accountId', label: 'Account', options: accounts.map((item) => ({ label: item.name, value: item.id })) },
        { key: 'paymentMethod', label: 'Payment method', options: PAYMENT_OPTIONS },
        {
          key: 'frequency',
          label: 'Frequency',
          options: ['daily', 'weekly', 'monthly', 'yearly'].map((value) => ({ label: value, value })),
        },
        { key: 'nextDueDate', label: 'Next due date (DD MMM YYYY)', placeholder: formatDisplayDate(currentDate) },
        { key: 'notes', label: 'Note (optional)', placeholder: 'Add a note' },
      ],
      async (values) => {
        const db = await openDatabase();
        await requestRecurringReminderPermission();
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
        initialValues: {
          type: 'expense',
          categoryId: expenseCategories[0]?.id ?? '',
          accountId: accounts[0]?.id ?? '',
          paymentMethod: 'bank_transfer',
          frequency: 'monthly',
          nextDueDate: formatDisplayDate(currentDate),
        },
      },
    );
  };

  const editAccount = (account: Account) =>
    openForm(
      `Edit ${account.name}`,
      [
        { key: 'name', label: 'Account name' },
        { key: 'openingBalance', label: 'Opening balance (₹)', keyboardType: 'numeric' },
        ...(account.type === 'credit_card'
          ? [{ key: 'creditLimit', label: 'Credit limit (₹)', keyboardType: 'numeric' as const }]
          : []),
      ],
      async (values) => {
        const db = await openDatabase();
        await updateAccount(db, account.id, {
          name: values.name,
          openingBalancePaise: parseRupeeInput(values.openingBalance, true),
          creditLimitPaise: account.type === 'credit_card' ? parseRupeeInput(values.creditLimit || '0', true) : null,
        });
      },
      {
        submitLabel: 'Save account',
        initialValues: {
          name: account.name,
          openingBalance: paiseToRupeeInput(account.openingBalancePaise),
          creditLimit: account.creditLimitPaise == null ? '' : paiseToRupeeInput(account.creditLimitPaise),
        },
      },
    );

  const editCategory = (category: Category) =>
    openForm(
      `Edit ${category.name}`,
      [
        { key: 'name', label: 'Category name' },
        { key: 'icon', label: 'Icon', options: ICON_IDS.map((value) => ({ label: value, value })) },
        { key: 'color', label: 'Color', options: COLOR_OPTIONS.map((value) => ({ label: '●', value })) },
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
    Alert.alert('Create this transaction?', `${item.type === 'expense' ? 'Expense' : 'Income'} of ${formatPaise(item.amountPaise, snapshot?.hideAmounts)} from ${item.nextDueDate}.`, [
      { text: 'Not now', style: 'cancel' },
      {
        text: 'Create transaction',
        onPress: () =>
          void dbAction((db) => recordRecurringOccurrence(db, item.id, item.nextDueDate).then(() => undefined)),
      },
    ]);
  };

  if (shouldBlockForLoading(busy, snapshot !== null)) {
    return (
      <SafeAreaView style={styles.centered}>
        {showSlowLoading ? (
          <>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={styles.muted}>Opening your local expense database…</Text>
          </>
        ) : null}
      </SafeAreaView>
    );
  }

  if (locked) {
    return (
      <SafeAreaView style={styles.centered}>
        <MaterialCommunityIcons name="lock-outline" size={48} color={colors.accent} />
        <Text style={styles.title}>Paisa is locked</Text>
        <Text style={styles.muted}>Authenticate to see your financial information.</Text>
        <Button label="Unlock" onPress={() => void authenticateUnlock().then((unlocked) => {
          sharedUnlocked = unlocked;
          setLocked(!unlocked);
        })} styles={styles} colors={colors} />
      </SafeAreaView>
    );
  }

  if (!snapshot) {
    return (
      <SafeAreaView style={styles.centered}>
        <Text style={styles.title}>Could not open your data</Text>
        <Text style={styles.errorText}>{error ?? 'Please try again.'}</Text>
        <Button label="Retry" onPress={() => void refresh()} styles={styles} colors={colors} />
      </SafeAreaView>
    );
  }

  const activeTransactions = (() => {
    let start: string;
    let end: string;
    try {
      start = parseDateInput(transactionStart);
      end = parseDateInput(transactionEnd);
    } catch {
      return [];
    }
    if (start > end) return [];
    const parseBoundary = (value: string): number | null => {
      if (!value.trim()) return null;
      const parsed = Number(value.trim().replace(/,/g, ''));
      return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null;
    };
    const filtered = filterTransactions(snapshot.transactions, {
      categoryId: transactionCategoryFilter === 'all' ? null : transactionCategoryFilter,
      kind: transactionTypeFilter,
      dateRange: { start, end },
      search: '',
      minimumPaise: parseBoundary(minimumAmount),
      maximumPaise: parseBoundary(maximumAmount),
    });
    const query = search.trim().toLowerCase();
    return query
      ? filtered.filter((item) => {
          const category = item.categoryId ? categoryMap.get(item.categoryId)?.name ?? '' : '';
          const account = item.accountId ? accountMap.get(item.accountId)?.name ?? '' : '';
          const counterparty = item.counterpartyAccountId ? accountMap.get(item.counterpartyAccountId)?.name ?? '' : '';
          return `${category} ${account} ${counterparty}`.toLowerCase().includes(query) ||
            `${item.note ?? ''} ${item.merchant ?? ''}`.toLowerCase().includes(query);
        })
      : filtered;
  })();

  const renderTransactionList = (items: LedgerTransaction[], compact = false) => (
    <View>
      {items.length === 0 ? (
        <EmptyState title="No transactions yet" body="Your income and spending will appear here." />
      ) : (
        items.map((item) => {
          const category = item.categoryId ? categoryMap.get(item.categoryId) : undefined;
          const account = item.accountId ? accountMap.get(item.accountId) : undefined;
          const loanDirection = item.loanId ? snapshot.loans.find((loan) => loan.id === item.loanId)?.direction : undefined;
          const sign = transactionDisplaySign(item.type, loanDirection);
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${labelForType(item.type)}, ${formatPaise(item.amountPaise, snapshot.hideAmounts)}. Tap to edit.`}
              style={[styles.transactionRow, compact && styles.compactRow]}
              onPress={() => {
                if (item.type === 'loan_given' || item.type === 'loan_received' || item.type === 'loan_repayment') {
                  Alert.alert('Loan record', 'Manage loan records and repayments from the Loans tab.');
                } else {
                  startTransactionForm(item);
                }
              }}
            >
              <View style={[styles.categoryDot, { backgroundColor: category?.color ?? colors.accent }]}>
                <MaterialCommunityIcons
                  name={iconForCategory(category?.icon)}
                  size={18}
                  color="#FFFFFF"
                />
              </View>
              <View style={styles.transactionDescription}>
                <Text numberOfLines={1} style={styles.rowTitle}>
                  {category?.name ?? item.merchant ?? labelForType(item.type)}
                </Text>
                <Text numberOfLines={1} style={styles.smallMuted}>
                  {formatDisplayDate(item.localDate)} · {account?.name ?? labelForType(item.type)}
                  {item.localTime ? ` · ${item.localTime}` : ''}
                  {item.merchant && item.merchant !== category?.name ? ` · ${item.merchant}` : ''}
                  {item.note ? ` · ${item.note}` : ''}
                </Text>
              </View>
              <MoneyAmount
                amountPaise={item.amountPaise}
                hideAmounts={snapshot.hideAmounts}
                prefix={sign === '-' ? '−' : sign}
                style={[styles.amount, sign === '+' && styles.positive, sign === '-' && styles.negative]}
              />
              {item.type !== 'loan_given' && item.type !== 'loan_received' && item.type !== 'loan_repayment' && (
                <Pressable
                  style={styles.iconButton}
                  accessibilityRole="button"
                  accessibilityLabel="Delete transaction"
                  onPress={(event) => {
                    event.stopPropagation();
                    Alert.alert('Delete transaction?', 'This cannot be undone. Linked refunds and loan records are protected.', [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: () => void dbAction((db) => deleteTransaction(db, item.id)),
                      },
                    ]);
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

  const renderHome = () => {
    const categoryTotals = categoryExpenseTotals(snapshot.transactions, monthRange);
    const topCategories = [...categoryTotals.entries()]
      .filter(([, amount]) => amount > 0)
      .sort((left, right) => right[1] - left[1]);
    const shownCategories = showAllCategories ? topCategories : topCategories.slice(0, 3);
    const budgetPreview = monthlyBudgetPreview(
      snapshot.budgets,
      snapshot.overallMonthlyBudgetPaise,
      showAllBudgets,
    );
    const dueReminders = snapshot.recurring.filter((item) => item.isActive && item.nextDueDate <= currentDate);
    const pendingSmsCount = pendingSmsReviewCount(snapshot.pendingSmsTransactions);
    return (
      <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>YOUR MONEY, IN ONE PLACE</Text>
            <Text style={styles.pageTitle}>Overview</Text>
          </View>
          <Pressable style={styles.headerIcon} onPress={() => router.push('/transactions')} accessibilityLabel="All transactions">
            <MaterialCommunityIcons name="magnify" size={23} color={colors.text} />
          </Pressable>
        </View>

        <View style={styles.balanceCard}>
          <Text style={styles.balanceLabel}>Available balance</Text>
          <MoneyAmount
            amountPaise={accountBalances.filter(({ account }) => account.type !== 'credit_card' && !account.isArchived).reduce((sum, item) => sum + item.balance, 0)}
            hideAmounts={snapshot.hideAmounts}
            compact
            style={styles.balanceValue}
          />
          <View style={styles.summaryLine}>
            <SummaryItem label="Income this month" amountPaise={totals?.incomePaise ?? 0} hideAmounts={snapshot.hideAmounts} color="#B6F1DF" />
            <SummaryItem label="Expenses this month" amountPaise={totals?.expensePaise ?? 0} hideAmounts={snapshot.hideAmounts} color="#FFD0C7" />
          </View>
        </View>

        <View style={styles.metricGrid}>
          <MetricCard title="Today's spending" amountPaise={dailyTotals?.expensePaise ?? 0} hideAmounts={snapshot.hideAmounts} icon="calendar-today" styles={styles} />
          <MetricCard title="Credit card dues" amountPaise={dues} hideAmounts={snapshot.hideAmounts} icon="credit-card-outline" styles={styles} />
          <MetricCard title="Money lent" amountPaise={lentAndBorrowed.lentPaise} hideAmounts={snapshot.hideAmounts} icon="arrow-up-right" styles={styles} />
          <MetricCard title="Money borrowed" amountPaise={lentAndBorrowed.borrowedPaise} hideAmounts={snapshot.hideAmounts} icon="arrow-down-left" styles={styles} />
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Bank SMS Pending Review, ${pendingSmsCount} pending`}
          onPress={() => router.push('/sms-review')}
        >
          <View style={[styles.card, styles.smsReviewHomeCard]}>
            <View style={styles.transactionDescription}>
              <Text style={styles.rowTitle}>Bank SMS Pending Review</Text>
              <Text style={styles.smallMuted}>
                {pendingSmsCount} {pendingSmsCount === 1 ? 'transaction' : 'transactions'} to review
              </Text>
            </View>
            <MaterialCommunityIcons name="chevron-right" size={22} color={colors.accent} />
          </View>
        </Pressable>

        {dueReminders.length > 0 && (
          <Card styles={styles}>
            <SectionHeading title="Due reminders" actionLabel="Manage" onAction={() => router.replace('/settings')} styles={styles} />
            {dueReminders.map((item) => (
              <Pressable key={item.id} style={styles.reminderRow} onPress={() => confirmRecurring(item)}>
                <View style={styles.transactionDescription}>
                  <Text style={styles.rowTitle}>{item.notes || categoryMap.get(item.categoryId)?.name || 'Recurring transaction'}</Text>
                  <Text style={styles.smallMuted}>Due {formatDisplayDate(item.nextDueDate)} · Tap to review and create</Text>
                </View>
                <MoneyAmount amountPaise={item.amountPaise} hideAmounts={snapshot.hideAmounts} style={styles.amount} />
              </Pressable>
            ))}
          </Card>
        )}

        {(snapshot.budgets.length > 0 || shouldShowOverallBudget(snapshot.overallMonthlyBudgetPaise)) && <Card styles={styles}>
          <SectionHeading title="Monthly Budget" actionLabel="Edit budget" onAction={addBudget} styles={styles} />
          {shouldShowOverallBudget(snapshot.overallMonthlyBudgetPaise) && (
            <OverallBudgetRow
              title="Monthly Budget"
              spentPaise={Math.max(0, totals?.expensePaise ?? 0)}
              amountPaise={snapshot.overallMonthlyBudgetPaise!}
              hideAmounts={snapshot.hideAmounts}
              styles={styles}
              colors={colors}
            />
          )}
          {budgetPreview.visibleBudgets.length > 0 ? (
            budgetPreview.visibleBudgets.map((budget) => {
              const progress = budgetProgress(budget, snapshot.transactions);
              const category = categoryMap.get(budget.categoryId);
              const ratio = Math.min(1, Math.max(0, progress.percentUsed / 100));
              return (
                <View key={budget.id} style={styles.budgetRow}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.rowTitle}>{category?.name ?? 'Category'}</Text>
                    <Text style={[styles.smallMuted, progress.exceeded && styles.negative]}>
                      {progress.percentUsed}% {progress.exceeded ? '· Over budget' : ''}
                    </Text>
                  </View>
                  <View style={styles.progressTrack}>
                    <View style={[styles.progressFill, { width: `${ratio * 100}%`, backgroundColor: progress.exceeded ? colors.danger : colors.accent }]} />
                  </View>
                  <View style={styles.budgetAmountLine}>
                    <MoneyAmount amountPaise={progress.spentPaise} hideAmounts={snapshot.hideAmounts} style={styles.smallMuted} />
                    <Text style={styles.smallMuted}>spent of</Text>
                    <MoneyAmount amountPaise={budget.amountPaise} hideAmounts={snapshot.hideAmounts} style={styles.smallMuted} />
                    <Text style={styles.smallMuted}>·</Text>
                    <MoneyAmount amountPaise={progress.remainingPaise} hideAmounts={snapshot.hideAmounts} style={styles.smallMuted} />
                    <Text style={styles.smallMuted}>left</Text>
                  </View>
                </View>
              );
            })
          ) : null}
          {budgetPreview.hasMoreBudgets && (
            <Pressable onPress={() => setShowAllBudgets((shown) => !shown)} accessibilityRole="button">
              <Text style={styles.sectionAction}>{showAllBudgets ? 'Show less' : 'See all budgets'}</Text>
            </Pressable>
          )}
        </Card>}

        <Card styles={styles}>
          <SectionHeading title="Spending by category" actionLabel={topCategories.length > 3 ? (showAllCategories ? 'Show less' : 'See all') : undefined} onAction={() => setShowAllCategories((shown) => !shown)} styles={styles} />
          {topCategories.length === 0 ? (
            <EmptyState title="Nothing spent this month" body="Add an expense to see your category breakdown." />
          ) : (
            shownCategories.map(([id, amount]) => {
              const category = categoryMap.get(id);
              const max = topCategories[0]?.[1] ?? amount;
              return (
                <View key={id} style={styles.budgetRow}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.rowTitle}>{category?.name ?? 'Other'}</Text>
                    <MoneyAmount amountPaise={amount} hideAmounts={snapshot.hideAmounts} style={styles.smallMuted} />
                  </View>
                  <View style={styles.progressTrack}>
                    <View style={[styles.progressFill, { width: `${Math.max(3, (amount / max) * 100)}%`, backgroundColor: category?.color ?? colors.accent }]} />
                  </View>
                </View>
              );
            })
          )}
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Recent transactions" actionLabel="See all" onAction={() => router.push('/transactions')} styles={styles} />
          {renderTransactionList(snapshot.transactions.slice(0, 6), true)}
        </Card>
      </ScrollView>
      </View>
    );
  };

  const rangeForReport = (): DateRange => {
    if (reportPeriod === 'day') return { start: currentDate, end: currentDate };
    if (reportPeriod === 'week') return { start: startOfIsoWeek(currentDate), end: endOfIsoWeek(currentDate) };
    if (reportPeriod === 'year') return { start: startOfYear(currentDate), end: endOfYear(currentDate) };
    if (reportPeriod === 'custom') {
      try {
        const start = parseDateInput(customStart);
        const end = parseDateInput(customEnd);
        return start <= end ? { start, end } : monthRange;
      } catch {
        return monthRange;
      }
    }
    return monthRange;
  };

  const renderReports = () => {
    const range = rangeForReport();
    const reportTotals = incomeExpenseTotals(snapshot.transactions, range);
    const categories = [...categoryExpenseTotals(snapshot.transactions, range).entries()]
      .filter(([, amount]) => amount !== 0)
      .sort((left, right) => right[1] - left[1]);
    const methods = [...paymentMethodBreakdown(snapshot.transactions, range).entries()].sort((a, b) => b[1] - a[1]);
    const periodLabels = { day: 'Today', week: 'This week', month: 'This month', year: 'This year', custom: 'Custom period' };
    const customValid = (() => {
      try {
        return parseDateInput(customStart) <= parseDateInput(customEnd);
      } catch {
        return false;
      }
    })();
    const trend = Array.from({ length: 6 }, (_, index) => {
      const monthStart = addMonths(startOfMonth(currentDate), index - 5);
      const monthEnd = endOfMonth(monthStart);
      const monthTotal = incomeExpenseTotals(snapshot.transactions, { start: monthStart, end: monthEnd }).expensePaise;
      return {
        label: new Intl.DateTimeFormat('en-IN', { month: 'short' }).format(parseLocalDate(monthStart)),
        amount: monthTotal,
      };
    });
    const trendMaximum = Math.max(1, ...trend.map((item) => item.amount));
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>INSIGHTS</Text>
            <Text style={styles.pageTitle}>Reports</Text>
          </View>
        </View>
        <ChoiceRow choices={['day', 'week', 'month', 'year', 'custom'].map((value) => ({ label: value[0].toUpperCase() + value.slice(1), value }))} selected={reportPeriod} onSelect={(value) => setReportPeriod(value as typeof reportPeriod)} styles={styles} />
        {reportPeriod === 'custom' && (
          <View style={styles.customDates}>
            <CalendarDateField
              value={customStart}
              onChange={setCustomStart}
              label="Start date"
              allowClear={false}
              colors={colors}
              styles={styles}
            />
            <CalendarDateField
              value={customEnd}
              onChange={setCustomEnd}
              label="End date"
              allowClear={false}
              colors={colors}
              styles={styles}
            />
            {!customValid && <Text style={styles.errorText}>Enter a valid date range using DD MMM YYYY.</Text>}
          </View>
        )}
        <Card styles={styles}>
          <Text style={styles.cardKicker}>{periodLabels[reportPeriod]} · {formatDisplayDate(range.start)} – {formatDisplayDate(range.end)}</Text>
          <View style={styles.reportStats}>
            <ReportStat label="Income" amountPaise={reportTotals.incomePaise} hideAmounts={snapshot.hideAmounts} color={colors.positive} styles={styles} />
            <ReportStat label="Expenses" amountPaise={reportTotals.expensePaise} hideAmounts={snapshot.hideAmounts} color={colors.danger} styles={styles} />
            <ReportStat label="Net cash flow" amountPaise={reportTotals.netPaise} hideAmounts={snapshot.hideAmounts} color={reportTotals.netPaise < 0 ? colors.danger : colors.positive} styles={styles} />
          </View>
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Category breakdown" styles={styles} />
          {categories.length === 0 ? <EmptyState title="No activity in this period" body="Your category report will show up when you add transactions." /> :
            categories.map(([id, amount]) => (
              <View key={id} style={styles.reportRow}>
                <View style={styles.transactionDescription}>
                  <Text style={styles.rowTitle}>{categoryMap.get(id)?.name ?? 'Other'}</Text>
                  <Text style={styles.smallMuted}>{amount < 0 ? 'Net refunds' : 'Expenses after refunds'}</Text>
                </View>
                <MoneyAmount amountPaise={amount} hideAmounts={snapshot.hideAmounts} style={styles.amount} />
              </View>
            ))}
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Six-month spending trend" styles={styles} />
          {trend.map((item, index) => (
            <View key={`${item.label}-${index}`} style={styles.trendRow}>
              <Text style={styles.smallMuted}>{item.label}</Text>
              <View style={styles.trendBarTrack}>
                <View style={[styles.trendBar, { width: `${Math.max(2, (Math.max(0, item.amount) / trendMaximum) * 100)}%` }]} />
              </View>
              <MoneyAmount amountPaise={item.amount} hideAmounts={snapshot.hideAmounts} compact style={styles.trendAmount} />
            </View>
          ))}
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Payment methods" styles={styles} />
          {methods.length === 0 ? <EmptyState title="No payments to report" body="Payment breakdowns are based on recorded expenses." /> :
            methods.map(([method, amount]) => (
              <View key={method} style={styles.reportRow}>
                <Text style={styles.rowTitle}>{methodLabel(method)}</Text>
                <MoneyAmount amountPaise={amount} hideAmounts={snapshot.hideAmounts} style={styles.amount} />
              </View>
            ))}
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Loans and cards" styles={styles} />
          <ReportRow label="Outstanding lent" amountPaise={lentAndBorrowed.lentPaise} hideAmounts={snapshot.hideAmounts} styles={styles} />
          <ReportRow label="Outstanding borrowed" amountPaise={lentAndBorrowed.borrowedPaise} hideAmounts={snapshot.hideAmounts} styles={styles} />
          <ReportRow label="Credit card dues" amountPaise={dues} hideAmounts={snapshot.hideAmounts} styles={styles} />
        </Card>
      </ScrollView>
    );
  };

  const renderLoans = () => {
    const renderLoanGroup = (direction: Loan['direction'], title: string) => {
      const loans = snapshot.loans.filter((item) => item.direction === direction);
      const expanded = direction === 'lent' ? showAllGivenLoans : showAllTakenLoans;
      const shownLoans = expanded ? loans : loans.slice(0, 3);
      return (
        <Card styles={styles}>
          <SectionHeading
            title={title}
            actionLabel={loans.length > 3 ? (expanded ? 'Show less' : 'See all') : undefined}
            onAction={() =>
              direction === 'lent'
                ? setShowAllGivenLoans((shown) => !shown)
                : setShowAllTakenLoans((shown) => !shown)
            }
            styles={styles}
          />
          {loans.length === 0 ? <EmptyState title="No loans recorded" body="Add a loan to track repayments and outstanding balances." /> :
            shownLoans.map((loan) => {
              const repayments = snapshot.repayments.filter((item) => item.loanId === loan.id);
              const repaymentsWithBalance = repaymentsWithRemainingBalance(loan, repayments);
              const outstanding = loanOutstanding(loan, repayments);
              const overdue = loan.dueDate && loan.dueDate < currentDate && outstanding > 0;
              return (
                <View key={loan.id} style={styles.loanCard}>
                  <View style={styles.rowBetween}>
                    <View>
                      <Text style={styles.rowTitle}>{loan.personName}</Text>
                      <Text style={styles.smallMuted}>Started {formatDisplayDate(loan.localDate)}{loan.dueDate ? ` · Due ${formatDisplayDate(loan.dueDate)}` : ''}</Text>
                    </View>
                    <Text style={[styles.statusTag, overdue ? styles.overdueTag : styles.activeTag]}>
                      {loan.isSettled ? 'Settled' : outstanding <= 0 ? 'Repaid' : overdue ? 'Overdue' : 'Active'}
                    </Text>
                  </View>
                  <View style={styles.rowBetween}>
                    <View>
                      <Text style={styles.smallMuted}>Outstanding</Text>
                      <MoneyAmount amountPaise={outstanding} hideAmounts={snapshot.hideAmounts} style={styles.loanAmount} />
                    </View>
                    <View style={styles.loanActions}>
                      {outstanding > 0 && !loan.isSettled && (
                        <Button small label="Repayment" onPress={() => addRepaymentForm(loan)} styles={styles} colors={colors} />
                      )}
                      {loan.isSettled && (
                        <Button small secondary label="Reopen" onPress={() => void dbAction((db) => setLoanSettled(db, loan.id, false))} styles={styles} colors={colors} />
                      )}
                    </View>
                  </View>
                  {loan.notes ? <Text style={styles.smallMuted}>{loan.notes}</Text> : null}
                  {repayments.length > 0 && (
                    <View style={styles.repaymentHistory}>
                      <Text style={styles.formLabel}>Repayment history</Text>
                      {repaymentsWithBalance.map((repayment) => (
                        <View key={repayment.id} style={styles.repaymentRow}>
                          <View style={styles.transactionDescription}>
                            <Text style={styles.rowTitle}>{formatDisplayDate(repayment.localDate)}</Text>
                            <Text style={styles.smallMuted}>{repayment.note || accountMap.get(repayment.accountId)?.name || 'Repayment account'}</Text>
                            <Text style={styles.smallMuted}>Remaining balance: {formatPaise(repayment.remainingBalancePaise, snapshot.hideAmounts)}</Text>
                          </View>
                          <MoneyAmount amountPaise={repayment.amountPaise} hideAmounts={snapshot.hideAmounts} style={styles.amount} />
                          <Pressable
                            style={styles.iconButton}
                            accessibilityLabel="Delete repayment"
                            onPress={() =>
                              Alert.alert('Delete repayment?', 'The outstanding loan balance will be recalculated.', [
                                { text: 'Cancel', style: 'cancel' },
                                {
                                  text: 'Delete',
                                  style: 'destructive',
                                  onPress: () => void dbAction((db) => deleteRepayment(db, repayment.id)),
                                },
                              ])
                            }
                          >
                            <MaterialCommunityIcons name="delete-outline" size={19} color={colors.danger} />
                          </Pressable>
                        </View>
                      ))}
                    </View>
                  )}
                  <Pressable
                    style={styles.loanDelete}
                    onPress={() =>
                      Alert.alert('Delete loan?', 'Loans with repayment history cannot be deleted.', [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Delete',
                          style: 'destructive',
                          onPress: () => void dbAction((db) => deleteLoan(db, loan.id)),
                        },
                      ])
                    }
                    accessibilityRole="button"
                  >
                    <Text style={styles.smallMuted}>Delete loan</Text>
                  </Pressable>
                </View>
              );
            })}
        </Card>
      );
    };
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>LENDING & BORROWING</Text>
            <Text style={styles.pageTitle}>Loans</Text>
          </View>
          <Button label="＋ Add loan" onPress={addLoan} styles={styles} colors={colors} />
        </View>
        <View style={styles.metricGrid}>
          <MetricCard title="Money lent" amountPaise={lentAndBorrowed.lentPaise} hideAmounts={snapshot.hideAmounts} icon="arrow-up-right" styles={styles} />
          <MetricCard title="Money borrowed" amountPaise={lentAndBorrowed.borrowedPaise} hideAmounts={snapshot.hideAmounts} icon="arrow-down-left" styles={styles} />
        </View>
        {renderLoanGroup('lent', 'Money lent')}
        {renderLoanGroup('borrowed', 'Money borrowed')}
      </ScrollView>
    );
  };

  const renderSettings = () => {
    const displayedAccounts = snapshot.accounts;
    const expenseCategories = snapshot.categories.filter((item) => item.kind === 'expense');
    const incomeCategories = snapshot.categories.filter((item) => item.kind === 'income');
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>PREFERENCES</Text>
            <Text style={styles.pageTitle}>Settings</Text>
          </View>
        </View>
        <Card styles={styles}>
          <SectionHeading title="Privacy & appearance" styles={styles} />
          <SettingRow label="Hide monetary amounts" detail="Mask balances across the app" styles={styles}>
            <Switch
              value={snapshot.hideAmounts}
              onValueChange={(value) => void dbAction((db) => setHideAmounts(db, value))}
              trackColor={{ true: colors.accent }}
            />
          </SettingRow>
          <Text style={styles.formLabel}>Theme</Text>
          <ChoiceRow
            choices={['system', 'light', 'dark'].map((value) => ({ label: value[0].toUpperCase() + value.slice(1), value }))}
            selected={snapshot.themeMode}
            onSelect={(value) => void dbAction((db) => setThemeMode(db, value as ThemeMode))}
            styles={styles}
          />
          <SettingRow
            label="Biometric app lock"
            detail={biometricEnabled ? 'Require authentication to open the app' : 'Secure the app with your device biometrics'}
            styles={styles}
          >
            <Switch
              value={biometricEnabled}
              onValueChange={(value) => {
                void setBiometricLockEnabled(value)
                  .then(() => setBiometricEnabled(value))
                  .catch((cause: unknown) => Alert.alert('Biometric lock', cause instanceof Error ? cause.message : 'Could not update lock'));
              }}
              trackColor={{ true: colors.accent }}
            />
          </SettingRow>
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Bank transaction SMS" styles={styles} />
          <Text style={styles.bodyText}>
            Detection runs only on this Android phone. Paisa parses incoming transaction alerts locally, never reads your inbox, and does not save SMS text, OTPs, or sender numbers.
          </Text>
          <SettingRow
            label="Detect transaction alerts"
            detail={
              smsPermissionGranted
                ? 'Permission granted; every match waits for your review'
                : snapshot.smsDetectionEnabled
                  ? 'Permission is missing or revoked; detection is paused'
                  : 'Enable to request Android SMS permission'
            }
            styles={styles}
          >
            <Switch
              value={snapshot.smsDetectionEnabled && smsPermissionGranted}
              onValueChange={(value) => void toggleSmsDetection(value)}
              trackColor={{ true: colors.accent }}
            />
          </SettingRow>
          <Text style={styles.formLabel}>SMS Detection Status</Text>
          <Text style={styles.smallMuted}>
            Receiver: Declared for SMS_RECEIVED in the Android manifest; delivery requires installed-build verification.
          </Text>
          <Text style={styles.smallMuted}>
            Permission: {smsPermissionGranted ? 'Granted' : 'Missing'}
          </Text>
          <Text style={styles.smallMuted}>
            Last SMS received: {snapshot.smsLastReceivedAt
              ? new Date(Number(snapshot.smsLastReceivedAt)).toLocaleString()
              : 'No SMS event has reached Paisa yet'}
          </Text>
          <Text style={styles.smallMuted}>
            Last processing status: {snapshot.smsLastProcessingStatus ?? 'Waiting for an SMS event'}
          </Text>
          {snapshot.smsLastFailureReason ? (
            <Text style={styles.errorText}>
              Last failure: {smsFailureMessage(snapshot.smsLastFailureReason)}
            </Text>
          ) : null}
          {!smsPermissionGranted ? (
            <Text style={styles.errorText}>Grant Android SMS permission to receive transaction alerts.</Text>
          ) : snapshot.smsDetectionEnabled && !snapshot.smsLastReceivedAt ? (
            <Text style={styles.smallMuted}>
              If SMS Detection Status remains unchanged after a bank alert, verify that Android delivered SMS_RECEIVED to Paisa.
            </Text>
          ) : null}
          <Button
            label={`Review pending transactions (${snapshot.pendingSmsTransactions.length})`}
            secondary
            onPress={() => router.push('/sms-review')}
            styles={styles}
            colors={colors}
          />
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Loan due reminders" styles={styles} />
          <SettingRow
            label="Notify on a loan's due date"
            detail={snapshot.loanDueNotificationsEnabled ? 'Each active loan due date is scheduled at the selected time' : 'Notifications are off'}
            styles={styles}
          >
            <Switch
              value={snapshot.loanDueNotificationsEnabled}
              onValueChange={(value) => void toggleLoanDueNotifications(value)}
              trackColor={{ true: colors.accent }}
            />
          </SettingRow>
          <Button
            label={`Daily reminder time · ${snapshot.loanDueReminderTime}`}
            secondary
            onPress={editLoanDueReminderTime}
            styles={styles}
            colors={colors}
          />
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Accounts" actionLabel="Add" onAction={addAccount} styles={styles} />
          {displayedAccounts.length === 0 ? <EmptyState title="No accounts" body="Add a cash or bank account to record transactions." /> :
            displayedAccounts.map((account) => {
              const balance = accountBalances.find((item) => item.account.id === account.id)?.balance ?? 0;
              return (
                <View key={account.id} style={styles.manageRow}>
                  <Pressable
                    style={styles.transactionDescription}
                    onPress={() => {
                      router.push('/transactions');
                    }}
                  >
                    <Text style={styles.rowTitle}>{account.name}{account.isArchived ? ' · Archived' : ''}</Text>
                    <Text style={styles.smallMuted}>{account.type.replace('_', ' ')}</Text>
                  </Pressable>
                  <MoneyAmount amountPaise={balance} hideAmounts={snapshot.hideAmounts} style={styles.amount} />
                  <Pressable onPress={() => editAccount(account)} style={styles.iconButton} accessibilityLabel={`Edit ${account.name}`}>
                    <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      Alert.alert(`${account.isArchived ? 'Restore' : 'Archive'} account?`, 'Existing transactions remain unchanged.', [
                        { text: 'Cancel', style: 'cancel' },
                        { text: account.isArchived ? 'Restore' : 'Archive', onPress: () => void dbAction((db) => archiveAccount(db, account.id, !account.isArchived)) },
                      ])
                    }
                    style={styles.iconButton}
                    accessibilityLabel={`${account.isArchived ? 'Restore' : 'Archive'} ${account.name}`}
                  >
                    <MaterialCommunityIcons name={account.isArchived ? 'archive-arrow-up-outline' : 'archive-outline'} size={19} color={colors.muted} />
                  </Pressable>
                </View>
              );
            })}
          <Text style={styles.formLabel}>Default expense account</Text>
          <ChoiceRow
            choices={snapshot.accounts
              .filter((item) => !item.isArchived && item.type !== 'credit_card')
              .map((item) => ({ label: item.name, value: item.id }))}
            selected={snapshot.defaultExpenseAccountId ?? ''}
            onSelect={(value) => void dbAction((db) => setDefaultExpenseAccount(db, value))}
            styles={styles}
          />
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Categories" actionLabel="Add" onAction={addCategory} styles={styles} />
          {[...expenseCategories, ...incomeCategories].map((category) => (
            <View key={category.id} style={styles.manageRow}>
              <View style={styles.transactionDescription}>
                <Text style={styles.rowTitle}>{category.name}{category.isArchived ? ' · Archived' : ''}</Text>
                <Text style={styles.smallMuted}>{category.kind}</Text>
              </View>
              <Pressable onPress={() => editCategory(category)} style={styles.iconButton} accessibilityLabel={`Edit ${category.name}`}>
                <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
              </Pressable>
              <Pressable
                onPress={() =>
                  Alert.alert(`${category.isArchived ? 'Restore' : 'Archive'} category?`, 'Historical transactions will keep this category.', [
                    { text: 'Cancel', style: 'cancel' },
                    { text: category.isArchived ? 'Restore' : 'Archive', onPress: () => void dbAction((db) => archiveCategory(db, category.id, !category.isArchived)) },
                  ])
                }
                style={styles.iconButton}
                accessibilityLabel={`${category.isArchived ? 'Restore' : 'Archive'} ${category.name}`}
              >
                <MaterialCommunityIcons name={category.isArchived ? 'archive-arrow-up-outline' : 'archive-outline'} size={19} color={colors.muted} />
              </Pressable>
            </View>
          ))}
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Budgets & reminders" styles={styles} />
          <Button label="Set a monthly budget" onPress={addBudget} styles={styles} colors={colors} />
          <Button label="Add recurring reminder" onPress={addRecurring} styles={styles} colors={colors} />
          {snapshot.recurring.map((item) => (
            <View key={item.id} style={styles.reminderRow}>
              <View style={styles.transactionDescription}>
                <Text style={styles.rowTitle}>{item.notes || categoryMap.get(item.categoryId)?.name || 'Recurring'}</Text>
                <Text style={styles.smallMuted}>{item.frequency} · next {formatDisplayDate(item.nextDueDate)}</Text>
              </View>
              <Pressable
                onPress={() =>
                  Alert.alert('Remove reminder?', 'This will not delete any transactions already created.', [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Remove',
                      style: 'destructive',
                      onPress: () => void dbAction(async (db) => {
                        await deleteRecurring(db, item.id);
                      }),
                    },
                  ])
                }
                style={styles.iconButton}
                accessibilityLabel="Remove reminder"
              >
                <MaterialCommunityIcons name="close" size={20} color={colors.muted} />
              </Pressable>
            </View>
          ))}
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Backup & export" styles={styles} />
          <Button label="Create full backup" onPress={() => void exportBackup()} styles={styles} colors={colors} />
          <Button
            label="Restore from backup"
            secondary
            styles={styles}
            colors={colors}
            onPress={() =>
              Alert.alert('Restore local data?', 'Choose a backup file. Restoring replaces the current ledger.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Choose file', onPress: () => void importBackup() },
              ])
            }
          />
          <Button
            label="Export transactions as CSV"
            secondary
            styles={styles}
            colors={colors}
            onPress={() =>
              void openDatabase()
                .then(exportTransactionsCsv)
                .then((csv) => exportFile(`expense-transactions-${currentDate}.csv`, csv, 'text/csv'))
                .catch((cause: unknown) => Alert.alert('CSV export failed', cause instanceof Error ? cause.message : 'Could not export transactions'))
            }
          />
          <Button label="Clear all financial data" secondary onPress={confirmClearFinancialData} styles={styles} colors={colors} />
          <Text style={styles.smallMuted}>Backups and exports are created locally and shared only when you choose an app.</Text>
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Android widget" styles={styles} />
          <Text style={styles.bodyText}>Add the Paisa widget from your Android home screen to view spending and record an expense. The widget uses the same local SQLite ledger.</Text>
          <Text style={styles.smallMuted}>Widget actions are available in an Android development or production build, not in Expo Go.</Text>
        </Card>
      </ScrollView>
    );
  };

  return (
    <SafeAreaView style={styles.appRoot} edges={['top', 'left', 'right']}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      {error ? (
        <Pressable style={styles.errorBanner} onPress={() => setError(null)}>
          <Text style={styles.errorBannerText}>{error} · Tap to dismiss</Text>
        </Pressable>
      ) : null}
      <View style={styles.screen}>
        {showSmsReview ? (
          renderSmsReview()
        ) : showTransactions ? (
          <View style={styles.flex}>
            <View style={styles.transactionHeader}>
              <Pressable style={styles.headerIcon} onPress={() => router.back()} accessibilityLabel="Back">
                <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
              </Pressable>
              <Text style={styles.pageTitle}>Transactions</Text>
              <Pressable style={styles.headerIcon} onPress={() => startTransactionForm()} accessibilityLabel="Add transaction">
                <MaterialCommunityIcons name="plus" size={24} color={colors.accent} />
              </Pressable>
            </View>
            <View style={styles.transactionFilters}>
              <TextInput
                style={styles.searchInput}
                value={search}
                onChangeText={setSearch}
                placeholder="Search notes, merchants, categories, accounts"
                placeholderTextColor={colors.muted}
                accessibilityLabel="Search transactions"
              />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
                <Chip label="All" selected={transactionTypeFilter === 'all'} onPress={() => setTransactionTypeFilter('all')} styles={styles} />
                <Chip label="Expense" selected={transactionTypeFilter === 'expense'} onPress={() => setTransactionTypeFilter('expense')} styles={styles} />
                <Chip label="Income" selected={transactionTypeFilter === 'income'} onPress={() => setTransactionTypeFilter('income')} styles={styles} />
                <Chip label="Loans" selected={transactionTypeFilter === 'loans'} onPress={() => setTransactionTypeFilter('loans')} styles={styles} />
              </ScrollView>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
                <Chip label="Any category" selected={transactionCategoryFilter === 'all'} onPress={() => setTransactionCategoryFilter('all')} styles={styles} />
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
            <ScrollView contentContainerStyle={styles.transactionResults}>{renderTransactionList(activeTransactions)}</ScrollView>
          </View>
        ) : (
          <View style={styles.flex}>
            {tab === 'home'
              ? renderHome()
              : tab === 'reports'
                ? renderReports()
                : tab === 'loans'
                  ? renderLoans()
                  : renderSettings()}
          </View>
        )}
      </View>
      {!showTransactions && !showSmsReview && (
        <View style={styles.bottomBar}>
          <TabButton label="Home" icon="home-variant-outline" selected={tab === 'home'} onPress={() => router.replace('/')} styles={styles} />
          <TabButton label="Reports" icon="chart-donut" selected={tab === 'reports'} onPress={() => router.replace('/reports')} styles={styles} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add transaction"
            style={styles.addButton}
            onPress={() => startTransactionForm()}
          >
            <MaterialCommunityIcons name="plus" size={27} color="#FFFFFF" />
          </Pressable>
          <TabButton label="Loans" icon="swap-horizontal" selected={tab === 'loans'} onPress={() => router.replace('/loans')} styles={styles} />
          <TabButton label="Settings" icon="cog-outline" selected={tab === 'settings'} onPress={() => router.replace('/settings')} styles={styles} />
        </View>
      )}
      {form && (
        <FormSheet
          key={form.key}
          request={form}
          colors={colors}
          styles={styles}
          onClose={() => {
            setForm(null);
            if (isWidgetAddRoute) router.replace('/');
          }}
        />
      )}
    </SafeAreaView>
  );
}

function FormSheet({
  request,
  colors,
  styles,
  onClose,
}: {
  request: FormRequest;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(request.initialValues ?? {});
  const [saving, setSaving] = useState(false);
  const [hasEdited, setHasEdited] = useState(false);
  const submissionInProgress = useRef(false);
  const selectedType = values.type ?? request.initialValues?.type ?? 'expense';
  const validationError = request.validate?.(values) ?? null;
  const secondaryValidationError = request.validateSecondary?.(values) ?? null;
  const updateValue = (key: string, value: string) => {
    setHasEdited(true);
    setValues((current) => ({ ...current, [key]: value }));
  };
  const visibleFields = request.fields.filter((field) => {
    if (field.key === 'categoryId') return selectedType === 'income' || selectedType === 'expense';
    if (field.key === 'linkedTransactionId') return selectedType === 'refund';
    if (field.key === 'counterpartyAccountId') return selectedType === 'transfer' || selectedType === 'credit_card_payment';
    if (field.key === 'paymentMethod') return selectedType === 'income' || selectedType === 'expense' || selectedType === 'refund';
    return true;
  });
  const optionsFor = (field: FormField): Choice[] => {
    const options = field.options ?? [];
    if (field.key === 'categoryId') {
      const expectedKind = selectedType === 'income' ? 'income' : 'expense';
      return options.filter((option) => !option.type || option.type === expectedKind);
    }
    if (field.key === 'accountId') {
      if (request.smsReviewForm && selectedType === 'income') {
        return options.filter((option) => option.type !== 'credit_card');
      }
      return options.filter((option) =>
        selectedType === 'transfer' || selectedType === 'credit_card_payment'
          ? option.type !== 'credit_card'
          : true,
      );
    }
    if (field.key === 'counterpartyAccountId') {
      return options.filter((option) =>
        selectedType === 'credit_card_payment'
          ? option.type === 'credit_card'
          : option.type !== 'credit_card',
      );
    }
    return options;
  };
  const chooseOption = (field: FormField, option: Choice) => {
    setHasEdited(true);
    setValues((current) => {
      if (field.key !== 'type') return { ...current, [field.key]: option.value };
      const categoryKind = option.value === 'income' ? 'income' : 'expense';
      const firstCategory = request.fields.find((item) => item.key === 'categoryId')?.options
        ?.find((candidate) => candidate.type === categoryKind)?.value;
      const firstAsset = request.fields.find((item) => item.key === 'accountId')?.options
        ?.find((candidate) => candidate.type === 'cash' || candidate.type === 'bank' || candidate.type === 'savings')?.value;
      const firstCard = request.fields.find((item) => item.key === 'counterpartyAccountId')?.options
        ?.find((candidate) => candidate.type === 'credit_card')?.value;
      const firstRefundableExpense = request.fields.find((item) => item.key === 'linkedTransactionId')?.options?.[0]?.value;
      return {
        ...current,
        type: option.value,
        categoryId: firstCategory ?? '',
        linkedTransactionId: option.value === 'refund' ? firstRefundableExpense ?? '' : '',
        accountId: firstAsset ?? current.accountId ?? '',
        counterpartyAccountId: option.value === 'credit_card_payment' ? firstCard ?? '' : '',
      };
    });
  };
  const submit = async () => {
    if (saving || submissionInProgress.current) return;
    if (validationError) {
      Alert.alert('Check your details', validationError);
      return;
    }
    submissionInProgress.current = true;
    setSaving(true);
    try {
      await request.onSubmit(values);
      onClose();
    } catch (cause) {
      Alert.alert('Check your details', cause instanceof Error ? cause.message : 'Please review the form');
    } finally {
      submissionInProgress.current = false;
      setSaving(false);
    }
  };
  const runSecondaryAction = async () => {
    if (saving || submissionInProgress.current || !request.onSecondaryAction) return;
    if (secondaryValidationError) {
      Alert.alert('Check your details', secondaryValidationError);
      return;
    }
    submissionInProgress.current = true;
    setSaving(true);
    try {
      await request.onSecondaryAction(values);
      onClose();
    } catch (cause) {
      Alert.alert('Could not settle loan', cause instanceof Error ? cause.message : 'Please review the repayment details');
    } finally {
      submissionInProgress.current = false;
      setSaving(false);
    }
  };
  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === 'android' ? undefined : 'padding'}>
        <View style={styles.formSheet}>
          <View style={styles.modalHandle} />
          <View style={styles.modalHeader}>
            <View style={styles.flex}>
              <Text style={styles.modalTitle}>{request.title}</Text>
              {request.description ? <Text style={styles.smallMuted}>{request.description}</Text> : null}
            </View>
            <Pressable style={styles.iconButton} onPress={onClose} accessibilityLabel="Close">
              <MaterialCommunityIcons name="close" size={23} color={colors.muted} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.formContent}>
            {visibleFields.map((field) => (
              <View key={field.key}>
                <Text style={styles.formLabel}>
                  {field.key === 'accountId' && selectedType === 'credit_card_payment'
                    ? 'Pay from account'
                    : field.key === 'accountId' && selectedType === 'transfer'
                      ? 'From account'
                      : field.key === 'counterpartyAccountId' && selectedType === 'transfer'
                        ? 'To account'
                        : field.key === 'counterpartyAccountId'
                          ? 'Credit card'
                          : field.label}
                </Text>
                {field.options ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.choiceRow}>
                    {optionsFor(field).map((option) => (
                      <Chip
                        key={option.value}
                        label={option.label}
                        selected={values[field.key] === option.value}
                        onPress={() => chooseOption(field, option)}
                        styles={styles}
                      />
                    ))}
                  </ScrollView>
                ) : /date/i.test(field.key) ? (
                  <CalendarDateField
                    value={values[field.key] ?? ''}
                    onChange={(value) => updateValue(field.key, value)}
                    label={field.placeholder ?? field.label}
                    colors={colors}
                    styles={styles}
                  />
                ) : (
                  <TextInput
                    style={[styles.textInput, field.multiline && styles.multilineInput]}
                    placeholder={field.placeholder}
                    placeholderTextColor={colors.muted}
                    value={values[field.key] ?? ''}
                    onChangeText={(text) => updateValue(field.key, text)}
                    keyboardType={field.keyboardType}
                    multiline={field.multiline}
                    accessibilityLabel={field.label}
                    autoCapitalize={field.key.includes('Date') || field.key.includes('date') ? 'none' : 'sentences'}
                  />
                )}
              </View>
            ))}
            {hasEdited && validationError ? (
              <Text style={[styles.smallMuted, { color: colors.danger }]}>{validationError}</Text>
            ) : null}
            <Button
              label={saving ? 'Saving…' : request.submitLabel ?? 'Save'}
              onPress={() => void submit()}
              disabled={saving || Boolean(validationError)}
              styles={styles}
              colors={colors}
            />
            {request.secondaryActionLabel && request.onSecondaryAction ? (
              <>
                {hasEdited && secondaryValidationError ? (
                  <Text style={[styles.smallMuted, { color: colors.danger }]}>{secondaryValidationError}</Text>
                ) : null}
                <Button
                  label={request.secondaryActionLabel}
                  secondary
                  onPress={() => void runSecondaryAction()}
                  disabled={saving || Boolean(secondaryValidationError)}
                  styles={styles}
                  colors={colors}
                />
              </>
            ) : null}
            <Pressable style={styles.cancelButton} onPress={onClose}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function CalendarDateField({
  value,
  onChange,
  label,
  allowClear = true,
  colors,
  styles,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  allowClear?: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
}) {
  const [visible, setVisible] = useState(false);
  const today = toLocalDateString();
  const selectedDate = (() => {
    try {
      return safeLocalDate(parseDateInput(value), today);
    } catch {
      return today;
    }
  })();
  const [month, setMonth] = useState(selectedDate.slice(0, 7));
  const [yearText, monthText] = month.split('-');
  const year = Number(yearText);
  const monthIndex = Number(monthText) - 1;
  const monthStart = new Date(year, monthIndex, 1);
  const offset = (monthStart.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const days = Array.from({ length: 42 }, (_, index) => {
    const day = index - offset + 1;
    return day > 0 && day <= daysInMonth ? day : null;
  });

  return (
    <>
      <View style={styles.datePickerField}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          style={styles.datePickerButton}
          onPress={() => {
            setMonth(selectedDate.slice(0, 7));
            setVisible(true);
          }}
        >
          <MaterialCommunityIcons name="calendar-month-outline" size={18} color={colors.accent} />
          <Text numberOfLines={1} style={styles.datePickerText}>{value || label}</Text>
        </Pressable>
        {allowClear && value ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Clear date" style={styles.dateClearButton} onPress={() => onChange('')}>
            <MaterialCommunityIcons name="close" size={18} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
      <Modal visible={visible} transparent animationType="fade" onRequestClose={() => setVisible(false)}>
        <View style={styles.calendarBackdrop}>
          <View style={styles.calendarCard}>
            <View style={styles.rowBetween}>
              <Pressable style={styles.iconButton} accessibilityLabel="Previous month" onPress={() => setMonth(toLocalDateString(new Date(year, monthIndex - 1, 1)).slice(0, 7))}>
                <MaterialCommunityIcons name="chevron-left" size={24} color={colors.text} />
              </Pressable>
              <Text style={styles.rowTitle}>{new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(monthStart)}</Text>
              <Pressable
                style={[styles.iconButton, month >= today.slice(0, 7) && styles.calendarDisabledControl]}
                accessibilityLabel="Next month"
                accessibilityState={{ disabled: month >= today.slice(0, 7) }}
                disabled={month >= today.slice(0, 7)}
                onPress={() => setMonth(toLocalDateString(new Date(year, monthIndex + 1, 1)).slice(0, 7))}
              >
                <MaterialCommunityIcons name="chevron-right" size={24} color={colors.text} />
              </Pressable>
            </View>
            <View style={styles.calendarGrid}>
              {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, index) => (
                <Text key={`${day}-${index}`} style={styles.calendarWeekday}>{day}</Text>
              ))}
              {days.map((day, index) => {
                if (day === null) return <View key={`empty-${index}`} style={styles.calendarDayCell} />;
                const date = toLocalDateString(new Date(year, monthIndex, day));
                const selected = date === selectedDate;
                const future = date > today;
                return (
                  <Pressable
                    key={date}
                    accessibilityRole="button"
                    accessibilityLabel={formatDisplayDate(date)}
                    accessibilityState={{ selected, disabled: future }}
                    disabled={future}
                    style={[styles.calendarDayCell, selected && styles.calendarSelectedDay, future && styles.calendarDisabledDay]}
                    onPress={() => {
                      onChange(formatDisplayDate(date));
                      setVisible(false);
                    }}
                  >
                    <Text style={[styles.calendarDayText, selected && styles.calendarSelectedDayText, future && styles.calendarDisabledDayText]}>{day}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Button label="Cancel" secondary onPress={() => setVisible(false)} styles={styles} colors={colors} />
          </View>
        </View>
      </Modal>
    </>
  );
}

function OverallBudgetRow({
  title,
  spentPaise,
  amountPaise,
  hideAmounts,
  styles,
  colors,
}: {
  title: string;
  spentPaise: number;
  amountPaise: number;
  hideAmounts: boolean;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  const percentUsed = Math.round((spentPaise * 100) / amountPaise);
  const exceeded = spentPaise > amountPaise;
  const remainingPaise = Math.max(0, amountPaise - spentPaise);

  return (
    <View style={styles.budgetRow}>
      <View style={styles.rowBetween}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={[styles.smallMuted, exceeded && styles.negative]}>
          {percentUsed}% {exceeded ? '· Over budget' : ''}
        </Text>
      </View>
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${Math.min(100, percentUsed)}%`,
              backgroundColor: exceeded ? colors.danger : colors.accent,
            },
          ]}
        />
      </View>
      <View style={styles.budgetAmountLine}>
        <MoneyAmount amountPaise={spentPaise} hideAmounts={hideAmounts} style={styles.smallMuted} />
        <Text style={styles.smallMuted}>spent of</Text>
        <MoneyAmount amountPaise={amountPaise} hideAmounts={hideAmounts} style={styles.smallMuted} />
        <Text style={styles.smallMuted}>·</Text>
        <MoneyAmount amountPaise={remainingPaise} hideAmounts={hideAmounts} style={styles.smallMuted} />
        <Text style={styles.smallMuted}>left</Text>
      </View>
    </View>
  );
}

type Palette = {
  background: string;
  surface: string;
  surfaceAlt: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
  accentSoft: string;
  positive: string;
  danger: string;
};

const LIGHT: Palette = {
  background: '#F5F7F6',
  surface: '#FFFFFF',
  surfaceAlt: '#EEF3F1',
  text: '#182321',
  muted: '#71807C',
  border: '#E4EBE8',
  accent: '#0E7668',
  accentSoft: '#E2F3EE',
  positive: '#11845B',
  danger: '#C34839',
};
const DARK: Palette = {
  background: '#101816',
  surface: '#1A2421',
  surfaceAlt: '#24312D',
  text: '#F0F5F2',
  muted: '#9AA9A3',
  border: '#2D3A36',
  accent: '#59C7A8',
  accentSoft: '#213B34',
  positive: '#6AD1A5',
  danger: '#FF8A78',
};

function makeStyles(c: Palette) {
  return StyleSheet.create({
    appRoot: { flex: 1, backgroundColor: c.background },
    screen: { flex: 1 },
    flex: { flex: 1 },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 28, backgroundColor: c.background },
    content: { paddingHorizontal: 18, paddingTop: 16, paddingBottom: 22, gap: 14 },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 },
    transactionHeader: { minHeight: 62, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    headerIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' },
    eyebrow: { fontSize: 10, fontWeight: '800', letterSpacing: 1.6, color: c.muted },
    pageTitle: { fontSize: 27, fontWeight: '800', color: c.text, letterSpacing: -0.5 },
    title: { fontSize: 22, fontWeight: '800', color: c.text, textAlign: 'center' },
    muted: { fontSize: 14, color: c.muted, textAlign: 'center' },
    errorText: { color: c.danger, textAlign: 'center', fontSize: 14 },
    balanceCard: { backgroundColor: c.accent, borderRadius: 24, padding: 20, overflow: 'hidden' },
    balanceLabel: { color: '#D5F5E9', fontSize: 13, fontWeight: '600' },
    balanceValue: { color: '#FFFFFF', fontSize: 32, fontWeight: '800', marginTop: 6, letterSpacing: -0.6 },
    summaryLine: { flexDirection: 'row', gap: 30, marginTop: 20 },
    summaryItem: { flex: 1 },
    summaryLabel: { fontSize: 11, color: '#D5F5E9', marginBottom: 4 },
    summaryValue: { fontSize: 15, fontWeight: '700', color: '#FFFFFF' },
    metricGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    metricCard: { width: '48%', minHeight: 92, flexGrow: 1, padding: 13, borderRadius: 18, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    metricIcon: { marginBottom: 8 },
    metricTitle: { fontSize: 11, color: c.muted, fontWeight: '600' },
    metricAmount: { fontSize: 16, color: c.text, fontWeight: '800', marginTop: 3 },
    card: { backgroundColor: c.surface, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: c.border },
    smsReviewHomeCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 68 },
    sectionHeading: { minHeight: 28, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9 },
    sectionTitle: { fontSize: 16, fontWeight: '800', color: c.text },
    sectionAction: { color: c.accent, fontSize: 13, fontWeight: '700' },
    emptyState: { paddingVertical: 16, alignItems: 'center', gap: 5 },
    emptyTitle: { fontSize: 14, fontWeight: '700', color: c.text },
    emptyBody: { color: c.muted, fontSize: 12, textAlign: 'center' },
    transactionRow: { minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border, paddingVertical: 9 },
    compactRow: { minHeight: 60 },
    categoryDot: { width: 38, height: 38, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
    transactionDescription: { flex: 1, minWidth: 0 },
    rowTitle: { color: c.text, fontSize: 13, fontWeight: '700' },
    smallMuted: { color: c.muted, fontSize: 11, marginTop: 4, lineHeight: 16 },
    amount: { color: c.text, fontSize: 13, fontWeight: '700', textAlign: 'right' },
    positive: { color: c.positive },
    negative: { color: c.danger },
    budgetRow: { gap: 7, marginTop: 10 },
    budgetAmountLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4, rowGap: 1 },
    moneyAmountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 2, minWidth: 0 },
    revealAmountButton: { width: 23, height: 24, alignItems: 'center', justifyContent: 'center' },
    rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    progressTrack: { height: 7, borderRadius: 5, overflow: 'hidden', backgroundColor: c.surfaceAlt },
    progressFill: { height: '100%', borderRadius: 5 },
    reminderRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border },
    bottomBar: { height: 68, paddingHorizontal: 8, paddingBottom: 4, backgroundColor: c.surface, borderTopWidth: 1, borderColor: c.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around' },
    tabButton: { width: '18%', height: 52, alignItems: 'center', justifyContent: 'center', gap: 2 },
    tabLabel: { fontSize: 9, color: c.muted, fontWeight: '600' },
    tabSelected: { color: c.accent },
    addButton: { height: 52, width: 56, borderRadius: 19, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center', marginTop: -17, elevation: 3 },
    choiceRow: { flexDirection: 'row', gap: 8, paddingVertical: 3 },
    chip: { height: 34, paddingHorizontal: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surfaceAlt, borderWidth: 1, borderColor: c.border },
    chipSelected: { backgroundColor: c.accentSoft, borderColor: c.accent },
    chipText: { color: c.muted, fontSize: 12, fontWeight: '700' },
    chipTextSelected: { color: c.accent },
    reportStats: { gap: 15, marginTop: 14 },
    reportStat: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    reportStatLabel: { fontSize: 13, color: c.muted },
    reportStatValue: { fontSize: 17, fontWeight: '800' },
    cardKicker: { fontSize: 11, color: c.muted },
    reportRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 11, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border, gap: 10 },
    trendRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7 },
    trendBarTrack: { flex: 1, height: 8, borderRadius: 5, overflow: 'hidden', backgroundColor: c.surfaceAlt },
    trendBar: { height: '100%', borderRadius: 5, backgroundColor: c.accent },
    trendAmount: { minWidth: 68, color: c.text, fontSize: 11, fontWeight: '700', textAlign: 'right' },
    customDates: { gap: 4 },
    customDateInput: { marginHorizontal: 0, marginBottom: 2 },
    transactionFilters: { paddingHorizontal: 18, gap: 8, alignSelf: 'stretch' },
    dateFilterRow: { flexDirection: 'row', gap: 8, width: '100%' },
    dateFilterInput: { flex: 1, marginHorizontal: 0, marginBottom: 0, height: 40, fontSize: 11 },
    amountFilterRow: { flexDirection: 'row', gap: 8, width: '100%' },
    amountFilterInput: { flex: 1, minWidth: 0, width: 'auto', marginHorizontal: 0, marginBottom: 0, height: 40, fontSize: 12 },
    transactionResults: { paddingHorizontal: 18, paddingTop: 4, paddingBottom: 8 },
    datePickerField: { flex: 1, minWidth: 0, minHeight: 40, flexDirection: 'row', alignItems: 'center', backgroundColor: c.surface, borderRadius: 12, borderWidth: 1, borderColor: c.border },
    datePickerButton: { flex: 1, minWidth: 0, height: 40, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10 },
    datePickerText: { flex: 1, color: c.text, fontSize: 11, fontWeight: '600' },
    dateClearButton: { width: 30, height: 40, alignItems: 'center', justifyContent: 'center' },
    calendarBackdrop: { flex: 1, justifyContent: 'center', padding: 22, backgroundColor: '#00000066' },
    calendarCard: { backgroundColor: c.surface, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: c.border },
    calendarGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 },
    calendarWeekday: { width: '14.2857%', height: 34, color: c.muted, fontSize: 12, fontWeight: '700', textAlign: 'center', textAlignVertical: 'center' },
    calendarDayCell: { width: '14.2857%', height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
    calendarDayText: { color: c.text, fontSize: 13 },
    calendarDisabledDay: { opacity: 0.35 },
    calendarDisabledDayText: { color: c.muted },
    calendarDisabledControl: { opacity: 0.35 },
    calendarSelectedDay: { backgroundColor: c.accent },
    calendarSelectedDayText: { color: '#FFFFFF', fontWeight: '800' },
    loanCard: { gap: 12, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border, paddingTop: 13, paddingBottom: 5 },
    repaymentHistory: { paddingTop: 4 },
    repaymentRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border, paddingVertical: 5 },
    loanDelete: { alignSelf: 'flex-end', paddingVertical: 4 },
    loanAmount: { fontSize: 19, fontWeight: '800', color: c.text, marginTop: 3 },
    loanActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    statusTag: { fontSize: 10, fontWeight: '800', borderRadius: 10, paddingVertical: 5, paddingHorizontal: 8 },
    overdueTag: { color: c.danger, backgroundColor: `${c.danger}18` },
    activeTag: { color: c.accent, backgroundColor: c.accentSoft },
    button: { minHeight: 42, paddingHorizontal: 14, borderRadius: 13, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center', marginVertical: 5 },
    buttonSmall: { minHeight: 34, paddingHorizontal: 12, marginVertical: 0 },
    buttonSecondary: { backgroundColor: c.accentSoft },
    buttonDisabled: { opacity: 0.6 },
    buttonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
    buttonTextSecondary: { color: c.accent },
    settingRow: { minHeight: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border, paddingVertical: 7 },
    formLabel: { color: c.text, fontSize: 12, fontWeight: '700', marginTop: 8, marginBottom: 7 },
    bodyText: { color: c.text, fontSize: 13, lineHeight: 20 },
    manageRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 4, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border },
    iconButton: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    searchInput: { height: 40, width: '100%', marginHorizontal: 0, marginBottom: 0, paddingHorizontal: 14, borderRadius: 14, backgroundColor: c.surface, color: c.text, borderWidth: 1, borderColor: c.border },
    filterRow: { gap: 8 },
    modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#00000066' },
    formSheet: { maxHeight: '90%', backgroundColor: c.background, borderTopLeftRadius: 25, borderTopRightRadius: 25, paddingTop: 9 },
    modalHandle: { width: 38, height: 4, borderRadius: 4, backgroundColor: c.muted, opacity: 0.5, alignSelf: 'center', marginBottom: 10 },
    modalHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingHorizontal: 18, paddingBottom: 8 },
    modalTitle: { color: c.text, fontSize: 20, fontWeight: '800' },
    formContent: { paddingHorizontal: 18, paddingBottom: 26, gap: 6 },
    textInput: { minHeight: 46, paddingHorizontal: 13, borderRadius: 13, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, color: c.text, fontSize: 14 },
    multilineInput: { minHeight: 74, paddingTop: 12, textAlignVertical: 'top' },
    cancelButton: { minHeight: 42, alignItems: 'center', justifyContent: 'center' },
    cancelText: { color: c.muted, fontSize: 13, fontWeight: '700' },
    errorBanner: { backgroundColor: `${c.danger}22`, padding: 9, alignItems: 'center' },
    errorBannerText: { color: c.danger, fontSize: 12, fontWeight: '600' },
  });
}

function Button({ label, onPress, secondary = false, small = false, disabled = false, styles, colors }: { label: string; onPress: () => void; secondary?: boolean; small?: boolean; disabled?: boolean; styles: ReturnType<typeof makeStyles>; colors: Palette }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        secondary && styles.buttonSecondary,
        small && styles.buttonSmall,
        disabled && styles.buttonDisabled,
      ]}
    >
      <Text style={[styles.buttonText, secondary && styles.buttonTextSecondary, { color: secondary ? colors.accent : '#FFFFFF' }]}>{label}</Text>
    </Pressable>
  );
}

function Card({ children, styles }: { children: React.ReactNode; styles: ReturnType<typeof makeStyles> }) {
  return <View style={styles.card}>{children}</View>;
}

function SectionHeading({ title, actionLabel, onAction, styles }: { title: string; actionLabel?: string; onAction?: () => void; styles: ReturnType<typeof makeStyles> }) {
  return (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {actionLabel && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="button">
          <Text style={styles.sectionAction}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  const styles = makeStyles(useColorScheme() === 'dark' ? DARK : LIGHT);
  return (
    <View style={styles.emptyState}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
    </View>
  );
}

function SummaryItem({ label, amountPaise, hideAmounts, color }: { label: string; amountPaise: number; hideAmounts: boolean; color: string }) {
  const styles = makeStyles(useColorScheme() === 'dark' ? DARK : LIGHT);
  return (
    <View style={styles.summaryItem}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <MoneyAmount amountPaise={amountPaise} hideAmounts={hideAmounts} compact style={[styles.summaryValue, { color }]} />
    </View>
  );
}

function MetricCard({ title, amountPaise, hideAmounts, icon, styles }: { title: string; amountPaise: number; hideAmounts: boolean; icon: string; styles: ReturnType<typeof makeStyles> }) {
  const colors = useColorScheme() === 'dark' ? DARK : LIGHT;
  return (
    <View style={styles.metricCard}>
      <MaterialCommunityIcons style={styles.metricIcon} name={icon as never} size={19} color={colors.accent} />
      <Text style={styles.metricTitle}>{title}</Text>
      <MoneyAmount amountPaise={amountPaise} hideAmounts={hideAmounts} compact style={styles.metricAmount} />
    </View>
  );
}

function ChoiceRow({ choices, selected, onSelect, styles }: { choices: Choice[]; selected: string; onSelect: (value: string) => void; styles: ReturnType<typeof makeStyles> }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.choiceRow}>
      {choices.map((choice) => <Chip key={choice.value} label={choice.label} selected={selected === choice.value} onPress={() => onSelect(choice.value)} styles={styles} />)}
    </ScrollView>
  );
}

function Chip({ label, selected, onPress, styles }: { label: string; selected: boolean; onPress: () => void; styles: ReturnType<typeof makeStyles> }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.chip, selected && styles.chipSelected]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

function TabButton({ label, icon, selected, onPress, styles }: { label: string; icon: string; selected: boolean; onPress: () => void; styles: ReturnType<typeof makeStyles> }) {
  const colors = useColorScheme() === 'dark' ? DARK : LIGHT;
  return (
    <Pressable accessibilityRole="tab" accessibilityState={{ selected }} style={styles.tabButton} onPress={onPress}>
      <MaterialCommunityIcons name={icon as never} size={21} color={selected ? colors.accent : colors.muted} />
      <Text style={[styles.tabLabel, selected && styles.tabSelected]}>{label}</Text>
    </Pressable>
  );
}

function ReportStat({ label, amountPaise, hideAmounts, color, styles }: { label: string; amountPaise: number; hideAmounts: boolean; color: string; styles: ReturnType<typeof makeStyles> }) {
  return (
    <View style={styles.reportStat}>
      <Text style={styles.reportStatLabel}>{label}</Text>
      <MoneyAmount amountPaise={amountPaise} hideAmounts={hideAmounts} style={[styles.reportStatValue, { color }]} />
    </View>
  );
}

function ReportRow({ label, amountPaise, hideAmounts, styles }: { label: string; amountPaise: number; hideAmounts: boolean; styles: ReturnType<typeof makeStyles> }) {
  return (
    <View style={styles.reportRow}>
      <Text style={styles.rowTitle}>{label}</Text>
      <MoneyAmount amountPaise={amountPaise} hideAmounts={hideAmounts} style={styles.amount} />
    </View>
  );
}

function MoneyAmount({
  amountPaise,
  hideAmounts,
  compact = false,
  style,
  prefix = '',
}: {
  amountPaise: number;
  hideAmounts: boolean;
  compact?: boolean;
  style?: StyleProp<TextStyle>;
  prefix?: string;
}) {
  const styles = makeStyles(useColorScheme() === 'dark' ? DARK : LIGHT);
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(false), 5000);
    return () => clearTimeout(timer);
  }, [revealed]);
  useEffect(() => {
    setRevealed(false);
  }, [amountPaise, hideAmounts]);
  const colors = useColorScheme() === 'dark' ? DARK : LIGHT;
  const hidden = hideAmounts && !revealed;
  const value = compact
    ? formatPaiseCompact(amountPaise, hidden)
    : formatPaise(amountPaise, hidden);
  return (
    <View style={styles.moneyAmountRow}>
      <Text numberOfLines={1} style={style}>{prefix}{value}</Text>
      {hideAmounts && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={revealed ? 'Hide amount' : 'Reveal this amount for five seconds'}
          style={styles.revealAmountButton}
          onPress={(event) => {
            event.stopPropagation();
            setRevealed((current) => !current);
          }}
        >
          <MaterialCommunityIcons name={revealed ? 'eye-off-outline' : 'eye-outline'} size={15} color={colors.muted} />
        </Pressable>
      )}
    </View>
  );
}

function SettingRow({ label, detail, children, styles }: { label: string; detail: string; children: React.ReactNode; styles: ReturnType<typeof makeStyles> }) {
  return (
    <View style={styles.settingRow}>
      <View style={styles.transactionDescription}>
        <Text style={styles.rowTitle}>{label}</Text>
        <Text style={styles.smallMuted}>{detail}</Text>
      </View>
      {children}
    </View>
  );
}

function labelForType(type: TransactionType): string {
  const labels: Record<TransactionType, string> = {
    income: 'Income',
    expense: 'Expense',
    transfer: 'Transfer',
    loan_given: 'Loan given',
    loan_received: 'Loan received',
    loan_repayment: 'Loan repayment',
    credit_card_payment: 'Card payment',
    refund: 'Refund',
  };
  return labels[type];
}

function smsFailureMessage(code: string): string {
  const messages: Record<string, string> = {
    permission_denied: 'SMS permission is missing.',
    database_missing: 'Paisa local database was not available when the alert arrived.',
    database_open_failed: 'Paisa could not open its local database.',
    settings_read_failed: 'Paisa could not read SMS detection settings.',
    detection_disabled: 'SMS detection was disabled when the alert arrived.',
    unsupported_or_non_transaction: 'The alert could not be classified; no SMS text was retained.',
    loan_sms_not_imported: 'Loan-related SMS is not added automatically. Review loan details manually.',
    parser_failed: 'The local SMS parser failed.',
    database_insert_failed: 'The pending review could not be saved.',
    database_conflict: 'The pending review conflicted with an existing database row.',
    permission_error: 'SMS permission was revoked during processing.',
    database_error: 'The local database failed during SMS processing.',
    processing_error: 'Paisa could not process the SMS alert.',
  };
  return messages[code] ?? 'SMS processing needs attention.';
}

function methodLabel(method: string): string {
  return method.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

type IconGlyph = React.ComponentProps<typeof MaterialCommunityIcons>['name'];

function iconForCategory(icon: string | undefined): IconGlyph {
  const names: Record<string, IconGlyph> = {
    cart: 'cart-outline', food: 'silverware-fork-knife', gas: 'gas-station', transport: 'bus',
    home: 'home-outline', bills: 'lightning-bolt-outline', shopping: 'shopping-outline',
    healthcare: 'medical-bag', entertainment: 'movie-open-outline', education: 'school-outline',
    phone: 'cellphone', laptop: 'laptop', travel: 'airplane', clothing: 'tshirt-crew-outline',
    repairs: 'hammer-wrench', insurance: 'shield-check-outline', subscriptions: 'calendar-refresh',
    'personal-care': 'face-woman-outline', fitness: 'dumbbell', gifts: 'gift-outline', fees: 'cash-minus',
    salary: 'cash', wallet: 'wallet-outline', bank: 'bank-outline', 'credit-card': 'credit-card-outline',
    savings: 'piggy-bank-outline', receipt: 'receipt', calendar: 'calendar-month-outline', other: 'dots-horizontal-circle-outline',
  };
  return names[icon ?? ''] ?? 'dots-horizontal-circle-outline';
}
