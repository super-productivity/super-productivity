package com.superproductivity.superproductivity.plugins

import android.app.Activity
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import android.os.Parcel
import android.os.SystemClock
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnit4
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.superproductivity.superproductivity.CapacitorMainActivity
import java.io.File
import java.lang.reflect.Method
import java.util.UUID
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class FileExportPluginInstrumentedTest {
    @Test
    fun largeExportSurvivesTwoActivityRecreations() {
        val bytes = ByteArray(2 * 1024 * 1024 + 17) { (it * 31).toByte() }
        withPendingExport(bytes, "application/pdf", "report.pdf") { scenario, id, staged ->
            repeat(2) {
                scenario.recreate()
                scenario.onActivity { assertSmallState(it, id) }
            }
            assertExportedBytes(scenario, staged, bytes)
        }
    }

    @Test
    fun htmlExportPreservesUtf8() {
        val bytes = "<html>Пример отчёта</html>".toByteArray(Charsets.UTF_8)
        withPendingExport(bytes, "text/html", "report.html") { scenario, _, staged ->
            scenario.recreate()
            assertExportedBytes(scenario, staged, bytes)
        }
    }

    @Test
    fun canceledHtmlExportRemovesStagedFile() {
        val bytes = "<html>Пример отчёта</html>".toByteArray(Charsets.UTF_8)
        withPendingExport(bytes, "text/html", "report.html") { scenario, _, staged ->
            scenario.recreate()
            scenario.onActivity { deliverResult(it, ActivityResult(Activity.RESULT_CANCELED, null)) }
            assertFalse(staged.exists())
        }
    }

    // Intercept the external picker, then simulate its result through Capacitor's
    // real callback dispatch, including the restored PluginCall after recreation.
    private fun withPendingExport(
        bytes: ByteArray,
        mimeType: String,
        filename: String,
        check: (ActivityScenario<CapacitorMainActivity>, String, File) -> Unit,
    ) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val filter = IntentFilter(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            addDataType(mimeType)
        }
        val monitor = instrumentation.addMonitor(filter, null, true)
        var staged: File? = null
        try {
            ActivityScenario.launch(CapacitorMainActivity::class.java).use { scenario ->
                val options = JSObject().apply {
                    put("filename", filename)
                    put("mimeType", mimeType)
                    put("base64Data", Base64.encodeToString(bytes, Base64.NO_WRAP))
                    put("extraIgnored", "x".repeat(1024 * 1024))
                }
                scenario.onActivity { activity ->
                    val call = PluginCall(null, "FileExport", "export-test", "save", options)
                    activity.bridge.execute { plugin(activity).save(call) }
                }
                await { monitor.hits > 0 }
                lateinit var id: String
                scenario.onActivity { activity ->
                    id = options.getString(STAGED_EXPORT_ID)!!
                    assertEquals(setOf(STAGED_EXPORT_ID), options.keys().asSequence().toSet())
                    assertSmallState(activity, id)
                    staged = File(activity.cacheDir, "pending-file-exports/$id.tmp")
                    assertTrue(staged!!.exists())
                }
                check(scenario, id, staged!!)
            }
        } finally {
            instrumentation.removeMonitor(monitor)
            staged?.delete()
        }
    }

    private fun assertExportedBytes(
        scenario: ActivityScenario<CapacitorMainActivity>,
        staged: File,
        bytes: ByteArray,
    ) {
        val target = File(staged.parentFile!!.parentFile, "export-test-${UUID.randomUUID()}.tmp")
        try {
            scenario.onActivity { activity ->
                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", target)
                deliverResult(activity, ActivityResult(Activity.RESULT_OK, Intent().setData(uri)))
            }
            await { !staged.exists() }
            assertArrayEquals(bytes, target.readBytes())
        } finally {
            target.delete()
        }
    }

    private fun plugin(activity: CapacitorMainActivity): FileExportPlugin =
        activity.bridge.getPlugin("FileExport").instance as FileExportPlugin

    private fun assertSmallState(activity: CapacitorMainActivity, id: String) {
        val state = Bundle()
        activity.bridge.saveInstanceState(state)
        assertEquals("FileExport", state.getString("capacitorLastActivityPluginId"))
        val options = JSObject(state.getString("capacitorLastPluginCallOptions"))
        assertEquals(setOf(STAGED_EXPORT_ID), options.keys().asSequence().toSet())
        assertEquals(id, options.getString(STAGED_EXPORT_ID))
        assertEquals(id, state.getBundle("capacitorLastPluginCallBundle")?.getString(STAGED_EXPORT_ID))
        val parcel = Parcel.obtain()
        try {
            parcel.writeBundle(state)
            assertTrue("Activity state must stay small", parcel.dataSize() < 4096)
        } finally {
            parcel.recycle()
        }
    }

    private fun deliverResult(activity: CapacitorMainActivity, result: ActivityResult) {
        val callback = FileExportPlugin::class.java.getDeclaredMethod(
            "onSaveResult", PluginCall::class.java, ActivityResult::class.java,
        )
        val dispatch = Plugin::class.java.getDeclaredMethod(
            "triggerActivityCallback", Method::class.java, ActivityResult::class.java,
        )
        dispatch.isAccessible = true
        dispatch.invoke(plugin(activity), callback, result)
    }

    private fun await(condition: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + 20_000L
        while (!condition() && SystemClock.elapsedRealtime() < end) {
            SystemClock.sleep(20)
        }
        assertTrue("Timed out waiting for file export", condition())
    }
}
