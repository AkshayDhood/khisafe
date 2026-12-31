import { sanitizeMerchantForPersistence } from '../../shared/utils/merchantSanitization';
import { parseDateInput, toLocalDateString } from '../../shared/utils/dates';
import type { PaymentMethod, PendingTransactionType } from '../../shared/types/domain';
import { identifyGmailSender } from './gmailBankRegistry';

export const GMAIL_PARSER_VERSION = 1;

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
  cardProductHint?: string | null;
  templateId?: string;
  confidence?: number;
};

export type GmailConfidenceInput = {
  amountPaise: number;
  type: PendingTransactionType | null;
  hasExplicitDate: boolean;
  usedStructuredTemplate: boolean;
  referenceId: string | null;
  merchant: string | null;
  maskedAccount: string | null;
  hasBalanceOnlyWarning?: boolean;
};

/**
 * Pure deterministic Gmail parsing confidence score (integer 0–100).
 * Separate from account-matching confidence; does not award points merely for a known sender.
 */
export function calculateGmailTransactionConfidence(input: GmailConfidenceInput): number {
  const hasValidBase =
    Number.isSafeInteger(input.amountPaise) && input.amountPaise > 0 && input.type !== null;
  let score = hasValidBase ? 40 : 0;
  if (hasValidBase) {
    if (input.hasExplicitDate) score += 15;
    if (input.usedStructuredTemplate) score += 10;
    if (input.referenceId?.trim()) score += 15;
    if (input.merchant?.trim()) score += 8;
    if (input.maskedAccount?.trim()) score += 7;
  }
  if (input.hasBalanceOnlyWarning) score -= 8;
  return Math.max(0, Math.min(100, Math.round(score)));
}

const CURRENCY_AMOUNT_PATTERN =
  /(?:₹|\bINR\b|\bRs\.?)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)(?![\d.,])/gi;
const BALANCE_CLAUSE_PATTERN =
  /\b(?:available|avl\.?|closing|opening|current|ledger|total|minimum|min\.?|remaining)\s+(?:credit\s+)?(?:bal(?:ance)?|due|limit)\b[^.;,\n]{0,45}?(?:₹|\bINR\b|\bRs\.?)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?/gi;
const ACTION_PATTERN =
  /\b(?:debited|debit|credited|credit|spent|spend|purchase|purchased|payment|paid|transaction|txn|withdrawn|withdrawal|deposited|deposit|received|refund|refunded|reversal|reversed|transferred|transfer|neft|imps|rtgs|sent|deducted|charged|charge|fee|fees|emi|cheque|interest|used\s+for\s+a\s+transaction|noticed\s+a\s+transaction)\b/i;
const FAILURE_PATTERN =
  /\b(?:failed|declined|unsuccessful|not\s+successful|rejected|cancelled|canceled|could\s+not\s+be\s+processed|was\s+not\s+processed|pending\s+approval|in\s+process)\b/i;
const SECURITY_DISCLAIMER_PATTERN =
  /\b(?:if\s+(?:you\s+)?(?:have\s+)?not\s+(?:initiated|done|made|authorized|authorised)|did\s+not\s+(?:initiate|make|authorize|authorise)|not\s+done\s+by\s+you|unauthorized\s+transaction|unauthorised\s+transaction|in\s+case\s+you\s+have\s+not|for\s+any\s+(?:failed|declined|disputed|cancelled|canceled|pending)|please\s+call|report\s+(?:it|this|fraud))\b[^.\n]*/gi;
const COMPLETED_TRANSACTION_PATTERN =
  /\b(?:debited|credited|spent|purchase(?:d)?|charged|withdrawn|deposited|received|refund(?:ed)?|reversal|reversed|completed|successfully|payment\s+successful|transaction\s+successful|has\s+been\s+used\s+for|noticed\s+a\s+transaction|thank\s+you\s+for\s+using|towards\s+vpa|emi\s+(?:debit|charge|conversion|converted))\b/i;
