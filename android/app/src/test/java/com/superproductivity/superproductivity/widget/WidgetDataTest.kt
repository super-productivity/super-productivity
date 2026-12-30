package com.superproductivity.superproductivity.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * Locks the native end of the `widget_data` v:1 contract. The writer-side shape is
 * locked by widget.selectors.spec.ts — if one changes, the other must too.
 */
class WidgetDataTest {

    // validUntil is what the writer really emits for dayStr 2026-07-17 with a 0 offset in
    // Europe/Berlin: 2026-07-17T22:00Z == local midnight starting the 18th. Deriving it
    // rather than inventing one keeps the fixture a blob the app could actually produce.
    private val blob =
        """
        {
          "v": 1,
          "dayStr": "2026-07-17",
          "validUntil": 1784325600000,
          "tasks": [
            {"id": "t1", "title": "Task one", "isDone": false, "projectId": "p1"},
            {"id": "t2", "title": "Task two", "isDone": true},
            {"id": "t3", "title": "Task three", "isDone": false}
          ],
          "projectColors": {"p1": "#ff0000"},
          "projects": [
            {
              "id": "p1",
              "title": "Work",
              "tasks": [
                {"id": "t1", "title": "Task one", "isDone": false, "projectId": "p1"}
              ]
            },
            {
              "id": "p2",
              "title": "Personal",
              "tasks": [
                {"id": "t3", "title": "Task three", "isDone": false}
              ]
            }
          ]
        }
        """.trimIndent()

    @Test
    fun parsesTasksWithProjectColors() {
        val tasks = WidgetData.parse(blob)
        assertEquals(3, tasks.size)
        assertEquals(WidgetTask("t1", "Task one", false, "#ff0000"), tasks[0])
        assertEquals(WidgetTask("t2", "Task two", true, null), tasks[1])
    }

    @Test
    fun jsonNullProjectIdDoesNotBecomeStringNull() {
        // org.json's optString maps JSON null to the literal string "null"
        val json =
            """{"v":1,"tasks":[{"id":"a","title":"A","isDone":false,"projectId":null}],"projectColors":{"null":"#ff0000"}}"""
        assertNull(WidgetData.parse(json)[0].projectColor)
    }

    @Test
    fun overlaysPendingDoneTargets() {
        val tasks = WidgetData.parse(blob, pendingDoneTargets = mapOf("t1" to true))
        assertTrue(tasks[0].isDone)
        assertTrue(tasks[1].isDone)
        assertEquals(false, tasks[2].isDone)
    }

    @Test
    fun overlaysPendingUndoneTargets() {
        // t2 is done in the blob but has a pending "mark undone" tap
        val tasks = WidgetData.parse(blob, pendingDoneTargets = mapOf("t2" to false))
        assertEquals(false, tasks[1].isDone)
    }

    @Test
    fun selectsTasksForEachProjectIndependently() {
        assertEquals(
            listOf(WidgetTask("t1", "Task one", false, "#ff0000")),
            WidgetData.parse(blob, selectedSource = WidgetSource.Project("p1"))
        )
        assertEquals(
            listOf(WidgetTask("t3", "Task three", false, null)),
            WidgetData.parse(blob, selectedSource = WidgetSource.Project("p2"))
        )
    }

    /** Project "p" as Angular pushes it once it has applied a widget tap on t1. */
    private val projectBlobAfterTapApplied =
        """{"v":1,"tasks":[],"projects":[{"id":"p","title":"Project","tasks":[{"id":"t1","title":"Tapped","isDone":true},{"id":"t2","title":"Open","isDone":false}]}]}"""

    @Test
    fun checkedProjectRowStaysForFiveSecondsAfterTheTap() {
        val tappedAt = 1_000L
        val pending = mapOf("t1" to true)
        val tapTimes = mapOf("t1" to tappedAt)
        val checked = listOf(WidgetTask("t1", "Task one", true, "#ff0000"))

        assertEquals(
            checked,
            WidgetData.parse(blob, pending, WidgetSource.Project("p1"), tapTimes, nowMs = tappedAt + 1)
        )
        assertEquals(
            checked,
            WidgetData.parse(blob, pending, WidgetSource.Project("p1"), tapTimes, nowMs = tappedAt + 4_999)
        )
        assertTrue(
            WidgetData.parse(blob, pending, WidgetSource.Project("p1"), tapTimes, nowMs = tappedAt + 5_000).isEmpty()
        )
    }

