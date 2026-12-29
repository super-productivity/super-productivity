package com.superproductivity.superproductivity.service

import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnit4
import androidx.work.ListenableWorker
import androidx.work.testing.TestListenableWorkerBuilder
import com.superproductivity.superproductivity.App
import com.superproductivity.superproductivity.widget.RemoteTaskChangeStore
import com.superproductivity.superproductivity.widget.WidgetData
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * On a device: the real [SyncReminderWorker] reads ops the app really produces
 * (background-widget-ops.json) from a mock SuperSync server while no WebView
 * exists, and the widget's list follows them.
 */
@RunWith(AndroidJUnit4::class)
class WidgetRemoteChangesInstrumentedTest {

    private val context: Context by lazy { InstrumentationRegistry.getInstrumentation().targetContext }
    private val keyValStore get() = (context.applicationContext as App).keyValStore
    private val fixtureOps: Map<String, JSONObject> by lazy {
        val assets = InstrumentationRegistry.getInstrumentation().context.assets
        val cases = JSONArray(assets.open("background-widget-ops.json").bufferedReader().use { it.readText() })
        (0 until cases.length()).map { cases.getJSONObject(it) }.associate { it.getString("name") to it.getJSONObject("op") }
    }

    private lateinit var server: MockWebServer
    private lateinit var baseUrl: String

    /** The server's ops in order, numbered from 1. */
    private var ops = listOf<String>()

    /** Runs while the worker waits for the server's answer. */
    @Volatile
    private var duringNextRequest: (() -> Unit)? = null

    @Before
    fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                duringNextRequest?.also { duringNextRequest = null }?.invoke()
                val sinceSeq = request.requestUrl!!.queryParameter("sinceSeq")!!.toInt()
                val page = ops.withIndex().filter { it.index >= sinceSeq }.map { (i, name) ->
                    JSONObject().put("serverSeq", i + 1).put("op", fixtureOps.getValue(name))
                }
                return MockResponse().setBody(
                    JSONObject().put("ops", JSONArray(page)).put("latestSeq", ops.size).put("hasMore", false).toString()
                )
            }
        }
        server.start()
        baseUrl = server.url("/").toString()
        BackgroundSyncCredentialStore.clear(context)
        BackgroundSyncCredentialStore.save(context, baseUrl, "instr-token")
        pushSnapshot(syncedSeq = 0)
    }

    @After
    fun tearDown() {
        BackgroundSyncCredentialStore.clear(context)
        keyValStore.set(WidgetData.KEYVAL_KEY, null)
        server.shutdown()
    }

    /** What the app writes; the fixture ops plan for 2100-01-01. */
    private fun pushSnapshot(syncedSeq: Int) {
        keyValStore.set(
            WidgetData.KEYVAL_KEY,
            """{"v": 1, "dayStr": "2100-01-01", "validUntil": 4102531200000, "syncedSeq": $syncedSeq,
                "projectColors": {}, "tasks": [
                  {"id": "t", "title": "One", "isDone": false},
                  {"id": "t1", "title": "Two", "isDone": false}]}"""
        )
    }

    private fun runWorker() = assertEquals(
        ListenableWorker.Result.success(),
        TestListenableWorkerBuilder.from(context.applicationContext, SyncReminderWorker::class.java).build().startWork().get()
    )

    /** The rows as the widget's list service builds them. */
    private fun rows(): List<String> = WidgetData.parse(
        keyValStore.get(WidgetData.KEYVAL_KEY, "{}"),
        remoteChanges = RemoteTaskChangeStore.get(context)
    ).map { if (it.isDone) "${it.id}:done" else it.id }

    @Test
    fun widgetFollowsOtherDevicesWhileTheAppIsClosed() {
        ops = listOf("updateTaskDone")
        runWorker()
        assertEquals(listOf("t1", "t:done"), rows())

        // Later runs continue from the stored changes
        ops = ops + "deleteTasks"
        runWorker()
        assertEquals(listOf("t:done"), rows())

        ops = ops + listOf("deleteTask", "addTaskForToday")
        runWorker()
        assertEquals(listOf("t"), rows())
    }

    @Test
    fun aSnapshotThatContainsTheChangesReplacesThem() {
        ops = listOf("updateTaskDone", "updateTaskUndone", "deleteTasks")
        runWorker()
        assertEquals(listOf("t"), rows())

        // Written offline: the app has not seen the delete yet
        pushSnapshot(syncedSeq = 2)
        assertEquals(listOf("t"), rows())

        pushSnapshot(syncedSeq = 3)
        assertEquals(listOf("t", "t1"), rows())
    }

    @Test
    fun aSnapshotWrittenDuringARunKeepsWhatItContains() {
        ops = listOf("updateTaskDone")
        runWorker()
        assertEquals(listOf("t1", "t:done"), rows())

        // The app synced the completion and the user reopened the task there
        ops = ops + "unscheduleTaskLeaveInToday"
        duringNextRequest = { pushSnapshot(syncedSeq = 1) }
        runWorker()
        assertEquals(listOf("t", "t1"), rows())
    }

    @Test
    fun aServerResetDropsChangesTheAppHadAppliedToo() {
        ops = listOf("updateTaskUndone", "deleteTasks")
        runWorker()
        pushSnapshot(syncedSeq = 2)
        ops = listOf("updateTaskUndone")
        runWorker()
        pushSnapshot(syncedSeq = 0)
        assertEquals(listOf("t", "t1"), rows())
    }

    @Test
    fun aServerResetOrANewLoginDropsTheOldChanges() {
        ops = listOf("updateTaskUndone", "deleteTasks")
        runWorker()
        assertEquals(listOf("t"), rows())
        ops = listOf("updateTaskUndone")
        runWorker()
        assertEquals(listOf("t", "t1"), rows())

        ops = listOf("updateTaskUndone", "deleteTasks")
        runWorker()
        assertEquals(listOf("t"), rows())
        BackgroundSyncCredentialStore.save(context, baseUrl, "other-token")
        assertEquals(listOf("t", "t1"), rows())
    }
}
