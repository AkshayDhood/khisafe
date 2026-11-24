import { createContext, useContext, type ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useKhisafeSnapshot } from '../features/home/hooks/useKhisafeSnapshot';

const SnapshotContext = createContext<ReturnType<typeof useKhisafeSnapshot> | null>(null);

export function KhisafeSnapshotProvider({ children }: { children: ReactNode }) {
  const snapshotState = useKhisafeSnapshot();
  return <SnapshotContext.Provider value={snapshotState}>{children}</SnapshotContext.Provider>;
}

export function useSharedKhisafeSnapshot() {
  const snapshotState = useContext(SnapshotContext);
  if (!snapshotState) throw new Error('KhisafeSnapshotProvider is missing.');
  return snapshotState;
}

type AppProvidersProps = {
  children: ReactNode;
};

export function AppProviders({ children }: AppProvidersProps) {
  return <SafeAreaProvider>{children}</SafeAreaProvider>;
}