    @Test
    fun checkedProjectRowKeepsItsGraceAfterTheAppAppliesTheTap() {
        // The drain clears the pending target but not the tap time, so the first
        // push after the tap does not cut the five seconds short.
        val tapTimes = mapOf("t1" to 1_000L)

        assertEquals(
            listOf(WidgetTask("t1", "Tapped", true, null), WidgetTask("t2", "Open", false, null)),
            WidgetData.parse(projectBlobAfterTapApplied, emptyMap(), WidgetSource.Project("p"), tapTimes, nowMs = 2_000L)
        )
        assertEquals(
            listOf(WidgetTask("t2", "Open", false, null)),
            WidgetData.parse(projectBlobAfterTapApplied, emptyMap(), WidgetSource.Project("p"), tapTimes, nowMs = 6_000L)
        )
    }

    @Test
    fun projectTaskCompletedOutsideTheWidgetIsHidden() {
        // Done in the app or on another device: no local tap time, so no grace.
        // A synced doneOn is deliberately not used; it is another device's clock.
        assertEquals(
            listOf(WidgetTask("t2", "Open", false, null)),
            WidgetData.parse(projectBlobAfterTapApplied, selectedSource = WidgetSource.Project("p"), nowMs = 2_000L)
        )
    }

    @Test
    fun pendingProjectCompletionWithoutTapTimeIsHidden() {
        // Only a queue written before tap times existed lacks one. Treating it as
        // "just now" would never expire.
        assertTrue(
            WidgetData.parse(
                blob,
                pendingDoneTargets = mapOf("t1" to true),
                selectedSource = WidgetSource.Project("p1"),
                nowMs = 2_000L
            ).isEmpty()
        )
    }

    @Test
    fun undoingACheckedProjectRowKeepsItListed() {
        assertEquals(
            listOf(WidgetTask("t1", "Tapped", false, null), WidgetTask("t2", "Open", false, null)),
            WidgetData.parse(
                projectBlobAfterTapApplied,
                pendingDoneTargets = mapOf("t1" to false),
                selectedSource = WidgetSource.Project("p"),
                nowMs = 2_000L
            )
        )
    }

    @Test
    fun todayKeepsCompletedTasksWithoutAGracePeriod() {
        val today = WidgetData.parse(blob, nowMs = Long.MAX_VALUE)
        assertEquals(listOf("t1", "t2", "t3"), today.map { it.id })
        assertTrue(today[1].isDone)
    }

    @Test
    fun hiddenCompletedTasksDoNotTakeProjectRows() {
        val done = (1..20).joinToString(",") { """{"id":"done-$it","title":"Done","isDone":true}""" }
        val open = (1..20).joinToString(",") { """{"id":"open-$it","title":"Open","isDone":false}""" }
        val json = """{"v":1,"tasks":[],"projects":[{"id":"p","title":"P","tasks":[$done,$open]}]}"""

        val rows = WidgetData.parse(json, selectedSource = WidgetSource.Project("p"), nowMs = 2_000L).take(20)
        assertEquals((1..20).map { "open-$it" }, rows.map { it.id })
    }

    @Test
    fun doneGraceCoversFiveSecondsFromTheTap() {
        assertTrue(WidgetData.isInDoneGrace(1_000L, 1_000L))
        assertTrue(WidgetData.isInDoneGrace(1_000L, 5_999L))
        assertFalse(WidgetData.isInDoneGrace(1_000L, 6_000L))
        // A missing or zeroed tap time grants nothing.
        assertFalse(WidgetData.isInDoneGrace(0L, 1L))
    }

    @Test
    fun missingSelectedProjectFallsBackToToday() {
        assertEquals(
            WidgetData.parse(blob),
            WidgetData.parse(blob, selectedSource = WidgetSource.Project("deleted-project"))
        )
        assertNull(WidgetData.listTitle(blob, WidgetSource.Project("deleted-project")))
    }

    @Test
    fun snapshotWithoutProjectsFallsBackToToday() {
        // A v:1 blob written before `projects` existed (app updated, not opened yet).
        val legacy = """{"v":1,"tasks":[{"id":"t1","title":"Today","isDone":false}]}"""
        assertEquals(WidgetData.parse(legacy), WidgetData.parse(legacy, selectedSource = WidgetSource.Project("p1")))
        assertNull(WidgetData.listTitle(legacy, WidgetSource.Project("p1")))
        assertTrue(WidgetData.parseProjects(legacy).isEmpty())
    }

