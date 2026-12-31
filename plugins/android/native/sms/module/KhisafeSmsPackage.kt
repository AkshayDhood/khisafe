package __PACKAGE__.sms.module

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ReactShadowNode
import com.facebook.react.uimanager.ViewManager
import __PACKAGE__.widget.module.WidgetModule
import __PACKAGE__.birthday.BirthdayNotificationModule
import __PACKAGE__.gmail.KhisafeGmailSyncModule
import __PACKAGE__.drive.KhisafeDriveBackupModule

class KhisafeSmsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
          listOf(
                  KhisafeSmsModule(reactContext),
                  WidgetModule(reactContext),
                  KhisafeExportModule(reactContext),
                  BirthdayNotificationModule(reactContext),
                  KhisafeGmailSyncModule(reactContext),
                  KhisafeDriveBackupModule(reactContext),
          )

  override fun createViewManagers(
          reactContext: ReactApplicationContext
  ): List<ViewManager<*, ReactShadowNode<*>>> = emptyList()
}