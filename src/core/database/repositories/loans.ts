import { canRepay, loanOutstanding } from '../../../features/home/services/accounting';
import { addDays, nowIso } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import { addPaise } from '../../../shared/utils/money';
import type { Loan, LoanDirection, LoanRepayment } from '../../../shared/types/domain';
import {
  ValidationError,
  requireLocalDate,
  requireNotFutureTransactionDate,
  requirePositivePaise,
} from '../../../shared/utils/validation';
import type { DbClient } from '../connection/adapter';
import type { LoanRepaymentRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';
import { getAccount } from './accounts';
import { getLoan, listRepayments } from './loansRead';
import { insertTransaction, refreshWidgetAfterCommit } from './transactions';

export { getLoan, listLoans, listRepayments } from './loansRead';

export class LoanDeletionValidationError extends ValidationError {
  constructor() {
    super('Delete all repayments first before deleting this loan.');
    this.name = 'LoanDeletionValidationError';
  }
}

export async function createLoan(
  db: DbClient,
  input: {
    direction: LoanDirection;
    personName: string;
    principalPaise: number;
    localDate: string;
    dueDate: string | null;
    accountId: string;
    notes: string | null;
  },
): Promise<Loan> {
  if (!input.personName.trim()) {
    throw new ValidationError("Person's name is required");
  }
  requirePositivePaise(input.principalPaise);
  requireLocalDate(input.localDate);
  if (input.dueDate) requireLocalDate(input.dueDate);
  const account = await getAccount(db, input.accountId);
  if (!account || account.isArchived || account.type === 'credit_card') {
    throw new ValidationError('Loans must use an active cash or bank account');
  }
  const loanId = createId();
  const txId = createId();
  const timestamp = nowIso();
  const loan: Loan = {
    id: loanId,
    direction: input.direction,
    personName: input.personName.trim(),
    principalPaise: input.principalPaise,
    localDate: input.localDate,
    dueDate: input.dueDate,
    accountId: input.accountId,
    notes: input.notes,
    isSettled: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  await db.withExclusiveTransaction(async (transactionDb) => {
    await transactionDb.run(
      `INSERT INTO loans (
        id, direction, person_name, principal_paise, local_date, due_date, account_id, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        loan.id,
        loan.direction,
        loan.personName,
        loan.principalPaise,
        loan.localDate,
        loan.dueDate,
        loan.accountId,
        loan.notes,
        timestamp,
        timestamp,
      ],
    );
    await insertTransaction(
      transactionDb,
      {
        type: input.direction === 'lent' ? 'loan_given' : 'loan_received',
        amountPaise: input.principalPaise,
        categoryId: null,
        accountId: input.accountId,
        counterpartyAccountId: null,
        paymentMethod: account.type === 'cash' ? 'cash' : 'bank_transfer',
        localDate: input.localDate,
        note: input.notes,
        merchant: input.personName.trim(),
        loanId,
      },
      txId,
    );
  });
  refreshWidgetAfterCommit();
  await notifyDataChanged();
  return loan;
}

export async function addRepayment(
  db: DbClient,
  input: {
    loanId: string;
    amountPaise: number;
    localDate: string;
    accountId: string;
    note: string | null;
  },
): Promise<LoanRepayment> {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.localDate);
  requireNotFutureTransactionDate('loan_repayment', input.localDate);
  const repayment = await db.withExclusiveTransaction((transactionDb) =>
    createRepaymentInTransaction(transactionDb, input),
  );
  refreshWidgetAfterCommit();
  await notifyDataChanged();
  return repayment;
}

export async function addLoanAmount(
  db: DbClient,
  input: {
    loanId: string;
    amountPaise: number;
    localDate: string;
    accountId: string;
    note: string | null;
  },
): Promise<void> {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.localDate);
  await db.withExclusiveTransaction(async (transactionDb) => {
    const loan = await getLoan(transactionDb, input.loanId);
    if (!loan) throw new ValidationError('Loan not found');
    const transactionType = loan.direction === 'lent' ? 'loan_given' : 'loan_received';
    requireNotFutureTransactionDate(transactionType, input.localDate);
    const account = await getAccount(transactionDb, input.accountId);
    if (!account || account.isArchived || account.type === 'credit_card') {
      throw new ValidationError('Additional loan amounts must use an active cash or bank account');
    }

    const timestamp = nowIso();
    const newPrincipal = addPaise(loan.principalPaise, input.amountPaise);
    await transactionDb.run(
      'UPDATE loans SET principal_paise = ?, is_settled = 0, updated_at = ? WHERE id = ?',
      [newPrincipal, timestamp, loan.id],
    );
    await insertTransaction(
      transactionDb,
      {
        type: transactionType,
        amountPaise: input.amountPaise,
        categoryId: null,
        accountId: input.accountId,
        counterpartyAccountId: null,
        paymentMethod: account.type === 'cash' ? 'cash' : 'bank_transfer',
        localDate: input.localDate,
        note: input.note?.trim() ? `Additional amount: ${input.note.trim()}` : 'Additional amount',
        merchant: loan.personName,
        loanId: loan.id,
      },
      createId(),
    );
  });
  refreshWidgetAfterCommit();
  await notifyDataChanged();
}

export async function settleLoan(
  db: DbClient,
  input: { loanId: string; localDate: string; accountId: string; note?: string | null },
): Promise<LoanRepayment | null> {
  requireLocalDate(input.localDate);
  requireNotFutureTransactionDate('loan_repayment', input.localDate);
  const repayment = await db.withExclusiveTransaction(async (transactionDb) => {
    const loan = await getLoan(transactionDb, input.loanId);
    if (!loan) throw new ValidationError('Loan not found');
    const outstanding = loanOutstanding(loan, await listRepayments(transactionDb, loan.id));
    if (outstanding <= 0) {
      await transactionDb.run('UPDATE loans SET is_settled = 1, updated_at = ? WHERE id = ?', [
        nowIso(),
        loan.id,
      ]);
      return null;
    }
    return createRepaymentInTransaction(transactionDb, {
      loanId: loan.id,
      amountPaise: outstanding,
      localDate: input.localDate,
      accountId: input.accountId,
      note: input.note?.trim() || 'Loan settlement',
    });
  });
  if (repayment !== null) {
    refreshWidgetAfterCommit();
  }
  await notifyDataChanged();
  return repayment;
}

async function createRepaymentInTransaction(
  db: DbClient,
  input: {
    loanId: string;
    amountPaise: number;
    localDate: string;
    accountId: string;
    note: string | null;
  },
): Promise<LoanRepayment> {
  const loan = await getLoan(db, input.loanId);
  if (!loan) throw new ValidationError('Loan not found');
  const repayments = await listRepayments(db, loan.id);
  if (!canRepay(loan, repayments, input.amountPaise)) {
    throw new ValidationError('Repayment cannot exceed outstanding principal');
  }
  const account = await getAccount(db, input.accountId);
  if (!account || account.isArchived || account.type === 'credit_card') {
    throw new ValidationError('Repayments must use an active cash or bank account');
  }
  const txId = createId();
  const repaymentId = createId();
  const timestamp = nowIso();
  await insertTransaction(
    db,
    {
      type: 'loan_repayment',
      amountPaise: input.amountPaise,
      categoryId: null,
      accountId: input.accountId,
      counterpartyAccountId: null,
      paymentMethod: account.type === 'cash' ? 'cash' : 'bank_transfer',
      localDate: input.localDate,
      note: input.note,
      merchant: loan.personName,
      loanId: loan.id,
    },
    txId,
  );
  await db.run(
    `INSERT INTO loan_repayments (
      id, loan_id, amount_paise, local_date, account_id, note, transaction_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      repaymentId,
      loan.id,
      input.amountPaise,
      input.localDate,
      input.accountId,
      input.note,
      txId,
      timestamp,
    ],
  );
  if (
    loanOutstanding(loan, [
      ...repayments,
      {
        id: repaymentId,
        loanId: loan.id,
        amountPaise: input.amountPaise,
        localDate: input.localDate,
        accountId: input.accountId,
        note: input.note,
        transactionId: txId,
        createdAt: timestamp,
      },
    ]) === 0
  ) {
    await db.run('UPDATE loans SET is_settled = 1, updated_at = ? WHERE id = ?', [
      nowIso(),
      loan.id,
    ]);
  }
  return {
    id: repaymentId,
    loanId: loan.id,
    amountPaise: input.amountPaise,
    localDate: input.localDate,
    accountId: input.accountId,
    note: input.note,
    transactionId: txId,
    createdAt: timestamp,
  };
}

export async function deleteRepayment(db: DbClient, id: string): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    const row = await transactionDb.get<LoanRepaymentRow>(
      'SELECT * FROM loan_repayments WHERE id = ?',
      [id],
    );
    if (!row) {
      return;
    }
    await transactionDb.run('DELETE FROM loan_repayments WHERE id = ?', [id]);
    await transactionDb.run('DELETE FROM transactions WHERE id = ?', [row.transaction_id]);
    const loan = await getLoan(transactionDb, row.loan_id);
    if (loan) {
      const settled = loanOutstanding(loan, await listRepayments(transactionDb, loan.id)) <= 0;
      await transactionDb.run('UPDATE loans SET is_settled = ?, updated_at = ? WHERE id = ?', [
        settled ? 1 : 0,
        nowIso(),
        loan.id,
      ]);
    }
  });
  await notifyDataChanged();
}

export async function deleteLoan(db: DbClient, id: string): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    const repayments = await listRepayments(transactionDb, id);
    if (repayments.length > 0) {
      throw new LoanDeletionValidationError();
    }
    await transactionDb.run('DELETE FROM transactions WHERE loan_id = ?', [id]);
    await transactionDb.run('DELETE FROM loans WHERE id = ?', [id]);
  });
  await notifyDataChanged();
}

export async function setLoanSettled(db: DbClient, id: string, settled: boolean): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    const loan = await getLoan(transactionDb, id);
    if (!loan) throw new ValidationError('Loan not found');
    if (settled && loanOutstanding(loan, await listRepayments(transactionDb, loan.id)) > 0) {
      throw new ValidationError('Record the remaining repayment before settling this loan');
    }
    await transactionDb.run('UPDATE loans SET is_settled = ?, updated_at = ? WHERE id = ?', [
      settled ? 1 : 0,
      nowIso(),
      id,
    ]);
  });
  await notifyDataChanged();
}

export function loanStatus(
  loan: Loan,
  repayments: LoanRepayment[],
  today: string,
): 'settled' | 'overdue' | 'upcoming' | 'active' {
  if (loan.isSettled) return 'settled';
  const outstanding = loanOutstanding(loan, repayments);
  if (outstanding <= 0) {
    return 'active';
  }
  if (loan.dueDate && loan.dueDate < today) {
    return 'overdue';
  }
  if (loan.dueDate && loan.dueDate <= addDays(today, 7)) {
    return 'upcoming';
  }
  return 'active';
}
