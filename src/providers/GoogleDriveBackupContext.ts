import { createContext, useContext } from 'react';
import type { DriveBackupMetadata } from '../services/drive/driveBackupState';

export type GoogleDriveBackupController = {
  configured: boolean;
  configurationError: string | null;
  state: DriveBackupMetadata;
  loading: boolean;
  connecting: boolean;
  busy: boolean;
  progress: number | null;
  uiError: string | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  runManualBackup: () => Promise<void>;
  resumePendingAutomaticBackup: () => Promise<void>;
  setAutomaticBackupEnabled: (enabled: boolean) => Promise<void>;
  refresh: () => Promise<void>;
};

export const GoogleDriveBackupContext = createContext<GoogleDriveBackupController | null>(null);

export function useGoogleDriveBackup(): GoogleDriveBackupController | null {
  return useContext(GoogleDriveBackupContext);
}
