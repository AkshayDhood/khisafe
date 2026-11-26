package __PACKAGE__.security

import android.app.KeyguardManager
import android.content.Context
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil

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

class KhisafeAuthModule(private val reactContext: ReactApplicationContext) :
        ReactContextBaseJavaModule(reactContext) {

  private val vaultKeyManager by lazy { VaultKeyManager.getInstance(reactContext) }

  override fun getName(): String = "KhisafeAuthModule"

  @ReactMethod
  fun getAppEnv(promise: Promise) {
    promise.resolve(AppEnvironment.get(reactContext))
  }

  @ReactMethod
  fun isDeviceSecure(promise: Promise) {
    try {
      val keyguard = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      promise.resolve(keyguard?.isDeviceSecure == true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun isAuthenticationRequired(promise: Promise) {
    try {
      if (AppEnvironment.isDevelopment(reactContext)) {
        promise.resolve(false)
        return
      }

      val keyguard = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      promise.resolve(keyguard?.isDeviceSecure == true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun authenticate(options: ReadableMap?, promise: Promise) {
    try {
      if (AppEnvironment.isDevelopment(reactContext)) {
        vaultKeyManager.onAuthenticationSucceeded()
        promise.resolve(true)
        return
      }

      val keyguard = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      if (keyguard?.isDeviceSecure != true) {
        vaultKeyManager.onAuthenticationSucceeded()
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
        "Authenticate to access your ledger and secure vault"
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
            vaultKeyManager.onAuthenticationSucceeded()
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

  @ReactMethod
  fun isVaultUnlocked(promise: Promise) {
    try {
      promise.resolve(vaultKeyManager.isVaultUnlocked())
    } catch (e: Exception) {
      promise.reject("VAULT_STATUS_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun generateVaultKey(version: Int, promise: Promise) {
    try {
      val keyVersion = if (version > 0) version else 1
      val result = vaultKeyManager.generateAndWrapDek(keyVersion)
      val map = Arguments.createMap().apply {
        putInt("version", result.version)
        putString("wrappedDek", result.wrappedDek)
        putString("wrappingAlgorithm", result.wrappingAlgorithm)
        putString("wrappingIv", result.wrappingIv)
        putString("wrappingTag", result.wrappingTag)
        putString("createdAt", result.createdAt)
        putString("status", result.status)
      }
      promise.resolve(map)
    } catch (e: VaultUserNotAuthenticatedException) {
      promise.reject("VAULT_NOT_AUTHENTICATED", e.message, e)
    } catch (e: VaultKeyPermanentlyInvalidatedException) {
      promise.reject("VAULT_KEY_INVALIDATED", e.message, e)
    } catch (e: VaultSecurityUpgradeRequiredException) {
      promise.reject("VAULT_SECURITY_UPGRADE_REQUIRED", e.message, e)
    } catch (e: Exception) {
      promise.reject("VAULT_KEY_GEN_FAILED", e.message, e)
    }
  }

  @ReactMethod
  fun unlockVault(wrappedDek: String, wrappingIv: String, wrappingTag: String, version: Int, promise: Promise) {
    try {
      val keyVersion = if (version > 0) version else 1
      val success = vaultKeyManager.unwrapAndLoadDek(keyVersion, wrappedDek, wrappingIv, wrappingTag)
      promise.resolve(success)
    } catch (e: VaultKeyPermanentlyInvalidatedException) {
      promise.reject("VAULT_KEY_INVALIDATED", e.message, e)
    } catch (e: VaultUserNotAuthenticatedException) {
      promise.reject("VAULT_NOT_AUTHENTICATED", e.message, e)
    } catch (e: VaultSecurityUpgradeRequiredException) {
      promise.reject("VAULT_SECURITY_UPGRADE_REQUIRED", e.message, e)
    } catch (e: VaultKeyNotFoundException) {
      promise.reject("VAULT_KEY_MISSING", e.message, e)
    } catch (e: VaultDecryptionException) {
      promise.reject("VAULT_WRAPPED_KEY_CORRUPT", e.message, e)
    } catch (e: Exception) {
      promise.reject("VAULT_UNLOCK_FAILED", e.message, e)
    }
  }

  @ReactMethod
  fun deleteVaultKekAlias(promise: Promise) {
    try {
      val deleted = vaultKeyManager.deleteKekAlias()
      promise.resolve(deleted)
    } catch (e: Exception) {
      promise.reject("VAULT_KEY_DELETE_FAILED", e.message, e)
    }
  }

  @ReactMethod
  fun lockVault(promise: Promise) {
    try {
      vaultKeyManager.lockVault()
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("VAULT_LOCK_FAILED", e.message, e)
    }
  }

  @ReactMethod
  fun encryptVaultPayload(itemId: String, fieldKey: String, plaintext: String, promise: Promise) {
    try {
      val result = vaultKeyManager.encryptField(itemId, fieldKey, plaintext)
      val map = Arguments.createMap().apply {
        putString("ciphertext", result.ciphertext)
        putString("iv", result.iv)
        putString("authTag", result.authTag)
        putInt("keyVersion", result.keyVersion)
        putString("algorithm", result.algorithm)
      }
      promise.resolve(map)
    } catch (e: VaultLockedException) {
      promise.reject("VAULT_LOCKED", e.message, e)
    } catch (e: Exception) {
      promise.reject("VAULT_ENCRYPT_FAILED", e.message, e)
    }
  }

  @ReactMethod
  fun decryptVaultPayload(
    itemId: String,
    fieldKey: String,
    keyVersion: Int,
    ciphertext: String,
    iv: String,
    authTag: String,
    promise: Promise
  ) {
    try {
      val plaintext = vaultKeyManager.decryptField(itemId, fieldKey, keyVersion, ciphertext, iv, authTag)
      promise.resolve(plaintext)
    } catch (e: VaultLockedException) {
      promise.reject("VAULT_LOCKED", e.message, e)
    } catch (e: VaultDecryptionException) {
      promise.reject("VAULT_DECRYPT_FAILED", e.message, e)
    } catch (e: Exception) {
      promise.reject("VAULT_DECRYPT_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun getVaultKeyStatus(promise: Promise) {
    try {
      val status = vaultKeyManager.getKeyStatus()
      val map = Arguments.createMap().apply {
        putBoolean("isUnlocked", status.isUnlocked)
        putBoolean("hasActiveKey", status.hasActiveKey)
        putInt("activeVersion", status.activeVersion)
        putString("kekAlias", status.kekAlias)
      }
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("VAULT_STATUS_ERROR", e.message, e)
    }
  }
}
