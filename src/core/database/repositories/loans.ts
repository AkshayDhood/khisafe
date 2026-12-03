import { canRepay, loanOutstanding } from '../../../features/home/services/accounting';
import { nowIso } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import { addPaise } from '../../../shared/utils/money';
import type {
  Loan,
  LoanActivity,
  LoanDirection,
  LoanEmiInput,
  LoanRepayment,
} from '../../../shared/types/domain';
import {
  ValidationError,
  requireLocalDate,
  requireNotFutureTransactionDate,
  requirePositivePaise,
} from '../../../shared/utils/validation';
import type { DbClient } from '../connection/adapter';
import { mapLoanActivity, type LoanActivityRow, type LoanRepaymentRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';
import { getLoan, listRepayments } from './loansRead';
import { refreshWidgetAfterCommit } from './transactions';
import { disableLoanEmiSchedule, saveLoanEmiSchedule, validateLoanEmiInput } from './loanEmi';

export {
  getLoan,
  listLoans,
  listNotificationLoans,
  listNotificationRepayments,
  listRepayments,
} from './loansRead';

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
    principalPaise?: number;
    amountPaise?: number;
    localDate: string;
    dueDate?: string | null;
    accountId: string;
    notes?: string | null;
    emi?: LoanEmiInput | null;
  },
): Promise<Loan> {
  const principalPaise = input.principalPaise ?? input.amountPaise ?? 0;
  if (!input.personName.trim()) {
    throw new ValidationError("Person's name is required");
  }
  requirePositivePaise(principalPaise);
  requireLocalDate(input.localDate);
  const dueDate = input.dueDate ?? null;
  const notes = input.notes ?? null;
  if (dueDate) requireLocalDate(dueDate);
  if (input.emi) {
    const emiError = validateLoanEmiInput(input.emi, {
      loanLocalDate: input.localDate,
      principalPaise,
    });
    if (emiError) throw new ValidationError(emiError);
  }
  const loanId = createId();
  const timestamp = nowIso();
  const loan: Loan = {
    id: loanId,
    direction: input.direction,
    personName: input.personName.trim(),
    principalPaise,
    localDate: input.localDate,
    dueDate,
    accountId: input.accountId,
    notes,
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
  });
  if (input.emi) {
    try {
      await saveLoanEmiSchedule(db, loan.id, input.emi);
    } catch (cause) {
      await db.withExclusiveTransaction(async (tx) => {
        await tx.run('DELETE FROM loan_emi_entries WHERE loan_id = ?', [loan.id]);
        await tx.run('DELETE FROM loan_emi_schedules WHERE loan_id = ?', [loan.id]);
        await tx.run('DELETE FROM loans WHERE id = ?', [loan.id]);
      });
      throw cause;
    }
  }
  refreshWidgetAfterCommit();
  await notifyDataChanged('loans');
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
    emiEntryId?: string | null;
  },
): Promise<LoanRepayment> {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.localDate);
  requireNotFutureTransactionDate('loan_repayment', input.localDate);
  const repayment = await db.withExclusiveTransaction((transactionDb) =>
    createRepaymentInTransaction(transactionDb, input),
  );
  refreshWidgetAfterCommit();
  await notifyDataChanged('loans');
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
    requireNotFutureTransactionDate(
      loan.direction === 'lent' ? 'loan_given' : 'loan_received',
      input.localDate,
    );

    const timestamp = nowIso();
    const newPrincipal = addPaise(loan.principalPaise, input.amountPaise);
    await transactionDb.run(
      'UPDATE loans SET principal_paise = ?, is_settled = 0, updated_at = ? WHERE id = ?',
      [newPrincipal, timestamp, loan.id],
    );
    await transactionDb.run(
      `INSERT INTO loan_activities (
        id, loan_id, kind, amount_paise, local_date, note, account_id, legacy_transaction_id, created_at
      ) VALUES (?, ?, 'additional_amount', ?, ?, ?, ?, NULL, ?)`,
      [
        createId(),
        loan.id,
        input.amountPaise,
        input.localDate,
        input.note?.trim() ? `Additional amount: ${input.note.trim()}` : 'Additional amount',
        input.accountId || null,
        timestamp,
      ],
    );
  });
  refreshWidgetAfterCommit();
  await notifyDataChanged('loans');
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
      await transactionDb.run(
        'UPDATE loan_emi_schedules SET is_active = 0, updated_at = ? WHERE loan_id = ?',
        [nowIso(), loan.id],
      );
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
  await notifyDataChanged('loans');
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
    emiEntryId?: string | null;
  },
): Promise<LoanRepayment> {
  const loan = await getLoan(db, input.loanId);
  if (!loan) throw new ValidationError('Loan not found');
  const repayments = await listRepayments(db, loan.id);
  if (!canRepay(loan, repayments, input.amountPaise)) {
    throw new ValidationError('Repayment cannot exceed outstanding principal');
  }
  const repaymentId = createId();
  const timestamp = nowIso();
  if (input.emiEntryId) {
    const entry = await db.get<{ amount_paise: number; loan_id: string }>(
      'SELECT amount_paise, loan_id FROM loan_emi_entries WHERE id = ?',
      [input.emiEntryId],
    );
    if (!entry || entry.loan_id !== loan.id) {
      throw new ValidationError('EMI entry does not belong to this loan');
    }
    const paid = await db.get<{ amount_paise: number }>(
      'SELECT COALESCE(SUM(amount_paise), 0) AS amount_paise FROM loan_repayments WHERE emi_entry_id = ?',
      [input.emiEntryId],
    );
    if (input.amountPaise > entry.amount_paise - (paid?.amount_paise ?? 0)) {
      throw new ValidationError('EMI payment cannot exceed the remaining EMI amount');
    }
  }
  await db.run(
    `INSERT INTO loan_repayments (
      id, loan_id, amount_paise, local_date, account_id, note, transaction_id, emi_entry_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    [
      repaymentId,
      loan.id,
      input.amountPaise,
      input.localDate,
      input.accountId,
      input.note,
      input.emiEntryId ?? null,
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
        transactionId: null,
        emiEntryId: input.emiEntryId ?? null,
        createdAt: timestamp,
      },
    ]) === 0
  ) {
    await db.run('UPDATE loans SET is_settled = 1, updated_at = ? WHERE id = ?', [
      nowIso(),
      loan.id,
    ]);
    await db.run('UPDATE loan_emi_schedules SET is_active = 0, updated_at = ? WHERE loan_id = ?', [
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
    transactionId: null,
    emiEntryId: input.emiEntryId ?? null,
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
    if (row.transaction_id) {
      await transactionDb.run('UPDATE transactions SET loan_id = NULL WHERE id = ?', [
        row.transaction_id,
      ]);
    }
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
  await notifyDataChanged('loans');
}

export async function deleteLoan(db: DbClient, id: string): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    const repayments = await listRepayments(transactionDb, id);
    if (repayments.length > 0) {
      throw new LoanDeletionValidationError();
    }
    const emiHistory = await transactionDb.get<{ count: number }>(
      'SELECT COUNT(*) AS count FROM loan_emi_entries WHERE loan_id = ?',
      [id],
    );
    if ((emiHistory?.count ?? 0) > 0) {
      throw new ValidationError('Delete is unavailable because this loan has EMI history');
    }
    await transactionDb.run('DELETE FROM loan_emi_schedules WHERE loan_id = ?', [id]);
    await transactionDb.run('DELETE FROM loan_activities WHERE loan_id = ?', [id]);
    await transactionDb.run('UPDATE transactions SET loan_id = NULL WHERE loan_id = ?', [id]);
    await transactionDb.run('DELETE FROM loans WHERE id = ?', [id]);
  });
  await notifyDataChanged('loans');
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
    if (settled) {
      await transactionDb.run(
        'UPDATE loan_emi_schedules SET is_active = 0, updated_at = ? WHERE loan_id = ?',
        [nowIso(), id],
      );
    }
  });
  await notifyDataChanged('loans');
}

export async function updateLoan(
  db: DbClient,
  id: string,
  input: {
    personName: string;
    direction: LoanDirection;
    localDate: string;
    dueDate?: string | null;
    notes?: string | null;
    principalPaise?: number;
    emi?: LoanEmiInput | null;
  },
): Promise<Loan> {
  if (!input.personName.trim()) throw new ValidationError("Person's name is required");
  requireLocalDate(input.localDate);
  if (input.dueDate) requireLocalDate(input.dueDate);
  if (input.principalPaise != null) requirePositivePaise(input.principalPaise);
  if (input.emi) {
    const error = validateLoanEmiInput(input.emi, {
      loanLocalDate: input.localDate,
      principalPaise: input.principalPaise,
    });
    if (error) throw new ValidationError(error);
  }
  await db.withExclusiveTransaction(async (tx) => {
    const loan = await getLoan(tx, id);
    if (!loan) throw new ValidationError('Loan not found');
    const principalPaise = input.principalPaise ?? loan.principalPaise;
    if (input.emi) {
      const emiError = validateLoanEmiInput(input.emi, {
        loanLocalDate: input.localDate,
        principalPaise,
      });
      if (emiError) throw new ValidationError(emiError);
    }
    const repaid = await listRepayments(tx, id);
    if (loanOutstanding({ ...loan, principalPaise }, repaid) < 0) {
      throw new ValidationError('Principal cannot be less than repayments already recorded');
    }
    await tx.run(
      `UPDATE loans SET direction = ?, person_name = ?, principal_paise = ?, local_date = ?,
       due_date = ?, notes = ?, updated_at = ? WHERE id = ?`,
      [
        input.direction,
        input.personName.trim(),
        principalPaise,
        input.localDate,
        input.dueDate ?? null,
        input.notes ?? null,
        nowIso(),
        id,
      ],
    );
  });
  if (input.emi) await saveLoanEmiSchedule(db, id, input.emi);
  else await disableLoanEmiSchedule(db, id);
  const loan = await getLoan(db, id);
  if (!loan) throw new ValidationError('Loan not found');
  await notifyDataChanged('loans');
  return loan;
}

export async function listLoanActivities(db: DbClient, loanId?: string): Promise<LoanActivity[]> {
  const rows = loanId
    ? await db.all<LoanActivityRow>(
        'SELECT * FROM loan_activities WHERE loan_id = ? ORDER BY local_date DESC, created_at DESC',
        [loanId],
      )
    : await db.all<LoanActivityRow>(
        'SELECT * FROM loan_activities ORDER BY local_date DESC, created_at DESC',
      );
  return rows.map(mapLoanActivity);
}
