import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { authenticateUnlock, isDevelopmentEnv, isDeviceAuthenticationRequired } from '../biometric';
import { lockVault, unlockVault } from '../../vault/services/vaultKeyService';
import { clearDecryptedVaultCache } from '../../vault/services/vaultService';
import { getDatabase } from '../../database/connection/expoClient';

let sharedUnlocked = false;
let authCheckedAtStartup = false;
let isAuthenticating = false;

export function useBiometricLock(onError: (message: string) => void) {
  const [locked, setLockedState] = useState(() => !isDevelopmentEnv() && !sharedUnlocked);
  const authRequiredRef = useRef(!isDevelopmentEnv());

  const setLocked = useCallback((isLocked: boolean) => {
    setLockedState(isLocked);
    if (isLocked) {
      sharedUnlocked = false;
      void lockVault();
      clearDecryptedVaultCache();
    }
  }, []);

  const unlock = useCallback(async (): Promise<boolean> => {
    if (isAuthenticating) return false;
    isAuthenticating = true;
    try {
      const unlocked = await authenticateUnlock();
      sharedUnlocked = unlocked;
      setLockedState(!unlocked);

      if (unlocked) {
        try {
          const db = await getDatabase();
          await unlockVault(db);
        } catch (vaultError) {
          // Vault encryption/keystore failure must never block normal finance functionality
          console.warn('[vault] post-auth unlock warning', vaultError);
        }
      } else {
        void lockVault();
        clearDecryptedVaultCache();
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
          setLocked(true);
          await unlock();
        } else {
          sharedUnlocked = true;
          setLockedState(false);
          try {
            const db = await getDatabase();
            await unlockVault(db);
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
  }, [unlock, onError, setLocked]);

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
            setLockedState(false);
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
