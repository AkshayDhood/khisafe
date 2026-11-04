export const MIGRATION_005 = `
ALTER TABLE loans ADD COLUMN is_settled INTEGER NOT NULL DEFAULT 0 CHECK (is_settled IN (0, 1));
`;
