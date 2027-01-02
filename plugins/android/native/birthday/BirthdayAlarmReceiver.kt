package __PACKAGE__.birthday

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.content.pm.PackageManager
import android.Manifest
import android.net.Uri
import android.provider.Settings
import android.util.Log
import java.util.Calendar
import java.util.TimeZone

class BirthdayAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      ACTION_FIRE -> {
        val recordId = intent.getStringExtra(EXTRA_RECORD_ID) ?: return
        val record =
                try {
                  BirthdayAlarmStore.read(context).firstOrNull { it.id == recordId }
                } catch (cause: Exception) {
                  Log.w(TAG, "Failed to read birthday alarm store on fire", cause)
                  return
                }
                        ?: return
        if (record.name.isNullOrBlank()) {
          BirthdayAlarmScheduler.cancel(context, record)
          return
        }
        val nowMillis = System.currentTimeMillis()
        val timeZone = TimeZone.getDefault()
        val today = BirthdayAlarmScheduler.todayLocalDate(nowMillis, timeZone)
        if (record.lastFiredDate == today) {
          BirthdayAlarmScheduler.scheduleNext(context, record)
          return
        }
        var nextRecord = record
        if (hasNotificationPermission(context)) {
          showNotification(context, record)
          BirthdayAlarmStore.markFired(context, record.id, today)
          nextRecord = record.copy(lastFiredDate = today)
        }
        BirthdayAlarmScheduler.scheduleNext(context, nextRecord)
      }
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED,
      AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED ->
              BirthdayAlarmScheduler.rearmAll(context)
    }
  }

  private fun showNotification(context: Context, record: BirthdayAlarmRecord) {
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      manager.createNotificationChannel(
              NotificationChannel(
                      CHANNEL_ID,
                      "Birthday reminders",
                      NotificationManager.IMPORTANCE_DEFAULT,
              ),
      )
    }
    val launchIntent =
            Intent(Intent.ACTION_VIEW, Uri.parse("khisafe:///vault")).apply {
              setClassName(context.packageName, "${context.packageName}.MainActivity")
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
    val pendingIntent =
            PendingIntent.getActivity(
                    context,
                    record.id.hashCode(),
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
    val advance = record.kind == "advance"
    val title = if (advance) "Birthday reminder" else "Birthday today"
    val body =
            if (advance)
                    "${record.name}'s birthday is in ${record.advanceDays} day${if (record.advanceDays == 1) "" else "s"}!"
            else
                    "Today is ${record.name}'s birthday!"
    val builder =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                    Notification.Builder(context, CHANNEL_ID)
            else Notification.Builder(context)
    manager.notify(
            record.id.hashCode(),
            builder.setSmallIcon(context.applicationInfo.icon)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setContentIntent(pendingIntent)
                    .setAutoCancel(true)
                    .build(),
    )
  }

  private fun hasNotificationPermission(context: Context): Boolean =
          Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                  context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
                          PackageManager.PERMISSION_GRANTED

  companion object {
    const val ACTION_FIRE = "com.khisafe.BIRTHDAY_ALARM"
    const val EXTRA_RECORD_ID = "birthday_record_id"
    private const val CHANNEL_ID = "birthday-reminders"
    internal const val TAG = "BirthdayAlarm"
  }
}

object BirthdayAlarmScheduler {
  private const val CATCH_UP_DELAY_MS = 1_500L

  fun replace(context: Context, records: List<BirthdayAlarmRecord>) {
    val previous =
            try {
              BirthdayAlarmStore.read(context)
            } catch (cause: Exception) {
              Log.w(BirthdayAlarmReceiver.TAG, "Rebuilding unreadable birthday alarm store", cause)
              emptyList()
            }
    val previousLastFired = previous.associate { it.id to it.lastFiredDate }
    val merged =
            records.map { record ->
              record.copy(lastFiredDate = record.lastFiredDate ?: previousLastFired[record.id])
            }
    for (record in previous) {
      try {
        cancel(context, record)
      } catch (cause: Exception) {
        Log.w(BirthdayAlarmReceiver.TAG, "Failed to cancel previous birthday alarm ${record.id}", cause)
      }
    }
    BirthdayAlarmStore.replace(context, merged)
    val nowMillis = System.currentTimeMillis()
    val timeZone = TimeZone.getDefault()
    for (record in merged) {
      try {
        scheduleOrCatchUp(context, record, nowMillis, timeZone)
      } catch (cause: Exception) {
        Log.w(BirthdayAlarmReceiver.TAG, "Failed to schedule birthday alarm ${record.id}", cause)
      }
    }
  }

  fun rearmAll(context: Context) {
    val records =
            try {
              BirthdayAlarmStore.read(context)
            } catch (cause: Exception) {
              Log.w(BirthdayAlarmReceiver.TAG, "Could not read birthday alarm store during rearm", cause)
              return
            }
    val nowMillis = System.currentTimeMillis()
    val timeZone = TimeZone.getDefault()
    for (record in records) {
      try {
        cancel(context, record)
        scheduleOrCatchUp(context, record, nowMillis, timeZone)
      } catch (cause: Exception) {
        Log.w(BirthdayAlarmReceiver.TAG, "Failed to rearm birthday alarm ${record.id}", cause)
      }
    }
  }

