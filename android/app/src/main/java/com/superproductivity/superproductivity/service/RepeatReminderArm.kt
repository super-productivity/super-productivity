package com.superproductivity.superproductivity.service

import android.content.Context
import java.util.TimeZone

/**
 * Arms the repeat alarms derived from the cache the worker already has.
 * Does not download anything. [protectedIds] are task reminder ids this run
 * already scheduled (or that the sync file still lists): the task path owns
 * those alarms, including a live instance whose id is `rpt_<cfg>_<day>`.
 */
internal fun armRepeatReminders(
    context: Context,
    state: RepeatCfgSyncState,
    useAlarmStyle: Boolean,
    protectedIds: Set<String>,
    now: Long = System.currentTimeMillis(),
    zone: TimeZone = TimeZone.getDefault(),
    retainProtectedSlots: Boolean = false,
) {
    val stored = RepeatReminderCache.getSlots(context)
    // No snapshot yet (for example a WebDAV 304 before the first readable
    // file): do not claim the alarm list, or the app's pre-scheduled
    // occurrences could never be reconciled.
    if (stored == null && state.cfgs.none { it.isComplete }) return

    val offset = BackgroundReminderSettingsStore.get(context).startOfNextDayDiffMs
    val derived = upcomingRepeatReminders(state, now, zone, offset)
        .filter { it.taskId !in protectedIds }
    val armed = ReminderAlarmStore.getAll(context)
    val previous = stored ?: seedRepeatSlots(
        armed.map { it.reminderId to it.triggerAtMs },
        state,
        zone,
    ).ifEmpty { null }
    val armedTitles = armed.associate { it.reminderId to it.title }
    val plan = planRepeatReminderSlots(previous, derived, now, armedTitles)
    for (reminderId in plan.toCancel) {
        if (reminderId in protectedIds || isLiveRepeatInstance(reminderId, state, zone)) continue
        cancelReminderById(context, reminderId)
    }
    for (reminder in plan.toSchedule) {
        if (reminder.taskId in protectedIds) continue
        scheduleReminderFromSync(context, reminder, useAlarmStyle)
    }
    // A series that waits for completion can be paused later. Keep its still-armed
    // slots in the next diff, so the worker then cancels even the occurrences
    // beyond the app's cap.
    val slots = if (retainProtectedSlots) {
        plan.slots + previous.orEmpty().filter { (id, at) ->
            at > now && id in protectedIds && id in armedTitles
        }
    } else plan.slots
    RepeatReminderCache.saveSlots(context, slots)
}
