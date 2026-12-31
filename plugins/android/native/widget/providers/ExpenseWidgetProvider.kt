package __PACKAGE__.widget.providers

import __PACKAGE__.R
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews
import __PACKAGE__.database.KhisafeDatabaseManager
import __PACKAGE__.sms.receiver.SmsDatabaseReadiness
import net.zetetic.database.sqlcipher.SQLiteDatabase
import java.math.RoundingMode
import java.text.DecimalFormat
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class ExpenseWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
    updateWidgets(context, manager, appWidgetIds)
  }

  companion object {
    private const val TAG = "KhisafeWidget"

    fun refreshAll(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val component = ComponentName(context, ExpenseWidgetProvider::class.java)
      updateWidgets(context, manager, manager.getAppWidgetIds(component))
    }

    fun updateWidgets(context: Context, manager: AppWidgetManager, widgetIds: IntArray) {
      if (widgetIds.isEmpty()) return
      val totalsResult =
              try {
                Result.success(readTotals(context))
              } catch (error: Exception) {
                Result.failure(error)
              }
      for (widgetId in widgetIds) {
        updateWidget(context, manager, widgetId, totalsResult)
      }
    }

    private fun updateWidget(
            context: Context,
            manager: AppWidgetManager,
            widgetId: Int,
            totalsResult: Result<WidgetTotals?>,
    ) {
      val views = RemoteViews(context.packageName, R.layout.expense_widget)
      val addIntent =
              Intent(
                              Intent.ACTION_VIEW,
                              Uri.parse("__WIDGET_SCHEME__://add"),
                      )
                      .setClassName(context, "${context.packageName}.MainActivity")
                      .apply {
                        addFlags(
                                Intent.FLAG_ACTIVITY_NEW_TASK or
                                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                                        Intent.FLAG_ACTIVITY_SINGLE_TOP
                        )
                      }
      val pendingIntent =
              PendingIntent.getActivity(
                      context,
                      widgetId,
                      addIntent,
                      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
              )
      views.setOnClickPendingIntent(R.id.widget_add, pendingIntent)

      totalsResult
              .onSuccess { totals ->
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
              }
              .onFailure {
                views.setTextViewText(R.id.widget_today_value, "Could not load")
                views.setTextViewText(R.id.widget_month_value, "Open app to retry")
              }
      manager.updateAppWidget(widgetId, views)
    }

    private fun readTotals(context: Context): WidgetTotals? =
            KhisafeDatabaseManager.get(context).withDatabase { db ->
        if (!SmsDatabaseReadiness.isReady(context, db)) return@withDatabase null
        val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val monthStart = "${today.substring(0, 7)}-01"
        val query =
                """
          SELECT
            COALESCE(SUM(CASE WHEN local_date = ? THEN
              CASE WHEN type = 'expense' THEN amount_paise WHEN type = 'refund' THEN -amount_paise ELSE 0 END
            ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_paise WHEN type = 'refund' THEN -amount_paise ELSE 0 END), 0)
          FROM transactions
          WHERE local_date >= ? AND local_date <= ?
        """.trimIndent()
        var todayPaise = 0L
        var monthPaise = 0L
        db.rawQuery(query, arrayOf(today, monthStart, today)).use { cursor ->
          if (cursor.moveToFirst()) {
            todayPaise = cursor.getLong(0)
            monthPaise = cursor.getLong(1)
          }
        }
        val hidden =
                db.rawQuery(
                                """
          SELECT CASE WHEN
            EXISTS(SELECT 1 FROM app_settings WHERE key = 'hide_amounts' AND value = '1')
          THEN 1 ELSE 0 END
          """.trimIndent(),
                                null,
                        )
                        .use { cursor -> cursor.moveToFirst() && cursor.getString(0) == "1" }
        WidgetTotals(todayPaise, monthPaise, hidden)
      }

    private fun formatPaise(paise: Long): String {
      val rupees = Math.floorDiv(paise, 100L)
      val decimalFormat = DecimalFormat("0.##").apply { roundingMode = RoundingMode.DOWN }

      return when {
        rupees >= 10000000 -> "₹${decimalFormat.format(rupees / 10000000.0)} Cr"
        rupees >= 100000 -> "₹${decimalFormat.format(rupees / 100000.0)} L"
        else ->
                NumberFormat.getCurrencyInstance(Locale("en", "IN"))
                        .apply {
                          minimumFractionDigits = 0
                          maximumFractionDigits = 0
                        }
                        .format(rupees)
      }
    }
  }
}

private data class WidgetTotals(
        val todayPaise: Long,
        val monthPaise: Long,
        val hideAmounts: Boolean,
)
