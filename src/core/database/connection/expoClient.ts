import { Platform } from 'react-native';
import type { DbClient } from './adapter';
import { createSqlCipherClient, closeSqlCipherConnection } from './sqlCipherClient';
import { CURRENT_SCHEMA_VERSION, migrate } from '../initialization/migrate';
import { seedIfEmpty } from '../initialization/seed';
import {
  initializeWithReadiness,
  markSmsDatabaseNotReady,
  markSmsDatabaseReady,
} from './databaseReadiness';
import { scrubPendingTransactionData } from '../repositories/smsReview';
import { serializeSqliteWrite } from './sqliteBusy';

let activeDatabase: Promise<DbClient> | null = null;

async function openDatabaseConnection(): Promise<DbClient> {
  if (Platform.OS !== 'android') {
    throw new Error('The encrypted Khisafe database is available only on Android');
  }
  let client: DbClient | null = null;
  try {
    const initialized = await initializeWithReadiness(
      markSmsDatabaseNotReady,
      async () => {
        const openedClient = await createSqlCipherClient();
        client = openedClient;
        await migrate(openedClient, true);
        await openedClient.withExclusiveTransaction(async (transactionDb) => {
          await scrubPendingTransactionData(transactionDb);
          await seedIfEmpty(transactionDb);
        });
        const smsDetectionSetting = await openedClient.get<{ value: string }>(
          "SELECT value FROM app_settings WHERE key = 'sms_detection_enabled'",
        );
        return { client: openedClient, smsDetectionEnabled: smsDetectionSetting?.value === '1' };
      },
      async ({ smsDetectionEnabled }) =>
        markSmsDatabaseReady(CURRENT_SCHEMA_VERSION, smsDetectionEnabled),
    );
    return initialized.client;
  } catch (cause) {
    if (client) {
      try {
        await closeSqlCipherConnection();
      } catch {
        console.warn('[khisafe-sqlite] initialization_close_failed');
      }
    }
    throw cause;
  }
}

export function getDatabase(): Promise<DbClient> {
  if (!activeDatabase) {
    let attempt: Promise<DbClient>;
    attempt = openDatabaseConnection().catch((cause) => {
      if (activeDatabase === attempt) activeDatabase = null;
      throw cause;
    });
    activeDatabase = attempt;
  }
  return activeDatabase;
}

export async function resetDatabaseConnection(): Promise<null> {
  return serializeSqliteWrite(async () => {
    activeDatabase = null;
    await closeSqlCipherConnection();
    return null;
  });
}
