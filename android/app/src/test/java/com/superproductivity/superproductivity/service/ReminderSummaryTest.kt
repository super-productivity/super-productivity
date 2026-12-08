package com.superproductivity.superproductivity.service

import com.superproductivity.superproductivity.service.ReminderNotificationHelper.SUMMARY_NOTIFICATION_ID
import com.superproductivity.superproductivity.service.ReminderNotificationHelper.isSummaryOrphaned
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderSummaryTest {
    @Test
    fun `the summary goes with the last reminder, even while that one is still listed`() {
        assertTrue(isSummaryOrphaned(listOf(7, SUMMARY_NOTIFICATION_ID), cancelledId = 7))
    }

    @Test
    fun `a summary left alone from earlier goes too`() {
        assertTrue(isSummaryOrphaned(listOf(SUMMARY_NOTIFICATION_ID), cancelledId = 7))
    }

    @Test
    fun `the summary stays while another reminder is shown`() {
        assertFalse(isSummaryOrphaned(listOf(7, 8, SUMMARY_NOTIFICATION_ID), cancelledId = 7))
        assertFalse(isSummaryOrphaned(listOf(8, SUMMARY_NOTIFICATION_ID), cancelledId = 7))
    }

    @Test
    fun `nothing to cancel without a listed summary`() {
        assertFalse(isSummaryOrphaned(emptyList(), cancelledId = 7))
        assertFalse(isSummaryOrphaned(listOf(7), cancelledId = 7))
    }
}
