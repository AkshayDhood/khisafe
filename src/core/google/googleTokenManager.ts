import * as SecureStore from 'expo-secure-store';
import * as AuthSession from 'expo-auth-session';
import * as Google from 'expo-auth-session/providers/google';
import type { GoogleOAuthConfig } from './googleOAuthConfig';
import { GOOGLE_DRIVE_SCOPE } from './googlePermissions';

const ACCESS_TOKEN_KEY = 'google_drive_access_token';
const REFRESH_TOKEN_KEY = 'google_drive_refresh_token';
const ACCESS_TOKEN_EXPIRY_KEY = 'google_drive_access_token_expiry';
const DRIVE_SCOPE_VERSION_KEY = 'google_drive_scope_version';
const DRIVE_SCOPE_VERSION = 'drive.file.v1';
const TOKEN_EXPIRY_MARGIN_MS = 60_000;

export class GoogleReauthorizationRequiredError extends Error {
  constructor(message = 'Reconnect the Google account to continue Drive backups.') {
    super(message);
    this.name = 'GoogleReauthorizationRequiredError';
  }
}

export type GoogleSignInTokens = {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
};

export class GoogleTokenManager {
  constructor(private readonly config: GoogleOAuthConfig) {}

  async saveSignInTokens(tokens: GoogleSignInTokens, preserveRefreshToken: boolean): Promise<void> {
    const writes: Promise<void>[] = [
      SecureStore.setItemAsync(ACCESS_TOKEN_KEY, tokens.accessToken),
      SecureStore.setItemAsync(
        ACCESS_TOKEN_EXPIRY_KEY,
        tokens.expiresIn ? String(Date.now() + tokens.expiresIn * 1000) : '',
      ),
    ];
    if (tokens.refreshToken) {
      writes.push(SecureStore.setItemAsync(REFRESH_TOKEN_KEY, tokens.refreshToken));
    } else if (
      !preserveRefreshToken ||
      (await SecureStore.getItemAsync(DRIVE_SCOPE_VERSION_KEY)) !== DRIVE_SCOPE_VERSION
    ) {
      writes.push(SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY));
    }
    await Promise.all(writes);
    await SecureStore.setItemAsync(DRIVE_SCOPE_VERSION_KEY, DRIVE_SCOPE_VERSION);
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
    const [accessToken, refreshToken, expiryValue, scopeVersion] = await Promise.all([
      SecureStore.getItemAsync(ACCESS_TOKEN_KEY),
      SecureStore.getItemAsync(REFRESH_TOKEN_KEY),
      SecureStore.getItemAsync(ACCESS_TOKEN_EXPIRY_KEY),
      SecureStore.getItemAsync(DRIVE_SCOPE_VERSION_KEY),
    ]);

    if ((accessToken || refreshToken) && scopeVersion !== DRIVE_SCOPE_VERSION) {
      try {
        await this.revokeAndClear();
      } catch (cause) {
        const detail = cause instanceof Error ? ` ${cause.message}` : '';
        throw new GoogleReauthorizationRequiredError(
          `Google Drive access has changed. Reconnect your account to continue.${detail}`,
        );
      }
      throw new GoogleReauthorizationRequiredError(
        'Google Drive access has changed. Reconnect your account to continue.',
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

    if (!refreshToken) throw new GoogleReauthorizationRequiredError();

    try {
      const refreshed = await AuthSession.refreshAsync(
        {
          clientId: this.config.androidClientId,
          refreshToken,
          scopes: [GOOGLE_DRIVE_SCOPE],
        },
        Google.discovery,
      );
      await this.saveSignInTokens(
        {
          accessToken: refreshed.accessToken,
          refreshToken: refreshed.refreshToken,
          expiresIn: refreshed.expiresIn,
        },
        true,
      );
      return refreshed.accessToken;
    } catch {
      await this.clear();
      throw new GoogleReauthorizationRequiredError();
    }
  }

  async revokeAndClear(): Promise<void> {
    const [accessToken, refreshToken] = await Promise.all([
      SecureStore.getItemAsync(ACCESS_TOKEN_KEY),
      SecureStore.getItemAsync(REFRESH_TOKEN_KEY),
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
      SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY),
      SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY),
      SecureStore.deleteItemAsync(ACCESS_TOKEN_EXPIRY_KEY),
      SecureStore.deleteItemAsync(DRIVE_SCOPE_VERSION_KEY),
    ]);
  }
}
