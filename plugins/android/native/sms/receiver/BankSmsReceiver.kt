package __PACKAGE__.sms.receiver

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.sqlite.SQLiteException
import android.net.Uri
import android.os.Build
import android.provider.Telephony
import android.util.Log
import net.zetetic.database.sqlcipher.SQLiteDatabase
import __PACKAGE__.sms.bridge.PendingSmsChange
import __PACKAGE__.sms.parser.BankSmsParser
import __PACKAGE__.sms.parser.ParsedBankTransaction
import __PACKAGE__.sms.processing.CustomSmsRule
import __PACKAGE__.sms.processing.CustomSmsRuleMatcher
import __PACKAGE__.sms.processing.DeferredSmsEnqueueResult
import __PACKAGE__.sms.processing.DeferredSmsQueue
import __PACKAGE__.sms.processing.DeferredSmsReplayResult
import __PACKAGE__.sms.processing.DeferredSmsTransaction
import __PACKAGE__.sms.processing.maskSmsReferenceId
import __PACKAGE__.database.KhisafeDatabaseManager
import __PACKAGE__.security.ReferenceFingerprint
import __PACKAGE__.widget.providers.ExpenseWidgetProvider
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

private const val SQLITE_BUSY_TIMEOUT_MS = 5000

internal fun shouldNotifyForSmsInsert(rowId: Long): Boolean = rowId > 0L

internal fun expoSqliteDatabaseFile(filesDirectory: File, databaseName: String): File =
        File(File(filesDirectory, "SQLite"), databaseName)

internal fun joinSmsMessageParts(parts: Iterable<String>): String =
        parts.joinToString(separator = "")

internal sealed class IncomingSmsDecision {
  class Accept(val parsed: ParsedBankTransaction) : IncomingSmsDecision()

  // Carries only a fixed status code, never any message content.
  class Reject(val code: String) : IncomingSmsDecision()
}

internal fun decideIncomingSms(
        sender: String,
        body: String,
        receivedAtMillis: Long,
): IncomingSmsDecision {
  val parsed = BankSmsParser.parse(sender, body, receivedAtMillis)
  if (parsed != null) return IncomingSmsDecision.Accept(parsed)
  return IncomingSmsDecision.Reject(
          if (BankSmsParser.isLoanAlert(body)) "loan_sms_not_imported"
          else "unsupported_or_non_transaction",
  )
}

private enum class SmsProcessingDisposition {
  INSERTED,
  DUPLICATE,
  NOT_READY,
  DISABLED,
  PERMISSION_DENIED,
  FAILED,
}

private data class SmsProcessingResult(
        val disposition: SmsProcessingDisposition,
        val failureReason: String = "",
        val autoAdded: Boolean = false,
)

private fun configureSmsDatabase(db: SQLiteDatabase) {
  db.rawQuery("PRAGMA busy_timeout=$SQLITE_BUSY_TIMEOUT_MS", null).use {
    if (it.moveToFirst()) Unit
  }
  db.execSQL("PRAGMA foreign_keys = ON")
}

internal data class SmsAccountCandidate(
        val id: String,
        val name: String,
        val type: String,
        val isArchived: Boolean,
        val institutionCode: String? = null,
        val lastFourDigits: String? = null,
)

internal object SmsAccountMatcher {
  fun normalizeInstitutionCode(code: String?): String? {
    val trimmed = code?.trim().orEmpty()
    return if (trimmed.isEmpty()) null else trimmed.uppercase(java.util.Locale.ROOT)
  }

  fun normalizeMaskedLastFourDigits(maskedAccount: String?): String? {
    val digits = maskedAccount?.filter { it.isDigit() }.orEmpty()
    return if (digits.length >= 4) digits.takeLast(4) else null
  }

  fun isAccountCompatible(
          accountType: String,
          paymentMethod: String?,
          transactionType: String,
  ): Boolean {
    if (transactionType == "income" && accountType == "credit_card") return false
    return when (paymentMethod) {
      "cash" -> accountType == "cash"
      "upi", "debit_card", "bank_transfer" -> accountType == "bank"
      "credit_card" -> accountType == "credit_card"
      else -> accountType != "credit_card"
    }
  }

  private val genericCardNameTokens =
          setOf(
                  "credit",
                  "card",
                  "bank",
                  "account",
                  "acct",
                  "the",
                  "my",
                  "hdfc",
                  "icici",
                  "sbi",
                  "axis",
                  "kotak",
                  "pnb",
                  "bob",
                  "canara",
                  "union",
                  "idfc",
                  "first",
                  "mahindra",
                  "india",
                  "of",
                  "state",
                  "ltd",
                  "limited",
                  "ending",
                  "no",
                  "num",
                  "xx",
                  "xxx",
                  "xxxx",
          )

  private fun matchesAccountLastFour(account: SmsAccountCandidate, lastFour: String): Boolean {
    if (account.lastFourDigits == lastFour) return true
    if (account.lastFourDigits.isNullOrBlank()) {
      return account.name.filter { ch -> ch.isDigit() }.endsWith(lastFour)
    }
    return false
  }

  private fun tokenizeNormalized(text: String): List<String> =
          text.lowercase(java.util.Locale.ROOT)
                  .split(Regex("[^a-z0-9]+"))
                  .filter { it.isNotEmpty() }

  private fun cardNameTokens(cardName: String): List<String> =
          tokenizeNormalized(cardName).filter { token ->
            token.length >= 3 &&
                    !token.all { it.isDigit() } &&
                    token !in genericCardNameTokens
          }

  private fun containsTokenPhrase(normalizedText: String, phrase: String): Boolean {
    if (phrase.isEmpty()) return false
    val escaped = Regex.escape(phrase)
    return Regex("(^|[^a-z0-9])$escaped([^a-z0-9]|$)", RegexOption.IGNORE_CASE)
            .containsMatchIn(normalizedText)
  }

  private fun scoreCardNameMatch(cardName: String, matchText: String): Int {
    val tokens = cardNameTokens(cardName)
    if (tokens.isEmpty()) return 0
    val normalizedText = " ${tokenizeNormalized(matchText).joinToString(" ")} "
    val fullPhrase = tokens.joinToString(" ")
    val matchedTokens = tokens.count { token -> containsTokenPhrase(normalizedText, token) }
    if (matchedTokens == 0) return 0
    val phraseBonus =
            if (tokens.size > 1 && containsTokenPhrase(normalizedText, fullPhrase)) 10 else 0
    return matchedTokens + phraseBonus
  }

  private fun hasInstitutionConflict(
          account: SmsAccountCandidate,
          institutionCode: String?,
  ): Boolean {
    if (institutionCode == null) return false
    val accountInst = normalizeInstitutionCode(account.institutionCode)
    return accountInst != null && accountInst != institutionCode
  }

  private fun hasLastFourConflict(
          account: SmsAccountCandidate,
          lastFour: String?,
  ): Boolean {
    if (lastFour == null) return false
    val accountLastFour = getAccountLastFour(account)
    return accountLastFour != null && accountLastFour != lastFour
  }

  private fun findCardProductMatches(
          cards: List<SmsAccountCandidate>,
          matchText: String?,
  ): List<SmsAccountCandidate> {
    val text = matchText?.trim().orEmpty()
    if (text.isEmpty()) return emptyList()
    val scored =
            cards.mapNotNull { card ->
              val score = scoreCardNameMatch(card.name, text)
              if (score <= 0) null else card to score
            }
    if (scored.isEmpty()) return emptyList()
    val topScore = scored.maxOf { it.second }
    return scored.filter { it.second == topScore }.map { it.first }
  }

  private fun getAccountLastFour(account: SmsAccountCandidate): String? {
    val stored = account.lastFourDigits?.filter { it.isDigit() }.orEmpty()
    if (stored.length >= 4) return stored.takeLast(4)
    val fromName = account.name.filter { it.isDigit() }
    return if (fromName.length >= 4) fromName.takeLast(4) else null
  }

  private fun isCompatibleDefaultAccount(
          candidate: SmsAccountCandidate,
          expectedType: String,
          normalizedInstitutionCode: String?,
          lastFour: String?,
  ): Boolean {
    if (candidate.isArchived || candidate.type != expectedType) return false
    val candidateInst = normalizeInstitutionCode(candidate.institutionCode)
    if (normalizedInstitutionCode != null && (candidateInst == null || normalizedInstitutionCode != candidateInst)) {
      return false
    }
    val candidateLastFour = getAccountLastFour(candidate)
    if (lastFour != null && (candidateLastFour == null || lastFour != candidateLastFour)) {
      return false
    }
    return true
  }

  private fun resolveDefaultBankAccountId(
          accounts: List<SmsAccountCandidate>,
          defaultAccountId: String?,
          normalizedInstitutionCode: String?,
          lastFour: String?,
  ): String? {
    val id = defaultAccountId?.trim().orEmpty()
    if (id.isEmpty()) return null
    return accounts
            .firstOrNull { it.id == id && isCompatibleDefaultAccount(it, "bank", normalizedInstitutionCode, lastFour) }
            ?.id
  }

  private fun resolveDefaultCreditCardId(
          accounts: List<SmsAccountCandidate>,
          defaultCreditCardId: String?,
          normalizedInstitutionCode: String?,
          lastFour: String?,
  ): String? {
    val id = defaultCreditCardId?.trim().orEmpty()
    if (id.isEmpty()) return null
    return accounts
            .firstOrNull {
              it.id == id &&
                      isCompatibleDefaultAccount(it, "credit_card", normalizedInstitutionCode, lastFour)
            }
            ?.id
  }

