import type { Loan, LoanRepayment } from '../../../shared/types/domain';
import type { DbClient } from '../connection/adapter';
import { mapLoan, mapRepayment, type LoanRepaymentRow, type LoanRow } from '../mappers';

export async function listLoans(db: DbClient): Promise<Loan[]> {
  const rows = await db.all<LoanRow>(
    'SELECT * FROM loans ORDER BY local_date DESC, created_at DESC',
  );
  return rows.map(mapLoan);
}

export async function getLoan(db: DbClient, id: string): Promise<Loan | undefined> {
  const row = await db.get<LoanRow>('SELECT * FROM loans WHERE id = ?', [id]);
  return row ? mapLoan(row) : undefined;
}

export async function listNotificationLoans(db: DbClient, today: string): Promise<Loan[]> {
  const rows = await db.all<LoanRow>(
    `SELECT l.*
     FROM loans l
     WHERE l.is_settled = 0
       AND (
         l.due_date >= ?
         OR EXISTS (
           SELECT 1 FROM loan_emi_schedules s
           WHERE s.loan_id = l.id AND s.is_active = 1
         )
       )
     ORDER BY l.local_date DESC, l.created_at DESC`,
    [today],
  );
  return rows.map(mapLoan);
}

export async function listNotificationRepayments(
  db: DbClient,
  today: string,
): Promise<LoanRepayment[]> {
  const rows = await db.all<LoanRepaymentRow>(
    `SELECT r.*
     FROM loan_repayments r
     JOIN loans l ON l.id = r.loan_id
     WHERE l.is_settled = 0
       AND (
         l.due_date >= ?
         OR EXISTS (
           SELECT 1 FROM loan_emi_schedules s
           WHERE s.loan_id = l.id AND s.is_active = 1
         )
       )
     ORDER BY r.local_date DESC, r.created_at DESC`,
    [today],
  );
  return rows.map(mapRepayment);
}

export async function listRepayments(db: DbClient, loanId?: string): Promise<LoanRepayment[]> {
  const rows = loanId
    ? await db.all<LoanRepaymentRow>(
        'SELECT * FROM loan_repayments WHERE loan_id = ? ORDER BY local_date DESC, created_at DESC',
        [loanId],
      )
    : await db.all<LoanRepaymentRow>(
        'SELECT * FROM loan_repayments ORDER BY local_date DESC, created_at DESC',
      );
  return rows.map(mapRepayment);
}
