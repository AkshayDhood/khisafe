import * as Google from 'expo-auth-session/providers/google';
import type { TokenResponse } from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GoogleApiError } from '../core/google/googleApiClient';
import { googleUnifiedScopes } from '../core/google/googlePermissions';
import {
  getGoogleOAuthConfig,
  googleOAuthConfigurationError,
} from '../core/google/googleOAuthConfig';
import {
  getUnifiedGrantedScopes,
  GoogleReauthorizationRequiredError,
  GoogleTokenManager,
  onUnifiedInvalidGrant,
} from '../core/google/googleTokenManager';
import {
  GoogleAuthContext,
  type GoogleAuthAccount,
  type GoogleAuthConnectedEvent,
  type GoogleAuthConnectedListener,
  type GoogleAuthController,
  type GoogleAuthSimpleListener,
  type GoogleAuthStatus,
} from './GoogleAuthContext';

const ACCOUNT_IDENTITY_KEY = 'google_account_identity';

async function loadStoredAccountIdentity(): Promise<GoogleAuthAccount | null> {
  try {
    const raw = await SecureStore.getItemAsync(ACCOUNT_IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GoogleAuthAccount>;
    if (typeof parsed.id === 'string' && typeof parsed.email === 'string') {
      return { id: parsed.id, email: parsed.email };
    }
    return null;
  } catch {
    return null;
  }
}

async function saveStoredAccountIdentity(account: GoogleAuthAccount): Promise<void> {
  await SecureStore.setItemAsync(ACCOUNT_IDENTITY_KEY, JSON.stringify(account));
}

async function clearStoredAccountIdentity(): Promise<void> {
  await SecureStore.deleteItemAsync(ACCOUNT_IDENTITY_KEY);
}

/**
 * Shared Google authentication provider.
 *
 * Owns ONLY Google account identity, OAuth sign-in/disconnect, token persistence,
 * and authentication lifecycle events. It does NOT schedule, cancel, execute, or
 * own operational state for Gmail Sync or Google Drive Backup.
 */
export function GoogleAuthProvider({ children }: { children: ReactNode }) {
  const oauthConfig = useMemo(() => getGoogleOAuthConfig(), []);
  const configurationError = oauthConfig ? null : googleOAuthConfigurationError();
  const tokenManager = useMemo(
    () => (oauthConfig ? new GoogleTokenManager(oauthConfig) : null),
    [oauthConfig],
  );

  const [account, setAccount] = useState<GoogleAuthAccount | null>(null);
  const [grantedScopes, setGrantedScopes] = useState<string[]>([]);
  const [authStatus, setAuthStatus] = useState<GoogleAuthStatus>('signed_out');
  const [connecting, setConnecting] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);
  const [pendingAuth, setPendingAuth] = useState(false);
  const [authLoginHint, setAuthLoginHint] = useState<string | undefined>(undefined);
  const [authPrompt, setAuthPrompt] = useState<(() => Promise<{ type: string }>) | null>(null);

  const promptStarted = useRef(false);
  const isMountedRef = useRef(true);
  const connectedListenersRef = useRef<Set<GoogleAuthConnectedListener>>(new Set());
  const disconnectedListenersRef = useRef<Set<GoogleAuthSimpleListener>>(new Set());
  const invalidGrantListenersRef = useRef<Set<GoogleAuthSimpleListener>>(new Set());

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Hydrate stored account identity and granted scopes once on mount.
  useEffect(() => {
    let active = true;
    void Promise.all([loadStoredAccountIdentity(), getUnifiedGrantedScopes()])
      .then(([storedAccount, scopes]) => {
        if (!active || !isMountedRef.current) return;
        setAccount(storedAccount);
        setGrantedScopes(scopes);
        if (storedAccount) {
          setAuthStatus(scopes.length > 0 ? 'authenticated' : 'reconnect_required');
        } else {
          setAuthStatus('signed_out');
        }
      })
      .catch(() => {
        // Ignore transient SecureStore hydration failures.
      });
    return () => {
      active = false;
    };
  }, []);

  const onConnected = useCallback((listener: GoogleAuthConnectedListener) => {
    connectedListenersRef.current.add(listener);
    return () => {
      connectedListenersRef.current.delete(listener);
    };
  }, []);

  const onDisconnected = useCallback((listener: GoogleAuthSimpleListener) => {
    disconnectedListenersRef.current.add(listener);
    return () => {
      disconnectedListenersRef.current.delete(listener);
    };
  }, []);

  const onInvalidGrant = useCallback((listener: GoogleAuthSimpleListener) => {
    invalidGrantListenersRef.current.add(listener);
    return () => {
      invalidGrantListenersRef.current.delete(listener);
    };
  }, []);

  const emitConnected = useCallback(async (event: GoogleAuthConnectedEvent) => {
    for (const listener of connectedListenersRef.current) {
      try {
        await listener(event);
      } catch {
        // Feature listeners handle their own errors independently.
      }
    }
  }, []);

  const emitDisconnected = useCallback(async () => {
    for (const listener of disconnectedListenersRef.current) {
      try {
        await listener();
      } catch {
        // Feature listeners handle their own errors independently.
      }
    }
  }, []);

  const emitInvalidGrant = useCallback(async () => {
    for (const listener of invalidGrantListenersRef.current) {
      try {
        await listener();
      } catch {
        // Feature listeners handle their own errors independently.
      }
    }
  }, []);

  // Forward unified token invalid_grant events to subscribed feature providers.
  useEffect(() => {
    return onUnifiedInvalidGrant(async () => {
      if (isMountedRef.current) {
        setAuthStatus('reconnect_required');
        setGrantedScopes([]);
        setUiError(
          'Google Account authorization is no longer valid. Reconnect Google Account to continue.',
        );
      }
      await emitInvalidGrant();
    });
  }, [emitInvalidGrant]);

  const closeAuthFlow = useCallback(() => {
    promptStarted.current = false;
    setPendingAuth(false);
    setAuthLoginHint(undefined);
  }, []);

  const finishAuthorization = useCallback(() => {
    closeAuthFlow();
    if (isMountedRef.current) setConnecting(false);
  }, [closeAuthFlow]);

  const handlePromptReady = useCallback((prompt: (() => Promise<{ type: string }>) | null) => {
    setAuthPrompt((current) => (current === prompt ? current : prompt));
  }, []);

  const connect = useCallback(() => {
    if (!oauthConfig) {
      if (isMountedRef.current) {
        setUiError(configurationError ?? 'Google OAuth is not configured for this build.');
      }
      return;
    }
    setUiError(null);
    setConnecting(true);
    setAuthLoginHint(account?.email);
    promptStarted.current = false;
    setPendingAuth(true);
  }, [account?.email, configurationError, oauthConfig]);

  useEffect(() => {
    if (!pendingAuth || !authPrompt) return;
    if (promptStarted.current) return;
    promptStarted.current = true;
    void authPrompt()
      .then((result) => {
        if (result.type === 'cancel' || result.type === 'dismiss') {
          finishAuthorization();
        }
      })
      .catch((cause: unknown) => {
        finishAuthorization();
        if (isMountedRef.current) {
          setUiError(
            cause instanceof Error ? cause.message : 'Google sign-in could not be started.',
          );
        }
      });
  }, [authPrompt, finishAuthorization, pendingAuth]);

  const handleUnifiedAuthTokens = useCallback(
    async (authentication: TokenResponse | null) => {
      closeAuthFlow();
      if (!authentication?.accessToken || !tokenManager || !oauthConfig) {
        finishAuthorization();
        if (isMountedRef.current) {
          setUiError('Google did not return an access token. Try connecting again.');
        }
        return;
      }
      try {
        const nextAccount = await loadGoogleAccount(authentication.accessToken);
        const existingAccount = await loadStoredAccountIdentity();

        if (existingAccount && existingAccount.id !== nextAccount.id) {
          throw new Error(
            'Disconnect your current Google account in Khisafe before connecting a different account.',
          );
        }

        const isSameAccount = existingAccount?.id === nextAccount.id;
        const effectiveScopes = await tokenManager.saveUnifiedSignInTokens(
          {
            accessToken: authentication.accessToken,
            refreshToken: authentication.refreshToken,
            expiresIn: authentication.expiresIn,
            scope: authentication.scope,
          },
          isSameAccount,
        );

        await saveStoredAccountIdentity(nextAccount);
        if (isMountedRef.current) {
          setAccount(nextAccount);
          setGrantedScopes(effectiveScopes);
          setAuthStatus('authenticated');
          setUiError(null);
        }
        await emitConnected({ account: nextAccount, grantedScopes: effectiveScopes });
        finishAuthorization();
      } catch (cause) {
        finishAuthorization();
        const message =
          cause instanceof GoogleApiError
            ? cause.message
            : cause instanceof GoogleReauthorizationRequiredError
              ? cause.message
              : cause instanceof Error
                ? cause.message
                : 'Could not connect Google Account.';
        if (isMountedRef.current) setUiError(message);
      }
    },
    [closeAuthFlow, emitConnected, finishAuthorization, oauthConfig, tokenManager],
  );

  const disconnect = useCallback(async () => {
    let revocationError: unknown;
    if (tokenManager) {
      try {
        await tokenManager.revokeAndClearAll();
      } catch (cause) {
        revocationError = cause;
      }
    }
    await clearStoredAccountIdentity();
    if (isMountedRef.current) {
      setAccount(null);
      setGrantedScopes([]);
      setAuthStatus('signed_out');
      setUiError(revocationError instanceof Error ? revocationError.message : null);
    }
    await emitDisconnected();
    if (revocationError) throw revocationError;
  }, [emitDisconnected, tokenManager]);

  const controller = useMemo<GoogleAuthController>(
    () => ({
      configured: Boolean(oauthConfig),
      configurationError,
      oauthConfig,
      account,
      grantedScopes,
      authStatus,
      connecting,
      uiError,
      connect,
      disconnect,
      onConnected,
      onDisconnected,
      onInvalidGrant,
    }),
    [
      oauthConfig,
      configurationError,
      account,
      grantedScopes,
      authStatus,
      connecting,
      uiError,
      connect,
      disconnect,
      onConnected,
      onDisconnected,
      onInvalidGrant,
    ],
  );

  return (
    <GoogleAuthContext.Provider value={controller}>
      {oauthConfig && pendingAuth ? (
        <GoogleAuthFlow
          config={oauthConfig}
          loginHint={authLoginHint}
          onPromptReady={handlePromptReady}
          onResponse={(authentication) => {
            void handleUnifiedAuthTokens(authentication);
          }}
          onCancelled={finishAuthorization}
          onError={(message) => {
            finishAuthorization();
            if (isMountedRef.current) setUiError(message);
          }}
        />
      ) : null}
      {children}
    </GoogleAuthContext.Provider>
  );
}

