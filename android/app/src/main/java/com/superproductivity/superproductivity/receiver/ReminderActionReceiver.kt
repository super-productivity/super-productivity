package com.superproductivity.superproductivity.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import com.superproductivity.superproductivity.service.ReminderNotificationHelper
import com.superproductivity.superproductivity.service.cancelRemindersForTask
import com.superproductivity.superproductivity.widget.ReminderDoneQueue
import com.superproductivity.superproductivity.widget.ReminderSnoozeQueue

/**
 * Handles the reminder notification actions in the background. Snooze dismisses
 * the notification and reschedules the alarm; Done dismisses it, cancels the
 * task's alarms and queues the task for the app to mark done.
 */
class ReminderActionReceiver : BroadcastReceiver() {

    companion object {
        const val TAG = "ReminderActionReceiver"
        const val ACTION_SNOOZE = "com.superproductivity.REMINDER_SNOOZE"
        const val ACTION_DONE = "com.superproductivity.REMINDER_DONE"
        /** Ring cap of an alarm-style reminder reached; carries only the notification id. */
        const val ACTION_SILENCE = "com.superproductivity.REMINDER_SILENCE"
        const val EXTRA_NOTIFICATION_ID = "notification_id"
        const val EXTRA_REMINDER_ID = "reminder_id"
        const val EXTRA_RELATED_ID = "related_id"
        const val EXTRA_TITLE = "title"
        const val EXTRA_REMINDER_TYPE = "reminder_type"
        const val EXTRA_USE_ALARM_STYLE = "use_alarm_style"
        const val EXTRA_IS_ONGOING = "is_ongoing"

        const val SNOOZE_DURATION_MS = 10 * 60 * 1000L // 10 minutes

        internal fun snooze(context: Context, intent: Intent, newTriggerTime: Long) {
            val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1)
            val reminderId = intent.getStringExtra(EXTRA_REMINDER_ID) ?: return
            val relatedId = intent.getStringExtra(EXTRA_RELATED_ID) ?: return
            val title = intent.getStringExtra(EXTRA_TITLE) ?: "Reminder"
            val reminderType = intent.getStringExtra(EXTRA_REMINDER_TYPE) ?: "TASK"
            val useAlarmStyle = intent.getBooleanExtra(EXTRA_USE_ALARM_STYLE, false)
            val isOngoing = intent.getBooleanExtra(EXTRA_IS_ONGOING, false)

            if (notificationId != -1) {
                NotificationManagerCompat.from(context).cancel(notificationId)
                ReminderNotificationHelper.cancelSummaryIfOrphaned(context, notificationId)
            }
            ReminderNotificationHelper.scheduleReminder(
                context, notificationId, reminderId, relatedId,
                title, reminderType, newTriggerTime, useAlarmStyle, isOngoing,
            )
            // Queue for frontend to update NgRx state on next app open
            ReminderSnoozeQueue.addSnoozeEvent(context, relatedId, newTriggerTime, reminderType)
            Log.d(TAG, "Snoozed reminder to ${newTriggerTime}")
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1)
        if (intent.action == ACTION_SILENCE) {
            if (notificationId != -1) ReminderNotificationHelper.silenceAfterRingCap(context, notificationId)
            return
        }
        when (intent.action) {
            ACTION_SNOOZE -> snooze(context, intent, System.currentTimeMillis() + SNOOZE_DURATION_MS)
            ACTION_DONE -> {
                val relatedId = intent.getStringExtra(EXTRA_RELATED_ID) ?: return
                Log.d(TAG, "Done: notificationId=$notificationId, relatedId=$relatedId")

                // Dismiss the notification, then cancel all of the task's alarms and
                // drop them from the alarm store: BootReceiver must not re-schedule
                // them, and a deadline or due-day reminder must not ring for the
                // done task before the app next opens.
                if (notificationId != -1) {
                    NotificationManagerCompat.from(context).cancel(notificationId)
                }
                cancelRemindersForTask(context, relatedId)

                // Queue task ID for the frontend to pick up
                ReminderDoneQueue.addTaskId(context, relatedId)
            }
        }
    }
}
