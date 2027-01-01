import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import {
  GMAIL_RETRY_RETENTION_MS,
  pruneExpiredGmailRetryState,
} from '../src/services/gmail/gmailSyncCoordinator';

async function openTestDb() {
  const db = await createSqlJsClient();
  await migrate(db);
  return db;
}

async function insertRetryRow(
  db: Awaited<ReturnType<typeof openTestDb>>,
  row: {
    connectionId: string;
    messageId: string;
    status: 'pending_retry' | 'deferred' | 'attention' | 'expired';
    reason?: string;
    attempts?: number;
    firstSeenAt: string;
    lastAttemptAt: string;
    internalDateMs: number | null;
  },
) {
  await db.run(
    `INSERT INTO gmail_message_retry_state (
       connection_id, message_id, reason, status, attempts, first_seen_at,
       last_attempt_at, next_eligible_at, parser_version, internal_date_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?)`,
    [
      row.connectionId,
      row.messageId,
      row.reason ?? 'transient_api',
      row.status,
      row.attempts ?? 1,
      row.firstSeenAt,
      row.lastAttemptAt,
      row.internalDateMs,
    ],
  );
}

describe('pruneExpiredGmailRetryState', () => {
  const NOW = Date.parse('2026-12-31T12:00:00.000Z');
  const SEVEN_DAYS_AGO = NOW - GMAIL_RETRY_RETENTION_MS;

  it('retains records younger than 7 days and deletes records at or older than 7 days across all statuses and connections', async () => {
    const db = await openTestDb();

    // Younger than 7 days -> must be retained
    await insertRetryRow(db, {
      connectionId: 'conn-1',
      messageId: 'young-pending',
      status: 'pending_retry',
      firstSeenAt: new Date(SEVEN_DAYS_AGO + 1).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: SEVEN_DAYS_AGO + 1,
    });
    await insertRetryRow(db, {
      connectionId: 'conn-2',
      messageId: 'young-attention',
      status: 'attention',
      reason: 'unparsed',
      firstSeenAt: new Date(SEVEN_DAYS_AGO + 60_000).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: SEVEN_DAYS_AGO + 60_000,
    });

    // Exactly 7 days old -> inclusive 7-day boundary, must be retained
    await insertRetryRow(db, {
      connectionId: 'conn-1',
      messageId: 'exact-7d-pending',
      status: 'pending_retry',
      firstSeenAt: new Date(SEVEN_DAYS_AGO).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: SEVEN_DAYS_AGO,
    });

    // Older than 7 days across EVERY status and multiple connections -> must be deleted
    // Notice lastAttemptAt is NOW, proving repeated retry attempts do not extend retention!
    await insertRetryRow(db, {
      connectionId: 'conn-1',
      messageId: 'old-expired',
      status: 'expired',
      firstSeenAt: new Date(SEVEN_DAYS_AGO - 5_000).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: SEVEN_DAYS_AGO - 5_000,
    });
    await insertRetryRow(db, {
      connectionId: 'conn-2',
      messageId: 'old-attention',
      status: 'attention',
      reason: 'unparsed',
      firstSeenAt: new Date(SEVEN_DAYS_AGO - 86_400_000).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: SEVEN_DAYS_AGO - 86_400_000,
    });
    await insertRetryRow(db, {
      connectionId: 'conn-3',
      messageId: 'old-deferred',
      status: 'deferred',
      firstSeenAt: new Date(SEVEN_DAYS_AGO - 10_000).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: SEVEN_DAYS_AGO - 10_000,
    });

    const deleted = await pruneExpiredGmailRetryState(db, NOW);
    expect(deleted).toBe(3);

    const remaining = await db.all<{ message_id: string }>(
      'SELECT message_id FROM gmail_message_retry_state ORDER BY message_id',
    );
    expect(remaining.map((r) => r.message_id)).toEqual([
      'exact-7d-pending',
      'young-attention',
      'young-pending',
    ]);

    // Repeated cleanup is safe and idempotent
    expect(await pruneExpiredGmailRetryState(db, NOW)).toBe(0);
  });

  it('prefers internal_date_ms over first_seen_at, falls back to first_seen_at, and ignores last_attempt_at', async () => {
    const db = await openTestDb();

    // Old internal_date_ms MUST take precedence over newer first_seen_at -> deleted
    await insertRetryRow(db, {
      connectionId: 'conn-1',
      messageId: 'old-internal-new-first-seen',
      status: 'pending_retry',
      firstSeenAt: new Date(NOW - 1_000).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: SEVEN_DAYS_AGO - 1_000,
    });

    // Missing internal_date_ms -> uses first_seen_at (older than 7d -> deleted)
    await insertRetryRow(db, {
      connectionId: 'conn-1',
      messageId: 'fallback-first-seen-old',
      status: 'attention',
      reason: 'unparsed',
      firstSeenAt: new Date(SEVEN_DAYS_AGO - 1_000).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: null,
    });

    // Missing internal_date_ms -> uses first_seen_at (newer than 7d -> retained)
    await insertRetryRow(db, {
      connectionId: 'conn-1',
      messageId: 'fallback-first-seen-young',
      status: 'pending_retry',
      firstSeenAt: new Date(SEVEN_DAYS_AGO + 1_000).toISOString(),
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: null,
    });

    // Invalid internal_date_ms (0) + malformed first_seen_at -> MUST be deleted even with recent last_attempt_at
    await insertRetryRow(db, {
      connectionId: 'conn-1',
      messageId: 'invalid-primary-recent-attempt',
      status: 'expired',
      firstSeenAt: 'not-a-date',
      lastAttemptAt: new Date(NOW).toISOString(),
      internalDateMs: 0,
    });

    // Both internal_date_ms and first_seen_at missing/malformed -> deleted
    await insertRetryRow(db, {
      connectionId: 'conn-1',
      messageId: 'all-malformed',
      status: 'expired',
      firstSeenAt: 'invalid',
      lastAttemptAt: 'invalid',
      internalDateMs: null,
    });

    const deleted = await pruneExpiredGmailRetryState(db, NOW);
    expect(deleted).toBe(4);

    const remaining = await db.all<{ message_id: string }>(
      'SELECT message_id FROM gmail_message_retry_state',
    );
    expect(remaining.map((r) => r.message_id)).toEqual(['fallback-first-seen-young']);
  });
});
