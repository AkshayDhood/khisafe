import { nowIso, safeLocalDate, transactionDatetime } from '../../../shared/utils/dates';
import type {
  LedgerTransaction,
  PaymentMethod,
  PendingTransaction,
  PendingTransactionSource,
  PendingTransactionType,
} from '../../../shared/types/domain';
import {
  ValidationError,
  isAccountCompatibleWithPaymentMethod,
  requireLocalDate,
  requireNotFutureTransactionDate,
  requirePositivePaise,
} from '../../../shared/utils/validation';
import type { DbClient } from '../connection/adapter';
import { notifyDataChanged } from '../initialization/notify';
import { withSqliteBusyRetry } from '../connection/sqliteBusy';
import { listAccounts } from './accounts';
import { fingerprintReference } from '../../../services/referenceFingerprint';
import { insertTransaction, refreshWidgetAfterCommit } from './transactions';
import { sanitizeMerchantForPersistence } from '../../../shared/utils/merchantSanitization';
import {
  CROSS_SOURCE_TIME_TOLERANCE_SECONDS,
  matchCrossSourceRow,
  normalizeInstitutionIdentity,
  type CrossSourceCandidate,
  type CrossSourceRow,
} from './pendingTransactionIdentity';

export { CROSS_SOURCE_TIME_TOLERANCE_SECONDS };

export type { PendingTransaction, PendingTransactionSource, PendingTransactionType };

export type ConfirmPendingTransactionInput = {
  type: PendingTransactionType;
  amountPaise: number;
  localDate: string;
  localTime: string | null;
  merchant: string | null;
  paymentMethod: PaymentMethod | null;
  categoryId: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  linkedTransactionId: string | null;
};

export type CreatePendingTransactionInput = ConfirmPendingTransactionInput & {
  id: string;
  source: PendingTransactionSource;
  fingerprint: string;
  referenceId?: string | null;
  maskedAccount?: string | null;
  confidence?: number;
  institutionCode?: string | null;
};

export type CreatePendingTransactionResult =
  | { outcome: 'inserted'; id: string }
  | { outcome: 'duplicate'; id: string }
  | { outcome: 'possible_duplicate'; id: string; matchingId: string };
export type ApprovePendingTransactionResult = 'approved' | 'possible_duplicate';

type PendingTransactionRow = {
  id: string;
  source: PendingTransactionSource;
  fingerprint: string;
  sms_reference_hash: string | null;
  reference_hmac: string | null;
  dedupe_key: string | null;
  reference_id: string | null;
  masked_account: string | null;
  suggested_type: PendingTransactionType;
  amount_paise: number;
  local_date: string;
  local_time: string | null;
  merchant: string | null;
  payment_method: PaymentMethod | null;
  confidence: number;
  category_id: string | null;
  account_id: string | null;
  counterparty_account_id: string | null;
  linked_transaction_id: string | null;
  status: PendingTransaction['status'];
  transaction_id: string | null;
  institution_code?: string | null;
  created_at: string;
  updated_at: string;
};

let confirmationQueue: Promise<void> = Promise.resolve();
const AUTO_ADDED_FINGERPRINT_PREFIX = 'sms_auto_added_fingerprint:';
const PENDING_TX_SOURCES_PREFIX = 'pending_tx_sources:';
const PENDING_TX_FINGERPRINT_PREFIX = 'pending_tx_fingerprint:';
const LEDGER_TX_FINGERPRINT_PREFIX = 'ledger_tx_fingerprint:';
const SUPPORTED_PAYMENT_METHODS: readonly PaymentMethod[] = [
  'cash',
  'upi',
  'debit_card',
  'credit_card',
  'bank_transfer',
  'other',
];
const REQUIRED_PAYMENT_METHOD_TYPES: readonly PendingTransactionType[] = [
  'income',
  'expense',
  'refund',
];
const PENDING_TOMBSTONE_ASSIGNMENTS = `
  status = 'dismissed',
  reference_id = NULL,
  transaction_datetime = NULL,
  payment_method = NULL,
  confidence = 0,
  category_id = NULL,
  counterparty_account_id = NULL,
  linked_transaction_id = NULL,
  transaction_id = NULL,
  created_at = '1970-01-01T00:00:00.000Z',
  updated_at = '1970-01-01T00:00:00.000Z'
`;

