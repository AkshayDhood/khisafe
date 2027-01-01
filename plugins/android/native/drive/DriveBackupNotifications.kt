package __PACKAGE__.drive

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build

/**
 * Native Android state-based notifications for Automatic Google Drive Backup.
 *
 * Uses one stable notification ID so state transitions (Running -> Completed / Failed /
 * Account Disconnected) update the same notification in place rather than piling up
 * multiple notifications. Completely independent of Gmail Sync notifications.
 */
object DriveBackupNotifications {
  const val CHANNEL_ID = "drive-automatic-backup"
  const val NOTIFICATION_ID = 41001

  const val STATE_RUNNING = "running"
  const val STATE_COMPLETED = "completed"
  const val STATE_FAILED = "failed"
  const val STATE_ACCOUNT_DISCONNECTED = "account_disconnected"

  private const val PREFS_NAME = "khisafe_drive_backup_notifications"
  private const val KEY_LAST_STATE = "last_notified_state"

  private const val TITLE = "Khisafe Automatic Backup"

  fun showState(context: Context, state: String, force: Boolean = false) {
    if (!hasNotificationPermission(context)) return

    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if (!force && prefs.getString(KEY_LAST_STATE, null) == state) {
      return
    }

    val (message, ongoing, autoCancel) = when (state) {
      STATE_RUNNING -> Triple("Automatic backup is in progress.", true, false)
      STATE_COMPLETED -> Triple("Backup completed successfully.", false, true)
      STATE_FAILED -> Triple("Automatic backup failed after 3 attempts.", false, true)
      STATE_ACCOUNT_DISCONNECTED -> Triple(
        "Auto Backup was disabled because Google account authorization is unavailable. Reconnect your account and re-enable Auto Backup.",
        false,
        true,
      )
      else -> return
    }

    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Automatic Backup",
        NotificationManager.IMPORTANCE_DEFAULT,
      ).apply {
        description = "Status notifications for scheduled Google Drive automatic backups"
      }
      manager.createNotificationChannel(channel)
    }

    val launchIntent = Intent().apply {
      setClassName(context.packageName, "${context.packageName}.MainActivity")
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    val pendingIntent = PendingIntent.getActivity(
      context,
      NOTIFICATION_ID,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(context, CHANNEL_ID)
    } else {
      Notification.Builder(context)
    }

    val notification = builder
      .setSmallIcon(context.applicationInfo.icon)
      .setContentTitle(TITLE)
      .setContentText(message)
      .setStyle(Notification.BigTextStyle().bigText(message))
      .setContentIntent(pendingIntent)
      .setOngoing(ongoing)
      .setAutoCancel(autoCancel)
      .setOnlyAlertOnce(state == STATE_RUNNING)
      .build()

    manager.notify(NOTIFICATION_ID, notification)
    prefs.edit().putString(KEY_LAST_STATE, state).apply()
  }

  private fun hasNotificationPermission(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED
}
