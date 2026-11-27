import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useKhisafeSnapshot } from '../features/home/hooks/useKhisafeSnapshot';

export { BiometricProvider, useSharedBiometricLock } from '../core/security/hooks/useBiometricLock';
export {
  FinanceDataProvider,
  useFinanceDataStore,
  useTabBarCoordination,
} from './FinanceDataContext';

const SnapshotContext = createContext<ReturnType<typeof useKhisafeSnapshot> | null>(null);

export function KhisafeSnapshotProvider({ children }: { children: ReactNode }) {
  const {
    snapshot,
    busy,
    showSlowLoading,
    error,
    setError,
    smsPermissionGranted,
    setSmsPermissionGranted,
    snapshotComplete,
    refresh,
    updateLastUsedAccountInSnapshot,
    clearSensitiveData,
    setLocked,
  } = useKhisafeSnapshot();
  const value = useMemo(
    () => ({
      snapshot,
      busy,
      showSlowLoading,
      error,
      setError,
      smsPermissionGranted,
      setSmsPermissionGranted,
      snapshotComplete,
      refresh,
      updateLastUsedAccountInSnapshot,
      clearSensitiveData,
      setLocked,
    }),
    [
      snapshot,
      busy,
      showSlowLoading,
      error,
      setError,
      smsPermissionGranted,
      setSmsPermissionGranted,
      snapshotComplete,
      refresh,
      updateLastUsedAccountInSnapshot,
      clearSensitiveData,
      setLocked,
    ],
  );
  return <SnapshotContext.Provider value={value}>{children}</SnapshotContext.Provider>;
}

export function useSharedKhisafeSnapshot() {
  const snapshotState = useContext(SnapshotContext);
  if (!snapshotState) throw new Error('KhisafeSnapshotProvider is missing.');
  return snapshotState;
}
