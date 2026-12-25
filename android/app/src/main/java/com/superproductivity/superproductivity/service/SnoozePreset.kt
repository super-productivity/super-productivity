package com.superproductivity.superproductivity.service

import java.util.Calendar
import java.util.TimeZone

internal enum class SnoozePreset {
    ONE_HOUR,
    THREE_HOURS,
    TOMORROW;

    fun triggerAt(
        now: Long,
        zone: TimeZone = TimeZone.getDefault(),
        startOfNextDayDiffMs: Long = 0L,
    ): Long = when (this) {
        ONE_HOUR -> now + 60 * 60 * 1000L
        THREE_HOURS -> now + 3 * 60 * 60 * 1000L
        TOMORROW -> Calendar.getInstance(zone).apply {
            timeInMillis = now - startOfNextDayDiffMs
            set(Calendar.HOUR_OF_DAY, 9)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            add(Calendar.DAY_OF_MONTH, if (startOfNextDayDiffMs > 9 * 60 * 60 * 1000L) 2 else 1)
        }.timeInMillis
    }
}