function GoogleAuthFlow({
  config,
  loginHint,
  onPromptReady,
  onResponse,
  onCancelled,
  onError,
}: {
  config: NonNullable<ReturnType<typeof getGoogleOAuthConfig>>;
  loginHint?: string;
  onPromptReady: (prompt: (() => Promise<{ type: string }>) | null) => void;
  onResponse: (authentication: TokenResponse | null) => void;
  onCancelled: () => void;
  onError: (message: string) => void;
}) {
  // Freeze loginHint for the lifetime of this mounted auth session so rerenders
  // never regenerate GoogleAuthRequest or change its PKCE codeVerifier.
  const [sessionLoginHint] = useState(() => loginHint);
  const requestConfig = useMemo(
    () => ({
      androidClientId: config.androidClientId,
      webClientId: config.webClientId ?? undefined,
      scopes: googleUnifiedScopes(),
      ...(sessionLoginHint ? { loginHint: sessionLoginHint } : {}),
      extraParams: {
        access_type: 'offline',
        prompt: sessionLoginHint ? 'consent' : 'select_account consent',
        include_granted_scopes: 'true',
      },
    }),
    [config.androidClientId, config.webClientId, sessionLoginHint],
  );
  const [request, response, promptAsync] = Google.useAuthRequest(requestConfig);
  const responseHandled = useRef(false);
  const promptAsyncRef = useRef(promptAsync);
  useEffect(() => {
    promptAsyncRef.current = promptAsync;
  }, [promptAsync]);
  const stablePrompt = useCallback(() => promptAsyncRef.current(), []);

  useEffect(() => {
    onPromptReady(request ? stablePrompt : null);
    return () => onPromptReady(null);
  }, [onPromptReady, request, stablePrompt]);

  useEffect(() => {
    if (!response || responseHandled.current) return;
    if (response.type === 'success') {
      responseHandled.current = true;
      onResponse(response.authentication ?? null);
    } else if (response.type === 'cancel' || response.type === 'dismiss') {
      responseHandled.current = true;
      onCancelled();
    } else if (response.type === 'error') {
      responseHandled.current = true;
      onError(response.error?.message ?? 'Google sign-in failed.');
    }
  }, [onCancelled, onError, onResponse, response]);

  return null;
}

async function loadGoogleAccount(accessToken: string): Promise<GoogleAuthAccount> {
  let response: Response;
  try {
    response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new Error('Could not reach Google. Check your internet connection and try again.');
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error('Google sign-in did not grant account identity access. Reconnect and retry.');
    }
    throw new Error('Google could not verify the connected account. Try again.');
  }
  const identity = (await response.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
  };
  if (!identity.sub || !identity.email || identity.email_verified === false) {
    throw new Error('Google did not return a verified account email.');
  }
  return { id: identity.sub, email: identity.email };
}
