package __PACKAGE__.database

import android.content.Context
import android.database.Cursor
import android.database.SQLException
import java.io.File
import java.nio.charset.StandardCharsets
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import net.zetetic.database.sqlcipher.SQLiteConnection
import net.zetetic.database.sqlcipher.SQLiteDatabase
import net.zetetic.database.sqlcipher.SQLiteDatabaseHook

internal class KhisafeDatabaseManager private constructor(
        context: Context,
        private val databaseName: String,
        namespace: String,
) {
  private val appContext = context.applicationContext
  private val databaseDirectory = File(appContext.filesDir, DATABASE_DIRECTORY)
  private val databaseFile = File(databaseDirectory, databaseName)
  private val stageFile = File(databaseDirectory, "$databaseName.cipher-stage")
  private val plaintextBackupFile = File(databaseDirectory, "$databaseName.plaintext-backup")
  private val failedFile = File(databaseDirectory, "$databaseName.cipher-failed")
  private val keyStore = DatabaseKeyStore(appContext, databaseName, namespace)
  private val commands = LinkedBlockingDeque<Command<*>>()
  private val deferredCommands = ArrayDeque<Command<*>>()
  private val transactionFrames = ArrayDeque<TransactionFrame>()
  private val transactionWatchdog = Executors.newSingleThreadScheduledExecutor { runnable ->
    Thread(runnable, "KhisafeDatabaseWatchdog").apply { isDaemon = true }
  }
  @Volatile private var database: SQLiteDatabase? = null

  init {
    Thread(::runCommands, "KhisafeSqlCipherDatabase").apply {
      isDaemon = true
      start()
    }
  }

  fun open(): CompletableFuture<Unit> = submit(null) { Unit }

  fun <T> execute(
          transactionId: String?,
          operation: (SQLiteDatabase) -> T,
  ): CompletableFuture<T> =
          submit(transactionId, marksTransactionFailed = true, operation = operation)

  fun beginTransaction(parentTransactionId: String?): CompletableFuture<String> =
          submit(parentTransactionId) { db ->
            val parent = transactionFrames.lastOrNull()
            if (parentTransactionId == null) {
              if (parent != null) {
                throw KhisafeDatabaseException(
                        "DATABASE_TRANSACTION_INVALID",
                        "A database transaction is already active.",
                )
              }
              db.beginTransaction()
            } else {
              if (parent?.id != parentTransactionId || parent.failed) {
                throw KhisafeDatabaseException(
                        "DATABASE_TRANSACTION_INVALID",
                        "The parent database transaction is not active.",
                )
              }
              db.execSQL("SAVEPOINT ${savepointName(parentTransactionId)}")
            }

            val id = UUID.randomUUID().toString()
            val frame = TransactionFrame(id, parentTransactionId)
            transactionFrames.addLast(frame)
            frame.watchdog =
                    transactionWatchdog.schedule(
                            { abortTransaction(id) },
                            TRANSACTION_TIMEOUT_MINUTES,
                            TimeUnit.MINUTES,
                    )
            id
          }

  fun commitTransaction(transactionId: String): CompletableFuture<Unit> =
          submit(transactionId) { db ->
            val frame = requireTopTransaction(transactionId)
            if (frame.failed) {
              rollbackTopTransaction(db, frame)
              throw KhisafeDatabaseException(
                      "DATABASE_TRANSACTION_FAILED",
                      "A failed database transaction was rolled back.",
              )
            }
            try {
              if (frame.parentId == null) {
                db.setTransactionSuccessful()
                db.endTransaction()
              } else {
                db.execSQL("RELEASE SAVEPOINT ${savepointName(frame.parentId)}")
              }
              popTransaction(frame)
            } catch (error: Exception) {
              rollbackTopTransaction(db, frame)
              throw error
            }
          }

  fun rollbackTransaction(transactionId: String): CompletableFuture<Unit> =
          submit(transactionId) { db ->
            rollbackTopTransaction(db, requireTopTransaction(transactionId))
          }

  fun rollbackActiveTransactions() {
    commands.offer(
            Command(
                    transactionId = null,
                    bypassTransactionGate = true,
                    marksTransactionFailed = false,
                    action = { db ->
                      while (transactionFrames.isNotEmpty()) {
                        rollbackTopTransaction(db, transactionFrames.last())
                      }
                    },
                    future = CompletableFuture(),
            ),
    )
  }

  fun <T> withDatabase(operation: (SQLiteDatabase) -> T): T =
          await(submit(null, operation = operation))

  fun <T> withExclusiveTransaction(operation: (SQLiteDatabase) -> T): T =
          await(
                  submit(null) { db ->
                    db.beginTransaction()
                    try {
                      val result = operation(db)
                      db.setTransactionSuccessful()
                      db.endTransaction()
                      result
                    } catch (error: Exception) {
                      rollbackSqlTransaction(db)
                      throw error
                    }
                  },
          )

  fun rotateDatabaseKey(): Unit = await(rotateDatabaseKeyAsync())

  fun rotateDatabaseKeyAsync(): CompletableFuture<Unit> =
          submit(null) { db ->
            if (transactionFrames.isNotEmpty()) {
              throw KhisafeDatabaseException(
                      "DATABASE_TRANSACTION_ACTIVE",
                      "The database key cannot be rotated during a transaction.",
              )
            }
            rotateDatabaseKey(db)
          }

  fun closeConnection(): Unit = await(closeConnectionAsync())

  fun closeConnectionAsync(): CompletableFuture<Unit> {
    if (database == null) return CompletableFuture.completedFuture(Unit)
    return submit(null) {
      database?.close()
      database = null
    }
  }

  private fun <T> submit(
          transactionId: String?,
          marksTransactionFailed: Boolean = false,
          operation: (SQLiteDatabase) -> T,
  ): CompletableFuture<T> {
    val future = CompletableFuture<T>()
    commands.offer(
            Command(
                    transactionId,
                    bypassTransactionGate = false,
                    marksTransactionFailed,
                    operation,
                    future,
            ),
    )
    return future
  }

  private fun runCommands() {
    while (!Thread.currentThread().isInterrupted) {
      val command =
              try {
                commands.take()
              } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return
              }
      if (!command.bypassTransactionGate && mustDefer(command)) {
        continue
      }

      executeCommand(command)
      if (transactionFrames.isEmpty()) releaseDeferredCommands()
    }
  }

  private fun mustDefer(command: Command<*>): Boolean {
    val activeId = transactionFrames.lastOrNull()?.id
    if (activeId == null) {
      if (command.transactionId != null) {
        command.future.completeExceptionally(invalidTransaction())
        return true
      }
      return false
    }
    if (command.transactionId == activeId) return false
    if (command.transactionId == null) {
      deferredCommands.addLast(command)
    } else {
      command.future.completeExceptionally(invalidTransaction())
    }
    return true
  }

  private fun executeCommand(command: Command<*>) {
    executeTyped(command)
  }

  private fun <T> executeTyped(command: Command<T>) {
    try {
      command.future.complete(command.action(ensureDatabaseOpen()))
    } catch (error: Throwable) {
      if (command.marksTransactionFailed) {
        transactionFrames.lastOrNull()
                ?.takeIf { it.id == command.transactionId }
                ?.failed = true
      }
      command.future.completeExceptionally(error)
    }
  }

  private fun releaseDeferredCommands() {
    while (deferredCommands.isNotEmpty()) {
      commands.offerFirst(deferredCommands.removeLast())
    }
  }

  private fun ensureDatabaseOpen(): SQLiteDatabase {
    database?.takeIf { it.isOpen }?.let { return it }
    SqlCipherRuntime.load()
    if (!databaseDirectory.exists() && !databaseDirectory.mkdirs()) {
      throw KhisafeDatabaseException(
              "DATABASE_STORAGE_FAILED",
              "The encrypted database directory could not be created.",
      )
    }
    recoverInterruptedMigration()

    val hasMain = databaseFile.exists()
    val plaintext = hasMain && hasPlaintextHeader(databaseFile)
    val hasDatabaseArtifacts = hasMain || hasSidecars(databaseFile)
    if (!hasMain && hasDatabaseArtifacts) {
      throw KhisafeDatabaseException(
              "DATABASE_FILE_MISSING",
              "The database file is missing while database sidecars remain.",
      )
    }
    if (!hasMain && keyStore.isInitialized()) {
      throw KhisafeDatabaseException(
              "DATABASE_FILE_MISSING",
              "The initialized encrypted database is missing.",
      )
    }

    val material = keyStore.loadOrCreate(allowCreate = !hasMain || plaintext)
    try {
      if (plaintext) {
        if (keyStore.isInitialized()) {
          throw KhisafeDatabaseException(
                  "DATABASE_FORMAT_INVALID",
                  "An initialized encrypted database unexpectedly appears to be plaintext.",
          )
        }
        migratePlaintextDatabase(material.bytes)
      }

      val openDatabase =
              if (databaseFile.exists()) openEncryptedDatabaseWithRecovery(material.bytes)
              else createEncryptedDatabase(material.bytes)
      try {
        keyStore.markInitialized()
        database = openDatabase
        cleanupMigrationArtifacts()
        return openDatabase
      } catch (error: Exception) {
        openDatabase.close()
        database = null
        throw error
      }
    } finally {
      material.bytes.fill(0)
    }
  }

  private fun createEncryptedDatabase(key: ByteArray): SQLiteDatabase {
    if (hasSidecars(databaseFile)) {
      throw KhisafeDatabaseException(
              "DATABASE_FILE_MISSING",
              "Database sidecars exist without a database file.",
      )
    }
    val created =
            SQLiteDatabase.openDatabase(
                    databaseFile.absolutePath,
                    key,
                    null,
                    SQLiteDatabase.OPEN_READWRITE or
                            SQLiteDatabase.CREATE_IF_NECESSARY or
                            SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING,
                    null,
                    DATABASE_HOOK,
            )
    try {
      configureDatabase(created)
      verifyQuickCheck(created)
      return created
    } catch (error: Exception) {
      created.close()
      throw error
    }
  }

  private fun openEncryptedDatabaseWithRecovery(key: ByteArray): SQLiteDatabase {
    val rotation = keyStore.rotation()
    if (rotation != null) {
      val newMaterial = keyStore.loadVersion(rotation.newVersion)
      try {
        val newDatabase = tryOpenEncryptedDatabase(databaseFile, newMaterial.bytes)
        if (newDatabase != null) {
          try {
            keyStore.completeRotation(rotation)
          } catch (error: Exception) {
            newDatabase.close()
            throw error
          }
          return newDatabase
        }
      } finally {
        newMaterial.bytes.fill(0)
      }

      val oldMaterial = keyStore.loadVersion(rotation.oldVersion)
      try {
        val oldDatabase = tryOpenEncryptedDatabase(databaseFile, oldMaterial.bytes)
                ?: throw KhisafeDatabaseException(
                        "DATABASE_KEY_CORRUPT",
                        "The database could not be opened with either rotation key.",
                )
        keyStore.abortRotation(rotation)
        return oldDatabase
      } finally {
        oldMaterial.bytes.fill(0)
      }
    }

    return tryOpenEncryptedDatabase(databaseFile, key)
            ?: throw KhisafeDatabaseException(
                    "DATABASE_OPEN_FAILED",
                    "The encrypted database could not be opened.",
            )
  }

  private fun migratePlaintextDatabase(key: ByteArray) {
    if (!databaseFile.isFile || databaseFile.length() == 0L) {
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_SOURCE_INVALID",
              "The existing plaintext database is empty or unavailable.",
      )
    }
    val sourceBytes =
            listOf("", "-wal", "-shm", "-journal")
                    .sumOf { suffix -> File(databaseFile.path + suffix).length() }
    val requiredSpace =
            sourceBytes.coerceAtMost(Long.MAX_VALUE / MINIMUM_MIGRATION_SPACE_MULTIPLIER) *
                    MINIMUM_MIGRATION_SPACE_MULTIPLIER
    if (databaseDirectory.usableSpace < requiredSpace) {
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_NO_SPACE",
              "There is not enough free space to safely encrypt the existing database.",
      )
    }
    if (stageFile.exists()) deleteDatabaseFiles(stageFile)
    if (!stageFile.createNewFile()) {
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_STAGE_FAILED",
              "The encrypted database staging file could not be created.",
      )
    }

    val source = openPlaintextDatabase(databaseFile)
    val sourceSchema: List<SchemaObject>
    val sourceCounts: Map<String, Long>
    val sourceForeignKeyViolations: List<String>
    val userVersion: Int
    val applicationId: Int
    try {
      configureDatabase(source)
      checkpointWal(source)
      verifyIntegrity(source)
      sourceSchema = readSchema(source)
      sourceCounts = readRowCounts(source, sourceSchema)
      sourceForeignKeyViolations = readForeignKeyViolations(source)
      userVersion = source.version
      applicationId = pragmaInt(source, "PRAGMA application_id")

      val encryptedPath = escapeSqlLiteral(stageFile.absolutePath)
      val passphrase = String(key, StandardCharsets.US_ASCII)
      source.execSQL(
              "ATTACH DATABASE '$encryptedPath' AS encrypted KEY '$passphrase'",
      )
      try {
        val exportResult =
                source.rawQuery("SELECT sqlcipher_export('encrypted')", null).use { cursor ->
                  if (!cursor.moveToFirst()) {
                    throw KhisafeDatabaseException(
                            "DATABASE_MIGRATION_FAILED",
                            "The encrypted database export did not complete.",
                    )
                  }
                  cursor.getInt(0)
                }
        if (exportResult != 0) {
          throw KhisafeDatabaseException(
                  "DATABASE_MIGRATION_FAILED",
                  "The encrypted database export did not complete.",
          )
        }
      } finally {
        source.execSQL("DETACH DATABASE encrypted")
      }
    } catch (error: KhisafeDatabaseException) {
      throw error
    } catch (error: Exception) {
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_FAILED",
              "The existing database could not be encrypted.",
              error,
      )
    } finally {
      source.close()
    }

    val staged =
            try {
              SQLiteDatabase.openDatabase(
                      stageFile.path,
                      key,
                      null,
                      SQLiteDatabase.OPEN_READWRITE or
                              SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING,
                      null,
                      DATABASE_HOOK,
              )
            } catch (error: Exception) {
              throw KhisafeDatabaseException(
                      "DATABASE_MIGRATION_FAILED",
                      "The encrypted database export could not be reopened.",
                      error,
              )
            }
    try {
      configureDatabase(staged)
      staged.version = userVersion
      staged.execSQL("PRAGMA application_id = $applicationId")
      verifyIntegrity(staged)
      if (
              readSchema(staged) != sourceSchema ||
                      readRowCounts(staged, sourceSchema) != sourceCounts ||
                      readForeignKeyViolations(staged) != sourceForeignKeyViolations
      ) {
        throw KhisafeDatabaseException(
                "DATABASE_MIGRATION_VERIFY_FAILED",
                "The encrypted database did not preserve the existing schema and records.",
        )
      }
      checkpointWal(staged)
    } catch (error: KhisafeDatabaseException) {
      throw error
    } catch (error: Exception) {
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_VERIFY_FAILED",
              "The encrypted database failed verification.",
              error,
      )
    } finally {
      staged.close()
    }

    deleteSidecars(databaseFile)
    if (!databaseFile.renameTo(plaintextBackupFile)) {
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_FAILED",
              "The plaintext database could not be preserved for rollback.",
      )
    }
    if (!stageFile.renameTo(databaseFile)) {
      if (!plaintextBackupFile.renameTo(databaseFile)) {
        throw KhisafeDatabaseException(
                "DATABASE_MIGRATION_RECOVERY_REQUIRED",
                "The database migration was interrupted; the preserved database needs recovery.",
        )
      }
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_FAILED",
              "The encrypted database could not be installed.",
      )
    }

    val finalDatabase = tryOpenEncryptedDatabase(databaseFile, key)
    if (finalDatabase == null) {
      restorePlaintextBackup()
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_VERIFY_FAILED",
              "The installed encrypted database could not be reopened.",
      )
    }
    val verificationFailure =
            try {
              verifyIntegrity(finalDatabase)
              null
            } catch (error: Exception) {
              error
            } finally {
              finalDatabase.close()
            }
    if (verificationFailure != null) {
      restorePlaintextBackup()
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_VERIFY_FAILED",
              "The installed encrypted database failed its final integrity check.",
              verificationFailure,
      )
    }
  }

  private fun recoverInterruptedMigration() {
    if (plaintextBackupFile.exists()) {
      if (databaseFile.exists()) {
        if (hasPlaintextHeader(databaseFile)) {
          throw KhisafeDatabaseException(
                  "DATABASE_MIGRATION_RECOVERY_REQUIRED",
                  "Multiple plaintext database copies require recovery.",
          )
        }
        val material = keyStore.loadOrCreate(allowCreate = false)
        val valid =
                try {
                  isEncryptedDatabaseUsable(databaseFile, material.bytes)
                } finally {
                  material.bytes.fill(0)
                }
        if (valid) {
          return
        }
        if (failedFile.exists()) deleteDatabaseFiles(failedFile)
        if (!databaseFile.renameTo(failedFile)) {
          throw KhisafeDatabaseException(
                  "DATABASE_MIGRATION_RECOVERY_REQUIRED",
                  "The incomplete encrypted database could not be preserved.",
          )
        }
      }

      if (stageFile.exists()) {
        val material = keyStore.loadOrCreate(allowCreate = false)
        val valid =
                try {
                  isEncryptedDatabaseUsable(stageFile, material.bytes)
                } finally {
                  material.bytes.fill(0)
                }
        if (valid && stageFile.renameTo(databaseFile)) {
          return
        }
        deleteDatabaseFiles(stageFile)
      }
      if (!plaintextBackupFile.renameTo(databaseFile)) {
        throw KhisafeDatabaseException(
                "DATABASE_MIGRATION_RECOVERY_REQUIRED",
                "The preserved plaintext database could not be restored.",
        )
      }
    } else if (stageFile.exists()) {
      if (databaseFile.exists() && hasPlaintextHeader(databaseFile)) {
        deleteDatabaseFiles(stageFile)
      } else if (!databaseFile.exists()) {
        throw KhisafeDatabaseException(
                "DATABASE_MIGRATION_RECOVERY_REQUIRED",
                "An incomplete encrypted migration has no recoverable source database.",
        )
      }
    }
  }

  private fun tryOpenEncryptedDatabase(file: File, key: ByteArray): SQLiteDatabase? {
    if (!file.isFile) return null
    var opened: SQLiteDatabase? = null
    return try {
      opened =
              SQLiteDatabase.openDatabase(
                      file.path,
                      key,
                      null,
                      SQLiteDatabase.OPEN_READWRITE or
                              SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING,
                      null,
                      DATABASE_HOOK,
              )
      configureDatabase(opened)
      verifyQuickCheck(opened)
      opened
    } catch (_: Exception) {
      opened?.close()
      null
    }
  }

  private fun isEncryptedDatabaseUsable(file: File, key: ByteArray): Boolean {
    val opened = tryOpenEncryptedDatabase(file, key) ?: return false
    return try {
      verifyIntegrity(opened)
      true
    } catch (_: Exception) {
      false
    } finally {
      opened.close()
    }
  }

  private fun restorePlaintextBackup() {
    if (failedFile.exists()) deleteDatabaseFiles(failedFile)
    if (!databaseFile.renameTo(failedFile) || !plaintextBackupFile.renameTo(databaseFile)) {
      throw KhisafeDatabaseException(
              "DATABASE_MIGRATION_RECOVERY_REQUIRED",
              "The encrypted database could not be rolled back to the preserved plaintext copy.",
      )
    }
  }

  private fun openPlaintextDatabase(file: File): SQLiteDatabase =
          try {
            SQLiteDatabase.openDatabase(
                    file.path,
                    ByteArray(0),
                    null,
                    SQLiteDatabase.OPEN_READWRITE or
                            SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING,
                    null,
                    DATABASE_HOOK,
            )
          } catch (error: Exception) {
            throw KhisafeDatabaseException(
                    "DATABASE_MIGRATION_SOURCE_INVALID",
                    "The existing database could not be opened for safe migration.",
                    error,
            )
          }

  private fun configureDatabase(db: SQLiteDatabase) {
    db.setForeignKeyConstraintsEnabled(true)
    val journalMode = pragmaString(db, "PRAGMA journal_mode").lowercase()
    if (journalMode != "wal") {
      throw KhisafeDatabaseException(
              "DATABASE_WAL_UNAVAILABLE",
              "The encrypted database is not using write-ahead logging.",
      )
    }
  }

  private fun verifyQuickCheck(db: SQLiteDatabase) {
    db.rawQuery("SELECT COUNT(*) FROM sqlite_master", null).use { cursor ->
      if (!cursor.moveToFirst()) throw SQLException("Database schema is unavailable")
    }
  }

  private fun verifyIntegrity(db: SQLiteDatabase) {
    val result = pragmaString(db, "PRAGMA integrity_check")
    if (result != "ok") {
      throw KhisafeDatabaseException(
              "DATABASE_INTEGRITY_FAILED",
              "The database integrity check failed.",
      )
    }
  }

  private fun checkpointWal(db: SQLiteDatabase) {
    db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { cursor ->
      if (!cursor.moveToFirst() || cursor.getInt(0) != 0) {
        throw KhisafeDatabaseException(
                "DATABASE_CHECKPOINT_FAILED",
                "The database write-ahead log could not be checkpointed.",
        )
      }
    }
  }

  private fun readSchema(db: SQLiteDatabase): List<SchemaObject> =
          db.rawQuery(
                          """
            SELECT type, name, tbl_name, COALESCE(sql, '')
            FROM sqlite_master
            WHERE name NOT LIKE 'sqlite_%'
            ORDER BY type, name
            """.trimIndent(),
                          null,
                  )
                  .use { cursor ->
                    buildList {
                      while (cursor.moveToNext()) {
                        add(
                                SchemaObject(
                                        cursor.getString(0),
                                        cursor.getString(1),
                                        cursor.getString(2),
                                        cursor.getString(3),
                                ),
                        )
                      }
                    }
                  }

  private fun readRowCounts(
          db: SQLiteDatabase,
          schema: List<SchemaObject>,
  ): Map<String, Long> =
          schema.filter { it.type == "table" }.associate { table ->
            val quotedName = "\"${table.name.replace("\"", "\"\"")}\""
            val count =
                    db.rawQuery("SELECT COUNT(*) FROM $quotedName", null).use { cursor ->
                      check(cursor.moveToFirst())
                      cursor.getLong(0)
                    }
            table.name to count
          }

  private fun readForeignKeyViolations(db: SQLiteDatabase): List<String> =
                    db.rawQuery("PRAGMA foreign_key_check", null).use { cursor ->
                      buildList {
                        while (cursor.moveToNext()) {
                          add(
                                  listOf(
                                                  cursor.getString(0),
                                                  if (cursor.isNull(1)) "" else cursor.getString(1),
                                                  cursor.getString(2),
                                                  cursor.getString(3),
                                          )
                                          .joinToString("|"),
                          )
                        }
                      }
                    }

  private fun rotateDatabaseKey(db: SQLiteDatabase) {
    val current = keyStore.loadOrCreate(allowCreate = false)
    var next: DatabaseKeyMaterial? = null
    try {
      next = keyStore.createNextVersion(current.version)
      val rotation = DatabaseKeyRotation(current.version, next.version)
      keyStore.beginRotation(rotation)
      db.changePassword(next.bytes)
      verifyIntegrity(db)
      keyStore.completeRotation(rotation)
    } catch (error: Exception) {
      database?.close()
      database = null
      throw if (error is KhisafeDatabaseException) {
        error
      } else {
        KhisafeDatabaseException(
                "DATABASE_KEY_ROTATION_FAILED",
                "The database encryption key could not be rotated.",
                error,
        )
      }
    } finally {
      current.bytes.fill(0)
      next?.bytes?.fill(0)
    }
  }

  private fun rollbackTopTransaction(db: SQLiteDatabase, frame: TransactionFrame) {
    if (transactionFrames.lastOrNull()?.id != frame.id) {
      throw invalidTransaction()
    }
    try {
      if (frame.parentId == null) {
        rollbackSqlTransaction(db)
      } else {
        val savepoint = savepointName(frame.parentId)
        db.execSQL("ROLLBACK TO SAVEPOINT $savepoint")
        db.execSQL("RELEASE SAVEPOINT $savepoint")
      }
    } finally {
      popTransaction(frame)
    }
  }

  private fun rollbackSqlTransaction(db: SQLiteDatabase) {
    if (db.inTransaction()) db.endTransaction()
  }

  private fun requireTopTransaction(id: String): TransactionFrame =
          transactionFrames.lastOrNull()?.takeIf { it.id == id } ?: throw invalidTransaction()

  private fun popTransaction(frame: TransactionFrame) {
    check(transactionFrames.removeLast() === frame)
    frame.watchdog?.cancel(false)
  }

  private fun abortTransaction(id: String) {
    commands.offer(
            Command(
                    transactionId = null,
                    bypassTransactionGate = true,
                    marksTransactionFailed = false,
                    action = { db ->
                      if (transactionFrames.any { it.id == id }) {
                        while (transactionFrames.isNotEmpty()) {
                          val frame = transactionFrames.last()
                          rollbackTopTransaction(db, frame)
                          if (frame.id == id) break
                        }
                      }
                    },
                    future = CompletableFuture(),
            ),
    )
  }

  private fun hasSidecars(file: File): Boolean =
          listOf("-wal", "-shm", "-journal").any { File(file.path + it).exists() }

  private fun deleteSidecars(file: File) {
    listOf("-wal", "-shm", "-journal").forEach { suffix ->
      val sidecar = File(file.path + suffix)
      if (sidecar.exists() && !sidecar.delete()) {
        throw KhisafeDatabaseException(
                "DATABASE_MIGRATION_FAILED",
                "The old database sidecars could not be checkpointed and removed.",
        )
      }
    }
  }

  private fun cleanupMigrationArtifacts() {
    listOf(plaintextBackupFile, stageFile, failedFile).forEach(::deleteDatabaseFiles)
  }

  private fun deleteDatabaseFiles(file: File) {
    listOf("", "-wal", "-shm", "-journal").forEach { suffix ->
      val artifact = File(file.path + suffix)
      if (artifact.exists() && !artifact.delete()) {
        throw KhisafeDatabaseException(
                "DATABASE_CLEANUP_FAILED",
                "A verified obsolete database file could not be removed.",
        )
      }
    }
  }

  private fun hasPlaintextHeader(file: File): Boolean {
    if (!file.isFile || file.length() < SQLITE_HEADER.size) return false
    return try {
      file.inputStream().use { input ->
        val header = ByteArray(SQLITE_HEADER.size)
        input.read(header) == header.size && header.contentEquals(SQLITE_HEADER)
      }
    } catch (error: Exception) {
      throw KhisafeDatabaseException(
              "DATABASE_FILE_READ_FAILED",
              "The database file format could not be inspected.",
              error,
      )
    }
  }

  private fun pragmaString(db: SQLiteDatabase, sql: String): String =
          db.rawQuery(sql, null).use { cursor ->
            if (!cursor.moveToFirst()) throw SQLException("Database pragma returned no result")
            cursor.getString(0)
          }

  private fun pragmaInt(db: SQLiteDatabase, sql: String): Int =
          db.rawQuery(sql, null).use { cursor ->
            if (!cursor.moveToFirst()) throw SQLException("Database pragma returned no result")
            cursor.getInt(0)
          }

  private fun savepointName(id: String): String = "khisafe_${id.replace("-", "")}"

  private fun invalidTransaction() =
          KhisafeDatabaseException(
                  "DATABASE_TRANSACTION_INVALID",
                  "The database transaction is no longer active.",
          )

  private fun <T> await(future: CompletableFuture<T>): T =
          try {
            future.get()
          } catch (error: java.util.concurrent.ExecutionException) {
            val cause = error.cause ?: error
            throw cause
          } catch (error: InterruptedException) {
            Thread.currentThread().interrupt()
            throw KhisafeDatabaseException(
                    "DATABASE_OPERATION_INTERRUPTED",
                    "The database operation was interrupted.",
                    error,
            )
          }

  private data class SchemaObject(
          val type: String,
          val name: String,
          val table: String,
          val sql: String,
  )

  private class TransactionFrame(
          val id: String,
          val parentId: String?,
          var failed: Boolean = false,
          var watchdog: ScheduledFuture<*>? = null,
  )

  private class Command<T>(
          val transactionId: String?,
          val bypassTransactionGate: Boolean,
          val marksTransactionFailed: Boolean,
          val action: (SQLiteDatabase) -> T,
          val future: CompletableFuture<T>,
  )

  companion object {
    private const val DATABASE_DIRECTORY = "SQLite"
    private const val BUSY_TIMEOUT_MS = 5000
    private val DATABASE_HOOK = object : SQLiteDatabaseHook {
      override fun preKey(connection: SQLiteConnection) = Unit

      override fun postKey(connection: SQLiteConnection) {
        val timeout = connection.executeForLong("PRAGMA busy_timeout = $BUSY_TIMEOUT_MS", null, null)
        if (timeout != BUSY_TIMEOUT_MS.toLong()) {
          throw SQLException("The database busy timeout could not be configured.")
        }
      }
    }
    private const val MINIMUM_MIGRATION_SPACE_MULTIPLIER = 3
    private const val TRANSACTION_TIMEOUT_MINUTES = 5L
    private val SQLITE_HEADER = "SQLite format 3\u0000".toByteArray(StandardCharsets.US_ASCII)
    @Volatile private var instance: KhisafeDatabaseManager? = null

    fun get(context: Context): KhisafeDatabaseManager =
            instance ?: synchronized(this) {
              instance
                      ?: KhisafeDatabaseManager(context, DATABASE_NAME, context.packageName).also {
                        instance = it
                      }
            }

    internal fun forTesting(context: Context, databaseName: String, namespace: String) =
            KhisafeDatabaseManager(context, databaseName, namespace)

    private const val DATABASE_NAME = "khisafe.db"
  }
}

