package com.superproductivity.superproductivity.service

import org.junit.Assert.assertEquals
import org.junit.Test

class KnownReminderTitleTest {
    private fun alarm(relatedId: String, title: String, reminderId: String = relatedId) =
        ReminderAlarmStore.AlarmData(
            notificationId = reminderId.hashCode(),
            reminderId = reminderId,
            relatedId = relatedId,
            title = title,
            reminderType = "TASK",
            triggerAtMs = 4102444200000L,
            useAlarmStyle = false,
            isOngoing = false,
        )

    @Test
    fun `an untitled deadline takes the title the app armed for the task`() {
        val stored = listOf(alarm("other", "Water plants"), alarm("t1", "Call mom"))
        assertEquals("Call mom", knownTitleOf("t1", stored))
    }

    @Test
    fun `a real title wins over a generic one stored for the same task`() {
        val stored = listOf(
            alarm("t1", UNTITLED_REMINDER_TITLE, reminderId = "t1_deadline"),
            alarm("t1", "Call mom"),
        )
        assertEquals("Call mom", knownTitleOf("t1", stored))
    }

    @Test
    fun `falls back to the generic title without a titled alarm of the task`() {
        assertEquals(UNTITLED_REMINDER_TITLE, knownTitleOf("t1", emptyList()))
        assertEquals(UNTITLED_REMINDER_TITLE, knownTitleOf("t1", listOf(alarm("other", "Water plants"))))
        assertEquals(UNTITLED_REMINDER_TITLE, knownTitleOf("t1", listOf(alarm("t1", " "))))
    }
}
