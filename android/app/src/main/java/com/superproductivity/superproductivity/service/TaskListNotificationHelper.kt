package com.superproductivity.superproductivity.service

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.CapacitorMainActivity
import com.superproductivity.superproductivity.R
import com.superproductivity.superproductivity.receiver.TaskListActionReceiver
import com.superproductivity.superproductivity.widget.WidgetData
import com.superproductivity.superproductivity.widget.WidgetDoneQueue
import com.superproductivity.superproductivity.widget.WidgetHeader
import com.superproductivity.superproductivity.widget.WidgetTask

/**
 * Opt-in ongoing notification group that lists today's open tasks on the
 * lock screen / notification shade, each with a Done action (#4787).
 *
 * Reuses the `widget_data` KeyValStore snapshot pushed for the home screen
 * widget and the [WidgetDoneQueue] delivery path, so a Done tap lands in the
 * same single queue Angular already drains (peek/ack), works while the app
 * process is dead, and stays a local-only feature.
 *
 * Refresh is driven from [JavaScriptInterface]'s `updateWidget()`, which
 * Angular calls after every snapshot push, so this helper never needs its
 * own data plumbing.
 */
object TaskListNotificationHelper {
    const val TAG = "TaskListNotifHelper"
    const val CHANNEL_ID = "sp_tasks_channel"
    const val GROUP_KEY = "sp_tasks_group"

    /** One fixed id per row — the tag ([TAG_PREFIX] + task id) carries the task id. */
    const val NOTIFICATION_ID = 1006
    const val SUMMARY_NOTIFICATION_ID = 1007

    /** Notification tag prefix; the task id is appended. */
    const val TAG_PREFIX = "tasklist:"

    /** Cap on simultaneously listed tasks; the rest are folded into "+N more". */
    const val MAX_TASKS = 10

    private const val PREFS_NAME = "SuperProductivityTaskListNotif"
    private const val KEY_ENABLED = "ENABLED"
    private const val KEY_DISMISSED_IDS = "DISMISSED_IDS"