internal object SqlCipherRuntime {
  @Volatile private var loaded = false

  @Synchronized
  fun load() {
    if (!loaded) {
      System.loadLibrary("sqlcipher")
      loaded = true
    }
  }
}

internal fun bindSqlValue(statement: net.zetetic.database.sqlcipher.SQLiteStatement, index: Int, value: Any?) {
  when (value) {
    null -> statement.bindNull(index)
    is String -> statement.bindString(index, value)
    is ByteArray -> statement.bindBlob(index, value)
    is Int -> statement.bindLong(index, value.toLong())
    is Long -> statement.bindLong(index, value)
    is Double -> statement.bindDouble(index, value)
    is Float -> statement.bindDouble(index, value.toDouble())
    is Boolean -> statement.bindLong(index, if (value) 1 else 0)
    else -> throw IllegalArgumentException("Unsupported SQL value type")
  }
}

internal fun cursorValue(cursor: Cursor, index: Int): Any? =
        when (cursor.getType(index)) {
          Cursor.FIELD_TYPE_NULL -> null
          Cursor.FIELD_TYPE_INTEGER -> cursor.getLong(index).toDouble()
          Cursor.FIELD_TYPE_FLOAT -> cursor.getDouble(index)
          Cursor.FIELD_TYPE_BLOB -> android.util.Base64.encodeToString(cursor.getBlob(index), android.util.Base64.NO_WRAP)
          else -> cursor.getString(index)
        }

