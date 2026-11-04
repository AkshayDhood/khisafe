export const ICON_IDS = [
  'cart',
  'food',
  'gas',
  'transport',
  'home',
  'bills',
  'shopping',
  'healthcare',
  'entertainment',
  'education',
  'phone',
  'laptop',
  'travel',
  'clothing',
  'repairs',
  'insurance',
  'subscriptions',
  'personal-care',
  'fitness',
  'gifts',
  'fees',
  'salary',
  'wallet',
  'bank',
  'credit-card',
  'savings',
  'receipt',
  'calendar',
  'other',
] as const;

export type IconId = (typeof ICON_IDS)[number];

export const FALLBACK_ICON: IconId = 'other';

const ICON_SET = new Set<string>(ICON_IDS);

export function resolveIconId(icon: string | null | undefined): IconId {
  if (icon && ICON_SET.has(icon)) {
    return icon as IconId;
  }
  return FALLBACK_ICON;
}

export const ICON_GLYPHS: Record<IconId, string> = {
  cart: 'cart-outline',
  food: 'silverware-fork-knife',
  gas: 'gas-station',
  transport: 'bus',
  home: 'home-outline',
  bills: 'lightning-bolt-outline',
  shopping: 'shopping-outline',
  healthcare: 'medical-bag',
  entertainment: 'movie-open-outline',
  education: 'school-outline',
  phone: 'cellphone',
  laptop: 'laptop',
  travel: 'airplane',
  clothing: 'tshirt-crew-outline',
  repairs: 'hammer-wrench',
  insurance: 'shield-check-outline',
  subscriptions: 'youtube-subscription',
  'personal-care': 'face-woman-outline',
  fitness: 'dumbbell',
  gifts: 'gift-outline',
  fees: 'cash-minus',
  salary: 'cash',
  wallet: 'wallet-outline',
  bank: 'bank-outline',
  'credit-card': 'credit-card-outline',
  savings: 'piggy-bank-outline',
  receipt: 'receipt',
  calendar: 'calendar-month-outline',
  other: 'dots-horizontal-circle-outline',
};

export const CATEGORY_COLORS = [
  '#0F766E',
  '#B45309',
  '#B91C1C',
  '#1D4ED8',
  '#7C3AED',
  '#BE185D',
  '#365314',
  '#0E7490',
  '#854D0E',
  '#334155',
];
