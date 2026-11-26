package __PACKAGE__.widget.module

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import __PACKAGE__.widget.providers.ExpenseWidgetProvider
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class WidgetModule(reactContext: ReactApplicationContext) :
        ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "WidgetModule"

    @ReactMethod
    fun refreshWidget() {
        try {
            val context = reactApplicationContext.applicationContext
            val manager = AppWidgetManager.getInstance(context)

            val component = ComponentName(context, ExpenseWidgetProvider::class.java)

            val widgetIds = manager.getAppWidgetIds(component)

            if (widgetIds.isNotEmpty()) {
                ExpenseWidgetProvider.updateWidgets(context, manager, widgetIds)
            }
        } catch (_: Exception) {
            // Widget refresh runs best-effort after commit; never crash the native bridge.
        }
    }
}
