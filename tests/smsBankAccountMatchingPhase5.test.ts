import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount } from '../src/core/database/repositories/accounts';
import { createCategory } from '../src/core/database/repositories/categories';
import {
  getAppSettings,
  setDefaultAccount,
  setLastUsedAccountForPaymentMethod,
} from '../src/core/database/repositories/settings';
import {
  confirmPendingSmsTransaction,
  listPendingSmsTransactions,
  updatePendingSmsTransaction,
} from '../src/core/database/repositories/smsReview';
import { listTransactions } from '../src/core/database/repositories/transactions';
import {
  normalizeMaskedLastFourDigits,
  suggestSmsAccountId,
  type SmsAccount,
} from '../src/features/sms-import/services/smsAccountSuggestion';
import { isSmsReviewReady } from '../src/features/sms-import/utils/smsReviewNavigation';
import { ValidationError } from '../src/shared/utils/validation';

describe('Phase 5: SMS Bank Account Identification', () => {
  const hdfc1: SmsAccount = {
    id: 'acc-hdfc-1',
    name: 'HDFC Salary',
    type: 'bank',
    isArchived: false,
    institutionCode: 'HDFC',
    lastFourDigits: '1234',
  };
  const hdfc2: SmsAccount = {
    id: 'acc-hdfc-2',
    name: 'HDFC Savings',
    type: 'savings',
    isArchived: false,
    institutionCode: 'HDFC',
    lastFourDigits: '5678',
  };
  const sbi: SmsAccount = {
    id: 'acc-sbi',
    name: 'State Bank of India',
    type: 'bank',
    isArchived: false,
    institutionCode: 'SBI',
    lastFourDigits: '9999',
  };
  const hdfcArchived: SmsAccount = {
    id: 'acc-hdfc-arch',
    name: 'HDFC Old',
    type: 'bank',
    isArchived: true,
    institutionCode: 'HDFC',
    lastFourDigits: '0000',
  };
  const cash: SmsAccount = {
    id: 'acc-cash',
    name: 'Cash',
    type: 'cash',
    isArchived: false,
    institutionCode: null,
    lastFourDigits: null,
  };
  const card: SmsAccount = {
    id: 'acc-card',
    name: 'HDFC Millennia',
    type: 'credit_card',
    isArchived: false,
    institutionCode: 'HDFC',
    lastFourDigits: '4321',
  };

  it('1. HDFC SMS with HDFC account available selects HDFC', () => {
    expect(
      suggestSmsAccountId([cash, hdfc1, card], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: 'HDFC',
        defaultAccountId: null,
      }),
    ).toBe('acc-hdfc-1');
  });

  it('2. SBI SMS selects SBI even when HDFC is the shared default', () => {
    expect(
      suggestSmsAccountId([hdfc1, sbi, card], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: 'SBI',
        defaultAccountId: hdfc1.id,
      }),
    ).toBe('acc-sbi');
  });

  it('3. HDFC SMS with matching last four digits selects exact HDFC account (normalizing formats)', () => {
    expect(normalizeMaskedLastFourDigits('XXXX1234')).toBe('1234');
    expect(normalizeMaskedLastFourDigits('XX5678')).toBe('5678');
    expect(normalizeMaskedLastFourDigits('ending 1234')).toBe('1234');
    expect(normalizeMaskedLastFourDigits('A/C *5678')).toBe('5678');
    expect(normalizeMaskedLastFourDigits('XX12')).toBeNull();

    expect(
      suggestSmsAccountId([hdfc1, hdfc2, sbi], {
        type: 'expense',
        paymentMethod: 'debit_card',
        maskedAccount: 'XXXX5678',
        institutionCode: 'HDFC',
        defaultAccountId: hdfc1.id,
      }),
    ).toBe('acc-hdfc-2');
  });

  it('4. HDFC SMS with no masked digits selects HDFC when exactly one active HDFC account exists', () => {
    expect(
      suggestSmsAccountId([hdfc1, hdfcArchived, sbi], {
        type: 'income',
        paymentMethod: 'bank_transfer',
        maskedAccount: null,
        institutionCode: 'HDFC',
        defaultAccountId: sbi.id,
      }),
    ).toBe('acc-hdfc-1');
  });

  it('5. HDFC SMS with multiple active HDFC accounts and no masked digits remains unresolved', () => {
    expect(
      suggestSmsAccountId([hdfc1, hdfc2, sbi], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: 'HDFC',
        defaultAccountId: hdfc1.id,
      }),
    ).toBeNull();
  });

  it('6-7. HDFC SMS with unmatched masked digits remains unresolved and never falls back to another bank', () => {
    expect(
      suggestSmsAccountId([hdfc1, sbi], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: 'XXXX8888',
        institutionCode: 'HDFC',
        defaultAccountId: sbi.id,
      }),
    ).toBeNull();

    expect(
      suggestSmsAccountId([sbi], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: 'HDFC',
        defaultAccountId: sbi.id,
      }),
    ).toBeNull();
  });

  it('8-9. unknown-bank SMS uses valid shared default and stays unresolved if missing, archived, or incompatible', () => {
    expect(
      suggestSmsAccountId([cash, hdfc1, sbi], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: null,
        defaultAccountId: sbi.id,
      }),
    ).toBe('acc-sbi');

    // Archived default -> null (no fallback to hdfc1)
    expect(
      suggestSmsAccountId([hdfc1, hdfcArchived], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: null,
        defaultAccountId: hdfcArchived.id,
      }),
    ).toBeNull();

    // Incompatible default (cash for upi) -> null
    expect(
      suggestSmsAccountId([cash, hdfc1], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: null,
        defaultAccountId: cash.id,
      }),
    ).toBeNull();

    // Missing default -> null (no arbitrary first account)
    expect(
      suggestSmsAccountId([hdfc1, sbi], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: null,
        defaultAccountId: null,
      }),
    ).toBeNull();
  });

  it('10-12. ignores archived accounts, excludes credit cards for ordinary bank SMS, and matches credit-card SMS', () => {
    expect(
      suggestSmsAccountId([hdfcArchived, card], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: 'XXXX0000',
        institutionCode: 'HDFC',
        defaultAccountId: null,
      }),
    ).toBeNull();

    expect(
      suggestSmsAccountId([hdfc1, card], {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: 'XXXX4321',
        institutionCode: 'HDFC',
        defaultAccountId: hdfc1.id,
      }),
    ).toBe('acc-card');
  });

  it('13-15. pending review preserves accountId, validates user selection, and unresolved account blocks auto-finalize readiness', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC Bank',
      type: 'bank',
      openingBalancePaise: 50_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '1234',
    });
    const sbiAcc = await createAccount(db, {
      name: 'SBI Bank',
      type: 'bank',
      openingBalancePaise: 20_000,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
    });
    await setDefaultAccount(db, hdfc.id);
    await setLastUsedAccountForPaymentMethod(db, 'upi', hdfc.id);

    const cat = await createCategory(db, {
      name: 'Groceries',
      kind: 'expense',
      icon: 'cart',
      color: '#112233',
    });

    // Unresolved account blocks readiness / auto-add
    expect(
      isSmsReviewReady({
        type: 'expense',
        paymentMethod: 'upi',
        categoryId: cat.id,
        accountId: null,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).toBe(false);

    // Insert pending SMS with unresolved accountId
    await db.run(
      `INSERT INTO pending_sms_transactions (
        id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
        local_date, local_time, merchant, payment_method, confidence, category_id, account_id,
        status, created_at, updated_at
      ) VALUES ('sms-1', 'fp-1', 'XXXX9999', 'XXXX8888', 'expense', 2500, '2026-11-20', '10:00:00', 'Mart', 'upi', 90, ?, NULL, 'pending', '2026-11-20', '2026-11-20')`,
      [cat.id],
    );

    // User selects SBI during review -> saved and finalized without touching defaultAccountId
    await updatePendingSmsTransaction(db, 'sms-1', {
      type: 'expense',
      amountPaise: 2500,
      localDate: '2026-11-20',
      localTime: '10:00:00',
      merchant: 'Mart',
      paymentMethod: 'upi',
      categoryId: cat.id,
      accountId: sbiAcc.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    const pendingAfterUpdate = await listPendingSmsTransactions(db);
    expect(pendingAfterUpdate[0]?.accountId).toBe(sbiAcc.id);

    // Incompatible/invalid account rejected on confirmation
    await expect(
      confirmPendingSmsTransaction(db, 'sms-1', {
        type: 'expense',
        amountPaise: 2500,
        localDate: '2026-11-20',
        localTime: '10:00:00',
        merchant: 'Mart',
        paymentMethod: 'upi',
        categoryId: cat.id,
        accountId: 'non-existent',
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).rejects.toThrow(ValidationError);

    await confirmPendingSmsTransaction(db, 'sms-1', {
      type: 'expense',
      amountPaise: 2500,
      localDate: '2026-11-20',
      localTime: '10:00:00',
      merchant: 'Mart',
      paymentMethod: 'upi',
      categoryId: cat.id,
      accountId: sbiAcc.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    const txs = await listTransactions(db, { accountId: sbiAcc.id });
    expect(txs).toHaveLength(1);
    expect(txs[0]?.accountId).toBe(sbiAcc.id);
    expect((await getAppSettings(db)).defaultAccountId).toBe(hdfc.id);
  });
});
