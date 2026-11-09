import type {
  Account,
  Category,
  FixedDeposit,
  LedgerTransaction,
  Loan,
  LoanRepayment,
  MonthlyBudget,
  RecurringTransaction,
  ThemeMode,
} from '../../domain/types';
import type { PendingSmsTransaction } from '../../database/repositories/smsReview';

export type PaisaSnapshot = {
  accounts: Account[];
  categories: Category[];
  transactions: LedgerTransaction[];
  loans: Loan[];
  fixedDeposits: FixedDeposit[];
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

export type Choice = { label: string; value: string; type?: string };

export type FormField = {
  key: string;
  label: string;
  placeholder?: string;
  keyboardType?: 'default' | 'numeric';
  options?: Choice[];
  multiline?: boolean;
};

export type FormRequest = {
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

export type AppTab = 'home' | 'reports' | 'loans' | 'investments' | 'settings';
