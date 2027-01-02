package com.superproductivity.superproductivity.widget

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.UUID

/**
 * Device-local reminder Done intents. Peek leaves them queued until the WebView
 * durably applies or skips each event and acknowledges its native ID.
 */
object ReminderDoneQueue {
    private const val TAG = "ReminderDoneQueue"
    private const val PREFS_NAME = "SuperProductivityReminderDone"
    private const val KEY_DONE_TASKS = "DONE_TASK_IDS"

    private fun getPrefs(context: Context): SharedPreferences {
        return context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    @Synchronized
    fun enqueue(context: Context, taskId: String): Boolean {
        val prefs = getPrefs(context)
        val previous = prefs.getString(KEY_DONE_TASKS, null)
        val queue = readQueue(previous) ?: return false
        migrateLegacyEntries(queue)
        queue.put(newEvent(taskId))
        return commit(prefs, previous, queue.toString())
    }

    @Synchronized
    fun peek(context: Context): String? {
        val prefs = getPrefs(context)
        val previous = prefs.getString(KEY_DONE_TASKS, null) ?: return null
        val queue = readQueue(previous) ?: return null
        if (queue.length() == 0) return null
        if (!migrateLegacyEntries(queue)) return previous

        val migrated = queue.toString()
        return if (commit(prefs, previous, migrated)) migrated else null
    }

    /** Destructive read for hosted JS that only understands task ID strings. */
    @Synchronized
    fun getAndClear(context: Context): String? {
        val prefs = getPrefs(context)
        val previous = prefs.getString(KEY_DONE_TASKS, null) ?: return null
        val queue = readQueue(previous) ?: return null
        val taskIds = JSONArray()
        for (index in 0 until queue.length()) {
            val entry = queue.opt(index)
            val taskId = when (entry) {
                is String -> entry
                is JSONObject -> entry.opt("taskId") as? String ?: return null
                else -> return null
            }
            taskIds.put(taskId)
        }
        return if (commit(prefs, previous, null)) taskIds.toString() else null
    }

    @Synchronized
    fun acknowledge(context: Context, id: String): Boolean {
        val prefs = getPrefs(context)
        val previous = prefs.getString(KEY_DONE_TASKS, null) ?: return false
        val queue = readQueue(previous) ?: return false
        for (index in 0 until queue.length()) {
            if (queue.optJSONObject(index)?.opt("id") == id) {
                queue.remove(index)
                return commit(prefs, previous, queue.takeIf { it.length() > 0 }?.toString())
            }
        }
        return false
    }

    private fun newEvent(taskId: String): JSONObject {
        val random = UUID.randomUUID()
        // RFC 9562 UUIDv7: 48-bit Unix milliseconds, version 7, and 12 random bits.
        val highBits = (System.currentTimeMillis() shl 16) or 0x7000L or
            (random.mostSignificantBits and 0x0fffL)
        // UUID.randomUUID() already supplies the RFC variant and 62 random bits here.
        val id = UUID(highBits, random.leastSignificantBits).toString()
        return JSONObject().put("id", id).put("taskId", taskId)
    }

    private fun readQueue(data: String?): JSONArray? = try {
        JSONArray(data ?: "[]")
    } catch (e: JSONException) {
        Log.w(TAG, "Could not read reminder Done queue")
        null
    }

    private fun migrateLegacyEntries(queue: JSONArray): Boolean {
        var migrated = false
        for (index in 0 until queue.length()) {
            val taskId = queue.opt(index)
            if (taskId is String) {
                queue.put(index, newEvent(taskId))
                migrated = true
            }
        }
        return migrated
    }

    private fun commit(prefs: SharedPreferences, previous: String?, updated: String?): Boolean {
        if (prefs.edit().putString(KEY_DONE_TASKS, updated).commit()) return true

        // SharedPreferences updates its in-memory cache before the disk write.
        // Restore it so a failed write can't expose new IDs or drop a pending event.
        prefs.edit().putString(KEY_DONE_TASKS, previous).commit()
        Log.w(TAG, "Could not persist reminder Done queue")
        return false
    }
}
