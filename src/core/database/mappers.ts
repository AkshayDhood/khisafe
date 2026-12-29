import type {
  Account,
  AccountType,
  Category,
  CategoryKind,
  FixedDeposit,
  InvestmentActivity,
  LedgerTransaction,
  Loan,
  LoanActivity,
  LoanDirection,
  LoanEmiEntry,
  LoanEmiSchedule,
  LoanRepayment,
  MonthlyBudget,
  MutualFund,
  MutualFundCategory,
  MutualFundInvestmentType,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundStatus,
  MutualFundTransaction,
  MutualFundTransactionType,
  MutualFundValuation,
  PaymentMethod,
  RecurringDeposit,
  RecurringDepositPending,
  RecurringDepositTransaction,
  RecurringFrequency,
  RecurringTransaction,
  TransactionType,
} from '../../shared/types/domain';

export type AccountRow = {
  id: string;
  name: string;
  type: AccountType;
  opening_balance_paise: number;
  credit_limit_paise: number | null;
  is_archived: number;
  institution_code?: string | null;
  institution_name?: string | null;
  last_four_digits?: string | null;
  billing_cycle_closing_day: number | null;
  payment_due_day: number | null;
  advance_reminder_enabled: number;
  reminder_days_before: number;
  due_date_reminder_enabled: number;
  created_at: string;
  updated_at: string;
};

