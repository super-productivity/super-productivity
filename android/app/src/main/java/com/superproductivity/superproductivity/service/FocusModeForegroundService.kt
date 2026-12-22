package com.superproductivity.superproductivity.service

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.localbroadcastmanager.content.LocalBroadcastManager

class FocusModeForegroundService : Service() {

    companion object {
        const val TAG = "FocusModeService"

        const val ACTION_START = "com.superproductivity.ACTION_START_FOCUS"
        const val ACTION_STOP = "com.superproductivity.ACTION_STOP_FOCUS"
        const val ACTION_UPDATE = "com.superproductivity.ACTION_UPDATE_FOCUS"
        const val ACTION_PAUSE = "com.superproductivity.ACTION_PAUSE_FOCUS"
        const val ACTION_RESUME = "com.superproductivity.ACTION_RESUME_FOCUS"
        const val ACTION_SKIP = "com.superproductivity.ACTION_SKIP_FOCUS"
        const val ACTION_COMPLETE = "com.superproductivity.ACTION_COMPLETE_FOCUS"
        const val ACTION_TIMER_COMPLETE = "com.superproductivity.ACTION_TIMER_COMPLETE_FOCUS"
        const val ACTION_UPDATE_TASK = "com.superproductivity.ACTION_UPDATE_FOCUS_TASK"
        const val ACTION_ADJUST_TASK = "com.superproductivity.ACTION_ADJUST_FOCUS_TASK"

        /** Broadcast by the alarm that wakes the device at the countdown end. */
        const val ACTION_COUNTDOWN_END = "com.superproductivity.ACTION_FOCUS_COUNTDOWN_END"

        const val EXTRA_TITLE = "title"
        const val EXTRA_TASK_TITLE = "task_title"
        const val EXTRA_DURATION_MS = "duration_ms"
        const val EXTRA_REMAINING_MS = "remaining_ms"
        const val EXTRA_IS_BREAK = "is_break"
        const val EXTRA_IS_PAUSED = "is_paused"
        const val EXTRA_TASK_ID = "task_id"
        const val EXTRA_TASK_TIME_SPENT_MS = "task_time_spent_ms"
        const val EXTRA_TASK_TIME_DELTA_MS = "task_time_delta_ms"
        const val EXTRA_TASK_IS_TRACKING = "task_is_tracking"
        const val EXTRA_TASK_UPDATE_SEQUENCE = "task_update_sequence"

        private val taskClock = FocusTaskClock()
        private data class TaskUpdate(
            val taskId: String?,
            val timeSpentMs: Long,
            val isTracking: Boolean,
            val sequence: Long
        )
        private var pendingTaskUpdate: TaskUpdate? = null
        private var taskUpdateSequence = 0L

        @Synchronized
        internal fun stageTaskUpdate(taskId: String?, timeSpentMs: Long, isTracking: Boolean): Long {
            val sequence = ++taskUpdateSequence
            pendingTaskUpdate = TaskUpdate(taskId, timeSpentMs, isTracking, sequence)
            return sequence
        }

        @Synchronized
        internal fun attachPendingTaskUpdate(intent: Intent) {
            val update = pendingTaskUpdate ?: return
            intent.putExtra(EXTRA_TASK_ID, update.taskId)
            intent.putExtra(EXTRA_TASK_TIME_SPENT_MS, update.timeSpentMs)
            intent.putExtra(EXTRA_TASK_IS_TRACKING, update.isTracking)
            intent.putExtra(EXTRA_TASK_UPDATE_SEQUENCE, update.sequence)
            pendingTaskUpdate = null
        }

        @Synchronized
        private fun clearPendingTaskUpdate(sequence: Long) {
            if (pendingTaskUpdate?.sequence == sequence) pendingTaskUpdate = null
        }

        internal fun taskSnapshot(): FocusTaskClock.Snapshot =
            taskClock.snapshot(SystemClock.elapsedRealtime())

        @Volatile
        var isRunning: Boolean = false
            private set

        // Marks the window between startForegroundService() and the first
        // startForeground() inside onStartCommand(). A stop arriving in that
        // window must NOT use stopService() — tearing down a start-foreground
        // service before it promotes crashes the process with
        // ForegroundServiceDidNotStartInTimeException (AOSP bringDownServiceLocked,
        // fired while fgRequired is still true). JavaScriptInterface reads this to
        // route such stops through onStartCommand (ACTION_STOP) instead.
        @Volatile
        var isStartPending: Boolean = false
            private set

        fun markStartPending() {
            isStartPending = true
        }

        fun clearStartPending() {
            isStartPending = false
        }

        // Live timer state mirrored into the companion so JavaScriptInterface
        // can read it back after the WebView is recreated (app reopened from
        // recents). Mirrors TrackingForegroundService's static-state pattern so
        // a focus session can be recovered into the Angular store (#7855).
        // `remainingMs` and `lastUpdateTimestamp` cannot use `private set`
        // because the completion Runnable (a nested anonymous object) mutates
        // them; the other three are written only from instance methods, so they
        // keep `private set`.
        @Volatile
        var durationMs: Long = 0
            private set

        @Volatile
        var remainingMs: Long = 0

        @Volatile
        var isBreak: Boolean = false
            private set

        @Volatile
        var isPaused: Boolean = false
            private set

        @Volatile
        var lastUpdateTimestamp: Long = 0

        /**
         * Live remaining time (countdown) or elapsed time (Flowtime, where
         * durationMs is 0 and remainingMs accumulates). The snapshot fields only
         * move on start/update/completion, so this derives the live value from
         * the wall clock — it is THE time source for the notification, the
         * completion scheduling, and the JS readback (#8243).
         *
         * Named `liveRemainingMs` rather than `getRemainingMs` to avoid a JVM
         * signature clash with the `remainingMs` property's generated getter.
         */
        fun liveRemainingMs(): Long {
            if (!isRunning || isPaused || lastUpdateTimestamp <= 0) {
                return remainingMs
            }
            val sinceLastTick = System.currentTimeMillis() - lastUpdateTimestamp
            return if (durationMs > 0) {
                (remainingMs - sinceLastTick).coerceAtLeast(0)
            } else {
                remainingMs + sinceLastTick
            }
        }
    }

