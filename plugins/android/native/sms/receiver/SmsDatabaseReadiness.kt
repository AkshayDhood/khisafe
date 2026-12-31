package __PACKAGE__.sms.receiver

import android.content.Context
import android.content.SharedPreferences
import android.database.sqlite.SQLiteException
import __PACKAGE__.database.AndroidKeyStoreValueCipher
import __PACKAGE__.database.KhisafeDatabaseException
import __PACKAGE__.sms.processing.DeferredSmsPersistence
import __PACKAGE__.sms.processing.DeferredSmsPersistenceException
import __PACKAGE__.sms.processing.DeferredSmsQueue
import java.security.GeneralSecurityException
import javax.crypto.AEADBadTagException
import net.zetetic.database.sqlcipher.SQLiteDatabase

internal object SmsDatabaseReadiness {
  private const val REQUIRED_SCHEMA_VERSION = __SCHEMA_VERSION__
  private const val PREFERENCES_NAME = "khisafe_sms_runtime"
  private const val READY_SCHEMA_VERSION_KEY = "ready_schema_version"
  private const val SMS_DETECTION_ENABLED_KEY = "sms_detection_enabled"
  private const val DEFERRED_QUEUE_KEY_ALIAS = "khisafe.deferred.sms.aesgcm.v1"

  private val REQUIRED_SMS_TABLES = arrayOf(
          "transactions",
          "pending_transactions",
          "custom_sms_rules",
          "app_settings",
  )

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

    // Canonical schema version authority: PRAGMA user_version managed solely by JavaScript
    val actualVersion =
            try {
              db.rawQuery("PRAGMA user_version", null).use { cursor ->
                if (!cursor.moveToFirst() || cursor.isNull(0)) null else cursor.getInt(0)
              }
            } catch (_: SQLiteException) {
              null
            }

    if (!isSchemaVersionReady(REQUIRED_SCHEMA_VERSION, readyVersion, actualVersion)) {
      return false
    }

    // Verify required tables exist for SMS receiver and widget operations
    return hasRequiredSmsSchema(db)
  }

  internal fun isSchemaVersionReady(
          requiredVersion: Int,
          readyVersion: Int,
          actualVersion: Int?,
  ): Boolean =
          requiredVersion > 0 &&
                  readyVersion == requiredVersion &&
                  actualVersion != null &&
                  actualVersion >= requiredVersion

  internal fun hasRequiredSmsSchema(db: SQLiteDatabase): Boolean {
    return try {
      val inClause = REQUIRED_SMS_TABLES.joinToString(",") { "'$it'" }
      val query = "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ($inClause)"
      db.rawQuery(query, null).use { cursor ->
        cursor.moveToFirst() && cursor.getInt(0) == REQUIRED_SMS_TABLES.size
      }
    } catch (_: SQLiteException) {
      false
    }
  }

  internal fun deferredQueue(context: Context): DeferredSmsQueue =
          DeferredSmsQueue(
                  EncryptedDeferredSmsPersistence(
                          preferences(context),
                          AndroidKeyStoreValueCipher(
                                  DEFERRED_QUEUE_KEY_ALIAS,
                                  "khisafe-deferred-sms",
                          ),
                  ),
          )

  fun clearDeferredSms(context: Context): Boolean = deferredQueue(context).clear()

  private fun preferences(context: Context): SharedPreferences =
          context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
}

internal class EncryptedDeferredSmsPersistence(
        private val preferences: SharedPreferences,
        private val cipher: AndroidKeyStoreValueCipher,
) : DeferredSmsPersistence {
  override fun get(key: String): String? {
    val value = preferences.getString(key, null) ?: return null
    if (!value.startsWith(AndroidKeyStoreValueCipher.ENVELOPE_PREFIX)) return value
    return try {
      cipher.decrypt(key, value)
    } catch (error: AEADBadTagException) {
      throw DeferredSmsPersistenceException(
              "Could not authenticate an encrypted deferred SMS record",
              error,
      )
    } catch (error: IllegalArgumentException) {
      throw DeferredSmsPersistenceException(
              "Could not decode an encrypted deferred SMS record",
              error,
      )
    } catch (error: KhisafeDatabaseException) {
      throw DeferredSmsPersistenceException(
              "Could not access the deferred SMS encryption key",
              error,
      )
    } catch (error: GeneralSecurityException) {
      throw DeferredSmsPersistenceException("Could not decrypt a deferred SMS record", error)
    } catch (error: RuntimeException) {
      throw DeferredSmsPersistenceException("Could not decrypt a deferred SMS record", error)
    }
  }

  override fun put(key: String, value: String): Boolean =
          try {
            preferences.edit().putString(key, cipher.encrypt(key, value)).commit()
          } catch (error: RuntimeException) {
            throw DeferredSmsPersistenceException(
                    "Could not encrypt or persist a deferred SMS record",
                    error,
            )
          } catch (error: GeneralSecurityException) {
            throw DeferredSmsPersistenceException(
                    "Could not encrypt a deferred SMS record",
                    error,
            )
          }

  override fun remove(key: String): Boolean = preferences.edit().remove(key).commit()

  override fun keys(prefix: String): List<String> =
          preferences.all.keys.filter { it.startsWith(prefix) }
}
