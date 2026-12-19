package com.superproductivity.superproductivity.widget

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale

data class WidgetTask(
    val id: String,
    val title: String,
    val isDone: Boolean,
    val projectColor: String?,
    /**
     * A quick add the app has not imported yet, or a recurring task it has not
     * created yet; either way there is no task to toggle.
     */
    val isPending: Boolean = false
)

/**
 * What a row's checkbox does, decided in one place so its tap and its
 * screen-reader label cannot disagree.
 */
enum class WidgetCheckboxAction {
    MARK_DONE,
    MARK_UNDONE,

    /** A pending row has no task to toggle yet; the tap opens the app. */
    OPEN_APP
}

/**
 * What one widget instance lists besides Today, which is the absence of a
 * selection. Stored as one string per widget ([encode]/[decode]): a bare id is
 * a project, the only kind before tags and Overdue existed, so selections made
 * back then keep working. App ids never contain ':' (nanoid alphabet), so the
 * prefixed forms cannot collide with a project id.
 */
sealed interface WidgetSource {
    data class Project(val id: String) : WidgetSource
    data class Tag(val id: String) : WidgetSource
    data object Overdue : WidgetSource

    companion object {
        private const val TAG_PREFIX = "tag:"
        private const val OVERDUE_KEY = "view:overdue"

        fun decode(stored: String?): WidgetSource? = when {
            stored.isNullOrEmpty() -> null
            stored == OVERDUE_KEY -> Overdue
            stored.startsWith(TAG_PREFIX) -> Tag(stored.removePrefix(TAG_PREFIX))
            else -> Project(stored)
        }

        fun encode(source: WidgetSource): String = when (source) {
            is Project -> source.id
            is Tag -> TAG_PREFIX + source.id
            Overdue -> OVERDUE_KEY
        }

        /**
         * The key a header or row tap hands to Angular (getWidgetListRoute in
         * widget.effects.ts), or null to open Today: the app has no Overdue page,
         * Today shows the overdue tasks.
         */
        fun openKey(source: WidgetSource?): String? =
            source?.takeIf { it !is Overdue }?.let(::encode)
    }
}

/** A project or tag a widget instance can be pointed at (#9518). */
data class WidgetProject(
    val id: String,
    val title: String
)

/** The task currently being tracked — on this device or, via SuperSync presence, a remote one. */
data class WidgetCurrentTask(
    val title: String,
    val deviceLabel: String
)

/**
 * When the snapshot stops describing "today", and which day it describes.
 *
 * Both are null for blobs written before the stamp existed (an install that upgraded
 * without opening the app yet) and for unsupported versions. They are deliberately
 * independent: a [validUntil] we cannot trust must never be paired with a [dayStr] we
 * can, or vice versa — [WidgetData.isSnapshotStale] returns false without a
 * [validUntil], and callers keep the pre-#9098 behaviour of trusting the list, which
 * self-heals on the next push.
 */
data class WidgetMeta(
    val dayStr: String?,
    val validUntil: Long?
)

/**
 * What the header should say. Decided purely from the stamp by [WidgetData.headerFor] so
 * the #9098 verdict is unit-testable — rendering it needs a Context, and this project has
 * no Robolectric, so a decision left inside the provider could ship inverted and green.
 */
sealed interface WidgetHeader {
    /** The snapshot still describes the current day. */
    data object Today : WidgetHeader

    /**
     * The snapshot has expired. [dayMs] is an instant on the day it describes (local
     * midnight, or 01:00 in zones where that midnight does not exist — either way the
     * right calendar day, which is all the label needs), or null when that day is
     * missing or unparseable: the header must still not say "Today", so it says only
     * that it is outdated.
     */
    data class Outdated(val dayMs: Long?) : WidgetHeader
}

/**
 * Native end of the `widget_data` KeyValStore contract. The writer is Angular's
 * WidgetDataService; the blob shape is defined by WidgetData in
 * src/app/features/widget/widget-data.model.ts — keep both ends in sync and
 * bump `v` on breaking changes.
 */
object WidgetData {
    const val KEYVAL_KEY = "widget_data"
    private const val SUPPORTED_VERSION = 1
    private const val DAY_STR_PATTERN = "yyyy-MM-dd"

    /**
     * How long a queued "open this project" request from a widget tap stays valid.
     * A background launch that Android blocks fails silently, so without a deadline
     * the request would wait for the next app start, however much later, and open
     * the project unasked. A minute covers a slow cold start.
     */
    const val PROJECT_OPEN_REQUEST_TTL_MS = 60_000L

