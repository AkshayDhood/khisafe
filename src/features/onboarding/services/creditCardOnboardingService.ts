import type { DbClient } from '../../../core/database/connection/adapter';
import { notifyDataChanged } from '../../../core/database/initialization/notify';
import { createAccount } from '../../../core/database/repositories/accounts';
import {
  getAppSettings,
  setCreditCardOnboardingCompleted,
  setDefaultCreditCard,
} from '../../../core/database/repositories/settings';
import type { Account } from '../../../shared/types/domain';
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';
import { parseRupeeInput } from '../../../shared/utils/money';
import { ValidationError } from '../../../shared/utils/validation';
import {
  DEFAULT_CREDIT_CARD_REMINDER_DAYS,
  normalizeCreditCardBillingConfig,
} from '../../accounts/services/creditCardBilling';

export type OnboardingCreditCardEntry = {
  name: string;
  openingBalancePaise: number;
  creditLimitPaise: number | null;
  lastFourDigits: string | null;
  billingCycleClosingDay?: number | null;
  paymentDueDay?: number | null;
  advanceReminderEnabled?: boolean;
  reminderDaysBefore?: number;
  dueDateReminderEnabled?: boolean;
};

export function shouldShowCreditCardOnboarding(input: {
  locked: boolean;
  busy: boolean;
  snapshot: Pick<
    KhisafeSnapshot,
    'bankAccountOnboardingCompleted' | 'creditCardOnboardingCompleted'
  > | null;
  widgetAddScreen?: boolean;
  isWidgetAddRoute?: boolean;
}): boolean {
  if (input.locked || input.busy || !input.snapshot) return false;
  if (input.widgetAddScreen || input.isWidgetAddRoute) return false;
  return (
    input.snapshot.bankAccountOnboardingCompleted && !input.snapshot.creditCardOnboardingCompleted
  );
}

function parseOptionalCreditLimit(raw: string): number | null {
  const trimmed = raw.trim();
  return trimmed ? parseRupeeInput(trimmed, true) : null;
}

function parseOptionalBillingDay(raw: string | undefined, label: string): number | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) {
    throw new ValidationError(`${label} must be between 1 and 31`);
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 31) {
    throw new ValidationError(`${label} must be between 1 and 31`);
  }
  return value;
}

function parseReminderDays(raw: string | undefined): number {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return DEFAULT_CREDIT_CARD_REMINDER_DAYS;
  if (!/^\d+$/.test(trimmed)) {
    throw new ValidationError('Advance reminder interval must be between 1 and 7 days');
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 7) {
    throw new ValidationError('Advance reminder interval must be between 1 and 7 days');
  }
  return value;
}

export function parseOnboardingCreditCardEntry(input: {
  name: string;
  openingBalance: string;
  creditLimit: string;
  lastFourDigits: string;
  billingCycleClosingDay?: string;
  paymentDueDay?: string;
  advanceReminderEnabled?: boolean;
  reminderDaysBefore?: string;
  dueDateReminderEnabled?: boolean;
}): OnboardingCreditCardEntry {
  const name = input.name.trim();
  if (!name) throw new ValidationError('Enter a card name');
  const lastFourDigits = input.lastFourDigits.trim() || null;
  if (lastFourDigits && !/^\d{4}$/.test(lastFourDigits)) {
    throw new ValidationError('Last 4 digits must contain exactly 4 numbers');
  }
  const billingCycleClosingDay = parseOptionalBillingDay(
    input.billingCycleClosingDay,
    'Statement closing day',
  );
  const paymentDueDay = parseOptionalBillingDay(input.paymentDueDay, 'Payment due day');
  const advanceReminderEnabled = Boolean(input.advanceReminderEnabled);
  const reminderDaysBefore = parseReminderDays(input.reminderDaysBefore);
  const dueDateReminderEnabled = Boolean(input.dueDateReminderEnabled);
  return {
    name,
    openingBalancePaise: parseRupeeInput(input.openingBalance.trim() || '0', true),
    creditLimitPaise: parseOptionalCreditLimit(input.creditLimit),
    lastFourDigits,
    billingCycleClosingDay,
    paymentDueDay,
    advanceReminderEnabled,
    reminderDaysBefore,
    dueDateReminderEnabled,
  };
}

