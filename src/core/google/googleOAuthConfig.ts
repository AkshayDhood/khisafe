import Constants from 'expo-constants';

export type GoogleOAuthConfig = {
  appEnv: string;
  androidClientId: string;
  webClientId: string | null;
};

type ExpoGoogleOAuthConfig = {
  androidClientId?: unknown;
  webClientId?: unknown;
};

export function getGoogleOAuthConfig(): GoogleOAuthConfig | null {
  const extra = Constants.expoConfig?.extra;
  const appEnv =
    typeof extra?.appEnv === 'string' && extra.appEnv.trim()
      ? extra.appEnv.trim().toLowerCase()
      : 'production';

  const googleOAuth = extra?.googleOAuth as ExpoGoogleOAuthConfig | undefined;
  return resolveGoogleOAuthConfig(appEnv, googleOAuth);
}

export function resolveGoogleOAuthConfig(
  appEnv: string,
  googleOAuth: ExpoGoogleOAuthConfig | undefined,
): GoogleOAuthConfig | null {
  if (appEnv !== 'development' && appEnv !== 'production') return null;

  const androidClientId =
    typeof googleOAuth?.androidClientId === 'string' ? googleOAuth.androidClientId.trim() : '';
  const webClientId =
    typeof googleOAuth?.webClientId === 'string' ? googleOAuth.webClientId.trim() : '';

  if (!isGoogleClientId(androidClientId)) return null;

  return {
    appEnv,
    androidClientId,
    webClientId: isGoogleClientId(webClientId) ? webClientId : null,
  };
}

export function googleOAuthConfigurationError(): string | null {
  const extra = Constants.expoConfig?.extra;
  const appEnv =
    typeof extra?.appEnv === 'string' && extra.appEnv.trim()
      ? extra.appEnv.trim().toLowerCase()
      : 'production';

  if (appEnv === 'staging') {
    return 'Google Drive backup is not configured for staging. Use a development or production build.';
  }
  if (appEnv !== 'development' && appEnv !== 'production') {
    return 'Google Drive backup is unavailable for this build environment.';
  }

  const key =
    appEnv === 'development'
      ? 'EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID_DEV'
      : 'EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID_PROD';
  return `Google OAuth is not configured for this build. Set ${key} in the build environment and rebuild.`;
}

function isGoogleClientId(value: string): boolean {
  return /^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(value);
}
