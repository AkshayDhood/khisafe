package __PACKAGE__.sms.receiver

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class IncomingSmsDecisionTest {
  private val rejectedBodies =
          listOf(
                  "Your OTP is 482913 for Rs 500 payment to SHOP. Do not share.",
                  "Your Ola account has been credited with Rs 90 off* coupon valid for the next 3 rides. https://shrtsms.in/OLACBS/dtfA3",
                  "Reminder: EMI of Rs 5,000 for loan XX1234 is due on 15-10-26",
                  "Your SIP of Rs 5,000 is scheduled for tomorrow",
                  "Txn of Rs 500 failed on card XX1234",
                  "Rahul has requested Rs 500 via UPI collect request",
          )

  @Test
  fun rejectedMessagesNeverProduceAnAcceptableTransaction() {
    rejectedBodies.forEach { body ->
      val decision = decideIncomingSms("VM-HDFCBK", body, 0L)
      assertTrue(body, decision is IncomingSmsDecision.Reject)
    }
  }

  @Test
  fun rejectionCarriesOnlyAFixedStatusCode() {
    val allowed = setOf("unsupported_or_non_transaction", "loan_sms_not_imported")
    rejectedBodies.forEach { body ->
      val code = (decideIncomingSms("VM-HDFCBK", body, 0L) as IncomingSmsDecision.Reject).code
      assertTrue(code in allowed)
      assertFalse(code.contains("482913"))
    }
  }

  @Test
  fun genuineTransactionsAreAccepted() {
    val decision =
            decideIncomingSms(
                    "VM-HDFCBK",
                    "Rs 5,000 debited from A/c XX1234 towards loan EMI. Ref ABC123456",
                    0L,
            )
    assertTrue(decision is IncomingSmsDecision.Accept)
    assertEquals("expense", (decision as IncomingSmsDecision.Accept).parsed.type)
  }
}
