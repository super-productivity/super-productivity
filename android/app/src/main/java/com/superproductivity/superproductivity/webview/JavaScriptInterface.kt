package com.superproductivity.superproductivity.webview

import android.app.Activity
import android.app.ForegroundServiceStartNotAllowedException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import android.view.HapticFeedbackConstants
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.ContextCompat
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.BuildConfig
import com.superproductivity.superproductivity.CapacitorMainActivity
import com.superproductivity.superproductivity.FullscreenActivity
import com.superproductivity.superproductivity.FullscreenActivity.Companion.WINDOW_INTERFACE_PROPERTY
import com.superproductivity.superproductivity.app.LaunchDecider
import com.superproductivity.superproductivity.review.InAppReview
import com.superproductivity.superproductivity.service.BackgroundReminderSettingsStore
import com.superproductivity.superproductivity.service.BackgroundSyncCredentialStore
import com.superproductivity.superproductivity.service.FocusModeForegroundService
import com.superproductivity.superproductivity.service.ForegroundServiceFailure
import com.superproductivity.superproductivity.service.LocalRepeatReminderRefill
import com.superproductivity.superproductivity.service.ReminderDoneForegroundService
import com.superproductivity.superproductivity.service.ReminderNotificationHelper
import com.superproductivity.superproductivity.service.ReminderNotificationTextsStore
import com.superproductivity.superproductivity.service.RemoteTrackingNotificationHelper
import com.superproductivity.superproductivity.service.RepeatReminderCache
import com.superproductivity.superproductivity.service.SyncReminderScheduler
import com.superproductivity.superproductivity.service.TimeEstimate
import com.superproductivity.superproductivity.service.TrackingForegroundService
import com.superproductivity.superproductivity.share.CaptureKeyStore
import com.superproductivity.superproductivity.share.ShareUploadWorker
import com.superproductivity.superproductivity.widget.CaptureInbox
import com.superproductivity.superproductivity.widget.NotificationActionQueue
import com.superproductivity.superproductivity.widget.ReminderDoneQueue
import com.superproductivity.superproductivity.widget.ReminderSnoozeQueue
import com.superproductivity.superproductivity.widget.ReminderTapQueue
import com.superproductivity.superproductivity.widget.ShareIntentQueue
import com.superproductivity.superproductivity.widget.TaskListWidgetProvider
import com.superproductivity.superproductivity.widget.WidgetDoneQueue
import com.superproductivity.superproductivity.widget.WidgetTaskQueue
import org.json.JSONObject


