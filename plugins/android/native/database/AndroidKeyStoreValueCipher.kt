package __PACKAGE__.database

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class AndroidKeyStoreValueCipher(
        private val alias: String,
        private val aadPrefix: String,
) {
  fun encrypt(recordId: String, plaintext: String): String {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
    cipher.updateAAD(aad(recordId))
    val ciphertext = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
    return listOf(
                    ENVELOPE_PREFIX,
                    Base64.encodeToString(cipher.iv, Base64.NO_WRAP),
                    Base64.encodeToString(ciphertext, Base64.NO_WRAP),
            )
            .joinToString(":")
  }

  fun decrypt(recordId: String, envelope: String): String {
    val fields = envelope.split(':')
    require(fields.size == 3 && fields[0] == ENVELOPE_PREFIX)
    val nonce = Base64.decode(fields[1], Base64.NO_WRAP)
    require(nonce.size == NONCE_BYTES)
    val ciphertext = Base64.decode(fields[2], Base64.NO_WRAP)
    require(ciphertext.size >= TAG_BYTES)
    val plaintext =
            Cipher.getInstance(TRANSFORMATION).run {
              init(Cipher.DECRYPT_MODE, getExistingKey(), GCMParameterSpec(TAG_BITS, nonce))
              updateAAD(aad(recordId))
              doFinal(ciphertext)
            }
    return try {
      String(plaintext, StandardCharsets.UTF_8)
    } finally {
      plaintext.fill(0)
    }
  }

  private fun getExistingKey(): SecretKey =
          (keyStore().getKey(alias, null) as? SecretKey)
                  ?: throw KhisafeDatabaseException(
                          "DEFERRED_QUEUE_KEY_MISSING",
                          "The deferred SMS encryption key is missing.",
                  )

  private fun getOrCreateKey(): SecretKey {
    getExistingKeyOrNull()?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE).run {
      init(
              KeyGenParameterSpec.Builder(
                              alias,
                              KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                      )
                      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                      .setKeySize(256)
                      .setRandomizedEncryptionRequired(true)
                      .build(),
      )
      generateKey()
    }
  }

  private fun getExistingKeyOrNull(): SecretKey? = keyStore().getKey(alias, null) as? SecretKey

  private fun keyStore(): KeyStore =
          KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

  private fun aad(recordId: String) =
          "$aadPrefix|v1|$recordId".toByteArray(StandardCharsets.UTF_8)

  companion object {
    const val ENVELOPE_PREFIX = "khisafe-gcm-v1"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val NONCE_BYTES = 12
    private const val TAG_BYTES = 16
    private const val TAG_BITS = TAG_BYTES * 8
  }
}
