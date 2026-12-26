package __PACKAGE__.sms.parser

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Test

class BankSmsParserTest {
  @Test
  fun parsesCompletedUpiCreditCardPurchases() {
    val examples =
            listOf(
                    Triple(
                            "A transaction of Rs. 45.00 was made using your HDFC Bank Sample Credit Card at shop.example9 pty via UPI 1234567 on 03/11/26 at 20:15. Not you? Block your Card: https://bank.example/block or SMS BLOCKPCC 4321 to 8888888888",
                            "shop.example9 pty",
                            "1234567",
                    ),
                    Triple(
                            "A transaction of Rs. 218.95 was made using your HDFC Bank Sample Credit Card at pizzashoponline ptybl via UPI 123456789012 on 22/09/26 at 21:21. Not you? Block your Card: https://bank.example/block",
                            "pizzashoponline ptybl",
                            "123456789012",
                    ),
            )
    examples.forEachIndexed { index, (body, merchant, reference) ->
      val result = BankSmsParser.parse("VM-HDFCBK", body, fixtureTime())
      assertNotNull(result)
      result!!
      assertEquals("expense", result.type)
      assertEquals(if (index == 0) 4_500L else 21_895L, result.amountPaise)
      assertEquals(if (index == 0) "2026-11-03" else "2026-09-22", result.localDate)
      assertEquals(if (index == 0) "20:15:00" else "21:21:00", result.localTime)
      assertEquals("credit_card", result.paymentMethod)
      assertEquals(merchant, result.merchant)
      assertEquals(reference, result.referenceId)
      assertNull(result.maskedAccount)
    }
  }

