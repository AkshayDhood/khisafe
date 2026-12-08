package __PACKAGE__.notification

import android.content.Context
import android.util.Log
import __PACKAGE__.birthday.BirthdayAlarmScheduler
import __PACKAGE__.birthday.BirthdayAlarmStore
import __PACKAGE__.birthday.BirthdayAlarmRecord
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.service.delegates.ExpoSchedulingDelegate
import expo.modules.notifications.service.delegates.asBase64EncodedObject

object PrivateNotificationMigration {
  private const val PREFERENCES = "expo.modules.notifications.SharedPreferencesNotificationsStore"
  private const val PREFIX = "notification_request-"

  fun migrate(context: Context) {
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    val delegate = ExpoSchedulingDelegate(context)
    for ((key, value) in preferences.all) {
      if (!key.startsWith(PREFIX)) continue
      val request = try {
        (value as String).asBase64EncodedObject<NotificationRequest>()
      } catch (_: Exception) {
        Log.e("KhisafeNotifications", "Could not read scheduled notification during cleanup")
        continue
      }
      val data = request.content.body ?: continue
      val type = data.optString("reminderType")
      if (type != "vault_reminder" && type != "birthday") continue
      if (data.optInt("privacyVersion") != 2 &&
              request.content.text != "Open your Vault to view this reminder." &&
              request.content.text != "Open your Vault to view this birthday reminder.") continue
      delegate.removeScheduledNotifications(listOf(key.removePrefix(PREFIX)))
      if (!preferences.edit().remove(key).commit()) {
        throw IllegalStateException("Could not remove generic notification schedule")
      }
    }

    val birthdays = BirthdayAlarmStore.read(context)
    val retained = cancelNameFreeBirthdays(context, birthdays)
    if (retained.size != birthdays.size) {
      BirthdayAlarmStore.replace(context, retained)
    }
  }

  internal fun cancelNameFreeBirthdays(
          context: Context,
          birthdays: List<BirthdayAlarmRecord>,
  ): List<BirthdayAlarmRecord> {
    birthdays.filter { it.name == null }.forEach { BirthdayAlarmScheduler.cancel(context, it) }
    return birthdays.filter { it.name != null }
  }
}
