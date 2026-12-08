package __PACKAGE__.sms.receiver

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SmsRefundMatcherTest {
  @Test
  fun matchesPartialRefundOnlyToOneSameAccountExpenseInTheDateWindow() {
    val expense =
            SmsRefundExpenseCandidate(
                    id = "expense-1",
                    accountId = "account-1",
                    amountPaise = 10_000L,
                    alreadyRefundedPaise = 2_000L,
                    localDate = "2026-03-10",
                    localTime = "10:00:00",
                    merchant = "Coffee Shop",
            )
    val refund =
            SmsRefundMatchInput(
                    accountId = "account-1",
                    amountPaise = 3_000L,
                    localDate = "2026-03-12",
                    localTime = "12:00:00",
                    merchant = "COFFEE-SHOP",
            )

    assertEquals(
            "expense-1",
            SmsRefundMatcher.findUniqueOriginalExpense(refund, listOf(expense)),
    )
  }

  @Test
  fun leavesUnmatchedOrAmbiguousRefundsForReview() {
    val refund =
            SmsRefundMatchInput(
                    accountId = "account-1",
                    amountPaise = 2_000L,
                    localDate = "2026-03-12",
                    localTime = "12:00:00",
                    merchant = null,
            )
    val first = expense("expense-1")
    val second = expense("expense-2")

    assertNull(SmsRefundMatcher.findUniqueOriginalExpense(refund, listOf(first.copy(accountId = "account-2"))))
    assertNull(SmsRefundMatcher.findUniqueOriginalExpense(refund, listOf(first, second)))
    assertNull(
            SmsRefundMatcher.findUniqueOriginalExpense(
                    refund.copy(merchant = "Different Merchant"),
                    listOf(first),
            )
    )
  }

  @Test
  fun rejectsOverRefundsFutureExpensesAndExpensesOutsideTheWindow() {
    val refund =
            SmsRefundMatchInput(
                    accountId = "account-1",
                    amountPaise = 3_000L,
                    localDate = "2026-03-12",
                    localTime = "10:00:00",
                    merchant = null,
            )
    val expense = expense("expense-1")

    assertNull(
            SmsRefundMatcher.findUniqueOriginalExpense(
                    refund,
                    listOf(expense.copy(alreadyRefundedPaise = 8_000L)),
            )
    )
    assertNull(
            SmsRefundMatcher.findUniqueOriginalExpense(
                    refund,
                    listOf(expense.copy(localDate = "2026-03-13")),
            )
    )
    assertNull(
            SmsRefundMatcher.findUniqueOriginalExpense(
                    refund,
                    listOf(expense.copy(localDate = "2026-02-25")),
            )
    )
    assertNull(
            SmsRefundMatcher.findUniqueOriginalExpense(
                    refund.copy(localTime = "09:59:59"),
                    listOf(expense.copy(localDate = refund.localDate)),
            )
    )
  }

  @Test
  fun autoAddRequiresAConfidentRefundMatchAndAnEnabledSetting() {
    assertTrue(
            canAutoAddSmsTransaction(
                    enabled = true,
                    confidence = 90,
                    type = "refund",
                    accountId = "account-1",
                    categoryId = "category-1",
                    paymentMethod = "upi",
                    counterpartyAccountId = null,
                    linkedTransactionId = "expense-1",
            )
    )
    assertFalse(
            canAutoAddSmsTransaction(
                    enabled = true,
                    confidence = 74,
                    type = "refund",
                    accountId = "account-1",
                    categoryId = "category-1",
                    paymentMethod = "upi",
                    counterpartyAccountId = null,
                    linkedTransactionId = "expense-1",
            )
    )
    assertTrue(
            canAutoAddSmsTransaction(
                    enabled = true,
                    confidence = 75,
                    type = "refund",
                    accountId = "account-1",
                    categoryId = "category-1",
                    paymentMethod = "upi",
                    counterpartyAccountId = null,
                    linkedTransactionId = "expense-1",
            )
    )
    assertFalse(
            canAutoAddSmsTransaction(
                    enabled = false,
                    confidence = 90,
                    type = "refund",
                    accountId = "account-1",
                    categoryId = "category-1",
                    paymentMethod = "upi",
                    counterpartyAccountId = null,
                    linkedTransactionId = "expense-1",
            )
    )
    assertFalse(
            canAutoAddSmsTransaction(
                    enabled = true,
                    confidence = 90,
                    type = "refund",
                    accountId = "account-1",
                    categoryId = "category-1",
                    paymentMethod = "upi",
                    counterpartyAccountId = null,
                    linkedTransactionId = null,
            )
    )
  }

  private fun expense(id: String) =
          SmsRefundExpenseCandidate(
                  id = id,
                  accountId = "account-1",
                  amountPaise = 10_000L,
                  alreadyRefundedPaise = 0L,
                  localDate = "2026-03-10",
                  localTime = "10:00:00",
                  merchant = "Coffee Shop",
          )
}
