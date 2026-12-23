package com.superproductivity.superproductivity.service

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The app starts the next focus session right after one ends: the break after
 * a work session, and in Pomodoro the next work session after a break. That
 * start must not cancel the "Session Complete" / "Break Complete" alarm
 * notification, because cancelling a notification also stops its sound
 * (#10794). The left-over notification must not offer Skip/Complete either:
 * in the next session they would freeze it natively while the app ignores them.
 *
 * The alarm must also ring when the phone sleeps at the end of the session.
 *
 * MUST run on an emulator/device: the assertions read the posted notifications
 * back from [NotificationManagerCompat.getActiveNotifications].
 *
 * Run: ./gradlew :app:connectedPlayDebugAndroidTest (emulator/device required).
 */
@RunWith(AndroidJUnit4::class)
class FocusCompletionAlarmInstrumentedTest {

    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context: Context get() = instrumentation.targetContext

    @Before
    fun setUp() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            instrumentation.uiAutomation.grantRuntimePermission(
                context.packageName,
                Manifest.permission.POST_NOTIFICATIONS,
            )
        }
        FocusModeNotificationHelper.cancelCompletionNotification(context)
        // cancel() reaches the system asynchronously: without this wait, the alarm
        // the previous test deliberately kept still reads as this test's alarm.
        waitUntil { activeCompletionNotification() == null }
    }

    @After
    fun cleanUp() {
        instrumentation.runOnMainSync {
            context.stopService(Intent(context, FocusModeForegroundService::class.java))
        }
        waitUntil { !FocusModeForegroundService.isRunning }
        FocusModeNotificationHelper.cancelCompletionNotification(context)
    }

    @Test
    fun breakStartKeepsTheSessionCompleteAlarm() {
        assertNextSessionKeepsAlarm(endedIsBreak = false, expectedTitle = "Session Complete")
    }

    @Test
    fun workStartKeepsTheBreakCompleteAlarm() {
        assertNextSessionKeepsAlarm(endedIsBreak = true, expectedTitle = "Break Complete")
    }

    /**
     * While a phone sleeps with its screen off, the clock goes on but the uptime
     * that handler delays run on stops. Moving the clock to the end of the break
     * leaves the service in that state: its delay still has minutes to go.
     */
    @Test
    fun breakThatEndsWhileThePhoneSleepsRingsTheAlarm() {
        val alarmManager = context.getSystemService(AlarmManager::class.java)
        // The service uses other alarms with the "Alarms & reminders" permission,
        // which a new install lacks from Android 14 on.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            assertFalse("needs a fresh install", alarmManager.canScheduleExactAlarms())
        }
        assertBreakRingsAfterSleep()

        // Granted last and kept: taking it away again kills the app.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            shell("appops set ${context.packageName} SCHEDULE_EXACT_ALARM allow")
            waitUntil { alarmManager.canScheduleExactAlarms() }
            waitUntil { !FocusModeForegroundService.isRunning }
            FocusModeNotificationHelper.cancelCompletionNotification(context)
            waitUntil { activeCompletionNotification() == null }

            assertBreakRingsAfterSleep()
        }
    }

    private fun assertBreakRingsAfterSleep() {
        startFocus(isBreak = true, remainingMs = NEXT_SESSION_MS)
        waitUntil { FocusModeForegroundService.isRunning }
        instrumentation.waitForIdleSync()

        val clockOffsetMs = System.currentTimeMillis() - SystemClock.elapsedRealtime()
        try {
            setClock(System.currentTimeMillis() + NEXT_SESSION_MS)
            val alarm = awaitCompletionNotification()
            assertNotNull("the break ended without an alarm", alarm)
            assertEquals(
                "Break Complete",
                alarm!!.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
            )
        } finally {
            setClock(SystemClock.elapsedRealtime() + clockOffsetMs)
        }
    }

    private fun setClock(timeMs: Long) {
        shell("cmd alarm set-time $timeMs")
        check(System.currentTimeMillis() in timeMs..timeMs + TIMEOUT_MS) { "the clock did not move" }
    }

    private fun shell(command: String) {
        val output = instrumentation.uiAutomation.executeShellCommand(command)
        // Reading to the end waits for the command to finish.
        ParcelFileDescriptor.AutoCloseInputStream(output).use { it.readBytes() }
    }

    private fun assertNextSessionKeepsAlarm(endedIsBreak: Boolean, expectedTitle: String) {
        startFocus(isBreak = endedIsBreak, remainingMs = SHORT_SESSION_MS)
        val alarm = awaitCompletionNotification()
        assertNotNull("no completion alarm after the session ended", alarm)
        assertEquals(
            expectedTitle,
            alarm!!.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        )
        // The service stops itself on completion; the app's start of the next
        // session reaches a stopped service, as in the real flow.
        waitUntil { !FocusModeForegroundService.isRunning }

        startFocus(isBreak = !endedIsBreak, remainingMs = NEXT_SESSION_MS)
        waitUntil { FocusModeForegroundService.isRunning }
        instrumentation.waitForIdleSync()
        SystemClock.sleep(SETTLE_MS)

        val kept = activeCompletionNotification()
        assertNotNull("starting the next session cancelled the completion alarm", kept)
        assertEquals(0, kept!!.actions?.size ?: 0)
    }

    // Mirrors JavaScriptInterface.startFocusModeService.
    private fun startFocus(isBreak: Boolean, remainingMs: Long) {
        FocusModeForegroundService.markStartPending()
        ContextCompat.startForegroundService(
            context,
            Intent(context, FocusModeForegroundService::class.java)
                .setAction(FocusModeForegroundService.ACTION_START)
                .putExtra(FocusModeForegroundService.EXTRA_TITLE, "Focus")
                .putExtra(FocusModeForegroundService.EXTRA_DURATION_MS, remainingMs)
                .putExtra(FocusModeForegroundService.EXTRA_REMAINING_MS, remainingMs)
                .putExtra(FocusModeForegroundService.EXTRA_IS_BREAK, isBreak)
        )
    }

    private fun activeCompletionNotification(): Notification? =
        NotificationManagerCompat.from(context).activeNotifications
            .firstOrNull { it.id == FocusModeNotificationHelper.COMPLETION_NOTIFICATION_ID }
            ?.notification

    // notify() is enqueued asynchronously by the system, so poll.
    private fun awaitCompletionNotification(): Notification? {
        val deadline = SystemClock.uptimeMillis() + COMPLETION_TIMEOUT_MS
        while (true) {
            val posted = activeCompletionNotification()
            if (posted != null || SystemClock.uptimeMillis() >= deadline) return posted
            SystemClock.sleep(100)
        }
    }

    private fun waitUntil(condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + TIMEOUT_MS
        while (!condition()) {
            check(SystemClock.uptimeMillis() < deadline) { "condition not met in ${TIMEOUT_MS}ms" }
            SystemClock.sleep(50)
        }
    }

    private companion object {
        const val SHORT_SESSION_MS = 1_000L
        const val NEXT_SESSION_MS = 5 * 60_000L
        const val COMPLETION_TIMEOUT_MS = 10_000L
        const val TIMEOUT_MS = 5_000L

        // Gives a cancel issued by the start time to reach the system.
        const val SETTLE_MS = 500L
    }
}
