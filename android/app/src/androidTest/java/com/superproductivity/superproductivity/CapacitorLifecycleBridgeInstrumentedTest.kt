package com.superproductivity.superproductivity

import android.Manifest
import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.SystemClock
import android.webkit.WebView
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.localbroadcastmanager.content.LocalBroadcastManager
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnit4
import com.capacitorjs.plugins.app.AppPlugin
import com.superproductivity.plugins.webdavhttp.WebDavHttpPlugin
import com.superproductivity.superproductivity.receiver.ReminderActionReceiver
import com.superproductivity.superproductivity.service.ReminderDoneForegroundService
import com.superproductivity.superproductivity.service.ReminderNotificationHelper
import com.superproductivity.superproductivity.widget.ReminderDoneQueue
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Native smoke for the Capacitor shell.
 *
 * Serves controlled HTML through Capacitor's real local server so the production
 * JavaScript injection, plugin bridge, activity lifecycle and WebDavHttp
 * transport all participate. Stops at the native boundary; configured-provider
 * background sync is covered separately by #9152.
 *
 * Runs on the DEBUG variant, so it says nothing about minification. R8 is
 * covered instead by android/run-android-checks.sh, which launches the minified
 * r8Test APK — see that script for why instrumentation cannot do that job.
 *
 * Run: ./gradlew :app:connectedPlayDebugAndroidTest (emulator/device required).
 */
@RunWith(AndroidJUnit4::class)
class CapacitorLifecycleBridgeInstrumentedTest {

