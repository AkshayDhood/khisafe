import { useCallback } from 'react';
import { useBiometricLock } from '../core/security/hooks/useBiometricLock';
import { usePaisaSnapshot } from '../features/home/hooks/usePaisaSnapshot';
import { useApplicationNotifications } from '../initialization/useApplicationNotifications';
import PaisaMainContent from '../presentation/PaisaMainContent';
import { useAppNavigation } from '../navigation/useAppNavigation';

export default function PaisaApplication({
  widgetAddScreen = false,
}: {
  widgetAddScreen?: boolean;
}) {
  const navigation = useAppNavigation();
  const snapshotState = usePaisaSnapshot();
  const reportBiometricError = useCallback(
    (message: string) => snapshotState.setError(message),
    [snapshotState.setError],
  );
  const biometric = useBiometricLock(reportBiometricError);
  useApplicationNotifications(snapshotState.snapshot, snapshotState.setError);

  return (
    <PaisaMainContent
      widgetAddScreen={widgetAddScreen}
      navigation={navigation}
      snapshotState={snapshotState}
      biometric={biometric}
    />
  );
}
