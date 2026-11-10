export const MIGRATION_003 = `
UPDATE categories SET name = 'Gifts'
  WHERE kind = 'expense' AND name = 'Gifts & Donations' AND sort_order = 18;
UPDATE categories SET name = 'Fees'
  WHERE kind = 'expense' AND name = 'Fees & Charges' AND sort_order = 19;
UPDATE categories SET name = 'Gifts'
  WHERE kind = 'income' AND name = 'Gift Received' AND sort_order = 4;
UPDATE categories SET name = 'Refunds'
  WHERE kind = 'income' AND name = 'Refund' AND sort_order = 5;
UPDATE categories SET name = 'Interest'
  WHERE kind = 'income' AND name = 'Interest Earned' AND sort_order = 6;
`;
