package com.superproductivity.superproductivity.service

import android.util.Log
import com.superproductivity.superproductivity.crypto.OpPayloadDecryptor
import com.superproductivity.superproductivity.widget.RemoteTaskChange
import com.superproductivity.superproductivity.widget.RemoteTaskChanges
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.math.abs

/**
 * SuperSync implementation of BackgroundSyncProvider.
 * Fetches operations from the SuperSync server and parses them
 * for reminder-relevant changes (scheduled, unscheduled, done, deleted, archived).
 *
 * IMPORTANT: The op-log system returns empty entityChanges for task actions
 * (only time-tracking ops populate it — see operation-capture.service.ts), so
 * reminder data comes from actionPayload. This provider matches on actionType
 * to know each payload's shape; an action type missing here means reminders it
 * sets on another device only reach this phone once the app is opened.
 *
 * SuperSync encrypts op payloads end-to-end (mandatory since #8670), so the
 * payload arrives as a base64 string, not JSON. [payloadDecryptor] makes those
 * readable; without one (no E2EE password mirrored yet, e.g. old JS bundle)
 * only the plaintext envelope fields (actionType/opType/entityId) are usable —
 * cancels still work, schedules are skipped. The parameter has no default on
 * purpose: passing null silently degrades to that envelope-only mode, so every
 * construction site must make it an explicit decision (use
 * [buildPayloadDecryptor]).
 */
