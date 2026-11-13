package __PACKAGE__.sms.parser

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BankSmsParserTest {
  @Test
  fun parsesIndianCurrencyAndDebitsWithMaskedAccountAndReference() {
    val result =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "INR 1,25,050.50 debited from A/c XX1234 at BigBasket on 12/10/2026 via UPI. UPI Ref 123456789012",
                    fixtureTime(),
            )

    assertNotNull(result)
    assertEquals("expense", result!!.type)
    assertEquals(12_505_050L, result.amountPaise)
    assertEquals("2026-10-12", result.localDate)
    assertEquals("XXXX1234", result.maskedAccount)
    assertEquals("123456789012", result.referenceId)
    assertEquals("BigBasket", result.merchant)
    assertEquals("upi", result.paymentMethod)
    assertTrue(result.confidence in 0..100)
  }

  @Test
  fun supportsRupeeAndRsFormatsAndIncomingCredits() {
    val rupee = BankSmsParser.parse("AD-SBIINB", "₹500.00 credited to your account.", fixtureTime())
    val rs = BankSmsParser.parse("VM-ICICIB", "Rs 8,000 credited from employer.", fixtureTime())

    assertEquals("income", rupee?.type)
    assertEquals(50_000L, rupee?.amountPaise)
    assertEquals("income", rs?.type)
    assertEquals(800_000L, rs?.amountPaise)
  }

  @Test
  fun parsesKotakReceivedCreditFormat() {
    val result =
            BankSmsParser.parse(
                    "AD-KOTAKB-S",
                    "Received Rs.2001.00 in your Kotak Bank AC 2154 from AKSHAY BAPURAO DHOOD on 29-09-26.UPI Ref:502382747469",
                    fixtureTime(),
            )

    assertNotNull(result)
    assertEquals("income", result!!.type)
    assertEquals(200_100L, result.amountPaise)
    assertEquals("2026-09-29", result.localDate)
    assertTrue(result.localTime.matches(Regex("""\d{2}:\d{2}:\d{2}""")))
    assertEquals("XXXX2154", result.maskedAccount)
    assertEquals("502382747469", result.referenceId)
    assertEquals("upi", result.paymentMethod)
  }

  @Test
  fun parsesShortNumericDatesAsTwentyFirstCenturyDates() {
    val result =
            BankSmsParser.parse(
                    "AD-KOTAKB-S",
                    "Received Rs.2001.00 in your Kotak Bank AC 2154 on 04-11-26. UPI Ref:947311204566",
                    fixtureTime(),
            )

    assertEquals("2026-11-04", result?.localDate)
  }

  @Test
  fun classifiesTransfersCardPaymentsAndUncertainTransactionAlertsForReview() {
    val transfer =
            BankSmsParser.parse(
                    "VM-KOTAKB",
                    "IMPS transfer of Rs.500.00 on 29-09-26 Ref:ABC123456",
                    fixtureTime(),
            )
    val cardPayment =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs.500.00 paid for credit card bill on 29-09-26",
                    fixtureTime(),
            )
    val uncertain =
            BankSmsParser.parse("VM-KOTAKB", "Bank transaction amount Rs.25.00", fixtureTime())

    assertEquals("transfer", transfer?.type)
    assertEquals("credit_card_payment", cardPayment?.type)
    assertEquals("expense", uncertain?.type)
    assertTrue(requireNotNull(uncertain).confidence < 75)
    assertTrue(BankSmsParser.isLoanAlert("Loan EMI Rs.500 debited"))
    assertEquals(
            "18:42:17",
            BankSmsParser.parse(
                            "VM-HDFCBK",
                            "Rs.500 debited on 29-09-26 at 18:42:17",
                            fixtureTime()
                    )
                    ?.localTime,
    )
  }

  @Test
  fun classifiesRefundsAndReversalsSeparately() {
    val refund =
            BankSmsParser.parse("VM-AXISBK", "Rs. 250.00 refunded to your account.", fixtureTime())
    val reversal =
            BankSmsParser.parse("VM-AXISBK", "INR 250.00 transaction reversed.", fixtureTime())

    assertEquals("refund", refund?.type)
    assertEquals("refund", reversal?.type)
  }

  @Test
  fun usesExplicitDateOrReceivedDateAndPenalizesMalformedDate() {
    val explicit = BankSmsParser.parse("VM-HDFCBK", "Rs 10 debited on 11-Oct-2026.", fixtureTime())
    val fallback = BankSmsParser.parse("VM-HDFCBK", "Rs 10 debited.", fixtureTime())
    val malformed = BankSmsParser.parse("X", "Rs 10 debited on 45/19/2026.", fixtureTime())

    assertEquals("2026-10-11", explicit?.localDate)
    assertEquals("2026-10-12", fallback?.localDate)
    assertTrue(requireNotNull(malformed).confidence < requireNotNull(fallback).confidence)
  }

  @Test
  fun fingerprintsByReferenceAndByNormalizedBodyForRepeatedDelivery() {
    val first = BankSmsParser.parse("VM-HDFCBK", "Rs 25 debited. Ref ABC123456", fixtureTime())
    val redelivered =
            BankSmsParser.parse("AD-ICICIB", "Rs 25 debited. Ref ABC123456", fixtureTime() + 60_000)
    val bodyOnly = BankSmsParser.parse("VM-HDFCBK", "Rs 25 debited from account", fixtureTime())
    val normalizedBodyOnly =
            BankSmsParser.parse("VM-HDFCBK", "  Rs 25   debited from account ", fixtureTime())

    assertEquals(first?.fingerprint, redelivered?.fingerprint)
    assertEquals(bodyOnly?.fingerprint, normalizedBodyOnly?.fingerprint)
    assertNotEquals(first?.fingerprint, bodyOnly?.fingerprint)
    assertEquals(
            "sms-387a1a851959c2a97c1feaf59a42ac46ad726caa7a3d2cc5b53b551c0927ede1",
            first?.fingerprint,
    )
    assertEquals(
            "sms-240c07e1704ae8aba4d527921d1e37c41b1e3aed71f5fa3a091442549c7429dc",
            bodyOnly?.fingerprint,
    )
  }

  @Test
  fun scoresUncertainDetectionsForMandatoryReview() {
    val certain =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 500 debited on 12/10/2026. Ref ABC123456.",
                    fixtureTime(),
            )
    val uncertain = BankSmsParser.parse("X", "Rs 10 debited.", fixtureTime())

    assertTrue(requireNotNull(certain).confidence >= 75)
    assertTrue(requireNotNull(uncertain).confidence < 75)
  }

  @Test
  fun classifiesTransfersAndCardPaymentsButIgnoresLoansAndOtpMessages() {
    assertEquals(
            "transfer",
            BankSmsParser.parse(
                            "VM-HDFCBK",
                            "Rs 500 transferred to your other account.",
                            fixtureTime()
                    )
                    ?.type,
    )
    assertEquals(
            "credit_card_payment",
            BankSmsParser.parse(
                            "VM-HDFCBK",
                            "Rs 4000 debited for credit card bill payment.",
                            fixtureTime()
                    )
                    ?.type,
    )
    assertNull(BankSmsParser.parse("VM-SBIINB", "Rs 3500 debited for loan EMI.", fixtureTime()))

    // OTP and security-code messages must never become transactions.
    assertNull(
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Your OTP 123456 is for Rs 500 payment.",
                    fixtureTime()
            )
    )
    assertNull(
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Security code 123456 for transaction of Rs 500.",
                    fixtureTime()
            )
    )
    assertNull(
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Do not share this code 123456 for payment of Rs 500.",
                    fixtureTime()
            )
    )
    assertNull(
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Use code 123456 to authorize Rs 500 payment.",
                    fixtureTime()
            )
    )

    assertNull(BankSmsParser.parse("VM-HDFCBK", "Your available balance is Rs 500.", fixtureTime()))
  }

  @Test
  fun continuesParsingLegitimateDebitMessagesAfterOtpFiltering() {
    val result =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 500 debited from your account. Ref ABC123456",
                    fixtureTime(),
            )

    assertNotNull(result)
    assertEquals("expense", result!!.type)
    assertEquals(50_000L, result.amountPaise)
  }

  @Test
  fun countsCreditCardPurchasesAsExpensesAndRejectsMalformedMessages() {
    val cardPurchase =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "INR 450 debited for credit card purchase at Store.",
                    fixtureTime(),
            )
    assertEquals("expense", cardPurchase?.type)
    assertEquals("credit_card", cardPurchase?.paymentMethod)

    assertNull(BankSmsParser.parse("VM-HDFCBK", "Rs 1,2,3 debited.", fixtureTime()))
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Rs 0.00 credited.", fixtureTime()))
    val ambiguous = BankSmsParser.parse("VM-HDFCBK", "Rs 10 debited and credited.", fixtureTime())
    assertEquals("expense", ambiguous?.type)
    assertTrue(requireNotNull(ambiguous).confidence < 75)
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Money debited.", fixtureTime()))
  }

  private fun fixtureTime(): Long {
    val formatter =
            SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
              timeZone = TimeZone.getTimeZone("UTC")
            }
    formatter.applyPattern("yyyy-MM-dd HH:mm")
    return formatter.parse("2026-10-12 12:00")!!.time
  }
}
