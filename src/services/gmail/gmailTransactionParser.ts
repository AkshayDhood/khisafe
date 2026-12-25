import { sanitizeMerchantForPersistence } from '../../shared/utils/merchantSanitization';
import { parseDateInput, toLocalDateString } from '../../shared/utils/dates';
import type { PaymentMethod, PendingTransactionType } from '../../shared/types/domain';

export type GmailMaskedAccount = {
  lastFour: string;
  kind: 'bank' | 'card' | 'unknown';
};

export type ParsedGmailTransaction = {
  occurrence: number;
  type: PendingTransactionType;
  amountPaise: number;
  localDate: string;
  localTime: string | null;
  merchant: string | null;
  paymentMethod: PaymentMethod | null;
  referenceId: string | null;
  maskedAccount: string | null;
  maskedAccounts: GmailMaskedAccount[];
  institutionCode: string | null;
};

const INSTITUTIONS = [
  {
    code: 'SBI',
    names: ['State Bank of India', 'SBI Card', 'SBI'],
    domains: ['sbi.co.in', 'sbicard.com'],
  },
  { code: 'HDFC', names: ['HDFC Bank', 'HDFC'], domains: ['hdfcbank.com', 'hdfcbank.net'] },
  { code: 'ICICI', names: ['ICICI Bank', 'ICICI'], domains: ['icicibank.com'] },
  { code: 'AXIS', names: ['Axis Bank', 'Axis'], domains: ['axisbank.com'] },
  {
    code: 'KOTAK',
    names: ['Kotak Mahindra Bank', 'Kotak Bank', 'Kotak'],
    domains: ['kotak.com', 'kotakbank.com'],
  },
  {
    code: 'IDFC_FIRST',
    names: ['IDFC FIRST Bank', 'IDFC First'],
    domains: ['idfcfirstbank.com'],
  },
  { code: 'INDUSIND', names: ['IndusInd Bank', 'IndusInd'], domains: ['indusind.com'] },
  { code: 'YES', names: ['YES Bank', 'Yes Bank'], domains: ['yesbank.in'] },
  { code: 'FEDERAL', names: ['Federal Bank'], domains: ['federalbank.co.in'] },
  { code: 'PNB', names: ['Punjab National Bank', 'PNB'], domains: ['pnbindia.in'] },
  { code: 'BOB', names: ['Bank of Baroda', 'BOB'], domains: ['bankofbaroda.in'] },
  { code: 'CANARA', names: ['Canara Bank'], domains: ['canarabank.com'] },
  {
    code: 'UNION',
    names: ['Union Bank of India', 'Union Bank'],
    domains: ['unionbankofindia.co.in'],
  },
  { code: 'RBL', names: ['RBL Bank'], domains: ['rblbank.com'] },
  { code: 'AU', names: ['AU Small Finance Bank', 'AU Bank'], domains: ['aubank.in'] },
  { code: 'AMEX', names: ['American Express', 'Amex'], domains: ['americanexpress.com'] },
  {
    code: 'SCB',
    names: ['Standard Chartered Bank', 'Standard Chartered'],
    domains: ['sc.com'],
  },
  { code: 'HSBC', names: ['HSBC Bank', 'HSBC'], domains: ['hsbc.co.in'] },
  { code: 'ONECARD', names: ['OneCard'], domains: ['getonecard.app'] },
  { code: 'SLICE', names: ['Slice'], domains: ['sliceit.com'] },
  { code: 'UNI', names: ['Uni Cards', 'Uni Card'], domains: ['uni.cards'] },
  { code: 'JUPITER', names: ['Jupiter Money', 'Jupiter'], domains: ['jupiter.money'] },
  { code: 'SCAPIA', names: ['Scapia'], domains: ['scapia.com'] },
  { code: 'KIWI', names: ['Kiwi'], domains: ['gokiwi.in'] },
  { code: 'NIYO', names: ['Niyo'], domains: ['goniyo.com'] },
  { code: 'CRED', names: ['CRED'], domains: ['cred.club'] },
  {
    code: 'BAJAJ',
    names: ['Bajaj Finserv', 'Bajaj Finance'],
    domains: ['bajajfinserv.in', 'bajajfinance.com'],
  },
  { code: 'TATA', names: ['Tata Neu', 'Tata Capital'], domains: ['tatadigital.com'] },
] as const;

const CURRENCY_AMOUNT_PATTERN =
  /(?:₹|\bINR\b|\bRs\.?)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)(?![\d.,])/gi;
const BALANCE_CLAUSE_PATTERN =
  /\b(?:available|avl\.?|closing|opening|current|ledger|total|minimum|min\.?)\s+(?:bal(?:ance)?|due|limit)\b[^.;,\n]{0,40}?(?:₹|\bINR\b|\bRs\.?)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?/gi;
