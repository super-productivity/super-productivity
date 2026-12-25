package com.superproductivity.superproductivity.plugins

import android.app.AlertDialog
import android.content.Context
import android.view.inputmethod.InputMethodManager
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray

@CapacitorPlugin(name = "NativeTagPicker")
class NativeTagPickerPlugin : Plugin() {

    private data class TagOption(val id: String, val label: String)

    @PluginMethod
    fun show(call: PluginCall) {
        val title = call.getString("title") ?: run {
            call.reject("title is required")
            return
        }
        val applyText = call.getString("applyText") ?: run {
            call.reject("applyText is required")
            return
        }
        val cancelText = call.getString("cancelText") ?: run {
            call.reject("cancelText is required")
            return
        }
        val tags = parseTags(call.getArray("tags")) ?: run {
            call.reject("tags are required")
            return
        }
        val selectedIds = readIds(call.getArray("selectedTagIds"))

        activity.runOnUiThread {
            if (activity.isFinishing || activity.isDestroyed) {
                call.reject("Activity is not available")
                return@runOnUiThread
            }
            try {
                hideKeyboard()
                var isResolved = false
                val resolve = { selection: Collection<String>? ->
                    if (!isResolved) {
                        isResolved = true
                        val result = JSObject()
                        result.put(
                            "selectedTagIds",
                            selection?.let { JSONArray(it.toList()) } ?: org.json.JSONObject.NULL,
                        )
                        call.resolve(result)
                    }
                }
                AlertDialog.Builder(activity)
                    .setTitle(title)
                    .setMultiChoiceItems(
                        tags.map { it.label }.toTypedArray(),
                        BooleanArray(tags.size) { tags[it].id in selectedIds },
                    ) { _, index, isChecked ->
                        val id = tags[index].id
                        if (isChecked) selectedIds.add(id) else selectedIds.remove(id)
                    }
                    .setNegativeButton(cancelText) { _, _ -> resolve(null) }
                    .setPositiveButton(applyText) { _, _ -> resolve(selectedIds) }
                    .setOnCancelListener { resolve(null) }
                    .setOnDismissListener { resolve(null) }
                    .show()
            } catch (error: Exception) {
                call.reject("Failed to show native tag picker", error)
            }
        }
    }

    private fun parseTags(tags: JSArray?): List<TagOption>? {
        if (tags == null) return null
        val seen = mutableSetOf<String>()
        return (0 until tags.length()).mapNotNull { index ->
            val tag = tags.optJSONObject(index) ?: return@mapNotNull null
            val id = tag.optString("id").takeIf { it.isNotBlank() && it != "null" }
                ?: return@mapNotNull null
            val label = tag.optString("label").takeIf { it.isNotBlank() }
                ?: return@mapNotNull null
            if (!seen.add(id)) return@mapNotNull null
            TagOption(id, label)
        }
    }

    private fun readIds(ids: JSArray?): LinkedHashSet<String> {
        val result = linkedSetOf<String>()
        if (ids != null) {
            for (index in 0 until ids.length()) {
                ids.optString(index).takeIf { it.isNotBlank() && it != "null" }?.let(result::add)
            }
        }
        return result
    }

    private fun hideKeyboard() {
        val inputMethodManager =
            activity.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        val windowToken = bridge?.webView?.windowToken ?: activity.currentFocus?.windowToken
        if (inputMethodManager != null && windowToken != null) {
            inputMethodManager.hideSoftInputFromWindow(windowToken, 0)
        }
    }
}