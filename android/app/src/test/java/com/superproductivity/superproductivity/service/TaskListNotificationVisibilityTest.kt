package com.superproductivity.superproductivity.service

import com.superproductivity.superproductivity.widget.WidgetTask
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Covers [TaskListNotificationHelper.visibleTasks]: done and pending rows must
 * never get a notification, and a swipe-dismissed row must stay hidden exactly
 * while its task stays undone — a pruned dismiss would never bring it back,
 * but a kept one for a re-opened task would hide it again unprompted.
 */
class TaskListNotificationVisibilityTest {

    private fun task(id: String, isDone: Boolean = false, isPending: Boolean = false) =
        WidgetTask(id = id, title = "Task $id", isDone = isDone, projectColor = null, isPending = isPending)

    @Test
    fun `done and pending tasks are not listed`() {
        val (visible, _) = TaskListNotificationHelper.visibleTasks(
            listOf(
                task("open"),
                task("done", isDone = true),
                task("pending", isPending = true),
            ),
            dismissed = emptySet(),
        )
        assertEquals(listOf("open"), visible.map { it.id })
    }

    @Test
    fun `dismissed task stays hidden while undone`() {
        val (visible, liveDismissed) = TaskListNotificationHelper.visibleTasks(
            listOf(task("a"), task("b")),
            dismissed = setOf("a"),
        )
        assertEquals(listOf("b"), visible.map { it.id })
        assertEquals(setOf("a"), liveDismissed)
    }

    @Test
    fun `dismissed id is pruned once the task is no longer undone`() {
        val (visible, liveDismissed) = TaskListNotificationHelper.visibleTasks(
            listOf(task("a", isDone = true)),
            dismissed = setOf("a"),
        )
        assertEquals(emptyList<WidgetTask>(), visible)
        assertEquals(emptySet<String>(), liveDismissed)
    }

    @Test
    fun `re-opened task reappears after its dismissed id was pruned`() {
        // First refresh: task was done, so its dismissed id was pruned.
        // Second refresh: task is undone again and must show, not stay hidden.
        val (visible, _) = TaskListNotificationHelper.visibleTasks(
            listOf(task("a")),
            dismissed = emptySet(),
        )
        assertEquals(listOf("a"), visible.map { it.id })
    }
}
