export const MIGRATION_008_RD_NOTES_AND_PAUSE = `
ALTER TABLE recurring_deposits ADD COLUMN notes TEXT;
ALTER TABLE recurring_deposits ADD COLUMN is_paused INTEGER NOT NULL DEFAULT 0 CHECK (is_paused IN (0, 1));
`;