  /**
   * Shared 7-tier credit-card matching strategy (mirrors src/shared/utils/accountMatcher.ts):
   *  1. Exact institution + last four digits (unique)
   *  2. Exact last four digits with no institution conflict (unique)
   *  3. Institution + exact card product name (unique, no conflicting last four)
   *  4. Exact card product name (unique, no conflicting institution or last four)
   *  5. Institution only (unique compatible card)
   *  6. Compatible default credit card (no conflicting institution or last four)
   *  7. Unresolved (null)
   */
  fun suggestCreditCardAccountId(
          accounts: List<SmsAccountCandidate>,
          maskedAccount: String?,
          institutionCode: String? = null,
          matchText: String? = null,
          defaultCreditCardId: String? = null,
  ): String? {
    val activeCards = accounts.filter { !it.isArchived && it.type == "credit_card" }
    if (activeCards.isEmpty()) return null
    val normalizedCode = normalizeInstitutionCode(institutionCode)
    val lastFour = normalizeMaskedLastFourDigits(maskedAccount)
    val scopedCards =
            if (normalizedCode != null) {
              activeCards.filter { normalizeInstitutionCode(it.institutionCode) == normalizedCode }
            } else {
              activeCards
            }

    // Priority 1: Exact institution + last four digits.
    if (normalizedCode != null && lastFour != null) {
      val exactMatches = scopedCards.filter { matchesAccountLastFour(it, lastFour) }
      if (exactMatches.size == 1) return exactMatches[0].id
      if (exactMatches.size > 1) {
        val refined = findCardProductMatches(exactMatches, matchText)
        return refined.singleOrNull()?.id
      }
    }

    // Priority 2: Exact last four digits with institution and product-name conflict checks.
    if (lastFour != null) {
      val allLastFourMatches = activeCards.filter { matchesAccountLastFour(it, lastFour) }
      if (allLastFourMatches.isNotEmpty()) {
        val nonConflicting = allLastFourMatches.filter { !hasInstitutionConflict(it, normalizedCode) }
        val candidate = nonConflicting.singleOrNull()
        if (candidate != null) {
          val productMatches = findCardProductMatches(activeCards, matchText)
          if (productMatches.isNotEmpty() && productMatches.none { it.id == candidate.id }) {
            return null
          }
          return candidate.id
        }
        return null
      }
    }

    // Priority 3: Institution + exact card product name (no conflicting last four).
    if (normalizedCode != null) {
      val productMatches = findCardProductMatches(scopedCards, matchText)
      if (productMatches.isNotEmpty()) {
        val compatible = productMatches.filter { !hasLastFourConflict(it, lastFour) }
        return compatible.singleOrNull()?.id
      }
    }

    // Priority 4: Exact card product name (unique, no conflicting institution or last four).
    val globalProductMatches = findCardProductMatches(activeCards, matchText)
    if (globalProductMatches.isNotEmpty()) {
      val compatible =
              globalProductMatches.filter {
                !hasInstitutionConflict(it, normalizedCode) && !hasLastFourConflict(it, lastFour)
              }
      return compatible.singleOrNull()?.id
    }

    // Priority 5: Institution only (only when exactly one compatible card exists).
    if (lastFour == null && scopedCards.size == 1) {
      return scopedCards[0].id
    }

    // Priority 6: Compatible default credit card fallback.
    return resolveDefaultCreditCardId(activeCards, defaultCreditCardId, normalizedCode, lastFour)
  }

  private fun refineByAccountName(
          candidates: List<SmsAccountCandidate>,
          matchText: String?,
  ): List<SmsAccountCandidate> {
    val text = matchText?.trim().orEmpty()
    if (text.isEmpty()) return emptyList()
    val normalizedText = " ${tokenizeNormalized(text).joinToString(" ")} "
    return candidates.filter { account ->
      val trimmedName = account.name.trim()
      trimmedName.length >= 3 &&
              containsTokenPhrase(normalizedText, tokenizeNormalized(trimmedName).joinToString(" "))
    }
  }

  /**
   * Shared bank/cash account matching strategy (mirrors src/shared/utils/accountMatcher.ts):
   *  1. Exact institution + last four digits (unique; refine by account name if multiple)
   *  2. Exact last four digits with no institution conflict (unique)
   *  3. Institution only (unique; refine by account name if multiple)
   *  4. Context account-name refinement across eligible candidates
   *  5. Compatible default bank account fallback (never Cash or credit card)
   *  6. Unresolved (null)
   */
  fun suggestAccountId(
          accounts: List<SmsAccountCandidate>,
          type: String,
          paymentMethod: String?,
          maskedAccount: String?,
          institutionCode: String?,
          defaultAccountId: String?,
          matchText: String? = null,
          defaultCreditCardId: String? = null,
  ): String? {
    if ((type == "expense" || type == "refund") && paymentMethod == "credit_card") {
      return suggestCreditCardAccountId(
              accounts,
              maskedAccount,
              institutionCode,
              matchText,
              defaultCreditCardId,
      )
    }
    val eligible =
            accounts.filter {
              !it.isArchived &&
                      it.type != "credit_card" &&
                      isAccountCompatible(it.type, paymentMethod, type)
            }
    if (eligible.isEmpty()) return null
    val normalizedCode = normalizeInstitutionCode(institutionCode)
    val lastFour = normalizeMaskedLastFourDigits(maskedAccount)
    val scopedByInstitution =
            if (normalizedCode != null) {
              eligible.filter { normalizeInstitutionCode(it.institutionCode) == normalizedCode }
            } else {
              eligible
            }

    // Priority 1: Exact institution + last four digits.
    if (normalizedCode != null && lastFour != null) {
      val exactMatches = scopedByInstitution.filter { matchesAccountLastFour(it, lastFour) }
      if (exactMatches.size == 1) return exactMatches[0].id
      if (exactMatches.size > 1) {
        return refineByAccountName(exactMatches, matchText).singleOrNull()?.id
      }
    }

    // Priority 2: Exact last four digits with institution conflict checks.
    if (lastFour != null) {
      val lastFourMatches = eligible.filter { matchesAccountLastFour(it, lastFour) }
      if (lastFourMatches.isNotEmpty()) {
        val nonConflicting = lastFourMatches.filter { !hasInstitutionConflict(it, normalizedCode) }
        return nonConflicting.singleOrNull()?.id
      }
      // Explicit last four disagreed with all accounts of this bank — never guess another account.
      if (normalizedCode != null) {
        return null
      }
    }

    // Priority 3: Institution only (unique compatible account, or refined by account name).
    if (normalizedCode != null && scopedByInstitution.isNotEmpty()) {
      if (scopedByInstitution.size == 1) return scopedByInstitution[0].id
      val refined = refineByAccountName(scopedByInstitution, matchText)
      if (refined.size == 1) return refined[0].id
    }

    // Priority 4: Context account-name refinement across eligible types (e.g., named Cash accounts).
    if (!matchText.isNullOrBlank()) {
      val compatibleByInstitution = eligible.filter { !hasInstitutionConflict(it, normalizedCode) }
      val byName = refineByAccountName(compatibleByInstitution, matchText)
      if (byName.size == 1 && byName.size < eligible.size) {
        return byName[0].id
      }
    }

    // Priority 5: Compatible default bank fallback (never Cash or credit card).
    return resolveDefaultBankAccountId(eligible, defaultAccountId, normalizedCode, lastFour)
  }
}

class BankSmsReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
    val messages =
            try {
              Telephony.Sms.Intents.getMessagesFromIntent(intent)
            } catch (_: RuntimeException) {
              return
            }
    if (messages.isNullOrEmpty()) {
      return
    }

    val pendingResult = goAsync()
    executor.execute {
      val receivedAt = messages.minOfOrNull { it.timestampMillis } ?: System.currentTimeMillis()
      var lastStatus = "received"
      var failureReason = ""
      fun stage(name: String, success: Boolean, code: String? = null) {
        lastStatus = "$name:${if (success) "success" else "failure"}"
        if (success && (name == "pending_entry_saved" || name == "transaction_added")) {
          failureReason = ""
        }
        if (!success) failureReason = code ?: "processing_failed"
      }
      try {
        if (context.checkSelfPermission(Manifest.permission.RECEIVE_SMS) !=
                        PackageManager.PERMISSION_GRANTED
        ) {
          stage("permission", false, "permission_denied")
          return@execute
        }
        stage("permission", true)

        val enabled =
                SmsDatabaseReadiness.isSmsDetectionEnabled(
                        context,
                        readSmsDetectionSetting(context),
                )
        if (!enabled) {
          stage("settings_enabled", false, "detection_disabled")
          return@execute
        }
        stage("settings_enabled", true)

        val body = joinSmsMessageParts(messages.map { it.messageBody.orEmpty() })
        val sender = messages.firstOrNull()?.originatingAddress.orEmpty()
        stage("parser_started", true)
        val decision =
                try {
                  decideIncomingSms(sender, body, receivedAt)
                } catch (_: RuntimeException) {
                  stage("parse", false, "parser_failed")
                  return@execute
                }
        // Rejected messages stop here: nothing is stored, deferred or retried.
        val parsed =
                when (decision) {
                  is IncomingSmsDecision.Reject -> {
                    stage("parse", false, decision.code)
                    return@execute
                  }
                  is IncomingSmsDecision.Accept -> decision.parsed
                }
        stage("parsed", true)
        stage("classified", true)
        val today = java.time.LocalDate.now().toString()
        if (parsed.localDate > today) {
          stage("parse", false, "future_transaction_date")
          return@execute
        }

        val result =
                try {
                  processParsedSms(
                          context,
                          parsed,
                          body,
                          receivedAt,
                          ReferenceFingerprint.create(parsed.referenceId),
                          sender,
                  )
                } catch (error: RuntimeException) {
                  if (deferParsedSms(context, receivedAt, parsed, sender)) {
                    stage("database_deferred", true)
                  } else {
                    stage("database_deferred", false, "deferred_storage_failed")
                  }
                  return@execute
                }
        when (result.disposition) {
          SmsProcessingDisposition.INSERTED ->
                  stage(if (result.autoAdded) "transaction_added" else "pending_entry_saved", true)
          SmsProcessingDisposition.DUPLICATE -> stage("duplicate", true)
          SmsProcessingDisposition.NOT_READY -> {
            if (deferParsedSms(context, receivedAt, parsed, sender)) {
              stage("database_deferred", true)
            } else {
              stage("database_deferred", false, "deferred_storage_failed")
            }
          }
          SmsProcessingDisposition.DISABLED ->
                  stage("settings_recheck", false, "detection_disabled")
          SmsProcessingDisposition.PERMISSION_DENIED ->
                  stage("permission_recheck", false, "permission_denied")
          SmsProcessingDisposition.FAILED -> {
            stage("pending_entry_saved", false, result.failureReason)
            if (!deferParsedSms(context, receivedAt, parsed, sender)) {
              stage("database_deferred", false, "deferred_storage_failed")
            }
          }
        }
      } catch (_: SecurityException) {
        stage("processing", false, "permission_error")
      } catch (_: SQLiteException) {
        stage("processing", false, "database_error")
      } catch (_: RuntimeException) {
        stage("processing", false, "processing_error")
      } finally {
        try {
          saveStatus(context, receivedAt, lastStatus, failureReason)
        } catch (error: RuntimeException) {
        }
        try {
          pendingResult.finish()
        } catch (_: RuntimeException) {
          stage("broadcast_finish", false, "receiver_finish_error")
        }
      }
    }
  }

  private fun processParsedSms(
          context: Context,
          parsed: ParsedBankTransaction,
          matchText: String = parsed.merchant.orEmpty(),
          receivedAt: Long = System.currentTimeMillis(),
          referenceHmac: String? = null,
          sender: String = "",
  ): SmsProcessingResult {
    val manager = KhisafeDatabaseManager.get(context)
    if (!isDatabaseReady(context, manager)) {
      return SmsProcessingResult(SmsProcessingDisposition.NOT_READY)
    }

    var pendingSmsId = UUID.randomUUID().toString()
    var insertedRowId = -1L
    var duplicate = false
    var enrichedExistingPending = false
    var autoAdded = false
    var disposition = SmsProcessingDisposition.FAILED
    var failureReason = "database_error"

    try {
      val transactionCompleted =
              manager.withExclusiveTransaction { writeDb ->
                configureSmsDatabase(writeDb)
                insertedRowId = -1L
                duplicate = false
                  if (context.checkSelfPermission(Manifest.permission.RECEIVE_SMS) !=
                                  PackageManager.PERMISSION_GRANTED
                  ) {
                    disposition = SmsProcessingDisposition.PERMISSION_DENIED
                    return@withExclusiveTransaction false
                  }
                  if (!SmsDatabaseReadiness.isReady(context, writeDb)) {
                    disposition = SmsProcessingDisposition.NOT_READY
                    return@withExclusiveTransaction false
                  }
                  val stillEnabled =
                          SmsDatabaseReadiness.isSmsDetectionEnabled(
                                  context,
                                  readSmsDetectionSetting(writeDb),
                          )
                  if (!stillEnabled) {
                    disposition = SmsProcessingDisposition.DISABLED
                    return@withExclusiveTransaction false
                  }

                  val shouldAutoAdd = readAutoAddSetting(writeDb)
                  val accountMatchText =
                          listOf(sender, matchText).filter { it.isNotBlank() }.joinToString(" ")
                  val accountId =
                          suggestAccountId(
                                  writeDb,
                                  parsed.type,
                                  parsed.paymentMethod,
                                  parsed.maskedAccount,
                                  parsed.institutionCode,
                                  accountMatchText,
                          )
                  val categoryId =
                          suggestCustomSmsCategoryId(writeDb, parsed.type, matchText)
                                  ?: suggestCategoryId(writeDb, parsed.type, parsed.merchant)
                  val counterpartyAccountId =
                          suggestCounterpartyAccountId(
                                  writeDb,
                                  parsed.type,
                                  accountId,
                                  parsed.maskedAccount,
                                  parsed.secondaryMaskedAccount,
                                  parsed.institutionCode,
                                  accountMatchText,
                          )
                  val sanitizedMerchant =
                          BankSmsParser.sanitizeMerchantForPersistence(
                                  parsed.merchant,
                                  parsed.referenceId,
                                  allowVpaMerchant = true,
                          )
                  val strongPendingMatch =
                          findStrongPendingMatch(
                                  writeDb,
                                  parsed.fingerprint,
                                  referenceHmac,
                                  parsed.smsReferenceHash,
                          )
                  if (strongPendingMatch != null) {
                    if (strongPendingMatch.second == "pending") {
                      enrichedExistingPending =
                              enrichPendingTransactionWithSms(
                                      writeDb,
                                      strongPendingMatch.first,
                                      parsed,
                                      sanitizedMerchant,
                                      categoryId,
                                      accountId,
                                      counterpartyAccountId,
                                      referenceHmac,
                              )
                    }
                    pendingSmsId = strongPendingMatch.first
                    duplicate = true
                    disposition = SmsProcessingDisposition.DUPLICATE
                    return@withExclusiveTransaction true
                  }
                  if (
                          hasStrongLedgerOrMarkerMatch(
                                  writeDb,
                                  parsed.fingerprint,
                                  referenceHmac,
                                  parsed.smsReferenceHash,
                          )
                  ) {
                    duplicate = true
                    disposition = SmsProcessingDisposition.DUPLICATE
                    return@withExclusiveTransaction true
                  }
                  val crossSourcePending =
                          findCrossSourcePendingMatch(
                                  writeDb,
                                  parsed,
                                  sanitizedMerchant,
                                  accountId,
                                  referenceHmac,
                          )
                  if (crossSourcePending != null) {
                    if (crossSourcePending.second == "pending") {
                      enrichedExistingPending =
                              enrichPendingTransactionWithSms(
                                      writeDb,
                                      crossSourcePending.first,
                                      parsed,
                                      sanitizedMerchant,
                                      categoryId,
                                      accountId,
                                      counterpartyAccountId,
                                      referenceHmac,
                              )
                    }
                    pendingSmsId = crossSourcePending.first
                    duplicate = true
                    disposition = SmsProcessingDisposition.DUPLICATE
                    return@withExclusiveTransaction true
                  }
                  if (
                          hasCrossSourceLedgerMatch(
                                  writeDb,
                                  parsed,
                                  sanitizedMerchant,
                                  accountId,
                                  referenceHmac,
                          )
                  ) {
                    duplicate = true
                    disposition = SmsProcessingDisposition.DUPLICATE
                    return@withExclusiveTransaction true
                  }
                  if (shouldAutoAdd) {
                    val linkedTransactionId =
                            if (parsed.type == "refund") {
                              suggestRefundLinkedTransactionId(
                                      writeDb,
                                      parsed.amountPaise,
                                      accountId,
                                      parsed.localDate,
                                      parsed.localTime,
                                      parsed.merchant,
                              )
                            } else {
                              null
                            }
                    val finalCategoryId =
                            if (parsed.type == "refund" && linkedTransactionId != null) {
                              readTransactionCategoryId(writeDb, linkedTransactionId)
                            } else {
                              categoryId
                            }
                    val canAutoAdd =
                            canAutoAddSmsTransaction(
                                    enabled = shouldAutoAdd,
                                    confidence = parsed.confidence,
                                    type = parsed.type,
                                    accountId = accountId,
                                    categoryId = finalCategoryId,
                                    paymentMethod = parsed.paymentMethod,
                                    counterpartyAccountId = counterpartyAccountId,
                                    linkedTransactionId = linkedTransactionId,
                            )
                    if (canAutoAdd) {
                      pendingSmsId = UUID.randomUUID().toString()
                      insertedRowId =
                              insertAutoAddedTransaction(
                                      writeDb,
                                      pendingSmsId,
                                      parsed,
                                      finalCategoryId,
                                      accountId,
                                      counterpartyAccountId,
                                      linkedTransactionId,
                                      referenceHmac,
                              )
                      writeDb.execSQL(
                              "INSERT INTO app_settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                              arrayOf<Any?>(autoAddedFingerprintKey(parsed.fingerprint), pendingSmsId),
                      )
                      autoAdded = true
                      disposition = SmsProcessingDisposition.INSERTED
                      return@withExclusiveTransaction true
                    }
                  }
                  val values =
                          ContentValues().apply {
                            put("id", pendingSmsId)
                            put("source", "sms")
                            put("fingerprint", parsed.fingerprint)
                            put("reference_id", maskSmsReferenceId(parsed.referenceId))
                            put("masked_account", parsed.maskedAccount)
                            put("suggested_type", parsed.type)
                            put("amount_paise", parsed.amountPaise)
                            put("local_date", parsed.localDate)
                            put("local_time", parsed.localTime)
                            put(
                              "transaction_datetime",
                              buildTransactionDatetime(parsed.localDate, parsed.localTime),
                            )
                            put("merchant", sanitizedMerchant)
                            put("payment_method", parsed.paymentMethod)
                            put("confidence", parsed.confidence)
                            put("category_id", categoryId)
                            put("account_id", accountId)
                            put("counterparty_account_id", counterpartyAccountId)
                            put("status", "pending")
                            put("sms_reference_hash", parsed.smsReferenceHash)
                            put("reference_hmac", referenceHmac)
                            put(
                              "dedupe_key",
                              referenceHmac?.let { "ref:$it" } ?: "legacy:${parsed.fingerprint}",
                            )
                            put("institution_code", parsed.institutionCode)
                            put("created_at", java.time.Instant.now().toString())
                            put("updated_at", java.time.Instant.now().toString())
                          }
                  writeDb.execSQL(
                          "INSERT INTO app_settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                          arrayOf<Any?>(pendingTransactionSourcesKey(pendingSmsId), "sms"),
                  )
                  insertedRowId =
                          writeDb.insertWithOnConflict(
                                  PENDING_TABLE,
                                  null,
                                  values,
                                  SQLiteDatabase.CONFLICT_IGNORE,
                          )
                  if (insertedRowId == -1L) {
                    writeDb.execSQL(
                            "DELETE FROM app_settings WHERE key = ?",
                            arrayOf<Any?>(pendingTransactionSourcesKey(pendingSmsId)),
                    )
                    val conflictingPending =
                            findStrongPendingMatch(
                                    writeDb,
                                    parsed.fingerprint,
                                    referenceHmac,
                                    parsed.smsReferenceHash,
                            )
                    if (conflictingPending != null) {
                      if (conflictingPending.second == "pending") {
                        enrichedExistingPending =
                                enrichPendingTransactionWithSms(
                                        writeDb,
                                        conflictingPending.first,
                                        parsed,
                                        sanitizedMerchant,
                                        categoryId,
                                        accountId,
                                        counterpartyAccountId,
                                        referenceHmac,
                                )
                      }
                      pendingSmsId = conflictingPending.first
                      duplicate = true
                    } else {
                      duplicate =
                              hasStrongLedgerOrMarkerMatch(
                                      writeDb,
                                      parsed.fingerprint,
                                      referenceHmac,
                                      parsed.smsReferenceHash,
                              )
                    }
                    if (!duplicate) {
                      disposition = SmsProcessingDisposition.FAILED
                      failureReason = "database_conflict"
                      return@withExclusiveTransaction false
                    }
                  }
                  disposition =
                          if (duplicate) SmsProcessingDisposition.DUPLICATE
                          else SmsProcessingDisposition.INSERTED
                  true
              }
      if (!transactionCompleted) {
        return SmsProcessingResult(disposition, failureReason)
      }
      if (duplicate) {
        if (enrichedExistingPending) {
          try {
            context.sendBroadcast(
                    Intent(PendingSmsChange.ACTION)
                            .setPackage(context.packageName)
                            .putExtra(PendingSmsChange.EXTRA_PENDING_ID, pendingSmsId),
            )
          } catch (_: RuntimeException) {
          }
        }
        return SmsProcessingResult(SmsProcessingDisposition.DUPLICATE)
      }
      if (!shouldNotifyForSmsInsert(insertedRowId)) {
        return SmsProcessingResult(
                SmsProcessingDisposition.FAILED,
                "database_conflict",
        )
      }
      if (autoAdded) {
        if (!hasCommittedAutoAddedEntry(context, pendingSmsId, parsed.fingerprint)) {
          return SmsProcessingResult(
                  SmsProcessingDisposition.FAILED,
                  "transaction_not_found",
          )
        }
      } else if (!hasCommittedPendingEntry(context, pendingSmsId, parsed.fingerprint)) {
        return SmsProcessingResult(
                SmsProcessingDisposition.FAILED,
                "pending_row_not_found",
        )
      }
      try {
        context.sendBroadcast(
                Intent(PendingSmsChange.ACTION)
                        .setPackage(context.packageName)
                        .putExtra(PendingSmsChange.EXTRA_PENDING_ID, pendingSmsId),
        )
      } catch (error: RuntimeException) {
      }
      if (autoAdded) {
        try {
          ExpenseWidgetProvider.refreshAll(context)
        } catch (_: RuntimeException) {
        }
        notifyTransactionAdded(context, insertedRowId.toInt(), parsed)
      } else {
        notifyTransactionReady(context, insertedRowId.toInt(), pendingSmsId)
      }
      return SmsProcessingResult(SmsProcessingDisposition.INSERTED, autoAdded = autoAdded)
    } catch (error: SQLiteException) {
      return SmsProcessingResult(SmsProcessingDisposition.FAILED, sqliteFailureCode(error))
    }
  }

  private fun readSmsDetectionSetting(context: Context): Boolean? =
          try {
            KhisafeDatabaseManager.get(context).withDatabase { db ->
              configureSmsDatabase(db)
              readSmsDetectionSetting(db)
            }
          } catch (_: SQLiteException) {
            null
          } catch (_: RuntimeException) {
            null
          }

  private fun readSmsDetectionSetting(db: SQLiteDatabase): Boolean =
          db.rawQuery(
                          "SELECT value FROM app_settings WHERE key = ?",
                          arrayOf(SMS_SETTING_KEY),
                  )
                  .use { cursor -> cursor.moveToFirst() && cursor.getString(0) == "1" }

  private fun readAutoAddSetting(db: SQLiteDatabase): Boolean =
          readSmsDetectionSetting(db) &&
          db.rawQuery(
                          "SELECT value FROM app_settings WHERE key = ?",
                          arrayOf(AUTO_ADD_SETTING_KEY),
                  )
                  .use { cursor -> cursor.moveToFirst() && cursor.getString(0) == "1" }

  private fun findStrongPendingMatch(
          db: SQLiteDatabase,
          fingerprint: String,
          referenceHmac: String?,
          legacyReferenceHash: String?,
  ): Pair<String, String>? {
    // Build WHERE clauses dynamically so no null values are ever passed to Android
    // SQLCipher's rawQuery(String, String[]), which rejects null entries in selectionArgs.
    val clauses = mutableListOf("fingerprint = ?")
    val args = mutableListOf(fingerprint)
    if (!referenceHmac.isNullOrBlank()) {
      clauses += "dedupe_key = ?"
      args += "ref:$referenceHmac"
      clauses += "reference_hmac = ?"
      args += referenceHmac
    }
    if (!legacyReferenceHash.isNullOrBlank()) {
      clauses += "sms_reference_hash = ?"
      args += legacyReferenceHash
    }
    val directMatch =
            db.rawQuery(
                            "SELECT id, status FROM $PENDING_TABLE WHERE ${clauses.joinToString(" OR ")} LIMIT 1",
                            args.toTypedArray(),
                    )
                    .use { cursor ->
                      if (cursor.moveToFirst()) cursor.getString(0) to cursor.getString(1) else null
                    }
    if (directMatch != null) return directMatch

    // Consult secondary fingerprints retained during cross-source SMS/email merges
    // for both active pending items and dismissed tombstones.
    val aliasPendingId =
            db.rawQuery(
                            "SELECT value FROM app_settings WHERE key = ? LIMIT 1",
                            arrayOf(pendingTransactionFingerprintKey(fingerprint)),
                    )
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    if (aliasPendingId.isNullOrBlank()) return null
    return db.rawQuery(
                    "SELECT id, status FROM $PENDING_TABLE WHERE id = ? AND status IN ('pending', 'dismissed') LIMIT 1",
                    arrayOf(aliasPendingId),
            )
            .use { cursor ->
              if (cursor.moveToFirst()) cursor.getString(0) to cursor.getString(1) else null
            }
  }

  private fun hasStrongLedgerOrMarkerMatch(
          db: SQLiteDatabase,
          fingerprint: String,
          referenceHmac: String?,
          legacyReferenceHash: String?,
  ): Boolean {
    val clauses = mutableListOf("sms_fingerprint = ?", "source_fingerprint = ?")
    val args = mutableListOf(fingerprint, fingerprint)
    if (!referenceHmac.isNullOrBlank()) {
      clauses += "dedupe_key = ?"
      args += "ref:$referenceHmac"
      clauses += "reference_hmac = ?"
      args += referenceHmac
    }
    if (!legacyReferenceHash.isNullOrBlank()) {
      clauses += "sms_reference_hash = ?"
      args += legacyReferenceHash
    }
    args += autoAddedFingerprintKey(fingerprint)
    args += ledgerTransactionFingerprintKey(fingerprint)
    return db.rawQuery(
                    """SELECT 1 FROM transactions
                       WHERE ${clauses.joinToString(" OR ")}
                       UNION ALL
                       SELECT 1 FROM app_settings WHERE key = ?
                       UNION ALL
                       SELECT 1 FROM app_settings s
                       WHERE s.key = ?
                         AND EXISTS(SELECT 1 FROM transactions t WHERE t.id = s.value)
                       LIMIT 1""",
                    args.toTypedArray(),
            )
            .use { cursor -> cursor.moveToFirst() }
  }

  private fun merchantsMatch(existing: String?, incoming: String?): Boolean {
    if (existing.isNullOrEmpty() || incoming.isNullOrEmpty()) return false
    if (existing == incoming) return true

    val existingHasAt = existing.contains('@')
    val incomingHasAt = incoming.contains('@')
    if (existingHasAt && incomingHasAt) {
      // Distinct full UPI VPAs are never treated as the same merchant.
      return false
    }
    if (existingHasAt || incomingHasAt) {
      val vpa = if (existingHasAt) existing else incoming
      val other = if (existingHasAt) incoming else existing
      val localPart = vpa.substringBefore('@')
      return localPart.length >= 4 && other == localPart
    }

    val (shorter, longer) =
            if (existing.length <= incoming.length) existing to incoming else incoming to existing
    return shorter.length >= 4 && longer.startsWith("$shorter ")
  }

  private fun parseTimeToSeconds(value: String?): Int? {
    val trimmed = value?.trim().orEmpty()
    if (trimmed.isEmpty()) return null
    val match = Regex("""^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$""").matchEntire(trimmed)
            ?: return null
    val hours = match.groupValues[1].toInt()
    val minutes = match.groupValues[2].toInt()
    val seconds = match.groupValues[3].ifEmpty { "0" }.toInt()
    return hours * 3600 + minutes * 60 + seconds
  }

  private fun normalizeMerchantForMatching(value: String?): String? {
    val collapsed =
            value?.trim()?.replace(Regex("""\s+"""), " ")?.lowercase(java.util.Locale.ROOT)
                    ?: return null
    if (collapsed.isEmpty()) return null
    if (collapsed.contains('@')) {
      return collapsed
              .replace(Regex("""^[.,;:'"`()\[\]{}]+|[.,;:'"`()\[\]{}]+$"""), "")
              .takeIf { it.isNotEmpty() }
    }
    return collapsed
            .replace(Regex("""[^a-z0-9& ]+"""), " ")
            .replace(Regex("""\s+"""), " ")
            .trim()
            .takeIf { it.isNotEmpty() }
  }

  private fun matchesCrossSourceRow(
          existingTime: String?,
          existingMerchant: String?,
          existingAccountId: String?,
          existingMaskedAccount: String?,
          existingInstitutionCode: String?,
          existingReferenceHmac: String?,
          existingLegacyReferenceHash: String?,
          parsed: ParsedBankTransaction,
          sanitizedMerchant: String?,
          incomingAccountId: String?,
          incomingReferenceHmac: String?,
  ): Boolean {
    if (
            !existingReferenceHmac.isNullOrBlank() &&
                    !incomingReferenceHmac.isNullOrBlank() &&
                    !existingReferenceHmac.equals(incomingReferenceHmac, ignoreCase = true)
    ) {
      return false
    }
    if (
            !existingLegacyReferenceHash.isNullOrBlank() &&
                    !parsed.smsReferenceHash.isNullOrBlank() &&
                    !existingLegacyReferenceHash.equals(parsed.smsReferenceHash, ignoreCase = true)
    ) {
      return false
    }

    val existingInst = SmsAccountMatcher.normalizeInstitutionCode(existingInstitutionCode)
    val incomingInst = SmsAccountMatcher.normalizeInstitutionCode(parsed.institutionCode)
    if (existingInst != null && incomingInst != null && existingInst != incomingInst) {
      return false
    }

    if (
            !existingAccountId.isNullOrBlank() &&
                    !incomingAccountId.isNullOrBlank() &&
                    existingAccountId != incomingAccountId
    ) {
      return false
    }
    val existingLastFour = SmsAccountMatcher.normalizeMaskedLastFourDigits(existingMaskedAccount)
    val incomingLastFour = SmsAccountMatcher.normalizeMaskedLastFourDigits(parsed.maskedAccount)
    if (existingLastFour != null && incomingLastFour != null && existingLastFour != incomingLastFour) {
      return false
    }
    val sameInstitution =
            existingInst != null && incomingInst != null && existingInst == incomingInst
    val sameAccountId =
            !existingAccountId.isNullOrBlank() &&
                    !incomingAccountId.isNullOrBlank() &&
                    existingAccountId == incomingAccountId
    val sameLastFour =
            existingLastFour != null &&
                    incomingLastFour != null &&
                    existingLastFour == incomingLastFour

    val normExistingMerchant = normalizeMerchantForMatching(existingMerchant)
    val normIncomingMerchant = normalizeMerchantForMatching(sanitizedMerchant)
    val sameMerchant = merchantsMatch(normExistingMerchant, normIncomingMerchant)
    if (
            normExistingMerchant != null &&
                    normIncomingMerchant != null &&
                    !sameMerchant
    ) {
      return false
    }

    val existingSeconds = parseTimeToSeconds(existingTime)
    val incomingSeconds = parseTimeToSeconds(parsed.localTime)
    if (existingSeconds != null && incomingSeconds != null) {
      if (kotlin.math.abs(existingSeconds - incomingSeconds) > CROSS_SOURCE_TIME_TOLERANCE_SECONDS) {
        return false
      }
    }
    val sameTimeWithinTolerance =
            existingSeconds != null &&
                    incomingSeconds != null &&
                    kotlin.math.abs(existingSeconds - incomingSeconds) <= CROSS_SOURCE_TIME_TOLERANCE_SECONDS

    // Priority 2: normalized identity with verified account/card link.
    // When matching via last four digits alone (without matching accountId),
    // require either matching institution identity OR both strong signals
    // (merchant and time within tolerance) to avoid merging distinct accounts
    // that happen to share the same last four digits.
    if (sameAccountId && (sameMerchant || sameTimeWithinTolerance)) {
      return true
    }
    if (sameLastFour && sameInstitution && (sameMerchant || sameTimeWithinTolerance)) {
      return true
    }
    if (
            sameLastFour &&
                    !(existingInst != null && incomingInst != null) &&
                    sameMerchant &&
                    sameTimeWithinTolerance
    ) {
      return true
    }

    // Priority 3: safe fallback when account/card info is incomplete on one side.
    return sameInstitution && sameMerchant && sameTimeWithinTolerance
  }

  private fun findCrossSourcePendingMatch(
          db: SQLiteDatabase,
          parsed: ParsedBankTransaction,
          sanitizedMerchant: String?,
          incomingAccountId: String?,
          incomingReferenceHmac: String?,
  ): Pair<String, String>? {
    db.rawQuery(
                    """SELECT id, status, local_time, merchant, account_id, masked_account,
                              institution_code, reference_hmac, sms_reference_hash
                       FROM $PENDING_TABLE
                       WHERE status IN ('pending', 'dismissed')
                         AND suggested_type = ?
                         AND amount_paise = ?
                         AND local_date = ?""",
                    arrayOf(
                            parsed.type,
                            parsed.amountPaise.toString(),
                            parsed.localDate,
                    ),
            )
            .use { cursor ->
              while (cursor.moveToNext()) {
                val id = cursor.getString(0)
                val status = cursor.getString(1)
                val matches =
                        matchesCrossSourceRow(
                                existingTime = if (cursor.isNull(2)) null else cursor.getString(2),
                                existingMerchant = if (cursor.isNull(3)) null else cursor.getString(3),
                                existingAccountId = if (cursor.isNull(4)) null else cursor.getString(4),
                                existingMaskedAccount = if (cursor.isNull(5)) null else cursor.getString(5),
                                existingInstitutionCode = if (cursor.isNull(6)) null else cursor.getString(6),
                                existingReferenceHmac = if (cursor.isNull(7)) null else cursor.getString(7),
                                existingLegacyReferenceHash = if (cursor.isNull(8)) null else cursor.getString(8),
                                parsed = parsed,
                                sanitizedMerchant = sanitizedMerchant,
                                incomingAccountId = incomingAccountId,
                                incomingReferenceHmac = incomingReferenceHmac,
                        )
                if (matches) return id to status
              }
            }
    return null
  }

  private fun hasCrossSourceLedgerMatch(
          db: SQLiteDatabase,
          parsed: ParsedBankTransaction,
          sanitizedMerchant: String?,
          incomingAccountId: String?,
          incomingReferenceHmac: String?,
  ): Boolean {
    db.rawQuery(
                    """SELECT t.local_time, t.merchant, t.account_id, t.reference_hmac,
                              t.sms_reference_hash, a.institution_code, a.last_four_digits
                       FROM transactions t
                       LEFT JOIN accounts a ON a.id = t.account_id
                       WHERE t.type = ?
                         AND t.amount_paise = ?
                         AND t.local_date = ?""",
                    arrayOf(
                            parsed.type,
                            parsed.amountPaise.toString(),
                            parsed.localDate,
                    ),
            )
            .use { cursor ->
              while (cursor.moveToNext()) {
                val lastFour = if (cursor.isNull(6)) null else cursor.getString(6)
                val matches =
                        matchesCrossSourceRow(
                                existingTime = if (cursor.isNull(0)) null else cursor.getString(0),
                                existingMerchant = if (cursor.isNull(1)) null else cursor.getString(1),
                                existingAccountId = if (cursor.isNull(2)) null else cursor.getString(2),
                                existingMaskedAccount = lastFour?.let { "XXXX$it" },
                                existingInstitutionCode = if (cursor.isNull(5)) null else cursor.getString(5),
                                existingReferenceHmac = if (cursor.isNull(3)) null else cursor.getString(3),
                                existingLegacyReferenceHash = if (cursor.isNull(4)) null else cursor.getString(4),
                                parsed = parsed,
                                sanitizedMerchant = sanitizedMerchant,
                                incomingAccountId = incomingAccountId,
                                incomingReferenceHmac = incomingReferenceHmac,
                        )
                if (matches) return true
              }
            }
    return false
  }

  private fun enrichPendingTransactionWithSms(
          db: SQLiteDatabase,
          pendingId: String,
          parsed: ParsedBankTransaction,
          sanitizedMerchant: String?,
          categoryId: String?,
          accountId: String?,
          counterpartyAccountId: String?,
          referenceHmac: String?,
  ): Boolean {
    val existing =
            db.rawQuery(
                            """SELECT source, fingerprint, reference_id, masked_account,
                                      local_date, local_time, merchant, payment_method,
                                      confidence, category_id, account_id,
                                      counterparty_account_id, institution_code,
                                      sms_reference_hash, reference_hmac, dedupe_key
                               FROM $PENDING_TABLE
                               WHERE id = ? AND status = 'pending'""",
                            arrayOf(pendingId),
                    )
                    .use { cursor ->
                      if (!cursor.moveToFirst()) return false
                      mapOf(
                              "source" to cursor.getString(0),
                              "fingerprint" to cursor.getString(1),
                              "reference_id" to if (cursor.isNull(2)) null else cursor.getString(2),
                              "masked_account" to if (cursor.isNull(3)) null else cursor.getString(3),
                              "local_date" to cursor.getString(4),
                              "local_time" to if (cursor.isNull(5)) null else cursor.getString(5),
                              "merchant" to if (cursor.isNull(6)) null else cursor.getString(6),
                              "payment_method" to if (cursor.isNull(7)) null else cursor.getString(7),
                              "confidence" to cursor.getInt(8).toString(),
                              "category_id" to if (cursor.isNull(9)) null else cursor.getString(9),
                              "account_id" to if (cursor.isNull(10)) null else cursor.getString(10),
                              "counterparty_account_id" to if (cursor.isNull(11)) null else cursor.getString(11),
                              "institution_code" to if (cursor.isNull(12)) null else cursor.getString(12),
                              "sms_reference_hash" to if (cursor.isNull(13)) null else cursor.getString(13),
                              "reference_hmac" to if (cursor.isNull(14)) null else cursor.getString(14),
                              "dedupe_key" to if (cursor.isNull(15)) null else cursor.getString(15),
                      )
                    }

    val existingSource = existing["source"] ?: "sms"
    val existingFingerprint = existing["fingerprint"] ?: parsed.fingerprint
    val promoteToSms = existingSource == "email"
    val mergedSource = if (promoteToSms) "sms" else existingSource
    // Preserve the original fingerprint on pending_transactions so neither source identity is lost;
    // store both original and incoming fingerprints in app_settings for repeated-ingestion lookup.
    val mergedFingerprint = existingFingerprint
    val existingMerchant = existing["merchant"]?.takeIf { it.isNotBlank() }
    val mergedMerchant = existingMerchant ?: sanitizedMerchant
    val mergedAccountId = existing["account_id"] ?: accountId
    val mergedCounterpartyAccountId = existing["counterparty_account_id"] ?: counterpartyAccountId
    val mergedCategoryId = existing["category_id"] ?: categoryId
    val existingPaymentMethod = existing["payment_method"]
    val mergedPaymentMethod =
            if (!existingPaymentMethod.isNullOrBlank() && existingPaymentMethod != "other") {
              existingPaymentMethod
            } else {
              parsed.paymentMethod ?: existingPaymentMethod
            }
    val mergedLocalTime = existing["local_time"] ?: parsed.localTime
    val localDate = existing["local_date"] ?: parsed.localDate
    val mergedMaskedAccount = existing["masked_account"] ?: parsed.maskedAccount
    val mergedInstitutionCode = existing["institution_code"] ?: parsed.institutionCode
    val mergedReferenceId = existing["reference_id"] ?: maskSmsReferenceId(parsed.referenceId)
    val mergedReferenceHmac = existing["reference_hmac"] ?: referenceHmac
    val mergedLegacyReferenceHash = existing["sms_reference_hash"] ?: parsed.smsReferenceHash
    val existingDedupeKey = existing["dedupe_key"]
    val incomingDedupeKey = referenceHmac?.let { "ref:$it" } ?: "legacy:${parsed.fingerprint}"
    val mergedDedupeKey =
            when {
              existingDedupeKey?.startsWith("ref:") == true -> existingDedupeKey
              incomingDedupeKey.startsWith("ref:") -> incomingDedupeKey
              !existingDedupeKey.isNullOrBlank() -> existingDedupeKey
              else -> incomingDedupeKey
            }
    val mergedConfidence = maxOf(existing["confidence"]?.toIntOrNull() ?: 0, parsed.confidence)

    val rowChanged =
            mergedSource != existingSource ||
                    mergedFingerprint != existingFingerprint ||
                    mergedMerchant != existing["merchant"] ||
                    mergedAccountId != existing["account_id"] ||
                    mergedCounterpartyAccountId != existing["counterparty_account_id"] ||
                    mergedCategoryId != existing["category_id"] ||
                    mergedPaymentMethod != existingPaymentMethod ||
                    mergedLocalTime != existing["local_time"] ||
                    mergedMaskedAccount != existing["masked_account"] ||
                    mergedInstitutionCode != existing["institution_code"] ||
                    mergedReferenceId != existing["reference_id"] ||
                    mergedReferenceHmac != existing["reference_hmac"] ||
                    mergedLegacyReferenceHash != existing["sms_reference_hash"] ||
                    mergedDedupeKey != existingDedupeKey ||
                    mergedConfidence != (existing["confidence"]?.toIntOrNull() ?: 0)

    if (rowChanged) {
      val values =
              ContentValues().apply {
                put("source", mergedSource)
                put("fingerprint", mergedFingerprint)
                put("reference_id", mergedReferenceId)
                put("masked_account", mergedMaskedAccount)
                put("local_time", mergedLocalTime)
                if (mergedLocalTime.isNullOrBlank()) {
                  putNull("transaction_datetime")
                } else {
                  put(
                          "transaction_datetime",
                          buildTransactionDatetime(localDate, mergedLocalTime),
                  )
                }
                put("merchant", mergedMerchant)
                put("payment_method", mergedPaymentMethod)
                put("confidence", mergedConfidence)
                put("category_id", mergedCategoryId)
                put("account_id", mergedAccountId)
                put("counterparty_account_id", mergedCounterpartyAccountId)
                put("institution_code", mergedInstitutionCode)
                put("sms_reference_hash", mergedLegacyReferenceHash)
                put("reference_hmac", mergedReferenceHmac)
                put("dedupe_key", mergedDedupeKey)
                put("updated_at", java.time.Instant.now().toString())
              }
      db.update(PENDING_TABLE, values, "id = ? AND status = 'pending'", arrayOf(pendingId))
    }

    val sourcesKey = pendingTransactionSourcesKey(pendingId)
    val previousSources =
            db.rawQuery("SELECT value FROM app_settings WHERE key = ?", arrayOf(sourcesKey))
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    val previousNormalized =
            previousSources.orEmpty()
                    .split(',')
                    .map { it.trim() }
                    .filter { it == "sms" || it == "email" }
                    .toSortedSet()
                    .joinToString(",")
    val sourceSet =
            (previousSources.orEmpty()
                    .split(',')
                    .map { it.trim() }
                    .filter { it == "sms" || it == "email" } +
                    listOfNotNull(existingSource, "sms"))
                    .toSortedSet()
    val nextSources = sourceSet.joinToString(",")
    val sourcesChanged = previousSources == null || nextSources != previousNormalized
    if (sourcesChanged) {
      db.execSQL(
              "INSERT INTO app_settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
              arrayOf<Any?>(sourcesKey, nextSources),
      )
    }

    val existingFingerprintChanged =
            recordPendingTransactionFingerprint(db, pendingId, existingFingerprint)
    val incomingFingerprintChanged =
            recordPendingTransactionFingerprint(db, pendingId, parsed.fingerprint)
    return rowChanged || sourcesChanged || existingFingerprintChanged || incomingFingerprintChanged
  }

  private fun recordPendingTransactionFingerprint(
          db: SQLiteDatabase,
          pendingId: String,
          fingerprint: String,
  ): Boolean {
    val trimmed = fingerprint.trim()
    if (trimmed.isEmpty()) return false
    val key = pendingTransactionFingerprintKey(trimmed)
    val existing =
            db.rawQuery("SELECT value FROM app_settings WHERE key = ?", arrayOf(key))
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    if (existing == pendingId) return false
    if (!existing.isNullOrBlank()) {
      val hasActiveOwner =
              db.rawQuery(
                              "SELECT 1 FROM $PENDING_TABLE WHERE id = ? AND status IN ('pending', 'dismissed') LIMIT 1",
                              arrayOf(existing),
                      )
                      .use { cursor -> cursor.moveToFirst() }
      // Never overwrite a fingerprint mapping owned by another active or dismissed pending transaction.
      if (hasActiveOwner) return false
    }
    db.execSQL(
            "INSERT INTO app_settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            arrayOf<Any?>(key, pendingId),
    )
    return true
  }

  private fun isDatabaseReady(context: Context, manager: KhisafeDatabaseManager): Boolean {
    return try {
      manager.withDatabase { db ->
        configureSmsDatabase(db)
        SmsDatabaseReadiness.isReady(context, db)
      }
    } catch (_: SQLiteException) {
      false
    }
  }

  private fun deferParsedSms(
      context: Context,
      receivedAt: Long,
      parsed: ParsedBankTransaction,
      sender: String? = null,
  ): Boolean {
      return try {
          when (
              SmsDatabaseReadiness.deferredQueue(context)
                  .enqueue(DeferredSmsTransaction(receivedAt, parsed, sender = sender))
          ) {
              DeferredSmsEnqueueResult.ENQUEUED -> true
              DeferredSmsEnqueueResult.DUPLICATE -> true
              DeferredSmsEnqueueResult.QUEUE_FULL -> {
                  false
              }
              DeferredSmsEnqueueResult.FAILED -> {
                  Log.e(TAG, "Deferred SMS was not saved because secure deferral processing failed")
                  false
              }
          }
      } catch (_error: RuntimeException) {
          Log.e(TAG, "Deferred SMS was not saved because secure deferral processing failed")
          false
      }
  }

  private fun suggestAccountId(
          db: SQLiteDatabase,
          type: String,
          paymentMethod: String?,
          maskedAccount: String?,
          institutionCode: String?,
          matchText: String? = null,
  ): String? {
    val candidates = mutableListOf<SmsAccountCandidate>()
    db.rawQuery(
                    "SELECT id, name, type, is_archived, institution_code, last_four_digits FROM accounts WHERE is_archived = 0",
                    null,
            )
            .use { cursor ->
              while (cursor.moveToNext()) {
                candidates +=
                        SmsAccountCandidate(
                                id = cursor.getString(0),
                                name = cursor.getString(1),
                                type = cursor.getString(2),
                                isArchived = cursor.getInt(3) != 0,
                                institutionCode = cursor.getString(4),
                                lastFourDigits = cursor.getString(5),
                        )
              }
            }
    val defaultAccountId =
            db.rawQuery(
                            "SELECT value FROM app_settings WHERE key = 'default_account_id'",
                            null,
                    )
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    val defaultCreditCardId =
            db.rawQuery(
                            "SELECT value FROM app_settings WHERE key = 'default_credit_card_id'",
                            null,
                    )
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    return SmsAccountMatcher.suggestAccountId(
            accounts = candidates,
            type = type,
            paymentMethod = paymentMethod,
            maskedAccount = maskedAccount,
            institutionCode = institutionCode,
            defaultAccountId = defaultAccountId,
            matchText = matchText,
            defaultCreditCardId = defaultCreditCardId,
    )
  }

  private fun suggestCategoryId(db: SQLiteDatabase, type: String, merchant: String?): String? {
    val kind =
            when (type) {
              "income" -> "income"
              "expense", "refund" -> "expense"
              else -> return null
            }
    if (!merchant.isNullOrBlank()) {
      val matching =
              db.rawQuery(
                              "SELECT category_id FROM transactions WHERE type = ? AND LOWER(merchant) = LOWER(?) AND category_id IS NOT NULL GROUP BY category_id ORDER BY COUNT(*) DESC LIMIT 1",
                              arrayOf(type, merchant),
                      )
                      .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
      if (matching != null) return matching
    }
    return db.rawQuery(
                    "SELECT id FROM categories WHERE kind = ? AND is_archived = 0 ORDER BY sort_order LIMIT 1",
                    arrayOf(kind),
            )
            .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
  }

  private fun suggestCustomSmsCategoryId(
          db: SQLiteDatabase,
          type: String,
          matchText: String,
  ): String? {
    val categoryKind =
            when (type) {
              "income" -> "income"
              "expense", "refund" -> "expense"
              else -> return null
            }
    val enabled =
            db.rawQuery(
                    "SELECT value FROM app_settings WHERE key = ?",
                    arrayOf(CUSTOM_SMS_RULES_SETTING_KEY),
            )
            .use { cursor -> cursor.moveToFirst() && cursor.getString(0) == "1" }
    if (!enabled) return null

    val rules = mutableListOf<CustomSmsRule>()
    db.rawQuery(
            """SELECT r.id, r.keyword, r.match_type, r.category_id, c.kind,
                      r.transaction_type, r.priority, r.is_enabled
               FROM custom_sms_rules r
               JOIN categories c ON c.id = r.category_id
               WHERE r.is_enabled = 1 AND c.is_archived = 0
               ORDER BY r.priority DESC, r.id ASC""",
            null,
            )
            .use { cursor ->
              while (cursor.moveToNext()) {
                rules +=
                CustomSmsRule(
                        id = cursor.getString(0),
                        keyword = cursor.getString(1),
                        matchType = cursor.getString(2),
                        categoryId = cursor.getString(3),
                        categoryKind = cursor.getString(4),
                        transactionType = cursor.getString(5),
                        priority = cursor.getInt(6),
                        isEnabled = cursor.getInt(7) == 1,
                )
              }
            }
    return CustomSmsRuleMatcher.findCategoryId(rules, matchText, type, categoryKind)
  }

  private fun suggestCounterpartyAccountId(
          db: SQLiteDatabase,
          type: String,
          accountId: String?,
          maskedAccount: String?,
          secondaryMaskedAccount: String? = null,
          institutionCode: String? = null,
          matchText: String? = null,
  ): String? {
    if (type == "credit_card_payment") {
      return suggestCreditCardAccountId(db, maskedAccount, institutionCode, matchText)
    }
    if (type == "transfer") {
      val digits = secondaryMaskedAccount?.filter { it.isDigit() }.orEmpty()
      if (digits.length < 2) return null
      val suffix = digits.takeLast(4)
      val candidates = mutableListOf<Pair<String, String>>()
      db.rawQuery(
                      "SELECT id, name FROM accounts WHERE type != 'credit_card' AND is_archived = 0 AND id != ?",
                      arrayOf(accountId.orEmpty()),
              )
              .use { cursor ->
                while (cursor.moveToNext()) candidates += cursor.getString(0) to cursor.getString(1)
              }
      val matches = candidates.filter { (_, name) -> name.filter { it.isDigit() }.endsWith(suffix) }
      return matches.singleOrNull()?.first
    }
    return null
  }

  private fun suggestCreditCardAccountId(
          db: SQLiteDatabase,
          maskedAccount: String?,
          institutionCode: String? = null,
          matchText: String? = null,
  ): String? {
    val cards = mutableListOf<SmsAccountCandidate>()
    db.rawQuery(
                    "SELECT id, name, institution_code, last_four_digits FROM accounts WHERE type = 'credit_card' AND is_archived = 0",
                    null,
            )
            .use { cursor ->
              while (cursor.moveToNext()) {
                cards +=
                        SmsAccountCandidate(
                                id = cursor.getString(0),
                                name = cursor.getString(1),
                                type = "credit_card",
                                isArchived = false,
                                institutionCode = cursor.getString(2),
                                lastFourDigits = cursor.getString(3),
                        )
              }
            }
    val defaultCreditCardId =
            db.rawQuery(
                            "SELECT value FROM app_settings WHERE key = 'default_credit_card_id'",
                            null,
                    )
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    return SmsAccountMatcher.suggestCreditCardAccountId(
            accounts = cards,
            maskedAccount = maskedAccount,
            institutionCode = institutionCode,
            matchText = matchText,
            defaultCreditCardId = defaultCreditCardId,
    )
  }

  private fun suggestRefundLinkedTransactionId(
            db: SQLiteDatabase,
            amountPaise: Long,
            accountId: String?,
            localDate: String,
            localTime: String?,
            merchant: String?,
    ): String? {
    val refundAccountId = accountId?.takeIf { it.isNotBlank() } ?: return null
    val candidates = mutableListOf<SmsRefundExpenseCandidate>()
    db.rawQuery(
                            """SELECT t.id, t.account_id, t.amount_paise,
                                      COALESCE((
                                        SELECT SUM(r.amount_paise)
                                        FROM transactions r
                                        WHERE r.type = 'refund' AND r.linked_transaction_id = t.id
                                      ), 0) AS already_refunded_paise,
                                      t.local_date, t.local_time, t.merchant
                               FROM transactions t
                               WHERE t.type = 'expense'
                                 AND t.account_id = ?
                                 AND t.local_date <= ?
                                 AND t.local_date >= date(?, '-14 days')
                                 AND t.amount_paise - COALESCE((
                                   SELECT SUM(r.amount_paise)
                                   FROM transactions r
                                   WHERE r.type = 'refund' AND r.linked_transaction_id = t.id
                                 ), 0) >= ?
                               ORDER BY t.local_date DESC, t.local_time DESC, t.created_at DESC""",
                            arrayOf(
                                    refundAccountId,
                                    localDate,
                                    localDate,
                                    amountPaise.toString(),
                            ),
                    )
                    .use { cursor ->
                      while (cursor.moveToNext()) {
                        candidates +=
                                SmsRefundExpenseCandidate(
                                        id = cursor.getString(0),
                                        accountId = cursor.getString(1),
                                        amountPaise = cursor.getLong(2),
                                        alreadyRefundedPaise = cursor.getLong(3),
                                        localDate = cursor.getString(4),
                                        localTime = cursor.getString(5),
                                        merchant = cursor.getString(6),
                                )
                      }
                    }
    return SmsRefundMatcher.findUniqueOriginalExpense(
            SmsRefundMatchInput(
                    accountId = refundAccountId,
                    amountPaise = amountPaise,
                    localDate = localDate,
                    localTime = localTime,
                    merchant = merchant,
            ),
            candidates,
    )
  }

  private fun readTransactionCategoryId(db: SQLiteDatabase, transactionId: String): String? =
            db.rawQuery(
                            "SELECT category_id FROM transactions WHERE id = ?",
                            arrayOf(transactionId),
                    )
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }

  private fun insertAutoAddedTransaction(
            db: SQLiteDatabase,
            id: String,
            parsed: ParsedBankTransaction,
            categoryId: String?,
            accountId: String?,
            counterpartyAccountId: String?,
            linkedTransactionId: String?,
            referenceHmac: String?,
    ): Long {
      val timestamp = java.time.Instant.now().toString()
      val values =
              ContentValues().apply {
                put("id", id)
                put("type", parsed.type)
                put("amount_paise", parsed.amountPaise)
                put("category_id", categoryId)
                put("account_id", accountId)
                put("counterparty_account_id", counterpartyAccountId)
                put("payment_method", parsed.paymentMethod)
                put("local_date", parsed.localDate)
                put("local_time", parsed.localTime)
                put(
                        "transaction_datetime",
                        buildTransactionDatetime(parsed.localDate, parsed.localTime),
                )
                put("note", null as String?)
                put(
                        "merchant",
                        BankSmsParser.sanitizeMerchantForPersistence(
                                parsed.merchant,
                                parsed.referenceId,
                                allowVpaMerchant = true,
                        ),
                )
                put("loan_id", null as String?)
                put("linked_transaction_id", linkedTransactionId)
                put("source_fingerprint", parsed.fingerprint)
                put("reference_hmac", referenceHmac)
                put(
                  "dedupe_key",
                  referenceHmac?.let { "ref:$it" } ?: "legacy:${parsed.fingerprint}",
                )
                put("sms_fingerprint", parsed.fingerprint)
                put("sms_reference_hash", parsed.smsReferenceHash)
                put("created_at", timestamp)
                put("updated_at", timestamp)
              }
      return db.insertOrThrow("transactions", null, values)
    }

  private fun hasCommittedAutoAddedEntry(
            context: Context,
            transactionId: String,
            fingerprint: String,
    ): Boolean =
            KhisafeDatabaseManager.get(context).withDatabase { db ->
              configureSmsDatabase(db)
              db.rawQuery(
                              "SELECT 1 FROM transactions t JOIN app_settings s ON s.value = t.id WHERE t.id = ? AND s.key = ?",
                              arrayOf(transactionId, autoAddedFingerprintKey(fingerprint)),
                      )
                      .use { cursor -> cursor.moveToFirst() }
            }

  private fun hasCommittedPendingEntry(
          context: Context,
          pendingId: String,
          fingerprint: String
  ): Boolean =
          KhisafeDatabaseManager.get(context).withDatabase { db ->
      configureSmsDatabase(db)
      db.rawQuery(
                      "SELECT 1 FROM $PENDING_TABLE WHERE id = ? AND fingerprint = ? AND status = 'pending'",
                      arrayOf(pendingId, fingerprint),
              )
              .use { cursor -> cursor.moveToFirst() }
          }

  private fun saveStatus(
          context: Context,
          receivedAt: Long,
          status: String,
          failureReason: String
  ) {
    val manager = KhisafeDatabaseManager.get(context)
    if (!isDatabaseReady(context, manager)) return
    try {
      manager.withExclusiveTransaction { db ->
        configureSmsDatabase(db)
        if (!SmsDatabaseReadiness.isReady(context, db)) {
          return@withExclusiveTransaction
        }
        listOf(
                        "sms_last_received_at" to receivedAt.toString(),
                        "sms_last_processing_status" to status,
                        "sms_last_failure_reason" to failureReason,
                )
                .forEach { (key, value) ->
                  db.execSQL(
                          "INSERT INTO app_settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                          arrayOf<Any?>(key, value),
                  )
                }
      }
    } catch (error: SQLiteException) {
    }
  }

  @Suppress("DEPRECATION")
  private fun notifyTransactionReady(context: Context, notificationId: Int, pendingId: String) {
    try {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        manager.createNotificationChannel(
                NotificationChannel(
                        NOTIFICATION_CHANNEL_ID,
                        "Transaction review",
                        NotificationManager.IMPORTANCE_DEFAULT,
                ),
        )
      }

      val appInfo =
              context.packageManager.getApplicationInfo(
                      context.packageName,
                      android.content.pm.PackageManager.GET_META_DATA
              )

      val scheme = appInfo.metaData?.getString(URL_SCHEME_METADATA) ?: "khisafe"

      val deepLink =
              Uri.parse("$scheme:///pending-transactions")
                      .buildUpon()
                      .appendQueryParameter("id", pendingId)
                      .build()

      val launchIntent =
              Intent(Intent.ACTION_VIEW, deepLink).apply {
                setClassName(context.packageName, "${context.packageName}.MainActivity")
                addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK or
                                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                                Intent.FLAG_ACTIVITY_SINGLE_TOP
                )
              }

      val pendingIntent =
              PendingIntent.getActivity(
                      context,
                      notificationId,
                      launchIntent,
                      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
              )

      val builder =
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(context, NOTIFICATION_CHANNEL_ID)
              } else {
                Notification.Builder(context)
              }
      val publicBuilder =
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(context, NOTIFICATION_CHANNEL_ID)
              } else {
                Notification.Builder(context)
              }
      val notification =
              builder.setSmallIcon(context.applicationInfo.icon)
                      .setContentTitle("Khisafe transaction detected")
                      .setContentText("Open Khisafe to review a detected transaction.")
                      .setVisibility(Notification.VISIBILITY_PRIVATE)
                      .setPublicVersion(
                              publicBuilder
                                      .setSmallIcon(context.applicationInfo.icon)
                                      .setContentTitle("Khisafe")
                                      .setContentText("A transaction is ready to review.")
                                      .setVisibility(Notification.VISIBILITY_PUBLIC)
                                      .build(),
                      )
                      .setAutoCancel(true)
                      .apply { if (pendingIntent != null) setContentIntent(pendingIntent) }
                      .build()
      manager.notify(notificationId, notification)
    } catch (_: SecurityException) {} catch (_: RuntimeException) {}
  }

  @Suppress("DEPRECATION")
  private fun notifyTransactionAdded(
          context: Context,
          notificationId: Int,
          parsed: ParsedBankTransaction,
  ) {
    try {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        manager.createNotificationChannel(
                NotificationChannel(
                        NOTIFICATION_CHANNEL_ID,
                        "Transaction review",
                        NotificationManager.IMPORTANCE_DEFAULT,
                ),
        )
      }
      val appInfo =
              context.packageManager.getApplicationInfo(
                      context.packageName,
                      android.content.pm.PackageManager.GET_META_DATA,
              )
      val scheme = appInfo.metaData?.getString(URL_SCHEME_METADATA) ?: "khisafe"
      val launchIntent =
              Intent(Intent.ACTION_VIEW, Uri.parse("$scheme:///transactions")).apply {
                setClassName(context.packageName, "${context.packageName}.MainActivity")
                addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK or
                                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                                Intent.FLAG_ACTIVITY_SINGLE_TOP,
                )
              }
      val pendingIntent =
              PendingIntent.getActivity(
                      context,
                      notificationId,
                      launchIntent,
                      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
              )
      val amount = "₹${String.format(java.util.Locale.US, "%.2f", parsed.amountPaise / 100.0)}"
      val contextLabel =
              when (parsed.type) {
                "income" -> "income"
                "expense" -> "expense"
                "refund" -> "refund"
                else -> "transaction"
              }
      val builder =
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(context, NOTIFICATION_CHANNEL_ID)
              } else {
                Notification.Builder(context)
              }
      val publicBuilder =
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(context, NOTIFICATION_CHANNEL_ID)
              } else {
                Notification.Builder(context)
              }
      manager.notify(
              notificationId,
              builder.setSmallIcon(context.applicationInfo.icon)
                      .setContentTitle("Transaction Added")
                      .setContentText("$amount $contextLabel added successfully.")
                      .setVisibility(Notification.VISIBILITY_PRIVATE)
                      .setPublicVersion(
                              publicBuilder.setSmallIcon(context.applicationInfo.icon)
                                      .setContentTitle("Khisafe")
                                      .setContentText("A transaction was added successfully.")
                                      .setVisibility(Notification.VISIBILITY_PUBLIC)
                                      .build(),
                      )
                      .setAutoCancel(true)
                      .apply { if (pendingIntent != null) setContentIntent(pendingIntent) }
                      .build(),
      )
    } catch (_: SecurityException) {} catch (_: RuntimeException) {}
  }

  companion object {
    private const val TAG = "KhisafeSmsReceiver"
    private const val PENDING_TABLE = "pending_transactions"
    private const val SMS_SETTING_KEY = "sms_detection_enabled"
    private const val AUTO_ADD_SETTING_KEY = "sms_auto_add_transactions_enabled"
    private const val CUSTOM_SMS_RULES_SETTING_KEY = "custom_sms_rules_enabled"
    private const val NOTIFICATION_CHANNEL_ID = "sms_transaction_review"
    private const val URL_SCHEME_METADATA = "__PACKAGE__.url_scheme"
    private const val AUTO_ADDED_FINGERPRINT_PREFIX = "sms_auto_added_fingerprint:"
    private const val PENDING_TX_SOURCES_PREFIX = "pending_tx_sources:"
    private const val PENDING_TX_FINGERPRINT_PREFIX = "pending_tx_fingerprint:"
    private const val LEDGER_TX_FINGERPRINT_PREFIX = "ledger_tx_fingerprint:"
    private const val CROSS_SOURCE_TIME_TOLERANCE_SECONDS = 120
    private val executor = Executors.newSingleThreadExecutor()

    private fun autoAddedFingerprintKey(fingerprint: String) =
            "$AUTO_ADDED_FINGERPRINT_PREFIX$fingerprint"

    private fun pendingTransactionSourcesKey(pendingId: String) =
            "$PENDING_TX_SOURCES_PREFIX$pendingId"

    private fun pendingTransactionFingerprintKey(fingerprint: String) =
            "$PENDING_TX_FINGERPRINT_PREFIX$fingerprint"

    private fun ledgerTransactionFingerprintKey(fingerprint: String) =
            "$LEDGER_TX_FINGERPRINT_PREFIX$fingerprint"

    internal fun replayDeferredSms(context: Context) {
      val appContext = context.applicationContext
      executor.execute {
        try {
          val receiver = BankSmsReceiver()
          val queue = SmsDatabaseReadiness.deferredQueue(appContext)
          val summary =
                  queue.replay { deferred ->
                    try {
                      val enabled =
                              SmsDatabaseReadiness.isSmsDetectionEnabled(
                                      appContext,
                                      receiver.readSmsDetectionSetting(appContext),
                              )
                      if (!enabled) {
                        DeferredSmsReplayResult.KEEP
                      } else {
                        val result =
                                receiver.processParsedSms(
                                        appContext,
                                        deferred.parsed,
                                        deferred.matchText ?: deferred.parsed.merchant.orEmpty(),
                                        deferred.receivedAt,
                                        deferred.referenceHmac,
                                        deferred.sender.orEmpty(),
                                )
                        when (result.disposition) {
                          SmsProcessingDisposition.INSERTED -> {
                            receiver.saveStatus(
                                    appContext,
                                    deferred.receivedAt,
                                    if (result.autoAdded) "transaction_added:success"
                                    else "pending_entry_saved:success",
                                    "",
                            )
                            DeferredSmsReplayResult.PROCESSED
                          }
                          SmsProcessingDisposition.DUPLICATE -> {
                            receiver.saveStatus(
                                    appContext,
                                    deferred.receivedAt,
                                    "duplicate:success",
                                    "",
                            )
                            DeferredSmsReplayResult.DUPLICATE
                          }
                          SmsProcessingDisposition.NOT_READY -> DeferredSmsReplayResult.NOT_READY
                          SmsProcessingDisposition.DISABLED,
                          SmsProcessingDisposition.PERMISSION_DENIED ->
                                  DeferredSmsReplayResult.KEEP
                          SmsProcessingDisposition.FAILED -> {
                            DeferredSmsReplayResult.KEEP
                          }
                        }
                      }
                    } catch (error: RuntimeException) {
                      DeferredSmsReplayResult.KEEP
                    }
                  }
          if (summary.removeFailures > 0) {
          }
          if (summary.fingerprintFailures > 0) {
            Log.w(
                    "KhisafeSms",
                    "Deferred SMS entries retained because secure reference fingerprinting failed",
            )
          }
          if (summary.persistenceFailures > 0) {
            Log.e(
                    "KhisafeSms",
                    "Deferred SMS entries retained because encrypted persistence failed",
            )
          }
          if (summary.retained > 0) {
          }
        } catch (_error: RuntimeException) {
          Log.e(TAG, "Deferred SMS replay stopped because queue persistence failed")
        }
      }
    }

    internal fun clearDeferredSms(context: Context, onComplete: (Boolean) -> Unit) {
      val appContext = context.applicationContext
      executor.execute {
        val cleared =
                try {
                  SmsDatabaseReadiness.deferredQueue(appContext).clear()
                } catch (_: RuntimeException) {
                  false
                }
        onComplete(cleared)
      }
    }

  }
}

