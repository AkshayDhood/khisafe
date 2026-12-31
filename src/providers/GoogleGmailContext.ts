import { createContext, useContext } from 'react';
import type { GmailSyncMode, GmailSyncResult } from '../services/gmail/gmailSyncCoordinator';
import type { GmailSyncState, GmailSyncSummary } from '../services/gmail/gmailSyncState';

export type GmailSyncDispatchResult = GmailSyncResult | { queued: true; state: GmailSyncState };

export type GoogleGmailController = {
  configured: boolean;
  configurationError: string | null;
  state: GmailSyncState;
  loading: boolean;
  connecting: boolean;
  syncing: boolean;
  detectionEnabled: boolean;
  syncIntervalHours: number;
  uiError: string | null;
  pendingManualResult: GmailSyncSummary | null;
  acknowledgeManualResult: (resultId: string | null) => void;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  setDetectionEnabled: (enabled: boolean) => Promise<void>;
  setSyncIntervalHours: (hours: number) => Promise<void>;
  syncNow: (mode?: GmailSyncMode) => Promise<GmailSyncDispatchResult>;
  refresh: () => Promise<void>;
};

export const GoogleGmailContext = createContext<GoogleGmailController | null>(null);

export function useGoogleGmail(): GoogleGmailController | null {
  return useContext(GoogleGmailContext);
}