  @Test
  fun sanitizesIdentifierLikeMerchantTextBeforePersistence() {
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("ABC123456", "ABC123456"))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("ABCD.EFGHIJ1"))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("merchant.12345678.pending"))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("merchant.ABC12"))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("ABCD.EFGHIJ1 pty"))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("Rs. 500 paid at Example Store"))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("Store 4111 1111 1111 1111"))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("Store XX 1234"))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("Card **** 1234"))
    assertEquals(
            "shop.example9 pty",
            BankSmsParser.sanitizeMerchantForPersistence("shop.example9 pty"),
    )
    assertEquals("Amazon", BankSmsParser.sanitizeMerchantForPersistence("Amazon"))
  }

  @Test
  fun parsesMaskedAccountDebitFollowedByRecipientCredit() {
    val result =
            BankSmsParser.parse(
                    "VM-ICICIB",
                    "ICICI Bank Acct XX456 debited for Rs 680.00 on 21-Oct-26; SAMPLE PERSON credited. UPI:123456789012. Call 88888888 for dispute. SMS BLOCK 456 to 8888888888.",
                    fixtureTime(),
            )
    assertNotNull(result)
    result!!
    assertEquals("expense", result.type)
    assertEquals(68_000L, result.amountPaise)
    assertEquals("2026-10-21", result.localDate)
    assertEquals("XXXX456", result.maskedAccount)
    assertEquals("123456789012", result.referenceId)
    assertEquals("upi", result.paymentMethod)
    assertEquals(
            "income",
            BankSmsParser.parse(
                            "VM-ICICIB",
                            "Bank Acct XX456 credited for Rs 680.00; SAMPLE PERSON debited.",
                            fixtureTime(),
                    )
                    ?.type,
    )
  }

  @Test
  fun doesNotTreatNumericUpiAddressesAsReferences() {
    val result =
            BankSmsParser.parse(
                    "VM-ICICIB",
                    "Rs 25 debited from A/c XX123 via UPI 1234567@bank.",
                    fixtureTime(),
            )
    assertNotNull(result)
    assertNull(result!!.referenceId)
  }

  @Test
  fun retainsExistingFingerprintsWhenExtractingNumericUpiReferences() {
    val result =
            BankSmsParser.parse(
                    "VM-ICICIB",
                    "Rs 25 debited from A/c XX123 via UPI 1234567.",
                    fixtureTime(),
            )
    assertEquals("1234567", result?.referenceId)
    assertEquals(
            "sms-2f829bd35c926f5f4550e4bf41b22c77c5039696a72114e211108e19feeb48f8",
            result?.fingerprint,
    )
    assertTrue(result?.smsReferenceHash?.matches(Regex("""[a-f0-9]{64}""")) == true)
  }

  @Test
  fun hashesNormalizedSmsReferencesWithoutRetainingThePlaintext() {
    val dashed =
            BankSmsParser.parse(
                    "HDFCBK",
                    "Rs 25 debited from A/c XX123 via UPI Ref: ABC-1234567.",
                    fixtureTime(),
            )
    val compact =
            BankSmsParser.parse(
                    "HDFCBK",
                    "Rs 25 debited from A/c XX123 via UPI Ref: abc1234567.",
                    fixtureTime(),
            )

    assertEquals("ABC-1234567", dashed?.referenceId)
    assertEquals("abc1234567", compact?.referenceId)
    assertEquals(dashed?.smsReferenceHash, compact?.smsReferenceHash)
    assertFalse(dashed?.smsReferenceHash?.contains("ABC") == true)
  }

  @Test
  fun rejectsAmbiguousAndIncompleteVariantsOfNewFormats() {
    val rejected =
            listOf(
                    "A transaction of Rs. 45.00 will be made using your HDFC Bank Sample Credit Card via UPI 1234567.",
                    "A transaction of Rs. 45.00 was made using your HDFC Bank Sample Credit Card but was reversed.",
                    "A transaction of Rs. 45.00 was made using your HDFC Bank Sample Credit Card but failed.",
                    "A transaction of Rs. 45.00 was made using someone else's credit card.",
                    "Bank Acct XX123 debited and Acct XX456 credited for Rs 25.",
            )
    rejected.forEach { assertNull(it, BankSmsParser.parse("VM-HDFCBK", it, fixtureTime())) }
  }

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
    assertNull(uncertain)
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
    val malformed = BankSmsParser.parse("VM-HDFCBK", "Rs 10 debited on 45/19/2026.", fixtureTime())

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
    val uncertain = BankSmsParser.parse("VM-HDFCBK", "Rs 10 debited.", fixtureTime())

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
    assertEquals("expense", BankSmsParser.parse("VM-SBIINB", "Rs 3500 debited for loan EMI.", fixtureTime())?.type)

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
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Rs 10 debited and credited.", fixtureTime()))
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Money debited.", fixtureTime()))
  }

  @Test
  fun acceptsCommonBankFormats() {
    fun t(s: String, b: String) = BankSmsParser.parse(s, b, fixtureTime())
    assertEquals("expense", t("AX-SBIUPI", "Dear UPI user A/C X1234 debited by Rs 250.0 on date 12Oct26 trf to SHOP Refno 123456789012")?.type)
    assertEquals("expense", t("VM-ICICIB", "Rs 1,500.00 debited from your ICICI Bank Acct XX123 on 12-Oct-26; SHOP credited. UPI:123456789012")?.type)
    assertEquals("expense", t("VM-AXISBK", "INR 900.00 spent on Axis Bank Card no. XX4321 at AMAZON on 12-10-26")?.type)
    assertEquals("expense", t("VM-SBIINB", "Rs.2000 withdrawn from A/c XX1234 at ATM on 12/10/26. Ref 556677")?.type)
    assertEquals("income", t("VM-HDFCBK", "Rs.50000.00 credited to a/c XX1234 on 12-10-26 salary. Ref 998877")?.type)
    assertEquals("income", t("VM-YESBNK", "Interest of Rs 120.50 credited to your A/c XX9876 on 12-10-26")?.type)
    assertEquals("income", t("VM-IDFCFB", "Rs 3000 deposited in your account XX1111 on 12-10-26")?.type)
    assertEquals("expense", t("VM-PNBSMS", "RTGS of Rs 100000 sent. UTR: RTGS1234567")?.type)
    assertEquals("refund", t("VM-FEDBNK", "Refund of Rs 499 credited to your account XX2222")?.type)
  }

  @Test
  fun rejectsNonTransactionalAndPromotionalMessages() {
    val rejected =
            listOf(
                    "Your Ola account has been credited with Rs 90 off* coupon valid for the next 3 rides. Your coupon will be auto applied in the Ola app. Check now: https://shrtsms.in/OLACBS/dtfA3",
                    "Get Rs 500 cashback offer on your next payment",
                    "Get up to Rs 10,000 instant credit now",
                    "Your shopping voucher is worth Rs 1,000",
                    "Special EMI offer available on Rs 20,000",
                    "Your account is eligible for a pre-approved loan of Rs 5,00,000",
                    "Reminder: Rs 1,200 EMI due on 15-10-26 for account XX1234",
                    "Your SIP of Rs 5,000 is scheduled for tomorrow",
                    "SIP of Rs 5000 registered in your mutual fund folio",
                    "Rs 500 will be debited from your account on 15-10-26",
                    "Transaction of Rs 500 failed on your card XX1234",
                    "Txn of Rs 500 declined due to insufficient funds in a/c XX1234",
                    "Payment of Rs 500 is pending for your account XX1234",
                    "Rahul has requested Rs 500 via UPI collect request",
                    "Autopay mandate of Rs 999 created on your account XX1234",
                    "Netflix subscription renewal of Rs 649 due, a/c XX1234",
                    "Mini statement for A/c XX1234: Rs 500 debited",
                    "Avl bal in A/c XX1234 is Rs 10,500.00",
                    "Login alert: your account XX1234 was accessed, Rs 500 limit",
                    "Your OTP is 123456 for Rs 500 debit from account XX1234",
                    "Your EMI of Rs 5,000 for loan XX1234 is due on 15-10-26",
                    "Refund of Rs 499 initiated for your account XX1234",
                    "Your SIP of Rs 5,000 is registered. Mandate created for account XX1234",
            )
    rejected.forEach { assertNull(it, BankSmsParser.parse("VM-HDFCBK", it, fixtureTime())) }
  }

  @Test
  fun acceptsCompletedEmiLoanSipAndLinkedMessagesWithoutSender() {
    fun t(b: String) = BankSmsParser.parse("MYBANK", b, fixtureTime())
    assertEquals("expense", t("Rs 5,000 debited from A/c XX1234 towards loan EMI. Ref ABC123456")?.type)
    assertEquals("income", t("Loan of Rs 5,00,000 disbursed and credited to your A/c XX1234")?.type)
    assertEquals("expense", t("Rs 5000 debited from your A/c XX1234 for SIP. Ref SIP998877")?.type)
    assertEquals("expense", BankSmsParser.parse("+919800000000", "Rs 250 debited from A/c XX1234 via UPI. Details: https://bank.example/t/1", fixtureTime())?.type)
    assertEquals("income", t("Rs 5000 credited to your A/c XX1234 by NEFT. UTR: N123456789")?.type)
    assertEquals("2026-10-12", t("Rs 10 debited from A/c XX1234 on 12Oct26")?.localDate)
    assertEquals(50_000L, t("Avl Bal Rs 9,999.00. Rs 500 debited from A/c XX1234")?.amountPaise)
    assertNull(BankSmsParser.parse("MYBANK", "Rs 10 debited from A/c XX1234 ".repeat(200), fixtureTime()))
  }

  @Test
  fun doesNotGuessAmbiguousDirection() {
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Rs 10 debited and credited.", fixtureTime()))
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Rs 100 debited. Txn reversed", fixtureTime()))
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Refund of Rs 100 sent to merchant", fixtureTime()))
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Rs 10 debited and credited for credit card bill", fixtureTime()))
    // "your" only counts when it modifies an account, not a third party.
    assertNull(
            BankSmsParser.parse("VM-HDFCBK", "Rs 25 debited and credited to your friend", fixtureTime())
    )
    assertEquals(
            "income",
            BankSmsParser.parse("VM-HDFCBK", "Rs 25 credited to your A/c XX1234, debited from A/c XX9999", fixtureTime())?.type,
    )
  }

  @Test
  fun keepsGenuineMessagesWithDueWordsAndBlockFooters() {
    assertEquals(
            "expense",
            BankSmsParser.parse("VM-HDFCBK", "Rs 500 debited from A/c XX1234 on 12-10-26. Ref ABC123456. Never share OTP, PIN or CVV with anyone.", fixtureTime())?.type,
    )
    assertEquals(
            "transfer",
            BankSmsParser.parse("VM-HDFCBK", "IMPS: Rs 500 debited from A/c XX1234 and credited to A/c XX5678. Ref 123456789", fixtureTime())?.type,
    )
    assertNull(BankSmsParser.parse("VM-HDFCBK", "482913 is your OTP for Rs 500 payment", fixtureTime()))
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Enter UPI PIN to pay Rs 500 to SHOP", fixtureTime()))
    assertEquals(
            "credit_card_payment",
            BankSmsParser.parse("VM-HDFCBK", "Rs 5000 received towards credit card bill. Total due Rs 200, due on 05-11-26", fixtureTime())?.type,
    )
    assertEquals(
            "expense",
            BankSmsParser.parse("VM-SBIINB", "Rs 295 debited from A/c XX1234 as charges for insufficient balance. To block card call 1800", fixtureTime())?.type,
    )
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Mars 500 credited to your account", fixtureTime()))
    assertNull(BankSmsParser.parse("VM-HDFCBK", "Rs 25 amount in account XX1234", fixtureTime()))
    assertEquals(
            "expense",
            BankSmsParser.parse("VM-HDFCBK", "Rs 25 debited from your A/c XX1234 and credited to SHOP", fixtureTime())?.type,
    )
  }

  @Test
  fun keepsOnlyLastDigitsOfAccount() {
    val result =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 100 debited from A/c XXXXXX1234 on 12-10-26. Ref ABC123456",
                    fixtureTime(),
            )
    assertEquals("XXXX1234", result?.maskedAccount)
  }

  @Test
  fun identifiesCardSpendWithoutLiteralCreditWordAndDedicatedCardSenders() {
    val cardSpend =
            BankSmsParser.parse(
                    "VM-AXISBK",
                    "INR 900.00 spent on Axis Bank Card no. XX4321 at AMAZON on 12-10-26",
                    fixtureTime(),
            )
    assertEquals("credit_card", cardSpend?.paymentMethod)
    assertEquals("XXXX4321", cardSpend?.maskedAccount)

    assertTrue(BankSenderRegistry.isCreditCardSender("VM-HDFCCC-S"))
    assertTrue(BankSenderRegistry.isCreditCardSender("VM-SBICRD-T"))
    assertTrue(BankSenderRegistry.isCreditCardSender("VM-BOBCRD-S"))

    val ccSenderSpend =
            BankSmsParser.parse(
                    "VM-HDFCCC-S",
                    "Rs 500 spent at STORE on 12-10-26. Ref TXN998877",
                    fixtureTime(),
            )
    assertEquals("credit_card", ccSenderSpend?.paymentMethod)
  }

  @Test
  fun extractsCardDigitsNotDebitBankDigitsForCreditCardPayments() {
    val ccPayment =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 5000 debited from A/c XX1234 towards Credit Card XX5678 on 12-10-26",
                    fixtureTime(),
            )
    assertEquals("credit_card_payment", ccPayment?.type)
    assertEquals("XXXX5678", ccPayment?.maskedAccount)

    val ccPaymentWithoutCardDigits =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 5000 debited from A/c XX1234 towards credit card bill on 12-10-26",
                    fixtureTime(),
            )
    assertEquals("credit_card_payment", ccPaymentWithoutCardDigits?.type)
    assertNull(ccPaymentWithoutCardDigits?.maskedAccount)

    val ccPaymentGenericCardLabel =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 5000 debited from A/c XX1234 towards Card XX5678 on 12-10-26",
                    fixtureTime(),
            )
    assertEquals("credit_card_payment", ccPaymentGenericCardLabel?.type)
    assertEquals("XXXX5678", ccPaymentGenericCardLabel?.maskedAccount)

    val ccPaidWithIssuerPrefix =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 5000 paid towards your HDFC Credit Card ending 5678 on 12-10-26",
                    fixtureTime(),
            )
    assertEquals("credit_card_payment", ccPaidWithIssuerPrefix?.type)
    assertEquals("XXXX5678", ccPaidWithIssuerPrefix?.maskedAccount)

    val iciciPaymentReceived =
            BankSmsParser.parse(
                    "VM-ICICIB",
                    "Dear Customer, Payment of INR 12,094.21 has been received on your ICICI Bank Credit Card Account 4xxx4000 on 30-OCT-26.Thank you.",
                    fixtureTime(),
            )
    assertEquals("credit_card_payment", iciciPaymentReceived?.type)
    assertEquals(1209421L, iciciPaymentReceived?.amountPaise)
    assertEquals("2026-10-30", iciciPaymentReceived?.localDate)
    assertEquals("XXXX4000", iciciPaymentReceived?.maskedAccount)
    assertEquals("ICICI", iciciPaymentReceived?.institutionCode)
    assertNotEquals("credit_card", iciciPaymentReceived?.paymentMethod)

    val paymentCredited =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Payment of Rs. 2,500.00 credited to your HDFC Bank Credit Card XX4000 on 30-OCT-26",
                    fixtureTime(),
            )
    assertEquals("credit_card_payment", paymentCredited?.type)
    assertEquals("XXXX4000", paymentCredited?.maskedAccount)

    val thankYouPayment =
            BankSmsParser.parse(
                    "VM-AXISBK",
                    "Thank you for your payment of INR 3,000 towards your Axis Bank Credit Card XX4000 on 30-OCT-26",
                    fixtureTime(),
            )
    assertEquals("credit_card_payment", thankYouPayment?.type)
    assertEquals("XXXX4000", thankYouPayment?.maskedAccount)

    val normalBankDeposit =
            BankSmsParser.parse(
                    "VM-ICICIB",
                    "Dear Customer, Payment of INR 12,094.21 has been received in your ICICI Bank Account XX4000 on 30-OCT-26.",
                    fixtureTime(),
            )
    assertEquals("income", normalBankDeposit?.type)
  }

  @Test
  fun rejectsGenericAlphabeticWordsAsTransactionReferencesAndExtractsSecondaryTransferAccount() {
    val genericRefA =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 500 debited from A/c XX1234 at Cafe reference number on 12-10-26",
                    fixtureTime(),
            )
    val genericRefB =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs 750 debited from A/c XX1234 at BookStore reference number on 12-10-26",
                    fixtureTime(),
            )
    assertNull(genericRefA?.referenceId)
    assertNull(genericRefB?.referenceId)
    assertFalse(genericRefA?.fingerprint == genericRefB?.fingerprint)

    val transfer =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "IMPS: Rs 500 debited from A/c XX1234 and credited to A/c XX5678. Ref 123456789",
                    fixtureTime(),
            )
    assertEquals("transfer", transfer?.type)
    assertEquals("XXXX1234", transfer?.maskedAccount)
    assertEquals("XXXX5678", transfer?.secondaryMaskedAccount)
  }

  @Test
  fun extractsAlphanumericAndDigitLeadingUpiVpasAndAuthCodes() {
    val pixel =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Spent Rs.50.00 On HDFC Bank Pixel Play Credit Card ending with 0178 at Q598015619@ybl on 26/12/2026 at 19:58. UPI Ref: 946431339995",
                    fixtureTime(),
            )
    assertNotNull(pixel)
    assertEquals("expense", pixel!!.type)
    assertEquals(5_000L, pixel.amountPaise)
    assertEquals("XXXX0178", pixel.maskedAccount)
    assertEquals("Q598015619@ybl", pixel.merchant)
    assertEquals("946431339995", pixel.referenceId)
    assertEquals("HDFC", pixel.institutionCode)
    assertEquals(
            "Q598015619@ybl",
            BankSmsParser.sanitizeMerchantForPersistence(pixel.merchant, pixel.referenceId, allowVpaMerchant = true),
    )

    val digitVpa =
            BankSmsParser.parse(
                    "VM-HDFCBK",
                    "Rs.120.00 debited from A/c XX0662 at 9876543210@ybl on 26/12/2026 at 14:20. Auth Code: AUTH789012",
                    fixtureTime(),
            )
    assertNotNull(digitVpa)
    assertEquals("9876543210@ybl", digitVpa!!.merchant)
    assertEquals("AUTH789012", digitVpa.referenceId)
    assertEquals(
            "9876543210@ybl",
            BankSmsParser.sanitizeMerchantForPersistence(digitVpa.merchant, digitVpa.referenceId, allowVpaMerchant = true),
    )
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("user@gmail.com", null, allowVpaMerchant = true))
    assertNull(BankSmsParser.sanitizeMerchantForPersistence("9876543210", null, allowVpaMerchant = true))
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
