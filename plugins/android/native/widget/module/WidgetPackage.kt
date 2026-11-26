package __PACKAGE__.widget.module

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ReactShadowNode
import com.facebook.react.uimanager.ViewManager

class WidgetPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
          listOf(WidgetModule(reactContext))

  override fun createViewManagers(
          reactContext: ReactApplicationContext
  ): List<ViewManager<*, ReactShadowNode<*>>> = emptyList()
}
