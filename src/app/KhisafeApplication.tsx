import { useCallback } from 'react';
import { useBiometricLock } from '../core/security/hooks/useBiometricLock';
import { useSharedKhisafeSnapshot } from '../providers/AppProviders';
import { useApplicationNotifications } from '../initialization/useApplicationNotifications';
import KhisafeMainContent from '../presentation/KhisafeMainContent';
import { useAppNavigation } from '../navigation/useAppNavigation';

export default function KhisafeApplication({
  widgetAddScreen = false,
}: {
  widgetAddScreen?: boolean;
}) {
  const navigation = useAppNavigation();
  const snapshotState = useSharedKhisafeSnapshot();
  const { setError, snapshotComplete, snapshot } = snapshotState;
  const reportBiometricError = useCallback((message: string) => setError(message), [setError]);
  const biometric = useBiometricLock(reportBiometricError);
  useApplicationNotifications(snapshotComplete ? snapshot : null, setError);

  return (
    <KhisafeMainContent
      widgetAddScreen={widgetAddScreen}
      navigation={navigation}
      snapshotState={snapshotState}
      biometric={biometric}
    />
  );
}
