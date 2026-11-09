import { nowIso } from '../../domain/dates';
import { requireValidFixedDeposit } from '../../domain/fixedDeposits';
import { createId } from '../../domain/ids';
import type { FixedDeposit, FixedDepositInput } from '../../domain/types';
import type { DbClient } from '../adapter';
import { mapFixedDeposit, type FixedDepositRow } from '../mappers';
import { notifyDataChanged } from '../notify';

export async function listFixedDeposits(db: DbClient): Promise<FixedDeposit[]> {
  const rows = await db.all<FixedDepositRow>(
    'SELECT * FROM fixed_deposits ORDER BY start_date DESC, created_at DESC',
  );
  return rows.map(mapFixedDeposit);
}

export async function getFixedDeposit(
  db: DbClient,
  id: string,
): Promise<FixedDeposit | undefined> {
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
    id: createId(),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.run(
    `INSERT INTO fixed_deposits (
      id, bank_name, principal_paise, interest_rate, start_date,
      tenure_years, tenure_months, tenure_days, maturity_date,
      payout_type, compounding_frequency, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    valuesFor(deposit),
  );
  await notifyDataChanged();
  return deposit;
}

export async function updateFixedDeposit(
  db: DbClient,
  id: string,
  input: FixedDepositInput,
): Promise<FixedDeposit> {
  requireValidFixedDeposit(input);
  const existing = await getFixedDeposit(db, id);
  if (!existing) throw new Error('Fixed deposit not found.');
  const deposit: FixedDeposit = {
    ...input,
    bankName: input.bankName.trim(),
    id,
    createdAt: existing.createdAt,
    updatedAt: nowIso(),
  };
  await db.run(
    `UPDATE fixed_deposits SET
      bank_name = ?, principal_paise = ?, interest_rate = ?, start_date = ?,
      tenure_years = ?, tenure_months = ?, tenure_days = ?, maturity_date = ?,
      payout_type = ?, compounding_frequency = ?, updated_at = ?
     WHERE id = ?`,
    [...valuesFor(deposit).slice(1, 11), deposit.updatedAt, id],
  );
  await notifyDataChanged();
  return deposit;
}

export async function deleteFixedDeposit(db: DbClient, id: string): Promise<void> {
  const existing = await getFixedDeposit(db, id);
  if (!existing) throw new Error('Fixed deposit not found.');
  await db.run('DELETE FROM fixed_deposits WHERE id = ?', [id]);
  await notifyDataChanged();
}

function valuesFor(deposit: FixedDeposit): (string | number)[] {
  return [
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
  ];
}
