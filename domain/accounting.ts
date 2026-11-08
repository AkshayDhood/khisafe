import { calculatePercentage } from './budgetPresentation';
import { isDateInRange, yearMonthOf } from './dates';
import { addPaise, assertPaise, subtractPaise } from './money';
import type {
  Account,
  DateRange,
  IncomeExpenseTotals,
  LedgerTransaction,
  Loan,
  LoanRepayment,
  MonthlyBudget,
} from './types';

export function isAssetAccount(account: Pick<Account, 'type'>): boolean {
  return account.type !== 'credit_card';
}

export function isIncomeExpenseType(type: LedgerTransaction['type']): boolean {
  return type === 'income' || type === 'expense';
}

export function countsAsIncome(tx: LedgerTransaction): boolean {
  return tx.type === 'income';
}

export function countsAsExpense(tx: LedgerTransaction): boolean {
  return tx.type === 'expense';
}

export function countsAsRefund(tx: LedgerTransaction): boolean {
  return tx.type === 'refund';
}

export function filterByDateRange(
  transactions: LedgerTransaction[],
  range: DateRange,
): LedgerTransaction[] {
  return transactions.filter((tx) => isDateInRange(tx.localDate, range.start, range.end));
}

export function incomeExpenseTotals(
  transactions: LedgerTransaction[],
  range?: DateRange,
): IncomeExpenseTotals {
  const scoped = range ? filterByDateRange(transactions, range) : transactions;
  let incomePaise = 0;
  let expensePaise = 0;
  for (const tx of scoped) {
    if (countsAsIncome(tx)) {
      incomePaise = addPaise(incomePaise, tx.amountPaise);
    } else if (countsAsExpense(tx)) {
      expensePaise = addPaise(expensePaise, tx.amountPaise);
    } else if (countsAsRefund(tx)) {
      expensePaise = subtractPaise(expensePaise, tx.amountPaise);
    }
  }
  return {
    incomePaise,
    expensePaise,
    netPaise: subtractPaise(incomePaise, expensePaise),
  };
}

export function monthlyBalance(transactions: LedgerTransaction[], yearMonth: string): number {
  const { start, end } = monthBounds(yearMonth);
  return incomeExpenseTotals(transactions, { start, end }).netPaise;
}

export function categoryExpenseTotals(
  transactions: LedgerTransaction[],
  range?: DateRange,
): Map<string, number> {
  const scoped = range ? filterByDateRange(transactions, range) : transactions;
  const totals = new Map<string, number>();
  for (const tx of scoped) {
    if (!tx.categoryId) {
      continue;
    }
    const current = totals.get(tx.categoryId) ?? 0;
    if (countsAsExpense(tx)) {
      totals.set(tx.categoryId, addPaise(current, tx.amountPaise));
    } else if (countsAsRefund(tx)) {
      totals.set(tx.categoryId, subtractPaise(current, tx.amountPaise));
    }
  }
  return totals;
}

export function categoryIncomeTotals(
  transactions: LedgerTransaction[],
  range?: DateRange,
): Map<string, number> {
  const scoped = range ? filterByDateRange(transactions, range) : transactions;
  const totals = new Map<string, number>();
  for (const tx of scoped) {
    if (!tx.categoryId || !countsAsIncome(tx)) {
      continue;
    }
    totals.set(tx.categoryId, addPaise(totals.get(tx.categoryId) ?? 0, tx.amountPaise));
  }
  return totals;
}

export function paymentMethodBreakdown(
  transactions: LedgerTransaction[],
  range?: DateRange,
): Map<string, number> {
  const scoped = range ? filterByDateRange(transactions, range) : transactions;
  const totals = new Map<string, number>();
  for (const tx of scoped) {
    if (!tx.paymentMethod) {
      continue;
    }
    const current = totals.get(tx.paymentMethod) ?? 0;
    if (countsAsExpense(tx)) {
      totals.set(tx.paymentMethod, addPaise(current, tx.amountPaise));
    } else if (countsAsRefund(tx)) {
      totals.set(tx.paymentMethod, subtractPaise(current, tx.amountPaise));
    }
  }
  return totals;
}