const NON_TRANSACTION_SUBJECT_PATTERN =
  /\b(?:offer|offers|coupon|discount|promotion|promo|marketing|cashback\s+offer|pre[- ]?approved|loan\s+offer|upgrade\s+your\s+(?:credit\s+)?card|apply\s+now|otp|one[- ]time\s+password|verification\s+code|login\s+alert|new\s+login|security\s+alert|password\s+(?:changed|reset)|kyc\s+(?:reminder|update|pending|expired)|monthly\s+statement|e-?statement|account\s+statement|credit\s+card\s+statement|payment\s+reminder|bill\s+reminder|payment\s+due|bill\s+due|minimum\s+due|total\s+due|webinar|survey|feedback)\b/i;
const OTP_PATTERN = /\b(?:otp|one[- ]time\s+password|verification\s+code)\b/i;
const BALANCE_ONLY_PATTERN = /\b(?:available\s+balance|account\s+balance|balance\s+alert)\b/i;
const SUBJECT_TRANSACTION_HINT_PATTERN =
  /\b(?:transaction|txn|debit(?:ed)?|credit(?:ed)?|payment|paid|purchase|spent|spend|withdrawn|withdrawal|deposit(?:ed)?|refund|reversal|transfer|instaalert|instant\s*alert|e-?alert|usage|used|sent|received|money|upi|neft|imps|rtgs|a\/c|emi|charge(?:d)?|fees?|interest|cheque|inr|rs\.?|₹|pixel\s+play|coral|(?:credit|debit|card|account|bank)\s+alert|card\s+(?:used|usage|transaction|spend)|account\s+(?:debit|credit|transaction|activity|update))\b/i;

const REFUND_PATTERN = /\b(?:refund(?:ed)?|reversal|reversed|chargeback)\b/i;
const REFUND_COMPLETION_PATTERN =
  /\b(?:refund|reversal|chargeback)\b.{0,35}\b(?:processed|completed|successful|reversed|credited|initiated)\b/i;
const CARD_PAYMENT_PATTERN =
  /\b(?:credit\s+card\s+(?:bill|payment|due)|payment\s+(?:of\s+(?:₹|\binr\b|\brs\.?)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?\s+)?(?:received\s+)?(?:for|towards|to|of|against)\s+(?:your\s+)?(?:[\w\s]{0,25})?credit\s+card|paid\s+(?:your\s+)?credit\s+card|bill\s+payment\s+received)\b/i;
const CARD_PAYMENT_COMPLETION_PATTERN =
  /\b(?:paid|made|debited|charged|completed|processed|successful|received|settled|credited)\b/i;
const CARD_USAGE_EXPENSE_PATTERN =
  /\b(?:thank\s+you\s+for\s+using\s+your\s+[\w\s]{0,35}?(?:credit\s+|debit\s+)?card|noticed\s+a\s+transaction\s+of|has\s+been\s+used\s+for\s+a\s+transaction|used\s+at|transaction\s+of\s+(?:₹|\binr\b|\brs\.?))\b/i;
const TRANSFER_PATTERN = /\b(?:transferred|transfer|neft|imps|rtgs)\b/i;
const CREDIT_PATTERN = /\b(?:credited|credit\s+of|deposited|received|interest\s+credit(?:ed)?)\b/i;
const DEBIT_PATTERN =
  /\b(?:debited|debit\s+of|spent|purchase|purchased|paid|withdrawn|withdrawal|deducted|charged|charge|fee|fees|emi\s+debit|emi\s+charge|amount\s+deducted|payment\s+successful)\b/i;
const DATE_PATTERN =
  /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}[- ](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[- ]\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{2,4})\b/i;
