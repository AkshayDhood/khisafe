import { Text, View } from 'react-native';
import { showAppAlert } from '../../../shared/components/AppDialog';
import type { GoogleDriveBackupController } from '../../../providers/GoogleDriveBackupContext';
import type { GoogleGmailController } from '../../../providers/GoogleGmailContext';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import { type Palette, makeStyles } from '../../../shared/theme/makeStyles';

export default function GoogleAccountSettingsCard({
  driveBackup,
  gmail,
  styles,
  colors,
}: {
  driveBackup: GoogleDriveBackupController;
  gmail?: GoogleGmailController | null;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  const driveAccount = driveBackup.state.account;
  const gmailAccount = gmail?.state.account ?? null;
  const connectedAccount = driveAccount ?? gmailAccount;
  const connected = Boolean(connectedAccount);
  const driveNeedsReconnect = !driveAccount || driveBackup.state.status === 'reconnect_required';
  const gmailNeedsReconnect =
    Boolean(gmail) && (!gmailAccount || gmail?.state.status === 'reconnect_required');
  const needsReconnect = connected && (driveNeedsReconnect || gmailNeedsReconnect);
  const loading = driveBackup.loading || Boolean(gmail?.loading);
  const connecting = driveBackup.connecting || Boolean(gmail?.connecting);
  const busy = driveBackup.busy || Boolean(gmail?.syncing);
  const configured = driveBackup.configured;
  const configurationError = driveBackup.configurationError ?? gmail?.configurationError ?? null;
  const errorMessage = driveBackup.uiError ?? gmail?.uiError ?? null;

  return (
    <Card styles={styles}>
      <SectionHeading title="Google Account" styles={styles} />
      {configurationError ? <Text style={styles.errorText}>{configurationError}</Text> : null}

      {!connected ? (
        <>
          <Text style={styles.smallMuted}>
            Connect one Google account to enable both Gmail transaction detection (read-only) and
            Google Drive backup and restore.
          </Text>
          <Button
            label={connecting ? 'Connecting Google…' : 'Connect Google'}
            onPress={() => void driveBackup.connect()}
            disabled={!configured || loading || connecting || busy}
            styles={styles}
            colors={colors}
          />
        </>
      ) : (
        <View style={{ gap: 8 }}>
          <Text style={styles.bodyText}>{connectedAccount?.email}</Text>
          <Text style={needsReconnect ? styles.errorText : styles.smallMuted}>
            Status: {needsReconnect ? 'Reconnect required' : 'Connected'}
          </Text>
          <Text style={styles.smallMuted}>Services using this connection:</Text>
          <Text style={styles.smallMuted}>
            • Gmail transaction detection:{' '}
            {!gmail
              ? 'Unavailable'
              : !gmail.detectionEnabled
                ? 'Off (disabled)'
                : !gmailAccount
                  ? 'Reconnect required'
                  : gmail.state.status === 'reconnect_required'
                    ? 'Permission required'
                    : gmail.state.status === 'queued'
                      ? 'Queued…'
                      : gmail.syncing || gmail.state.status === 'running'
                        ? 'Syncing in background…'
                        : gmail.state.status === 'cancelled'
                          ? 'Cancelled'
                          : gmail.state.status === 'failed'
                            ? gmail.state.lastResult?.status === 'partial'
                              ? 'Last sync partially completed'
                              : 'Last sync unsuccessful'
                            : 'Active (read-only)'}
          </Text>
          <Text style={styles.smallMuted}>
            • Google Drive backup & restore:{' '}
            {driveNeedsReconnect ? 'Permission needed' : driveBackup.busy ? 'Busy…' : 'Active'}
          </Text>
          {needsReconnect ? (
            <Button
              label={connecting ? 'Connecting Google…' : 'Reconnect Google'}
              onPress={() => void driveBackup.connect()}
              disabled={!configured || loading || connecting || busy}
              styles={styles}
              colors={colors}
            />
          ) : null}
          <Button
            label="Disconnect Google Account"
            secondary
            disabled={loading || connecting || busy}
            onPress={() =>
              showAppAlert(
                'Disconnect Google Account?',
                'Gmail transaction scanning and automatic Drive backups will stop. Existing Google Drive backups, Gmail messages, and local Khisafe data will not be deleted.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Disconnect',
                    style: 'destructive',
                    onPress: () =>
                      void driveBackup
                        .disconnect()
                        .catch((cause: unknown) =>
                          showAppAlert(
                            'Disconnected with a warning',
                            cause instanceof Error
                              ? cause.message
                              : 'Google token revocation needs attention.',
                          ),
                        ),
                  },
                ],
              )
            }
            styles={styles}
            colors={colors}
          />
        </View>
      )}
      {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}
    </Card>
  );
}
