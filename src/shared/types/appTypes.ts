import type {
  Account,
  Category,
  FixedDeposit,
  InvestmentActivity,
  InvestmentModuleType,
  LedgerTransaction,
  Loan,
  LoanRepayment,
  MonthlyBudget,
  MutualFund,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundTransaction,
  MutualFundValuation,
  PaymentMethod,
  RecurringDeposit,
  RecurringDepositPending,
  RecurringDepositTransaction,
  RecurringTransaction,
  ThemeMode,
} from './domain';
import type { PendingSmsTransaction } from '../../core/database/repositories/smsReview';
import type { RefundableExpenseItem } from '../../core/database/repositories/transactions';

export type KhisafeSnapshot = {
  accounts: Account[];
  categories: Category[];
  transactions: LedgerTransaction[];
  loans: Loan[];
  investments: {
    fixedDeposits: FixedDeposit[];
    recurringDeposits: RecurringDeposit[];
    rdTransactions: RecurringDepositTransaction[];
    rdPending: RecurringDepositPending[];
    mutualFunds: MutualFund[];
    mfTransactions: MutualFundTransaction[];
    mfSchedules: MutualFundRecurringSchedule[];
    mfPending: MutualFundPendingEntry[];
    mfValuations: MutualFundValuation[];
    investmentModules: InvestmentModuleType[];
    investmentActivities: InvestmentActivity[];
  } | null;
  repayments: LoanRepayment[];
  budgets: MonthlyBudget[];
  overallMonthlyBudgetPaise: number | null;
  recurring: RecurringTransaction[];
  themeMode: ThemeMode;
  hideAmounts: boolean;
  defaultAccountId: string | null;
  defaultCreditCardId?: string | null;
  defaultExpenseAccountId: string | null;
  defaultIncomeAccountId: string | null;
  lastUsedAccountsByPaymentMethod?: Partial<Record<PaymentMethod, string | null>>;
  bankAccountOnboardingCompleted: boolean;
  creditCardOnboardingCompleted: boolean;
  smsDetectionEnabled: boolean;
  smsAutoAddTransactionsEnabled: boolean;
  smsLastReceivedAt: string | null;
  smsLastProcessingStatus: string | null;
  smsLastFailureReason: string | null;
  notificationsEnabled: boolean;
  notificationTime: string;
  pendingSmsTransactions: PendingSmsTransaction[];
};

export type Choice = { label: string; value: string; type?: string };

export type FormField = {
  key: string;
  label: string;
  placeholder?: string;
  keyboardType?: 'default' | 'numeric' | 'decimal-pad';
  options?: Choice[];
  multiline?: boolean;
  isToggle?: boolean;
  isTime?: boolean;
  numericRange?: { min: number; max: number; unitLabel?: string };
  allowFuture?: boolean;
  minDate?: (values: Record<string, string>) => string | undefined;
  isVisible?: (values: Record<string, string>) => boolean;
};

export type RefundPickerConfig = {
  categoryNames: ReadonlyMap<string, string>;
  initialSelectedExpense?: RefundableExpenseItem | null;
  loadExpenses: (params: {
    search: string;
    offset: number;
    limit: number;
  }) => Promise<RefundableExpenseItem[]>;
};

export type FormRequest = {
  key: number;
  title: string;
  transactionForm?: boolean;
  smsReviewForm?: boolean;
  accountSelection?: {
    accounts: Account[];
    defaultAccountId: string | null;
    defaultCreditCardId?: string | null;
    lastUsedAccountsByPaymentMethod?: Partial<Record<PaymentMethod, string | null>>;
  };
  refundPicker?: RefundPickerConfig;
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

export type AppTab = 'home' | 'reports' | 'loans' | 'investments' | 'settings';
