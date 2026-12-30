package com.superproductivity.superproductivity.service

import android.content.Context
import android.util.Log
import com.superproductivity.superproductivity.widget.RemoteTaskChange
import com.superproductivity.superproductivity.widget.RemoteTaskChanges
import java.util.TimeZone

private const val TAG = "ReminderSyncHelper"
private const val DUE_DAY_SUFFIX = "_dueday"
// Must match the frontend deadline effect (mobile-notification.effects.ts) so both
// paths replace one alarm instead of scheduling two.
private const val DEADLINE_SUFFIX = "_deadline"

/**
 * Title the parsers give a reminder whose source has none, such as an op that
 * only moves the reminder (setDeadline never carries a title).
 */
internal const val UNTITLED_REMINDER_TITLE = "Task reminder"

/**
 * A reminder detected from sync operations that should be scheduled as an AlarmManager alarm.
 */
data class ReminderToSchedule(
    val taskId: String,
    val title: String,
    val remindAt: Long,
    val isDeadline: Boolean
)

/** Reminder id as the app keys alarms (mobile-notification.effects.ts). */
internal fun reminderIdOf(reminder: ReminderToSchedule): String =
    if (reminder.isDeadline) deadlineReminderIdOf(reminder.taskId) else reminder.taskId

internal fun dueDayReminderIdOf(taskId: String): String = taskId + DUE_DAY_SUFFIX

internal fun deadlineReminderIdOf(taskId: String): String = taskId + DEADLINE_SUFFIX

/** Reminder id of a task's alarm of [reminderType] (TASK, DEADLINE or DUE_DATE). */
internal fun reminderIdOfType(taskId: String, reminderType: String): String = when (reminderType) {
    "DEADLINE" -> deadlineReminderIdOf(taskId)
    "DUE_DATE" -> dueDayReminderIdOf(taskId)
    else -> taskId
}

internal fun taskIdOfReminderId(reminderId: String): String =
    reminderId.removeSuffix(DEADLINE_SUFFIX).removeSuffix(DUE_DAY_SUFFIX)

/**
 * Cancel all reminder variants (standard, due-day, deadline) for a task.
 * Each cancellation is independent — one failure won't block the other.
 */
fun cancelRemindersForTask(context: Context, taskId: String) {
    val notificationId = SuperSyncBackgroundProvider.generateNotificationId(taskId)
    val dueDayNotificationId = SuperSyncBackgroundProvider.generateNotificationId(taskId + DUE_DAY_SUFFIX)
    val deadlineNotificationId = SuperSyncBackgroundProvider.generateNotificationId(taskId + DEADLINE_SUFFIX)
    try {
        ReminderNotificationHelper.cancelReminder(context, notificationId)
        Log.d(TAG, "Cancelled standard reminder for $taskId (id=$notificationId)")
    } catch (e: Exception) {
        Log.w(TAG, "Failed to cancel standard reminder for $taskId", e)
    }
    try {
        ReminderNotificationHelper.cancelReminder(context, dueDayNotificationId)
        Log.d(TAG, "Cancelled dueday reminder for $taskId (id=$dueDayNotificationId)")
    } catch (e: Exception) {
        Log.w(TAG, "Failed to cancel dueday reminder for $taskId", e)
    }
    try {
        ReminderNotificationHelper.cancelReminder(context, deadlineNotificationId)
        Log.d(TAG, "Cancelled deadline reminder for $taskId (id=$deadlineNotificationId)")
    } catch (e: Exception) {
        Log.w(TAG, "Failed to cancel deadline reminder for $taskId", e)
    }
    // Each cancel above can still see the task's other notifications listed;
    // checked together, the summary goes when they were the last ones.
    ReminderNotificationHelper.cancelSummaryIfOrphaned(
        context,
        setOf(notificationId, dueDayNotificationId, deadlineNotificationId),
    )
}

/** Cancel the single alarm keyed by [reminderId]. No-op on failure — logs and continues. */
internal fun cancelReminderById(context: Context, reminderId: String) {
    try {
        ReminderNotificationHelper.cancelReminder(
            context, SuperSyncBackgroundProvider.generateNotificationId(reminderId)
        )
    } catch (e: Exception) {
        Log.w(TAG, "Failed to cancel a reminder", e)
    }
}

/**
 * Schedule an AlarmManager alarm from a sync-detected reminder.
 * [useAlarmStyle] mirrors the user's setting; like the app
 * (capacitor-reminder.service.ts), alarm-style reminders are also ongoing.
 * A reminder synced without a title keeps the one its task's alarm has.
 * No-op on failure — logs and continues.
 */
