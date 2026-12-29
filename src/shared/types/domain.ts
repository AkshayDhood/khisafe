export type AccountType = 'cash' | 'bank' | 'credit_card';

export type PaymentMethod =
  'cash' | 'upi' | 'debit_card' | 'credit_card' | 'bank_transfer' | 'other';

export type TransactionType =
  | 'income'
  | 'expense'
  | 'transfer'
  | 'loan_given'
  | 'loan_received'
  | 'loan_repayment'
  | 'credit_card_payment'
  | 'refund';

export type PendingTransactionSource = 'sms' | 'email';
export type PendingTransactionType = Exclude<
  TransactionType,
  'loan_given' | 'loan_received' | 'loan_repayment'
>;

export type CategoryKind = 'income' | 'expense';

export type LoanDirection = 'lent' | 'borrowed' | 'settled';

export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

export type ThemeMode = 'system' | 'light' | 'dark';

export type Account = {
  id: string;
  name: string;
  type: AccountType;
  openingBalancePaise: number;
  creditLimitPaise: number | null;
  isArchived: boolean;
  institutionCode: string | null;
  institutionName: string | null;
  lastFourDigits: string | null;
  billingCycleClosingDay: number | null;
  paymentDueDay: number | null;
  advanceReminderEnabled: boolean;
  reminderDaysBefore: number;
  dueDateReminderEnabled: boolean;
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

export type PendingTransaction = {
  id: string;
  source: PendingTransactionSource;
  sources?: PendingTransactionSource[];
  fingerprint: string;
  smsReferenceHash: string | null;
  referenceHmac: string | null;
  dedupeKey: string | null;
  referenceId: string | null;
  maskedAccount: string | null;
  type: PendingTransactionType;
  amountPaise: number;
  localDate: string;
  localTime: string | null;
  merchant: string | null;
  paymentMethod: PaymentMethod | null;
  confidence: number;
  categoryId: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  linkedTransactionId: string | null;
  status: 'pending' | 'dismissed' | 'confirmed';
  transactionId: string | null;
  institutionCode?: string | null;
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
  accountId: string | null;
  note: string | null;
  transactionId: string | null;
  emiEntryId?: string | null;
  createdAt: string;
};

export type LoanActivity = {
  id: string;
  loanId: string;
  kind: 'additional_amount';
  amountPaise: number;
  localDate: string;
  accountId: string | null;
  note: string | null;
  legacyTransactionId: string | null;
  createdAt: string;
};

export type LoanEmiInput = {
  amountPaise: number;
  frequency: 'monthly';
  startDate: string;
  onDayNotification: boolean;
  advanceNotification: boolean;
  advanceDays: number;
};

export type LoanEmiSchedule = LoanEmiInput & {
  id: string;
  loanId: string;
  nextDueDate: string;
  isActive: boolean;
  generatedThrough: string | null;
  createdAt: string;
  updatedAt: string;
};

export type LoanEmiEntry = {
  id: string;
  loanId: string;
  scheduleId: string;
  stableKey: string;
  scheduledDate: string;
  amountPaise: number;
  instalmentCount: number;
  periodStartDate: string;
  periodEndDate: string;
  isConsolidated: boolean;
  createdAt: string;
};

export type LoanEmiReminder = {
  loanId: string;
  scheduleId: string;
  personName: string;
  direction: 'lent' | 'borrowed';
  dueDate: string;
  notificationDate: string;
  kind: 'on_day' | 'advance';
  amountPaise: number;
  reminderDays: number;
};

export type CreditCardBillReminder = {
  accountId: string;
  accountName: string;
  statementClosingDate: string;
  dueDate: string;
  notificationDate: string;
  kind: 'on_day' | 'advance';
  reminderDays: number;
};

export type FixedDepositPayoutType = 'cumulative' | 'monthly' | 'quarterly' | 'half_yearly';

export type FixedDepositCompoundingFrequency = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';

type FixedDepositTenure = {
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

export type RecurringDepositFrequency =
  'daily' | 'weekly' | 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';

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

export type MutualFundInvestmentType = 'lumpsum' | 'sip';

export type MutualFundTransactionType = 'lumpsum' | 'sip' | 'manual';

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
  themeMode: ThemeMode;
  defaultAccountId: string | null;
  defaultCreditCardId: string | null;
  bankAccountOnboardingCompleted: boolean;
  creditCardOnboardingCompleted: boolean;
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