    /**
     * How long a project widget keeps a task checked on it before the row goes, so
     * the tap is visibly confirmed and can be undone with a second tap.
     */
    const val PROJECT_DONE_TASK_GRACE_MS = 5_000L

    /**
     * @param pendingDoneTargets per-task done-state targets queued via
     * [WidgetDoneQueue] but not yet acknowledged by Angular — overlaid so a checkbox
     * tap is reflected immediately even while the app process is dead.
     * @param selectedSource the list this widget instance shows, or null for
     * Today. A list missing from the snapshot (deleted, archived or hidden project,
     * deleted tag, or a blob written before the field existed) falls back to Today.
     * @param doneTapTimes when this device's widget checkbox last marked each task
     * done ([WidgetDoneQueue.peekDoneTapTimes]). Local instants only: a synced
     * `doneOn` comes from whichever device completed the task, with its clock.
     * @param nowMs picks the day a Today widget lists ([activeDay]) and ends the
     * done grace of the other lists' rows.
     */
    fun parse(
        json: String,
        pendingDoneTargets: Map<String, Boolean> = emptyMap(),
        selectedSource: WidgetSource? = null,
        doneTapTimes: Map<String, Long> = emptyMap(),
        nowMs: Long = System.currentTimeMillis()
    ): List<WidgetTask> {
        val root = JSONObject(json)
        if (root.optInt("v", -1) != SUPPORTED_VERSION) {
            return emptyList()
        }
        val listTasks = selectedSource?.let { sourceTasks(root, it) }
        val tasksArray = listTasks
            ?: activeDay(root, nowMs).optJSONArray("tasks")
            ?: return emptyList()
        val projectColors = root.optJSONObject("projectColors")
        val result = mutableListOf<WidgetTask>()
        for (i in 0 until tasksArray.length()) {
            val task = tasksArray.getJSONObject(i)
            val id = task.getString("id")
            val isDone = pendingDoneTargets[id] ?: task.optBoolean("isDone", false)
            // Today keeps its done tasks. Any other list shows one only for five
            // seconds after this widget's own checkbox tap, as confirmation; the
            // recent done tasks Angular adds to those lists exist just for that.
            if (listTasks != null && isDone &&
                !isInDoneGrace(doneTapTimes[id] ?: 0L, nowMs)
            ) {
                continue
            }
            // isNull guard: optString maps JSON null to the literal string "null"
            val projectId =
                if (task.isNull("projectId")) null else task.optString("projectId", null)
            val color = projectId?.let { pId ->
                projectColors?.takeIf { !it.isNull(pId) }?.optString(pId, null)
            }
            result.add(
                WidgetTask(
                    id = id,
                    title = task.getString("title"),
                    isDone = isDone,
                    projectColor = color,
                    isPending = task.optBoolean("isPending", false)
                )
            )
        }
        return result
    }

    /**
     * The part of the snapshot describing the day [nowMs] falls in: the snapshot
     * itself until its `validUntil`, then the first `nextDays` entry that has not
     * ended (#11944). Angular writes those in order, each with the day's list as far
     * as the device knew it and its own boundary, so the widget moves on without the
     * app running and still mirrors no calendar rule. Past the last entry, or
     * without the field, it stays the snapshot itself — expired, and labelled so by
     * [headerFor].
     */
    private fun activeDay(root: JSONObject, nowMs: Long): JSONObject {
        val validUntil = root.optLong("validUntil", 0L)
        if (validUntil <= 0L || nowMs < validUntil) {
            return root
        }
        val nextDays = root.optJSONArray("nextDays") ?: return root
        return (0 until nextDays.length())
            .mapNotNull { nextDays.optJSONObject(it) }
            .firstOrNull { nowMs < it.optLong("validUntil", 0L) }
            ?: root
    }

    /** The projects the snapshot offers for the widget's list picker. */
    fun parseProjects(json: String): List<WidgetProject> = parseLists(json, "projects")

    /** The tags the snapshot offers for the widget's list picker. */
    fun parseTags(json: String): List<WidgetProject> = parseLists(json, "tags")

    private fun parseLists(json: String, field: String): List<WidgetProject> {
        val root = JSONObject(json)
        if (root.optInt("v", -1) != SUPPORTED_VERSION) {
            return emptyList()
        }
        val lists = root.optJSONArray(field) ?: return emptyList()
        return (0 until lists.length()).mapNotNull { i ->
            lists.getJSONObject(i).takeIf(::isUsableList)?.let {
                WidgetProject(it.getString("id"), it.getString("title"))
            }
        }
    }

