package __PACKAGE__.sms.module

import android.app.Activity
import android.content.Intent
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.nio.charset.StandardCharsets

class KhisafeExportModule(private val context: ReactApplicationContext) :
        ReactContextBaseJavaModule(context) {
  private var pending: Pair<Promise, String>? = null

  private val listener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != REQUEST_CREATE_DOCUMENT) return
      val request = synchronized(this@KhisafeExportModule) {
        val current = pending
        pending = null
        current
      } ?: return
      if (resultCode != Activity.RESULT_OK) {
        request.first.resolve(false)
        return
      }
      val uri = data?.data
      if (uri == null) {
        request.first.reject("EXPORT_NO_DOCUMENT", "No destination was returned by the document picker")
        return
      }
      Thread {
        try {
          val stream = context.contentResolver.openOutputStream(uri, "wt")
                  ?: throw IllegalStateException("Could not open the selected document")
          stream.use { it.write(request.second.toByteArray(StandardCharsets.UTF_8)) }
          request.first.resolve(true)
        } catch (error: Exception) {
          request.first.reject("EXPORT_WRITE_FAILED", "Could not write the selected document", error)
        }
      }.start()
    }
  }

  init {
    context.addActivityEventListener(listener)
  }

  override fun getName(): String = "KhisafeExportModule"

  @ReactMethod
  fun saveDocument(filename: String, mimeType: String, content: String, promise: Promise) {
    synchronized(this) {
      if (pending != null) {
        promise.reject("EXPORT_IN_PROGRESS", "An export is already in progress")
        return
      }
      pending = Pair(promise, content)
    }
    context.runOnUiQueueThread {
      if (synchronized(this) { pending == null }) return@runOnUiQueueThread
      val activity = context.currentActivity
      if (activity == null) {
        synchronized(this) { pending = null }
        promise.reject("EXPORT_NO_ACTIVITY", "The document picker is unavailable")
        return@runOnUiQueueThread
      }
      try {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = mimeType
          putExtra(Intent.EXTRA_TITLE, filename)
        }
        activity.startActivityForResult(intent, REQUEST_CREATE_DOCUMENT)
      } catch (error: Exception) {
        synchronized(this) { pending = null }
        promise.reject("EXPORT_PICKER_FAILED", "Could not open the document picker", error)
      }
    }
  }

  override fun invalidate() {
    context.removeActivityEventListener(listener)
    val request = synchronized(this) {
      val current = pending
      pending = null
      current
    }
    request?.first?.reject("EXPORT_INTERRUPTED", "Export was interrupted")
    super.invalidate()
  }

  companion object {
    private const val REQUEST_CREATE_DOCUMENT = 7102
  }
}