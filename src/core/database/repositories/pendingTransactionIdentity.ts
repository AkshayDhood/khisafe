import type { PaymentMethod, PendingTransactionType } from '../../../shared/types/domain';

export const CROSS_SOURCE_TIME_TOLERANCE_SECONDS = 120;

export type CrossSourceMatchPriority = 'strong_reference' | 'normalized_identity' | 'safe_fallback';

export type CrossSourceCandidate = {
  type: PendingTransactionType;
  amountPaise: number;
  localDate: string;
  localTime: string | null;
  merchant: string | null;
  accountId: string | null;
  maskedAccount: string | null;
  institutionCode: string | null;
  referenceHmac: string | null;
  legacyReferenceHash: string | null;
  paymentMethod?: PaymentMethod | null;
};

export type CrossSourceRow = {
  id: string;
  local_time: string | null;
  merchant: string | null;
  account_id: string | null;
  masked_account: string | null;
  institution_code: string | null;
  reference_hmac: string | null;
  sms_reference_hash: string | null;
};

export function normalizeInstitutionIdentity(value: string | null | undefined): string | null {
  const normalized =
    value
      ?.trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]+/g, '_') ?? '';
  const cleaned = normalized.replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

export function extractMaskedLastFour(value: string | null | undefined): string | null {
  const digits = value?.replace(/\D/g, '') ?? '';
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/**
 * Normalizes merchant / recipient / UPI VPA strings across SMS and email sources.
 * Preserves UPI VPA handles (e.g. `q598015619@ybl`) while normalizing case,
 * whitespace, and cosmetic punctuation for standard merchant names.
 */
export function normalizeMerchantIdentity(value: string | null | undefined): string | null {
  const collapsed = value?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';
  if (!collapsed) return null;
  if (collapsed.includes('@')) {
    return collapsed.replace(/^[.,;:'"`()[\]{}]+|[.,;:'"`()[\]{}]+$/g, '') || null;
  }
  const normalized = collapsed
    .replace(/[^a-z0-9& ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.length > 0 ? normalized : null;
}

export function parseTimeToSeconds(value: string | null | undefined): number | null {
  if (!value?.trim()) return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? '0');
}

function merchantsMatch(existing: string | null, incoming: string | null): boolean {
  if (!existing || !incoming) return false;
  if (existing === incoming) return true;

  const existingHasAt = existing.includes('@');
  const incomingHasAt = incoming.includes('@');
  if (existingHasAt && incomingHasAt) {
    // Distinct full UPI VPAs are never treated as the same merchant.
    return false;
  }
  if (existingHasAt || incomingHasAt) {
    // Allow matching when one source preserved the full VPA and the other kept its local part.
    const vpa = existingHasAt ? existing : incoming;
    const other = existingHasAt ? incoming : existing;
    const localPart = vpa.slice(0, vpa.indexOf('@'));
    return localPart.length >= 4 && other === localPart;
  }

  const [shorter, longer] =
    existing.length <= incoming.length ? [existing, incoming] : [incoming, existing];
  // Allow whole-token prefix match for formatting variations like "SWIGGY" vs "SWIGGY BANGALORE".
  return shorter.length >= 4 && longer.startsWith(`${shorter} `);
}

/**
 * Institution-independent layered matching for cross-source transaction deduplication.
 *
 * - Priority 2 (`normalized_identity`): exact type, amount, date; no conflicting
 *   references, institution, account, merchant, or time; matching accountId or
 *   last-four digits; and at least one strong transaction signal (merchant or time
 *   within tolerance).
 * - Priority 3 (`safe_fallback`): when account identity is missing on one or both
 *   sides, requires ALL of matching institution, matching merchant/UPI ID, and
 *   matching transaction time within tolerance (with zero conflicts).
 *
 * Transactions are never merged on amount and date alone.
 */
export function matchCrossSourceRow(
  existing: CrossSourceRow,
  incoming: CrossSourceCandidate,
  toleranceSeconds: number = CROSS_SOURCE_TIME_TOLERANCE_SECONDS,
): CrossSourceMatchPriority | null {
  // Never merge two notifications that carry conflicting UTR/reference fingerprints.
  if (
    existing.reference_hmac &&
    incoming.referenceHmac &&
    existing.reference_hmac.toLowerCase() !== incoming.referenceHmac.toLowerCase()
  ) {
    return null;
  }
  if (
    existing.sms_reference_hash &&
    incoming.legacyReferenceHash &&
    existing.sms_reference_hash.toLowerCase() !== incoming.legacyReferenceHash.toLowerCase()
  ) {
    return null;
  }

  // Bank/institution must agree whenever both sides provide it.
  const existingInstitution = normalizeInstitutionIdentity(existing.institution_code);
  const incomingInstitution = normalizeInstitutionIdentity(incoming.institutionCode);
  if (existingInstitution && incomingInstitution && existingInstitution !== incomingInstitution) {
    return null;
  }
  const sameInstitution = Boolean(
    existingInstitution && incomingInstitution && existingInstitution === incomingInstitution,
  );

  // Account / credit card identity: no conflicting values allowed.
  if (existing.account_id && incoming.accountId && existing.account_id !== incoming.accountId) {
    return null;
  }
  const existingLastFour = extractMaskedLastFour(existing.masked_account);
  const incomingLastFour = extractMaskedLastFour(incoming.maskedAccount);
  if (existingLastFour && incomingLastFour && existingLastFour !== incomingLastFour) {
    return null;
  }
  const sameAccountId = Boolean(
    existing.account_id && incoming.accountId && existing.account_id === incoming.accountId,
  );
  const sameLastFour = Boolean(
    existingLastFour && incomingLastFour && existingLastFour === incomingLastFour,
  );

  // Merchant / UPI ID normalization and conflict check.
  const existingMerchant = normalizeMerchantIdentity(existing.merchant);
  const incomingMerchant = normalizeMerchantIdentity(incoming.merchant);
  const sameMerchant = merchantsMatch(existingMerchant, incomingMerchant);
  if (existingMerchant && incomingMerchant && !sameMerchant) {
    return null;
  }

  // Transaction time comparison using configurable tolerance.
  const existingSeconds = parseTimeToSeconds(existing.local_time);
  const incomingSeconds = parseTimeToSeconds(incoming.localTime);
  if (existingSeconds !== null && incomingSeconds !== null) {
    if (Math.abs(existingSeconds - incomingSeconds) > toleranceSeconds) {
      return null;
    }
  }
  const sameTimeWithinTolerance = Boolean(
    existingSeconds !== null &&
    incomingSeconds !== null &&
    Math.abs(existingSeconds - incomingSeconds) <= toleranceSeconds,
  );

  // Priority 2: normalized identity with verified account/card link.
  // When matching via last four digits alone (without matching accountId),
  // require either matching institution identity OR both strong signals
  // (merchant and time within tolerance) to avoid merging distinct accounts
  // that happen to share the same last four digits.
  if (sameAccountId && (sameMerchant || sameTimeWithinTolerance)) {
    return 'normalized_identity';
  }
  if (sameLastFour && sameInstitution && (sameMerchant || sameTimeWithinTolerance)) {
    return 'normalized_identity';
  }
  if (
    sameLastFour &&
    !(existingInstitution && incomingInstitution) &&
    sameMerchant &&
    sameTimeWithinTolerance
  ) {
    return 'safe_fallback';
  }

  // Priority 3: safe fallback when account/card info is incomplete on one side.
  if (sameInstitution && sameMerchant && sameTimeWithinTolerance) {
    return 'safe_fallback';
  }

  return null;
}
