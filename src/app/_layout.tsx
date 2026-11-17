import { Stack, useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { getNotificationRoute } from '../navigation/notificationRouting';
import { AppBackHandler } from '../navigation/AppBackHandler';

export default function RootLayout() {
  const router = useRouter();
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const request = response.notification.request;
    const route = getNotificationRoute(request.content.data);
    Notifications.clearLastNotificationResponse();
    if (route) router.push(route);
  }, [response, router]);

  return (
    <AppBackHandler>
      <Stack screenOptions={{ headerShown: false }} />
    </AppBackHandler>
  );
}