const ACTION_PATTERN =
  /\b(?:debited|credited|spent|purchase|purchased|payment|paid|transaction|txn|withdrawn|withdrawal|deposited|received|refund|refunded|reversal|reversed|transferred|transfer|neft|imps|rtgs|sent|deducted|charged)\b/i;
const FAILURE_PATTERN =
  /\b(?:failed|declined|unsuccessful|not successful|rejected|cancelled|canceled|pending|in process|processing)\b/i;
const SECURITY_DISCLAIMER_PATTERN =
  /\b(?:if\s+(?:you\s+)?(?:have\s+)?not\s+(?:initiated|done|made|authorized|authorised)|did\s+not\s+(?:initiate|make|authorize|authorise)|not\s+done\s+by\s+you|unauthorized\s+transaction|unauthorised\s+transaction)\b[^.\n]*/gi;
const COMPLETED_TRANSACTION_PATTERN =
  /\b(?:debited|credited|spent|purchase(?:d)?|charged|withdrawn|deposited|received|refund(?:ed)?|reversal|reversed|completed|successfully|payment\s+successful|transaction\s+successful)\b/i;
const NON_TRANSACTION_SUBJECT_PATTERN =
  /\b(?:offer|coupon|discount|promotion|promo|otp|one[- ]time password|verification code|monthly statement|e-statement|account statement|payment reminder|bill reminder|payment due|bill due|minimum due|total due)\b/i;
const OTP_PATTERN = /\b(?:otp|one[- ]time password|verification code)\b/i;
const BALANCE_PATTERN = /\b(?:available balance|account balance|balance alert)\b/i;
const REFUND_PATTERN = /\b(?:refund(?:ed)?|reversal|reversed|chargeback)\b/i;
const REFUND_COMPLETION_PATTERN =
  /\b(?:refund|reversal|chargeback)\b.{0,30}\b(?:processed|completed|successful|reversed)\b/i;
const CARD_PAYMENT_PATTERN =
  /\b(?:credit\s+card\s+(?:bill|payment|due)|payment\s+(?:for|towards|to|of)\s+(?:your\s+)?credit\s+card|paid\s+(?:your\s+)?credit\s+card)\b/i;
const CARD_PAYMENT_COMPLETION_PATTERN =
  /\b(?:paid|made|debited|charged|completed|processed|successful|received|settled)\b/i;
const TRANSFER_PATTERN = /\b(?:transferred|transfer|neft|imps|rtgs)\b/i;
const CREDIT_PATTERN = /\b(?:credited|deposited|received)\b/i;
const DEBIT_PATTERN =
  /\b(?:debited|spent|purchase|purchased|paid|withdrawn|withdrawal|deducted|charged)\b/i;
const DATE_PATTERN =
  /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}[- ](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[- ]\d{2,4})\b/i;
