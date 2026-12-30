package com.superproductivity.superproductivity.service

import com.superproductivity.superproductivity.widget.RemoteDue
import com.superproductivity.superproductivity.widget.RemoteTaskChange
import com.superproductivity.superproductivity.widget.RemoteTaskChangeStore
import com.superproductivity.superproductivity.widget.RemoteTaskChanges
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Folds ops the app really produces (background-widget-ops.json, pinned to the JS
 * action creators by background-widget-ops.spec.ts) into widget changes.
 */
class RemoteTaskChangeFoldTest {

    private val fixtures: Map<String, JSONObject> by lazy {
        val cases = JSONArray(
            javaClass.classLoader!!.getResource("background-widget-ops.json").readText()
        )
        (0 until cases.length()).map { cases.getJSONObject(it) }.associateBy { it.getString("name") }
    }

    private fun op(name: String): JSONObject = fixtures.getValue(name).getJSONObject("op")

    /** One page holding [ops], numbered from 1. */
    private fun fold(vararg ops: JSONObject, from: RemoteTaskChanges = RemoteTaskChanges(0)) =
        SuperSyncBackgroundProvider(null).parseResponse(
            JSONObject()
                .put("ops", JSONArray(ops.mapIndexed { i, op -> JSONObject().put("serverSeq", i + 1).put("op", op) }))
                .put("latestSeq", ops.size)
                .put("hasMore", false)
                .toString(),
        ).foldTaskChanges(from)

    @Test
    fun `reads each op the app produces`() {
        assertTrue("fixture has no cases", fixtures.size >= 20)
        for ((name, case) in fixtures) {
            val expect = case.getJSONObject("expect")
            expect.keys().forEach { expect.getJSONObject(it).put("seq", 1) }
            assertEquals(name, RemoteTaskChangeStore.decode(expect.toString()), fold(case.getJSONObject("op")))
        }
    }

    @Test
    fun `adds up what several ops change on one task`() {
        val added = RemoteTaskChange(
            2, isDone = false, due = RemoteDue(day = "2100-01-01"),
            title = "Renamed", projectId = "INBOX_PROJECT", parentId = "",
        )
        assertEquals(mapOf("t" to added), fold(op("addTaskForToday"), op("updateTaskTitle")))
        assertEquals(mapOf("t" to added.copy(seq = 3, isDone = true)), fold(op("addTaskForToday"), op("updateTaskTitle"), op("updateTaskDone")))
        assertEquals(false, fold(op("updateTaskDone"), op("updateTaskUndone")).getValue("t").isDone)
    }

    @Test
    fun `an op that only carries the task does not undo a rename`() {
        for (name in listOf("planTaskForDay", "scheduleTaskWithTime")) {
            assertEquals(name, "Renamed", fold(op("updateTaskTitle"), op(name)).getValue("t").title)
            // Nor one that only the snapshot has
            assertEquals(name, null, fold(op(name)).getValue("t").title)
        }
    }

    @Test
    fun `a deleted task stays gone until something restores it`() {
        assertTrue(fold(op("deleteTask"), op("updateTaskUndone")).getValue("t").isGone)
        assertEquals(false, fold(op("deleteTask"), op("restoreDeletedTask")).getValue("t").isGone)
        // The winner of a conflict between a delete and an edit brings the task back
        assertEquals(false, fold(op("deleteTask"), op("lwwReplaceDoneUnscheduled")).getValue("t").isGone)
    }

    @Test
    fun `skips ops the snapshot already contains`() {
        assertEquals(
            mapOf("t" to RemoteTaskChange(2, due = RemoteDue())),
            fold(op("updateTaskDone"), op("unscheduleTask"), from = RemoteTaskChanges(1)),
        )
    }

    @Test
    fun `reads deletes even when the payload cannot be decrypted`() {
        val encrypted = { name: String -> JSONObject(op(name).toString()).put("payload", "bm90IHJlYWRhYmxl") }
        assertEquals(setOf("t"), fold(encrypted("deleteTask")).keys)
        assertEquals(setOf("t", "t-sub"), fold(encrypted("moveToArchive")).keys)
        assertEquals(emptySet<String>(), fold(encrypted("updateTaskDone")).keys)
    }

    @Test
    fun `a task planned for a time keeps it when it becomes a subtask`() {
        val time = fold(op("scheduleTaskWithTime")).getValue("t").due
        assertEquals(time, fold(op("scheduleTaskWithTime"), op("convertToSubTask")).getValue("t").due)
    }

    @Test
    fun `stores and reads back every field`() {
        val changes = mapOf(
            "a" to RemoteTaskChange(1, isGone = true),
            "b" to RemoteTaskChange(2, isDone = false, due = RemoteDue(day = "2100-01-05")),
            "c" to RemoteTaskChange(3, isDone = true, due = RemoteDue(timeMs = 4102444800000)),
            "d" to RemoteTaskChange(4, due = RemoteDue()),
            "e" to RemoteTaskChange(5, title = "Title", projectId = "p", parentId = ""),
            "f" to RemoteTaskChange(6, carriedTitle = "Title", carriedProjectId = "p"),
        )
        assertEquals(changes, RemoteTaskChangeStore.decode(RemoteTaskChangeStore.encode(changes)))
    }
}
