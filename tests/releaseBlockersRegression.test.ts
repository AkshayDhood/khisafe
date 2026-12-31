import { describe, expect, it } from '@jest/globals';
import { suggestCreditCardAccountId } from '../src/features/sms-import/services/smsAccountSuggestion';
import type { Account } from '../src/shared/types/domain';

declare const require: (id: string) => unknown;
declare const __dirname: string;

const fs = require('node:fs') as {
  readFileSync: (targetPath: string, encoding: string) => string;
};
const path = require('node:path') as {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
};

const ROOT_DIR = path.resolve(__dirname, '..');

function makeAccount(overrides: Partial<Account> & Pick<Account, 'id' | 'name' | 'type'>): Account {
  return {
    id: overrides.id,
    name: overrides.name,
    type: overrides.type,
    openingBalancePaise: 0,
    creditLimitPaise: overrides.type === 'credit_card' ? 100000 : null,
    isArchived: false,
    institutionCode: null,
    institutionName: null,
    lastFourDigits: null,
    billingCycleClosingDay: null,
    paymentDueDay: null,
    advanceReminderEnabled: false,
    reminderDaysBefore: 3,
    dueDateReminderEnabled: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('Release blocker regressions (P0-3, P0-4)', () => {
  it('P0-3: discloses plaintext Vault backup export, accurate merge restore wording, and uninstall data loss', () => {
    const settingsScreen = fs.readFileSync(
      path.join(ROOT_DIR, 'src', 'features', 'settings', 'screens', 'SettingsScreen.tsx'),
      'utf8',
    );
    const mainContent = fs.readFileSync(
      path.join(ROOT_DIR, 'src', 'presentation', 'KhisafeMainContent.tsx'),
      'utf8',
    );
    const backupOperations = fs.readFileSync(
      path.join(ROOT_DIR, 'src', 'presentation', 'backupOperations.ts'),
      'utf8',
    );

    // Outdated "replaces current app data / ledger" copy must not exist
    expect(settingsScreen).not.toContain('Restoring replaces current app data.');
    expect(settingsScreen).not.toContain('Restoring replaces the current ledger.');

    // Merge restore wording in both Settings tabs and importBackup confirmation
    expect(settingsScreen).toContain('Normal restore merges backup records');
    expect(settingsScreen).toContain('Records absent from the backup are not deleted.');
    expect(mainContent).toContain('Records absent from the backup are not deleted.');

    // Uninstall and clear-data warning in Settings
    expect(settingsScreen.replace(/\s+/g, ' ')).toContain(
      'Uninstalling Khisafe or clearing its app data can permanently delete your locally stored financial and Vault data. Export a backup before doing so.',
    );

    // Plaintext Vault backup export confirmation before calling createBackup
    expect(mainContent).toContain('Export unencrypted backup?');
    expect(mainContent).toContain('readable (plaintext) form');
    const exportIdx = mainContent.indexOf('async function exportBackup()');
    const alertIdx = mainContent.indexOf("'Export unencrypted backup?'", exportIdx);
    const snapshotTransactionIdx = backupOperations.indexOf('db.withTransaction(');
    const snapshotBackupIdx = backupOperations.indexOf('createBackup(transactionDb)');
    expect(alertIdx).toBeGreaterThan(exportIdx);
    expect(snapshotTransactionIdx).toBeGreaterThan(-1);
    expect(snapshotBackupIdx).toBeGreaterThan(snapshotTransactionIdx);
  });

  it('P0-4A: credit card sender registry has no duplicate bank/card headers and Kotlin card matching never guesses mismatched cards', () => {
    const registryKt = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'sms', 'parser', 'BankSenderRegistry.kt'),
      'utf8',
    );
    const parserKt = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'sms', 'parser', 'BankSmsParser.kt'),
      'utf8',
    );
    const receiverKt = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'sms', 'receiver', 'BankSmsReceiver.kt'),
      'utf8',
    );

    // Duplicate card headers removed from bankSenderIds
    const bankBlock = registryKt.slice(
      registryKt.indexOf('private val bankSenderIds'),
      registryKt.indexOf('private val creditCardSenderIds'),
    );
    expect(bankBlock).not.toContain('"HDFCCC"');
    expect(bankBlock).not.toContain('"SBICRD"');
    expect(bankBlock).not.toContain('"BOBCRD"');

    // Parser recognizes card spend without literal "credit card", uses isCreditCardSender, and separates CC payment card digits
    expect(parserKt).toContain('BankSenderRegistry.isCreditCardSender(sender)');
    expect(parserKt).toContain('cardSpendPattern');
    expect(parserKt).toContain('cardAccountPattern');
    expect(parserKt).toContain('if (type == "credit_card_payment") cardMaskedDigits');

    // Receiver delegates credit card matching to SmsAccountMatcher and never guesses mismatched cards
    const suggestCardBlock = receiverKt.slice(
      receiverKt.indexOf('private fun suggestCreditCardAccountId'),
      receiverKt.indexOf('private fun suggestRefundLinkedTransactionId'),
    );
    expect(suggestCardBlock).toContain('return SmsAccountMatcher.suggestCreditCardAccountId(');
    expect(suggestCardBlock).not.toContain('cards.singleOrNull()');
    const matcherCardBlock = receiverKt.slice(
      receiverKt.indexOf('fun suggestCreditCardAccountId('),
      receiverKt.indexOf('fun suggestAccountId('),
    );
    expect(matcherCardBlock).not.toContain('activeCards.singleOrNull()');
    expect(matcherCardBlock).toContain('if (lastFour == null && scopedCards.size == 1)');
    expect(matcherCardBlock).toContain('return scopedCards[0].id');
    expect(matcherCardBlock).toContain('return null');

    // JS suggestion helper enforces the same no-guess rule for mismatched card digits
    const singleCard = [makeAccount({ id: 'cc-1', name: 'HDFC Card 1234', type: 'credit_card' })];
    expect(suggestCreditCardAccountId(singleCard, 'XXXX5678')).toBeNull();
    expect(suggestCreditCardAccountId(singleCard, 'XXXX1234')).toBe('cc-1');
  });

  it('P0-4B/C/D/E: incomplete auto-adds fall back to pending review, replay preserves matchText, transfers require both accounts, and referencePattern requires digits', () => {
    const parserKt = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'sms', 'parser', 'BankSmsParser.kt'),
      'utf8',
    );
    const receiverKt = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'sms', 'receiver', 'BankSmsReceiver.kt'),
      'utf8',
    );
    const queueKt = fs.readFileSync(
      path.join(
        ROOT_DIR,
        'plugins',
        'android',
        'native',
        'sms',
        'processing',
        'DeferredSmsQueue.kt',
      ),
      'utf8',
    );

    // No auto_add_incomplete dead-end loop; parsed confidence reaches the native policy helper.
    expect(receiverKt).not.toContain('"auto_add_incomplete"');
    expect(receiverKt).toContain('canAutoAddSmsTransaction(');
    expect(receiverKt).toContain('confidence = parsed.confidence,');

    // Transfer counterparty requires matched secondaryMaskedAccount, never blind ORDER BY created_at LIMIT 1
    const counterpartyBlock = receiverKt.slice(
      receiverKt.indexOf('private fun suggestCounterpartyAccountId'),
      receiverKt.indexOf('private fun suggestCreditCardAccountId'),
    );
    expect(counterpartyBlock).toContain('secondaryMaskedAccount?.filter');
    expect(counterpartyBlock).not.toContain('ORDER BY created_at LIMIT 1');

    // DeferredSmsQueue v7 scrubs matchText on write while retaining the field for legacy decode
    expect(queueKt).toContain('val matchText: String? = null');
    expect(queueKt).toContain('matchText = null');
    expect(receiverKt).toContain('deferred.matchText ?: deferred.parsed.merchant.orEmpty()');

    // referencePattern requires at least one digit so "reference number" never matches
    expect(parserKt).toContain('(?=[A-Z0-9-]*\\d)([A-Z0-9-]{6,30})');
  });
});