    @Test
    fun unusableProjectFallsBackToTodayForHeaderAndTasks() {
        val json =
            """{"v":1,"tasks":[{"id":"t1","title":"Today","isDone":false}],"projects":[{"id":"no-tasks","title":"No tasks"},{"id":"untitled","title":"","tasks":[{"id":"p1","title":"Project task","isDone":false}]}]}"""

        assertEquals(WidgetData.parse(json), WidgetData.parse(json, selectedSource = WidgetSource.Project("no-tasks")))
        assertNull(WidgetData.listTitle(json, WidgetSource.Project("no-tasks")))
        assertEquals(WidgetData.parse(json), WidgetData.parse(json, selectedSource = WidgetSource.Project("untitled")))
        assertNull(WidgetData.listTitle(json, WidgetSource.Project("untitled")))
    }

    @Test
    fun listTitleNamesTheSelectedProject() {
        assertEquals("Work", WidgetData.listTitle(blob, WidgetSource.Project("p1")))
        assertEquals("Personal", WidgetData.listTitle(blob, WidgetSource.Project("p2")))
        assertNull(WidgetData.listTitle("""{"v":2,"projects":[]}""", WidgetSource.Project("p1")))
    }

    /** Today plus a tag "g1" and the Overdue list, as Angular pushes them. */
    private val blobWithTagAndOverdue =
        """{"v":1,"tasks":[{"id":"t1","title":"Today","isDone":false}],
            "projectColors":{"p1":"#ff0000"},
            "projects":[{"id":"p1","title":"Work","tasks":[]}],
            "tags":[{"id":"g1","title":"Errands","tasks":[
              {"id":"a","title":"Buy milk","isDone":false,"projectId":"p1"},
              {"id":"b","title":"Done errand","isDone":true}]}],
            "overdue":[{"id":"o1","title":"Late","isDone":false},
              {"id":"o2","title":"Done late","isDone":true}]}"""

    @Test
    fun selectionKeysRoundTripAndKeepBareIdsAsProjects() {
        // A bare id is what a project selection was stored as before tags existed.
        assertEquals(WidgetSource.Project("p1"), WidgetSource.decode("p1"))
        assertEquals(WidgetSource.Tag("g1"), WidgetSource.decode("tag:g1"))
        assertEquals(WidgetSource.Overdue, WidgetSource.decode("view:overdue"))
        assertNull(WidgetSource.decode(null))
        assertNull(WidgetSource.decode(""))
        assertEquals("p1", WidgetSource.encode(WidgetSource.Project("p1")))
        assertEquals("tag:g1", WidgetSource.encode(WidgetSource.Tag("g1")))
        assertEquals("view:overdue", WidgetSource.encode(WidgetSource.Overdue))
    }

    @Test
    fun openKeyOpensProjectsAndTagsButOverdueAndTodayOnToday() {
        assertEquals("p1", WidgetSource.openKey(WidgetSource.Project("p1")))
        // the prefix getWidgetListRoute in widget.effects.ts expects
        assertEquals("tag:g1", WidgetSource.openKey(WidgetSource.Tag("g1")))
        assertNull(WidgetSource.openKey(WidgetSource.Overdue))
        assertNull(WidgetSource.openKey(null))
    }

    @Test
    fun tagWidgetListsTheTagsOpenTasks() {
        assertEquals(
            listOf(WidgetTask("a", "Buy milk", false, "#ff0000")),
            WidgetData.parse(blobWithTagAndOverdue, selectedSource = WidgetSource.Tag("g1"))
        )
        assertEquals("Errands", WidgetData.listTitle(blobWithTagAndOverdue, WidgetSource.Tag("g1")))
        assertTrue(WidgetData.isAvailable(blobWithTagAndOverdue, WidgetSource.Tag("g1")))
    }

    @Test
    fun tagIdIsNotLookedUpAsAProjectOrTheOtherWayRound() {
        assertFalse(WidgetData.isAvailable(blobWithTagAndOverdue, WidgetSource.Project("g1")))
        assertFalse(WidgetData.isAvailable(blobWithTagAndOverdue, WidgetSource.Tag("p1")))
        assertNull(WidgetData.listTitle(blobWithTagAndOverdue, WidgetSource.Tag("p1")))
    }

    @Test
    fun overdueWidgetListsOpenOverdueTasksAndKeepsATappedOneForItsGrace() {
        assertEquals(
            listOf(WidgetTask("o1", "Late", false, null)),
            WidgetData.parse(blobWithTagAndOverdue, selectedSource = WidgetSource.Overdue)
        )
        assertEquals(
            listOf("o1", "o2"),
            WidgetData.parse(
                blobWithTagAndOverdue,
                selectedSource = WidgetSource.Overdue,
                doneTapTimes = mapOf("o2" to 1_000L),
                nowMs = 2_000L
            ).map { it.id }
        )
        assertTrue(WidgetData.isAvailable(blobWithTagAndOverdue, WidgetSource.Overdue))
        // Its header is a native string, not a snapshot title.
        assertNull(WidgetData.listTitle(blobWithTagAndOverdue, WidgetSource.Overdue))
    }

