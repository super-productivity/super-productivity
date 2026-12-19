package com.superproductivity.superproductivity.plugins

import android.app.Activity
import android.content.Intent
import android.util.Base64
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.concurrent.atomic.AtomicBoolean

@CapacitorPlugin(name = "FileExport")
class FileExportPlugin : Plugin() {
    private val pending = AtomicBoolean(false)

    @PluginMethod
    fun save(call: PluginCall) {
        val filename = call.getString("filename")
        val mimeType = call.getString("mimeType")
        if (filename.isNullOrBlank() || mimeType.isNullOrBlank() || call.getString("base64Data") == null) {
            call.reject("A file name, MIME type and data are required")
            return
        }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, filename)
        }
        if (!pending.compareAndSet(false, true)) {
            call.reject("A file export is already in progress")
            return
        }
        bridge.executeOnMainThread {
            try {
                startActivityForResult(call, intent, "onSaveResult")
            } catch (_: RuntimeException) {
                pending.set(false)
                call.reject("The system file picker could not be opened")
            }
        }
    }

    @ActivityCallback
    private fun onSaveResult(call: PluginCall?, result: ActivityResult) {
        if (call == null || result.resultCode == Activity.RESULT_CANCELED) {
            pending.set(false)
            call?.resolve(JSObject().put("saved", false))
            return
        }
        val destination = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || destination == null) {
            pending.set(false)
            call.reject("No destination was returned")
            return
        }
        bridge.execute {
            try {
                val bytes = Base64.decode(call.getString("base64Data"), Base64.DEFAULT)
                val stream = context.contentResolver.openOutputStream(destination)
                    ?: throw IllegalStateException("No output stream")
                stream.use { it.write(bytes) }
                call.resolve(JSObject().put("saved", true))
            } catch (_: Exception) {
                call.reject("Could not write the file")
            } finally {
                pending.set(false)
            }
        }
    }
}