    private var title: String = ""
    private var taskTitle: String? = null
    private var hasNotifiedCompletion: Boolean = false

    private val handler = Handler(Looper.getMainLooper())

    // Fires once at the expected countdown end instead of ticking every second —
    // the notification chronometer renders the live timer without app work (#8243).
    // Handler delays run on uptime, which stalls while the device sleeps with
    // the screen off, so an alarm runs this too (see armWakeUpAlarm). Neither can
    // fire before the wall-clock end, so the re-arm branch below only triggers
    // when the wall clock moved BACKWARD (manual change/NTP) — re-arming keeps
    // completion consistent with the wall-clock-based chronometer.
    private val completionRunnable = object : Runnable {
        override fun run() {
            if (!isRunning || isPaused || durationMs <= 0 || hasNotifiedCompletion) return
            val remaining = liveRemainingMs()
            if (remaining > 0) {
                scheduleCompletionCheck()
                return
            }
            remainingMs = 0
            lastUpdateTimestamp = System.currentTimeMillis()
            onTimerComplete()
        }
    }

    private fun scheduleCompletionCheck() {
        cancelCompletionCheck()
        if (isRunning && !isPaused && durationMs > 0) {
            val remaining = liveRemainingMs()
            handler.postDelayed(completionRunnable, remaining)
            armWakeUpAlarm(System.currentTimeMillis() + remaining)
        }
    }

    private fun cancelCompletionCheck() {
        handler.removeCallbacks(completionRunnable)
        val alarmManager = getSystemService(Context.ALARM_SERVICE) as AlarmManager
        alarmManager.cancel(wakeUpIntent)
        alarmManager.cancel(wakeUpListener)
    }

