package com.superproductivity.superproductivity.service

import android.content.Context
import android.util.Log
import kotlin.math.abs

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

/**
 * Port of TypeScript generateNotificationId() from android-notification-id.util.ts.
 * Must produce identical output for the same input string.
 */
fun generateNotificationId(reminderId: String): Int {
    var hash = 0
    for (char in reminderId) hash = (hash shl 5) - hash + char.code
    // toLong() before abs(): in Kotlin abs(Int.MIN_VALUE) stays negative.
    return (abs(hash.toLong()) % 2147483647).toInt()
}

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
    val notificationId = generateNotificationId(taskId)
    val dueDayNotificationId = generateNotificationId(taskId + DUE_DAY_SUFFIX)
    val deadlineNotificationId = generateNotificationId(taskId + DEADLINE_SUFFIX)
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
            context, generateNotificationId(reminderId)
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
        val notificationId = generateNotificationId(reminderId)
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
