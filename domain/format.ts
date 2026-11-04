import { assertPaise } from './money';

const HIDDEN_AMOUNT = '₹••••';

export function formatPaise(paise: number, hideAmounts = false): string {
  if (hideAmounts) {
    return HIDDEN_AMOUNT;
  }
  assertPaise(paise);
  const negative = paise < 0;
  const absolute = Math.abs(paise);
  const rupees = Math.floor(absolute / 100);
  const fraction = absolute % 100;
  const grouped = new Intl.NumberFormat('en-IN').format(rupees);
  return `${negative ? '-' : ''}₹${grouped}.${fraction.toString().padStart(2, '0')}`;
}

export function formatPaiseCompact(paise: number, hideAmounts = false): string {
  if (hideAmounts) {
    return HIDDEN_AMOUNT;
  }
  assertPaise(paise);
  const rupees = paise / 100;
  const abs = Math.abs(rupees);
  if (abs >= 10_000_000) {
    return `₹${trimNumber(rupees / 10_000_000)}Cr`;
  }
  if (abs >= 100_000) {
    return `₹${trimNumber(rupees / 100_000)}L`;
  }
  return formatPaise(paise);
}

function trimNumber(value: number): string {
  return new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  }).format(value);
}

export function formatPercent(usedPaise: number, budgetPaise: number): number {
  if (budgetPaise <= 0) {
    return 0;
  }
  return Math.round((usedPaise * 100) / budgetPaise);
}

export const hiddenAmountLabel = HIDDEN_AMOUNT;
