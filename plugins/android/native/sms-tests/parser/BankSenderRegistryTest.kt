package __PACKAGE__.sms.parser

import __PACKAGE__.sms.receiver.SmsAccountCandidate
import __PACKAGE__.sms.receiver.SmsAccountMatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BankSenderRegistryTest {
  @Test
  fun identifiesKnownBankAndCreditCardSendersWithInstitutionCodes() {
    val hdfcBank = BankSenderRegistry.identifyDetailed("VM-HDFCBK-S")
    assertNotNull(hdfcBank)
    assertEquals("HDFC", hdfcBank?.institutionCode)
    assertFalse(hdfcBank?.isCreditCardSender == true)

    val hdfcCard = BankSenderRegistry.identifyDetailed("AD-HDFCCC-T")
    assertNotNull(hdfcCard)
    assertEquals("HDFC", hdfcCard?.institutionCode)
    assertTrue(hdfcCard?.isCreditCardSender == true)

    val iciciBank = BankSenderRegistry.identifyDetailed("VM-ICICIB-S")
    assertEquals("ICICI", iciciBank?.institutionCode)
    assertFalse(iciciBank?.isCreditCardSender == true)

    val kotak = BankSenderRegistry.identifyDetailed("JD-KOTAKB-S")
    assertEquals("KOTAK", kotak?.institutionCode)

    val sbi = BankSenderRegistry.identifyDetailed("AD-SBIINB")
    assertEquals("SBI", sbi?.institutionCode)

    val sbiCard = BankSenderRegistry.identifyDetailed("VM-SBICRD-T")
    assertEquals("SBI", sbiCard?.institutionCode)
    assertTrue(sbiCard?.isCreditCardSender == true)
  }

  @Test
  fun rejectsUnknownBlankAndOverlyLongSenders() {
    assertNull(BankSenderRegistry.identifyDetailed(null))
    assertNull(BankSenderRegistry.identifyDetailed(""))
    assertNull(BankSenderRegistry.identifyDetailed("   "))
    assertNull(BankSenderRegistry.identifyDetailed("UNKNOWN"))
    assertNull(BankSenderRegistry.identifyDetailed("A".repeat(31)))
    assertFalse(BankSenderRegistry.isKnownBankSender("UNKNOWN"))
    assertFalse(BankSenderRegistry.isCreditCardSender("UNKNOWN"))
  }

  @Test
  fun smsAccountMatcherPrioritizesExplicitProductNameAndEnforcesTypeSeparation() {
    val hdfcBank = SmsAccountCandidate("bank-hdfc", "HDFC Bank", "bank", false, "HDFC", "0662")
    val pixelCard = SmsAccountCandidate("cc-pixel", "HDFC Pixel Play", "credit_card", false, "HDFC", "0178")
    val coralCard = SmsAccountCandidate("cc-coral", "ICICI Coral", "credit_card", false, "ICICI", "4000")
    val pixelAlt = SmsAccountCandidate("cc-pixel-alt", "HDFC Pixel", "credit_card", false, "HDFC", "9999")
    val all = listOf(hdfcBank, pixelCard, coralCard)

    // Explicit Pixel Play beats conflicting Coral last-four
    assertEquals(
            "cc-pixel",
            SmsAccountMatcher.suggestCreditCardAccountId(
                    all,
                    "XXXX4000",
                    "HDFC",
                    "VM-HDFCBK Spent Rs 500 on Pixel Play Credit Card ending 4000",
            ),
    )

    // Coral matches ICICI Coral
    assertEquals(
            "cc-coral",
            SmsAccountMatcher.suggestCreditCardAccountId(
                    all,
                    "XXXX4000",
                    "ICICI",
                    "VM-ICICIB Spent Rs 250 on ICICI Coral Card",
            ),
    )

    // Ambiguous Pixel match returns null when no last-four disambiguates
    assertNull(
            SmsAccountMatcher.suggestCreditCardAccountId(
                    listOf(pixelCard, pixelAlt, coralCard),
                    null,
                    null,
                    "Spent Rs 200 on Pixel card",
            ),
    )

    // Strict type separation
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    listOf(pixelCard),
                    "expense",
                    "upi",
                    "XXXX0178",
                    "HDFC",
                    null,
            ),
    )
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfcBank),
                    "expense",
                    "credit_card",
                    "XXXX0662",
                    "HDFC",
                    null,
            ),
    )

    // Unknown institution with unique last-four selects bank account before default
    assertEquals(
            "bank-hdfc",
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfcBank),
                    "expense",
                    "upi",
                    "XXXX0662",
                    null,
                    "other-default",
            ),
    )
  }
}
