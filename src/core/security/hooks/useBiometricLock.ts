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
import {
  authenticateUnlock,
  isDevelopmentEnv,
  isDeviceAuthenticationRequired,
  type DeviceAuthenticationRequirement,
} from '../biometric';

let sharedUnlocked = false;
let authCheckedAtStartup = false;
let isAuthenticating = false;

/**
 * Application-level biometric / device-credential UI lock.
 *
 * Provides UI access gating only — it does NOT encrypt, decrypt, or manage any
 * separate Vault cryptographic key. All database records (finance and Vault)
 * are protected by SQLCipher with its Android Keystore-backed key.
 */
export function useBiometricLock(onError: (message: string) => void) {
  const [locked, setLockedState] = useState(() => !isDevelopmentEnv() && !sharedUnlocked);
  const authRequiredRef = useRef<DeviceAuthenticationRequirement>(
    isDevelopmentEnv() ? 'not_required' : 'unknown',
  );

  const setLocked = useCallback((isLocked: boolean) => {
    setLockedState(isLocked);
    if (isLocked) {
      sharedUnlocked = false;
    }
  }, []);

  const unlock = useCallback(async (): Promise<boolean> => {
    if (isAuthenticating) return false;
    isAuthenticating = true;
    try {
      const unlocked = await authenticateUnlock();
      sharedUnlocked = unlocked;
      setLockedState(!unlocked);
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
        if (required === 'unknown') {
          sharedUnlocked = false;
          setLockedState(true);
          onError('Could not verify device security. Khisafe remains locked; try again.');
          return;
        }
        if (required === 'required') {
          sharedUnlocked = false;
          setLockedState(true);
          await unlock();
        } else {
          sharedUnlocked = true;
          setLockedState(false);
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
      if (state === 'background') {
        if (!isAuthenticating && authRequiredRef.current !== 'not_required') {
          wasBackgrounded = true;
          sharedUnlocked = false;
          setLocked(true);
        }
      } else if (state === 'active' && wasBackgrounded) {
        wasBackgrounded = false;
        if (!isAuthenticating) {
          const required = await isDeviceAuthenticationRequired();
          authRequiredRef.current = required;
          if (required === 'unknown') {
            setLocked(true);
            onError('Could not verify device security. Khisafe remains locked; try again.');
            return;
          }
          if (required === 'required') {
            sharedUnlocked = false;
            setLocked(true);
            void unlock();
          } else {
            sharedUnlocked = true;
            setLockedState(false);
          }
        }
      }
    });
    return () => subscription.remove();
  }, [unlock, setLocked, onError]);

  return {
    locked,
    unlock,
  };
}

type BiometricLockState = ReturnType<typeof useBiometricLock>;

const BiometricLockContext = createContext<BiometricLockState | null>(null);

export function BiometricProvider({
  onError,
  children,
}: {
  onError: (message: string) => void;
  children: ReactNode;
}) {
  const { locked, unlock } = useBiometricLock(onError);
  const value = useMemo(() => ({ locked, unlock }), [locked, unlock]);
  return createElement(BiometricLockContext.Provider, { value }, children);
}

export function useSharedBiometricLock(): BiometricLockState {
  const context = useContext(BiometricLockContext);
  if (context) {
    return context;
  }
  throw new Error('BiometricProvider is missing.');
}
