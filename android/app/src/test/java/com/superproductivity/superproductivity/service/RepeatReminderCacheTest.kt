package com.superproductivity.superproductivity.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The app's snapshot (getRepeatCfgSnapshotForNative) replaces the cache. */
class RepeatReminderCacheTest {

    @Test
    fun `an app snapshot yields complete armable configs and archived ids`() {
        val state = RepeatReminderCache.parseAppSnapshot(
            """{"cfgs":[{"id":"cfg","title":"Standup","projectId":"p1","tagIds":["t1"],
            "repeatCycle":"DAILY","repeatEvery":1,"startDate":"2026-01-01",
            "startTime":"09:00","remindAt":"AtStart","isPaused":false}],
            "archivedProjectIds":["p9"]}""",
        )!!
        val cfg = state.byId("cfg")!!
        assertTrue(cfg.isComplete)
        assertTrue(cfg.isArmable())
        assertEquals(listOf("t1"), cfg.tagIds)
        assertEquals(setOf("p9"), state.archivedProjectIds)
    }

    @Test
    fun `malformed snapshots keep the cache`() {
        assertNull(RepeatReminderCache.parseAppSnapshot("not json"))
        assertNull(RepeatReminderCache.parseAppSnapshot("""{"archivedProjectIds":[]}"""))
    }

    @Test
    fun `only a snapshot that says so counts as sync off`() {
        assertTrue(RepeatReminderCache.isSyncOffSnapshot("""{"cfgs":[],"isSyncOff":true}"""))
        assertFalse(RepeatReminderCache.isSyncOffSnapshot("""{"cfgs":[],"isSyncOff":false}"""))
        assertFalse(RepeatReminderCache.isSyncOffSnapshot("""{"cfgs":[]}"""))
        assertFalse(RepeatReminderCache.isSyncOffSnapshot("not json"))
    }

    @Test
    fun `the refill protects waiting alarms except on days the config is paused`() {
        val snapshot = RepeatReminderCache.parseAppSnapshot(
            """{"isSyncOff":true,"cfgs":[{"id":"a","waitForCompletion":true},
            {"id":"b","isPaused":true,"resumeOnDay":"2026-12-24"},
            {"id":"c","isPaused":true,"waitForCompletion":true,"resumeOnDay":"2026-12-24"},
            {"id":"d","isPaused":true,"waitForCompletion":true}]}""",
        )!!
        val state = RepeatReminderCache.decodeState(RepeatReminderCache.encodeState(snapshot))
        assertEquals(
            setOf("rpt_a_2026-12-24", "rpt_c_2026-12-24"),
            appOwnedRepeatSlots(
                setOf(
                    "rpt_a_2026-12-24", "rpt_b_2026-12-24", "rpt_c_2026-12-23", "rpt_c_2026-12-24",
                    "rpt_d_2026-12-24", "rpt_gone_2026-12-24",
                ),
                state,
            ),
        )
    }
}
