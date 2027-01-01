package __PACKAGE__.security

import android.app.KeyguardManager
import android.content.Context
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object AppEnvironment {
  fun get(context: Context): String {
    try {
      val buildConfigClass = Class.forName("${context.packageName}.BuildConfig")
      val field = buildConfigClass.getField("APP_ENV")
      val env = field.get(null) as? String
      if (!env.isNullOrBlank()) {
        return env.trim().lowercase()
      }
    } catch (_: Throwable) {}

    try {
      val resId = context.resources.getIdentifier("app_env", "string", context.packageName)
      if (resId != 0) {
        val env = context.getString(resId)
        if (env.isNotBlank()) {
          return env.trim().lowercase()
        }
      }
    } catch (_: Throwable) {}

    return "production"
  }

  fun isDevelopment(context: Context): Boolean = get(context) == "development"
}

/**
 * Application-level biometric / device-credential authentication module and
 * minimal static-key AES-256-GCM helper for Vault password fields only.
 *
 * - Biometric methods provide UI access gating only.
 * - `encryptPassword` / `decryptPassword` use one static cross-installation 256-bit
 *   key (NOT Android Keystore) so password ciphertext remains portable across
 *   backup/restore on fresh installations.
 * - All local database records (finance and Vault) remain protected by SQLCipher
 *   with its Android Keystore-backed database key.
 */
