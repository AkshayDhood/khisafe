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

  fun suggestCreditCardAccountId(
          accounts: List<SmsAccountCandidate>,
          maskedAccount: String?,
          institutionCode: String? = null,
  ): String? {
    val activeCards = accounts.filter { !it.isArchived && it.type == "credit_card" }
    val normalizedCode = normalizeInstitutionCode(institutionCode)
    val scopedCards =
            if (normalizedCode != null) {
              activeCards.filter { normalizeInstitutionCode(it.institutionCode) == normalizedCode }
            } else {
              activeCards
            }
    val lastFour = normalizeMaskedLastFourDigits(maskedAccount)
    if (lastFour != null) {
      val exactMatches = scopedCards.filter { it.lastFourDigits == lastFour }
      if (exactMatches.isNotEmpty()) {
        return exactMatches.singleOrNull()?.id
      }
      val nameMatches =
              scopedCards.filter {
                it.lastFourDigits.isNullOrBlank() &&
                        it.name.filter { ch -> ch.isDigit() }.endsWith(lastFour)
              }
      return nameMatches.singleOrNull()?.id
    }
    return scopedCards.singleOrNull()?.id
  }

  fun suggestAccountId(
          accounts: List<SmsAccountCandidate>,
          type: String,
          paymentMethod: String?,
          maskedAccount: String?,
          institutionCode: String?,
          defaultAccountId: String?,
  ): String? {
    if ((type == "expense" || type == "refund") && paymentMethod == "credit_card") {
      return suggestCreditCardAccountId(accounts, maskedAccount, institutionCode)
    }
    val eligible =
            accounts.filter {
              !it.isArchived &&
                      it.type != "credit_card" &&
                      isAccountCompatible(it.type, paymentMethod, type)
            }
    val normalizedCode = normalizeInstitutionCode(institutionCode)
    val lastFour = normalizeMaskedLastFourDigits(maskedAccount)

    if (normalizedCode != null) {
      val bankAccounts =
              eligible.filter { normalizeInstitutionCode(it.institutionCode) == normalizedCode }
      if (lastFour != null) {
        return bankAccounts.filter { it.lastFourDigits == lastFour }.singleOrNull()?.id
      }
      return bankAccounts.singleOrNull()?.id
    }

    if (!defaultAccountId.isNullOrBlank()) {
      return eligible.firstOrNull { it.id == defaultAccountId }?.id
    }
    return null
  }
}

internal data class SmsTransferCandidateLeg(
        val id: String,
        val type: String,
        val amountPaise: Long,
        val accountId: String?,
        val paymentMethod: String?,
        val merchant: String?,
        val receivedAtMs: Long?,
        val referenceHash: String?,
)

internal sealed class TransferMatchEvaluation {
  data class Unique(
          val debitPendingSmsId: String,
          val creditPendingSmsId: String,
          val sourceAccountId: String,
          val destinationAccountId: String,
          val amountPaise: Long,
          val utrStatus: String,
  ) : TransferMatchEvaluation()

  object Ambiguous : TransferMatchEvaluation()

  object None : TransferMatchEvaluation()
}

internal object SmsTransferMatcher {
  const val TRANSFER_WINDOW_MS: Long = 30L * 60L * 1000L

  fun isBankMovementLeg(
          type: String,
          accountType: String?,
          paymentMethod: String?,
          merchant: String?,
          hasMatchingUtr: Boolean,
  ): Boolean {
    if (type != "expense" && type != "income") return false
    if (accountType != "bank") return false
    if (paymentMethod == "credit_card") return false
    if (!hasMatchingUtr && !merchant.isNullOrBlank()) return false
    return true
  }

