package com.paisa.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.database.sqlite.SQLiteDatabase
import android.util.Log
import android.widget.RemoteViews
import com.paisa.app.R
import java.io.File
import java.math.BigDecimal
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

internal fun expoSqliteDatabaseFile(filesDirectory: File, databaseName: String): File =
  File(File(filesDirectory, "SQLite"), databaseName)

class ExpenseWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
    appWidgetIds.forEach { updateWidget(context, manager, it) }
  }

  companion object {
    private const val TAG = "PaisaWidget"
    private const val DATABASE_NAME = "paisa.db"

    fun refreshAll(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val component = ComponentName(context, ExpenseWidgetProvider::class.java)
      manager.getAppWidgetIds(component).forEach { updateWidget(context, manager, it) }
    }

    private fun updateWidget(context: Context, manager: AppWidgetManager, widgetId: Int) {
      val views = RemoteViews(context.packageName, R.layout.expense_widget)
      val addIntent = Intent(
        Intent.ACTION_VIEW,
        Uri.parse("paisa://add"),
      ).setClassName(context, "${context.packageName}.MainActivity").apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      }
      val pendingIntent = PendingIntent.getActivity(
        context,
        widgetId,
        addIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      views.setOnClickPendingIntent(R.id.widget_add, pendingIntent)

      try {
        val totals = readTotals(context)
        if (totals == null) {
          views.setTextViewText(R.id.widget_today_value, "Open app once")
          views.setTextViewText(R.id.widget_month_value, "to set up your ledger")
        } else if (totals.hideAmounts) {
          views.setTextViewText(R.id.widget_today_value, "₹••••")
          views.setTextViewText(R.id.widget_month_value, "₹••••")
        } else {
          views.setTextViewText(R.id.widget_today_value, formatPaise(totals.todayPaise))
          views.setTextViewText(R.id.widget_month_value, formatPaise(totals.monthPaise))
        }
      } catch (error: Exception) {
        Log.e(TAG, "Unable to refresh expense widget from the local database", error)
        views.setTextViewText(R.id.widget_today_value, "Could not load")
        views.setTextViewText(R.id.widget_month_value, "Open app to retry")
      }
      manager.updateAppWidget(widgetId, views)
    }

    private fun readTotals(context: Context): WidgetTotals? {
      val dbFile = expoSqliteDatabaseFile(context.filesDir, DATABASE_NAME)
      if (!dbFile.exists()) return null
      val db = SQLiteDatabase.openDatabase(dbFile.path, null, SQLiteDatabase.OPEN_READONLY)
      try {
          db.rawQuery("PRAGMA busy_timeout=5000", null).use {
              if (it.moveToFirst()) {
                  Log.d(TAG, "Busy timeout: ${it.getInt(0)}")
              }
          }
          val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
          val month = today.substring(0, 7)
          val query = """
              SELECT
                  COALESCE(
                      SUM(
                          CASE
                              WHEN type = 'expense' THEN amount_paise
                              WHEN type = 'refund' THEN -amount_paise
                              ELSE 0
                          END
                      ), 0
                  )
              FROM transactions
              WHERE local_date %s ?
          """.trimIndent()
          val todayPaise = queryTotal(db, query.format("="), today)
          val monthPaise = queryTotal(db, query.format("LIKE"), "$month-%")
          val hidden = db.rawQuery(
              "SELECT value FROM app_settings WHERE key = ?",
              arrayOf("hide_amounts"),
          ).use { cursor ->
              cursor.moveToFirst() && cursor.getString(0) == "1"
          }
          return WidgetTotals(todayPaise, monthPaise, hidden)
      } finally {
          db.close()
      }
    }

    private fun queryTotal(db: SQLiteDatabase, query: String, date: String): Long =
      db.rawQuery(query, arrayOf(date)).use { cursor ->
        if (cursor.moveToFirst()) cursor.getLong(0) else 0L
      }

    private fun formatPaise(paise: Long): String {
      val formatter = NumberFormat.getCurrencyInstance(Locale("en", "IN"))
      formatter.minimumFractionDigits = 2
      formatter.maximumFractionDigits = 2
      return formatter.format(BigDecimal.valueOf(paise, 2))
    }
  }
}

private data class WidgetTotals(
  val todayPaise: Long,
  val monthPaise: Long,
  val hideAmounts: Boolean,
)
