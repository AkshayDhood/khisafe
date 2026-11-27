import type { DbClient } from '../../../core/database/connection/adapter';
import { notifyDataChanged } from '../../../core/database/initialization/notify';
import { createAccount } from '../../../core/database/repositories/accounts';
import {
  getAppSettings,
  setBankAccountOnboardingCompleted,
  setDefaultAccount,
} from '../../../core/database/repositories/settings';
import { findPredefinedBankByCode } from '../../../shared/constants/indianBanks';
import type { Account } from '../../../shared/types/domain';
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';
import { parseRupeeInput } from '../../../shared/utils/money';
import { ValidationError } from '../../../shared/utils/validation';

export function shouldShowBankOnboarding(input: {
  locked: boolean;
  busy: boolean;
  snapshot: Pick<KhisafeSnapshot, 'bankAccountOnboardingCompleted'> | null;
  widgetAddScreen?: boolean;
  isWidgetAddRoute?: boolean;
}): boolean {
  if (input.locked || input.busy || !input.snapshot) {
    return false;
  }
  if (input.widgetAddScreen || input.isWidgetAddRoute) {
    return false;
  }
  return !input.snapshot.bankAccountOnboardingCompleted;
}

export type OnboardingBankEntry = {
  institutionCode: string;
  openingBalancePaise: number;
};

export function toggleBankSelection(selectedCodes: readonly string[], code: string): string[] {
  const bank = findPredefinedBankByCode(code);
  if (!bank) return [...new Set(selectedCodes)];

  const normalized = bank.institutionCode;
  const deduped = Array.from(new Set(selectedCodes));
  if (deduped.includes(normalized)) {
    return deduped.filter((item) => item !== normalized);
  }
  return [...deduped, normalized];
}

export function parseOptionalOpeningBalancePaise(rawInput: string): number {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return 0;
  }
  try {
    return parseRupeeInput(trimmed, true);
  } catch (cause) {
    throw new ValidationError(
      cause instanceof Error ? cause.message : 'Enter a valid non-negative opening balance',
    );
  }
}

async function assertOnboardingBankInvariants(
  txDb: DbClient,
  defaultAccountId: string | null | undefined,
): Promise<string> {
  const activeBanks = await txDb.all<{ id: string }>(
    `SELECT id FROM accounts WHERE type = 'bank' AND is_archived = 0`,
  );
  if (activeBanks.length === 0) {
    throw new ValidationError('At least one active bank account is required to complete setup');
  }
  const normalizedDefaultId = defaultAccountId?.trim() ?? '';
  if (!normalizedDefaultId || !activeBanks.some((bank) => bank.id === normalizedDefaultId)) {
    throw new ValidationError('Default account must be an active bank account');
  }
  return normalizedDefaultId;
}

export async function skipBankAccountOnboarding(db: DbClient): Promise<void> {
  const outcome = await db.withExclusiveTransaction(async (txDb) => {
    const existingSettings = await getAppSettings(txDb);
    if (existingSettings.bankAccountOnboardingCompleted) {
      return { createdAccount: false, completedNow: false };
    }

    const activeBanks = await txDb.all<{ id: string }>(
      `SELECT id FROM accounts WHERE type = 'bank' AND is_archived = 0 ORDER BY created_at ASC, id ASC`,
    );

    let createdAccount = false;
    let targetDefaultId: string;
    if (activeBanks.length === 0) {
      const genericBank = await createAccount(
        txDb,
        {
          name: 'Bank Account',
          type: 'bank',
          openingBalancePaise: 0,
        },
        { notify: false },
      );
      createdAccount = true;
      targetDefaultId = genericBank.id;
    } else {
      const existingDefault = existingSettings.defaultAccountId;
      targetDefaultId =
        existingDefault && activeBanks.some((bank) => bank.id === existingDefault)
          ? existingDefault
          : activeBanks[0]!.id;
    }

    await assertOnboardingBankInvariants(txDb, targetDefaultId);
    if (existingSettings.defaultAccountId !== targetDefaultId) {
      await setDefaultAccount(txDb, targetDefaultId, { notify: false });
    }
    await setBankAccountOnboardingCompleted(txDb, true, { notify: false });
    return { createdAccount, completedNow: true };
  });

  if (outcome.createdAccount) {
    await notifyDataChanged('accounts');
  }
  if (outcome.completedNow) {
    await notifyDataChanged('settings');
  }
}

export async function completeBankAccountOnboarding(
  db: DbClient,
  input: {
    entries: readonly OnboardingBankEntry[];
    defaultInstitutionCode?: string | null;
  },
): Promise<{ accounts: Account[]; defaultAccountId: string | null }> {
  if (input.entries.length === 0) {
    throw new ValidationError('Select at least one bank account to continue');
  }

  const seenCodes = new Set<string>();
  const normalizedEntries = input.entries.map((entry) => {
    const bank = findPredefinedBankByCode(entry.institutionCode);
    if (!bank) {
      throw new ValidationError(`Unsupported bank selection: ${entry.institutionCode}`);
    }
    if (seenCodes.has(bank.institutionCode)) {
      throw new ValidationError(`${bank.institutionName} can only be selected once`);
    }
    seenCodes.add(bank.institutionCode);
    if (!Number.isSafeInteger(entry.openingBalancePaise) || entry.openingBalancePaise < 0) {
      throw new ValidationError(`Opening balance for ${bank.institutionName} cannot be negative`);
    }
    return { bank, openingBalancePaise: entry.openingBalancePaise };
  });

  const normalizedDefaultCode = input.defaultInstitutionCode?.trim().toUpperCase() || null;
  if (normalizedEntries.length > 1) {
    if (!normalizedDefaultCode || !seenCodes.has(normalizedDefaultCode)) {
      throw new ValidationError('Choose one of your selected banks as your default account');
    }
  }

  const result = await db.withExclusiveTransaction(async (txDb) => {
    const existingSettings = await getAppSettings(txDb);
    if (existingSettings.bankAccountOnboardingCompleted) {
      return { accounts: [], defaultAccountId: existingSettings.defaultAccountId };
    }

    const createdAccounts: Account[] = [];
    for (const item of normalizedEntries) {
      const created = await createAccount(
        txDb,
        {
          name: item.bank.institutionName,
          type: 'bank',
          openingBalancePaise: item.openingBalancePaise,
          institutionCode: item.bank.institutionCode,
          institutionName: item.bank.institutionName,
          lastFourDigits: null,
        },
        { notify: false },
      );
      createdAccounts.push(created);
    }

    const targetAccount =
      createdAccounts.length === 1
        ? createdAccounts[0]
        : createdAccounts.find((account) => account.institutionCode === normalizedDefaultCode);

    if (!targetAccount) {
      throw new ValidationError('Choose one of your selected banks as your default account');
    }

    await assertOnboardingBankInvariants(txDb, targetAccount.id);
    await setDefaultAccount(txDb, targetAccount.id, { notify: false });
    await setBankAccountOnboardingCompleted(txDb, true, { notify: false });

    return {
      accounts: createdAccounts,
      defaultAccountId: targetAccount.id,
    };
  });

  if (result.accounts.length > 0) {
    await notifyDataChanged('accounts');
    await notifyDataChanged('settings');
  }

  return result;
}
