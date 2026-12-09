import * as SecureStore from 'expo-secure-store';
import * as AuthSession from 'expo-auth-session';
import * as Google from 'expo-auth-session/providers/google';
import type { GoogleOAuthConfig } from './googleOAuthConfig';
import { GOOGLE_DRIVE_SCOPE, GOOGLE_GMAIL_READONLY_SCOPE } from './googlePermissions';

export type GoogleService = 'drive' | 'gmail';

type GoogleTokenStorageKeys = {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiry: string;
  scopeVersion: string;
  currentScopeVersion: string;
  scope: string;
  serviceName: string;
  permissionDescription: string;
};

const TOKEN_STORAGE_KEYS: Record<GoogleService, GoogleTokenStorageKeys> = {
  drive: {
    accessToken: 'google_drive_access_token',
    refreshToken: 'google_drive_refresh_token',
    accessTokenExpiry: 'google_drive_access_token_expiry',
    scopeVersion: 'google_drive_scope_version',
    currentScopeVersion: 'drive.file.v1',
    scope: GOOGLE_DRIVE_SCOPE,
    serviceName: 'Google Drive',
    permissionDescription: 'Google Drive file',
  },
  gmail: {
    accessToken: 'google_gmail_access_token',
    refreshToken: 'google_gmail_refresh_token',
    accessTokenExpiry: 'google_gmail_access_token_expiry',
    scopeVersion: 'google_gmail_scope_version',
    currentScopeVersion: 'gmail.readonly.v1',
    scope: GOOGLE_GMAIL_READONLY_SCOPE,
    serviceName: 'Gmail',
    permissionDescription: 'Gmail read-only',
  },
};
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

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

export class GoogleTokenManager {
  private readonly keys: GoogleTokenStorageKeys;

  constructor(
    private readonly config: GoogleOAuthConfig,
    readonly service: GoogleService = 'drive',
  ) {
    this.keys = TOKEN_STORAGE_KEYS[service];
  }

