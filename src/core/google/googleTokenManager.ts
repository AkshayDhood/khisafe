import * as SecureStore from 'expo-secure-store';
import * as AuthSession from 'expo-auth-session';
import * as Google from 'expo-auth-session/providers/google';
import type { GoogleOAuthConfig } from './googleOAuthConfig';
import {
  GOOGLE_DRIVE_SCOPE,
  GOOGLE_GMAIL_READONLY_SCOPE,
  googleUnifiedScopes,
} from './googlePermissions';

export type GoogleService = 'drive' | 'gmail';

type GoogleServiceMetadata = {
  scope: string;
  serviceName: string;
  permissionDescription: string;
};

const UNIFIED_KEYS = {
  accessToken: 'google_account_access_token',
  refreshToken: 'google_account_refresh_token',
  accessTokenExpiry: 'google_account_access_token_expiry',
  grantedScopes: 'google_account_granted_scopes',
  scopeVersion: 'google_account_scope_version',
  currentScopeVersion: 'unified.drive-gmail.v1',
} as const;

const SERVICE_METADATA: Record<GoogleService, GoogleServiceMetadata> = {
  drive: {
    scope: GOOGLE_DRIVE_SCOPE,
    serviceName: 'Google Drive',
    permissionDescription: 'Google Drive file',
  },
  gmail: {
    scope: GOOGLE_GMAIL_READONLY_SCOPE,
    serviceName: 'Gmail',
    permissionDescription: 'Gmail read-only',
  },
};

const TOKEN_EXPIRY_MARGIN_MS = 60_000;

type UnifiedRefreshResult = {
  accessToken: string;
  grantedScopes: string[];
};

let inFlightUnifiedRefresh: {
  refreshToken: string;
  promise: Promise<UnifiedRefreshResult>;
} | null = null;

let unifiedCredentialGeneration = 0;

type UnifiedInvalidGrantHandler = () => Promise<void> | void;
const unifiedInvalidGrantHandlers = new Set<UnifiedInvalidGrantHandler>();

/**
 * Registers a callback invoked when the unified Google refresh token fails with
 * `invalid_grant` so higher-level coordinators/UI can mark both Drive and Gmail
 * as requiring reconnection and unregister background tasks without circular imports.
 */
export function onUnifiedInvalidGrant(handler: UnifiedInvalidGrantHandler): () => void {
  unifiedInvalidGrantHandlers.add(handler);
  return () => {
    unifiedInvalidGrantHandlers.delete(handler);
  };
}

async function notifyUnifiedInvalidGrant(): Promise<void> {
  for (const handler of unifiedInvalidGrantHandlers) {
    try {
      await handler();
    } catch {
      // Ignore invalid_grant callback failures.
    }
  }
}

export class GoogleReauthorizationRequiredError extends Error {
  constructor(message = 'Reconnect the Google account to continue.') {
    super(message);
    this.name = 'GoogleReauthorizationRequiredError';
  }
}

export type GoogleSignInTokens = {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  scope?: string;
};

function parseScopes(scopeValue: string | null | undefined): string[] {
  if (!scopeValue) return [];
  return [...new Set(scopeValue.trim().split(/\s+/).filter(Boolean))];
}

function mergeScopes(existing: readonly string[], incoming: readonly string[]): string[] {
  return [...new Set([...existing, ...incoming])];
}

function isTokenFresh(accessToken: string | null, expiryValue: string | null): boolean {
  if (!accessToken) return false;
  const expiry = expiryValue ? Number(expiryValue) : Number.NaN;
  return Number.isFinite(expiry) && expiry > Date.now() + TOKEN_EXPIRY_MARGIN_MS;
}

export async function getUnifiedGrantedScopes(): Promise<string[]> {
  const [unifiedScopeValue, unifiedScopeVersion] = await Promise.all([
    SecureStore.getItemAsync(UNIFIED_KEYS.grantedScopes),
    SecureStore.getItemAsync(UNIFIED_KEYS.scopeVersion),
  ]);
  if (unifiedScopeVersion === UNIFIED_KEYS.currentScopeVersion) {
    return parseScopes(unifiedScopeValue);
  }
  return [];
}

export async function getMissingGoogleScopes(): Promise<string[]> {
  const granted = await getUnifiedGrantedScopes();
  return [GOOGLE_DRIVE_SCOPE, GOOGLE_GMAIL_READONLY_SCOPE].filter(
    (scope) => !granted.includes(scope),
  );
}

export class GoogleTokenManager {
  private readonly metadata: GoogleServiceMetadata;

  constructor(
    private readonly config: GoogleOAuthConfig,
    readonly service: GoogleService = 'drive',
    private readonly expectedAccountId?: string,
  ) {
    this.metadata = SERVICE_METADATA[service];
  }

