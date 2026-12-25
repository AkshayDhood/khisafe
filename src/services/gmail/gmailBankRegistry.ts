export type BankDomainEntry = {
  domain: string;
  verified: boolean;
  note?: string;
};

export type GmailInstitutionEntry = {
  code: string;
  names: readonly string[];
  domains: readonly BankDomainEntry[];
  /** Known official alert sender addresses (lowercase exact match). */
  knownAlertSenders?: readonly string[];
  /** Known card product hints used to aid matching against configured Khisafe accounts. */
  cardProductHints?: readonly string[];
};

/**
 * Centralized, configurable registry of Indian banks, credit card issuers, and payment
 * institutions.
 *
 * `verified: true`  -> Confirmed from real user samples or official bank / RBI `.bank.in`
 *                      documentation.
 * `verified: false` -> Expected/legacy or unverified pattern kept clearly distinguishable so
 *                      future real email samples can confirm or refine it.
 *
 * NOTE: A sender matching a registered bank domain is necessary but NOT sufficient to classify
 * an email as a transaction. Subject filtering, promotional-sender filtering, and transaction
 * content validation must all pass.
 */
export const GMAIL_INSTITUTION_REGISTRY: readonly GmailInstitutionEntry[] = [
  {
    code: 'HDFC',
    names: ['HDFC Bank', 'HDFC'],
    domains: [
      { domain: 'hdfcbank.bank.in', verified: true, note: 'Confirmed via HDFC UPI debit sample' },
      {
        domain: 'hdfcbank.net',
        verified: true,
        note: 'Confirmed via HDFC Pixel Play Credit Card sample & official operational domain',
      },
      { domain: 'hdfcbank.com', verified: true, note: 'Official corporate domain' },
      { domain: 'hdfc.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
    knownAlertSenders: ['alerts@hdfcbank.bank.in', 'alerts@hdfcbank.net', 'alerts@hdfcbank.com'],
    cardProductHints: [
      'pixel play',
      'pixel',
      'regalia',
      'millennia',
      'infinia',
      'moneyback',
      'tata neu',
    ],
  },
  {
    code: 'ICICI',
    names: ['ICICI Bank', 'ICICI'],
    domains: [
      { domain: 'icicibank.com', verified: true, note: 'Official corporate & alert domain' },
      { domain: 'icici.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
      { domain: 'icicibank.bank.in', verified: false, note: 'Potential .bank.in variation' },
    ],
    knownAlertSenders: [
      'credit_cards@icicibank.com',
      'alert@icicibank.com',
      'alerts@icicibank.com',
    ],
    cardProductHints: ['coral', 'rubyx', 'sapphiro', 'amazon pay', 'platinum', 'emeralde'],
  },
  {
    code: 'KOTAK',
    names: ['Kotak Mahindra Bank', 'Kotak Bank', 'Kotak'],
    domains: [
      { domain: 'kotak.com', verified: true, note: 'Official corporate domain' },
      { domain: 'kotak.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
      { domain: 'kotakbank.com', verified: false, note: 'Legacy domain variation' },
    ],
    cardProductHints: ['811', 'league', 'zen', 'royale', 'privy', 'myntra'],
  },
  {
    code: 'SBI',
    names: ['State Bank of India', 'SBI Card', 'SBI'],
    domains: [
      { domain: 'sbi.co.in', verified: true, note: 'Official SBI domain (incl. alerts.sbi.co.in)' },
      { domain: 'sbicard.com', verified: true, note: 'Official SBI Card domain' },
      { domain: 'sbi.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
      { domain: 'onlinesbi.sbi', verified: true, note: 'Official SBI online banking domain' },
    ],
    knownAlertSenders: ['donotreply.inb@alerts.sbi.co.in', 'alerts@sbi.co.in'],
    cardProductHints: ['simplyclick', 'simplysave', 'cashback', 'prime', 'elite', 'bpcl'],
  },
  {
    code: 'AXIS',
    names: ['Axis Bank', 'Axis'],
    domains: [
      { domain: 'axis.bank.in', verified: true, note: 'Official Axis RBI .bank.in domain' },
      { domain: 'axis.bank', verified: true, note: 'Official Axis .bank domain' },
      { domain: 'axisbank.com', verified: true, note: 'Official corporate domain' },
    ],
    knownAlertSenders: ['alerts@axis.bank.in', 'alerts@axis.bank', 'alerts@axisbank.com'],
    cardProductHints: ['flipkart', 'ace', 'magnus', 'atlas', 'my zone', 'neo', 'select'],
  },
  {
    code: 'IDFC_FIRST',
    names: ['IDFC FIRST Bank', 'IDFC First'],
    domains: [
      { domain: 'idfcfirstbank.com', verified: true, note: 'Official corporate domain' },
      { domain: 'idfcfirst.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
    cardProductHints: ['millennia', 'classic', 'select', 'wealth', 'wow', 'mayura'],
  },
  {
    code: 'FEDERAL',
    names: ['Federal Bank'],
    domains: [
      { domain: 'federalbank.co.in', verified: true, note: 'Official corporate domain' },
      { domain: 'federal.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
  },
  {
    code: 'INDUSIND',
    names: ['IndusInd Bank', 'IndusInd'],
    domains: [
      { domain: 'indusind.com', verified: true, note: 'Official corporate domain' },
      { domain: 'indusind.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
  },
  {
    code: 'YES',
    names: ['YES Bank', 'Yes Bank'],
    domains: [
      { domain: 'yesbank.in', verified: true, note: 'Official corporate domain' },
      { domain: 'yes.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
  },
  {
    code: 'BOB',
    names: ['Bank of Baroda', 'BOB'],
    domains: [
      { domain: 'bankofbaroda.in', verified: true, note: 'Official corporate domain' },
      { domain: 'bankofbaroda.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
      { domain: 'bankofbaroda.co.in', verified: false, note: 'Legacy variation' },
      {
        domain: 'bobfinancial.com',
        verified: false,
        note: 'BOBCARD / BOB Financial legacy domain',
      },
    ],
  },
  {
    code: 'PNB',
    names: ['Punjab National Bank', 'PNB'],
    domains: [
      { domain: 'pnbindia.in', verified: true, note: 'Official corporate domain' },
      { domain: 'pnb.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
  },
  {
    code: 'UNION',
    names: ['Union Bank of India', 'Union Bank'],
    domains: [
      { domain: 'unionbankofindia.co.in', verified: true, note: 'Official corporate domain' },
      { domain: 'unionbankofindia.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
  },
  {
    code: 'CANARA',
    names: ['Canara Bank'],
    domains: [
      { domain: 'canarabank.com', verified: true, note: 'Official corporate domain' },
      { domain: 'canarabank.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
  },
  {
    code: 'AU',
    names: ['AU Small Finance Bank', 'AU Bank'],
    domains: [
      { domain: 'aubank.in', verified: true, note: 'Official corporate domain' },
      { domain: 'au.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
  },
  {
    code: 'RBL',
    names: ['RBL Bank'],
    domains: [
      { domain: 'rblbank.com', verified: true, note: 'Official corporate domain' },
      { domain: 'rbl.bank.in', verified: true, note: 'Official RBI .bank.in domain' },
    ],
  },
  {
    code: 'AMEX',
    names: ['American Express', 'Amex'],
    domains: [{ domain: 'americanexpress.com', verified: false }],
  },
  {
    code: 'SCB',
    names: ['Standard Chartered Bank', 'Standard Chartered'],
    domains: [{ domain: 'sc.com', verified: false }],
  },
  {
    code: 'HSBC',
    names: ['HSBC Bank', 'HSBC'],
    domains: [{ domain: 'hsbc.co.in', verified: false }],
  },
  { code: 'ONECARD', names: ['OneCard'], domains: [{ domain: 'getonecard.app', verified: false }] },
  { code: 'SLICE', names: ['Slice'], domains: [{ domain: 'sliceit.com', verified: false }] },
  {
    code: 'UNI',
    names: ['Uni Cards', 'Uni Card'],
    domains: [{ domain: 'uni.cards', verified: false }],
  },
  {
    code: 'JUPITER',
    names: ['Jupiter Money', 'Jupiter'],
    domains: [{ domain: 'jupiter.money', verified: false }],
  },
  { code: 'SCAPIA', names: ['Scapia'], domains: [{ domain: 'scapia.com', verified: false }] },
  { code: 'KIWI', names: ['Kiwi'], domains: [{ domain: 'gokiwi.in', verified: false }] },
  { code: 'NIYO', names: ['Niyo'], domains: [{ domain: 'goniyo.com', verified: false }] },
  { code: 'CRED', names: ['CRED'], domains: [{ domain: 'cred.club', verified: false }] },
  {
    code: 'BAJAJ',
    names: ['Bajaj Finserv', 'Bajaj Finance'],
    domains: [
      { domain: 'bajajfinserv.in', verified: false },
      { domain: 'bajajfinance.com', verified: false },
    ],
  },
  {
    code: 'TATA',
    names: ['Tata Neu', 'Tata Capital'],
    domains: [{ domain: 'tatadigital.com', verified: false }],
  },
];

const PROMOTIONAL_SENDER_PATTERN =
  /^(?:offers?|promo(?:tions?)?|marketing|newsletter|campaigns?|deals?|rewards?|info|noreply-?promo|updates-?promo)@/i;
const PROMOTIONAL_SUBDOMAIN_PATTERN =
  /(?:^|\.)(?:digital|marketing|promo|offers?|campaigns?|email-?marketing|news|newsletter)\./i;

export type GmailSenderIdentification = {
  institutionCode: string;
  senderEmail: string;
  domain: string;
  isVerifiedDomain: boolean;
  isKnownAlertSender: boolean;
  isPromotionalHint: boolean;
};

export function extractSenderEmailAddress(sender: string): string | null {
  const trimmed = sender.trim();
  if (!trimmed) return null;
  const angleMatch = /<([^<>]+)>\s*$/.exec(trimmed);
  const candidateAddress = (angleMatch ? angleMatch[1] : trimmed).trim();
  const addressMatch = /^([A-Z0-9._%+-]+)@([A-Z0-9.-]+\.[A-Z]{2,})$/i.exec(candidateAddress);
  if (!addressMatch) return null;
  return `${addressMatch[1].toLowerCase()}@${addressMatch[2].toLowerCase()}`;
}

export function identifyGmailSender(sender: string): GmailSenderIdentification | null {
  const senderEmail = extractSenderEmailAddress(sender);
  if (!senderEmail) return null;
  const atIndex = senderEmail.lastIndexOf('@');
  const domain = senderEmail.slice(atIndex + 1);

  for (const institution of GMAIL_INSTITUTION_REGISTRY) {
    const matchedDomain = institution.domains.find(
      (entry) => domain === entry.domain || domain.endsWith(`.${entry.domain}`),
    );
    if (!matchedDomain) continue;
    const isKnownAlertSender = Boolean(institution.knownAlertSenders?.includes(senderEmail));
    const isPromotionalHint =
      !isKnownAlertSender &&
      (PROMOTIONAL_SENDER_PATTERN.test(senderEmail) || PROMOTIONAL_SUBDOMAIN_PATTERN.test(domain));
    return {
      institutionCode: institution.code,
      senderEmail,
      domain,
      isVerifiedDomain: matchedDomain.verified,
      isKnownAlertSender,
      isPromotionalHint,
    };
  }
  return null;
}

export function getInstitutionCardProductHints(institutionCode: string | null): readonly string[] {
  if (!institutionCode) return [];
  const normalized = institutionCode.trim().toUpperCase();
  return (
    GMAIL_INSTITUTION_REGISTRY.find((entry) => entry.code === normalized)?.cardProductHints ?? []
  );
}