private fun sqliteFailureCode(error: SQLiteException): String {
  val message = error.message.orEmpty().lowercase(java.util.Locale.ROOT)
  return when {
    "SQLiteConstraintException" in error.javaClass.simpleName -> "constraint_violation"
    "SQLiteDatabaseLockedException" in error.javaClass.simpleName -> "database_locked"
    "SQLiteDatabaseCorruptException" in error.javaClass.simpleName -> "database_corrupt"
    "SQLiteDiskIOException" in error.javaClass.simpleName -> "database_io_error"
    "SQLiteFullException" in error.javaClass.simpleName -> "database_full"
    "no such table" in message -> "schema_table_missing"
    "no such column" in message -> "schema_column_missing"
    "constraint" in message -> "constraint_violation"
    "database is locked" in message || "database locked" in message -> "database_locked"
    "readonly" in message -> "database_readonly"
    "disk i/o" in message || "i/o error" in message -> "database_io_error"
    "database or disk is full" in message -> "database_full"
    else ->
            "sqlite_${error.javaClass.simpleName.filter(Char::isLetterOrDigit).lowercase(java.util.Locale.ROOT)}"
  }
}

internal fun buildTransactionDatetime(
    localDate: String,
    localTime: String,
): String {
    val normalizedTime = when {
        localTime.isBlank() -> "00:00:00"
        localTime.length == 5 -> "$localTime:00"
        else -> localTime
    }

    return "${localDate}T${normalizedTime}"
}