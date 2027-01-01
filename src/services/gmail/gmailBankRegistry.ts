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
  {
    code: 'SIB',
    names: ['South Indian Bank'],
    domains: [{ domain: 'southindianbank.com', verified: false }],
  },
  {
    code: 'KARNATAKA',
    names: ['Karnataka Bank'],
    domains: [{ domain: 'karnatakabank.com', verified: false }],
  },
  {
    code: 'CUB',
    names: ['City Union Bank'],
    domains: [{ domain: 'cityunionbank.com', verified: false }],
  },
  {
    code: 'BANDHAN',
    names: ['Bandhan Bank'],
    domains: [{ domain: 'bandhanbank.com', verified: false }],
  },
  {
    code: 'DBS',
    names: ['DBS Bank'],
    domains: [{ domain: 'dbs.com', verified: false }],
  },
  {
    code: 'DHANLAXMI',
    names: ['Dhanlaxmi Bank'],
    domains: [{ domain: 'dhanbank.com', verified: false }],
  },
  {
    code: 'TMB',
    names: ['Tamilnad Mercantile Bank'],
    domains: [{ domain: 'tmb.in', verified: false }],
  },
  {
    code: 'CSB',
    names: ['CSB Bank'],
    domains: [{ domain: 'csb.co.in', verified: false }],
  },
  {
    code: 'JKB',
    names: ['Jammu & Kashmir Bank', 'J&K Bank'],
    domains: [{ domain: 'jkbank.com', verified: false }],
  },
  {
    code: 'KVB',
    names: ['Karur Vysya Bank'],
    domains: [{ domain: 'kvb.co.in', verified: false }],
  },
  {
    code: 'NAINITAL',
    names: ['Nainital Bank'],
    domains: [{ domain: 'nainitalbank.co.in', verified: false }],
  },
  {
    code: 'IDBI',
    names: ['IDBI Bank'],
    domains: [{ domain: 'idbibank.in', verified: false }],
  },
  {
    code: 'BOI',
    names: ['Bank of India'],
    domains: [{ domain: 'bankofindia.co.in', verified: false }],
  },
  {
    code: 'INDIAN_BANK',
    names: ['Indian Bank'],
    domains: [{ domain: 'indianbank.in', verified: false }],
  },
  {
    code: 'CBI',
    names: ['Central Bank of India'],
    domains: [{ domain: 'centralbankofindia.co.in', verified: false }],
  },
  {
    code: 'IOB',
    names: ['Indian Overseas Bank'],
    domains: [{ domain: 'iob.in', verified: false }],
  },
  {
    code: 'UCO',
    names: ['UCO Bank'],
    domains: [{ domain: 'ucobank.com', verified: false }],
  },
  {
    code: 'BOM',
    names: ['Bank of Maharashtra'],
    domains: [{ domain: 'bankofmaharashtra.in', verified: false }],
  },
  {
    code: 'PSB',
    names: ['Punjab and Sind Bank'],
    domains: [{ domain: 'punjabandsindbank.co.in', verified: false }],
  },
  {
    code: 'EQUITAS',
    names: ['Equitas Small Finance Bank'],
    domains: [{ domain: 'equitasbank.com', verified: false }],
  },
  {
    code: 'UJJIVAN',
    names: ['Ujjivan Small Finance Bank'],
    domains: [{ domain: 'ujjivansfb.in', verified: false }],
  },
  {
    code: 'JANA',
    names: ['Jana Small Finance Bank'],
    domains: [{ domain: 'janabank.com', verified: false }],
  },
  {
    code: 'SURYODAY',
    names: ['Suryoday Small Finance Bank'],
    domains: [{ domain: 'suryodaybank.com', verified: false }],
  },
  {
    code: 'ESAF',
    names: ['ESAF Small Finance Bank'],
    domains: [{ domain: 'esafbank.com', verified: false }],
  },
  {
    code: 'UTKARSH',
    names: ['Utkarsh Small Finance Bank'],
    domains: [{ domain: 'utkarsh.bank', verified: false }],
  },
  {
    code: 'FINCARE',
    names: ['Fincare Small Finance Bank'],
    domains: [{ domain: 'fincarebank.com', verified: false }],
  },
  {
    code: 'CAPITAL_SFB',
    names: ['Capital Small Finance Bank'],
    domains: [{ domain: 'capitalbank.co.in', verified: false }],
  },
  {
    code: 'NESFB',
    names: ['North East Small Finance Bank'],
    domains: [{ domain: 'nesfb.com', verified: false }],
  },
  {
    code: 'SHIVALIK',
    names: ['Shivalik Small Finance Bank'],
    domains: [{ domain: 'shivalikbank.com', verified: false }],
  },
  {
    code: 'AIRTEL_PB',
    names: ['Airtel Payments Bank'],
    domains: [{ domain: 'airtelpaymentsbank.com', verified: false }],
  },
  {
    code: 'IPPB',
    names: ['India Post Payments Bank'],
    domains: [{ domain: 'ippbonline.com', verified: false }],
  },
  {
    code: 'JIO_PB',
    names: ['Jio Payments Bank'],
    domains: [{ domain: 'jiopaymentsbank.com', verified: false }],
  },
  {
    code: 'PAYTM_PB',
    names: ['Paytm Payments Bank'],
    domains: [{ domain: 'paytmbank.com', verified: false }],
  },
  {
    code: 'FINO_PB',
    names: ['Fino Payments Bank'],
    domains: [{ domain: 'finobank.com', verified: false }],
  },
  {
    code: 'NSDL_PB',
    names: ['NSDL Payments Bank'],
    domains: [{ domain: 'nsdlbank.com', verified: false }],
  },
  {
    code: 'CITI',
    names: ['Citibank', 'Citi'],
    domains: [{ domain: 'citibank.co.in', verified: false }],
  },
  {
    code: 'DEUTSCHE',
    names: ['Deutsche Bank'],
    domains: [{ domain: 'db.com', verified: false }],
  },
  {
    code: 'BOFA',
    names: ['Bank of America'],
    domains: [{ domain: 'bankofamerica.com', verified: false }],
  },
  {
    code: 'BARCLAYS',
    names: ['Barclays Bank', 'Barclays'],
    domains: [{ domain: 'barclays.in', verified: false }],
  },
  {
    code: 'DOHA',
    names: ['Doha Bank'],
    domains: [{ domain: 'dohabank.co.in', verified: false }],
  },
  {
    code: 'SARASWAT',
    names: ['Saraswat Co-operative Bank'],
    domains: [{ domain: 'saraswatbank.com', verified: false }],
  },
  {
    code: 'COSMOS',
    names: ['Cosmos Co-operative Bank'],
    domains: [{ domain: 'cosmosbank.com', verified: false }],
  },
  {
    code: 'SVC',
    names: ['SVC Co-operative Bank'],
    domains: [{ domain: 'svcbank.com', verified: false }],
  },
  {
    code: 'TJSB',
    names: ['TJSB Sahakari Bank'],
    domains: [{ domain: 'tjsbbank.co.in', verified: false }],
  },
  {
    code: 'BHARAT_COOP',
    names: ['Bharat Co-operative Bank'],
    domains: [{ domain: 'bharatbank.com', verified: false }],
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

export function getGmailAllowedSenderDomains(): string[] {
  const unique = new Set<string>();
  for (const institution of GMAIL_INSTITUTION_REGISTRY) {
    for (const entry of institution.domains) {
      const normalized = entry.domain.trim().toLowerCase();
      if (normalized) unique.add(normalized);
    }
  }
  return [...unique].sort();
}

export function getInstitutionCardProductHints(institutionCode: string | null): readonly string[] {
  if (!institutionCode) return [];
  const normalized = institutionCode.trim().toUpperCase();
  return (
    GMAIL_INSTITUTION_REGISTRY.find((entry) => entry.code === normalized)?.cardProductHints ?? []
  );
}
