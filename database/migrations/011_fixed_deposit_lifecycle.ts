export const MIGRATION_011 = `
ALTER TABLE fixed_deposits ADD COLUMN closure_date TEXT;
ALTER TABLE fixed_deposits ADD COLUMN closure_interest_rate REAL;
ALTER TABLE fixed_deposits ADD COLUMN closure_penalty_paise INTEGER;
ALTER TABLE fixed_deposits ADD COLUMN closure_actual_amount_paise INTEGER;
ALTER TABLE fixed_deposits ADD COLUMN closure_estimated_amount_paise INTEGER;
ALTER TABLE fixed_deposits ADD COLUMN closure_accrued_interest_paise INTEGER;
ALTER TABLE fixed_deposits ADD COLUMN closure_paid_interest_paise INTEGER;
ALTER TABLE fixed_deposits ADD COLUMN closure_notes TEXT;
ALTER TABLE fixed_deposits ADD COLUMN reinvested_to_id TEXT;
ALTER TABLE fixed_deposits ADD COLUMN reinvested_from_id TEXT;
ALTER TABLE fixed_deposits ADD COLUMN reinvested_amount_paise INTEGER;
ALTER TABLE fixed_deposits ADD COLUMN retained_proceeds_paise INTEGER;
ALTER TABLE fixed_deposits ADD COLUMN notes TEXT;
`;
