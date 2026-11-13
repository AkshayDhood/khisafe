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
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import android.util.Log
import android.net.Uri
import android.os.Build
import android.provider.Telephony
import __PACKAGE__.database.withSqliteBusyRetry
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
)

private fun configureSmsDatabase(db: SQLiteDatabase) {
  db.rawQuery("PRAGMA busy_timeout=$SQLITE_BUSY_TIMEOUT_MS", null).use {
    if (it.moveToFirst()) Unit
  }
  db.execSQL("PRAGMA foreign_keys = ON")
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
        if (success && name == "pending_entry_saved") failureReason = ""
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

        val dbFile = expoSqliteDatabaseFile(context.filesDir, DATABASE_NAME)
        val enabled =
                SmsDatabaseReadiness.isSmsDetectionEnabled(
                        context,
                        readSmsDetectionSetting(dbFile),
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
                  processParsedSms(context, parsed, body)
                } catch (error: RuntimeException) {
                  Log.e(TAG, "SMS transaction processing failed", error)
                  if (deferParsedSms(context, receivedAt, parsed)) {
                    stage("database_deferred", true)
                  } else {
                    stage("database_deferred", false, "deferred_storage_failed")
                  }
                  return@execute
                }
        when (result.disposition) {
          SmsProcessingDisposition.INSERTED -> stage("pending_entry_saved", true)
          SmsProcessingDisposition.DUPLICATE -> stage("duplicate", true)
          SmsProcessingDisposition.NOT_READY -> {
            if (deferParsedSms(context, receivedAt, parsed)) {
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
            if (!deferParsedSms(context, receivedAt, parsed)) {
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
          Log.w(TAG, "Could not save SMS processing status", error)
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
  ): SmsProcessingResult {
    val dbFile = expoSqliteDatabaseFile(context.filesDir, DATABASE_NAME)
    if (!isDatabaseReady(context, dbFile)) {
      return SmsProcessingResult(SmsProcessingDisposition.NOT_READY)
    }

    val writeDb =
            try {
              SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READWRITE)
            } catch (error: SQLiteException) {
              return SmsProcessingResult(
                      SmsProcessingDisposition.FAILED,
                      sqliteFailureCode(error),
              )
            }
    var pendingSmsId = UUID.randomUUID().toString()
    var insertedRowId = -1L
    var duplicate = false
    var transactionOpen = false
    var disposition = SmsProcessingDisposition.FAILED
    var failureReason = "database_error"

    try {
      configureSmsDatabase(writeDb)
      val transactionCompleted =
              withSqliteBusyRetry(canRetry = { !transactionOpen }) {
                insertedRowId = -1L
                duplicate = false
                writeDb.beginTransactionNonExclusive()
                transactionOpen = true
                try {
                  if (context.checkSelfPermission(Manifest.permission.RECEIVE_SMS) !=
                                  PackageManager.PERMISSION_GRANTED
                  ) {
                    disposition = SmsProcessingDisposition.PERMISSION_DENIED
                    return@withSqliteBusyRetry false
                  }
                  if (!SmsDatabaseReadiness.isReady(context, writeDb)) {
                    disposition = SmsProcessingDisposition.NOT_READY
                    return@withSqliteBusyRetry false
                  }
                  val stillEnabled =
                          SmsDatabaseReadiness.isSmsDetectionEnabled(
                                  context,
                                  readSmsDetectionSetting(writeDb),
                          )
                  if (!stillEnabled) {
                    disposition = SmsProcessingDisposition.DISABLED
                    return@withSqliteBusyRetry false
                  }

                  val accountId =
                          suggestAccountId(
                                  writeDb,
                                  parsed.type,
                                  parsed.paymentMethod,
                                  parsed.maskedAccount,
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
                          )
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
                      return@withSqliteBusyRetry false
                    }
                  }
                  writeDb.setTransactionSuccessful()
                  disposition =
                          if (duplicate) SmsProcessingDisposition.DUPLICATE
                          else SmsProcessingDisposition.INSERTED
                  true
                } finally {
                  writeDb.endTransaction()
                  transactionOpen = false
                }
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
      if (!hasCommittedPendingEntry(dbFile, pendingSmsId, parsed.fingerprint)) {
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
        Log.w(TAG, "Could not broadcast SMS transaction change", error)
      }
      notifyTransactionReady(context, insertedRowId.toInt(), pendingSmsId)
      return SmsProcessingResult(SmsProcessingDisposition.INSERTED)
    } catch (error: SQLiteException) {
      return SmsProcessingResult(SmsProcessingDisposition.FAILED, sqliteFailureCode(error))
    } finally {
      writeDb.close()
    }
  }

  private fun readSmsDetectionSetting(dbFile: File): Boolean? {
    if (!dbFile.exists()) return null
    return try {
      SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
        configureSmsDatabase(db)
        readSmsDetectionSetting(db)
      }
    } catch (_: SQLiteException) {
      null
    }
  }

  private fun readSmsDetectionSetting(db: SQLiteDatabase): Boolean =
          db.rawQuery(
                          "SELECT value FROM app_settings WHERE key = ?",
                          arrayOf(SMS_SETTING_KEY),
                  )
                  .use { cursor -> cursor.moveToFirst() && cursor.getString(0) == "1" }

  private fun isDatabaseReady(context: Context, dbFile: File): Boolean {
    if (!dbFile.exists()) return false
    return try {
      SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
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
  ): Boolean {
      return try {
          when (
              SmsDatabaseReadiness.deferredQueue(context)
                  .enqueue(DeferredSmsTransaction(receivedAt, parsed))
          ) {
              DeferredSmsEnqueueResult.ENQUEUED -> true
              DeferredSmsEnqueueResult.DUPLICATE -> true
              DeferredSmsEnqueueResult.QUEUE_FULL -> {
                  Log.w(TAG, "Deferred SMS queue is full; transaction was not queued")
                  false
              }
              DeferredSmsEnqueueResult.FAILED -> {
                  Log.e(TAG, "Could not persist deferred SMS transaction")
                  false
              }
          }
      } catch (error: RuntimeException) {
          Log.e(TAG, "Could not persist deferred SMS transaction", error)
          false
      }
  }

  private fun suggestAccountId(
          db: SQLiteDatabase,
          type: String,
          paymentMethod: String?,
          maskedAccount: String?,
  ): String? {
    if ((type == "expense" || type == "refund") && paymentMethod == "credit_card") {
      return suggestCreditCardAccountId(db, maskedAccount)
    }
    val settingKey =
            if (type == "income") "default_income_account_id" else "default_expense_account_id"
    val configured =
            db.rawQuery(
                            "SELECT value FROM app_settings WHERE key = ?",
                            arrayOf(settingKey),
                    )
                    .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    if (!configured.isNullOrBlank()) {
      val active =
              db.rawQuery(
                              "SELECT id FROM accounts WHERE id = ? AND is_archived = 0 AND type != 'credit_card'",
                              arrayOf(configured),
                      )
                      .use { cursor -> cursor.moveToFirst() }
      if (active) return configured
    }
    return db.rawQuery(
                    "SELECT id FROM accounts WHERE type != 'credit_card' AND is_archived = 0 ORDER BY CASE type WHEN 'bank' THEN 0 ELSE 1 END, created_at LIMIT 1",
                    null,
            )
            .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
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
  ): String? {
    if (type == "credit_card_payment") {
      return suggestCreditCardAccountId(db, maskedAccount)
    }
    if (type == "transfer") {
      return db.rawQuery(
                      "SELECT id FROM accounts WHERE type != 'credit_card' AND is_archived = 0 AND id != ? ORDER BY created_at LIMIT 1",
                      arrayOf(accountId),
              )
              .use { cursor -> if (cursor.moveToFirst()) cursor.getString(0) else null }
    }
    return null
  }

  private fun suggestCreditCardAccountId(db: SQLiteDatabase, maskedAccount: String?): String? {
    val cards = mutableListOf<Pair<String, String>>()
    db.rawQuery(
                    "SELECT id, name FROM accounts WHERE type = 'credit_card' AND is_archived = 0",
                    null,
            )
            .use { cursor ->
              while (cursor.moveToNext()) cards += cursor.getString(0) to cursor.getString(1)
            }
    val digits = maskedAccount?.filter { it.isDigit() }.orEmpty()
    if (digits.length >= 2) {
      val suffix = digits.takeLast(4)
      val matches = cards.filter { (_, name) -> name.filter { it.isDigit() }.endsWith(suffix) }
      if (matches.isNotEmpty()) return matches.singleOrNull()?.first
      return cards.singleOrNull()?.first
    }
    return cards.singleOrNull()?.first
  }

  private fun hasCommittedPendingEntry(
          dbFile: File,
          pendingId: String,
          fingerprint: String
  ): Boolean {
    SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
      configureSmsDatabase(db)
      return db.rawQuery(
                      "SELECT 1 FROM $PENDING_TABLE WHERE id = ? AND fingerprint = ? AND status = 'pending'",
                      arrayOf(pendingId, fingerprint),
              )
              .use { cursor -> cursor.moveToFirst() }
    }
  }

  private fun saveStatus(
          context: Context,
          receivedAt: Long,
          status: String,
          failureReason: String
  ) {
    val dbFile = expoSqliteDatabaseFile(context.filesDir, DATABASE_NAME)
    if (!dbFile.exists()) {
      return
    }
    if (!isDatabaseReady(context, dbFile)) return
    try {
      SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READWRITE).use { db ->
        configureSmsDatabase(db)
        var transactionOpen = false
        withSqliteBusyRetry(canRetry = { !transactionOpen }) {
          transactionOpen = false
          db.beginTransactionNonExclusive()
          transactionOpen = true
          try {
            if (!SmsDatabaseReadiness.isReady(context, db)) {
              return@withSqliteBusyRetry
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
            db.setTransactionSuccessful()
          } finally {
            db.endTransaction()
            transactionOpen = false
          }
        }
      }
    } catch (error: SQLiteException) {
      Log.w(TAG, "Could not save SMS processing status: ${sqliteFailureCode(error)}")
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

      val scheme = appInfo.metaData?.getString(URL_SCHEME_METADATA) ?: "paisa"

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
                      .setContentTitle("Paisa transaction detected")
                      .setContentText("Open Paisa to review a detected bank transaction.")
                      .setVisibility(Notification.VISIBILITY_PRIVATE)
                      .setPublicVersion(
                              publicBuilder
                                      .setSmallIcon(context.applicationInfo.icon)
                                      .setContentTitle("Paisa")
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

  companion object {
    private const val TAG = "PaisaSmsReceiver"
    private const val DATABASE_NAME = "paisa.db"
    private const val PENDING_TABLE = "pending_sms_transactions"
    private const val SMS_SETTING_KEY = "sms_detection_enabled"
    private const val CUSTOM_SMS_RULES_SETTING_KEY = "custom_sms_rules_enabled"
    private const val NOTIFICATION_CHANNEL_ID = "sms_transaction_review"
    private const val URL_SCHEME_METADATA = "__PACKAGE__.url_scheme"
    private val executor = Executors.newSingleThreadExecutor()

    internal fun replayDeferredSms(context: Context) {
      val appContext = context.applicationContext
      executor.execute {
        try {
          val receiver = BankSmsReceiver()
          val queue = SmsDatabaseReadiness.deferredQueue(appContext)
          val dbFile = expoSqliteDatabaseFile(appContext.filesDir, DATABASE_NAME)
          val summary =
                  queue.replay { deferred ->
                    try {
                      val enabled =
                              SmsDatabaseReadiness.isSmsDetectionEnabled(
                                      appContext,
                                      receiver.readSmsDetectionSetting(dbFile),
                              )
                      if (!enabled) {
                        DeferredSmsReplayResult.KEEP
                      } else {
                        val result = receiver.processParsedSms(appContext, deferred.parsed)
                        when (result.disposition) {
                          SmsProcessingDisposition.INSERTED -> {
                            receiver.saveStatus(
                                    appContext,
                                    deferred.receivedAt,
                                    "pending_entry_saved:success",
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
                            Log.w(
                                    TAG,
                                    "Deferred SMS replay failed: ${result.failureReason}",
                            )
                            DeferredSmsReplayResult.KEEP
                          }
                        }
                      }
                    } catch (error: RuntimeException) {
                      Log.e(TAG, "Deferred SMS replay item failed", error)
                      DeferredSmsReplayResult.KEEP
                    }
                  }
          if (summary.removeFailures > 0) {
            Log.w(TAG, "Could not remove ${summary.removeFailures} processed deferred SMS records")
          }
          if (summary.retained > 0) {
            Log.w(TAG, "${summary.retained} deferred SMS records remain pending")
          }
        } catch (error: RuntimeException) {
          Log.e(TAG, "Deferred SMS replay failed", error)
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