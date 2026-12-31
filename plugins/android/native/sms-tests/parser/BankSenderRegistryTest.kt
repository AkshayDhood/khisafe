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

    // Conflicting institution + last-four with product name remains unresolved (never guess)
    assertNull(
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

  @Test
  fun mapsExtendedBanksAndCardIssuersToCanonicalInstitutionCodes() {
    assertEquals("INDUSIND", BankSenderRegistry.identifyDetailed("VM-INDUSB-S")?.institutionCode)
    assertEquals("YES", BankSenderRegistry.identifyDetailed("VM-YESBK-S")?.institutionCode)
    assertEquals("FEDERAL", BankSenderRegistry.identifyDetailed("VM-FEDBK-S")?.institutionCode)
    assertEquals("RBL", BankSenderRegistry.identifyDetailed("VM-RBLBNK-S")?.institutionCode)
    assertEquals("AU", BankSenderRegistry.identifyDetailed("VM-AUBANK-S")?.institutionCode)
    assertEquals("AMEX", BankSenderRegistry.identifyDetailed("VM-AMEXIN-S")?.institutionCode)
    assertEquals("ONECARD", BankSenderRegistry.identifyDetailed("VM-ONECRD-S")?.institutionCode)
    assertEquals("BANDHAN", BankSenderRegistry.identifyDetailed("VM-BANDHN-S")?.institutionCode)
    assertEquals("PAYTM_PB", BankSenderRegistry.identifyDetailed("VM-PAYTMB-S")?.institutionCode)
    assertEquals("CITI", BankSenderRegistry.identifyDetailed("VM-CITICC-S")?.institutionCode)
    assertEquals("SARASWAT", BankSenderRegistry.identifyDetailed("VM-SARBNK-S")?.institutionCode)
  }

  @Test
  fun defaultBankAndCardFallbacksRejectConflictingInstitutionOrLastFour() {
    val hdfcBank1 = SmsAccountCandidate("bank-hdfc-1", "HDFC Bank", "bank", false, "HDFC", "0662")
    val hdfcBank2 = SmsAccountCandidate("bank-hdfc-2", "HDFC Salary", "bank", false, "HDFC", "5555")
    val hdfcCard1 = SmsAccountCandidate("cc-hdfc-1", "HDFC Pixel Play", "credit_card", false, "HDFC", "0178")
    val hdfcCard2 = SmsAccountCandidate("cc-hdfc-2", "HDFC Millennia", "credit_card", false, "HDFC", "2222")
    val cash = SmsAccountCandidate("cash-1", "Cash", "cash", false, null, null)
    val all = listOf(hdfcBank1, hdfcBank2, hdfcCard1, hdfcCard2, cash)

    // Matching institution with no last four uses default bank account
    assertEquals(
            "bank-hdfc-1",
            SmsAccountMatcher.suggestAccountId(all, "expense", "upi", null, "HDFC", "bank-hdfc-1", null, "cc-hdfc-1"),
    )
    // Conflicting institution rejects default bank account
    assertNull(
            SmsAccountMatcher.suggestAccountId(all, "expense", "upi", null, "AXIS", "bank-hdfc-1", null, "cc-hdfc-1"),
    )
    // Conflicting explicit last four rejects default bank account
    assertNull(
            SmsAccountMatcher.suggestAccountId(all, "expense", "upi", "XXXX9999", "HDFC", "bank-hdfc-1", null, "cc-hdfc-1"),
    )
    // Cash is never selected as default bank fallback
    assertNull(
            SmsAccountMatcher.suggestAccountId(all, "expense", "upi", null, null, "cash-1", null, "cc-hdfc-1"),
    )
    // Compatible credit card fallback works
    assertEquals(
            "cc-hdfc-1",
            SmsAccountMatcher.suggestCreditCardAccountId(all, null, "HDFC", null, "cc-hdfc-1"),
    )
    // Conflicting issuer rejects default credit card
    assertNull(
            SmsAccountMatcher.suggestCreditCardAccountId(all, null, "ICICI", null, "cc-hdfc-1"),
    )
    // Conflicting explicit last four rejects default credit card
    assertNull(
            SmsAccountMatcher.suggestCreditCardAccountId(all, "XXXX9999", "HDFC", null, "cc-hdfc-1"),
    )
    // Bank account is never selected as credit card default
    assertNull(
            SmsAccountMatcher.suggestCreditCardAccountId(all, null, null, null, "bank-hdfc-1"),
    )
  }

  @Test
  fun bankAccountMatchingParityCoversNameRefinementAndLastFourConflicts() {
    val hdfcSavings = SmsAccountCandidate("bank-hdfc-sav", "HDFC Savings", "bank", false, "HDFC", "0662")
    val hdfcSalary = SmsAccountCandidate("bank-hdfc-sal", "HDFC Salary", "bank", false, "HDFC", "5555")
    val iciciShared = SmsAccountCandidate("bank-icici-dup", "ICICI Main", "bank", false, "ICICI", "5555")
    val cash = SmsAccountCandidate("cash-1", "Cash", "cash", false, null, null)
    val all = listOf(hdfcSavings, hdfcSalary, iciciShared, cash)

    // 1. Multiple accounts under same bank, uniquely resolved by account name
    assertEquals(
            "bank-hdfc-sal",
            SmsAccountMatcher.suggestAccountId(
                    all,
                    "expense",
                    "upi",
                    null,
                    "HDFC",
                    null,
                    "Debit from HDFC Salary account",
            ),
    )

    // 2. Ambiguous account-name match remains unresolved
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    all,
                    "expense",
                    "upi",
                    null,
                    "HDFC",
                    null,
                    "Debit from HDFC account",
            ),
    )

    // 3. Account name conflicting with explicit last-four digits still matches compatible inst+last4
    assertEquals(
            "bank-hdfc-sav",
            SmsAccountMatcher.suggestAccountId(
                    all,
                    "expense",
                    "upi",
                    "XXXX0662",
                    "HDFC",
                    null,
                    "Debit from HDFC Salary account XXXX0662",
            ),
    )

    // 4. Exact last-four match without institution code
    assertEquals(
            "bank-hdfc-sav",
            SmsAccountMatcher.suggestAccountId(all, "expense", "upi", "XXXX0662", null, null),
    )

    // 5. Last-four match with conflicting institution code remains unresolved
    assertNull(
            SmsAccountMatcher.suggestAccountId(all, "expense", "upi", "XXXX0662", "AXIS", "bank-hdfc-sav"),
    )

    // 6. Multiple accounts sharing same last-four without institution remains unresolved
    assertNull(
            SmsAccountMatcher.suggestAccountId(all, "expense", "upi", "XXXX5555", null, "bank-hdfc-sal"),
    )

    // 7. Cash is never selected as fallback
    assertNull(
            SmsAccountMatcher.suggestAccountId(all, "expense", "upi", null, null, "cash-1"),
    )
  }

  @Test
  fun priority4AccountNameRefinementNeverOverridesExplicitInstitutionConflict() {
    val hdfcSalary = SmsAccountCandidate("hdfc-1", "Salary Saver", "bank", false, "HDFC", null)
    val iciciDaily = SmsAccountCandidate("icici-1", "Daily Spend", "bank", false, "ICICI", null)
    val accounts = listOf(hdfcSalary, iciciDaily)

    // Explicit institution conflict (SBI vs HDFC) must NOT match "Salary Saver"
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    accounts,
                    "expense",
                    "upi",
                    null,
                    "SBI",
                    null,
                    "Debit from Salary Saver account",
            ),
    )

    // Missing institution uniquely matches by account name
    assertEquals(
            "hdfc-1",
            SmsAccountMatcher.suggestAccountId(
                    accounts,
                    "expense",
                    "upi",
                    null,
                    null,
                    null,
                    "Debit from Salary Saver account",
            ),
    )

    // Matching institution with unique product name matches cleanly
    assertEquals(
            "hdfc-1",
            SmsAccountMatcher.suggestAccountId(
                    listOf(hdfcSalary, SmsAccountCandidate("hdfc-2", "Travel Fund", "bank", false, "HDFC", null)),
                    "expense",
                    "upi",
                    null,
                    "HDFC",
                    null,
                    "Debit from Salary Saver account",
            ),
    )

    // Multiple accounts sharing the same product name remain ambiguous (null)
    val dupA = SmsAccountCandidate("b1", "Salary", "bank", false, "HDFC", null)
    val dupB = SmsAccountCandidate("b2", "Salary", "bank", false, "ICICI", null)
    assertNull(
            SmsAccountMatcher.suggestAccountId(
                    listOf(dupA, dupB),
                    "expense",
                    "upi",
                    null,
                    null,
                    null,
                    "Salary account debit",
            ),
    )
  }

  @Test
  fun senderRegistryNormalizesCaseAndWhitespaceWithoutFalsePositives() {
    assertEquals("HDFC", BankSenderRegistry.identifyDetailed("  vm-hdfcbk-s  ")?.institutionCode)
    assertEquals("ICICI", BankSenderRegistry.identifyDetailed("ad-icicib-t")?.institutionCode)
    assertNull(BankSenderRegistry.identifyDetailed("VM-FAKEHDFC-S"))
    assertNull(BankSenderRegistry.identifyDetailed("VM-HDFCXX-S"))
  }
}
