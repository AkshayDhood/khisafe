package __PACKAGE__.birthday

import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class BirthdayNotificationContentTest {
  @Test
  fun postsOriginalBirthdayAndAdvanceMessages() {
    val context = RuntimeEnvironment.getApplication()
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val show = BirthdayAlarmReceiver::class.java.getDeclaredMethod(
            "showNotification", Context::class.java, BirthdayAlarmRecord::class.java,
    ).apply { isAccessible = true }
    val record = BirthdayAlarmRecord("birthday:person:birthday_day", "person", "birthday_day",
            "Asha", 12, 20, 0, 9, 0)
    show.invoke(BirthdayAlarmReceiver(), context, record)
    val birthday = shadowOf(manager).getNotification(record.id.hashCode())
    assertEquals("Birthday today", birthday.extras.getString(Notification.EXTRA_TITLE))
    assertEquals("Today is Asha's birthday!", birthday.extras.getString(Notification.EXTRA_TEXT))

    val advance = record.copy(id = "birthday:person:advance", kind = "advance", advanceDays = 1)
    show.invoke(BirthdayAlarmReceiver(), context, advance)
    val reminder = shadowOf(manager).getNotification(advance.id.hashCode())
    assertEquals("Birthday reminder", reminder.extras.getString(Notification.EXTRA_TITLE))
    assertEquals("Asha's birthday is in 1 day!", reminder.extras.getString(Notification.EXTRA_TEXT))
  }
}
