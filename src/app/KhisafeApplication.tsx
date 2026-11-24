import { useCallback, useEffect } from 'react';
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
  const { setError, snapshotComplete, setLocked } = snapshotState;
  const reportBiometricError = useCallback((message: string) => setError(message), [setError]);
  const biometric = useBiometricLock(reportBiometricError);

  useEffect(() => {
    setLocked(biometric.locked);
  }, [biometric.locked, setLocked]);

  useApplicationNotifications(!biometric.locked && snapshotComplete, setError);

  return (
    <KhisafeMainContent
      widgetAddScreen={widgetAddScreen}
      navigation={navigation}
      snapshotState={snapshotState}
      biometric={biometric}
    />
  );
}
