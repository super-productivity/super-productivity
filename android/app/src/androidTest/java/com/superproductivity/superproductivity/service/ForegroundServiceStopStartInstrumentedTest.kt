package com.superproductivity.superproductivity.service

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A start queued while the service is still handling a stop must survive
 * (#12047). With an unconditional stopSelf() the stop tears the service down
 * anyway. This covers the deterministic variant: both calls are issued in one
 * main-thread turn, so the start reaches the system while the service is
 * still foreground and is silently dropped. The crash variant (the start
 * landing between stopForeground() and stopSelf()) shares the same root but
 * can't be timed deterministically.
 *
 * Run: ./gradlew :app:connectedPlayDebugAndroidTest (emulator/device required).
 */
@RunWith(AndroidJUnit4::class)
class ForegroundServiceStopStartInstrumentedTest {

    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context: Context get() = instrumentation.targetContext

    @After
    fun cleanUp() {
        instrumentation.runOnMainSync {
            TrackingForegroundService.requestStop(context)
            context.stopService(Intent(context, FocusModeForegroundService::class.java))
        }
        waitUntil { !TrackingForegroundService.isTracking && !FocusModeForegroundService.isRunning }
    }

    @Test
    fun trackingStartQueuedBehindAStopKeepsTracking() {
        startTracking("task-1")
        waitUntil { TrackingForegroundService.currentTaskId == "task-1" }

        instrumentation.runOnMainSync {
            TrackingForegroundService.requestStop(context)
            startTracking("task-2")
        }
        instrumentation.waitForIdleSync()
        SystemClock.sleep(SETTLE_MS)

        assertTrue(TrackingForegroundService.isTracking)
        assertEquals("task-2", TrackingForegroundService.currentTaskId)
    }

    @Test
    fun focusStartQueuedBehindAStopKeepsRunning() {
        startFocus()
        waitUntil { FocusModeForegroundService.isRunning }

        instrumentation.runOnMainSync {
            context.startService(
                Intent(context, FocusModeForegroundService::class.java)
                    .setAction(FocusModeForegroundService.ACTION_STOP)
            )
            startFocus()
        }
        instrumentation.waitForIdleSync()
        SystemClock.sleep(SETTLE_MS)

        assertTrue(FocusModeForegroundService.isRunning)
    }

    // Mirrors JavaScriptInterface.startTrackingService.
    private fun startTracking(taskId: String) {
        TrackingForegroundService.markStartPending()
        ContextCompat.startForegroundService(
            context,
            Intent(context, TrackingForegroundService::class.java)
                .setAction(TrackingForegroundService.ACTION_START)
                .putExtra(TrackingForegroundService.EXTRA_TASK_ID, taskId)
                .putExtra(TrackingForegroundService.EXTRA_TASK_TITLE, "Title")
        )
    }

    // Mirrors JavaScriptInterface.startFocusModeService.
    private fun startFocus() {
        FocusModeForegroundService.markStartPending()
        ContextCompat.startForegroundService(
            context,
            Intent(context, FocusModeForegroundService::class.java)
                .setAction(FocusModeForegroundService.ACTION_START)
                .putExtra(FocusModeForegroundService.EXTRA_TITLE, "Focus")
                .putExtra(FocusModeForegroundService.EXTRA_DURATION_MS, 25 * 60_000L)
                .putExtra(FocusModeForegroundService.EXTRA_REMAINING_MS, 25 * 60_000L)
        )
    }

    private fun waitUntil(condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + TIMEOUT_MS
        while (!condition()) {
            check(SystemClock.uptimeMillis() < deadline) { "condition not met in ${TIMEOUT_MS}ms" }
            SystemClock.sleep(50)
        }
    }

    private companion object {
        const val TIMEOUT_MS = 5_000L

        // Lets a stop's onDestroy, queued after the second start, run too.
        const val SETTLE_MS = 500L
    }
}
