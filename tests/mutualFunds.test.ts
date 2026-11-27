import { beforeEach, describe, expect, it } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import {
  listInvestmentActivities,
  listInvestmentModules,
} from '../src/core/database/repositories/investments';
import {
  acceptMutualFundPending,
  addMutualFundInvestment,
  closeMutualFund,
  createMutualFund,
  deleteMutualFund,
  deleteMutualFundPending,
  deleteMutualFundTransaction,
  generateDueMutualFundPending,
  getMutualFund,
  listMutualFundPendingEntries,
  listMutualFunds,
  listMutualFundSchedules,
  listMutualFundTransactions,
  listMutualFundValuations,
  setMutualFundSipPaused,
  updateMutualFund,
  updateMutualFundPending,
  updateMutualFundValuation,
} from '../src/core/database/repositories/mutualFunds';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  buildMutualFundReminders,
  calculateHistoricalSipInstallments,
  calculateMutualFund,
  calculateMutualFundReturns,
  listScheduledSipDates,
  nextMonthlySipDueDate,
  summarizeMutualFunds,
  validateMutualFundInput,
} from '../src/features/investments/services/mutualFunds';
import { getNotificationRoute } from '../src/navigation/notificationRouting';
import { createBackup, parseAndValidateBackup, restoreBackup } from '../src/services/backup/backup';
import type {
  MutualFund,
  MutualFundInput,
  MutualFundTransaction,
} from '../src/shared/types/domain';

const lumpsumInput: MutualFundInput = {
  name: 'Parag Parikh Flexi Cap',
  category: 'flexi_cap',
  investmentType: 'lumpsum',
  amountPaise: 100_000, // ₹1,000
  startDate: '2024-01-15',
  notes: 'Direct growth plan',
};

const sipInput: MutualFundInput = {
  name: 'HDFC Mid-Cap Opportunities',
  category: 'mid_cap',
  investmentType: 'sip',
  amountPaise: 500_000, // ₹5,000 / mo
  startDate: '2024-01-15',
  reminderEnabled: true,
  notes: 'Long term wealth generation',
};

describe('Mutual Funds service calculations and schedules', () => {
  it('calculates returns and percentages correctly for positive, negative, and zero returns', () => {
    // Invested 10,000, value 12,000 -> +2,000 (+20%)
    const positive = calculateMutualFundReturns(10_000, 12_000);
    expect(positive.returnsPaise).toBe(2_000);
    expect(positive.returnPercentage).toBeCloseTo(20.0);

    // Invested 10,000, value 8,000 -> -2,000 (-20%)
    const negative = calculateMutualFundReturns(10_000, 8_000);
    expect(negative.returnsPaise).toBe(-2_000);
    expect(negative.returnPercentage).toBeCloseTo(-20.0);

    // Invested 0 -> returns 5,000, 0%
    const zero = calculateMutualFundReturns(0, 5_000);
    expect(zero.returnsPaise).toBe(5_000);
    expect(zero.returnPercentage).toBe(0);
  });

  it('calculates historical SIP installments correctly', () => {
    // 11 past monthly installments between 2023-01-15 and 2023-11-20
    const installments = calculateHistoricalSipInstallments('2023-01-15', 500_000, '2023-11-20');
    // Jan 15, Feb 15, Mar 15, Apr 15, May 15, Jun 15, Jul 15, Aug 15, Sep 15, Oct 15, Nov 15 = 11
    expect(installments.count).toBe(11);
    expect(installments.consolidatedAmountPaise).toBe(5_500_000); // 11 * 5000 = 55,000
    expect(installments.periodStart).toBe('2023-01-15');
    expect(installments.periodEnd).toBe('2023-11-15');
  });

  it('computes next monthly SIP due dates without drift', () => {
    // Jan 31 -> Feb 29 (leap year 2024) -> Mar 31 -> Apr 30
    const nextFeb = nextMonthlySipDueDate('2024-01-31', '2024-02-01');
    expect(nextFeb).toBe('2024-02-29');

    const nextMar = nextMonthlySipDueDate('2024-01-31', '2024-03-01');
    expect(nextMar).toBe('2024-03-31');

    const nextApr = nextMonthlySipDueDate('2024-01-31', '2024-04-01');
    expect(nextApr).toBe('2024-04-30');
  });

  it('respects end date and stops scheduling after end date', () => {
    const dates = listScheduledSipDates('2024-01-15', '2024-12-31', undefined, '2024-04-15');
    expect(dates).toEqual(['2024-01-15', '2024-02-15', '2024-03-15', '2024-04-15']);
  });

  it('validates mutual fund inputs', () => {
    expect(validateMutualFundInput({ ...lumpsumInput, name: '' })).toBe('Fund name is required.');
    expect(validateMutualFundInput({ ...lumpsumInput, amountPaise: 0 })).toBe(
      'Investment amount must be greater than zero.',
    );
    expect(validateMutualFundInput({ ...sipInput, amountPaise: 0 })).toBe(
      'Investment amount must be greater than zero.',
    );
    expect(validateMutualFundInput({ ...sipInput, startDate: 'invalid-date' })).toBe(
      'Investment date must be a valid date.',
    );
    expect(validateMutualFundInput({ ...sipInput, endDate: '2023-01-01' })).toBe(
      'End date must be after start date.',
    );
  });
});

