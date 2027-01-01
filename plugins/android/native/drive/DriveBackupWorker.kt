package __PACKAGE__.drive

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Independent WorkManager worker for Google Drive Automatic Backup.
 *
 * Uses unique OneTimeWorkRequest scheduling for calendar-based monthly execution
 * (1st of every month at 8:30 AM device local time) with NetworkType.CONNECTED constraint.
 * Executes the shared backup engine via a headless JS task so automatic backups run
 * without requiring an active UI runtime and survive process death, Recent Apps removal,
 * and device restarts.
 *
 * Completely independent of Gmail Sync.
 */
class DriveBackupWorker(
  context: Context,
  params: WorkerParameters,
) : CoroutineWorker(context, params) {

  companion object {
    const val SCHEDULED_WORK_NAME = "khisafe_drive_backup_scheduled"
    const val HEADLESS_TASK_KEY = "KhisafeDriveBackupTask"

    const val INPUT_SOURCE = "source"
    const val INPUT_TRIGGER_KIND = "triggerKind"
    const val SOURCE_AUTOMATIC = "automatic"
    const val TRIGGER_SCHEDULED = "scheduled"
    const val TRIGGER_RETRY = "retry"

    const val OUTCOME_SUCCESS = "success"
    const val OUTCOME_RETRY_1M = "retry_1m"
    const val OUTCOME_RETRY_2M = "retry_2m"
    const val OUTCOME_WAIT_NETWORK = "wait_network"
    const val OUTCOME_BUSY = "busy"
    const val OUTCOME_FAILED = "failed"
    const val OUTCOME_CANCELLED = "cancelled"

    const val TAG_SOURCE_PREFIX = "khisafe_drive_backup_source:"

    private const val REACT_INIT_TIMEOUT_MS = 25_000L
    // Stay safely inside WorkManager's 10-minute execution budget per attempt.
    private const val TASK_TIMEOUT_MS = 9 * 60 * 1000L
    private const val NETWORK_WAIT_BACKOFF_SECONDS = 30L
    private const val RETRY_DELAY_1M_MS = 60_000L
    private const val RETRY_DELAY_2M_MS = 120_000L

    private const val PREFS_NAME = "khisafe_drive_backup_prefs"
    private const val KEY_PENDING_NEXT_TRIGGER_MS = "pending_next_trigger_ms"
    private const val KEY_SCHEDULE_GENERATION = "schedule_generation"
    private const val MIN_DEFERRED_DELAY_MS = 60_000L

    // Serializes schedule/cancel/flush operations so cancellation cannot race with enqueues.
    private val scheduleLock = Any()

    private val pendingOutcomes = ConcurrentHashMap<String, String>()

    fun recordOutcome(workRequestId: String, outcome: String) {
      if (workRequestId.isNotBlank()) {
        pendingOutcomes[workRequestId] = outcome
      }
    }

    fun consumeOutcome(workRequestId: String): String? = pendingOutcomes.remove(workRequestId)

    private fun prefs(context: Context) =
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun currentGeneration(context: Context): Long =
      prefs(context).getLong(KEY_SCHEDULE_GENERATION, 0L)

    private fun savePendingTriggerMsLocked(context: Context, triggerAtEpochMs: Long) {
      if (triggerAtEpochMs <= 0L) return
      val sp = prefs(context)
      val existing = sp.getLong(KEY_PENDING_NEXT_TRIGGER_MS, 0L)
      if (existing > triggerAtEpochMs) return
      sp.edit()
        .putLong(KEY_PENDING_NEXT_TRIGGER_MS, triggerAtEpochMs)
        .commit()
    }

    private fun readPendingTriggerMsLocked(context: Context): Long? {
      val sp = prefs(context)
      if (!sp.contains(KEY_PENDING_NEXT_TRIGGER_MS)) return null
      return sp.getLong(KEY_PENDING_NEXT_TRIGGER_MS, 0L).takeIf { it > 0L }
    }

    private fun clearPendingTriggerMsIfAtMostLocked(context: Context, maxTriggerMs: Long) {
      val sp = prefs(context)
      val current = sp.getLong(KEY_PENDING_NEXT_TRIGGER_MS, 0L)
      if (current in 1L..maxTriggerMs) {
        sp.edit().remove(KEY_PENDING_NEXT_TRIGGER_MS).commit()
      }
    }

    private fun clearPendingTriggerMsLocked(context: Context) {
      prefs(context).edit().remove(KEY_PENDING_NEXT_TRIGGER_MS).commit()
    }

    private fun buildRequest(delayMs: Long, triggerKind: String) =
      OneTimeWorkRequestBuilder<DriveBackupWorker>()
        .setInputData(
          Data.Builder()
            .putString(INPUT_SOURCE, SOURCE_AUTOMATIC)
            .putString(INPUT_TRIGGER_KIND, triggerKind)
            .build(),
        )
        .setConstraints(
          Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build(),
        )
        .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
        .addTag("$TAG_SOURCE_PREFIX$SOURCE_AUTOMATIC")
        .setBackoffCriteria(
          BackoffPolicy.LINEAR,
          NETWORK_WAIT_BACKOFF_SECONDS,
          TimeUnit.SECONDS,
        )
        .build()

    fun cancelScheduledWork(context: Context) {
      synchronized(scheduleLock) {
        val nextGen = currentGeneration(context) + 1L
        prefs(context).edit()
          .putLong(KEY_SCHEDULE_GENERATION, nextGen)
          .remove(KEY_PENDING_NEXT_TRIGGER_MS)
          .commit()
        WorkManager.getInstance(context)
          .cancelUniqueWork(SCHEDULED_WORK_NAME)
          .result
          .get()
      }
    }

    private fun enqueueDelayedRetry(
      context: Context,
      delayMs: Long,
      expectedGeneration: Long,
    ): Boolean {
      synchronized(scheduleLock) {
        if (currentGeneration(context) != expectedGeneration) {
          return false
        }
        val workManager = WorkManager.getInstance(context)
        val request = buildRequest(delayMs, TRIGGER_RETRY)
        return try {
          workManager.enqueueUniqueWork(
            SCHEDULED_WORK_NAME,
            ExistingWorkPolicy.APPEND_OR_REPLACE,
            request,
          ).result.get()
          true
        } catch (_: Throwable) {
          false
        }
      }
    }

    fun flushPendingScheduledBackup(context: Context, expectedGeneration: Long): Boolean {
      synchronized(scheduleLock) {
        if (currentGeneration(context) != expectedGeneration) {
          return false
        }
        val pendingTriggerMs = readPendingTriggerMsLocked(context) ?: return false
        val nowMs = System.currentTimeMillis()
        val delayMs = (pendingTriggerMs - nowMs).coerceAtLeast(MIN_DEFERRED_DELAY_MS)
        val workManager = WorkManager.getInstance(context)
        val request = buildRequest(delayMs, TRIGGER_SCHEDULED)
        return try {
          workManager.enqueueUniqueWork(
            SCHEDULED_WORK_NAME,
            ExistingWorkPolicy.APPEND_OR_REPLACE,
            request,
          ).result.get()
          clearPendingTriggerMsIfAtMostLocked(context, pendingTriggerMs)
          true
        } catch (_: Throwable) {
          false
        }
      }
    }

    fun scheduleBackupAt(
      context: Context,
      triggerAtEpochMs: Long,
    ): Pair<String, WorkInfo.State?> {
      synchronized(scheduleLock) {
        val workManager = WorkManager.getInstance(context)
        val existing = selectLiveWorkInfo(
          workManager.getWorkInfosForUniqueWork(SCHEDULED_WORK_NAME).get(),
        )
        // Never cancel or replace an already RUNNING automatic backup.
        // Persist the next intended trigger so doWork() chains it cleanly once finished.
        if (existing?.state == WorkInfo.State.RUNNING) {
          savePendingTriggerMsLocked(context, triggerAtEpochMs)
          return existing.id.toString() to existing.state
        }

        val delayMs = (triggerAtEpochMs - System.currentTimeMillis()).coerceAtLeast(0L)
        val request = buildRequest(delayMs, TRIGGER_SCHEDULED)

        workManager.enqueueUniqueWork(
          SCHEDULED_WORK_NAME,
          ExistingWorkPolicy.REPLACE,
          request,
        ).result.get()
        clearPendingTriggerMsLocked(context)

        val updated = selectLiveWorkInfo(
          workManager.getWorkInfosForUniqueWork(SCHEDULED_WORK_NAME).get(),
        )
        return (updated?.id ?: request.id).toString() to (updated?.state ?: WorkInfo.State.ENQUEUED)
      }
    }

    fun selectLiveWorkInfo(workInfos: List<WorkInfo>?): WorkInfo? {
      if (workInfos.isNullOrEmpty()) return null
      return workInfos.firstOrNull { it.state == WorkInfo.State.RUNNING }
        ?: workInfos.firstOrNull { it.state == WorkInfo.State.ENQUEUED }
        ?: workInfos.firstOrNull { it.state == WorkInfo.State.BLOCKED }
        ?: workInfos.firstOrNull()
    }
  }

  override suspend fun doWork(): Result {
    val triggerKind = inputData.getString(INPUT_TRIGGER_KIND) ?: TRIGGER_SCHEDULED
    val workRequestId = id.toString()
    val startGeneration = currentGeneration(applicationContext)
    pendingOutcomes.remove(workRequestId)

    KhisafeDriveBackupModule.emitStateChanged(
      applicationContext,
      workRequestId,
      "RUNNING",
      SOURCE_AUTOMATIC,
      triggerKind,
    )

    try {
      val reactContext = awaitReactContext()
      if (reactContext == null) {
        KhisafeDriveBackupModule.emitStateChanged(
          applicationContext,
          workRequestId,
          "ENQUEUED",
          SOURCE_AUTOMATIC,
          triggerKind,
        )
        return Result.retry()
      }

      val outcome = runHeadlessTask(reactContext, workRequestId, triggerKind)

      return when (outcome) {
        OUTCOME_SUCCESS -> {
          flushPendingScheduledBackup(applicationContext, startGeneration)
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "SUCCEEDED",
            SOURCE_AUTOMATIC,
            triggerKind,
          )
          Result.success()
        }
        OUTCOME_CANCELLED -> {
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "CANCELLED",
            SOURCE_AUTOMATIC,
            triggerKind,
          )
          Result.success()
        }
        OUTCOME_RETRY_1M -> {
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "ENQUEUED",
            SOURCE_AUTOMATIC,
            TRIGGER_RETRY,
          )
          // Schedule exact 1-minute retry as a new chained request so WorkManager
          // backoff never overrides the 3-attempt business limit.
          if (enqueueDelayedRetry(applicationContext, RETRY_DELAY_1M_MS, startGeneration)) {
            Result.success()
          } else {
            Result.failure()
          }
        }
        OUTCOME_RETRY_2M -> {
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "ENQUEUED",
            SOURCE_AUTOMATIC,
            TRIGGER_RETRY,
          )
          if (enqueueDelayedRetry(applicationContext, RETRY_DELAY_2M_MS, startGeneration)) {
            Result.success()
          } else {
            Result.failure()
          }
        }
        OUTCOME_WAIT_NETWORK -> {
          // Network loss is an environmental constraint, NOT a backup failure.
          // Do not consume a retry attempt and do not notify repeatedly.
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "ENQUEUED",
            SOURCE_AUTOMATIC,
            triggerKind,
          )
          Result.retry()
        }
        OUTCOME_BUSY -> {
          // Manual backup or restore holds the shared operation lock.
          // Preserve this scheduled opportunity without consuming a retry attempt.
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "ENQUEUED",
            SOURCE_AUTOMATIC,
            triggerKind,
          )
          Result.retry()
        }
        else -> {
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "FAILED",
            SOURCE_AUTOMATIC,
            triggerKind,
          )
          if (flushPendingScheduledBackup(applicationContext, startGeneration)) {
            Result.success()
          } else {
            Result.failure()
          }
        }
      }
    } catch (cancelled: CancellationException) {
      KhisafeDriveBackupModule.emitStateChanged(
        applicationContext,
        workRequestId,
        "CANCELLED",
        SOURCE_AUTOMATIC,
        triggerKind,
      )
      throw cancelled
    } catch (_: Throwable) {
      KhisafeDriveBackupModule.emitStateChanged(
        applicationContext,
        workRequestId,
        "ENQUEUED",
        SOURCE_AUTOMATIC,
        triggerKind,
      )
      return Result.retry()
    }
  }

  private suspend fun awaitReactContext(): ReactContext? {
    val application = applicationContext as? ReactApplication ?: return null
    val reactHost = application.reactHost ?: return null

    reactHost.currentReactContext?.let { existing ->
      if (existing.hasActiveReactInstance()) return existing
    }

    val deferred = CompletableDeferred<ReactContext>()
    val listener = object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        if (!deferred.isCompleted) {
          deferred.complete(context)
        }
      }
    }

    withContext(Dispatchers.Main) {
      reactHost.addReactInstanceEventListener(listener)
      val current = reactHost.currentReactContext
      if (current != null && current.hasActiveReactInstance() && !deferred.isCompleted) {
        deferred.complete(current)
      } else {
        reactHost.start()
      }
    }

    return try {
      withTimeoutOrNull(REACT_INIT_TIMEOUT_MS) { deferred.await() }
    } finally {
      withContext(Dispatchers.Main) {
        reactHost.removeReactInstanceEventListener(listener)
      }
    }
  }

  private suspend fun runHeadlessTask(
    reactContext: ReactContext,
    workRequestId: String,
    triggerKind: String,
  ): String {
    val taskContext = HeadlessJsTaskContext.getInstance(reactContext)
    val finished = CompletableDeferred<Unit>()
    var startedTaskId = -1

    val listener = object : HeadlessJsTaskEventListener {
      override fun onHeadlessJsTaskStart(taskId: Int) = Unit
      override fun onHeadlessJsTaskFinish(taskId: Int) {
        if (taskId == startedTaskId && !finished.isCompleted) {
          finished.complete(Unit)
        }
      }
    }

    withContext(Dispatchers.Main) {
      taskContext.addTaskEventListener(listener)
      val payload = Arguments.createMap().apply {
        putString("workRequestId", workRequestId)
        putString("triggerKind", triggerKind)
      }
      val config = HeadlessJsTaskConfig(
        taskKey = HEADLESS_TASK_KEY,
        data = payload,
        timeout = TASK_TIMEOUT_MS,
        isAllowedInForeground = true,
      )
      startedTaskId = taskContext.startTask(config)
    }

    try {
      val completed = withTimeoutOrNull(TASK_TIMEOUT_MS + 10_000L) {
        finished.await()
        true
      }
      if (completed != true) {
        return OUTCOME_WAIT_NETWORK
      }
      return consumeOutcome(workRequestId) ?: OUTCOME_WAIT_NETWORK
    } finally {
      withContext(Dispatchers.Main) {
        taskContext.removeTaskEventListener(listener)
      }
    }
  }
}
