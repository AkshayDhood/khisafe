import { useSharedBiometricLock, useSharedKhisafeSnapshot } from '../providers/AppProviders';
import KhisafeMainContent from '../presentation/KhisafeMainContent';
import { useAppNavigation } from '../navigation/useAppNavigation';

export default function KhisafeApplication({
  widgetAddScreen = false,
  inTabNavigator = false,
}: {
  widgetAddScreen?: boolean;
  inTabNavigator?: boolean;
}) {
  const navigation = useAppNavigation();
  const snapshotState = useSharedKhisafeSnapshot();
  const biometric = useSharedBiometricLock();

  return (
    <KhisafeMainContent
      widgetAddScreen={widgetAddScreen}
      inTabNavigator={inTabNavigator}
      navigation={navigation}
      snapshotState={snapshotState}
      biometric={biometric}
    />
  );
}
