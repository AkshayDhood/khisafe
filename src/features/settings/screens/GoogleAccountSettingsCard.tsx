import { Text, View } from 'react-native';
import { showAppAlert } from '../../../shared/components/AppDialog';
import { useGoogleAuth } from '../../../providers/GoogleAuthContext';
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
  driveBackup?: GoogleDriveBackupController | null;
  gmail?: GoogleGmailController | null;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  const googleAuth = useGoogleAuth();
  const connectedAccount = googleAuth?.account ?? null;
  const connected = Boolean(connectedAccount);
  const loading = Boolean(driveBackup?.loading) || Boolean(gmail?.loading);
  const connecting = Boolean(googleAuth?.connecting);
  const isInitializingFeatures = connected && connecting;
  const authNeedsReconnect = googleAuth?.authStatus === 'reconnect_required';
  const driveNeedsReconnect =
    !isInitializingFeatures &&
    Boolean(driveBackup) &&
    (!driveBackup?.state.account || driveBackup?.state.status === 'account_unavailable');
  const gmailNeedsReconnect =
    !isInitializingFeatures &&
    Boolean(gmail) &&
    (!gmail?.state.account || gmail?.state.status === 'reconnect_required');
  const needsReconnect =
    connected && (authNeedsReconnect || driveNeedsReconnect || gmailNeedsReconnect);
  const configured = Boolean(googleAuth?.configured);
  const configurationError = googleAuth?.configurationError ?? null;
  const authErrorMessage = googleAuth?.uiError ?? null;
  const gmailErrorMessage = gmail?.uiError ?? null;
  const driveErrorMessage = driveBackup?.uiError ?? null;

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
            onPress={() => googleAuth?.connect()}
            disabled={!googleAuth || !configured || loading || connecting}
            styles={styles}
            colors={colors}
          />
          {authErrorMessage ? <Text style={styles.errorText}>{authErrorMessage}</Text> : null}
        </>
      ) : (
        <View style={{ gap: 8 }}>
          <Text style={styles.bodyText}>{connectedAccount?.email}</Text>
          <Text style={needsReconnect ? styles.errorText : styles.smallMuted}>
            Status:{' '}
            {authNeedsReconnect
              ? 'Reconnect required'
              : isInitializingFeatures
                ? 'Setting up connected services…'
                : needsReconnect
                  ? 'Reconnect required'
                  : 'Connected'}
          </Text>
          {authErrorMessage ? <Text style={styles.errorText}>{authErrorMessage}</Text> : null}
          <Text style={styles.smallMuted}>Services using this connection:</Text>
          <Text style={styles.smallMuted}>
            • Gmail transaction detection:{' '}
            {!gmail
              ? 'Unavailable'
              : isInitializingFeatures && !gmail.state.account
                ? 'Setting up…'
                : !gmail.detectionEnabled
                  ? 'Off (disabled)'
                  : !gmail.state.account
                    ? 'Reconnect required'
                    : gmail.state.status === 'reconnect_required'
                      ? 'Permission required'
                      : gmail.state.status === 'queued'
                        ? 'Queued…'
                        : gmail.syncing || gmail.state.status === 'running'
                          ? 'Sync running…'
                          : gmail.state.status === 'cancelled'
                            ? 'Cancelled'
                            : gmail.state.status === 'failed'
                              ? gmail.state.lastResult?.status === 'partial'
                                ? 'Last sync partially completed'
                                : 'Last sync unsuccessful'
                              : 'Active (read-only)'}
          </Text>
          {gmailErrorMessage ? <Text style={styles.errorText}>{gmailErrorMessage}</Text> : null}
          <Text style={styles.smallMuted}>
            • Google Drive backup & restore:{' '}
            {!driveBackup
              ? 'Unavailable'
              : isInitializingFeatures && !driveBackup.state.account
                ? 'Setting up…'
                : driveNeedsReconnect
                  ? 'Permission needed'
                  : driveBackup.busy
                    ? 'Busy…'
                    : 'Active'}
          </Text>
          {driveErrorMessage ? <Text style={styles.errorText}>{driveErrorMessage}</Text> : null}
          {needsReconnect ? (
            <Button
              label={connecting ? 'Connecting Google…' : 'Reconnect Google'}
              onPress={() => googleAuth?.connect()}
              disabled={!googleAuth || !configured || loading || connecting}
              styles={styles}
              colors={colors}
            />
          ) : null}
          <Button
            label="Disconnect Google Account"
            secondary
            disabled={!googleAuth || loading || connecting}
            onPress={() =>
              showAppAlert(
                'Disconnect Google Account?',
                'Gmail transaction scanning and automatic Drive backups will stop. Existing Google Drive backups, Gmail messages, and local Khisafe data will not be deleted.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Disconnect',
                    style: 'destructive',
                    onPress: () => {
                      if (!googleAuth) return;
                      void googleAuth
                        .disconnect()
                        .catch((cause: unknown) =>
                          showAppAlert(
                            'Disconnected with a warning',
                            cause instanceof Error
                              ? cause.message
                              : 'Google token revocation needs attention.',
                          ),
                        );
                    },
                  },
                ],
              )
            }
            styles={styles}
            colors={colors}
          />
        </View>
      )}
    </Card>
  );
}
