package com.superproductivity.superproductivity.service

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.annotation.VisibleForTesting
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.superproductivity.superproductivity.CapacitorMainActivity
import com.superproductivity.superproductivity.R
import com.superproductivity.superproductivity.receiver.ReminderActionReceiver
import com.superproductivity.superproductivity.receiver.ReminderAlarmReceiver

/**
 * Simple helper for native reminder notifications.
 * Snooze works entirely in background (just reschedules alarm).
 * Tapping notification opens app.
 */
object ReminderNotificationHelper {
    const val TAG = "ReminderNotifHelper"
    const val CHANNEL_ID_ALARM = "sp_reminders_channel"
    const val CHANNEL_ID_REGULAR = "sp_reminders_regular_channel"
    /** Alarm-style reminders move here once their ring cap passes: shown, silent. */
    const val CHANNEL_ID_RANG = "sp_reminders_rang_channel"
    const val GROUP_KEY = "sp_reminders_group"
    const val SUMMARY_NOTIFICATION_ID = Int.MAX_VALUE

    /**
     * How long a posted reminder may take to be listed as active. Android posts
     * asynchronously and may hold a notification ~200 ms for its assistant.
     */
    @VisibleForTesting
    internal const val POST_SETTLE_MS = 5_000L

    /** Orders posting a reminder against removing the summary; see [isSummaryOrphaned]. */
    private val summaryLock = Any()

    /**
     * [SystemClock.elapsedRealtime] of each reminder's last post, by notification
     * id, for posts within [POST_SETTLE_MS]; guarded by [summaryLock].
     */
    private val recentPostAtMs = HashMap<Int, Long>()

    /**
     * Action of the full-screen launch intent attached to alarm-style reminders.
     * Distinct from the tap content intent (which carries no action) so the two
     * PendingIntents never collide: PendingIntent identity is (requestCode,
     * filterEquals(intent)) and extras are NOT part of filterEquals — the same
     * request code with equal filters would overwrite the tap intent's extras.
     */
    const val ACTION_SHOW_REMINDER_FSI = "com.superproductivity.ACTION_SHOW_REMINDER_FSI"

    /**
     * How long an unanswered alarm-style reminder keeps ringing; the same cap as
     * the desktop bell (#11015), so a phone left alone does not ring for hours.
     */
    private const val ALARM_RING_MAX_MS = 10 * 60 * 1000L

    /** Flags of a ringing reminder past [ALARM_RING_MAX_MS]: still shown, silent. */
    @VisibleForTesting
    internal fun silencedFlags(flags: Int): Int =
        (flags and Notification.FLAG_INSISTENT.inv()) or Notification.FLAG_ONLY_ALERT_ONCE

    fun createChannels(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val notificationManager = context.getSystemService(NotificationManager::class.java)

            // Alarm-style channel (louder, more intrusive)
            val alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)

