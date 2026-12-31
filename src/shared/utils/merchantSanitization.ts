const SENSITIVE_MERCHANT_CONTEXT_PATTERN =
  /\b(?:a\/c|account|acct|card|utr|rrn|reference|ref|txn(?:\s*id)?|upi\s*(?:ref|id)|otp|pin|cvv|cvc|password|passcode|credential|token)\b/i;
const SMS_BODY_MERCHANT_PATTERN =
  /\b(?:debited|credited|spent|purchase|payment|transaction|txn|withdrawn|deposited|available balance|account balance)\b|(?:₹|\b(?:rs\.?|inr)\s*)\d/i;
const NUMERIC_MERCHANT_IDENTIFIER_PATTERN = /\d{4,}/;
const GROUPED_MERCHANT_IDENTIFIER_PATTERN = /(?:\d[\s./-]*){8,19}/;
const MASKED_MERCHANT_IDENTIFIER_PATTERN = /(?:[xX*•]{2,}\s*\d{2,6}|\b\d{2,6}\s*[xX*•]{2,})/;
const DOTTED_MERCHANT_IDENTIFIER_PATTERN = /\b[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+\b/;
const RECOGNIZABLE_DIGIT_MERCHANT_PATTERN =
  /^(?:shop|store|cafe|restaurant|hotel)\.(?:example|coffee|market|mart|food|online|digital|service)\d\s+(?:pty|pvt\s+ltd|private\s+limited|ltd|limited)$/i;

// UPI VPA merchant handles use a dot-free PSP handle (e.g. `@rapl`, `@ybl`, `@oksbi`).
// Rejecting dotted domains blocks standard email addresses such as Gmail, Yahoo, and Outlook.
const MERCHANT_VPA_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}@[A-Za-z][A-Za-z0-9]{1,30}$/;
const PERSONAL_EMAIL_HANDLE_PATTERN =
  /@(?:gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|icloud|me|mac|proton|protonmail|aol|zoho|rediffmail|gmx|mail)(?:\.[a-z]{2,})?$/i;
const EMAIL_ADDRESS_PATTERN = /[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/;

export function sanitizeMerchantForPersistence(
  value: string | null | undefined,
  referenceId?: string | null,
  options?: { allowVpaMerchant?: boolean },
): string | null {
  const merchant = value?.trim().replace(/\s+/g, ' ') ?? '';
  if (!merchant) return null;
  if (
    SENSITIVE_MERCHANT_CONTEXT_PATTERN.test(merchant) ||
    SMS_BODY_MERCHANT_PATTERN.test(merchant)
  ) {
    return null;
  }

  const normalizedReference = referenceId?.toUpperCase().replace(/[^A-Z0-9]/g, '') ?? '';
  const normalizedMerchant = merchant.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalizedReference.length >= 4 && normalizedMerchant.includes(normalizedReference)) {
    return null;
  }

  if (
    options?.allowVpaMerchant &&
    MERCHANT_VPA_PATTERN.test(merchant) &&
    !PERSONAL_EMAIL_HANDLE_PATTERN.test(merchant) &&
    !EMAIL_ADDRESS_PATTERN.test(merchant)
  ) {
    return merchant;
  }

  if (EMAIL_ADDRESS_PATTERN.test(merchant) || PERSONAL_EMAIL_HANDLE_PATTERN.test(merchant)) {
    return null;
  }

  if (merchant.includes('@')) {
    return null;
  }

  if (
    NUMERIC_MERCHANT_IDENTIFIER_PATTERN.test(merchant) ||
    GROUPED_MERCHANT_IDENTIFIER_PATTERN.test(merchant) ||
    MASKED_MERCHANT_IDENTIFIER_PATTERN.test(merchant)
  ) {
    return null;
  }

  const hasDottedIdentifierLikeToken = (
    merchant.match(DOTTED_MERCHANT_IDENTIFIER_PATTERN) ?? []
  ).some((token) => /\d/.test(token));
  if (hasDottedIdentifierLikeToken && !RECOGNIZABLE_DIGIT_MERCHANT_PATTERN.test(merchant)) {
    return null;
  }

  const hasIdentifierLikeMixedToken = (merchant.match(/[A-Za-z0-9_-]{6,}/g) ?? []).some(
    (token) => /[A-Za-z]/.test(token) && /\d/.test(token),
  );
  if (hasIdentifierLikeMixedToken && !RECOGNIZABLE_DIGIT_MERCHANT_PATTERN.test(merchant)) {
    return null;
  }
  return merchant;
}
