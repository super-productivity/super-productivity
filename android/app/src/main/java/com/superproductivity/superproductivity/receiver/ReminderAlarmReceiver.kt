package com.superproductivity.superproductivity.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.superproductivity.superproductivity.service.BackgroundReminderSettingsStore
import com.superproductivity.superproductivity.service.ReminderNotificationHelper
import com.superproductivity.superproductivity.service.TrackingForegroundService

/**
 * Receives alarm broadcasts and shows reminder notifications.
 */
class ReminderAlarmReceiver : BroadcastReceiver() {

    companion object {
        const val TAG = "ReminderAlarmReceiver"
        const val ACTION_SHOW_REMINDER = "com.superproductivity.ACTION_SHOW_REMINDER"
        const val EXTRA_NOTIFICATION_ID = "notification_id"
        const val EXTRA_REMINDER_ID = "reminder_id"
        const val EXTRA_RELATED_ID = "related_id"
        const val EXTRA_TITLE = "title"
        const val EXTRA_REMINDER_TYPE = "reminder_type"
        const val EXTRA_USE_ALARM_STYLE = "use_alarm_style"
        const val EXTRA_IS_ONGOING = "is_ongoing"
        const val EXTRA_TRIGGER_AT_MS = "trigger_at_ms"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_SHOW_REMINDER) return

        val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1)
        val reminderId = intent.getStringExtra(EXTRA_REMINDER_ID) ?: return
        val relatedId = intent.getStringExtra(EXTRA_RELATED_ID) ?: return
        val title = intent.getStringExtra(EXTRA_TITLE) ?: "Reminder"
        val reminderType = intent.getStringExtra(EXTRA_REMINDER_TYPE) ?: "TASK"
        val useAlarmStyle = intent.getBooleanExtra(EXTRA_USE_ALARM_STYLE, false)
        val isOngoing = intent.getBooleanExtra(EXTRA_IS_ONGOING, false)
        val triggerAtMs = intent.getLongExtra(EXTRA_TRIGGER_AT_MS, 0L)

        Log.d(TAG, "Alarm triggered: id=$notificationId, triggerAt=$triggerAtMs")

        // Reminders disabled (mirrored from the app): every app scheduling path
        // stops then, but alarms SyncReminderWorker set before the setting
        // reached this phone are not tracked by the app and would still ring.
        if (BackgroundReminderSettingsStore.get(context).isDisabled) {
            Log.d(TAG, "Reminders disabled, dropping alarm: id=$notificationId")
            ReminderNotificationHelper.cancelReminder(context, notificationId)
            return
        }

        // Checked when the alarm fires, not by cancelling it when tracking starts:
        // tracking can end natively (notification Pause/Done with the app swiped
        // away) where no JS runs to re-arm a cancelled alarm (#6823). Memory
        // only: a fresh process after a kill has none, and then it rings.
        val trackedTaskId = TrackingForegroundService.currentTaskId.takeIf {
            TrackingForegroundService.isTracking && TrackingForegroundService.resumeAfterRestore
        }
        if (isReminderForTrackedTask(reminderType, relatedId, trackedTaskId)) {
            Log.d(TAG, "Task is being tracked, dropping alarm: id=$notificationId")
            ReminderNotificationHelper.cancelReminder(context, notificationId)
            return
        }

        ReminderNotificationHelper.showNotification(
            context, notificationId, reminderId, relatedId,
            title, reminderType, useAlarmStyle, isOngoing
        )
    }
}

/**
 * A task's own reminder is pointless while its timer runs (#6823). Deadline and
 * due-date reminders still ring, as before.
 */
internal fun isReminderForTrackedTask(
    reminderType: String,
    relatedId: String,
    trackedTaskId: String?,
): Boolean = reminderType == "TASK" && trackedTaskId != null && trackedTaskId == relatedId
