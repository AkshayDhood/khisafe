import { PREDEFINED_INDIAN_BANKS } from '../../../shared/constants/indianBanks';
import type { Choice } from '../../../shared/types/appTypes';
import type { Account } from '../../../shared/types/domain';
import { paiseToRupeeInput } from '../../../shared/utils/money';

export function buildBankPresetChoices(): Choice[] {
  return [
    { label: 'Generic (no bank)', value: '' },
    ...PREDEFINED_INDIAN_BANKS.map((bank) => ({
      label: bank.shortName,
      value: bank.institutionCode,
    })),
    { label: 'Other bank', value: '__CUSTOM__' },
  ];
}

export function buildEditAccountInitialValues(
  account: Account,
  initialBankPreset: string,
): Record<string, string> {
  return {
    name: account.name,
    bankPreset: initialBankPreset,
    customInstitutionName:
      initialBankPreset === '__CUSTOM__' ? (account.institutionName ?? '') : '',
    lastFourDigits: account.lastFourDigits ?? '',
    openingBalance: paiseToRupeeInput(account.openingBalancePaise),
    creditLimit:
      account.creditLimitPaise == null ? '' : paiseToRupeeInput(account.creditLimitPaise),
    billingCycleClosingDay:
      account.billingCycleClosingDay == null ? '' : String(account.billingCycleClosingDay),
    paymentDueDay: account.paymentDueDay == null ? '' : String(account.paymentDueDay),
    advanceReminderEnabled: account.advanceReminderEnabled ? '1' : '0',
    ccReminderDaysBefore: String(account.reminderDaysBefore),
    dueDateReminderEnabled: account.dueDateReminderEnabled ? '1' : '0',
  };
}