  fun evaluateMatch(
          incoming: SmsTransferCandidateLeg,
          existingPending: List<SmsTransferCandidateLeg>,
          activeAccountTypesById: Map<String, String>,
          alreadyPairedSmsIds: Set<String>,
  ): TransferMatchEvaluation {
    if (incoming.id in alreadyPairedSmsIds) return TransferMatchEvaluation.None
    val incomingAccountId = incoming.accountId ?: return TransferMatchEvaluation.None
    val incomingAccountType = activeAccountTypesById[incomingAccountId] ?: return TransferMatchEvaluation.None
    val incomingReceivedAt = incoming.receivedAtMs ?: return TransferMatchEvaluation.None
    if (incoming.amountPaise <= 0L) return TransferMatchEvaluation.None
    if (incoming.type != "expense" && incoming.type != "income") return TransferMatchEvaluation.None
    if (incomingAccountType != "bank") return TransferMatchEvaluation.None
    if (incoming.paymentMethod == "credit_card") return TransferMatchEvaluation.None

    val matches = mutableListOf<TransferMatchEvaluation.Unique>()
    for (candidate in existingPending) {
      if (candidate.id == incoming.id || candidate.id in alreadyPairedSmsIds) continue
      if (candidate.type == incoming.type) continue
      if (candidate.amountPaise != incoming.amountPaise) continue
      val candidateAccountId = candidate.accountId ?: continue
      if (candidateAccountId == incomingAccountId) continue
      val candidateAccountType = activeAccountTypesById[candidateAccountId] ?: continue
      val candidateReceivedAt = candidate.receivedAtMs ?: continue
      if (kotlin.math.abs(incomingReceivedAt - candidateReceivedAt) > TRANSFER_WINDOW_MS) continue

      val bothHaveHash = !incoming.referenceHash.isNullOrBlank() && !candidate.referenceHash.isNullOrBlank()
      if (bothHaveHash && incoming.referenceHash != candidate.referenceHash) continue

      val hasMatchingUtr = bothHaveHash && incoming.referenceHash == candidate.referenceHash
      if (!isBankMovementLeg(incoming.type, incomingAccountType, incoming.paymentMethod, incoming.merchant, hasMatchingUtr)) continue
      if (!isBankMovementLeg(candidate.type, candidateAccountType, candidate.paymentMethod, candidate.merchant, hasMatchingUtr)) continue

      val debit = if (incoming.type == "expense") incoming else candidate
      val credit = if (incoming.type == "income") incoming else candidate
      matches +=
              TransferMatchEvaluation.Unique(
                      debitPendingSmsId = debit.id,
                      creditPendingSmsId = credit.id,
                      sourceAccountId = debit.accountId!!,
                      destinationAccountId = credit.accountId!!,
                      amountPaise = incoming.amountPaise,
                      utrStatus = if (hasMatchingUtr) "matched" else "unverified",
              )
    }

    return when {
      matches.size == 1 -> matches.single()
      matches.size > 1 -> TransferMatchEvaluation.Ambiguous
      else -> TransferMatchEvaluation.None
    }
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
                  processParsedSms(context, parsed, body, receivedAt)
                } catch (error: RuntimeException) {
                  if (deferParsedSms(context, receivedAt, parsed, body)) {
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
            if (deferParsedSms(context, receivedAt, parsed, body)) {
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
            if (!deferParsedSms(context, receivedAt, parsed, body)) {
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
  ): SmsProcessingResult {
    val manager = KhisafeDatabaseManager.get(context)
    if (!isDatabaseReady(context, manager)) {
      return SmsProcessingResult(SmsProcessingDisposition.NOT_READY)
    }

    var pendingSmsId = UUID.randomUUID().toString()
    var insertedRowId = -1L
    var duplicate = false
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
                  val accountId =
                          suggestAccountId(
                                  writeDb,
                                  parsed.type,
                                  parsed.paymentMethod,
                                  parsed.maskedAccount,
                                  parsed.institutionCode,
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
                          )
                  if (hasProcessedSmsFingerprint(writeDb, parsed.fingerprint)) {
                    duplicate = true
                    disposition = SmsProcessingDisposition.DUPLICATE
                    return@withExclusiveTransaction true
                  }
                  val transferMatch =
                          evaluateTransferCandidate(
                                  writeDb,
                                  SmsTransferCandidateLeg(
                                          id = pendingSmsId,
                                          type = parsed.type,
                                          amountPaise = parsed.amountPaise,
                                          accountId = accountId,
                                          paymentMethod = parsed.paymentMethod,
                                          merchant = parsed.merchant,
                                          receivedAtMs = receivedAt,
                                          referenceHash = parsed.referenceHash,
                                  ),
                          )
                  if (shouldAutoAdd && transferMatch is TransferMatchEvaluation.None) {
                    val linkedTransactionId =
                            if (parsed.type == "refund") {
                              suggestRefundLinkedTransactionId(
                                      writeDb,
                                      parsed.amountPaise,
                                      parsed.localDate,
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
                            parsed.confidence >= AUTO_ADD_MIN_CONFIDENCE &&
                                    canAutoFinalize(
                                            parsed.type,
                                            accountId,
                                            finalCategoryId,
                                            parsed.paymentMethod,
                                            counterpartyAccountId,
                                            linkedTransactionId,
                                    ) &&
                                    (parsed.type != "transfer" ||
                                            (accountId != null &&
                                                    counterpartyAccountId != null &&
                                                    accountId != counterpartyAccountId))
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
                            put("merchant", parsed.merchant)
                            put("payment_method", parsed.paymentMethod)
                            put("confidence", parsed.confidence)
                            put("category_id", categoryId)
                            put("account_id", accountId)
                            put("counterparty_account_id", counterpartyAccountId)
                            put("status", "pending")
                            put("received_at_ms", receivedAt)
                            put("reference_hash", parsed.referenceHash)
                            put("institution_code", parsed.institutionCode)
                            put("created_at", java.time.Instant.now().toString())
                            put("updated_at", java.time.Instant.now().toString())
                          }
                  insertedRowId =
                          writeDb.insertWithOnConflict(
                                  PENDING_TABLE,
                                  null,
                                  values,
                                  SQLiteDatabase.CONFLICT_IGNORE,
                          )
                  if (insertedRowId > 0L && transferMatch is TransferMatchEvaluation.Unique) {
                    val nowTs = java.time.Instant.now().toString()
                    val candidateValues =
                            ContentValues().apply {
                              put("id", UUID.randomUUID().toString())
                              put("debit_pending_sms_id", transferMatch.debitPendingSmsId)
                              put("credit_pending_sms_id", transferMatch.creditPendingSmsId)
                              put("source_account_id", transferMatch.sourceAccountId)
                              put("destination_account_id", transferMatch.destinationAccountId)
                              put("amount_paise", transferMatch.amountPaise)
                              put("utr_status", transferMatch.utrStatus)
                              put("status", "pending")
                              put("created_at", nowTs)
                              put("updated_at", nowTs)
                            }
                    writeDb.insertWithOnConflict(
                            "sms_transfer_candidates",
                            null,
                            candidateValues,
                            SQLiteDatabase.CONFLICT_IGNORE,
                    )
                  }
                  if (insertedRowId == -1L) {
                    duplicate =
                            writeDb.rawQuery(
                                            "SELECT 1 FROM $PENDING_TABLE WHERE fingerprint = ?",
                                            arrayOf(parsed.fingerprint),
                                    )
                                    .use { cursor -> cursor.moveToFirst() }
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
      if (duplicate) return SmsProcessingResult(SmsProcessingDisposition.DUPLICATE)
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
          KhisafeDatabaseManager.get(context).withDatabase { db ->
            configureSmsDatabase(db)
            readSmsDetectionSetting(db)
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

  private fun hasProcessedSmsFingerprint(db: SQLiteDatabase, fingerprint: String): Boolean {
    if (db.rawQuery(
                    "SELECT 1 FROM $PENDING_TABLE WHERE fingerprint = ?",
                    arrayOf(fingerprint),
            )
            .use { cursor -> cursor.moveToFirst() }) {
      return true
    }
    return db.rawQuery(
                    "SELECT 1 FROM app_settings WHERE key = ?",
                    arrayOf(autoAddedFingerprintKey(fingerprint)),
            )
            .use { cursor -> cursor.moveToFirst() }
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
      matchText: String? = null,
  ): Boolean {
      return try {
          when (
              SmsDatabaseReadiness.deferredQueue(context)
                  .enqueue(DeferredSmsTransaction(receivedAt, parsed, matchText))
          ) {
              DeferredSmsEnqueueResult.ENQUEUED -> true
              DeferredSmsEnqueueResult.DUPLICATE -> true
              DeferredSmsEnqueueResult.QUEUE_FULL -> {
                  false
              }
              DeferredSmsEnqueueResult.FAILED -> {
                  false
              }
          }
      } catch (error: RuntimeException) {
          false
      }
  }

  private fun evaluateTransferCandidate(
          db: SQLiteDatabase,
          incoming: SmsTransferCandidateLeg,
  ): TransferMatchEvaluation {
    if (incoming.type != "expense" && incoming.type != "income") return TransferMatchEvaluation.None
    if (incoming.accountId.isNullOrBlank() || incoming.receivedAtMs == null) {
      return TransferMatchEvaluation.None
    }
    val oppositeType = if (incoming.type == "expense") "income" else "expense"
    val minTime = incoming.receivedAtMs - SmsTransferMatcher.TRANSFER_WINDOW_MS
    val maxTime = incoming.receivedAtMs + SmsTransferMatcher.TRANSFER_WINDOW_MS

    val activeAccountTypes = mutableMapOf<String, String>()
    db.rawQuery("SELECT id, type FROM accounts WHERE is_archived = 0", null).use { cursor ->
      while (cursor.moveToNext()) {
        activeAccountTypes[cursor.getString(0)] = cursor.getString(1)
      }
    }

    val alreadyPaired = mutableSetOf<String>()
    db.rawQuery(
                    "SELECT debit_pending_sms_id, credit_pending_sms_id FROM sms_transfer_candidates WHERE status IN ('pending', 'confirmed')",
                    null,
            )
            .use { cursor ->
              while (cursor.moveToNext()) {
                alreadyPaired += cursor.getString(0)
                alreadyPaired += cursor.getString(1)
              }
            }

    val existingPending = mutableListOf<SmsTransferCandidateLeg>()
    db.rawQuery(
                    """SELECT id, suggested_type, amount_paise, account_id, payment_method, merchant, received_at_ms, reference_hash
                       FROM $PENDING_TABLE
                       WHERE status = 'pending'
                         AND suggested_type = ?
                         AND amount_paise = ?
                         AND received_at_ms IS NOT NULL
                         AND received_at_ms BETWEEN ? AND ?""",
                    arrayOf(
                            oppositeType,
                            incoming.amountPaise.toString(),
                            minTime.toString(),
                            maxTime.toString(),
                    ),
            )
            .use { cursor ->
              while (cursor.moveToNext()) {
                existingPending +=
                        SmsTransferCandidateLeg(
                                id = cursor.getString(0),
                                type = cursor.getString(1),
                                amountPaise = cursor.getLong(2),
                                accountId = cursor.getString(3),
                                paymentMethod = cursor.getString(4),
                                merchant = cursor.getString(5),
                                receivedAtMs = if (cursor.isNull(6)) null else cursor.getLong(6),
                                referenceHash = cursor.getString(7),
                        )
              }
            }

    return SmsTransferMatcher.evaluateMatch(
            incoming = incoming,
            existingPending = existingPending,
            activeAccountTypesById = activeAccountTypes,
            alreadyPairedSmsIds = alreadyPaired,
    )
  }

  private fun suggestAccountId(
          db: SQLiteDatabase,
          type: String,
          paymentMethod: String?,
          maskedAccount: String?,
          institutionCode: String?,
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
    return SmsAccountMatcher.suggestAccountId(
            accounts = candidates,
            type = type,
            paymentMethod = paymentMethod,
            maskedAccount = maskedAccount,
            institutionCode = institutionCode,
            defaultAccountId = defaultAccountId,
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
  ): String? {
    if (type == "credit_card_payment") {
      return suggestCreditCardAccountId(db, maskedAccount, institutionCode)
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
  ): String? {
    val digits = maskedAccount?.filter { it.isDigit() }.orEmpty()
    if (digits.length < 2) return null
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
    val normalizedCode = SmsAccountMatcher.normalizeInstitutionCode(institutionCode)
    val scopedCards =
            if (normalizedCode != null) {
              cards.filter { SmsAccountMatcher.normalizeInstitutionCode(it.institutionCode) == normalizedCode }
                      .ifEmpty { cards }
            } else {
              cards
            }
    val suffix = digits.takeLast(4)
    val exactMatches =
            scopedCards.filter { it.lastFourDigits == suffix }.map { it.id to it.name }
    if (exactMatches.isNotEmpty()) {
      return exactMatches.singleOrNull()?.first
    }
    val matches =
            scopedCards
                    .filter { it.lastFourDigits.isNullOrBlank() && it.name.filter { ch -> ch.isDigit() }.endsWith(suffix) }
                    .map { it.id to it.name }
    return matches.singleOrNull()?.first
  }

  private fun suggestRefundLinkedTransactionId(
            db: SQLiteDatabase,
            amountPaise: Long,
            localDate: String,
    ): String? =
            db.rawQuery(
                            """SELECT t.id
                               FROM transactions t
                               WHERE t.type = 'expense'
                                 AND t.amount_paise = ?
                                 AND t.local_date <= ?
                                 AND t.local_date >= date(?, '-14 days')
                                 AND t.amount_paise - COALESCE((
                                   SELECT SUM(r.amount_paise)
                                   FROM transactions r
                                   WHERE r.type = 'refund' AND r.linked_transaction_id = t.id
                                 ), 0) >= ?
                               ORDER BY t.created_at
                               LIMIT 2""",
                            arrayOf(
                                    amountPaise.toString(),
                                    localDate,
                                    localDate,
                                    amountPaise.toString(),
                            ),
                    )
                    .use { cursor ->
                      if (!cursor.moveToFirst()) return@use null
                      val result = cursor.getString(0)
                      if (cursor.moveToNext()) null else result
                    }

  private fun readTransactionCategoryId(db: SQLiteDatabase, transactionId: String): String? =
            db.rawQuery(
                            "SELECT category_id FROM transactions WHERE id = ?",
                            arrayOf(transactionId),
                    )
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }

  private fun canAutoFinalize(
            type: String,
            accountId: String?,
            categoryId: String?,
            paymentMethod: String?,
            counterpartyAccountId: String?,
            linkedTransactionId: String?,
    ): Boolean {
      if (accountId.isNullOrBlank()) return false
      return when (type) {
        "income", "expense" ->
                !categoryId.isNullOrBlank() && !paymentMethod.isNullOrBlank()
        "refund" -> !linkedTransactionId.isNullOrBlank() && !paymentMethod.isNullOrBlank()
        "transfer", "credit_card_payment" -> !counterpartyAccountId.isNullOrBlank()
        else -> false
      }
    }

  private fun insertAutoAddedTransaction(
            db: SQLiteDatabase,
            id: String,
            parsed: ParsedBankTransaction,
            categoryId: String?,
            accountId: String?,
            counterpartyAccountId: String?,
            linkedTransactionId: String?,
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
                put("merchant", parsed.merchant)
                put("loan_id", null as String?)
                put("linked_transaction_id", linkedTransactionId)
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

      val deepLink = Uri.parse("$scheme:///sms-review")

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
                      .setContentText("Open Khisafe to review a detected bank transaction.")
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
    private const val PENDING_TABLE = "pending_sms_transactions"
    private const val SMS_SETTING_KEY = "sms_detection_enabled"
    private const val AUTO_ADD_SETTING_KEY = "sms_auto_add_transactions_enabled"
    private const val CUSTOM_SMS_RULES_SETTING_KEY = "custom_sms_rules_enabled"
    private const val NOTIFICATION_CHANNEL_ID = "sms_transaction_review"
    private const val URL_SCHEME_METADATA = "__PACKAGE__.url_scheme"
    private const val AUTO_ADDED_FINGERPRINT_PREFIX = "sms_auto_added_fingerprint:"
    private const val AUTO_ADD_MIN_CONFIDENCE = 75
    private val executor = Executors.newSingleThreadExecutor()

    private fun autoAddedFingerprintKey(fingerprint: String) =
            "$AUTO_ADDED_FINGERPRINT_PREFIX$fingerprint"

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
          if (summary.retained > 0) {
          }
        } catch (error: RuntimeException) {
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