package __PACKAGE__.gmail

import android.content.Context
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.Executors

class KhisafeGmailSyncModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  companion object {
    const val MODULE_NAME = "KhisafeGmailSyncModule"
    const val EVENT_STATE_CHANGED = "KhisafeGmailSyncStateChanged"

    fun emitStateChanged(
      context: Context,
      workRequestId: String?,
      state: String,
      mode: String?,
    ) {
      val app = context.applicationContext as? ReactApplication ?: return
      val rc = app.reactHost?.currentReactContext ?: return
      if (!rc.hasActiveReactInstance()) return
      try {
        val payload = Arguments.createMap().apply {
          if (workRequestId != null) putString("workRequestId", workRequestId) else putNull("workRequestId")
          putString("state", state)
          if (mode != null) putString("mode", mode) else putNull("mode")
        }
        rc
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(EVENT_STATE_CHANGED, payload)
      } catch (_: Throwable) {
        // Ignore if JS event emitter is unavailable during teardown.
      }
    }
  }

  private val executor = Executors.newSingleThreadExecutor()

  override fun getName(): String = MODULE_NAME

  override fun invalidate() {
    executor.shutdownNow()
    super.invalidate()
  }

  @ReactMethod
  fun enqueueSync(mode: String?, promise: Promise) {
    val resolvedMode = if (mode == GmailSyncWorker.MODE_MANUAL) {
      GmailSyncWorker.MODE_MANUAL
    } else {
      GmailSyncWorker.MODE_AUTOMATIC
    }
    executor.execute {
      try {
        val (workRequestId, state) = GmailSyncWorker.enqueueUniqueSync(
          reactContext.applicationContext,
          resolvedMode,
        )
        val result = Arguments.createMap().apply {
          putString("workRequestId", workRequestId)
          putString("state", state?.name ?: WorkInfo.State.ENQUEUED.name)
          putString("mode", resolvedMode)
        }
        emitStateChanged(
          reactContext.applicationContext,
          workRequestId,
          state?.name ?: WorkInfo.State.ENQUEUED.name,
          resolvedMode,
        )
        promise.resolve(result)
      } catch (cause: Throwable) {
        promise.reject("GMAIL_SYNC_ENQUEUE_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun getSyncWorkStatus(promise: Promise) {
    executor.execute {
      try {
        val workInfos = WorkManager.getInstance(reactContext.applicationContext)
          .getWorkInfosForUniqueWork(GmailSyncWorker.UNIQUE_WORK_NAME)
          .get()
        val info = GmailSyncWorker.selectLiveWorkInfo(workInfos)
        val result = Arguments.createMap().apply {
          putBoolean("exists", info != null)
          if (info != null) {
            putString("workRequestId", info.id.toString())
            putString("state", info.state.name)
            putInt("runAttemptCount", info.runAttemptCount)
            val mode = GmailSyncWorker.extractModeFromTags(info)
            if (mode != null) putString("mode", mode) else putNull("mode")
          } else {
            putNull("workRequestId")
            putNull("state")
            putInt("runAttemptCount", 0)
            putNull("mode")
          }
        }
        promise.resolve(result)
      } catch (cause: Throwable) {
        promise.reject("GMAIL_SYNC_STATUS_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun cancelSync(promise: Promise) {
    executor.execute {
      try {
        WorkManager.getInstance(reactContext.applicationContext)
          .cancelUniqueWork(GmailSyncWorker.UNIQUE_WORK_NAME)
          .result
          .get()
        emitStateChanged(reactContext.applicationContext, null, "CANCELLED", null)
        promise.resolve(true)
      } catch (cause: Throwable) {
        promise.reject("GMAIL_SYNC_CANCEL_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun reportTaskResult(workRequestId: String, outcome: String, promise: Promise) {
    GmailSyncWorker.recordOutcome(workRequestId, outcome)
    promise.resolve(true)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required for React Native NativeEventEmitter compatibility.
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required for React Native NativeEventEmitter compatibility.
  }
}
