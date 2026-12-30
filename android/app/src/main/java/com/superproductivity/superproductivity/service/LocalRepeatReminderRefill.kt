package com.superproductivity.superproductivity.service

import android.content.Context
import android.util.Log
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Keeps repeat reminders coming when sync is off and the app stays closed.
 *
 * The app arms alarms for the next [REPEAT_LOOKAHEAD_DAYS] days while it is
 * open. [SyncReminderWorker] moves that window along, but only for people with
 * a background-sync login. This does the same once a day from the configs the
 * app last sent, without any network.
 */
class LocalRepeatReminderRefillWorker(context: Context, params: WorkerParameters) :
    Worker(context, params) {

    override fun doWork(): Result {
        if (!LocalRepeatReminderRefill.run(applicationContext)) {
            LocalRepeatReminderRefill.cancel(applicationContext)
        }
        return Result.success()
    }
}

internal object LocalRepeatReminderRefill {
    private const val TAG = "LocalRepeatRefill"
    private const val WORK_NAME = "local_repeat_reminder_refill"

    /**
     * Arms what the window gained since the last run and cancels what the app's
     * new configs no longer contain. Returns false when there is nothing left
     * to do on a schedule: no configs, or a login whose worker does this job.
     * Holds the login lock like [SyncReminderWorker], so a login in between
     * cannot get this run's slots as its baseline.
     */
    fun run(context: Context): Boolean = synchronized(BackgroundSyncCredentialStore) { refill(context) }

    private fun refill(context: Context): Boolean {
        if (BackgroundSyncCredentialStore.hasAnyCredentials(context)) return false
        val settings = BackgroundReminderSettingsStore.get(context)
        val state = RepeatReminderCache.getState(context)
        // Disabled: the app cancelled its alarms, and the receiver drops the rest.
        if (settings.isDisabled) return state.cfgs.isNotEmpty()

        val slots = RepeatReminderCache.getSlots(context)
        // Start from an empty baseline instead of seeding it from the armed
        // alarms: those are the app's, and it cancels them itself.
        if (slots == null && state.cfgs.isNotEmpty()) {
            RepeatReminderCache.saveSlots(context, emptyMap())
        }
        armRepeatReminders(
            context,
            state,
            settings.useAlarmStyle,
            protectedIds = appOwnedRepeatSlots(slots.orEmpty().keys, state),
            retainProtectedSlots = true,
        )
        return state.cfgs.isNotEmpty()
    }

    /** Idempotent: KEEP leaves a running schedule alone. */
    fun ensureScheduled(context: Context) {
        try {
            val request = PeriodicWorkRequestBuilder<LocalRepeatReminderRefillWorker>(1, TimeUnit.DAYS)
                .setInitialDelay(1, TimeUnit.DAYS)
                .build()
            WorkManager.getInstance(context.applicationContext)
                .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to schedule repeat reminder refill", e)
        }
    }

    fun cancel(context: Context) {
        try {
            WorkManager.getInstance(context.applicationContext).cancelUniqueWork(WORK_NAME)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to cancel repeat reminder refill", e)
        }
    }
}

/**
 * Slots of configs the refill derives nothing for, but whose alarms the app
 * still sets under the same ids: the next occurrence of a config that waits for
 * completion. Days on which such a config is paused have no alarm to keep.
 */
internal fun appOwnedRepeatSlots(slotIds: Set<String>, state: RepeatCfgSyncState): Set<String> =
    slotIds.filterTo(HashSet()) { id ->
        val occurrence = parseRepeatOccurrenceId(id) ?: return@filterTo false
        val cfg = state.byId(occurrence.cfgId) ?: return@filterTo false
        cfg.waitForCompletion && !cfg.isPausedOn(occurrence.day)
    }
