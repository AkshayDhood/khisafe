package __PACKAGE__.sms.processing

import java.util.Locale

internal data class CustomSmsRule(
        val id: String,
        val keyword: String,
        val matchType: String,
        val categoryId: String,
        val categoryKind: String,
        val transactionType: String?,
        val priority: Int,
        val isEnabled: Boolean,
)

internal object CustomSmsRuleMatcher {
  fun findCategoryId(
          rules: List<CustomSmsRule>,
          text: String,
          transactionType: String,
          categoryKind: String,
  ): String? {
    val normalizedText = text.trim().lowercase(Locale.ROOT)
    if (normalizedText.isEmpty()) return null

    return rules
            .asSequence()
            .filter { it.isEnabled }
            .sortedWith(compareByDescending<CustomSmsRule> { it.priority }.thenBy { it.id })
            .firstOrNull { rule ->
              val keyword = rule.keyword.trim().lowercase(Locale.ROOT)
              keyword.isNotEmpty() &&
                      rule.categoryKind == categoryKind &&
                      matchesTransactionType(rule.transactionType, transactionType) &&
                      matchesKeyword(normalizedText, keyword, rule.matchType)
            }
            ?.categoryId
  }

  private fun matchesTransactionType(filter: String?, transactionType: String): Boolean =
          when (filter) {
            "any" -> true
            "expense" -> transactionType == "expense" || transactionType == "refund"
            "income" -> transactionType == "income"
            else -> false
          }

  private fun matchesKeyword(text: String, keyword: String, matchType: String): Boolean =
          when (matchType) {
            "contains" -> text.contains(keyword)
            "exact" -> text == keyword
            "starts_with" -> text.startsWith(keyword)
            "ends_with" -> text.endsWith(keyword)
            else -> false
          }
}
