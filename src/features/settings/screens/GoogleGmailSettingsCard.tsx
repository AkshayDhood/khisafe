import { Alert, Text } from 'react-native';
import type { GoogleGmailController } from '../../../providers/GoogleGmailContext';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import { type Palette, makeStyles } from '../../../shared/theme/makeStyles';

export default function GoogleGmailSettingsCard({
  gmail,
  styles,
  colors,
}: {
  gmail: GoogleGmailController;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  const connected = Boolean(gmail.state.account);

  return (
    <Card styles={styles}>
      <SectionHeading title="Gmail Transaction Alerts" styles={styles} />
      {gmail.configurationError ? (
        <Text style={styles.errorText}>{gmail.configurationError}</Text>
      ) : null}
      <Text style={styles.smallMuted}>
        Gmail access is read-only. Khisafe checks only Inbox and Trash, starts with the last six
        hours, never downloads attachments, and does not change messages. Later and manual syncs use
        the same bounded window, up to seven days.
      </Text>
      {connected ? (
        <Text style={styles.bodyText}>Connected as {gmail.state.account?.email}</Text>
      ) : (
        <Text style={styles.smallMuted}>Gmail transaction scanning is optional.</Text>
      )}
      {!connected || gmail.state.status === 'reconnect_required' ? (
        <Button
          label={
            gmail.connecting
              ? 'Connecting Gmail…'
              : gmail.state.status === 'reconnect_required'
                ? 'Reconnect Gmail'
                : 'Connect Gmail'
          }
          onPress={() => gmail.connect()}
          disabled={!gmail.configured || gmail.loading || gmail.connecting || gmail.syncing}
          styles={styles}
          colors={colors}
        />
      ) : null}
      {connected && gmail.state.status !== 'reconnect_required' ? (
        <Button
          label={gmail.syncing ? 'Syncing Gmail…' : 'Sync Gmail now'}
          onPress={() => void syncNow()}
          disabled={!gmail.configured || gmail.loading || gmail.connecting || gmail.syncing}
          styles={styles}
          colors={colors}
        />
      ) : null}
      {connected ? (
        <Button
          label="Disconnect Gmail"
          secondary
          onPress={() =>
            Alert.alert(
              'Disconnect Gmail?',
              'Khisafe will stop scanning Gmail and remove its local Gmail connection state. Gmail messages and existing Khisafe transactions will not be changed. Google authorization may remain active if needed by Google Drive.',
              [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Disconnect',
                  style: 'destructive',
                  onPress: () =>
                    void gmail
                      .disconnect()
                      .catch((cause: unknown) =>
                        Alert.alert(
                          'Disconnected with a warning',
                          cause instanceof Error
                            ? cause.message
                            : 'Gmail could not be fully disconnected.',
                        ),
                      ),
                },
              ],
            )
          }
          disabled={gmail.loading || gmail.connecting || gmail.syncing}
          styles={styles}
          colors={colors}
        />
      ) : null}
      <Text style={styles.smallMuted}>{statusDetail(gmail)}</Text>
      {gmail.state.lastSuccessfulAt ? (
        <Text style={styles.smallMuted}>
          Last successful sync: {new Date(gmail.state.lastSuccessfulAt).toLocaleString()}
        </Text>
      ) : null}
      {gmail.state.status === 'reconnect_required' ? (
        <Text style={styles.errorText}>
          Gmail authorization or read permission expired. Reconnect Gmail to resume scanning.
        </Text>
      ) : null}
      {gmail.uiError ? <Text style={styles.errorText}>{gmail.uiError}</Text> : null}
    </Card>
  );

  async function syncNow(): Promise<void> {
    try {
      const result = await gmail.syncNow();
      Alert.alert(
        'Gmail sync complete',
        `${result.insertedTransactions} pending transaction(s) added; ${result.duplicateTransactions} duplicate(s) skipped.`,
      );
    } catch (cause) {
      Alert.alert(
        'Gmail sync failed',
        cause instanceof Error ? cause.message : 'Could not synchronize Gmail.',
      );
    }
  }
}

function statusDetail(gmail: GoogleGmailController): string {
  if (gmail.syncing)
    return 'Scanning recent Inbox and Trash alerts. Khisafe will not change messages.';
  switch (gmail.state.status) {
    case 'syncing':
      return 'Gmail synchronization is in progress.';
    case 'success':
      return 'The latest bounded Gmail synchronization completed.';
    case 'reconnect_required':
      return 'Reconnect Gmail to restore read-only access.';
    case 'failed':
      return 'The last synchronization did not complete; its checkpoint was not advanced.';
    default:
      return 'Background synchronization is attempted approximately every six hours when Android permits it.';
  }
}