    @Test
    fun missingTagOrOverdueFallsBackToToday() {
        // A deleted tag, or a blob pushed before `tags` and `overdue` existed.
        val legacy = """{"v":1,"tasks":[{"id":"t1","title":"Today","isDone":false}]}"""
        val today = WidgetData.parse(legacy)
        assertEquals(today, WidgetData.parse(legacy, selectedSource = WidgetSource.Tag("g1")))
        assertEquals(today, WidgetData.parse(legacy, selectedSource = WidgetSource.Overdue))
        assertFalse(WidgetData.isAvailable(legacy, WidgetSource.Tag("g1")))
        assertFalse(WidgetData.isAvailable(legacy, WidgetSource.Overdue))
        assertEquals(
            WidgetData.parse(blobWithTagAndOverdue),
            WidgetData.parse(blobWithTagAndOverdue, selectedSource = WidgetSource.Tag("deleted"))
        )
        assertFalse(WidgetData.isAvailable("""{"v":2,"overdue":[]}""", WidgetSource.Overdue))
    }

    @Test
    fun exposesUsableSnapshotTagsToThePicker() {
        assertEquals(
            listOf(WidgetProject("g1", "Errands")),
            WidgetData.parseTags(blobWithTagAndOverdue)
        )
        assertTrue(WidgetData.parseTags(blob).isEmpty())
    }

    @Test
    fun tagAndOverdueWidgetsListNoQuickAdds() {
        // Their "+" files into Today, so the capture shows on Today widgets only.
        val captures = """[{"id":"today","title":"Today"},{"id":"p1-add","title":"P1","projectId":"p1"}]"""
        assertTrue(
            WidgetData.withPendingCaptures(emptyList(), captures, WidgetSource.Tag("g1")).isEmpty()
        )
        assertTrue(
            WidgetData.withPendingCaptures(emptyList(), captures, WidgetSource.Overdue).isEmpty()
        )
    }

    @Test
    fun exposesOnlyUsableSnapshotProjectsToThePicker() {
        assertEquals(
            listOf(WidgetProject("p1", "Work"), WidgetProject("p2", "Personal")),
            WidgetData.parseProjects(blob)
        )
        val unusableProjects =
            """{"v":1,"projects":[{"id":"empty","title":"","tasks":[]},{"id":"missing","title":"Missing tasks"},{"title":"No id","tasks":[]},{"id":"ok","title":"Okay","tasks":[]}] }"""
        assertEquals(
            listOf(WidgetProject("ok", "Okay")),
            WidgetData.parseProjects(unusableProjects)
        )
    }

    @Test
    fun projectOpenRequestIsFreshOnlyWithinItsTtl() {
        val queuedAt = 1_000_000L
        val ttl = WidgetData.PROJECT_OPEN_REQUEST_TTL_MS
        assertTrue(WidgetData.isProjectOpenRequestFresh(queuedAt, queuedAt))
        assertTrue(WidgetData.isProjectOpenRequestFresh(queuedAt, queuedAt + ttl - 1))
        // A launch Android blocked silently must not open the project on a later start.
        assertFalse(WidgetData.isProjectOpenRequestFresh(queuedAt, queuedAt + ttl))
        // No stamp (an entry from before the stamp existed) or a clock set back.
        assertFalse(WidgetData.isProjectOpenRequestFresh(0L, queuedAt))
        assertFalse(WidgetData.isProjectOpenRequestFresh(queuedAt, queuedAt - 1))
    }

    @Test
    fun unknownVersionParsesToEmpty() {
        assertTrue(WidgetData.parse("""{"v": 2, "tasks": [{"id": "x"}]}""").isEmpty())
        assertTrue(WidgetData.parse("""{"tasks": []}""").isEmpty())
    }

    @Test
    fun emptyBlobParsesToEmpty() {
        assertTrue(WidgetData.parse("{}").isEmpty())
        assertTrue(WidgetData.parse("""{"v": 1}""").isEmpty())
    }

    @Test
    fun missingColorFallsBackToNull() {
        val json =
            """{"v":1,"tasks":[{"id":"a","title":"A","isDone":false,"projectId":"px"}],"projectColors":{}}"""
        assertNull(WidgetData.parse(json)[0].projectColor)
    }

