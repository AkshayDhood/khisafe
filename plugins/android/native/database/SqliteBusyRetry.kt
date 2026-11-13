package __PACKAGE__.database

import android.database.sqlite.SQLiteDatabaseLockedException
import android.database.sqlite.SQLiteException

private const val SQLITE_BUSY_RETRY_LIMIT = 1
private const val SQLITE_BUSY_RETRY_DELAY_MS = 100L

internal fun <T> withSqliteBusyRetry(
        canRetry: () -> Boolean = { true },
        operation: () -> T,
): T {
  var retryCount = 0
  while (true) {
    try {
      return operation()
    } catch (error: SQLiteException) {
      val message = error.message.orEmpty()
      val isBusy =
              error is SQLiteDatabaseLockedException ||
                      error.javaClass.simpleName == "SQLiteBusyException" ||
                      message.contains("database is locked", ignoreCase = true) ||
                      message.contains("database busy", ignoreCase = true)
      if (!isBusy || retryCount >= SQLITE_BUSY_RETRY_LIMIT || !canRetry()) throw error

      retryCount += 1
      try {
        Thread.sleep(SQLITE_BUSY_RETRY_DELAY_MS)
      } catch (interrupted: InterruptedException) {
        Thread.currentThread().interrupt()
        throw SQLiteException("SQLite busy retry interrupted", interrupted)
      }
    }
  }
}
