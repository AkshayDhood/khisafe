package __PACKAGE__.database.module

import android.database.sqlite.SQLiteDatabaseLockedException
import android.database.sqlite.SQLiteException
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableType
import com.facebook.react.bridge.WritableMap
import __PACKAGE__.database.KhisafeDatabaseException
import __PACKAGE__.database.KhisafeDatabaseManager
import __PACKAGE__.database.bindSqlValue
import __PACKAGE__.database.cursorValue
import __PACKAGE__.database.executeSqlScript

class KhisafeSqlCipherDatabaseModule(context: ReactApplicationContext) :
        ReactContextBaseJavaModule(context) {
  private val manager = KhisafeDatabaseManager.get(context.applicationContext)

  override fun getName(): String = MODULE_NAME

  @ReactMethod
  fun openDatabase(promise: Promise) {
    resolve(manager.open(), promise, "open") { null }
  }

  @ReactMethod
  fun exec(sql: String, transactionId: String?, context: String?, promise: Promise) {
    resolve(
            manager.execute(transactionId) { db -> executeSqlScript(db, sql, safeExecContext(context)) },
            promise,
            safeExecContext(context),
    ) { null }
  }

  @ReactMethod
  fun run(sql: String, params: ReadableArray?, transactionId: String?, promise: Promise) {
    resolve(
            manager.execute(transactionId) { db ->
              val statement = db.compileStatement(sql)
              try {
                bindParameters(statement, params)
                statement.execute()
              } finally {
                statement.close()
              }
            },
            promise,
            "run",
    ) { null }
  }

  @ReactMethod
  fun get(sql: String, params: ReadableArray?, transactionId: String?, promise: Promise) {
    resolve(
            manager.execute(transactionId) { db ->
              db.rawQuery(sql, readParameters(params)).use { cursor ->
                if (!cursor.moveToFirst()) null else readRow(cursor)
              }
            },
            promise,
            "get",
    ) { it }
  }

  @ReactMethod
  fun all(sql: String, params: ReadableArray?, transactionId: String?, promise: Promise) {
    resolve(
            manager.execute(transactionId) { db ->
              db.rawQuery(sql, readParameters(params)).use { cursor ->
                Arguments.createArray().apply {
                  while (cursor.moveToNext()) pushMap(readRow(cursor))
                }
              }
            },
            promise,
            "all",
    ) { it }
  }

  @ReactMethod
  fun beginTransaction(parentTransactionId: String?, promise: Promise) {
    resolve(manager.beginTransaction(parentTransactionId), promise, "beginTransaction") { it }
  }

  @ReactMethod
  fun commitTransaction(transactionId: String, promise: Promise) {
    resolve(manager.commitTransaction(transactionId), promise, "commitTransaction") { null }
  }

  @ReactMethod
  fun rollbackTransaction(transactionId: String, promise: Promise) {
    resolve(manager.rollbackTransaction(transactionId), promise, "rollbackTransaction") { null }
  }

  @ReactMethod
  fun closeConnection(promise: Promise) {
    resolve(manager.closeConnectionAsync(), promise, "closeConnection") { null }
  }

  override fun invalidate() {
    manager.rollbackActiveTransactions()
    super.invalidate()
  }

  private fun bindParameters(
          statement: net.zetetic.database.sqlcipher.SQLiteStatement,
          params: ReadableArray?,
  ) {
    if (params == null) return
    for (index in 0 until params.size()) {
      bindSqlValue(statement, index + 1, readParameter(params, index))
    }
  }

  private fun readParameters(params: ReadableArray?): Array<String?> =
          if (params == null) emptyArray() else Array(params.size()) {
            readParameter(params, it)?.toString()
          }

  private fun readParameter(params: ReadableArray, index: Int): Any? =
          when (params.getType(index)) {
            ReadableType.Null -> null
            ReadableType.String -> params.getString(index)
            ReadableType.Number -> {
              val value = params.getDouble(index)
              if (!value.isFinite()) {
                throw IllegalArgumentException("SQL numeric parameters must be finite")
              }
              if (value % 1.0 == 0.0 && value >= MIN_SAFE_INTEGER && value <= MAX_SAFE_INTEGER) {
                value.toLong()
              } else {
                value
              }
            }
            else -> throw IllegalArgumentException("Unsupported SQL parameter type")
          }

  private fun readRow(cursor: android.database.Cursor): WritableMap =
          Arguments.createMap().apply {
            for (index in 0 until cursor.columnCount) {
              val name = cursor.getColumnName(index)
              when (val value = cursorValue(cursor, index)) {
                null -> putNull(name)
                is String -> putString(name, value)
                is Number -> putDouble(name, value.toDouble())
                is Boolean -> putBoolean(name, value)
                else -> throw IllegalStateException("Unsupported database result type")
              }
            }
          }

  private fun <T, R> resolve(
          future: java.util.concurrent.CompletableFuture<T>,
          promise: Promise,
          operation: String = "operation",
          map: (T) -> R,
  ) {
    future.whenComplete { value, failure ->
      if (failure != null) {
        reject(promise, operation, failure)
      } else {
        try {
          promise.resolve(map(value))
        } catch (_: RuntimeException) {
          promise.reject("DATABASE_BRIDGE_FAILED", "The database result could not be returned.")
        }
      }
    }
  }

  private fun reject(promise: Promise, operation: String, failure: Throwable) {
    val causes = generateSequence(failure) { it.cause }.toList()
    val databaseError = causes.filterIsInstance<KhisafeDatabaseException>().firstOrNull()
    if (databaseError != null) {
      promise.reject(databaseError.code, databaseError.message)
      return
    }

    val error = causes.last()
    if (
            causes.any {
              it is SQLiteDatabaseLockedException ||
                      it.javaClass.simpleName.contains("Busy", ignoreCase = true) ||
                      it.message.orEmpty().contains("database is locked", ignoreCase = true) ||
                      it.message.orEmpty().contains("database busy", ignoreCase = true)
            }
    ) {
      promise.reject("SQLITE_BUSY", "The database is temporarily busy.")
      return
    }
    val rawMessage = error.message.orEmpty()
    val constraintMatch = KNOWN_UNIQUE_CONSTRAINT_PATTERN.find(rawMessage)
    if (constraintMatch != null) {
      val code =
              if (constraintMatch.value.endsWith(".id", ignoreCase = true)) {
                "SQLITE_CONSTRAINT_PRIMARYKEY"
              } else {
                "SQLITE_CONSTRAINT_UNIQUE"
              }
      promise.reject(code, "UNIQUE constraint failed: ${constraintMatch.value}")
      return
    }
    val code = if (error is SQLiteException) "DATABASE_SQL_FAILED" else "DATABASE_OPERATION_FAILED"
    promise.reject(code, "The database operation failed.")
  }

  companion object {
    private const val MODULE_NAME = "KhisafeSqlCipherDatabase"
    private const val MIN_SAFE_INTEGER = -9007199254740991.0
    private const val MAX_SAFE_INTEGER = 9007199254740991.0
    private val KNOWN_UNIQUE_CONSTRAINT_PATTERN =
            Regex(
                    "(?:pending_transactions\\.(?:id|fingerprint|dedupe_key)|transactions\\.(?:source_fingerprint|dedupe_key|sms_fingerprint))",
                    RegexOption.IGNORE_CASE,
            )
  }
}

private val EXEC_CONTEXT_PATTERN = Regex("^[A-Za-z0-9_]{1,40}$")

private fun safeExecContext(context: String?): String =
        context?.takeIf { EXEC_CONTEXT_PATTERN.matches(it) } ?: "exec"

class KhisafeSqlCipherDatabasePackage : com.facebook.react.ReactPackage {
  override fun createNativeModules(
          reactContext: ReactApplicationContext,
  ): List<com.facebook.react.bridge.NativeModule> =
          listOf(KhisafeSqlCipherDatabaseModule(reactContext))

  override fun createViewManagers(
          reactContext: ReactApplicationContext,
  ): List<com.facebook.react.uimanager.ViewManager<*, com.facebook.react.uimanager.ReactShadowNode<*>>> =
          emptyList()
}
