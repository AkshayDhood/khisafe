import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { authenticateUnlock, isDevelopmentEnv, isDeviceAuthenticationRequired } from '../biometric';

let sharedUnlocked = false;
let authCheckedAtStartup = false;
let isAuthenticating = false;

export function useBiometricLock(onError: (message: string) => void) {
  const [locked, setLocked] = useState(() => !isDevelopmentEnv() && !sharedUnlocked);
  const authRequiredRef = useRef(!isDevelopmentEnv());

  const unlock = useCallback(async (): Promise<boolean> => {
    if (isAuthenticating) return false;
    isAuthenticating = true;
    try {
      const unlocked = await authenticateUnlock();
      sharedUnlocked = unlocked;
      setLocked(!unlocked);
      return unlocked;
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : 'Could not unlock app');
      setLocked(true);
      return false;
    } finally {
      isAuthenticating = false;
    }
  }, [onError]);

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
          setLocked(true);
          await unlock();
        } else {
          sharedUnlocked = true;
          setLocked(false);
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
    const subscription = AppState.addEventListener('change', async (state) => {
      if (state !== 'active') {
        if (!isAuthenticating && authRequiredRef.current) {
          wasBackgrounded = true;
          sharedUnlocked = false;
          setLocked(true);
        }
      } else if (wasBackgrounded) {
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
            setLocked(false);
          }
        }
      }
    });
    return () => subscription.remove();
  }, [unlock]);

  return {
    locked,
    setLocked,
    unlock,
  };
}