    // Registered at runtime: the countdown lives in this instance, so an alarm
    // that outlives it has nothing left to complete.
    private val wakeUpReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = completionRunnable.run()
    }

    private val wakeUpListener = AlarmManager.OnAlarmListener { completionRunnable.run() }

    private val wakeUpIntent: PendingIntent by lazy {
        PendingIntent.getBroadcast(
            this,
            0,
            Intent(ACTION_COUNTDOWN_END)
                .setPackage(packageName)
                .addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    /**
     * Wakes the device for the countdown end. With only the handler delay, a
     * sleeping phone let the notification count below zero and rang no alarm
     * until something else woke it (#10794).
     */
    private fun armWakeUpAlarm(triggerAtMs: Long) {
        val alarmManager = getSystemService(Context.ALARM_SERVICE) as AlarmManager
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()) {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, wakeUpIntent)
            } else {
                // Without the "Alarms & reminders" permission, which new installs
                // lack. This one can be minutes late, but works in Doze.
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, wakeUpIntent)
                // Exact, but Doze can hold it back. Android 12 and 13 want the
                // permission for it too. Whichever comes second finds nothing to do.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    alarmManager.setExact(AlarmManager.RTC_WAKEUP, triggerAtMs, TAG, wakeUpListener, handler)
                }
            }
        } catch (e: RuntimeException) {
            Log.e(TAG, "Failed to schedule the countdown end alarm", e)
        }
    }

    // Newest start delivered to this instance; every stop passes it to
    // stopSelf(startId) so a start queued meanwhile survives (#12047). Also
    // used outside onStartCommand (focus completion runnable), hence a field.
    private var lastStartId = 0

    override fun onCreate() {
        super.onCreate()
        Log.d(TAG, "Service created")
        FocusModeNotificationHelper.createChannel(this)
        ContextCompat.registerReceiver(
            this,
            wakeUpReceiver,
            IntentFilter(ACTION_COUNTDOWN_END),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        val isTaskClockAction =
            intent?.action == ACTION_UPDATE_TASK || intent?.action == ACTION_ADJUST_TASK
        if (!isTaskClockAction) {
            Log.d(TAG, "onStartCommand: action=${intent?.action}")
        }

        // Android documents successful startForeground() as the safe path
        // after startForegroundService(). Promote before handling actions so
        // newly started services satisfy that contract. A task-only update
        // on an already running service changes no notification state.
        if (!isTaskClockAction || !isRunning) {
            if (!ensureForegroundNotification()) {
                clearStartPending()
                reportForegroundFailure()
                stopAfterForegroundFailure(startId)
                return START_NOT_STICKY
            }
            clearStartPending()
        }

        when (intent?.action) {
            ACTION_START -> {
                title = intent.getStringExtra(EXTRA_TITLE) ?: "Focus"
                taskTitle = intent.getStringExtra(EXTRA_TASK_TITLE)
                durationMs = intent.getLongExtra(EXTRA_DURATION_MS, 0L)
                // Anchor before remainingMs: a torn liveRemainingMs() read from
                // the JS bridge thread then returns a slightly stale value
                // instead of subtracting the whole since-last-anchor gap.
                lastUpdateTimestamp = System.currentTimeMillis()
                remainingMs = intent.getLongExtra(EXTRA_REMAINING_MS, 0L)
                isBreak = intent.getBooleanExtra(EXTRA_IS_BREAK, false)
                isPaused = intent.getBooleanExtra(EXTRA_IS_PAUSED, false)
                // The bridge attaches an update made before this START. An
                // ordinary START without one preserves the existing task clock.
                if (intent.hasExtra(EXTRA_TASK_UPDATE_SEQUENCE)) {
                    taskClock.update(
                        intent.getStringExtra(EXTRA_TASK_ID),
                        intent.getLongExtra(EXTRA_TASK_TIME_SPENT_MS, 0L),
                        SystemClock.elapsedRealtime(),
                        intent.getBooleanExtra(EXTRA_TASK_IS_TRACKING, true)
                    )
                }
                taskClock.setFocusPaused(isPaused, SystemClock.elapsedRealtime())

                if (!startFocusMode()) {
                    reportForegroundFailure()
                    stopAfterForegroundFailure(startId)
                    return START_NOT_STICKY
                }
            }

            ACTION_UPDATE -> {
                if (!isRunning) {
                    Log.d(TAG, "Ignoring ACTION_UPDATE - service not running")
                    stopForegroundAndSelf(TAG, lastStartId)
                    return START_NOT_STICKY
                }
                title = intent.getStringExtra(EXTRA_TITLE) ?: title
                // Defensive fallback only — the sole caller (JavaScriptInterface.
                // updateFocusModeService) always sends the extra. Anchor before
                // remainingMs (see ACTION_START) to bias torn reads safe.
                val newRemainingMs = intent.getLongExtra(EXTRA_REMAINING_MS, liveRemainingMs())
                lastUpdateTimestamp = System.currentTimeMillis()
                remainingMs = newRemainingMs
                isPaused = intent.getBooleanExtra(EXTRA_IS_PAUSED, isPaused)
                taskClock.setFocusPaused(isPaused, SystemClock.elapsedRealtime())
                isBreak = intent.getBooleanExtra(EXTRA_IS_BREAK, isBreak)
                taskTitle = intent.getStringExtra(EXTRA_TASK_TITLE) ?: taskTitle

                scheduleCompletionCheck()
                updateNotification()
            }

            // Sent by NotificationActionReceiver: freeze/unfreeze the countdown
            // and task clock at tap time so no time accrues while the WebView
            // is gone; Angular reconciles from the queued action (#10683).
            ACTION_PAUSE, ACTION_RESUME -> {
                if (!isRunning) {
                    Log.d(TAG, "Ignoring ${intent.action} - service not running")
                    stopForegroundAndSelf(TAG, lastStartId)
                    return START_NOT_STICKY
                }
                setPausedFromNotification(intent.action == ACTION_PAUSE)
            }

            ACTION_UPDATE_TASK -> {
                if (isRunning) {
                    taskClock.update(
                        intent.getStringExtra(EXTRA_TASK_ID),
                        intent.getLongExtra(EXTRA_TASK_TIME_SPENT_MS, 0L),
                        SystemClock.elapsedRealtime(),
                        intent.getBooleanExtra(EXTRA_TASK_IS_TRACKING, true)
                    )
                    clearPendingTaskUpdate(intent.getLongExtra(EXTRA_TASK_UPDATE_SEQUENCE, -1L))
                } else {
                    stopForegroundAndSelf(TAG, lastStartId)
                }
            }

            ACTION_ADJUST_TASK -> {
                if (isRunning) {
                    intent.getStringExtra(EXTRA_TASK_ID)?.let { taskId ->
                        taskClock.adjust(
                            taskId,
                            intent.getLongExtra(EXTRA_TASK_TIME_DELTA_MS, 0L)
                        )
                    }
                } else {
                    stopForegroundAndSelf(TAG, lastStartId)
                }
            }

            ACTION_STOP -> {
                if (isRunning) {
                    stopFocusMode()
                } else {
                    Log.d(TAG, "Ignoring STOP action - service not running")
                    stopForegroundAndSelf(TAG, lastStartId)
                }
            }

            else -> {
                Log.d(TAG, "Service started without action, stopping")
                stopForegroundAndSelf(TAG, lastStartId)
            }
        }

        return START_NOT_STICKY
    }

    private fun ensureForegroundNotification(): Boolean {
        val notification = try {
            if (isRunning && title.isNotEmpty()) {
                FocusModeNotificationHelper.buildNotification(
                    this,
                    title,
                    taskTitle,
                    remainingMs = liveRemainingMs(),
                    isCountdown = durationMs > 0,
                    isPaused = isPaused,
                    isBreak = isBreak
                )
            } else {
                // A content title is required on some OEM skins (notably Samsung
                // One UI) - a title-less notification can render blank or cause
                // startForeground() to throw IllegalArgumentException on a few
                // Android 14 builds, which would re-trigger the FGS timeout.
                androidx.core.app.NotificationCompat.Builder(
                    this,
                    FocusModeNotificationHelper.CHANNEL_ID
                )
                    .setSmallIcon(com.superproductivity.superproductivity.R.drawable.ic_stat_sp)
                    .setContentTitle(getString(com.superproductivity.superproductivity.R.string.app_name))
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .setSilent(true)
                    .build()
            }
        } catch (e: RuntimeException) {
            Log.e(TAG, "ensureForegroundNotification: failed to build notification", e)
            return false
        }
        return startForegroundSpecialUse(FocusModeNotificationHelper.NOTIFICATION_ID, notification)
    }

    private fun startFocusMode(): Boolean {
        Log.d(TAG, "Starting focus mode: durationMs=$durationMs, remainingMs=$remainingMs, isBreak=$isBreak, isPaused=$isPaused")
        // Don't clear the completion notification here. The app starts the next
        // session right after one ends (the break after a work session, the next
        // work session after a Pomodoro break), and cancelling a notification
        // also stops its sound: that silenced both alarms (#10794). The next
        // completion replaces it (same id), and tapping it dismisses it.

        isRunning = true
        hasNotifiedCompletion = false
        lastUpdateTimestamp = System.currentTimeMillis()

        // The foreground-service start token was already satisfied at the top
        // of onStartCommand(). Replace the placeholder notification without
        // risking a second startForeground() failure resetting focus state.
        if (!updateNotification()) {
            return false
        }

        scheduleCompletionCheck()
        return true
    }

    private fun stopAfterForegroundFailure(startId: Int) {
        isRunning = false
        taskClock.clear()
        cancelCompletionCheck()
        title = ""
        taskTitle = null
        durationMs = 0
        remainingMs = 0
        isBreak = false
        isPaused = false
        lastUpdateTimestamp = 0
        hasNotifiedCompletion = false
        stopSelf(startId)
    }

    private fun reportForegroundFailure() {
        ForegroundServiceFailure.send(
            this,
            ForegroundServiceFailure.SERVICE_FOCUS_MODE,
            ForegroundServiceFailure.REASON_PROMOTION_FAILED
        )
    }

    private fun stopFocusMode() {
        Log.d(TAG, "Stopping focus mode")

        isRunning = false
        taskClock.clear()
        cancelCompletionCheck()

        // Clear the mirrored state so a stale session can't be recovered after
        // it has legitimately ended (#7855).
        durationMs = 0
        remainingMs = 0
        isBreak = false
        isPaused = false
        lastUpdateTimestamp = 0

        stopForegroundAndSelf(TAG, lastStartId)
    }

    private fun setPausedFromNotification(paused: Boolean) {
        if (paused == isPaused) return
        // Sample before flipping isPaused: liveRemainingMs() only advances
        // while running. Anchor before remainingMs (see ACTION_START).
        val live = liveRemainingMs()
        lastUpdateTimestamp = System.currentTimeMillis()
        remainingMs = live
        isPaused = paused
        taskClock.setFocusPaused(paused, SystemClock.elapsedRealtime())
        scheduleCompletionCheck()
        updateNotification()
    }

    private fun updateNotification(): Boolean {
        if (!isRunning) return true

        return try {
            val notification = FocusModeNotificationHelper.buildNotification(
                this,
                title,
                taskTitle,
                remainingMs = liveRemainingMs(),
                isCountdown = durationMs > 0,
                isPaused = isPaused,
                isBreak = isBreak
            )
            NotificationManagerCompat.from(this).notify(
                FocusModeNotificationHelper.NOTIFICATION_ID,
                notification
            )
            true
        } catch (e: RuntimeException) {
            Log.w(TAG, "Unable to update focus mode notification", e)
            false
        }
    }

    private fun onTimerComplete() {
        Log.d(TAG, "Timer completed! isBreak=$isBreak")
        hasNotifiedCompletion = true

        // Show high-priority completion notification with sound.
        // Cross-layer contract: the web layer (focus-mode.effects.ts
        // surfaceSessionDoneOnCompletion$) deliberately suppresses its own
        // completion notification on Android (IS_ANDROID_WEB_VIEW) so the user
        // gets exactly one. If this native notification is ever removed or gated,
        // update that effect too or Android users get no completion alert.
        val completionTitle = if (isBreak) "Break Complete" else "Session Complete"
        val completionMessage = if (isBreak) {
            "Time to get back to work!"
        } else {
            taskTitle?.let { "Great job on: $it" } ?: "Great job! Take a break."
        }
        FocusModeNotificationHelper.showCompletionNotification(
            this,
            completionTitle,
            completionMessage,
            isBreak
        )

        // Notify the frontend via local broadcast
        val intent = Intent(ACTION_TIMER_COMPLETE).apply {
            putExtra(EXTRA_IS_BREAK, isBreak)
        }
        LocalBroadcastManager.getInstance(this).sendBroadcast(intent)

        // Stop the foreground service (timer is done)
        stopFocusMode()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        super.onDestroy()
        Log.d(TAG, "Service destroyed")
        isRunning = false
        taskClock.clear()
        // Heal a never-promoted start: if the service was created but torn down
        // before onStartCommand cleared it, drop the stale flag so the next cold
        // stop uses stopService() rather than needlessly re-spawning the service.
        clearStartPending()
        cancelCompletionCheck()
        unregisterReceiver(wakeUpReceiver)
    }

    // Do not override onTaskRemoved — foreground service must survive app swipe (#7818).
}