function mapPendingTransaction(row: PendingTransactionRow): PendingTransaction {
  return {
    id: row.id,
    source: row.source,
    fingerprint: row.fingerprint,
    smsReferenceHash: row.sms_reference_hash,
    referenceHmac: row.reference_hmac,
    dedupeKey: row.dedupe_key,
    referenceId: row.reference_id,
    maskedAccount: row.masked_account,
    type: row.suggested_type,
    amountPaise: row.amount_paise,
    localDate: safeLocalDate(row.local_date),
    localTime: row.local_time,
    merchant: row.merchant,
    paymentMethod: row.payment_method,
    confidence: row.confidence,
    categoryId: row.category_id,
    accountId: row.account_id,
    counterpartyAccountId: row.counterparty_account_id,
    linkedTransactionId: row.linked_transaction_id,
    status: row.status,
    transactionId: row.transaction_id,
    institutionCode: row.institution_code ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listPendingTransactions(db: DbClient): Promise<PendingTransaction[]> {
  const rows = await db.all<PendingTransactionRow>(
    `SELECT * FROM pending_transactions
     WHERE status = 'pending' 
     ORDER BY created_at DESC`,
  );
  if (rows.length === 0) return [];
  const sourceKeys = rows.map((row) => `${PENDING_TX_SOURCES_PREFIX}${row.id}`);
  const placeholders = sourceKeys.map(() => '?').join(', ');
  const sourceRows = await db.all<{ key: string; value: string }>(
    `SELECT key, value FROM app_settings WHERE key IN (${placeholders})`,
    sourceKeys,
  );
  const sourcesByPendingId = new Map<string, PendingTransactionSource[]>();
  for (const sourceRow of sourceRows) {
    const pendingId = sourceRow.key.slice(PENDING_TX_SOURCES_PREFIX.length);
    const parsed = sourceRow.value
      .split(',')
      .map((item) => item.trim())
      .filter((item): item is PendingTransactionSource => item === 'sms' || item === 'email');
    if (parsed.length > 0) {
      sourcesByPendingId.set(pendingId, [...new Set(parsed)].sort());
    }
  }

  return rows.map((row) => {
    const mapped = mapPendingTransaction(row);
    const sources = sourcesByPendingId.get(row.id) ?? [row.source];
    return { ...mapped, sources };
  });
}

export async function countPendingTransactions(db: DbClient): Promise<number> {
  const row = await db.get<{ count: number }>(
    "SELECT COUNT(*) AS count FROM pending_transactions WHERE status = 'pending'",
  );
  return row?.count ?? 0;
}

export async function updatePendingTransaction(
  db: DbClient,
  id: string,
  input: ConfirmPendingTransactionInput,
): Promise<void> {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.localDate);
  requireNotFutureTransactionDate(input.type, input.localDate);
  requireTransactionTime(input.localTime);
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      const existing = await transactionDb.get<{ source: PendingTransactionSource }>(
        `SELECT source FROM pending_transactions
         WHERE id = ? AND status = 'pending'`,
        [id],
      );
      if (!existing) {
        throw new ValidationError('This pending transaction is no longer available');
      }
      await transactionDb.run(
        `UPDATE pending_transactions SET
        suggested_type = ?, amount_paise = ?, local_date = ?, merchant = ?,
        local_time = ?, transaction_datetime = ?, payment_method = ?, category_id = ?, account_id = ?, counterparty_account_id = ?,
        linked_transaction_id = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
        [
          input.type,
          input.amountPaise,
          input.localDate,
          sanitizeMerchantForPersistence(input.merchant, null, {
            allowVpaMerchant: true,
          }),
          input.localTime,
          transactionDatetime(input.localDate, input.localTime),
          input.paymentMethod,
          input.categoryId,
          input.accountId,
          input.counterpartyAccountId,
          input.linkedTransactionId,
          nowIso(),
          id,
        ],
      );
      await requirePendingRowChange(transactionDb);
    }),
  );
  await notifyDataChanged('pending');
}

export async function rejectPendingTransaction(db: DbClient, id: string): Promise<void> {
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run(
        `UPDATE pending_transactions SET ${PENDING_TOMBSTONE_ASSIGNMENTS}
       WHERE id = ? AND status = 'pending'`,
        [id],
      );
      await requirePendingRowChange(transactionDb);
    }),
  );
  await notifyDataChanged('pending');
}

export async function scrubPendingTransactionData(db: DbClient): Promise<void> {
  await db.run(
    `UPDATE pending_transactions
     SET reference_id = 'XXXX' || substr(reference_id, -4)
     WHERE reference_id IS NOT NULL
       AND reference_id != ('XXXX' || substr(reference_id, -4))`,
  );
  await db.run(
    `UPDATE pending_transactions SET ${PENDING_TOMBSTONE_ASSIGNMENTS}
     WHERE status = 'dismissed' AND (
       reference_id IS NOT NULL OR transaction_datetime IS NOT NULL OR
       payment_method IS NOT NULL OR confidence != 0 OR category_id IS NOT NULL OR
       counterparty_account_id IS NOT NULL OR linked_transaction_id IS NOT NULL OR
       transaction_id IS NOT NULL OR
       created_at != '1970-01-01T00:00:00.000Z' OR
       updated_at != '1970-01-01T00:00:00.000Z'
     )`,
  );
  await db.run(
    `DELETE FROM app_settings
     WHERE key LIKE 'pending_tx_sources:%'
       AND NOT EXISTS (
         SELECT 1 FROM pending_transactions
         WHERE id = substr(app_settings.key, length('pending_tx_sources:') + 1)
           AND status IN ('pending', 'dismissed')
       )`,
  );
  await db.run(
    `DELETE FROM app_settings
     WHERE key LIKE 'pending_tx_fingerprint:%'
       AND NOT EXISTS (
         SELECT 1 FROM pending_transactions
         WHERE id = app_settings.value AND status IN ('pending', 'dismissed')
       )`,
  );
}

export async function approvePendingTransaction(
  db: DbClient,
  id: string,
  input: ConfirmPendingTransactionInput,
  allowPossibleDuplicate = false,
): Promise<ApprovePendingTransactionResult> {
  let result: ApprovePendingTransactionResult = 'approved';
  const operation = confirmationQueue.then(async () => {
    requirePositivePaise(input.amountPaise);
    requireLocalDate(input.localDate);
    requireNotFutureTransactionDate(input.type, input.localDate);
    requireTransactionTime(input.localTime);
    await withSqliteBusyRetry(() =>
      db.withExclusiveTransaction(async (transactionDb) => {
        const pending = await transactionDb.get<{
          fingerprint: string;
          source: PendingTransactionSource;
          sms_reference_hash: string | null;
          reference_hmac: string | null;
          dedupe_key: string | null;
        }>(
          `SELECT fingerprint, source, sms_reference_hash, reference_hmac, dedupe_key
         FROM pending_transactions
         WHERE id = ? AND status = 'pending'`,
          [id],
        );
        if (!pending) {
          throw new ValidationError('This pending transaction is no longer available');
        }
        if (pending.source === 'email') {
          await validateEmailApprovalInput(transactionDb, input);
        }
        await requireUnprocessedFingerprint(
          transactionDb,
          id,
          pending.source,
          pending.fingerprint,
          pending.dedupe_key,
          pending.sms_reference_hash,
          pending.reference_hmac,
        );
        const possibleDuplicate = await findFallbackDuplicate(transactionDb, input, id);
        if (possibleDuplicate && !allowPossibleDuplicate) {
          result = 'possible_duplicate';
          return;
        }

        const transaction = await insertFinalizedTransaction(
          transactionDb,
          input,
          pending.source,
          pending.fingerprint,
          pending.sms_reference_hash,
          pending.reference_hmac,
          pending.dedupe_key,
        );
        if (pending.source === 'sms' && !isEmailFingerprint(pending.fingerprint)) {
          await recordProcessedSmsFingerprint(transactionDb, pending.fingerprint, transaction.id);
        }
        const secondaryFingerprints = await transactionDb.all<{ key: string }>(
          'SELECT key FROM app_settings WHERE key LIKE ? AND value = ?',
          [`${PENDING_TX_FINGERPRINT_PREFIX}%`, id],
        );
        for (const row of secondaryFingerprints) {
          const secondaryFp = row.key.slice(PENDING_TX_FINGERPRINT_PREFIX.length).trim();
          if (!secondaryFp || secondaryFp === pending.fingerprint) continue;
          // Preserve all secondary source fingerprints (SMS, Gmail, or future sources)
          // under a source-neutral ledger alias that survives backup & restore.
          await transactionDb.run(
            `INSERT INTO app_settings (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO NOTHING`,
            [`${LEDGER_TX_FINGERPRINT_PREFIX}${secondaryFp}`, transaction.id],
          );
          if (pending.source === 'sms' && secondaryFp.startsWith('sms-')) {
            await transactionDb.run(
              `INSERT INTO app_settings (key, value) VALUES (?, ?)
               ON CONFLICT(key) DO NOTHING`,
              [`${AUTO_ADDED_FINGERPRINT_PREFIX}${secondaryFp}`, transaction.id],
            );
          }
        }
        await transactionDb.run(
          `DELETE FROM pending_transactions
         WHERE id = ? AND status = 'pending' AND fingerprint = ?`,
          [id, pending.fingerprint],
        );
        await requirePendingRowChange(transactionDb);
        await deletePendingTransactionSources(transactionDb, id);
        await deletePendingTransactionFingerprints(transactionDb, id);
      }),
    );
    if (result === 'approved') {
      refreshWidgetAfterCommit();
      await notifyDataChanged(['pending', 'transactions']);
    }
  });
  confirmationQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  await operation;
  return result;
}

export async function createPendingTransaction(
  db: DbClient,
  input: CreatePendingTransactionInput,
): Promise<CreatePendingTransactionResult> {
  requireValidPendingSource(input.source);
  requireNonEmpty(input.id, 'Pending transaction ID is required');
  requireNonEmpty(input.fingerprint, 'Pending transaction fingerprint is required');
  validatePendingInput(input);

  const rawReference = input.referenceId?.trim() ?? '';
  const referenceFingerprints = await createReferenceFingerprints(rawReference);
  const merchant = sanitizeMerchantForPersistence(input.merchant, rawReference, {
    allowVpaMerchant: true,
  });
  const normalizedReferenceHmac = referenceFingerprints.referenceHmac;
  const legacyReferenceHash = referenceFingerprints.legacyReferenceHash;
  const dedupeKey = normalizedReferenceHmac ? `ref:${normalizedReferenceHmac}` : null;

  let result: CreatePendingTransactionResult = { outcome: 'inserted', id: input.id };
  let duplicateLookupFound = false;
  let mergedExistingPending = false;
  let failingOperation = 'find_strong_duplicate';
  await withSqliteBusyRetry(() =>
    db.withExclusiveTransaction(async (transactionDb) => {
      failingOperation = 'find_strong_duplicate';
      const exact = await findStrongDuplicate(
        transactionDb,
        null,
        input.fingerprint,
        dedupeKey,
        legacyReferenceHash,
        normalizedReferenceHmac,
        input.id,
      );
      if (exact) {
        duplicateLookupFound = true;
        if (exact.table === 'pending' && exact.status === 'pending') {
          mergedExistingPending = await enrichPendingTransaction(transactionDb, exact.id, {
            source: input.source,
            fingerprint: input.fingerprint,
            merchant,
            accountId: input.accountId,
            counterpartyAccountId: input.counterpartyAccountId,
            categoryId: input.categoryId,
            paymentMethod: input.paymentMethod,
            localDate: input.localDate,
            localTime: input.localTime,
            maskedAccount: input.maskedAccount ?? null,
            institutionCode: input.institutionCode ?? null,
            confidence: input.confidence ?? 0,
            maskedReference: referenceFingerprints.maskedReference,
            referenceHmac: normalizedReferenceHmac,
            legacyReferenceHash,
            dedupeKey,
          });
        }
        result = { outcome: 'duplicate', id: exact.id };
        return;
      }

      failingOperation = 'find_cross_source_pending';
      const crossSourcePending = await findCrossSourcePendingMatch(transactionDb, {
        type: input.type,
        amountPaise: input.amountPaise,
        localDate: input.localDate,
        localTime: input.localTime,
        merchant,
        accountId: input.accountId,
        maskedAccount: input.maskedAccount ?? null,
        institutionCode: input.institutionCode ?? null,
        referenceHmac: normalizedReferenceHmac,
        legacyReferenceHash,
      });
      if (crossSourcePending) {
        duplicateLookupFound = true;
        if (crossSourcePending.status === 'pending') {
          mergedExistingPending = await enrichPendingTransaction(
            transactionDb,
            crossSourcePending.id,
            {
              source: input.source,
              fingerprint: input.fingerprint,
              merchant,
              accountId: input.accountId,
              counterpartyAccountId: input.counterpartyAccountId,
              categoryId: input.categoryId,
              paymentMethod: input.paymentMethod,
              localDate: input.localDate,
              localTime: input.localTime,
              maskedAccount: input.maskedAccount ?? null,
              institutionCode: input.institutionCode ?? null,
              confidence: input.confidence ?? 0,
              maskedReference: referenceFingerprints.maskedReference,
              referenceHmac: normalizedReferenceHmac,
              legacyReferenceHash,
              dedupeKey,
            },
          );
        }
        result = { outcome: 'duplicate', id: crossSourcePending.id };
        return;
      }

      failingOperation = 'find_cross_source_ledger';
      const crossSourceLedger = await findCrossSourceLedgerMatch(transactionDb, {
        type: input.type,
        amountPaise: input.amountPaise,
        localDate: input.localDate,
        localTime: input.localTime,
        merchant,
        accountId: input.accountId,
        maskedAccount: input.maskedAccount ?? null,
        institutionCode: input.institutionCode ?? null,
        referenceHmac: normalizedReferenceHmac,
        legacyReferenceHash,
      });
      if (crossSourceLedger) {
        duplicateLookupFound = true;
        result = { outcome: 'duplicate', id: crossSourceLedger.id };
        return;
      }

      failingOperation = 'find_fallback_duplicate';
      const possibleDuplicate = await findFallbackDuplicate(transactionDb, input);
      failingOperation = 'insert_pending_transaction';
      try {
        await transactionDb.run(
          `INSERT INTO pending_transactions (
            id, source, fingerprint, reference_id, masked_account, suggested_type,
            amount_paise, local_date, local_time, transaction_datetime, merchant,
            payment_method, confidence, category_id, account_id, counterparty_account_id,
            linked_transaction_id, status, transaction_id, institution_code,
            sms_reference_hash, reference_hmac, dedupe_key, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending',
            NULL, ?, ?, ?, ?, ?, ?)`,
          [
            input.id,
            input.source,
            input.fingerprint,
            referenceFingerprints.maskedReference,
            input.maskedAccount ?? null,
            input.type,
            input.amountPaise,
            input.localDate,
            input.localTime,
            transactionDatetime(input.localDate, input.localTime),
            merchant,
            input.paymentMethod,
            input.confidence ?? 0,
            input.categoryId,
            input.accountId,
            input.counterpartyAccountId,
            input.linkedTransactionId,
            input.institutionCode ?? null,
            legacyReferenceHash,
            normalizedReferenceHmac,
            dedupeKey,
            nowIso(),
            nowIso(),
          ],
        );
        await recordPendingTransactionSources(transactionDb, input.id, input.source);
      } catch (insertError) {
        if (isDuplicateConstraintError(insertError, 'pending_transactions')) {
          const conflicting = await findStrongDuplicate(
            transactionDb,
            null,
            input.fingerprint,
            dedupeKey,
            legacyReferenceHash,
            normalizedReferenceHmac,
            input.id,
          );
          if (conflicting?.table === 'pending') {
            if (conflicting.status === 'pending') {
              mergedExistingPending = await enrichPendingTransaction(
                transactionDb,
                conflicting.id,
                {
                  source: input.source,
                  fingerprint: input.fingerprint,
                  merchant,
                  accountId: input.accountId,
                  counterpartyAccountId: input.counterpartyAccountId,
                  categoryId: input.categoryId,
                  paymentMethod: input.paymentMethod,
                  localDate: input.localDate,
                  localTime: input.localTime,
                  maskedAccount: input.maskedAccount ?? null,
                  institutionCode: input.institutionCode ?? null,
                  confidence: input.confidence ?? 0,
                  maskedReference: referenceFingerprints.maskedReference,
                  referenceHmac: normalizedReferenceHmac,
                  legacyReferenceHash,
                  dedupeKey,
                },
              );
            }
            result = { outcome: 'duplicate', id: conflicting.id };
            return;
          }
          result = { outcome: 'duplicate', id: conflicting?.id ?? input.id };
          return;
        }
        throw insertError;
      }
      if (possibleDuplicate) {
        result = {
          outcome: 'possible_duplicate',
          id: input.id,
          matchingId: possibleDuplicate.id,
        };
      }
    }),
  ).catch((cause: unknown) => {
    const errorRecord =
      cause && typeof cause === 'object'
        ? (cause as { code?: unknown; name?: unknown; message?: unknown })
        : null;
    const errorCode = typeof errorRecord?.code === 'string' ? errorRecord.code : 'unknown';
    const errorName = typeof errorRecord?.name === 'string' ? errorRecord.name : 'unknown';
    console.warn(
      `[pending-tx] create_failed source=${input.source} op=${failingOperation} code=${errorCode} name=${errorName} dupFound=${duplicateLookupFound} hasRef=${Boolean(rawReference)}`,
    );
    throw cause;
  });

  if ((result as CreatePendingTransactionResult).outcome !== 'duplicate' || mergedExistingPending) {
    await notifyDataChanged('pending');
  }
  return result;
}

export async function autoAddSmsTransaction(
  db: DbClient,
  fingerprint: string,
  input: ConfirmPendingTransactionInput,
  referenceId: string | null = null,
  options?: {
    maskedAccount?: string | null;
    institutionCode?: string | null;
  },
): Promise<LedgerTransaction | null> {
  const normalizedMaskedAccount = options?.maskedAccount?.trim() || null;
  const normalizedInstitutionCode = normalizeInstitutionIdentity(options?.institutionCode);
  let created: LedgerTransaction | null = null;
  const operation = confirmationQueue.then(async () => {
    requirePositivePaise(input.amountPaise);
    requireLocalDate(input.localDate);
    requireNotFutureTransactionDate(input.type, input.localDate);
    requireTransactionTime(input.localTime);
    const referenceFingerprints = await createReferenceFingerprints(referenceId);
    const normalizedReferenceHmac = referenceFingerprints.referenceHmac;
    try {
      await withSqliteBusyRetry(() =>
        db.withExclusiveTransaction(async (transactionDb) => {
          const markerKey = `${AUTO_ADDED_FINGERPRINT_PREFIX}${fingerprint}`;
          const dedupeKey = normalizedReferenceHmac
            ? `ref:${normalizedReferenceHmac}`
            : `legacy:${fingerprint}`;
          const duplicate = await findStrongDuplicate(
            transactionDb,
            null,
            fingerprint,
            dedupeKey,
            referenceFingerprints.legacyReferenceHash,
            normalizedReferenceHmac,
          );
          const legacyMarker = await transactionDb.get<{ marker: number }>(
            'SELECT EXISTS(SELECT 1 FROM app_settings WHERE key = ?) AS marker',
            [markerKey],
          );
          if (duplicate || legacyMarker?.marker) return;

          const sanitizedMerchant = sanitizeMerchantForPersistence(input.merchant, referenceId, {
            allowVpaMerchant: true,
          });
          const crossSourceCandidate: CrossSourceCandidate = {
            type: input.type,
            amountPaise: input.amountPaise,
            localDate: input.localDate,
            localTime: input.localTime,
            merchant: sanitizedMerchant,
            accountId: input.accountId,
            maskedAccount: normalizedMaskedAccount,
            institutionCode: normalizedInstitutionCode,
            referenceHmac: normalizedReferenceHmac,
            legacyReferenceHash: referenceFingerprints.legacyReferenceHash,
          };
          const crossSourcePending = await findCrossSourcePendingMatch(
            transactionDb,
            crossSourceCandidate,
          );
          if (crossSourcePending) {
            if (crossSourcePending.status === 'pending') {
              await enrichPendingTransaction(transactionDb, crossSourcePending.id, {
                source: 'sms',
                fingerprint,
                merchant: sanitizedMerchant,
                accountId: input.accountId,
                counterpartyAccountId: input.counterpartyAccountId,
                categoryId: input.categoryId,
                paymentMethod: input.paymentMethod,
                localDate: input.localDate,
                localTime: input.localTime,
                maskedAccount: normalizedMaskedAccount,
                institutionCode: normalizedInstitutionCode,
                confidence: 100,
                maskedReference: referenceFingerprints.maskedReference,
                referenceHmac: normalizedReferenceHmac,
                legacyReferenceHash: referenceFingerprints.legacyReferenceHash,
                dedupeKey,
              });
            }
            return;
          }
          const crossSourceLedger = await findCrossSourceLedgerMatch(
            transactionDb,
            crossSourceCandidate,
          );
          if (crossSourceLedger) return;

          created = await insertFinalizedTransaction(
            transactionDb,
            input,
            'sms',
            fingerprint,
            referenceFingerprints.legacyReferenceHash,
            normalizedReferenceHmac,
            dedupeKey,
            referenceId,
          );
          await recordProcessedSmsFingerprint(transactionDb, fingerprint, created.id);
        }),
      );
    } catch (insertError) {
      if (isDuplicateConstraintError(insertError, 'transactions')) {
        created = null;
        return;
      }
      throw insertError;
    }
    if (created) {
      refreshWidgetAfterCommit();
      await notifyDataChanged(['sms', 'transactions']);
    }
  });
  confirmationQueue = operation.then(
    () => undefined,
    () => undefined,
  );
  await operation;
  return created;
}

async function insertFinalizedTransaction(
  db: DbClient,
  input: ConfirmPendingTransactionInput,
  source: PendingTransactionSource,
  fingerprint: string,
  smsReferenceHash: string | null,
  referenceHmac: string | null,
  dedupeKey: string | null,
  referenceId: string | null = null,
): Promise<LedgerTransaction> {
  const transaction = await insertTransaction(db, {
    type: input.type,
    amountPaise: input.amountPaise,
    categoryId: input.categoryId,
    accountId: input.accountId,
    counterpartyAccountId: input.counterpartyAccountId,
    paymentMethod: input.paymentMethod,
    localDate: input.localDate,
    localTime: input.localTime,
    note: null,
    merchant: sanitizeMerchantForPersistence(input.merchant, referenceId, {
      allowVpaMerchant: true,
    }),
    loanId: null,
    linkedTransactionId: input.linkedTransactionId,
    preserveNullPaymentMethod: source === 'email',
  });
  await db.run(
    `UPDATE transactions
     SET source_fingerprint = ?, reference_hmac = ?, dedupe_key = ?,
         sms_fingerprint = CASE WHEN ? = 'sms' THEN ? ELSE sms_fingerprint END,
         sms_reference_hash = CASE WHEN ? = 'sms' THEN ? ELSE sms_reference_hash END
     WHERE id = ? AND source_fingerprint IS NULL`,
    [
      fingerprint,
      referenceHmac,
      dedupeKey,
      source,
      fingerprint,
      source,
      smsReferenceHash,
      transaction.id,
    ],
  );
  await requireDatabaseRowChange(db, 'Could not persist pending transaction metadata');
  return transaction;
}

async function requireUnprocessedFingerprint(
  db: DbClient,
  pendingId: string,
  source: PendingTransactionSource,
  fingerprint: string,
  dedupeKey: string | null,
  legacyReferenceHash: string | null,
  referenceHmac: string | null = null,
): Promise<void> {
  const exact = await findStrongDuplicate(
    db,
    pendingId,
    fingerprint,
    dedupeKey,
    legacyReferenceHash,
    referenceHmac,
  );
  const marker =
    source === 'sms'
      ? await db.get<{ processed: number }>(
          'SELECT EXISTS(SELECT 1 FROM app_settings WHERE key = ?) AS processed',
          [`${AUTO_ADDED_FINGERPRINT_PREFIX}${fingerprint}`],
        )
      : undefined;
  if (exact || marker?.processed) {
    throw new ValidationError('This pending transaction has already been processed');
  }
}

async function findStrongDuplicate(
  db: DbClient,
  excludedPendingId: string | null,
  fingerprint: string,
  dedupeKey: string | null,
  legacyReferenceHash: string | null = null,
  referenceHmac: string | null = null,
  candidatePendingId: string | null = null,
): Promise<
  | { id: string; table: 'pending'; status: PendingTransaction['status'] }
  | { id: string; table: 'transactions' }
  | undefined
> {
  // Build WHERE clauses dynamically so no null values are ever passed to Android
  // SQLCipher's rawQuery(String, String[]), which rejects null entries in selectionArgs.
  const pendingMatchClauses: string[] = ['fingerprint = ?'];
  const pendingParams: string[] = [];
  let pendingWhere = '';
  if (excludedPendingId) {
    pendingWhere = 'id != ? AND ';
    pendingParams.push(excludedPendingId);
  }
  pendingParams.push(fingerprint);
  if (candidatePendingId) {
    pendingMatchClauses.push('id = ?');
    pendingParams.push(candidatePendingId);
  }
  if (dedupeKey) {
    pendingMatchClauses.push('dedupe_key = ?');
    pendingParams.push(dedupeKey);
  }
  if (referenceHmac) {
    pendingMatchClauses.push('reference_hmac = ?');
    pendingParams.push(referenceHmac);
  }
  if (legacyReferenceHash) {
    pendingMatchClauses.push('sms_reference_hash = ?');
    pendingParams.push(legacyReferenceHash);
  }
  const pending = await db.get<{ id: string; status: PendingTransaction['status'] }>(
    `SELECT id, status FROM pending_transactions
     WHERE ${pendingWhere}(${pendingMatchClauses.join(' OR ')})
     LIMIT 1`,
    pendingParams,
  );
  if (pending) return { id: pending.id, table: 'pending', status: pending.status };

  // Consult secondary fingerprints retained during cross-source SMS/email merges
  // for both active pending items and dismissed tombstones.
  const aliasRow = await db.get<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = ? LIMIT 1',
    [`${PENDING_TX_FINGERPRINT_PREFIX}${fingerprint}`],
  );
  if (aliasRow?.value && aliasRow.value !== excludedPendingId) {
    const aliasPending = await db.get<{ id: string; status: PendingTransaction['status'] }>(
      `SELECT id, status FROM pending_transactions WHERE id = ? AND status IN ('pending', 'dismissed') LIMIT 1`,
      [aliasRow.value],
    );
    if (aliasPending) {
      return { id: aliasPending.id, table: 'pending', status: aliasPending.status };
    }
  }

  const ledgerMatchClauses: string[] = ['source_fingerprint = ?', 'sms_fingerprint = ?'];
  const ledgerParams: string[] = [fingerprint, fingerprint];
  if (dedupeKey) {
    ledgerMatchClauses.push('dedupe_key = ?');
    ledgerParams.push(dedupeKey);
  }
  if (referenceHmac) {
    ledgerMatchClauses.push('reference_hmac = ?');
    ledgerParams.push(referenceHmac);
  }
  if (legacyReferenceHash) {
    ledgerMatchClauses.push('sms_reference_hash = ?', 'sms_fingerprint = ?');
    ledgerParams.push(legacyReferenceHash, legacyReferenceHash);
  }
  const ledger = await db.get<{ id: string }>(
    `SELECT id FROM transactions
     WHERE ${ledgerMatchClauses.join(' OR ')}
     LIMIT 1`,
    ledgerParams,
  );
  if (ledger) return { id: ledger.id, table: 'transactions' };

  // Consult source-neutral secondary fingerprint aliases retained on approval.
  const ledgerAliasRow = await db.get<{ value: string }>(
    `SELECT s.value FROM app_settings s
     WHERE s.key = ?
       AND EXISTS(SELECT 1 FROM transactions t WHERE t.id = s.value)
     LIMIT 1`,
    [`${LEDGER_TX_FINGERPRINT_PREFIX}${fingerprint}`],
  );
  return ledgerAliasRow ? { id: ledgerAliasRow.value, table: 'transactions' } : undefined;
}

type PendingEnrichmentInput = {
  source: PendingTransactionSource;
  fingerprint: string;
  merchant: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  categoryId: string | null;
  paymentMethod: PaymentMethod | null;
  localDate: string;
  localTime: string | null;
  maskedAccount: string | null;
  institutionCode: string | null;
  confidence: number;
  maskedReference: string | null;
  referenceHmac: string | null;
  legacyReferenceHash: string | null;
  dedupeKey: string | null;
};

async function findCrossSourcePendingMatch(
  db: DbClient,
  incoming: CrossSourceCandidate,
): Promise<{ id: string; status: PendingTransaction['status'] } | undefined> {
  const rows = await db.all<CrossSourceRow & { status: PendingTransaction['status'] }>(
    `SELECT id, status, local_time, merchant, account_id, masked_account,
            institution_code, reference_hmac, sms_reference_hash
     FROM pending_transactions
     WHERE status IN ('pending', 'dismissed')
       AND suggested_type = ?
       AND amount_paise = ?
       AND local_date = ?`,
    [incoming.type, incoming.amountPaise, incoming.localDate],
  );
  const match = rows.find((row) => matchCrossSourceRow(row, incoming) !== null);
  return match ? { id: match.id, status: match.status } : undefined;
}

async function findCrossSourceLedgerMatch(
  db: DbClient,
  incoming: CrossSourceCandidate,
): Promise<{ id: string } | undefined> {
  const rows = await db.all<{
    id: string;
    local_time: string | null;
    merchant: string | null;
    account_id: string | null;
    reference_hmac: string | null;
    sms_reference_hash: string | null;
    institution_code: string | null;
    last_four_digits: string | null;
  }>(
    `SELECT t.id, t.local_time, t.merchant, t.account_id, t.reference_hmac, t.sms_reference_hash,
            a.institution_code, a.last_four_digits
     FROM transactions t
     LEFT JOIN accounts a ON a.id = t.account_id
     WHERE t.type = ?
       AND t.amount_paise = ?
       AND t.local_date = ?`,
    [incoming.type, incoming.amountPaise, incoming.localDate],
  );
  const match = rows.find(
    (row) =>
      matchCrossSourceRow(
        {
          id: row.id,
          local_time: row.local_time,
          merchant: row.merchant,
          account_id: row.account_id,
          masked_account: row.last_four_digits ? `XXXX${row.last_four_digits}` : null,
          institution_code: row.institution_code,
          reference_hmac: row.reference_hmac,
          sms_reference_hash: row.sms_reference_hash,
        },
        incoming,
      ) !== null,
  );
  return match ? { id: match.id } : undefined;
}

async function enrichPendingTransaction(
  db: DbClient,
  pendingId: string,
  incoming: PendingEnrichmentInput,
): Promise<boolean> {
  const existing = await db.get<PendingTransactionRow>(
    `SELECT * FROM pending_transactions
     WHERE id = ? AND status = 'pending'`,
    [pendingId],
  );
  if (!existing) return false;

  const existingMerchant = existing.merchant?.trim() ? existing.merchant : null;
  const mergedMerchant = existingMerchant ?? incoming.merchant;
  const mergedAccountId = existing.account_id ?? incoming.accountId;
  const mergedCounterpartyAccountId =
    existing.counterparty_account_id ?? incoming.counterpartyAccountId;
  const mergedCategoryId = existing.category_id ?? incoming.categoryId;
  const mergedPaymentMethod =
    existing.payment_method && existing.payment_method !== 'other'
      ? existing.payment_method
      : (incoming.paymentMethod ?? existing.payment_method);
  const mergedLocalTime = existing.local_time ?? incoming.localTime;
  const mergedMaskedAccount = existing.masked_account ?? incoming.maskedAccount;
  const mergedInstitutionCode = existing.institution_code ?? incoming.institutionCode;
  const mergedReferenceId = existing.reference_id ?? incoming.maskedReference;
  const mergedReferenceHmac = existing.reference_hmac ?? incoming.referenceHmac;
  const mergedLegacyReferenceHash = existing.sms_reference_hash ?? incoming.legacyReferenceHash;
  const mergedDedupeKey = existing.dedupe_key?.startsWith('ref:')
    ? existing.dedupe_key
    : incoming.dedupeKey?.startsWith('ref:')
      ? incoming.dedupeKey
      : (existing.dedupe_key ?? incoming.dedupeKey);
  const mergedConfidence = Math.max(existing.confidence, incoming.confidence);
  const promoteToSms = existing.source === 'email' && incoming.source === 'sms';
  const mergedSource: PendingTransactionSource = promoteToSms ? 'sms' : existing.source;
  // Preserve the original fingerprint on pending_transactions so neither source identity is lost;
  // store both original and incoming fingerprints in app_settings for repeated-ingestion lookup.
  const mergedFingerprint = existing.fingerprint;

  const changed =
    mergedMerchant !== existing.merchant ||
    mergedAccountId !== existing.account_id ||
    mergedCounterpartyAccountId !== existing.counterparty_account_id ||
    mergedCategoryId !== existing.category_id ||
    mergedPaymentMethod !== existing.payment_method ||
    mergedLocalTime !== existing.local_time ||
    mergedMaskedAccount !== existing.masked_account ||
    mergedInstitutionCode !== (existing.institution_code ?? null) ||
    mergedReferenceId !== existing.reference_id ||
    mergedReferenceHmac !== existing.reference_hmac ||
    mergedLegacyReferenceHash !== existing.sms_reference_hash ||
    mergedDedupeKey !== existing.dedupe_key ||
    mergedConfidence !== existing.confidence ||
    mergedSource !== existing.source ||
    mergedFingerprint !== existing.fingerprint;

  if (changed) {
    await db.run(
      `UPDATE pending_transactions SET
        source = ?,
        fingerprint = ?,
        reference_id = ?,
        masked_account = ?,
        local_time = ?,
        transaction_datetime = ?,
        merchant = ?,
        payment_method = ?,
        confidence = ?,
        category_id = ?,
        account_id = ?,
        counterparty_account_id = ?,
        institution_code = ?,
        sms_reference_hash = ?,
        reference_hmac = ?,
        dedupe_key = ?,
        updated_at = ?
       WHERE id = ? AND status = 'pending'`,
      [
        mergedSource,
        mergedFingerprint,
        mergedReferenceId,
        mergedMaskedAccount,
        mergedLocalTime,
        transactionDatetime(existing.local_date, mergedLocalTime),
        mergedMerchant,
        mergedPaymentMethod,
        mergedConfidence,
        mergedCategoryId,
        mergedAccountId,
        mergedCounterpartyAccountId,
        mergedInstitutionCode,
        mergedLegacyReferenceHash,
        mergedReferenceHmac,
        mergedDedupeKey,
        nowIso(),
        pendingId,
      ],
    );
  }

  const sourcesChanged = await recordPendingTransactionSources(
    db,
    pendingId,
    existing.source,
    incoming.source,
  );
  const existingFingerprintChanged = await recordPendingTransactionFingerprint(
    db,
    pendingId,
    existing.fingerprint,
  );
  const incomingFingerprintChanged = await recordPendingTransactionFingerprint(
    db,
    pendingId,
    incoming.fingerprint,
  );
  return changed || sourcesChanged || existingFingerprintChanged || incomingFingerprintChanged;
}

async function recordPendingTransactionFingerprint(
  db: DbClient,
  pendingId: string,
  fingerprint: string,
): Promise<boolean> {
  const trimmed = fingerprint.trim();
  if (!trimmed) return false;
  const key = `${PENDING_TX_FINGERPRINT_PREFIX}${trimmed}`;
  const row = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    key,
  ]);
  if (row?.value === pendingId) return false;
  if (row?.value) {
    const activeOwner = await db.get<{ id: string }>(
      `SELECT id FROM pending_transactions WHERE id = ? AND status IN ('pending', 'dismissed') LIMIT 1`,
      [row.value],
    );
    // Never overwrite a fingerprint mapping owned by another active or dismissed pending transaction.
    if (activeOwner) return false;
  }
  await db.run(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, pendingId],
  );
  return true;
}

function isEmailFingerprint(fingerprint: string): boolean {
  return fingerprint.startsWith('gmail:') || fingerprint.startsWith('gmail-');
}

async function deletePendingTransactionFingerprints(
  db: DbClient,
  pendingId: string,
): Promise<void> {
  await db.run('DELETE FROM app_settings WHERE key LIKE ? AND value = ?', [
    `${PENDING_TX_FINGERPRINT_PREFIX}%`,
    pendingId,
  ]);
}

async function recordPendingTransactionSources(
  db: DbClient,
  pendingId: string,
  ...newSources: PendingTransactionSource[]
): Promise<boolean> {
  const key = `${PENDING_TX_SOURCES_PREFIX}${pendingId}`;
  const row = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    key,
  ]);
  const existingSet = new Set(
    (row?.value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item): item is PendingTransactionSource => item === 'sms' || item === 'email'),
  );
  const previousValue = [...existingSet].sort().join(',');
  for (const source of newSources) {
    existingSet.add(source);
  }
  const nextValue = [...existingSet].sort().join(',');
  if (row && nextValue === previousValue) return false;
  await db.run(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, nextValue],
  );
  return true;
}

async function deletePendingTransactionSources(db: DbClient, pendingId: string): Promise<void> {
  await db.run('DELETE FROM app_settings WHERE key = ?', [
    `${PENDING_TX_SOURCES_PREFIX}${pendingId}`,
  ]);
}

const PENDING_DUPLICATE_CONSTRAINT_PATTERN =
  /\bUNIQUE\s+constraint\s+failed:\s*pending_transactions\.(?:id|fingerprint|dedupe_key)\b/i;
const LEDGER_DUPLICATE_CONSTRAINT_PATTERN =
  /\bUNIQUE\s+constraint\s+failed:\s*transactions\.(?:source_fingerprint|dedupe_key|sms_fingerprint)\b/i;

function isDuplicateConstraintError(
  error: unknown,
  table: 'pending_transactions' | 'transactions',
): boolean {
  const pattern =
    table === 'pending_transactions'
      ? PENDING_DUPLICATE_CONSTRAINT_PATTERN
      : LEDGER_DUPLICATE_CONSTRAINT_PATTERN;
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current; depth += 1) {
    if (typeof current === 'object') {
      const record = current as { message?: unknown; code?: unknown; cause?: unknown };
      const code = typeof record.code === 'string' ? record.code.toUpperCase() : '';
      const message = typeof record.message === 'string' ? record.message : '';
      if (
        (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') &&
        (!message || pattern.test(message))
      ) {
        return true;
      }
      if (pattern.test(message)) return true;
      current = record.cause;
    } else if (typeof current === 'string') {
      return pattern.test(current);
    } else {
      break;
    }
  }
  return false;
}

async function findFallbackDuplicate(
  db: DbClient,
  input: ConfirmPendingTransactionInput,
  excludedPendingId: string | null = null,
): Promise<{ id: string } | undefined> {
  if (!input.accountId) return undefined;
  const pendingExclude = excludedPendingId ? 'AND id != ? ' : '';
  const pendingParams: (string | number)[] = excludedPendingId ? [excludedPendingId] : [];
  pendingParams.push(input.accountId, input.type, input.amountPaise, input.localDate);
  const ledgerParams: (string | number)[] = [
    input.accountId,
    input.type,
    input.amountPaise,
    input.localDate,
  ];
  return db.get<{ id: string }>(
    `SELECT id FROM pending_transactions
     WHERE status = 'pending'
       ${pendingExclude}AND account_id = ?
       AND suggested_type = ?
       AND amount_paise = ?
       AND local_date = ?
     UNION ALL
     SELECT id FROM transactions
     WHERE account_id = ?
       AND type = ?
       AND amount_paise = ?
       AND local_date = ?
     LIMIT 1`,
    [...pendingParams, ...ledgerParams],
  );
}

function validatePendingInput(input: ConfirmPendingTransactionInput): void {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.localDate);
  requireNotFutureTransactionDate(input.type, input.localDate);
  requireTransactionTime(input.localTime);
}

async function validateEmailApprovalInput(
  db: DbClient,
  input: ConfirmPendingTransactionInput,
): Promise<void> {
  if (!input.accountId?.trim()) {
    throw new ValidationError('Choose an active account before approving this email transaction');
  }
  const account = (await listAccounts(db, true)).find(
    (candidate) => candidate.id === input.accountId,
  );
  if (!account || account.isArchived) {
    throw new ValidationError('Choose an active account before approving this email transaction');
  }
  const paymentMethodRequired = REQUIRED_PAYMENT_METHOD_TYPES.includes(input.type);
  if (paymentMethodRequired && !input.paymentMethod) {
    throw new ValidationError(
      'Select a payment method for this transaction before approving the email',
    );
  }
  if (input.paymentMethod != null && !SUPPORTED_PAYMENT_METHODS.includes(input.paymentMethod)) {
    throw new ValidationError('Select a supported payment method for this email transaction');
  }
  if (
    input.paymentMethod != null &&
    !isAccountCompatibleWithPaymentMethod(account.type, input.paymentMethod, input.type)
  ) {
    throw new ValidationError(
      'Choose a payment method compatible with the selected account and transaction type',
    );
  }
}

function requireValidPendingSource(source: string): asserts source is PendingTransactionSource {
  if (source !== 'sms' && source !== 'email') {
    throw new ValidationError('Unsupported pending transaction source');
  }
}

function requireValidReferenceHmac(value: string | null | undefined): void {
  if (value != null && !/^[a-f0-9]{64}$/i.test(value)) {
    throw new ValidationError('Reference fingerprint is invalid');
  }
}

async function createReferenceFingerprints(referenceId: string | null | undefined): Promise<{
  referenceHmac: string | null;
  legacyReferenceHash: string | null;
  maskedReference: string | null;
}> {
  const rawReference = referenceId?.trim() ?? '';
  if (!rawReference) {
    return { referenceHmac: null, legacyReferenceHash: null, maskedReference: null };
  }

  const fingerprints = await fingerprintReference(rawReference);
  if (!fingerprints.referenceHmac) {
    throw new ValidationError(
      'Secure reference fingerprinting did not return a fingerprint; try again on this device',
    );
  }
  requireValidReferenceHmac(fingerprints.referenceHmac);
  return {
    referenceHmac: fingerprints.referenceHmac.toLowerCase(),
    legacyReferenceHash: normalizeLegacyReferenceHash(fingerprints.legacyReferenceHash),
    maskedReference: maskReferenceId(rawReference),
  };
}

function normalizeLegacyReferenceHash(value: string | null | undefined): string | null {
  if (value == null) return null;
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new ValidationError('Legacy reference fingerprint is invalid');
  }
  return value.toLowerCase();
}

function requireNonEmpty(value: string, message: string): void {
  if (!value.trim()) throw new ValidationError(message);
}

function maskReferenceId(value: string | null): string | null {
  if (!value) return null;
  const digitsAndLetters = value.replace(/[^a-z0-9]/gi, '');
  return `XXXX${digitsAndLetters.slice(-4)}`;
}

async function recordProcessedSmsFingerprint(
  db: DbClient,
  fingerprint: string,
  transactionId: string,
): Promise<void> {
  await db.run(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO NOTHING`,
    [`${AUTO_ADDED_FINGERPRINT_PREFIX}${fingerprint}`, transactionId],
  );
  await requireDatabaseRowChange(db, 'Could not persist SMS fingerprint marker');
}

async function requirePendingRowChange(db: DbClient): Promise<void> {
  await requireDatabaseRowChange(db, 'This pending transaction is no longer available');
}

async function requireDatabaseRowChange(db: DbClient, message: string): Promise<void> {
  const result = await db.get<{ count: number }>('SELECT changes() AS count');
  if (result?.count !== 1) {
    throw new ValidationError(message);
  }
}

function requireTransactionTime(value: string | null): void {
  if (value !== null && !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) {
    throw new ValidationError('Transaction time must be HH:mm or HH:mm:ss');
  }
}
