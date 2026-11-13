# Paisa Local Database Security Audit

**Scope:** Read-only source audit for the Phase 2 database-encryption planning request. No Android build was run. This file records source-backed findings and explicitly notes details that require confirmation before implementation.

## 1. Current database architecture

- The Expo client opens `paisa.db` by name in the app's SQLite directory. Its opening path is `src/core/database/connection/expoClient.ts:122,159`.
- Initialization enables WAL and applies six schema migrations, each in an exclusive transaction. Native SMS readiness is gated on the schema version (`src/core/database/initialization/migrate.ts:22-61`).
- Expo SQLite, the SMS receiver/readiness code, and widget code access the same database file through separate connections. Native consumers resolve it below `filesDir/SQLite`; they currently use Android framework `SQLiteDatabase`.
- The audited data includes financial transactions, account details, notes and parsed SMS-derived transaction data. The receiver parses raw SMS in memory; accepted records store parsed fields rather than the message body. Rejected messages exit before storage, and stored account references are masked. The deferred SMS queue stores parsed financial fields in ordinary `SharedPreferences`.
- App backup code creates JSON/CSV exports. Those exports are plaintext and temporarily written to cache before sharing. The full backup omits pending SMS transactions and custom SMS rules; restore clears pending SMS data.
- Android backup is disabled, cleartext traffic is disabled, and the configured backup/data-extraction rules exclude database, shared-preference and file data (`plugins/android/withPaisaSecurity.js:99-102`, `plugins/android/security/secure_store_backup_rules.xml`, `plugins/android/security/secure_store_data_extraction_rules.xml`).
- The audit evidence confirms six migrations but does not include a complete table/column/index inventory or prove that no other SQLite files/connections exist. Those inventories must be captured before implementation. Final merged-manifest permissions and device-specific filesystem/backup behavior were not verified.

## 2. Security findings

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | `app.config.js`; `src/core/database/connection/expoClient.ts` | 60; 159 | Main database is opened without SQLCipher; financial and SMS-derived records therefore lack app-layer database encryption. | 10/10 |
| 2 | 🟡 MEDIUM | `src/core/database/repositories/clearData.ts`; `src/core/database/initialization/migrate.ts` | 6-27; 22-26 | Clear-data deletes rows but does not checkpoint/truncate WAL or otherwise establish reliable erasure; deleted pages may remain recoverable in the database or WAL. | 8/10 |

### Additional exposure surfaces

- Plaintext JSON/CSV exports are staged in cache before user-directed sharing (`src/app/PaisaApplication.tsx:620-639`). Treat these as user-controlled exports, not encrypted database backups; cleanup after sharing is best-effort and was not verified.
- The deferred SMS queue is outside the SQLite database and uses ordinary preferences (`plugins/android/native/sms/receiver/SmsDatabaseReadiness.kt:65-82`, `plugins/android/native/sms/processing/DeferredSmsQueue.kt:172-190`). Encrypting only `paisa.db` would not protect this queue.
- The biometric app lock gates the React UI, not the database key. Native SMS processing and the expense widget remain independent consumers. The widget can show totals unless the hide-amounts setting is enabled (`src/core/security/biometric.ts`, `src/app/PaisaApplication.tsx:1533-1539`, `plugins/android/native/widget/providers/ExpenseWidgetProvider.kt:68-76`).
- No raw SMS body was found in the inspected logging paths; logs primarily contain status codes or exception details. The fallback deduplication fingerprint hashes message content, which is not encryption.

## 3. SQLCipher compatibility

- The Expo SQLite config plugin supports SQLCipher when `expo.sqlite.useSQLCipher` is enabled; it is not enabled by the current config. The inspected plugin Gradle configuration defaults `USE_SQLCIPHER` to false.
- The exact Expo SDK and `expo-sqlite` package versions were not included in the audit evidence; confirm them and their supported SQLCipher configuration before implementation. No Android build was run, so final native compatibility is unverified.
- Enabling SQLCipher for Expo alone would break native access: `BankSmsReceiver`, `SmsDatabaseReadiness`, `ExpenseWidgetProvider`, and `ExpenseQuickAddActivity` currently use framework SQLite without a SQLCipher key/driver.
- Practical choices are (a) use Expo SQLite's SQLCipher option and move every native consumer to a compatible SQLCipher driver using the same database/key format, or (b) make a shared native SQLCipher database layer the sole owner and expose it to JS through a native module. Do not mix encrypted Expo access with unkeyed framework SQLite access.
- Recommended direction: retain Expo SQLite's supported SQLCipher integration for JS and migrate all native consumers to a compatible SQLCipher implementation that opens the same file with the same key. If the installed SDK/plugin cannot support that consistently, use one shared native SQLCipher layer instead. Decide only after checking exact versions and a non-production compatibility prototype.

