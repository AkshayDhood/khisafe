package __PACKAGE__.sms.parser

import java.math.BigDecimal
import java.math.RoundingMode
import java.security.MessageDigest
import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class ParsedBankTransaction(
        val type: String,
        val amountPaise: Long,
        val localDate: String,
        val localTime: String,
        val merchant: String?,
        val paymentMethod: String?,
        val maskedAccount: String?,
        val referenceId: String?,
        val confidence: Int,
        val fingerprint: String,
)

object BankSmsParser {
  private val amountPattern =
          Regex(
                  """(?:INR|Rs\.?|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)""",
                  RegexOption.IGNORE_CASE,
          )

  // Reject OTP, verification, security-code and code-authorisation messages.
  private val otpPattern =
          Regex(
                  """\b(?:otp|one[\s-]?time\s+password|verification\s+code|authentication\s+code|login\s+code|security\s+code|upi\s+pin)\b|\b(?:do\s+not|don't|never)\s+share\s+(?:this\s+)?(?:code|otp|password)\b|\b(?:use|enter|provide)\s+(?:the\s+)?(?:code|otp)\b.{0,60}\b(?:authorize|authorise|verify|validate|confirm|complete|approve)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val refundPattern =
          Regex(
                  """\b(?:refund(?:ed)?|reversal|reversed)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val debitPattern =
          Regex(
                  """\b(?:debited|withdraw(?:al|n)|spent|purchase|paid|payment\s+of|charged|pos\s+(?:txn|transaction))\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val creditPattern =
          Regex(
                  """\b(?:credited|deposited|received)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val loanPattern = Regex("""\b(?:loan|emi)\b""", RegexOption.IGNORE_CASE)
  private val transferPattern =
          Regex("""\b(?:transfer(?:red)?|sent\s+to|NEFT|IMPS|RTGS)\b""", RegexOption.IGNORE_CASE)
  private val creditCardPaymentPattern =
          Regex(
                  """\b(?:credit\s+card\s+(?:bill|payment|due)|(?:bill|payment)\s+(?:for|of|to)\s+(?:your\s+)?credit\s+card|payment\s+to\s+(?:your\s+)?(?:credit\s+)?card|card\s+(?:bill|payment(?:\s+due)?))\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val merchantPattern =
          Regex(
                  """\bat\s+([A-Za-z][A-Za-z0-9&.' -]{1,32}?)(?=\s+(?:on|using|from|ref(?:erence)?|txn|upi|via|for)\b|[.,;]|$)""",
                  RegexOption.IGNORE_CASE,
          )
  private val referencePattern =
          Regex(
                  """\b(?:UTR|RRN|reference|ref|txn(?:\s*id)?|UPI\s*(?:ref|ID))\s*[:#-]?\s*([A-Z0-9-]{6,30})\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val maskedAccountPattern =
          Regex(
                  """(?:\b(?:a/c|account|acct|ac|card)\b.{0,18}?(?:[xX*•]{1,4}\s*(\d{2,4})|(\d{2,4})\s*[xX*•]{2,}|(\d{4})\b)|\bending\s*(?:in\s*)?(\d{2,4})\b|[xX*•]{2,}(\d{2,4})\b)""",
                  RegexOption.IGNORE_CASE,
          )
  private val datePattern =
          Regex(
                  """\b(?:on|dated|date)?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}[-/][A-Za-z]{3}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val timePattern =
          Regex(
                  """\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b""",
                  RegexOption.IGNORE_CASE
          )

  fun isLoanAlert(body: String): Boolean = loanPattern.containsMatchIn(body)

  fun parse(sender: String, body: String, receivedAtMillis: Long): ParsedBankTransaction? {
    if (body.isBlank() || otpPattern.containsMatchIn(body) || loanPattern.containsMatchIn(body))
            return null
    val amountText = amountPattern.find(body)?.groupValues?.getOrNull(1) ?: return null
    if (!isValidGrouping(amountText)) return null
    val amountPaise =
            try {
              BigDecimal(amountText.replace(",", ""))
                      .multiply(BigDecimal(100))
                      .setScale(0, RoundingMode.UNNECESSARY)
                      .longValueExact()
            } catch (_: ArithmeticException) {
              return null
            } catch (_: NumberFormatException) {
              return null
            }

    if (amountPaise <= 0) return null

    val hasRefundSignal = refundPattern.containsMatchIn(body)
    val hasDebitSignal = debitPattern.containsMatchIn(body)
    val hasCreditSignal = creditPattern.containsMatchIn(body)
    val isTransfer = transferPattern.containsMatchIn(body)
    val isCreditCardPayment = creditCardPaymentPattern.containsMatchIn(body)
    val hasTransactionSignal =
            Regex(
                            """\b(?:transaction|txn|received|credited|debited|transfer(?:red)?|sent|paid|payment|purchase|withdraw(?:al|n)|refund(?:ed)?|reversal|reversed)\b""",
                            RegexOption.IGNORE_CASE,
                    )
                    .containsMatchIn(body)
    val type =
            when {
              isCreditCardPayment -> "credit_card_payment"
              isTransfer -> "transfer"
              hasRefundSignal -> "refund"
              hasDebitSignal && !hasCreditSignal -> "expense"
              hasCreditSignal && !hasDebitSignal -> "income"
              hasDebitSignal || hasCreditSignal -> "expense"
              hasTransactionSignal -> "expense"
              else -> return null
            }
    val ambiguousType =
            !hasRefundSignal &&
                    !isTransfer &&
                    !isCreditCardPayment &&
                    hasDebitSignal &&
                    hasCreditSignal

    val referenceId = referencePattern.find(body)?.groupValues?.getOrNull(1)?.trimEnd('-', ':')
    val maskedDigits =
            maskedAccountPattern.find(body)?.groupValues?.drop(1)?.firstOrNull {
              !it.isNullOrBlank()
            }
    val maskedAccount = maskedDigits?.let { "XXXX$it" }
    val date = datePattern.find(body)?.groupValues?.getOrNull(1)
    val parsedDate = date?.let(::parseDate)
    val localDate = parsedDate ?: formatLocalDate(receivedAtMillis)
    val timeMatch = timePattern.find(body)
    val localTime =
            if (timeMatch != null) {
              "%02d:%s:%s".format(
                      Locale.ROOT,
                      timeMatch.groupValues[1].toInt(),
                      timeMatch.groupValues[2],
                      timeMatch.groupValues[3].ifEmpty { "00" },
              )
            } else {
              formatLocalTime(receivedAtMillis)
            }
    val merchant =
            merchantPattern
                    .find(body)
                    ?.groupValues
                    ?.getOrNull(1)
                    ?.replace(Regex("""\s+"""), " ")
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
    val paymentMethod =
            when {
              Regex("""\bcredit\s+card\b""", RegexOption.IGNORE_CASE).containsMatchIn(body) ->
                      "credit_card"
              Regex("""\bupi\b""", RegexOption.IGNORE_CASE).containsMatchIn(body) -> "upi"
              Regex("""\bdebit\s+card\b""", RegexOption.IGNORE_CASE).containsMatchIn(body) ->
                      "debit_card"
              Regex("""\b(?:NEFT|IMPS|RTGS|bank\s+transfer)\b""", RegexOption.IGNORE_CASE)
                      .containsMatchIn(body) -> "bank_transfer"
              else -> "other"
            }
    val confidence =
            confidenceScore(
                    sender,
                    body,
                    type,
                    parsedDate != null,
                    date != null && parsedDate == null,
                    referenceId != null,
                    maskedAccount != null,
                    merchant != null,
                    ambiguousType,
            )
    val fingerprintInput =
            if (referenceId != null) {
              "REF|${referenceId.uppercase(Locale.ROOT)}"
            } else {
              body.trim().replace(Regex("""\s+"""), " ").lowercase(Locale.ROOT)
            }
    val fingerprint = fingerprintSha256(fingerprintInput)

    return ParsedBankTransaction(
            type,
            amountPaise,
            localDate,
            localTime,
            merchant,
            paymentMethod,
            maskedAccount,
            referenceId,
            confidence,
            fingerprint,
    )
  }

  private fun isValidGrouping(value: String): Boolean {
    val whole = value.substringBefore('.')
    return !whole.contains(',') ||
            Regex("""^\d{1,3}(,\d{3})+$""").matches(whole) ||
            Regex("""^\d{1,2}(,\d{2})*,\d{3}$""").matches(whole)
  }

  private fun fingerprintSha256(source: String): String =
          "sms-" +
                  MessageDigest.getInstance("SHA-256")
                          .digest(source.toByteArray(Charsets.UTF_8))
                          .joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }

  private fun confidenceScore(
          sender: String,
          body: String,
          type: String,
          hasExplicitDate: Boolean,
          hasMalformedDate: Boolean,
          hasReference: Boolean,
          hasMaskedAccount: Boolean,
          hasMerchant: Boolean,
          ambiguousType: Boolean,
  ): Int {
    var score = 45
    if (Regex(
                            """\b(?:kotak|hdfc|icici|sbi|axis|yesbank|pnb|idbi|bank)\b""",
                            RegexOption.IGNORE_CASE
                    )
                    .containsMatchIn(sender)
    )
            score += 12
    if (Regex(
                            """\b(?:debited|withdrawn|spent|purchase|credited|deposited|received|refund|reversed)\b""",
                            RegexOption.IGNORE_CASE
                    )
                    .containsMatchIn(body)
    )
            score += 20
    if (type == "refund") score += 4
    if (hasExplicitDate) score += 6
    if (hasMalformedDate) score -= 20
    if (hasReference) score += 8
    if (hasMaskedAccount) score += 3
    if (hasMerchant) score += 2
    if (ambiguousType) score -= 25
    if (Regex("""\b(?:balance|available|limit)\b""", RegexOption.IGNORE_CASE).containsMatchIn(body))
            score -= 8
    return score.coerceIn(0, 100)
  }

  private fun parseDate(value: String): String? {
    val isoDate = Regex("""^(\d{4})-(\d{2})-(\d{2})$""").matchEntire(value)
    if (isoDate != null) {
      return formatNumericDate(
              isoDate.groupValues[1].toInt(),
              isoDate.groupValues[2].toInt(),
              isoDate.groupValues[3].toInt(),
      )
    }

    val numericDate = Regex("""^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$""").matchEntire(value)
    if (numericDate != null) {
      val yearText = numericDate.groupValues[3]
      val year = yearText.toInt().let { if (yearText.length == 2) 2000 + it else it }
      return formatNumericDate(
              year,
              numericDate.groupValues[2].toInt(),
              numericDate.groupValues[1].toInt(),
      )
    }

    val formats =
            listOf(
                    "dd-MMM-yyyy",
                    "dd-MMM-yy",
                    "dd/MMM/yyyy",
                    "dd/MMM/yy",
                    "dd MMM yyyy",
                    "dd MMMM yyyy",
            )
    for (format in formats) {
      val matchesFormat =
              when (format) {
                "dd-MMM-yyyy" -> Regex("""^\d{1,2}-[A-Za-z]{3}-\d{4}$""")
                "dd-MMM-yy" -> Regex("""^\d{1,2}-[A-Za-z]{3}-\d{2}$""")
                "dd/MMM/yyyy" -> Regex("""^\d{1,2}/[A-Za-z]{3}/\d{4}$""")
                "dd/MMM/yy" -> Regex("""^\d{1,2}/[A-Za-z]{3}/\d{2}$""")
                "dd MMM yyyy" -> Regex("""^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$""")
                else -> Regex("""^\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}$""")
              }
      if (!matchesFormat.matches(value)) continue
      val parser = SimpleDateFormat(format, Locale.ENGLISH).apply { isLenient = false }
      val position = ParsePosition(0)
      val parsed = parser.parse(value, position)
      if (parsed != null && position.index == value.length) {
        return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(parsed)
      }
    }
    return null
  }

  private fun formatNumericDate(year: Int, month: Int, day: Int): String? =
          try {
            val calendar =
                    java.util.GregorianCalendar().apply {
                      isLenient = false
                      clear()
                      set(year, month - 1, day)
                    }
            SimpleDateFormat("yyyy-MM-dd", Locale.US).format(calendar.time)
          } catch (_: IllegalArgumentException) {
            null
          }

  private fun formatLocalDate(timestamp: Long): String =
          SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(timestamp))

  private fun formatLocalTime(timestamp: Long): String =
          SimpleDateFormat("HH:mm:ss", Locale.US).format(Date(timestamp))
}
