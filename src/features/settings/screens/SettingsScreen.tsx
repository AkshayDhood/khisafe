import { Alert, ScrollView, Switch, Text, View } from 'react-native';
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
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import {
  AccountsSettingsCard,
  CategoriesSettingsCard,
  VaultCategoriesSettingsCard,
} from './SettingsManagementCards';
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';
import type { Account, Category, ThemeMode } from '../../../shared/types/domain';
import type { VaultCategory } from '../../../core/vault/types';
import { smsFailureMessage, smsStatusMessage } from '../../../shared/presentation';
import { type Palette, makeStyles } from '../../../shared/theme/makeStyles';
import GoogleAccountSettingsCard from './GoogleAccountSettingsCard';
import GoogleDriveBackupSettingsCard from './GoogleDriveBackupSettingsCard';
import type { GoogleDriveBackupController } from '../../../providers/GoogleDriveBackupContext';
import type { GoogleGmailController } from '../../../providers/GoogleGmailContext';
import type { BackupPayload } from '../../../services/backup/backup';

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
  addAccount: () => void;
  editAccount: (account: Account) => void;
  addCategory: () => void;
  editCategory: (category: Category) => void;
  exportBackup: () => Promise<void>;
  importBackup: () => Promise<void>;
  restoringBackup?: boolean;
  restoreDriveBackup?: (backup: BackupPayload) => Promise<void>;
  exportFile: (filename: string, content: string, mimeType: string) => Promise<void>;
  openDatabase: () => Promise<DbClient>;
  currentDate: string;
  confirmClearFinancialData: () => void;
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
  onRequestVaultUnlock?: (resumePendingBackup?: boolean) => Promise<boolean>;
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
  addAccount,
  editAccount,
  addCategory,
  editCategory,
  exportBackup,
  importBackup,
  restoringBackup = false,
  restoreDriveBackup,
  exportFile,
  openDatabase,
  currentDate,
  confirmClearFinancialData,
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
  onRequestVaultUnlock,
}: Props) {
  if (module === 'vault') {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>PREFERENCES</Text>
            <Text style={styles.pageTitle}>Settings</Text>
          </View>
        </View>

        <VaultCategoriesSettingsCard
          vaultCategories={vaultCategories ?? []}
          styles={styles}
          colors={colors}
          addVaultCategory={addVaultCategory ?? (() => {})}
          editVaultCategory={editVaultCategory ?? (() => {})}
          deleteVaultCategory={deleteVaultCategory ?? (() => {})}
        />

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

        <Card styles={styles}>
          <SectionHeading title="Notifications" styles={styles} />
          <SettingRow
            label="Enable notifications"
            detail={
              snapshot.notificationsEnabled
                ? 'Reminders are scheduled at the selected time'
                : 'Notifications are off'
            }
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

        {driveBackup ? (
          <GoogleAccountSettingsCard
            driveBackup={driveBackup}
            gmail={gmail}
            styles={styles}
            colors={colors}
          />
        ) : null}
        {driveBackup ? (
          <GoogleDriveBackupSettingsCard
            backup={driveBackup}
            styles={styles}
            colors={colors}
            onRequestVaultUnlock={onRequestVaultUnlock}
            onRestoreDriveBackup={restoreDriveBackup}
            restoringBackup={restoringBackup}
          />
        ) : null}
        <Card styles={styles}>
          <SectionHeading title="Backup & restore" styles={styles} />
          <Button
            label="Create full backup"
            onPress={() => void exportBackup()}
            styles={styles}
            colors={colors}
          />
          <Button
            label="Restore from backup"
            secondary
            disabled={restoringBackup}
            styles={styles}
            colors={colors}
            onPress={() =>
              Alert.alert(
                'Restore local data?',
                'Choose a backup file. Normal restore merges backup records into your existing ledger and Vault: matching records are updated, backup-only records are added, and existing local-only records are preserved. Records absent from the backup are not deleted. (Clean replacement is only used if you explicitly choose destructive Vault recovery.)',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Choose file', onPress: () => void importBackup() },
                ],
              )
            }
          />
          <Button
            label="Clear all data"
            secondary
            onPress={confirmClearFinancialData}
            styles={styles}
            colors={colors}
          />
          <Text style={styles.smallMuted}>
            Backups are saved locally in readable plaintext, including Vault items. Store them
            securely. Uninstalling Khisafe or clearing its app data can permanently delete your
            locally stored financial and Vault data. Export a backup before doing so.
          </Text>
        </Card>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.header}>
        <View>
          <Text style={styles.eyebrow}>PREFERENCES</Text>
          <Text style={styles.pageTitle}>Settings</Text>
        </View>
      </View>
      <Card styles={styles}>
        <SectionHeading title="Accounts & Categories" styles={styles} />
        {onOpenAccounts ? (
          <Button
            label={`Accounts (${snapshot.accounts.filter((a) => !a.isArchived).length})`}
            secondary
            onPress={onOpenAccounts}
            styles={styles}
            colors={colors}
          />
        ) : null}
        {onOpenCategories ? (
          <Button
            label={`Categories (${snapshot.categories.filter((c) => !c.isArchived).length})`}
            secondary
            onPress={onOpenCategories}
            styles={styles}
            colors={colors}
          />
        ) : null}
      </Card>

      {!onOpenAccounts ? (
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
      ) : null}

      {!onOpenCategories ? (
        <CategoriesSettingsCard
          snapshot={snapshot}
          styles={styles}
          colors={colors}
          dbAction={dbAction}
          addCategory={addCategory}
          editCategory={editCategory}
        />
      ) : null}

      {driveBackup ? (
        <GoogleAccountSettingsCard
          driveBackup={driveBackup}
          gmail={gmail}
          styles={styles}
          colors={colors}
        />
      ) : null}

      <Card styles={styles}>
        <SectionHeading title="Transactions" styles={styles} />
        <Text style={styles.bodyText}>
          SMS detection runs locally on this Android phone. Khisafe never reads your SMS inbox and
          does not save message text, OTPs, or sender numbers.
        </Text>
        <SettingRow
          label="Detect transaction alerts"
          detail={
            smsPermissionGranted
              ? 'Permission granted; every match waits for your review'
              : snapshot.smsDetectionEnabled
                ? 'Permission is missing or revoked; detection is paused'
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
          label="Auto Add Transactions"
          detail="Automatically add parsed SMS transactions without manual review."
          styles={styles}
        >
          <Switch
            value={snapshot.smsAutoAddTransactionsEnabled}
            disabled={!snapshot.smsDetectionEnabled || !smsPermissionGranted}
            onValueChange={(enabled) =>
              void dbAction((db) => setSmsAutoAddTransactionsEnabled(db, enabled))
            }
            trackColor={{ true: colors.accent }}
          />
        </SettingRow>
        <Text style={styles.formLabel}>SMS Detection Status</Text>
        <Text style={styles.smallMuted}>
          Permission: {smsPermissionGranted ? 'Granted' : 'Missing'}
        </Text>
        <Text style={styles.smallMuted}>
          Last SMS received:{' '}
          {snapshot.smsLastReceivedAt
            ? new Date(Number(snapshot.smsLastReceivedAt)).toLocaleString()
            : 'No SMS event has reached Khisafe yet'}
        </Text>
        <Text style={styles.rowTitle}>{smsStatusMessage(snapshot.smsLastProcessingStatus)}</Text>
        {snapshot.smsLastFailureReason ? (
          <Text style={styles.errorText}>{smsFailureMessage(snapshot.smsLastFailureReason)}</Text>
        ) : null}
        {!smsPermissionGranted ? (
          <Text style={styles.errorText}>
            Grant Android SMS permission to receive transaction alerts.
          </Text>
        ) : null}
        <Button
          label={`Pending Transactions (${snapshot.pendingTransactions.length})`}
          onPress={onOpenPendingTransactions}
          styles={styles}
          colors={colors}
        />
        {smsPermissionGranted && (
          <Button
            label="Custom SMS Rules"
            secondary
            onPress={onOpenCustomSmsRules}
            styles={styles}
            colors={colors}
          />
        )}
        <Button
          label="Set a monthly budget"
          secondary
          onPress={addBudget}
          styles={styles}
          colors={colors}
        />
        <Button
          label="Manage Recurring Reminders"
          secondary
          onPress={onOpenRecurringReminders}
          styles={styles}
          colors={colors}
        />
      </Card>

      {driveBackup ? (
        <GoogleDriveBackupSettingsCard
          backup={driveBackup}
          styles={styles}
          colors={colors}
          onRequestVaultUnlock={onRequestVaultUnlock}
          onRestoreDriveBackup={restoreDriveBackup}
          restoringBackup={restoringBackup}
        />
      ) : null}

      <Card styles={styles}>
        <SectionHeading title="Backup & data" styles={styles} />
        <Button
          label="Create full backup"
          onPress={() => void exportBackup()}
          styles={styles}
          colors={colors}
        />
        <Button
          label="Restore from backup"
          secondary
          disabled={restoringBackup}
          styles={styles}
          colors={colors}
          onPress={() =>
            Alert.alert(
              'Restore local data?',
              'Choose a backup file. Normal restore merges backup records into your existing ledger and Vault: matching records are updated, backup-only records are added, and existing local-only records are preserved. Records absent from the backup are not deleted.',
              [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Choose file', onPress: () => void importBackup() },
              ],
            )
          }
        />
        <Button
          label="Export transactions as CSV"
          secondary
          styles={styles}
          colors={colors}
          onPress={() =>
            void openDatabase()
              .then(exportTransactionsCsv)
              .then((csv) => exportFile(`expense-transactions-${currentDate}.csv`, csv, 'text/csv'))
              .catch((cause: unknown) =>
                Alert.alert(
                  'CSV export failed',
                  cause instanceof Error ? cause.message : 'Could not export transactions',
                ),
              )
          }
        />
        <Button
          label="Clear all data"
          secondary
          onPress={confirmClearFinancialData}
          styles={styles}
          colors={colors}
        />
        <Text style={styles.smallMuted}>
          Backups and exports are saved locally to the location you choose. Backups contain readable
          financial and Vault data in plaintext. Uninstalling Khisafe or clearing its app data can
          permanently delete your locally stored financial and Vault data. Export a backup before
          doing so.
        </Text>
      </Card>

      <Card styles={styles}>
        <SectionHeading title="Notifications" styles={styles} />
        <SettingRow
          label="Enable notifications"
          detail={
            snapshot.notificationsEnabled
              ? 'Loan, recurring and deposit reminders are scheduled at the selected time'
              : 'Notifications are off'
          }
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

      <Card styles={styles}>
        <SectionHeading title="Privacy & appearance" styles={styles} />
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
    </ScrollView>
  );
}