    fun isEnabled(context: Context): Boolean =
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_ENABLED, false)

    fun setEnabled(context: Context, enabled: Boolean) {
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_ENABLED, enabled)
            .apply()
        if (enabled) {
            refresh(context)
        } else {
            cancelAll(context)
        }
    }

    fun createChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Today's tasks",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Lists today's open tasks with a Done button, also on the lock screen"
                setShowBadge(false)
                lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
            }
            val notificationManager = context.getSystemService(NotificationManager::class.java)
            notificationManager?.createNotificationChannel(channel)
        }
    }

    /**
     * Re-posts the task list from the latest `widget_data` snapshot.
     * Self-gated on [isEnabled]: safe to call from every snapshot push.
     */
    fun refresh(context: Context) {
        if (!isEnabled(context)) {
            return
        }
        createChannel(context)

        val json = try {
            (context.applicationContext as App).keyValStore.get(WidgetData.KEYVAL_KEY, "{}")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read widget_data snapshot", e)
            return
        }

        val pendingDone = WidgetDoneQueue.peek(context)
        val tasks = try {
            WidgetData.parse(json, pendingDoneTargets = pendingDone)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to parse widget_data snapshot", e)
            return
        }

        // A row the user swiped away stays hidden while that task stays undone;
        // ids of tasks that left the undone set are pruned so re-opening one
        // brings its row back.
        val dismissed = readDismissed(context)
        val (visible, liveDismissed) = visibleTasks(tasks, dismissed)
        if (liveDismissed.size != dismissed.size) {
            writeDismissed(context, liveDismissed)
        }

        if (visible.isEmpty()) {
            cancelAll(context)
            return
        }
        val shown = visible.take(MAX_TASKS)
        val overflow = visible.size - shown.size
        val shownIds = shown.mapTo(HashSet()) { it.id }

        val nm = context.getSystemService(NotificationManager::class.java) ?: return

        // Reconcile: cancel rows for tasks that are done, dismissed, or dropped
        // out of the visible window since the last refresh.
        nm.activeNotifications
            .filter { it.tag?.startsWith(TAG_PREFIX) == true }
            .forEach { sbn ->
                val taskId = sbn.tag!!.removePrefix(TAG_PREFIX)
                if (taskId !in shownIds) {
                    nm.cancel(sbn.tag, sbn.id)
                }
            }

        shown.forEachIndexed { index, task ->
            nm.notify(TAG_PREFIX + task.id, NOTIFICATION_ID, buildTaskNotification(context, task, index))
        }

        val nowMs = System.currentTimeMillis()
        val header = WidgetData.headerFor(WidgetData.parseMeta(json, nowMs), nowMs)
        nm.notify(SUMMARY_NOTIFICATION_ID, buildSummary(context, visible.size, overflow, header))
    }

    /**
     * Which snapshot tasks get a notification row, and which dismissed ids are
     * still live. Context-free so the decision is unit-testable — the provider
     * has no Robolectric, so a verdict left inside [refresh] could ship
     * inverted and green (same rationale as [WidgetData.headerFor]).
     *
     * Returns the open, non-pending, non-dismissed tasks in list order, paired
     * with the dismissed ids still backed by an undone task.
     */
    internal fun visibleTasks(
        tasks: List<WidgetTask>,
        dismissed: Set<String>
    ): Pair<List<WidgetTask>, Set<String>> {
        val undone = tasks.filter { !it.isDone && !it.isPending }
        val undoneIds = undone.mapTo(HashSet()) { it.id }
        val liveDismissed = dismissed.filter { it in undoneIds }.toSet()
        return undone.filter { it.id !in liveDismissed } to liveDismissed
    }

    /** Records a swipe-dismiss so the row stays hidden while the task stays undone. */
    fun dismissTask(context: Context, taskId: String) {
        val dismissed = readDismissed(context)
        writeDismissed(context, dismissed + taskId)
        NotificationManagerCompat.from(context).cancel(TAG_PREFIX + taskId, NOTIFICATION_ID)
    }

    fun cancelAll(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        nm.activeNotifications
            .filter { it.tag?.startsWith(TAG_PREFIX) == true }
            .forEach { nm.cancel(it.tag, it.id) }
        nm.cancel(SUMMARY_NOTIFICATION_ID)
    }

    private fun buildTaskNotification(
        context: Context,
        task: WidgetTask,
        index: Int
    ): android.app.Notification {
        // Tap opens the app at this task. REMINDER_TYPE "DUE_DATE" is used so
        // the frontend navigates without dismissing a task reminder (#4787).
        val contentIntent = Intent(context, CapacitorMainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("REMINDER_TASK_ID", task.id)
            putExtra("REMINDER_TYPE", "DUE_DATE")
        }
        val contentPendingIntent = PendingIntent.getActivity(
            context,
            task.id.hashCode(),
            contentIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val doneIntent = Intent(context, TaskListActionReceiver::class.java).apply {
            action = TaskListActionReceiver.ACTION_DONE
            putExtra(TaskListActionReceiver.EXTRA_TASK_ID, task.id)
        }
        val donePendingIntent = PendingIntent.getBroadcast(
            context,
            task.id.hashCode(),
            doneIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val dismissIntent = Intent(context, TaskListActionReceiver::class.java).apply {
            action = TaskListActionReceiver.ACTION_DISMISS
            putExtra(TaskListActionReceiver.EXTRA_TASK_ID, task.id)
        }
        val dismissPendingIntent = PendingIntent.getBroadcast(
            context,
            task.id.hashCode(),
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_sp)
            .setContentTitle(task.title)
            .setContentIntent(contentPendingIntent)
            .setDeleteIntent(dismissPendingIntent)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setGroup(GROUP_KEY)
            .setSortKey(index.toString().padStart(3, '0'))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .addAction(0, "Done", donePendingIntent)
            .build()
    }

    private fun buildSummary(
        context: Context,
        openCount: Int,
        overflow: Int,
        header: WidgetHeader
    ): android.app.Notification {
        val title = when (header) {
            is WidgetHeader.Today -> "Today's tasks"
            is WidgetHeader.Outdated -> "Tasks (outdated)"
        }
        val contentIntent = Intent(context, CapacitorMainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPendingIntent = PendingIntent.getActivity(
            context,
            SUMMARY_NOTIFICATION_ID,
            contentIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val text = if (overflow > 0) {
            "$openCount open tasks (first $MAX_TASKS shown)"
        } else {
            "$openCount open tasks"
        }
        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_sp)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(contentPendingIntent)
            .setAutoCancel(false)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setGroup(GROUP_KEY)
            .setGroupSummary(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build()
    }

    private fun readDismissed(context: Context): Set<String> =
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getStringSet(KEY_DISMISSED_IDS, emptySet())
            ?.toSet() ?: emptySet()

    private fun writeDismissed(context: Context, ids: Set<String>) {
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putStringSet(KEY_DISMISSED_IDS, ids)
            .apply()
    }
}
