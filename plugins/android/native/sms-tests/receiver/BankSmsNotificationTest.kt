package __PACKAGE__.sms.receiver

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BankSmsNotificationTest {
  @Test
  fun notifiesOnlyWhenSmsReviewInsertIsNew() {
    assertTrue(shouldNotifyForSmsInsert(1L))
    assertFalse(shouldNotifyForSmsInsert(-1L))
  }
}
