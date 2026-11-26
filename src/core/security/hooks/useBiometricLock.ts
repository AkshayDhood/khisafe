import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { authenticateUnlock, isDevelopmentEnv, isDeviceAuthenticationRequired } from '../biometric';
import { lockVault, unlockVault } from '../../vault/services/vaultKeyService';
import { clearDecryptedVaultCache } from '../../vault/services/vaultCacheService';
import { getDatabase } from '../../database/connection/expoClient';

let sharedUnlocked = false;
let authCheckedAtStartup = false;
let isAuthenticating = false;
let activeLockPromise: Promise<void> | null = null;

export function useBiometricLock(onError: (message: string) => void) {
  const [locked, setLockedState] = useState(() => !isDevelopmentEnv() && !sharedUnlocked);
  const authRequiredRef = useRef(!isDevelopmentEnv());

  const setLocked = useCallback((isLocked: boolean) => {
    setLockedState(isLocked);
    if (isLocked) {
      sharedUnlocked = false;
      clearDecryptedVaultCache();
      activeLockPromise = lockVault().catch((err) => {
        console.warn('[vault] lockVault error', err);
      });
    }
  }, []);

  const unlock = useCallback(async (): Promise<boolean> => {
    if (isAuthenticating) return false;
    isAuthenticating = true;
    try {
      // If a lock operation is currently running in background, await it before authenticating
      // so the native cipher is in a clean locked state before onAuthenticationSucceeded is triggered.
      if (activeLockPromise) {
        try {
          await activeLockPromise;
        } finally {
          activeLockPromise = null;
        }
      }

      const unlocked = await authenticateUnlock();
      sharedUnlocked = unlocked;
      setLockedState(!unlocked);

      if (unlocked) {
        try {
          const db = await getDatabase();
          await unlockVault(db, { fromAuthentication: true });
        } catch (vaultError) {
          // Vault encryption/keystore failure must never block normal finance functionality
          console.warn('[vault] post-auth unlock warning', vaultError);
        }
      } else {
        clearDecryptedVaultCache();
        activeLockPromise = lockVault().catch((err) => {
          console.warn('[vault] lockVault error', err);
        });
      }

      return unlocked;
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : 'Could not unlock app');
      setLocked(true);
      return false;
    } finally {
      isAuthenticating = false;
    }
  }, [onError, setLocked]);

  useEffect(() => {
    if (authCheckedAtStartup) return;
    authCheckedAtStartup = true;
    let active = true;

    void isDeviceAuthenticationRequired()
      .then(async (required) => {
        if (!active) return;
        authRequiredRef.current = required;
        if (required) {
          sharedUnlocked = false;
          setLockedState(true);
          clearDecryptedVaultCache();
          activeLockPromise = lockVault().catch((err) => {
            console.warn('[vault] startup lock error', err);
          });
          await unlock();
        } else {
          sharedUnlocked = true;
          setLockedState(false);
          try {
            const db = await getDatabase();
            await unlockVault(db, { fromAuthentication: true });
          } catch {
            // Non-secure environments allow access without lock
          }
        }
      })
      .catch((cause: unknown) =>
        onError(cause instanceof Error ? cause.message : 'Authentication check unavailable'),
      );

    return () => {
      active = false;
    };
  }, [unlock, onError]);

  useEffect(() => {
    let wasBackgrounded = false;
    const subscription = AppState.addEventListener('change', async (state: AppStateStatus) => {
      // On Android, transient alerts, keyboards, and dialogs can trigger 'inactive'.
      // Only treat actual 'background' state as application backgrounding.
      if (state === 'background') {
        if (!isAuthenticating && authRequiredRef.current) {
          wasBackgrounded = true;
          sharedUnlocked = false;
          setLocked(true);
        }
      } else if (state === 'active' && wasBackgrounded) {
        wasBackgrounded = false;
        if (!isAuthenticating) {
          const required = await isDeviceAuthenticationRequired();
          authRequiredRef.current = required;
          if (required) {
            sharedUnlocked = false;
            setLocked(true);
            void unlock();
          } else {
            sharedUnlocked = true;
            setLockedState(false);
            try {
              const db = await getDatabase();
              await unlockVault(db, { fromAuthentication: true });
            } catch {
              // Non-secure environments allow access without lock
            }
          }
        }
      }
    });
    return () => subscription.remove();
  }, [unlock, setLocked]);

  return {
    locked,
    setLocked,
    unlock,
  };
}

export type BiometricLockState = ReturnType<typeof useBiometricLock>;

const BiometricLockContext = createContext<BiometricLockState | null>(null);

export function BiometricProvider({
  onError,
  children,
}: {
  onError: (message: string) => void;
  children: ReactNode;
}) {
  const { locked, setLocked, unlock } = useBiometricLock(onError);
  const value = useMemo(() => ({ locked, setLocked, unlock }), [locked, setLocked, unlock]);
  return createElement(BiometricLockContext.Provider, { value }, children);
}

export function useSharedBiometricLock(): BiometricLockState {
  const context = useContext(BiometricLockContext);
  if (context) {
    return context;
  }
  throw new Error('BiometricProvider is missing.');
}
