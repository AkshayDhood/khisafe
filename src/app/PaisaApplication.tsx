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
  FlatList,
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  addRepayment,
  addLoanAmount,
  archiveAccount,
  archiveCategory,
  createAccount,
  createCategory,
  createLoan,
  createRecurring,
  createTransaction,
  createFixedDeposit,
  deleteCategory,
  closeFixedDepositEarly,
  clearFinancialData,
  deleteLoan,
  deleteRepayment,
  deleteRecurring,
  deleteTransaction,
  deleteFixedDeposit,
  recordRecurringOccurrence,
  setDefaultExpenseAccount,
  setHideAmounts,
  setLoanSettled,
  LoanDeletionValidationError,
  settleLoan,
  setLoanDueNotificationsEnabled,
  setLoanDueReminderTime,
  setSmsDetectionEnabled,
  deletePendingSmsTransaction,
  setThemeMode,
  isProtectedDefaultCategory,
  saveMonthlyBudget,
  confirmPendingSmsTransaction,
  updatePendingSmsTransaction,
  updateAccount,
  updateCategory,
  updateTransaction,
  updateFixedDeposit,
  reinvestFixedDeposit,
} from '../core/database/repositories';
import type { DbClient } from '../core/database/connection/adapter';
import { getDatabase as openDatabase } from '../core/database/connection/expoClient';
import { isSqliteBusyError } from '../core/database/connection/sqliteBusy';
import {
  budgetProgress,
  categoryExpenseTotals,
  computeAccountBalance,
  creditCardDues,
  incomeExpenseTotals,
  inYearMonth,
  loanOutstanding,
  loanTotals,
  paymentMethodBreakdown,
  remainingRefundable,
  repaymentsWithRemainingBalance,
} from '../features/home/services/accounting';
import {
  endOfIsoWeek,
  endOfMonth,
  endOfYear,
  formatDisplayDate,
  parseDateInput,
  parseLocalDate,
  addMonths,
  startOfIsoWeek,
  startOfMonth,
  startOfYear,
  toLocalDateString,
  yearMonthOf,
} from '../shared/utils/dates';
import { formatPaise } from '../shared/utils/format';
import {
  getInitialTransactionFilters,
  homeTransactionRouteParams,
  transactionDisplaySign,
  type TransactionKindFilter,
} from '../features/transactions/utils/transactionFilters';
import { CATEGORY_COLORS, ICON_IDS } from '../shared/utils/icons';
import { parseRupeeInput, paiseToRupeeInput } from '../shared/utils/money';
import {
  monthlyBudgetFormValues,
  monthlyBudgetPreview,
  shouldShowOverallBudget,
} from '../features/budgets/helpers/budgetPresentation';
import {
  pendingSmsReviewCount,
  resolvePendingSmsReviewTarget,
  shouldBlockForLoading,
} from '../features/sms-import/utils/smsReviewNavigation';
import { getTransactionDefaults } from '../features/transactions/utils/transactionDefaults';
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
  PaymentMethod,
  RecurringFrequency,
  RecurringTransaction,
  ThemeMode,
  TransactionType,
} from '../shared/types/domain';
import type {
  ConfirmPendingSmsInput,
  PendingSmsTransaction,
  SmsTransactionType,
} from '../core/database/repositories/smsReview';
import { setBiometricLockEnabled } from '../core/security/biometric';
import { createBackup, parseAndValidateBackup, restoreBackup } from '../services/backup/backup';
import { exportTransactionsCsv } from '../services/export/csv';
import { requestLoanDueNotificationPermission } from '../core/notifications/loanDueNotifications';
import { requireNotFutureTransactionDate, ValidationError } from '../shared/utils/validation';
import {
  transactionFormOptionsFromFields,
  validateLoanSettlementForm,
  validateAdditionalLoanAmountForm,
  validateRepaymentForm,
  validateTransactionForm,
} from '../features/transactions/validation/formValidation';
import type { Choice, FormField, FormRequest } from '../shared/types/appTypes';
import { usePaisaSnapshot } from '../features/home/hooks/usePaisaSnapshot';
import {
  getHomeRecurringReminderPreview,
  hasHomeRecurringReminders,
} from '../features/home/services/recurringReminderPresentation';
import { useBiometricLock } from '../core/security/hooks/useBiometricLock';
import {
  iconForCategory,
  labelForType,
  methodLabel,
  smsFailureMessage,
  smsStatusMessage,
} from '../shared/presentation';
import { getAppRouteState } from '../navigation/routeState';
import { useApplicationNotifications } from '../initialization/useApplicationNotifications';
import { useFilteredTransactions } from '../features/transactions/hooks/useFilteredTransactions';
import { DARK, LIGHT, makeStyles } from '../shared/theme/makeStyles';
import Button from '../shared/components/Button/Button';
import Card from '../shared/components/Card/Card';
import CalendarDateField from './components/CalendarDateField/CalendarDateField';
import Chip from '../shared/components/Chip/Chip';
import ChoiceRow from './components/ChoiceRow/ChoiceRow';
import EmptyState from '../shared/components/EmptyState/EmptyState';
import FormSheet from './components/FormSheet/FormSheet';
import MetricCard from '../shared/components/MetricCard/MetricCard';
import MoneyAmount from '../shared/components/MoneyAmount/MoneyAmount';
import OverallBudgetRow from './components/OverallBudgetRow/OverallBudgetRow';
import ReportRow from './components/ReportRow/ReportRow';
import ReportStat from './components/ReportStat/ReportStat';
import SectionHeading from '../shared/components/SectionHeading/SectionHeading';
import SettingRow from './components/SettingRow/SettingRow';
import SummaryItem from '../shared/components/SummaryItem/SummaryItem';
import TabButton from '../shared/components/TabButton/TabButton';
import InvestmentsScreen from '../features/investments/screens/InvestmentsScreen';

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

