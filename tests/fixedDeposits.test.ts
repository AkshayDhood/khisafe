import { beforeEach, describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import {
  createFixedDeposit,
  closeFixedDepositEarly,
  deleteFixedDeposit,
  getFixedDeposit,
  listFixedDeposits,
  updateFixedDeposit,
} from '../src/core/database/repositories/fixedDeposits';
import { CURRENT_SCHEMA_VERSION, migrate } from '../src/core/database/initialization/migrate';
import {
  createLoan,
  createTransaction,
  listAccounts,
  listCategories,
  listLoans,
  listTransactions,
  reinvestFixedDeposit,
} from '../src/core/database/repositories';
import {
  calculateFixedDeposit,
  calculateFixedDepositForeclosure,
  calculateMaturityDate,
  summarizeFixedDeposits,
  validateFixedDeposit,
} from '../src/features/investments/services/fixedDeposits';
import {
  computeAccountBalance,
  incomeExpenseTotals,
} from '../src/features/home/services/accounting';
import { toLocalDateString } from '../src/shared/utils/dates';
import type {
  FixedDeposit,
  FixedDepositForeclosureInput,
  FixedDepositInput,
} from '../src/shared/types/domain';
import { getAppRouteState } from '../src/navigation/routeState';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createBackup, parseAndValidateBackup, restoreBackup } from '../src/services/backup/backup';

const baseInput: FixedDepositInput = {
  bankName: 'Example Bank',
  principalPaise: 100_000,
  interestRate: 12,
  startDate: '2024-01-01',
  tenure: { years: 1, months: 0, days: 0 },
  maturityDate: '2025-01-01',
  payoutType: 'cumulative',
  compoundingFrequency: 'yearly',
};

