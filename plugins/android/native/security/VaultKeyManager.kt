package __PACKAGE__.security

import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Native Vault Key and Cryptographic Manager.
 *
 * Implements hardware-backed key protection using Android Keystore.
 * - Vault KEK (Key Encryption Key) is protected in Android Keystore with user authentication.
 * - Vault DEK (Data Encryption Key) is a 256-bit random key, stored only in wrapped form in SQLite.
 * - Raw DEK is NEVER stored in SQLite, SharedPreferences, files, or logs.
 * - DEK resides in memory only while the Vault is unlocked, and is securely wiped on lock.
 * - Finance database keys remain completely independent and non-biometric bound.
 */
class VaultKeyManager private constructor(private val context: Context) {

  private val appContext = context.applicationContext
  private val secureRandom = SecureRandom()

  // In-memory plaintext Vault DEK. Wiped with zeroes on lock.
  @Volatile private var activeDek: ByteArray? = null
  @Volatile private var activeDekVersion: Int = 1
  @Volatile private var isSessionAuthenticated: Boolean = false

  fun onAuthenticationSucceeded() {
    isSessionAuthenticated = true
  }

  fun isVaultUnlocked(): Boolean {
    return activeDek != null
  }

  fun isSessionAuthenticated(): Boolean {
    return isSessionAuthenticated
  }

  /**
   * Generates a new 256-bit random Vault DEK, wraps it with the Keystore KEK,
   * caches the active DEK in memory, and returns the wrapping metadata to persist in SQLite.
   */
  @Synchronized
  fun generateAndWrapDek(version: Int = 1): VaultWrappedDekResult {
    val dekBytes = ByteArray(DEK_BYTES)
    secureRandom.nextBytes(dekBytes)

    val kek = getOrCreateKek()
    val cipher = Cipher.getInstance(TRANSFORMATION)
    val encryptedPayload = try {
      // Android Keystore KEK is configured with setRandomizedEncryptionRequired(true).
      // When randomized encryption is required, the cipher MUST generate its own IV.
      // Supplying a caller-provided IV causes InvalidAlgorithmParameterException: "Caller-provided IV not permitted".
      cipher.init(Cipher.ENCRYPT_MODE, kek)
      cipher.updateAAD(aadForDekWrap(version))
      cipher.doFinal(dekBytes)
    } catch (e: UserNotAuthenticatedException) {
      throw VaultUserNotAuthenticatedException("User authentication required to wrap Vault DEK", e)
    } catch (e: KeyPermanentlyInvalidatedException) {
      throw VaultKeyPermanentlyInvalidatedException("Vault Keystore key was permanently invalidated", e)
    }

    val wrappingIv = cipher.iv
      ?: throw IllegalStateException("Android Keystore cipher failed to generate IV for DEK wrapping")
    require(wrappingIv.size == GCM_NONCE_BYTES) { "Invalid generated wrapping IV length: ${wrappingIv.size}" }

    // In GCM mode, cipher.doFinal appends the 16-byte authentication tag
    val ciphertextBytes = encryptedPayload.copyOfRange(0, encryptedPayload.size - GCM_TAG_BYTES)
    val tagBytes = encryptedPayload.copyOfRange(encryptedPayload.size - GCM_TAG_BYTES, encryptedPayload.size)

    // Cache plaintext DEK in memory
    activeDek?.fill(0)
    activeDek = dekBytes.clone()
    activeDekVersion = version
    isSessionAuthenticated = true

    // Clean up temporary local buffer
    dekBytes.fill(0)

    val now = java.time.Instant.now().toString()
    return VaultWrappedDekResult(
      version = version,
      wrappedDek = Base64.encodeToString(ciphertextBytes, Base64.NO_WRAP),
      wrappingAlgorithm = ALGORITHM_AES_256_GCM,
      wrappingIv = Base64.encodeToString(wrappingIv, Base64.NO_WRAP),
      wrappingTag = Base64.encodeToString(tagBytes, Base64.NO_WRAP),
      createdAt = now,
      status = "active"
    )
  }

