package com.superproductivity.superproductivity.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import com.superproductivity.superproductivity.service.TaskListNotificationHelper
import com.superproductivity.superproductivity.widget.TaskListWidgetProvider
import com.superproductivity.superproductivity.widget.WidgetDoneQueue

/**
 * Actions on the "Today's tasks" notification rows (#4787).
 *
 * Done is queued through [WidgetDoneQueue] — the same single delivery path
 * the home screen widget uses — so it works while the app is dead and is
 * applied by Angular's existing drain (peek/ack). The drain-request
 * broadcast wakes the live app's effect so a tap applies instantly.
 */
class TaskListActionReceiver : BroadcastReceiver() {

    companion object {
        const val TAG = "TaskListActionReceiver"
        const val ACTION_DONE = "com.superproductivity.TASKLIST_DONE"
        const val ACTION_DISMISS = "com.superproductivity.TASKLIST_DISMISS"
        const val EXTRA_TASK_ID = "task_id"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val taskId = intent.getStringExtra(EXTRA_TASK_ID) ?: return

        when (intent.action) {
            ACTION_DONE -> {
                Log.d(TAG, "Done from tasks notification: taskId=$taskId")
                // Same queue the widget taps write into; the frontend applies
                // the state change via its existing peek/ack drain.
                WidgetDoneQueue.setTarget(context, taskId, true)
                NotificationManagerCompat.from(context).cancel(
                    TaskListNotificationHelper.TAG_PREFIX + taskId,
                    TaskListNotificationHelper.NOTIFICATION_ID
                )
                // Signal a live app to drain now; on a cold start the queue is
                // pulled by the widget-done drain's startWith instead.
                context.sendBroadcast(Intent(TaskListWidgetProvider.ACTION_WIDGET_DONE_DRAIN))
                // Refresh the summary count and group (overlay already hides it).
                TaskListNotificationHelper.refresh(context)
            }

            ACTION_DISMISS -> {
                Log.d(TAG, "Dismiss tasks notification row: taskId=$taskId")
                TaskListNotificationHelper.dismissTask(context, taskId)
                // Update the group summary's open-task count right away.
                TaskListNotificationHelper.refresh(context)
            }
        }
    }
}
