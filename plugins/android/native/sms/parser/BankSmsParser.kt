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
        val secondaryMaskedAccount: String? = null,
        val institutionCode: String? = null,
        val smsReferenceHash: String? = null,
)

object BankSmsParser {
  private val amountPattern =
          Regex(
                  """(?<![A-Za-z])(?:INR|Rs\.?|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)""",
                  RegexOption.IGNORE_CASE,
          )

  // Reject actual OTP/code deliveries. Incidental "never share OTP" footers are not rejected.
  private val otpPattern =
          Regex(
                  """\b(?:otp|one[\s-]?time\s+password|verification\s+code|authentication\s+code|login\s+code|security\s+code)\b[^.]{0,40}?\b\d{4,8}\b|\b\d{4,8}\b\s+(?:is|as)\s+(?:your|the)\s+(?:otp|one[\s-]?time\s+password|(?:verification|authentication|login|security)\s+code)\b|\b(?:do\s+not|don't|never)\s+share\s+(?:this\s+)?(?:code|otp|password)\b[^.]{0,20}\b\d{4,8}\b|\b(?:use|enter|provide)\s+(?:the\s+)?(?:code|otp)\b.{0,60}\b(?:authorize|authorise|verify|validate|confirm|complete|approve)\b|\benter\s+(?:your\s+)?(?:upi\s+)?pin\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val refundPattern =
          Regex(
                  """\b(?:refunded|reversal|reversed)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val refundWordPattern = Regex("""\brefund\b""", RegexOption.IGNORE_CASE)
  private val transferredPattern = Regex("""\btransferred\b""", RegexOption.IGNORE_CASE)
  private val loanPattern = Regex("""\b(?:loan|emi)\b""", RegexOption.IGNORE_CASE)
  private val transferPattern =
          Regex("""\b(?:transfer(?:red)?|sent\s+to|NEFT|IMPS|RTGS)\b""", RegexOption.IGNORE_CASE)
  private val creditCardPaymentPattern =
          Regex(
                  """\b(?:credit\s+card\s+(?:bill|payment|due)|(?:bill|payment)\s+(?:for|of|to)\s+(?:your\s+)?credit\s+card|payment\s+to\s+(?:your\s+)?(?:credit\s+)?card|card\s+(?:bill|payment(?:\s+due)?)|(?:paid|debited(?:\s+from\s+(?:your\s+)?(?:a/?c|account|acct|ac)\b[^.]{0,40})?)\s+(?:towards|to)\s+(?:your\s+)?(?:[a-z0-9-]+\s+){0,3}(?:credit\s+card\b(?!\s+(?:purchase|spend|spent|txn|transaction|usage))|card\b(?=\s*(?:no\.?|ending(?:\s+in)?|#)?\s*[xX*•]*\d{2,4}|\s+(?:bill|payment|due)))|(?:paid|debited\s+from\s+(?:your\s+)?(?:a/?c|account|acct|ac)\b[^.]{0,40})\s+for\s+(?:your\s+)?(?:[a-z0-9-]+\s+){0,3}credit\s+card\b(?!\s+(?:purchase|spend|spent|txn|transaction|usage))|payment\b[^\r\n]{0,60}?\b(?:has\s+been\s+|is\s+)?(?:received|credited)\b[^\r\n]{0,60}?\b(?:on|to|in|into|towards|for|against)\b[^\r\n]{0,40}?\bcredit\s+card\b(?!\s+(?:purchase|spend|spent|txn|transaction|usage))|(?:received|credited)\b[^\r\n]{0,40}?\bpayment\b[^\r\n]{0,60}?\b(?:on|to|in|into|towards|for|against)\b[^\r\n]{0,40}?\bcredit\s+card\b(?!\s+(?:purchase|spend|spent|txn|transaction|usage))|thank\s+you\s+for\s+(?:your\s+|the\s+)?payment\b[^\r\n]{0,60}?\b(?:on|to|towards|for|against)\b[^\r\n]{0,40}?\bcredit\s+card\b(?!\s+(?:purchase|spend|spent|txn|transaction|usage)))\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val creditCardPaymentConfirmationPattern =
          Regex(
              """\bpayment\b[^\r\n.]{0,100}?\b(?:has\s+been\s+)?(?:received|credited)\b[^\r\n]{0,120}?\b(?:towards|on|to|for|against)\b[^\r\n.]{0,100}?\bcredit\s+card(?:\s+account)?\b""",
              RegexOption.IGNORE_CASE,
          )
  private val merchantPattern =
          Regex(
                  """\bat\s+((?:[A-Za-z0-9][A-Za-z0-9._-]{1,63}@[A-Za-z][A-Za-z0-9]{1,30})|[A-Za-z][A-Za-z0-9&.@_' -]{1,63}?)(?=\s+(?:on|using|from|ref(?:erence)?|txn|upi|via|for)\b|[,;]|\.(?:\s|$)|$)""",
                  RegexOption.IGNORE_CASE,
          )
  private val merchantVpaPattern =
          Regex("""^[A-Za-z0-9][A-Za-z0-9._-]{1,63}@[A-Za-z][A-Za-z0-9]{1,30}$""")
  private val personalEmailHandlePattern =
          Regex(
                  """@(?:gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|icloud|me|mac|proton|protonmail|aol|zoho|rediffmail|gmx|mail)(?:\.[a-z]{2,})?$""",
                  RegexOption.IGNORE_CASE,
          )
  private val emailAddressPattern = Regex("""[^\s@]+@[^\s@]+\.[A-Za-z]{2,}""")
  private val referencePattern =
          Regex(
                  """\b(?:UTR|RRN|auth(?:orization|orisation)?(?:\s*code)?|approval\s*code|reference|ref|txn(?:\s*id)?|UPI\s*(?:ref|ID))\s*[:#-]?\s*(?=[A-Z0-9-]*\d)([A-Z0-9-]{6,30})\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val sensitiveMerchantContextPattern =
          Regex(
                  """\b(?:a/?c|account|acct|card|utr|rrn|reference|ref|txn(?:\s*id)?|upi\s*(?:ref|id)|otp|one[\s-]?time\s+password|pin|cvv|cvc|password|passcode|credential|token)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val smsBodyMerchantPattern =
          Regex(
                  """(?i)\b(?:debited|credited|spent|purchase|payment|transaction|txn|withdrawn|deposited|available balance|account balance)\b|(?:₹|\b(?:rs\.?|inr)\s*)\d""",
          )
  private val numericMerchantIdentifierPattern =
          Regex("""(?<![A-Za-z0-9])\d{4,}(?![A-Za-z0-9])""")
  private val groupedMerchantIdentifierPattern =
          Regex("""(?<!\d)(?:\d[\s-]*){8,19}(?!\d)""")
  private val maskedMerchantIdentifierPattern =
          Regex("""(?:[xX*•]{2,}\s*\d{2,6}|\b\d{2,6}\s*[xX*•]{2,})""")
  private val mixedMerchantIdentifierPattern =
          Regex("""(?<![A-Za-z0-9])[A-Za-z0-9_-]{6,}(?![A-Za-z0-9])""")
  private val dottedMerchantIdentifierPattern =
          Regex("""(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+(?![A-Za-z0-9_-])""")
  private val recognizableDigitMerchantPattern =
          Regex(
                  """(?i)^(?:shop|store|cafe|restaurant|hotel)\.(?:example|coffee|market|mart|food|online|digital|service)\d\s+(?:pty|pvt\s+ltd|private\s+limited|ltd|limited)$""",
          )
  private val numericUpiReferencePattern =
          Regex("""\bUPI(?:\s*[:#]\s*|\s+)(\d{6,30})(?![A-Za-z0-9@_-]|\.[A-Za-z0-9])""", RegexOption.IGNORE_CASE)
  private val maskedAccountPattern =
          Regex(
                  """(?:\b(?:a/c|account|acct|ac|card)\b.{0,18}?(?:[xX*•]{1,4}\s*(\d{2,4})|(\d{2,4})\s*[xX*•]{2,}|(\d{4})\b)|\bending\s*(?:(?:in|with)\s*)?(\d{2,4})\b|[xX*•]{2,}(\d{2,4})\b)""",
                  RegexOption.IGNORE_CASE,
          )
  private val cardAccountPattern =
          Regex(
                  """\b(?:credit\s+)?card\b.{0,28}?(?:[xX*•]{1,4}\s*(\d{2,4})|(\d{2,4})\s*[xX*•]{2,}|(\d{4})\b)""",
                  RegexOption.IGNORE_CASE,
          )
  private val cardSpendPattern =
          Regex(
                  """\b(?:spent|charged|purchase|txn|transaction)\b.{0,40}\bcard\b|\bcard\s+(?:no\.?|ending|xx+|\*{2,})""",
                  RegexOption.IGNORE_CASE,
          )
  private val datePattern =
          Regex(
                  """\b(?:on|dated|date)?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-](?:\d{4}|\d{2})|\d{1,2}[-/][A-Za-z]{3}[-/](?:\d{4}|\d{2})|\d{1,2}[A-Za-z]{3}(?:\d{4}|\d{2})|\d{1,2}\s+[A-Za-z]{3,9}\s+(?:\d{4}|\d{2}))\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val textDateExtractionPattern =
          Regex(
                  """\b\d{1,2}-[A-Za-z]{3}-\d{2,4}\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val timePattern =
          Regex(
                  """\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b""",
                  RegexOption.IGNORE_CASE
          )

  // Credentials and authentication material.
  private val secretPattern =
          Regex(
                  """\b(?:cvv|cvc|pin|passcode|password|passwd)\b\s*(?:is|:|-)?\s*\d{3,8}\b|\b(?:login|logged\s+in|sign(?:ed)?\s*in)\b""",
                  RegexOption.IGNORE_CASE,
          )
  // Promotions, coupons and marketing wording. Links alone are not promotional.
  private val promoPattern =
          Regex(
                  """\b(?:offers?|coupons?|vouchers?|discounts?|promo(?:tion(?:al)?)?|pre[\s-]?approved|eligible|apply\s+now|avail\s+now|limited\s+period|congratulations|get\s+up\s*to|upto|instant\s+(?:credit|loan|cash)|worth|terms\s+apply|reward\s+points?|(?:get|earn|win)\s+(?:rs\.?|inr|₹)?\s*[\d,.]*\s*cashback|cashback\s+(?:offer|valid|on\s+(?:your\s+)?next))\b|\b\d+\s*%\s*(?:off|cashback)|\boff\s*\*|\bt\s*&\s*cs?\b""",
                  RegexOption.IGNORE_CASE,
          )
  // Statements and balance enquiries are summaries, not transactions.
  private val summaryPattern =
          Regex(
                  """\bmini\s+statement\b|\blast\s+\d+\s+(?:txns?|transactions)\b|\bstatement\s+(?:for|of)\b""",
                  RegexOption.IGNORE_CASE,
          )
  // Future or reminder wording; rejects even when a completed verb also appears.
  private val futurePattern =
          Regex(
                  """\b(?:remind(?:er)?|(?:will|would|shall|to)\s+be\s+(?:debited|credited|deducted|charged|auto|processed)|scheduled\s+(?:on|for)|(?:is|are)\s+scheduled|upcoming|pay\s+(?:by|before|now)|please\s+(?:pay|maintain|ensure|keep)|maintain\s+(?:min|sufficient))\b""",
                  RegexOption.IGNORE_CASE,
          )
  // Due/dues wording only rejects when no completed transaction verb exists.
  private val dueWordPattern =
          Regex("""\b(?:due|overdue|outstanding|renew(?:al)?)\b""", RegexOption.IGNORE_CASE)
  // Unsuccessful or unconfirmed transactions.
  private val nonFinalPattern =
          Regex(
                  """\b(?:fail(?:ed|ure)?|declined?|unsuccessful|not\s+successful|unable|could\s+not|couldn't|rejected|cancel(?:l)?ed)\b|\b(?:txn|transaction|payment|transfer|request|refund)\b.{0,40}\b(?:pending|in\s+process|processing|initiated)\b|\b(?:pending|in\s+process|processing)\s+(?:for|with|approval|confirmation)\b""",
                  RegexOption.IGNORE_CASE,
          )
  // Payment/collect requests and mandate registrations.
  private val requestPattern =
          Regex(
                  """\bcollect\s+request\b|\bpayment\s+request\b|\b(?:has\s+)?requested\s+(?:you\s+)?(?:money|rs\.?|inr|₹|payment|\d)|\brequests?\s+(?:you\s+)?(?:to\s+pay|money|rs\.?|inr|₹)|\bapprove\s+(?:the\s+|this\s+)?(?:request|collect)|\b(?:mandate|auto[\s-]?pay|e-?nach|standing\s+instruction)\b.{0,60}\b(?:regist\w*|creat\w*|set\s*up|activat\w*|approv\w*|authori[sz]\w*|request\w*|pending|cancel\w*|revok\w*|modif\w*|paus\w*)\b""",
                  RegexOption.IGNORE_CASE,
          )
  // Past-tense or noun forms confirming money left the account.
  private val completedDebitPattern =
          Regex(
                  """\b(?:debited|withdrawn|withdrawal|spent|paid|sent|deducted|charged|purchase\s+of|pos\s+(?:txn|transaction))\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val completedCardPurchasePattern =
          Regex(
                  """\btransaction\s+of\s+(?:INR|Rs\.?|₹)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?\s+(?:was|has\s+been)\s+made\s+using\s+your\s+(?:[a-z][a-z0-9-]*\s+){0,8}credit\s+card\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val completedCreditPattern =
          Regex(
                  """\b(?:credited|deposited|received)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val debitYourPattern =
          Regex(
                  """\bdebited\s+(?:(?:from|by|with|for)\s+)?(?:your|my)\s+(?:[a-z]+\s+){0,2}(?:a/?c|acc(?:ount|t)?|card)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val creditYourPattern =
          Regex(
                  """\bcredited\s+(?:(?:to|in|into|with)\s+)?(?:your|my)\s+(?:[a-z]+\s+){0,2}(?:a/?c|acc(?:ount|t)?|card)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val debitMaskedPattern =
          Regex(
                  """\bdebited\s+(?:from|by|with)\s+(?:a/c|acct?|account|card)?\s*(?:no\.?\s*)?[xX*•]+\s*\d{2,4}""",
                  RegexOption.IGNORE_CASE,
          )
  private val creditMaskedPattern =
          Regex(
                  """\bcredited\s+(?:to|in|into)\s+(?:a/c|acct?|account|card)?\s*(?:no\.?\s*)?[xX*•]+\s*\d{2,4}""",
                  RegexOption.IGNORE_CASE,
          )
  private val maskedDebitSubjectPattern =
          Regex(
                  """\b(?:a/c|acct?|account|card)\s*(?:no\.?\s*)?[xX*•]+\s*\d{2,4}\s+(?:was\s+)?debited\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val maskedCreditSubjectPattern =
          Regex(
                  """\b(?:a/c|acct?|account|card)\s*(?:no\.?\s*)?[xX*•]+\s*\d{2,4}\s+(?:was\s+)?credited\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val bankContextPattern =
          Regex(
                  """\b(?:a/c|acct?|account|ac|card|upi|vpa|imps|neft|rtgs|atm|pos|bank|utr|rrn|txn|ref(?:erence)?)\b|[xX*•]{2,}\d{2,4}""",
                  RegexOption.IGNORE_CASE,
          )
  private val balancePrefixPattern =
          Regex(
                  """(?:avl|avail(?:able)?|bal(?:ance)?|limit|clr)\b[^0-9]{0,12}$""",
                  RegexOption.IGNORE_CASE,
          )
  private val bareAmountPattern =
          Regex(
                  """\b(?:debited|credited)\s+(?:by|with|for|of)\s+([0-9][0-9,]*\.[0-9]{1,2})\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val senderShapePattern = Regex("""^[A-Z]{2}-[A-Z0-9]{3,8}(?:-[A-Z])?$""")
  private val senderBankPattern =
          Regex(
                  """HDFC|ICICI|SBI|AXIS|KOTAK|IDFC|YES|PNB|BOB|BARODA|CANARA|UNION|INDIAN|INDUS|FEDERAL|AUSF|IDBI|BANK|BNK|UCO|CBI|SIB|RBL|CUB|KVB|DCB|PAYTM|PHONEPE|GPAY|UPI""",
                  RegexOption.IGNORE_CASE,
          )
  private val whitespacePattern = Regex("""\s+""")
  private val scoreVerbPattern =
          Regex(
                  """\b(?:debited|withdrawn|spent|purchase|credited|deposited|received|refund|reversed)\b""",
                  RegexOption.IGNORE_CASE,
          )
  private val balanceWordPattern =
          Regex("""\b(?:balance|available|limit)\b""", RegexOption.IGNORE_CASE)
  private val compactDatePattern = Regex("""^(\d{1,2})([A-Za-z]{3})(\d{2}|\d{4})$""")
  private const val MAX_BODY_LENGTH = 1600

  fun isLoanAlert(body: String): Boolean = loanPattern.containsMatchIn(body)

  private fun normalize(body: String): String =
          java.text.Normalizer.normalize(body, java.text.Normalizer.Form.NFKC)
                  .replace(whitespacePattern, " ")
                  .trim()

  /** Hard rejections that apply regardless of any other wording in the message. */
  internal fun isRejected(body: String): Boolean =
          otpPattern.containsMatchIn(body) ||
                  secretPattern.containsMatchIn(body) ||
                  promoPattern.containsMatchIn(body) ||
                  summaryPattern.containsMatchIn(body) ||
                  futurePattern.containsMatchIn(body) ||
                  nonFinalPattern.containsMatchIn(body) ||
                  requestPattern.containsMatchIn(body)

  private fun isBankLikeSender(sender: String): Boolean {
    val value = sender.trim().uppercase(Locale.ROOT)
    return BankSenderRegistry.isKnownBankSender(value) ||
        senderShapePattern.matches(value) ||
        senderBankPattern.containsMatchIn(value)
  }

  /** Returns "expense", "income", or null when direction is not explicit. */
  private fun resolveDirection(body: String, hasDebit: Boolean, hasCredit: Boolean): String? {
    if (hasDebit && !hasCredit) return "expense"
    if (hasCredit && !hasDebit) return "income"
    if (!hasDebit) return null
    val debitYour = debitYourPattern.containsMatchIn(body)
    val creditYour = creditYourPattern.containsMatchIn(body)
    if (debitYour != creditYour) return if (debitYour) "expense" else "income"
    val debitMasked =
            debitMaskedPattern.containsMatchIn(body) || maskedDebitSubjectPattern.containsMatchIn(body)
    val creditMasked =
            creditMaskedPattern.containsMatchIn(body) || maskedCreditSubjectPattern.containsMatchIn(body)
    if (debitMasked != creditMasked) return if (debitMasked) "expense" else "income"
    return null
  }

  private fun findAmount(body: String): String? {
    for (match in amountPattern.findAll(body)) {
      val before = body.substring(maxOf(0, match.range.first - 20), match.range.first)
      if (!balancePrefixPattern.containsMatchIn(before)) return match.groupValues[1]
    }
    return bareAmountPattern.find(body)?.groupValues?.getOrNull(1)
  }

  fun parse(sender: String, rawBody: String, receivedAtMillis: Long): ParsedBankTransaction? =
          try {
            parseNormalized(sender, rawBody, receivedAtMillis)
          } catch (_: RuntimeException) {
            null
          }

  private fun parseNormalized(
          sender: String,
          rawBody: String,
          receivedAtMillis: Long,
  ): ParsedBankTransaction? {
    if (rawBody.isBlank() || rawBody.length > MAX_BODY_LENGTH) return null
    val body = normalize(rawBody)
    if (isRejected(body)) return null
    val amountText = findAmount(body) ?: return null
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

    val hasDebitSignal =
            completedDebitPattern.containsMatchIn(body) || completedCardPurchasePattern.containsMatchIn(body)
    val hasCreditSignal = completedCreditPattern.containsMatchIn(body)
    val hasRefundSignal =
            refundPattern.containsMatchIn(body) ||
                    (hasCreditSignal && refundWordPattern.containsMatchIn(body))
    val isTransfer = transferPattern.containsMatchIn(body)
    val isCreditCardPayment = creditCardPaymentPattern.containsMatchIn(body) || creditCardPaymentConfirmationPattern.containsMatchIn(body)
    val explicitReferenceId = referencePattern.find(body)?.groupValues?.getOrNull(1)?.trimEnd('-', ':')
    val referenceId =
            explicitReferenceId ?: numericUpiReferencePattern.find(body)?.groupValues?.getOrNull(1)
    val hasCompletedVerb =
            hasDebitSignal || hasCreditSignal || hasRefundSignal ||
                    transferredPattern.containsMatchIn(body) ||
                    isCreditCardPayment
    // Transfer wording alone is accepted only with a reference proving it completed.
    if (!hasCompletedVerb && !(isTransfer && referenceId != null)) return null
    if (!hasCompletedVerb && dueWordPattern.containsMatchIn(body)) return null
    // Sender is supporting evidence; body context or a bank-like sender is enough.
    if (!bankContextPattern.containsMatchIn(body) && !isBankLikeSender(sender)) return null

    val direction = resolveDirection(body, hasDebitSignal, hasCreditSignal)
    // A debit-only message that also says "reversed" has no knowable direction.
    if ((hasRefundSignal || refundWordPattern.containsMatchIn(body)) &&
            hasDebitSignal && !hasCreditSignal)
            return null
    if (direction == null && hasDebitSignal && hasCreditSignal && !hasRefundSignal && !isTransfer)
            return null
    val type =
            when {
              isCreditCardPayment -> "credit_card_payment"
              hasRefundSignal -> "refund"
              direction != null -> direction
              isTransfer || transferredPattern.containsMatchIn(body) -> "transfer"
              else -> return null
            }

    val maskedDigitsList =
            maskedAccountPattern
                    .findAll(body)
                    .mapNotNull { match ->
                      match.groupValues.drop(1).firstOrNull { !it.isNullOrBlank() }?.let { "XXXX$it" }
                    }
                    .distinct()
                    .toList()
    val cardMaskedDigits =
            cardAccountPattern
                    .find(body)
                    ?.groupValues
                    ?.drop(1)
                    ?.firstOrNull { !it.isNullOrBlank() }
                    ?.let { "XXXX$it" }
    val maskedAccount =
            if (type == "credit_card_payment") cardMaskedDigits else maskedDigitsList.firstOrNull()
    val secondaryMaskedAccount =
            if (type == "transfer") maskedDigitsList.getOrNull(1) else null
    val date = textDateExtractionPattern.find(body)?.value ?: datePattern.find(body)?.groupValues?.getOrNull(1)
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
              !isCreditCardPayment &&
                      Regex("""\bcredit\s+card\b""", RegexOption.IGNORE_CASE).containsMatchIn(body) ->
                      "credit_card"
              Regex("""\bdebit\s+card\b""", RegexOption.IGNORE_CASE).containsMatchIn(body) ->
                      "debit_card"
              Regex("""\bupi\b""", RegexOption.IGNORE_CASE).containsMatchIn(body) -> "upi"
              Regex("""\b(?:NEFT|IMPS|RTGS|bank\s+transfer)\b""", RegexOption.IGNORE_CASE)
                      .containsMatchIn(body) -> "bank_transfer"
              !isCreditCardPayment &&
                      (BankSenderRegistry.isCreditCardSender(sender) ||
                              cardSpendPattern.containsMatchIn(body)) -> "credit_card"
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
            )
    // Keep existing fingerprints stable when an unlabeled UPI number is newly recognized.
    val fingerprintInput =
            if (explicitReferenceId != null) {
              "REF|${explicitReferenceId.uppercase(Locale.ROOT)}"
            } else {
              body.trim().replace(Regex("""\s+"""), " ").lowercase(Locale.ROOT)
            }
    val fingerprint = fingerprintSha256(fingerprintInput)

    val senderMatch = BankSenderRegistry.identifyDetailed(sender)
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
            secondaryMaskedAccount,
            senderMatch?.institutionCode,
            hashSmsReference(referenceId),
    )
  }

  fun sanitizeMerchantForPersistence(
          value: String?,
          referenceId: String? = null,
          allowVpaMerchant: Boolean = false,
  ): String? {
    val merchant = value?.trim()?.replace(whitespacePattern, " ") ?: return null
    if (merchant.isEmpty()) return null
    if (
            sensitiveMerchantContextPattern.containsMatchIn(merchant) ||
                    smsBodyMerchantPattern.containsMatchIn(merchant)
    ) {
      return null
    }

    val normalizedReference =
            referenceId
                    ?.uppercase(Locale.ROOT)
                    ?.filter { it in 'A'..'Z' || it in '0'..'9' }
                    .orEmpty()
    val normalizedMerchant =
            merchant.uppercase(Locale.ROOT).filter { it in 'A'..'Z' || it in '0'..'9' }
    if (normalizedReference.length >= 4 && normalizedMerchant.contains(normalizedReference)) {
      return null
    }

    if (
            allowVpaMerchant &&
                    merchantVpaPattern.matches(merchant) &&
                    !personalEmailHandlePattern.containsMatchIn(merchant) &&
                    !emailAddressPattern.containsMatchIn(merchant)
    ) {
      return merchant
    }

    if (
            emailAddressPattern.containsMatchIn(merchant) ||
                    personalEmailHandlePattern.containsMatchIn(merchant) ||
                    merchant.contains('@')
    ) {
      return null
    }

    if (
            numericMerchantIdentifierPattern.containsMatchIn(merchant) ||
                    groupedMerchantIdentifierPattern.containsMatchIn(merchant) ||
                    maskedMerchantIdentifierPattern.containsMatchIn(merchant)
    ) {
      return null
    }

    val hasDottedIdentifierLikeToken =
            dottedMerchantIdentifierPattern.findAll(merchant).any { match ->
              match.value.any { it.isDigit() }
            }
    if (hasDottedIdentifierLikeToken && !recognizableDigitMerchantPattern.matches(merchant)) {
      return null
    }

    val hasIdentifierLikeMixedToken =
            mixedMerchantIdentifierPattern.findAll(merchant).any { match ->
              val token = match.value
              val hasLetter = token.any { it.isLetter() }
              val hasDigit = token.any { it.isDigit() }
              hasLetter && hasDigit
            }
    if (hasIdentifierLikeMixedToken && !recognizableDigitMerchantPattern.matches(merchant)) {
      return null
    }
    return merchant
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

  private fun hashSmsReference(referenceId: String?): String? {
    val normalized =
            referenceId
                    ?.uppercase(Locale.ROOT)
                    ?.filter { it in 'A'..'Z' || it in '0'..'9' }
                    ?: return null
    if (normalized.length < 4) return null
    return MessageDigest.getInstance("SHA-256")
            .digest(normalized.toByteArray(Charsets.UTF_8))
            .joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
  }

  private fun confidenceScore(
          sender: String,
          body: String,
          type: String,
          hasExplicitDate: Boolean,
          hasMalformedDate: Boolean,
          hasReference: Boolean,
          hasMaskedAccount: Boolean,
          hasMerchant: Boolean,
  ): Int {
    var score = 45
    if (senderBankPattern.containsMatchIn(sender.uppercase(Locale.ROOT))) score += 8
    if (scoreVerbPattern.containsMatchIn(body) || completedCardPurchasePattern.containsMatchIn(body))
            score += 20
    if (type == "refund") score += 4
    if (hasExplicitDate) score += 6
    if (hasMalformedDate) score -= 20
    if (hasReference) score += 8
    if (hasMaskedAccount) score += 3
    if (hasMerchant) score += 2
    if (balanceWordPattern.containsMatchIn(body)) score -= 8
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

    val compactDate = compactDatePattern.matchEntire(value)
    if (compactDate != null) {
      val yearText = compactDate.groupValues[3]
      val normalized =
              "${compactDate.groupValues[1]}-${compactDate.groupValues[2]}-" +
                      if (yearText.length == 2) "20$yearText" else yearText
      return parseDate(normalized)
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
          if (year !in 2000..2100) null else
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