internal fun escapeSqlLiteral(value: String): String = value.replace("'", "''")

private val PRAGMA_STATEMENT =
        Regex("""^(?:\s|--[^\r\n]*(?:\r?\n|$)|/\*[\s\S]*?\*/)*PRAGMA\b""", RegexOption.IGNORE_CASE)

internal fun executeSqlScript(db: SQLiteDatabase, sql: String, context: String = "exec") {
  splitSqlScript(sql).forEachIndexed { index, statement ->
    try {
      if (PRAGMA_STATEMENT.containsMatchIn(statement)) {
        db.rawQuery(statement, null).use { it.moveToFirst() }
      } else {
        db.execSQL(statement)
      }
    } catch (error: SQLException) {
      throw KhisafeDatabaseException(
              "DATABASE_SQL_SCRIPT_FAILED",
              "Database script $context failed at statement ${index + 1}.",
              error,
      )
    }
  }
}

private fun splitSqlScript(sql: String): List<String> {
  val statements = mutableListOf<String>()
  val statement = StringBuilder()
  var quote: Char? = null
  var inLineComment = false
  var inBlockComment = false
  var index = 0

  while (index < sql.length) {
    val character = sql[index]
    val next = sql.getOrNull(index + 1)

    if (inLineComment) {
      statement.append(character)
      if (character == '\n') inLineComment = false
      index++
      continue
    }
    if (inBlockComment) {
      statement.append(character)
      if (character == '*' && next == '/') {
        statement.append(next)
        inBlockComment = false
        index += 2
      } else {
        index++
      }
      continue
    }
    if (quote != null) {
      statement.append(character)
      if (character == quote) {
        if (next == quote && quote != ']') {
          statement.append(next)
          index += 2
          continue
        }
        quote = null
      } else if (quote == ']' && character == ']') {
        quote = null
      }
      index++
      continue
    }

    when {
      character == '-' && next == '-' -> {
        statement.append(character).append(next)
        inLineComment = true
        index += 2
      }
      character == '/' && next == '*' -> {
        statement.append(character).append(next)
        inBlockComment = true
        index += 2
      }
      character == '\'' || character == '"' || character == '`' -> {
        quote = character
        statement.append(character)
        index++
      }
      character == '[' -> {
        quote = ']'
        statement.append(character)
        index++
      }
      character == ';' -> {
        if (statement.isNotBlank()) statements += statement.toString().trim()
        statement.setLength(0)
        index++
      }
      else -> {
        statement.append(character)
        index++
      }
    }
  }
  if (statement.isNotBlank()) statements += statement.toString().trim()
  return statements
}