package __PACKAGE__.sms.receiver

import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeParseException
import java.time.temporal.ChronoUnit
import java.util.Locale

private const val AUTO_ADD_MIN_CONFIDENCE = 75

internal data class SmsRefundMatchInput(
        val accountId: String?,
        val amountPaise: Long,
        val localDate: String,
        val localTime: String?,
        val merchant: String?,
)

internal data class SmsRefundExpenseCandidate(
        val id: String,
        val accountId: String,
        val amountPaise: Long,
        val alreadyRefundedPaise: Long,
        val localDate: String,
        val localTime: String?,
        val merchant: String?,
)

internal object SmsRefundMatcher {
  private const val REFUND_WINDOW_DAYS = 14L

  fun findUniqueOriginalExpense(
          refund: SmsRefundMatchInput,
          candidates: List<SmsRefundExpenseCandidate>,
  ): String? {
    val refundAccountId = refund.accountId?.takeIf { it.isNotBlank() } ?: return null
    if (refund.amountPaise <= 0L) return null
    val refundDate = parseDate(refund.localDate) ?: return null
    val refundTime = refund.localTime?.let { parseTime(it) ?: return null }

    val matches =
            candidates.filter { candidate ->
              if (candidate.accountId != refundAccountId || candidate.amountPaise <= 0L) {
                return@filter false
              }
              val remainingRefundable = candidate.amountPaise - candidate.alreadyRefundedPaise
              if (remainingRefundable < refund.amountPaise) return@filter false

              val expenseDate = parseDate(candidate.localDate) ?: return@filter false
              val daysBetween = ChronoUnit.DAYS.between(expenseDate, refundDate)
              if (daysBetween !in 0L..REFUND_WINDOW_DAYS) return@filter false

              if (daysBetween == 0L && refundTime != null) {
                val expenseTime =
                        candidate.localTime?.let { parseTime(it) ?: return@filter false }
                if (expenseTime != null && expenseTime.isAfter(refundTime)) return@filter false
              }

              val expenseMerchant = normalizeMerchant(candidate.merchant)
              val refundMerchant = normalizeMerchant(refund.merchant)
              if (
                      expenseMerchant.isNotEmpty() &&
                              refundMerchant.isNotEmpty() &&
                              expenseMerchant != refundMerchant
              ) {
                return@filter false
              }
              true
            }

    return matches.singleOrNull()?.id
  }

  private fun parseDate(value: String): LocalDate? =
          try {
            LocalDate.parse(value)
          } catch (_: DateTimeParseException) {
            null
          }

  private fun parseTime(value: String): LocalTime? =
          try {
            LocalTime.parse(value)
          } catch (_: DateTimeParseException) {
            null
          }

  private fun normalizeMerchant(value: String?): String =
          value.orEmpty().lowercase(Locale.ROOT).filter { it.isLetterOrDigit() }
}

internal fun canAutoAddSmsTransaction(
        enabled: Boolean,
        confidence: Int,
        type: String,
        accountId: String?,
        categoryId: String?,
        paymentMethod: String?,
        counterpartyAccountId: String?,
        linkedTransactionId: String?,
): Boolean {
  if (!enabled || confidence < AUTO_ADD_MIN_CONFIDENCE || accountId.isNullOrBlank()) return false
  return when (type) {
    "income", "expense" -> !categoryId.isNullOrBlank() && !paymentMethod.isNullOrBlank()
    "refund" -> !linkedTransactionId.isNullOrBlank() && !paymentMethod.isNullOrBlank()
    "transfer", "credit_card_payment" ->
            !counterpartyAccountId.isNullOrBlank() && counterpartyAccountId != accountId
    else -> false
  }
}
