package __PACKAGE__.birthday

import java.util.Calendar
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class BirthdayAlarmSchedulerTest {
  private val zone = TimeZone.getTimeZone("Asia/Kolkata")

  @Test
  fun schedulesNextAnnualBirthdayAndAdvanceOccurrence() {
    val birthday =
            BirthdayAlarmRecord(
                    id = "birthday:user:birthday_day",
                    birthdayId = "user",
                    kind = "birthday_day",
                    name = "Asha",
                    birthMonth = 12,
                    birthDay = 20,
                    advanceDays = 0,
                    hour = 9,
                    minute = 0,
            )
    val now = calendar(2026, Calendar.DECEMBER, 20, 10).timeInMillis
    val trigger = BirthdayAlarmScheduler.nextTrigger(birthday, now, zone)!!
    assertEquals(calendar(2027, Calendar.DECEMBER, 20, 9).timeInMillis, trigger)

    val advance = birthday.copy(id = "birthday:user:advance", kind = "advance", advanceDays = 7)
    val advanceTrigger = BirthdayAlarmScheduler.nextTrigger(advance, now, zone)!!
    assertEquals(calendar(2027, Calendar.DECEMBER, 13, 9).timeInMillis, advanceTrigger)
    assertNotEquals(trigger, advanceTrigger)
  }

  @Test
  fun adjustsLeapDayToFebruary28InNonLeapYears() {
    val record =
            BirthdayAlarmRecord(
                    id = "birthday:leap:birthday_day",
                    birthdayId = "leap",
                    kind = "birthday_day",
                    name = "Asha",
                    birthMonth = 2,
                    birthDay = 29,
                    advanceDays = 0,
                    hour = 8,
                    minute = 30,
            )
    val now = calendar(2026, Calendar.JANUARY, 1, 0).timeInMillis
    assertEquals(
            calendar(2026, Calendar.FEBRUARY, 28, 8, 30).timeInMillis,
            BirthdayAlarmScheduler.nextTrigger(record, now, zone),
    )
  }

  private fun calendar(
          year: Int,
          month: Int,
          day: Int,
          hour: Int,
          minute: Int = 0,
  ): Calendar =
          Calendar.getInstance(zone).apply {
            clear()
            set(year, month, day, hour, minute, 0)
          }
}
