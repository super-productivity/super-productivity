package com.superproductivity.superproductivity.service

import android.app.Notification
import org.junit.Assert.assertEquals
import org.junit.Test

class AlarmRingCapTest {
    @Test
    fun `a silenced reminder stops repeating its sound and does not alert again`() {
        val ringing = Notification.FLAG_INSISTENT or Notification.FLAG_ONGOING_EVENT

        val silenced = ReminderNotificationHelper.silencedFlags(ringing)

        assertEquals(Notification.FLAG_ONGOING_EVENT or Notification.FLAG_ONLY_ALERT_ONCE, silenced)
    }
}
