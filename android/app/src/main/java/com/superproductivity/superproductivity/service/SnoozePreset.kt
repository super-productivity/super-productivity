package com.superproductivity.superproductivity.service

import java.util.Calendar
import java.util.TimeZone

internal enum class SnoozePreset(val label: String) {
    ONE_HOUR("1 hour"),
    THREE_HOURS("3 hours"),
    TOMORROW("Tomorrow at 9:00 AM");

    fun triggerAt(now: Long, zone: TimeZone = TimeZone.getDefault()): Long = when (this) {
        ONE_HOUR -> now + 60 * 60 * 1000L
        THREE_HOURS -> now + 3 * 60 * 60 * 1000L
        TOMORROW -> Calendar.getInstance(zone).apply {
            timeInMillis = now
            set(Calendar.HOUR_OF_DAY, 9)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            add(Calendar.DAY_OF_MONTH, 1)
        }.timeInMillis
    }
}