  private async assertExpectedAccount(): Promise<void> {
    if (!this.expectedAccountId) return;
    const raw = await SecureStore.getItemAsync('google_account_identity');
    const identity = raw ? (JSON.parse(raw) as { id?: string } | null) : null;
    if (!identity?.id || identity.id !== this.expectedAccountId) {
      throw new GoogleReauthorizationRequiredError(
        'Connected Google account changed. Re-enable Auto Backup for the new account.',
      );
    }
  }

  /**
   * Saves tokens into the unified Google account namespace using `scopeVersion`
   * as a commit marker.
   */
  async saveUnifiedSignInTokens(
    tokens: GoogleSignInTokens,
    preserveRefreshToken: boolean,
  ): Promise<string[]> {
    const [existingScopesValue, existingScopeVersion, existingUnifiedRefresh] = await Promise.all([
      SecureStore.getItemAsync(UNIFIED_KEYS.grantedScopes),
      SecureStore.getItemAsync(UNIFIED_KEYS.scopeVersion),
      SecureStore.getItemAsync(UNIFIED_KEYS.refreshToken),
    ]);

    const committedExistingScopes =
      existingScopeVersion === UNIFIED_KEYS.currentScopeVersion
        ? parseScopes(existingScopesValue)
        : [];
    const incomingScopes = parseScopes(tokens.scope);
    const effectiveScopes = preserveRefreshToken
      ? mergeScopes(committedExistingScopes, incomingScopes)
      : incomingScopes;

    if (effectiveScopes.length === 0) {
      throw new GoogleReauthorizationRequiredError(
        'Google did not confirm granted permissions. Reconnect Google Account to continue.',
      );
    }

    const refreshToKeep =
      tokens.refreshToken ?? (preserveRefreshToken ? existingUnifiedRefresh : null);

    // 1. Invalidate commit marker before writing so partial writes are never usable.
    await SecureStore.deleteItemAsync(UNIFIED_KEYS.scopeVersion);

    // 2. Write token payload fields.
    await SecureStore.setItemAsync(UNIFIED_KEYS.accessToken, tokens.accessToken);
    await SecureStore.setItemAsync(
      UNIFIED_KEYS.accessTokenExpiry,
      tokens.expiresIn ? String(Date.now() + tokens.expiresIn * 1000) : '',
    );
    if (refreshToKeep) {
      await SecureStore.setItemAsync(UNIFIED_KEYS.refreshToken, refreshToKeep);
    } else {
      await SecureStore.deleteItemAsync(UNIFIED_KEYS.refreshToken);
    }
    await SecureStore.setItemAsync(UNIFIED_KEYS.grantedScopes, effectiveScopes.join(' '));

    // 3. Commit marker last — unified credentials are only considered valid once this succeeds.
    await SecureStore.setItemAsync(UNIFIED_KEYS.scopeVersion, UNIFIED_KEYS.currentScopeVersion);
    unifiedCredentialGeneration += 1;

    return effectiveScopes;
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    await this.assertExpectedAccount();
    const [unifiedAccess, unifiedRefresh, unifiedExpiry, unifiedScopesValue, unifiedScopeVersion] =
      await Promise.all([
        SecureStore.getItemAsync(UNIFIED_KEYS.accessToken),
        SecureStore.getItemAsync(UNIFIED_KEYS.refreshToken),
        SecureStore.getItemAsync(UNIFIED_KEYS.accessTokenExpiry),
        SecureStore.getItemAsync(UNIFIED_KEYS.grantedScopes),
        SecureStore.getItemAsync(UNIFIED_KEYS.scopeVersion),
      ]);

    const unifiedCommitted = unifiedScopeVersion === UNIFIED_KEYS.currentScopeVersion;
    const unifiedScopes = unifiedCommitted ? parseScopes(unifiedScopesValue) : [];
    const hasUnifiedToken = unifiedCommitted && Boolean(unifiedAccess || unifiedRefresh);
    const unifiedCoversService =
      unifiedScopes.length > 0 && unifiedScopes.includes(this.metadata.scope);

    if (hasUnifiedToken && unifiedCoversService) {
      if (!forceRefresh && isTokenFresh(unifiedAccess, unifiedExpiry)) {
        return unifiedAccess!;
      }
      if (unifiedRefresh) {
        return this.refreshUnifiedToken(unifiedRefresh, unifiedScopes);
      }
    }

    throw new GoogleReauthorizationRequiredError(
      `Reconnect Google Account to enable ${this.metadata.serviceName}.`,
    );
  }