function deposit(overrides: Partial<FixedDeposit> = {}): FixedDeposit {
  return {
    ...baseInput,
    id: 'fd-1',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('fixed deposit calculations', () => {
  it.each([
    ['monthly', 112_684],
    ['quarterly', 112_551],
    ['half_yearly', 112_360],
    ['yearly', 112_000],
  ] as const)('calculates %s cumulative compounding', (frequency, expected) => {
    const result = calculateFixedDeposit(
      { ...deposit(), compoundingFrequency: frequency },
      '2025-01-01',
    );
    expect(result.expectedMaturityAmountPaise).toBe(expected);
    expect(result.accumulatedInterestPaise).toBe(expected - baseInput.principalPaise);
    expect(result.currentValuePaise).toBe(
      baseInput.principalPaise + result.accumulatedInterestPaise,
    );
  });

  it('calculates premature closure through the closure date with revised terms and penalty', () => {
    const fd = deposit();
    const input: FixedDepositForeclosureInput = {
      closureDate: '2024-06-30',
      revisedInterestRate: 6,
      penaltyPaise: 250,
    };
    const result = calculateFixedDepositForeclosure(fd, input);
    const revisedEstimate = calculateFixedDeposit(
      { ...fd, interestRate: 6, maturityDate: input.closureDate },
      input.closureDate,
    );
    expect(result.accruedInterestPaise).toBe(revisedEstimate.accumulatedInterestPaise);
    expect(result.estimatedAmountPaise).toBe(revisedEstimate.currentValuePaise - 250);
    expect(result.estimatedAmountPaise).toBeLessThan(fd.principalPaise + 12_000);
    expect(result.finalAmountPaise).toBe(result.estimatedAmountPaise);
    expect(result.usesActualAmount).toBe(false);
  });

  it('uses the bank-provided foreclosure amount and calculates gain including paid interest', () => {
    const fd = deposit({ payoutType: 'quarterly' });
    const result = calculateFixedDepositForeclosure(fd, {
      closureDate: '2024-06-30',
      revisedInterestRate: 5.5,
      penaltyPaise: 100,
      actualAmountPaise: 101_000,
    });
    expect(result.finalAmountPaise).toBe(101_000);
    expect(result.usesActualAmount).toBe(true);
    expect(result.totalGainPaise).toBe(101_000 + result.paidInterestPaise - fd.principalPaise);
  });

  it('rejects closure at the FD start date or at maturity', () => {
    expect(() =>
      calculateFixedDepositForeclosure(deposit(), { closureDate: '2024-01-01' }),
    ).toThrow('after the start date');
    expect(() =>
      calculateFixedDepositForeclosure(deposit(), { closureDate: '2025-01-01' }),
    ).toThrow('before maturity');
  });

  it('calculates simple elapsed-calendar interest between compounding dates', () => {
    const result = calculateFixedDeposit(deposit(), '2024-07-01');
    expect(result.status).toBe('active');
    expect(result.remainingDays).toBeGreaterThan(0);
    expect(result.currentValuePaise).toBeGreaterThan(baseInput.principalPaise);
    expect(result.accumulatedInterestPaise).toBe(
      result.currentValuePaise - baseInput.principalPaise,
    );
  });

  it('uses clamped calendar month boundaries for leap years and month ends', () => {
    expect(calculateMaturityDate('2024-01-31', { years: 0, months: 1, days: 0 })).toBe(
      '2024-02-29',
    );
    expect(calculateMaturityDate('2023-01-31', { years: 0, months: 1, days: 0 })).toBe(
      '2023-02-28',
    );
    expect(calculateMaturityDate('2024-02-29', { years: 1, months: 0, days: 0 })).toBe(
      '2025-02-28',
    );
  });

  it.each([
    ['monthly', 1],
    ['quarterly', 3],
    ['half_yearly', 6],
  ] as const)(
    'supports %s non-cumulative payouts without reinvesting paid interest',
    (payout, months) => {
      const maturityDate = calculateMaturityDate('2024-01-01', {
        years: 1,
        months: 0,
        days: 0,
      });
      const fd = deposit({
        payoutType: payout,
        compoundingFrequency: 'yearly',
        maturityDate,
      });
      const result = calculateFixedDeposit(
        fd,
        calculateMaturityDate('2024-01-01', {
          years: 0,
          months,
          days: 15,
        }),
      );
      expect(result.paidInterestPaise).toBeGreaterThan(0);
      expect(result.accruedUnpaidInterestPaise).toBeGreaterThan(0);
      expect(result.currentValuePaise).toBe(fd.principalPaise + result.accruedUnpaidInterestPaise);
      expect(result.accumulatedInterestPaise).toBe(
        result.paidInterestPaise + result.accruedUnpaidInterestPaise,
      );
      expect(result.currentValuePaise).toBeLessThan(
        fd.principalPaise + result.paidInterestPaise + result.accruedUnpaidInterestPaise,
      );
    },
  );

  it('supports zero rate, future start, matured status, remaining tenure, and maturity cap', () => {
    const zeroRate = calculateFixedDeposit({ ...deposit(), interestRate: 0 }, '2024-06-01');
    expect(zeroRate.currentValuePaise).toBe(baseInput.principalPaise);
    expect(
      calculateFixedDeposit(
        deposit({ startDate: '2025-01-01', maturityDate: '2026-01-01' }),
        '2024-06-01',
      ).status,
    ).toBe('upcoming');

    const matured = calculateFixedDeposit(deposit(), '2025-01-01');
    expect(matured.status).toBe('matured');
    expect(matured.remainingDays).toBe(0);
    expect(calculateFixedDeposit(deposit(), '2035-01-01').currentValuePaise).toBe(
      matured.currentValuePaise,
    );
  });

  it('rejects invalid calculation dates and missing or invalid deposit inputs', () => {
    expect(() => calculateFixedDeposit(deposit(), '2024-02-30')).toThrow();
    expect(() => calculateFixedDeposit(deposit({ principalPaise: 0 }), '2024-06-01')).toThrow(
      'Principal amount',
    );
    expect(validateFixedDeposit({ ...baseInput, bankName: '  ' })).toBe('Bank name is required.');
    expect(validateFixedDeposit({ ...baseInput, principalPaise: 0 })).toContain(
      'greater than zero',
    );
    expect(validateFixedDeposit({ ...baseInput, interestRate: -0.01 })).toContain('non-negative');
    expect(validateFixedDeposit({ ...baseInput, interestRate: Number.NaN })).toContain(
      'non-negative',
    );
    expect(validateFixedDeposit({ ...baseInput, startDate: '2024-02-30' })).toContain('start date');
    expect(
      validateFixedDeposit({ ...baseInput, tenure: { years: 0, months: 0, days: 0 } }),
    ).toContain('positive');
    expect(validateFixedDeposit({ ...baseInput, maturityDate: '2024-01-01' })).toContain('after');
    expect(
      validateFixedDeposit({
        ...baseInput,
        payoutType: 'invalid' as FixedDepositInput['payoutType'],
      }),
    ).toContain('payout');
    expect(
      validateFixedDeposit({
        ...baseInput,
        compoundingFrequency: 'invalid' as FixedDepositInput['compoundingFrequency'],
      }),
    ).toContain('compounding');
  });

  it('summarizes multiple deposits by current value, retained interest, and status', () => {
    const active = deposit({ id: 'active', startDate: '2024-01-01', maturityDate: '2025-01-01' });
    const matured = deposit({
      id: 'matured',
      principalPaise: 200_000,
      startDate: '2022-01-01',
      maturityDate: '2023-01-01',
      payoutType: 'quarterly',
    });
    const upcoming = deposit({
      id: 'upcoming',
      principalPaise: 50_000,
      startDate: '2025-01-01',
      maturityDate: '2026-01-01',
    });
    const result = summarizeFixedDeposits([active, matured, upcoming], '2024-06-01');
    expect(result.principalPaise).toBe(100_000);
    expect(result.activeCount).toBe(1);
    expect(result.maturedCount).toBe(1);
    expect(result.totalValuePaise).toBe(result.principalPaise + result.accumulatedInterestPaise);
    expect(summarizeFixedDeposits([], '2024-06-01')).toEqual({
      principalPaise: 0,
      accumulatedInterestPaise: 0,
      totalValuePaise: 0,
      activeCount: 0,
      maturedCount: 0,
    });
  });

  it('excludes closed and reinvested records from active investment totals', () => {
    const active = deposit({ id: 'active' });
    const closed = deposit({ id: 'closed', closureDate: '2024-05-01' });
    const reinvested = deposit({ id: 'reinvested', reinvestedToId: 'new-fd' });
    const summary = summarizeFixedDeposits([active, closed, reinvested], '2024-06-01');
    expect(summary.activeCount).toBe(1);
    expect(summary.principalPaise).toBe(active.principalPaise);
    expect(summary.totalValuePaise).toBe(
      active.principalPaise + calculateFixedDeposit(active, '2024-06-01').accumulatedInterestPaise,
    );
  });
});

describe('fixed deposit persistence', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
  });

  it('closes early without deleting the record and excludes it from active totals', async () => {
    const created = await createFixedDeposit(db, {
      ...baseInput,
      maturityDate: '2030-01-01',
      tenure: { years: 6, months: 0, days: 0 },
    });
    const closed = await closeFixedDepositEarly(db, created.id, {
      closureDate: '2025-06-01',
      revisedInterestRate: 5,
      penaltyPaise: 500,
      actualAmountPaise: 101_000,
      notes: 'Bank confirmed amount',
    });
    expect(closed).toMatchObject({
      closureDate: '2025-06-01',
      closureInterestRate: 5,
      closurePenaltyPaise: 500,
      closureActualAmountPaise: 101_000,
      closureNotes: 'Bank confirmed amount',
    });
    expect(calculateFixedDeposit(closed, '2025-06-01').status).toBe('closed_early');
    expect(calculateFixedDeposit(closed, '2029-01-01').currentValuePaise).toBe(
      calculateFixedDeposit(closed, '2025-06-01').currentValuePaise,
    );
    expect(await getFixedDeposit(db, created.id)).toBeDefined();
    expect(summarizeFixedDeposits(await listFixedDeposits(db), '2025-06-01')).toMatchObject({
      principalPaise: 0,
      totalValuePaise: 0,
      activeCount: 0,
    });
    await expect(
      closeFixedDepositEarly(db, created.id, { closureDate: '2025-06-02' }),
    ).rejects.toThrow('already closed');
    await expect(deleteFixedDeposit(db, created.id)).rejects.toThrow('remain in your history');
  });

  it('reinvests full and partial proceeds into new linked records without double counting', async () => {
    const fullSource = await createFixedDeposit(db, baseInput);
    const partialSource = await createFixedDeposit(db, { ...baseInput, bankName: 'Partial Bank' });
    const maturityPaise = calculateFixedDeposit(
      fullSource,
      '2025-01-01',
    ).expectedMaturityAmountPaise;
    const fullInput: FixedDepositInput = {
      ...baseInput,
      bankName: fullSource.bankName,
      principalPaise: maturityPaise,
      startDate: fullSource.maturityDate,
      maturityDate: '2026-01-01',
    };
    const full = await reinvestFixedDeposit(db, fullSource.id, fullInput, '2025-01-01');
    expect(full.created.id).not.toBe(full.previous.id);
    expect(full.retainedProceedsPaise).toBe(0);
    expect(full.previous.reinvestedToId).toBe(full.created.id);
    expect(full.created.reinvestedFromId).toBe(full.previous.id);
    await expect(deleteFixedDeposit(db, full.previous.id)).rejects.toThrow(
      'remain in your history',
    );
    await expect(deleteFixedDeposit(db, full.created.id)).rejects.toThrow('remain in your history');

    const partial = await reinvestFixedDeposit(
      db,
      partialSource.id,
      { ...fullInput, bankName: 'Partial renewal', principalPaise: maturityPaise - 1000 },
      '2025-01-01',
    );
    expect(partial.retainedProceedsPaise).toBe(1000);
    expect(partial.previous.retainedProceedsPaise).toBe(1000);
    expect(calculateFixedDeposit(partial.previous, '2025-01-01').status).toBe('reinvested');
    expect(summarizeFixedDeposits(await listFixedDeposits(db), '2025-01-02').principalPaise).toBe(
      full.created.principalPaise + partial.created.principalPaise,
    );
    await expect(reinvestFixedDeposit(db, fullSource.id, fullInput, '2025-01-01')).rejects.toThrow(
      'unused',
    );
  });

  it('creates, retrieves, updates, and deletes full fixed deposit records with timestamps', async () => {
    const asOfDate = toLocalDateString();
    const editableInput = {
      ...baseInput,
      startDate: asOfDate,
      maturityDate: calculateMaturityDate(asOfDate, baseInput.tenure),
    };
    expect(await listFixedDeposits(db)).toEqual([]);
    expect(summarizeFixedDeposits(await listFixedDeposits(db), asOfDate).totalValuePaise).toBe(0);
    const created = await createFixedDeposit(db, editableInput);
    expect(summarizeFixedDeposits(await listFixedDeposits(db), asOfDate).principalPaise).toBe(
      baseInput.principalPaise,
    );
    expect(created.id).toBeTruthy();
    expect(Number.isNaN(Date.parse(created.createdAt))).toBe(false);
    expect(created.updatedAt).toBe(created.createdAt);
    expect(await getFixedDeposit(db, created.id)).toMatchObject({
      ...editableInput,
      id: created.id,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
    });
    expect(await listFixedDeposits(db)).toHaveLength(1);

    const updatedInput = { ...editableInput, bankName: 'Updated Bank', principalPaise: 250_000 };
    const updated = await updateFixedDeposit(db, created.id, updatedInput);
    expect(summarizeFixedDeposits(await listFixedDeposits(db), asOfDate).principalPaise).toBe(
      updatedInput.principalPaise,
    );
    expect(updated).toMatchObject({
      ...updatedInput,
      id: created.id,
      createdAt: created.createdAt,
    });
    expect(Date.parse(updated.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));
    await deleteFixedDeposit(db, created.id);
    expect(summarizeFixedDeposits(await listFixedDeposits(db), asOfDate).totalValuePaise).toBe(0);
    expect(await getFixedDeposit(db, created.id)).toBeUndefined();
    expect(await listFixedDeposits(db)).toEqual([]);
  });

  it('lists multiple records and keeps each required field persisted', async () => {
    const first = await createFixedDeposit(db, baseInput);
    const second = await createFixedDeposit(db, {
      ...baseInput,
      bankName: 'Other Bank',
      payoutType: 'quarterly',
      compoundingFrequency: 'monthly',
      tenure: { years: 0, months: 6, days: 0 },
      maturityDate: '2024-07-01',
    });
    expect(await listFixedDeposits(db)).toHaveLength(2);
    expect(await getFixedDeposit(db, second.id)).toMatchObject({
      bankName: 'Other Bank',
      payoutType: 'quarterly',
      compoundingFrequency: 'monthly',
      tenure: { years: 0, months: 6, days: 0 },
      maturityDate: '2024-07-01',
    });
    expect(await getFixedDeposit(db, first.id)).toBeDefined();
  });

  it('includes deposits in backup and restores them while accepting legacy backups', async () => {
    const saved = await createFixedDeposit(db, baseInput);
    const reinvestedTo = await createFixedDeposit(db, {
      ...baseInput,
      bankName: 'Reinvested To Bank',
    });
    const reinvestedFrom = await createFixedDeposit(db, {
      ...baseInput,
      bankName: 'Reinvested From Bank',
    });
    await db.run(
      `UPDATE fixed_deposits SET
        closure_date = ?, closure_interest_rate = ?, closure_penalty_paise = ?,
        closure_actual_amount_paise = ?, closure_estimated_amount_paise = ?,
        closure_accrued_interest_paise = ?, closure_paid_interest_paise = ?,
        closure_notes = ?, reinvested_to_id = ?, reinvested_from_id = ?,
        reinvested_amount_paise = ?, retained_proceeds_paise = ?, notes = ?
       WHERE id = ?`,
      [
        '2024-06-01',
        4.5,
        100,
        104_900,
        104_800,
        5_000,
        4_000,
        'Closed early',
        reinvestedTo.id,
        reinvestedFrom.id,
        90_000,
        14_900,
        'Deposit notes',
        saved.id,
      ],
    );
    const backup = await createBackup(db);
    expect(backup.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(backup.data.fixed_deposits).toHaveLength(3);
    expect(backup.data.fixed_deposits?.find(({ id }) => id === saved.id)).toMatchObject({
      closure_date: '2024-06-01',
      closure_interest_rate: 4.5,
      closure_penalty_paise: 100,
      closure_actual_amount_paise: 104_900,
      closure_estimated_amount_paise: 104_800,
      closure_accrued_interest_paise: 5_000,
      closure_paid_interest_paise: 4_000,
      closure_notes: 'Closed early',
      reinvested_to_id: reinvestedTo.id,
      reinvested_from_id: reinvestedFrom.id,
      reinvested_amount_paise: 90_000,
      retained_proceeds_paise: 14_900,
      notes: 'Deposit notes',
    });

    const restoredDb = await createSqlJsClient();
    await migrate(restoredDb);
    const parsed = parseAndValidateBackup(JSON.stringify(backup));
    await restoreBackup(restoredDb, parsed);
    expect(await getFixedDeposit(restoredDb, saved.id)).toMatchObject({
      bankName: saved.bankName,
      principalPaise: saved.principalPaise,
      payoutType: saved.payoutType,
      compoundingFrequency: saved.compoundingFrequency,
      closureDate: '2024-06-01',
      closureInterestRate: 4.5,
      closurePenaltyPaise: 100,
      closureActualAmountPaise: 104_900,
      closureEstimatedAmountPaise: 104_800,
      closureAccruedInterestPaise: 5_000,
      closurePaidInterestPaise: 4_000,
      closureNotes: 'Closed early',
      reinvestedToId: reinvestedTo.id,
      reinvestedFromId: reinvestedFrom.id,
      reinvestedAmountPaise: 90_000,
      retainedProceedsPaise: 14_900,
      notes: 'Deposit notes',
    });

    const unsupportedVersionData = { ...backup.data };
    delete unsupportedVersionData.fixed_deposits;
    delete unsupportedVersionData.investment_activities;
    expect(() =>
      parseAndValidateBackup(
        JSON.stringify({ ...backup, version: 2, data: unsupportedVersionData }),
      ),
    ).toThrow(/Unsupported backup version/i);
  });

  it('surfaces database errors and does not create financial side effects', async () => {
    const asOfDate = toLocalDateString();
    const editableInput = {
      ...baseInput,
      startDate: asOfDate,
      maturityDate: calculateMaturityDate(asOfDate, baseInput.tenure),
    };
    const failure = new Error('database unavailable');
    const failingDb: DbClient = {
      exec: async () => undefined,
      run: async () => {
        throw failure;
      },
      get: async () => undefined,
      all: async () => {
        throw failure;
      },
      withTransaction: async (operation) => operation(failingDb),
      withExclusiveTransaction: async (operation) => operation(failingDb),
    };
    await expect(listFixedDeposits(failingDb)).rejects.toThrow('database unavailable');
    await expect(createFixedDeposit(failingDb, baseInput)).rejects.toThrow('database unavailable');

    await seedIfEmpty(db);
    const account = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const category = (await listCategories(db)).find((item) => item.kind === 'expense')!;
    const incomeCategory = (await listCategories(db)).find((item) => item.kind === 'income')!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 1000,
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: toLocalDateString(),
      note: null,
      merchant: null,
    });
    await createTransaction(db, {
      type: 'income',
      amountPaise: 5000,
      categoryId: incomeCategory.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: toLocalDateString(),
      note: null,
      merchant: null,
    });
    await createLoan(db, {
      direction: 'lent',
      personName: 'Sample',
      principalPaise: 1000,
      localDate: toLocalDateString(),
      dueDate: null,
      accountId: account.id,
      notes: null,
    });
    const transactionsBefore = await db.all('SELECT * FROM transactions');
    const loansBefore = await db.all('SELECT * FROM loans');
    const txRowsBefore = await listTransactions(db);
    const loansBeforeMapped = await listLoans(db);
    const balanceBefore = computeAccountBalance(account, txRowsBefore, loansBeforeMapped);
    const incomeBefore = incomeExpenseTotals(txRowsBefore);
    const record = await createFixedDeposit(db, editableInput);
    const changed = await updateFixedDeposit(db, record.id, {
      ...editableInput,
      principalPaise: 200_000,
    });
    await deleteFixedDeposit(db, changed.id);
    expect(await db.all('SELECT * FROM transactions')).toEqual(transactionsBefore);
    expect(await db.all('SELECT * FROM loans')).toEqual(loansBefore);
    const txRowsAfter = await listTransactions(db);
    const loansAfter = await listLoans(db);
    expect(incomeExpenseTotals(txRowsAfter)).toEqual(incomeBefore);
    expect(computeAccountBalance(account, txRowsAfter, loansAfter)).toBe(balanceBefore);
    expect(
      await db.all(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%interest%'",
      ),
    ).toEqual([]);
  });
});

describe('investments navigation', () => {
  it('registers Investments while preserving existing tab and action routes', () => {
    expect(getAppRouteState('/investments').tab).toBe('investments');
    expect(getAppRouteState('/').tab).toBe('home');
    expect(getAppRouteState('/reports').tab).toBe('reports');
    expect(getAppRouteState('/loans').tab).toBe('loans');
    expect(getAppRouteState('/settings').tab).toBe('settings');
    expect(getAppRouteState('/transactions').showTransactions).toBe(true);
    expect(getAppRouteState('/add').isWidgetAddRoute).toBe(true);
  });
});
