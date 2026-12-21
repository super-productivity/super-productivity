package com.superproductivity.superproductivity.plugins

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.util.Base64
import android.util.Base64OutputStream
import android.util.Log
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.concurrent.atomic.AtomicBoolean

private const val EXPORT_PLUGIN = "FileExport"
internal const val STAGED_EXPORT_ID = "fileExportId"
private const val DECODE_CHUNK_SIZE = 8192

/** Stage the payload and leave only a small, restorable identifier in the PluginCall. */
internal fun stageFileExport(store: FileExportStore, data: JSObject, encoded: String): String {
    val id = store.stage { output ->
        Base64OutputStream(output, Base64.DEFAULT or Base64.NO_CLOSE, false).use { decoder ->
            for (offset in encoded.indices step DECODE_CHUNK_SIZE) {
                val end = minOf(offset + DECODE_CHUNK_SIZE, encoded.length)
                decoder.write(encoded.substring(offset, end).toByteArray(Charsets.US_ASCII))
            }
        }
    }
    try {
        // Capacitor persists the entire options object twice in Activity state.
        // Filename and MIME type are already in the picker Intent.
        data.keys().asSequence().toList().forEach { data.remove(it) }
        data.put(STAGED_EXPORT_ID, id)
        return id
    } catch (error: Exception) {
        store.remove(id)
        throw error
    }
}

@CapacitorPlugin(name = "FileExport")
class FileExportPlugin : Plugin() {
    private val pending = AtomicBoolean(false)
    // Accessed on the main thread. During staging or copying no picker is pending.
    private var pickerId: String? = null

    @PluginMethod
    fun save(call: PluginCall) {
        val filename = call.getString("filename")
        val mimeType = call.getString("mimeType")
        val encoded = call.getString("base64Data")
        if (filename.isNullOrBlank() || mimeType.isNullOrBlank() || encoded == null) {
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
        val store = FileExportStore(context.cacheDir)
        val id = try {
            store.removeStale()
            stageFileExport(store, call.data, encoded)
        } catch (_: Exception) {
            pending.set(false)
            call.reject("Could not prepare the file")
            return
        }
        bridge.executeOnMainThread {
            pickerId = id
            try {
                startActivityForResult(call, intent, "onSaveResult")
            } catch (_: RuntimeException) {
                pickerId = null
                finishExport(store, id)
                call.reject("The system file picker could not be opened")
            }
        }
    }

    override fun saveInstanceState(): Bundle? = pickerId?.let { id ->
        Bundle().apply { putString(STAGED_EXPORT_ID, id) }
    }

    override fun restoreState(state: Bundle) {
        // Capacitor restores the sanitized PluginCall separately, with a dangling callback id.
        // This marker also survives a second Activity recreation before the picker returns.
        val id = state.getString(STAGED_EXPORT_ID)?.takeIf { FileExportStore.isValidId(it) } ?: return
        pickerId = id
        pending.set(true)
    }

    @ActivityCallback
    private fun onSaveResult(call: PluginCall?, result: ActivityResult) {
        val id = pickerId ?: return
        pickerId = null
        val store = FileExportStore(context.cacheDir)
        // Capacitor may fall back to another plugin's last call when restoring an Activity.
        if (call == null || call.pluginId != EXPORT_PLUGIN || call.methodName != "save" ||
            call.getString(STAGED_EXPORT_ID) != id
        ) {
            finishExport(store, id)
            return
        }
        if (result.resultCode == Activity.RESULT_CANCELED) {
            finishExport(store, id)
            call.resolve(JSObject().put("saved", false))
            return
        }
        val destination = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || destination == null) {
            finishExport(store, id)
            call.reject("No destination was returned")
            return
        }
        bridge.execute {
            val saved = try {
                store.copyTo(id) {
                    context.contentResolver.openOutputStream(destination)
                        ?: throw IllegalStateException("No output stream")
                }
                true
            } catch (_: Exception) {
                false
            } finally {
                finishExport(store, id)
            }
            if (saved) {
                call.resolve(JSObject().put("saved", true))
            } else {
                call.reject("Could not write the file")
            }
        }
    }

    private fun finishExport(store: FileExportStore, id: String) {
        try {
            if (!runCatching { store.remove(id) }.getOrDefault(false)) {
                Log.w(EXPORT_PLUGIN, "Could not delete the staged file export")
            }
        } finally {
            pending.set(false)
        }
    }
}
