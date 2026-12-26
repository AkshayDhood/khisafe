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
  approvePendingTransaction,
  listPendingTransactions,
  updatePendingTransaction,
} from '../src/core/database/repositories/smsReview';
import { listTransactions } from '../src/core/database/repositories/transactions';
import {
  normalizeMaskedLastFourDigits,
  suggestCreditCardAccountId,
  suggestSmsAccountId,
  type SmsAccount,
} from '../src/features/sms-import/services/smsAccountSuggestion';
import { isSmsReviewReady } from '../src/features/sms-import/utils/smsReviewNavigation';
import { ValidationError } from '../src/shared/utils/validation';

declare const require: (id: string) => unknown;
declare const __dirname: string;

const fs = require('node:fs') as {
  readFileSync: (targetPath: string, encoding: string) => string;
};
const path = require('node:path') as {
  join: (...parts: string[]) => string;
};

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
    type: 'bank',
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

  it('5. HDFC SMS with multiple active HDFC accounts and no masked digits falls back to compatible HDFC default', () => {
    expect(
      suggestSmsAccountId([hdfc1, hdfc2, sbi], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: 'HDFC',
        defaultAccountId: hdfc1.id,
      }),
    ).toBe(hdfc1.id);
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
      `INSERT INTO pending_transactions (
        id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
        local_date, local_time, merchant, payment_method, confidence, category_id, account_id,
        status, created_at, updated_at
      ) VALUES ('sms-1', 'fp-1', 'XXXX9999', 'XXXX8888', 'expense', 2500, '2026-11-20', '10:00:00', 'Mart', 'upi', 90, ?, NULL, 'pending', '2026-11-20', '2026-11-20')`,
      [cat.id],
    );

    // User selects SBI during review -> saved and finalized without touching defaultAccountId
    await updatePendingTransaction(db, 'sms-1', {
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
    const pendingAfterUpdate = await listPendingTransactions(db);
    expect(pendingAfterUpdate[0]?.accountId).toBe(sbiAcc.id);

    // Incompatible/invalid account rejected on confirmation
    await expect(
      approvePendingTransaction(db, 'sms-1', {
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

    await approvePendingTransaction(db, 'sms-1', {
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

  it('7. classifies credit card payment received/credited/thank-you SMS as credit_card_payment and matches card 4000', () => {
    const parserKt = fs.readFileSync(
      path.join(
        __dirname,
        '..',
        'plugins',
        'android',
        'native',
        'sms',
        'parser',
        'BankSmsParser.kt',
      ),
      'utf8',
    );
    const ccMatch = parserKt.match(
      /private val creditCardPaymentPattern =\s*Regex\(\s*"""([\s\S]*?)"""/,
    );
    const cardAccMatch = parserKt.match(
      /private val cardAccountPattern =\s*Regex\(\s*"""([\s\S]*?)"""/,
    );
    expect(ccMatch?.[1]).toBeDefined();
    expect(cardAccMatch?.[1]).toBeDefined();

    const ccRegex = new RegExp(ccMatch![1], 'i');
    const cardAccRegex = new RegExp(cardAccMatch![1], 'i');

    const iciciSms =
      'Dear Customer, Payment of INR 12,094.21 has been received on your ICICI Bank Credit Card Account 4xxx4000 on 30-OCT-26.Thank you.';
    const creditedSms =
      'Payment of Rs. 2,500.00 credited to your HDFC Bank Credit Card XX4000 on 30-OCT-26';
    const thankYouSms =
      'Thank you for your payment of INR 3,000 towards your Axis Bank Credit Card XX4000 on 30-OCT-26';
    const normalDepositSms =
      'Dear Customer, Payment of INR 12,094.21 has been received in your ICICI Bank Account XX4000 on 30-OCT-26.';

    expect(ccRegex.test(iciciSms)).toBe(true);
    expect(ccRegex.test(creditedSms)).toBe(true);
    expect(ccRegex.test(thankYouSms)).toBe(true);
    expect(ccRegex.test(normalDepositSms)).toBe(false);

    const cardDigitsMatch = iciciSms.match(cardAccRegex);
    const extractedDigits = cardDigitsMatch?.slice(1).find(Boolean);
    expect(extractedDigits).toBe('4000');

    const iciciCard: SmsAccount = {
      id: 'cc-icici-4000',
      name: 'ICICI Coral',
      type: 'credit_card',
      isArchived: false,
      institutionCode: 'ICICI',
      lastFourDigits: '4000',
    };
    const hdfcCard: SmsAccount = {
      id: 'cc-hdfc-4000',
      name: 'HDFC Millennia',
      type: 'credit_card',
      isArchived: false,
      institutionCode: 'HDFC',
      lastFourDigits: '4000',
    };
    const iciciBank: SmsAccount = {
      id: 'bank-icici-4000',
      name: 'ICICI Bank',
      type: 'bank',
      isArchived: false,
      institutionCode: 'ICICI',
      lastFourDigits: '4000',
    };

    expect(
      suggestCreditCardAccountId(
        [iciciBank, iciciCard, hdfcCard],
        `XXXX${extractedDigits}`,
        'ICICI',
      ),
    ).toBe('cc-icici-4000');
    expect(
      suggestCreditCardAccountId([iciciBank, iciciCard, hdfcCard], 'XXXX9999', 'ICICI'),
    ).toBeNull();
  });

  it('8. credit card product-name matching handles Pixel Play, Coral, conflicting last-four, ambiguity, and coexistence', async () => {
    const hdfcBank: SmsAccount = {
      id: 'bank-hdfc-0662',
      name: 'HDFC Bank',
      type: 'bank',
      isArchived: false,
      institutionCode: 'HDFC',
      lastFourDigits: '0662',
    };
    const pixelCard: SmsAccount = {
      id: 'cc-hdfc-pixel-0178',
      name: 'HDFC Pixel Play',
      type: 'credit_card',
      isArchived: false,
      institutionCode: 'HDFC',
      lastFourDigits: '0178',
    };
    const coralCard: SmsAccount = {
      id: 'cc-icici-coral-4000',
      name: 'ICICI Coral',
      type: 'credit_card',
      isArchived: false,
      institutionCode: 'ICICI',
      lastFourDigits: '4000',
    };
    const allAccounts = [hdfcBank, pixelCard, coralCard];

    // 1. Pixel Play matches HDFC Pixel Play even when not the default card
    expect(
      suggestSmsAccountId(allAccounts, {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: null,
        institutionCode: 'HDFC',
        matchText: 'VM-HDFCBK Spent Rs 500 using your HDFC Bank Pixel Play Credit Card',
        defaultAccountId: hdfcBank.id,
      }),
    ).toBe('cc-hdfc-pixel-0178');

    // 2. Coral matches ICICI Coral
    expect(
      suggestSmsAccountId(allAccounts, {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: 'XXXX4000',
        institutionCode: 'ICICI',
        matchText: 'VM-ICICIB Spent Rs 800 on ICICI Bank Coral Credit Card XX4000',
      }),
    ).toBe('cc-icici-coral-4000');

    // 3. Explicit Pixel Play with conflicting last-four matching Coral must NOT select Coral
    expect(
      suggestCreditCardAccountId(
        [pixelCard, coralCard],
        'XXXX4000',
        'HDFC',
        'VM-HDFCBK Transaction on your Pixel Play Credit Card ending 4000',
      ),
    ).toBe('cc-hdfc-pixel-0178');

    // 4. Last-four matching works when product names are absent
    expect(suggestCreditCardAccountId([pixelCard, coralCard], 'XXXX0178', 'HDFC', null)).toBe(
      'cc-hdfc-pixel-0178',
    );
    expect(suggestCreditCardAccountId([pixelCard, coralCard], 'XXXX4000', 'ICICI', null)).toBe(
      'cc-icici-coral-4000',
    );

    // 5. Ambiguous product-name matching does not select an arbitrary card
    const pixelAlt: SmsAccount = {
      id: 'cc-hdfc-pixel-alt',
      name: 'HDFC Pixel',
      type: 'credit_card',
      isArchived: false,
      institutionCode: 'HDFC',
      lastFourDigits: '9999',
    };
    expect(
      suggestCreditCardAccountId(
        [pixelCard, pixelAlt, coralCard],
        null,
        null,
        'Spent Rs 200 on Pixel card',
      ),
    ).toBeNull();

    // 6. Bank transactions never select credit cards; credit card transactions never select bank accounts
    expect(
      suggestSmsAccountId([pixelCard], {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: 'XXXX0178',
        institutionCode: 'HDFC',
      }),
    ).toBeNull();
    expect(
      suggestSmsAccountId([hdfcBank], {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: 'XXXX0662',
        institutionCode: 'HDFC',
      }),
    ).toBeNull();

    // 7. HDFC bank account and HDFC credit card can coexist with institution_code = 'HDFC'
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const savedBank = await createAccount(db, {
      name: 'HDFC Bank',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '0662',
    });
    const savedCard = await createAccount(db, {
      name: 'HDFC Pixel Play',
      type: 'credit_card',
      openingBalancePaise: 0,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '0178',
    });
    expect(savedBank.institutionCode).toBe('HDFC');
    expect(savedCard.institutionCode).toBe('HDFC');

    // Duplicate institution_code within the same account type is still rejected
    await expect(
      createAccount(db, {
        name: 'HDFC Second Bank',
        type: 'bank',
        openingBalancePaise: 0,
        institutionCode: 'HDFC',
        institutionName: 'HDFC Bank',
        lastFourDigits: '1111',
      }),
    ).rejects.toThrow(ValidationError);
  });
});
