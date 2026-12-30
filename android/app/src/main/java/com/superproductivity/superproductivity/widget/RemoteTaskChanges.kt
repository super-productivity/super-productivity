package com.superproductivity.superproductivity.widget

import android.content.Context
import android.util.Log
import org.json.JSONException
import org.json.JSONObject
import java.util.Calendar

/** When a task is due: a day, a time, or (both null) not at all. */
data class RemoteDue(val day: String? = null, val timeMs: Long? = null)

/**
 * What other devices did to one task since the app last synced. Null fields are
 * unchanged.
 *
 * @param seq server sequence number of the latest op counted in here
 * @param isGone deleted or archived
 * @param parentId empty when the task is known not to be a subtask
 * @param carriedTitle from the copy of the task that an op about something else
 *   carries. The sender may not have had a rename the snapshot already has, so this
 *   only names a task the snapshot lacks.
 * @param carriedProjectId the same for the project
 */
data class RemoteTaskChange(
    val seq: Long,
    val isGone: Boolean = false,
    val isDone: Boolean? = null,
    val due: RemoteDue? = null,
    val title: String? = null,
    val projectId: String? = null,
    val parentId: String? = null,
    val carriedTitle: String? = null,
    val carriedProjectId: String? = null,
)

/**
 * The changes the background worker found on the server but the app has not
 * applied, by task id. Display only: the widget lays them over the snapshot
 * ([WidgetData.parse]) and nothing ever syncs or writes them into app state.
 *
 * [syncedSeq] is the app's own cursor, which it writes into every snapshot: the
 * state in that snapshot contains all ops up to it, so only later ops matter.
 */
data class RemoteTaskChanges(
    val syncedSeq: Long,
    val byTaskId: Map<String, RemoteTaskChange> = emptyMap(),
)

/** The day a list describes, as the snapshot states it; see [WidgetData.parse]. */
internal data class WidgetDayWindow(val dayStr: String, val startMs: Long, val endMs: Long) {
    // A time wins over a day, like in the app (ARCHITECTURE-DECISIONS.md Decision #1)
    fun contains(due: RemoteDue): Boolean =
        if (due.timeMs != null) due.timeMs in startMs until endMs else due.day == dayStr

    fun isAfter(due: RemoteDue): Boolean =
        if (due.timeMs != null) due.timeMs < startMs else due.day != null && due.day < dayStr

    companion object {
        /** From a snapshot's or `nextDays` entry's own stamp; null without a usable one. */
        fun of(day: JSONObject): WidgetDayWindow? {
            val dayStr = day.optString("dayStr", "")
            val endMs = day.optLong("validUntil", 0L)
            if (dayStr.isEmpty() || endMs <= 0L) return null
            // The app starts and ends a day the same time after midnight. Not simply
            // 24 h before the end: the clocks may change on that day.
            val midnightMs = WidgetData.dayStrToMs(dayStr) ?: return null
            val nextMidnightMs = Calendar.getInstance().run {
                timeInMillis = midnightMs
                add(Calendar.DAY_OF_MONTH, 1)
                timeInMillis
            }
            return WidgetDayWindow(dayStr, midnightMs + (endMs - nextMidnightMs), endMs)
        }
    }
}

/**
 * Keeps [RemoteTaskChanges] between worker runs. Written by SyncReminderWorker in
 * the same step as its server cursor; cleared when that cursor starts over.
 */
object RemoteTaskChangeStore {
    private const val TAG = "RemoteTaskChanges"
    private const val PREFS_NAME = "SuperProductivityWidgetRemote"
    private const val KEY_CHANGES = "CHANGES"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun get(context: Context): Map<String, RemoteTaskChange> =
        prefs(context).getString(KEY_CHANGES, null)?.let(::decode) ?: emptyMap()

    fun save(context: Context, changes: Map<String, RemoteTaskChange>) {
        prefs(context).edit().putString(KEY_CHANGES, encode(changes)).commit()
    }

    fun clear(context: Context) {
        prefs(context).edit().clear().commit()
    }

    internal fun encode(changes: Map<String, RemoteTaskChange>): String {
        val root = JSONObject()
        for ((id, change) in changes) {
            root.put(id, JSONObject().apply {
                put("seq", change.seq)
                if (change.isGone) put("isGone", true)
                change.isDone?.let { put("isDone", it) }
                change.due?.let { due ->
                    put("due", JSONObject().apply {
                        due.day?.let { put("day", it) }
                        due.timeMs?.let { put("timeMs", it) }
                    })
                }
                change.title?.let { put("title", it) }
                change.projectId?.let { put("projectId", it) }
                change.parentId?.let { put("parentId", it) }
                change.carriedTitle?.let { put("carriedTitle", it) }
                change.carriedProjectId?.let { put("carriedProjectId", it) }
            })
        }
        return root.toString()
    }

    internal fun decode(json: String): Map<String, RemoteTaskChange> = try {
        val root = JSONObject(json)
        root.keys().asSequence().associateWith { id ->
            val o = root.getJSONObject(id)
            fun text(key: String) = if (o.has(key)) o.getString(key) else null
            RemoteTaskChange(
                seq = o.getLong("seq"),
                isGone = o.optBoolean("isGone", false),
                isDone = if (o.has("isDone")) o.getBoolean("isDone") else null,
                due = o.optJSONObject("due")?.let { due ->
                    RemoteDue(
                        day = if (due.has("day")) due.getString("day") else null,
                        timeMs = if (due.has("timeMs")) due.getLong("timeMs") else null,
                    )
                },
                title = text("title"),
                projectId = text("projectId"),
                parentId = text("parentId"),
                carriedTitle = text("carriedTitle"),
                carriedProjectId = text("carriedProjectId"),
            )
        }
    } catch (e: JSONException) {
        Log.w(TAG, "Stored remote changes unreadable, starting empty")
        emptyMap()
    }
}
