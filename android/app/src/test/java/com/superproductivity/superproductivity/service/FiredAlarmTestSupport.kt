package com.superproductivity.superproductivity.service

/**
 * True when an alarm firing at its own time, [triggerAtMs], would not ring
 * then: dropped, or armed again for a later time. Tests that only ask
 * "cancelled or kept" use this; moved alarms are checked with
 * [ReminderChangeResult.checkFiredAlarm] directly.
 */
internal fun ReminderChangeResult.isAlarmStale(taskId: String, triggerAtMs: Long, reminderType: String): Boolean =
    checkFiredAlarm(taskId, triggerAtMs, reminderType, nowMs = triggerAtMs) != FiredAlarmCheck.Ring
