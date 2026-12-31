package com.superproductivity.superproductivity.service

import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.AndroidJUnit4
import androidx.work.ListenableWorker
import androidx.work.testing.TestWorkerBuilder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.Executors

/**
 * Sync off, app closed: the daily [LocalRepeatReminderRefillWorker] keeps repeat
 * alarms coming from the configs the app last sent.
 *
 * Run: ./gradlew :app:connectedPlayDebugAndroidTest (emulator/device required).
 */
@RunWith(AndroidJUnit4::class)
class LocalRepeatReminderRefillInstrumentedTest {

    private val context: Context by lazy {
        InstrumentationRegistry.getInstrumentation().targetContext
    }

    @Before
    fun setUp() = cleanUp()

    @After
    fun cleanUp() {
        BackgroundSyncCredentialStore.clear(context)
        BackgroundSyncCredentialStore.clearFileSync(context)
        RepeatReminderCache.clear(context)
        BackgroundReminderSettingsStore.save(context, isDisabled = false, useAlarmStyle = false)
        armedIds().forEach { cancelReminderById(context, it) }
        LocalRepeatReminderRefill.cancel(context)
    }

    private fun armedIds(): Set<String> = ReminderAlarmStore.getAll(context)
        .map { it.reminderId }
        .filter { it.startsWith("rpt_$CFG_ID") }
        .toSet()

    private fun dailyCfg(): JSONObject = JSONObject()
        .put("id", CFG_ID)
        .put("title", "Water the plants")
        .put("repeatCycle", "DAILY")
        .put("repeatEvery", 1)
        .put("startDate", "2026-01-01")
        .put("startTime", "09:00")
        .put("remindAt", "AtStart")

    private fun snapshot(vararg cfgs: JSONObject, isSyncOff: Boolean = true): String = JSONObject()
        .put("cfgs", JSONArray(cfgs.toList()))
        .put("archivedProjectIds", JSONArray())
        .put("isSyncOff", isSyncOff)
        .toString()

    private fun runWorker(): ListenableWorker.Result =
        TestWorkerBuilder<LocalRepeatReminderRefillWorker>(context, Executors.newSingleThreadExecutor())
            .build()
            .doWork()

    @Test
    fun workerArmsTheNextTwoWeeksWithoutSync() {
        assertTrue(RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg())))
        // What the app does on every start with sync off
        BackgroundSyncCredentialStore.clear(context)
        BackgroundSyncCredentialStore.clearFileSync(context)

        assertEquals(ListenableWorker.Result.success(), runWorker())

        // 14 or 15: today's 09:00 may already be over
        assertTrue("armed ${armedIds().size}", armedIds().size in 14..15)
    }

    @Test
    fun aSeriesDeletedInTheAppLosesItsRefilledAlarms() {
        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg()))
        assertTrue(LocalRepeatReminderRefill.run(context))
        assertFalse(armedIds().isEmpty())

        RepeatReminderCache.replaceFromApp(context, snapshot())
        assertFalse("nothing left to refill", LocalRepeatReminderRefill.run(context))

        assertEquals(emptySet<String>(), armedIds())
    }

    @Test
    fun switchingASeriesToWaitForCompletionKeepsTheAlarmTheAppOwns() {
        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg()))
        LocalRepeatReminderRefill.run(context)
        val armed = armedIds()

        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg().put("waitForCompletion", true)))
        LocalRepeatReminderRefill.run(context)

        assertEquals(armed, armedIds())
    }

    @Test
    fun pausingASeriesIndefinitelyCancelsWorkerOnlyAlarms() {
        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg()))
        LocalRepeatReminderRefill.run(context)
        assertTrue(armedIds().isNotEmpty())

        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg().put("isPaused", true)))
        LocalRepeatReminderRefill.run(context)

        assertEquals(emptySet<String>(), armedIds())
    }

    @Test
    fun pausingASeriesArmsFromItsResumeDayUntilThePauseIsExtended() {
        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg()))
        LocalRepeatReminderRefill.run(context)
        val armed = armedIds()

        val resumeId = armed.sorted()[3]
        val cfg = dailyCfg().put("isPaused", true).put("resumeOnDay", resumeId.substringAfterLast('_'))
        RepeatReminderCache.replaceFromApp(context, snapshot(cfg))
        LocalRepeatReminderRefill.run(context)

        assertEquals(armed.filter { it >= resumeId }.toSet(), armedIds())

        cfg.remove("resumeOnDay")
        RepeatReminderCache.replaceFromApp(context, snapshot(cfg))
        LocalRepeatReminderRefill.run(context)
        assertEquals(emptySet<String>(), armedIds())
    }

    @Test
    fun pausingASeriesThatWaitsForCompletionCancelsItsAlarms() {
        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg()))
        LocalRepeatReminderRefill.run(context)
        val waiting = dailyCfg().put("waitForCompletion", true)
        RepeatReminderCache.replaceFromApp(context, snapshot(waiting))
        LocalRepeatReminderRefill.run(context)
        assertTrue(armedIds().isNotEmpty())

        RepeatReminderCache.replaceFromApp(context, snapshot(waiting.put("isPaused", true)))
        LocalRepeatReminderRefill.run(context)

        assertEquals(emptySet<String>(), armedIds())
    }

    @Test
    fun aProviderNativeCannotReadDropsTheConfigs() {
        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg()))

        assertFalse(RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg(), isSyncOff = false)))

        runWorker()
        assertEquals(emptySet<String>(), armedIds())
    }

    @Test
    fun disabledRemindersArmNothing() {
        BackgroundReminderSettingsStore.save(context, isDisabled = true, useAlarmStyle = false)
        RepeatReminderCache.replaceFromApp(context, snapshot(dailyCfg()))

        runWorker()

        assertEquals(emptySet<String>(), armedIds())
    }

    private companion object {
        const val CFG_ID = "localRefillInstr"
    }
}
