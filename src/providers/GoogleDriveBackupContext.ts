import { createContext, useContext } from 'react';
import type { DriveBackupMetadata } from '../services/drive/driveBackupState';
import type { DriveBackupFile } from '../services/drive/googleDriveService';
import type { BackupPayload } from '../services/backup/backup';
import type { BackupLockHandle } from '../services/backup/backupOperationLock';

export type DriveRestoreStage = 'downloading' | 'verifying' | 'preparing' | 'restoring';

export type GoogleDriveBackupController = {
  state: DriveBackupMetadata;
  loading: boolean;
  busy: boolean;
  operationType: 'backup' | 'restore' | null;
  operationStage: DriveRestoreStage | null;
  listingBackups: boolean;
  progress: number | null;
  uiError: string | null;
  runManualBackup: () => Promise<void>;
  listBackups: () => Promise<DriveBackupFile[]>;
  downloadBackup: (
    fileId: string,
  ) => Promise<{ backup: BackupPayload; file: DriveBackupFile; lock: BackupLockHandle }>;
  setAutomaticBackupEnabled: (enabled: boolean) => Promise<void>;
  refresh: () => Promise<void>;
};

export const GoogleDriveBackupContext = createContext<GoogleDriveBackupController | null>(null);

export function useGoogleDriveBackup(): GoogleDriveBackupController | null {
  return useContext(GoogleDriveBackupContext);
}
