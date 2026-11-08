export const PAISE_PER_RUPEE = 100;

export function assertPaise(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error('Money values must be integer paise');
  }
  return value;
}

export function addPaise(...values: number[]): number {
  return values.reduce((sum, value) => assertPaise(sum + assertPaise(value)), 0);
}

export function subtractPaise(left: number, right: number): number {
  return assertPaise(assertPaise(left) - assertPaise(right));
}

export function parseRupeeInput(input: string, allowZero = false): number {
  const trimmed = input.trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new Error('Enter a valid amount with up to 2 decimal places');
  }
  const [rupees, paisePart = ''] = trimmed.split('.');
  const paise =
    Number.parseInt(rupees, 10) * PAISE_PER_RUPEE +
    Number.parseInt(paisePart.padEnd(2, '0') || '0', 10);
  if (!Number.isSafeInteger(paise) || paise < 0) {
    throw new Error('Enter a valid amount');
  }
  if (!allowZero && paise <= 0) {
    throw new Error('Amount must be greater than zero');
  }
  return paise;
}

export function paiseToRupeeInput(paise: number): string {
  assertPaise(paise);
  const sign = paise < 0 ? '-' : '';
  const absolute = Math.abs(paise);
  const rupees = Math.floor(absolute / PAISE_PER_RUPEE);
  const fraction = absolute % PAISE_PER_RUPEE;
  return `${sign}${rupees}.${fraction.toString().padStart(2, '0')}`;
}

export function rupeesToPaise(rupees: number): number {
  if (!Number.isInteger(rupees)) {
    throw new Error('Use parseRupeeInput for decimal rupee values');
  }
  return rupees * PAISE_PER_RUPEE;
}