    // --- parseCurrentTask: the "which task, which device" contract ---

    private val NOW = 1_700_000_000_000L

    @Test
    fun parsesCurrentTask() {
        val json =
            """{"v":1,"tasks":[],"currentTask":{"id":"t1","title":"Write report","deviceLabel":"Desktop","isLocal":false}}"""
        assertEquals(WidgetCurrentTask("Write report", "Desktop"), WidgetData.parseCurrentTask(json, NOW))
    }

    @Test
    fun nullCurrentTaskParsesToNull() {
        assertNull(WidgetData.parseCurrentTask("""{"v":1,"tasks":[],"currentTask":null}""", NOW))
    }

    @Test
    fun missingCurrentTaskParsesToNull() {
        assertNull(WidgetData.parseCurrentTask("""{"v":1,"tasks":[]}""", NOW))
    }

    @Test
    fun currentTaskUnknownVersionParsesToNull() {
        val json =
            """{"v":2,"tasks":[],"currentTask":{"id":"t1","title":"X","deviceLabel":"Desktop","isLocal":false}}"""
        assertNull(WidgetData.parseCurrentTask(json, NOW))
    }

    @Test
    fun remoteCurrentTaskIsShownBeforeItsExpiry() {
        val json =
            """{"v":1,"tasks":[],"currentTask":{"id":"t1","title":"X","deviceLabel":"Desktop","isLocal":false,"expiresAt":${NOW + 1}}}"""
        assertEquals(WidgetCurrentTask("X", "Desktop"), WidgetData.parseCurrentTask(json, NOW))
    }

    @Test
    fun expiredRemoteCurrentTaskParsesToNull() {
        val json =
            """{"v":1,"tasks":[],"currentTask":{"id":"t1","title":"X","deviceLabel":"Desktop","isLocal":false,"expiresAt":$NOW}}"""
        assertNull(WidgetData.parseCurrentTask(json, NOW))
    }

    @Test
    fun currentTaskUnparseableBlobDegradesInsteadOfThrowing() {
        assertNull(WidgetData.parseCurrentTask("not json", NOW))
    }

    @Test
    fun parsesStalenessStamp() {
        val meta = WidgetData.parseMeta(blob, NOW)
        assertEquals("2026-07-17", meta.dayStr)
        assertEquals(1784325600000L, meta.validUntil)
    }

    // --- the verdict itself: this IS the #9098 fix ---

    @Test
    fun snapshotIsFreshBeforeItsBoundary() {
        val meta = WidgetMeta(dayStr = "2026-07-17", validUntil = 1_000L)
        assertEquals(false, WidgetData.isSnapshotStale(meta, 999L))
    }

    @Test
    fun snapshotIsStaleAtAndAfterItsBoundary() {
        val meta = WidgetMeta(dayStr = "2026-07-17", validUntil = 1_000L)
        // boundary is inclusive: validUntil is the first instant of the NEXT day
        assertTrue(WidgetData.isSnapshotStale(meta, 1_000L))
        assertTrue(WidgetData.isSnapshotStale(meta, 1_001L))
    }

    @Test
    fun snapshotWithoutBoundaryIsNeverStale() {
        // Legacy blob (pre-#9098) or a rejected stamp: we cannot know, so we must not
        // claim expiry — the rows are still the best we have, as before the fix.
        assertEquals(
            false,
            WidgetData.isSnapshotStale(WidgetMeta("2026-07-17", null), Long.MAX_VALUE)
        )
    }

    // --- headerFor: the decision the whole fix exists to make ---

    @Test
    fun freshSnapshotHeaderIsToday() {
        val header = WidgetData.headerFor(WidgetMeta("2026-07-17", 1_000L), 999L)
        assertEquals(WidgetHeader.Today, header)
    }

    @Test
    fun staleSnapshotHeaderIsOutdatedWithItsOwnDay() {
        // Inverting the staleness check would make this the Today branch and vice versa.
        // The expected day is built independently of dayStrToMs (the function under test),
        // so a globally-shifted dayStrToMs cannot drag both sides along with it.
        val expectedDay = Calendar.getInstance().apply {
            clear()
            set(2026, Calendar.JULY, 17)
        }.timeInMillis
        val header = WidgetData.headerFor(WidgetMeta("2026-07-17", 1_000L), 1_000L)
        assertEquals(WidgetHeader.Outdated(expectedDay), header)
    }

