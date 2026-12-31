package __PACKAGE__.database

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase as FrameworkSQLiteDatabase
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import __PACKAGE__.sms.receiver.EncryptedDeferredSmsPersistence
import java.io.File
import java.security.KeyStore
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import net.zetetic.database.sqlcipher.SQLiteDatabase
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class KhisafeDatabaseSecurityTest {
  private lateinit var context: android.content.Context
  private lateinit var databaseName: String
  private lateinit var namespace: String
  private lateinit var databaseFile: File
  private lateinit var manager: KhisafeDatabaseManager
  private lateinit var keyStore: DatabaseKeyStore

  @Before
  fun setUp() {
    context = InstrumentationRegistry.getInstrumentation().targetContext
    val suffix = UUID.randomUUID().toString().replace("-", "")
    databaseName = "khisafe-sqlcipher-test-$suffix.db"
    namespace = "khisafe.test.$suffix"
    databaseFile = File(File(context.filesDir, "SQLite"), databaseName)
    manager = KhisafeDatabaseManager.forTesting(context, databaseName, namespace)
    keyStore = DatabaseKeyStore(context, databaseName, namespace)
  }

  @After
  fun tearDown() {
    manager.closeConnection()
    deleteDatabaseFiles(databaseFile)
    keyStore.deleteForTesting()
  }

  @Test
  fun keystoreWrapsRandomDatabaseKeyWithoutExportingWrappingKey() {
    val first = keyStore.loadOrCreate(allowCreate = true)
    val originalKey = first.bytes.copyOf()
    first.bytes.fill(0)
    val reopened = keyStore.loadVersion(1)
    val databaseToken = databaseName.map { if (it.isLetterOrDigit()) it else '_' }.joinToString("")
    val wrappedFile = File(
            context.noBackupFilesDir,
            "khisafe-database-keys/$databaseToken.v1.envelope",
    )
    val alias = "$namespace.$databaseToken.database-wrap.v1"
    val wrappingKey = KeyStore.getInstance("AndroidKeyStore").run {
      load(null)
      getKey(alias, null)
    }

    assertArrayEquals(originalKey, reopened.bytes)
    assertNotNull(wrappingKey)
    assertNull(wrappingKey.encoded)
    assertTrue(wrappedFile.isFile)
    assertFalse(wrappedFile.readBytes().contains(originalKey))

    originalKey.fill(0)
    reopened.bytes.fill(0)
  }

  @Test
  fun encryptedDatabaseReopensWithWalAndRejectsWrongKey() {
    manager.withDatabase { db ->
      db.execSQL(
              "CREATE TABLE probe (id TEXT PRIMARY KEY NOT NULL, amount INTEGER NOT NULL, note TEXT NOT NULL)",
      )
      val values = ContentValues().apply {
        put("id", "one")
        put("amount", 275L)
        put("note", "sqlcipher-sensitive-probe-9c2e8a5f")
      }
      db.insertOrThrow("probe", null, values)
      assertEquals("wal", pragma(db, "PRAGMA journal_mode").lowercase())
      assertTrue(pragma(db, "PRAGMA cipher_version").startsWith("4.20.0"))
      assertEquals("ok", pragma(db, "PRAGMA integrity_check"))
      assertFalse(databaseFile.readBytes().contains("sqlcipher-sensitive-probe-9c2e8a5f".toByteArray()))
      val walFile = File(databaseFile.path + "-wal")
      if (walFile.exists()) {
        assertFalse(walFile.readBytes().contains("sqlcipher-sensitive-probe-9c2e8a5f".toByteArray()))
      }
    }
    manager.closeConnection()

    val wrongKey = ByteArray(64) { '0'.code.toByte() }
    var wrongKeyRejected = false
    try {
      val wrongDatabase = SQLiteDatabase.openDatabase(
              databaseFile.path,
              wrongKey,
              null,
              SQLiteDatabase.OPEN_READWRITE,
              null,
              null,
      )
      try {
        wrongDatabase.rawQuery("SELECT COUNT(*) FROM probe", null).use { it.moveToFirst() }
      } finally {
        wrongDatabase.close()
      }
    } catch (_: Exception) {
      wrongKeyRejected = true
    } finally {
      wrongKey.fill(0)
    }
    assertTrue("Wrong-key access must fail", wrongKeyRejected)

    manager.withDatabase { db ->
      assertEquals(1L, db.rawQuery("SELECT COUNT(*) FROM probe", null).use {
        assertTrue(it.moveToFirst())
        it.getLong(0)
      })
      assertEquals("ok", pragma(db, "PRAGMA integrity_check"))
    }
  }

  @Test
  fun transactionsAreIsolatedFromConcurrentNativeOperations() {
    manager.withDatabase { db ->
      db.execSQL("CREATE TABLE probe (id TEXT PRIMARY KEY NOT NULL)")
    }
    val transactionId = manager.beginTransaction(null).get(5, TimeUnit.SECONDS)
    manager.execute(transactionId) { db ->
      db.execSQL("INSERT INTO probe(id) VALUES('committed')")
    }.get(5, TimeUnit.SECONDS)

    val nativeConsumer = Executors.newSingleThreadExecutor()
    try {
      val count = nativeConsumer.submit<Long> {
        manager.withDatabase { db ->
          db.rawQuery("SELECT COUNT(*) FROM probe", null).use {
            assertTrue(it.moveToFirst())
            it.getLong(0)
          }
        }
      }
      Thread.sleep(100)
      assertFalse("Native access must wait for the active React Native transaction", count.isDone)
      manager.commitTransaction(transactionId).get(5, TimeUnit.SECONDS)
      assertEquals(1L, count.get(5, TimeUnit.SECONDS))
    } finally {
      nativeConsumer.shutdownNow()
    }

    try {
      manager.withExclusiveTransaction { db ->
        db.execSQL("INSERT INTO probe(id) VALUES('rolled-back')")
        throw IllegalStateException("rollback test")
      }
    } catch (_: IllegalStateException) {
      Unit
    }
    manager.withDatabase { db ->
      assertEquals(
              1L,
              db.rawQuery("SELECT COUNT(*) FROM probe", null).use {
                assertTrue(it.moveToFirst())
                it.getLong(0)
              },
      )
    }
  }

  @Test
  fun keyRotationSurvivesCloseAndReopen() {
    manager.withDatabase { db ->
      db.execSQL("CREATE TABLE probe (id TEXT PRIMARY KEY NOT NULL)")
      db.execSQL("INSERT INTO probe(id) VALUES('preserved')")
    }

    manager.rotateDatabaseKeyAsync().get(5, TimeUnit.SECONDS)
    manager.closeConnection()
    val rotatedKey = keyStore.loadOrCreate(allowCreate = false)
    try {
      assertEquals(2, rotatedKey.version)
    } finally {
      rotatedKey.bytes.fill(0)
    }

    manager.withDatabase { db ->
      assertEquals(
              1L,
              db.rawQuery("SELECT COUNT(*) FROM probe WHERE id = 'preserved'", null).use {
                assertTrue(it.moveToFirst())
                it.getLong(0)
              },
      )
      assertEquals("ok", pragma(db, "PRAGMA integrity_check"))
    }
  }

  @Test
  fun startupPragmasExecuteAndRemainEnabled() {
    manager.withDatabase { db ->
      executeSqlScript(db, "PRAGMA foreign_keys = ON;", "migration_setup")
      executeSqlScript(
              db,
              "/* setup */ -- timeout\nPrAgMa busy_timeout = 5000; CREATE TABLE startup_probe (id INTEGER);",
              "migration_setup",
      )
      assertEquals("1", pragma(db, "PRAGMA foreign_keys"))
      assertEquals("5000", pragma(db, "PRAGMA busy_timeout"))
      assertEquals("wal", pragma(db, "PRAGMA journal_mode").lowercase())
      assertEquals("0", pragma(db, "SELECT COUNT(*) FROM startup_probe"))
    }
    manager.closeConnection()
    manager.withDatabase { db ->
      assertEquals("1", pragma(db, "PRAGMA foreign_keys"))
      assertEquals("5000", pragma(db, "PRAGMA busy_timeout"))
    }
    manager.withExclusiveTransaction { db ->
      assertEquals("5000", pragma(db, "PRAGMA busy_timeout"))
    }
  }

  @Test
  fun sqlScriptFailureIdentifiesMigrationAndStatementWithoutEchoingSql() {
    val failure =
            try {
              manager.withDatabase { db ->
                executeSqlScript(
                        db,
                        "CREATE TABLE valid_probe (id TEXT); INVALID SENSITIVE_PROBE_SQL;",
                        "migration_6",
                )
              }
              null
            } catch (error: KhisafeDatabaseException) {
              error
            }

    assertNotNull(failure)
    assertEquals("DATABASE_SQL_SCRIPT_FAILED", failure?.code)
    assertEquals("Database script migration_6 failed at statement 2.", failure?.message)
    assertFalse(failure?.message.orEmpty().contains("SENSITIVE_PROBE_SQL"))
  }

  @Test
  fun plaintextDatabaseMigrationPreservesSchemaAndRows() {
    databaseFile.parentFile?.mkdirs()
    FrameworkSQLiteDatabase.openOrCreateDatabase(databaseFile, null).use { plaintext ->
      plaintext.execSQL("CREATE TABLE accounts (id TEXT PRIMARY KEY, balance INTEGER NOT NULL)")
      plaintext.execSQL("CREATE INDEX idx_accounts_balance ON accounts(balance)")
      plaintext.execSQL("INSERT INTO accounts(id, balance) VALUES('existing', 91325)")
      plaintext.version = 8
    }

    manager.withDatabase { encrypted ->
      assertEquals(8, encrypted.version)
      assertEquals("ok", pragma(encrypted, "PRAGMA integrity_check"))
      encrypted.rawQuery("SELECT balance FROM accounts WHERE id = 'existing'", null).use {
        assertTrue(it.moveToFirst())
        assertEquals(91325L, it.getLong(0))
      }
      encrypted.rawQuery(
              "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_accounts_balance'",
              null,
      ).use {
        assertTrue(it.moveToFirst())
        assertEquals(1, it.getInt(0))
      }
    }
    manager.closeConnection()

    assertFalse(
            databaseFile.readBytes().copyOfRange(0, 16)
                    .contentEquals("SQLite format 3\u0000".toByteArray()),
    )
    assertFalse(File(databaseFile.path + ".plaintext-backup").exists())
  }

  @Test
  fun deferredSmsQueueRecordsAreEncryptedAtRestAndLegacyRecordsUpgrade() {
    val suffix = UUID.randomUUID().toString()
    val preferenceName = "khisafe-deferred-sms-test-$suffix"
    val preferences = context.getSharedPreferences(preferenceName, android.content.Context.MODE_PRIVATE)
    val alias = "khisafe.test.deferred.$suffix"
    val persistence =
            EncryptedDeferredSmsPersistence(
                    preferences,
                    AndroidKeyStoreValueCipher(alias, "khisafe-test-deferred"),
            )
    val sensitiveRecord = "merchant=private-bank amount=237500"

    try {
      assertTrue(persistence.put("record-v1", sensitiveRecord))
      val encryptedRecord = preferences.getString("record-v1", null)
      assertNotNull(encryptedRecord)
      assertFalse(encryptedRecord!!.contains(sensitiveRecord))
      assertEquals(sensitiveRecord, persistence.get("record-v1"))

      assertTrue(preferences.edit().putString("record-legacy", sensitiveRecord).commit())
      assertEquals(sensitiveRecord, persistence.get("record-legacy"))
      assertTrue(
              preferences.getString("record-legacy", null)
                      ?.startsWith(AndroidKeyStoreValueCipher.ENVELOPE_PREFIX) == true,
      )
    } finally {
      preferences.edit().clear().commit()
      KeyStore.getInstance("AndroidKeyStore").run {
        load(null)
        deleteEntry(alias)
      }
    }
  }

  @Test
  fun ledgerFingerprintAliasValidationRejectsOrphansAndHonorsLiveAndLegacyKeys() {
    manager.withDatabase { db ->
      db.execSQL("PRAGMA foreign_keys = ON")
      db.execSQL("CREATE TABLE accounts (id TEXT PRIMARY KEY NOT NULL)")
      db.execSQL(
              """CREATE TABLE transactions (
                 id TEXT PRIMARY KEY NOT NULL,
                 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT
              )""",
      )
      db.execSQL("CREATE TABLE app_settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)")
      db.execSQL("INSERT INTO accounts(id) VALUES('acc-1')")

      // Foreign-key constraint must reject invalid account reference
      var fkRejected = false
      try {
        db.execSQL("INSERT INTO transactions(id, account_id) VALUES('tx-bad', 'missing-acc')")
      } catch (_: Exception) {
        fkRejected = true
      }
      assertTrue("Foreign key constraint must reject missing account", fkRejected)

      // Atomic rollback: failed alias write rolls back the ledger transaction insert too
      try {
        db.beginTransaction()
        db.execSQL("INSERT INTO transactions(id, account_id) VALUES('tx-rolled-back', 'acc-1')")
        db.execSQL("INSERT INTO app_settings(key, value) VALUES('k', 'v1')")
        db.execSQL("INSERT INTO app_settings(key, value) VALUES('k', 'v2')") // PK conflict
        db.setTransactionSuccessful()
      } catch (_: Exception) {
        Unit
      } finally {
        if (db.inTransaction()) db.endTransaction()
      }
      assertEquals("0", pragma(db, "SELECT COUNT(*) FROM transactions WHERE id = 'tx-rolled-back'"))

      // Live transaction + alias persisted atomically
      db.execSQL(
              "CREATE TABLE transaction_fingerprints (fingerprint TEXT NOT NULL, kind TEXT NOT NULL, transaction_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (fingerprint, kind))",
      )
      db.beginTransaction()
      try {
        db.execSQL("INSERT INTO transactions(id, account_id) VALUES('tx-live', 'acc-1')")
        db.execSQL(
                "INSERT INTO transaction_fingerprints(fingerprint, kind, transaction_id, created_at) VALUES('fp-live', 'ledger_alias', 'tx-live', '2026-01-01T00:00:00.000Z')",
        )
        db.execSQL(
                "INSERT INTO transaction_fingerprints(fingerprint, kind, transaction_id, created_at) VALUES('fp-orphan', 'ledger_alias', 'tx-deleted', '2026-01-01T00:00:00.000Z')",
        )
        db.execSQL(
                "INSERT INTO transaction_fingerprints(fingerprint, kind, transaction_id, created_at) VALUES('fp-legacy', 'sms_auto_added', 'tx-live', '2026-01-01T00:00:00.000Z')",
        )
        db.setTransactionSuccessful()
      } finally {
        if (db.inTransaction()) db.endTransaction()
      }
    }

    // Close and reopen encrypted SQLCipher DB to confirm durability
    manager.closeConnection()
    manager.withDatabase { db ->
      fun existsDuplicate(fingerprint: String): Boolean =
              db.rawQuery(
                              """SELECT 1 FROM transaction_fingerprints
                                 WHERE fingerprint = ? AND kind = 'sms_auto_added'
                                 UNION ALL
                                 SELECT 1 FROM transaction_fingerprints f
                                 WHERE f.fingerprint = ?
                                   AND f.kind = 'ledger_alias'
                                   AND EXISTS(SELECT 1 FROM transactions t WHERE t.id = f.transaction_id)
                                 LIMIT 1""",
                              arrayOf(fingerprint, fingerprint),
                      )
                      .use { it.moveToFirst() }

      assertTrue("Live alias must match", existsDuplicate("fp-live"))
      assertFalse("Orphan alias must NEVER suppress new ingestion", existsDuplicate("fp-orphan"))
      assertTrue("Legacy marker must match", existsDuplicate("fp-legacy"))
      assertFalse("Missing alias must not match", existsDuplicate("fp-missing"))

      // Deleting the referenced transaction turns its alias into a harmless orphan
      db.execSQL("DELETE FROM transactions WHERE id = 'tx-live'")
      assertFalse("Alias to deleted tx must become ignored orphan", existsDuplicate("fp-live"))
      assertEquals("ok", pragma(db, "PRAGMA integrity_check"))
    }
  }

  private fun pragma(db: SQLiteDatabase, sql: String): String =
          db.rawQuery(sql, null).use {
            assertTrue(it.moveToFirst())
            it.getString(0)
          }

  private fun deleteDatabaseFiles(file: File) {
    listOf("", "-wal", "-shm", "-journal", ".cipher-stage", ".plaintext-backup", ".cipher-failed")
            .forEach { suffix -> File(file.path + suffix).delete() }
  }

  private fun ByteArray.contains(needle: ByteArray): Boolean =
          indices.any { start ->
            start + needle.size <= size &&
                    needle.indices.all { offset -> this[start + offset] == needle[offset] }
          }
}
