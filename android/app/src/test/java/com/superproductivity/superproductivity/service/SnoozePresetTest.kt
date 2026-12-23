package com.superproductivity.superproductivity.service

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant
import java.util.TimeZone

class SnoozePresetTest {
    private val zone = TimeZone.getTimeZone("America/New_York")

    private fun checkTrigger(preset: SnoozePreset, now: String, expected: String, offset: Long = 0L) {
        assertEquals(
            Instant.parse(expected).toEpochMilli(),
            preset.triggerAt(Instant.parse(now).toEpochMilli(), zone, offset)
        )
    }

    @Test
    fun hourPresetsUseElapsedTimeAcrossClockChanges() {
        checkTrigger(SnoozePreset.ONE_HOUR, "2026-03-08T06:30:00Z", "2026-03-08T07:30:00Z")
        checkTrigger(SnoozePreset.THREE_HOURS, "2026-11-01T04:30:00Z", "2026-11-01T07:30:00Z")
    }

    @Test
    fun tomorrowChangesAtLocalMidnightAndClearsSecondsAndMillis() {
        checkTrigger(SnoozePreset.TOMORROW, "2026-01-01T04:59:59.999Z", "2026-01-01T14:00:00Z")
        checkTrigger(SnoozePreset.TOMORROW, "2026-01-01T05:00:00Z", "2026-01-02T14:00:00Z")
    }

    @Test
    fun tomorrowUsesTheConfiguredDayStart() {
        val hour = 60 * 60 * 1000L
        checkTrigger(SnoozePreset.TOMORROW, "2026-01-06T06:00:00Z", "2026-01-06T14:00:00Z", 4 * hour)
        checkTrigger(SnoozePreset.TOMORROW, "2026-01-06T09:00:00Z", "2026-01-07T14:00:00Z", 4 * hour)
        checkTrigger(SnoozePreset.TOMORROW, "2026-01-06T14:30:00Z", "2026-01-07T14:00:00Z", 10 * hour)
        checkTrigger(SnoozePreset.TOMORROW, "2026-01-06T15:00:00Z", "2026-01-08T14:00:00Z", 10 * hour)
    }

    @Test
    fun tomorrowStaysAtNineAcrossBothClockChanges() {
        checkTrigger(SnoozePreset.TOMORROW, "2026-03-07T14:00:00Z", "2026-03-08T13:00:00Z")
        checkTrigger(SnoozePreset.TOMORROW, "2026-10-31T13:00:00Z", "2026-11-01T14:00:00Z")
    }
}