  fun scheduleNext(context: Context, record: BirthdayAlarmRecord) {
    val trigger = nextTrigger(record, System.currentTimeMillis(), TimeZone.getDefault()) ?: return
    scheduleAt(context, record, trigger)
  }

  private fun scheduleOrCatchUp(
          context: Context,
          record: BirthdayAlarmRecord,
          nowMillis: Long,
          timeZone: TimeZone,
  ) {
    if (shouldCatchUpToday(record, nowMillis, timeZone)) {
      scheduleAt(context, record, nowMillis + CATCH_UP_DELAY_MS)
      return
    }
    val trigger = nextTrigger(record, nowMillis, timeZone) ?: return
    scheduleAt(context, record, trigger)
  }

  private fun scheduleAt(context: Context, record: BirthdayAlarmRecord, triggerMillis: Long) {
    val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val operation = pendingIntent(context, record)
    val canScheduleExact =
            Build.VERSION.SDK_INT < Build.VERSION_CODES.S || manager.canScheduleExactAlarms()
    if (canScheduleExact) {
      try {
        manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerMillis, operation)
        return
      } catch (_: SecurityException) {
        // Fall through to inexact alarm if exact alarm permission was revoked.
      }
    }
    manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerMillis, operation)
  }

  fun todayLocalDate(nowMillis: Long, timeZone: TimeZone): String {
    val cal = Calendar.getInstance(timeZone).apply { timeInMillis = nowMillis }
    val year = cal.get(Calendar.YEAR)
    val month = cal.get(Calendar.MONTH) + 1
    val day = cal.get(Calendar.DAY_OF_MONTH)
    return String.format(java.util.Locale.US, "%04d-%02d-%02d", year, month, day)
  }

  fun shouldCatchUpToday(
          record: BirthdayAlarmRecord,
          nowMillis: Long,
          timeZone: TimeZone,
  ): Boolean {
    if (record.name.isNullOrBlank()) return false
    val today = todayLocalDate(nowMillis, timeZone)
    if (record.lastFiredDate == today) return false
    val now = Calendar.getInstance(timeZone).apply { timeInMillis = nowMillis }
    val currentYear = now.get(Calendar.YEAR)
    for (year in currentYear..(currentYear + 1)) {
      val scheduled = occurrenceForYear(record, year, timeZone)
      if (todayLocalDate(scheduled.timeInMillis, timeZone) == today &&
              scheduled.timeInMillis <= nowMillis) {
        return true
      }
    }
    return false
  }

  fun cancel(context: Context, record: BirthdayAlarmRecord) {
    val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    manager.cancel(pendingIntent(context, record))
  }

  fun nextTrigger(
          record: BirthdayAlarmRecord,
          afterMillis: Long,
          timeZone: TimeZone,
  ): Long? {
    val now = Calendar.getInstance(timeZone).apply { timeInMillis = afterMillis }
    for (year in now.get(Calendar.YEAR)..(now.get(Calendar.YEAR) + 2)) {
      val birthday = occurrenceForYear(record, year, timeZone)
      if (record.lastFiredDate != null &&
              todayLocalDate(birthday.timeInMillis, timeZone) == record.lastFiredDate) {
        continue
      }
      if (birthday.timeInMillis > afterMillis) return birthday.timeInMillis
    }
    return null
  }

  private fun occurrenceForYear(
          record: BirthdayAlarmRecord,
          year: Int,
          timeZone: TimeZone,
  ): Calendar {
    val birthday =
            Calendar.getInstance(timeZone).apply {
              clear()
              set(Calendar.YEAR, year)
              set(Calendar.MONTH, record.birthMonth - 1)
              set(Calendar.DAY_OF_MONTH, record.birthDay)
              set(Calendar.HOUR_OF_DAY, record.hour)
              set(Calendar.MINUTE, record.minute)
              set(Calendar.SECOND, 0)
              set(Calendar.MILLISECOND, 0)
            }
    val expectedMonth = record.birthMonth - 1
    if (birthday.get(Calendar.MONTH) != expectedMonth) {
      birthday.clear()
      birthday.set(Calendar.YEAR, year)
      birthday.set(Calendar.MONTH, expectedMonth + 1)
      birthday.set(Calendar.DAY_OF_MONTH, 0)
      birthday.set(Calendar.HOUR_OF_DAY, record.hour)
      birthday.set(Calendar.MINUTE, record.minute)
      birthday.set(Calendar.SECOND, 0)
      birthday.set(Calendar.MILLISECOND, 0)
    }
    if (record.kind == "advance") birthday.add(Calendar.DAY_OF_YEAR, -record.advanceDays)
    return birthday
  }

  private fun pendingIntent(context: Context, record: BirthdayAlarmRecord): PendingIntent =
          PendingIntent.getBroadcast(
                  context,
                  record.id.hashCode(),
                  Intent(context, BirthdayAlarmReceiver::class.java)
                          .setAction(BirthdayAlarmReceiver.ACTION_FIRE)
                          .setData(Uri.parse("birthday-alarm://${record.id}"))
                          .putExtra(BirthdayAlarmReceiver.EXTRA_RECORD_ID, record.id),
                  PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
          )
}
