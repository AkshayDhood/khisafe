package __PACKAGE__.birthday

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

data class BirthdayAlarmRecord(
        val id: String,
        val birthdayId: String,
        val kind: String,
        val name: String?,
        val birthMonth: Int,
        val birthDay: Int,
        val advanceDays: Int,
        val hour: Int,
        val minute: Int,
        val lastFiredDate: String? = null,
)

object BirthdayAlarmStore {
  private const val PREFERENCES = "khisafe_birthday_alarms"
  private const val CIPHERTEXT_KEY = "records"
  private const val KEY_ALIAS = "khisafe_birthday_alarm_key"
  private const val IV_LENGTH = 12
  private const val TAG_BITS = 128

  fun replace(context: Context, records: List<BirthdayAlarmRecord>) {
    val plaintext = JSONArray(records.map(::toJson)).toString()
    val encrypted = encrypt(context, plaintext.toByteArray(StandardCharsets.UTF_8))
    context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
            .edit()
            .putString(CIPHERTEXT_KEY, encrypted)
            .commit()
  }

  fun markFired(context: Context, recordId: String, firedDate: String) {
    val current =
            try {
              read(context)
            } catch (_: Exception) {
              return
            }
    var updated = false
    val next =
            current.map { record ->
              if (record.id == recordId && record.lastFiredDate != firedDate) {
                updated = true
                record.copy(lastFiredDate = firedDate)
              } else {
                record
              }
            }
    if (updated) {
      replace(context, next)
    }
  }

  fun read(context: Context): List<BirthdayAlarmRecord> {
    val ciphertext =
            context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
                    .getString(CIPHERTEXT_KEY, null)
                    ?: return emptyList()
    return try {
      val array = JSONArray(String(decrypt(context, ciphertext), StandardCharsets.UTF_8))
      (0 until array.length()).map { index -> fromJson(array.getJSONObject(index)) }
    } catch (_: Exception) {
      throw IllegalStateException("Could not read or migrate birthday schedules")
    }
  }

  private fun toJson(record: BirthdayAlarmRecord): JSONObject =
          JSONObject().apply {
            put("id", record.id)
            put("birthdayId", record.birthdayId)
            put("kind", record.kind)
            put("name", record.name)
            put("birthMonth", record.birthMonth)
            put("birthDay", record.birthDay)
            put("advanceDays", record.advanceDays)
            put("hour", record.hour)
            put("minute", record.minute)
            if (record.lastFiredDate != null) {
              put("lastFiredDate", record.lastFiredDate)
            }
          }

  private fun fromJson(value: JSONObject): BirthdayAlarmRecord =
          BirthdayAlarmRecord(
                  id = value.getString("id"),
                  birthdayId = value.getString("birthdayId"),
                  kind = value.getString("kind"),
                  name = if (value.isNull("name")) null else value.getString("name"),
                  birthMonth = value.getInt("birthMonth"),
                  birthDay = value.getInt("birthDay"),
                  advanceDays = value.getInt("advanceDays"),
                  hour = value.getInt("hour"),
                  minute = value.getInt("minute"),
                  lastFiredDate =
                          if (value.has("lastFiredDate") && !value.isNull("lastFiredDate"))
                                  value.optString("lastFiredDate").ifBlank { null }
                          else null,
          )

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val existing = store.getKey(KEY_ALIAS, null) as? SecretKey
    if (existing != null) return existing
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply {
              init(
                      KeyGenParameterSpec.Builder(
                                      KEY_ALIAS,
                                      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                              )
                              .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                              .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                              .setRandomizedEncryptionRequired(true)
                              .build(),
              )
            }
            .generateKey()
  }

  private fun encrypt(context: Context, plaintext: ByteArray): String {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val combined = cipher.iv + cipher.doFinal(plaintext)
    return Base64.encodeToString(combined, Base64.NO_WRAP)
  }

  private fun decrypt(context: Context, encoded: String): ByteArray {
    val combined = Base64.decode(encoded, Base64.NO_WRAP)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(
            Cipher.DECRYPT_MODE,
            key(),
            GCMParameterSpec(TAG_BITS, combined.copyOfRange(0, IV_LENGTH)),
    )
    return cipher.doFinal(combined.copyOfRange(IV_LENGTH, combined.size))
  }
}
