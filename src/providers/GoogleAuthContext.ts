import { createContext, useContext } from 'react';
import type { GoogleOAuthConfig } from '../core/google/googleOAuthConfig';

export type GoogleAuthAccount = {
  id: string;
  email: string;
};

export type GoogleAuthStatus = 'signed_out' | 'authenticated' | 'reconnect_required';

export type GoogleAuthConnectedEvent = {
  account: GoogleAuthAccount;
  grantedScopes: string[];
};

export type GoogleAuthConnectedListener = (event: GoogleAuthConnectedEvent) => Promise<void> | void;
export type GoogleAuthSimpleListener = () => Promise<void> | void;

export type GoogleAuthController = {
  configured: boolean;
  configurationError: string | null;
  oauthConfig: GoogleOAuthConfig | null;
  account: GoogleAuthAccount | null;
  grantedScopes: string[];
  authStatus: GoogleAuthStatus;
  connecting: boolean;
  uiError: string | null;
  connect: () => void;
  disconnect: () => Promise<void>;
  onConnected: (listener: GoogleAuthConnectedListener) => () => void;
  onDisconnected: (listener: GoogleAuthSimpleListener) => () => void;
  onInvalidGrant: (listener: GoogleAuthSimpleListener) => () => void;
};

export const GoogleAuthContext = createContext<GoogleAuthController | null>(null);

export function useGoogleAuth(): GoogleAuthController | null {
  return useContext(GoogleAuthContext);
}
