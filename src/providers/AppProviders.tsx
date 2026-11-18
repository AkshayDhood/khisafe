import { createContext, useContext, type ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { usePaisaSnapshot } from '../features/home/hooks/usePaisaSnapshot';

const SnapshotContext = createContext<ReturnType<typeof usePaisaSnapshot> | null>(null);

export function PaisaSnapshotProvider({ children }: { children: ReactNode }) {
  const snapshotState = usePaisaSnapshot();
  return <SnapshotContext.Provider value={snapshotState}>{children}</SnapshotContext.Provider>;
}

export function useSharedPaisaSnapshot() {
  const snapshotState = useContext(SnapshotContext);
  if (!snapshotState) throw new Error('PaisaSnapshotProvider is missing.');
  return snapshotState;
}

type AppProvidersProps = {
  children: ReactNode;
};

export function AppProviders({ children }: AppProvidersProps) {
  return <SafeAreaProvider>{children}</SafeAreaProvider>;
}
