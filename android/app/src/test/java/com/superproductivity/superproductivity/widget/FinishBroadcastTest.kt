package com.superproductivity.superproductivity.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Play vitals (v20.4.0, Vivo, API 33): PendingResult.finish() threw "Broadcast
 * already finished" on the background thread of a widget refresh and crashed the app.
 */
class FinishBroadcastTest {

    @Test
    fun `a broadcast the system already finished does not throw`() {
        assertFalse(finishBroadcast { throw IllegalStateException("Broadcast already finished") })
    }

    @Test
    fun `an open broadcast is finished once`() {
        var calls = 0

        assertTrue(finishBroadcast { calls++ })

        assertEquals(1, calls)
    }
}