export type CategoryRow = {
  id: string;
  name: string;
  kind: CategoryKind;
  icon: string;
  color: string;
  is_archived: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type TransactionRow = {
  id: string;
  type: TransactionType;
  amount_paise: number;
  category_id: string | null;
  account_id: string | null;
  counterparty_account_id: string | null;
  payment_method: PaymentMethod | null;
  local_date: string;
  local_time?: string | null;
  transaction_datetime?: string | null;
  note: string | null;
  merchant: string | null;
  loan_id: string | null;
  linked_transaction_id: string | null;
  created_at: string;
  updated_at: string;
};

export type LoanRow = {
  id: string;
  direction: LoanDirection;
  person_name: string;
  principal_paise: number;
  local_date: string;
  due_date: string | null;
  account_id: string;
  notes: string | null;
  is_settled?: number;
  created_at: string;
  updated_at: string;
};

export type LoanRepaymentRow = {
  id: string;
  loan_id: string;
  amount_paise: number;
  local_date: string;
  account_id: string | null;
  note: string | null;
  transaction_id: string | null;
  emi_entry_id?: string | null;
  created_at: string;
};

export type LoanActivityRow = {
  id: string;
  loan_id: string;
  kind: 'additional_amount';
  amount_paise: number;
  local_date: string;
  account_id: string | null;
  note: string | null;
  legacy_transaction_id: string | null;
  created_at: string;
};

export type LoanEmiScheduleRow = {
  id: string;
  loan_id: string;
  amount_paise: number;
  frequency: 'monthly';
  start_date: string;
  next_due_date: string;
  on_day_notification: number;
  advance_notification: number;
  advance_days: number;
  is_active: number;
  generated_through: string | null;
  created_at: string;
  updated_at: string;
};

export type LoanEmiEntryRow = {
  id: string;
  loan_id: string;
  schedule_id: string;
  stable_key: string;
  scheduled_date: string;
  amount_paise: number;
  instalment_count: number;
  period_start_date: string;
  period_end_date: string;
  is_consolidated: number;
  created_at: string;
};

export type FixedDepositRow = {
  id: string;
  bank_name: string;
  principal_paise: number;
  interest_rate: number;
  start_date: string;
  tenure_years: number;
  tenure_months: number;
  tenure_days: number;
  maturity_date: string;
  payout_type: FixedDeposit['payoutType'];
  compounding_frequency: FixedDeposit['compoundingFrequency'];
  closure_date?: string | null;
  closure_interest_rate?: number | null;
  closure_penalty_paise?: number | null;
  closure_actual_amount_paise?: number | null;
  closure_estimated_amount_paise?: number | null;
  closure_accrued_interest_paise?: number | null;
  closure_paid_interest_paise?: number | null;
  closure_notes?: string | null;
  reinvested_to_id?: string | null;
  reinvested_from_id?: string | null;
  reinvested_amount_paise?: number | null;
  retained_proceeds_paise?: number | null;
  notes?: string | null;
  created_at: string;
  updated_at: string;
};

export type RecurringDepositRow = {
  id: string;
  bank_name: string;
  instalment_paise: number;
  instalment_frequency: RecurringDeposit['instalmentFrequency'];
  interest_rate: number;
  start_date: string;
  tenure_years: number;
  tenure_months: number;
  tenure_days: number;
  maturity_date: string;
  compounding_frequency: RecurringDeposit['compoundingFrequency'];
  notifications_enabled: number;
  closure_date: string | null;
  schedule_generated_through: string | null;
  notes: string | null;
  is_paused: number;
  created_at: string;
  updated_at: string;
};

export type RecurringDepositTransactionRow = {
  id: string;
  rd_id: string;
  amount_paise: number;
  local_date: string;
  scheduled_date: string | null;
  created_at: string;
};

export type RecurringDepositPendingRow = {
  id: string;
  rd_id: string;
  scheduled_date: string;
  amount_paise: number;
  created_at: string;
};

export type InvestmentActivityRow = {
  id: string;
  module: InvestmentActivity['module'];
  investment_id: string;
  ref_id: string | null;
  action: InvestmentActivity['action'];
  title: string;
  amount_paise: number | null;
  activity_date: string;
  created_at: string;
};

export type BudgetRow = {
  id: string;
  category_id: string;
  year_month: string;
  amount_paise: number;
  created_at: string;
  updated_at: string;
};

export type RecurringRow = {
  id: string;
  type: 'income' | 'expense';
  amount_paise: number;
  category_id: string;
  account_id: string;
  payment_method: PaymentMethod | null;
  frequency: RecurringFrequency;
  next_due_date: string;
  notes: string | null;
  is_active: number;
  last_notified_date: string | null;
  created_at: string;
  updated_at: string;
};

export function mapAccount(row: AccountRow): Account {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    openingBalancePaise: row.opening_balance_paise,
    creditLimitPaise: row.credit_limit_paise,
    isArchived: Boolean(row.is_archived),
    institutionCode: row.institution_code ?? null,
    institutionName: row.institution_name ?? null,
    lastFourDigits: row.last_four_digits ?? null,
    billingCycleClosingDay: row.billing_cycle_closing_day,
    paymentDueDay: row.payment_due_day,
    advanceReminderEnabled: Boolean(row.advance_reminder_enabled),
    reminderDaysBefore: row.reminder_days_before,
    dueDateReminderEnabled: Boolean(row.due_date_reminder_enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    icon: row.icon,
    color: row.color,
    isArchived: Boolean(row.is_archived),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapTransaction(row: TransactionRow): LedgerTransaction {
  return {
    id: row.id,
    type: row.type,
    amountPaise: row.amount_paise,
    categoryId: row.category_id,
    accountId: row.account_id,
    counterpartyAccountId: row.counterparty_account_id,
    paymentMethod: row.payment_method,
    localDate: row.local_date,
    localTime: row.local_time ?? null,
    transactionDatetime: row.transaction_datetime ?? null,
    note: row.note,
    merchant: row.merchant,
    loanId: row.loan_id,
    linkedTransactionId: row.linked_transaction_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapLoan(row: LoanRow): Loan {
  return {
    id: row.id,
    direction: row.direction,
    personName: row.person_name,
    principalPaise: row.principal_paise,
    localDate: row.local_date,
    dueDate: row.due_date,
    accountId: row.account_id,
    notes: row.notes,
    isSettled: Boolean(row.is_settled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRepayment(row: LoanRepaymentRow): LoanRepayment {
  return {
    id: row.id,
    loanId: row.loan_id,
    amountPaise: row.amount_paise,
    localDate: row.local_date,
    accountId: row.account_id,
    note: row.note,
    transactionId: row.transaction_id,
    emiEntryId: row.emi_entry_id ?? null,
    createdAt: row.created_at,
  };
}

export function mapLoanActivity(row: LoanActivityRow): LoanActivity {
  return {
    id: row.id,
    loanId: row.loan_id,
    kind: row.kind,
    amountPaise: row.amount_paise,
    localDate: row.local_date,
    accountId: row.account_id,
    note: row.note,
    legacyTransactionId: row.legacy_transaction_id,
    createdAt: row.created_at,
  };
}

export function mapLoanEmiSchedule(row: LoanEmiScheduleRow): LoanEmiSchedule {
  return {
    id: row.id,
    loanId: row.loan_id,
    amountPaise: row.amount_paise,
    frequency: row.frequency,
    startDate: row.start_date,
    nextDueDate: row.next_due_date,
    onDayNotification: Boolean(row.on_day_notification),
    advanceNotification: Boolean(row.advance_notification),
    advanceDays: row.advance_days,
    isActive: Boolean(row.is_active),
    generatedThrough: row.generated_through,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapLoanEmiEntry(row: LoanEmiEntryRow): LoanEmiEntry {
  return {
    id: row.id,
    loanId: row.loan_id,
    scheduleId: row.schedule_id,
    stableKey: row.stable_key,
    scheduledDate: row.scheduled_date,
    amountPaise: row.amount_paise,
    instalmentCount: row.instalment_count,
    periodStartDate: row.period_start_date,
    periodEndDate: row.period_end_date,
    isConsolidated: Boolean(row.is_consolidated),
    createdAt: row.created_at,
  };
}

export function mapFixedDeposit(row: FixedDepositRow): FixedDeposit {
  return {
    id: row.id,
    bankName: row.bank_name,
    principalPaise: row.principal_paise,
    interestRate: row.interest_rate,
    startDate: row.start_date,
    tenure: {
      years: row.tenure_years,
      months: row.tenure_months,
      days: row.tenure_days,
    },
    maturityDate: row.maturity_date,
    payoutType: row.payout_type,
    compoundingFrequency: row.compounding_frequency,
    closureDate: row.closure_date ?? null,
    closureInterestRate: row.closure_interest_rate ?? null,
    closurePenaltyPaise: row.closure_penalty_paise ?? null,
    closureActualAmountPaise: row.closure_actual_amount_paise ?? null,
    closureEstimatedAmountPaise: row.closure_estimated_amount_paise ?? null,
    closureAccruedInterestPaise: row.closure_accrued_interest_paise ?? null,
    closurePaidInterestPaise: row.closure_paid_interest_paise ?? null,
    closureNotes: row.closure_notes ?? null,
    reinvestedToId: row.reinvested_to_id ?? null,
    reinvestedFromId: row.reinvested_from_id ?? null,
    reinvestedAmountPaise: row.reinvested_amount_paise ?? null,
    retainedProceedsPaise: row.retained_proceeds_paise ?? null,
    notes: row.notes ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRecurringDeposit(row: RecurringDepositRow): RecurringDeposit {
  return {
    id: row.id,
    bankName: row.bank_name,
    instalmentPaise: row.instalment_paise,
    instalmentFrequency: row.instalment_frequency,
    interestRate: row.interest_rate,
    startDate: row.start_date,
    tenure: { years: row.tenure_years, months: row.tenure_months, days: row.tenure_days },
    maturityDate: row.maturity_date,
    compoundingFrequency: row.compounding_frequency,
    notificationsEnabled: Boolean(row.notifications_enabled),
    closureDate: row.closure_date,
    scheduleGeneratedThrough: row.schedule_generated_through,
    notes: row.notes,
    isPaused: Boolean(row.is_paused),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRecurringDepositTransaction(
  row: RecurringDepositTransactionRow,
): RecurringDepositTransaction {
  return {
    id: row.id,
    rdId: row.rd_id,
    amountPaise: row.amount_paise,
    localDate: row.local_date,
    scheduledDate: row.scheduled_date,
    createdAt: row.created_at,
  };
}

export function mapRecurringDepositPending(
  row: RecurringDepositPendingRow,
): RecurringDepositPending {
  return {
    id: row.id,
    rdId: row.rd_id,
    scheduledDate: row.scheduled_date,
    amountPaise: row.amount_paise,
    createdAt: row.created_at,
  };
}

export function mapInvestmentActivity(row: InvestmentActivityRow): InvestmentActivity {
  return {
    id: row.id,
    module: row.module,
    investmentId: row.investment_id,
    refId: row.ref_id,
    action: row.action,
    title: row.title,
    amountPaise: row.amount_paise,
    activityDate: row.activity_date,
    createdAt: row.created_at,
  };
}

export function mapBudget(row: BudgetRow): MonthlyBudget {
  return {
    id: row.id,
    categoryId: row.category_id,
    yearMonth: row.year_month,
    amountPaise: row.amount_paise,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRecurring(row: RecurringRow): RecurringTransaction {
  return {
    id: row.id,
    type: row.type,
    amountPaise: row.amount_paise,
    categoryId: row.category_id,
    accountId: row.account_id,
    paymentMethod: row.payment_method,
    frequency: row.frequency,
    nextDueDate: row.next_due_date,
    notes: row.notes,
    isActive: Boolean(row.is_active),
    lastNotifiedDate: row.last_notified_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export type MutualFundRow = {
  id: string;
  name: string;
  category: MutualFundCategory;
  investment_type: MutualFundInvestmentType;
  start_date: string;
  initial_amount_paise: number;
  current_value_paise: number;
  valuation_date: string;
  notes: string | null;
  status: MutualFundStatus;
  closure_date: string | null;
  created_at: string;
  updated_at: string;
};

export type MutualFundTransactionRow = {
  id: string;
  mf_id: string;
  amount_paise: number;
  transaction_date: string;
  transaction_type: MutualFundTransactionType;
  notes: string | null;
  source: string | null;
  historical_installment_count: number | null;
  historical_period_start: string | null;
  historical_period_end: string | null;
  created_at: string;
  updated_at: string;
};

export type MutualFundScheduleRow = {
  id: string;
  mf_id: string;
  amount_paise: number;
  frequency: 'monthly';
  start_date: string;
  end_date: string | null;
  next_due_date: string;
  status: MutualFundStatus;
  reminder_enabled: number;
  schedule_generated_through: string | null;
  created_at: string;
  updated_at: string;
};

export type MutualFundPendingRow = {
  id: string;
  mf_id: string;
  recurring_schedule_id: string;
  amount_paise: number;
  scheduled_date: string;
  status: 'pending' | 'accepted' | 'deleted' | 'skipped';
  created_at: string;
  updated_at: string;
};

export type MutualFundValuationRow = {
  id: string;
  mf_id: string;
  current_value_paise: number;
  total_invested_paise: number;
  valuation_date: string;
  created_at: string;
};

export function mapMutualFund(row: MutualFundRow): MutualFund {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    investmentType: row.investment_type,
    startDate: row.start_date,
    initialAmountPaise: row.initial_amount_paise,
    currentValuePaise: row.current_value_paise,
    valuationDate: row.valuation_date,
    notes: row.notes,
    status: row.status,
    closureDate: row.closure_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMutualFundTransaction(row: MutualFundTransactionRow): MutualFundTransaction {
  return {
    id: row.id,
    mfId: row.mf_id,
    amountPaise: row.amount_paise,
    transactionDate: row.transaction_date,
    transactionType: row.transaction_type,
    notes: row.notes,
    source: row.source,
    historicalInstallmentCount: row.historical_installment_count,
    historicalPeriodStart: row.historical_period_start,
    historicalPeriodEnd: row.historical_period_end,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMutualFundSchedule(row: MutualFundScheduleRow): MutualFundRecurringSchedule {
  return {
    id: row.id,
    mfId: row.mf_id,
    amountPaise: row.amount_paise,
    frequency: row.frequency,
    startDate: row.start_date,
    endDate: row.end_date,
    nextDueDate: row.next_due_date,
    status: row.status,
    reminderEnabled: Boolean(row.reminder_enabled),
    scheduleGeneratedThrough: row.schedule_generated_through,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMutualFundPending(row: MutualFundPendingRow): MutualFundPendingEntry {
  return {
    id: row.id,
    mfId: row.mf_id,
    recurringScheduleId: row.recurring_schedule_id,
    amountPaise: row.amount_paise,
    scheduledDate: row.scheduled_date,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMutualFundValuation(row: MutualFundValuationRow): MutualFundValuation {
  return {
    id: row.id,
    mfId: row.mf_id,
    currentValuePaise: row.current_value_paise,
    totalInvestedPaise: row.total_invested_paise,
    valuationDate: row.valuation_date,
    createdAt: row.created_at,
  };
}
