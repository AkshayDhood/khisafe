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
        val record = BirthdayAlarmStore.read(context).firstOrNull { it.id == recordId } ?: return
        if (record.name == null) {
          Log.w("KhisafeBirthday", "Cancelling birthday schedule without a name")
          BirthdayAlarmScheduler.cancel(context, record)
          return
        }
        BirthdayAlarmScheduler.scheduleNext(context, record)
        if (hasNotificationPermission(context)) {
          showNotification(context, record)
        }
      }
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED -> BirthdayAlarmScheduler.rearmAll(context)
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
  }
}

object BirthdayAlarmScheduler {
  fun replace(context: Context, records: List<BirthdayAlarmRecord>) {
    val previous = BirthdayAlarmStore.read(context)
    for (record in previous) cancel(context, record)
    BirthdayAlarmStore.replace(context, records)
    for (record in records) scheduleNext(context, record)
  }

  fun rearmAll(context: Context) {
    val records = BirthdayAlarmStore.read(context)
    for (record in records) {
      cancel(context, record)
      scheduleNext(context, record)
    }
  }

  fun scheduleNext(context: Context, record: BirthdayAlarmRecord) {
    val trigger = nextTrigger(record, System.currentTimeMillis(), TimeZone.getDefault()) ?: return
    val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    manager.setAndAllowWhileIdle(
            AlarmManager.RTC_WAKEUP,
            trigger,
            pendingIntent(context, record),
    )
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
      }
      if (record.kind == "advance") birthday.add(Calendar.DAY_OF_YEAR, -record.advanceDays)
      if (birthday.timeInMillis > afterMillis) return birthday.timeInMillis
    }
    return null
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
