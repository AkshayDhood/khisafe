package __PACKAGE__.gmail

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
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
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Dedicated, persistent WorkManager worker and scheduler for Gmail bank-transaction sync.
 *
 * Design guarantees:
 * - Two isolated unique work chains:
 *   1. [UNIQUE_WORK_NAME] for immediate manual or overdue recovery syncs.
 *   2. [SCHEDULED_WORK_NAME] for recurring delayed syncs anchored to last cycle completion.
 * - Single authoritative retry controller lives inside Headless JS (exact 3 total attempts).
 *   This worker NEVER returns [Result.retry] and sets NO WorkManager network constraints so a
 *   cycle cannot wait indefinitely or multiply retry counts.
 * - Atomic single-flight execution guarded by [scheduleLock], [inProcessRunning], persisted
 *   [KEY_ACTIVE_CYCLE_ID], and WorkManager unique work state.
 * - Monotonic [KEY_SCHEDULE_GENERATION] prevents stale workers from overwriting newer schedules,
 *   resurrecting cancelled/disabled schedules, or releasing another cycle's lock.
 */
class GmailSyncWorker(
  context: Context,
  params: WorkerParameters,
) : CoroutineWorker(context, params) {

  data class TaskOutcome(
    val outcome: String,
    val completedAtMs: Long,
    val disableSchedule: Boolean,
  )

  data class ScheduleStatus(
    val enabled: Boolean,
    val intervalHours: Int,
    val generation: Long,
    val lastCycleCompletedAtMs: Long,
    val lastCycleOutcome: String?,
    val nextScheduledAtMs: Long,
    val activeCycleId: String?,
    val isRunning: Boolean,
    val scheduledWorkRequestId: String?,
    val scheduledState: String?,
    val immediateWorkRequestId: String?,
    val immediateState: String?,
  )

  companion object {
    const val UNIQUE_WORK_NAME = "khisafe_gmail_sync_unique"
    const val SCHEDULED_WORK_NAME = "khisafe_gmail_sync_scheduled"
    const val HEADLESS_TASK_KEY = "KhisafeGmailSyncTask"

    const val INPUT_MODE = "mode"
    const val INPUT_TRIGGER_KIND = "triggerKind"
    const val INPUT_CYCLE_ID = "cycleId"
    const val INPUT_GENERATION = "generation"

    const val MODE_MANUAL = "manual"
    const val MODE_AUTOMATIC = "automatic"
    const val TRIGGER_IMMEDIATE = "immediate"
    const val TRIGGER_SCHEDULED = "scheduled"

    const val OUTCOME_SUCCESS = "success"
    const val OUTCOME_PARTIAL = "partial"
    const val OUTCOME_FAILED = "failed"
    const val OUTCOME_CANCELLED = "cancelled"
    const val OUTCOME_AUTH_REQUIRED = "auth_required"

    const val TAG_MODE_PREFIX = "khisafe_gmail_sync_mode:"
    const val DEFAULT_INTERVAL_HOURS = 6
    const val MIN_INTERVAL_HOURS = 1
    const val MAX_INTERVAL_HOURS = 12
    const val HOUR_MS = 60L * 60L * 1000L
    const val MIN_OVERDUE_DELAY_MS = 5_000L

    private const val PREFS_NAME = "khisafe_gmail_sync_prefs"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_INTERVAL_HOURS = "interval_hours"
    private const val KEY_SCHEDULE_GENERATION = "schedule_generation"
    private const val KEY_LAST_CYCLE_COMPLETED_AT_MS = "last_cycle_completed_at_ms"
    private const val KEY_LAST_CYCLE_OUTCOME = "last_cycle_outcome"
    private const val KEY_NEXT_SCHEDULED_AT_MS = "next_scheduled_at_ms"
    private const val KEY_ACTIVE_CYCLE_ID = "active_cycle_id"
    private const val KEY_PENDING_RESCHEDULE = "pending_reschedule"

    private const val REACT_INIT_TIMEOUT_MS = 25_000L
    // Stay safely inside WorkManager's 10-minute execution budget for all 3 bounded attempts.
    private const val TASK_TIMEOUT_MS = 9 * 60 * 1000L

    private val scheduleLock = Any()
    private val inProcessRunning = AtomicBoolean(false)
    private val pendingOutcomes = ConcurrentHashMap<String, TaskOutcome>()

    private fun prefs(context: Context) =
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun clampIntervalHours(hours: Int): Int = hours.coerceIn(MIN_INTERVAL_HOURS, MAX_INTERVAL_HOURS)

    private fun normalizeCycleAnchorMs(anchorMs: Long, nowMs: Long): Long =
      if (anchorMs > nowMs) nowMs else anchorMs

    fun recordOutcome(
      workRequestId: String,
      outcome: String,
      completedAtMs: Long = System.currentTimeMillis(),
      disableSchedule: Boolean = false,
    ) {
      if (workRequestId.isNotBlank()) {
        pendingOutcomes[workRequestId] = TaskOutcome(
          outcome = outcome,
          completedAtMs = if (completedAtMs > 0L) completedAtMs else System.currentTimeMillis(),
          disableSchedule = disableSchedule || outcome == OUTCOME_AUTH_REQUIRED,
        )
      }
    }

    fun consumeOutcome(workRequestId: String): TaskOutcome? = pendingOutcomes.remove(workRequestId)

    private fun buildRequest(
      mode: String,
      triggerKind: String,
      cycleId: String,
      generation: Long,
      delayMs: Long = 0L,
    ) =
      OneTimeWorkRequestBuilder<GmailSyncWorker>()
        .setInputData(
          Data.Builder()
            .putString(INPUT_MODE, mode)
            .putString(INPUT_TRIGGER_KIND, triggerKind)
            .putString(INPUT_CYCLE_ID, cycleId)
            .putLong(INPUT_GENERATION, generation)
            .build(),
        )
        .addTag("$TAG_MODE_PREFIX$mode")
        .apply {
          if (delayMs > 0L) {
            setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
          }
        }
        .build()

    private fun isLiveState(state: WorkInfo.State?): Boolean =
      state == WorkInfo.State.RUNNING ||
        state == WorkInfo.State.ENQUEUED ||
        state == WorkInfo.State.BLOCKED

    private fun hasOtherRunningWork(
      workManager: WorkManager,
      excludeWorkRequestId: String? = null,
    ): Boolean {
      val immediate = selectLiveWorkInfo(
        workManager.getWorkInfosForUniqueWork(UNIQUE_WORK_NAME).get(),
      )
      val scheduled = selectLiveWorkInfo(
        workManager.getWorkInfosForUniqueWork(SCHEDULED_WORK_NAME).get(),
      )
      val immediateRunning =
        immediate?.state == WorkInfo.State.RUNNING && immediate.id.toString() != excludeWorkRequestId
      val scheduledRunning =
        scheduled?.state == WorkInfo.State.RUNNING && scheduled.id.toString() != excludeWorkRequestId
      return immediateRunning || scheduledRunning
    }

    private fun tryAcquireCycleLock(
      context: Context,
      workManager: WorkManager,
      cycleId: String,
      workRequestId: String,
    ): Boolean {
      synchronized(scheduleLock) {
        val sp = prefs(context)
        val existingOwner = sp.getString(KEY_ACTIVE_CYCLE_ID, null)?.takeIf { it.isNotBlank() }
        if (existingOwner != null && existingOwner != cycleId) {
          // Recover from process death only when no legitimate worker is actively running.
          if (inProcessRunning.get() || hasOtherRunningWork(workManager, workRequestId)) {
            return false
          }
        }
        if (!inProcessRunning.compareAndSet(false, true)) {
          return false
        }
        sp.edit().putString(KEY_ACTIVE_CYCLE_ID, cycleId).commit()
        return true
      }
    }

    private fun releaseCycleLockIfOwned(context: Context, cycleId: String) {
      synchronized(scheduleLock) {
        val sp = prefs(context)
        val currentOwner = sp.getString(KEY_ACTIVE_CYCLE_ID, null)
        if (currentOwner == cycleId) {
          sp.edit().remove(KEY_ACTIVE_CYCLE_ID).commit()
          inProcessRunning.set(false)
        }
      }
    }

    fun enqueueUniqueSync(
      context: Context,
      mode: String,
    ): Pair<String, WorkInfo.State?> {
      val normalizedMode = if (mode == MODE_MANUAL) MODE_MANUAL else MODE_AUTOMATIC
      val workManager = WorkManager.getInstance(context)

      synchronized(scheduleLock) {
        // Strict single-flight: if either immediate or scheduled work is already running,
        // return that live work without launching a second cycle.
        val scheduled = selectLiveWorkInfo(
          workManager.getWorkInfosForUniqueWork(SCHEDULED_WORK_NAME).get(),
        )
        if (scheduled?.state == WorkInfo.State.RUNNING) {
          return scheduled.id.toString() to scheduled.state
        }
        val existing = selectLiveWorkInfo(
          workManager.getWorkInfosForUniqueWork(UNIQUE_WORK_NAME).get(),
        )
        if (existing != null && isLiveState(existing.state)) {
          return existing.id.toString() to existing.state
        }

        val sp = prefs(context)
        val generation = sp.getLong(KEY_SCHEDULE_GENERATION, 0L)
        val cycleId = UUID.randomUUID().toString()
        val request = buildRequest(
          mode = normalizedMode,
          triggerKind = TRIGGER_IMMEDIATE,
          cycleId = cycleId,
          generation = generation,
          delayMs = 0L,
        )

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
    }

    /**
     * Configures the Gmail recurring interval and schedules the next cycle.
     * If a cycle is currently running, stores [KEY_PENDING_RESCHEDULE] so the new interval
     * takes effect cleanly when the active cycle completes without starting a second sync.
     */
    fun scheduleSyncAt(
      context: Context,
      intervalHours: Int,
      triggerAtEpochMs: Long,
    ): Pair<String?, WorkInfo.State?> {
      val clampedHours = clampIntervalHours(intervalHours)
      val workManager = WorkManager.getInstance(context)

      synchronized(scheduleLock) {
        val sp = prefs(context)
        val nextGeneration = sp.getLong(KEY_SCHEDULE_GENERATION, 0L) + 1L
        val nowMs = System.currentTimeMillis()
        val maxTargetMs = nowMs + clampedHours * HOUR_MS
        val targetMs = triggerAtEpochMs.coerceIn(nowMs + MIN_OVERDUE_DELAY_MS, maxTargetMs)

        val immediate = selectLiveWorkInfo(
          workManager.getWorkInfosForUniqueWork(UNIQUE_WORK_NAME).get(),
        )
        val scheduled = selectLiveWorkInfo(
          workManager.getWorkInfosForUniqueWork(SCHEDULED_WORK_NAME).get(),
        )
        val isAnyRunning =
          inProcessRunning.get() ||
            immediate?.state == WorkInfo.State.RUNNING ||
            scheduled?.state == WorkInfo.State.RUNNING

        if (isAnyRunning) {
          // Do not interrupt the running cycle; apply the new interval when it completes.
          val editor = sp.edit()
            .putBoolean(KEY_ENABLED, true)
            .putInt(KEY_INTERVAL_HOURS, clampedHours)
            .putBoolean(KEY_PENDING_RESCHEDULE, true)
          if (sp.getString(KEY_LAST_CYCLE_OUTCOME, null) == OUTCOME_AUTH_REQUIRED) {
            editor.remove(KEY_LAST_CYCLE_OUTCOME)
          }
          editor.commit()
          val live = if (immediate?.state == WorkInfo.State.RUNNING) immediate else scheduled
          return live?.id?.toString() to live?.state
        }

        val delayMs = (targetMs - nowMs).coerceAtLeast(0L)
        val cycleId = UUID.randomUUID().toString()
        val request = buildRequest(
          mode = MODE_AUTOMATIC,
          triggerKind = TRIGGER_SCHEDULED,
          cycleId = cycleId,
          generation = nextGeneration,
          delayMs = delayMs,
        )

        workManager.enqueueUniqueWork(
          SCHEDULED_WORK_NAME,
          ExistingWorkPolicy.REPLACE,
          request,
        ).result.get()

        val existingLastCycleMs = sp.getLong(KEY_LAST_CYCLE_COMPLETED_AT_MS, 0L)
        val editor = sp.edit()
          .putBoolean(KEY_ENABLED, true)
          .putInt(KEY_INTERVAL_HOURS, clampedHours)
          .putLong(KEY_SCHEDULE_GENERATION, nextGeneration)
          .putLong(KEY_NEXT_SCHEDULED_AT_MS, targetMs)
          .putBoolean(KEY_PENDING_RESCHEDULE, false)
        if (existingLastCycleMs > nowMs) {
          editor.putLong(KEY_LAST_CYCLE_COMPLETED_AT_MS, nowMs)
        }
        if (sp.getString(KEY_LAST_CYCLE_OUTCOME, null) == OUTCOME_AUTH_REQUIRED) {
          editor.remove(KEY_LAST_CYCLE_OUTCOME)
        }
        editor.commit()

        val updated = selectLiveWorkInfo(
          workManager.getWorkInfosForUniqueWork(SCHEDULED_WORK_NAME).get(),
        )
        return (updated?.id ?: request.id).toString() to (updated?.state ?: WorkInfo.State.ENQUEUED)
      }
    }

    /**
     * Reschedules the next automatic cycle using the already-persisted interval.
     */
    fun rescheduleSyncAt(
      context: Context,
      triggerAtEpochMs: Long,
    ): Pair<String?, WorkInfo.State?> {
      val currentInterval = synchronized(scheduleLock) {
        clampIntervalHours(prefs(context).getInt(KEY_INTERVAL_HOURS, DEFAULT_INTERVAL_HOURS))
      }
      return scheduleSyncAt(context, currentInterval, triggerAtEpochMs)
    }

    fun cancelScheduledWork(context: Context) {
      synchronized(scheduleLock) {
        val sp = prefs(context)
        val nextGeneration = sp.getLong(KEY_SCHEDULE_GENERATION, 0L) + 1L
        sp.edit()
          .putBoolean(KEY_ENABLED, false)
          .putLong(KEY_SCHEDULE_GENERATION, nextGeneration)
          .remove(KEY_NEXT_SCHEDULED_AT_MS)
          .putBoolean(KEY_PENDING_RESCHEDULE, false)
          .commit()
        WorkManager.getInstance(context)
          .cancelUniqueWork(SCHEDULED_WORK_NAME)
          .result
          .get()
      }
    }

    fun cancelAllWork(context: Context) {
      synchronized(scheduleLock) {
        val sp = prefs(context)
        val nextGeneration = sp.getLong(KEY_SCHEDULE_GENERATION, 0L) + 1L
        sp.edit()
          .putBoolean(KEY_ENABLED, false)
          .putLong(KEY_SCHEDULE_GENERATION, nextGeneration)
          .remove(KEY_NEXT_SCHEDULED_AT_MS)
          .remove(KEY_ACTIVE_CYCLE_ID)
          .putBoolean(KEY_PENDING_RESCHEDULE, false)
          .commit()
        inProcessRunning.set(false)
        val wm = WorkManager.getInstance(context)
        wm.cancelUniqueWork(SCHEDULED_WORK_NAME).result.get()
        wm.cancelUniqueWork(UNIQUE_WORK_NAME).result.get()
      }
    }

    /**
     * Finalizes a completed cycle (success, partial, or final failure after 3 attempts):
     * - Advances [KEY_LAST_CYCLE_COMPLETED_AT_MS] regardless of outcome (unless cancelled/disabled).
     * - Releases [KEY_ACTIVE_CYCLE_ID] only if owned by [cycleId].
     * - Schedules next cycle = [completedAtMs] + intervalHours using APPEND_OR_REPLACE when
     *   completing inside the scheduled worker, or REPLACE when completing from an immediate sync.
     */
    private fun finalizeCycleAndScheduleNext(
      context: Context,
      cycleId: String,
      triggerKind: String,
      startGeneration: Long,
      outcome: String,
      completedAtMs: Long,
      disableSchedule: Boolean,
    ) {
      synchronized(scheduleLock) {
        val sp = prefs(context)
        val owner = sp.getString(KEY_ACTIVE_CYCLE_ID, null)
        val ownsLock = owner == cycleId
        if (ownsLock) {
          sp.edit().remove(KEY_ACTIVE_CYCLE_ID).commit()
          inProcessRunning.set(false)
        }

        if (disableSchedule) {
          val nextGen = sp.getLong(KEY_SCHEDULE_GENERATION, 0L) + 1L
          sp.edit()
            .putBoolean(KEY_ENABLED, false)
            .putLong(KEY_SCHEDULE_GENERATION, nextGen)
            .putLong(KEY_LAST_CYCLE_COMPLETED_AT_MS, completedAtMs)
            .putString(KEY_LAST_CYCLE_OUTCOME, OUTCOME_AUTH_REQUIRED)
            .remove(KEY_NEXT_SCHEDULED_AT_MS)
            .putBoolean(KEY_PENDING_RESCHEDULE, false)
            .commit()
          if (triggerKind == TRIGGER_IMMEDIATE) {
            WorkManager.getInstance(context)
              .cancelUniqueWork(SCHEDULED_WORK_NAME)
              .result
              .get()
          }
          return
        }

        val enabled = sp.getBoolean(KEY_ENABLED, false)
        val currentGeneration = sp.getLong(KEY_SCHEDULE_GENERATION, 0L)
        val pendingReschedule = sp.getBoolean(KEY_PENDING_RESCHEDULE, false)

        if (!enabled) {
          sp.edit()
            .putLong(KEY_LAST_CYCLE_COMPLETED_AT_MS, completedAtMs)
            .putString(KEY_LAST_CYCLE_OUTCOME, outcome)
            .putBoolean(KEY_PENDING_RESCHEDULE, false)
            .commit()
          return
        }

        // If a scheduled worker was superseded by a newer generation (and not merely deferred
        // by an interval update while running), do not let it resurrect an outdated schedule.
        if (
          triggerKind == TRIGGER_SCHEDULED &&
          currentGeneration != startGeneration &&
          !pendingReschedule
        ) {
          return
        }

        val intervalHours = clampIntervalHours(sp.getInt(KEY_INTERVAL_HOURS, DEFAULT_INTERVAL_HOURS))
        val nowMs = System.currentTimeMillis()
        val effectiveCompletedAtMs = normalizeCycleAnchorMs(completedAtMs, nowMs)
        val nextScheduledAtMs = effectiveCompletedAtMs + intervalHours * HOUR_MS
        val delayMs = (nextScheduledAtMs - nowMs).coerceAtLeast(MIN_OVERDUE_DELAY_MS)
        val nextGeneration = currentGeneration + 1L
        val nextCycleId = UUID.randomUUID().toString()
        val request = buildRequest(
          mode = MODE_AUTOMATIC,
          triggerKind = TRIGGER_SCHEDULED,
          cycleId = nextCycleId,
          generation = nextGeneration,
          delayMs = delayMs,
        )

        val policy =
          if (triggerKind == TRIGGER_SCHEDULED) {
            ExistingWorkPolicy.APPEND_OR_REPLACE
          } else {
            ExistingWorkPolicy.REPLACE
          }

        WorkManager.getInstance(context)
          .enqueueUniqueWork(SCHEDULED_WORK_NAME, policy, request)
          .result
          .get()

        sp.edit()
          .putLong(KEY_SCHEDULE_GENERATION, nextGeneration)
          .putLong(KEY_LAST_CYCLE_COMPLETED_AT_MS, effectiveCompletedAtMs)
          .putString(KEY_LAST_CYCLE_OUTCOME, outcome)
          .putLong(KEY_NEXT_SCHEDULED_AT_MS, nextScheduledAtMs)
          .putBoolean(KEY_PENDING_RESCHEDULE, false)
          .commit()
      }
    }

    fun getScheduleStatus(context: Context): ScheduleStatus {
      val workManager = WorkManager.getInstance(context)
      val scheduled = selectLiveWorkInfo(
        workManager.getWorkInfosForUniqueWork(SCHEDULED_WORK_NAME).get(),
      )
      val immediate = selectLiveWorkInfo(
        workManager.getWorkInfosForUniqueWork(UNIQUE_WORK_NAME).get(),
      )
      synchronized(scheduleLock) {
        val sp = prefs(context)
        val activeCycleId = sp.getString(KEY_ACTIVE_CYCLE_ID, null)?.takeIf { it.isNotBlank() }
        val isRunning =
          scheduled?.state == WorkInfo.State.RUNNING ||
            immediate?.state == WorkInfo.State.RUNNING ||
            inProcessRunning.get()
        return ScheduleStatus(
          enabled = sp.getBoolean(KEY_ENABLED, false),
          intervalHours = clampIntervalHours(sp.getInt(KEY_INTERVAL_HOURS, DEFAULT_INTERVAL_HOURS)),
          generation = sp.getLong(KEY_SCHEDULE_GENERATION, 0L),
          lastCycleCompletedAtMs = sp.getLong(KEY_LAST_CYCLE_COMPLETED_AT_MS, 0L),
          lastCycleOutcome = sp.getString(KEY_LAST_CYCLE_OUTCOME, null),
          nextScheduledAtMs = sp.getLong(KEY_NEXT_SCHEDULED_AT_MS, 0L),
          activeCycleId = activeCycleId,
          isRunning = isRunning,
          scheduledWorkRequestId = scheduled?.id?.toString(),
          scheduledState = scheduled?.state?.name,
          immediateWorkRequestId = immediate?.id?.toString(),
          immediateState = immediate?.state?.name,
        )
      }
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
    val triggerKind = inputData.getString(INPUT_TRIGGER_KIND) ?: TRIGGER_SCHEDULED
    val cycleId = inputData.getString(INPUT_CYCLE_ID)?.takeIf { it.isNotBlank() }
      ?: UUID.randomUUID().toString()
    val inputGeneration = inputData.getLong(INPUT_GENERATION, -1L)
    val workRequestId = id.toString()
    pendingOutcomes.remove(workRequestId)

    val workManager = WorkManager.getInstance(applicationContext)

    // Guard against stale scheduled workers after cancel, disconnect, or interval replacement.
    val startGeneration = synchronized(scheduleLock) {
      val sp = prefs(applicationContext)
      val currentGen = sp.getLong(KEY_SCHEDULE_GENERATION, 0L)
      val enabled = sp.getBoolean(KEY_ENABLED, false)
      if (triggerKind == TRIGGER_SCHEDULED && (!enabled || inputGeneration != currentGen)) {
        return Result.success()
      }
      currentGen
    }

    // Strict single-flight lock: do not launch a second Headless JS execution if any cycle is active.
    if (!tryAcquireCycleLock(applicationContext, workManager, cycleId, workRequestId)) {
      return Result.success()
    }

    KhisafeGmailSyncModule.emitStateChanged(
      applicationContext,
      workRequestId,
      "RUNNING",
      mode,
      cycleId,
    )

    try {
      val reactContext = awaitReactContext()
      if (reactContext == null) {
        val completedAt = System.currentTimeMillis()
        finalizeCycleAndScheduleNext(
          context = applicationContext,
          cycleId = cycleId,
          triggerKind = triggerKind,
          startGeneration = startGeneration,
          outcome = OUTCOME_FAILED,
          completedAtMs = completedAt,
          disableSchedule = false,
        )
        KhisafeGmailSyncModule.emitStateChanged(
          applicationContext,
          workRequestId,
          "FAILED",
          mode,
          cycleId,
        )
        // Return success so WorkManager never retries outside the 3-attempt controller
        // and never fails the appended next scheduled request.
        return Result.success()
      }

      val taskOutcome = runHeadlessTask(reactContext, workRequestId, mode, triggerKind, cycleId)

      if (taskOutcome.outcome == OUTCOME_CANCELLED) {
        releaseCycleLockIfOwned(applicationContext, cycleId)
        KhisafeGmailSyncModule.emitStateChanged(
          applicationContext,
          workRequestId,
          "CANCELLED",
          mode,
          cycleId,
        )
        return Result.success()
      }

      finalizeCycleAndScheduleNext(
        context = applicationContext,
        cycleId = cycleId,
        triggerKind = triggerKind,
        startGeneration = startGeneration,
        outcome = taskOutcome.outcome,
        completedAtMs = taskOutcome.completedAtMs,
        disableSchedule = taskOutcome.disableSchedule,
      )

      val terminalState = when (taskOutcome.outcome) {
        OUTCOME_SUCCESS, OUTCOME_PARTIAL -> "SUCCEEDED"
        OUTCOME_AUTH_REQUIRED -> "FAILED"
        else -> "FAILED"
      }
      KhisafeGmailSyncModule.emitStateChanged(
        applicationContext,
        workRequestId,
        terminalState,
        mode,
        cycleId,
      )
      return Result.success()
    } catch (cancelled: CancellationException) {
      releaseCycleLockIfOwned(applicationContext, cycleId)
      KhisafeGmailSyncModule.emitStateChanged(
        applicationContext,
        workRequestId,
        "CANCELLED",
        mode,
        cycleId,
      )
      throw cancelled
    } catch (_: Throwable) {
      val completedAt = System.currentTimeMillis()
      finalizeCycleAndScheduleNext(
        context = applicationContext,
        cycleId = cycleId,
        triggerKind = triggerKind,
        startGeneration = startGeneration,
        outcome = OUTCOME_FAILED,
        completedAtMs = completedAt,
        disableSchedule = false,
      )
      KhisafeGmailSyncModule.emitStateChanged(
        applicationContext,
        workRequestId,
        "FAILED",
        mode,
        cycleId,
      )
      return Result.success()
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
    triggerKind: String,
    cycleId: String,
  ): TaskOutcome {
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
        putString("triggerKind", triggerKind)
        putString("cycleId", cycleId)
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
        return TaskOutcome(
          outcome = OUTCOME_FAILED,
          completedAtMs = System.currentTimeMillis(),
          disableSchedule = false,
        )
      }
      return consumeOutcome(workRequestId) ?: TaskOutcome(
        outcome = OUTCOME_FAILED,
        completedAtMs = System.currentTimeMillis(),
        disableSchedule = false,
      )
    } finally {
      withContext(Dispatchers.Main) {
        taskContext.removeTaskEventListener(listener)
      }
    }
  }
}