  /**
   * Unwraps the Vault DEK using the Keystore KEK and caches it in memory.
   */
  @Synchronized
  fun unwrapAndLoadDek(
    version: Int,
    wrappedDekBase64: String,
    wrappingIvBase64: String,
    wrappingTagBase64: String
  ): Boolean {
    val keyguard = appContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    val isSecure = keyguard?.isDeviceSecure == true
    val isDev = AppEnvironment.isDevelopment(appContext)

    if (!isDev && isSecure && !isSessionAuthenticated) {
      throw VaultUserNotAuthenticatedException("User authentication required to unlock Vault key")
    }

    val ciphertext = Base64.decode(wrappedDekBase64, Base64.NO_WRAP)
    val iv = Base64.decode(wrappingIvBase64, Base64.NO_WRAP)
    val tag = Base64.decode(wrappingTagBase64, Base64.NO_WRAP)

    require(iv.size == GCM_NONCE_BYTES) { "Invalid wrapping IV length" }
    require(tag.size == GCM_TAG_BYTES) { "Invalid wrapping auth tag length" }

    // Combine ciphertext and tag for GCM decryption
    val combined = ByteArray(ciphertext.size + tag.size)
    System.arraycopy(ciphertext, 0, combined, 0, ciphertext.size)
    System.arraycopy(tag, 0, combined, ciphertext.size, tag.size)

    val kek = getKek()
    val plaintextDek = try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, kek, GCMParameterSpec(GCM_TAG_BITS, iv))
      cipher.updateAAD(aadForDekWrap(version))
      cipher.doFinal(combined)
    } catch (e: KeyPermanentlyInvalidatedException) {
      throw VaultKeyPermanentlyInvalidatedException("Vault Keystore key was invalidated by biometric change", e)
    } catch (e: UserNotAuthenticatedException) {
      throw VaultUserNotAuthenticatedException("User authentication required to unlock Vault key", e)
    } catch (e: AEADBadTagException) {
      throw VaultDecryptionException("Failed to authenticate wrapped Vault DEK", e)
    }

    require(plaintextDek.size == DEK_BYTES) { "Invalid decrypted Vault DEK size" }

    activeDek?.fill(0)
    activeDek = plaintextDek
    activeDekVersion = version
    isSessionAuthenticated = true

    return true
  }

  /**
   * Securely locks the Vault by wiping plaintext DEK from memory.
   */
  @Synchronized
  fun lockVault() {
    activeDek?.fill(0)
    activeDek = null
    isSessionAuthenticated = false
  }

  /**
   * Deletes the Vault Keystore KEK alias and clears any in-memory DEK.
   * Callers must verify SQLite Vault key metadata and encrypted item data are empty before invoking.
   */
  @Synchronized
  fun deleteKekAlias(): Boolean {
    activeDek?.fill(0)
    activeDek = null
    isSessionAuthenticated = false
    val keyStore = androidKeyStore()
    return if (keyStore.containsAlias(VAULT_KEK_ALIAS)) {
      keyStore.deleteEntry(VAULT_KEK_ALIAS)
      true
    } else {
      false
    }
  }

  /**
   * Encrypts a sensitive field payload using the in-memory Vault DEK with AES-256-GCM.
   */
  fun encryptField(itemId: String, fieldKey: String, plaintext: String): VaultFieldCipherResult {
    val currentDek = activeDek ?: throw VaultLockedException("Vault is locked. Cannot encrypt payload.")

    val iv = ByteArray(GCM_NONCE_BYTES)
    secureRandom.nextBytes(iv)

    val secretKey = SecretKeySpec(currentDek, KeyProperties.KEY_ALGORITHM_AES)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_BITS, iv))
    cipher.updateAAD(aadForField(itemId, fieldKey, activeDekVersion))

    val plaintextBytes = plaintext.toByteArray(StandardCharsets.UTF_8)
    val encryptedPayload = cipher.doFinal(plaintextBytes)
    plaintextBytes.fill(0)

    val ciphertextBytes = encryptedPayload.copyOfRange(0, encryptedPayload.size - GCM_TAG_BYTES)
    val tagBytes = encryptedPayload.copyOfRange(encryptedPayload.size - GCM_TAG_BYTES, encryptedPayload.size)

    return VaultFieldCipherResult(
      ciphertext = Base64.encodeToString(ciphertextBytes, Base64.NO_WRAP),
      iv = Base64.encodeToString(iv, Base64.NO_WRAP),
      authTag = Base64.encodeToString(tagBytes, Base64.NO_WRAP),
      keyVersion = activeDekVersion,
      algorithm = ALGORITHM_AES_256_GCM
    )
  }

  /**
   * Decrypts a sensitive field payload using the in-memory Vault DEK with AES-256-GCM.
   * Verifies authenticated encryption tag and AAD.
   */
  fun decryptField(
    itemId: String,
    fieldKey: String,
    keyVersion: Int,
    ciphertextBase64: String,
    ivBase64: String,
    authTagBase64: String
  ): String {
    val currentDek = activeDek ?: throw VaultLockedException("Vault is locked. Cannot decrypt payload.")

    val ciphertext = Base64.decode(ciphertextBase64, Base64.NO_WRAP)
    val iv = Base64.decode(ivBase64, Base64.NO_WRAP)
    val tag = Base64.decode(authTagBase64, Base64.NO_WRAP)

    require(iv.size == GCM_NONCE_BYTES) { "Invalid IV length" }
    require(tag.size == GCM_TAG_BYTES) { "Invalid auth tag length" }

    val combined = ByteArray(ciphertext.size + tag.size)
    System.arraycopy(ciphertext, 0, combined, 0, ciphertext.size)
    System.arraycopy(tag, 0, combined, ciphertext.size, tag.size)

    val secretKey = SecretKeySpec(currentDek, KeyProperties.KEY_ALGORITHM_AES)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_BITS, iv))
    cipher.updateAAD(aadForField(itemId, fieldKey, keyVersion))

    val decryptedBytes = try {
      cipher.doFinal(combined)
    } catch (e: AEADBadTagException) {
      throw VaultDecryptionException("Vault field authentication tag check failed. Ciphertext corrupted or tampered.", e)
    }

    return try {
      String(decryptedBytes, StandardCharsets.UTF_8)
    } finally {
      decryptedBytes.fill(0)
    }
  }

  fun getKeyStatus(): VaultKeyStatusResult {
    val keyStore = androidKeyStore()
    val kekExists = keyStore.containsAlias(VAULT_KEK_ALIAS)
    return VaultKeyStatusResult(
      isUnlocked = activeDek != null,
      hasActiveKey = kekExists,
      activeVersion = activeDekVersion,
      kekAlias = VAULT_KEK_ALIAS
    )
  }

  private fun getKek(): SecretKey {
    val keyStore = androidKeyStore()
    val kek = (keyStore.getKey(VAULT_KEK_ALIAS, null) as? SecretKey)
      ?: throw VaultKeyNotFoundException("Vault Key Encryption Key is missing from Android Keystore")

    verifyKekAuthenticationRequirement(kek)
    return kek
  }

  private fun verifyKekAuthenticationRequirement(kek: SecretKey) {
    val keyguard = appContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    val isSecure = keyguard?.isDeviceSecure == true
    val isDev = AppEnvironment.isDevelopment(appContext)

    if (!isDev && isSecure) {
      try {
        val factory = SecretKeyFactory.getInstance(kek.algorithm, ANDROID_KEYSTORE)
        val keyInfo = factory.getKeySpec(kek, KeyInfo::class.java) as KeyInfo
        if (!keyInfo.isUserAuthenticationRequired) {
          throw VaultSecurityUpgradeRequiredException(
            "Vault Key Encryption Key was created without authentication, but device security is now active. Re-keying is required."
          )
        }
      } catch (e: VaultSecurityUpgradeRequiredException) {
        throw e
      } catch (_: Exception) {
        // Fall back to cipher-level enforcement if KeyInfo is not supported on this specific device/ROM
      }
    }
  }

  private fun getOrCreateKek(): SecretKey {
    val keyStore = androidKeyStore()
    (keyStore.getKey(VAULT_KEK_ALIAS, null) as? SecretKey)?.let {
      verifyKekAuthenticationRequirement(it)
      return it
    }

    val keyguard = appContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    val isSecure = keyguard?.isDeviceSecure == true
    val isDev = AppEnvironment.isDevelopment(appContext)

    return try {
      KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE).run {
        val specBuilder = KeyGenParameterSpec.Builder(
          VAULT_KEK_ALIAS,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .setRandomizedEncryptionRequired(true)

        // Staging and production enforce user authentication if the device has a secure lock
        if (!isDev && isSecure) {
          specBuilder.setUserAuthenticationRequired(true)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            specBuilder.setUserAuthenticationParameters(
              AUTH_TIMEOUT_SECONDS,
              KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL
            )
          } else {
            @Suppress("DEPRECATION")
            specBuilder.setUserAuthenticationValidityDurationSeconds(AUTH_TIMEOUT_SECONDS)
          }
        }

        init(specBuilder.build())
        generateKey()
      }
    } catch (e: Exception) {
      throw IllegalStateException("Failed to create Vault KEK in Android Keystore", e)
    }
  }

  private fun androidKeyStore(): KeyStore =
    KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

  private fun aadForDekWrap(version: Int): ByteArray =
    "khisafe-vault-dek-wrap|v$version".toByteArray(StandardCharsets.UTF_8)

  private fun aadForField(itemId: String, fieldKey: String, version: Int): ByteArray =
    "khisafe-vault-field|$itemId|$fieldKey|v$version".toByteArray(StandardCharsets.UTF_8)

  companion object {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val ALGORITHM_AES_256_GCM = "AES-256-GCM"
    const val VAULT_KEK_ALIAS = "khisafe.vault.kek.v1"
    private const val GCM_NONCE_BYTES = 12
    private const val GCM_TAG_BYTES = 16
    private const val GCM_TAG_BITS = GCM_TAG_BYTES * 8
    private const val DEK_BYTES = 32
    private const val AUTH_TIMEOUT_SECONDS = 300 // 5 minutes

    @Volatile private var instance: VaultKeyManager? = null

    fun getInstance(context: Context): VaultKeyManager {
      return instance ?: synchronized(this) {
        instance ?: VaultKeyManager(context).also { instance = it }
      }
    }
  }
}

data class VaultWrappedDekResult(
  val version: Int,
  val wrappedDek: String,
  val wrappingAlgorithm: String,
  val wrappingIv: String,
  val wrappingTag: String,
  val createdAt: String = java.time.Instant.now().toString(),
  val status: String = "active"
)

data class VaultFieldCipherResult(
  val ciphertext: String,
  val iv: String,
  val authTag: String,
  val keyVersion: Int,
  val algorithm: String
)

data class VaultKeyStatusResult(
  val isUnlocked: Boolean,
  val hasActiveKey: Boolean,
  val activeVersion: Int,
  val kekAlias: String
)

class VaultLockedException(message: String) : IllegalStateException(message)
class VaultDecryptionException(message: String, cause: Throwable? = null) : IllegalStateException(message, cause)
class VaultKeyNotFoundException(message: String) : IllegalStateException(message)
class VaultKeyPermanentlyInvalidatedException(message: String, cause: Throwable? = null) : IllegalStateException(message, cause)
class VaultUserNotAuthenticatedException(message: String, cause: Throwable? = null) : IllegalStateException(message, cause)
class VaultSecurityUpgradeRequiredException(message: String, cause: Throwable? = null) : IllegalStateException(message, cause)