  async saveSignInTokens(
    tokens: GoogleSignInTokens,
    preserveRefreshToken: boolean,
  ): Promise<void> {
    const grantedScopes = tokens.scope?.trim()?.split(/\s+/).filter(Boolean);
    if (grantedScopes && !grantedScopes.includes(this.keys.scope)) {
      throw new GoogleReauthorizationRequiredError(
        `${this.keys.permissionDescription} permission was not granted. Reconnect and approve the requested access.`,
      );
    }

    const scopeVersion = await SecureStore.getItemAsync(this.keys.scopeVersion);
    await SecureStore.setItemAsync(this.keys.accessToken, tokens.accessToken);
    await SecureStore.setItemAsync(
      this.keys.accessTokenExpiry,
      tokens.expiresIn ? String(Date.now() + tokens.expiresIn * 1000) : '',
    );
    if (tokens.refreshToken) {
      await SecureStore.setItemAsync(this.keys.refreshToken, tokens.refreshToken);
    } else if (!preserveRefreshToken || scopeVersion !== this.keys.currentScopeVersion) {
      await SecureStore.deleteItemAsync(this.keys.refreshToken);
    }
    await SecureStore.setItemAsync(this.keys.scopeVersion, this.keys.currentScopeVersion);
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    const [accessToken, refreshToken, expiryValue, scopeVersion] = await Promise.all([
      SecureStore.getItemAsync(this.keys.accessToken),
      SecureStore.getItemAsync(this.keys.refreshToken),
      SecureStore.getItemAsync(this.keys.accessTokenExpiry),
      SecureStore.getItemAsync(this.keys.scopeVersion),
    ]);

    if ((accessToken || refreshToken) && scopeVersion !== this.keys.currentScopeVersion) {
      const otherService: GoogleService = this.service === 'drive' ? 'gmail' : 'drive';
      const otherKeys = TOKEN_STORAGE_KEYS[otherService];
      const [otherAccessToken, otherRefreshToken] = await Promise.all([
        SecureStore.getItemAsync(otherKeys.accessToken),
        SecureStore.getItemAsync(otherKeys.refreshToken),
      ]);
      if (otherAccessToken || otherRefreshToken) {
        await this.clear();
      } else {
        try {
          await this.revokeAndClear();
        } catch (cause) {
          const detail = cause instanceof Error ? ` ${cause.message}` : '';
          throw new GoogleReauthorizationRequiredError(
            `${this.keys.serviceName} access has changed. Reconnect the service to continue.${detail}`,
          );
        }
      }
      throw new GoogleReauthorizationRequiredError(
        `${this.keys.serviceName} access has changed. Reconnect the service to continue.`,
      );
    }

    const expiry = expiryValue ? Number(expiryValue) : Number.NaN;
    if (
      !forceRefresh &&
      accessToken &&
      Number.isFinite(expiry) &&
      expiry > Date.now() + TOKEN_EXPIRY_MARGIN_MS
    ) {
      return accessToken;
    }

    if (!refreshToken) {
      throw new GoogleReauthorizationRequiredError(
        `Reconnect Google ${this.service === 'drive' ? 'Drive' : 'Gmail'} to continue.`,
      );
    }

    try {
      const refreshed = await AuthSession.refreshAsync(
        {
          clientId: this.config.androidClientId,
          refreshToken,
          scopes: [this.keys.scope],
        },
        Google.discovery,
      );
      await this.saveSignInTokens(
        {
          accessToken: refreshed.accessToken,
          refreshToken: refreshed.refreshToken,
          expiresIn: refreshed.expiresIn,
          scope: refreshed.scope,
        },
        true,
      );
      return refreshed.accessToken;
    } catch (cause) {
      const errorCode = oauthErrorCode(cause);
      if (errorCode === 'invalid_grant') {
        await this.clear();
        throw new GoogleReauthorizationRequiredError(
          `Google ${this.service === 'drive' ? 'Drive' : 'Gmail'} authorization is no longer valid. Reconnect the service to continue.`,
        );
      }
      if (errorCode === 'invalid_scope' || errorCode === 'unauthorized_client') {
        throw new GoogleReauthorizationRequiredError(
          `Google ${this.service === 'drive' ? 'Drive' : 'Gmail'} authorization needs attention. Check the OAuth configuration and reconnect the service.`,
        );
      }
      throw cause;
    }
  }

  async revokeAndClear(): Promise<void> {
    const otherService: GoogleService = this.service === 'drive' ? 'gmail' : 'drive';
    const otherKeys = TOKEN_STORAGE_KEYS[otherService];
    const [otherAccessToken, otherRefreshToken] = await Promise.all([
      SecureStore.getItemAsync(otherKeys.accessToken),
      SecureStore.getItemAsync(otherKeys.refreshToken),
    ]);
    if (otherAccessToken || otherRefreshToken) {
      await this.clear();
      return;
    }

    const [accessToken, refreshToken] = await Promise.all([
      SecureStore.getItemAsync(this.keys.accessToken),
      SecureStore.getItemAsync(this.keys.refreshToken),
    ]);
    const token = refreshToken || accessToken;
    let revocationError: unknown;

    if (token) {
      try {
        const response = await fetch('https://oauth2.googleapis.com/revoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `token=${encodeURIComponent(token)}`,
        });
        if (!response.ok) throw new Error(`Google token revocation failed (${response.status}).`);
      } catch (cause) {
        revocationError = cause;
      }
    }

    await this.clear();
    if (revocationError) {
      throw new Error(
        'The account was disconnected on this device, but Google could not confirm token revocation. Check your connection and revoke Khisafe from your Google Account security settings.',
      );
    }
  }

  async clear(): Promise<void> {
    await Promise.all([
      SecureStore.deleteItemAsync(this.keys.accessToken),
      SecureStore.deleteItemAsync(this.keys.refreshToken),
      SecureStore.deleteItemAsync(this.keys.accessTokenExpiry),
      SecureStore.deleteItemAsync(this.keys.scopeVersion),
    ]);
  }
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
