package com.paisa.app.sms

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ReactShadowNode
import com.facebook.react.uimanager.ViewManager
import com.paisa.app.widget.WidgetModule

class PaisaSmsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
          listOf(PaisaSmsModule(reactContext), WidgetModule(reactContext))

  override fun createViewManagers(
          reactContext: ReactApplicationContext
  ): List<ViewManager<*, ReactShadowNode<*>>> = emptyList()
}
