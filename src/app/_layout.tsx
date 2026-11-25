import { Stack, useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { getNotificationRoute } from '../navigation/notificationRouting';
import { AppBackHandler } from '../navigation/AppBackHandler';
import { ThemeProvider, useTheme } from '../shared/theme/ThemeProvider';
import { KhisafeSnapshotProvider } from '../providers/AppProviders';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <KhisafeSnapshotProvider>
          <RootNavigator />
        </KhisafeSnapshotProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function RootNavigator() {
  const router = useRouter();
  const response = Notifications.useLastNotificationResponse();
  const { colors } = useTheme();

  useEffect(() => {
    if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const request = response.notification.request;
    const route = getNotificationRoute(request.content.data);
    Notifications.clearLastNotificationResponse();
    if (route) router.push(route);
  }, [response, router]);

  return (
    <AppBackHandler>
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
