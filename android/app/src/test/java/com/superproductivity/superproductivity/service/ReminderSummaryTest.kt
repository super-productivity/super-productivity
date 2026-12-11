package com.superproductivity.superproductivity.service

import com.superproductivity.superproductivity.service.ReminderNotificationHelper.POST_SETTLE_MS
import com.superproductivity.superproductivity.service.ReminderNotificationHelper.SUMMARY_NOTIFICATION_ID
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderSummaryTest {
    private val nowMs = 1_000_000L

    private fun isOrphaned(groupIds: List<Int>, cancelledId: Int, recentPostAtMs: Map<Int, Long> = emptyMap()) =
        isOrphaned(groupIds, setOf(cancelledId), recentPostAtMs)

    private fun isOrphaned(groupIds: List<Int>, cancelledIds: Set<Int>, recentPostAtMs: Map<Int, Long> = emptyMap()) =
        ReminderNotificationHelper.isSummaryOrphaned(groupIds, cancelledIds, recentPostAtMs, nowMs)

    @Test
    fun `the summary goes with the last reminder, even while that one is still listed`() {
        assertTrue(isOrphaned(listOf(7, SUMMARY_NOTIFICATION_ID), cancelledId = 7))
    }

    @Test
    fun `a summary left alone from earlier goes too`() {
        assertTrue(isOrphaned(listOf(SUMMARY_NOTIFICATION_ID), cancelledId = 7))
    }

    @Test
    fun `the summary stays while another reminder is shown`() {
        assertFalse(isOrphaned(listOf(7, 8, SUMMARY_NOTIFICATION_ID), cancelledId = 7))
        assertFalse(isOrphaned(listOf(8, SUMMARY_NOTIFICATION_ID), cancelledId = 7))
    }

    @Test
    fun `nothing to cancel without a listed summary`() {
        assertFalse(isOrphaned(emptyList(), cancelledId = 7))
        assertFalse(isOrphaned(listOf(7), cancelledId = 7))
    }

    @Test
    fun `the summary stays right after another reminder's post, which may not be listed yet`() {
        assertFalse(isOrphaned(listOf(7, SUMMARY_NOTIFICATION_ID), cancelledId = 7, mapOf(8 to nowMs - 150)))
        assertFalse(
            isOrphaned(listOf(SUMMARY_NOTIFICATION_ID), cancelledId = 7, mapOf(8 to nowMs - POST_SETTLE_MS + 1)),
        )
    }

    // Done or Snooze tapped on the heads-up, which shows for about five seconds.
    @Test
    fun `a reminder acted on right after its own post takes the summary with it`() {
        assertTrue(isOrphaned(listOf(7, SUMMARY_NOTIFICATION_ID), cancelledId = 7, mapOf(7 to nowMs - 2_000)))
    }

    @Test
    fun `a post older than the settle time holds nothing back`() {
        assertTrue(isOrphaned(listOf(7, SUMMARY_NOTIFICATION_ID), cancelledId = 7, mapOf(8 to nowMs - POST_SETTLE_MS)))
    }

    // Done cancels all of a task's reminders; the other one can still be listed.
    @Test
    fun `a task's reminders cancelled together take the summary with them`() {
        val group = listOf(7, 8, SUMMARY_NOTIFICATION_ID)
        assertTrue(isOrphaned(group, cancelledIds = setOf(7, 8, 9), mapOf(7 to nowMs - 1_000, 8 to nowMs - 1_000)))
        assertFalse(isOrphaned(group, cancelledId = 8))
    }

    @Test
    fun `cancelling reminders together still keeps another task's reminder`() {
        assertFalse(isOrphaned(listOf(7, 8, 10, SUMMARY_NOTIFICATION_ID), cancelledIds = setOf(7, 8, 9)))
        assertFalse(isOrphaned(listOf(7, SUMMARY_NOTIFICATION_ID), cancelledIds = setOf(7, 8), mapOf(10 to nowMs - 150)))
    }
}