    @Test
    fun staleSnapshotWithoutDayIsStillOutdated() {
        // Losing the label is not a licence to say "Today" — the snapshot IS expired.
        assertEquals(
            WidgetHeader.Outdated(null),
            WidgetData.headerFor(WidgetMeta(null, 1_000L), 1_000L)
        )
    }

    @Test
    fun staleSnapshotWithUnparseableDayIsStillOutdated() {
        assertEquals(
            WidgetHeader.Outdated(null),
            WidgetData.headerFor(WidgetMeta("2026-02-30", 1_000L), 1_000L)
        )
    }

    @Test
    fun legacyBlobHeaderIsTodayNotOutdated() {
        // A pre-#9098 blob carries no boundary: keep the old behaviour rather than
        // label every widget outdated on upgrade.
        assertEquals(
            WidgetHeader.Today,
            WidgetData.headerFor(WidgetMeta("2026-07-17", null), Long.MAX_VALUE)
        )
    }

    // --- #11944: the widget moves on to the next day without the app running ---

    // The 17th's snapshot plus what the device already knew about the 18th and 19th.
    // Each validUntil is local midnight in Europe/Berlin, 24h apart (no DST change).
    private val blobWithNextDays =
        """
        {
          "v": 1,
          "dayStr": "2026-07-17",
          "validUntil": 1784325600000,
          "tasks": [{"id": "t1", "title": "Task one", "isDone": false, "projectId": "p1"}],
          "projectColors": {"p1": "#ff0000"},
          "projects": [
            {
              "id": "p1",
              "title": "Work",
              "tasks": [{"id": "t1", "title": "Task one", "isDone": false, "projectId": "p1"}]
            }
          ],
          "nextDays": [
            {
              "dayStr": "2026-07-18",
              "validUntil": 1784412000000,
              "tasks": [
                {"id": "t4", "title": "Planned for the 18th", "isDone": false, "projectId": "p1"},
                {"id": "rpt_r1_2026-07-18", "title": "Daily review", "isDone": false, "isPending": true}
              ]
            },
            {
              "dayStr": "2026-07-19",
              "validUntil": 1784498400000,
              "tasks": [{"id": "t5", "title": "Planned for the 19th", "isDone": false}]
            }
          ]
        }
        """.trimIndent()

    private fun todayIdsAt(nowMs: Long): List<String> =
        WidgetData.parse(blobWithNextDays, nowMs = nowMs).map { it.id }

    @Test
    fun todayWidgetKeepsTheSnapshotDayUntilItsBoundary() {
        assertEquals(listOf("t1"), todayIdsAt(1784325599999L))
    }

    @Test
    fun todayWidgetListsTheNewDayOnceTheSnapshotDayIsOver() {
        // The stale widget of #11944: before the fix these were still the 17th's rows.
        assertEquals(listOf("t4", "rpt_r1_2026-07-18"), todayIdsAt(1784325600000L))
        assertEquals(listOf("t4", "rpt_r1_2026-07-18"), todayIdsAt(1784411999999L))
    }

    @Test
    fun todayWidgetMovesOnDayByDay() {
        assertEquals(listOf("t5"), todayIdsAt(1784412000000L))
    }

    @Test
    fun todayWidgetFallsBackToTheSnapshotDayPastTheLastKnownDay() {
        assertEquals(listOf("t1"), todayIdsAt(1784498400000L))
    }

    @Test
    fun newDayRowsKeepTheirProjectColor() {
        val rows = WidgetData.parse(blobWithNextDays, nowMs = 1784325600000L)
        assertEquals("#ff0000", rows[0].projectColor)
    }

    @Test
    fun aRecurringTaskNotCreatedYetOpensTheApp() {
        val rows = WidgetData.parse(blobWithNextDays, nowMs = 1784325600000L)
        assertEquals(WidgetCheckboxAction.MARK_DONE, WidgetData.checkboxActionFor(rows[0]))
        assertEquals(WidgetCheckboxAction.OPEN_APP, WidgetData.checkboxActionFor(rows[1]))
    }

    @Test
    fun pendingDoneTapsOverlayTheNewDayRows() {
        val rows = WidgetData.parse(
            blobWithNextDays,
            pendingDoneTargets = mapOf("t4" to true),
            nowMs = 1784325600000L
        )
        assertTrue(rows[0].isDone)
    }

    @Test
    fun headerSaysTodayForTheNewDay() {
        val now = 1784325600000L
        assertEquals(
            WidgetHeader.Today,
            WidgetData.headerFor(WidgetData.parseMeta(blobWithNextDays, now), now)
        )
    }

