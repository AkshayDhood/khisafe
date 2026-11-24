package __PACKAGE__.widget.providers

import __PACKAGE__.R
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews

class KhisafeAddWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
    appWidgetIds.forEach { widgetId ->
      val views = RemoteViews(context.packageName, R.layout.khisafe_add_widget)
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
                      widgetId + ADD_WIDGET_REQUEST_OFFSET,
                      addIntent,
                      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
              )
      views.setOnClickPendingIntent(R.id.khisafe_add_widget_button, pendingIntent)
      manager.updateAppWidget(widgetId, views)
    }
  }

  companion object {
    private const val ADD_WIDGET_REQUEST_OFFSET = 100000
  }
}