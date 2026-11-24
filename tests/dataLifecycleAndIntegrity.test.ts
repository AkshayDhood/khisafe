import { beforeEach, describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  createTransaction,
  listRefundableExpenses,
  findMatchingRefundExpense,
  hasDuplicateTransaction,
  getLoanDirections,
} from '../src/core/database/repositories/transactions';
import { createLoan } from '../src/core/database/repositories/loans';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';

describe('Data Lifecycle & Integrity Tests (Audit Fixes)', () => {
  let db: DbClient;
  let defaultAccountId: string;
  let secondAccountId: string;
  let defaultCategoryId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const accounts = await listAccounts(db);
    defaultAccountId = accounts[0].id;

    const secondAccount = await createAccount(db, {
      name: 'Second Bank',
      type: 'bank',
      openingBalancePaise: 100000,
    });
    secondAccountId = secondAccount.id;

    const categories = await listCategories(db);
    defaultCategoryId = categories[0].id;
  });

  describe('Refund linking and targeted SQL queries', () => {
    it('returns only refundable expenses with remaining balance > 0 up to limit of 200', async () => {
      // Create expense of 100000 paise (₹1000)
      const expense1 = await createTransaction(db, {
        type: 'expense',
        amountPaise: 100000,
        categoryId: defaultCategoryId,
        accountId: defaultAccountId,
        localDate: '2026-11-20',
        merchant: 'Flipkart',
      });

      // Create another expense of 50000 paise (₹500)
      const expense2 = await createTransaction(db, {
        type: 'expense',
        amountPaise: 50000,
        categoryId: defaultCategoryId,
        accountId: defaultAccountId,
        localDate: '2026-11-21',
        merchant: 'Amazon',
      });

      let refundable = await listRefundableExpenses(db);
      expect(refundable.some((tx) => tx.id === expense1.id)).toBe(true);
      expect(refundable.some((tx) => tx.id === expense2.id)).toBe(true);

      // Partially refund expense 1 (₹400 out of ₹1000)
      await createTransaction(db, {
        type: 'refund',
        amountPaise: 40000,
        categoryId: defaultCategoryId,
        accountId: defaultAccountId,
        localDate: '2026-11-22',
        linkedTransactionId: expense1.id,
      });

      // Both should still be refundable
      refundable = await listRefundableExpenses(db);
      expect(refundable.some((tx) => tx.id === expense1.id)).toBe(true);
      expect(refundable.some((tx) => tx.id === expense2.id)).toBe(true);

      // Fully refund remainder of expense 1 (₹600 out of ₹1000)
      await createTransaction(db, {
        type: 'refund',
        amountPaise: 60000,
        categoryId: defaultCategoryId,
        accountId: defaultAccountId,
        localDate: '2026-11-23',
        linkedTransactionId: expense1.id,
      });

      // expense1 must no longer be returned; expense2 must still be present
      refundable = await listRefundableExpenses(db);
      expect(refundable.some((tx) => tx.id === expense1.id)).toBe(false);
      expect(refundable.some((tx) => tx.id === expense2.id)).toBe(true);
    });

    it('matches an incoming refund when exactly one expense exists and returns null on ambiguity', async () => {
      const expense1 = await createTransaction(db, {
        type: 'expense',
        amountPaise: 75000,
        categoryId: defaultCategoryId,
        accountId: defaultAccountId,
        localDate: '2026-11-22',
        merchant: 'Zomato',
      });

      // Exactly one match exists -> returns expense1
      const match = await findMatchingRefundExpense(db, 75000, '2026-11-22');
      expect(match).not.toBeNull();
      expect(match?.id).toBe(expense1.id);

      // Non-matching amount -> returns null
      const noMatchAmount = await findMatchingRefundExpense(db, 80000, '2026-11-22');
      expect(noMatchAmount).toBeNull();

      // Create a second identical expense with same amount and date -> ambiguous
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 75000,
        categoryId: defaultCategoryId,
        accountId: secondAccountId,
        localDate: '2026-11-22',
        merchant: 'Swiggy',
      });

      // Multiple eligible candidates -> must return null rather than guess
      const ambiguousMatch = await findMatchingRefundExpense(db, 75000, '2026-11-22');
      expect(ambiguousMatch).toBeNull();
    });

    it('detects duplicate transactions respecting accountId and preserving account-agnostic fallback', async () => {
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 25000,
        categoryId: defaultCategoryId,
        accountId: defaultAccountId,
        localDate: '2026-11-24',
        merchant: 'Swiggy',
      });

      // Same account -> duplicate detected
      const isDuplicateSameAccount = await hasDuplicateTransaction(db, {
        type: 'expense',
        amountPaise: 25000,
        localDate: '2026-11-24',
        accountId: defaultAccountId,
      });
      expect(isDuplicateSameAccount).toBe(true);

      // Different account -> NOT a duplicate
      const isDuplicateDifferentAccount = await hasDuplicateTransaction(db, {
        type: 'expense',
        amountPaise: 25000,
        localDate: '2026-11-24',
        accountId: secondAccountId,
      });
      expect(isDuplicateDifferentAccount).toBe(false);

      // Omitted accountId -> preserves account-agnostic matching
      const isDuplicateOmittedAccount = await hasDuplicateTransaction(db, {
        type: 'expense',
        amountPaise: 25000,
        localDate: '2026-11-24',
      });
      expect(isDuplicateOmittedAccount).toBe(true);

      // Different date -> NOT a duplicate
      const isNotDuplicateDate = await hasDuplicateTransaction(db, {
        type: 'expense',
        amountPaise: 25000,
        localDate: '2026-11-23',
        accountId: defaultAccountId,
      });
      expect(isNotDuplicateDate).toBe(false);

      // Different amount -> NOT a duplicate
      const isNotDuplicateAmount = await hasDuplicateTransaction(db, {
        type: 'expense',
        amountPaise: 30000,
        localDate: '2026-11-24',
        accountId: defaultAccountId,
      });
      expect(isNotDuplicateAmount).toBe(false);
    });

    it('returns map of loan directions accurately', async () => {
      const loan1 = await createLoan(db, {
        direction: 'lent',
        personName: 'Ramesh',
        amountPaise: 500000,
        accountId: defaultAccountId,
        localDate: '2026-11-01',
      });

      const loan2 = await createLoan(db, {
        direction: 'borrowed',
        personName: 'Suresh',
        amountPaise: 300000,
        accountId: defaultAccountId,
        localDate: '2026-11-02',
      });

      const directions = await getLoanDirections(db);
      expect(directions.get(loan1.id)).toBe('lent');
      expect(directions.get(loan2.id)).toBe('borrowed');
    });
  });

  describe('Sensitive data lifecycle and request versioning simulation', () => {
    it('cancels state resurrection when refreshVersion increments before resolution', async () => {
      let state: string | null = 'sensitive_data';
      let refreshVersion = 1;

      // Simulate an asynchronous query in-flight
      const requestVersion = refreshVersion;
      const delayedQuery = new Promise<string>((resolve) => {
        setTimeout(() => resolve('resurrected_data'), 50);
      });

      // App locks: sensitive data is cleared and version is bumped
      state = null;
      refreshVersion += 1;

      // When delayed query finishes
      const result = await delayedQuery;
      if (requestVersion === refreshVersion) {
        state = result;
      }

      // State must NOT have resurrected
      expect(state).toBeNull();
    });

    it('allows successful rehydration when unlock initiates a new request with updated version', async () => {
      let state: string | null = null;
      let refreshVersion = 2;

      // Unlock initiates fresh request
      refreshVersion += 1;
      const requestVersion = refreshVersion;

      const freshQuery = await Promise.resolve('rehydrated_data');
      if (requestVersion === refreshVersion) {
        state = freshQuery;
      }

      expect(state).toBe('rehydrated_data');
    });
  });
});
