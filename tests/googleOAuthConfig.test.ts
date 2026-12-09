import { describe, expect, it, jest } from '@jest/globals';
import { resolveGoogleOAuthConfig } from '../src/core/google/googleOAuthConfig';

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: null },
}));

const DEV_CLIENT_ID = '123456789-dev.apps.googleusercontent.com';
const PROD_CLIENT_ID = '987654321-prod.apps.googleusercontent.com';
const WEB_CLIENT_ID = '555555555-web.apps.googleusercontent.com';

describe('Google Drive OAuth configuration', () => {
  it('accepts development and production Android clients with an optional Web client', () => {
    expect(
      resolveGoogleOAuthConfig('development', {
        androidClientId: DEV_CLIENT_ID,
        webClientId: WEB_CLIENT_ID,
      }),
    ).toEqual({
      appEnv: 'development',
      androidClientId: DEV_CLIENT_ID,
      webClientId: WEB_CLIENT_ID,
    });
    expect(
      resolveGoogleOAuthConfig('production', {
        androidClientId: PROD_CLIENT_ID,
      }),
    ).toEqual({
      appEnv: 'production',
      androidClientId: PROD_CLIENT_ID,
      webClientId: null,
    });
  });

  it('does not make a staging OAuth client necessary or available', () => {
    expect(
      resolveGoogleOAuthConfig('staging', {
        androidClientId: DEV_CLIENT_ID,
        webClientId: WEB_CLIENT_ID,
      }),
    ).toBeNull();
  });

  it('rejects malformed or missing Android client IDs', () => {
    expect(
      resolveGoogleOAuthConfig('production', { androidClientId: 'not-an-oauth-id' }),
    ).toBeNull();
    expect(resolveGoogleOAuthConfig('development', undefined)).toBeNull();
  });
});