  private async refreshUnifiedToken(
    refreshToken: string,
    knownScopes: readonly string[],
  ): Promise<string> {
    let result: UnifiedRefreshResult;
    if (inFlightUnifiedRefresh && inFlightUnifiedRefresh.refreshToken === refreshToken) {
      result = await inFlightUnifiedRefresh.promise;
    } else {
      const generationAtStart = unifiedCredentialGeneration;
      const scopesToRequest = knownScopes.length > 0 ? [...knownScopes] : googleUnifiedScopes();
      const promise = (async (): Promise<UnifiedRefreshResult> => {
        try {
          const refreshed = await AuthSession.refreshAsync(
            {
              clientId: this.config.androidClientId,
              refreshToken,
              scopes: scopesToRequest,
            },
            Google.discovery,
          );
          const granted = parseScopes(refreshed.scope);
          const nextScopes = granted.length > 0 ? granted : [...knownScopes];

          // Only commit if no newer sign-in/clear happened while refreshing.
          if (unifiedCredentialGeneration === generationAtStart) {
            await SecureStore.deleteItemAsync(UNIFIED_KEYS.scopeVersion);
            await SecureStore.setItemAsync(UNIFIED_KEYS.accessToken, refreshed.accessToken);
            await SecureStore.setItemAsync(
              UNIFIED_KEYS.accessTokenExpiry,
              refreshed.expiresIn ? String(Date.now() + refreshed.expiresIn * 1000) : '',
            );
            if (refreshed.refreshToken) {
              await SecureStore.setItemAsync(UNIFIED_KEYS.refreshToken, refreshed.refreshToken);
            }
            await SecureStore.setItemAsync(UNIFIED_KEYS.grantedScopes, nextScopes.join(' '));
            await SecureStore.setItemAsync(
              UNIFIED_KEYS.scopeVersion,
              UNIFIED_KEYS.currentScopeVersion,
            );
            unifiedCredentialGeneration += 1;
          }

          return {
            accessToken: refreshed.accessToken,
            grantedScopes: nextScopes,
          };
        } catch (cause) {
          const errorCode = oauthErrorCode(cause);
          if (errorCode === 'invalid_grant') {
            if (unifiedCredentialGeneration === generationAtStart) {
              await clearUnifiedKeys();
              unifiedCredentialGeneration += 1;
              await notifyUnifiedInvalidGrant();
            }
            throw new GoogleReauthorizationRequiredError(
              'Google Account authorization is no longer valid. Reconnect Google Account to continue.',
            );
          }
          if (errorCode === 'invalid_scope' || errorCode === 'unauthorized_client') {
            throw new GoogleReauthorizationRequiredError(
              'Google Account authorization needs attention. Check the OAuth configuration and reconnect.',
            );
          }
          throw cause;
        }
      })();

      inFlightUnifiedRefresh = { refreshToken, promise };
      try {
        result = await promise;
      } finally {
        if (inFlightUnifiedRefresh?.promise === promise) {
          inFlightUnifiedRefresh = null;
        }
      }
    }

    if (!result.grantedScopes.includes(this.metadata.scope)) {
      throw new GoogleReauthorizationRequiredError(
        `${this.metadata.permissionDescription} permission is not granted. Reconnect Google Account to approve it.`,
      );
    }
    await this.assertExpectedAccount();
    return result.accessToken;
  }

  /**
   * Revokes the shared unified token and clears all unified Google credentials
   * on this device.
   */
  async revokeAndClearAll(): Promise<void> {
    unifiedCredentialGeneration += 1;
    inFlightUnifiedRefresh = null;

    const [unifiedAccess, unifiedRefresh] = await Promise.all([
      SecureStore.getItemAsync(UNIFIED_KEYS.accessToken),
      SecureStore.getItemAsync(UNIFIED_KEYS.refreshToken),
    ]);

    const tokenToRevoke = unifiedRefresh || unifiedAccess;
    let revocationError: unknown;
    if (tokenToRevoke) {
      try {
        const response = await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `token=${encodeURIComponent(tokenToRevoke)}`,
        });
        if (!response.ok) throw new Error(`Google token revocation failed (${response.status}).`);
      } catch (cause) {
        revocationError = cause;
      }
    }

    await clearUnifiedKeys();

    if (revocationError) {
      throw new Error(
        'The account was disconnected on this device, but Google could not confirm token revocation. Check your connection and revoke Khisafe from your Google Account security settings.',
      );
    }
  }

  async revokeAndClear(): Promise<void> {
    await this.revokeAndClearAll();
  }

  async clear(): Promise<void> {
    await clearUnifiedKeys();
  }
}

async function clearUnifiedKeys(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(UNIFIED_KEYS.accessToken),
    SecureStore.deleteItemAsync(UNIFIED_KEYS.refreshToken),
    SecureStore.deleteItemAsync(UNIFIED_KEYS.accessTokenExpiry),
    SecureStore.deleteItemAsync(UNIFIED_KEYS.grantedScopes),
    SecureStore.deleteItemAsync(UNIFIED_KEYS.scopeVersion),
  ]);
}

function oauthErrorCode(cause: unknown): string | null {
  if (!cause || typeof cause !== 'object' || !('params' in cause)) return null;
  const params = cause.params;
  if (
    typeof params === 'object' &&
    params !== null &&
    'error' in params &&
    typeof params.error === 'string'
  ) {
    return params.error;
  }
  return null;
}
