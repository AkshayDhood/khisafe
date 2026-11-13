package __PACKAGE__.sms.processing

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CustomSmsRuleMatcherTest {
  @Test
  fun matchesCaseInsensitivelyAndTrimsWhitespace() {
    assertEquals(
            "food",
            CustomSmsRuleMatcher.findCategoryId(
                    listOf(rule(keyword = " Zomato ")),
                    "  Rs 450 debited at ZOMATO  ",
                    "expense",
                    "expense",
            ),
    )
  }

  @Test
  fun supportsAllConfiguredMatchTypes() {
    assertEquals("food", match("Zomato", "contains", "Paid at zomato"))
    assertEquals("food", match("Zomato", "exact", "  zomato "))
    assertEquals("food", match("Zomato", "starts_with", "zomato order"))
    assertEquals("food", match("Zomato", "ends_with", "order from zomato"))
    assertNull(match("Zomato", "exact", "order from zomato"))
  }

  @Test
  fun selectsHighestPriorityMatchDeterministically() {
    val selected =
            CustomSmsRuleMatcher.findCategoryId(
                    listOf(
                            rule(id = "lower", priority = 1),
                            rule(id = "higher", categoryId = "travel", priority = 2),
                    ),
                    "merchant",
                    "expense",
                    "expense",
            )
    assertEquals("travel", selected)

    val tied =
            CustomSmsRuleMatcher.findCategoryId(
                    listOf(
                            rule(id = "z", categoryId = "last"),
                            rule(id = "a", categoryId = "first"),
                    ),
                    "merchant",
                    "expense",
                    "expense",
            )
    assertEquals("first", tied)
  }

  @Test
  fun respectsEnabledStateTransactionFilterAndCategoryKind() {
    assertNull(matchRule(rule(isEnabled = false), "merchant", "expense", "expense"))
    assertNull(matchRule(rule(transactionType = "income"), "merchant", "expense", "expense"))
    assertEquals(
            "food",
            matchRule(rule(transactionType = "expense"), "merchant", "refund", "expense"),
    )
    assertNull(matchRule(rule(categoryKind = "income"), "merchant", "expense", "expense"))
    assertEquals(
            "food",
            matchRule(
                    rule(transactionType = "any", categoryKind = "income"),
                    "merchant",
                    "income",
                    "income",
            ),
    )
  }

  @Test
  fun ignoresEmptyKeywordsAndUnsupportedValues() {
    assertNull(matchRule(rule(keyword = "  "), "merchant", "expense", "expense"))
    assertNull(matchRule(rule(matchType = "regex"), "merchant", "expense", "expense"))
    assertNull(matchRule(rule(transactionType = null), "merchant", "expense", "expense"))
    assertNull(matchRule(rule(), "unrelated text", "expense", "expense"))
  }

  private fun match(keyword: String, matchType: String, text: String): String? =
          matchRule(rule(keyword = keyword, matchType = matchType), text, "expense", "expense")

  private fun matchRule(
          rule: CustomSmsRule,
          text: String,
          transactionType: String,
          categoryKind: String,
  ): String? =
          CustomSmsRuleMatcher.findCategoryId(listOf(rule), text, transactionType, categoryKind)

  private fun rule(
          id: String = "rule",
          keyword: String = "merchant",
          matchType: String = "contains",
          categoryId: String = "food",
          categoryKind: String = "expense",
          transactionType: String? = "any",
          priority: Int = 100,
          isEnabled: Boolean = true,
  ): CustomSmsRule =
          CustomSmsRule(
                  id,
                  keyword,
                  matchType,
                  categoryId,
                  categoryKind,
                  transactionType,
                  priority,
                  isEnabled,
          )
}