fun scheduleReminderFromSync(context: Context, reminder: ReminderToSchedule, useAlarmStyle: Boolean) {
    try {
        val reminderId = reminderIdOf(reminder)
        val notificationId = SuperSyncBackgroundProvider.generateNotificationId(reminderId)
        val reminderType = if (reminder.isDeadline) "DEADLINE" else "TASK"
        // Only the title depends on the store read, so it must not cost the alarm
        val title = if (reminder.title == UNTITLED_REMINDER_TITLE) {
            runCatching {
                knownTitleOf(
                    reminder.taskId,
                    ReminderAlarmStore.getAll(context),
                    ReminderNotificationHelper.shownTitlesOf(context, reminder.taskId),
                )
            }.getOrDefault(UNTITLED_REMINDER_TITLE)
        } else {
            reminder.title
        }
        ReminderNotificationHelper.scheduleReminder(
            context, notificationId, reminderId, reminder.taskId, title,
            reminderType, reminder.remindAt, useAlarmStyle = useAlarmStyle, isOngoing = useAlarmStyle
        )
    } catch (e: Exception) {
        Log.w(TAG, "Failed to schedule reminder for task=${reminder.taskId}", e)
    }
}

/**
 * Title for a reminder synced without one, so the notification keeps naming the
 * task instead of showing the generic title (#12112): the title a pending alarm
 * of the same task has, usually armed by the app, else one of [shownTitles], the
 * task's reminders on screen. An alarm that already rang is no longer stored,
 * but its notification often still shows, as when a deadline reminder is
 * snoozed on another device.
 */
internal fun knownTitleOf(
    taskId: String,
    storedAlarms: List<ReminderAlarmStore.AlarmData>,
    shownTitles: List<String> = emptyList(),
): String =
    (storedAlarms.filter { it.relatedId == taskId }.map { it.title } + shownTitles)
        .firstOrNull { it.isNotBlank() && it != UNTITLED_REMINDER_TITLE }
        ?: UNTITLED_REMINDER_TITLE

/**
 * Result from a background sync provider's reminder change detection.
 *
 * @param taskIdsToCancel Task IDs whose alarms ALL go (deleted, done, archived)
 * @param remindersToSchedule The latest time these ops set for each reminder,
 *   past ones included so they still supersede an earlier op's cancel; only
 *   [ReminderChangeResult.remindersToArm] get alarms
 * @param latestSeq The latest server sequence number processed
 * @param hasMore Whether more operations are available (pagination)
 * @param unreadableTaskIds Task IDs touched by encrypted ops whose payload could
 *   not be decrypted (e.g. no cached key for a new desktop session), so their
 *   reminder changes are unknown
 * @param reminderIdsToCancel Single alarms to cancel (their reminder ids), for
 *   ops that clear one reminder kind and leave the task's other alarms (#10618)
 */
