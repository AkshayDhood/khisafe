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
      cycleId: String? = null,
    ) {
      val app = context.applicationContext as? ReactApplication ?: return
      val rc = app.reactHost?.currentReactContext ?: return
      if (!rc.hasActiveReactInstance()) return
      try {
        val payload = Arguments.createMap().apply {
          if (workRequestId != null) putString("workRequestId", workRequestId) else putNull("workRequestId")
          putString("state", state)
          if (mode != null) putString("mode", mode) else putNull("mode")
          if (cycleId != null) putString("cycleId", cycleId) else putNull("cycleId")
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
  fun scheduleGmailSync(intervalHours: Double, triggerAtEpochMs: Double, promise: Promise) {
    executor.execute {
      try {
        val clampedHours = GmailSyncWorker.clampIntervalHours(intervalHours.toInt())
        val targetMs = triggerAtEpochMs.toLong()
        val (workRequestId, state) = GmailSyncWorker.scheduleSyncAt(
          reactContext.applicationContext,
          clampedHours,
          targetMs,
        )
        val result = Arguments.createMap().apply {
          if (workRequestId != null) putString("workRequestId", workRequestId) else putNull("workRequestId")
          putString("state", state?.name ?: WorkInfo.State.ENQUEUED.name)
          putInt("intervalHours", clampedHours)
          putDouble("triggerAtEpochMs", targetMs.toDouble())
        }
        promise.resolve(result)
      } catch (cause: Throwable) {
        promise.reject("GMAIL_SYNC_SCHEDULE_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun rescheduleGmailSync(triggerAtEpochMs: Double, promise: Promise) {
    executor.execute {
      try {
        val targetMs = triggerAtEpochMs.toLong()
        val (workRequestId, state) = GmailSyncWorker.rescheduleSyncAt(
          reactContext.applicationContext,
          targetMs,
        )
        val result = Arguments.createMap().apply {
          if (workRequestId != null) putString("workRequestId", workRequestId) else putNull("workRequestId")
          putString("state", state?.name ?: WorkInfo.State.ENQUEUED.name)
          putDouble("triggerAtEpochMs", targetMs.toDouble())
        }
        promise.resolve(result)
      } catch (cause: Throwable) {
        promise.reject("GMAIL_SYNC_RESCHEDULE_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun cancelGmailSyncSchedule(promise: Promise) {
    executor.execute {
      try {
        GmailSyncWorker.cancelScheduledWork(reactContext.applicationContext)
        promise.resolve(true)
      } catch (cause: Throwable) {
        promise.reject("GMAIL_SYNC_CANCEL_SCHEDULE_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun getGmailScheduleStatus(promise: Promise) {
    executor.execute {
      try {
        val status = GmailSyncWorker.getScheduleStatus(reactContext.applicationContext)
        val result = Arguments.createMap().apply {
          putBoolean("enabled", status.enabled)
          putInt("intervalHours", status.intervalHours)
          putDouble("generation", status.generation.toDouble())
          putDouble("lastCycleCompletedAtMs", status.lastCycleCompletedAtMs.toDouble())
          if (status.lastCycleOutcome != null) putString("lastCycleOutcome", status.lastCycleOutcome) else putNull("lastCycleOutcome")
          putDouble("nextScheduledAtMs", status.nextScheduledAtMs.toDouble())
          if (status.activeCycleId != null) putString("activeCycleId", status.activeCycleId) else putNull("activeCycleId")
          putBoolean("isRunning", status.isRunning)
          if (status.scheduledWorkRequestId != null) putString("scheduledWorkRequestId", status.scheduledWorkRequestId) else putNull("scheduledWorkRequestId")
          if (status.scheduledState != null) putString("scheduledState", status.scheduledState) else putNull("scheduledState")
          if (status.immediateWorkRequestId != null) putString("immediateWorkRequestId", status.immediateWorkRequestId) else putNull("immediateWorkRequestId")
          if (status.immediateState != null) putString("immediateState", status.immediateState) else putNull("immediateState")
        }
        promise.resolve(result)
      } catch (cause: Throwable) {
        promise.reject("GMAIL_SCHEDULE_STATUS_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun getSyncWorkStatus(promise: Promise) {
    executor.execute {
      try {
        val status = GmailSyncWorker.getScheduleStatus(reactContext.applicationContext)
        val wm = WorkManager.getInstance(reactContext.applicationContext)
        val immediateInfo = GmailSyncWorker.selectLiveWorkInfo(
          wm.getWorkInfosForUniqueWork(GmailSyncWorker.UNIQUE_WORK_NAME).get(),
        )
        val scheduledInfo = GmailSyncWorker.selectLiveWorkInfo(
          wm.getWorkInfosForUniqueWork(GmailSyncWorker.SCHEDULED_WORK_NAME).get(),
        )
        val activeInfo = when {
          immediateInfo?.state == WorkInfo.State.RUNNING -> immediateInfo
          scheduledInfo?.state == WorkInfo.State.RUNNING -> scheduledInfo
          immediateInfo?.state == WorkInfo.State.ENQUEUED -> immediateInfo
          immediateInfo?.state == WorkInfo.State.BLOCKED -> immediateInfo
          else -> immediateInfo
        }
        val result = Arguments.createMap().apply {
          putBoolean("exists", activeInfo != null)
          putBoolean("isRunning", status.isRunning)
          putDouble("lastCycleCompletedAtMs", status.lastCycleCompletedAtMs.toDouble())
          putDouble("nextScheduledAtMs", status.nextScheduledAtMs.toDouble())
          if (status.activeCycleId != null) putString("activeCycleId", status.activeCycleId) else putNull("activeCycleId")
          if (activeInfo != null) {
            putString("workRequestId", activeInfo.id.toString())
            putString("state", activeInfo.state.name)
            putInt("runAttemptCount", activeInfo.runAttemptCount)
            val mode = GmailSyncWorker.extractModeFromTags(activeInfo)
            if (mode != null) putString("mode", mode) else putNull("mode")
          } else {
            putNull("workRequestId")
            putNull("state")
            putInt("runAttemptCount", 0)
            putNull("mode")
          }
          if (scheduledInfo != null) {
            putString("scheduledState", scheduledInfo.state.name)
            putString("scheduledWorkRequestId", scheduledInfo.id.toString())
          } else {
            putNull("scheduledState")
            putNull("scheduledWorkRequestId")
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
        GmailSyncWorker.cancelAllWork(reactContext.applicationContext)
        emitStateChanged(reactContext.applicationContext, null, "CANCELLED", null)
        promise.resolve(true)
      } catch (cause: Throwable) {
        promise.reject("GMAIL_SYNC_CANCEL_FAILED", cause.message, cause)
      }
    }
  }

  @ReactMethod
  fun reportTaskResult(
    workRequestId: String,
    outcome: String,
    completedAtMs: Double,
    disableSchedule: Boolean,
    promise: Promise,
  ) {
    GmailSyncWorker.recordOutcome(
      workRequestId = workRequestId,
      outcome = outcome,
      completedAtMs = completedAtMs.toLong(),
      disableSchedule = disableSchedule,
    )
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
