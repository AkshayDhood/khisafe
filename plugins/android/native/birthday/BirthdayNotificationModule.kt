package __PACKAGE__.birthday

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray

class BirthdayNotificationModule(private val context: ReactApplicationContext) :
        ReactContextBaseJavaModule(context) {
  override fun getName(): String = "KhisafeBirthdayNotifications"

  @ReactMethod
  fun syncBirthdaySchedules(input: ReadableArray, promise: Promise) {
    try {
      val records = mutableListOf<BirthdayAlarmRecord>()
      for (index in 0 until input.size()) {
        val item = input.getMap(index) ?: continue
        records +=
                BirthdayAlarmRecord(
                        id = item.getString("id")!!,
                        birthdayId = item.getString("birthdayId")!!,
                        kind = item.getString("kind")!!,
                        name = item.getString("name")!!,
                        birthMonth = item.getInt("birthMonth"),
                        birthDay = item.getInt("birthDay"),
                        advanceDays = item.getInt("advanceDays"),
                        hour = item.getInt("hour"),
                        minute = item.getInt("minute"),
                )
      }
      BirthdayAlarmScheduler.replace(context, records)
      promise.resolve(null)
    } catch (cause: Exception) {
      promise.reject("BIRTHDAY_ALARM_SYNC_FAILED", cause)
    }
  }

}