data class ReminderChangeResult(
    val taskIdsToCancel: Set<String>,
    val remindersToSchedule: List<ReminderToSchedule>,
    val latestSeq: Long,
    val hasMore: Boolean,
    val unreadableTaskIds: Set<String> = emptySet(),
    val reminderIdsToCancel: Set<String> = emptySet(),
    /**
     * Repeat configs whose future occurrences this page disarmed (deleted,
     * paused, reminder cleared). Occurrence ids are `rpt_<cfgId>_<day>`, so
     * a fired alarm can be judged stale without a second download.
     */
    val repeatCfgIdsRemoved: Set<String> = emptySet(),
    /** Repeat-config cache after folding this page's ops onto the cache passed in. */
    val nextRepeatState: RepeatCfgSyncState = RepeatCfgSyncState.EMPTY,
    /** Configs explicitly deleted on this page, as they were when their tasks were detached. */
    val detachedSeries: RepeatCfgSyncState = RepeatCfgSyncState.EMPTY,
    /** For the widget: folds this page's task ops onto the changes it already has. */
    val foldTaskChanges: (RemoteTaskChanges) -> Map<String, RemoteTaskChange> = { it.byTaskId },
) {
    /**
     * Reminders to arm alarms for: those of [remindersToSchedule] still ahead.
     * A past one already fired, or the app's reminder dialog shows it.
     */
    fun remindersToArm(nowMs: Long): List<ReminderToSchedule> = remindersToSchedule.filter { it.remindAt > nowMs }

    /**
     * Fire-time check for one alarm: was it cancelled (deleted/done, or its own
     * kind dismissed/unscheduled) or moved to another time by these ops?
     *
     * A reminder these ops (re)schedule for the alarm's own slot decides first:
     * an op may cancel a task's alarms and set one slot again (an LWW snapshot
     * that sets remindAt and clears the absent deadlineRemindAt, or an
     * unschedule and its UNDO), so the slot's latest schedule is current.
     * A moved alarm is never dropped: one moved later is armed again for that
     * time, as the worker that would arm it may first run after it has passed;
     * one moved to a time already past rings now, the reminder being due.
     * Match on the kind: a task can have both a standard and a deadline
     * reminder with different times — don't let one suppress the other.
     * DUE_DATE alarms skip that step: sync never carries a due-day reminder.
     *
     * @param triggerAtMs the alarm's scheduled trigger time, 0 when unknown
     * @param nowMs when it fired
     */
    fun checkFiredAlarm(taskId: String, triggerAtMs: Long, reminderType: String, nowMs: Long): FiredAlarmCheck {
        if (reminderType != "DUE_DATE") {
            val isDeadline = reminderType == "DEADLINE"
            val current = remindersToSchedule.firstOrNull {
                it.taskId == taskId && it.isDeadline == isDeadline
            }
            if (current != null) {
                val isMovedLater = triggerAtMs > 0L && current.remindAt != triggerAtMs && current.remindAt > nowMs
                return if (isMovedLater) FiredAlarmCheck.Rearm(current.remindAt) else FiredAlarmCheck.Ring
            }
        }
        if (taskId in taskIdsToCancel || reminderIdOfType(taskId, reminderType) in reminderIdsToCancel) {
            return FiredAlarmCheck.Drop
        }
        // Series-level removal only reaches alarms pre-scheduled from the config
        // (always "TASK"). An instance the config already created keeps its own
        // reminder and deadline under the same occurrence id.
        if (reminderType != "TASK") return FiredAlarmCheck.Ring
        val occurrence = parseRepeatOccurrenceId(taskId) ?: return FiredAlarmCheck.Ring
        val repeatCfgId = occurrence.cfgId
        if (repeatCfgId !in repeatCfgIdsRemoved) return FiredAlarmCheck.Ring
        // A pause until a day removes only the occurrences before that day.
        if (nextRepeatState.isArmedOn(repeatCfgId, occurrence.day)) return FiredAlarmCheck.Ring
        // A deleted config detaches its instances; judge them by its last known state.
        val state = if (nextRepeatState.byId(repeatCfgId) == null) detachedSeries else nextRepeatState
        return if (isLiveRepeatInstance(taskId, state, TimeZone.getDefault())) FiredAlarmCheck.Ring else FiredAlarmCheck.Drop
    }
}

/** What a fired alarm does, by the ops since the worker's cursor ([ReminderChangeResult.checkFiredAlarm]). */
sealed interface FiredAlarmCheck {
    /** Show it: current, or moved to a time already past. */
    data object Ring : FiredAlarmCheck
    /** Drop it: deleted, done, or its kind dismissed or unscheduled. */
    data object Drop : FiredAlarmCheck
    /** Arm it again for [atMs]: moved to a later time. */
    data class Rearm(val atMs: Long) : FiredAlarmCheck
}

/**
 * Fire-time check of one alarm against [cold], ops read with cached keys only.
 * If an op of the task could not be read, [derive] reads them again with a
 * derived key and decides: the unread op may cancel the alarm, or reschedule
 * it after a cancel [cold] could read (an unschedule and its UNDO from a
 * desktop session this phone has no key for yet). Without a derived result
 * in time, [cold] decides.
 */
internal suspend fun resolveFiredAlarm(
    cold: ReminderChangeResult,
    taskId: String,
    triggerAtMs: Long,
    reminderType: String,
    nowMs: Long,
    derive: suspend () -> ReminderChangeResult?,
): FiredAlarmCheck {
    val check = cold.checkFiredAlarm(taskId, triggerAtMs, reminderType, nowMs)
    if (taskId !in cold.unreadableTaskIds) return check
    return derive()?.checkFiredAlarm(taskId, triggerAtMs, reminderType, nowMs) ?: check
}

/**
 * Interface for background sync providers that can detect reminder-relevant changes.
 *
 * Currently implemented for SuperSync (lightweight operation-based API).
 * WebDAV/Nextcloud have no op API and read the whole sync file instead, so they
 * diff reminder state rather than ops ([runFileSyncReminderCheck]).
 */
interface BackgroundSyncProvider {
    /**
     * Fetch task IDs that should have their reminders cancelled since lastSeq.
     *
     * @return ReminderChangeResult on success, null on error (caller should retry later)
     */
    suspend fun fetchReminderChanges(
        baseUrl: String,
        accessToken: String,
        lastSeq: Long,
        limit: Int = 100,
        repeatState: RepeatCfgSyncState = RepeatCfgSyncState.EMPTY,
    ): ReminderChangeResult?
}