## 4. Recommended encryption and Android Keystore architecture

- Generate a cryptographically random database key. Wrap it with a non-exportable AES key held by Android Keystore; persist only the wrapped database key in app-private, backup-excluded storage. Never put the plaintext database key in source, AsyncStorage, ordinary preferences, logs, or exported backups.
- Provide the unwrapped key transiently through a narrowly scoped native interface to both the Expo opener and native SMS/widget consumers. Avoid biometric-gated key use because background SMS processing must work while the UI is locked. The app lock and database encryption are separate controls.
- Keep all database users on one SQLCipher-compatible database format and key. Do not add a remote key service, network dependency, analytics, or INTERNET permission.
- Key loss or Keystore invalidation makes the encrypted database unrecoverable unless the user has an independent export. Device-transfer/restore should not silently restore a database without its wrapped key. Document this recovery boundary and keep user-initiated exports as the recovery option.
- Encrypt the deferred SMS queue separately or move it into the encrypted database. SQLCipher does not cover preference files, export caches, or user-shared files.

## 5. Existing-data migration and rollback strategy

1. Add a migration state/journal and block new native SMS writes; quiesce widget/database users. Do not copy the main database file while any connection or WAL writer is active.
2. Checkpoint WAL, close all existing connections, and leave the original database and sidecars untouched. Create a separate encrypted staging database and copy using a SQLite/SQLCipher-supported database backup or export mechanism.
3. Verify staging before switching: SQLCipher opens it with the wrapped key; run integrity checks; compare schema/migration version, table row counts and critical relationships; then perform a transactional read/write smoke test.
4. Persist the migration state so startup can resume or roll back after interruption. Only after verification, atomically switch to the encrypted database while retaining the original plaintext database as a rollback copy.
5. On the next successful encrypted startup, confirm native SMS/widget access and schema readiness. Then remove the plaintext database and sidecars best-effort. Do not claim flash-level secure erasure.
6. On any failure before the verified switch, discard only staging artifacts and reopen the untouched original. On failure after switching, use the retained original and migration journal to restore service. Never delete or recreate the original as a migration shortcut.
7. Fresh installs should create an encrypted database directly. Database key rotation should use a verified re-encryption/export into a new staging file with the same rollback discipline.

## 6. Database optimization opportunities

- Consolidate connection/key setup and readiness checks so Expo and native consumers cannot independently initialize or access the database with incompatible settings. Preserve the existing schema and query behavior.
- Review current indexes against transaction, reporting and widget query predicates once the complete schema/index inventory is captured; no redundant or missing index was established by this audit.
- Keep WAL checkpoint policy explicit, especially before migration, clear-data, and shutdown/replacement operations.
- Existing audited data-value queries use parameter binding; dynamic SQL is limited to controlled query structure. No specific unsafe query was established.
- Consider making clear-data a cryptographic erase after encryption: close every connection, destroy the wrapped key, remove the database and sidecars, then initialize a fresh encrypted database.

## 7. Files likely requiring implementation changes

- `app.config.js` — enable/configure the supported SQLCipher plugin option after version compatibility is confirmed.
- `src/core/database/connection/expoClient.ts` — obtain and apply the database key before any other DB operation.
- `src/core/database/initialization/migrate.ts` — add safe encrypted migration, startup recovery and shared readiness behavior.
- `plugins/android/native/sms/receiver/BankSmsReceiver.kt`
- `plugins/android/native/sms/receiver/SmsDatabaseReadiness.kt`
- `plugins/android/native/widget/providers/ExpenseWidgetProvider.kt`
- `plugins/android/native/widget/activities/ExpenseQuickAddActivity.kt` — replace framework SQLite access with the compatible keyed access path.
- `plugins/android/withExpenseWidget.js` — register/generate any shared native database helper/module needed by widget sources.
- Add a native Keystore/key-wrapping helper and JS bridge (new files; exact placement depends on the selected shared-access design).
- `plugins/android/native/sms/processing/DeferredSmsQueue.kt` — protect deferred parsed SMS data outside SQLite.
- `src/core/database/repositories/clearData.ts` and `src/core/database/repositories/smsReview.ts` — coordinate deletion/retention with key and sidecar lifecycle.
- `src/app/PaisaApplication.tsx` and `src/services/backup/backup.ts` — review plaintext cache exports, cleanup, and user-visible backup/recovery behavior.
- `plugins/android/withPaisaSecurity.js` and the two secure-store backup/data-extraction rule XML files — verify new wrapped-key storage remains excluded from device backup/transfer.
- Add focused migration, interruption/recovery, key-loss and native/JS compatibility tests. Dependency/config changes are conditional on the confirmed installed Expo SDK and `expo-sqlite` versions.