class JavaScriptInterface(
    private val activity: Activity,
    private val webView: WebView,
) {

    private inline fun safeCall(
        errorMsg: String,
        foregroundService: String? = null,
        block: () -> Unit
    ) {
        try {
            block()
        } catch (e: Exception) {
            val isStartNotAllowed =
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    e is ForegroundServiceStartNotAllowedException
            if (isStartNotAllowed) {
                Log.e(TAG, "$errorMsg - ForegroundService restrictions violated (Android 12+). App may be in background.", e)
            } else {
                Log.e(TAG, errorMsg, e)
            }
            foregroundService?.let {
                emitForegroundServiceStartFailed(
                    it,
                    if (isStartNotAllowed) {
                        ForegroundServiceFailure.REASON_START_NOT_ALLOWED
                    } else {
                        ForegroundServiceFailure.REASON_PROMOTION_FAILED
                    }
                )
            }
        }
    }

    private fun emitForegroundServiceStartFailed(service: String, reason: String) {
        val payload = "{service:${JSONObject.quote(service)},reason:${JSONObject.quote(reason)}}"
        val subjectPath = "${FN_PREFIX}onForegroundServiceStartFailed${'$'}"
        callJavaScriptFunction(
            "if(window.$WINDOW_INTERFACE_PROPERTY && " +
                "$subjectPath) " +
                "$subjectPath.next($payload)"
        )
    }

    @Suppress("unused")
    @JavascriptInterface
    fun getVersion(): String {
        val versionName = BuildConfig.VERSION_NAME
        val launchDecider = LaunchDecider(activity)
        val launchMode = launchDecider.getLaunchMode()
        return "${versionName}_L$launchMode"
    }

    /**
     * Online-mode sunset (#8832): the web bundle calls this once it has written
     * and verified the native-store backup, which the offline app restores on
     * its blank first start. Only the legacy online activity may hand over, so a
     * misdetecting offline caller can never trigger a restart.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun switchToOfflineMode(): Boolean {
        if (activity !is FullscreenActivity || !LaunchDecider(activity).switchToOfflineMode()) {
            return false
        }
        activity.runOnUiThread {
            activity.startActivity(Intent(activity, CapacitorMainActivity::class.java))
            activity.finish()
        }
        return true
    }

    // Tells the web bundle that snooze/tap events carry the reminder type, so it
    // may schedule native deadline alarms (online-only mode can pair a newer
    // bundle with an older APK that lacks this).
    @Suppress("unused")
    @JavascriptInterface
    fun supportsTypedReminderActions(): Boolean = true

    @Suppress("unused")
    @JavascriptInterface
    fun getTextZoom(): Int {
        // Chromium initializes WebView text zoom from this system font scale.
        // Reading WebSettings directly here would cross WebView's UI-thread boundary.
        return (100 * activity.resources.configuration.fontScale).toInt()
    }

    // Launch the Play In-App Review flow (play flavor). Delegates to a
    // flavor-specific InAppReview: the real Play Core implementation in src/play,
    // and a no-op stub in src/fdroid so the proprietary library stays out of the
    // F-Droid build. Play controls whether/when the card actually shows.
    @Suppress("unused")
    @JavascriptInterface
    fun requestReview() {
        activity.runOnUiThread {
            InAppReview.request(activity)
        }
    }

    // Tactile confirmation for touch gestures. performHapticFeedback follows the
    // system "touch feedback" setting and needs no VIBRATE permission. Unknown
    // types are ignored so a newer bundle can't crash an older shell's mapping.
    @Suppress("unused")
    @JavascriptInterface
    fun performHapticFeedback(type: String) {
        val constant = when (type) {
            "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.CONFIRM
            } else {
                HapticFeedbackConstants.VIRTUAL_KEY
            }
            "threshold" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE
            } else {
                HapticFeedbackConstants.CLOCK_TICK
            }
            "longPress" -> HapticFeedbackConstants.LONG_PRESS
            else -> return
        }
        // JavascriptInterface calls arrive on a background thread.
        webView.post { webView.performHapticFeedback(constant) }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun showToast(toast: String) {
        Toast.makeText(activity, toast, Toast.LENGTH_SHORT).show()
    }


    @Suppress("unused")
    @JavascriptInterface
    fun saveToDb(requestId: String, key: String, value: String) {
        (activity.application as App).keyValStore.set(key, value)
        callJavaScriptFunction(FN_PREFIX + "saveToDbCallback(" + JSONObject.quote(requestId) + ")")
    }

    // #7925: quote every arg so a stored value with ' / \ / newlines / </script>
    // can't break out of the JS literal. (JSON.stringify does not escape
    // apostrophes — pre-fix, a backup blob with one silently corrupted the load.)
    @Suppress("unused")
    @JavascriptInterface
    fun loadFromDb(requestId: String, key: String) {
        val r = (activity.application as App).keyValStore.get(key, "")
        callJavaScriptFunction(
            FN_PREFIX + "loadFromDbCallback(" +
                JSONObject.quote(requestId) + ", " +
                JSONObject.quote(key) + ", " +
                JSONObject.quote(r) + ")"
        )
    }

    @Suppress("unused")
    @JavascriptInterface
    fun removeFromDb(requestId: String, key: String) {
        (activity.application as App).keyValStore.set(key, null)
        callJavaScriptFunction(FN_PREFIX + "removeFromDbCallback(" + JSONObject.quote(requestId) + ")")
    }

    @Suppress("unused")
    @JavascriptInterface
    fun clearDb(requestId: String) {
        (activity.application as App).keyValStore.clearAll(activity)
        callJavaScriptFunction(FN_PREFIX + "clearDbCallback(" + JSONObject.quote(requestId) + ")")
    }

    /** The web app finished initialising, including after a reload. */
    @Suppress("unused")
    @JavascriptInterface
    fun notifyFrontendReady() {
        if (activity is com.superproductivity.superproductivity.CapacitorMainActivity) {
            activity.runOnUiThread {
                activity.onFrontendReady()
            }
        }
    }

    /** The former name of [notifyFrontendReady], still called by older web bundles. */
    @Suppress("unused")
    @JavascriptInterface
    fun triggerGetShareData() {
        notifyFrontendReady()
    }

    @Suppress("unused")
    @JavascriptInterface
    fun startTrackingService(taskId: String, taskTitle: String, timeSpentMs: Long) {
        safeCall(
            "Failed to start tracking service",
            ForegroundServiceFailure.SERVICE_TRACKING
        ) {
            val intent = Intent(activity, TrackingForegroundService::class.java).apply {
                action = TrackingForegroundService.ACTION_START
                putExtra(TrackingForegroundService.EXTRA_TASK_ID, taskId)
                putExtra(TrackingForegroundService.EXTRA_TASK_TITLE, taskTitle)
                putExtra(TrackingForegroundService.EXTRA_TIME_SPENT, timeSpentMs)
            }
            TrackingForegroundService.markStartPending()
            try {
                ContextCompat.startForegroundService(activity, intent)
            } catch (e: Exception) {
                TrackingForegroundService.clearStartPending()
                throw e
            }
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun stopTrackingService() {
        safeCall("Failed to stop tracking service") {
            TrackingForegroundService.requestStop(activity)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun updateTrackingService(timeSpentMs: Long) {
        safeCall("Failed to update tracking service") {
            val intent = Intent(activity, TrackingForegroundService::class.java).apply {
                action = TrackingForegroundService.ACTION_UPDATE
                putExtra(TrackingForegroundService.EXTRA_TIME_SPENT, timeSpentMs)
            }
            // Plain startService is safe: the service is either already started
            // (exempt from the background-start ban) or, after a restore in a new
            // process, this comes from the JS recovery at launch or onResume.
            activity.startService(intent)
        }
    }

    /**
     * The estimate of the tracked task, so native can notify when it is
     * exceeded while the WebView is paused (#11896). [timeEstimateMs] <= 0
     * clears it. Title and body come translated from the web app.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun setTrackingTimeEstimate(taskId: String, timeEstimateMs: Long, title: String, body: String) {
        safeCall("Failed to set tracking time estimate") {
            TrackingForegroundService.setTimeEstimate(
                activity,
                if (timeEstimateMs > 0) TimeEstimate(taskId, timeEstimateMs, title, body) else null
            )
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun getTrackingElapsed(): String {
        // After a process kill the companion is empty but the session may be
        // persisted; restoring it here is what lets the JS cold-start recovery
        // credit the time tracked while the process was gone (#7390).
        val snapshot = TrackingForegroundService.snapshotForBridge(activity) ?: return "null"
        return JSONObject()
            .put("taskId", snapshot.taskId)
            .put("elapsedMs", snapshot.elapsedMs)
            .put("resume", snapshot.resume)
            .toString()
    }

    @Suppress("unused")
    @JavascriptInterface
    fun updateRemoteTrackingNotification(
        title: String,
        text: String,
        showStopAction: Boolean
    ) {
        safeCall("Failed to update remote tracking notification") {
            RemoteTrackingNotificationHelper.show(activity, title, text, showStopAction)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun cancelRemoteTrackingNotification() {
        safeCall("Failed to cancel remote tracking notification") {
            RemoteTrackingNotificationHelper.cancel(activity)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun startFocusModeService(
        title: String,
        durationMs: Long,
        remainingMs: Long,
        isBreak: Boolean,
        isPaused: Boolean,
        taskTitle: String?
    ) {
        safeCall(
            "Failed to start focus mode service",
            ForegroundServiceFailure.SERVICE_FOCUS_MODE
        ) {
            val intent = Intent(activity, FocusModeForegroundService::class.java).apply {
                action = FocusModeForegroundService.ACTION_START
                putExtra(FocusModeForegroundService.EXTRA_TITLE, title)
                putExtra(FocusModeForegroundService.EXTRA_TASK_TITLE, taskTitle)
                putExtra(FocusModeForegroundService.EXTRA_DURATION_MS, durationMs)
                putExtra(FocusModeForegroundService.EXTRA_REMAINING_MS, remainingMs)
                putExtra(FocusModeForegroundService.EXTRA_IS_BREAK, isBreak)
                putExtra(FocusModeForegroundService.EXTRA_IS_PAUSED, isPaused)
                FocusModeForegroundService.attachPendingTaskUpdate(this)
            }
            FocusModeForegroundService.markStartPending()
            try {
                ContextCompat.startForegroundService(activity, intent)
            } catch (e: Exception) {
                FocusModeForegroundService.clearStartPending()
                throw e
            }
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun stopFocusModeService() {
        safeCall("Failed to stop focus mode service") {
            val intent = Intent(activity, FocusModeForegroundService::class.java)
            if (FocusModeForegroundService.isStartPending || FocusModeForegroundService.isRunning) {
                // A startForegroundService() may still be promoting: stopping via
                // stopService() now could tear it down before startForeground()
                // runs and crash with ForegroundServiceDidNotStartInTimeException.
                // Routing as ACTION_STOP through onStartCommand lets it promote
                // first, then stop cleanly.
                intent.action = FocusModeForegroundService.ACTION_STOP
                try {
                    activity.startService(intent)
                } catch (e: IllegalStateException) {
                    // App is in the background: startService() is disallowed here.
                    // Only fall back to stopService() if no start is still pending
                    // — stopping a not-yet-promoted service would re-trigger the
                    // same crash. If a start IS pending, leave it: the pending
                    // start promotes and a later foreground sync stops it cleanly.
                    Log.d(TAG, "stopFocusModeService: app backgrounded, falling back to stopService()", e)
                    if (!FocusModeForegroundService.isStartPending) {
                        activity.stopService(Intent(activity, FocusModeForegroundService::class.java))
                    }
                }
            } else {
                activity.stopService(intent)
            }
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun updateFocusModeService(title: String, remainingMs: Long, isPaused: Boolean, isBreak: Boolean, taskTitle: String?) {
        safeCall("Failed to update focus mode service") {
            val intent = Intent(activity, FocusModeForegroundService::class.java).apply {
                action = FocusModeForegroundService.ACTION_UPDATE
                putExtra(FocusModeForegroundService.EXTRA_TITLE, title)
                putExtra(FocusModeForegroundService.EXTRA_REMAINING_MS, remainingMs)
                putExtra(FocusModeForegroundService.EXTRA_IS_PAUSED, isPaused)
                putExtra(FocusModeForegroundService.EXTRA_IS_BREAK, isBreak)
                putExtra(FocusModeForegroundService.EXTRA_TASK_TITLE, taskTitle)
            }
            activity.startService(intent)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun updateFocusTask(taskId: String?, timeSpentMs: Long, isTracking: Boolean) {
        safeCall("Failed to update focus task time") {
            val sequence = FocusModeForegroundService.stageTaskUpdate(
                taskId,
                timeSpentMs,
                isTracking
            )
            if (!FocusModeForegroundService.isRunning && !FocusModeForegroundService.isStartPending) {
                return@safeCall
            }
            val intent = Intent(activity, FocusModeForegroundService::class.java).apply {
                action = FocusModeForegroundService.ACTION_UPDATE_TASK
                putExtra(FocusModeForegroundService.EXTRA_TASK_ID, taskId)
                putExtra(FocusModeForegroundService.EXTRA_TASK_TIME_SPENT_MS, timeSpentMs)
                putExtra(FocusModeForegroundService.EXTRA_TASK_IS_TRACKING, isTracking)
                putExtra(FocusModeForegroundService.EXTRA_TASK_UPDATE_SEQUENCE, sequence)
            }
            activity.startService(intent)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun adjustFocusTaskTime(taskId: String, timeSpentDeltaMs: Long) {
        safeCall("Failed to adjust focus task time") {
            if (!FocusModeForegroundService.isRunning && !FocusModeForegroundService.isStartPending) {
                return@safeCall
            }
            val intent = Intent(activity, FocusModeForegroundService::class.java).apply {
                action = FocusModeForegroundService.ACTION_ADJUST_TASK
                putExtra(FocusModeForegroundService.EXTRA_TASK_ID, taskId)
                putExtra(FocusModeForegroundService.EXTRA_TASK_TIME_DELTA_MS, timeSpentDeltaMs)
            }
            activity.startService(intent)
        }
    }

    /**
     * Read back the live focus-mode session so the WebView can recover it after
     * being recreated (app reopened from recents). Returns "null" when no focus
     * session is running. Intentionally omits the task title — no user content
     * crosses the bridge here; the Angular store re-derives it (#7855).
     */
    @Suppress("unused")
    @JavascriptInterface
    fun getFocusModeElapsed(): String {
        return if (FocusModeForegroundService.isRunning) {
            val durationMs = FocusModeForegroundService.durationMs
            val remainingMs = FocusModeForegroundService.liveRemainingMs()
            val isBreak = FocusModeForegroundService.isBreak
            val isPaused = FocusModeForegroundService.isPaused
            val task = FocusModeForegroundService.taskSnapshot()
            JSONObject()
                .put("durationMs", durationMs)
                .put("remainingMs", remainingMs)
                .put("isBreak", isBreak)
                .put("isPaused", isPaused)
                .put("taskId", task.taskId ?: JSONObject.NULL)
                .put("taskTimeSpentMs", task.timeSpentMs)
                .put("isTaskTracking", task.isTracking)
                .toString()
        } else {
            "null"
        }
    }

    /**
     * Texts of reminder notifications in the app's language, as JSON (keys:
     * ReminderNotificationTexts). Optional on the JS side: older APKs lack it.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun setReminderNotificationTexts(json: String) {
        safeCall("Failed to store reminder notification texts") {
            ReminderNotificationTextsStore.save(activity, json)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun scheduleNativeReminder(
        notificationId: Int,
        reminderId: String,
        relatedId: String,
        title: String,
        reminderType: String,
        triggerAtMs: Long,
        useAlarmStyle: Boolean,
        isOngoing: Boolean
    ) {
        safeCall("Failed to schedule native reminder") {
            ReminderNotificationHelper.scheduleReminder(
                activity,
                notificationId,
                reminderId,
                relatedId,
                title,
                reminderType,
                triggerAtMs,
                useAlarmStyle,
                isOngoing
            )
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun cancelNativeReminder(notificationId: Int) {
        safeCall("Failed to cancel native reminder") {
            ReminderNotificationHelper.cancelReminder(activity, notificationId)
        }
    }

    /**
     * Non-destructive read of natively captured tasks as a JSON array, oldest first.
     * Returns null if the inbox could not be read. Entries stay until acknowledged.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun getPendingCaptures(): String? {
        return try {
            val inbox = CaptureInbox.forContext(activity)
            WidgetTaskQueue.migrateInto(activity, inbox)
            inbox.pendingJson()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read capture inbox", e)
            null
        }
    }

    /**
     * Non-destructive read of the shares the app may import, as a JSON array of
     * v1 capture payloads with their `id`, oldest first. Takes over shares still
     * waiting for their SuperSync upload (none in flight), since the app is
     * open, and moves a share queued by the previous app version into the
     * inbox first. Returns null if the inbox could not be read.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun getPendingShares(): String? {
        return try {
            val inbox = CaptureInbox.forContext(activity)
            ShareIntentQueue.migrateInto(activity, inbox)
            for (id in inbox.takeOverUploads()) {
                ShareUploadWorker.cancel(activity, id)
            }
            inbox.pendingSharesJson()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to read shares from the capture inbox", e)
            null
        }
    }

    /**
     * Mirrors the account's SuperSync capture public key (base64 SPKI) while
     * capture is on; an empty string clears it and stops share uploads.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun setCapturePublicKey(publicKeySpki: String) {
        safeCall("Failed to set capture public key") {
            CaptureKeyStore.set(activity, publicKeySpki)
        }
    }

    /** Delete one capture after the app has persisted its task. */
    @Suppress("unused")
    @JavascriptInterface
    fun acknowledgeCapture(id: String): Boolean {
        val isAcknowledged = try {
            CaptureInbox.forContext(activity).acknowledge(id)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to acknowledge capture", e)
            false
        }
        // The widget lists unacknowledged quick adds as pending. Its snapshot
        // push may run before this and is skipped when unchanged (a quick add
        // short-syntaxed off Today), so redraw here or the pending row lingers.
        // Separate try: a failed redraw must not report the ack as failed.
        if (isAcknowledged) {
            try {
                TaskListWidgetProvider.refreshAll(activity)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to refresh widget after acknowledge", e)
            }
        }
        return isAcknowledged
    }

    /**
     * Get pending done-state changes from the home screen widget and clear the
     * queue. Returns a JSON object string `{taskId: targetIsDone}` or null if empty.
     * Only for legacy online-mode installs whose remote web app predates
     * peekWidgetDoneQueue()/ackWidgetDoneQueue().
     */
    @Suppress("unused")
    @JavascriptInterface
    fun getWidgetDoneQueue(): String? {
        return consumeReminderRelatedQueue { WidgetDoneQueue.getAndClear(activity) }
    }

    /** Like getWidgetDoneQueue(), but the entries stay until ackWidgetDoneQueue(). */
    @Suppress("unused")
    @JavascriptInterface
    fun peekWidgetDoneQueue(): String? {
        return WidgetDoneQueue.peekJson(activity)
    }

    /** Remove the entries of a peekWidgetDoneQueue() read once their ops are written. */
    @Suppress("unused")
    @JavascriptInterface
    fun ackWidgetDoneQueue(ackedJson: String) {
        synchronized(reminderWriteState) {
            // Retirement can win between peek and dispatch. A rejected write
            // leaves nothing to flush, so the old page cannot safely ack it.
            if (!reminderWebViewRetiring) WidgetDoneQueue.acknowledge(activity, ackedJson)
        }
    }

    /** Get the project selected by the most recent widget row tap and clear it. */
    @Suppress("unused")
    @JavascriptInterface
    fun getWidgetProjectToOpen(): String? {
        return TaskListWidgetProvider.getAndClearProjectToOpen(activity)
    }

    /**
     * Re-render the home screen widget from the current `widget_data` KeyValStore
     * snapshot. Called by Angular after each snapshot push.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun updateWidget() {
        TaskListWidgetProvider.refreshAll(activity)
    }

    @Suppress("unused")
    @JavascriptInterface
    fun getReminderTapQueue(): String? {
        return consumeReminderRelatedQueue { ReminderTapQueue.getAndClear(activity) }
    }

    /** Legacy hosted JS expects a JSON array of task ID strings and clears on read. */
    @Suppress("unused")
    @JavascriptInterface
    fun getReminderDoneQueue(): String? {
        return consumeReminderRelatedQueue { ReminderDoneQueue.getAndClear(activity) }
    }

    /** Returns pending `{id, taskId}` entries as a JSON array, or null if empty. */
    @Suppress("unused")
    @JavascriptInterface
    fun peekReminderDoneQueue(): String? {
        val pending = ReminderDoneQueue.peek(activity)
        if (pending != null) Log.d("ReminderDoneSync", "Read pending Done actions")
        return pending
    }

    /** Removes one event by its native ID and reports whether that removal was committed. */
    @Suppress("unused")
    @JavascriptInterface
    fun acknowledgeReminderDone(id: String): Boolean {
        val saved = ReminderDoneQueue.acknowledge(activity, id)
        if (saved) Log.d("ReminderDoneSync", "Acknowledged a Done action")
        return saved
    }

    @Suppress("unused")
    @JavascriptInterface
    fun finishReminderDoneDrain(request: String) {
        ReminderDoneForegroundService.finish(activity, request)
    }

    @Suppress("unused")
    @JavascriptInterface
    fun getActiveReminderDoneRequest(): String? = ReminderDoneForegroundService.getActiveRequest()

    @Suppress("unused")
    @JavascriptInterface
    fun reminderDoneStorageReady(request: String) {
        ReminderDoneForegroundService.storageReady(request)
    }

    private val reminderWriteState = Any()
    private var reminderWritesFlushed = false
    private var reminderWebViewRetiring = false
    private var hasConsumedNotificationBatch = false

    @JavascriptInterface
    fun setReminderWritesFlushed(flushed: Boolean): Boolean = synchronized(reminderWriteState) {
        if (reminderWebViewRetiring) return@synchronized false
        reminderWritesFlushed = flushed
        if (flushed) Log.d("ReminderDoneSync", "Background writes are saved")
        true
    }

    fun prepareReminderWebViewRetirement(): Boolean = synchronized(reminderWriteState) {
        // The older queues clear on read. Their actions can still be awaiting
        // a task lookup or sync even when the operation log has nothing to flush.
        if (!reminderWritesFlushed || reminderWebViewRetiring || hasConsumedNotificationBatch) {
            return@synchronized false
        }
        reminderWebViewRetiring = true
        true
    }

    private fun consumeReminderRelatedQueue(read: () -> String?): String? =
        synchronized(reminderWriteState) {
            if (reminderWebViewRetiring) return@synchronized null
            read()?.also { hasConsumedNotificationBatch = true }
        }

    /** Called on the main thread. A hidden view may delay callbacks posted to that view. */
    fun requestReminderDoneDrain(request: String?) {
        val argument = request?.let(JSONObject::quote) ?: "undefined"
        val script = "(() => {const drain = window.$WINDOW_INTERFACE_PROPERTY?.onReminderDoneDrainRequest$;" +
            "if (!drain) return false; drain.next($argument); return true;})()"
        webView.evaluateJavascript(script) { reached ->
            Log.d("ReminderDoneSync", "Reminder signal reached JS: ${reached == "true"}")
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun getReminderSnoozeQueue(): String? {
        return consumeReminderRelatedQueue { ReminderSnoozeQueue.getAndClear(activity) }
    }

    /**
     * Tracking notification Pause/Done taps, applied natively already (#10683).
     * JSON array of `{type, taskId, elapsedMs, at}` or null; clears the queue.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun getTrackingActionQueue(): String? {
        return consumeReminderRelatedQueue { NotificationActionQueue.getAndClearTracking(activity) }
    }

    /**
     * Focus-mode notification Pause/Resume/Skip/Complete taps (#10683).
     * JSON array of `{type, at}` or null; clears the queue.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun getFocusActionQueue(): String? {
        return consumeReminderRelatedQueue { NotificationActionQueue.getAndClearFocus(activity) }
    }

    /** Epoch ms of the latest remote-tracking Stop tap, or null; clears it. */
    @Suppress("unused")
    @JavascriptInterface
    fun getRemoteTrackingStopQueue(): String? {
        return consumeReminderRelatedQueue { NotificationActionQueue.getAndClearRemoteStop(activity) }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun setSuperSyncCredentials(baseUrl: String, accessToken: String) {
        safeCall("Failed to set SuperSync credentials") {
            BackgroundSyncCredentialStore.save(activity, baseUrl, accessToken)
            SyncReminderScheduler.ensureScheduled(activity)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun clearSuperSyncCredentials() {
        safeCall("Failed to clear SuperSync credentials") {
            BackgroundSyncCredentialStore.clear(activity)
            CaptureKeyStore.set(activity, "")
            SyncReminderScheduler.cancel(activity)
        }
    }

    /**
     * WebDAV/Nextcloud counterpart of [setSuperSyncCredentials]: the worker
     * GETs [fileUrl] and reads reminders from it. Drops SuperSync credentials.
     * The E2EE password comes via [setSuperSyncEncryptionPassword].
     * NEVER log [authorization].
     */
    @Suppress("unused")
    @JavascriptInterface
    fun setFileSyncCredentials(fileUrl: String, authorization: String, isEncryptionExpected: Boolean) {
        safeCall("Failed to set file sync credentials") {
            BackgroundSyncCredentialStore.saveFileSync(
                activity,
                BackgroundSyncCredentialStore.FileSyncCredentials(fileUrl, authorization, isEncryptionExpected),
            )
            SyncReminderScheduler.ensureScheduled(activity)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun clearFileSyncCredentials() {
        safeCall("Failed to clear file sync credentials") {
            BackgroundSyncCredentialStore.clearFileSync(activity)
            if (!BackgroundSyncCredentialStore.hasAnyCredentials(activity)) {
                SyncReminderScheduler.cancel(activity)
            }
        }
    }

    /**
     * Mirrors the reminder settings [com.superproductivity.superproductivity.service.SyncReminderWorker]
     * must honor when it schedules alarms from synced ops while the app is closed.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun setBackgroundReminderSettings(isDisabled: Boolean, useAlarmStyle: Boolean) {
        safeCall("Failed to set background reminder settings") {
            BackgroundReminderSettingsStore.save(activity, isDisabled, useAlarmStyle)
        }
    }

    /**
     * Mirrors the start-of-next-day offset used when a repeat clock falls
     * before that boundary (#3378). A separate method so an old WebView that
     * only calls [setBackgroundReminderSettings] keeps working, and so that
     * call does not reset an offset already stored.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun setStartOfNextDayDiffMs(diffMs: Int) {
        safeCall("Failed to set start-of-next-day offset") {
            BackgroundReminderSettingsStore.saveStartOfNextDayDiffMs(activity, diffMs.toLong())
        }
    }

    /**
     * Mirrors the open app's repeat configs to the background repeat-reminder
     * cache (RepeatReminderCache.replaceFromApp). Optional on the JS side so
     * an old bundle paired with this APK keeps working. With sync off, also
     * keeps the alarms coming from it while the app is closed.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun setRepeatCfgSnapshot(json: String) {
        safeCall("Failed to store repeat configs") {
            if (RepeatReminderCache.replaceFromApp(activity, json)) {
                val appContext = activity.applicationContext
                // Off the bridge thread: JS waits for this call, and the first
                // run registers up to REPEAT_MAX_SCHEDULED alarms.
                Thread({
                    try {
                        if (LocalRepeatReminderRefill.run(appContext)) {
                            LocalRepeatReminderRefill.ensureScheduled(appContext)
                        }
                    } catch (e: Exception) {
                        Log.e(TAG, "Repeat reminder refill failed", e)
                    }
                }, "local-repeat-refill").start()
            }
        }
    }

    /**
     * Mirrors the SuperSync E2EE password so background reminder sync can
     * decrypt op payloads (encrypted end-to-end since #8670). Separate method
     * from [setSuperSyncCredentials] so an old JS bundle paired with a new APK
     * (and vice versa) keeps working. Empty string clears the password.
     * NEVER log the password.
     */
    @Suppress("unused")
    @JavascriptInterface
    fun setSuperSyncEncryptionPassword(password: String) {
        safeCall("Failed to set SuperSync encryption password") {
            BackgroundSyncCredentialStore.setEncryptionPassword(activity, password)
        }
    }

    @Suppress("unused")
    @JavascriptInterface
    fun openAppNotificationSettings() {
        safeCall("Failed to open notification settings") {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.parse("package:${activity.packageName}")
                }
            }
            activity.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    fun callJavaScriptFunction(script: String) {
        webView.post { webView.evaluateJavascript(script) { } }
    }

    companion object {
        private const val TAG = "JavaScriptInterface"
        // TODO rename to WINDOW_PROPERTY
        const val FN_PREFIX: String = "window.$WINDOW_INTERFACE_PROPERTY."
    }
}
