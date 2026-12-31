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
import { classifyVaultError } from '../../vault/services/vaultErrors';
import { getVaultRecoveryInfo, lockVault, unlockVault } from '../../vault/services/vaultKeyService';
import type { VaultRecoveryInfo } from '../../vault/types';
import { clearDecryptedVaultCache } from '../../vault/services/vaultCacheService';
import type { DbClient } from '../../database/connection/adapter';
import { getDatabase } from '../../database/connection/expoClient';

let sharedUnlocked = false;
let authCheckedAtStartup = false;
let isAuthenticating = false;
let activeLockPromise: Promise<void> | null = null;

export async function executeRetryVaultUnlock(params: {
  locked: boolean;
  recoveryInfo: VaultRecoveryInfo | null;
  unlockWithAuth: () => Promise<boolean>;
  unlockVaultSession: (db: DbClient) => Promise<boolean>;
  openDb: () => Promise<DbClient>;
  onResolved: () => Promise<void>;
  onFailure: (info: VaultRecoveryInfo) => void;
}): Promise<boolean> {
  const shouldPromptAuth =
    params.locked ||
    params.recoveryInfo?.code === 'VAULT_NOT_AUTHENTICATED' ||
    params.recoveryInfo?.kind === 'auth_required' ||
    params.recoveryInfo?.kind === 'locked';

  try {
    if (shouldPromptAuth) {
      const authenticated = await params.unlockWithAuth();
      if (!authenticated) {
        await params.onResolved();
        return false;
      }
      const postAuthFailure = getVaultRecoveryInfo();
      if (postAuthFailure) {
        params.onFailure(postAuthFailure);
        await params.onResolved();
        return false;
      }
      await params.onResolved();
      return true;
    }

    const db = await params.openDb();
    await params.unlockVaultSession(db);
    await params.onResolved();
    return true;
  } catch (cause) {
    const classified = classifyVaultError(cause);
    params.onFailure(classified);
    await params.onResolved();
    return false;
  }
}

export function useBiometricLock(onError: (message: string) => void) {
  const [locked, setLockedState] = useState(() => !isDevelopmentEnv() && !sharedUnlocked);
  const [vaultFailure, setVaultFailure] = useState<VaultRecoveryInfo | null>(() =>
    getVaultRecoveryInfo(),
  );
  const authRequiredRef = useRef<DeviceAuthenticationRequirement>(
    isDevelopmentEnv() ? 'not_required' : 'unknown',
  );

  const setLocked = useCallback((isLocked: boolean) => {
    setLockedState(isLocked);
    if (isLocked) {
      sharedUnlocked = false;
      clearDecryptedVaultCache();
      activeLockPromise = lockVault().catch((err) => {
        console.warn('[vault] lockVault error', classifyVaultError(err).code);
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
          setVaultFailure(null);
        } catch (vaultError) {
          // Vault encryption/keystore failure must never block normal finance functionality
          const info = classifyVaultError(vaultError);
          setVaultFailure(info);
          console.warn('[vault] post-auth unlock warning', info.code);
        }
      } else {
        clearDecryptedVaultCache();
        activeLockPromise = lockVault().catch((err) => {
          console.warn('[vault] lockVault error', classifyVaultError(err).code);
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
        if (required === 'unknown') {
          sharedUnlocked = false;
          setLockedState(true);
          clearDecryptedVaultCache();
          activeLockPromise = lockVault().catch((err) => {
            console.warn('[vault] startup lock error', classifyVaultError(err).code);
          });
          onError('Could not verify device security. Khisafe remains locked; try again.');
          return;
        }
        if (required === 'required') {
          sharedUnlocked = false;
          setLockedState(true);
          clearDecryptedVaultCache();
          activeLockPromise = lockVault().catch((err) => {
            console.warn('[vault] startup lock error', classifyVaultError(err).code);
          });
          await unlock();
        } else {
          sharedUnlocked = true;
          setLockedState(false);
          try {
            const db = await getDatabase();
            await unlockVault(db, { fromAuthentication: true });
            setVaultFailure(null);
          } catch (vaultError) {
            setVaultFailure(classifyVaultError(vaultError));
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
            try {
              const db = await getDatabase();
              await unlockVault(db, { fromAuthentication: true });
              setVaultFailure(null);
            } catch (vaultError) {
              setVaultFailure(classifyVaultError(vaultError));
            }
          }
        }
      }
    });
    return () => subscription.remove();
  }, [unlock, setLocked, onError]);

  return {
    locked,
    unlock,
    vaultFailure,
    setVaultFailure,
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
  const { locked, unlock, vaultFailure, setVaultFailure } = useBiometricLock(onError);
  const value = useMemo(
    () => ({ locked, unlock, vaultFailure, setVaultFailure }),
    [locked, unlock, vaultFailure, setVaultFailure],
  );
  return createElement(BiometricLockContext.Provider, { value }, children);
}

export function useSharedBiometricLock(): BiometricLockState {
  const context = useContext(BiometricLockContext);
  if (context) {
    return context;
  }
  throw new Error('BiometricProvider is missing.');
}
