package com.paisa.app.sms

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
import android.net.Uri
import android.os.Build
import android.provider.Telephony
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

internal fun shouldNotifyForSmsInsert(rowId: Long): Boolean = rowId > 0L

internal fun expoSqliteDatabaseFile(filesDirectory: File, databaseName: String): File =
        File(File(filesDirectory, "SQLite"), databaseName)

internal fun joinSmsMessageParts(parts: Iterable<String>): String =
        parts.joinToString(separator = "")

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
        if (!dbFile.exists()) {
          stage("database_file", false, "database_missing")
          return@execute
        }
        stage("database_file", true)

        val db =
                try {
                  SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READWRITE)
                } catch (_: SQLiteException) {
                  stage("database_open", false, "database_open_failed")
                  return@execute
                }
        stage("database_open", true)
        val enabled =
                try {
                  db.rawQuery(
                                  "SELECT value FROM app_settings WHERE key = ?",
                                  arrayOf(SMS_SETTING_KEY),
                          )
                          .use { cursor -> cursor.moveToFirst() && cursor.getString(0) == "1" }
                } catch (_: SQLiteException) {
                  stage("settings_read", false, "settings_read_failed")
                  return@execute
                } finally {
                  db.close()
                }
        stage("settings_read", true)
        if (!enabled) {
          stage("settings_enabled", false, "detection_disabled")
          return@execute
        }
        stage("settings_enabled", true)

        val body = joinSmsMessageParts(messages.map { it.messageBody.orEmpty() })
        val sender = messages.firstOrNull()?.originatingAddress.orEmpty()
        stage("parser_started", true)
        val parsed =
                try {
                  BankSmsParser.parse(sender, body, receivedAt)
                } catch (_: RuntimeException) {
                  stage("parse", false, "parser_failed")
                  return@execute
                }
        if (parsed == null) {
          stage(
                  "parse",
                  false,
                  if (BankSmsParser.isLoanAlert(body)) "loan_sms_not_imported"
                  else "unsupported_or_non_transaction",
          )
          return@execute
        }
        stage("parsed", true)
        stage("classified", true)
        val today = java.time.LocalDate.now().toString()
        if (parsed.localDate > today) {
          stage("parse", false, "future_transaction_date")
          return@execute
        }

        var insertedRowId = -1L
        var pendingSmsId = ""
        val writeDb =
                try {
                  SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READWRITE)
                } catch (_: SQLiteException) {
                  stage("database_open", false, "database_open_failed")
                  return@execute
                }
        var writeStage = "database_configure"
        var duplicate = false
        try {
          writeDb.rawQuery("PRAGMA busy_timeout=5000", null).use { it.moveToFirst() }
          stage("database_configure", true)
          writeStage = "transaction_begin"
          writeDb.beginTransactionNonExclusive()
          try {
            if (context.checkSelfPermission(Manifest.permission.RECEIVE_SMS) !=
                            PackageManager.PERMISSION_GRANTED
            ) {
              stage("permission_recheck", false, "permission_denied")
              return@execute
            }
            val stillEnabled =
                    writeDb.rawQuery(
                                    "SELECT value FROM app_settings WHERE key = ?",
                                    arrayOf(SMS_SETTING_KEY),
                            )
                            .use { cursor -> cursor.moveToFirst() && cursor.getString(0) == "1" }
            if (!stillEnabled) {
              stage("settings_recheck", false, "detection_disabled")
              return@execute
            }

            writeStage = "account_suggestion"
            val accountId =
                    suggestAccountId(
                            writeDb,
                            parsed.type,
                            parsed.paymentMethod,
                            parsed.maskedAccount
                    )
            writeStage = "category_suggestion"
            val categoryId = suggestCategoryId(writeDb, parsed.type, parsed.merchant)
            writeStage = "counterparty_suggestion"
            val counterpartyAccountId =
                    suggestCounterpartyAccountId(
                            writeDb,
                            parsed.type,
                            accountId,
                            parsed.maskedAccount,
                    )
            pendingSmsId = UUID.randomUUID().toString()
            val values =
                    ContentValues().apply {
                      put("id", pendingSmsId)
                      put("fingerprint", parsed.fingerprint)
                      put("reference_id", parsed.referenceId)
                      put("masked_account", parsed.maskedAccount)
                      put("suggested_type", parsed.type)
                      put("amount_paise", parsed.amountPaise)
                      put("local_date", parsed.localDate)
                      put("local_time", parsed.localTime)
                      put(
                              "transaction_datetime",
                              "${parsed.localDate}T${parsed.localTime?.takeIf { it.isNotBlank() }?.let { time ->
                  if (time.length == 5) "$time:00" else time
                } ?: "00:00:00"}",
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
            writeStage = "pending_insert"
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
            }
            writeStage = "transaction_commit"
            writeDb.setTransactionSuccessful()
          } finally {
            writeDb.endTransaction()
          }
        } catch (error: SQLiteException) {
          stage(writeStage, false, sqliteFailureCode(error))
          return@execute
        } finally {
          writeDb.close()
        }
        var verificationFailure: String? = null
        val committedPendingRow =
                if (shouldNotifyForSmsInsert(insertedRowId)) {
                  try {
                    hasCommittedPendingEntry(dbFile, pendingSmsId, parsed.fingerprint)
                  } catch (error: SQLiteException) {
                    verificationFailure = sqliteFailureCode(error)
                    stage("pending_verification", false, verificationFailure)
                    false
                  }
                } else {
                  false
                }
        if (shouldNotifyForSmsInsert(insertedRowId) && committedPendingRow) {
          stage("pending_entry_saved", true)
          context.sendBroadcast(
                  Intent(PendingSmsChange.ACTION)
                          .setPackage(context.packageName)
                          .putExtra(PendingSmsChange.EXTRA_PENDING_ID, pendingSmsId),
          )
          notifyTransactionReady(context, insertedRowId.toInt(), pendingSmsId)
        } else if (duplicate) {
          stage("duplicate", true)
        } else if (shouldNotifyForSmsInsert(insertedRowId)) {
          if (verificationFailure == null) {
            stage("pending_verification", false, "pending_row_not_found")
          }
        } else {
          stage("pending_entry_saved", false, "database_conflict")
        }
      } catch (_: SecurityException) {
        stage("processing", false, "permission_error")
      } catch (_: SQLiteException) {
        stage("processing", false, "database_error")
      } catch (_: RuntimeException) {
        stage("processing", false, "processing_error")
      } finally {
        saveStatus(context, receivedAt, lastStatus, failureReason)
        try {
          pendingResult.finish()
        } catch (_: RuntimeException) {
          stage("broadcast_finish", false, "receiver_finish_error")
        }
      }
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
    try {
      SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READWRITE).use { db ->
        db.rawQuery("PRAGMA busy_timeout=5000", null).use { it.moveToFirst() }
        db.beginTransactionNonExclusive()
        try {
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
        }
      }
    } catch (error: SQLiteException) {}
  }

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

  private companion object {
    const val TAG = "PaisaSmsReceiver"
    const val DATABASE_NAME = "paisa.db"
    const val PENDING_TABLE = "pending_sms_transactions"
    const val SMS_SETTING_KEY = "sms_detection_enabled"
    const val NOTIFICATION_CHANNEL_ID = "sms_transaction_review"
    const val URL_SCHEME_METADATA = "com.paisa.app.url_scheme"
    val executor = Executors.newSingleThreadExecutor()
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
