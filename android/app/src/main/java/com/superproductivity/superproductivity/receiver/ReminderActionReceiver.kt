package com.superproductivity.superproductivity.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import com.superproductivity.superproductivity.service.ReminderDoneForegroundService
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
        const val ACTION_SNOOZE_1H = "com.superproductivity.REMINDER_SNOOZE_1H"
        const val ACTION_DONE = "com.superproductivity.REMINDER_DONE"
        /** Ring cap of an alarm-style reminder reached; carries only the notification id. */
        const val ACTION_SILENCE = "com.superproductivity.REMINDER_SILENCE"
        const val ACTION_DONE_DRAIN = "com.superproductivity.superproductivity.REMINDER_DONE_DRAIN"
        const val EXTRA_NOTIFICATION_ID = "notification_id"
        const val EXTRA_REMINDER_ID = "reminder_id"
        const val EXTRA_RELATED_ID = "related_id"
        const val EXTRA_TITLE = "title"
        const val EXTRA_REMINDER_TYPE = "reminder_type"
        const val EXTRA_USE_ALARM_STYLE = "use_alarm_style"
        const val EXTRA_IS_ONGOING = "is_ongoing"

        const val SNOOZE_DURATION_MS = 10 * 60 * 1000L // 10 minutes
        const val SNOOZE_DURATION_1H_MS = 60 * 60 * 1000L // 1 hour
    }

    override fun onReceive(context: Context, intent: Intent) {
        val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1)
        if (intent.action == ACTION_SILENCE) {
            if (notificationId != -1) ReminderNotificationHelper.silenceAfterRingCap(context, notificationId)
            return
        }
        val reminderId = intent.getStringExtra(EXTRA_REMINDER_ID) ?: return
        val relatedId = intent.getStringExtra(EXTRA_RELATED_ID) ?: return
        val title = intent.getStringExtra(EXTRA_TITLE) ?: "Reminder"
        val reminderType = intent.getStringExtra(EXTRA_REMINDER_TYPE) ?: "TASK"
        val useAlarmStyle = intent.getBooleanExtra(EXTRA_USE_ALARM_STYLE, false)
        val isOngoing = intent.getBooleanExtra(EXTRA_IS_ONGOING, false)

        when (intent.action) {
            ACTION_SNOOZE -> {
                Log.d(TAG, "Snooze 10m: notificationId=$notificationId")

                // Dismiss the notification
                if (notificationId != -1) {
                    NotificationManagerCompat.from(context).cancel(notificationId)
                    ReminderNotificationHelper.cancelSummaryIfOrphaned(context, notificationId)
                }

                // Reschedule alarm for 10 minutes from now
                val newTriggerTime = System.currentTimeMillis() + SNOOZE_DURATION_MS
                snooze(context, notificationId, reminderId, relatedId, title, reminderType, useAlarmStyle, isOngoing, newTriggerTime)
            }

            ACTION_SNOOZE_1H -> {
                Log.d(TAG, "Snooze 1h: notificationId=$notificationId")

                // Dismiss the notification
                if (notificationId != -1) {
                    NotificationManagerCompat.from(context).cancel(notificationId)
                    ReminderNotificationHelper.cancelSummaryIfOrphaned(context, notificationId)
                }

                // Reschedule alarm for 1 hour from now
                val newTriggerTime = System.currentTimeMillis() + SNOOZE_DURATION_1H_MS
                snooze(context, notificationId, reminderId, relatedId, title, reminderType, useAlarmStyle, isOngoing, newTriggerTime)
            }

            ACTION_DONE -> {
                Log.d(TAG, "Done tap received")

                // Leave the notification available for retry if persistence fails.
                if (!ReminderDoneQueue.enqueue(context, relatedId)) return

                // Dismiss the notification, then cancel all of the task's alarms and
                // drop them from the alarm store: BootReceiver must not re-schedule
                // them, and a deadline or due-day reminder must not ring for the
                // done task before the app next opens.
                if (notificationId != -1) {
                    NotificationManagerCompat.from(context).cancel(notificationId)
                }
                cancelRemindersForTask(context, relatedId)

                ReminderDoneForegroundService.start(context)
            }
        }
    }

    private fun snooze(
        context: Context,
        notificationId: Int,
        reminderId: String,
        relatedId: String,
        title: String,
        reminderType: String,
        useAlarmStyle: Boolean,
        isOngoing: Boolean,
        newTriggerTime: Long,
    ) {
        ReminderNotificationHelper.scheduleReminder(
            context, notificationId, reminderId, relatedId,
            title, reminderType, newTriggerTime, useAlarmStyle, isOngoing,
        )
        // Queue for frontend to update NgRx state on next app open
        ReminderSnoozeQueue.addSnoozeEvent(context, relatedId, newTriggerTime, reminderType)
        Log.d(TAG, "Snoozed reminder to ${newTriggerTime}")
    }
}
