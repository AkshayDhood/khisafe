package __PACKAGE__.drive

import android.content.Context
import android.util.Log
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
 * Persistent WorkManager worker that executes the existing Google Drive backup
 * coordinator in a headless JS task so scheduled and pending backups survive
 * navigation away, app process death, removal from Recent Apps, and device restarts.
 */
class DriveBackupWorker(
  context: Context,
  params: WorkerParameters,
) : CoroutineWorker(context, params) {

  companion object {
    const val UNIQUE_WORK_NAME = "khisafe_drive_backup_unique"
    const val SCHEDULED_WORK_NAME = "khisafe_drive_backup_scheduled"
    const val HEADLESS_TASK_KEY = "KhisafeDriveBackupTask"

    const val INPUT_SOURCE = "source"
    const val INPUT_TRIGGER_KIND = "triggerKind"
    const val SOURCE_MANUAL = "manual"
    const val SOURCE_AUTOMATIC = "automatic"
    const val TRIGGER_IMMEDIATE = "immediate"
    const val TRIGGER_SCHEDULED = "scheduled"

    const val OUTCOME_SUCCESS = "success"
    const val OUTCOME_RETRY = "retry"
    const val OUTCOME_FAILED = "failed"
    const val OUTCOME_CANCELLED = "cancelled"

    const val TAG_SOURCE_PREFIX = "khisafe_drive_backup_source:"
    const val MAX_RETRY_ATTEMPTS = 3

    private const val TAG = "KhisafeDriveBackupWork"
    private const val REACT_INIT_TIMEOUT_MS = 25_000L
    // Stay safely inside WorkManager's 10-minute execution budget per attempt.
    private const val TASK_TIMEOUT_MS = 9 * 60 * 1000L
    private const val BACKOFF_INITIAL_SECONDS = 30L

    private const val PREFS_NAME = "khisafe_drive_backup_prefs"
    private const val KEY_PENDING_NEXT_TRIGGER_MS = "pending_next_trigger_ms"
    private const val KEY_SCHEDULE_GENERATION = "schedule_generation"
    private const val MIN_DEFERRED_DELAY_MS = 60_000L

    // Single shared lock serializing scheduleBackupAt(), flushPendingScheduledBackup(),
    // and cancelScheduledBackup() so cancellation and deferred enqueues cannot race.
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
      // Never let an older timestamp overwrite a newer pending trigger.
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

    private fun buildScheduledRequest(delayMs: Long) =
      OneTimeWorkRequestBuilder<DriveBackupWorker>()
        .setInputData(
          Data.Builder()
            .putString(INPUT_SOURCE, SOURCE_AUTOMATIC)
            .putString(INPUT_TRIGGER_KIND, TRIGGER_SCHEDULED)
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
          BackoffPolicy.EXPONENTIAL,
          BACKOFF_INITIAL_SECONDS,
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
        Log.i(TAG, "Cancelled scheduled Drive backup gen=$nextGen")
      }
    }

    /**
     * Flushes any persisted deferred next-month trigger by chaining it behind the
     * completing RUNNING worker using ExistingWorkPolicy.APPEND_OR_REPLACE.
     *
     * Returns true if a deferred request was durably enqueued (so the caller MUST
     * return Result.success() to WorkManager to avoid failing the chained request).
     * Never removes pending_next_trigger_ms until enqueueUniqueWork().result.get()
     * returns successfully, and aborts if schedule_generation advanced (cancellation).
     */
    fun flushPendingScheduledBackup(context: Context, expectedGeneration: Long): Boolean {
      synchronized(scheduleLock) {
        val actualGeneration = currentGeneration(context)
        if (actualGeneration != expectedGeneration) {
          Log.i(TAG, "Skipped deferred Drive schedule flush due to cancellation gen=$actualGeneration expected=$expectedGeneration")
          return false
        }
        val pendingTriggerMs = readPendingTriggerMsLocked(context) ?: return false
        val nowMs = System.currentTimeMillis()
        val delayMs = (pendingTriggerMs - nowMs).coerceAtLeast(MIN_DEFERRED_DELAY_MS)
        val workManager = WorkManager.getInstance(context)
        val request = buildScheduledRequest(delayMs)
        return try {
          workManager.enqueueUniqueWork(
            SCHEDULED_WORK_NAME,
            ExistingWorkPolicy.APPEND_OR_REPLACE,
            request,
          ).result.get()
          // Only clear AFTER WorkManager durably accepts the chained request,
          // and only if no newer trigger replaced it in the meantime.
          clearPendingTriggerMsIfAtMostLocked(context, pendingTriggerMs)
          Log.i(TAG, "Flushed deferred Drive backup schedule id=${request.id} delayMs=$delayMs")
          true
        } catch (error: Throwable) {
          Log.e(TAG, "Deferred Drive backup enqueue failed; retaining pending trigger", error)
          false
        }
      }
    }

    fun enqueueUniqueBackup(
      context: Context,
      source: String,
    ): Pair<String, WorkInfo.State?> {
      val normalizedSource = if (source == SOURCE_MANUAL) SOURCE_MANUAL else SOURCE_AUTOMATIC
      val workManager = WorkManager.getInstance(context)

      val existing = selectLiveWorkInfo(
        workManager.getWorkInfosForUniqueWork(UNIQUE_WORK_NAME).get(),
      )
      if (
        existing != null &&
        (existing.state == WorkInfo.State.ENQUEUED ||
          existing.state == WorkInfo.State.RUNNING ||
          existing.state == WorkInfo.State.BLOCKED)
      ) {
        return existing.id.toString() to existing.state
      }

      val inputData = Data.Builder()
        .putString(INPUT_SOURCE, normalizedSource)
        .putString(INPUT_TRIGGER_KIND, TRIGGER_IMMEDIATE)
        .build()

      val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()

      val request = OneTimeWorkRequestBuilder<DriveBackupWorker>()
        .setInputData(inputData)
        .setConstraints(constraints)
        .addTag("$TAG_SOURCE_PREFIX$normalizedSource")
        .setBackoffCriteria(
          BackoffPolicy.EXPONENTIAL,
          BACKOFF_INITIAL_SECONDS,
          TimeUnit.SECONDS,
        )
        .build()

      workManager.enqueueUniqueWork(
        UNIQUE_WORK_NAME,
        ExistingWorkPolicy.KEEP,
        request,
      ).result.get()

      val updated = selectLiveWorkInfo(
        workManager.getWorkInfosForUniqueWork(UNIQUE_WORK_NAME).get(),
      )
      return (updated?.id ?: request.id).toString() to (updated?.state ?: WorkInfo.State.ENQUEUED)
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
        // Never cancel or replace an already RUNNING scheduled backup.
        // Persist the next intended trigger durably so doWork() chains it cleanly
        // via APPEND_OR_REPLACE once the current attempt finishes.
        if (existing?.state == WorkInfo.State.RUNNING) {
          savePendingTriggerMsLocked(context, triggerAtEpochMs)
          Log.i(TAG, "Deferred Drive backup schedule triggerAt=$triggerAtEpochMs while running id=${existing.id}")
          return existing.id.toString() to existing.state
        }

        val delayMs = (triggerAtEpochMs - System.currentTimeMillis()).coerceAtLeast(0L)
        val request = buildScheduledRequest(delayMs)

        workManager.enqueueUniqueWork(
          SCHEDULED_WORK_NAME,
          ExistingWorkPolicy.REPLACE,
          request,
        ).result.get()
        // Only clear any stale pending trigger after WorkManager accepts the new request.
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

    fun extractSourceFromTags(workInfo: WorkInfo?): String? {
      val tag = workInfo?.tags?.firstOrNull { it.startsWith(TAG_SOURCE_PREFIX) } ?: return null
      return tag.removePrefix(TAG_SOURCE_PREFIX).takeIf {
        it == SOURCE_MANUAL || it == SOURCE_AUTOMATIC
      }
    }
  }

  override suspend fun doWork(): Result {
    val source = inputData.getString(INPUT_SOURCE) ?: SOURCE_AUTOMATIC
    val triggerKind = inputData.getString(INPUT_TRIGGER_KIND) ?: TRIGGER_SCHEDULED
    val workRequestId = id.toString()
    val startGeneration = currentGeneration(applicationContext)
    pendingOutcomes.remove(workRequestId)

    Log.i(TAG, "Starting Drive backup worker id=$workRequestId source=$source trigger=$triggerKind attempt=$runAttemptCount")
    KhisafeDriveBackupModule.emitStateChanged(
      applicationContext,
      workRequestId,
      "RUNNING",
      source,
      triggerKind,
    )

    try {
      val reactContext = awaitReactContext()
      if (reactContext == null) {
        Log.w(TAG, "ReactContext unavailable for Drive backup worker id=$workRequestId")
        return if (runAttemptCount < MAX_RETRY_ATTEMPTS) Result.retry() else Result.failure()
      }

      val outcome = runHeadlessTask(reactContext, workRequestId, source, triggerKind)
      Log.i(TAG, "Drive backup worker finished id=$workRequestId outcome=$outcome")

      return when (outcome) {
        OUTCOME_SUCCESS -> {
          if (triggerKind == TRIGGER_SCHEDULED) {
            flushPendingScheduledBackup(applicationContext, startGeneration)
          }
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "SUCCEEDED",
            source,
            triggerKind,
          )
          Result.success()
        }
        OUTCOME_CANCELLED -> {
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "CANCELLED",
            source,
            triggerKind,
          )
          Result.success()
        }
        OUTCOME_RETRY -> {
          if (runAttemptCount < MAX_RETRY_ATTEMPTS) {
            KhisafeDriveBackupModule.emitStateChanged(
              applicationContext,
              workRequestId,
              "ENQUEUED",
              source,
              triggerKind,
            )
            Result.retry()
          } else {
            KhisafeDriveBackupModule.emitStateChanged(
              applicationContext,
              workRequestId,
              "FAILED",
              source,
              triggerKind,
            )
            // After retries are exhausted, keep the next monthly trigger scheduled
            // without looping immediately. Return Result.success() only when a
            // deferred request was chained so APPEND_OR_REPLACE promotes it cleanly.
            if (triggerKind == TRIGGER_SCHEDULED && flushPendingScheduledBackup(applicationContext, startGeneration)) {
              Result.success()
            } else {
              Result.failure()
            }
          }
        }
        else -> {
          KhisafeDriveBackupModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "FAILED",
            source,
            triggerKind,
          )
          // For permanent/non-retryable failures (auth reconnect, vault locked,
          // quota/storage/config), preserve the failure status & event above and
          // still schedule the next monthly attempt when automatic backup stays enabled.
          if (triggerKind == TRIGGER_SCHEDULED && flushPendingScheduledBackup(applicationContext, startGeneration)) {
            Result.success()
          } else {
            Result.failure()
          }
        }
      }
    } catch (cancelled: CancellationException) {
      Log.i(TAG, "Drive backup worker cancelled id=$workRequestId")
      KhisafeDriveBackupModule.emitStateChanged(
        applicationContext,
        workRequestId,
        "CANCELLED",
        source,
        triggerKind,
      )
      throw cancelled
    } catch (error: Throwable) {
      Log.e(TAG, "Drive backup worker error id=$workRequestId", error)
      KhisafeDriveBackupModule.emitStateChanged(
        applicationContext,
        workRequestId,
        if (runAttemptCount < MAX_RETRY_ATTEMPTS) "ENQUEUED" else "FAILED",
        source,
        triggerKind,
      )
      return if (runAttemptCount < MAX_RETRY_ATTEMPTS) Result.retry() else Result.failure()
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
    source: String,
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
        putString("source", source)
        putString("triggerKind", triggerKind)
        putInt("runAttemptCount", runAttemptCount)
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
        Log.w(TAG, "Drive backup headless task timed out id=$workRequestId")
        return OUTCOME_RETRY
      }
      return consumeOutcome(workRequestId) ?: OUTCOME_RETRY
    } finally {
      withContext(Dispatchers.Main) {
        taskContext.removeTaskEventListener(listener)
      }
    }
  }
}
