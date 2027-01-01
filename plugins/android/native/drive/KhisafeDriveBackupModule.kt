package __PACKAGE__.drive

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

/**
 * React Native bridge for the independent Google Drive Automatic Backup WorkManager
 * scheduler and state-based native notifications.
 *
 * Completely independent of Gmail Sync.
 */
class KhisafeDriveBackupModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

  companion object {
    const val MODULE_NAME = "KhisafeDriveBackupModule"
    const val EVENT_STATE_CHANGED = "KhisafeDriveBackupStateChanged"

    fun emitStateChanged(
      context: Context,
      workRequestId: String?,
      state: String,
      source: String?,
      triggerKind: String?,
    ) {
      val app = context.applicationContext as? ReactApplication ?: return
      val rc = app.reactHost?.currentReactContext ?: return
      if (!rc.hasActiveReactInstance()) return
      try {
        val payload = Arguments.createMap().apply {
          if (workRequestId != null) putString("workRequestId", workRequestId) else putNull("workRequestId")
          putString("state", state)
          if (source != null) putString("source", source) else putNull("source")
          if (triggerKind != null) putString("triggerKind", triggerKind) else putNull("triggerKind")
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
  fun scheduleNextBackup(triggerAtEpochMs: Double, promise: Promise) {
    executor.execute {
      try {
        val targetMs = triggerAtEpochMs.toLong()
        val (workRequestId, state) = DriveBackupWorker.scheduleBackupAt(
          reactContext.applicationContext,
          targetMs,
        )
        val result = Arguments.createMap().apply {
          putString("workRequestId", workRequestId)
          putString("state", state?.name ?: WorkInfo.State.ENQUEUED.name)
          putDouble("triggerAtEpochMs", targetMs.toDouble())
        }
        promise.resolve(result)
      } catch (cause: Throwable) {
        promise.reject("DRIVE_BACKUP_SCHEDULE_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun cancelScheduledBackup(promise: Promise) {
    executor.execute {
      try {
        DriveBackupWorker.cancelScheduledWork(reactContext.applicationContext)
        emitStateChanged(
          reactContext.applicationContext,
          null,
          "CANCELLED",
          DriveBackupWorker.SOURCE_AUTOMATIC,
          DriveBackupWorker.TRIGGER_SCHEDULED,
        )
        promise.resolve(true)
      } catch (cause: Throwable) {
        promise.reject("DRIVE_BACKUP_CANCEL_SCHEDULE_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun getBackupWorkStatus(promise: Promise) {
    executor.execute {
      try {
        val workManager = WorkManager.getInstance(reactContext.applicationContext)
        val scheduledInfo = DriveBackupWorker.selectLiveWorkInfo(
          workManager.getWorkInfosForUniqueWork(DriveBackupWorker.SCHEDULED_WORK_NAME).get(),
        )
        val isRunning = scheduledInfo?.state == WorkInfo.State.RUNNING
        val result = Arguments.createMap().apply {
          putBoolean("running", isRunning)
          putBoolean("exists", scheduledInfo != null)
          if (scheduledInfo != null) {
            putString("workRequestId", scheduledInfo.id.toString())
            putString("state", scheduledInfo.state.name)
            putInt("runAttemptCount", scheduledInfo.runAttemptCount)
            putString("scheduledState", scheduledInfo.state.name)
            putString("scheduledWorkRequestId", scheduledInfo.id.toString())
          } else {
            putNull("workRequestId")
            putNull("state")
            putInt("runAttemptCount", 0)
            putNull("scheduledState")
            putNull("scheduledWorkRequestId")
          }
        }
        promise.resolve(result)
      } catch (cause: Throwable) {
        promise.reject("DRIVE_BACKUP_STATUS_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun reportTaskResult(workRequestId: String, outcome: String, promise: Promise) {
    DriveBackupWorker.recordOutcome(workRequestId, outcome)
    promise.resolve(true)
  }

  @ReactMethod
  fun showNotification(state: String, force: Boolean, promise: Promise) {
    try {
      DriveBackupNotifications.showState(reactContext.applicationContext, state, force)
      promise.resolve(true)
    } catch (cause: Throwable) {
      promise.reject("DRIVE_BACKUP_NOTIFICATION_FAILED", cause.message, cause)
    }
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