export function accountActivity(
  transactions: LedgerTransaction[],
  accountId: string,
  range?: DateRange,
): number {
  const scoped = range ? filterByDateRange(transactions, range) : transactions;
  let total = 0;
  for (const tx of scoped) {
    if (tx.accountId === accountId || tx.counterpartyAccountId === accountId) {
      total = addPaise(total, tx.amountPaise);
    }
  }
  return total;
}

export function loanOutstanding(loan: Loan, repayments: LoanRepayment[]): number {
  const paid = repayments
    .filter((item) => item.loanId === loan.id)
    .reduce((sum, item) => addPaise(sum, item.amountPaise), 0);
  return subtractPaise(loan.principalPaise, paid);
}

export function repaymentsWithRemainingBalance(
  loan: Loan,
  repayments: LoanRepayment[],
): Array<LoanRepayment & { remainingBalancePaise: number }> {
  let remaining = loan.principalPaise;
  const balances = new Map<string, number>();
  const chronological = [...repayments].sort(
    (left, right) =>
      left.localDate.localeCompare(right.localDate) ||
      left.createdAt.localeCompare(right.createdAt),
  );
  for (const repayment of chronological) {
    remaining = Math.max(0, remaining - repayment.amountPaise);
    balances.set(repayment.id, remaining);
  }
  return repayments.map((repayment) => ({
    ...repayment,
    remainingBalancePaise: balances.get(repayment.id) ?? loan.principalPaise,
  }));
}

export function loanTotals(
  loans: Loan[],
  repayments: LoanRepayment[],
): { lentPaise: number; borrowedPaise: number } {
  let lentPaise = 0;
  let borrowedPaise = 0;
  for (const loan of loans) {
    const outstanding = loanOutstanding(loan, repayments);
    if (loan.direction === 'lent') {
      lentPaise = addPaise(lentPaise, outstanding);
    } else {
      borrowedPaise = addPaise(borrowedPaise, outstanding);
    }
  }
  return { lentPaise, borrowedPaise };
}

export function canRepay(
  loan: Loan,
  repayments: LoanRepayment[],
  amountPaise: number,
  ignoreRepaymentId?: string,
): boolean {
  const relevant = repayments.filter(
    (item) => item.loanId === loan.id && item.id !== ignoreRepaymentId,
  );
  return loanOutstanding(loan, relevant) >= assertPaise(amountPaise);
}

export function budgetSpent(
  transactions: LedgerTransaction[],
  categoryId: string,
  yearMonth: string,
): number {
  const { start, end } = monthBounds(yearMonth);
  return categoryExpenseTotals(transactions, { start, end }).get(categoryId) ?? 0;
}

export function budgetProgress(
  budget: MonthlyBudget,
  transactions: LedgerTransaction[],
): { spentPaise: number; remainingPaise: number; percentUsed: number; exceeded: boolean } {
  const spentPaise = budgetSpent(transactions, budget.categoryId, budget.yearMonth);
  const remainingPaise = subtractPaise(budget.amountPaise, spentPaise);
  const percentUsed = calculatePercentage(spentPaise, budget.amountPaise);

  return {
    spentPaise,
    remainingPaise,
    percentUsed,
    exceeded: spentPaise > budget.amountPaise,
  };
}

