import { isLocalDateString, nowIso, toLocalDateString } from '../../../shared/utils/dates';
import {
  calculateFixedDeposit,
  calculateFixedDepositForeclosure,
  requireValidFixedDeposit,
} from '../../../features/investments/services/fixedDeposits';
import { createId } from '../../../shared/utils/ids';
import type {
  FixedDeposit,
  FixedDepositForeclosureInput,
  FixedDepositInput,
} from '../../../shared/types/domain';
import type { DbClient } from '../connection/adapter';
import { mapFixedDeposit, type FixedDepositRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';
import { ensureInvestmentModule, logInvestmentActivity } from './investments';
import { ValidationError } from '../../../shared/utils/validation';

export async function listFixedDeposits(db: DbClient): Promise<FixedDeposit[]> {
  const rows = await db.all<FixedDepositRow>(
    'SELECT * FROM fixed_deposits ORDER BY start_date DESC, created_at DESC',
  );
  return rows.map(mapFixedDeposit);
}

export async function getFixedDeposit(db: DbClient, id: string): Promise<FixedDeposit | undefined> {
  const row = await db.get<FixedDepositRow>('SELECT * FROM fixed_deposits WHERE id = ?', [id]);
  return row ? mapFixedDeposit(row) : undefined;
}

export async function createFixedDeposit(
  db: DbClient,
  input: FixedDepositInput,
): Promise<FixedDeposit> {
  requireValidFixedDeposit(input);
  const timestamp = nowIso();
  const deposit: FixedDeposit = {
    ...input,
    bankName: input.bankName.trim(),
    notes: input.notes?.trim() || null,
    id: createId(),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.withExclusiveTransaction(async (tx) => {
    await insertFixedDeposit(tx, deposit);
    await recordFdCreated(tx, deposit);
  });
  await notifyDataChanged('investments');
  return deposit;
}

export async function updateFixedDeposit(
  db: DbClient,
  id: string,
  input: FixedDepositInput,
): Promise<FixedDeposit> {
  requireValidFixedDeposit(input);
  const deposit = await db.withExclusiveTransaction(async (transactionDb) => {
    const existing = await getFixedDeposit(transactionDb, id);
    if (!existing) throw new Error('Fixed deposit not found.');
    if (existing.closureDate || existing.reinvestedToId) {
      throw new ValidationError('A closed or reinvested fixed deposit cannot be edited.');
    }
    const existingStatus = calculateFixedDeposit(existing, toLocalDateString()).status;
    if (existingStatus === 'matured') {
      throw new ValidationError('A matured fixed deposit cannot be edited.');
    }
    const updatedDeposit: FixedDeposit = {
      ...existing,
      ...input,
      bankName: input.bankName.trim(),
      id,
      createdAt: existing.createdAt,
      updatedAt: nowIso(),
    };
    await transactionDb.run(
      `UPDATE fixed_deposits SET
        bank_name = ?, principal_paise = ?, interest_rate = ?, start_date = ?,
        tenure_years = ?, tenure_months = ?, tenure_days = ?, maturity_date = ?,
        payout_type = ?, compounding_frequency = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
      [
        updatedDeposit.bankName,
        updatedDeposit.principalPaise,
        updatedDeposit.interestRate,
        updatedDeposit.startDate,
        updatedDeposit.tenure.years,
        updatedDeposit.tenure.months,
        updatedDeposit.tenure.days,
        updatedDeposit.maturityDate,
        updatedDeposit.payoutType,
        updatedDeposit.compoundingFrequency,
        updatedDeposit.notes?.trim() || null,
        updatedDeposit.updatedAt,
        id,
      ],
    );
    return updatedDeposit;
  });
  await notifyDataChanged('investments');
  return deposit;
}

export async function deleteFixedDeposit(db: DbClient, id: string): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    const existing = await getFixedDeposit(transactionDb, id);
    if (!existing) throw new Error('Fixed deposit not found.');
    if (existing.closureDate || existing.reinvestedToId || existing.reinvestedFromId) {
      throw new ValidationError('Closed or reinvested fixed deposits must remain in your history.');
    }
    await transactionDb.run('DELETE FROM fixed_deposits WHERE id = ?', [id]);
    await transactionDb.run(
      'DELETE FROM investment_activities WHERE module = ? AND investment_id = ?',
      ['fd', id],
    );
  });
  await notifyDataChanged('investments');
}

export async function closeFixedDepositEarly(
  db: DbClient,
  id: string,
  input: FixedDepositForeclosureInput,
): Promise<FixedDeposit> {
  if (!isLocalDateString(input.closureDate) || input.closureDate > toLocalDateString()) {
    throw new ValidationError('Closure date must be valid and cannot be in the future.');
  }
  const closed = await db.withExclusiveTransaction(async (transactionDb) => {
    const existing = await getFixedDeposit(transactionDb, id);
    if (!existing) throw new ValidationError('Fixed deposit not found.');
    if (existing.closureDate || existing.reinvestedToId) {
      throw new ValidationError('This fixed deposit is already closed or reinvested.');
    }
    if (calculateFixedDeposit(existing, toLocalDateString()).status !== 'active') {
      throw new ValidationError('Only an active fixed deposit can be closed early.');
    }
    const result = calculateFixedDepositForeclosure(existing, input);
    const updatedAt = nowIso();
    await transactionDb.run(
      `UPDATE fixed_deposits SET
        closure_date = ?, closure_interest_rate = ?, closure_penalty_paise = ?,
        closure_actual_amount_paise = ?, closure_estimated_amount_paise = ?,
        closure_accrued_interest_paise = ?, closure_paid_interest_paise = ?,
        closure_notes = ?, updated_at = ?
       WHERE id = ? AND closure_date IS NULL AND reinvested_to_id IS NULL`,
      [
        input.closureDate,
        input.revisedInterestRate ?? null,
        result.penaltyPaise,
        input.actualAmountPaise ?? null,
        result.estimatedAmountPaise,
        result.accruedInterestPaise,
        result.paidInterestPaise,
        input.notes?.trim() || null,
        updatedAt,
        id,
      ],
    );
    const updated = await getFixedDeposit(transactionDb, id);
    if (!updated) throw new Error('Closed fixed deposit could not be retrieved.');
    await logInvestmentActivity(transactionDb, {
      module: 'fd',
      investmentId: id,
      action: 'closed',
      title: updated.bankName,
      amountPaise: updated.principalPaise,
      activityDate: input.closureDate,
    });
    return updated;
  });
  await notifyDataChanged('investments');
  return closed;
}

export async function reinvestFixedDeposit(
  db: DbClient,
  id: string,
  input: FixedDepositInput,
  asOfDate = toLocalDateString(),
): Promise<{ previous: FixedDeposit; created: FixedDeposit; retainedProceedsPaise: number }> {
  requireValidFixedDeposit(input);
  if (!isLocalDateString(asOfDate)) throw new ValidationError('Enter a valid reinvestment date.');
  const result = await db.withExclusiveTransaction(async (transactionDb) => {
    const existing = await getFixedDeposit(transactionDb, id);
    if (!existing) throw new ValidationError('Fixed deposit not found.');
    const current = calculateFixedDeposit(existing, asOfDate);
    if (current.status !== 'matured' || existing.reinvestedToId || existing.closureDate) {
      throw new ValidationError('Only a matured, unused fixed deposit can be reinvested.');
    }
    if (input.startDate < existing.maturityDate) {
      throw new ValidationError(
        'The new fixed deposit cannot start before the previous maturity date.',
      );
    }
    const proceeds = current.expectedMaturityAmountPaise;
    if (input.principalPaise > proceeds) {
      throw new ValidationError(
        'Reinvestment amount cannot exceed the previous maturity proceeds.',
      );
    }
    const timestamp = nowIso();
    const newId = createId();
    const created: FixedDeposit = {
      ...input,
      bankName: input.bankName.trim(),
      id: newId,
      createdAt: timestamp,
      updatedAt: timestamp,
      reinvestedFromId: existing.id,
    };
    await insertFixedDeposit(transactionDb, created);
    await recordFdCreated(transactionDb, created);
    await transactionDb.run(
      `UPDATE fixed_deposits SET
        reinvested_to_id = ?, reinvested_amount_paise = ?, retained_proceeds_paise = ?,
        updated_at = ?
       WHERE id = ? AND reinvested_to_id IS NULL AND closure_date IS NULL`,
      [newId, input.principalPaise, proceeds - input.principalPaise, timestamp, id],
    );
    const previous = await getFixedDeposit(transactionDb, id);
    if (!previous) throw new Error('Previous fixed deposit could not be retrieved.');
    return {
      previous,
      created,
      retainedProceedsPaise: proceeds - input.principalPaise,
    };
  });
  await notifyDataChanged('investments');
  return result;
}

async function recordFdCreated(db: DbClient, deposit: FixedDeposit): Promise<void> {
  await ensureInvestmentModule(db, 'fd');
  await logInvestmentActivity(db, {
    module: 'fd',
    investmentId: deposit.id,
    action: 'created',
    title: deposit.bankName,
    amountPaise: deposit.principalPaise,
    activityDate: deposit.startDate,
  });
}

async function insertFixedDeposit(db: DbClient, deposit: FixedDeposit): Promise<void> {
  await db.run(
    `INSERT INTO fixed_deposits (
      id, bank_name, principal_paise, interest_rate, start_date,
      tenure_years, tenure_months, tenure_days, maturity_date,
      payout_type, compounding_frequency, created_at, updated_at,
      closure_date, closure_interest_rate, closure_penalty_paise,
      closure_actual_amount_paise, closure_estimated_amount_paise,
      closure_accrued_interest_paise, closure_paid_interest_paise, closure_notes,
      reinvested_to_id, reinvested_from_id, reinvested_amount_paise,
      retained_proceeds_paise, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      deposit.id,
      deposit.bankName,
      deposit.principalPaise,
      deposit.interestRate,
      deposit.startDate,
      deposit.tenure.years,
      deposit.tenure.months,
      deposit.tenure.days,
      deposit.maturityDate,
      deposit.payoutType,
      deposit.compoundingFrequency,
      deposit.createdAt,
      deposit.updatedAt,
      deposit.closureDate ?? null,
      deposit.closureInterestRate ?? null,
      deposit.closurePenaltyPaise ?? null,
      deposit.closureActualAmountPaise ?? null,
      deposit.closureEstimatedAmountPaise ?? null,
      deposit.closureAccruedInterestPaise ?? null,
      deposit.closurePaidInterestPaise ?? null,
      deposit.closureNotes ?? null,
      deposit.reinvestedToId ?? null,
      deposit.reinvestedFromId ?? null,
      deposit.reinvestedAmountPaise ?? null,
      deposit.retainedProceedsPaise ?? null,
      deposit.notes?.trim() || null,
    ],
  );
}
