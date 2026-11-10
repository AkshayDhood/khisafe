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
