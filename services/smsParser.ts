import { parseDateInput, parseLocalDate } from "../domain/dates";
import { parseRupeeInput } from "../domain/money";
import type {
  ParsedSmsTransaction,
  SmsTransactionType,
} from "../database/repositories/smsReview";
import { detectSmsPaymentMethod } from "../domain/smsAccountSuggestion";

const amountPattern = /(?:INR|Rs\.?|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
const referencePattern =
  /\b(?:UTR|RRN|reference|ref|txn(?:\s*id)?|UPI\s*(?:ref|ID))\s*[:#-]?\s*([A-Z0-9-]{6,30})\b/i;
const accountPattern =
  /\b(?:a\/c|account|acct|ac|card)\b.{0,18}?(?:[xX*•]*\s*(\d{2,4})|(\d{2,4})\s*[xX*•]{2,})/i;
const datePattern =
  /\b(?:on|dated|date)?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}[-/][A-Za-z]{3}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})\b/i;
const timePattern = /\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/i;

// Reject OTP, verification, security-code and code-authorisation messages.
const otpOrSecurityMessagePattern =
  /\b(?:otp|one[\s-]?time\s+password|verification\s+code|authentication\s+code|login\s+code|security\s+code|upi\s+pin)\b|\b(?:do\s+not|don't|never)\s+share\s+(?:this\s+)?(?:code|otp|password)\b|\b(?:use|enter|provide)\s+(?:the\s+)?(?:code|otp)\b.{0,60}\b(?:authorize|authorise|verify|validate|confirm|complete|approve)\b/i;

function parseDate(value: string): string | null {
  try {
    return parseDateInput(value);
  } catch {
    return null;
  }
}

function validAmountGrouping(value: string): boolean {
  const whole = value.split(".")[0];
  return (
    !whole.includes(",") ||
    /^\d{1,3}(,\d{3})+$/.test(whole) ||
    /^\d{1,2}(,\d{2})*,\d{3}$/.test(whole)
  );
}

function fingerprintFor(text: string, referenceId: string | null): string {
  const source = referenceId
    ? `REF|${referenceId.toUpperCase()}`
    : text.trim().replace(/\s+/g, " ").toLowerCase();
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
  }
  return `sms-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function parseBankSms(
  sender: string,
  body: string,
  receivedDate: string,
  receivedTime = "00:00",
): ParsedSmsTransaction | null {
  const text = body.trim();

  if (!text || otpOrSecurityMessagePattern.test(text)) {
    return null;
  }
  const amountMatch = amountPattern.exec(text);
  if (!amountMatch || !validAmountGrouping(amountMatch[1])) return null;

  let amountPaise: number;
  try {
    amountPaise = parseRupeeInput(amountMatch[1].replace(/,/g, ""));
  } catch {
    return null;
  }
  if (amountPaise <= 0) return null;

  if (/\b(?:loan|emi)\b/i.test(text)) return null;
  const refund = /\b(?:refund(?:ed)?|reversal|reversed)\b/i.test(text);
  const creditCardPayment =
    /\b(?:credit\s+card\s+(?:bill|payment|due)|(?:bill|payment)\s+(?:for|of|to)\s+(?:your\s+)?credit\s+card|payment\s+to\s+(?:your\s+)?(?:credit\s+)?card|card\s+(?:bill|payment(?:\s+due)?))\b/i.test(
      text,
    );
  const transfer = /\b(?:transfer(?:red)?|sent\s+to|NEFT|IMPS|RTGS)\b/i.test(
    text,
  );
  const debit =
    /\b(?:debited|withdraw(?:al|n)|spent|purchase|paid|payment\s+of|charged|pos\s+(?:txn|transaction))\b/i.test(
      text,
    );
  const credit = /\b(?:credited|deposited|received)\b/i.test(text);
  const ambiguousType =
    !refund && !transfer && !creditCardPayment && debit && credit;
  const transactionSignal =
    /\b(?:transaction|txn|received|credited|debited|transfer(?:red)?|sent|paid|payment|purchase|withdraw(?:al|n)|refund(?:ed)?|reversal|reversed)\b/i.test(
      text,
    );
  const type: SmsTransactionType | null = creditCardPayment
    ? "credit_card_payment"
    : transfer
      ? "transfer"
      : refund
        ? "refund"
        : debit && !credit
          ? "expense"
          : credit && !debit
            ? "income"
            : ambiguousType
              ? "expense"
              : transactionSignal
                ? "expense"
                : null;
  if (!type) return null;

  const dateText = datePattern.exec(text)?.[1];
  const localDate = dateText
    ? (parseDate(dateText) ?? receivedDate)
    : receivedDate;
  try {
    parseLocalDate(localDate);
  } catch {
    return null;
  }
  const timeMatch = timePattern.exec(text);
  const localTime = timeMatch
    ? `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}:${timeMatch[3] ?? "00"}`
    : receivedTime;

  const referenceId = referencePattern.exec(text)?.[1] ?? null;
  const accountDigits =
    accountPattern.exec(text)?.slice(1).find(Boolean) ?? null;
  const paymentMethod = detectSmsPaymentMethod(text);
  const bankSender =
    /\b(?:bank|kotak|hdfc|icici|sbi|axis|yesbank|pnb|idbi)\b/i.test(sender);
  const confidence = Math.min(
    100,
    45 +
      (bankSender ? 12 : 0) +
      (/\b(?:debited|withdrawn|spent|purchase|credited|deposited|received|refund|reversed)\b/i.test(
        text,
      )
        ? 20
        : 0) +
      (dateText && localDate !== receivedDate ? 6 : 0) +
      (referenceId ? 8 : 0) +
      (accountDigits ? 3 : 0) -
      (ambiguousType ? 25 : 0) -
      (!debit && !credit && !refund && !transfer && !creditCardPayment
        ? 20
        : 0),
  );
  return {
    fingerprint: fingerprintFor(text, referenceId),
    referenceId,
    maskedAccount: accountDigits ? `XXXX${accountDigits}` : null,
    type,
    amountPaise,
    localDate,
    localTime,
    merchant: null,
    paymentMethod,
    confidence,
  };
}