class SuperSyncBackgroundProvider(
    private val payloadDecryptor: OpPayloadDecryptor?,
) : BackgroundSyncProvider {

    companion object {
        private const val TAG = "SuperSyncBgProvider"

        // Full NgRx action type strings for reminder-relevant actions.
        // Defined in: src/app/op-log/core/action-types.enum.ts
        // The SuperSync server returns these full strings (not compact codes).
        // If the frontend action types change, these must be updated to match.
        private const val ACTION_DISMISS_REMINDER = "[Task Shared] dismissReminderOnly"
        private const val ACTION_MOVE_TO_ARCHIVE = "[Task Shared] moveToArchive"
        private const val ACTION_CLEAR_DEADLINE_REMINDER = "[Task Shared] clearDeadlineReminder"
        private const val ACTION_DELETE_TASK = "[Task Shared] deleteTask"
        private const val ACTION_UNSCHEDULE = "[Task Shared] unscheduleTask"
        private const val ACTION_REMOVE_DEADLINE = "[Task Shared] removeDeadline"

        // Actions that carry scheduling data in actionPayload (not entityChanges).
        // The op-log returns empty entityChanges for these — the actual changes
        // (remindAt, deadlineRemindAt) are only in actionPayload.
        private const val ACTION_SCHEDULE_WITH_TIME = "[Task Shared] scheduleTaskWithTime"
        private const val ACTION_RESCHEDULE_WITH_TIME = "[Task Shared] reScheduleTaskWithTime"
        private const val ACTION_SET_DEADLINE = "[Task Shared] setDeadline"

        // Actions whose payload carries task fields (remindAt, isDone, ...) as a
        // patch or snapshot. See [extractTaskPatches] for each payload shape.
        private const val ACTION_ADD_TASK = "[Task Shared] addTask"
        private const val ACTION_UPDATE_TASK = "[Task Shared] updateTask"
        private const val ACTION_UPDATE_TASKS = "[Task Shared] updateTasks"
        private const val ACTION_APPLY_SHORT_SYNTAX = "[Task Shared] applyShortSyntax"
        // Synthetic conflict-resolution op: toLwwUpdateActionType('TASK') in packages/sync-core
        private const val ACTION_TASK_LWW_UPDATE = "[TASK] LWW Update"

        private val httpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .callTimeout(60, TimeUnit.SECONDS)
            .build()

        /** Tight-timeout client for BroadcastReceiver checks that must complete within goAsync()'s ~10s window. */
        private val quickHttpClient = httpClient.newBuilder()
            .connectTimeout(2, TimeUnit.SECONDS)
            .readTimeout(3, TimeUnit.SECONDS)
            .callTimeout(5, TimeUnit.SECONDS)
            .build()

        /**
         * Port of TypeScript generateNotificationId() from android-notification-id.util.ts.
         * Must produce identical output for the same input string.
         */
        fun generateNotificationId(reminderId: String): Int {
            var hash = 0
            for (char in reminderId) {
                hash = (hash shl 5) - hash + char.code
            }
            // Use toLong() before abs() to handle Int.MIN_VALUE correctly.
            // In Kotlin, abs(Int.MIN_VALUE) returns Int.MIN_VALUE (negative) due to overflow.
            // This must match the JS implementation where Math.abs works on 64-bit floats.
            return (abs(hash.toLong()) % 2147483647).toInt()
        }
    }

    override suspend fun fetchReminderChanges(
        baseUrl: String,
        accessToken: String,
        lastSeq: Long,
        limit: Int,
        repeatState: RepeatCfgSyncState,
    ): ReminderChangeResult? {
        return doFetch(httpClient, baseUrl, accessToken, lastSeq, limit, repeatState)
    }

    /**
     * Same as [fetchReminderChanges] but with tight OkHttp timeouts (5s total).
     * Use from BroadcastReceivers where goAsync() limits total execution time to ~10s.
     * OkHttp's own callTimeout enforces the deadline — unlike coroutine cancellation,
     * this actually interrupts the blocking I/O.
     */
    suspend fun fetchQuick(
        baseUrl: String,
        accessToken: String,
        lastSeq: Long,
        limit: Int = 100,
        repeatState: RepeatCfgSyncState = RepeatCfgSyncState.EMPTY,
    ): ReminderChangeResult? {
        return doFetch(quickHttpClient, baseUrl, accessToken, lastSeq, limit, repeatState)
    }

    private suspend fun doFetch(
        client: OkHttpClient,
        baseUrl: String,
        accessToken: String,
        lastSeq: Long,
        limit: Int,
        repeatState: RepeatCfgSyncState,
    ): ReminderChangeResult? {
        val url = "${baseUrl.trimEnd('/')}/api/sync/ops?sinceSeq=$lastSeq&limit=$limit"
        // No Accept-Encoding here: OkHttp asks for gzip and decompresses the
        // response only when it adds that header itself. Set by hand, a
        // compressed body reached the JSON parser as raw gzip bytes (#12141).
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $accessToken")
            .header("Accept", "application/json")
            .get()
            .build()

        return try {
            val response = client.newCall(request).execute()
            response.use { resp ->
                if (!resp.isSuccessful) {
                    Log.w(TAG, "HTTP ${resp.code} from $baseUrl")
                    return null
                }
                val body = resp.body?.string() ?: return null
                parseResponse(body, repeatState)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to fetch ops from $baseUrl", e)
            null
        }
    }

    internal fun parseResponse(
        body: String,
        repeatState: RepeatCfgSyncState = RepeatCfgSyncState.EMPTY,
    ): ReminderChangeResult {
        val json = JSONObject(body)
        val ops = json.optJSONArray("ops")
            ?: return ReminderChangeResult(
                emptySet(), emptyList(), json.optLong("latestSeq", 0L), false,
                nextRepeatState = repeatState,
            )
        val hasMore = json.optBoolean("hasMore", false)
        // latestSeq is the server's global watermark, not the end of this page.
        // The worker must request the remaining ops before persisting that watermark.
        val latestSeq = if (hasMore) {
            ops.getJSONObject(ops.length() - 1).getLong("serverSeq")
        } else {
            json.optLong("latestSeq", 0L)
        }
        // Keyed by (taskId, isDeadline) so later ops naturally overwrite earlier ones.
        // Past times count too: a reminder re-set to the time its alarm fires at
        // must still supersede an earlier cancel (the worker arms future ones only).
        val reminderMap = mutableMapOf<Pair<String, Boolean>, ReminderToSchedule>()
        // Tasks whose alarms are all cancelled, and single alarms cancelled,
        // before the collected reminders are scheduled. Ops are in server sequence
        // order, so processing forward ensures the latest op wins:
        // dismiss-then-reschedule keeps only the reschedule.
        val taskIdsToCancel = mutableSetOf<String>()
        val reminderIdsToCancel = mutableSetOf<String>()
        val unreadableTaskIds = mutableSetOf<String>()
        val repeatCfgIdsRemoved = mutableSetOf<String>()
        val detached = mutableMapOf<String, RepeatCfg>()
        var nextRepeatState = repeatState
        val taskOps = mutableListOf<TaskOp>()

        for (i in 0 until ops.length()) {
            val serverOp = ops.getJSONObject(i)
            val op = serverOp.getJSONObject("op")
            // Lazy so envelope-only ops (e.g. DEL) never pay for decryption
            val payload = lazy(LazyThreadSafetyMode.NONE) { resolvePayload(op) }

            if (op.optString("entityType", "") in RepeatCfgSync.ENTITY_TYPES) {
                nextRepeatState = RepeatCfgSync.fold(nextRepeatState, op, payload, repeatCfgIdsRemoved, detached)
            }

            taskOps.add(TaskOp(serverOp.optLong("serverSeq", 0L), op, payload))

            val tempMap = mutableMapOf<Pair<String, Boolean>, ReminderToSchedule>()
            extractRemindersToSchedule(op, payload, tempMap)
            val cancels = OpCancels()
            extractCancels(op, payload, cancels)
            // Needed but undecryptable (no key for its salt yet): the alarm
            // receiver can't trust a "not stale" answer for these tasks.
            if (payload.isInitialized() && payload.value == null && op.opt("payload") is String) {
                collectEntityIds(op, unreadableTaskIds)
            }

            for (id in cancels.taskIds) {
                taskIdsToCancel.add(id)
                // A whole-task cancel clears every alarm slot of the task, so
                // reminders collected from earlier ops are stale: drop them, or a
                // later schedule of the other slot (e.g. setDeadline) would revive them.
                reminderMap.keys.removeAll { it.first == id }
            }
            for (reminderId in cancels.reminderIds) {
                reminderIdsToCancel.add(reminderId)
                reminderMap.values.removeAll { reminderIdOf(it) == reminderId }
            }
            for ((key, reminder) in tempMap) {
                reminderMap[key] = reminder
                // A schedule supersedes an EARLIER op's cancel. Done ops schedule nothing.
                if (reminder.taskId !in cancels.taskIds) taskIdsToCancel.remove(reminder.taskId)
                reminderIdsToCancel.remove(reminderIdOf(reminder))
            }
        }

        return ReminderChangeResult(
            taskIdsToCancel = taskIdsToCancel,
            reminderIdsToCancel = reminderIdsToCancel,
            remindersToSchedule = reminderMap.values.toList(),
            latestSeq = latestSeq,
            hasMore = hasMore,
            unreadableTaskIds = unreadableTaskIds,
            repeatCfgIdsRemoved = repeatCfgIdsRemoved,
            nextRepeatState = nextRepeatState,
            foldTaskChanges = { foldTaskChanges(it, taskOps) },
            detachedSeries = RepeatCfgSyncState(detached.values.filter { nextRepeatState.byId(it.id) == null }),
        )
    }

    private class TaskOp(val seq: Long, val op: JSONObject, val payload: Lazy<JSONObject?>)

    private fun foldTaskChanges(from: RemoteTaskChanges, ops: List<TaskOp>): Map<String, RemoteTaskChange> {
        val changes = from.byTaskId.toMutableMap()
        for (it in ops) {
            if (it.seq <= from.syncedSeq) continue
            RemoteTaskChangeFold.fold(changes, it.seq, it.op, it.payload) { payload ->
                extractTaskPatches(it.op.optString("actionType", ""), payload)
            }
        }
        return changes
    }

    /**
     * Resolves an op's payload to usable JSON: either the plaintext object
     * directly, or — since payload E2EE became mandatory — the decrypted
     * base64 string. Returns null when there is no payload or it can't be
     * read (no decryptor, wrong password, corrupt data); callers then fall
     * back to the plaintext envelope fields only.
     */
    private fun resolvePayload(op: JSONObject): JSONObject? {
        // Discriminates by JSON type (object = plaintext, string = encrypted)
        // rather than the op's isPayloadEncrypted flag — equivalent for every
        // shipped format and robust when the optional flag is absent.
        op.optJSONObject("payload")?.let { return it }
        val decryptor = payloadDecryptor ?: return null
        val encrypted = op.opt("payload") as? String ?: return null
        val decrypted = decryptor.decrypt(encrypted) ?: return null
        return try {
            JSONObject(decrypted)
        } catch (e: org.json.JSONException) {
            Log.w(TAG, "Decrypted payload is not a JSON object, skipping op")
            null
        }
    }

    /**
     * One op's cancels: tasks whose alarms all go (deleted, done, archived) and
     * single alarms by reminder id, for ops that clear one reminder kind only —
     * cancelling the whole task there would drop its other alarms (#10618).
     */
    private class OpCancels {
        val taskIds = mutableSetOf<String>()
        val reminderIds = mutableSetOf<String>()
    }

    /**
     * Collects the alarms an operation cancels.
     * Server operation format:
     *   actionType = full NgRx action string, opType = "CRT"/"UPD"/"DEL",
     *   entityType = "TASK"/"PROJECT"/etc.,
     *   entityId = single ID, entityIds = batch IDs,
     *   payload = { actionPayload: {...}, entityChanges: [...] } (encrypted: base64 string)
     */
    private fun extractCancels(
        op: JSONObject,
        payloadLazy: Lazy<JSONObject?>,
        out: OpCancels
    ) {
        val entityType = op.optString("entityType", "")
        if (entityType != "TASK") return

        val actionType = op.optString("actionType", "")
        val opType = op.optString("opType", "")

        // Action-based detection: these actions always mean reminders should be cancelled.
        // NOTE: Most of these actions produce empty entityChanges in the op-log
        // (the op-log system only populates entityChanges for TIME_TRACKING actions).
        // That's why we match on actionType strings rather than inspecting field changes.
        // Slots mirror the fields each reducer clears (task-shared-scheduling/-deadline.reducer.ts).
        val slotsOf: ((String) -> List<String>)? = when (actionType) {
            ACTION_DISMISS_REMINDER -> { id -> listOf(id) }
            // dueDay is cleared too (or moved to today), so its alarm is outdated
            ACTION_UNSCHEDULE -> { id -> listOf(id, dueDayReminderIdOf(id)) }
            ACTION_CLEAR_DEADLINE_REMINDER,
            ACTION_REMOVE_DEADLINE -> { id -> listOf(deadlineReminderIdOf(id)) }
            else -> null
        }
        if (slotsOf != null) {
            val ids = mutableSetOf<String>()
            collectEntityIds(op, ids)
            ids.forEach { out.reminderIds.addAll(slotsOf(it)) }
            return
        }

        // Archive and delete operations cancel all of a task's alarms
        if (actionType == ACTION_MOVE_TO_ARCHIVE || actionType == ACTION_DELETE_TASK || opType == "DEL") {
            collectEntityIds(op, out.taskIds)
            return
        }

        // For UPD operations, check if the payload contains reminder-relevant field changes.
        // The payload structure is: payload.entityChanges[] with per-entity changes,
        // and payload.actionPayload with the original action payload.
        if (opType == "UPD") {
            val payload = payloadLazy.value ?: return

            // Primary: check entityChanges array (always present, consistent structure).
            // Each entry has: { entityType, entityId, opType, changes: { isDone, remindAt, ... } }
            if (checkEntityChanges(payload, out)) return

            // Secondary: task fields carried in actionPayload (updateTask, updateTasks,
            // applyShortSyntax, LWW Update)
            for (patch in extractTaskPatches(actionType, payload)) {
                collectPatchCancels(patch, out)
            }
        }
    }

    /**
     * Check the p.entityChanges array for reminder-relevant changes.
     * This is the most reliable source since it always has a consistent structure.
     * Returns true if any reminder-relevant changes were found.
     */
    private fun checkEntityChanges(payload: JSONObject, out: OpCancels): Boolean {
        val entityChanges = payload.optJSONArray("entityChanges") ?: return false
        var found = false

        for (i in 0 until entityChanges.length()) {
            val entry = entityChanges.optJSONObject(i) ?: continue
            // Only check TASK entity changes
            if (entry.optString("entityType", "") != "TASK") continue

            val entityId = entry.optString("entityId", "")
            if (entityId.isEmpty()) continue

            val changes = entry.optJSONObject("changes") ?: continue
            if (collectFieldCancels(entityId, changes, out)) found = true
        }
        return found
    }

    /**
     * Maps the reminder-carrying payload shapes of task actions to [TaskPatch]es.
     * Shapes (src/app/root-store/meta/task-shared.actions.ts):
     *   addTask:          { task: Task }
     *   updateTask:       { task: { id, changes } }
     *   updateTasks:      { tasks: [{ id, changes }] }
     *   applyShortSyntax: { task: Task, taskChanges, schedulingInfo?: { remindAt? } }
     *   [TASK] LWW Update: payload { actionPayload: Task | Partial<Task>, lwwUpdateMode, clearedFields? }
     */
    private fun extractTaskPatches(actionType: String, payload: JSONObject): List<TaskPatch> {
        val actionPayload = payload.optJSONObject("actionPayload") ?: return emptyList()
        return when (actionType) {
            ACTION_ADD_TASK -> {
                val task = actionPayload.optJSONObject("task") ?: return emptyList()
                val id = task.optString("id", "")
                if (id.isEmpty()) emptyList()
                else listOf(TaskPatch(id, task, task.optString("title", "")))
            }
            ACTION_UPDATE_TASK -> {
                val task = actionPayload.optJSONObject("task") ?: return emptyList()
                listOfNotNull(updateToPatch(task))
            }
            ACTION_UPDATE_TASKS -> {
                val tasks = actionPayload.optJSONArray("tasks") ?: return emptyList()
                (0 until tasks.length()).mapNotNull { i -> tasks.optJSONObject(i)?.let(::updateToPatch) }
            }
            ACTION_APPLY_SHORT_SYNTAX -> {
                val task = actionPayload.optJSONObject("task") ?: return emptyList()
                val id = task.optString("id", "")
                if (id.isEmpty()) return emptyList()
                // Copy so merging schedulingInfo never mutates the parsed payload
                val changes = JSONObject(actionPayload.optJSONObject("taskChanges")?.toString() ?: "{}")
                // A typed date clears the old day, and with it that day's alarm, even
                // when a new day replaces it below
                val clearedFields =
                    if (changes.has("dueDay") && changes.isNull("dueDay")) setOf("dueDay") else emptySet()
                // Mirrors short-syntax-shared.reducer.ts: a typed time brings its own
                // reminder or none, a day alone none; either way the old one goes.
                val schedulingInfo = actionPayload.optJSONObject("schedulingInfo")
                if (schedulingInfo != null) {
                    val hasTime = hasTimestamp(schedulingInfo, "dueWithTime")
                    val day = schedulingInfo.optString("day", "")
                    if (hasTime && hasTimestamp(schedulingInfo, "remindAt")) {
                        changes.put("remindAt", schedulingInfo.optLong("remindAt"))
                    } else if (hasTime || day.isNotEmpty()) {
                        changes.put("remindAt", JSONObject.NULL)
                    }
                    // The due date is the scheduled one, whatever taskChanges says
                    if (hasTime) {
                        changes.put("dueWithTime", schedulingInfo.optLong("dueWithTime"))
                    } else if (day.isNotEmpty()) {
                        changes.remove("dueWithTime")
                        changes.put("dueDay", day)
                    }
                }
                val targetProjectId = actionPayload.optString("targetProjectId", "")
                if (targetProjectId.isNotEmpty()) changes.put("projectId", targetProjectId)
                val title = changes.optString("title", "").ifEmpty { task.optString("title", "") }
                listOf(TaskPatch(id, changes, title, clearedFields = clearedFields))
            }
            ACTION_TASK_LWW_UPDATE -> {
                val id = actionPayload.optString("id", "")
                if (id.isEmpty()) return emptyList()
                val cleared = payload.optJSONArray("clearedFields")
                    ?.let { arr -> (0 until arr.length()).map { arr.optString(it, "") }.toSet() }
                    ?: emptySet()
                listOf(
                    TaskPatch(
                        id,
                        actionPayload,
                        actionPayload.optString("title", ""),
                        isSnapshot = payload.optString("lwwUpdateMode", "") == "replace",
                        clearedFields = cleared,
                    )
                )
            }
            else -> emptyList()
        }
    }

    private fun updateToPatch(update: JSONObject): TaskPatch? {
        val id = update.optString("id", "")
        val changes = update.optJSONObject("changes") ?: return null
        if (id.isEmpty()) return null
        return TaskPatch(id, changes, changes.optString("title", ""))
    }

    /**
     * Collects the alarms a patch cancels: all of them when the task is marked
     * done, else each reminder (or due day) it clears — explicitly (null),
     * out-of-band (clearedFields), or by a snapshot that no longer carries it.
     */
    private fun collectPatchCancels(patch: TaskPatch, out: OpCancels) {
        collectFieldCancels(patch.taskId, patch.fields, out)
        fun isCleared(field: String) = field in patch.clearedFields ||
            (patch.isSnapshot && !hasTimestamp(patch.fields, field))
        if (isCleared("remindAt")) out.reminderIds.add(patch.taskId)
        if (isCleared("deadlineRemindAt")) out.reminderIds.add(deadlineReminderIdOf(patch.taskId))
        // shortcut: only a cleared dueDay; a moved one keeps its old alarm until the app reschedules
        if (patch.fields.has("dueDay") && patch.fields.isNull("dueDay") ||
            "dueDay" in patch.clearedFields ||
            (patch.isSnapshot && !patch.fields.has("dueDay"))
        ) {
            out.reminderIds.add(dueDayReminderIdOf(patch.taskId))
        }
    }

    private fun hasTimestamp(obj: JSONObject, key: String): Boolean =
        obj.has(key) && !obj.isNull(key) && obj.optLong(key, 0L) > 0L

    /**
     * Collects the alarms a changes object cancels for [taskId]: all of them
     * when it marks the task done, else each reminder it sets to null.
     * Returns true if it cancels any.
     */
    private fun collectFieldCancels(taskId: String, changes: JSONObject, out: OpCancels): Boolean {
        if (changes.optBoolean("isDone", false)) {
            out.taskIds.add(taskId)
            return true
        }
        var found = false
        if (changes.has("remindAt") && changes.isNull("remindAt")) {
            out.reminderIds.add(taskId)
            found = true
        }
        if (changes.has("deadlineRemindAt") && changes.isNull("deadlineRemindAt")) {
            out.reminderIds.add(deadlineReminderIdOf(taskId))
            found = true
        }
        return found
    }

    private fun collectEntityIds(op: JSONObject, out: MutableSet<String>) {
        // Single entity ID
        val entityId = op.optString("entityId", "")
        if (entityId.isNotEmpty()) {
            out.add(entityId)
        }
        // Batch entity IDs
        val entityIds = op.optJSONArray("entityIds")
        if (entityIds != null) {
            for (i in 0 until entityIds.length()) {
                val id = entityIds.optString(i, "")
                if (id.isNotEmpty()) {
                    out.add(id)
                }
            }
        }
    }

    /**
     * Extracts reminders to schedule from an operation.
     *
     * Three detection paths:
     * 1. entityChanges — kept for payloads that populate it (the op-log currently
     *    returns empty entityChanges for task actions).
     * 2. task fields in actionPayload — addTask, updateTask(s), applyShortSyntax
     *    (e.g. "Call mom @15:00" typed on desktop) and LWW Update (see [extractTaskPatches]).
     * 3. actionPayload — for schedule/reschedule/setDeadline actions where the
     *    reminder data sits at the payload top level.
     */
    private fun extractRemindersToSchedule(
        op: JSONObject,
        payloadLazy: Lazy<JSONObject?>,
        out: MutableMap<Pair<String, Boolean>, ReminderToSchedule>,
    ) {
        val entityType = op.optString("entityType", "")
        if (entityType != "TASK") return

        val opType = op.optString("opType", "")
        // Only CRT and UPD operations can create/update reminders
        if (opType != "CRT" && opType != "UPD") return

        val payload = payloadLazy.value ?: return
        val actionType = op.optString("actionType", "")

        // Path 1: Check entityChanges (for payloads that populate it)
        val entityChanges = payload.optJSONArray("entityChanges")
        if (entityChanges != null) {
            for (i in 0 until entityChanges.length()) {
                val entry = entityChanges.optJSONObject(i) ?: continue
                if (entry.optString("entityType", "") != "TASK") continue

                val entityId = entry.optString("entityId", "")
                if (entityId.isEmpty()) continue

                val changes = entry.optJSONObject("changes") ?: continue
                // A done task gets no alarm; its cancel comes from the same op
                if (changes.optBoolean("isDone", false)) continue

                val title = changes.optString("title", "").ifEmpty {
                    payload.optJSONObject("actionPayload")
                        ?.optJSONObject("task")
                        ?.optString("title", "")
                        ?: ""
                }.ifEmpty { UNTITLED_REMINDER_TITLE }

                if (hasTimestamp(changes, "remindAt")) {
                    val remindAt = changes.optLong("remindAt")
                    out[Pair(entityId, false)] = ReminderToSchedule(entityId, title, remindAt, isDeadline = false)
                }

                if (hasTimestamp(changes, "deadlineRemindAt")) {
                    val deadlineRemindAt = changes.optLong("deadlineRemindAt")
                    out[Pair(entityId, true)] = ReminderToSchedule(entityId, title, deadlineRemindAt, isDeadline = true)
                }
            }
        }

        // Path 2: task fields in actionPayload (addTask, updateTask(s), applyShortSyntax,
        // LWW Update). A done task gets no alarm — its cancel wins in parseResponse anyway.
        for (patch in extractTaskPatches(actionType, payload)) {
            if (patch.fields.optBoolean("isDone", false)) continue
            val title = patch.title.ifEmpty { UNTITLED_REMINDER_TITLE }
            if (hasTimestamp(patch.fields, "remindAt")) {
                val remindAt = patch.fields.optLong("remindAt")
                out[Pair(patch.taskId, false)] = ReminderToSchedule(patch.taskId, title, remindAt, isDeadline = false)
            }
            if (hasTimestamp(patch.fields, "deadlineRemindAt")) {
                val deadlineRemindAt = patch.fields.optLong("deadlineRemindAt")
                out[Pair(patch.taskId, true)] = ReminderToSchedule(patch.taskId, title, deadlineRemindAt, isDeadline = true)
            }
        }

        // Path 3: Check actionPayload for schedule/setDeadline actions.
        // These actions have empty entityChanges — the reminder fields are in actionPayload.
        // scheduleTaskWithTime / reScheduleTaskWithTime payload:
        //   { task: { id, title, ... }, dueWithTime: number, remindAt?: number, ... }
        // setDeadline payload:
        //   { taskId: string, deadlineRemindAt?: number, ... }
        val actionPayload = payload.optJSONObject("actionPayload") ?: return

        when (actionType) {
            ACTION_SCHEDULE_WITH_TIME,
            ACTION_RESCHEDULE_WITH_TIME -> {
                val taskObj = actionPayload.optJSONObject("task") ?: return
                val taskId = taskObj.optString("id", "")
                if (taskId.isEmpty()) return

                if (hasTimestamp(actionPayload, "remindAt")) {
                    val remindAt = actionPayload.optLong("remindAt")
                    val title = taskObj.optString("title", "").ifEmpty { UNTITLED_REMINDER_TITLE }
                    out[Pair(taskId, false)] = ReminderToSchedule(taskId, title, remindAt, isDeadline = false)
                }
            }
            ACTION_SET_DEADLINE -> {
                val taskId = actionPayload.optString("taskId", "")
                if (taskId.isEmpty()) return

                if (hasTimestamp(actionPayload, "deadlineRemindAt")) {
                    val deadlineRemindAt = actionPayload.optLong("deadlineRemindAt")
                    out[Pair(taskId, true)] = ReminderToSchedule(taskId, UNTITLED_REMINDER_TITLE, deadlineRemindAt, isDeadline = true)
                }
            }
        }
    }
}

/**
 * Task fields carried by one op for one task.
 *
 * @param fields the changed fields (a patch) or the whole task (a snapshot)
 * @param isSnapshot true when absent fields mean "cleared", i.e. a full
 *   replacement of the task (LWW Update in replace mode)
 * @param clearedFields fields cleared out-of-band (LWW patch `clearedFields`,
 *   because JSON drops undefined-valued keys — #9776)
 */
internal data class TaskPatch(
    val taskId: String,
    val fields: JSONObject,
    val title: String,
    val isSnapshot: Boolean = false,
    val clearedFields: Set<String> = emptySet(),
)