function monthBounds(yearMonth: string): DateRange {
  const [year, month] = yearMonth.split('-').map((part) => Number(part));
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const lastDay = new Date(year, month, 0).getDate();
  const end = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

export function computeAccountBalance(
  account: Account,
  transactions: LedgerTransaction[],
  loans: Loan[],
): number {
  let balance = assertPaise(account.openingBalancePaise);
  const loanById = new Map(loans.map((loan) => [loan.id, loan]));

  for (const tx of transactions) {
    if (account.type === 'credit_card') {
      balance = applyCreditCardMovement(account.id, balance, tx);
      continue;
    }
    balance = applyAssetMovement(account.id, balance, tx, loanById);
  }
  return balance;
}

function applyAssetMovement(
  accountId: string,
  balance: number,
  tx: LedgerTransaction,
  loanById: Map<string, Loan>,
): number {
  switch (tx.type) {
    case 'income':
      return tx.accountId === accountId ? addPaise(balance, tx.amountPaise) : balance;
    case 'expense':
      return tx.accountId === accountId ? subtractPaise(balance, tx.amountPaise) : balance;
    case 'refund':
      return tx.accountId === accountId ? addPaise(balance, tx.amountPaise) : balance;
    case 'transfer':
      if (tx.accountId === accountId) {
        return subtractPaise(balance, tx.amountPaise);
      }
      if (tx.counterpartyAccountId === accountId) {
        return addPaise(balance, tx.amountPaise);
      }
      return balance;
    case 'loan_given':
      return tx.accountId === accountId ? subtractPaise(balance, tx.amountPaise) : balance;
    case 'loan_received':
      return tx.accountId === accountId ? addPaise(balance, tx.amountPaise) : balance;
    case 'loan_repayment': {
      if (tx.accountId !== accountId || !tx.loanId) {
        return balance;
      }
      const loan = loanById.get(tx.loanId);
      if (!loan) {
        return balance;
      }
      return loan.direction === 'lent'
        ? addPaise(balance, tx.amountPaise)
        : subtractPaise(balance, tx.amountPaise);
    }
    case 'credit_card_payment':
      return tx.accountId === accountId ? subtractPaise(balance, tx.amountPaise) : balance;
    default:
      return balance;
  }
}

function applyCreditCardMovement(
  accountId: string,
  duePaise: number,
  tx: LedgerTransaction,
): number {
  switch (tx.type) {
    case 'expense':
      return tx.accountId === accountId ? addPaise(duePaise, tx.amountPaise) : duePaise;
    case 'refund':
      return tx.accountId === accountId ? subtractPaise(duePaise, tx.amountPaise) : duePaise;
    case 'credit_card_payment':
      return tx.counterpartyAccountId === accountId
        ? subtractPaise(duePaise, tx.amountPaise)
        : duePaise;
    case 'transfer':
      if (tx.accountId === accountId) {
        return addPaise(duePaise, tx.amountPaise);
      }
      if (tx.counterpartyAccountId === accountId) {
        return subtractPaise(duePaise, tx.amountPaise);
      }
      return duePaise;
    default:
      return duePaise;
  }
}

export function availableCash(
  accounts: Account[],
  transactions: LedgerTransaction[],
  loans: Loan[],
): number {
  return accounts
    .filter((account) => !account.isArchived && isAssetAccount(account))
    .reduce(
      (sum, account) => addPaise(sum, computeAccountBalance(account, transactions, loans)),
      0,
    );
}

export function creditCardDues(
  accounts: Account[],
  transactions: LedgerTransaction[],
  loans: Loan[],
): number {
  return accounts
    .filter((account) => !account.isArchived && account.type === 'credit_card')
    .reduce(
      (sum, account) =>
        addPaise(sum, Math.max(0, computeAccountBalance(account, transactions, loans))),
      0,
    );
}

export function refundsAgainstOriginal(
  original: LedgerTransaction,
  all: LedgerTransaction[],
): number {
  return all
    .filter((tx) => tx.type === 'refund' && tx.linkedTransactionId === original.id)
    .reduce((sum, tx) => addPaise(sum, tx.amountPaise), 0);
}

export function remainingRefundable(
  original: LedgerTransaction,
  all: LedgerTransaction[],
  ignoreRefundId?: string,
): number {
  const already = all
    .filter(
      (tx) =>
        tx.type === 'refund' && tx.linkedTransactionId === original.id && tx.id !== ignoreRefundId,
    )
    .reduce((sum, tx) => addPaise(sum, tx.amountPaise), 0);
  return subtractPaise(original.amountPaise, already);
}

export function inYearMonth(localDate: string, yearMonth: string): boolean {
  return yearMonthOf(localDate) === yearMonth;
}