export async function completeCreditCardOnboarding(
  db: DbClient,
  entries: readonly OnboardingCreditCardEntry[],
  defaultIndex = 0,
): Promise<Account[]> {
  if (entries.length === 0) {
    throw new ValidationError('Add at least one credit card or skip this step');
  }
  if (!Number.isInteger(defaultIndex) || defaultIndex < 0 || defaultIndex >= entries.length) {
    throw new ValidationError('Select a default credit card');
  }
  const normalized = entries.map((entry) => {
    if (!entry.name.trim()) throw new ValidationError('Enter a card name');
    if (!Number.isSafeInteger(entry.openingBalancePaise) || entry.openingBalancePaise < 0) {
      throw new ValidationError('Credit card opening balance cannot be negative');
    }
    if (
      entry.creditLimitPaise !== null &&
      (!Number.isSafeInteger(entry.creditLimitPaise) || entry.creditLimitPaise < 0)
    ) {
      throw new ValidationError('Credit limit cannot be negative');
    }
    if (entry.lastFourDigits && !/^\d{4}$/.test(entry.lastFourDigits)) {
      throw new ValidationError('Last 4 digits must contain exactly 4 numbers');
    }
    const billing = normalizeCreditCardBillingConfig('credit_card', {
      billingCycleClosingDay: entry.billingCycleClosingDay,
      paymentDueDay: entry.paymentDueDay,
      advanceReminderEnabled: entry.advanceReminderEnabled,
      reminderDaysBefore: entry.reminderDaysBefore,
      dueDateReminderEnabled: entry.dueDateReminderEnabled,
    });
    return { ...entry, ...billing, name: entry.name.trim() };
  });

  const created = await db.withExclusiveTransaction(async (txDb) => {
    const settings = await getAppSettings(txDb);
    if (!settings.bankAccountOnboardingCompleted || settings.creditCardOnboardingCompleted) {
      return [];
    }
    const result: Account[] = [];
    for (const entry of normalized) {
      result.push(
        await createAccount(
          txDb,
          {
            name: entry.name,
            type: 'credit_card',
            openingBalancePaise: entry.openingBalancePaise,
            creditLimitPaise: entry.creditLimitPaise,
            lastFourDigits: entry.lastFourDigits,
            billingCycleClosingDay: entry.billingCycleClosingDay,
            paymentDueDay: entry.paymentDueDay,
            advanceReminderEnabled: entry.advanceReminderEnabled,
            reminderDaysBefore: entry.reminderDaysBefore,
            dueDateReminderEnabled: entry.dueDateReminderEnabled,
          },
          { notify: false },
        ),
      );
    }
    const defaultCard = result[defaultIndex] ?? result[0]!;
    await setDefaultCreditCard(txDb, defaultCard.id, { notify: false });
    await setCreditCardOnboardingCompleted(txDb, true, { notify: false });
    return result;
  });

  if (created.length > 0) {
    await notifyDataChanged('accounts');
    await notifyDataChanged('settings');
  }
  return created;
}

export async function skipCreditCardOnboarding(db: DbClient): Promise<void> {
  const outcome = await db.withExclusiveTransaction(async (txDb) => {
    const settings = await getAppSettings(txDb);
    if (!settings.bankAccountOnboardingCompleted || settings.creditCardOnboardingCompleted) {
      return { created: false, completed: false };
    }
    const activeCard = await txDb.get<{ id: string }>(
      `SELECT id FROM accounts
       WHERE type = 'credit_card' AND is_archived = 0
       ORDER BY created_at ASC, id ASC LIMIT 1`,
    );
    let targetCardId = activeCard?.id;
    if (!targetCardId) {
      const genericCard = await createAccount(
        txDb,
        {
          name: 'Credit Card',
          type: 'credit_card',
          openingBalancePaise: 0,
        },
        { notify: false },
      );
      targetCardId = genericCard.id;
    }
    await setDefaultCreditCard(txDb, targetCardId, { notify: false });
    await setCreditCardOnboardingCompleted(txDb, true, { notify: false });
    return { created: !activeCard, completed: true };
  });
  if (outcome.created) await notifyDataChanged('accounts');
  if (outcome.completed) await notifyDataChanged('settings');
}
