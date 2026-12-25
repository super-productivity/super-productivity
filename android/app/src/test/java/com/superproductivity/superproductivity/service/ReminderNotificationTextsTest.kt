package com.superproductivity.superproductivity.service

import org.junit.Assert.assertEquals
import org.junit.Test

class ReminderNotificationTextsTest {
    private val defaults = ReminderNotificationTexts()

    // The keys AndroidReminderTextsEffects sends.
    private val german = """{"task":"Erinnerung","dueDate":"Fällige Aufgabe","deadline":"Fristen-Erinnerung",
        "summary":"Aufgaben-Erinnerungen","done":"Erledigt","snooze10m":"In 10 Min.","snooze":"Schlummern",
        "oneHour":"in einer Stunde","threeHours":"in 3 Stunden","tomorrow":"Morgen"}"""

    @Test
    fun `reads every text the app sends`() {
        assertEquals(
            ReminderNotificationTexts(
                task = "Erinnerung",
                dueDate = "Fällige Aufgabe",
                deadline = "Fristen-Erinnerung",
                summary = "Aufgaben-Erinnerungen",
                done = "Erledigt",
                snooze10m = "In 10 Min.",
                snooze = "Schlummern",
                oneHour = "in einer Stunde",
                threeHours = "in 3 Stunden",
                tomorrow = "Morgen",
            ),
            ReminderNotificationTexts.fromJson(german),
        )
    }

    @Test
    fun `stays English until the app has sent texts, or when they are unreadable`() {
        assertEquals(defaults, ReminderNotificationTexts.fromJson(null))
        assertEquals(defaults, ReminderNotificationTexts.fromJson("not json"))
    }

    @Test
    fun `a missing or blank text falls back alone`() {
        assertEquals(
            defaults.copy(done = "Erledigt"),
            ReminderNotificationTexts.fromJson("""{"done":"Erledigt","task":" "}"""),
        )
    }

    @Test
    fun `picks the body for the kind of reminder`() {
        assertEquals("Due date reminder", defaults.bodyFor("DUE_DATE"))
        assertEquals("Deadline reminder", defaults.bodyFor("DEADLINE"))
        assertEquals("Task reminder", defaults.bodyFor("TASK"))
        assertEquals("Task reminder", defaults.bodyFor("SOMETHING_NEW"))
    }
}
