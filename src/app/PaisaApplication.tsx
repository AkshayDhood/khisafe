import { useCallback } from 'react';
import { useBiometricLock } from '../core/security/hooks/useBiometricLock';
import { useSharedPaisaSnapshot } from '../providers/AppProviders';
import { useApplicationNotifications } from '../initialization/useApplicationNotifications';
import PaisaMainContent from '../presentation/PaisaMainContent';
import { useAppNavigation } from '../navigation/useAppNavigation';

export default function PaisaApplication({
  widgetAddScreen = false,
}: {
  widgetAddScreen?: boolean;
}) {
  const navigation = useAppNavigation();
  const snapshotState = useSharedPaisaSnapshot();
  const { setError, snapshotComplete, snapshot } = snapshotState;
  const reportBiometricError = useCallback((message: string) => setError(message), [setError]);
  const biometric = useBiometricLock(reportBiometricError);
  useApplicationNotifications(snapshotComplete ? snapshot : null, setError);

  return (
    <PaisaMainContent
      widgetAddScreen={widgetAddScreen}
      navigation={navigation}
      snapshotState={snapshotState}
      biometric={biometric}
    />
  );
}
