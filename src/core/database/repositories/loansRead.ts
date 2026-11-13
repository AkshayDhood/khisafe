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
