import { ActivityIndicator, Switch, Text, View } from 'react-native';
import { useEffect, useRef, useState } from 'react';
import { useGoogleAuth } from '../../../providers/GoogleAuthContext';
import type {
  DriveRestoreStage,
  GoogleDriveBackupController,
} from '../../../providers/GoogleDriveBackupContext';
import type { DriveBackupFile } from '../../../services/drive/googleDriveService';
import type { BackupPayload } from '../../../services/backup/backup';
import type { BackupLockHandle } from '../../../services/backup/backupOperationLock';
import { DRIVE_BACKUP_MAX_ATTEMPTS } from '../../../services/drive/driveBackupState';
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
  onRestoreDriveBackup,
  restoringBackup = false,
}: {
  backup: GoogleDriveBackupController;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onRestoreDriveBackup?: (payload: BackupPayload, lock?: BackupLockHandle) => Promise<void>;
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
  const backupInFlightRef = useRef(false);
  const pendingRestoreLockRef = useRef<BackupLockHandle | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      const lock = pendingRestoreLockRef.current;
      pendingRestoreLockRef.current = null;
      if (lock) void lock.release();
    };
  }, []);

  function releasePendingRestoreLock(expectedLock: BackupLockHandle): void {
    const current = pendingRestoreLockRef.current;
    if (current !== expectedLock) return;
    pendingRestoreLockRef.current = null;
    void current.release();
  }

  const isDriveRestoreDownloading = busy && operationType === 'restore';
  const isDriveRestoreActive = isDriveRestoreDownloading || restoringBackup;
  const isDriveBackupActive =
    (busy && operationType !== 'restore') ||
    (!isDriveRestoreActive && state.status === 'running');
  const isAnyOperationActive = isDriveBackupActive || isDriveRestoreActive;
  const activeStage: DriveRestoreStage | null = restoringBackup
    ? 'restoring'
    : isDriveRestoreDownloading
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
        label={isDriveBackupActive ? 'Backing up…' : 'Back up to Google Drive now'}
        loading={isDriveBackupActive}
        onPress={() => void runManualBackup()}
        disabled={!connected || !configured || isDriveBackupActive || connecting || backup.loading}
        styles={styles}
        colors={colors}
      />

      {onRestoreDriveBackup ? (
        <View style={{ gap: 8, marginBottom: 12 }}>
          <Button
            label={
              isDriveRestoreActive
                ? restoreStageLabel(activeStage)
                : backup.listingBackups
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
              isDriveRestoreActive ||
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
                    disabled={isDriveRestoreActive}
                    onPress={() => void prepareDriveBackup(file)}
                    styles={styles}
                    colors={colors}
                  />
                ))
              )}
              <Button
                label="Hide Drive backups"
                secondary
                disabled={isDriveRestoreActive}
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

      {isDriveBackupActive ? (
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
        label="Automatic Backup"
        detail="Runs on the 1st of every month at 8:30 AM (local time) when online"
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

      <View
        style={{
          gap: 4,
          padding: 12,
          marginBottom: 12,
          borderRadius: 12,
          backgroundColor: colors.surfaceAlt,
          borderWidth: 1,
          borderColor: colors.border,
        }}
      >
        <Text style={[styles.bodyText, { fontWeight: '600' }]}>
          {backupStatusHeading(backup, restoringBackup)}
        </Text>
        <Text style={styles.smallMuted}>
          Auto Backup: {state.automaticBackupEnabled ? 'Enabled' : 'Disabled'}
        </Text>
        <Text style={styles.smallMuted}>{statusDetail(backup, activeStage)}</Text>
        {state.automaticBackupEnabled && state.nextScheduledAt ? (
          <Text style={styles.smallMuted}>
            Next scheduled: {formatDriveBackupDate(state.nextScheduledAt)}
          </Text>
        ) : null}
        {state.lastAutoSuccessfulAt || state.lastSuccessfulAt ? (
          <Text style={styles.smallMuted}>
            Last successful backup:{' '}
            {formatDriveBackupDate(state.lastAutoSuccessfulAt ?? state.lastSuccessfulAt)}
          </Text>
        ) : null}
        {state.lastFileSize !== null ? (
          <Text style={styles.smallMuted}>Backup size: {formatBytes(state.lastFileSize)}</Text>
        ) : null}
      </View>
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
    if (isDriveBackupActive || backupInFlightRef.current) return;
    backupInFlightRef.current = true;
    try {
      await backup.runManualBackup();
      showAlert('Backup complete', 'Your Google Drive backup was verified.');
    } catch (cause) {
      showBackupError(cause);
    } finally {
      backupInFlightRef.current = false;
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
      if (!isMountedRef.current) {
        void prepared.lock.release();
        return;
      }
      pendingRestoreLockRef.current = prepared.lock;
      confirmDriveRestore(prepared);
    } catch (cause) {
      if (!isMountedRef.current) return;
      showAlert(
        'Drive backup could not be prepared',
        cause instanceof Error ? cause.message : 'The selected backup could not be verified.',
      );
    }
  }

  async function executeDriveRestore(
    payload: BackupPayload,
    lock?: BackupLockHandle,
  ): Promise<void> {
    const restoreSelectedBackup = onRestoreDriveBackup;
    if (!restoreSelectedBackup) {
      await lock?.release();
      throw new Error('Drive restore is not available in this settings screen.');
    }
    await restoreSelectedBackup(payload, lock);
  }

  function confirmDriveRestore(selectedBackup: {
    backup: BackupPayload;
    file: DriveBackupFile;
    lock: BackupLockHandle;
  }): void {
    const restoreSelectedBackup = onRestoreDriveBackup;
    if (!restoreSelectedBackup || restoringBackup || restoreInFlightRef.current) {
      releasePendingRestoreLock(selectedBackup.lock);
      return;
    }

    const accountsCount = selectedBackup.backup.data.accounts.length;
    const transactionsCount = selectedBackup.backup.data.transactions.length;
    const pendingCount = selectedBackup.backup.data.pending_transactions?.length ?? 0;
    const vaultCount = selectedBackup.backup.data.vault_items_portable?.length ?? 0;

    showDialog({
      variant: 'destructive',
      title: 'Replace local data?',
      message:
        'Replace & Restore will replace your current local accounts, transactions, budgets, loans, investments, SMS review data, settings, and Vault records with this backup. Device-local notification and SMS detection settings are retained.\n\nUnlike Local Backup (which merges records into existing data), Google Drive restore performs a full replacement. If the database import fails, the transaction rolls back and existing data stays usable. This cannot be undone.',
      onDismiss: () => {
        releasePendingRestoreLock(selectedBackup.lock);
      },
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
        {
          label: 'Cancel',
          variant: 'cancel',
          onPress: () => {
            releasePendingRestoreLock(selectedBackup.lock);
          },
        },
        {
          label: 'Replace & Restore',
          variant: 'destructive',
          onPress: () => {
            if (restoreInFlightRef.current) return;
            const lock = selectedBackup.lock;
            if (pendingRestoreLockRef.current !== lock) return;
            restoreInFlightRef.current = true;
            pendingRestoreLockRef.current = null;
            void (async () => {
              try {
                await executeDriveRestore(selectedBackup.backup, lock);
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
  if (backup.busy || backup.state.status === 'running') {
    return 'Running';
  }
  switch (backup.state.status) {
    case 'scheduled':
      return 'Scheduled';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'account_unavailable':
      return 'Account unavailable';
    default:
      return backup.state.automaticBackupEnabled ? 'Scheduled' : 'Off';
  }
}

function statusDetail(
  backup: GoogleDriveBackupController,
  activeStage: DriveRestoreStage | null,
): string {
  if (activeStage) {
    return restoreStageLabel(activeStage);
  }
  if (backup.busy || backup.state.status === 'running') {
    return 'Backup is in progress. Manual Backup and Restore are temporarily disabled.';
  }
  switch (backup.state.status) {
    case 'scheduled':
      return backup.state.attemptCount > 0 && backup.state.retryNextAt
        ? `Attempt ${backup.state.attemptCount} failed. Retry scheduled for ${formatDriveBackupDate(backup.state.retryNextAt)}.`
        : 'Scheduled for the 1st of the month at 8:30 AM (best-effort via Android WorkManager).';
    case 'completed':
      return 'Last Google Drive backup completed successfully.';
    case 'account_unavailable':
      return 'Google account authorization is unavailable. Reconnect and re-enable Auto Backup.';
    case 'failed':
      if (backup.state.exhaustedPeriod) {
        if (backup.state.attemptCount >= DRIVE_BACKUP_MAX_ATTEMPTS) {
          return `Automatic backup failed after ${DRIVE_BACKUP_MAX_ATTEMPTS} attempts. Will try again next month.`;
        }
        const attemptWord = backup.state.attemptCount === 1 ? 'attempt' : 'attempts';
        return `Automatic backup stopped after ${backup.state.attemptCount} ${attemptWord}. Will try again next month.`;
      }
      return 'The last backup did not complete. Retry after reviewing the error below.';
    default:
      return 'Backups use the shared Khisafe backup format.';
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