const TIME_PATTERN = /\b(?:at|time)?\s*(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\s*(am|pm)?\b/i;
const REFERENCE_PATTERN =
  /\b(?:UPI\s+(?:transaction\s+)?reference(?:\s*(?:number|no\.?))?|UTR|RRN|auth(?:orization|orisation)?(?:\s*(?:code|id|number|no\.?))?|approval\s*code|(?:transaction\s+)?reference(?:\s*(?:number|no\.?))?|ref(?:\s*(?:number|no\.?))?|txn(?:\s*(?:id|number|no\.?))|transaction\s*(?:id|number|no\.?))\s*\.?\s*(?:[:#=-]|\bis\b|\bwas\b)?\s*((?=[A-Z0-9-]*\d)[A-Z0-9-]{4,30})\b/i;
const MASKED_CARD_PATTERN =
  /\b(?:credit\s+|debit\s+)?card\b(?:\s+(?:ending(?:\s+(?:with|in))?|last\s+(?:4|four)(?:\s+digits)?|no\.?|number|#|:|is)){0,2}[^.\n₹0-9]{0,20}?(?:(?:[xX*•.-]{1,12}\s*)|(?:ending(?:\s+(?:with|in))?|last\s+(?:4|four)(?:\s+digits)?|no\.?|number|#|:)\s*)(\d{4})(?!\d)/gi;
const MASKED_BANK_PATTERN =
  /\b(?:(?:savings?|current|salary|bank)\s+)?(?:account|a\/c|acct|ac)\b(?:\s+(?:ending(?:\s+(?:with|in))?|last\s+(?:4|four)(?:\s+digits)?|no\.?|number|#|:|is)){0,2}[^.\n₹0-9]{0,20}?(?:(?:[xX*•.-]{1,12}\s*)|(?:ending(?:\s+(?:with|in))?|last\s+(?:4|four)(?:\s+digits)?|no\.?|number|#|:)\s*)(\d{4})(?!\d)/gi;
const ENDING_PATTERN =
  /\b(?:ending(?:\s+(?:with|in))?|last\s+(?:4|four)(?:\s+digits)?)\s*:?\s*(?:[xX*•.-]{1,12}\s*)?(\d{4})(?!\d)/gi;

// Confirmed bank-specific templates (run first for maximum precision)
const HDFC_UPI_DEBIT_TEMPLATE =
  /(?:₹|\bINR\b|\bRs\.?)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s+is\s+debited\s+from\s+your\s+(?:hdfc\s+bank\s+)?account\s+ending(?:\s+(?:with|in))?\s+(?:[xX*•-]{1,12}\s*)?(\d{4})\s+towards\s+VPA\s+([^\s(]+)(?:\s*\(([^)]{2,80})\))?\s+on\s+(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})(?:\s+at\s+(\d{1,2}:[0-5]\d(?::[0-5]\d)?\s*(?:am|pm)?))?/i;

const HDFC_PIXEL_PLAY_CARD_TEMPLATE =
  /thank\s+you\s+for\s+using\s+your\s+hdfc\s+bank\s+([A-Za-z0-9 ]{2,30}?)\s+credit\s+card\s+ending(?:\s+(?:with|in))?\s+(?:[xX*•-]{1,12}\s*)?(\d{4})[.\s\S]{0,120}?noticed\s+a\s+transaction\s+of\s+(?:₹|\bINR\b|\bRs\.?)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s+at\s+([^\s,;\n]+(?:\s+[A-Za-z0-9&.'-]+){0,4}?)\s+on\s+(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})(?:\s+at\s+(\d{1,2}:[0-5]\d(?::[0-5]\d)?\s*(?:am|pm)?))?/i;

const ICICI_CREDIT_CARD_TEMPLATE =
  /icici\s+bank\s+credit\s+card\s+(?:[xX*•-]{1,12}\s*)?(\d{4})\s+has\s+been\s+used\s+for\s+a\s+transaction\s+of\s+(?:₹|\bINR\b|\bRs\.?)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s+on\s+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{2,4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\s+at\s+(\d{1,2}:[0-5]\d(?::[0-5]\d)?\s*(?:am|pm)?)/i;

export function identifyGmailInstitution(sender: string): string | null {
  return identifyGmailSender(sender)?.institutionCode ?? null;
}

function hasIndependentTransactionSubjectHint(subject: string): boolean {
  const withoutNonTransactionPhrases = subject.replace(
    new RegExp(NON_TRANSACTION_SUBJECT_PATTERN.source, 'gi'),
    ' ',
  );
  return SUBJECT_TRANSACTION_HINT_PATTERN.test(withoutNonTransactionPhrases);
}

export function isConfirmedNonTransactionGmailEmail(
  sender: string,
  subject: string,
  body = '',
): boolean {
  const senderInfo = identifyGmailSender(sender);
  if (!senderInfo) return true;
  if (senderInfo.isPromotionalHint) return true;
  const hasTransactionSubjectHint = hasIndependentTransactionSubjectHint(subject);
  if (NON_TRANSACTION_SUBJECT_PATTERN.test(subject) && !hasTransactionSubjectHint) return true;
  if (OTP_PATTERN.test(subject) && !hasTransactionSubjectHint) return true;
  if (body) {
    const bodyWithoutDisclaimers = body.replace(SECURITY_DISCLAIMER_PATTERN, ' ');
    if (
      OTP_PATTERN.test(bodyWithoutDisclaimers) &&
      !COMPLETED_TRANSACTION_PATTERN.test(bodyWithoutDisclaimers)
    ) {
      return true;
    }
    if (
      BALANCE_ONLY_PATTERN.test(bodyWithoutDisclaimers) &&
      !COMPLETED_TRANSACTION_PATTERN.test(bodyWithoutDisclaimers)
    ) {
      return true;
    }
  }
  return false;
}

export function isLikelyGmailTransactionEmail(sender: string, subject: string, body = ''): boolean {
  const senderInfo = identifyGmailSender(sender);
  if (!senderInfo) return false;
  if (senderInfo.isPromotionalHint) return false;
  const hasTransactionSubjectHint = hasIndependentTransactionSubjectHint(subject);
  if (NON_TRANSACTION_SUBJECT_PATTERN.test(subject) && !hasTransactionSubjectHint) return false;
  if (OTP_PATTERN.test(subject) && !hasTransactionSubjectHint) return false;

  if (body) {
    const bodyWithoutDisclaimers = body.replace(SECURITY_DISCLAIMER_PATTERN, ' ');
    if (
      OTP_PATTERN.test(bodyWithoutDisclaimers) &&
      !COMPLETED_TRANSACTION_PATTERN.test(bodyWithoutDisclaimers)
    ) {
      return false;
    }
    if (
      BALANCE_ONLY_PATTERN.test(bodyWithoutDisclaimers) &&
      !COMPLETED_TRANSACTION_PATTERN.test(bodyWithoutDisclaimers)
    ) {
      return false;
    }
    return (
      COMPLETED_TRANSACTION_PATTERN.test(bodyWithoutDisclaimers) ||
      ACTION_PATTERN.test(bodyWithoutDisclaimers)
    );
  }

  return SUBJECT_TRANSACTION_HINT_PATTERN.test(subject);
}

export function parseGmailTransactions(
  text: string,
  receivedAt: number,
  institutionCode: string | null,
): ParsedGmailTransaction[] {
  const compactText = text.replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');

  // 1. Try bank-specific confirmed templates first for high-accuracy extraction.
  const bankSpecific = parseBankSpecificTemplates(compactText, receivedAt, institutionCode);
  if (bankSpecific.length > 0) {
    return bankSpecific;
  }

  // 2. Fallback to general line-based transaction parser.
  return parseGenericTransactions(compactText, receivedAt, institutionCode);
}

function parseBankSpecificTemplates(
  text: string,
  receivedAt: number,
  institutionCode: string | null,
): ParsedGmailTransaction[] {
  const normalizedCode = institutionCode?.trim().toUpperCase() ?? null;
  const flat = text.replace(/\s+/g, ' ').trim();

  if (normalizedCode === 'HDFC' || normalizedCode === null) {
    const upiMatch = HDFC_UPI_DEBIT_TEMPLATE.exec(flat);
    if (upiMatch) {
      const amountPaise = toPaise(upiMatch[1]);
      const parsedDate = parseFlexibleDate(upiMatch[5], receivedAt);
      if (amountPaise !== null && parsedDate) {
        const refMatch = REFERENCE_PATTERN.exec(flat);
        const referenceId = refMatch?.[1]?.toUpperCase() ?? null;
        const rawBeneficiary = upiMatch[4]?.trim() ?? '';
        const merchant =
          sanitizeMerchantForPersistence(rawBeneficiary || 'VPA', referenceId, {
            allowVpaMerchant: true,
          }) ?? 'VPA';
        const lastFour = upiMatch[2];
        const maskedAccount = `XXXX${lastFour}`;
        return [
          {
            occurrence: 0,
            type: 'expense',
            amountPaise,
            localDate: parsedDate.date,
            localTime: upiMatch[6] ? parseTimeString(upiMatch[6]) : null,
            merchant,
            paymentMethod: 'upi',
            referenceId,
            maskedAccount,
            maskedAccounts: [{ lastFour, kind: 'bank' }],
            institutionCode: 'HDFC',
            templateId: 'hdfc_upi_debit',
            confidence: calculateGmailTransactionConfidence({
              amountPaise,
              type: 'expense',
              hasExplicitDate: parsedDate.isExplicit,
              usedStructuredTemplate: true,
              referenceId,
              merchant,
              maskedAccount,
            }),
          },
        ];
      }
    }

    const pixelMatch = HDFC_PIXEL_PLAY_CARD_TEMPLATE.exec(flat);
    if (pixelMatch) {
      const cardProduct = pixelMatch[1].trim();
      const lastFour = pixelMatch[2];
      const amountPaise = toPaise(pixelMatch[3]);
      const rawMerchant = pixelMatch[4].trim().replace(/[.,;]+$/, '');
      const parsedDate = parseFlexibleDate(pixelMatch[5], receivedAt);
      if (amountPaise !== null && parsedDate) {
        const refMatch = REFERENCE_PATTERN.exec(flat);
        const referenceId = refMatch?.[1]?.toUpperCase() ?? null;
        const merchant = sanitizeMerchantForPersistence(rawMerchant, referenceId, {
          allowVpaMerchant: true,
        });
        const maskedAccount = `XXXX${lastFour}`;
        return [
          {
            occurrence: 0,
            type: 'expense',
            amountPaise,
            localDate: parsedDate.date,
            localTime: pixelMatch[6] ? parseTimeString(pixelMatch[6]) : null,
            merchant,
            paymentMethod: 'credit_card',
            referenceId,
            maskedAccount,
            maskedAccounts: [{ lastFour, kind: 'card' }],
            institutionCode: 'HDFC',
            cardProductHint: cardProduct,
            templateId: 'hdfc_credit_card_notice',
            confidence: calculateGmailTransactionConfidence({
              amountPaise,
              type: 'expense',
              hasExplicitDate: parsedDate.isExplicit,
              usedStructuredTemplate: true,
              referenceId,
              merchant,
              maskedAccount,
            }),
          },
        ];
      }
    }
  }

  if (normalizedCode === 'ICICI' || normalizedCode === null) {
    const iciciCardMatch = ICICI_CREDIT_CARD_TEMPLATE.exec(flat);
    if (iciciCardMatch) {
      const lastFour = iciciCardMatch[1];
      const amountPaise = toPaise(iciciCardMatch[2]);
      const parsedDate = parseFlexibleDate(iciciCardMatch[3], receivedAt);
      if (amountPaise !== null && parsedDate) {
        const refMatch = REFERENCE_PATTERN.exec(flat);
        const referenceId = refMatch?.[1]?.toUpperCase() ?? null;
        const infoMatch = /\bInfo\s*:\s*([^.\n]{2,60})/i.exec(text);
        const merchant = sanitizeMerchantForPersistence(infoMatch?.[1]?.trim(), referenceId, {
          allowVpaMerchant: true,
        });
        const maskedAccount = `XXXX${lastFour}`;
        return [
          {
            occurrence: 0,
            type: 'expense',
            amountPaise,
            localDate: parsedDate.date,
            localTime: parseTimeString(iciciCardMatch[4]),
            merchant,
            paymentMethod: 'credit_card',
            referenceId,
            maskedAccount,
            maskedAccounts: [{ lastFour, kind: 'card' }],
            institutionCode: 'ICICI',
            templateId: 'icici_credit_card_usage',
            confidence: calculateGmailTransactionConfidence({
              amountPaise,
              type: 'expense',
              hasExplicitDate: parsedDate.isExplicit,
              usedStructuredTemplate: true,
              referenceId,
              merchant,
              maskedAccount,
            }),
          },
        ];
      }
    }
  }

  return [];
}

function parseGenericTransactions(
  text: string,
  receivedAt: number,
  institutionCode: string | null,
): ParsedGmailTransaction[] {
  const normalized = text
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
      /\b(?:available|closing|opening|current|minimum|total)\s+(?:credit\s+)?(?:balance|limit|due)\b/i.test(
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
    if (
      !ACTION_PATTERN.test(contextWithoutDisclaimers) ||
      FAILURE_PATTERN.test(contextWithoutDisclaimers)
    ) {
      continue;
    }
    const type = resolveTransactionType(contextWithoutDisclaimers);
    if (!type) continue;

    const amountPaise = toPaise(amounts[0]);
    if (amountPaise === null) continue;

    const parsedDate = extractLocalDate(normalized, index, receivedAt);
    if (!parsedDate) continue;
    const localTime = extractLocalTime(context);
    const localMaskedAccounts = extractMaskedAccounts(context);
    const maskedAccounts =
      localMaskedAccounts.length > 0 ? localMaskedAccounts : extractMaskedAccounts(text);
    const referenceId = extractReference(normalized, index);
    const merchant = sanitizeMerchantForPersistence(extractMerchant(context), referenceId, {
      allowVpaMerchant: true,
    });
    const method = resolvePaymentMethod(context, type);
    const maskedAccount = maskedAccounts[0] ? `XXXX${maskedAccounts[0].lastFour}` : null;
    // Penalize only balance-alert wording lacking clear completed-transaction evidence,
    // not ordinary transactions that also mention an account balance.
    const hasBalanceOnlyWarning =
      BALANCE_ONLY_PATTERN.test(contextWithoutDisclaimers) &&
      !COMPLETED_TRANSACTION_PATTERN.test(contextWithoutDisclaimers);

    parsed.push({
      occurrence: parsed.length,
      type,
      amountPaise,
      localDate: parsedDate.date,
      localTime,
      merchant,
      paymentMethod: method,
      referenceId,
      maskedAccount,
      maskedAccounts,
      institutionCode,
      templateId: 'generic',
      confidence: calculateGmailTransactionConfidence({
        amountPaise,
        type,
        hasExplicitDate: parsedDate.isExplicit,
        usedStructuredTemplate: false,
        referenceId,
        merchant,
        maskedAccount,
        hasBalanceOnlyWarning,
      }),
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
  if (CARD_USAGE_EXPENSE_PATTERN.test(context) && !CREDIT_PATTERN.test(context)) {
    return 'expense';
  }
  return null;
}

function resolvePaymentMethod(context: string, type: PendingTransactionType): PaymentMethod | null {
  if (type === 'transfer' || type === 'credit_card_payment') return null;
  if (/\bcredit\s+card\b/i.test(context)) return 'credit_card';
  if (/\bdebit\s+card\b/i.test(context)) return 'debit_card';
  if (/\bUPI\b/i.test(context)) return 'upi';
  if (/\b(?:NEFT|IMPS|RTGS|bank\s+transfer|cheque)\b/i.test(context)) return 'bank_transfer';
  if (/\bcash\b|\bATM\b/i.test(context)) return 'cash';
  return null;
}

function parseFlexibleDate(
  raw: string,
  receivedAt: number,
): { date: string; isExplicit: boolean } | null {
  const monthFirst = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2,4})$/.exec(raw.trim());
  const normalizedRaw = monthFirst ? `${monthFirst[2]} ${monthFirst[1]} ${monthFirst[3]}` : raw;
  try {
    const date = parseDateInput(normalizedRaw);
    return date <= toLocalDateString() ? { date, isExplicit: true } : null;
  } catch {
    const fallback = toLocalDateString(new Date(receivedAt));
    return fallback <= toLocalDateString() ? { date: fallback, isExplicit: false } : null;
  }
}

function extractLocalDate(
  lines: string[],
  amountLine: number,
  receivedAt: number,
): { date: string; isExplicit: boolean } | null {
  const offsets = [0, -1, 1, -2, 2, -3, 3];
  for (const offset of offsets) {
    const line = lines[amountLine + offset];
    if (!line) continue;
    const match = DATE_PATTERN.exec(line);
    if (!match) continue;
    const monthFirst = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2,4})$/.exec(match[0].trim());
    const candidate = monthFirst ? `${monthFirst[2]} ${monthFirst[1]} ${monthFirst[3]}` : match[0];
    try {
      const date = parseDateInput(candidate);
      return date <= toLocalDateString() ? { date, isExplicit: true } : null;
    } catch {
      return null;
    }
  }
  const receivedDate = toLocalDateString(new Date(receivedAt));
  return receivedDate <= toLocalDateString() ? { date: receivedDate, isExplicit: false } : null;
}

function parseTimeString(raw: string): string | null {
  const match = TIME_PATTERN.exec(raw);
  if (!match) return null;
  let hours = Number(match[1]);
  const meridiem = match[4]?.toLowerCase();
  if (meridiem === 'pm' && hours < 12) hours += 12;
  if (meridiem === 'am' && hours === 12) hours = 0;
  if (hours > 23) return null;
  const seconds = match[3] ?? '00';
  return `${String(hours).padStart(2, '0')}:${match[2]}:${seconds}`;
}

function extractLocalTime(context: string): string | null {
  return parseTimeString(context);
}

function extractMaskedAccounts(context: string): GmailMaskedAccount[] {
  const result: GmailMaskedAccount[] = [];
  for (const match of context.matchAll(MASKED_CARD_PATTERN)) {
    const isDebitCard = /\bdebit\s+card\b/i.test(match[0]);
    result.push({ lastFour: match[1], kind: isDebitCard ? 'bank' : 'card' });
  }
  for (const match of context.matchAll(MASKED_BANK_PATTERN)) {
    result.push({ lastFour: match[1], kind: 'bank' });
  }
  for (const match of context.matchAll(ENDING_PATTERN)) {
    const prefix = context.slice(Math.max(0, match.index - 45), match.index).toLowerCase();
    const kind = /\bdebit\s+card\b/.test(prefix)
      ? 'bank'
      : /\b(?:credit\s+)?card\b/.test(prefix)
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
  const infoMatch =
    /\bInfo\s*:\s*([A-Za-z0-9@._&' -]{2,50}?)(?=\s+(?:on|avl|available|if|ref)\b|[.,;\n]|$)/i.exec(
      context,
    );
  if (infoMatch?.[1]?.trim()) return infoMatch[1].trim();
  const match =
    /\b(?:merchant(?:\s+name)?\s*[:=-]\s*|purchase\s+at\s+|trf\s+to\s+|at\s+)([A-Za-z0-9][A-Za-z0-9@_.-]{1,50}(?:\s+[A-Za-z0-9&.'-]{1,25}){0,3}?)(?=\s+(?:on|using|from|ref(?:erence)?|txn|upi|via|date|amount|account|card|utr|rrn)\b|[,;.]|\s{2,}|$)/i.exec(
      context,
    );
  return match?.[1]?.trim() ?? null;
}