class KhisafeAuthModule(private val reactContext: ReactApplicationContext) :
        ReactContextBaseJavaModule(reactContext) {

  companion object {
    private const val PASSWORD_ENVELOPE_PREFIX = "v1"
    private const val PASSWORD_CIPHER_TRANSFORMATION = "AES/GCM/NoPadding"
    private const val PASSWORD_GCM_IV_BYTES = 12
    private const val PASSWORD_GCM_TAG_BYTES = 16
    private const val PASSWORD_GCM_TAG_BITS = PASSWORD_GCM_TAG_BYTES * 8

    // Single canonical static 256-bit (32-byte) key shared across installations for
    // convenience-level Vault password field encryption. Intentionally not stored in
    // Android Keystore so exported JSON backup ciphertexts stay decryptable after restore.
    private const val STATIC_PASSWORD_KEY_HEX =
      "4b68697361666550617373776f72644b657956312d41455332353647434d2123"

    private val secureRandom = SecureRandom()

    private val staticSecretKey: SecretKeySpec by lazy {
      val keyBytes = hexToBytes(STATIC_PASSWORD_KEY_HEX)
      require(keyBytes.size == 32) { "Static password key must be 256 bits (32 bytes)" }
      SecretKeySpec(keyBytes, "AES")
    }

    private fun hexToBytes(hex: String): ByteArray {
      require(hex.length % 2 == 0) { "Invalid hex key length" }
      return ByteArray(hex.length / 2) { index ->
        hex.substring(index * 2, index * 2 + 2).toInt(16).toByte()
      }
    }
  }

  override fun getName(): String = "KhisafeAuthModule"

  @ReactMethod
  fun encryptPassword(plaintext: String, promise: Promise) {
    try {
      val iv = ByteArray(PASSWORD_GCM_IV_BYTES)
      secureRandom.nextBytes(iv)

      val cipher = Cipher.getInstance(PASSWORD_CIPHER_TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, staticSecretKey, GCMParameterSpec(PASSWORD_GCM_TAG_BITS, iv))

      val plaintextBytes = plaintext.toByteArray(StandardCharsets.UTF_8)
      val combined = try {
        cipher.doFinal(plaintextBytes)
      } finally {
        plaintextBytes.fill(0)
      }

      val ciphertextBytes = combined.copyOfRange(0, combined.size - PASSWORD_GCM_TAG_BYTES)
      val tagBytes = combined.copyOfRange(combined.size - PASSWORD_GCM_TAG_BYTES, combined.size)

      val envelope = listOf(
        PASSWORD_ENVELOPE_PREFIX,
        Base64.encodeToString(iv, Base64.NO_WRAP),
        Base64.encodeToString(tagBytes, Base64.NO_WRAP),
        Base64.encodeToString(ciphertextBytes, Base64.NO_WRAP),
      ).joinToString(":")

      promise.resolve(envelope)
    } catch (_: Throwable) {
      promise.reject("PASSWORD_ENCRYPT_FAILED", "Could not encrypt password.")
    }
  }

  @ReactMethod
  fun decryptPassword(encryptedValue: String, promise: Promise) {
    try {
      val parts = encryptedValue.split(":")
      if (parts.size != 4 || parts[0] != PASSWORD_ENVELOPE_PREFIX) {
        promise.reject("PASSWORD_ENVELOPE_INVALID", "Stored password format is invalid.")
        return
      }

      val iv = Base64.decode(parts[1], Base64.NO_WRAP)
      val tag = Base64.decode(parts[2], Base64.NO_WRAP)
      val ciphertext = Base64.decode(parts[3], Base64.NO_WRAP)

      if (iv.size != PASSWORD_GCM_IV_BYTES || tag.size != PASSWORD_GCM_TAG_BYTES) {
        promise.reject("PASSWORD_ENVELOPE_INVALID", "Stored password parameters are invalid.")
        return
      }

      val combined = ByteArray(ciphertext.size + tag.size)
      System.arraycopy(ciphertext, 0, combined, 0, ciphertext.size)
      System.arraycopy(tag, 0, combined, ciphertext.size, tag.size)

      val cipher = Cipher.getInstance(PASSWORD_CIPHER_TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, staticSecretKey, GCMParameterSpec(PASSWORD_GCM_TAG_BITS, iv))

      val decryptedBytes = cipher.doFinal(combined)
      val plaintext = try {
        String(decryptedBytes, StandardCharsets.UTF_8)
      } finally {
        decryptedBytes.fill(0)
      }
      promise.resolve(plaintext)
    } catch (_: AEADBadTagException) {
      promise.reject("PASSWORD_AUTH_FAILED", "Stored password could not be verified.")
    } catch (_: Throwable) {
      promise.reject("PASSWORD_DECRYPT_FAILED", "Could not decrypt password.")
    }
  }

  @ReactMethod
  fun getAppEnv(promise: Promise) {
    promise.resolve(AppEnvironment.get(reactContext))
  }

  @ReactMethod
  fun isAuthenticationRequired(promise: Promise) {
    try {
      if (AppEnvironment.isDevelopment(reactContext)) {
        promise.resolve("not_required")
        return
      }

      val keyguard = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      if (keyguard == null) {
        promise.resolve("unknown")
        return
      }
      promise.resolve(if (keyguard.isDeviceSecure) "required" else "not_required")
    } catch (_: Exception) {
      promise.resolve("unknown")
    }
  }

  @ReactMethod
  fun authenticate(options: ReadableMap?, promise: Promise) {
    try {
      if (AppEnvironment.isDevelopment(reactContext)) {
        promise.resolve(true)
        return
      }

      val keyguard = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      if (keyguard == null) {
        promise.reject("AUTH_STATUS_UNAVAILABLE", "Could not determine device security status")
        return
      }
      if (!keyguard.isDeviceSecure) {
        promise.resolve(true)
        return
      }

      val title = if (options?.hasKey("promptMessage") == true) {
        options.getString("promptMessage") ?: "Unlock Khisafe"
      } else {
        "Unlock Khisafe"
      }

      val subtitle = if (options?.hasKey("subtitle") == true) {
        options.getString("subtitle")
      } else {
        "Authenticate to access your ledger and vault"
      }

      UiThreadUtil.runOnUiThread {
        val activity = reactContext.currentActivity as? FragmentActivity
        if (activity == null) {
          promise.reject("AUTH_ACTIVITY_UNAVAILABLE", "Cannot authenticate without an active foreground activity")
          return@runOnUiThread
        }

        val executor = ContextCompat.getMainExecutor(activity)
        val callback = object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            super.onAuthenticationSucceeded(result)
            promise.resolve(true)
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            super.onAuthenticationError(errorCode, errString)
            if (errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
                errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
                errorCode == BiometricPrompt.ERROR_CANCELED
            ) {
              promise.resolve(false)
            } else {
              promise.reject("AUTH_FAILED_$errorCode", errString.toString())
            }
          }

          override fun onAuthenticationFailed() {
            super.onAuthenticationFailed()
          }
        }

        val promptInfoBuilder = BiometricPrompt.PromptInfo.Builder()
          .setTitle(title)
          .setAllowedAuthenticators(
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL
          )

        if (!subtitle.isNullOrBlank()) {
          promptInfoBuilder.setSubtitle(subtitle)
        }

        val prompt = BiometricPrompt(activity, executor, callback)
        prompt.authenticate(promptInfoBuilder.build())
      }
    } catch (e: Exception) {
      promise.reject("AUTH_ERROR", e.message, e)
    }
  }
}
