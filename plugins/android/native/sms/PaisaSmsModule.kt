package __PACKAGE__.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise

class PaisaSmsModule(private val reactContext: ReactApplicationContext) :
        ReactContextBaseJavaModule(reactContext) {
  private var listenerCount = 0
  private var receiverRegistered = false

  private val receiver =
          object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
              if (intent.action != PendingSmsChange.ACTION || !reactContext.hasActiveReactInstance()
              )
                      return
              reactContext.emitDeviceEvent(
                      PendingSmsChange.EVENT_NAME,
                      Arguments.fromBundle(
                              android.os.Bundle().apply {
                                putString(
                                        "pendingId",
                                        intent.getStringExtra(PendingSmsChange.EXTRA_PENDING_ID)
                                                .orEmpty()
                                )
                              }
                      ),
              )
            }
          }

  override fun getName(): String = "PaisaSmsModule"

  @ReactMethod
  fun markDatabaseNotReady(promise: Promise) {
    resolvePreferenceOperation(promise) { SmsDatabaseReadiness.markNotReady(reactContext) }
  }

  @ReactMethod
  fun markDatabaseReady(schemaVersion: Int, smsDetectionEnabled: Boolean, promise: Promise) {
    val updated = resolvePreferenceOperation(promise) {
      SmsDatabaseReadiness.markReady(reactContext, schemaVersion, smsDetectionEnabled)
    }
    if (updated) BankSmsReceiver.replayDeferredSms(reactContext)
  }

  @ReactMethod
  fun setSmsDetectionEnabled(enabled: Boolean, promise: Promise) {
    resolvePreferenceOperation(promise) {
      SmsDatabaseReadiness.setSmsDetectionEnabled(reactContext, enabled)
    }
  }

  @ReactMethod
  fun replayDeferredSms(promise: Promise) {
    BankSmsReceiver.replayDeferredSms(reactContext)
    promise.resolve(null)
  }

  @ReactMethod
  fun clearDeferredSmsQueue(promise: Promise) {
    BankSmsReceiver.clearDeferredSms(reactContext) { cleared ->
      if (cleared) {
        promise.resolve(null)
      } else {
        promise.reject("SMS_QUEUE_CLEAR_FAILED", "Could not clear deferred SMS transactions")
      }
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {
    if (eventName != PendingSmsChange.EVENT_NAME || listenerCount > 0) {
      listenerCount += 1
      return
    }
    listenerCount += 1
    registerReceiver()
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    listenerCount = (listenerCount - count).coerceAtLeast(0)
    if (listenerCount == 0) unregisterReceiver()
  }

  override fun invalidate() {
    unregisterReceiver()
    super.invalidate()
  }

  private fun registerReceiver() {
    if (receiverRegistered) return
    val filter = IntentFilter(PendingSmsChange.ACTION)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      reactContext.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      reactContext.registerReceiver(receiver, filter)
    }
    receiverRegistered = true
  }

  private fun unregisterReceiver() {
    if (!receiverRegistered) return
    try {
      reactContext.unregisterReceiver(receiver)
    } catch (_: IllegalArgumentException) {
      // Receiver cleanup is safe even when React invalidates before the event listener.
    }
    receiverRegistered = false
  }

  private fun resolvePreferenceOperation(promise: Promise, operation: () -> Boolean): Boolean {
    if (operation()) {
      promise.resolve(null)
      return true
    } else {
      promise.reject("SMS_RUNTIME_STORAGE_FAILED", "Could not update SMS database readiness")
      return false
    }
  }
}

object PendingSmsChange {
  const val ACTION = "__PACKAGE__.PENDING_SMS_CHANGED"
  const val EVENT_NAME = "paisaPendingSmsChanged"
  const val EXTRA_PENDING_ID = "pendingId"
}
