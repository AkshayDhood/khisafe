export const ACCOUNT_TYPES = ['cash', 'bank', 'savings', 'credit_card'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const PAYMENT_METHODS = [
  'cash',
  'upi',
  'debit_card',
  'credit_card',
  'bank_transfer',
  'other',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const TRANSACTION_TYPES = [
  'income',
  'expense',
  'transfer',
  'loan_given',
  'loan_received',
  'loan_repayment',
  'credit_card_payment',
  'refund',
] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];

export const CATEGORY_KINDS = ['income', 'expense'] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const LOAN_DIRECTIONS = ['lent', 'borrowed', 'settled'] as const;
export type LoanDirection = (typeof LOAN_DIRECTIONS)[number];

export const RECURRING_FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

export const THEME_MODES = ['system', 'light', 'dark'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export type Account = {
  id: string;
  name: string;
  type: AccountType;
  openingBalancePaise: number;
  creditLimitPaise: number | null;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Category = {
  id: string;
  name: string;
  kind: CategoryKind;
  icon: string;
  color: string;
  isArchived: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type LedgerTransaction = {
  id: string;
  type: TransactionType;
  amountPaise: number;
  categoryId: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  paymentMethod: PaymentMethod | null;
  localDate: string;
  localTime?: string | null;
  transactionDatetime?: string | null;
  note: string | null;
  merchant: string | null;
  loanId: string | null;
  linkedTransactionId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Loan = {
  id: string;
  direction: LoanDirection;
  personName: string;
  principalPaise: number;
  localDate: string;
  dueDate: string | null;
  accountId: string;
  notes: string | null;
  isSettled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type LoanRepayment = {
  id: string;
  loanId: string;
  amountPaise: number;
  localDate: string;
  accountId: string;
  note: string | null;
  transactionId: string;
  createdAt: string;
};

export const FIXED_DEPOSIT_PAYOUT_TYPES = [
  'cumulative',
  'monthly',
  'quarterly',
  'half_yearly',
] as const;
export type FixedDepositPayoutType = (typeof FIXED_DEPOSIT_PAYOUT_TYPES)[number];

export const FIXED_DEPOSIT_COMPOUNDING_FREQUENCIES = [
  'monthly',
  'quarterly',
  'half_yearly',
  'yearly',
] as const;
export type FixedDepositCompoundingFrequency =
  (typeof FIXED_DEPOSIT_COMPOUNDING_FREQUENCIES)[number];

export type FixedDepositTenure = {
  years: number;
  months: number;
  days: number;
};

export type FixedDepositInput = {
  bankName: string;
  principalPaise: number;
  interestRate: number;
  startDate: string;
  tenure: FixedDepositTenure;
  maturityDate: string;
  payoutType: FixedDepositPayoutType;
  compoundingFrequency: FixedDepositCompoundingFrequency;
  notes?: string | null;
};

export type FixedDepositStatus = 'upcoming' | 'active' | 'matured' | 'closed_early' | 'reinvested';

export type FixedDepositForeclosureInput = {
  closureDate: string;
  revisedInterestRate?: number | null;
  penaltyPaise?: number | null;
  actualAmountPaise?: number | null;
  notes?: string | null;
};

export type FixedDeposit = FixedDepositInput & {
  id: string;
  createdAt: string;
  updatedAt: string;
  closureDate?: string | null;
  closureInterestRate?: number | null;
  closurePenaltyPaise?: number | null;
  closureActualAmountPaise?: number | null;
  closureEstimatedAmountPaise?: number | null;
  closureAccruedInterestPaise?: number | null;
  closurePaidInterestPaise?: number | null;
  closureNotes?: string | null;
  reinvestedToId?: string | null;
  reinvestedFromId?: string | null;
  reinvestedAmountPaise?: number | null;
  retainedProceedsPaise?: number | null;
};

export const RECURRING_DEPOSIT_FREQUENCIES = [
  'daily',
  'weekly',
  'monthly',
  'quarterly',
  'half_yearly',
  'yearly',
] as const;
export type RecurringDepositFrequency = (typeof RECURRING_DEPOSIT_FREQUENCIES)[number];

export type RecurringDepositStatus = 'upcoming' | 'active' | 'matured' | 'closed';

export type RecurringDepositInput = {
  bankName: string;
  instalmentPaise: number;
  instalmentFrequency: RecurringDepositFrequency;
  interestRate: number;
  startDate: string;
  tenure: FixedDepositTenure;
  maturityDate: string;
  compoundingFrequency: FixedDepositCompoundingFrequency;
  notificationsEnabled: boolean;
  notes?: string | null;
};

export type RecurringDeposit = RecurringDepositInput & {
  id: string;
  closureDate?: string | null;
  scheduleGeneratedThrough?: string | null;
  isPaused?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type RecurringDepositTransaction = {
  id: string;
  rdId: string;
  amountPaise: number;
  localDate: string;
  scheduledDate: string | null;
  createdAt: string;
};

export type RecurringDepositPending = {
  id: string;
  rdId: string;
  scheduledDate: string;
  amountPaise: number;
  createdAt: string;
};

export type RecurringDepositInstalmentInput = { amountPaise: number; localDate: string };

export const MF_CATEGORIES = [
  'large_cap',
  'mid_cap',
  'small_cap',
  'flexi_cap',
  'multi_cap',
  'index_fund',
  'elss',
  'debt',
  'hybrid',
  'other',
] as const;
export type MutualFundCategory = (typeof MF_CATEGORIES)[number];

export const MF_INVESTMENT_TYPES = ['lumpsum', 'sip'] as const;
export type MutualFundInvestmentType = (typeof MF_INVESTMENT_TYPES)[number];

export const MF_TRANSACTION_TYPES = ['lumpsum', 'sip', 'manual'] as const;
export type MutualFundTransactionType = (typeof MF_TRANSACTION_TYPES)[number];

export type MutualFundStatus = 'active' | 'paused' | 'completed' | 'closed';

export type MutualFund = {
  id: string;
  name: string;
  category: MutualFundCategory;
  investmentType: MutualFundInvestmentType;
  startDate: string;
  initialAmountPaise: number;
  currentValuePaise: number;
  valuationDate: string;
  notes?: string | null;
  status: MutualFundStatus;
  closureDate?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MutualFundInput = {
  name: string;
  category: MutualFundCategory;
  investmentType: MutualFundInvestmentType;
  startDate: string;
  amountPaise: number;
  endDate?: string | null;
  reminderEnabled?: boolean;
  notes?: string | null;
};

export type MutualFundTransaction = {
  id: string;
  mfId: string;
  amountPaise: number;
  transactionDate: string;
  transactionType: MutualFundTransactionType;
  notes?: string | null;
  source?: string | null;
  historicalInstallmentCount?: number | null;
  historicalPeriodStart?: string | null;
  historicalPeriodEnd?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MutualFundRecurringSchedule = {
  id: string;
  mfId: string;
  amountPaise: number;
  frequency: 'monthly';
  startDate: string;
  endDate?: string | null;
  nextDueDate: string;
  status: MutualFundStatus;
  reminderEnabled: boolean;
  scheduleGeneratedThrough?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MutualFundPendingEntry = {
  id: string;
  mfId: string;
  recurringScheduleId: string;
  amountPaise: number;
  scheduledDate: string;
  status: 'pending' | 'accepted' | 'deleted' | 'skipped';
  createdAt: string;
  updatedAt: string;
};

export type MutualFundValuation = {
  id: string;
  mfId: string;
  currentValuePaise: number;
  totalInvestedPaise: number;
  valuationDate: string;
  createdAt: string;
};

export type MutualFundReminder = {
  mfId: string;
  fundName: string;
  date: string;
};

export type InvestmentModuleType = 'fd' | 'rd' | 'mf';
export type InvestmentActivityAction =
  'created' | 'instalment' | 'closed' | 'valuation' | 'investment';

export type InvestmentActivity = {
  id: string;
  module: InvestmentModuleType;
  investmentId: string;
  refId: string | null;
  action: InvestmentActivityAction;
  title: string;
  amountPaise: number | null;
  activityDate: string;
  createdAt: string;
};

export type MonthlyBudget = {
  id: string;
  categoryId: string;
  yearMonth: string;
  amountPaise: number;
  createdAt: string;
  updatedAt: string;
};

export type RecurringTransaction = {
  id: string;
  type: 'income' | 'expense';
  amountPaise: number;
  categoryId: string;
  accountId: string;
  paymentMethod: PaymentMethod | null;
  frequency: RecurringFrequency;
  nextDueDate: string;
  notes: string | null;
  isActive: boolean;
  lastNotifiedDate: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AppSettings = {
  hideAmounts: boolean;
  biometricLock: boolean;
  themeMode: ThemeMode;
  defaultExpenseAccountId: string | null;
  defaultIncomeAccountId: string | null;
  smsDetectionEnabled: boolean;
  smsAutoAddTransactionsEnabled: boolean;
  smsLastReceivedAt?: string | null;
  smsLastProcessingStatus?: string | null;
  smsLastFailureReason?: string | null;
  notificationsEnabled: boolean;
  notificationTime: string;
};

export type DateRange = {
  start: string;
  end: string;
};

export type IncomeExpenseTotals = {
  incomePaise: number;
  expensePaise: number;
  netPaise: number;
};