describe('Mutual Funds persistence and transactions', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
  });

  it('creates lumpsum mutual fund with initial transaction and valuation', async () => {
    const fund = await createMutualFund(db, lumpsumInput, '2024-01-15');
    expect(fund.id).toBeDefined();
    expect(fund.name).toBe(lumpsumInput.name);
    expect(fund.category).toBe('flexi_cap');
    expect(fund.investmentType).toBe('lumpsum');
    expect(fund.initialAmountPaise).toBe(100_000);
    expect(fund.currentValuePaise).toBe(100_000);
    expect(fund.status).toBe('active');

    // Check transactions
    const txs = await listMutualFundTransactions(db, fund.id);
    expect(txs).toHaveLength(1);
    expect(txs[0].amountPaise).toBe(100_000);
    expect(txs[0].transactionType).toBe('lumpsum');

    // Check valuations
    const valuations = await listMutualFundValuations(db, fund.id);
    expect(valuations).toHaveLength(1);
    expect(valuations[0].currentValuePaise).toBe(100_000);
    expect(valuations[0].totalInvestedPaise).toBe(100_000);

    // Module tracking
    expect(await listInvestmentModules(db)).toEqual(['mf']);
  });

  it('creates historical SIP with a single consolidated transaction for past installments', async () => {
    // Start date 5 months ago
    const fund = await createMutualFund(
      db,
      {
        name: 'SBI Small Cap Fund',
        category: 'small_cap',
        investmentType: 'sip',
        amountPaise: 500_000, // ₹5,000 / mo
        startDate: '2024-01-15',
        reminderEnabled: true,
      },
      '2024-05-20',
    );

    // Installments on Jan 15, Feb 15, Mar 15, Apr 15, May 15 = 5 installments = ₹25,000
    const txs = await listMutualFundTransactions(db, fund.id);
    expect(txs).toHaveLength(1);
    expect(txs[0].amountPaise).toBe(2_500_000);
    expect(txs[0].historicalInstallmentCount).toBe(5);
    expect(txs[0].historicalPeriodStart).toBe('2024-01-15');
    expect(txs[0].historicalPeriodEnd).toBe('2024-05-15');
    expect(fund.currentValuePaise).toBe(2_500_000);

    // Next due date should be June 15
    const schedules = await listMutualFundSchedules(db, fund.id);
    expect(schedules).toHaveLength(1);
    expect(schedules[0].nextDueDate).toBe('2024-06-15');
  });

  it('generates due pending SIP entries and accepts them', async () => {
    const fund = await createMutualFund(
      db,
      {
        name: 'Kotak Emerging Equity',
        category: 'mid_cap',
        investmentType: 'sip',
        amountPaise: 200_000,
        startDate: '2024-06-01',
      },
      '2024-06-01',
    );

    // On 2024-07-05, installment for 2024-07-01 becomes due
    await generateDueMutualFundPending(db, '2024-07-05');
    const pending = await listMutualFundPendingEntries(db, fund.id);
    expect(pending).toHaveLength(1);
    expect(pending[0].scheduledDate).toBe('2024-07-01');
    expect(pending[0].amountPaise).toBe(200_000);

    // Accepting records transaction and increases invested amount
    await acceptMutualFundPending(db, pending[0].id, '2024-07-02');
    const remainingPending = await listMutualFundPendingEntries(db, fund.id);
    expect(remainingPending).toHaveLength(0);

    const allTxs = await listMutualFundTransactions(db, fund.id);
    const totalInvested = allTxs.reduce((sum, tx) => sum + tx.amountPaise, 0);
    expect(totalInvested).toBe(400_000); // 200k initial + 200k accepted
  });

  it('edits and skips pending SIP installments', async () => {
    const fund = await createMutualFund(
      db,
      {
        name: 'Mirae Asset Large Cap',
        category: 'large_cap',
        investmentType: 'sip',
        amountPaise: 300_000,
        startDate: '2024-06-01',
      },
      '2024-06-01',
    );

    await generateDueMutualFundPending(db, '2024-07-02');
    const pending = await listMutualFundPendingEntries(db, fund.id);
    expect(pending).toHaveLength(1);

    // Edit pending installment amount and date
    await updateMutualFundPending(db, pending[0].id, {
      amountPaise: 350_000,
      scheduledDate: '2024-07-05',
    });
    const editedPending = await listMutualFundPendingEntries(db, fund.id);
    expect(editedPending[0].amountPaise).toBe(350_000);
    expect(editedPending[0].scheduledDate).toBe('2024-07-05');

    // Delete installment
    await deleteMutualFundPending(db, pending[0].id);
    expect(await listMutualFundPendingEntries(db, fund.id)).toHaveLength(0);

    // Re-running pending generation does NOT recreate the deleted installment
    await generateDueMutualFundPending(db, '2024-07-06');
    expect(await listMutualFundPendingEntries(db, fund.id)).toHaveLength(0);
  });

  it('pauses and resumes SIP without backfilling skipped months', async () => {
    const fund = await createMutualFund(
      db,
      {
        name: 'Axis ELSS Tax Saver',
        category: 'elss',
        investmentType: 'sip',
        amountPaise: 150_000,
        startDate: '2024-01-01',
      },
      '2024-01-01',
    );

    // Pause SIP on 2024-01-10
    await setMutualFundSipPaused(db, fund.id, true, '2024-01-10');
    const pausedFund = await getMutualFund(db, fund.id);
    expect(pausedFund.status).toBe('paused');

    // While paused, no pending entries are generated for Feb, Mar, Apr
    await generateDueMutualFundPending(db, '2024-04-10');
    expect(await listMutualFundPendingEntries(db, fund.id)).toHaveLength(0);

    // Resume SIP on 2024-04-10 -> schedule_generated_through is moved forward so Feb, Mar are NOT backfilled
    await setMutualFundSipPaused(db, fund.id, false, '2024-04-10');
    const resumedFund = await getMutualFund(db, fund.id);
    expect(resumedFund.status).toBe('active');

    // Advance to 2024-05-02 -> only May 1 installment is generated
    await generateDueMutualFundPending(db, '2024-05-02');
    const pending = await listMutualFundPendingEntries(db, fund.id);
    expect(pending).toHaveLength(1);
    expect(pending[0].scheduledDate).toBe('2024-05-01');
  });

  it('adds manual investment and recalculates returns', async () => {
    const fund = await createMutualFund(db, lumpsumInput, '2024-01-15');

    // Add manual lumpsum investment
    await addMutualFundInvestment(db, fund.id, {
      amountPaise: 50_000,
      transactionDate: '2024-02-01',
      transactionType: 'manual',
      notes: 'Bonus reinvested',
    });

    const txs = await listMutualFundTransactions(db, fund.id);
    expect(txs).toHaveLength(2);
    const totalInvested = txs.reduce((sum, tx) => sum + tx.amountPaise, 0);
    expect(totalInvested).toBe(150_000);

    const updated = await getMutualFund(db, fund.id);
    expect(updated.currentValuePaise).toBe(150_000);
  });

  it('deletes transaction and recalculates total invested and current value without creating synthetic valuation snapshots', async () => {
    const fund = await createMutualFund(db, lumpsumInput, '2024-01-15');
    await addMutualFundInvestment(db, fund.id, {
      amountPaise: 50_000,
      transactionDate: '2024-02-01',
      transactionType: 'manual',
    });

    const valuationsBeforeDelete = await listMutualFundValuations(db, fund.id);
    expect(valuationsBeforeDelete).toHaveLength(2); // initial + manual investment

    const txs = await listMutualFundTransactions(db, fund.id);
    const manualTx = txs.find((t) => t.amountPaise === 50_000)!;

    await deleteMutualFundTransaction(db, manualTx.id);

    const remainingTxs = await listMutualFundTransactions(db, fund.id);
    expect(remainingTxs).toHaveLength(1);
    const totalInvested = remainingTxs.reduce((sum, tx) => sum + tx.amountPaise, 0);
    expect(totalInvested).toBe(100_000);

    const updated = await getMutualFund(db, fund.id);
    expect(updated.currentValuePaise).toBe(100_000);

    // Valuation history must NOT have synthetic entries added on transaction deletion
    const valuationsAfterDelete = await listMutualFundValuations(db, fund.id);
    expect(valuationsAfterDelete).toHaveLength(2);
  });

  it('deleting the only MF transaction sets invested amount to zero and current value to zero while keeping historical valuations intact and other funds unaffected', async () => {
    // Create fund 1 (will have its only transaction deleted)
    const fund1 = await createMutualFund(db, lumpsumInput, '2024-01-15');
    // Appreciate fund 1 value to 130k (paper gain of 30k)
    await updateMutualFundValuation(db, fund1.id, 130_000, '2024-02-01');

    // Create a second fund to verify isolation
    const fund2 = await createMutualFund(
      db,
      {
        name: 'SBI Bluechip Fund',
        category: 'large_cap',
        investmentType: 'lumpsum',
        amountPaise: 200_000,
        startDate: '2024-01-15',
      },
      '2024-01-15',
    );

    const fund1Txs = await listMutualFundTransactions(db, fund1.id);
    expect(fund1Txs).toHaveLength(1);

    const fund1ValuationsBefore = await listMutualFundValuations(db, fund1.id);
    expect(fund1ValuationsBefore).toHaveLength(2); // initial + updated

    // Delete the only transaction of fund 1
    await deleteMutualFundTransaction(db, fund1Txs[0].id);

    // Fund 1 invested amount must be 0
    const remainingFund1Txs = await listMutualFundTransactions(db, fund1.id);
    expect(remainingFund1Txs).toHaveLength(0);
    const totalInvestedFund1 = remainingFund1Txs.reduce((sum, tx) => sum + tx.amountPaise, 0);
    expect(totalInvestedFund1).toBe(0);

    // Fund 1 current value must be 0
    const updatedFund1 = await getMutualFund(db, fund1.id);
    expect(updatedFund1.currentValuePaise).toBe(0);

    // Historical valuation snapshots of fund 1 remain untouched
    const fund1ValuationsAfter = await listMutualFundValuations(db, fund1.id);
    expect(fund1ValuationsAfter).toHaveLength(2);
    expect(fund1ValuationsAfter[0].currentValuePaise).toBe(130_000);
    expect(fund1ValuationsAfter[1].currentValuePaise).toBe(100_000);

    // Fund 2 must remain completely unaffected
    const fund2Txs = await listMutualFundTransactions(db, fund2.id);
    expect(fund2Txs).toHaveLength(1);
    expect(fund2Txs[0].amountPaise).toBe(200_000);
    const updatedFund2 = await getMutualFund(db, fund2.id);
    expect(updatedFund2.currentValuePaise).toBe(200_000);
  });

  it('updates valuation and maintains valuation history', async () => {
    const fund = await createMutualFund(db, lumpsumInput, '2024-01-15');

    // NAV appreciation: value went from 100k to 125k
    await updateMutualFundValuation(db, fund.id, 125_000, '2024-06-30');

    const updated = await getMutualFund(db, fund.id);
    expect(updated.currentValuePaise).toBe(125_000);
    expect(updated.valuationDate).toBe('2024-06-30');

    const txs = await listMutualFundTransactions(db, fund.id);
    const calc = calculateMutualFund(updated, txs);
    expect(calc.returnsPaise).toBe(25_000);
    expect(calc.returnPercentage).toBe(25.0);

    const history = await listMutualFundValuations(db, fund.id);
    expect(history).toHaveLength(2); // initial + updated
    expect(history[0].currentValuePaise).toBe(125_000);
    expect(history[0].totalInvestedPaise).toBe(100_000);
  });

  it('updates notes, closes fund, and prevents closed fund from generating pending', async () => {
    const fund = await createMutualFund(db, sipInput, '2024-01-15');

    await updateMutualFund(db, fund.id, {
      ...sipInput,
      notes: '  Updated notes for fund  ',
    });
    const updated = await getMutualFund(db, fund.id);
    expect(updated).toMatchObject({
      id: fund.id,
      name: fund.name,
      category: fund.category,
      investmentType: fund.investmentType,
      startDate: fund.startDate,
      initialAmountPaise: fund.initialAmountPaise,
      currentValuePaise: fund.currentValuePaise,
      valuationDate: fund.valuationDate,
      status: fund.status,
      closureDate: fund.closureDate,
      notes: 'Updated notes for fund',
    });

    const closed = await closeMutualFund(db, fund.id, '2024-02-15');
    expect(closed.status).toBe('closed');
    expect(closed.closureDate).toBe('2024-02-15');

    // Generating pending on closed fund does nothing
    await generateDueMutualFundPending(db, '2024-08-01');
    expect(await listMutualFundPendingEntries(db, fund.id)).toHaveLength(0);
  });

  it('updates active SIP mutual fund: adjusts schedule amount and pending entries without modifying past transactions or valuation', async () => {
    const fund = await createMutualFund(db, sipInput, '2024-01-15');
    await generateDueMutualFundPending(db, '2024-02-15');

    const txsBefore = await listMutualFundTransactions(db, fund.id);
    const valuationsBefore = await listMutualFundValuations(db, fund.id);
    const pendingBefore = await listMutualFundPendingEntries(db, fund.id);
    expect(pendingBefore).toHaveLength(1);
    expect(pendingBefore[0].amountPaise).toBe(500_000); // 5000 * 100

    const updated = await updateMutualFund(db, fund.id, {
      ...sipInput,
      name: 'HDFC Top 100 Fund',
      category: 'large_cap',
      amountPaise: 700_000, // Updated monthly SIP from 5,000 to 7,000
      notes: 'Increased monthly allocation',
    });

    expect(updated.name).toBe('HDFC Top 100 Fund');
    expect(updated.category).toBe('large_cap');
    expect(updated.notes).toBe('Increased monthly allocation');
    expect(updated.status).toBe('active');
    // Valuation & past transactions unchanged
    expect(updated.currentValuePaise).toBe(fund.currentValuePaise);
    expect(await listMutualFundTransactions(db, fund.id)).toEqual(txsBefore);
    expect(await listMutualFundValuations(db, fund.id)).toEqual(valuationsBefore);

    // SIP Schedule amount updated
    const schedulesAfter = await listMutualFundSchedules(db, fund.id);
    expect(schedulesAfter[0].amountPaise).toBe(700_000);

    // Pending entries amount updated
    const pendingAfter = await listMutualFundPendingEntries(db, fund.id);
    expect(pendingAfter).toHaveLength(1);
    expect(pendingAfter[0].amountPaise).toBe(700_000);
    expect(pendingAfter[0].scheduledDate).toBe(pendingBefore[0].scheduledDate);
  });

  it('updates active lumpsum mutual fund: adjusts initial amount, initial transaction, and valuation delta', async () => {
    const fund = await createMutualFund(db, lumpsumInput, '2024-01-15');
    expect(fund.initialAmountPaise).toBe(100_000);
    expect(fund.currentValuePaise).toBe(100_000);

    // Update lumpsum amount from 1,000 to 1,500 (+500 delta)
    const updated = await updateMutualFund(db, fund.id, {
      ...lumpsumInput,
      name: 'Nippon India Small Cap',
      amountPaise: 150_000,
      notes: 'Corrected initial investment amount',
    });

    expect(updated.name).toBe('Nippon India Small Cap');
    expect(updated.initialAmountPaise).toBe(150_000);
    expect(updated.currentValuePaise).toBe(150_000);

    const txs = await listMutualFundTransactions(db, fund.id);
    expect(txs).toHaveLength(1);
    expect(txs[0].amountPaise).toBe(150_000);

    const calculation = calculateMutualFund(updated, txs);
    expect(calculation.totalInvestedPaise).toBe(150_000);
    expect(calculation.currentValuePaise).toBe(150_000);
    expect(calculation.returnsPaise).toBe(0);
  });

  it('rejects editing closed mutual funds at repository and validation levels, but allows deletion', async () => {
    const fund = await createMutualFund(db, lumpsumInput, '2024-01-15');
    await closeMutualFund(db, fund.id, '2024-02-15');

    // Validation rejection of empty name
    expect(validateMutualFundInput({ ...lumpsumInput, name: '   ' })).toBe(
      'Fund name is required.',
    );

    // Repository rejection of closed fund update
    await expect(
      updateMutualFund(db, fund.id, {
        ...lumpsumInput,
        name: 'New Name',
      }),
    ).rejects.toThrow('A closed mutual fund cannot be edited.');

    // Closed fund can still be deleted
    await deleteMutualFund(db, fund.id);
    expect(await listMutualFunds(db)).toHaveLength(0);
  });

  it('deletes fund cascadingly across all related tables', async () => {
    const fund = await createMutualFund(db, sipInput, '2024-01-15');
    await generateDueMutualFundPending(db, '2024-02-20');

    expect(await listMutualFunds(db)).toHaveLength(1);
    expect(await listMutualFundTransactions(db)).toHaveLength(1);
    expect(await listMutualFundSchedules(db)).toHaveLength(1);
    expect(await listMutualFundPendingEntries(db)).toHaveLength(1);
    expect(await listMutualFundValuations(db)).toHaveLength(1);

    await deleteMutualFund(db, fund.id);

    expect(await listMutualFunds(db)).toHaveLength(0);
    expect(await listMutualFundTransactions(db)).toHaveLength(0);
    expect(await listMutualFundSchedules(db)).toHaveLength(0);
    expect(await listMutualFundPendingEntries(db)).toHaveLength(0);
    expect(await listMutualFundValuations(db)).toHaveLength(0);
    expect(await listInvestmentActivities(db)).toHaveLength(0);
  });

  it('summarizes mutual funds for portfolio dashboard', () => {
    const fund1: MutualFund = {
      id: 'f1',
      name: 'Fund 1',
      category: 'flexi_cap',
      investmentType: 'lumpsum',
      startDate: '2024-01-15',
      initialAmountPaise: 100_000,
      currentValuePaise: 120_000,
      valuationDate: '2024-01-15',
      status: 'active',
      closureDate: null,
      createdAt: '',
      updatedAt: '',
    };
    const fund2: MutualFund = {
      id: 'f2',
      name: 'Fund 2',
      category: 'mid_cap',
      investmentType: 'sip',
      startDate: '2024-01-15',
      initialAmountPaise: 200_000,
      currentValuePaise: 190_000,
      valuationDate: '2024-01-15',
      status: 'active',
      closureDate: null,
      createdAt: '',
      updatedAt: '',
    };
    const txs: MutualFundTransaction[] = [
      {
        id: 't1',
        mfId: 'f1',
        amountPaise: 100_000,
        transactionDate: '2024-01-15',
        transactionType: 'lumpsum',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 't2',
        mfId: 'f2',
        amountPaise: 200_000,
        transactionDate: '2024-01-15',
        transactionType: 'sip',
        createdAt: '',
        updatedAt: '',
      },
    ];
    const schedules = [
      {
        id: 's2',
        mfId: 'f2',
        amountPaise: 50_000,
        frequency: 'monthly' as const,
        startDate: '2024-01-15',
        endDate: null,
        nextDueDate: '2024-02-15',
        status: 'active' as const,
        reminderEnabled: true,
        scheduleGeneratedThrough: null,
        createdAt: '',
        updatedAt: '',
      },
    ];
    const pending = [
      {
        id: 'p1',
        mfId: 'f2',
        recurringScheduleId: 's2',
        amountPaise: 50_000,
        scheduledDate: '2024-02-15',
        status: 'pending' as const,
        createdAt: '',
        updatedAt: '',
      },
    ];

    const summary = summarizeMutualFunds([fund1, fund2], txs, schedules, pending);
    expect(summary.totalInvestedPaise).toBe(300_000);
    expect(summary.totalCurrentValuePaise).toBe(310_000);
    expect(summary.absoluteReturnsPaise).toBe(10_000);
    expect(summary.returnPercentage).toBeCloseTo((10_000 / 300_000) * 100);
    expect(summary.activeFundCount).toBe(2);
    expect(summary.activeSipCount).toBe(1);
    expect(summary.monthlySipCommitmentPaise).toBe(50_000);
    expect(summary.pendingSipCount).toBe(1);
    expect(summary.pendingSipAmountPaise).toBe(50_000);
  });

  it('builds reminders respecting global setting and per-fund toggle', () => {
    const fund: MutualFund = {
      id: 'f1',
      name: 'Fund 1',
      category: 'mid_cap',
      investmentType: 'sip',
      startDate: '2024-01-15',
      initialAmountPaise: 50_000,
      currentValuePaise: 50_000,
      valuationDate: '2024-01-15',
      status: 'active',
      closureDate: null,
      createdAt: '',
      updatedAt: '',
    };
    const schedule = {
      id: 's1',
      mfId: 'f1',
      amountPaise: 50_000,
      frequency: 'monthly' as const,
      startDate: '2024-01-15',
      endDate: null,
      nextDueDate: '2024-02-15',
      status: 'active' as const,
      reminderEnabled: true,
      scheduleGeneratedThrough: null,
      createdAt: '',
      updatedAt: '',
    };

    // Both global and per-fund true
    const reminders = buildMutualFundReminders({
      funds: [fund],
      schedules: [schedule],
      pending: [],
      today: '2024-01-15',
      globalEnabled: true,
    });
    expect(reminders).toEqual([{ mfId: 'f1', fundName: fund.name, date: '2024-02-15' }]);

    // Global false -> no reminders
    expect(
      buildMutualFundReminders({
        funds: [fund],
        schedules: [schedule],
        pending: [],
        today: '2024-01-15',
        globalEnabled: false,
      }),
    ).toEqual([]);

    // Per-fund false -> no reminders
    expect(
      buildMutualFundReminders({
        funds: [fund],
        schedules: [{ ...schedule, reminderEnabled: false }],
        pending: [],
        today: '2024-01-15',
        globalEnabled: true,
      }),
    ).toEqual([]);

    // Paused fund -> no reminders
    expect(
      buildMutualFundReminders({
        funds: [{ ...fund, status: 'paused' }],
        schedules: [schedule],
        pending: [],
        today: '2024-01-15',
        globalEnabled: true,
      }),
    ).toEqual([]);
  });

  it('routes MF notifications and notification taps', () => {
    expect(getNotificationRoute({ type: 'mf_sip' })).toBe('/investments');
    expect(getNotificationRoute({ type: 'mf_sip', mfId: 'fund-123' })).toEqual({
      pathname: '/investments',
      params: { open: 'mf:fund-123' },
    });
  });

  it('round-trips mutual fund data through backups', async () => {
    const fund = await createMutualFund(db, lumpsumInput, '2024-01-15');
    await updateMutualFundValuation(db, fund.id, 120_000, '2024-02-15');

    const rawBackup = JSON.stringify(await createBackup(db));
    const validated = parseAndValidateBackup(rawBackup);

    expect(validated.data.mutual_funds).toHaveLength(1);
    expect(validated.data.mf_valuations).toHaveLength(2);

    const newDb = await createSqlJsClient();
    await migrate(newDb);
    await restoreBackup(newDb, validated);

    const restoredFunds = await listMutualFunds(newDb);
    expect(restoredFunds).toHaveLength(1);
    expect(restoredFunds[0].name).toBe(lumpsumInput.name);
    expect(restoredFunds[0].initialAmountPaise).toBe(lumpsumInput.amountPaise);
    expect(restoredFunds[0].currentValuePaise).toBe(120_000);
  });

  it('atomically generates multiple due MF pending entries, avoids duplicates across concurrent/repeated calls, and handles no-due dates', async () => {
    const sipFund = await createMutualFund(
      db,
      {
        name: 'Parag Parikh Flexi Cap',
        category: 'flexi_cap',
        investmentType: 'sip',
        amountPaise: 250_000,
        startDate: '2024-06-01',
      },
      '2024-06-01',
    );

    // Before next due date (2024-07-01): no due entries generated
    await generateDueMutualFundPending(db, '2024-06-15');
    expect(await listMutualFundPendingEntries(db, sipFund.id)).toHaveLength(0);

    // Advance across 3 due dates (Jul 1, Aug 1, Sep 1) and run concurrently + repeatedly
    await Promise.all([
      generateDueMutualFundPending(db, '2024-09-05'),
      generateDueMutualFundPending(db, '2024-09-05'),
    ]);
    await generateDueMutualFundPending(db, '2024-09-05');

    const pending = await listMutualFundPendingEntries(db, sipFund.id);
    expect(pending.map((entry) => entry.scheduledDate)).toEqual([
      '2024-07-01',
      '2024-08-01',
      '2024-09-01',
    ]);
    expect(
      pending.every((entry) => entry.amountPaise === 250_000 && entry.status === 'pending'),
    ).toBe(true);

    const schedule = await db.get<{
      schedule_generated_through: string;
      next_due_date: string;
      status: string;
    }>(
      'SELECT schedule_generated_through, next_due_date, status FROM mf_recurring_schedules WHERE mf_id = ?',
      [sipFund.id],
    );
    expect(schedule).toEqual({
      schedule_generated_through: '2024-09-01',
      next_due_date: '2024-10-01',
      status: 'active',
    });
  });

  it('rolls back earlier due MF pending inserts if updating the schedule fails mid-transaction', async () => {
    const sipFund = await createMutualFund(
      db,
      {
        name: 'Quant Active SIP',
        category: 'flexi_cap',
        investmentType: 'sip',
        amountPaise: 100_000,
        startDate: '2024-06-01',
      },
      '2024-06-01',
    );

    await db.exec(
      `CREATE TRIGGER fail_mf_schedule_update BEFORE UPDATE ON mf_recurring_schedules
       WHEN NEW.mf_id = '${sipFund.id}'
       BEGIN SELECT RAISE(ABORT, 'schedule update rejected'); END`,
    );

    await expect(generateDueMutualFundPending(db, '2024-09-05')).rejects.toThrow(
      'schedule update rejected',
    );

    // All pending inserts from Jul/Aug/Sep must have been rolled back
    expect(await listMutualFundPendingEntries(db, sipFund.id)).toHaveLength(0);
    const schedule = await db.get<{ schedule_generated_through: string; next_due_date: string }>(
      'SELECT schedule_generated_through, next_due_date FROM mf_recurring_schedules WHERE mf_id = ?',
      [sipFund.id],
    );
    expect(schedule).toEqual({
      schedule_generated_through: '2024-06-01',
      next_due_date: '2024-07-01',
    });
  });
});
