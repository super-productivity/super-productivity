package com.superproductivity.superproductivity.service

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.webkit.WebView
import androidx.localbroadcastmanager.content.LocalBroadcastManager
import androidx.test.InstrumentationRegistry
import androidx.test.runner.AndroidJUnit4
import com.superproductivity.superproductivity.receiver.ReminderActionReceiver
import com.superproductivity.superproductivity.webview.JavaScriptInterface
import com.superproductivity.superproductivity.widget.ReminderDoneQueue
import com.superproductivity.superproductivity.widget.WidgetDoneQueue
import org.json.JSONArray
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class ReminderDoneQueueInstrumentedTest {
    private val appContext = InstrumentationRegistry.getTargetContext().applicationContext
    // Use an isolated file even if the test is run with real pending reminder taps.
    private val context = object : ContextWrapper(appContext) {
        override fun getApplicationContext(): Context = this

        override fun getSharedPreferences(name: String, mode: Int): SharedPreferences =
            super.getSharedPreferences(if (name == PREFS_NAME) TEST_PREFS_NAME else name, mode)
    }
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val prefsFile =
        File(appContext.applicationInfo.dataDir, "shared_prefs/$TEST_PREFS_NAME.xml")

    @Before
    fun reset() {
        assertTrue(prefs.edit().clear().commit())
    }

    @After
    fun cleanUp() {
        appContext.deleteSharedPreferences(TEST_PREFS_NAME)
    }

    @Test
    fun retiringPageCannotAcknowledgeAWidgetTapWhoseWriteWasRejected() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val isolated = object : ContextWrapper(appContext) {
                override fun getSharedPreferences(name: String, mode: Int) = prefs
            }
            val activity = object : Activity() {
                override fun getApplicationContext(): Context = isolated
            }
            val view = WebView(appContext)
            try {
                val bridge = JavaScriptInterface(activity, view)
                assertTrue(bridge.setReminderWritesFlushed(true))
                WidgetDoneQueue.setTarget(activity, "task", true)
                val pending = checkNotNull(bridge.peekWidgetDoneQueue())
                assertTrue(bridge.prepareReminderWebViewRetirement())
                assertFalse(bridge.setReminderWritesFlushed(false))
                bridge.ackWidgetDoneQueue(pending)
                assertEquals(pending, WidgetDoneQueue.peekJson(activity))
                val nextPage = JavaScriptInterface(activity, view)
                nextPage.ackWidgetDoneQueue(pending)
                assertNull(WidgetDoneQueue.peekJson(activity))
            } finally {
                view.destroy()
            }
        }
    }

    @Test
    fun migratesLegacyTasksToStableIndividualEventsAndAcknowledgesOnlyOne() {
        assertTrue(prefs.edit().putString(KEY_DONE_TASKS, """["task-1","task-1","task-2"]""").commit())

        val snapshot = ReminderDoneQueue.peek(context)
        val events = JSONArray(snapshot!!)
        val firstId = events.getJSONObject(0).getString("id")
        val secondId = events.getJSONObject(1).getString("id")
        assertEquals(3, events.length())
        assertEquals("task-1", events.getJSONObject(0).getString("taskId"))
        assertEquals("task-1", events.getJSONObject(1).getString("taskId"))
        assertEquals("task-2", events.getJSONObject(2).getString("taskId"))
        assertNotEquals(firstId, secondId)
        assertEquals(snapshot, ReminderDoneQueue.peek(context))
        assertTrue(prefsFile.readText().contains(firstId))
        assertTrue(prefsFile.readText().contains(secondId))

        assertFalse(ReminderDoneQueue.acknowledge(context, "task-1"))
        assertTrue(ReminderDoneQueue.acknowledge(context, firstId))
        val remaining = JSONArray(ReminderDoneQueue.peek(context)!!)
        assertEquals(2, remaining.length())
        assertEquals(secondId, remaining.getJSONObject(0).getString("id"))
        assertEquals(events.getJSONObject(2).getString("id"), remaining.getJSONObject(1).getString("id"))
        val committed = prefsFile.readText()
        assertFalse(committed.contains(firstId))
        assertTrue(committed.contains(secondId))
    }

    @Test
    fun doneReceiverCommitsBeforeSendingContentlessDrainSignal() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val runningWebView = Any()
        val broadcasts = LocalBroadcastManager.getInstance(appContext)
        val delivered = CountDownLatch(1)
        var signal: Intent? = null
        var persistedAtSignal: String? = null
        val listener = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                signal = intent
                persistedAtSignal = prefsFile.readText()
                delivered.countDown()
            }
        }
        broadcasts.registerReceiver(listener, IntentFilter(ReminderActionReceiver.ACTION_DONE_DRAIN))
        try {
            instrumentation.runOnMainSync {
                // This test verifies delivery to an existing app. Cold starts
                // now send the request through the headless bridge.
                ReminderDoneForegroundService.appWebViewStarting(runningWebView)
                ReminderActionReceiver().onReceive(
                    context,
                    Intent(ReminderActionReceiver.ACTION_DONE)
                        .putExtra(ReminderActionReceiver.EXTRA_REMINDER_ID, "reminder-1")
                        .putExtra(ReminderActionReceiver.EXTRA_RELATED_ID, "task-1"),
                )
            }
            assertTrue("Expected the reminder Done drain signal", delivered.await(5, TimeUnit.SECONDS))
            val request = signal!!.getStringExtra(ReminderDoneForegroundService.EXTRA_REQUEST)
            assertFalse(signal!!.hasExtra(ReminderActionReceiver.EXTRA_RELATED_ID))
            val event = JSONArray(ReminderDoneQueue.peek(context)!!).getJSONObject(0)
            assertEquals("task-1", event.getString("taskId"))
            assertTrue(persistedAtSignal!!.contains(event.getString("id")))
            assertTrue(ReminderDoneQueue.acknowledge(context, event.getString("id")))
            assertNull(ReminderDoneQueue.peek(context))
            if (request != null) ReminderDoneForegroundService.finish(context, request)
        } finally {
            broadcasts.unregisterReceiver(listener)
            instrumentation.runOnMainSync {
                ReminderDoneForegroundService.appWebViewDestroyed(runningWebView)
            }
        }
    }

    @Test
    fun legacyReadProjectsTaskIdStringsInOrderAndClearsTheQueue() {
        assertTrue(prefs.edit().putString(KEY_DONE_TASKS, """["task-1","task-1"]""").commit())
        assertEquals("""["task-1","task-1"]""", ReminderDoneQueue.getAndClear(context))
        assertNull(ReminderDoneQueue.getAndClear(context))

        assertTrue(prefs.edit().putString(KEY_DONE_TASKS, """["task-1","task-1"]""").commit())
        assertTrue(ReminderDoneQueue.enqueue(context, "task-2"))
        assertEquals("""["task-1","task-1","task-2"]""", ReminderDoneQueue.getAndClear(context))
        assertFalse(prefs.contains(KEY_DONE_TASKS))
        assertNull(ReminderDoneQueue.peek(context))
    }

    @Test
    fun newAndMigratedIdsAreUuidV7WithUnixMillisecondTimestamps() {
        assertTrue(prefs.edit().putString(KEY_DONE_TASKS, """["task-1"]""").commit())
        val before = System.currentTimeMillis()
        assertTrue(ReminderDoneQueue.enqueue(context, "task-2"))
        val after = System.currentTimeMillis()
        val events = JSONArray(ReminderDoneQueue.peek(context)!!)
        assertEquals(2, events.length())
        for (index in 0 until events.length()) {
            val id = UUID.fromString(events.getJSONObject(index).getString("id"))
            assertEquals(7, id.version())
            assertEquals(2, id.variant())
            assertTrue((id.mostSignificantBits ushr 16) in before..after)
        }
    }

    companion object {
        private const val PREFS_NAME = "SuperProductivityReminderDone"
        private const val TEST_PREFS_NAME = "ReminderDoneQueueInstrumentedTest"
        private const val KEY_DONE_TASKS = "DONE_TASK_IDS"
    }
}
