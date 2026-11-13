package __PACKAGE__.sms.receiver

import android.content.Context
import android.content.SharedPreferences
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import __PACKAGE__.sms.processing.DeferredSmsPersistence
import __PACKAGE__.sms.processing.DeferredSmsQueue

internal object SmsDatabaseReadiness {
  private const val REQUIRED_SCHEMA_VERSION = __SCHEMA_VERSION__
  private const val PREFERENCES_NAME = "paisa_sms_runtime"
  private const val READY_SCHEMA_VERSION_KEY = "ready_schema_version"
  private const val SMS_DETECTION_ENABLED_KEY = "sms_detection_enabled"

  fun markNotReady(context: Context): Boolean =
          preferences(context).edit().remove(READY_SCHEMA_VERSION_KEY).commit()

  fun markReady(context: Context, schemaVersion: Int, smsDetectionEnabled: Boolean): Boolean {
    require(schemaVersion == REQUIRED_SCHEMA_VERSION) {
      "The native SMS schema version does not match the application"
    }
    return preferences(context)
            .edit()
            .putInt(READY_SCHEMA_VERSION_KEY, schemaVersion)
            .putBoolean(SMS_DETECTION_ENABLED_KEY, smsDetectionEnabled)
            .commit()
  }

  fun setSmsDetectionEnabled(context: Context, enabled: Boolean): Boolean =
          preferences(context).edit().putBoolean(SMS_DETECTION_ENABLED_KEY, enabled).commit()

  fun isSmsDetectionEnabled(context: Context, databaseValue: Boolean?): Boolean {
    if (databaseValue != null) return databaseValue
    val preferences = preferences(context)
    return preferences.contains(SMS_DETECTION_ENABLED_KEY) &&
            preferences.getBoolean(SMS_DETECTION_ENABLED_KEY, false)
  }

  fun isReady(context: Context, db: SQLiteDatabase): Boolean {
    val readyVersion = preferences(context).getInt(READY_SCHEMA_VERSION_KEY, 0)
    if (readyVersion != REQUIRED_SCHEMA_VERSION) return false
    val actualVersion =
            try {
              db.rawQuery("SELECT MAX(version) FROM schema_migrations", null).use { cursor ->
                if (!cursor.moveToFirst() || cursor.isNull(0)) null else cursor.getInt(0)
              }
            } catch (_: SQLiteException) {
              null
            }
    return isSchemaVersionReady(REQUIRED_SCHEMA_VERSION, readyVersion, actualVersion)
  }

  internal fun isSchemaVersionReady(
          requiredVersion: Int,
          readyVersion: Int,
          actualVersion: Int?,
  ): Boolean =
          requiredVersion > 0 &&
                  readyVersion == requiredVersion &&
                  actualVersion == requiredVersion

  internal fun deferredQueue(context: Context): DeferredSmsQueue =
          DeferredSmsQueue(
                  SharedPreferencesDeferredSmsPersistence(
                          preferences(context),
                  ),
          )

  fun clearDeferredSms(context: Context): Boolean = deferredQueue(context).clear()

  private fun preferences(context: Context): SharedPreferences =
          context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
}

private class SharedPreferencesDeferredSmsPersistence(
        private val preferences: SharedPreferences,
) : DeferredSmsPersistence {
  override fun get(key: String): String? = preferences.getString(key, null)

  override fun put(key: String, value: String): Boolean =
          preferences.edit().putString(key, value).commit()

  override fun remove(key: String): Boolean = preferences.edit().remove(key).commit()

  override fun keys(prefix: String): List<String> =
          preferences.all.keys.filter { it.startsWith(prefix) }
}