export default function App() {
  const systemScheme = useColorScheme();
  const pathname = usePathname();
  const router = useRouter();
  const {
    id: pendingSmsId,
    filter: transactionRouteFilter,
    date: transactionRouteDate,
  } = useLocalSearchParams<{
    id?: string | string[];
    filter?: string | string[];
    date?: string | string[];
  }>();
  const currentDate = toLocalDateString();
  const initialTransactionFilters = getInitialTransactionFilters(
    pathname === '/transactions' ? transactionRouteFilter : undefined,
    pathname === '/transactions' ? transactionRouteDate : undefined,
    currentDate,
  );
  const {
    snapshot,
    busy,
    showSlowLoading,
    error,
    setError,
    smsPermissionGranted,
    setSmsPermissionGranted,
    refresh,
  } = usePaisaSnapshot();
  const reportBiometricError = useCallback((message: string) => setError(message), [setError]);
  const { locked, biometricEnabled, setBiometricEnabled, unlock } =
    useBiometricLock(reportBiometricError);
  const [form, setForm] = useState<FormRequest | null>(null);
  const [search, setSearch] = useState('');
  const [transactionTypeFilter, setTransactionTypeFilter] = useState<TransactionKindFilter>(
    () => initialTransactionFilters.kind,
  );
  const [transactionCategoryFilter, setTransactionCategoryFilter] = useState(
    () => initialTransactionFilters.categoryId,
  );
  const [transactionStart, setTransactionStart] = useState(() =>
    formatDisplayDate(initialTransactionFilters.start),
  );
  const [transactionEnd, setTransactionEnd] = useState(() =>
    formatDisplayDate(initialTransactionFilters.end),
  );
  const [minimumAmount, setMinimumAmount] = useState('');
  const [maximumAmount, setMaximumAmount] = useState('');
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [showAllBudgets, setShowAllBudgets] = useState(false);
  const [showAllGivenLoans, setShowAllGivenLoans] = useState(false);
  const [showAllTakenLoans, setShowAllTakenLoans] = useState(false);
  const [expandedRepaymentLoans, setExpandedRepaymentLoans] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [reportPeriod, setReportPeriod] = useState<'day' | 'week' | 'month' | 'year' | 'custom'>(
    'month',
  );
  const [customStart, setCustomStart] = useState(
    formatDisplayDate(startOfMonth(toLocalDateString())),
  );
  const [customEnd, setCustomEnd] = useState(formatDisplayDate(toLocalDateString()));
  const [processingSmsIds, setProcessingSmsIds] = useState<ReadonlySet<string>>(() => new Set());
  const [showFullBalance, setShowFullBalance] = useState(false);
  const processingSmsIdsRef = useRef(new Set<string>());
  const { showTransactions, showSmsReview, showRecurringReminders, isWidgetAddRoute, tab } =
    getAppRouteState(pathname);

  useApplicationNotifications(snapshot, setError);

  const isDark =
    snapshot?.themeMode === 'dark' || (snapshot?.themeMode === 'system' && systemScheme === 'dark');
  const colors = isDark ? DARK : LIGHT;
  const styles = useMemo(() => makeStyles(colors), [colors]);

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
        | 'smsReviewForm'
        | 'validate'
        | 'validateSecondary'
      >,
    ) => {
      setForm({ key: Date.now(), title, fields, onSubmit, ...options });
    },
    [setForm],
  );

  const dbAction = useCallback(
    async (action: (db: DbClient) => Promise<void>) => {
      try {
        await action(await openDatabase());
        await refresh();
        return true;
      } catch (cause) {
        if (cause instanceof LoanDeletionValidationError) {
          Alert.alert('Cannot delete loan', cause.message);
        } else if (cause instanceof ValidationError) {
          Alert.alert('Please check the details', cause.message);
        } else if (isSqliteBusyError(cause)) {
          Alert.alert('Could not update safely', 'The local database is busy. Please try again.');
        } else {
          Alert.alert(
            'Could not update safely',
            'The transaction could not be deleted or changed. No partial update was saved.',
          );
        }
        return false;
      }
    },
    [refresh],
  );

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
      Alert.alert(
        'Could not enable SMS detection',
        cause instanceof Error ? cause.message : 'Please try again.',
      );
    }
  };

  const toggleLoanDueNotifications = async (enabled: boolean) => {
    if (!enabled) {
      await dbAction((db) => setLoanDueNotificationsEnabled(db, false));
      return;
    }
    try {
      if (!(await requestLoanDueNotificationPermission())) {
        Alert.alert(
          'Notifications unavailable',
          'Allow notifications in device settings to receive loan due reminders.',
        );
        return;
      }
      await dbAction((db) => setLoanDueNotificationsEnabled(db, true));
    } catch (cause) {
      Alert.alert(
        'Notifications unavailable',
        cause instanceof Error ? cause.message : 'Could not request notification permission.',
      );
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
      if (value === 'income')
        return snapshot.categories.filter((item) => item.kind === 'income' && !item.isArchived);
      if (value === 'expense' || value === 'refund') {
        return snapshot.categories.filter((item) => item.kind === 'expense' && !item.isArchived);
      }
      return [];
    };
    const initialCategory =
      transaction?.categoryId ?? defaults.categoryId ?? getCategories(type)[0]?.id ?? '';
    const refundableExpenses = snapshot.transactions.filter(
      (item) => item.type === 'expense' && remainingRefundable(item, snapshot.transactions) > 0,
    );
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
      { key: 'paymentMethod', label: 'Payment method', options: PAYMENT_OPTIONS },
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
            ? {
                linkedTransactionId:
                  values.linkedTransactionId || transaction?.linkedTransactionId || null,
              }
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

  // startTransactionForm captures the current snapshot and is intentionally opened once per route state.
  useEffect(() => {
    if (isWidgetAddRoute && snapshot && !form) {
      queueMicrotask(() => startTransactionForm());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWidgetAddRoute, snapshot, form]);

  const navigateToTransactionPreset = (preset: 'today-spending' | 'credit-card-dues') => {
    const params = homeTransactionRouteParams(preset, currentDate);
    router.push({ pathname: '/transactions', params });
  };
  const currentMonth = yearMonthOf(currentDate);
  const monthRange: DateRange = { start: startOfMonth(currentDate), end: endOfMonth(currentDate) };
  const transactions = snapshot?.transactions ?? null;
  const totals = transactions
    ? incomeExpenseTotals(transactions, {
        start: startOfMonth(currentDate),
        end: endOfMonth(currentDate),
      })
    : null;
  const dailyTotals = transactions
    ? incomeExpenseTotals(transactions, { start: currentDate, end: currentDate })
    : null;
  const currentMonthTransactions = transactions
    ? transactions.filter((item) => inYearMonth(item.localDate, currentMonth))
    : [];
  const accountBalances = snapshot
    ? snapshot.accounts.map((account) => ({
        account,
        balance: computeAccountBalance(account, currentMonthTransactions, snapshot.loans),
      }))
    : [];
  const lentAndBorrowed = snapshot
    ? loanTotals(snapshot.loans, snapshot.repayments)
    : { lentPaise: 0, borrowedPaise: 0 };
  const dues = snapshot
    ? creditCardDues(snapshot.accounts, snapshot.transactions, snapshot.loans)
    : 0;
  const categoryMap = useMemo(
    () => new Map(snapshot?.categories.map((category) => [category.id, category]) ?? []),
    [snapshot?.categories],
  );
  const accountMap = useMemo(
    () => new Map(snapshot?.accounts.map((account) => [account.id, account]) ?? []),
    [snapshot?.accounts],
  );
  const loanDirectionMap = new Map(snapshot?.loans.map((loan) => [loan.id, loan.direction]) ?? []);
  const activeTransactions = useFilteredTransactions(
    snapshot?.transactions ?? null,
    snapshot?.categories ?? [],
    snapshot?.accounts ?? [],
    currentDate,
    {
      search,
      kind: transactionTypeFilter,
      categoryId: transactionCategoryFilter,
      start: transactionStart,
      end: transactionEnd,
      minimumAmount,
      maximumAmount,
    },
  );

  async function exportFile(filename: string, content: string, mimeType: string): Promise<void> {
    try {
      const file = new File(Paths.cache, filename);
      await file.write(content);
      if (!(await Sharing.isAvailableAsync())) {
        throw new Error('Sharing is not available on this device');
      }
      await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: `Share ${filename}` });
    } catch (cause) {
      Alert.alert(
        'Export failed',
        cause instanceof Error ? cause.message : 'Could not create the export file',
      );
    }
  }

  async function exportBackup(): Promise<void> {
    const db = await openDatabase();
    const payload = await createBackup(db);
    await exportFile(
      `paisa-${currentDate}.json`,
      JSON.stringify(payload, null, 2),
      'application/json',
    );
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
      Alert.alert(
        'Replace local data?',
        'Restoring replaces all current accounts and transactions.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Restore backup',
            style: 'destructive',
            onPress: () => void dbAction((db) => restoreBackup(db, backup)),
          },
        ],
      );
    } catch (cause) {
      Alert.alert(
        'Restore failed',
        cause instanceof Error ? cause.message : 'Backup could not be read',
      );
    }
  }

  const addAccount = () =>
    openForm(
      'Add account',
      [
        { key: 'name', label: 'Account name', placeholder: 'e.g. Main bank' },
        { key: 'type', label: 'Account type', options: ACCOUNT_OPTIONS },
        {
          key: 'openingBalance',
          label: 'Opening balance (₹)',
          placeholder: '0.00',
          keyboardType: 'numeric',
        },
        {
          key: 'creditLimit',
          label: 'Credit limit (₹, optional)',
          placeholder: '0.00',
          keyboardType: 'numeric',
        },
      ],
      async (values) => {
        const db = await openDatabase();
        await createAccount(db, {
          name: values.name,
          type: values.type as AccountType,
          openingBalancePaise: parseRupeeInput(values.openingBalance || '0', true),
          creditLimitPaise:
            values.type === 'credit_card' && values.creditLimit
              ? parseRupeeInput(values.creditLimit, true)
              : null,
        });
      },
      {
        submitLabel: 'Add account',
        initialValues: { type: 'cash', openingBalance: '0', creditLimit: '' },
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
          keyboardType: 'numeric',
        },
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

  const addLoan = () => {
    if (!snapshot) return;
    const accounts = snapshot.accounts.filter(
      (item) => !item.isArchived && item.type !== 'credit_card',
    );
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
          key: 'notes',
          label: 'Comment (optional)',
          placeholder: 'Add a comment',
          multiline: true,
        },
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
    const accounts = snapshot.accounts.filter(
      (item) => !item.isArchived && item.type !== 'credit_card',
    );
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
        { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'numeric' },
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

  const editSmsReviewItem = (item: PendingSmsTransaction) => {
    if (!snapshot) return;
    const activeAccounts = snapshot.accounts.filter((account) => !account.isArchived);
    const refundableExpenses = snapshot.transactions.filter(
      (transaction) =>
        transaction.type === 'expense' &&
        remainingRefundable(transaction, snapshot.transactions) > 0,
    );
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
        ? snapshot.categories.find((category) => category.kind === 'income' && !category.isArchived)
            ?.id
        : initialType === 'refund'
          ? matchingRefund?.categoryId
          : snapshot.categories.find(
              (category) => category.kind === 'expense' && !category.isArchived,
            )?.id);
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
      { key: 'paymentMethod', label: 'Payment method', options: PAYMENT_OPTIONS },
      {
        key: 'localDate',
        label: 'Date (DD MMM YYYY)',
        placeholder: formatDisplayDate(item.localDate),
      },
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
          categoryId: ['income', 'expense'].includes(type) ? values.categoryId || null : null,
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
        description:
          'Only parsed transaction details are kept. Review the amount, account, category, and refund link before confirming.',
        submitLabel: 'Save review details',
        initialValues: {
          type: initialType,
          amount: paiseToRupeeInput(item.amountPaise),
          categoryId: initialCategory ?? '',
          linkedTransactionId: matchingRefund?.id ?? '',
          accountId:
            item.accountId ??
            suggestSmsAccountId(activeAccounts, {
              type: item.type,
              paymentMethod: item.paymentMethod,
              maskedAccount: item.maskedAccount,
              defaultIncomeAccountId: snapshot.defaultIncomeAccountId,
              defaultExpenseAccountId: snapshot.defaultExpenseAccountId,
            }) ??
            '',
          paymentMethod: item.paymentMethod ?? 'bank_transfer',
          counterpartyAccountId:
            item.counterpartyAccountId ??
            (item.type === 'credit_card_payment'
              ? (suggestCreditCardAccountId(activeAccounts, item.maskedAccount) ?? '')
              : item.type === 'transfer'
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

  const smsConfirmationInput = (item: PendingSmsTransaction): ConfirmPendingSmsInput => {
    if (!snapshot) {
      throw new Error('Your data is still loading');
    }
    const accountId =
      item.accountId ??
      suggestSmsAccountId(snapshot.accounts, {
        type: item.type,
        paymentMethod: item.paymentMethod,
        maskedAccount: item.maskedAccount,
        defaultIncomeAccountId: snapshot.defaultIncomeAccountId,
        defaultExpenseAccountId: snapshot.defaultExpenseAccountId,
      });
    const counterpartyAccountId =
      item.counterpartyAccountId ??
      (item.type === 'credit_card_payment'
        ? suggestCreditCardAccountId(snapshot.accounts, item.maskedAccount)
        : item.type === 'transfer'
          ? snapshot.accounts.find(
              (account) =>
                !account.isArchived && account.type !== 'credit_card' && account.id !== accountId,
            )?.id
          : null) ??
      null;
    const matchingRefunds = snapshot.transactions.filter(
      (transaction) =>
        transaction.type === 'expense' &&
        transaction.amountPaise === item.amountPaise &&
        transaction.localDate === item.localDate &&
        remainingRefundable(transaction, snapshot.transactions) >= item.amountPaise,
    );
    const linkedTransactionId =
      item.linkedTransactionId ??
      (matchingRefunds.length === 1 ? (matchingRefunds[0]?.id ?? null) : null);
    const linkedExpense = linkedTransactionId
      ? snapshot.transactions.find((transaction) => transaction.id === linkedTransactionId)
      : undefined;
    const categoryId =
      item.type === 'refund'
        ? (linkedExpense?.categoryId ?? item.categoryId)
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
      paymentMethod: ['income', 'expense', 'refund'].includes(item.type)
        ? (item.paymentMethod ?? (account?.type === 'cash' ? 'cash' : 'bank_transfer'))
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
    if (
      (input.type === 'transfer' || input.type === 'credit_card_payment') &&
      !input.counterpartyAccountId
    )
      return false;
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
      Alert.alert(
        'Could not confirm',
        cause instanceof Error ? cause.message : 'Please try again.',
      );
      return;
    }
    if (!smsReviewIsReady(input)) {
      Alert.alert(
        'Complete the review',
        'Tap Edit to select the required accounts, category, or original expense.',
      );
      return;
    }
    const duplicate = snapshot?.transactions.some(
      (transaction) =>
        transaction.type === input.type &&
        transaction.amountPaise === input.amountPaise &&
        transaction.localDate === input.localDate &&
        (!input.accountId || transaction.accountId === input.accountId),
    );
    const save = () =>
      runPendingSmsAction(item.id, (db) => confirmPendingSmsTransaction(db, item.id, input));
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
    const pendingItems = pendingSmsId ? (target ? [target] : []) : snapshot.pendingSmsTransactions;
    const targetWasRemoved = Boolean(pendingSmsId && !target);
    return (
      <View style={styles.flex}>
        <View style={styles.transactionHeader}>
          <Pressable
            style={styles.headerIcon}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
            accessibilityLabel="Back to settings"
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <Text style={styles.pageTitle}>Bank SMS Review</Text>
        </View>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.bodyText}>
            Confirm each parsed alert before it enters your ledger. Message text and OTPs are not
            stored.
          </Text>
          {targetWasRemoved ? (
            <Text style={styles.smallMuted}>
              This SMS item has already been reviewed or removed.
            </Text>
          ) : null}
          {pendingItems.length === 0 ? (
            <EmptyState
              title={targetWasRemoved ? 'Review item unavailable' : 'No transactions to review'}
              body={
                targetWasRemoved
                  ? 'It is no longer in the pending review queue.'
                  : 'New parsed bank alerts will appear here while detection is enabled.'
              }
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
              const account = snapshot.accounts.find(
                (candidate) => candidate.id === input.accountId,
              );
              const category = input.categoryId
                ? snapshot.categories.find((candidate) => candidate.id === input.categoryId)
                : undefined;
              const isProcessing = processingSmsIds.has(item.id);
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
                      // This handler runs on user interaction; the ref prevents duplicate SMS processing.
                      // eslint-disable-next-line react-hooks/refs
                      onPress={() => confirmSmsReviewItem(item)}
                      disabled={isProcessing}
                      styles={styles}
                      colors={colors}
                    />
                    <Button
                      label="Edit"
                      secondary
                      onPress={() => editSmsReviewItem(item)}
                      disabled={isProcessing}
                      styles={styles}
                      colors={colors}
                    />
                    <Button
                      label="Delete"
                      secondary
                      onPress={() =>
                        runPendingSmsAction(item.id, (db) =>
                          deletePendingSmsTransaction(db, item.id),
                        )
                      }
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
            <Button
              label="View all pending reviews"
              secondary
              onPress={() => router.replace('/sms-review')}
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
        { key: 'amount', label: 'Amount (₹)', placeholder: '0.00', keyboardType: 'numeric' },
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
        if (!(await requestLoanDueNotificationPermission())) {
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
          creditLimitPaise:
            account.type === 'credit_card'
              ? parseRupeeInput(values.creditLimit || '0', true)
              : null,
        });
      },
      {
        submitLabel: 'Save account',
        initialValues: {
          name: account.name,
          openingBalance: paiseToRupeeInput(account.openingBalancePaise),
          creditLimit:
            account.creditLimitPaise == null ? '' : paiseToRupeeInput(account.creditLimitPaise),
        },
      },
    );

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
        <Button label="Unlock" onPress={() => void unlock()} styles={styles} colors={colors} />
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

  const renderTransactionList = (items: LedgerTransaction[], compact = false) => (
    <View>
      {items.length === 0 ? (
        <EmptyState title="No transactions yet" body="Your income and spending will appear here." />
      ) : (
        items.map((item) => {
          const category = item.categoryId ? categoryMap.get(item.categoryId) : undefined;
          const account = item.accountId ? accountMap.get(item.accountId) : undefined;
          const loanDirection = item.loanId ? loanDirectionMap.get(item.loanId) : undefined;
          const sign = transactionDisplaySign(item.type, loanDirection);
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${labelForType(item.type)}, ${formatPaise(item.amountPaise, snapshot.hideAmounts)}. Tap to edit.`}
              style={[styles.transactionRow, compact && styles.compactRow]}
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
    const recurringPreview = getHomeRecurringReminderPreview(snapshot.recurring);
    const pendingSmsCount = pendingSmsReviewCount(snapshot.pendingSmsTransactions);
    return (
      <View style={styles.flex}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.header}>
            <View>
              <Text style={styles.eyebrow}>YOUR MONEY, IN ONE PLACE</Text>
              <Text style={styles.pageTitle}>Overview</Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Pressable
                style={styles.headerIcon}
                onPress={() => router.push('/transactions')}
                accessibilityLabel="All transactions"
              >
                <MaterialCommunityIcons name="magnify" size={23} color={colors.text} />
              </Pressable>
              <Pressable
                style={styles.headerIcon}
                onPress={() => router.push('/settings')}
                accessibilityLabel="Settings"
              >
                <MaterialCommunityIcons name="cog-outline" size={22} color={colors.text} />
              </Pressable>
            </View>
          </View>

          <View style={styles.balanceCard}>
            <Text style={styles.balanceLabel}>Available balance</Text>
            <Pressable onPress={() => setShowFullBalance((prev) => !prev)}>
              <MoneyAmount
                amountPaise={accountBalances
                  .filter(({ account }) => account.type !== 'credit_card' && !account.isArchived)
                  .reduce((sum, item) => sum + item.balance, 0)}
                hideAmounts={snapshot.hideAmounts}
                compact={!showFullBalance}
                style={styles.balanceValue}
              />
            </Pressable>
            <View style={styles.summaryLine}>
              <SummaryItem
                label="Income this month"
                amountPaise={totals?.incomePaise ?? 0}
                hideAmounts={snapshot.hideAmounts}
                color="#B6F1DF"
              />
              <SummaryItem
                label="Expenses this month"
                amountPaise={totals?.expensePaise ?? 0}
                hideAmounts={snapshot.hideAmounts}
                color="#FFD0C7"
              />
            </View>
          </View>

          <View style={styles.metricGrid}>
            <MetricCard
              title="Today's spending"
              amountPaise={dailyTotals?.expensePaise ?? 0}
              hideAmounts={snapshot.hideAmounts}
              icon="calendar-today"
              styles={styles}
              onPress={() => navigateToTransactionPreset('today-spending')}
            />
            <MetricCard
              title="Credit card dues"
              amountPaise={dues}
              hideAmounts={snapshot.hideAmounts}
              icon="credit-card-outline"
              styles={styles}
              onPress={() => navigateToTransactionPreset('credit-card-dues')}
            />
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

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Bank SMS Pending Review, ${pendingSmsCount} pending`}
            onPress={() => router.push('/sms-review')}
          >
            <View style={[styles.card, styles.smsReviewHomeCard]}>
              <View style={styles.transactionDescription}>
                <Text style={styles.rowTitle}>Bank SMS Pending Review</Text>
                <Text style={styles.smallMuted}>
                  {pendingSmsCount} {pendingSmsCount === 1 ? 'transaction' : 'transactions'} to
                  review
                </Text>
              </View>
              <MaterialCommunityIcons name="chevron-right" size={22} color={colors.accent} />
            </View>
          </Pressable>

          {hasHomeRecurringReminders(snapshot.recurring) && (
            <Card styles={styles}>
              <SectionHeading
                title="Recurring Reminders"
                actionLabel="Manage"
                onAction={() => router.push('/recurring-reminders')}
                styles={styles}
              />
              {recurringPreview.map((item) => (
                <Pressable
                  key={item.id}
                  style={styles.reminderRow}
                  onPress={() =>
                    item.isActive && item.nextDueDate <= currentDate && confirmRecurring(item)
                  }
                >
                  <View style={styles.transactionDescription}>
                    <Text style={styles.rowTitle}>
                      {item.notes ||
                        categoryMap.get(item.categoryId)?.name ||
                        'Recurring transaction'}
                    </Text>
                    <Text style={styles.smallMuted}>
                      {item.isActive ? `Next ${formatDisplayDate(item.nextDueDate)}` : 'Inactive'}
                      {item.isActive && item.nextDueDate <= currentDate
                        ? ' · Tap to review and create'
                        : ''}
                    </Text>
                  </View>
                  <MoneyAmount
                    amountPaise={item.amountPaise}
                    hideAmounts={snapshot.hideAmounts}
                    style={styles.amount}
                  />
                </Pressable>
              ))}
            </Card>
          )}

          <Card styles={styles}>
            <SectionHeading
              title="Monthly Budget"
              actionLabel="Edit budget"
              onAction={addBudget}
              styles={styles}
            />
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
            {budgetPreview.visibleBudgets.length > 0
              ? budgetPreview.visibleBudgets.map((budget) => {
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
                        <View
                          style={[
                            styles.progressFill,
                            {
                              width: `${ratio * 100}%`,
                              backgroundColor: progress.exceeded ? colors.danger : colors.accent,
                            },
                          ]}
                        />
                      </View>
                      <View style={styles.budgetAmountLine}>
                        <MoneyAmount
                          amountPaise={progress.spentPaise}
                          hideAmounts={snapshot.hideAmounts}
                          style={styles.smallMuted}
                        />
                        <Text style={styles.smallMuted}>spent of</Text>
                        <MoneyAmount
                          amountPaise={budget.amountPaise}
                          hideAmounts={snapshot.hideAmounts}
                          style={styles.smallMuted}
                        />
                        <Text style={styles.smallMuted}>·</Text>
                        <MoneyAmount
                          amountPaise={progress.remainingPaise}
                          hideAmounts={snapshot.hideAmounts}
                          style={styles.smallMuted}
                        />
                        <Text style={styles.smallMuted}>left</Text>
                      </View>
                    </View>
                  );
                })
              : null}
            {budgetPreview.hasMoreBudgets && (
              <Pressable
                onPress={() => setShowAllBudgets((shown) => !shown)}
                accessibilityRole="button"
              >
                <Text style={styles.sectionAction}>
                  {showAllBudgets ? 'Show less' : 'See all budgets'}
                </Text>
              </Pressable>
            )}
          </Card>

          <Card styles={styles}>
            <SectionHeading
              title="Spending by category"
              actionLabel={
                topCategories.length > 3 ? (showAllCategories ? 'Show less' : 'See all') : undefined
              }
              onAction={() => setShowAllCategories((shown) => !shown)}
              styles={styles}
            />
            {topCategories.length === 0 ? (
              <EmptyState
                title="Nothing spent this month"
                body="Add an expense to see your category breakdown."
              />
            ) : (
              shownCategories.map(([id, amount]) => {
                const category = categoryMap.get(id);
                const max = topCategories[0]?.[1] ?? amount;
                return (
                  <View key={id} style={styles.budgetRow}>
                    <View style={styles.rowBetween}>
                      <Text style={styles.rowTitle}>{category?.name ?? 'Other'}</Text>
                      <MoneyAmount
                        amountPaise={amount}
                        hideAmounts={snapshot.hideAmounts}
                        style={styles.smallMuted}
                      />
                    </View>
                    <View style={styles.progressTrack}>
                      <View
                        style={[
                          styles.progressFill,
                          {
                            width: `${Math.max(3, (amount / max) * 100)}%`,
                            backgroundColor: category?.color ?? colors.accent,
                          },
                        ]}
                      />
                    </View>
                  </View>
                );
              })
            )}
          </Card>

          <Card styles={styles}>
            <SectionHeading
              title="Recent transactions"
              actionLabel="See all"
              onAction={() => router.push('/transactions')}
              styles={styles}
            />
            {renderTransactionList(snapshot.transactions.slice(0, 6), true)}
          </Card>
        </ScrollView>
      </View>
    );
  };

  const rangeForReport = (): DateRange => {
    if (reportPeriod === 'day') return { start: currentDate, end: currentDate };
    if (reportPeriod === 'week')
      return { start: startOfIsoWeek(currentDate), end: endOfIsoWeek(currentDate) };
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
  };

  const renderReports = () => {
    const range = rangeForReport();
    const reportTotals = incomeExpenseTotals(snapshot.transactions, range);
    const categories = [...categoryExpenseTotals(snapshot.transactions, range).entries()]
      .filter(([, amount]) => amount !== 0)
      .sort((left, right) => right[1] - left[1]);
    const methods = [...paymentMethodBreakdown(snapshot.transactions, range).entries()].sort(
      (a, b) => b[1] - a[1],
    );
    const periodLabels = {
      day: 'Today',
      week: 'This week',
      month: 'This month',
      year: 'This year',
      custom: 'Custom period',
    };
    const customValid = (() => {
      try {
        const start = parseDateInput(customStart);
        const end = parseDateInput(customEnd);
        return start <= end && start <= currentDate && end <= currentDate;
      } catch {
        return false;
      }
    })();
    const trend = Array.from({ length: 6 }, (_, index) => {
      const monthStart = addMonths(startOfMonth(currentDate), index - 5);
      const monthEnd = endOfMonth(monthStart);
      const monthTotal = incomeExpenseTotals(snapshot.transactions, {
        start: monthStart,
        end: monthEnd,
      }).expensePaise;
      return {
        label: new Intl.DateTimeFormat('en-IN', { month: 'short' }).format(
          parseLocalDate(monthStart),
        ),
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
        <ChoiceRow
          choices={['day', 'week', 'month', 'year', 'custom'].map((value) => ({
            label: value[0].toUpperCase() + value.slice(1),
            value,
          }))}
          selected={reportPeriod}
          onSelect={(value) => setReportPeriod(value as typeof reportPeriod)}
          styles={styles}
        />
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
            {!customValid && (
              <Text style={styles.errorText}>Enter a valid date range using DD MMM YYYY.</Text>
            )}
          </View>
        )}
        <Card styles={styles}>
          <Text style={styles.cardKicker}>
            {periodLabels[reportPeriod]} · {formatDisplayDate(range.start)} –{' '}
            {formatDisplayDate(range.end)}
          </Text>
          <View style={styles.reportStats}>
            <ReportStat
              label="Income"
              amountPaise={reportTotals.incomePaise}
              hideAmounts={snapshot.hideAmounts}
              color={colors.positive}
              styles={styles}
            />
            <ReportStat
              label="Expenses"
              amountPaise={reportTotals.expensePaise}
              hideAmounts={snapshot.hideAmounts}
              color={colors.danger}
              styles={styles}
            />
            <ReportStat
              label="Net cash flow"
              amountPaise={reportTotals.netPaise}
              hideAmounts={snapshot.hideAmounts}
              color={reportTotals.netPaise < 0 ? colors.danger : colors.positive}
              styles={styles}
            />
          </View>
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Category breakdown" styles={styles} />
          {categories.length === 0 ? (
            <EmptyState
              title="No activity in this period"
              body="Your category report will show up when you add transactions."
            />
          ) : (
            categories.map(([id, amount]) => (
              <View key={id} style={styles.reportRow}>
                <View style={styles.transactionDescription}>
                  <Text style={styles.rowTitle}>{categoryMap.get(id)?.name ?? 'Other'}</Text>
                  <Text style={styles.smallMuted}>
                    {amount < 0 ? 'Net refunds' : 'Expenses after refunds'}
                  </Text>
                </View>
                <MoneyAmount
                  amountPaise={amount}
                  hideAmounts={snapshot.hideAmounts}
                  style={styles.amount}
                />
              </View>
            ))
          )}
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Six-month spending trend" styles={styles} />
          {trend.map((item, index) => (
            <View key={`${item.label}-${index}`} style={styles.trendRow}>
              <Text style={styles.smallMuted}>{item.label}</Text>
              <View style={styles.trendBarTrack}>
                <View
                  style={[
                    styles.trendBar,
                    { width: `${Math.max(2, (Math.max(0, item.amount) / trendMaximum) * 100)}%` },
                  ]}
                />
              </View>
              <MoneyAmount
                amountPaise={item.amount}
                hideAmounts={snapshot.hideAmounts}
                compact
                style={styles.trendAmount}
              />
            </View>
          ))}
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Payment methods" styles={styles} />
          {methods.length === 0 ? (
            <EmptyState
              title="No payments to report"
              body="Payment breakdowns are based on recorded expenses."
            />
          ) : (
            methods.map(([method, amount]) => (
              <View key={method} style={styles.reportRow}>
                <Text style={styles.rowTitle}>{methodLabel(method)}</Text>
                <MoneyAmount
                  amountPaise={amount}
                  hideAmounts={snapshot.hideAmounts}
                  style={styles.amount}
                />
              </View>
            ))
          )}
        </Card>
        <Card styles={styles}>
          <SectionHeading title="Loans and cards" styles={styles} />
          <ReportRow
            label="Outstanding lent"
            amountPaise={lentAndBorrowed.lentPaise}
            hideAmounts={snapshot.hideAmounts}
            styles={styles}
          />
          <ReportRow
            label="Outstanding borrowed"
            amountPaise={lentAndBorrowed.borrowedPaise}
            hideAmounts={snapshot.hideAmounts}
            styles={styles}
          />
          <ReportRow
            label="Credit card dues"
            amountPaise={dues}
            hideAmounts={snapshot.hideAmounts}
            styles={styles}
          />
        </Card>
      </ScrollView>
    );
  };

  const renderLoans = () => {
    const renderLoanGroup = (direction: Loan['direction'] | 'settled', title: string) => {
      const loans = snapshot.loans.filter((item) => {
        return direction === 'settled'
          ? item.isSettled
          : item.direction === direction && !item.isSettled;
      });
      const expanded = direction === 'lent' ? showAllGivenLoans : showAllTakenLoans;
      const shownLoans = direction === 'settled' || expanded ? loans : loans.slice(0, 3);
      return (
        <Card styles={styles}>
          <SectionHeading
            title={title}
            actionLabel={
              direction !== 'settled' && loans.length > 3
                ? expanded
                  ? 'Show less'
                  : 'See all'
                : undefined
            }
            onAction={() =>
              direction === 'lent'
                ? setShowAllGivenLoans((shown) => !shown)
                : direction === 'borrowed'
                  ? setShowAllTakenLoans((shown) => !shown)
                  : undefined
            }
            styles={styles}
          />
          {loans.length === 0 ? (
            <EmptyState
              title={direction === 'settled' ? 'No settled loans' : 'No loans recorded'}
              body={
                direction === 'settled'
                  ? 'Fully repaid loans will appear here.'
                  : 'Add a loan to track repayments and outstanding balances.'
              }
            />
          ) : (
            shownLoans.map((loan) => {
              const repayments = snapshot.repayments.filter((item) => item.loanId === loan.id);
              const repaymentsWithBalance = repaymentsWithRemainingBalance(loan, repayments);
              const outstanding = loanOutstanding(loan, repayments);
              const addedAmountTransactions = snapshot.transactions.filter(
                (transaction) =>
                  transaction.loanId === loan.id &&
                  transaction.note?.startsWith('Additional amount') &&
                  transaction.type === (loan.direction === 'lent' ? 'loan_given' : 'loan_received'),
              );
              const overdue = loan.dueDate && loan.dueDate < currentDate && outstanding > 0;
              const settled = loan.isSettled;
              const historyExpanded = expandedRepaymentLoans.has(loan.id);
              const shownRepayments = historyExpanded
                ? repaymentsWithBalance
                : repaymentsWithBalance.slice(0, 2);
              const settledAmount = repayments.reduce(
                (total, repayment) => total + repayment.amountPaise,
                0,
              );
              return (
                <View key={loan.id} style={styles.loanCard}>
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
                  {addedAmountTransactions.length > 0 ? (
                    <View style={styles.repaymentHistory}>
                      <Text style={styles.formLabel}>
                        {loan.direction === 'borrowed'
                          ? 'Additional borrowed history'
                          : 'Additional amount history'}
                      </Text>
                      {addedAmountTransactions.map((transaction) => (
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
                    </View>
                  ) : null}
                  {repayments.length > 0 && (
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
                                accountMap.get(repayment.accountId)?.name ||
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
                        'Loans with repayment history cannot be deleted.',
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
        {renderLoanGroup('lent', 'Money lent')}
        {renderLoanGroup('borrowed', 'Money borrowed')}
        {renderLoanGroup('settled', 'Settled')}
      </ScrollView>
    );
  };

  const renderInvestments = () => (
    <InvestmentsScreen
      deposits={snapshot.fixedDeposits}
      hideAmounts={snapshot.hideAmounts}
      colors={colors}
      styles={styles}
      onCreate={async (input: FixedDepositInput) => {
        await createFixedDeposit(await openDatabase(), input);
        await refresh();
      }}
      onUpdate={async (id, input) => {
        await updateFixedDeposit(await openDatabase(), id, input);
        await refresh();
      }}
      onDelete={async (id) => {
        await deleteFixedDeposit(await openDatabase(), id);
        await refresh();
      }}
      onCloseEarly={async (id, input: FixedDepositForeclosureInput) => {
        await closeFixedDepositEarly(await openDatabase(), id, input);
        await refresh();
      }}
      onReinvest={async (id, input: FixedDepositInput) => {
        await reinvestFixedDeposit(await openDatabase(), id, input);
        await refresh();
      }}
    />
  );

  const renderRecurringReminders = () => (
    <View style={styles.flex}>
      <View style={styles.transactionHeader}>
        <Pressable
          style={styles.headerIcon}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          accessibilityLabel="Back"
        >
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
          <EmptyState
            title="No recurring reminders"
            body="Add a reminder for a recurring income or expense."
          />
        ) : (
          <Card styles={styles}>
            {snapshot.recurring.map((item, index) => (
              <View
                key={item.id}
                style={{ ...styles.reminderRow, borderTopWidth: index === 0 ? 0 : 1 }}
              >
                <Pressable
                  style={styles.transactionDescription}
                  onPress={() => {
                    if (item.isActive && item.nextDueDate <= currentDate) confirmRecurring(item);
                  }}
                >
                  <Text style={styles.rowTitle}>
                    {item.notes || categoryMap.get(item.categoryId)?.name || 'Recurring'}
                  </Text>
                  <Text style={styles.smallMuted}>
                    {item.frequency} · next {formatDisplayDate(item.nextDueDate)}
                    {!item.isActive
                      ? ' · Inactive'
                      : item.nextDueDate <= currentDate
                        ? ' · Tap to create'
                        : ''}
                  </Text>
                </Pressable>
                <MoneyAmount
                  amountPaise={item.amountPaise}
                  hideAmounts={snapshot.hideAmounts}
                  style={styles.amount}
                />
                <Pressable
                  onPress={() =>
                    Alert.alert(
                      'Remove reminder?',
                      'This will not delete any transactions already created.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Remove',
                          style: 'destructive',
                          onPress: () =>
                            void dbAction(async (db) => {
                              await deleteRecurring(db, item.id);
                            }),
                        },
                      ],
                    )
                  }
                  style={styles.iconButton}
                  accessibilityLabel="Remove reminder"
                >
                  <MaterialCommunityIcons name="close" size={20} color={colors.muted} />
                </Pressable>
              </View>
            ))}
          </Card>
        )}
      </ScrollView>
    </View>
  );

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
          <SettingRow
            label="Hide monetary amounts"
            detail="Mask balances across the app"
            styles={styles}
          >
            <Switch
              value={snapshot.hideAmounts}
              onValueChange={(value) => void dbAction((db) => setHideAmounts(db, value))}
              trackColor={{ true: colors.accent }}
            />
          </SettingRow>
          <Text style={styles.formLabel}>Theme</Text>
          <ChoiceRow
            choices={['system', 'light', 'dark'].map((value) => ({
              label: value[0].toUpperCase() + value.slice(1),
              value,
            }))}
            selected={snapshot.themeMode}
            onSelect={(value) => void dbAction((db) => setThemeMode(db, value as ThemeMode))}
            styles={styles}
          />
          <SettingRow
            label="Biometric app lock"
            detail={
              biometricEnabled
                ? 'Require authentication to open the app'
                : 'Secure the app with your device biometrics'
            }
            styles={styles}
          >
            <Switch
              value={biometricEnabled}
              onValueChange={(value) => {
                void setBiometricLockEnabled(value)
                  .then(() => setBiometricEnabled(value))
                  .catch((cause: unknown) =>
                    Alert.alert(
                      'Biometric lock',
                      cause instanceof Error ? cause.message : 'Could not update lock',
                    ),
                  );
              }}
              trackColor={{ true: colors.accent }}
            />
          </SettingRow>
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Bank transaction SMS" styles={styles} />
          <Text style={styles.bodyText}>
            Detection runs only on this Android phone. Paisa parses incoming transaction alerts
            locally, never reads your inbox, and does not save SMS text, OTPs, or sender numbers.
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
            Receiver: Declared for SMS_RECEIVED in the Android manifest; delivery requires
            installed-build verification.
          </Text>
          <Text style={styles.smallMuted}>
            Permission: {smsPermissionGranted ? 'Granted' : 'Missing'}
          </Text>
          <Text style={styles.smallMuted}>
            Last SMS received:{' '}
            {snapshot.smsLastReceivedAt
              ? new Date(Number(snapshot.smsLastReceivedAt)).toLocaleString()
              : 'No SMS event has reached Paisa yet'}
          </Text>
          <Text style={styles.rowTitle}>{smsStatusMessage(snapshot.smsLastProcessingStatus)}</Text>
          {snapshot.smsLastFailureReason ? (
            <Text style={styles.errorText}>{smsFailureMessage(snapshot.smsLastFailureReason)}</Text>
          ) : null}
          {!smsPermissionGranted ? (
            <Text style={styles.errorText}>
              Grant Android SMS permission to receive transaction alerts.
            </Text>
          ) : snapshot.smsDetectionEnabled && !snapshot.smsLastReceivedAt ? (
            <Text style={styles.smallMuted}>
              If SMS Detection Status remains unchanged after a bank alert, verify that Android
              delivered SMS_RECEIVED to Paisa.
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
          <SectionHeading title="Loan & recurring reminders" styles={styles} />
          <SettingRow
            label="Notify for loan and recurring reminders"
            detail={
              snapshot.loanDueNotificationsEnabled
                ? 'Due loans and recurring reminders are scheduled at the selected time'
                : 'Notifications are off'
            }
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
          <SectionHeading title="Budgets & Recurring Reminders" styles={styles} />
          <Button
            label="Set a monthly budget"
            onPress={addBudget}
            styles={styles}
            colors={colors}
          />
          <Button
            label="Manage Recurring Reminders"
            secondary
            onPress={() => router.push('/recurring-reminders')}
            styles={styles}
            colors={colors}
          />
        </Card>

        <Card styles={styles}>
          <SectionHeading
            title="Accounts"
            actionLabel="Add"
            onAction={addAccount}
            styles={styles}
          />
          {displayedAccounts.length === 0 ? (
            <EmptyState
              title="No accounts"
              body="Add a cash or bank account to record transactions."
            />
          ) : (
            displayedAccounts.map((account) => {
              const balance =
                accountBalances.find((item) => item.account.id === account.id)?.balance ?? 0;
              return (
                <View key={account.id} style={styles.manageRow}>
                  <Pressable
                    style={styles.transactionDescription}
                    onPress={() => {
                      router.push('/transactions');
                    }}
                  >
                    <Text style={styles.rowTitle}>
                      {account.name}
                      {account.isArchived ? ' · Archived' : ''}
                    </Text>
                    <Text style={styles.smallMuted}>{account.type.replace('_', ' ')}</Text>
                  </Pressable>
                  <MoneyAmount
                    amountPaise={balance}
                    hideAmounts={snapshot.hideAmounts}
                    style={styles.amount}
                  />
                  <Pressable
                    onPress={() => editAccount(account)}
                    style={styles.iconButton}
                    accessibilityLabel={`Edit ${account.name}`}
                  >
                    <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      Alert.alert(
                        `${account.isArchived ? 'Restore' : 'Archive'} account?`,
                        'Existing transactions remain unchanged.',
                        [
                          { text: 'Cancel', style: 'cancel' },
                          {
                            text: account.isArchived ? 'Restore' : 'Archive',
                            onPress: () =>
                              void dbAction((db) =>
                                archiveAccount(db, account.id, !account.isArchived),
                              ),
                          },
                        ],
                      )
                    }
                    style={styles.iconButton}
                    accessibilityLabel={`${account.isArchived ? 'Restore' : 'Archive'} ${account.name}`}
                  >
                    <MaterialCommunityIcons
                      name={account.isArchived ? 'archive-arrow-up-outline' : 'archive-outline'}
                      size={19}
                      color={colors.muted}
                    />
                  </Pressable>
                </View>
              );
            })
          )}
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
          <SectionHeading
            title="Categories"
            actionLabel="Add"
            onAction={addCategory}
            styles={styles}
          />
          {[...expenseCategories, ...incomeCategories].map((category) => (
            <View key={category.id} style={styles.manageRow}>
              <View style={styles.transactionDescription}>
                <Text style={styles.rowTitle}>
                  {category.name}
                  {category.isArchived ? ' · Archived' : ''}
                </Text>
                <Text style={styles.smallMuted}>{category.kind}</Text>
              </View>
              <Pressable
                onPress={() => editCategory(category)}
                style={styles.iconButton}
                accessibilityLabel={`Edit ${category.name}`}
              >
                <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
              </Pressable>
              <Pressable
                onPress={() =>
                  Alert.alert(
                    `${category.isArchived ? 'Restore' : 'Archive'} category?`,
                    'Historical transactions will keep this category.',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: category.isArchived ? 'Restore' : 'Archive',
                        onPress: () =>
                          void dbAction((db) =>
                            archiveCategory(db, category.id, !category.isArchived),
                          ),
                      },
                    ],
                  )
                }
                style={styles.iconButton}
                accessibilityLabel={`${category.isArchived ? 'Restore' : 'Archive'} ${category.name}`}
              >
                <MaterialCommunityIcons
                  name={category.isArchived ? 'archive-arrow-up-outline' : 'archive-outline'}
                  size={19}
                  color={colors.muted}
                />
              </Pressable>
              {!isProtectedDefaultCategory(category) ? (
                <Pressable
                  onPress={() =>
                    Alert.alert(
                      'Delete category?',
                      'Transactions in this category will be reassigned to Other.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Delete',
                          style: 'destructive',
                          onPress: () => void dbAction((db) => deleteCategory(db, category.id)),
                        },
                      ],
                    )
                  }
                  style={styles.iconButton}
                  accessibilityLabel={`Delete ${category.name}`}
                >
                  <MaterialCommunityIcons name="delete-outline" size={19} color={colors.danger} />
                </Pressable>
              ) : null}
            </View>
          ))}
        </Card>

        <Card styles={styles}>
          <SectionHeading title="Backup & export" styles={styles} />
          <Button
            label="Create full backup"
            onPress={() => void exportBackup()}
            styles={styles}
            colors={colors}
          />
          <Button
            label="Restore from backup"
            secondary
            styles={styles}
            colors={colors}
            onPress={() =>
              Alert.alert(
                'Restore local data?',
                'Choose a backup file. Restoring replaces the current ledger.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Choose file', onPress: () => void importBackup() },
                ],
              )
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
                .then((csv) =>
                  exportFile(`expense-transactions-${currentDate}.csv`, csv, 'text/csv'),
                )
                .catch((cause: unknown) =>
                  Alert.alert(
                    'CSV export failed',
                    cause instanceof Error ? cause.message : 'Could not export transactions',
                  ),
                )
            }
          />
          <Button
            label="Clear all financial data"
            secondary
            onPress={confirmClearFinancialData}
            styles={styles}
            colors={colors}
          />
          <Text style={styles.smallMuted}>
            Backups and exports are created locally and shared only when you choose an app.
          </Text>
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
        {showRecurringReminders ? (
          renderRecurringReminders()
        ) : showSmsReview ? (
          renderSmsReview()
        ) : showTransactions ? (
          <View style={styles.flex}>
            <View style={styles.transactionHeader}>
              <Pressable
                style={styles.headerIcon}
                onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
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
              <TextInput
                style={styles.searchInput}
                value={search}
                onChangeText={setSearch}
                placeholder="Search notes, merchants, categories, accounts"
                placeholderTextColor={colors.muted}
                accessibilityLabel="Search transactions"
              />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.filterRow}
              >
                <Chip
                  label="All"
                  selected={transactionTypeFilter === 'all'}
                  onPress={() => setTransactionTypeFilter('all')}
                  styles={styles}
                />
                <Chip
                  label="Expense"
                  selected={transactionTypeFilter === 'expense'}
                  onPress={() => setTransactionTypeFilter('expense')}
                  styles={styles}
                />
                <Chip
                  label="Income"
                  selected={transactionTypeFilter === 'income'}
                  onPress={() => setTransactionTypeFilter('income')}
                  styles={styles}
                />
                <Chip
                  label="Loans"
                  selected={transactionTypeFilter === 'loans'}
                  onPress={() => setTransactionTypeFilter('loans')}
                  styles={styles}
                />
                <Chip
                  label="Credit card dues"
                  selected={transactionTypeFilter === 'credit_card_dues'}
                  onPress={() => setTransactionTypeFilter('credit_card_dues')}
                  styles={styles}
                />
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
            {activeTransactions.length === 0 ? (
              <ScrollView contentContainerStyle={styles.transactionResults}>
                {renderTransactionList([])}
              </ScrollView>
            ) : (
              <FlatList
                data={activeTransactions}
                keyExtractor={(item) => item.id}
                renderItem={({ item }) => renderTransactionList([item])}
                contentContainerStyle={styles.transactionResults}
                initialNumToRender={15}
                maxToRenderPerBatch={10}
                windowSize={7}
                removeClippedSubviews={true}
              />
            )}
          </View>
        ) : (
          <View style={styles.flex}>
            {tab === 'home'
              ? renderHome()
              : tab === 'reports'
                ? renderReports()
                : tab === 'loans'
                  ? renderLoans()
                  : tab === 'investments'
                    ? renderInvestments()
                    : renderSettings()}
          </View>
        )}
      </View>
      {!showTransactions && !showSmsReview && !showRecurringReminders && (
        <View style={styles.bottomBar}>
          <TabButton
            label="Home"
            icon="home-variant-outline"
            selected={tab === 'home'}
            onPress={() => router.replace('/')}
            styles={styles}
          />
          <TabButton
            label="Reports"
            icon="chart-donut"
            selected={tab === 'reports'}
            onPress={() => router.replace('/reports')}
            styles={styles}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add transaction"
            style={styles.addButton}
            onPress={() => startTransactionForm()}
          >
            <MaterialCommunityIcons name="plus" size={27} color="#FFFFFF" />
          </Pressable>
          <TabButton
            label="Loans"
            icon="swap-horizontal"
            selected={tab === 'loans'}
            onPress={() => router.replace('/loans')}
            styles={styles}
          />
          <TabButton
            label="Investments"
            icon="chart-line"
            selected={tab === 'investments'}
            onPress={() => router.replace('/investments')}
            styles={styles}
          />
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