    @Test
    fun headerIsOutdatedWithTheSnapshotDayPastTheLastKnownDay() {
        val now = 1784498400000L
        val meta = WidgetData.parseMeta(blobWithNextDays, now)
        assertEquals("2026-07-17", meta.dayStr)
        assertTrue(WidgetData.isSnapshotStale(meta, now))
    }

    @Test
    fun aNextDayWithoutABoundaryIsSkipped() {
        // Same rule as the snapshot's own stamp: a missing boundary is unknown,
        // never "valid forever".
        val json = """{"v":1,"dayStr":"2026-07-17","validUntil":1000,"tasks":[],
            "nextDays":[{"dayStr":"2026-07-18","tasks":[{"id":"x","title":"X","isDone":false}]}]}"""
        assertEquals(emptyList<WidgetTask>(), WidgetData.parse(json, nowMs = 1000L))
    }

    @Test
    fun projectWidgetIsNotAffectedByTheDayChange() {
        val rows = WidgetData.parse(
            blobWithNextDays,
            selectedSource = WidgetSource.Project("p1"),
            nowMs = 1784325600000L
        )
        assertEquals(listOf("t1"), rows.map { it.id })
    }

    // --- parseMeta degrades to null, never to a plausible default ---

    @Test
    fun blobWithoutStampHasNullFields() {
        // Written before the stamp existed: an install that upgraded but has not
        // re-pushed yet.
        val meta = WidgetData.parseMeta("""{"v":1,"tasks":[]}""", NOW)
        assertNull(meta.dayStr)
        assertNull(meta.validUntil)
    }

    @Test
    fun keyValStoreDefaultBlobHasNullFields() {
        // "{}" is KeyValStore.get's default when no blob was ever written.
        val meta = WidgetData.parseMeta("{}", NOW)
        assertNull(meta.dayStr)
        assertNull(meta.validUntil)
    }

    @Test
    fun unparseableBlobDegradesInsteadOfThrowing() {
        // parseMeta runs while building the header RemoteViews — a throw there would
        // take down the whole widget render.
        assertNull(WidgetData.parseMeta("not json", NOW).validUntil)
    }

    @Test
    fun unsupportedVersionYieldsNoStamp() {
        // Assert dayStr too: a v:2 fixture carries no validUntil anyway, so asserting
        // only that would pass with the version guard deleted.
        val meta = WidgetData.parseMeta("""{"v":2,"dayStr":"2026-07-17","validUntil":1784325600000}""", NOW)
        assertNull(meta.dayStr)
        assertNull(meta.validUntil)
    }

    @Test
    fun jsonNullStampFieldsBecomeNullNotDefaults() {
        // Pins the validUntil side: drop the `takeIf { it > 0L }` and this fails, because
        // a JSON-null stamp would parse to 0L — a 1970 instant reading as "expired".
        //
        // CAVEAT (measured, not assumed): it does NOT pin the dayStr isNull guard. This
        // classpath has the REFERENCE org.json, whose optString returns the default for
        // JSON null; Android's returns the literal string "null". Deleting that guard
        // leaves this green. It stays because Android needs it — not because a test
        // proves it.
        val meta = WidgetData.parseMeta("""{"v":1,"dayStr":null,"validUntil":null,"tasks":[]}""", NOW)
        assertNull(meta.dayStr)
        assertNull(meta.validUntil)
        assertEquals(false, WidgetData.isSnapshotStale(meta, Long.MAX_VALUE))
    }

    @Test
    fun nonPositiveValidUntilIsRejected() {
        // 0L is both optLong's default and a real instant; treat it as absent.
        assertNull(WidgetData.parseMeta("""{"v":1,"validUntil":0,"tasks":[]}""", NOW).validUntil)
    }

    // --- dayStrToMs feeds the LABEL only, and is strict ---