const TIME_PATTERN = /\b(?:at|time)?\s*(\d{1,2}):([0-5]\d)\s*(am|pm)?\b/i;
const REFERENCE_PATTERN =
  /\b(?:UTR|RRN|(?:transaction\s+)?reference(?:\s*(?:number|no\.?))?|ref(?:\s*(?:number|no\.?))?|txn(?:\s*(?:id|number|no\.?))|transaction\s*(?:id|number|no\.?))\s*[:#=-]?\s*([A-Z0-9-]{4,30})\b/i;
const MASKED_CARD_PATTERN =
  /\b(?:credit\s+)?card\b.{0,30}?(?:ending(?:\s+in)?\s+|no\.?\s*)?(?:[xX*•-]{1,12})?(\d{4})\b/gi;
const MASKED_BANK_PATTERN =
  /\b(?:account|a\/c|acct|ac)\b.{0,30}?(?:ending(?:\s+in)?\s+|no\.?\s*)?(?:[xX*•-]{1,12})?(\d{4})\b/gi;
const ENDING_PATTERN = /\bending(?:\s+in)?\s*(\d{4})\b/gi;

export function identifyGmailInstitution(sender: string): string | null {
  const trimmed = sender.trim();
  if (!trimmed) return null;
  const angleMatch = /<([^<>]+)>\s*$/.exec(trimmed);
  const candidateAddress = (angleMatch ? angleMatch[1] : trimmed).trim();
  const addressMatch = /^([A-Z0-9._%+-]+)@([A-Z0-9.-]+\.[A-Z]{2,})$/i.exec(candidateAddress);
  if (!addressMatch) return null;
  const domain = addressMatch[2].toLowerCase();
  for (const institution of INSTITUTIONS) {
    if (
      institution.domains.some(
        (knownDomain) => domain === knownDomain || domain.endsWith(`.${knownDomain}`),
      )
    ) {
      return institution.code;
    }
  }
  return null;
}

export function isLikelyGmailTransactionEmail(sender: string, subject: string, body = ''): boolean {
  const senderInstitution = identifyGmailInstitution(sender);
  if (!senderInstitution || NON_TRANSACTION_SUBJECT_PATTERN.test(subject)) return false;
  if (OTP_PATTERN.test(subject)) return false;
  if (body) {
    if (OTP_PATTERN.test(body) && !COMPLETED_TRANSACTION_PATTERN.test(body)) return false;
    if (BALANCE_PATTERN.test(body) && !COMPLETED_TRANSACTION_PATTERN.test(body)) {
      return false;
    }
    return COMPLETED_TRANSACTION_PATTERN.test(body) || ACTION_PATTERN.test(body);
  }
  return /\b(?:transaction|txn|debit(?:ed)?|credit(?:ed)?|payment|paid|purchase|spent|spend|withdrawn|withdrawal|refund|reversal|transfer|alert|instaalert|instant\s*alert|e-?alert|usage|sent|received|money|notification|update|upi|neft|imps|rtgs|a\/c|account|card)\b/i.test(
    subject,
  );
}

export function parseGmailTransactions(
  text: string,
  receivedAt: number,
  institutionCode: string | null,
): ParsedGmailTransaction[] {
  const normalized = text
    .replace(/\u00a0/g, ' ')
    .replace(/\r/g, '\n')
    .replace(
      /\b(Rs|No|Ref|Dr|Cr|Amt|Avl|Bal)\.\s+|([.!?])\s+/gi,
      (_match, abbr: string | undefined, punct: string | undefined) =>
        abbr ? `${abbr}. ` : `${punct}\n`,
    )
    .split(/\n+/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const parsed: ParsedGmailTransaction[] = [];

  for (let index = 0; index < normalized.length; index += 1) {
    const line = normalized[index];
    const lineWithoutBalances = line.replace(BALANCE_CLAUSE_PATTERN, ' ');
    if (
      /\b(?:available|closing|opening|current|minimum|total)\s+balance\b|\bcredit\s+limit\b/i.test(
        line,
      ) &&
      !ACTION_PATTERN.test(lineWithoutBalances)
    ) {
      continue;
    }
    const amounts = findAmounts(lineWithoutBalances);
    if (amounts.length !== 1) continue;

    const context = normalized
      .slice(Math.max(0, index - 1), Math.min(normalized.length, index + 2))
      .join(' ');
    const contextWithoutDisclaimers = context.replace(SECURITY_DISCLAIMER_PATTERN, ' ');
    if (!ACTION_PATTERN.test(contextWithoutDisclaimers) || FAILURE_PATTERN.test(contextWithoutDisclaimers)) {
      continue;
    }
    const type = resolveTransactionType(contextWithoutDisclaimers);
    if (!type) continue;

    const amountPaise = toPaise(amounts[0]);
    if (amountPaise === null) continue;

    const localDate = extractLocalDate(normalized, index, receivedAt);
    if (!localDate) continue;
    const localTime = extractLocalTime(context);
    const maskedAccounts = extractMaskedAccounts(context);
    const merchant = sanitizeMerchantForPersistence(extractMerchant(context));
    const referenceId = extractReference(normalized, index);
    const method = resolvePaymentMethod(context, type);

    parsed.push({
      occurrence: parsed.length,
      type,
      amountPaise,
      localDate,
      localTime,
      merchant,
      paymentMethod: method,
      referenceId,
      maskedAccount: maskedAccounts[0] ? `XXXX${maskedAccounts[0].lastFour}` : null,
      maskedAccounts,
      institutionCode,
    });
  }

  return parsed;
}

function findAmounts(line: string): string[] {
  return [...line.matchAll(CURRENCY_AMOUNT_PATTERN)]
    .map((match) => match[1])
    .filter(isValidAmountGrouping);
}

function isValidAmountGrouping(value: string): boolean {
  const whole = value.split('.')[0];
  if (!whole.includes(',')) return true;
  return /^\d{1,3}(?:,\d{3})+$/.test(whole) || /^\d{1,2}(?:,\d{2})+,\d{3}$/.test(whole);
}

function toPaise(value: string): number | null {
  const normalized = value.replace(/,/g, '');
  const [whole, fraction = ''] = normalized.split('.');
  if (!/^\d+$/.test(whole) || !/^\d{0,2}$/.test(fraction)) return null;
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}

function resolveTransactionType(context: string): PendingTransactionType | null {
  if (REFUND_PATTERN.test(context)) {
    return CREDIT_PATTERN.test(context) || REFUND_COMPLETION_PATTERN.test(context)
      ? 'refund'
      : null;
  }
  if (CARD_PAYMENT_PATTERN.test(context)) {
    return CARD_PAYMENT_COMPLETION_PATTERN.test(context) ? 'credit_card_payment' : null;
  }
  if (TRANSFER_PATTERN.test(context) && extractMaskedAccounts(context).length >= 2) {
    return 'transfer';
  }
  if (CREDIT_PATTERN.test(context) && !DEBIT_PATTERN.test(context)) return 'income';
  if (DEBIT_PATTERN.test(context) && !CREDIT_PATTERN.test(context)) return 'expense';
  return null;
}

function resolvePaymentMethod(context: string, type: PendingTransactionType): PaymentMethod | null {
  if (type === 'transfer' || type === 'credit_card_payment') return null;
  if (/\bcredit\s+card\b/i.test(context)) return 'credit_card';
  if (/\bdebit\s+card\b/i.test(context)) return 'debit_card';
  if (/\bUPI\b/i.test(context)) return 'upi';
  if (/\b(?:NEFT|IMPS|RTGS|bank\s+transfer)\b/i.test(context)) return 'bank_transfer';
  if (/\bcash\b/i.test(context)) return 'cash';
  return null;
}

function extractLocalDate(lines: string[], amountLine: number, receivedAt: number): string | null {
  const offsets = [0, -1, 1, -2, 2, -3, 3];
  for (const offset of offsets) {
    const line = lines[amountLine + offset];
    if (!line) continue;
    const match = DATE_PATTERN.exec(line);
    if (!match) continue;
    try {
      const date = parseDateInput(match[0]);
      return date <= toLocalDateString() ? date : null;
    } catch {
      return null;
    }
  }
  const receivedDate = toLocalDateString(new Date(receivedAt));
  return receivedDate <= toLocalDateString() ? receivedDate : null;
}

function extractLocalTime(context: string): string | null {
  const match = TIME_PATTERN.exec(context);
  if (!match) return null;
  let hours = Number(match[1]);
  const meridiem = match[3]?.toLowerCase();
  if (meridiem === 'pm' && hours < 12) hours += 12;
  if (meridiem === 'am' && hours === 12) hours = 0;
  if (hours > 23) return null;
  return `${String(hours).padStart(2, '0')}:${match[2]}:00`;
}

function extractMaskedAccounts(context: string): GmailMaskedAccount[] {
  const result: GmailMaskedAccount[] = [];
  for (const match of context.matchAll(MASKED_CARD_PATTERN)) {
    result.push({ lastFour: match[1], kind: 'card' });
  }
  for (const match of context.matchAll(MASKED_BANK_PATTERN)) {
    result.push({ lastFour: match[1], kind: 'bank' });
  }
  for (const match of context.matchAll(ENDING_PATTERN)) {
    const prefix = context.slice(Math.max(0, match.index - 35), match.index).toLowerCase();
    const kind = /\b(?:credit\s+)?card\b/.test(prefix)
      ? 'card'
      : /\b(?:account|a\/c|acct|ac)\b/.test(prefix)
        ? 'bank'
        : 'unknown';
    result.push({ lastFour: match[1], kind });
  }
  return result.filter(
    (account, index) =>
      result.findIndex(
        (candidate) => candidate.lastFour === account.lastFour && candidate.kind === account.kind,
      ) === index,
  );
}

function extractReference(lines: string[], amountLine: number): string | null {
  const candidates = [0, -1, 1, -2, 2, -3, 3]
    .map((offset) => {
      const line = lines[amountLine + offset];
      const value = line ? (REFERENCE_PATTERN.exec(line)?.[1] ?? null) : null;
      return value ? { distance: Math.abs(offset), value } : null;
    })
    .filter((candidate): candidate is { distance: number; value: string } => candidate !== null);
  if (candidates.length === 0) return null;
  const closestDistance = Math.min(...candidates.map((candidate) => candidate.distance));
  const closestValues = new Set(
    candidates
      .filter((candidate) => candidate.distance === closestDistance)
      .map((candidate) => candidate.value.toUpperCase()),
  );
  return closestValues.size === 1 ? [...closestValues][0] : null;
}

function extractMerchant(context: string): string | null {
  const vpaNameMatch = /\btowards\s+VPA\s+[^\s(]+\s*\(([^)]{2,60})\)/i.exec(context);
  if (vpaNameMatch?.[1]?.trim()) return vpaNameMatch[1].trim();
  const match =
    /\b(?:merchant(?:\s+name)?\s*[:=-]\s*|purchase\s+at\s+|at\s+)([A-Za-z][A-Za-z0-9&.' -]{1,40}?)(?=\s+(?:on|using|from|ref(?:erence)?|txn|upi|via|date|amount|account|card|utr|rrn)\b|[,;]|\s{2,}|$)/i.exec(
      context,
    );
  return match?.[1]?.trim() ?? null;
}
