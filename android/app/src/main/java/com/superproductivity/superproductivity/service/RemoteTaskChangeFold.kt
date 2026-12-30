package com.superproductivity.superproductivity.service

import com.superproductivity.superproductivity.widget.RemoteDue
import com.superproductivity.superproductivity.widget.RemoteTaskChange
import org.json.JSONArray
import org.json.JSONObject

/**
 * Folds the ops the worker has already downloaded into what the home screen
 * widget has to show differently from the app's last snapshot. No extra request,
 * like [RepeatCfgSync].
 *
 * It reads only facts an op states outright and never replays app rules. What it
 * leaves out waits for the app: actions missing here, "[Planner] Move Before Task"
 * (it can move a task to another day but names only the two tasks), deadlines that
 * plan a task for today, archived projects, and full-state imports.
 */
internal object RemoteTaskChangeFold {
    private const val ACTION_ADD = "[Task Shared] addTask"
    private const val ACTION_DELETE = "[Task Shared] deleteTask"
    private const val ACTION_DELETE_MANY = "[Task Shared] deleteTasks"
    private const val ACTION_ARCHIVE = "[Task Shared] moveToArchive"
    private const val ACTION_DELETE_PROJECT = "[Task Shared] deleteProject"
    private const val ACTION_RESTORE = "[Task Shared] restoreTask"
    private const val ACTION_RESTORE_DELETED = "[Task Shared] restoreDeletedTask"
    private const val ACTION_SCHEDULE = "[Task Shared] scheduleTaskWithTime"
    private const val ACTION_RESCHEDULE = "[Task Shared] reScheduleTaskWithTime"
    private const val ACTION_UNSCHEDULE = "[Task Shared] unscheduleTask"
    private const val ACTION_PLAN_FOR_TODAY = "[Task Shared] planTasksForToday"
    private const val ACTION_CONVERT_TO_MAIN_TASK = "[Task Shared] convertToMainTask"
    private const val ACTION_CONVERT_TO_SUB_TASK = "[Task Shared] convertToSubTask"
    private const val ACTION_PLAN_FOR_DAY = "[Planner] Plan Task for Day"
    private const val ACTION_TRANSFER = "[Planner] Transfer Task"
    private const val ACTION_LWW = "[TASK] LWW Update"

    private val ENTITY_TYPES = setOf("TASK", "PLANNER", "PROJECT")