    @Test
    fun dayStrToMsIgnoresANonGregorianDeviceCalendar() {
        // The round-trip guard CANNOT catch this: a Buddhist-calendar default locale
        // reads "2026" as a Buddhist year (Gregorian 1483) and formats it back to the
        // identical string, so only the pinned Locale.US keeps the day right. Without it
        // the header reads "17 Jul 1483 (outdated)".
        val prev = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("th-TH-u-ca-buddhist"))
            val ms = WidgetData.dayStrToMs("2026-07-17")
            assertNotNull(ms)
            assertEquals(
                "2026-07-17",
                SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(ms!!))
            )
        } finally {
            Locale.setDefault(prev)
        }
    }

    @Test
    fun dayStrToMsRoundTripsToTheSameLocalDay() {
        val ms = WidgetData.dayStrToMs("2026-07-16")
        assertNotNull(ms)
        assertEquals("2026-07-16", SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(ms!!)))
    }

    @Test
    fun dayStrToMsRejectsGarbageInsteadOfRollingOver() {
        assertNull(WidgetData.dayStrToMs("nope"))
        assertNull(WidgetData.dayStrToMs(""))
        // Both of these are caught by the format round-trip, which is the load-bearing
        // guard; isLenient=false is belt-and-braces. Without the round-trip a lenient
        // parse rolls "2026-02-30" into March and accepts the "2026-07-17" prefix of
        // the last case — either way labelling a confidently wrong day.
        assertNull(WidgetData.dayStrToMs("2026-02-30"))
        assertNull(WidgetData.dayStrToMs("2026-07-17garbage"))
    }

    // CaptureInbox.pendingJson shape: oldest first.
    private val captures =
        """
        [
          {"v": 1, "id": "c1", "title": "Older @tomorrow", "source": "widget", "createdAt": 1},
          {"v": 1, "id": "c2", "title": "Newer", "source": "widget", "createdAt": 2}
        ]
        """.trimIndent()

    @Test
    fun showsQuickAddsNotYetImportedAboveTheSnapshotNewestFirst() {
        val tasks = WidgetData.withPendingCaptures(WidgetData.parse(blob), captures)
        assertEquals(listOf("c2", "c1", "t1", "t2", "t3"), tasks.map { it.id })
        // Raw title: short syntax is only applied when the app imports it.
        assertEquals(
            WidgetTask("c1", "Older @tomorrow", isDone = false, projectColor = null, isPending = true),
            tasks[1]
        )
        assertTrue(tasks.drop(2).none { it.isPending })
    }

    @Test
    fun aQuickAddAlreadyInTheSnapshotIsShownOnce() {
        // Imported (capture id = task id) but not yet acknowledged.
        val imported = WidgetData.parse(blob.replace("\"t1\"", "\"c1\""))
        val tasks = WidgetData.withPendingCaptures(imported, captures)
        assertEquals(listOf("c2", "c1", "t2", "t3"), tasks.map { it.id })
        assertEquals(false, tasks[1].isPending)
    }

    @Test
    fun noQuickAddsLeavesTheSnapshotAsIs() {
        val tasks = WidgetData.parse(blob)
        assertEquals(tasks, WidgetData.withPendingCaptures(tasks, "[]"))
    }

    @Test
    fun eachWidgetListsOnlyTheQuickAddsHeadedForIt() {
        val captures = """[{"id":"today","title":"Today"},{"id":"p1-add","title":"P1","projectId":"p1"},{"id":"p2-add","title":"P2","projectId":"p2"},{"id":"null-add","title":"Null","projectId":null}]"""

        assertEquals(
            listOf("null-add", "today"),
            WidgetData.withPendingCaptures(emptyList(), captures).map { it.id }
        )
        assertEquals(
            listOf("p1-add"),
            WidgetData.withPendingCaptures(emptyList(), captures, WidgetSource.Project("p1")).map { it.id }
        )
        assertTrue(WidgetData.withPendingCaptures(emptyList(), captures, WidgetSource.Project("p3")).isEmpty())
    }

    @Test
    fun checkboxOfAnOpenTaskMarksItDone() {
        assertEquals(
            WidgetCheckboxAction.MARK_DONE,
            WidgetData.checkboxActionFor(WidgetTask("t1", "Task one", false, null))
        )
    }

    @Test
    fun checkboxOfADoneTaskMarksItNotDone() {
        assertEquals(
            WidgetCheckboxAction.MARK_UNDONE,
            WidgetData.checkboxActionFor(WidgetTask("t2", "Task two", true, null))
        )
    }

    @Test
    fun checkboxFollowsAPendingDoneTapNotTheSnapshot() {
        // The label must describe what the next tap does: t1 is open in the blob
        // but checked on the widget, so the next tap un-checks it.
        val tapped = WidgetData.parse(blob, pendingDoneTargets = mapOf("t1" to true))
            .first { it.id == "t1" }
        assertEquals(WidgetCheckboxAction.MARK_UNDONE, WidgetData.checkboxActionFor(tapped))
    }

    @Test
    fun checkboxOfAPendingQuickAddOpensTheApp() {
        val pending = WidgetData.withPendingCaptures(
            emptyList(),
            """[{"id": "c1", "title": "Buy milk"}]"""
        ).single()
        assertEquals(WidgetCheckboxAction.OPEN_APP, WidgetData.checkboxActionFor(pending))
    }
}
