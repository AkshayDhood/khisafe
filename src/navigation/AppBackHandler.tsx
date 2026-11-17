import { useFocusEffect, usePathname, useRouter } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from 'react';
import { BackHandler, Platform } from 'react-native';
import { isRootTabRoute } from './routeState';

type BackHandlerEntry = { priority: number; onBack: () => void };
type RegisterBackHandler = (entry: BackHandlerEntry) => () => void;

const BackHandlerContext = createContext<RegisterBackHandler | null>(null);

export function AppBackHandler({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const handlers = useRef(new Map<symbol, BackHandlerEntry>());
  const register = useCallback<RegisterBackHandler>((entry) => {
    const key = Symbol();
    handlers.current.set(key, entry);
    return () => {
      handlers.current.delete(key);
    };
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') return;

    const onBack = () => {
      let active: BackHandlerEntry | undefined;
      for (const entry of handlers.current.values()) {
        if (!active || entry.priority > active.priority) active = entry;
      }
      if (active) {
        active.onBack();
      } else if (pathname === '/') {
        BackHandler.exitApp();
      } else if (isRootTabRoute(pathname) || !router.canGoBack()) {
        router.replace('/');
      } else {
        router.back();
      }
      return true;
    };

    let subscription = BackHandler.addEventListener('hardwareBackPress', onBack);
    // Register after the navigation container's own BackHandler.
    const timer = setTimeout(() => {
      subscription.remove();
      subscription = BackHandler.addEventListener('hardwareBackPress', onBack);
    }, 0);
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [pathname, router]);

  return <BackHandlerContext.Provider value={register}>{children}</BackHandlerContext.Provider>;
}

export function useLocalBackHandler(enabled: boolean, priority: number, onBack: () => void) {
  const register = useContext(BackHandlerContext);
  useFocusEffect(
    useCallback(() => {
      if (!enabled || !register) return;
      return register({ priority, onBack });
    }, [enabled, onBack, priority, register]),
  );
}