    @Test
    fun stalledRecoveryKeepsUnfinishedTaskInput() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val scenario = ActivityScenario.launch(CapacitorMainActivity::class.java)
        val webRoot = File(context.cacheDir, "draft-${UUID.randomUUID()}")
        lateinit var activity: CapacitorMainActivity
        lateinit var view: WebView
        try {
            scenario.onActivity {
                activity = it
                view = it.bridge.webView
                check(webRoot.mkdirs())
                File(webRoot, "index.html").writeText(TEST_PAGE)
                it.bridge.setServerBasePath(webRoot.absolutePath)
            }
            awaitJavaScript(view, "window.__capacitorSmoke?.ready === true")
            ReminderDoneForegroundService.start(context)
            eventually("Expected a live recovery request") {
                ReminderDoneForegroundService.getActiveRequest() != null
            }
            val request = requireNotNull(ReminderDoneForegroundService.getActiveRequest())
            scenario.moveToState(Lifecycle.State.CREATED)
            assertEquals("true", evaluateJavaScript(view, "window.SUPAndroid.setReminderWritesFlushed(true)"))

            // Deliver the storage timeout directly, without waiting for the service timer.
            fun recover() = instrumentation.runOnMainSync {
                LocalBroadcastManager.getInstance(context).sendBroadcastSync(
                    Intent(ReminderDoneForegroundService.ACTION_RECOVER)
                        .putExtra(ReminderDoneForegroundService.EXTRA_REQUEST, request),
                )
            }

            for (key in listOf("ADD_TASK_BAR_TXT", "ADD_TASK_BAR_NOTE")) {
                evaluateJavaScript(view, "sessionStorage.setItem('$key', 'unfinished')")
                recover()
                assertFalse("Recovery closed the Activity with $key", activity.isFinishing)
                // A second evaluation also waits for the storage probe ahead of it.
                assertEquals("true", evaluateJavaScript(view, "sessionStorage.getItem('$key') === 'unfinished'"))
                assertFalse("Recovery discarded $key", activity.isFinishing)
                evaluateJavaScript(view, "sessionStorage.setItem('$key', '')")
            }
            evaluateJavaScript(
                view,
                "window.savedGetItem = Storage.prototype.getItem;" +
                    "Storage.prototype.getItem = () => { throw new Error('unavailable'); }; true",
            )
            recover()
            evaluateJavaScript(view, "Storage.prototype.getItem = window.savedGetItem; true")
            assertFalse("Recovery closed the Activity without reading the draft", activity.isFinishing)

            recover()
            eventually("An empty draft must still allow recovery") { activity.isFinishing }
        } finally {
            context.stopService(Intent(context, ReminderDoneForegroundService::class.java))
            scenario.close()
            webRoot.deleteRecursively()
        }
    }

    @Test
    fun spacedReminderActionsUseForegroundSyncWhileCapacitorActivityIsStopped() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            instrumentation.uiAutomation.grantRuntimePermission(
                context.packageName, Manifest.permission.POST_NOTIFICATIONS,
            )
        }
        val prefix = "reminder-lifecycle-${UUID.randomUUID()}-"
        val notifications = NotificationManagerCompat.from(context)
        val taskIds = listOf(prefix + "first", prefix + "second")
        val notificationIds = listOf(950_001, 950_002)
        val server = MockWebServer()
        val responses = taskIds.associateWith { CountDownLatch(1) }
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val taskId = request.path?.removePrefix("/")
                val succeeded = responses[taskId]?.await(70, TimeUnit.SECONDS) == true
                return MockResponse().setResponseCode(if (succeeded) 201 else 504)
            }
        }
        server.start()
        val scenario = ActivityScenario.launch(CapacitorMainActivity::class.java)
        lateinit var webView: WebView
        val webRoot = File(context.cacheDir, prefix)
        val signals = LinkedBlockingQueue<String>()
        val finishes = LinkedBlockingQueue<String>()
        val broadcasts = LocalBroadcastManager.getInstance(context)
        val observer = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val request = intent.getStringExtra("reminder_done_drain_request") ?: ""
                if (intent.action == ReminderActionReceiver.ACTION_DONE_DRAIN) {
                    signals.add(request)
                } else {
                    finishes.add(request)
                }
            }
        }
        broadcasts.registerReceiver(
            observer,
            IntentFilter(ReminderActionReceiver.ACTION_DONE_DRAIN).apply {
                addAction("com.superproductivity.REMINDER_DONE_DRAIN_FINISHED")
            },
        )
        try {
            scenario.onActivity { activity ->
                webView = activity.bridge.webView
                check(webRoot.mkdirs())
                File(webRoot, "index.html").writeText(TEST_PAGE)
                activity.bridge.setServerBasePath(webRoot.absolutePath)
            }
            awaitJavaScript(webView, "window.__capacitorSmoke?.ready === true")
            // Use the actual Android and Capacitor bridges. The HTTP fixture
            // keeps the request open long enough to inspect the native service.
            evaluateJavaScript(webView, """
                const prefix = ${JSONObject.quote(prefix)};
                const server = ${JSONObject.quote(server.url("/").toString())};
                const bridge = window.SUPAndroid;
                let pending = Promise.resolve();
                bridge.onReminderDoneDrainRequest$ = {
                  next: (request) => {
                    if (request) bridge.reminderDoneStorageReady(request);
                    pending = pending.then(async () => {
                      try {
                        const queue = JSON.parse(bridge.peekReminderDoneQueue() || '[]');
                        for (const entry of queue.filter(tap => tap.taskId.startsWith(prefix))) {
                          const response = await Capacitor.Plugins.CapacitorHttp.request({
                            url: server + encodeURIComponent(entry.taskId),
                            method: 'PUT',
                            data: 'done',
                            readTimeout: 70_000,
                          });
                          if (response.status === 201) bridge.acknowledgeReminderDone(entry.id);
                        }
                      } finally {
                        if (request) bridge.finishReminderDoneDrain?.(request);
                      }
                    });
                  }
                };
            """.trimIndent())

            for ((i, taskId) in taskIds.withIndex()) {
                ReminderNotificationHelper.showNotification(
                    context, notificationIds[i], taskId, taskId, "Test reminder", "TASK",
                    useAlarmStyle = false, isOngoing = false,
                )
            }
            val actions = notificationIds.map { id ->
                eventually("Android should post reminder $id") {
                    notifications.activeNotifications.any { it.id == id }
                }
                notifications.activeNotifications.first { it.id == id }
                    .notification.actions.single { it.title.toString() == "Done" }.actionIntent
            }

            scenario.moveToState(Lifecycle.State.CREATED)
            assertFalse("No foreground sync should start before a tap", hasForegroundSync(context))
            actions[0].send()
            val firstSignal = signals.poll(5, TimeUnit.SECONDS)
            assertTrue("First tap should start foreground sync", !firstSignal.isNullOrEmpty())
            assertEquals("/${taskIds[0]}", server.takeRequest(5, TimeUnit.SECONDS)?.path)
            eventually("HTTP should run in a foreground service") {
                hasForegroundSync(context)
            }

            // Leave the first HTTP response blocked so its finish callback
            // arrives after the second tap has started a new service request.
            SystemClock.sleep(15_000)
            actions[1].send()
            val secondSignal = signals.poll(5, TimeUnit.SECONDS)
            assertTrue("Second tap should start foreground sync", !secondSignal.isNullOrEmpty())
            assertNotEquals(firstSignal, secondSignal)
            val formerDeadline = SystemClock.elapsedRealtime() + 36_000L
            responses.getValue(taskIds[0]).countDown()
            assertEquals("/${taskIds[1]}", server.takeRequest(5, TimeUnit.SECONDS)?.path)
            assertEquals(
                "First drain should finish before the second response",
                firstSignal,
                finishes.poll(5, TimeUnit.SECONDS),
            )
            // Let Android process the completed start while the second
            // response is still blocked. One early sample can miss a stop.
            repeat(5) {
                assertTrue(
                    "First drain must leave the second sync active",
                    hasForegroundSync(context),
                )
                SystemClock.sleep(100)
            }
            // A Dropbox request can stay in flight past the old 35-second limit.
            SystemClock.sleep(maxOf(0L, formerDeadline - SystemClock.elapsedRealtime()))
            assertTrue("A slow upload must retain foreground sync", hasForegroundSync(context))
            assertEquals(Lifecycle.State.CREATED, scenario.state)
            responses.getValue(taskIds[1]).countDown()
            for (taskId in taskIds) {
                eventually("Saved tap should leave the native queue") {
                    val pending = pendingReminders(context)
                    (0 until pending.length()).none { index ->
                        pending.optJSONObject(index)?.optString("taskId") == taskId
                    }
                }
            }
            eventually("Completed drain should release its foreground service") {
                !hasForegroundSync(context)
            }
        } finally {
            broadcasts.unregisterReceiver(observer)
            responses.values.forEach(CountDownLatch::countDown)
            notificationIds.forEach(notifications::cancel)
            val remaining = pendingReminders(context)
            for (index in 0 until remaining.length()) {
                val entry = remaining.getJSONObject(index)
                if (entry.optString("taskId").startsWith(prefix)) {
                    ReminderDoneQueue.acknowledge(context, entry.getString("id"))
                }
            }
            scenario.close()
            server.shutdown()
            webRoot.deleteRecursively()
        }
    }

    private fun pendingReminders(context: Context): JSONArray =
        JSONArray(ReminderDoneQueue.peek(context) ?: "[]")

    @Suppress("DEPRECATION") // Still reports the calling app's own running services.
    private fun hasForegroundSync(context: Context): Boolean =
        context.getSystemService(ActivityManager::class.java).getRunningServices(Int.MAX_VALUE).any {
            it.foreground && it.service.className.endsWith(".ReminderDoneForegroundService")
        }

    private fun eventually(message: String, condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 5_000L
        while (SystemClock.elapsedRealtime() < deadline) {
            if (condition()) return
            SystemClock.sleep(50)
        }
        assertTrue(message, condition())
    }

    @Test
    fun capacitorPluginBridgeSurvivesBackgroundResume() {
        val responseGate = CountDownLatch(1)
        val requestStarted = CountDownLatch(1)
        val recordedRequest = AtomicReference<RecordedRequest>()
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                recordedRequest.set(request)
                requestStarted.countDown()
                return if (responseGate.await(20, TimeUnit.SECONDS)) {
                    MockResponse()
                        .setResponseCode(201)
                        .setBody("stored-after-resume")
                } else {
                    MockResponse().setResponseCode(504)
                }
            }
        }
        server.start()

        val scenario = ActivityScenario.launch(CapacitorMainActivity::class.java)
        lateinit var webView: WebView
        var webRoot: File? = null

        try {
            scenario.onActivity { activity ->
                val bridge = activity.bridge
                assertNotNull("Capacitor bridge should be created", bridge)
                assertNotNull("Capacitor WebView should be created", bridge.webView)
                assertEquals(AppPlugin::class.java, bridge.getPlugin("App").pluginClass)
                assertEquals(
                    WebDavHttpPlugin::class.java,
                    bridge.getPlugin("WebDavHttp").pluginClass,
                )

                webView = bridge.webView
                val testWebRoot = File(activity.cacheDir, "capacitor-lifecycle-bridge-smoke")
                check(testWebRoot.mkdirs() || testWebRoot.isDirectory)
                File(testWebRoot, "index.html").writeText(TEST_PAGE)
                webRoot = testWebRoot
                bridge.setServerBasePath(testWebRoot.absolutePath)
            }

            awaitJavaScript(webView, "window.__capacitorSmoke?.ready === true")
            val readyState = readSmokeState(webView)
            assertEquals("android", readyState.getString("platform"))
            assertTrue(readyState.getBoolean("hasAndroidBridge"))
            assertTrue(readyState.getBoolean("hasSupAndroid"))
            assertTrue(readyState.getBoolean("hasAppPlugin"))
            assertTrue(readyState.getBoolean("hasLocalNotificationsPlugin"))
            assertTrue(readyState.getBoolean("hasWebDavPlugin"))
            assertTrue(
                "Capacitor plugin initialization should not reject: ${readyState.optString("readyError")}",
                !readyState.has("readyError"),
            )

            evaluateJavaScript(
                webView,
                "window.startWebDavPut(${JSONObject.quote(server.url("/native-smoke.txt").toString())})",
            )
            assertTrue(
                "WebDavHttp should start the PUT before backgrounding",
                requestStarted.await(10, TimeUnit.SECONDS),
            )
            assertEquals("pending", readSmokeState(webView).getString("putState"))

            scenario.moveToState(Lifecycle.State.CREATED)
            assertEquals(Lifecycle.State.CREATED, scenario.state)
            assertEquals(
                "The server response must still be held while the activity is backgrounded",
                1L,
                responseGate.count,
            )

            scenario.moveToState(Lifecycle.State.RESUMED)
            assertEquals(Lifecycle.State.RESUMED, scenario.state)
            awaitJavaScript(
                webView,
                """
                    window.__capacitorSmoke?.supPause >= 1 &&
                    window.__capacitorSmoke?.supResume >= 1 &&
                    window.__capacitorSmoke?.appStates.includes(false) &&
                    window.__capacitorSmoke?.appStates.includes(true)
                """.trimIndent(),
            )

            val resumedState = readSmokeState(webView)
            assertEquals("pending", resumedState.getString("putState"))
            assertTrue(resumedState.getInt("supPause") >= 1)
            assertTrue(resumedState.getInt("supResume") >= 1)
            assertInactiveThenActive(resumedState.getJSONArray("appStates"))

            responseGate.countDown()
            awaitJavaScript(webView, "window.__capacitorSmoke?.putState === 'resolved'")

            val completedState = readSmokeState(webView)
            assertEquals(201, completedState.getInt("putStatus"))
            assertEquals("stored-after-resume", completedState.getString("putData"))

            val request = recordedRequest.get()
            assertNotNull("Mock server should record the WebDavHttp request", request)
            assertEquals("PUT", request.method)
            assertEquals("/native-smoke.txt", request.path)
            assertEquals("Basic native-smoke-token", request.getHeader("Authorization"))
            assertEquals("lifecycle-body", request.body.readUtf8())
        } finally {
            responseGate.countDown()
            scenario.close()
            server.shutdown()
            webRoot?.deleteRecursively()
        }
    }

    private fun awaitJavaScript(
        webView: WebView,
        predicate: String,
        timeoutSeconds: Long = 10,
    ) {
        val deadline = SystemClock.elapsedRealtime() + TimeUnit.SECONDS.toMillis(timeoutSeconds)
        var lastResult = "not evaluated"
        while (SystemClock.elapsedRealtime() < deadline) {
            lastResult = evaluateJavaScript(webView, "Boolean($predicate)")
            if (lastResult == "true") {
                return
            }
            SystemClock.sleep(50)
        }
        fail("Timed out waiting for JavaScript predicate `$predicate`; last result: $lastResult")
    }

    private fun evaluateJavaScript(webView: WebView, script: String): String {
        val completed = CountDownLatch(1)
        val result = AtomicReference<String>()
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            webView.evaluateJavascript(script) {
                result.set(it)
                completed.countDown()
            }
        }
        assertTrue(
            "JavaScript evaluation should complete",
            completed.await(10, TimeUnit.SECONDS),
        )
        return requireNotNull(result.get())
    }

    private fun readSmokeState(webView: WebView): JSONObject {
        val encoded = evaluateJavaScript(
            webView,
            "JSON.stringify(window.__capacitorSmoke)",
        )
        val json = JSONTokener(encoded).nextValue() as String
        return JSONObject(json)
    }

    private fun assertInactiveThenActive(appStates: JSONArray) {
        val values = (0 until appStates.length()).map(appStates::getBoolean)
        val inactiveIndex = values.indexOf(false)
        assertTrue("Capacitor App should report the background state", inactiveIndex >= 0)
        assertTrue(
            "Capacitor App should report active after the background state",
            values.drop(inactiveIndex + 1).contains(true),
        )
    }

    private companion object {
        val TEST_PAGE = """
            <!doctype html>
            <html>
              <head><meta charset="utf-8"></head>
              <body>
                <script>
                  const smoke = window.__capacitorSmoke = {
                    ready: false,
                    platform: window.Capacitor?.getPlatform?.(),
                    hasAndroidBridge: typeof window.androidBridge !== 'undefined',
                    hasSupAndroid:
                      typeof window.SUPAndroid !== 'undefined' &&
                      typeof window.SUPAndroid.getVersion === 'function',
                    hasAppPlugin:
                      typeof window.Capacitor?.Plugins?.App?.addListener === 'function',
                    hasLocalNotificationsPlugin:
                      typeof window.Capacitor?.Plugins?.LocalNotifications?.checkPermissions ===
                      'function',
                    hasWebDavPlugin:
                      typeof window.Capacitor?.Plugins?.WebDavHttp?.request === 'function',
                    supPause: 0,
                    supResume: 0,
                    appStates: [],
                    putState: 'not-started',
                  };

                  window.SUPAndroid['onPause$'] = {
                    next: () => smoke.supPause++,
                  };
                  window.SUPAndroid['onResume$'] = {
                    next: () => smoke.supResume++,
                  };
                  window.Capacitor.Plugins.App.addListener(
                    'appStateChange',
                    ({ isActive }) => smoke.appStates.push(isActive),
                  );

                  window.startWebDavPut = (url) => {
                    smoke.putState = 'pending';
                    window.Capacitor.Plugins.WebDavHttp.request({
                      url,
                      method: 'PUT',
                      headers: {
                        Authorization: 'Basic native-smoke-token',
                        'Content-Type': 'text/plain; charset=utf-8',
                      },
                      data: 'lifecycle-body',
                    }).then((response) => {
                      smoke.putStatus = response.status;
                      smoke.putData = response.data;
                      smoke.putState = 'resolved';
                    }).catch((error) => {
                      smoke.putError = String(error?.message || error);
                      smoke.putState = 'rejected';
                    });
                  };

                  window.Capacitor.Plugins.App.getState()
                    .then(() => smoke.ready = true)
                    .catch((error) => {
                      // Still ready: a rejection has to reach the assertions as
                      // readyError, not as an opaque predicate timeout.
                      smoke.readyError = String(error?.message || error);
                      smoke.ready = true;
                    });
                </script>
              </body>
            </html>
        """.trimIndent()
    }
}
