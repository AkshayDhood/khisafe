import { useEffect, useState } from 'react';
import { BackHandler, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { showAppAlert } from '../../../shared/components/AppDialog';
import {
  setHideAmounts,
  setSmsAutoAddTransactionsEnabled,
} from '../../../core/database/repositories';
import type { DbClient } from '../../../core/database/connection/adapter';
import { exportTransactionsCsv } from '../../../services/export/csv';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import {
  AccountsSettingsCard,
  CategoriesSettingsCard,
  RecurringRemindersList,
  VaultCategoriesSettingsCard,
} from './SettingsManagementCards';
import SettingsCategoryCard from '../components/SettingsCategoryCard';
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';
import type {
  Account,
  Category,
  RecurringTransaction,
  ThemeMode,
} from '../../../shared/types/domain';
import type { VaultCategory } from '../../../core/vault/types';
import { smsFailureMessage, smsStatusMessage } from '../../../shared/presentation';
import { type Palette, makeStyles } from '../../../shared/theme/makeStyles';
import GoogleAccountSettingsCard from './GoogleAccountSettingsCard';
import GoogleDriveBackupSettingsCard from './GoogleDriveBackupSettingsCard';
import { useGoogleAuth } from '../../../providers/GoogleAuthContext';
import type { GoogleDriveBackupController } from '../../../providers/GoogleDriveBackupContext';
import type { GoogleGmailController } from '../../../providers/GoogleGmailContext';
import {
  formatGmailSearchWindowLabel,
  GMAIL_SYNC_INTERVAL_HOURS_OPTIONS,
  getGmailSyncStatusSummary,
  type GmailSyncSummary,
  type GmailSyncWindowKind,
} from '../../../services/gmail/gmailSyncState';
import type { BackupPayload } from '../../../services/backup/backup';
import type { BackupLockHandle } from '../../../services/backup/backupOperationLock';

function formatGmailSyncAlert(result: {
  mode?: GmailSyncSummary['mode'];
  windowKind?: GmailSyncWindowKind;
  windowStartAt?: string | null;
  windowEndAt?: string | null;
  discoveredMessages?: number;
  checkedMessages: number;
  fullMessagesFetched?: number;
  nonBankSendersSkipped: number;
  filterRejectedMessages: number;
  attachmentsSkipped: number;
  parserSkippedMessages: number;
  permanentlyDeletedSkipped?: number;
  outsideSevenDayWindow?: number;
  parsedMessages?: number;
  parsedTransactions: number;
  insertedTransactions: number;
  duplicateTransactions: number;
  failedMessages: number;
  retryPendingMessages: number;
  retryIdsSelected?: number;
  retryFetchSuccesses?: number;
  retryFetchFailures?: number;
  attentionMessages: number;
  partial: boolean;
  status?: GmailSyncSummary['status'];
}): { title: string; summary: string } {
  const windowLabel = formatGmailSearchWindowLabel(result);
  const discoveredCount = result.discoveredMessages ?? result.checkedMessages;
  const fullFetchedCount = result.fullMessagesFetched ?? 0;
  const deletedSkippedCount = result.permanentlyDeletedSkipped ?? 0;
  const outsideWindowCount = result.outsideSevenDayWindow ?? 0;
  const parsedMessagesCount = result.parsedMessages ?? 0;
  const retryIdsSelected = result.retryIdsSelected ?? 0;
  const retryFetchSuccesses = result.retryFetchSuccesses ?? 0;
  const retryFetchFailures = result.retryFetchFailures ?? 0;

  const diagnosticLines: string[] = [
    `Window: ${windowLabel}`,
    `Discovered: ${discoveredCount} · Inspected: ${result.checkedMessages}`,
  ];
  if (fullFetchedCount > 0) diagnosticLines.push(`Full messages fetched: ${fullFetchedCount}`);
  if (result.nonBankSendersSkipped > 0) {
    diagnosticLines.push(`Non-bank senders skipped: ${result.nonBankSendersSkipped}`);
  }
  if (result.filterRejectedMessages > 0) {
    diagnosticLines.push(`Eligibility filter rejected: ${result.filterRejectedMessages}`);
  }
  if (result.attachmentsSkipped > 0) {
    diagnosticLines.push(`Attachments/MIME skipped: ${result.attachmentsSkipped}`);
  }
  if (result.parserSkippedMessages > 0) {
    diagnosticLines.push(`Parser skipped: ${result.parserSkippedMessages}`);
  }
  if (parsedMessagesCount > 0 || result.parsedTransactions > 0) {
    diagnosticLines.push(
      `Parsed: ${result.parsedTransactions} transaction(s) from ${parsedMessagesCount} email(s)`,
    );
  }
  diagnosticLines.push(
    `Added: ${result.insertedTransactions} · Duplicates: ${result.duplicateTransactions}`,
  );
  if (result.failedMessages > 0) {
    diagnosticLines.push(`Fetch failures: ${result.failedMessages}`);
  }
  if (deletedSkippedCount > 0) {
    diagnosticLines.push(`Deleted skipped: ${deletedSkippedCount}`);
  }
  if (outsideWindowCount > 0) {
    diagnosticLines.push(`Outside 7-day window: ${outsideWindowCount}`);
  }
  if (retryIdsSelected > 0) {
    diagnosticLines.push(`Retries: ${retryFetchSuccesses} succeeded, ${retryFetchFailures} failed`);
  }
  if (result.retryPendingMessages > 0) {
    diagnosticLines.push(`Queued for retry: ${result.retryPendingMessages}`);
  }
  if (result.attentionMessages > 0) {
    diagnosticLines.push(`Need attention: ${result.attentionMessages}`);
  }

  let title = 'Gmail sync complete';
  let headline: string;
  if (result.status === 'failed' && !result.partial) {
    title = 'Gmail sync failed';
    headline = `Could not complete Gmail synchronization for the ${windowLabel}.`;
  } else if (result.partial) {
    title = 'Gmail sync partially completed';
    headline = 'Some emails could not be processed and will be retried on the next sync.';
  } else if (result.attentionMessages > 0) {
    title = 'Gmail sync completed with attention needed';
    headline = `${result.attentionMessages} bank email(s) could not be parsed after retries.`;
  } else if (result.insertedTransactions > 0 || result.duplicateTransactions > 0) {
    headline = `Added ${result.insertedTransactions} pending transaction(s), skipped ${result.duplicateTransactions} duplicate(s).`;
  } else if (discoveredCount <= 0 && result.checkedMessages <= 0) {
    headline = `No emails were discovered in the ${windowLabel}.`;
  } else if (
    result.checkedMessages - result.nonBankSendersSkipped - result.filterRejectedMessages <=
    0
  ) {
    headline = `No eligible bank transaction emails were found in the ${windowLabel}.`;
  } else {
    headline = `Eligible bank emails were inspected in the ${windowLabel}, but no new transactions were created.`;
  }

  return { title, summary: `${headline}\n\n${diagnosticLines.join('\n')}` };
}

type SettingsPage =
  | 'general'
  | 'accounts'
  | 'google_account'
  | 'transactions'
  | 'notifications'
  | 'budgets'
  | 'backup'
  | 'vault_categories';

type Props = {
  snapshot: KhisafeSnapshot;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  accountBalances: { account: Account; balance: number }[];
  smsPermissionGranted: boolean;
  dbAction: (action: (db: DbClient) => Promise<void>) => Promise<boolean>;
  toggleSmsDetection: (enabled: boolean) => void;
  toggleNotifications: (enabled: boolean) => void;
  editNotificationTime: () => void;
  addBudget: () => void;
  addRecurring?: () => void;
  confirmRecurring?: (item: RecurringTransaction) => void;
  addAccount: () => void;
  editAccount: (account: Account) => void;
  addCategory: () => void;
  editCategory: (category: Category) => void;
  exportBackup: () => Promise<void>;
  importBackup: () => Promise<void>;
  restoringBackup?: boolean;
  restoringLocalBackup?: boolean;
  exportingLocalBackup?: boolean;
  restoreDriveBackup?: (backup: BackupPayload, lock?: BackupLockHandle) => Promise<void>;
  exportFile: (filename: string, content: string, mimeType: string) => Promise<void>;
  openDatabase: () => Promise<DbClient>;
  currentDate: string;
  confirmClearFinancialData: () => void;
  confirmClearVaultData?: () => void;
  onOpenPendingTransactions: () => void;
  onOpenCustomSmsRules: () => void;
  onOpenRecurringReminders: () => void;
  onOpenTransactions: () => void;
  onOpenAccounts?: () => void;
  onOpenCategories?: () => void;
  module?: 'finance' | 'vault';
  vaultCategories?: VaultCategory[];
  addVaultCategory?: () => void;
  editVaultCategory?: (category: VaultCategory) => void;
  deleteVaultCategory?: (category: VaultCategory) => void;
  driveBackup?: GoogleDriveBackupController | null;
  gmail?: GoogleGmailController | null;
};

export default function SettingsScreen({
  snapshot,
  themeMode,
  onThemeChange,
  colors,
  styles,
  accountBalances,
  smsPermissionGranted,
  dbAction,
  toggleSmsDetection,
  toggleNotifications,
  editNotificationTime,
  addBudget,
  addRecurring,
  confirmRecurring,
  addAccount,
  editAccount,
  addCategory,
  editCategory,
  exportBackup,
  importBackup,
  restoringBackup = false,
  restoringLocalBackup = false,
  exportingLocalBackup = false,
  restoreDriveBackup,
  exportFile,
  openDatabase,
  currentDate,
  confirmClearFinancialData,
  confirmClearVaultData,
  onOpenPendingTransactions,
  onOpenCustomSmsRules,
  onOpenRecurringReminders,
  onOpenTransactions,
  onOpenAccounts,
  onOpenCategories,
  module = 'finance',
  vaultCategories,
  addVaultCategory,
  editVaultCategory,
  deleteVaultCategory,
  driveBackup,
  gmail,
}: Props) {
  const googleAuth = useGoogleAuth();
  const [activePage, setActivePage] = useState<SettingsPage | null>(null);

  useEffect(() => {
    setActivePage(null);
  }, [module]);

  useEffect(() => {
    if (!activePage) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setActivePage(null);
      return true;
    });
    return () => subscription.remove();
  }, [activePage]);

  const pendingManualResult = gmail?.pendingManualResult ?? null;
  const acknowledgeManualResult = gmail?.acknowledgeManualResult;
  useEffect(() => {
    if (!pendingManualResult || !acknowledgeManualResult) return;
    const { title, summary } = formatGmailSyncAlert(pendingManualResult);
    acknowledgeManualResult(pendingManualResult.workRequestId);
    showAppAlert(title, summary);
  }, [acknowledgeManualResult, pendingManualResult]);

  const themeLabel = themeMode[0].toUpperCase() + themeMode.slice(1);
  const activeAccountsCount = snapshot.accounts.filter((a) => !a.isArchived).length;
  const activeCategoriesCount = snapshot.categories.filter((c) => !c.isArchived).length;
  const pendingCount = snapshot.pendingTransactions.length;
  const smsActive = snapshot.smsDetectionEnabled && smsPermissionGranted;
  const gmailConnected = Boolean(
    gmail?.state.account && gmail.state.status !== 'reconnect_required',
  );
  const driveConnected = Boolean(driveBackup?.state.account);
  const vaultCategoriesCount = vaultCategories?.length ?? 0;

  const pageTitles: Record<SettingsPage, string> = {
    general: 'General',
    accounts: 'Accounts & Categories',
    google_account: 'Google Account',
    transactions: 'Transactions',
    notifications: 'Reminders & Notifications',
    budgets: 'Budgets & Recurring',
    backup: 'Backup & Restore',
    vault_categories: 'Vault Categories',
  };

  function renderStickyHeader() {
    if (activePage === null) {
      return (
        <StickyScreenHeader>
          <View style={styles.header}>
            <View>
              <Text style={styles.eyebrow}>PREFERENCES</Text>
              <Text style={styles.pageTitle}>Settings</Text>
            </View>
          </View>
        </StickyScreenHeader>
      );
    }
    return (
      <StickyScreenHeader>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to Settings"
            onPress={() => setActivePage(null)}
            style={({ pressed }) => [styles.headerIcon, pressed && { opacity: 0.75 }]}
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={styles.eyebrow}>SETTINGS</Text>
            <Text style={styles.pageTitle}>{pageTitles[activePage]}</Text>
          </View>
        </View>
      </StickyScreenHeader>
    );
  }

  function renderNotificationsCard(detailText: string) {
    return (
      <Card styles={styles}>
        <SectionHeading title="Notifications" styles={styles} />
        <SettingRow
          label="Enable notifications"
          detail={snapshot.notificationsEnabled ? detailText : 'Notifications are off'}
          styles={styles}
        >
          <Switch
            value={snapshot.notificationsEnabled}
            onValueChange={toggleNotifications}
            trackColor={{ true: colors.accent }}
          />
        </SettingRow>
        <Button
          label={`Daily reminder time · ${snapshot.notificationTime}`}
          secondary
          onPress={editNotificationTime}
          styles={styles}
          colors={colors}
        />
      </Card>
    );
  }

  function renderGoogleAccountPage() {
    return (
      <GoogleAccountSettingsCard
        driveBackup={driveBackup}
        gmail={gmail}
        styles={styles}
        colors={colors}
      />
    );
  }

  function renderBackupPage(isVault: boolean) {
    return (
      <>
        {driveBackup ? (
          <GoogleDriveBackupSettingsCard
            backup={driveBackup}
            styles={styles}
            colors={colors}
            onRestoreDriveBackup={restoreDriveBackup}
            restoringBackup={restoringBackup}
          />
        ) : null}

        <Card styles={styles}>
          <SectionHeading title={isVault ? 'Backup & restore' : 'Backup & Data'} styles={styles} />
          <Button
            label={exportingLocalBackup ? 'Creating local backup…' : 'Create full backup'}
            disabled={exportingLocalBackup}
            onPress={() => void exportBackup()}
            styles={styles}
            colors={colors}
          />
          <Button
            label={restoringLocalBackup ? 'Restoring local backup…' : 'Restore from backup'}
            secondary
            disabled={restoringLocalBackup}
            styles={styles}
            colors={colors}
            onPress={() =>
              showAppAlert(
                'Restore local data?',
                'Choose a backup file. Normal restore merges backup records into your existing ledger and Vault: matching records are updated, backup-only records are added, and existing local-only records are preserved. Records absent from the backup are not deleted.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Choose file', onPress: () => void importBackup() },
                ],
              )
            }
          />
          {!isVault ? (
            <Button
              label="Export transactions as CSV"
              secondary
              styles={styles}
              colors={colors}
              onPress={() =>
                void openDatabase()
                  .then(exportTransactionsCsv)
                  .then((csv) =>
                    exportFile(`expense-transactions-${currentDate}.csv`, csv, 'text/csv'),
                  )
                  .catch((cause: unknown) =>
                    showAppAlert(
                      'CSV export failed',
                      cause instanceof Error ? cause.message : 'Could not export transactions',
                    ),
                  )
              }
            />
          ) : null}
          {isVault ? (
            confirmClearVaultData ? (
              <Button
                label="Clear all Vault data"
                secondary
                onPress={confirmClearVaultData}
                styles={styles}
                colors={colors}
              />
            ) : null
          ) : (
            <Button
              label="Clear all finance data"
              secondary
              onPress={confirmClearFinancialData}
              styles={styles}
              colors={colors}
            />
          )}
          <Text style={styles.smallMuted}>
            {isVault
              ? 'Backups are saved locally in readable plaintext, including Vault items. Store them securely. Uninstalling Khisafe or clearing its app data can permanently delete your locally stored financial and Vault data. Export a backup before doing so.'
              : 'Backups and exports are saved locally to the location you choose. Backups contain readable financial and Vault data in plaintext. Uninstalling Khisafe or clearing its app data can permanently delete your locally stored financial and Vault data. Export a backup before doing so.'}
          </Text>
        </Card>
      </>
    );
  }

  // Vault Settings
  if (module === 'vault') {
    return (
      <View style={styles.screen}>
        {renderStickyHeader()}
        <ScrollView
          contentContainerStyle={[styles.content, { paddingTop: 4 }]}
          showsVerticalScrollIndicator={false}
        >
          {activePage === null ? (
            <>
              <SettingsCategoryCard
                icon="folder-key-outline"
                title="Vault Categories"
                description={`${vaultCategoriesCount} ${vaultCategoriesCount === 1 ? 'category' : 'categories'} · Organize saved Vault items`}
                onPress={() => setActivePage('vault_categories')}
                styles={styles}
                colors={colors}
              />

              <SettingsCategoryCard
                icon="tune-variant"
                title="General"
                description={`Theme: ${themeLabel}`}
                onPress={() => setActivePage('general')}
                styles={styles}
                colors={colors}
              />

              <SettingsCategoryCard
                icon="bell-outline"
                title="Reminders & Notifications"
                description={
                  snapshot.notificationsEnabled
                    ? `On · Daily reminder at ${snapshot.notificationTime}`
                    : 'Off · Tap to configure reminders'
                }
                onPress={() => setActivePage('notifications')}
                styles={styles}
                colors={colors}
              />

              {driveBackup ? (
                <SettingsCategoryCard
                  icon="google"
                  title="Google Account"
                  description={
                    driveBackup.state.account?.email
                      ? `${driveBackup.state.account.email} · Manage your connected Google account.`
                      : 'Manage your connected Google account.'
                  }
                  onPress={() => setActivePage('google_account')}
                  styles={styles}
                  colors={colors}
                />
              ) : null}

              <SettingsCategoryCard
                icon="cloud-sync-outline"
                title="Backup & Restore"
                description={
                  driveConnected
                    ? `Google Drive & local backups`
                    : 'Google Drive, local backup, restore & clear data'
                }
                onPress={() => setActivePage('backup')}
                styles={styles}
                colors={colors}
              />
            </>
          ) : activePage === 'google_account' ? (
            renderGoogleAccountPage()
          ) : activePage === 'vault_categories' ? (
            <VaultCategoriesSettingsCard
              vaultCategories={vaultCategories ?? []}
              styles={styles}
              colors={colors}
              addVaultCategory={addVaultCategory ?? (() => {})}
              editVaultCategory={editVaultCategory ?? (() => {})}
              deleteVaultCategory={deleteVaultCategory ?? (() => {})}
            />
          ) : activePage === 'general' ? (
            <Card styles={styles}>
              <SectionHeading title="Theme" styles={styles} />
              <ChoiceRow
                choices={['system', 'light', 'dark'].map((value) => ({
                  label: value[0].toUpperCase() + value.slice(1),
                  value,
                }))}
                selected={themeMode}
                onSelect={(value) => onThemeChange(value as ThemeMode)}
                styles={styles}
              />
            </Card>
          ) : activePage === 'notifications' ? (
            renderNotificationsCard('Reminders are scheduled at the selected time')
          ) : (
            renderBackupPage(true)
          )}
        </ScrollView>
      </View>
    );
  }

  // Finance Settings
  const transactionSummaryParts: string[] = [];
  if (smsActive) transactionSummaryParts.push('SMS on');
  if (gmailConnected && gmail?.detectionEnabled) transactionSummaryParts.push('Email on');
  if (pendingCount > 0) transactionSummaryParts.push(`${pendingCount} pending`);
  const transactionDescription =
    transactionSummaryParts.length > 0
      ? `${transactionSummaryParts.join(' · ')} · Rules & sync`
      : 'SMS, email detection, rules & pending queue';

  return (
    <View style={styles.screen}>
      {renderStickyHeader()}
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 4 }]}
        showsVerticalScrollIndicator={false}
      >
        {activePage === null ? (
          <>
            <SettingsCategoryCard
              icon="tune-variant"
              title="General"
              description={`Theme: ${themeLabel} · ${snapshot.hideAmounts ? 'Amounts hidden' : 'Amounts visible'}`}
              onPress={() => setActivePage('general')}
              styles={styles}
              colors={colors}
            />

            <SettingsCategoryCard
              icon="bank-outline"
              title="Accounts & Categories"
              description={`${activeAccountsCount} active ${activeAccountsCount === 1 ? 'account' : 'accounts'} · ${activeCategoriesCount} ${activeCategoriesCount === 1 ? 'category' : 'categories'}`}
              onPress={() => setActivePage('accounts')}
              styles={styles}
              colors={colors}
            />

            {driveBackup ? (
              <SettingsCategoryCard
                icon="google"
                title="Google Account"
                description={
                  driveBackup.state.account?.email
                    ? `${driveBackup.state.account.email} · Manage your connected Google account.`
                    : 'Manage your connected Google account.'
                }
                onPress={() => setActivePage('google_account')}
                styles={styles}
                colors={colors}
              />
            ) : null}

            <SettingsCategoryCard
              icon="swap-horizontal-circle-outline"
              title="Transactions"
              description={transactionDescription}
              onPress={() => setActivePage('transactions')}
              styles={styles}
              colors={colors}
            />

            <SettingsCategoryCard
              icon="bell-outline"
              title="Reminders & Notifications"
              description={
                snapshot.notificationsEnabled
                  ? `On · Daily reminder at ${snapshot.notificationTime}`
                  : 'Off · Loan, recurring & deposit reminders'
              }
              onPress={() => setActivePage('notifications')}
              styles={styles}
              colors={colors}
            />

            <SettingsCategoryCard
              icon="calendar-clock-outline"
              title="Budgets & Recurring"
              description="Monthly budget limits & recurring reminders"
              onPress={() => setActivePage('budgets')}
              styles={styles}
              colors={colors}
            />

            <SettingsCategoryCard
              icon="cloud-sync-outline"
              title="Backup & Restore"
              description={
                driveConnected
                  ? 'Google Drive, local backup & CSV export'
                  : 'Google Drive, local backup, CSV export & data'
              }
              onPress={() => setActivePage('backup')}
              styles={styles}
              colors={colors}
            />
          </>
        ) : activePage === 'google_account' ? (
          renderGoogleAccountPage()
        ) : activePage === 'general' ? (
          <Card styles={styles}>
            <SectionHeading title="Privacy & Appearance" styles={styles} />
            <SettingRow
              label="Hide monetary amounts"
              detail="Mask balances across the app"
              styles={styles}
            >
              <Switch
                value={snapshot.hideAmounts}
                onValueChange={(value) => void dbAction((db) => setHideAmounts(db, value))}
                trackColor={{ true: colors.accent }}
              />
            </SettingRow>
            <Text style={styles.formLabel}>Theme</Text>
            <ChoiceRow
              choices={['system', 'light', 'dark'].map((value) => ({
                label: value[0].toUpperCase() + value.slice(1),
                value,
              }))}
              selected={themeMode}
              onSelect={(value) => onThemeChange(value as ThemeMode)}
              styles={styles}
            />
          </Card>
        ) : activePage === 'accounts' ? (
          <>
            <AccountsSettingsCard
              snapshot={snapshot}
              styles={styles}
              colors={colors}
              accountBalances={accountBalances}
              dbAction={dbAction}
              addAccount={addAccount}
              editAccount={editAccount}
              onOpenTransactions={onOpenTransactions}
              openDatabase={openDatabase}
            />

            <CategoriesSettingsCard
              snapshot={snapshot}
              styles={styles}
              colors={colors}
              dbAction={dbAction}
              addCategory={addCategory}
              editCategory={editCategory}
            />
          </>
        ) : activePage === 'transactions' ? (
          <>
            <Card styles={styles}>
              <SectionHeading title="Detection & Automation" styles={styles} />
              <SettingRow
                label="Detect SMS Transactions"
                detail={
                  smsPermissionGranted
                    ? 'Automatically detect supported bank and financial SMS messages locally'
                    : snapshot.smsDetectionEnabled
                      ? 'Permission is missing or revoked; SMS detection is paused'
                      : 'Enable to request Android SMS permission'
                }
                styles={styles}
              >
                <Switch
                  value={snapshot.smsDetectionEnabled && smsPermissionGranted}
                  onValueChange={toggleSmsDetection}
                  trackColor={{ true: colors.accent }}
                />
              </SettingRow>
              <SettingRow
                label="Detect Email Transactions"
                detail={
                  gmailConnected
                    ? 'Automatically detect supported financial transaction emails from Gmail (read-only)'
                    : 'Connect Google with Gmail read-only permission to enable email detection'
                }
                styles={styles}
              >
                <Switch
                  value={Boolean(gmailConnected && gmail?.detectionEnabled)}
                  disabled={!gmail || !gmailConnected}
                  onValueChange={(enabled) => {
                    if (!gmail) return;
                    void gmail
                      .setDetectionEnabled(enabled)
                      .catch((cause: unknown) =>
                        showAppAlert(
                          'Email setting update failed',
                          cause instanceof Error
                            ? cause.message
                            : 'Could not update email transaction detection.',
                        ),
                      );
                  }}
                  trackColor={{ true: colors.accent }}
                />
              </SettingRow>
              <SettingRow
                label="Auto Add Transactions"
                detail={
                  smsActive
                    ? 'Automatically add eligible detected SMS transactions to your ledger'
                    : 'Enable Detect SMS Transactions to use Auto Add (email transactions always require review)'
                }
                styles={styles}
              >
                <Switch
                  value={snapshot.smsAutoAddTransactionsEnabled}
                  disabled={!smsActive}
                  onValueChange={(enabled) =>
                    void dbAction((db) => setSmsAutoAddTransactionsEnabled(db, enabled))
                  }
                  trackColor={{ true: colors.accent }}
                />
              </SettingRow>
              {gmailConnected && gmail?.detectionEnabled ? (
                <View style={{ gap: 6 }}>
                  <Text style={styles.bodyText}>
                    Automatic Gmail Sync ({gmail.syncIntervalHours}{' '}
                    {gmail.syncIntervalHours === 1 ? 'hour' : 'hours'})
                  </Text>
                  <Text style={styles.smallMuted}>
                    Choose how frequently Khisafe automatically checks Gmail for new bank
                    transaction emails.
                  </Text>
                  <ChoiceRow
                    choices={GMAIL_SYNC_INTERVAL_HOURS_OPTIONS.map((hours) => ({
                      value: String(hours),
                      label: `${hours} hr`,
                    }))}
                    selected={String(gmail.syncIntervalHours)}
                    disabled={Boolean(googleAuth?.connecting)}
                    onSelect={(value) => {
                      const hours = Number(value);
                      void gmail
                        .setSyncIntervalHours(hours)
                        .catch((cause: unknown) =>
                          showAppAlert(
                            'Gmail interval update failed',
                            cause instanceof Error
                              ? cause.message
                              : 'Could not update the automatic Gmail sync interval.',
                          ),
                        );
                    }}
                    styles={styles}
                  />
                </View>
              ) : null}
              <Text style={styles.smallMuted}>
                • SMS: Detected locally on your device when bank messages arrive; no internet
                required.
              </Text>
              {gmailConnected && gmail?.detectionEnabled ? (
                <Text style={styles.smallMuted}>
                  • Email: Gmail syncs automatically every {gmail.syncIntervalHours}{' '}
                  {gmail.syncIntervalHours === 1 ? 'hour' : 'hours'} when online and catches up for
                  a maximum of 7 days after being offline.
                </Text>
              ) : null}
              <Text style={styles.smallMuted}>
                • Auto Add: Automatically adds eligible SMS transactions to your ledger; email
                transactions always appear in Pending Transactions for review.
              </Text>
              <Text style={styles.smallMuted}>
                SMS status: {smsPermissionGranted ? 'Permission granted' : 'Permission missing'} ·{' '}
                {smsStatusMessage(snapshot.smsLastProcessingStatus)}
              </Text>
              {snapshot.smsLastFailureReason ? (
                <Text style={styles.errorText}>
                  {smsFailureMessage(snapshot.smsLastFailureReason)}
                </Text>
              ) : null}
              {(() => {
                if (!gmail) {
                  return <Text style={styles.smallMuted}>Gmail status: Unavailable</Text>;
                }
                if (!gmail.state.account) {
                  return <Text style={styles.smallMuted}>Gmail status: Disconnected</Text>;
                }
                const statusSummary = getGmailSyncStatusSummary(gmail);
                const isPartialOrFailed =
                  statusSummary.statusLabel === 'Partially completed' ||
                  statusSummary.statusLabel === 'Failed' ||
                  statusSummary.statusLabel === 'Cancelled';
                const lastSuccessText = statusSummary.lastSuccessfulAt
                  ? new Date(statusSummary.lastSuccessfulAt).toLocaleString()
                  : null;
                const lastAttemptText = statusSummary.lastAttemptAt
                  ? new Date(statusSummary.lastAttemptAt).toLocaleString()
                  : null;
                return (
                  <>
                    <Text style={styles.smallMuted}>
                      Gmail status: {statusSummary.statusLabel}
                      {!isPartialOrFailed && lastSuccessText
                        ? ` · Last synced ${lastSuccessText}`
                        : isPartialOrFailed && lastAttemptText
                          ? ` · Last attempt ${lastAttemptText}`
                          : ''}
                    </Text>
                    {isPartialOrFailed && lastSuccessText ? (
                      <Text style={styles.smallMuted}>Last successful sync: {lastSuccessText}</Text>
                    ) : null}
                    {statusSummary.windowLabel ? (
                      <Text style={styles.smallMuted}>
                        Last search: {statusSummary.windowLabel} ·{' '}
                        {statusSummary.discoveredMessages} discovered ·{' '}
                        {statusSummary.insertedTransactions} added ·{' '}
                        {statusSummary.duplicateTransactions} duplicate
                        {statusSummary.parserSkippedMessages > 0
                          ? ` · ${statusSummary.parserSkippedMessages} unparsed`
                          : ''}
                        {statusSummary.attentionMessages > 0
                          ? ` · ${statusSummary.attentionMessages} need attention`
                          : ''}
                      </Text>
                    ) : null}
                  </>
                );
              })()}
            </Card>

            <Card styles={styles}>
              <SectionHeading title="Review & Rules" styles={styles} />
              <Button
                label={`Pending Transactions (${pendingCount})`}
                onPress={onOpenPendingTransactions}
                styles={styles}
                colors={colors}
              />
              {(() => {
                const isGmailRunning = Boolean(
                  gmail?.syncing ||
                  gmail?.state.status === 'queued' ||
                  gmail?.state.status === 'running',
                );
                return (
                  <Button
                    label={isGmailRunning ? 'Sync running…' : 'Sync Gmail Now'}
                    secondary
                    loading={isGmailRunning}
                    disabled={
                      !gmail ||
                      isGmailRunning ||
                      googleAuth?.connecting ||
                      !gmail.state.account ||
                      gmail.state.status === 'reconnect_required' ||
                      !gmail.detectionEnabled
                    }
                    onPress={() => {
                      if (!gmail) return;
                      if (!gmail.state.account) {
                        showAppAlert(
                          'Google not connected',
                          'Connect Google Account to sync Gmail.',
                        );
                        return;
                      }
                      if (gmail.state.status === 'reconnect_required') {
                        showAppAlert(
                          'Gmail permission required',
                          'Reconnect Google Account with Gmail read-only access to sync.',
                        );
                        return;
                      }
                      if (!gmail.detectionEnabled) {
                        showAppAlert(
                          'Email detection is off',
                          'Turn on Detect Email Transactions to sync Gmail.',
                        );
                        return;
                      }
                      void gmail
                        .syncNow('manual')
                        .then((result) => {
                          if ('queued' in result) {
                            showAppAlert(
                              result.state.status === 'running'
                                ? 'Gmail sync already in progress'
                                : 'Gmail sync scheduled',
                              result.state.status === 'running'
                                ? 'A Gmail sync is already running. The summary will appear when it completes.'
                                : 'Gmail sync is running in the background. You will see the summary when it finishes.',
                            );
                            return;
                          }
                          const { title, summary } = formatGmailSyncAlert(result);
                          showAppAlert(title, summary);
                        })
                        .catch((cause: unknown) => {
                          showAppAlert(
                            'Gmail sync failed',
                            cause instanceof Error ? cause.message : 'Could not sync Gmail.',
                          );
                        });
                    }}
                    styles={styles}
                    colors={colors}
                  />
                );
              })()}
              {!gmail?.state.account ? (
                <Text style={styles.smallMuted}>
                  Connect Google Account in Settings → Google Account to enable Gmail sync.
                </Text>
              ) : gmail.state.status === 'reconnect_required' ? (
                <Text style={styles.smallMuted}>
                  Reconnect Google Account with Gmail read-only permission in Settings → Google
                  Account to sync.
                </Text>
              ) : !gmail.detectionEnabled ? (
                <Text style={styles.smallMuted}>
                  Turn on Detect Email Transactions to sync Gmail.
                </Text>
              ) : null}
              <Button
                label="Custom Rules"
                secondary
                onPress={onOpenCustomSmsRules}
                styles={styles}
                colors={colors}
              />
            </Card>
          </>
        ) : activePage === 'notifications' ? (
          renderNotificationsCard(
            'Loan, recurring and deposit reminders are scheduled at the selected time',
          )
        ) : activePage === 'budgets' ? (
          <>
            <Card styles={styles}>
              <SectionHeading title="Monthly Budget" styles={styles} />
              <Button
                label="Set Monthly Budget"
                onPress={addBudget}
                styles={styles}
                colors={colors}
              />
            </Card>

            <Card styles={styles}>
              <SectionHeading
                title="Recurring Reminders"
                actionLabel={addRecurring ? 'Add' : undefined}
                onAction={addRecurring}
                styles={styles}
              />
              <RecurringRemindersList
                items={snapshot.recurring}
                categories={snapshot.categories}
                hideAmounts={snapshot.hideAmounts}
                currentDate={currentDate}
                styles={styles}
                colors={colors}
                dbAction={dbAction}
                onConfirmRecurring={confirmRecurring}
              />
            </Card>
          </>
        ) : (
          renderBackupPage(false)
        )}
      </ScrollView>
    </View>
  );
}
