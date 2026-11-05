import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import {
  authenticateUnlock,
  getBiometricStatus,
} from '../../services/biometric';

let sharedBiometricEnabled = false;
let sharedUnlocked = false;
let biometricCheckedAtStartup = false;

export function useBiometricLock(onError: (message: string) => void) {
  const [locked, setLocked] = useState(
    () => sharedBiometricEnabled && !sharedUnlocked,
  );
  const [biometricEnabled, setBiometricEnabled] = useState(sharedBiometricEnabled);

  const unlock = useCallback(async (): Promise<boolean> => {
    try {
      const unlocked = await authenticateUnlock();
      sharedUnlocked = unlocked;
      setLocked(!unlocked);
      return unlocked;
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : 'Could not unlock app');
      return false;
    }
  }, [onError]);

  useEffect(() => {
    if (biometricCheckedAtStartup) return;
    biometricCheckedAtStartup = true;
    let active = true;
    void getBiometricStatus()
      .then(async (status) => {
        if (!active) return;
        setBiometricEnabled(status.enabled);
        sharedBiometricEnabled = status.enabled;
        if (status.enabled) {
          sharedUnlocked = false;
          setLocked(true);
          await unlock();
        }
      })
      .catch((cause: unknown) =>
        onError(cause instanceof Error ? cause.message : 'Biometric status unavailable'),
      );
    return () => {
      active = false;
    };
  }, [unlock, onError]);

  useEffect(() => {
    if (!biometricEnabled) return;
    let wasBackgrounded = false;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        wasBackgrounded = true;
      } else if (wasBackgrounded) {
        wasBackgrounded = false;
        sharedUnlocked = false;
        setLocked(true);
        void unlock();
      }
    });
    return () => subscription.remove();
  }, [biometricEnabled, unlock]);

  return {
    locked,
    setLocked,
    biometricEnabled,
    setBiometricEnabled,
    unlock,
  };
}