    /**
     * Whether [source] is a usable list in the snapshot — the same check [parse]
     * uses, so header, taps and rows always fall back to Today together.
     */
    fun isAvailable(json: String, source: WidgetSource): Boolean {
        val root = JSONObject(json)
        return root.optInt("v", -1) == SUPPORTED_VERSION && sourceTasks(root, source) != null
    }

    /**
     * The title of a project or tag widget's list, or null when it is not usable
     * in the snapshot (or for Overdue, whose header is a native string).
     */
    fun listTitle(json: String, source: WidgetSource): String? {
        val root = JSONObject(json)
        if (root.optInt("v", -1) != SUPPORTED_VERSION) {
            return null
        }
        return when (source) {
            is WidgetSource.Project -> usableList(root, "projects", source.id)
            is WidgetSource.Tag -> usableList(root, "tags", source.id)
            WidgetSource.Overdue -> null
        }?.getString("title")
    }

    /** The checkbox action for [task], from its DISPLAYED state (pending overlay included). */
    fun checkboxActionFor(task: WidgetTask): WidgetCheckboxAction = when {
        task.isPending -> WidgetCheckboxAction.OPEN_APP
        task.isDone -> WidgetCheckboxAction.MARK_UNDONE
        else -> WidgetCheckboxAction.MARK_DONE
    }

    /** Whether a done tap at [tappedAtMs] (0 = unknown) still keeps its row listed. */
    fun isInDoneGrace(tappedAtMs: Long, nowMs: Long): Boolean =
        tappedAtMs > 0L && nowMs < tappedAtMs + PROJECT_DONE_TASK_GRACE_MS

    /** Whether a project-open request queued at [queuedAtMs] may still be acted on. */
    fun isProjectOpenRequestFresh(queuedAtMs: Long, nowMs: Long): Boolean =
        queuedAtMs > 0L && nowMs >= queuedAtMs && nowMs - queuedAtMs < PROJECT_OPEN_REQUEST_TTL_MS

    private fun sourceTasks(root: JSONObject, source: WidgetSource): JSONArray? =
        when (source) {
            is WidgetSource.Project -> usableList(root, "projects", source.id)?.optJSONArray("tasks")
            is WidgetSource.Tag -> usableList(root, "tags", source.id)?.optJSONArray("tasks")
            WidgetSource.Overdue -> root.optJSONArray("overdue")
        }

    private fun usableList(root: JSONObject, field: String, id: String): JSONObject? {
        val lists = root.optJSONArray(field) ?: return null
        return (0 until lists.length())
            .map { lists.getJSONObject(it) }
            .firstOrNull { !it.isNull("id") && it.optString("id") == id }
            ?.takeIf(::isUsableList)
    }

    private fun isUsableList(list: JSONObject): Boolean =
        !list.isNull("id") && list.optString("id").isNotEmpty() &&
            !list.isNull("title") && list.optString("title").isNotEmpty() &&
            list.optJSONArray("tasks") != null

    /**
     * Puts the title captures from [CaptureInbox.pendingJson] (widget quick adds)
     * above the snapshot, newest first like the add bar's add-to-top. A capture
     * with a `projectId` (quick add on a project widget) is listed only on widgets
     * showing that project; one without, only on Today widgets — a tag or Overdue
     * widget's quick add goes to Today, so it lists none. This follows the
     * import contract (AndroidCaptureImportService), which files a capture in its
     * project when that project is still usable and in Today otherwise. The
     * capture id becomes the task id, so one already in the snapshot (imported,
     * not yet acknowledged) shows once.
     */
    fun withPendingCaptures(
        tasks: List<WidgetTask>,
        capturesJson: String,
        selectedSource: WidgetSource? = null
    ): List<WidgetTask> {
        if (selectedSource != null && selectedSource !is WidgetSource.Project) {
            return tasks
        }
        val selectedProjectId = (selectedSource as? WidgetSource.Project)?.id
        val known = tasks.mapTo(HashSet()) { it.id }
        val captures = JSONArray(capturesJson)
        val pending = (0 until captures.length())
            .map { captures.getJSONObject(it) }
            .filter { it.getString("id") !in known }
            // Each widget lists the quick adds headed for what it shows: its
            // project, or Today for captures without one. isNull: optString
            // maps JSON null to the string "null".
            .filter {
                val target = if (it.isNull("projectId")) null else it.optString("projectId", null)
                target == selectedProjectId
            }
            .map {
                WidgetTask(
                    id = it.getString("id"),
                    title = it.getString("title"),
                    isDone = false,
                    projectColor = null,
                    isPending = true
                )
            }
        return pending.asReversed() + tasks
    }

