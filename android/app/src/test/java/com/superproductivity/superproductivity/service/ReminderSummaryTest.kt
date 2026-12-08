package com.superproductivity.superproductivity.service

import com.superproductivity.superproductivity.service.ReminderNotificationHelper.POST_SETTLE_MS
import com.superproductivity.superproductivity.service.ReminderNotificationHelper.SUMMARY_NOTIFICATION_ID
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderSummaryTest {
    private fun isOrphaned(groupIds: List<Int>, cancelledId: Int, msSinceLastPost: Long = POST_SETTLE_MS) =
        ReminderNotificationHelper.isSummaryOrphaned(groupIds, cancelledId, msSinceLastPost)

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
    fun `the summary stays right after a post, which may not be listed yet`() {
        assertFalse(isOrphaned(listOf(7, SUMMARY_NOTIFICATION_ID), cancelledId = 7, msSinceLastPost = 150))
        assertFalse(isOrphaned(listOf(SUMMARY_NOTIFICATION_ID), cancelledId = 7, msSinceLastPost = POST_SETTLE_MS - 1))
    }
}
