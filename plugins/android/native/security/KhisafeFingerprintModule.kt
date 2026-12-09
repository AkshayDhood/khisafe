package __PACKAGE__.security

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class KhisafeFingerprintModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {
  override fun getName(): String = "KhisafeFingerprintModule"

  @ReactMethod
  fun fingerprintReference(reference: String, promise: Promise) {
    try {
      val result = Arguments.createMap().apply {
        putString("referenceHmac", ReferenceFingerprint.create(reference))
        putString("legacyReferenceHash", ReferenceFingerprint.createLegacySha256(reference))
      }
      promise.resolve(result)
    } catch (error: Exception) {
      promise.reject("REFERENCE_FINGERPRINT_FAILED", "Could not fingerprint reference value", error)
    }
  }
}
