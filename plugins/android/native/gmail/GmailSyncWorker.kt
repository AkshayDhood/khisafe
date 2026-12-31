package __PACKAGE__.gmail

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
 * Persistent WorkManager worker that executes the existing Gmail sync coordinator
 * in a headless JS task so syncs survive navigation away, backgrounding, and
 * removal of the app from Android Recent Apps.
 */
class GmailSyncWorker(
  context: Context,
  params: WorkerParameters,
) : CoroutineWorker(context, params) {

  companion object {
    const val UNIQUE_WORK_NAME = "khisafe_gmail_sync_unique"
    const val HEADLESS_TASK_KEY = "KhisafeGmailSyncTask"
    const val INPUT_MODE = "mode"
    const val MODE_MANUAL = "manual"
    const val MODE_AUTOMATIC = "automatic"

    const val OUTCOME_SUCCESS = "success"
    const val OUTCOME_RETRY = "retry"
    const val OUTCOME_FAILED = "failed"
    const val OUTCOME_CANCELLED = "cancelled"

    const val TAG_MODE_PREFIX = "khisafe_gmail_sync_mode:"
    const val MAX_RETRY_ATTEMPTS = 3

    private const val TAG = "KhisafeGmailSyncWorker"
    private const val REACT_INIT_TIMEOUT_MS = 25_000L
    // Stay safely inside WorkManager's 10-minute execution budget per attempt.
    private const val TASK_TIMEOUT_MS = 9 * 60 * 1000L
    private const val BACKOFF_INITIAL_SECONDS = 30L

    private val pendingOutcomes = ConcurrentHashMap<String, String>()

    fun recordOutcome(workRequestId: String, outcome: String) {
      if (workRequestId.isNotBlank()) {
        pendingOutcomes[workRequestId] = outcome
      }
    }

    fun consumeOutcome(workRequestId: String): String? = pendingOutcomes.remove(workRequestId)

    fun enqueueUniqueSync(
      context: Context,
      mode: String,
    ): Pair<String, WorkInfo.State?> {
      val normalizedMode = if (mode == MODE_MANUAL) MODE_MANUAL else MODE_AUTOMATIC
      val workManager = WorkManager.getInstance(context)

      // Check existing work first so we return the active job ID/state without duplicating.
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
        .putString(INPUT_MODE, normalizedMode)
        .build()

      val constraints = Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()

      val request = OneTimeWorkRequestBuilder<GmailSyncWorker>()
        .setInputData(inputData)
        .setConstraints(constraints)
        .addTag("$TAG_MODE_PREFIX$normalizedMode")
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

    fun selectLiveWorkInfo(workInfos: List<WorkInfo>?): WorkInfo? {
      if (workInfos.isNullOrEmpty()) return null
      return workInfos.firstOrNull { it.state == WorkInfo.State.RUNNING }
        ?: workInfos.firstOrNull { it.state == WorkInfo.State.ENQUEUED }
        ?: workInfos.firstOrNull { it.state == WorkInfo.State.BLOCKED }
        ?: workInfos.firstOrNull()
    }

    fun extractModeFromTags(workInfo: WorkInfo?): String? {
      val tag = workInfo?.tags?.firstOrNull { it.startsWith(TAG_MODE_PREFIX) } ?: return null
      return tag.removePrefix(TAG_MODE_PREFIX).takeIf {
        it == MODE_MANUAL || it == MODE_AUTOMATIC
      }
    }
  }

  override suspend fun doWork(): Result {
    val mode = inputData.getString(INPUT_MODE) ?: MODE_AUTOMATIC
    val workRequestId = id.toString()
    pendingOutcomes.remove(workRequestId)

    Log.i(TAG, "Starting Gmail sync worker id=$workRequestId mode=$mode attempt=$runAttemptCount")
    KhisafeGmailSyncModule.emitStateChanged(
      applicationContext,
      workRequestId,
      "RUNNING",
      mode,
    )

    try {
      val reactContext = awaitReactContext()
      if (reactContext == null) {
        Log.w(TAG, "ReactContext unavailable for Gmail sync worker id=$workRequestId")
        return if (runAttemptCount < MAX_RETRY_ATTEMPTS) Result.retry() else Result.failure()
      }

      val outcome = runHeadlessTask(reactContext, workRequestId, mode)
      Log.i(TAG, "Gmail sync worker finished id=$workRequestId outcome=$outcome")

      return when (outcome) {
        OUTCOME_SUCCESS -> {
          KhisafeGmailSyncModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "SUCCEEDED",
            mode,
          )
          Result.success()
        }
        OUTCOME_CANCELLED -> {
          KhisafeGmailSyncModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "CANCELLED",
            mode,
          )
          Result.success()
        }
        OUTCOME_RETRY -> {
          if (runAttemptCount < MAX_RETRY_ATTEMPTS) {
            KhisafeGmailSyncModule.emitStateChanged(
              applicationContext,
              workRequestId,
              "ENQUEUED",
              mode,
            )
            Result.retry()
          } else {
            KhisafeGmailSyncModule.emitStateChanged(
              applicationContext,
              workRequestId,
              "FAILED",
              mode,
            )
            Result.failure()
          }
        }
        else -> {
          KhisafeGmailSyncModule.emitStateChanged(
            applicationContext,
            workRequestId,
            "FAILED",
            mode,
          )
          Result.failure()
        }
      }
    } catch (cancelled: CancellationException) {
      Log.i(TAG, "Gmail sync worker cancelled id=$workRequestId")
      KhisafeGmailSyncModule.emitStateChanged(
        applicationContext,
        workRequestId,
        "CANCELLED",
        mode,
      )
      throw cancelled
    } catch (error: Throwable) {
      Log.e(TAG, "Gmail sync worker error id=$workRequestId", error)
      KhisafeGmailSyncModule.emitStateChanged(
        applicationContext,
        workRequestId,
        if (runAttemptCount < MAX_RETRY_ATTEMPTS) "ENQUEUED" else "FAILED",
        mode,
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
    mode: String,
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
        putString("mode", mode)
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
        Log.w(TAG, "Gmail sync headless task timed out id=$workRequestId")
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
