import { describe, expect, it } from '@jest/globals';
import {
  decodeBase64Url,
  decodeMimeHeader,
  extractEmailMessageText,
  stripHtmlToText,
} from '../src/services/gmail/gmailEmailExtractor';

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

describe('Gmail email extraction (gmailEmailExtractor)', () => {
  it('decodes RFC 2047 Base64 and Quoted-Printable MIME headers', () => {
    expect(decodeMimeHeader('Plain Subject')).toBe('Plain Subject');
    expect(decodeMimeHeader('')).toBe('');

    const b64Subject = `=?UTF-8?B?${toBase64Url('Transaction Alert ₹500')}?=`;
    expect(decodeMimeHeader(b64Subject)).toBe('Transaction Alert ₹500');

    expect(decodeMimeHeader('=?UTF-8?Q?HDFC_Bank=20Alert?=')).toBe('HDFC Bank Alert');
    expect(decodeMimeHeader('=?UTF-8?Q?Keep_Spaces?=')).toBe('Keep Spaces');
  });

  it('decodes base64url strings including UTF-8 currency symbols', () => {
    expect(decodeBase64Url(toBase64Url('INR ₹1,234.56 debited'))).toBe('INR ₹1,234.56 debited');
  });

  it('strips comments, scripts, styles, SVGs and decodes HTML entities', () => {
    const html = `
      <html>
        <head><style>.x{color:red}</style><title>Alert</title></head>
        <body>
          <!-- secret comment -->
          <script>alert("xss")</script>
          <svg><text>logo</text></svg>
          <div>Rs.&nbsp;1,500.00 &amp; &#8377;250 &#x2013; Swiggy</div>
          <p>Paid &quot;successfully&quot; &copy;</p>
        </body>
      </html>
    `;
    const text = stripHtmlToText(html);
    expect(text).not.toContain('color:red');
    expect(text).not.toContain('secret comment');
    expect(text).not.toContain('xss');
    expect(text).not.toContain('logo');
    expect(text).toContain('Rs. 1,500.00 & ₹250 – Swiggy');
    expect(text).toContain('Paid "successfully"');
  });

  it('prefers substantive plain text over HTML', () => {
    const result = extractEmailMessageText(
      {
        mimeType: 'multipart/alternative',
        parts: [
          {
            mimeType: 'text/plain',
            body: { data: toBase64Url('Your HDFC Bank account XX0662 was debited by Rs. 500.00.') },
          },
          {
            mimeType: 'text/html',
            body: { data: toBase64Url('<div>HTML fallback body content here</div>') },
          },
        ],
      },
      10_000,
    );
    expect(result).toBe('Your HDFC Bank account XX0662 was debited by Rs. 500.00.');
  });

  it('falls back to HTML when plain text is a stub or too short', () => {
    const stubResult = extractEmailMessageText(
      {
        mimeType: 'multipart/alternative',
        parts: [
          {
            mimeType: 'text/plain',
            body: { data: toBase64Url('Please view this email in your browser.') },
          },
          {
            mimeType: 'text/html',
            body: {
              data: toBase64Url(
                '<p>INR 2,500.00 spent on HDFC Pixel Play Credit Card at Amazon.</p>',
              ),
            },
          },
        ],
      },
      10_000,
    );
    expect(stubResult).toBe('INR 2,500.00 spent on HDFC Pixel Play Credit Card at Amazon.');

    const shortResult = extractEmailMessageText(
      {
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/plain', body: { data: toBase64Url('Alert') } },
          {
            mimeType: 'text/html',
            body: { data: toBase64Url('<p>Rs 999 debited from ICICI Bank account XX1111.</p>') },
          },
        ],
      },
      10_000,
    );
    expect(shortResult).toBe('Rs 999 debited from ICICI Bank account XX1111.');
  });

  it('skips attachments and oversized parts, decodes quoted-printable, strips tracking URLs and footer boilerplate', () => {
    const qpBody = [
      'Your account was debited by Rs.=20500.00 at Coffee Shop',
      'Track: https://click.example.com/abcdef1234567890123456789012345678901234567890',
      'Please do not reply to this auto-generated email.',
      'Extra footer noise that should be excluded.',
    ].join('\r\n');

    const result = extractEmailMessageText(
      {
        mimeType: 'multipart/mixed',
        parts: [
          {
            mimeType: 'text/plain',
            filename: 'statement.txt',
            body: { data: toBase64Url('Attachment content should be ignored.') },
          },
          {
            mimeType: 'text/plain',
            body: { size: 50_000, data: toBase64Url('Oversized part should be skipped.') },
          },
          {
            mimeType: 'text/plain',
            headers: [{ name: 'Content-Transfer-Encoding', value: 'quoted-printable' }],
            body: { data: toBase64Url(qpBody) },
          },
        ],
      },
      10_000,
    );

    expect(result).toContain('Your account was debited by Rs. 500.00 at Coffee Shop');
    expect(result).not.toContain('Attachment content');
    expect(result).not.toContain('Oversized part');
    expect(result).not.toContain('https://click.example.com');
    expect(result).not.toContain('Extra footer noise');
  });

  it('returns empty string for undefined payload', () => {
    expect(extractEmailMessageText(undefined, 10_000)).toBe('');
  });
});
