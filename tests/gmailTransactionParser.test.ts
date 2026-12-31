import { describe, expect, it } from '@jest/globals';
import {
  GMAIL_PARSER_VERSION,
  identifyGmailInstitution,
  isConfirmedNonTransactionGmailEmail,
  isLikelyGmailTransactionEmail,
  parseGmailTransactions,
} from '../src/services/gmail/gmailTransactionParser';

describe('gmailTransactionParser — sender classification & templates', () => {
  const receivedAt = Date.parse('2026-12-20T10:30:00+05:30');

  it('exposes a positive parser version', () => {
    expect(GMAIL_PARSER_VERSION).toBeGreaterThanOrEqual(1);
  });

  it('identifies known bank senders and rejects unknown senders', () => {
    expect(identifyGmailInstitution('alerts@hdfcbank.net')).toBe('HDFC');
    expect(identifyGmailInstitution('credit_cards@icicibank.com')).toBe('ICICI');
    expect(identifyGmailInstitution('random@unknown-shop.example')).toBeNull();
  });

  it('rejects OTP, statements, promotional emails, and balance-only alerts', () => {
    expect(
      isConfirmedNonTransactionGmailEmail(
        'alerts@hdfcbank.net',
        'Your OTP for login',
        'Your one-time password is 123456.',
      ),
    ).toBe(true);
    expect(
      isConfirmedNonTransactionGmailEmail(
        'alerts@hdfcbank.net',
        'Monthly credit card statement',
        'Minimum due Rs. 1,200.',
      ),
    ).toBe(true);
    expect(
      isConfirmedNonTransactionGmailEmail(
        'alerts@hdfcbank.net',
        'Pre-approved loan offer',
        'Apply now for instant cash.',
      ),
    ).toBe(true);
    expect(
      isLikelyGmailTransactionEmail(
        'alerts@hdfcbank.net',
        'Balance alert',
        'Your available balance in A/c XX1234 is Rs. 45,000.00.',
      ),
    ).toBe(false);
    expect(
      isLikelyGmailTransactionEmail('random@example.com', 'Transaction alert', 'Rs 500 debited'),
    ).toBe(false);
  });

  it('accepts completed transaction emails even when a security disclaimer mentions OTP/fraud', () => {
    const body =
      'Rs. 1,250.50 has been debited from your HDFC Bank account ending 0662 towards VPA swiggy@ybl on 20-12-2026 at 10:15:00. If you have not authorized this transaction, please call our helpline.';
    expect(
      isConfirmedNonTransactionGmailEmail('alerts@hdfcbank.net', 'InstaAlert: Debit', body),
    ).toBe(false);
    expect(isLikelyGmailTransactionEmail('alerts@hdfcbank.net', 'InstaAlert: Debit', body)).toBe(
      true,
    );
  });

  it('parses confirmed HDFC UPI debit template accurately (GMAIL-REF-01)', () => {
    const body =
      'Dear Customer, Rs. 450.75 is debited from your HDFC Bank account ending XX0662 towards VPA shop@ybl (Local Coffee) on 20-12-2026 at 14:25:30. Your UPI transaction reference number is 601234567890.';
    const parsed = parseGmailTransactions(body, receivedAt, 'HDFC');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      type: 'expense',
      amountPaise: 45075,
      localDate: '2026-12-20',
      localTime: '14:25:30',
      merchant: 'Local Coffee',
      paymentMethod: 'upi',
      referenceId: '601234567890',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      templateId: 'hdfc_upi_debit',
    });
  });

  it('parses confirmed HDFC Pixel Play credit card template', () => {
    const body =
      'Thank you for using your HDFC Bank Pixel Play credit card ending 0178. We have noticed a transaction of Rs. 2,999.00 at AMAZON INDIA on 19-12-2026 at 09:05:11. Ref: AUTH998877.';
    const parsed = parseGmailTransactions(body, receivedAt, 'HDFC');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      type: 'expense',
      amountPaise: 299900,
      localDate: '2026-12-19',
      localTime: '09:05:11',
      paymentMethod: 'credit_card',
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
      cardProductHint: 'Pixel Play',
      templateId: 'hdfc_credit_card_notice',
    });
  });

  it('parses confirmed ICICI credit card template', () => {
    const body =
      'Your ICICI Bank Credit Card XX4321 has been used for a transaction of INR 799.00 on Dec 18, 2026 at 08:15 PM at NETFLIX. Ref No: IC123456.';
    const parsed = parseGmailTransactions(body, receivedAt, 'ICICI');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      type: 'expense',
      amountPaise: 79900,
      localDate: '2026-12-18',
      localTime: '20:15:00',
      paymentMethod: 'credit_card',
      maskedAccount: 'XXXX4321',
      institutionCode: 'ICICI',
    });
  });

  it('generic parser classifies credits, refunds, transfers, and ignores failures', () => {
    const salary = parseGmailTransactions(
      'INR 50,000.00 credited to your A/c XXXX1234 on 01/12/2026 via NEFT. Avl Bal INR 1,50,000.00.',
      receivedAt,
      'SBI',
    );
    expect(salary).toHaveLength(1);
    expect(salary[0]?.amountPaise).toBe(5000000);
    expect(salary[0]?.maskedAccount).toBe('XXXX1234');

    const refund = parseGmailTransactions(
      'A refund of Rs. 499.00 has been processed to your card ending 1122 on 15-12-2026.',
      receivedAt,
      'AXIS',
    );
    expect(refund).toHaveLength(1);
    expect(refund[0]?.type).toBe('refund');
    expect(refund[0]?.amountPaise).toBe(49900);

    const failed = parseGmailTransactions(
      'Transaction of Rs. 1,200.00 on your card ending 5566 was declined due to insufficient funds.',
      receivedAt,
      'KOTAK',
    );
    expect(failed).toHaveLength(0);
  });

  it('classifies credit card payment confirmation email as credit_card_payment (GMAIL-CCP-01)', () => {
    const cardPayment = parseGmailTransactions(
      'Payment of Rs. 5,000.00 received towards your credit card ending 5566 on 16-12-2026.',
      receivedAt,
      'KOTAK',
    );
    expect(cardPayment).toHaveLength(1);
    expect(cardPayment[0]?.type).toBe('credit_card_payment');

    const receivedNoAmountInBetween = parseGmailTransactions(
      'Rs. 2,500.00 payment received towards your credit card on 16-12-2026.',
      receivedAt,
      'HDFC',
    );
    expect(receivedNoAmountInBetween).toHaveLength(1);
    expect(receivedNoAmountInBetween[0]?.type).toBe('credit_card_payment');

    const bankIncome = parseGmailTransactions(
      'UPI amount of Rs. 1,200.00 received into your bank account ending 0662 on 16-12-2026.',
      receivedAt,
      'HDFC',
    );
    expect(bankIncome).toHaveLength(1);
    expect(bankIncome[0]?.type).toBe('income');
  });

  it.each([
    ['reference number is 601234567890.', '601234567890'],
    ['reference no. 601234567890', '601234567890'],
    ['Ref: 601234567890', '601234567890'],
    ['UPI Ref No: 601234567890', '601234567890'],
    ['Transaction reference: 601234567890', '601234567890'],
    ['UPI transaction reference number is 601234567890.', '601234567890'],
    ['Ref: TXN99887766', 'TXN99887766'],
  ])('extracts reference value from "%s" (GMAIL-REF-01)', (refClause, expected) => {
    const body = `Rs. 300.00 debited from A/c XX0662 on 20-12-2026. ${refClause}`;
    const parsed = parseGmailTransactions(body, receivedAt, 'HDFC');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.referenceId).toBe(expected);
  });

  it('does not capture label words as referenceId when reference value is missing', () => {
    const body =
      'Rs. 300.00 debited from A/c XX0662 on 20-12-2026. Reference number is unavailable.';
    const parsed = parseGmailTransactions(body, receivedAt, 'HDFC');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.referenceId).toBeNull();
  });

  it('rejects credit-card balance reminder and statement emails', () => {
    expect(
      isLikelyGmailTransactionEmail(
        'alerts@hdfcbank.net',
        'Credit card outstanding balance reminder',
        'Your total due is Rs. 15,000.00 due on 05-01-2027.',
      ),
    ).toBe(false);
    expect(
      isLikelyGmailTransactionEmail(
        'alerts@hdfcbank.net',
        'Credit card statement generated',
        'Your monthly statement for card XX5566 is ready.',
      ),
    ).toBe(false);
  });

  it('returns empty array for empty or malformed content without amounts', () => {
    expect(parseGmailTransactions('', receivedAt, null)).toEqual([]);
    expect(
      parseGmailTransactions('Hello! Thanks for banking with us.', receivedAt, 'HDFC'),
    ).toEqual([]);
  });

  it('strips balance clauses so available balance is never extracted as transaction amount', () => {
    const body =
      'Available Balance: Rs. 99,999.00. Your A/c XX3344 is debited by Rs. 250.00 on 17-12-2026. Closing Balance Rs. 99,749.00.';
    const parsed = parseGmailTransactions(body, receivedAt, 'SBI');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.amountPaise).toBe(25000);
  });

  describe('HDFC alerts@hdfcbank.bank.in UPI txn regression', () => {
    const hdfcSender = 'alerts@hdfcbank.bank.in';
    const hdfcSubject = 'You have done a UPI txn. Check details!';
    const hdfcBody = [
      'Dear Customer,',
      '',
      'Greetings from HDFC Bank!',
      '',
      'Rs.4500.00 is debited from your account ending 0662 towards VPA *******hood@ybl (AKSHAY BABURAO DHOOD) on 31-12-26.',
      '',
      'UPI transaction reference no.: 925991121447.',
      '',
      'If you did not authorize this transaction, please report it immediately.',
      '',
      'Warm regards,',
      'HDFC Bank',
    ].join('\n');
    const hdfcReceivedAt = Date.parse('2026-12-31T09:28:46+05:30');

    it('recognizes alerts@hdfcbank.bank.in as HDFC and accepts UPI txn subject variations', () => {
      expect(identifyGmailInstitution(hdfcSender)).toBe('HDFC');
      expect(identifyGmailInstitution(`HDFC Bank <${hdfcSender}>`)).toBe('HDFC');
      expect(isConfirmedNonTransactionGmailEmail(hdfcSender, hdfcSubject)).toBe(false);
      expect(isLikelyGmailTransactionEmail(hdfcSender, hdfcSubject)).toBe(true);
      expect(
        isLikelyGmailTransactionEmail(hdfcSender, 'Alert: You have done a UPI txn on your account'),
      ).toBe(true);
      expect(isLikelyGmailTransactionEmail(hdfcSender, 'UPI txn alert - HDFC Bank')).toBe(true);
      expect(isLikelyGmailTransactionEmail(hdfcSender, hdfcSubject, hdfcBody)).toBe(true);
    });

    it('parses the exact HDFC UPI debit email with DD-MM-YY date, masked VPA, beneficiary, and reference', () => {
      const searchableText = `${hdfcSender}\n${hdfcSubject}\n${hdfcBody}`;
      const parsed = parseGmailTransactions(searchableText, hdfcReceivedAt, 'HDFC');
      expect(parsed).toHaveLength(1);
      expect(parsed[0]).toMatchObject({
        occurrence: 0,
        type: 'expense',
        amountPaise: 450000,
        localDate: '2026-12-31',
        localTime: null,
        merchant: 'AKSHAY BABURAO DHOOD',
        paymentMethod: 'upi',
        referenceId: '925991121447',
        maskedAccount: 'XXXX0662',
        maskedAccounts: [{ lastFour: '0662', kind: 'bank' }],
        institutionCode: 'HDFC',
        templateId: 'hdfc_upi_debit',
      });
    });

    it('handles masked VPA safely when beneficiary parentheses are omitted', () => {
      const bodyWithoutBeneficiary =
        'Rs.4500.00 is debited from your account ending 0662 towards VPA *******hood@ybl on 31-12-26. UPI transaction reference no.: 925991121447.';
      const parsed = parseGmailTransactions(bodyWithoutBeneficiary, hdfcReceivedAt, 'HDFC');
      expect(parsed).toHaveLength(1);
      expect(parsed[0]).toMatchObject({
        type: 'expense',
        amountPaise: 450000,
        localDate: '2026-12-31',
        referenceId: '925991121447',
        maskedAccount: 'XXXX0662',
        institutionCode: 'HDFC',
        templateId: 'hdfc_upi_debit',
      });
    });
  });
});
