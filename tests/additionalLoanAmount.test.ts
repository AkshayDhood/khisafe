import { beforeEach, describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  addLoanAmount,
  addRepayment,
  createLoan,
  listAccounts,
  listLoans,
  listLoanActivities,
  listRepayments,
  listTransactions,
} from '../src/core/database/repositories';
import {
  computeAccountBalance,
  loanOutstanding,
  loanTotals,
} from '../src/features/home/services/accounting';
import { addDays, toLocalDateString } from '../src/shared/utils/dates';
import { parseRupeeInput } from '../src/shared/utils/money';
import { ValidationError } from '../src/shared/utils/validation';
import { validateAdditionalLoanAmountForm } from '../src/features/transactions/validation/formValidation';
import { exportTransactionsCsv } from '../src/services/export/csv';
import { createBackup, parseAndValidateBackup } from '../src/services/backup/backup';

describe('adding amounts to existing loans', () => {
  let db: DbClient;
  let accountId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    accountId = (await listAccounts(db)).find((account) => account.type === 'cash')!.id;
  });

  async function makeLoan(direction: 'lent' | 'borrowed', principal = '100.00') {
    return createLoan(db, {
      direction,
      personName: direction === 'borrowed' ? 'Existing borrower record' : 'Existing loan record',
      principalPaise: parseRupeeInput(principal),
      localDate: toLocalDateString(),
      dueDate: null,
      accountId,
      notes: null,
    });
  }

  it('exports readable CSV and a restorable backup without changing the ledger', async () => {
    const loan = await makeLoan('borrowed');
    await addLoanAmount(db, {
      loanId: loan.id,
      amountPaise: parseRupeeInput('35.50'),
      localDate: toLocalDateString(),
      accountId,
      note: 'Extra, "quoted"',
    });
    const before = await listTransactions(db);
    const csv = await exportTransactionsCsv(db);
    expect(csv).toContain('Date,Type,AmountINR,Category,Account');
    expect(csv).not.toContain('"Additional amount: Extra, ""quoted"""');
    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));
    expect(backup.data.transactions).toHaveLength(before.length);
    expect(await listTransactions(db)).toEqual(before);
  });

  it('adds more money to an existing lent loan as independent history without changing the ledger', async () => {
    const loan = await makeLoan('lent');
    const originalTransactions = await listTransactions(db);
    const balanceBefore = computeAccountBalance(
      (await listAccounts(db)).find((account) => account.id === accountId)!,
      originalTransactions,
      [loan],
    );

    await addLoanAmount(db, {
      loanId: loan.id,
      amountPaise: parseRupeeInput('35.50'),
      localDate: toLocalDateString(),
      accountId,
      note: 'Second advance',
    });

    const updatedLoan = (await listLoans(db)).find((item) => item.id === loan.id)!;
    const transactions = await listTransactions(db);
    const additional = transactions.filter((item) => item.note?.startsWith('Additional amount'));
    expect(updatedLoan.principalPaise).toBe(parseRupeeInput('135.50'));
    expect(updatedLoan.isSettled).toBe(false);
    expect(transactions).toEqual(originalTransactions);
    expect(additional).toHaveLength(0);
    expect(await listLoanActivities(db, loan.id)).toMatchObject([
      {
        amountPaise: parseRupeeInput('35.50'),
        accountId,
        note: 'Additional amount: Second advance',
        kind: 'additional_amount',
      },
    ]);
    expect(
      computeAccountBalance(
        (await listAccounts(db)).find((account) => account.id === accountId)!,
        transactions,
        [updatedLoan],
      ),
    ).toBe(balanceBefore);
  });

  it('increases outstanding and total borrowed balance without creating another loan', async () => {
    const loan = await makeLoan('borrowed');
    const originalTransactions = await listTransactions(db);
    const initialTotals = loanTotals([loan], []);
    await addLoanAmount(db, {
      loanId: loan.id,
      amountPaise: parseRupeeInput('25.00'),
      localDate: toLocalDateString(),
      accountId,
      note: null,
    });

    const loans = await listLoans(db);
    const updatedLoan = loans.find((item) => item.id === loan.id)!;
    const transactions = await listTransactions(db);
    expect(loans).toHaveLength(1);
    expect(loanOutstanding(updatedLoan, [])).toBe(parseRupeeInput('125.00'));
    expect(loanTotals(loans, []).borrowedPaise).toBe(
      initialTotals.borrowedPaise + parseRupeeInput('25.00'),
    );
    expect(transactions).toEqual(originalTransactions);
    expect(await listLoanActivities(db, loan.id)).toHaveLength(1);
  });

  it('retains existing repayment history and recalculates outstanding after an added amount', async () => {
    const loan = await makeLoan('borrowed');
    const originalTransactions = await listTransactions(db);
    const repayment = await addRepayment(db, {
      loanId: loan.id,
      amountPaise: parseRupeeInput('30.00'),
      localDate: toLocalDateString(),
      accountId,
      note: 'First repayment',
    });
    await addLoanAmount(db, {
      loanId: loan.id,
      amountPaise: parseRupeeInput('20.00'),
      localDate: toLocalDateString(),
      accountId,
      note: 'Additional cash',
    });

    const updatedLoan = (await listLoans(db)).find((item) => item.id === loan.id)!;
    const repayments = await listRepayments(db, loan.id);
    expect(repayments).toHaveLength(1);
    expect(repayments[0]).toMatchObject({
      id: repayment.id,
      amountPaise: parseRupeeInput('30.00'),
      note: 'First repayment',
    });
    expect(loanOutstanding(updatedLoan, repayments)).toBe(parseRupeeInput('90.00'));
    expect(await listTransactions(db)).toEqual(originalTransactions);
    expect(await listLoanActivities(db, loan.id)).toHaveLength(1);

    const secondRepayment = await addRepayment(db, {
      loanId: loan.id,
      amountPaise: parseRupeeInput('10.00'),
      localDate: toLocalDateString(),
      accountId,
      note: null,
    });
    expect(new Set((await listRepayments(db, loan.id)).map((item) => item.id))).toEqual(
      new Set([secondRepayment.id, repayment.id]),
    );
    expect(loanOutstanding(updatedLoan, await listRepayments(db, loan.id))).toBe(
      parseRupeeInput('80.00'),
    );
  });

  it('rejects invalid amounts and missing loans without writing transactions', async () => {
    const loan = await makeLoan('borrowed');
    const before = await listTransactions(db);
    await expect(
      addLoanAmount(db, {
        loanId: loan.id,
        amountPaise: 0,
        localDate: toLocalDateString(),
        accountId,
        note: null,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      addLoanAmount(db, {
        loanId: 'missing-loan',
        amountPaise: 100,
        localDate: toLocalDateString(),
        accountId,
        note: null,
      }),
    ).rejects.toThrow('Loan not found');
    expect(await listTransactions(db)).toEqual(before);
  });

  it('validates empty, zero, malformed, missing-account, and future-date form values', () => {
    const accounts = [accountId];
    expect(
      validateAdditionalLoanAmountForm(
        { amount: '', accountId, localDate: toLocalDateString() },
        accounts,
        toLocalDateString(),
      ),
    ).toContain('valid amount');
    expect(
      validateAdditionalLoanAmountForm(
        { amount: '0', accountId, localDate: toLocalDateString() },
        accounts,
        toLocalDateString(),
      ),
    ).toContain('greater than zero');
    expect(
      validateAdditionalLoanAmountForm(
        { amount: 'abc', accountId, localDate: toLocalDateString() },
        accounts,
        toLocalDateString(),
      ),
    ).toContain('valid amount');
    expect(
      validateAdditionalLoanAmountForm(
        { amount: '1.00', accountId: '', localDate: toLocalDateString() },
        accounts,
        toLocalDateString(),
      ),
    ).toContain('account');
    expect(
      validateAdditionalLoanAmountForm(
        { amount: '1.00', accountId, localDate: 'invalid' },
        accounts,
        toLocalDateString(),
      ),
    ).toContain('valid additional amount date');
    expect(
      validateAdditionalLoanAmountForm(
        { amount: '1.00', accountId, localDate: addDays(toLocalDateString(), 1) },
        accounts,
        toLocalDateString(),
      ),
    ).toContain('cannot be in the future');
  });
});
