import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import React from 'react';
import FormSheet from '../src/app/components/FormSheet/FormSheet';
import RefundExpensePicker, {
  type RefundExpenseCache,
} from '../src/app/components/RefundExpensePicker/RefundExpensePicker';
import { createHookHarness } from './setup/hookTestRunner';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import {
  createTransaction,
  deleteTransaction,
  findMatchingRefundExpense,
  getAccountBalancesAndDues,
  getCategoryExpenseTotals,
  getIncomeExpenseTotals,
  getTransaction,
  listRefundableExpenses,
  updateTransaction,
} from '../src/core/database/repositories/transactions';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  isSmsReviewReady,
  resolveSmsRefundCategoryId,
} from '../src/features/sms-import/utils/smsReviewNavigation';
import {
  transactionFormOptionsFromFields,
  validateTransactionForm,
} from '../src/features/transactions/validation/formValidation';
import { LIGHT, makeStyles } from '../src/shared/theme/makeStyles';
import { ValidationError } from '../src/shared/utils/validation';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));
jest.mock('../src/shared/theme/useSheetSwipe', () => ({
  useSheetSwipe: () => ({ panHandlers: {}, sheetStyle: {} }),
}));
jest.mock('react-native', () => {
  const actual = jest.requireActual<Record<string, unknown>>('./mocks/reactNative');
  return {
    ...actual,
    ActivityIndicator: 'ActivityIndicator',
    FlatList: 'FlatList',
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    Modal: 'Modal',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    Switch: 'Switch',
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    Animated: {
      View: 'Animated.View',
      Value: class {
        setValue() {}
      },
    },
  };
});

