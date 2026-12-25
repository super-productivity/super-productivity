package com.superproductivity.superproductivity.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Play vitals (v20.4.0, Samsung, API 37): getViewAt() checked the position against
 * the full list, then read from an empty one swapped in by another thread, and
 * crashed with "Empty list doesn't contain element at index 11".
 */
class RowAtTest {

    @Test
    fun `rows swapped out during the lookup do not throw`() {
        val reads = ArrayDeque(listOf(List(12) { "task $it" }, emptyList()))

        assertEquals("task 11", rowAt(11) { reads.removeFirst() })
    }

    @Test
    fun `a position past the end has no row`() {
        assertNull(rowAt(2) { listOf("a", "b") })
    }
}
