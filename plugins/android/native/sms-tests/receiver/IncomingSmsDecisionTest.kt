package __PACKAGE__.sms.receiver

import __PACKAGE__.sms.parser.BankSmsParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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
    val accepted = decision as IncomingSmsDecision.Accept
    assertEquals("expense", accepted.parsed.type)
    assertEquals("HDFC", accepted.parsed.institutionCode)
  }

  @Test
  fun smsAccountMatcherEnforcesBankLastFourAndDefaultRules() {
    val hdfc1 = SmsAccountCandidate("hdfc-1", "HDFC Salary", "bank", false, "HDFC", "1234")
    val hdfc2 = SmsAccountCandidate("hdfc-2", "HDFC Savings", "savings", false, "HDFC", "5678")
    val sbi = SmsAccountCandidate("sbi-1", "SBI Main", "bank", false, "SBI", "9999")
    val hdfcArchived = SmsAccountCandidate("hdfc-arch", "HDFC Old", "bank", true, "HDFC", "0000")
    val cash = SmsAccountCandidate("cash-1", "Cash", "cash", false, null, null)
    val card = SmsAccountCandidate("card-1", "HDFC Millennia", "credit_card", false, "HDFC", "4321")

    // SBI SMS selects SBI even when HDFC is default
    assertEquals(
            "sbi-1",
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfc1, sbi, card),
                    "expense",
                    "upi",
                    null,
                    "SBI",
                    "hdfc-1",
            ),
    )
    // HDFC SMS with matching last 4 selects exact HDFC account
    assertEquals(
            "hdfc-2",
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfc1, hdfc2, sbi),
                    "expense",
                    "debit_card",
                    "XXXX5678",
                    "HDFC",
                    "hdfc-1",
            ),
    )
    // Single active HDFC account with no masked digits
    assertEquals(
            "hdfc-1",
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfc1, hdfcArchived, sbi),
                    "income",
                    "bank_transfer",
                    null,
                    "HDFC",
                    "sbi-1",
            ),
    )
    // Multiple active HDFC accounts with no masked digits -> unresolved
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfc1, hdfc2, sbi),
                    "expense",
                    "upi",
                    null,
                    "HDFC",
                    "hdfc-1",
            ),
    )
    // Unmatched masked digits -> unresolved (never falls back to SBI)
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfc1, sbi),
                    "expense",
                    "upi",
                    "XXXX8888",
                    "HDFC",
                    "sbi-1",
            ),
    )
    // Unknown bank uses valid active compatible default
    assertEquals(
            "sbi-1",
            SmsAccountMatcher.suggestAccountId(
                    listOf(cash, hdfc1, sbi),
                    "expense",
                    "upi",
                    null,
                    null,
                    "sbi-1",
            ),
    )
    // Unknown bank with incompatible or archived default -> unresolved
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    listOf(cash, hdfc1),
                    "expense",
                    "upi",
                    null,
                    null,
                    "cash-1",
            ),
    )
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfc1, hdfcArchived),
                    "expense",
                    "upi",
                    null,
                    null,
                    "hdfc-arch",
            ),
    )
    // Credit-card SMS selects matching credit card
    assertEquals(
            "card-1",
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfc1, card),
                    "expense",
                    "credit_card",
                    "XXXX4321",
                    "HDFC",
                    "hdfc-1",
            ),
    )
  }

  @Test
  fun normalizesAndHashesUtrConsistentlyAndEvaluates30MinTransferWindow() {
    val h1 = BankSmsParser.hashNormalizedReference("  utr-123456789  ")
    val h2 = BankSmsParser.hashNormalizedReference("UTR123456789")
    assertEquals(h1, h2)
    assertEquals("84d1b48df34b79e4fc37799e380bde5880438e485b66ed1d7a803f1802833023", h1)
    assertEquals(
            "6cfb41bb891508f9c0b2ecd06817bac68861ccc04133f08b9e1df6122dcda82f",
            BankSmsParser.hashNormalizedReference("NEFT/9988-7766"),
    )
    assertEquals(64, h1?.length)
    assertFalse(h1!!.contains("123456789"))
    assertNull(BankSmsParser.hashNormalizedReference("   "))

    val accountTypes = mapOf("acc-hdfc" to "bank", "acc-sbi" to "bank")
    val t0 = 1_700_000_000_000L
    val debit =
            SmsTransferCandidateLeg(
                    id = "sms-debit",
                    type = "expense",
                    amountPaise = 1_000_000L,
                    accountId = "acc-hdfc",
                    paymentMethod = "bank_transfer",
                    merchant = null,
                    receivedAtMs = t0,
                    referenceHash = h1,
            )
    val creditAt30Min =
            SmsTransferCandidateLeg(
                    id = "sms-credit",
                    type = "income",
                    amountPaise = 1_000_000L,
                    accountId = "acc-sbi",
                    paymentMethod = "bank_transfer",
                    merchant = null,
                    receivedAtMs = t0 + SmsTransferMatcher.TRANSFER_WINDOW_MS,
                    referenceHash = h2,
            )
    val match =
            SmsTransferMatcher.evaluateMatch(
                    creditAt30Min,
                    listOf(debit),
                    accountTypes,
                    emptySet(),
            )
    assertTrue(match is TransferMatchEvaluation.Unique)
    assertEquals("matched", (match as TransferMatchEvaluation.Unique).utrStatus)

    val creditPast30Min = creditAt30Min.copy(receivedAtMs = t0 + SmsTransferMatcher.TRANSFER_WINDOW_MS + 1L)
    val expired =
            SmsTransferMatcher.evaluateMatch(
                    creditPast30Min,
                    listOf(debit),
                    accountTypes,
                    emptySet(),
            )
    assertTrue(expired is TransferMatchEvaluation.None)
  }
}