describe('Refund feature improvements', () => {
  let db: DbClient;
  let cashAccountId: string;
  let cardAccountId: string;
  let foodCategoryId: string;
  let travelCategoryId: string;
  let salaryCategoryId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const accounts = await listAccounts(db);
    cashAccountId = accounts.find((a) => a.type === 'cash')!.id;
    cardAccountId =
      accounts.find((a) => a.type === 'credit_card')?.id ??
      (
        await createAccount(db, {
          name: 'Refund Card',
          type: 'credit_card',
          openingBalancePaise: 0,
        })
      ).id;

    const categories = await listCategories(db);
    foodCategoryId = categories.find((c) => c.kind === 'expense' && c.name === 'Food')!.id;
    travelCategoryId = categories.find((c) => c.kind === 'expense' && c.name === 'Travel')!.id;
    salaryCategoryId = categories.find((c) => c.kind === 'income' && c.name === 'Salary')!.id;
  });

  describe('Linked refunds', () => {
    it('supports full, partial, and multiple partial refunds while rejecting over-refunds and invalid links', async () => {
      const expense = await createTransaction(db, {
        type: 'expense',
        amountPaise: 500000,
        categoryId: foodCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-01',
        merchant: 'Restaurant',
      });

      const refund1 = await createTransaction(db, {
        type: 'refund',
        amountPaise: 100000,
        categoryId: null,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-02',
        linkedTransactionId: expense.id,
      });
      expect(refund1.categoryId).toBe(foodCategoryId);

      const refund2 = await createTransaction(db, {
        type: 'refund',
        amountPaise: 200000,
        categoryId: null,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-03',
        linkedTransactionId: expense.id,
      });
      expect(refund2.categoryId).toBe(foodCategoryId);

      // Exceeding remaining ₹2,000 fails
      await expect(
        createTransaction(db, {
          type: 'refund',
          amountPaise: 200001,
          categoryId: null,
          accountId: cashAccountId,
          paymentMethod: 'cash',
          localDate: '2026-11-04',
          linkedTransactionId: expense.id,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      // Full remaining ₹2,000 succeeds
      await createTransaction(db, {
        type: 'refund',
        amountPaise: 200000,
        categoryId: null,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-04',
        linkedTransactionId: expense.id,
      });

      // Invalid ID
      await expect(
        createTransaction(db, {
          type: 'refund',
          amountPaise: 1000,
          categoryId: null,
          accountId: cashAccountId,
          paymentMethod: 'cash',
          localDate: '2026-11-04',
          linkedTransactionId: 'missing-id',
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      // Linking to income fails
      const income = await createTransaction(db, {
        type: 'income',
        amountPaise: 100000,
        categoryId: salaryCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-01',
      });
      await expect(
        createTransaction(db, {
          type: 'refund',
          amountPaise: 1000,
          categoryId: null,
          accountId: cashAccountId,
          paymentMethod: 'cash',
          localDate: '2026-11-04',
          linkedTransactionId: income.id,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      // Linking to another refund fails
      await expect(
        createTransaction(db, {
          type: 'refund',
          amountPaise: 1000,
          categoryId: null,
          accountId: cashAccountId,
          paymentMethod: 'cash',
          localDate: '2026-11-04',
          linkedTransactionId: refund1.id,
        }),
      ).rejects.toBeInstanceOf(ValidationError);
    });

    it('allows linked refunds when the original expense category is archived', async () => {
      const expense = await createTransaction(db, {
        type: 'expense',
        amountPaise: 100000,
        categoryId: travelCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-01',
      });
      await db.run('UPDATE categories SET is_archived = 1 WHERE id = ?', [travelCategoryId]);

      const refund = await createTransaction(db, {
        type: 'refund',
        amountPaise: 50000,
        categoryId: null,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-02',
        linkedTransactionId: expense.id,
      });
      expect(refund.categoryId).toBe(travelCategoryId);
    });
  });

  describe('Unlinked refunds', () => {
    it('creates unlinked refunds with manual expense category and updates balances and net expenses', async () => {
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 300000,
        categoryId: foodCategoryId,
        accountId: cardAccountId,
        paymentMethod: 'credit_card',
        localDate: '2026-11-01',
      });

      const unlinked = await createTransaction(db, {
        type: 'refund',
        amountPaise: 150000,
        categoryId: foodCategoryId,
        accountId: cardAccountId,
        paymentMethod: 'credit_card',
        localDate: '2026-11-05',
        linkedTransactionId: null,
      });
      expect(unlinked.linkedTransactionId).toBeNull();
      expect(unlinked.categoryId).toBe(foodCategoryId);

      // Missing or income category rejected
      await expect(
        createTransaction(db, {
          type: 'refund',
          amountPaise: 50000,
          categoryId: null,
          accountId: cashAccountId,
          paymentMethod: 'cash',
          localDate: '2026-11-05',
          linkedTransactionId: null,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      await expect(
        createTransaction(db, {
          type: 'refund',
          amountPaise: 50000,
          categoryId: salaryCategoryId,
          accountId: cashAccountId,
          paymentMethod: 'cash',
          localDate: '2026-11-05',
          linkedTransactionId: null,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      const totals = await getIncomeExpenseTotals(db, '2026-11-01', '2026-11-30');
      expect(totals.incomePaise).toBe(0);
      expect(totals.expensePaise).toBe(150000);

      const accounts = await listAccounts(db);
      const { accountBalances, dues } = await getAccountBalancesAndDues(db, accounts);
      expect(dues).toBe(150000);
      expect(accountBalances.find((b) => b.account.id === cardAccountId)?.balance).toBe(150000);

      // Asset account balance increases
      await createTransaction(db, {
        type: 'refund',
        amountPaise: 25000,
        categoryId: travelCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-06',
        linkedTransactionId: null,
      });
      const updated = await getAccountBalancesAndDues(db, accounts);
      expect(updated.accountBalances.find((b) => b.account.id === cashAccountId)?.balance).toBe(
        25000,
      );
    });

    it('validates unlinked and linked refund forms via validateTransactionForm', () => {
      const fields = [
        { key: 'accountId', options: [{ value: 'cash', type: 'cash' }] },
        {
          key: 'categoryId',
          options: [
            { value: 'food', type: 'expense' },
            { value: 'salary', type: 'income' },
          ],
        },
        { key: 'linkedTransactionId' },
        { key: 'paymentMethod', options: [{ value: 'cash' }, { value: 'upi' }] },
      ];
      const options = transactionFormOptionsFromFields(fields);

      // Unlinked refund requires expense category & payment method
      expect(
        validateTransactionForm(
          {
            type: 'refund',
            amount: '150',
            localDate: '05 Nov 2026',
            accountId: 'cash',
            categoryId: 'food',
            linkedTransactionId: '',
            paymentMethod: 'cash',
          },
          options,
          '2026-11-10',
        ),
      ).toBeNull();

      expect(
        validateTransactionForm(
          {
            type: 'refund',
            amount: '150',
            localDate: '05 Nov 2026',
            accountId: 'cash',
            categoryId: '',
            linkedTransactionId: '',
            paymentMethod: 'cash',
          },
          options,
          '2026-11-10',
        ),
      ).toBe('Choose a category');

      // Linked refund does not require manual category
      expect(
        validateTransactionForm(
          {
            type: 'refund',
            amount: '150',
            localDate: '05 Nov 2026',
            accountId: 'cash',
            categoryId: '',
            linkedTransactionId: 'exp-1',
            paymentMethod: 'cash',
          },
          options,
          '2026-11-10',
        ),
      ).toBeNull();
    });
  });

  describe('Editing and deletion consistency', () => {
    it('cascades original expense category changes to linked refunds and protects amounts/deletes', async () => {
      const expense = await createTransaction(db, {
        type: 'expense',
        amountPaise: 200000,
        categoryId: foodCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-01',
      });
      const unrelatedExpense = await createTransaction(db, {
        type: 'expense',
        amountPaise: 100000,
        categoryId: foodCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-01',
      });
      const linkedRefund = await createTransaction(db, {
        type: 'refund',
        amountPaise: 80000,
        categoryId: null,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-02',
        linkedTransactionId: expense.id,
      });

      // Updating expense category cascades to linkedRefund only
      await updateTransaction(db, expense.id, {
        type: 'expense',
        amountPaise: 200000,
        categoryId: travelCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-01',
      });
      expect((await getTransaction(db, linkedRefund.id))?.categoryId).toBe(travelCategoryId);
      expect((await getTransaction(db, unrelatedExpense.id))?.categoryId).toBe(foodCategoryId);

      // Reducing expense below refunded amount fails
      await expect(
        updateTransaction(db, expense.id, {
          type: 'expense',
          amountPaise: 70000,
          categoryId: travelCategoryId,
          accountId: cashAccountId,
          paymentMethod: 'cash',
          localDate: '2026-11-01',
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      // Editing refund amount respects original expense
      await updateTransaction(db, linkedRefund.id, {
        type: 'refund',
        amountPaise: 120000,
        categoryId: null,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-02',
        linkedTransactionId: expense.id,
      });
      expect((await getTransaction(db, linkedRefund.id))?.amountPaise).toBe(120000);

      // Deleting original expense with linked refund fails; deleting refund then expense succeeds
      await expect(deleteTransaction(db, expense.id)).rejects.toBeInstanceOf(ValidationError);
      await deleteTransaction(db, linkedRefund.id);
      await deleteTransaction(db, expense.id);
      expect(await getTransaction(db, expense.id)).toBeUndefined();
    });
  });

  describe('Query performance, lazy loading, and pagination', () => {
    it('paginates and searches refundable expenses beyond the first page', async () => {
      for (let i = 1; i <= 35; i += 1) {
        const day = String(((i - 1) % 28) + 1).padStart(2, '0');
        await createTransaction(db, {
          type: 'expense',
          amountPaise: 10000 + i * 100,
          categoryId: foodCategoryId,
          accountId: cashAccountId,
          paymentMethod: 'cash',
          localDate: `2026-10-${day}`,
          merchant: i === 1 ? 'TargetOldMerchant' : `Merchant ${i}`,
        });
      }

      const page1 = await listRefundableExpenses(db, { limit: 30, offset: 0 });
      const page2 = await listRefundableExpenses(db, { limit: 30, offset: 30 });
      expect(page1).toHaveLength(30);
      expect(page2).toHaveLength(5);

      const searched = await listRefundableExpenses(db, {
        search: 'TargetOldMerchant',
        limit: 30,
        offset: 0,
      });
      expect(searched).toHaveLength(1);
      expect(searched[0]?.merchant).toBe('TargetOldMerchant');
    });

    it('lazily loads refundable expenses in FormSheet only when Refund is selected and caches across type switches', async () => {
      const loadExpenses = jest.fn(async () => []);
      const styles = makeStyles(LIGHT);

      const findElements = (
        node: unknown,
        predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
      ): React.ReactElement<Record<string, unknown>>[] => {
        const results: React.ReactElement<Record<string, unknown>>[] = [];
        const walk = (n: unknown) => {
          if (!n || typeof n !== 'object') return;
          if (Array.isArray(n)) {
            n.forEach(walk);
            return;
          }
          const el = n as React.ReactElement<Record<string, unknown>>;
          if (el.type && el.props) {
            if (predicate(el)) results.push(el);
            if (el.props.children) walk(el.props.children);
          }
        };
        walk(node);
        return results;
      };

      const harness = createHookHarness(FormSheet, {
        colors: LIGHT,
        styles,
        onClose: jest.fn(),
        request: {
          key: 1,
          title: 'Add transaction',
          transactionForm: true,
          refundPicker: {
            categoryNames: new Map([[foodCategoryId, 'Food & Dining']]),
            loadExpenses,
          },
          fields: [
            {
              key: 'type',
              label: 'Type',
              options: [
                { label: 'Expense', value: 'expense' },
                { label: 'Refund', value: 'refund' },
              ],
            },
            { key: 'amount', label: 'Amount' },
            {
              key: 'categoryId',
              label: 'Category',
              options: [{ label: 'Food & Dining', value: foodCategoryId, type: 'expense' }],
            },
            { key: 'linkedTransactionId', label: 'Original expense (optional)' },
            {
              key: 'accountId',
              label: 'Account',
              options: [{ label: 'Cash', value: cashAccountId, type: 'cash' }],
            },
            {
              key: 'paymentMethod',
              label: 'Payment method',
              options: [{ label: 'Cash', value: 'cash' }],
            },
            { key: 'localDate', label: 'Date' },
          ],
          initialValues: {
            type: 'expense',
            amount: '',
            categoryId: foodCategoryId,
            linkedTransactionId: '',
            accountId: cashAccountId,
            paymentMethod: 'cash',
            localDate: '05 Nov 2026',
          },
          onSubmit: async () => undefined,
        },
      });

      // Opening ordinary Expense form must NOT mount RefundExpensePicker or query
      expect(findElements(harness.current, (el) => el.type === RefundExpensePicker)).toHaveLength(
        0,
      );
      expect(loadExpenses).not.toHaveBeenCalled();

      // Switch to Refund -> RefundExpensePicker mounts
      const refundChip = findElements(
        harness.current,
        (el) => el.props.label === 'Refund' && typeof el.props.onPress === 'function',
      )[0];
      (refundChip.props.onPress as () => void)();
      harness.rerender();

      const pickers = findElements(harness.current, (el) => el.type === RefundExpensePicker);
      expect(pickers).toHaveLength(1);

      // Render RefundExpensePicker with FormSheet's cacheRef -> loads once, caches across remounts
      const cacheRef = pickers[0].props.cacheRef as React.MutableRefObject<RefundExpenseCache>;
      const pickerHarness = createHookHarness(RefundExpensePicker, {
        selectedExpenseId: '',
        selectedExpense: null,
        categoryNames: new Map([[foodCategoryId, 'Food & Dining']]),
        loadExpenses,
        cacheRef,
        onSelect: jest.fn(),
        colors: LIGHT,
        styles,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(loadExpenses).toHaveBeenCalledTimes(1);
      expect(cacheRef.current.loaded).toBe(true);
      pickerHarness.unmount();

      // Remounting after switching Expense -> Refund reuses cacheRef without re-querying
      const pickerHarness2 = createHookHarness(RefundExpensePicker, {
        selectedExpenseId: '',
        selectedExpense: null,
        categoryNames: new Map([[foodCategoryId, 'Food & Dining']]),
        loadExpenses,
        cacheRef,
        onSelect: jest.fn(),
        colors: LIGHT,
        styles,
      });
      await new Promise((r) => setTimeout(r, 10));
      expect(loadExpenses).toHaveBeenCalledTimes(1);
      pickerHarness2.unmount();
    });
  });

  describe('Reports and cross-day SMS refund matching', () => {
    it('calculates cross-month category and net expense totals accurately and matches unique cross-day SMS refunds', async () => {
      const expense = await createTransaction(db, {
        type: 'expense',
        amountPaise: 49900,
        categoryId: foodCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-10-28',
        merchant: 'Swiggy',
      });
      await createTransaction(db, {
        type: 'refund',
        amountPaise: 49900,
        categoryId: null,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-02',
        linkedTransactionId: expense.id,
      });

      const octTotals = await getIncomeExpenseTotals(db, '2026-10-01', '2026-10-31');
      const novTotals = await getIncomeExpenseTotals(db, '2026-11-01', '2026-11-30');
      expect(octTotals).toEqual({ incomePaise: 0, expensePaise: 49900, netPaise: -49900 });
      expect(novTotals).toEqual({ incomePaise: 0, expensePaise: -49900, netPaise: 49900 });

      const novCategories = await getCategoryExpenseTotals(db, '2026-11-01', '2026-11-30');
      expect(novCategories.get(foodCategoryId)).toBe(-49900);

      // Cross-day SMS refund matching within 14 days
      const crossDayExpense = await createTransaction(db, {
        type: 'expense',
        amountPaise: 99900,
        categoryId: travelCategoryId,
        accountId: cashAccountId,
        paymentMethod: 'cash',
        localDate: '2026-11-10',
      });
      const matched = await findMatchingRefundExpense(db, 99900, '2026-11-15');
      expect(matched?.id).toBe(crossDayExpense.id);
    });

    it('requires an explicit active expense category for unlinked SMS refunds and never auto-falls back', () => {
      const categories = [
        { id: foodCategoryId, kind: 'expense', isArchived: false },
        { id: travelCategoryId, kind: 'expense', isArchived: true },
        { id: salaryCategoryId, kind: 'income', isArchived: false },
      ];

      // Null, archived, or income categories are rejected for unlinked SMS refunds
      expect(resolveSmsRefundCategoryId(null, categories)).toBeNull();
      expect(resolveSmsRefundCategoryId(travelCategoryId, categories)).toBeNull();
      expect(resolveSmsRefundCategoryId(salaryCategoryId, categories)).toBeNull();
      // Valid active expense category (e.g., from custom SMS rule) is preserved
      expect(resolveSmsRefundCategoryId(foodCategoryId, categories)).toBe(foodCategoryId);

      // Unlinked SMS refund without category is not ready
      expect(
        isSmsReviewReady({
          type: 'refund',
          accountId: cashAccountId,
          categoryId: null,
          paymentMethod: 'upi',
          linkedTransactionId: null,
          counterpartyAccountId: null,
        }),
      ).toBe(false);

      // Unlinked SMS refund with valid category is ready
      expect(
        isSmsReviewReady({
          type: 'refund',
          accountId: cashAccountId,
          categoryId: foodCategoryId,
          paymentMethod: 'upi',
          linkedTransactionId: null,
          counterpartyAccountId: null,
        }),
      ).toBe(true);

      // Linked SMS refund without manual category is ready
      expect(
        isSmsReviewReady({
          type: 'refund',
          accountId: cashAccountId,
          categoryId: null,
          paymentMethod: 'upi',
          linkedTransactionId: 'exp-1',
          counterpartyAccountId: null,
        }),
      ).toBe(true);
    });

    it('resets RefundExpensePicker search on dismiss without discarding selected expense', async () => {
      const styles = makeStyles(LIGHT);
      const initialExpense = {
        id: 'exp-old-1',
        type: 'expense' as const,
        amountPaise: 50000,
        categoryId: foodCategoryId,
        accountId: cashAccountId,
        counterpartyAccountId: null,
        paymentMethod: 'upi' as const,
        localDate: '2026-10-01',
        localTime: '12:00',
        note: null,
        merchant: 'OldMerchant',
        loanId: null,
        linkedTransactionId: null,
        createdAt: '2026-10-01T12:00:00.000Z',
        updatedAt: '2026-10-01T12:00:00.000Z',
        refundedPaise: 0,
        remainingRefundablePaise: 50000,
      };
      const defaultList = [{ ...initialExpense, id: 'exp-recent-1', merchant: 'RecentMerchant' }];
      const searchList = [{ ...initialExpense, id: 'exp-search-1', merchant: 'Uber' }];
      const loadExpenses = jest.fn(async ({ search }: { search: string }) =>
        search.trim() ? searchList : defaultList,
      );
      const cacheRef = {
        current: { loaded: true, items: defaultList, hasMore: false },
      };

      const findEl = (
        node: unknown,
        predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
      ): React.ReactElement<Record<string, unknown>> | undefined => {
        if (!node || typeof node !== 'object') return undefined;
        if (Array.isArray(node)) {
          for (const child of node) {
            const found = findEl(child, predicate);
            if (found) return found;
          }
          return undefined;
        }
        const el = node as React.ReactElement<Record<string, unknown>>;
        if (el.type && el.props) {
          if (predicate(el)) return el;
          if (el.props.children) return findEl(el.props.children, predicate);
        }
        return undefined;
      };

      const harness = createHookHarness(RefundExpensePicker, {
        selectedExpenseId: initialExpense.id,
        selectedExpense: initialExpense,
        categoryNames: new Map([[foodCategoryId, 'Food & Dining']]),
        loadExpenses,
        cacheRef,
        onSelect: jest.fn(),
        colors: LIGHT,
        styles,
      });

      // Open modal and type search query
      const trigger = findEl(
        harness.current,
        (el) => el.props.accessibilityLabel === 'Select original expense',
      )!;
      (trigger.props.onPress as () => void)();
      harness.rerender();

      const searchInput = findEl(
        harness.current,
        (el) => el.props.accessibilityLabel === 'Search refundable expenses',
      )!;
      (searchInput.props.onChangeText as (t: string) => void)('Uber');
      harness.rerender();
      await new Promise((r) => setTimeout(r, 230));
      harness.rerender();

      const listWhileSearching = findEl(harness.current, (el) => el.type === 'FlatList')!;
      expect(listWhileSearching.props.data).toEqual(searchList);

      // Dismiss modal -> search resets, default cached list restored, selectedExpense preserved
      const closeBtn = findEl(
        harness.current,
        (el) => el.props.accessibilityLabel === 'Close expense picker',
      )!;
      (closeBtn.props.onPress as () => void)();
      harness.rerender();

      const searchInputAfter = findEl(
        harness.current,
        (el) => el.props.accessibilityLabel === 'Search refundable expenses',
      )!;
      const listAfter = findEl(harness.current, (el) => el.type === 'FlatList')!;
      expect(searchInputAfter.props.value).toBe('');
      expect(listAfter.props.data).toEqual(defaultList);
      harness.unmount();
    });

    it('preserves selectedRefundExpense details in FormSheet across type switches even if not in cache', () => {
      const styles = makeStyles(LIGHT);
      const initialExpense = {
        id: 'exp-far-back',
        type: 'expense' as const,
        amountPaise: 75000,
        categoryId: foodCategoryId,
        accountId: cashAccountId,
        counterpartyAccountId: null,
        paymentMethod: 'upi' as const,
        localDate: '2026-08-01',
        localTime: '10:00',
        note: null,
        merchant: 'FarBackMerchant',
        loanId: null,
        linkedTransactionId: null,
        createdAt: '2026-08-01T10:00:00.000Z',
        updatedAt: '2026-08-01T10:00:00.000Z',
        refundedPaise: 0,
        remainingRefundablePaise: 75000,
      };

      const findEl = (
        node: unknown,
        predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
      ): React.ReactElement<Record<string, unknown>> | undefined => {
        if (!node || typeof node !== 'object') return undefined;
        if (Array.isArray(node)) {
          for (const child of node) {
            const found = findEl(child, predicate);
            if (found) return found;
          }
          return undefined;
        }
        const el = node as React.ReactElement<Record<string, unknown>>;
        if (el.type && el.props) {
          if (predicate(el)) return el;
          if (el.props.children) return findEl(el.props.children, predicate);
        }
        return undefined;
      };

      const harness = createHookHarness(FormSheet, {
        colors: LIGHT,
        styles,
        onClose: jest.fn(),
        request: {
          key: 1,
          title: 'Edit bank SMS transaction',
          transactionForm: true,
          pendingTransactionForm: true,
          refundPicker: {
            categoryNames: new Map([[foodCategoryId, 'Food & Dining']]),
            initialSelectedExpense: initialExpense,
            loadExpenses: jest.fn(async () => []),
          },
          fields: [
            {
              key: 'type',
              label: 'Transaction type',
              options: [
                { label: 'Expense', value: 'expense' },
                { label: 'Refund', value: 'refund' },
              ],
            },
            { key: 'amount', label: 'Amount' },
            { key: 'linkedTransactionId', label: 'Original expense (optional)' },
            { key: 'localDate', label: 'Date' },
          ],
          initialValues: {
            type: 'refund',
            amount: '750',
            linkedTransactionId: initialExpense.id,
            localDate: '05 Aug 2026',
          },
          onSubmit: async () => undefined,
        },
      });

      // Switch Refund -> Expense -> Refund
      const expenseChip = findEl(
        harness.current,
        (el) => el.props.label === 'Expense' && typeof el.props.onPress === 'function',
      )!;
      (expenseChip.props.onPress as () => void)();
      harness.rerender();

      const refundChip = findEl(
        harness.current,
        (el) => el.props.label === 'Refund' && typeof el.props.onPress === 'function',
      )!;
      (refundChip.props.onPress as () => void)();
      harness.rerender();

      const picker = findEl(harness.current, (el) => el.type === RefundExpensePicker)!;
      expect(picker.props.selectedExpenseId).toBe(initialExpense.id);
      expect(picker.props.selectedExpense).toEqual(initialExpense);
    });
  });
});