            val alarmAudioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            val alarmChannel = NotificationChannel(
                CHANNEL_ID_ALARM,
                "Reminders (Alarm)",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Alarm-style task reminders with louder sound"
                setShowBadge(true)
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 500, 200, 500, 200, 500)
                setSound(alarmSound, alarmAudioAttributes)
            }
            notificationManager.createNotificationChannel(alarmChannel)

            // Regular notification channel (standard notification sound)
            val notificationSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)

            val notificationAudioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            val regularChannel = NotificationChannel(
                CHANNEL_ID_REGULAR,
                "Reminders",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Task and note reminders"
                setShowBadge(true)
                enableVibration(true)
                setSound(notificationSound, notificationAudioAttributes)
            }
            notificationManager.createNotificationChannel(regularChannel)

            // No sound and no vibration: Android stops a looping alarm only when
            // the update itself has neither (an only-alert-once update on the
            // sounding alarm channel keeps it looping). DEFAULT, not LOW, so the
            // reminder stays on the lock screen.
            val rangChannel = NotificationChannel(
                CHANNEL_ID_RANG,
                "Reminders (Alarm, after ringing)",
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = "Alarm-style reminders that rang 10 minutes without an answer"
                setShowBadge(true)
                enableVibration(false)
                setSound(null, null)
            }
            notificationManager.createNotificationChannel(rangChannel)
        }
    }

    fun scheduleReminder(
        context: Context,
        notificationId: Int,
        reminderId: String,
        relatedId: String,
        title: String,
        reminderType: String,
        triggerAtMs: Long,
        useAlarmStyle: Boolean = false,
        isOngoing: Boolean = false
    ) {
        Log.d(TAG, "Scheduling reminder: id=$notificationId, useAlarmStyle=$useAlarmStyle")

        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

        val intent = Intent(context, ReminderAlarmReceiver::class.java).apply {
            action = ReminderAlarmReceiver.ACTION_SHOW_REMINDER
            putExtra(ReminderAlarmReceiver.EXTRA_NOTIFICATION_ID, notificationId)
            putExtra(ReminderAlarmReceiver.EXTRA_REMINDER_ID, reminderId)
            putExtra(ReminderAlarmReceiver.EXTRA_RELATED_ID, relatedId)
            putExtra(ReminderAlarmReceiver.EXTRA_TITLE, title)
            putExtra(ReminderAlarmReceiver.EXTRA_REMINDER_TYPE, reminderType)
            putExtra(ReminderAlarmReceiver.EXTRA_USE_ALARM_STYLE, useAlarmStyle)
            putExtra(ReminderAlarmReceiver.EXTRA_IS_ONGOING, isOngoing)
            putExtra(ReminderAlarmReceiver.EXTRA_TRIGGER_AT_MS, triggerAtMs)
        }

        val pendingIntent = PendingIntent.getBroadcast(
            context,
            notificationId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
                // Default on Android 14+ fresh installs. The app shows a hint where
                // reminders are set; ExactAlarmPermissionReceiver re-registers these
                // as exact once the user grants the permission.
                Log.d(TAG, "Exact alarms not permitted, scheduling inexact: id=$notificationId")
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
            } else {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
            }
            // Persist alarm data for re-registration after reboot
            ReminderAlarmStore.save(
                context, notificationId, reminderId, relatedId,
                title, reminderType, triggerAtMs, useAlarmStyle, isOngoing
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to schedule reminder", e)
        }
    }

    /**
     * Re-registers every future alarm persisted in [ReminderAlarmStore].
     * Shared by the reboot/app-update path and the exact-alarm permission grant
     * path; [scheduleReminder] picks exact vs. inexact delivery from the
     * current permission state, and re-using the same request code replaces
     * any alarm that is still pending. Past-due entries are dropped by
     * [ReminderAlarmStore.getAll], so already-fired reminders don't re-fire.
     *
     * @return number of alarms re-registered
     */
    fun rescheduleAllFromStore(context: Context): Int {
        val alarms = ReminderAlarmStore.getAll(context)
        for (alarm in alarms) {
            Log.d(TAG, "Re-scheduling alarm: id=${alarm.notificationId}")
            scheduleReminder(
                context,
                alarm.notificationId,
                alarm.reminderId,
                alarm.relatedId,
                alarm.title,
                alarm.reminderType,
                alarm.triggerAtMs,
                alarm.useAlarmStyle,
                alarm.isOngoing
            )
        }
        return alarms.size
    }

    fun cancelReminder(context: Context, notificationId: Int) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, ReminderAlarmReceiver::class.java).apply {
            action = ReminderAlarmReceiver.ACTION_SHOW_REMINDER
        }
        val pendingIntent = PendingIntent.getBroadcast(
            context, notificationId, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        alarmManager.cancel(pendingIntent)
        NotificationManagerCompat.from(context).cancel(notificationId)
        ReminderAlarmStore.remove(context, notificationId)
        cancelSummaryIfOrphaned(context, notificationId)
    }

    /**
     * Removes the group summary once no reminder is left beside it. Android keeps
     * an app-posted summary when the app cancels its last reminder (Done or Snooze
     * action, task done or rescheduled) and then shows the summary on its own: a
     * bare "Task reminders" notification without a task (#12112).
     */
    fun cancelSummaryIfOrphaned(context: Context, cancelledId: Int) =
        cancelSummaryIfOrphaned(context, setOf(cancelledId))

    /** As above, for reminders cancelled together, such as all of a task's. */
    fun cancelSummaryIfOrphaned(context: Context, cancelledIds: Set<Int>) {
        try {
            synchronized(summaryLock) {
                // They go anyway, so their posts no longer hold the summary back.
                recentPostAtMs.keys.removeAll(cancelledIds)
                val nm = context.getSystemService(NotificationManager::class.java) ?: return
                val groupIds = nm.activeNotifications
                    .filter { it.notification.group == GROUP_KEY }
                    .map { it.id }
                val nowMs = SystemClock.elapsedRealtime()
                if (isSummaryOrphaned(groupIds, cancelledIds, recentPostAtMs, nowMs)) {
                    NotificationManagerCompat.from(context).cancel(SUMMARY_NOTIFICATION_ID)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Could not check for remaining reminders", e)
        }
    }

    /**
     * True when the reminder group's active notifications [groupIds] hold the
     * summary and no reminder but [cancelledIds]. Those still count as gone:
     * cancel() is asynchronous, so a reminder cancelled a moment ago can still be
     * listed. A summary not listed yet may be on its way with a new reminder, so
     * it is left alone.
     *
     * Removing a summary also removes every reminder of its group, including one
     * Android has queued but not listed yet, so nothing is removed within
     * [POST_SETTLE_MS] of another reminder's post ([recentPostAtMs] at [nowMs]).
     * A post of a cancelled reminder does not hold it back: that reminder goes
     * anyway, and Done or Snooze on a heads-up comes within seconds of its post.
     */
    @VisibleForTesting
    internal fun isSummaryOrphaned(
        groupIds: Collection<Int>,
        cancelledIds: Set<Int>,
        recentPostAtMs: Map<Int, Long>,
        nowMs: Long,
    ): Boolean =
        recentPostAtMs.none { (id, postedAtMs) -> id !in cancelledIds && nowMs - postedAtMs < POST_SETTLE_MS } &&
            SUMMARY_NOTIFICATION_ID in groupIds &&
            groupIds.all { it == SUMMARY_NOTIFICATION_ID || it in cancelledIds }

    /** Titles of [taskId]'s reminder notifications on screen now. */
    fun shownTitlesOf(context: Context, taskId: String): List<String> {
        val ids = listOf(taskId, dueDayReminderIdOf(taskId), deadlineReminderIdOf(taskId))
            .map { SuperSyncBackgroundProvider.generateNotificationId(it) }
            .toSet()
        val nm = context.getSystemService(NotificationManager::class.java) ?: return emptyList()
        return nm.activeNotifications
            .filter { it.id in ids && it.notification.group == GROUP_KEY }
            .mapNotNull { it.notification.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() }
    }

    fun showNotification(
        context: Context,
        notificationId: Int,
        reminderId: String,
        relatedId: String,
        title: String,
        reminderType: String,
        useAlarmStyle: Boolean = false,
        isOngoing: Boolean = false
    ) {
        createChannels(context)

        val channelId = if (useAlarmStyle) CHANNEL_ID_ALARM else CHANNEL_ID_REGULAR

        // Tapping notification opens app with task ID
        val contentIntent = Intent(context, CapacitorMainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("REMINDER_TASK_ID", relatedId)
            putExtra("REMINDER_TYPE", reminderType)
        }
        val contentPendingIntent = PendingIntent.getActivity(
            context, notificationId, contentIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // Full-screen launch for alarm-style reminders: a plain high-priority
        // notification only plays its sound while the screen is off and is filed
        // into the drawer unseen — the user discovers it only after unlocking
        // (#10071). A full-screen intent makes Android wake the screen and show
        // the reminder with its actions on the lock screen. Regular reminders
        // stay plain notifications (calm default, opt-in intrusiveness).
        // Deliberately no REMINDER_TASK_ID: CapacitorMainActivity treats that
        // extra as a tap and dismisses the reminder, but this launch fires
        // without any user action. The activity does not show over the keyguard;
        // the system-drawn notification is what the user sees and acts on.
        // USE_FULL_SCREEN_INTENT is declared only in the fdroid flavor manifest;
        // without it (play flavor) the intent degrades to a normal heads-up on
        // Android 10+. Android 7-9 predate the permission, so it is not needed there.
        val fullScreenPendingIntent = if (useAlarmStyle) {
            val fullScreenIntent = Intent(context, CapacitorMainActivity::class.java).apply {
                action = ACTION_SHOW_REMINDER_FSI
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            PendingIntent.getActivity(
                context, notificationId, fullScreenIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        } else {
            null
        }

        // PendingIntent request codes use XOR with distinct high bits to ensure each action
        // gets a unique request code without integer overflow risk.
        // notificationId is used directly for the content intent.

        // Done action - handled by BroadcastReceiver, queues task ID
        val doneIntent = Intent(context, ReminderActionReceiver::class.java).apply {
            action = ReminderActionReceiver.ACTION_DONE
            putExtra(ReminderActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
            putExtra(ReminderActionReceiver.EXTRA_REMINDER_ID, reminderId)
            putExtra(ReminderActionReceiver.EXTRA_RELATED_ID, relatedId)
            putExtra(ReminderActionReceiver.EXTRA_TITLE, title)
            putExtra(ReminderActionReceiver.EXTRA_REMINDER_TYPE, reminderType)
            putExtra(ReminderActionReceiver.EXTRA_USE_ALARM_STYLE, useAlarmStyle)
            putExtra(ReminderActionReceiver.EXTRA_IS_ONGOING, isOngoing)
        }
        val donePendingIntent = PendingIntent.getBroadcast(
            context, notificationId xor 0x10000000, doneIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // Snooze 10m - handled by BroadcastReceiver, no app needed
        val snoozeIntent = Intent(context, ReminderActionReceiver::class.java).apply {
            action = ReminderActionReceiver.ACTION_SNOOZE
            putExtra(ReminderActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
            putExtra(ReminderActionReceiver.EXTRA_REMINDER_ID, reminderId)
            putExtra(ReminderActionReceiver.EXTRA_RELATED_ID, relatedId)
            putExtra(ReminderActionReceiver.EXTRA_TITLE, title)
            putExtra(ReminderActionReceiver.EXTRA_REMINDER_TYPE, reminderType)
            putExtra(ReminderActionReceiver.EXTRA_USE_ALARM_STYLE, useAlarmStyle)
            putExtra(ReminderActionReceiver.EXTRA_IS_ONGOING, isOngoing)
        }
        val snoozePendingIntent = PendingIntent.getBroadcast(
            context, notificationId xor 0x20000000, snoozeIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // Snooze 1h - handled by BroadcastReceiver, no app needed
        val snooze1hIntent = Intent(context, ReminderActionReceiver::class.java).apply {
            action = ReminderActionReceiver.ACTION_SNOOZE_1H
            putExtra(ReminderActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
            putExtra(ReminderActionReceiver.EXTRA_REMINDER_ID, reminderId)
            putExtra(ReminderActionReceiver.EXTRA_RELATED_ID, relatedId)
            putExtra(ReminderActionReceiver.EXTRA_TITLE, title)
            putExtra(ReminderActionReceiver.EXTRA_REMINDER_TYPE, reminderType)
            putExtra(ReminderActionReceiver.EXTRA_USE_ALARM_STYLE, useAlarmStyle)
            putExtra(ReminderActionReceiver.EXTRA_IS_ONGOING, isOngoing)
        }
        val snooze1hPendingIntent = PendingIntent.getBroadcast(
            context, notificationId xor 0x30000000, snooze1hIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val category = if (useAlarmStyle) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_REMINDER

        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_sp)
            .setContentTitle(title)
            .setContentText(when (reminderType) {
                "TASK" -> "Task reminder"
                "DUE_DATE" -> "Due date reminder"
                "DEADLINE" -> "Deadline reminder"
                else -> "Task reminder"
            })
            .setContentIntent(contentPendingIntent)
            .setAutoCancel(true)
            .addAction(0, "Done", donePendingIntent)
            .addAction(0, "Snooze 10m", snoozePendingIntent)
            .addAction(0, "Snooze 1h", snooze1hPendingIntent)
            .setGroup(GROUP_KEY)
            .setOngoing(isOngoing)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(category)

        if (fullScreenPendingIntent != null) {
            // VISIBILITY_PUBLIC keeps the Done/Snooze actions usable directly on
            // the lock screen, where this notification now appears.
            builder
                .setFullScreenIntent(fullScreenPendingIntent, true)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val nm = context.getSystemService(NotificationManager::class.java)
                if (nm?.canUseFullScreenIntent() == false) {
                    Log.w(
                        TAG,
                        "USE_FULL_SCREEN_INTENT not granted (declared only in the fdroid " +
                            "flavor, or revoked by the user); reminder falls back to heads-up"
                    )
                }
            }
        }

        val notification = builder.build()
        if (useAlarmStyle) {
            // Repeat sound and vibration until the user acts on the reminder (or
            // opens the notification shade), like the desktop bell; a single play
            // is easy to miss. silenceAfterRingCap() ends it after the cap.
            notification.flags = notification.flags or Notification.FLAG_INSISTENT
        }

        // Show summary notification for grouping
        val summaryNotification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_sp)
            .setContentTitle("Super Productivity")
            .setContentText("Task reminders")
            .setGroup(GROUP_KEY)
            .setGroupSummary(true)
            // Only the reminder itself sounds: a summary alert posted right after
            // it would replace an alarm-style reminder's looping sound with one play.
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setAutoCancel(true)
            .build()

        try {
            synchronized(summaryLock) {
                val nowMs = SystemClock.elapsedRealtime()
                // Older posts are listed by now and need no tracking
                recentPostAtMs.values.removeAll { nowMs - it >= POST_SETTLE_MS }
                recentPostAtMs[notificationId] = nowMs
                NotificationManagerCompat.from(context).notify(notificationId, notification)
                NotificationManagerCompat.from(context).notify(SUMMARY_NOTIFICATION_ID, summaryNotification)
            }
            // Before Android 8 reminders carry no sound, so there is no ring to cap.
            if (useAlarmStyle && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                scheduleSilence(context, notificationId)
            }
        } catch (e: SecurityException) {
            Log.e(TAG, "No permission to show notification", e)
        }
    }

    /**
     * Arms the end of [notificationId]'s ring. One request code per reminder, so
     * a re-post (snooze firing, repeat) replaces the previous reminder's alarm
     * instead of cutting the new ring short.
     */
    private fun scheduleSilence(context: Context, notificationId: Int) {
        val intent = Intent(context, ReminderActionReceiver::class.java).apply {
            action = ReminderActionReceiver.ACTION_SILENCE
            putExtra(ReminderActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
        }
        val pendingIntent = PendingIntent.getBroadcast(
            context, notificationId xor 0x40000000, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val atMs = SystemClock.elapsedRealtime() + ALARM_RING_MAX_MS
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
                alarmManager.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, atMs, pendingIntent)
            } else {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, atMs, pendingIntent)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to schedule ring cap: id=$notificationId", e)
        }
    }

    /**
     * Stops [notificationId]'s ring and keeps it shown. Done, Snooze, a tap or
     * the app may have removed it meanwhile; re-posting would bring it back.
     */
    fun silenceAfterRingCap(context: Context, notificationId: Int) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        try {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            val shown = nm.activeNotifications.firstOrNull {
                it.id == notificationId && it.notification.group == GROUP_KEY
            } ?: return
            // Channels own sound and vibration, so the update moves to the silent
            // channel; an only-alert-once update on the alarm channel keeps looping.
            createChannels(context)
            val silenced = Notification.Builder.recoverBuilder(context, shown.notification)
                .setChannelId(CHANNEL_ID_RANG)
                .setFullScreenIntent(null, false)
                .build()
            silenced.flags = silencedFlags(silenced.flags)
            nm.notify(notificationId, silenced)
        } catch (e: Exception) {
            Log.e(TAG, "Could not silence reminder: id=$notificationId", e)
        }
    }
}