    /**
     * The `currentTask` field, or null when nothing is tracked (locally or, via
     * SuperSync tracking-presence, remotely) — same degrade-to-null contract as
     * every other field here, never a title-less stub. Also null once the session's
     * `expiresAt` has passed at [nowMs].
     */
    fun parseCurrentTask(json: String, nowMs: Long): WidgetCurrentTask? {
        return try {
            val root = JSONObject(json)
            if (root.optInt("v", -1) != SUPPORTED_VERSION) {
                return null
            }
            val task = root.optJSONObject("currentTask") ?: return null
            // A remote session carries its own deadline: JS cannot expire it once the
            // process is gone, and a saved blob would otherwise read "tracking" forever.
            if (task.has("expiresAt") && nowMs >= task.getLong("expiresAt")) {
                return null
            }
            WidgetCurrentTask(
                title = task.getString("title"),
                deviceLabel = task.optString("deviceLabel", "")
            )
        } catch (e: Exception) {
            null
        }
    }

    /**
     * Reads only the staleness stamp of the day [nowMs] falls in ([activeDay]) — the
     * task list is loaded separately, in the RemoteViewsFactory, while the header
     * lives in the provider's RemoteViews.
     *
     * Every field degrades independently to null rather than to a plausible-looking
     * default: a defaulted stamp is indistinguishable from a real one and would make
     * the widget assert a verdict it cannot support.
     */
    fun parseMeta(json: String, nowMs: Long): WidgetMeta {
        return try {
            val snapshot = JSONObject(json)
            if (snapshot.optInt("v", -1) != SUPPORTED_VERSION) {
                WidgetMeta(null, null)
            } else {
                val root = activeDay(snapshot, nowMs)
                WidgetMeta(
                    // isNull guard because Android's optString maps JSON null to the
                    // string "null" (the reference org.json this is tested against does
                    // not, so no test can see the difference). Belt-and-braces: without
                    // it "null" would simply fail dayStrToMs and still yield Outdated.
                    dayStr = if (root.isNull("dayStr")) null
                    else root.optString("dayStr").takeIf { it.isNotEmpty() },
                    // takeIf, not optLong's default: absent and JSON-null both yield 0L,
                    // which is a real instant (1970) and would read as "expired long ago".
                    // Missing must mean unknown.
                    validUntil = root.optLong("validUntil", 0L).takeIf { it > 0L }
                )
            }
        } catch (e: Exception) {
            WidgetMeta(null, null)
        }
    }

    /**
     * The entire staleness verdict: has the snapshot outlived the day it describes?
     *
     * Angular ships the boundary instant, so no calendar rules are mirrored here — see
     * AndroidWidgetData.validUntil. Without a usable stamp we cannot know, and an
     * unknown day must not be reported as expired: the rows are still the best we have.
     */
    fun isSnapshotStale(meta: WidgetMeta, nowMs: Long): Boolean =
        meta.validUntil != null && nowMs >= meta.validUntil

    /**
     * The whole #9098 decision, Context-free so it can be tested: which header does this
     * stamp justify? A stale snapshot whose day we cannot read still must not be called
     * "Today" — losing the label is not a licence to lie.
     */
    fun headerFor(meta: WidgetMeta, nowMs: Long): WidgetHeader =
        if (!isSnapshotStale(meta, nowMs)) WidgetHeader.Today
        else WidgetHeader.Outdated(meta.dayStr?.let { dayStrToMs(it) })

    /**
     * Local-midnight epoch millis for a YYYY-MM-DD day stamp, or null if it is not
     * exactly that. Feeds the header LABEL only, never the verdict.
     *
     * Strict on purpose: SimpleDateFormat is lenient by default, so "2026-02-30" would
     * roll into March and "2026-07-17garbage" would parse as a prefix — both would show
     * a confidently wrong day. Locale.US pins the Gregorian calendar and ASCII digits;
     * the device default could be a Buddhist or Persian calendar and misread the stamp.
     */
    fun dayStrToMs(dayStr: String): Long? = try {
        val fmt = SimpleDateFormat(DAY_STR_PATTERN, Locale.US).apply { isLenient = false }
        fmt.parse(dayStr)?.takeIf { fmt.format(it) == dayStr }?.time
    } catch (e: Exception) {
        null
    }
}
