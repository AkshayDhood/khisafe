import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { Alert, Platform } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import {
  createBackup,
  parseAndValidateBackup,
  type BackupPayload,
} from '../services/backup/backup';
import {
  acquireBackupOperationLock,
  BackupOperationBusyError,
} from '../services/backup/backupOperationLock';
import { saveExport } from '../services/export/saveExport';

export async function exportKhisafeBackup(currentDate: string): Promise<void> {
  let lock;
  try {
    const db = await getDatabase();
    lock = await acquireBackupOperationLock(db, 'manual_backup');
    const payload = await db.withTransaction((transactionDb) => createBackup(transactionDb));
    await lock.assertOwned();
    const saved = await saveExport(
      `khisafe-${currentDate}.json`,
      JSON.stringify(payload, null, 2),
      'application/json',
    );
    if (saved && Platform.OS === 'android') {
      Alert.alert('Export saved', 'The file was saved to your selected location.');
    }
  } catch (cause) {
    Alert.alert(
      cause instanceof BackupOperationBusyError ? 'Operation in progress' : 'Backup failed',
      cause instanceof Error ? cause.message : 'Could not create backup',
    );
  } finally {
    await lock?.release();
  }
}

export async function pickAndParseLocalBackup(): Promise<
  { canceled: true } | { canceled: false; backup: BackupPayload }
> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'text/json'],
    copyToCacheDirectory: true,
  });
  if (result.canceled) return { canceled: true };

  const selectedFile = new File(result.assets[0].uri);
  try {
    return {
      canceled: false,
      backup: parseAndValidateBackup(selectedFile.textSync()),
    };
  } finally {
    try {
      if (selectedFile.uri.startsWith(Paths.cache.uri) && selectedFile.exists) {
        selectedFile.delete();
      }
    } catch {
      // Ignore temporary file cleanup failures.
    }
  }
}

export function toUserReadableLocalRestoreError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message.trim() : '';
  if (!raw) return 'The selected backup could not be restored. Please try again.';
  const lower = raw.toLowerCase();
  if (
    lower.includes('sql') ||
    lower.includes('sqlite') ||
    lower.includes('pragma') ||
    lower.includes('constraint failed') ||
    lower.includes('syntax error') ||
    lower.includes('cipher') ||
    lower.includes('keystore') ||
    raw.includes('\n    at ')
  ) {
    return 'The backup could not be restored due to a data or security check error. Your existing data was kept safe.';
  }
  return raw;
}