    /**
     * Applies the op with server sequence number [seq] to [changes]. [patches] are
     * the task fields it carries (SuperSyncBackgroundProvider.extractTaskPatches).
     */
    fun fold(
        changes: MutableMap<String, RemoteTaskChange>,
        seq: Long,
        op: JSONObject,
        payload: Lazy<JSONObject?>,
        patches: (JSONObject) -> List<TaskPatch>,
    ) {
        val entityType = op.optString("entityType", "")
        if (entityType !in ENTITY_TYPES) return
        val actionType = op.optString("actionType", "")

        fun update(id: String, change: (RemoteTaskChange) -> RemoteTaskChange) {
            if (id.isNotEmpty()) {
                changes[id] = change(changes[id] ?: RemoteTaskChange(seq)).copy(seq = seq)
            }
        }
        fun setGone(ids: Iterable<String>) = ids.forEach { id -> update(id) { RemoteTaskChange(seq, isGone = true) } }
        fun setDue(id: String, due: RemoteDue) = update(id) { it.copy(due = due) }

        if (entityType == "PROJECT") {
            if (actionType == ACTION_DELETE_PROJECT) setGone(strings(actionPayload(payload)?.optJSONArray("allTaskIds")))
            return
        }
        // The ids are readable even when the payload is not
        if (entityType == "TASK" && (op.optString("opType", "") == "DEL" || actionType == ACTION_ARCHIVE)) {
            setGone(entityIds(op))
            // These name only the selected tasks, but their subtasks go with them
            if (actionType == ACTION_DELETE) {
                setGone(strings(actionPayload(payload)?.optJSONObject("task")?.optJSONArray("subTaskIds")))
            } else if (actionType == ACTION_DELETE_MANY) {
                setGone(objects(actionPayload(payload)?.optJSONArray("tasks")).map { it.optString("id", "") })
            }
            return
        }

        val data = actionPayload(payload) ?: return
        val task = data.optJSONObject("task")
        val taskId = task?.optString("id", "").orEmpty()
        // Many ops carry the whole task: what the widget needs to list one it lacks
        fun setDueOfTask(due: RemoteDue) = task?.let { t -> update(taskId) { it.describedBy(t).copy(due = due) } }
        when (actionType) {
            ACTION_ADD -> task?.let { t -> update(taskId) { snapshotOf(t, seq) } }
            ACTION_RESTORE -> {
                val restored = listOfNotNull(task) + objects(data.optJSONArray("subTasks"))
                restored.forEach { t -> update(t.optString("id", "")) { snapshotOf(t, seq) } }
                update(taskId) { it.copy(isDone = false) }
            }
            ACTION_RESTORE_DELETED -> {
                val deleted = data.optJSONObject("deletedTaskEntities") ?: return
                deleted.keys().forEach { id ->
                    deleted.optJSONObject(id)?.let { t -> update(id) { snapshotOf(t, seq) } }
                }
            }
            ACTION_SCHEDULE, ACTION_RESCHEDULE ->
                if (data.optLong("dueWithTime", 0L) > 0L) setDueOfTask(RemoteDue(timeMs = data.getLong("dueWithTime")))
            ACTION_UNSCHEDULE -> {
                val today = data.optString("today", "")
                when {
                    !data.optBoolean("isLeaveInToday", false) -> setDue(data.optString("id", ""), RemoteDue())
                    today.isNotEmpty() -> setDue(data.optString("id", ""), RemoteDue(day = today))
                }
            }
            ACTION_PLAN_FOR_TODAY -> {
                val today = data.optString("today", "")
                val parents = data.optJSONObject("parentTaskMap")
                if (today.isNotEmpty()) {
                    strings(data.optJSONArray("taskIds")).forEach { id ->
                        update(id) { it.copy(due = RemoteDue(day = today), parentId = text(parents, id) ?: it.parentId) }
                    }
                }
            }
            ACTION_CONVERT_TO_MAIN_TASK -> if (task != null) {
                val isDone = data.optBoolean("isDone", false)
                val today = data.optString("today", "")
                val isPlanned = data.optBoolean("isPlanForToday", false) && task.optLong("dueWithTime", 0L) == 0L
                update(taskId) {
                    it.describedBy(task).copy(
                        parentId = "",
                        isDone = if (data.has("isDone")) isDone else it.isDone,
                        due = if (today.isNotEmpty() && (isDone || isPlanned)) RemoteDue(day = today) else it.due,
                    )
                }
            }
            // Takes away the day, not a time
            ACTION_CONVERT_TO_SUB_TASK -> update(data.optString("taskId", "")) {
                it.copy(
                    due = it.due?.takeIf { due -> due.timeMs != null } ?: RemoteDue(),
                    parentId = data.optString("targetParentId", ""),
                )
            }
            ACTION_PLAN_FOR_DAY -> setDueOfTask(RemoteDue(day = data.optString("day", "")))
            ACTION_TRANSFER -> setDueOfTask(RemoteDue(day = data.optString("newDay", "")))
            else -> payload.value?.let(patches)?.forEach { patch ->
                // Conflict winners bring a deleted task back; a plain update does not
                if (changes[patch.taskId]?.isGone == true && actionType != ACTION_LWW) return@forEach
                val isDone = if (patch.fields.has("isDone")) patch.fields.optBoolean("isDone") else null
                val due = dueOf(patch)
                val title = text(patch.fields, "title")
                if (isDone == null && due == null && title == null) return@forEach
                update(patch.taskId) {
                    // Short syntax carries the task as it was before; its patch goes on top
                    val known = if (task?.has("title") == true) it.describedBy(task) else it
                    known.copy(
                        isGone = false,
                        isDone = isDone ?: it.isDone,
                        due = due ?: it.due,
                        title = title ?: known.title,
                        projectId = text(patch.fields, "projectId") ?: known.projectId,
                        parentId = text(patch.fields, "parentId") ?: if (patch.isSnapshot) "" else known.parentId,
                    )
                }
            }
        }
    }

    private fun snapshotOf(task: JSONObject, seq: Long) = RemoteTaskChange(
        seq,
        isDone = task.optBoolean("isDone", false),
        due = dueOf(TaskPatch(task.optString("id", ""), task, "", isSnapshot = true)),
        title = text(task, "title"),
        projectId = text(task, "projectId"),
        parentId = text(task, "parentId").orEmpty(),
    )

    /** For ops that carry the task but do not set its title or project. */
    private fun RemoteTaskChange.describedBy(task: JSONObject) = copy(
        parentId = text(task, "parentId").orEmpty(),
        carriedTitle = text(task, "title") ?: carriedTitle,
        carriedProjectId = text(task, "projectId") ?: carriedProjectId,
    )

    /**
     * The due date a patch sets, or null when it does not touch it. The app keeps
     * at most one of day and time, so clearing either leaves the task without one.
     */
    private fun dueOf(patch: TaskPatch): RemoteDue? {
        val fields = patch.fields
        if (fields.optLong("dueWithTime", 0L) > 0L) return RemoteDue(timeMs = fields.getLong("dueWithTime"))
        if (!fields.isNull("dueDay")) return RemoteDue(day = fields.optString("dueDay"))
        val isCleared = listOf("dueWithTime", "dueDay").any { it in patch.clearedFields || fields.has(it) }
        return if (isCleared || patch.isSnapshot) RemoteDue() else null
    }

    private fun actionPayload(payload: Lazy<JSONObject?>): JSONObject? = payload.value?.optJSONObject("actionPayload")

    /** Non-empty text; isNull because optString turns JSON null into "null". */
    private fun text(obj: JSONObject?, key: String): String? =
        if (obj == null || obj.isNull(key)) null else obj.optString(key).ifEmpty { null }

    private fun entityIds(op: JSONObject): Set<String> =
        (strings(op.optJSONArray("entityIds")) + op.optString("entityId", "")).filter { it.isNotEmpty() }.toSet()

    private fun strings(array: JSONArray?): List<String> =
        if (array == null) emptyList() else (0 until array.length()).map { array.optString(it, "") }

    private fun objects(array: JSONArray?): List<JSONObject> =
        if (array == null) emptyList() else (0 until array.length()).mapNotNull { array.optJSONObject(it) }
}
