package __PACKAGE__.notification

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.util.Base64
import android.app.AlarmManager
import __PACKAGE__.birthday.BirthdayAlarmRecord
import __PACKAGE__.birthday.BirthdayAlarmScheduler
import expo.modules.notifications.notifications.model.NotificationContent
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.triggers.DateTrigger
import expo.modules.notifications.service.delegates.ExpoSchedulingDelegate
import expo.modules.notifications.service.delegates.SharedPreferencesNotificationsStore
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PrivateNotificationMigrationTest {
  private lateinit var context: Context
  private lateinit var delegate: ExpoSchedulingDelegate
  private lateinit var store: SharedPreferencesNotificationsStore
  private val preferences = "expo.modules.notifications.SharedPreferencesNotificationsStore"

  @Before
  fun setup() {
    context = RuntimeEnvironment.getApplication()
    context.getSharedPreferences(preferences, Context.MODE_PRIVATE).edit().clear().commit()
    delegate = ExpoSchedulingDelegate(context)
    store = SharedPreferencesNotificationsStore(context)
  }

  private fun schedule(id: String, title: String, body: String, data: JSONObject) {
    val content = NotificationContent.Builder().setTitle(title).setText(body).setBody(data).build()
    delegate.scheduleNotification(NotificationRequest(id, content, DateTrigger("reminders", System.currentTimeMillis() + 86_400_000)))
  }

  @Test
  fun removesGenericSchedulesWithoutTouchingRichOrFinanceRequests() {
    schedule("generic-vault", "Reminder", "Open your Vault", JSONObject().put("reminderType", "vault_reminder").put("privacyVersion", 2))
    schedule("generic-birthday", "Birthday", "Open your Vault", JSONObject().put("reminderType", "birthday").put("privacyVersion", 2))
    schedule("generic-v1", "Reminder", "Open your Vault to view this reminder.", JSONObject().put("reminderType", "vault_reminder").put("privacyVersion", 1))
    schedule("vault", "Renew insurance", "Renew insurance – Due today", JSONObject().put("reminderType", "vault_reminder"))
    schedule("birthday", "Birthday today", "Today is Asha's birthday!", JSONObject().put("reminderType", "birthday"))
    schedule("finance", "Loan due reminder", "A given loan is due.", JSONObject().put("reminderType", "loan_due"))
    val trigger = (store.getNotificationRequest("vault")!!.trigger as DateTrigger).timestamp

    PrivateNotificationMigration.migrate(context)
    PrivateNotificationMigration.migrate(context)

    assertNull(store.getNotificationRequest("generic-vault"))
    assertNull(store.getNotificationRequest("generic-birthday"))
    assertNull(store.getNotificationRequest("generic-v1"))
    assertEquals("Renew insurance – Due today", store.getNotificationRequest("vault")!!.content.text)
    assertEquals("Today is Asha's birthday!", store.getNotificationRequest("birthday")!!.content.text)
    assertEquals("A given loan is due.", store.getNotificationRequest("finance")!!.content.text)
    assertEquals(trigger, (store.getNotificationRequest("vault")!!.trigger as DateTrigger).timestamp)
    assertEquals(3, store.allNotificationRequests.size)
  }

  @Test
  fun storesAndRetrievesOriginalContentInActualExpoPreferences() {
    schedule("vault", "Renew insurance", "Renew insurance – Due today", JSONObject().put("reminderType", "vault_reminder"))
    schedule("birthday", "Birthday today", "Today is Asha's birthday!", JSONObject().put("reminderType", "birthday"))
    val prefs = context.getSharedPreferences(preferences, Context.MODE_PRIVATE)
    val decoded = String(Base64.decode(prefs.getString("notification_request-vault", null)!!, Base64.NO_WRAP), Charsets.ISO_8859_1)
    assertTrue(decoded.contains("Renew insurance"))
    assertEquals("Renew insurance", store.getNotificationRequest("vault")!!.content.title)
    assertEquals("Renew insurance – Due today", store.getNotificationRequest("vault")!!.content.text)
    assertEquals("Today is Asha's birthday!", store.getNotificationRequest("birthday")!!.content.text)
  }

  @Test
  fun reportsFailureToPersistGenericScheduleRemoval() {
    schedule("generic", "Reminder", "Open your Vault", JSONObject().put("reminderType", "vault_reminder").put("privacyVersion", 2))
    val actual = context.getSharedPreferences(preferences, Context.MODE_PRIVATE)
    val failingPreferences = object : SharedPreferences by actual {
      override fun edit(): SharedPreferences.Editor {
        val editor = actual.edit()
        return object : SharedPreferences.Editor by editor {
          override fun remove(key: String?): SharedPreferences.Editor {
            editor.remove(key)
            return this
          }
          override fun commit(): Boolean = false
        }
      }
    }
    val failingContext = object : ContextWrapper(context) {
      override fun getSharedPreferences(name: String, mode: Int): SharedPreferences =
              if (name == preferences) failingPreferences else super.getSharedPreferences(name, mode)
    }
    assertThrows(IllegalStateException::class.java) { PrivateNotificationMigration.migrate(failingContext) }
  }

  @Test
  fun cancelsOnlyBirthdayAlarmsWhoseNamesWereRemoved() {
    val missing = BirthdayAlarmRecord("birthday:missing:birthday_day", "missing", "birthday_day",
            null, 12, 20, 0, 9, 0)
    val named = BirthdayAlarmRecord("birthday:named:birthday_day", "named", "birthday_day",
            "Asha", 12, 20, 0, 9, 0)
    BirthdayAlarmScheduler.scheduleNext(context, missing)
    BirthdayAlarmScheduler.scheduleNext(context, named)
    val alarms = shadowOf(context.getSystemService(Context.ALARM_SERVICE) as AlarmManager)
    assertEquals(2, alarms.scheduledAlarms.size)
    assertEquals(listOf(named), PrivateNotificationMigration.cancelNameFreeBirthdays(context, listOf(missing, named)))
    assertEquals(1, alarms.scheduledAlarms.size)
  }
}
