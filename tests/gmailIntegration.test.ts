import { describe, expect, it } from '@jest/globals';
import { GoogleApiClient, GoogleApiError } from '../src/core/google/googleApiClient';
import type { GoogleTokenManager } from '../src/core/google/googleTokenManager';
import { googleGmailScopes } from '../src/core/google/googlePermissions';
import { buildGmailSupportedSendersQuery, GmailApi } from '../src/services/gmail/gmailApi';
import {
  identifyGmailInstitution,
  isLikelyGmailTransactionEmail,
  parseGmailTransactions,
} from '../src/services/gmail/gmailTransactionParser';

describe('Gmail transaction integration boundaries', () => {
  it('requests only Gmail read-only access plus identity scopes', () => {
    expect(googleGmailScopes()).toEqual([
      'openid',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/gmail.readonly',
    ]);
  });

  it('recognizes bank senders without accepting lookalike domains', () => {
    expect(identifyGmailInstitution('HDFC Alerts <alerts@hdfcbank.com>')).toBe('HDFC');
    expect(identifyGmailInstitution('Alerts <alerts@hdfcbank.com.attacker.test>')).toBeNull();
    expect(identifyGmailInstitution('HDFC Bank <alerts@attacker.test>')).toBeNull();
    expect(isLikelyGmailTransactionEmail('alerts@hdfcbank.com', 'Transaction alert')).toBe(true);
    expect(isLikelyGmailTransactionEmail('alerts@hdfcbank.com', 'Monthly statement')).toBe(false);
    expect(
      isLikelyGmailTransactionEmail(
        'alerts@hdfcbank.com',
        'Transaction alert',
        'Your one-time password is 123456.',
      ),
    ).toBe(false);
    expect(
      isLikelyGmailTransactionEmail(
        'alerts@hdfcbank.com',
        'Payment reminder',
        'Please pay your credit card bill.',
      ),
    ).toBe(false);
  });

  it('parses transaction alerts and ignores declined payments', () => {
    const receivedAt = Date.now();
    const [transaction] = parseGmailTransactions(
      'Your account was debited INR 1,250 at Amazon India using UPI. Reference: REF123456789.',
      receivedAt,
      'HDFC',
    );

    expect(transaction).toMatchObject({
      type: 'expense',
      amountPaise: 125000,
      merchant: 'Amazon India',
      paymentMethod: 'upi',
      referenceId: 'REF123456789',
    });
    expect(
      parseGmailTransactions('Your card payment of INR 150.00 was declined.', receivedAt, 'HDFC'),
    ).toEqual([]);
    expect(
      parseGmailTransactions(
        'Refund of INR 150.00 was credited to your account.',
        receivedAt,
        'HDFC',
      )[0],
    ).toMatchObject({ type: 'refund', amountPaise: 15000 });
    expect(
      parseGmailTransactions('Credit card payment of INR 150.00 is due.', receivedAt, 'HDFC'),
    ).toEqual([]);
    expect(
      parseGmailTransactions(
        'Your account was debited Amount: 1,250 at Amazon.',
        receivedAt,
        'HDFC',
      ),
    ).toEqual([]);
    expect(
      parseGmailTransactions(
        'Your account was debited INR 12,34,567 at Amazon.',
        receivedAt,
        'HDFC',
      )[0],
    ).toMatchObject({ type: 'expense', amountPaise: 123456700 });
    expect(
      parseGmailTransactions(
        'Your account was debited INR 12,34,56 at Amazon.',
        receivedAt,
        'HDFC',
      ),
    ).toEqual([]);
  });

  it('keeps multiple email occurrences separate and avoids assigning an ambiguous reference', () => {
    const transactions = parseGmailTransactions(
      [
        'Your account was debited INR 100 at Amazon.',
        'Reference: REF111111',
        'Your account was debited INR 200 at Cafe.',
        'Reference: REF222222',
      ].join('\n'),
      Date.now(),
      'HDFC',
    );

    expect(transactions).toHaveLength(2);
    expect(transactions.map((transaction) => transaction.occurrence)).toEqual([0, 1]);
    expect(transactions[0].referenceId).toBe('REF111111');
    expect(transactions[1].referenceId).toBeNull();
  });

  it('builds a date-bounded query including Inbox, Archived, and Trash while excluding Spam, Drafts, and Sent', async () => {
    const urls: string[] = [];
    const gmailApi = new GmailApi({
      requestJson: async (url: string) => {
        urls.push(url);
        return { messages: [] };
      },
    } as unknown as GoogleApiClient);

    await gmailApi.listMessages(1);
    await gmailApi.listMessages(1, 'next-page-token');

    expect(urls).toHaveLength(2);
    const [firstUrl, secondUrl] = urls.map((url) => new URL(url));
    expect(buildGmailSupportedSendersQuery(1)).toBe('after:1 -in:spam -in:drafts -in:sent');
    expect(firstUrl.searchParams.get('q')).toBe('after:1 -in:spam -in:drafts -in:sent');
    expect(firstUrl.searchParams.get('includeSpamTrash')).toBe('true');
    expect(firstUrl.searchParams.get('maxResults')).toBe('500');
    expect(firstUrl.searchParams.get('pageToken')).toBeNull();

    expect(secondUrl.searchParams.get('q')).toBe('after:1 -in:spam -in:drafts -in:sent');
    expect(secondUrl.searchParams.get('includeSpamTrash')).toBe('true');
    expect(secondUrl.searchParams.get('maxResults')).toBe('500');
    expect(secondUrl.searchParams.get('pageToken')).toBe('next-page-token');
  });

  it('rejects unbounded Gmail searches and non-read-only requests', async () => {
    const client = new GoogleApiClient(
      { getAccessToken: async () => 'token' } as unknown as GoogleTokenManager,
      'gmail',
    );

    await expect(
      client.requestJson(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=in%3Ainbox&maxResults=10&includeSpamTrash=true',
      ),
    ).rejects.toBeInstanceOf(GoogleApiError);
    await expect(
      client.requestJson(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=after%3A1+-in%3Aspam+-in%3Adrafts+-in%3Asent&maxResults=10&includeSpamTrash=true',
        { method: 'POST' },
      ),
    ).rejects.toMatchObject({ category: 'api' });
    await expect(
      client.requestJson(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=after%3A1+-in%3Aspam+-in%3Adrafts+-in%3Asent+OR+in%3Aspam&maxResults=10&includeSpamTrash=true',
      ),
    ).rejects.toMatchObject({ category: 'api' });
  });

  it('classifies temporary OAuth refresh errors as retryable', async () => {
    const tokenFailure = Object.assign(new Error('Google token service unavailable'), {
      params: { error: 'temporarily_unavailable' },
    });
    const client = new GoogleApiClient(
      {
        getAccessToken: async () => {
          throw tokenFailure;
        },
      } as unknown as GoogleTokenManager,
      'gmail',
    );

    await expect(client.getUploadToken()).rejects.toMatchObject({
      category: 'network',
      retryable: true,
    });
  });
});
