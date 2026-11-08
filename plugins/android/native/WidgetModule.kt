package com.paisa.app.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class WidgetModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "WidgetModule"

    @ReactMethod
    fun refreshWidget() {
        val context = reactApplicationContext.applicationContext
        val manager = AppWidgetManager.getInstance(context)

        val component = ComponentName(
            context,
            ExpenseWidgetProvider::class.java
        )

        val widgetIds = manager.getAppWidgetIds(component)

        if (widgetIds.isNotEmpty()) {
            ExpenseWidgetProvider.updateWidgets(
                context,
                manager,
                widgetIds
            )
        }
    }
}