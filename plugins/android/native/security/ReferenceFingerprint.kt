package __PACKAGE__.security

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Locale
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey

object ReferenceFingerprint {
  private const val KEY_ALIAS = "khisafe_reference_hmac_sha256_v1"

  @Synchronized
  fun create(reference: String?): String? {
    val normalized = normalize(reference) ?: return null

    try {
      val key = loadOrCreateKey()
      val mac = Mac.getInstance("HmacSHA256")
      mac.init(key)
      return mac.doFinal(normalized.toByteArray(Charsets.UTF_8)).joinToString("") {
        "%02x".format(Locale.ROOT, it.toInt() and 0xff)
      }
    } catch (error: java.security.GeneralSecurityException) {
      throw IllegalStateException("Could not fingerprint reference value", error)
    }
  }

  fun createLegacySha256(reference: String?): String? {
    val normalized = normalize(reference) ?: return null
    return java.security.MessageDigest.getInstance("SHA-256")
      .digest(normalized.toByteArray(Charsets.UTF_8))
      .joinToString("") { "%02x".format(Locale.ROOT, it.toInt() and 0xff) }
  }

  private fun normalize(reference: String?): String? {
    val normalized = reference
      ?.uppercase(Locale.ROOT)
      ?.filter { it in 'A'..'Z' || it in '0'..'9' }
      .orEmpty()
    return normalized.takeIf { it.length >= 4 }
  }

  private fun loadOrCreateKey(): SecretKey {
    val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
    if (existing != null) return existing

    val generator = KeyGenerator.getInstance("HmacSHA256", "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY,
      )
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey()
  }
}
