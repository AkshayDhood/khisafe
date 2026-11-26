export type PredefinedBank = {
  institutionCode: string;
  institutionName: string;
  shortName: string;
};

export const PREDEFINED_INDIAN_BANKS: readonly PredefinedBank[] = [
  { institutionCode: 'SBI', institutionName: 'State Bank of India', shortName: 'SBI' },
  { institutionCode: 'HDFC', institutionName: 'HDFC Bank', shortName: 'HDFC Bank' },
  { institutionCode: 'ICICI', institutionName: 'ICICI Bank', shortName: 'ICICI Bank' },
  { institutionCode: 'AXIS', institutionName: 'Axis Bank', shortName: 'Axis Bank' },
  { institutionCode: 'KOTAK', institutionName: 'Kotak Mahindra Bank', shortName: 'Kotak Bank' },
  { institutionCode: 'PNB', institutionName: 'Punjab National Bank', shortName: 'PNB' },
  { institutionCode: 'BOB', institutionName: 'Bank of Baroda', shortName: 'Bank of Baroda' },
  { institutionCode: 'CANARA', institutionName: 'Canara Bank', shortName: 'Canara Bank' },
  { institutionCode: 'UNION', institutionName: 'Union Bank of India', shortName: 'Union Bank' },
  { institutionCode: 'IDFC_FIRST', institutionName: 'IDFC FIRST Bank', shortName: 'IDFC FIRST' },
] as const;

const BANKS_BY_CODE = new Map<string, PredefinedBank>(
  PREDEFINED_INDIAN_BANKS.map((bank) => [bank.institutionCode, bank]),
);

export function findPredefinedBankByCode(code: string): PredefinedBank | undefined {
  return BANKS_BY_CODE.get(code.trim().toUpperCase());
}
