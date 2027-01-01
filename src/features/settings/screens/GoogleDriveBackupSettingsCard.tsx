import { ActivityIndicator, Switch, Text, View } from 'react-native';
import { useRef, useState } from 'react';
import { useGoogleAuth } from '../../../providers/GoogleAuthContext';
import type {
  DriveRestoreStage,
  GoogleDriveBackupController,
} from '../../../providers/GoogleDriveBackupContext';
import type { DriveBackupFile } from '../../../services/drive/googleDriveService';
import {
  BackupRequiresVaultUnlockError,
  type BackupPayload,
} from '../../../services/backup/backup';
import { showAppAlert, useAppDialog } from '../../../shared/components/AppDialog';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import { type Palette, makeStyles } from '../../../shared/theme/makeStyles';

function restoreStageLabel(stage: DriveRestoreStage | null): string {
  switch (stage) {
    case 'downloading':
      return 'Downloading backup…';
    case 'verifying':
      return 'Verifying backup…';
    case 'preparing':
      return 'Preparing restore…';
    case 'restoring':
      return 'Restoring data…';
    default:
      return 'Preparing restore…';
  }
}

export default function GoogleDriveBackupSettingsCard({
  backup,
  styles,
  colors,
  onRequestVaultUnlock,
  onRestoreDriveBackup,
  restoringBackup = false,
}: {
  backup: GoogleDriveBackupController;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onRequestVaultUnlock?: (resumePendingBackup?: boolean) => Promise<boolean>;
  onRestoreDriveBackup?: (payload: BackupPayload) => Promise<void>;
  restoringBackup?: boolean;
}) {
  const { showDialog, showAlert } = useAppDialog();
  const googleAuth = useGoogleAuth();
  const configured = Boolean(googleAuth?.configured);
  const configurationError = googleAuth?.configurationError ?? null;
  const connecting = Boolean(googleAuth?.connecting);
  const { state, busy, operationType, operationStage, progress, uiError } = backup;
  const connected = Boolean(state.account);
  const [availableBackups, setAvailableBackups] = useState<DriveBackupFile[]>([]);
  const [showAvailableBackups, setShowAvailableBackups] = useState(false);
  const restoreInFlightRef = useRef(false);

  const isRestoreDownloading = busy && operationType === 'restore';
  const isRestoreActive = isRestoreDownloading || restoringBackup;
  const isAnyOperationActive = busy || restoringBackup;
  const activeStage: DriveRestoreStage | null = restoringBackup
    ? 'restoring'
    : isRestoreDownloading
      ? (operationStage ?? 'downloading')
      : null;

  return (
    <Card styles={styles}>
      <SectionHeading title="Google Drive Backup" styles={styles} />
      {configurationError ? <Text style={styles.errorText}>{configurationError}</Text> : null}
      <Text style={styles.smallMuted}>
        Google Drive stores the same readable full backup as Local Backup. Restoring replaces local
        financial, investment, SMS review, and Vault records; your local database is kept unchanged
        if the import fails.
      </Text>
      {connected ? (
        <Text style={styles.smallMuted}>Using Google Account: {state.account?.email}</Text>
      ) : (
        <Text style={styles.smallMuted}>
          Connect Google above to enable Drive backup and restore.
        </Text>
      )}

      <Button
        label={
          isRestoreActive
            ? restoreStageLabel(activeStage)
            : busy
              ? 'Drive backup in progress…'
              : 'Back up to Google Drive now'
        }
        onPress={() => void runManualBackup()}
        disabled={!connected || !configured || isAnyOperationActive || connecting || backup.loading}
        styles={styles}
        colors={colors}
      />

      {onRestoreDriveBackup ? (
        <View style={{ gap: 8, marginBottom: 12 }}>
          <Button
            label={
              backup.listingBackups
                ? 'Finding Drive backups…'
                : showAvailableBackups
                  ? 'Refresh Drive backup list'
                  : 'Restore from Google Drive'
            }
            secondary
            onPress={() => void loadDriveBackups()}
            disabled={
              !connected ||
              !configured ||
              backup.loading ||
              connecting ||
              isAnyOperationActive ||
              backup.listingBackups
            }
            styles={styles}
            colors={colors}
          />
          {showAvailableBackups ? (
            <View style={{ gap: 8 }}>
              {availableBackups.length === 0 ? (
                <Text style={styles.smallMuted}>
                  No accessible Khisafe backups were found in the Drive khisafe folder. Files
                  uploaded manually or created by a different app build (such as development vs
                  production) may not be visible under Google&apos;s drive.file permission.
                </Text>
              ) : (
                availableBackups.map((file) => (
                  <Button
                    key={file.id}
                    label={`${file.name} · ${formatDriveBackupDate(file.modifiedTime)} · ${
                      file.size === null ? 'size unavailable' : formatBytes(file.size)
                    }`}
                    secondary
                    disabled={isAnyOperationActive}
                    onPress={() => void prepareDriveBackup(file)}
                    styles={styles}
                    colors={colors}
                  />
                ))
              )}
              <Button
                label="Hide Drive backups"
                secondary
                disabled={isAnyOperationActive}
                onPress={() => {
                  setShowAvailableBackups(false);
                }}
                styles={styles}
                colors={colors}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {busy && !isRestoreActive ? (
        <View
          accessibilityLiveRegion="polite"
          style={{
            gap: 8,
            marginBottom: 12,
            padding: 12,
            borderRadius: 12,
            backgroundColor: colors.surfaceAlt,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <ActivityIndicator size="small" color={colors.accent} />
            <Text style={[styles.bodyText, { flex: 1, fontWeight: '600' }]}>
              {progress === null
                ? 'Creating a consistent backup…'
                : `Uploading ${Math.round(progress * 100)}%`}
            </Text>
          </View>
          {progress !== null ? (
            <View
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}
              style={{ height: 6, backgroundColor: colors.border, borderRadius: 3 }}
            >
              <View
                style={{
                  width: `${Math.round(progress * 100)}%`,
                  height: 6,
                  backgroundColor: colors.accent,
                  borderRadius: 3,
                }}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      <SettingRow
        label="Automatic monthly backup"
        detail="Runs around the 1st of each month on Wi-Fi or mobile data"
        styles={styles}
      >
        <Switch
          value={state.automaticBackupEnabled}
          disabled={!connected || !configured || backup.loading || isAnyOperationActive}
          onValueChange={(enabled) =>
            void backup
              .setAutomaticBackupEnabled(enabled)
              .catch((cause: unknown) =>
                showAlert(
                  'Schedule update failed',
                  cause instanceof Error ? cause.message : 'Could not update automatic backups.',
                ),
              )
          }
          trackColor={{ true: colors.accent }}
        />
      </SettingRow>

      <Text style={styles.bodyText}>{backupStatusHeading(backup, restoringBackup)}</Text>
      <Text style={styles.smallMuted}>{statusDetail(backup, activeStage)}</Text>
      {state.lastBackupSource ? (
        <Text style={styles.smallMuted}>
          Last backup type: {state.lastBackupSource === 'automatic' ? 'Automatic' : 'Manual'}
        </Text>
      ) : null}
      {state.lastSuccessfulAt ? (
        <Text style={styles.smallMuted}>
          Last successful backup: {formatDriveBackupDate(state.lastSuccessfulAt)}
        </Text>
      ) : null}
      {state.lastAttemptAt &&
      (state.status === 'failed' ||
        state.status === 'pending' ||
        state.lastAttemptAt !== state.lastSuccessfulAt) ? (
        <Text style={styles.smallMuted}>
          Last attempt: {formatDriveBackupDate(state.lastAttemptAt)}
        </Text>
      ) : null}
      {state.nextScheduledAt && state.automaticBackupEnabled ? (
        <Text style={styles.smallMuted}>
          Next scheduled backup: {formatDriveBackupDate(state.nextScheduledAt)}
        </Text>
      ) : null}
      {state.lastFileSize !== null ? (
        <Text style={styles.smallMuted}>Backup size: {formatBytes(state.lastFileSize)}</Text>
      ) : null}
      {state.lastErrorCategory ? (
        <Text style={styles.errorText}>{backupErrorMessage(state.lastErrorCategory)}</Text>
      ) : null}
      {uiError ? <Text style={styles.errorText}>{uiError}</Text> : null}
      {connected ? (
        <Text style={styles.smallMuted}>
          The Drive file contains the same readable backup data as Local Backup, including Vault
          records. Store access to your Google account securely.
        </Text>
      ) : null}
    </Card>
  );

  async function runManualBackup(): Promise<void> {
    try {
      await backup.runManualBackup();
      showAlert('Backup complete', 'Your Google Drive backup was verified.');
    } catch (cause) {
      if (isVaultUnlockError(cause) && onRequestVaultUnlock) {
        let unlocked: boolean;
        try {
          unlocked = await onRequestVaultUnlock(false);
        } catch (unlockCause) {
          showBackupError(unlockCause);
          return;
        }
        if (!unlocked) {
          showAlert('Vault unlock required', 'Unlock the Vault to create a full Drive backup.');
          return;
        }
        try {
          await backup.runManualBackup();
          showAlert('Backup complete', 'Your Google Drive backup was verified.');
        } catch (retryCause) {
          showBackupError(retryCause);
        }
        return;
      }
      showBackupError(cause);
    }
  }

  async function loadDriveBackups(): Promise<void> {
    try {
      const files = await backup.listBackups();
      setAvailableBackups(files);
      setShowAvailableBackups(true);
      if (files.length === 0) {
        showAlert(
          'No Drive backups visible',
          'No matching Khisafe backup files were found in the Drive khisafe folder. If a backup was uploaded manually or created by a different app build (development vs production), it will not be visible under Google\u2019s drive.file permission. You can also restore it using Local Backup.',
        );
      }
    } catch (cause) {
      showAlert(
        'Could not list Drive backups',
        cause instanceof Error ? cause.message : 'Google Drive backups could not be listed.',
      );
    }
  }

  async function prepareDriveBackup(file: DriveBackupFile): Promise<void> {
    if (isAnyOperationActive || restoreInFlightRef.current) return;
    try {
      const prepared = await backup.downloadBackup(file.id);
      confirmDriveRestore(prepared);
    } catch (cause) {
      showAlert(
        'Drive backup could not be prepared',
        cause instanceof Error ? cause.message : 'The selected backup could not be verified.',
      );
    }
  }

  async function restoreWithVaultUnlock(payload: BackupPayload): Promise<void> {
    const restoreSelectedBackup = onRestoreDriveBackup;
    if (!restoreSelectedBackup) {
      throw new Error('Drive restore is not available in this settings screen.');
    }
    try {
      await restoreSelectedBackup(payload);
    } catch (cause) {
      if (!(cause instanceof BackupRequiresVaultUnlockError) || !onRequestVaultUnlock) {
        throw cause;
      }
      const unlocked = await onRequestVaultUnlock(false);
      if (!unlocked) throw cause;
      await restoreSelectedBackup(payload);
    }
  }

  function confirmDriveRestore(selectedBackup: {
    backup: BackupPayload;
    file: DriveBackupFile;
  }): void {
    const restoreSelectedBackup = onRestoreDriveBackup;
    if (!restoreSelectedBackup || restoringBackup || restoreInFlightRef.current) return;

    const accountsCount = selectedBackup.backup.data.accounts.length;
    const transactionsCount = selectedBackup.backup.data.transactions.length;
    const pendingCount = selectedBackup.backup.data.pending_transactions?.length ?? 0;
    const vaultCount = selectedBackup.backup.data.vault_items_portable?.length ?? 0;

    showDialog({
      variant: 'destructive',
      title: 'Replace local data?',
      message:
        'Replace & Restore will replace your current local accounts, transactions, budgets, loans, investments, SMS review data, settings, and Vault records with this backup. Device-local notification and SMS detection settings are retained.\n\nUnlike Local Backup (which merges records into existing data), Google Drive restore performs a full replacement. If the database import fails, the transaction rolls back and existing data stays usable. This cannot be undone.',
      children: (
        <View
          style={{
            backgroundColor: colors.surfaceAlt,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
            padding: 12,
            gap: 4,
          }}
        >
          <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={2}>
            {selectedBackup.file.name}
          </Text>
          <Text style={styles.smallMuted}>
            {formatDriveBackupDate(selectedBackup.file.modifiedTime)}
          </Text>
          <Text style={styles.smallMuted}>
            {accountsCount} accounts · {transactionsCount} transactions · {pendingCount} pending
            items · {vaultCount} Vault items
          </Text>
        </View>
      ),
      actions: [
        { label: 'Cancel', variant: 'cancel' },
        {
          label: 'Replace & Restore',
          variant: 'destructive',
          onPress: () => {
            if (restoreInFlightRef.current) return;
            restoreInFlightRef.current = true;
            void (async () => {
              try {
                await restoreWithVaultUnlock(selectedBackup.backup);
                setShowAvailableBackups(false);
                showAlert('Restore complete', 'Local data was replaced from the Drive backup.');
              } catch (cause) {
                if (
                  typeof cause === 'object' &&
                  cause !== null &&
                  'committed' in cause &&
                  cause.committed === true
                ) {
                  setShowAvailableBackups(false);
                  showAlert(
                    'Restore complete with a warning',
                    cause instanceof Error
                      ? cause.message
                      : 'Post-restore cleanup needs attention.',
                  );
                } else {
                  showAlert(
                    'Drive restore failed',
                    cause instanceof Error ? cause.message : 'The backup could not be restored.',
                  );
                }
              } finally {
                restoreInFlightRef.current = false;
              }
            })();
          },
        },
      ],
    });
  }
}

function isVaultUnlockError(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'category' in cause &&
    cause.category === 'vault_locked'
  );
}

function showBackupError(cause: unknown): void {
  if (
    typeof cause === 'object' &&
    cause !== null &&
    'name' in cause &&
    cause.name === 'DriveBackupBusyError'
  ) {
    showAppAlert('Backup in progress', 'Another Google Drive backup is already running.');
    return;
  }
  showAppAlert(
    'Backup failed',
    cause instanceof Error ? cause.message : 'Could not upload the backup.',
  );
}

function backupStatusHeading(
  backup: GoogleDriveBackupController,
  restoringBackup: boolean,
): string {
  if (restoringBackup || (backup.busy && backup.operationType === 'restore')) {
    return 'Restore in progress';
  }
  if (backup.busy) {
    return 'Backup in progress';
  }
  if (backup.state.status === 'running') {
    return 'Backup in progress';
  }
  if (backup.state.status === 'pending' && backup.state.retryCount > 0) {
    return `Retry ${backup.state.retryCount} of 3`;
  }
  if (backup.state.status === 'success') {
    return 'Last backup successful';
  }
  if (
    backup.state.status === 'failed' ||
    backup.state.status === 'vault_unlock_required' ||
    backup.state.status === 'reconnect_required'
  ) {
    return 'Last backup failed';
  }
  if (!backup.state.lastSuccessfulAt && !backup.state.lastAttemptAt) {
    return 'Never backed up';
  }
  return 'Backup status';
}

function statusDetail(
  backup: GoogleDriveBackupController,
  activeStage: DriveRestoreStage | null,
): string {
  if (activeStage) {
    return restoreStageLabel(activeStage);
  }
  if (backup.busy) {
    return 'Backup is running. You can continue using Khisafe.';
  }
  switch (backup.state.status) {
    case 'running':
      return 'A backup is running in the background.';
    case 'success':
      return 'Last Drive upload was verified successfully.';
    case 'pending':
      return backup.state.retryCount > 0 && backup.state.retryNextAt
        ? `Automatic backup retry ${backup.state.retryCount} of 3 is scheduled for ${formatDriveBackupDate(backup.state.retryNextAt)}.`
        : 'Backup is pending and will retry when internet is available.';
    case 'vault_unlock_required':
      return backup.state.pendingPeriod
        ? 'The monthly backup is pending. Unlock your Vault and open Khisafe to continue.'
        : 'Unlock your Vault to create a full backup.';
    case 'reconnect_required':
      return 'Google authorization expired. Reconnect to resume backups.';
    case 'failed':
      return backup.state.retriesExhaustedPeriod
        ? 'Automatic backup failed after 3 retry attempts. The next attempt will be during the next monthly cycle.'
        : 'The last backup did not complete. Retry after reviewing the error below.';
    default:
      return 'Backups use the existing Khisafe backup format.';
  }
}

function backupErrorMessage(category: string): string {
  switch (category) {
    case 'authentication':
      return 'Reconnect your Google account to continue.';
    case 'permission':
      return 'Google Drive denied access. Reconnect and approve Drive permissions.';
    case 'quota':
    case 'storage':
      return 'Google Drive storage is full. Free up space and retry.';
    case 'rate_limit':
    case 'server':
    case 'network':
      return 'A connection or temporary Google Drive issue prevented this backup. Check your connection and retry.';
    case 'vault_locked':
      return 'Unlock your Vault and reopen Khisafe to resume the pending full backup.';
    case 'scheduler':
      return 'Android background scheduling could not be enabled. Check the app build and try again.';
    case 'configuration':
      return 'Google OAuth is not configured for this application variant.';
    default:
      return 'The backup could not be completed. Retry or reconnect Google Drive.';
  }
}

function formatDriveBackupDate(value: string | null): string {
  if (!value) return 'date unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'date unavailable' : date.toLocaleString();
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}
