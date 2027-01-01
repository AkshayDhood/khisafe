import { Stack, useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import * as WebBrowser from 'expo-web-browser';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect } from 'react';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';
import { getNotificationRoute } from '../navigation/notificationRouting';
import { AppBackHandler } from '../navigation/AppBackHandler';
import { useApplicationNotifications } from '../initialization/useApplicationNotifications';
import { ThemeProvider, useTheme } from '../shared/theme/ThemeProvider';
import { AppDialogProvider } from '../shared/components/AppDialog';
import { GoogleAuthProvider } from '../providers/GoogleAuthProvider';
import { GoogleDriveBackupProvider } from '../providers/GoogleDriveBackupProvider';
import { GmailSyncProvider } from '../providers/GmailSyncProvider';
import {
  BiometricProvider,
  FinanceDataProvider,
  KhisafeSnapshotProvider,
  useSharedBiometricLock,
  useSharedKhisafeSnapshot,
} from '../providers/AppProviders';

WebBrowser.maybeCompleteAuthSession();

export default function RootLayout() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <ThemeProvider>
        <AppDialogProvider>
          <KhisafeSnapshotProvider>
            <AppProvidersRoot />
          </KhisafeSnapshotProvider>
        </AppDialogProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function AppProvidersRoot() {
  const { setError } = useSharedKhisafeSnapshot();
  const reportBiometricError = useCallback((message: string) => setError(message), [setError]);

  return (
    <BiometricProvider onError={reportBiometricError}>
      <RootRuntime />
    </BiometricProvider>
  );
}

function RootRuntime() {
  const snapshotState = useSharedKhisafeSnapshot();
  const biometric = useSharedBiometricLock();
  const { setError, snapshotComplete, setLocked } = snapshotState;

  useEffect(() => {
    setLocked(biometric.locked);
  }, [biometric.locked, setLocked]);

  useApplicationNotifications(!biometric.locked && snapshotComplete, setError);

  return (
    <GoogleAuthProvider>
      <GoogleDriveBackupProvider appUnlocked={snapshotComplete && !biometric.locked}>
        <GmailSyncProvider appUnlocked={snapshotComplete && !biometric.locked}>
          <FinanceDataProvider locked={biometric.locked}>
            <RootNavigator />
          </FinanceDataProvider>
        </GmailSyncProvider>
      </GoogleDriveBackupProvider>
    </GoogleAuthProvider>
  );
}

function RootNavigator() {
  const router = useRouter();
  const response = Notifications.useLastNotificationResponse();
  const { colors, isDark } = useTheme();

  useEffect(() => {
    if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const request = response.notification.request;
    const route = getNotificationRoute(request.content.data);
    Notifications.clearLastNotificationResponse();
    if (route) router.push(route);
  }, [response, router]);

  return (
    <AppBackHandler>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          animation: 'none',
          contentStyle: { backgroundColor: colors.background },
        }}
      />
    </AppBackHandler>
  );
}
