package com.superproductivity.superproductivity.service

import com.superproductivity.superproductivity.crypto.EncryptedOpFixtures.CRT_CIPHERTEXT
import com.superproductivity.superproductivity.crypto.EncryptedOpFixtures.DISMISS_CIPHERTEXT
import com.superproductivity.superproductivity.crypto.EncryptedOpFixtures.PASSWORD
import com.superproductivity.superproductivity.crypto.EncryptedOpFixtures.SCHEDULE_CIPHERTEXT
import com.superproductivity.superproductivity.crypto.InMemoryKeyCache
import com.superproductivity.superproductivity.crypto.OpPayloadDecryptor
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Reproduction of the "background reminders stopped working" bug: SuperSync
 * encrypts op payloads end-to-end (mandatory since #8670), so `payload` is a
 * base64 string and the plaintext-JSON parsing found no reminders to schedule.
 *
 * The download-response fixture mirrors GET /api/sync/ops exactly; the
 * ciphertexts (see [com.superproductivity.superproductivity.crypto.EncryptedOpFixtures])
 * were produced by the real JS encrypt() (packages/sync-core) with distinct
 * session salts, like ops from different devices.
 */
class SuperSyncBackgroundProviderTest {

    private fun providerWithDecryptor(): SuperSyncBackgroundProvider =
        SuperSyncBackgroundProvider(OpPayloadDecryptor(PASSWORD, InMemoryKeyCache()))

    @Test
    fun `processes the cancellation after a full page of encrypted reminder ops`() {
        val fixtureOps = JSONObject(ENCRYPTED_DOWNLOAD_RESPONSE).getJSONArray("ops")
        val serverOps = (1..101).map { seq ->
            val fixtureIndex = if (seq <= 99) 0 else seq - 99
            JSONObject(fixtureOps.getJSONObject(fixtureIndex).toString())
                .put("serverSeq", seq)
        }
        val provider = providerWithDecryptor()
        val cursors = mutableListOf<Long>()
        val cancellations = mutableSetOf<String>()
        var cursor = 0L
        var hasMore: Boolean
        do {
            cursors.add(cursor)
            val remaining = serverOps.filter { it.getLong("serverSeq") > cursor }
            val response = JSONObject()
                .put("ops", JSONArray(remaining.take(100)))
                .put("latestSeq", 101)
                .put("hasMore", remaining.size > 100)
            val result = provider.parseResponse(response.toString())
            cancellations.addAll(result.reminderIdsToCancel)
            cursor = result.latestSeq
            hasMore = result.hasMore
        } while (hasMore && cursors.size < 3)

        assertEquals(listOf(0L, 100L), cursors)
        assertEquals(setOf("task-dismiss-1"), cancellations)
        assertEquals(101L, cursor)
    }

    @Test
    fun `empty responses preserve the server reset cursor`() {
        val result = SuperSyncBackgroundProvider(null).parseResponse(
            """{"ops": [], "latestSeq": 0, "hasMore": false}"""
        )
        assertEquals(0L, result.latestSeq)
        assertEquals(false, result.hasMore)
    }

    @Test
    fun `schedules reminders from encrypted ops when a decryptor is present`() {
        val result = providerWithDecryptor().parseResponse(ENCRYPTED_DOWNLOAD_RESPONSE)

        val byKey = result.remindersToSchedule.associateBy { Pair(it.taskId, it.isDeadline) }
        assertEquals(3, byKey.size)

        // op-1 (CRT, entityChanges path): remindAt + deadlineRemindAt
        val crtReminder = byKey[Pair("task-crt-1", false)]!!
        assertEquals("Water plants", crtReminder.title)
        assertEquals(4102444500000L, crtReminder.remindAt)
        val crtDeadline = byKey[Pair("task-crt-1", true)]!!
        assertEquals(4102444700000L, crtDeadline.remindAt)

        // op-2 (scheduleTaskWithTime, actionPayload path)
        val schedReminder = byKey[Pair("task-sched-1", false)]!!
        assertEquals("Buy milk", schedReminder.title)
        assertEquals(4102444200000L, schedReminder.remindAt)

        // op-3 (dismissReminderOnly) cancels via the plaintext envelope
        assertEquals(setOf("task-dismiss-1"), result.reminderIdsToCancel)
        assertEquals(103L, result.latestSeq)
        assertEquals(false, result.hasMore)
    }

    @Test
    fun `without a decryptor encrypted ops degrade to envelope-only cancels`() {
        val result = SuperSyncBackgroundProvider(null).parseResponse(ENCRYPTED_DOWNLOAD_RESPONSE)

        assertTrue(result.remindersToSchedule.isEmpty())
        assertEquals(setOf("task-dismiss-1"), result.reminderIdsToCancel)
        assertEquals(103L, result.latestSeq)
    }

    @Test
    fun `wrong password degrades to envelope-only cancels`() {
        val provider =
            SuperSyncBackgroundProvider(OpPayloadDecryptor("wrong-password", InMemoryKeyCache()))
        val result = provider.parseResponse(ENCRYPTED_DOWNLOAD_RESPONSE)

        assertTrue(result.remindersToSchedule.isEmpty())
        assertEquals(setOf("task-dismiss-1"), result.reminderIdsToCancel)
    }

    @Test
    fun `plaintext payloads keep working with and without a decryptor`() {
        val plaintextResponse = """
            {
              "ops": [
                {
                  "serverSeq": 7,
                  "receivedAt": 1755700001000,
                  "op": {
                    "id": "op-plain",
                    "clientId": "client_desktop_1",
                    "actionType": "[Task Shared] scheduleTaskWithTime",
                    "opType": "UPD",
                    "entityType": "TASK",
                    "entityId": "task-plain-1",
                    "payload": {
                      "actionPayload": {
                        "task": { "id": "task-plain-1", "title": "Plain task" },
                        "dueWithTime": 4102444800000,
                        "remindAt": 4102444200000
                      },
                      "entityChanges": []
                    },
                    "vectorClock": { "client_desktop_1": 1 },
                    "timestamp": 1755700000000,
                    "schemaVersion": 6
                  }
                }
              ],
              "hasMore": false,
              "latestSeq": 7
            }
        """.trimIndent()

        for (provider in listOf(SuperSyncBackgroundProvider(null), providerWithDecryptor())) {
            val result = provider.parseResponse(plaintextResponse)
            assertEquals(1, result.remindersToSchedule.size)
            val reminder = result.remindersToSchedule.single()
            assertEquals("task-plain-1", reminder.taskId)
            assertEquals("Plain task", reminder.title)
            assertEquals(4102444200000L, reminder.remindAt)
        }
    }

    // --- Task-field payloads (actionPayload) ---------------------------------
    // Plaintext payloads exercise the same parsing as decrypted E2EE ones.

    private fun op(seq: Long, actionType: String, opType: String, entityId: String, payload: String) =
        JSONObject(
            """
            {
              "serverSeq": $seq,
              "op": {
                "id": "op-$seq",
                "clientId": "client_desktop_1",
                "actionType": "$actionType",
                "opType": "$opType",
                "entityType": "TASK",
                "entityId": "$entityId",
                "payload": $payload,
                "vectorClock": { "client_desktop_1": $seq },
                "timestamp": 1755700000000,
                "schemaVersion": 6
              }
            }
            """.trimIndent()
        )

    private fun parse(vararg ops: JSONObject): ReminderChangeResult =
        parse(SuperSyncBackgroundProvider(null), *ops)

    private fun parse(provider: SuperSyncBackgroundProvider, vararg ops: JSONObject): ReminderChangeResult =
        provider.parseResponse(
            JSONObject()
                .put("ops", JSONArray(ops.toList()))
                .put("latestSeq", ops.size.toLong())
                .put("hasMore", false)
                .toString()
        )

    @Test
    fun `schedules a short-syntax time typed on another device`() {
        // "Call mom @15:00" → applyShortSyntax with the cleaned title in taskChanges
        val result = parse(
            op(
                1, "[Task Shared] applyShortSyntax", "UPD", "task-ss-1",
                """{"actionPayload": {
                    "task": {"id": "task-ss-1", "title": "Call mom @15:00"},
                    "taskChanges": {"title": "Call mom", "dueWithTime": 4102444800000},
                    "schedulingInfo": {"dueWithTime": 4102444800000, "remindAt": 4102444200000, "isMoveToBacklog": false}
                  }, "entityChanges": []}"""
            )
        )

        val reminder = result.remindersToSchedule.single()
        assertEquals("task-ss-1", reminder.taskId)
        assertEquals("Call mom", reminder.title)
        assertEquals(4102444200000L, reminder.remindAt)
        assertEquals(false, reminder.isDeadline)
        assertTrue(result.taskIdsToCancel.isEmpty())
    }

    @Test
    fun `a typed day cancels the task's reminder but not its other alarms`() {
        val result = parse(
            op(
                1, "[Task Shared] applyShortSyntax", "UPD", "task-ss-2",
                """{"actionPayload": {
                    "task": {"id": "task-ss-2", "title": "Call mom @tomorrow"},
                    "taskChanges": {"title": "Call mom"},
                    "schedulingInfo": {"day": "2100-01-01", "isAddToTop": false}
                  }, "entityChanges": []}"""
            )
        )

        assertTrue(result.remindersToSchedule.isEmpty())
        assertTrue(result.taskIdsToCancel.isEmpty())
        assertEquals(setOf("task-ss-2"), result.reminderIdsToCancel)
    }

    @Test
    fun `a typed date cancels the alarm of the day the task was due`() {
        // Short syntax clears dueDay in taskChanges; schedulingInfo brings the new day
        val result = parse(
            op(
                1, "[Task Shared] applyShortSyntax", "UPD", "task-ss-4",
                """{"actionPayload": {
                    "task": {"id": "task-ss-4", "title": "Pay rent @friday", "dueDay": "2099-12-29"},
                    "taskChanges": {"title": "Pay rent", "dueDay": null},
                    "schedulingInfo": {"day": "2100-01-01", "isAddToTop": false}
                  }, "entityChanges": []}"""
            )
        )

        assertEquals(setOf("task-ss-4", "task-ss-4_dueday"), result.reminderIdsToCancel)
    }

    @Test
    fun `a typed time without a reminder cancels the task's old one`() {
        val result = parse(
            op(
                1, "[Task Shared] applyShortSyntax", "UPD", "task-ss-3",
                """{"actionPayload": {
                    "task": {"id": "task-ss-3", "title": "Call dad @15:00"},
                    "taskChanges": {"title": "Call dad"},
                    "schedulingInfo": {"dueWithTime": 1764597600000}
                  }, "entityChanges": []}"""
            )
        )

        assertTrue(result.remindersToSchedule.isEmpty())
        assertTrue(result.taskIdsToCancel.isEmpty())
        assertEquals(setOf("task-ss-3"), result.reminderIdsToCancel)
    }

    @Test
    fun `a cancel drops reminders collected earlier so a later schedule cannot revive them`() {
        val result = parse(
            op(
                1, "[Task Shared] updateTask", "UPD", "task-rev-1",
                """{"actionPayload": {"task": {"id": "task-rev-1", "changes": {"remindAt": 4102444200000}}}, "entityChanges": []}"""
            ),
            op(
                2, "[Task Shared] updateTask", "UPD", "task-rev-1",
                """{"actionPayload": {"task": {"id": "task-rev-1", "changes": {"remindAt": null}}}, "entityChanges": []}"""
            ),
            op(
                3, "[Task Shared] setDeadline", "UPD", "task-rev-1",
                """{"actionPayload": {"taskId": "task-rev-1", "deadlineDay": "2100-01-01", "deadlineRemindAt": 4102444300000}, "entityChanges": []}"""
            )
        )

        val reminder = result.remindersToSchedule.single()
        assertEquals(true, reminder.isDeadline)
        assertEquals(4102444300000L, reminder.remindAt)
    }

    @Test
    fun `schedules a new reminder time set via updateTask`() {
        val result = parse(
            op(
                1, "[Task Shared] updateTask", "UPD", "task-upd-1",
                """{"actionPayload": {"task": {"id": "task-upd-1", "changes": {"remindAt": 4102444200000, "deadlineRemindAt": 4102444300000}}}, "entityChanges": []}"""
            )
        )

        val byKey = result.remindersToSchedule.associateBy { Pair(it.taskId, it.isDeadline) }
        assertEquals(4102444200000L, byKey[Pair("task-upd-1", false)]!!.remindAt)
        assertEquals(4102444300000L, byKey[Pair("task-upd-1", true)]!!.remindAt)
        assertEquals("Task reminder", byKey[Pair("task-upd-1", false)]!!.title)
    }

    @Test
    fun `a later done op cancels a reminder scheduled earlier in the batch`() {
        val result = parse(
            op(
                1, "[Task Shared] updateTask", "UPD", "task-upd-2",
                """{"actionPayload": {"task": {"id": "task-upd-2", "changes": {"remindAt": 4102444200000}}}, "entityChanges": []}"""
            ),
            op(
                2, "[Task Shared] updateTask", "UPD", "task-upd-2",
                """{"actionPayload": {"task": {"id": "task-upd-2", "changes": {"isDone": true}}}, "entityChanges": []}"""
            )
        )

        assertTrue(result.remindersToSchedule.isEmpty())
        assertEquals(setOf("task-upd-2"), result.taskIdsToCancel)
    }

    @Test
    fun `bulk updateTasks marking tasks done cancels each of them`() {
        val result = parse(
            op(
                1, "[Task Shared] updateTasks", "UPD", "",
                """{"actionPayload": {"tasks": [
                    {"id": "task-bulk-1", "changes": {"isDone": true}},
                    {"id": "task-bulk-2", "changes": {"isDone": true}},
                    {"id": "task-bulk-3", "changes": {"title": "renamed"}}
                  ]}, "entityChanges": []}"""
            )
        )

        assertEquals(setOf("task-bulk-1", "task-bulk-2"), result.taskIdsToCancel)
    }

    @Test
    fun `schedules a reminder carried by addTask`() {
        val result = parse(
            op(
                1, "[Task Shared] addTask", "CRT", "task-add-1",
                """{"actionPayload": {"task": {"id": "task-add-1", "title": "Dentist", "remindAt": 4102444200000, "isDone": false}, "workContextId": "INBOX"}, "entityChanges": []}"""
            )
        )

        val reminder = result.remindersToSchedule.single()
        assertEquals("Dentist", reminder.title)
        assertEquals(4102444200000L, reminder.remindAt)
    }

    @Test
    fun `LWW replace schedules the winning reminder and cancels a winner without one`() {
        val result = parse(
            op(
                1, "[TASK] LWW Update", "UPD", "task-lww-1",
                """{"actionPayload": {"id": "task-lww-1", "title": "Winner", "remindAt": 4102444200000}, "entityChanges": [], "lwwUpdateMode": "replace"}"""
            ),
            op(
                2, "[TASK] LWW Update", "UPD", "task-lww-2",
                """{"actionPayload": {"id": "task-lww-2", "title": "No reminder"}, "entityChanges": [], "lwwUpdateMode": "replace"}"""
            )
        )

        val reminder = result.remindersToSchedule.single()
        assertEquals("task-lww-1", reminder.taskId)
        assertEquals("Winner", reminder.title)
        // A replace snapshot clears every reminder it does not carry
        assertEquals(setOf("task-lww-1_deadline", "task-lww-1_dueday", "task-lww-2", "task-lww-2_deadline", "task-lww-2_dueday"), result.reminderIdsToCancel)
    }

    @Test
    fun `LWW patch clearing the reminder out-of-band cancels it`() {
        val result = parse(
            op(
                1, "[TASK] LWW Update", "UPD", "task-lww-3",
                """{"actionPayload": {"id": "task-lww-3", "title": "Patched"}, "entityChanges": [], "lwwUpdateMode": "patch", "clearedFields": ["remindAt"]}"""
            ),
            op(
                2, "[TASK] LWW Update", "UPD", "task-lww-4",
                """{"actionPayload": {"id": "task-lww-4", "title": "Renamed only"}, "entityChanges": [], "lwwUpdateMode": "patch"}"""
            )
        )

        assertTrue(result.remindersToSchedule.isEmpty())
        assertEquals(setOf("task-lww-3"), result.reminderIdsToCancel)
    }

    @Test
    fun `a time-preserving LWW snapshot keeps the reminder it sets while clearing the absent deadline`() {
        // preserveTaskSnapshotTime (time-preserving-task-snapshot.util.ts) turns a
        // replace snapshot into a patch listing EVERY absent optional field in
        // clearedFields — deadlineRemindAt included for a task without a deadline.
        val result = parse(
            op(
                1, "[TASK] LWW Update", "UPD", "task-tp-1",
                """{"actionPayload": {"id": "task-tp-1", "title": "Renamed", "isDone": false, "remindAt": 4102444200000},
                    "entityChanges": [], "lwwUpdateMode": "patch",
                    "clearedFields": ["notes", "dueDay", "deadlineDay", "deadlineWithTime", "deadlineRemindAt"]}"""
            )
        )

        val reminder = result.remindersToSchedule.single()
        assertEquals("task-tp-1", reminder.taskId)
        assertEquals(4102444200000L, reminder.remindAt)
        assertEquals(false, reminder.isDeadline)
        // Only the stale deadline and due-day alarms are cancelled; the task alarm is rescheduled
        assertEquals(setOf("task-tp-1_deadline", "task-tp-1_dueday"), result.reminderIdsToCancel)
        // At fire time the task alarm at that time is current, an earlier one is
        // moved to it, and a deadline alarm is stale
        assertFalse(result.isAlarmStale("task-tp-1", 4102444200000L, "TASK"))
        assertEquals(
            FiredAlarmCheck.Rearm(4102444200000L),
            result.checkFiredAlarm("task-tp-1", 4102444100000L, "TASK", nowMs = 4102444100000L),
        )
        assertTrue(result.isAlarmStale("task-tp-1", 4102444300000L, "DEADLINE"))
    }

    @Test
    fun `a schedule after an earlier op's cancel supersedes it`() {
        val result = parse(
            op(
                1, "[Task Shared] dismissReminderOnly", "UPD", "task-dr-1",
                """{"actionPayload": {"id": "task-dr-1"}, "entityChanges": []}"""
            ),
            op(
                2, "[Task Shared] updateTask", "UPD", "task-dr-1",
                """{"actionPayload": {"task": {"id": "task-dr-1", "changes": {"remindAt": 4102444200000}}}, "entityChanges": []}"""
            )
        )

        assertEquals(4102444200000L, result.remindersToSchedule.single().remindAt)
        assertTrue(result.taskIdsToCancel.isEmpty())
        assertTrue(result.reminderIdsToCancel.isEmpty())
        assertFalse(result.isAlarmStale("task-dr-1", 4102444200000L, "TASK"))
    }

    // #10618: an op clearing one reminder kind must not cancel the task's other alarms
    @Test
    fun `dismissing the reminder keeps the deadline and due-day alarms`() {
        val result = parse(
            op(
                1, "[Task Shared] dismissReminderOnly", "UPD", "task-k-1",
                """{"actionPayload": {"id": "task-k-1"}, "entityChanges": []}"""
            )
        )

        assertTrue(result.taskIdsToCancel.isEmpty())
        assertEquals(setOf("task-k-1"), result.reminderIdsToCancel)
        assertTrue(result.isAlarmStale("task-k-1", 4102444200000L, "TASK"))
        assertFalse(result.isAlarmStale("task-k-1", 4102444300000L, "DEADLINE"))
        assertFalse(result.isAlarmStale("task-k-1", 4102444300000L, "DUE_DATE"))
    }

    @Test
    fun `unscheduling cancels the task and due-day alarms but keeps the deadline`() {
        val result = parse(
            op(
                1, "[Task Shared] unscheduleTask", "UPD", "task-k-2",
                """{"actionPayload": {"id": "task-k-2"}, "entityChanges": []}"""
            )
        )

        assertTrue(result.taskIdsToCancel.isEmpty())
        assertEquals(setOf("task-k-2", "task-k-2_dueday"), result.reminderIdsToCancel)
        assertFalse(result.isAlarmStale("task-k-2", 4102444300000L, "DEADLINE"))
        assertTrue(result.isAlarmStale("task-k-2", 4102444300000L, "DUE_DATE"))
    }

    @Test
    fun `an LWW update clearing the due day cancels the due-day alarm only then`() {
        val result = parse(
            op(
                1, "[TASK] LWW Update", "UPD", "task-k-5",
                """{"actionPayload": {"id": "task-k-5", "title": "No day"}, "entityChanges": [], "lwwUpdateMode": "replace"}"""
            ),
            op(
                2, "[TASK] LWW Update", "UPD", "task-k-6",
                """{"actionPayload": {"id": "task-k-6", "title": "Same day", "dueDay": "2100-01-01"}, "entityChanges": [], "lwwUpdateMode": "replace"}"""
            )
        )

        assertTrue(result.isAlarmStale("task-k-5", 4102444300000L, "DUE_DATE"))
        assertFalse(result.isAlarmStale("task-k-6", 4102444300000L, "DUE_DATE"))
    }

    @Test
    fun `clearing or removing the deadline keeps the task's own alarms`() {
        for (action in listOf("clearDeadlineReminder", "removeDeadline")) {
            val result = parse(
                op(
                    1, "[Task Shared] $action", "UPD", "task-k-3",
                    """{"actionPayload": {"taskId": "task-k-3"}, "entityChanges": []}"""
                )
            )

            assertTrue(action, result.taskIdsToCancel.isEmpty())
            assertEquals(action, setOf("task-k-3_deadline"), result.reminderIdsToCancel)
            assertFalse(action, result.isAlarmStale("task-k-3", 4102444200000L, "TASK"))
            assertFalse(action, result.isAlarmStale("task-k-3", 4102444200000L, "DUE_DATE"))
            assertTrue(action, result.isAlarmStale("task-k-3", 4102444300000L, "DEADLINE"))
        }
    }

    @Test
    fun `clearing one reminder field keeps the other kind's alarm and reminder`() {
        val result = parse(
            op(
                1, "[Task Shared] updateTask", "UPD", "task-k-4",
                """{"actionPayload": {"task": {"id": "task-k-4", "changes": {"deadlineRemindAt": 4102444300000}}}, "entityChanges": []}"""
            ),
            op(
                2, "[Task Shared] updateTask", "UPD", "task-k-4",
                """{"actionPayload": {"task": {"id": "task-k-4", "changes": {"remindAt": null}}}, "entityChanges": []}"""
            )
        )

        assertEquals(4102444300000L, result.remindersToSchedule.single { it.isDeadline }.remindAt)
        assertEquals(setOf("task-k-4"), result.reminderIdsToCancel)
        assertFalse(result.isAlarmStale("task-k-4", 4102444300000L, "DEADLINE"))
    }

    @Test
    fun `past reminder times are parsed but not armed`() {
        val result = parse(
            op(
                1, "[Task Shared] updateTask", "UPD", "task-past-1",
                """{"actionPayload": {"task": {"id": "task-past-1", "changes": {"remindAt": 1000}}}, "entityChanges": []}"""
            )
        )

        // Kept so it can supersede an earlier op's cancel; it already fired, so no alarm
        assertEquals(listOf(1000L), result.remindersToSchedule.map { it.remindAt })
        assertTrue(result.remindersToArm(System.currentTimeMillis()).isEmpty())
        assertTrue(result.taskIdsToCancel.isEmpty())
    }

    // --- An alarm fires before the worker saw the change ----------------------
    // Timestamps near now: a far-future time is never past when the ops are read,
    // which hid both bugs below.

    private fun reschedule(seq: Long, taskId: String, remindAt: Long) = op(
        seq, "[Task Shared] reScheduleTaskWithTime", "UPD", taskId,
        """{"actionPayload": {"task": {"id": "$taskId", "title": "Call Anna"},
            "dueWithTime": $remindAt, "remindAt": $remindAt, "isMoveToBacklog": false}, "entityChanges": []}"""
    )

    @Test
    fun `an alarm whose reminder moved later on another device is armed again for the new time`() {
        // Armed for 10:00 with the app closed. At 9:58 the desktop moves it to
        // 10:10 (or snoozes it at 10:00); the inexact alarm fires at 10:03. The
        // worker that arms 10:10 runs every 15 minutes at best and drops a time
        // that has passed, so dropping this alarm lost the reminder.
        val now = System.currentTimeMillis()
        val armedFor = now - 3 * MINUTE
        val movedTo = armedFor + 10 * MINUTE
        val moved = parse(reschedule(1, "task-mv-1", movedTo))
        assertEquals(FiredAlarmCheck.Rearm(movedTo), moved.checkFiredAlarm("task-mv-1", armedFor, "TASK", now))

        // A snoozed deadline reminder arrives as setDeadline
        val snoozed = parse(
            op(
                1, "[Task Shared] setDeadline", "UPD", "task-mv-2",
                """{"actionPayload": {"taskId": "task-mv-2", "deadlineRemindAt": $movedTo}, "entityChanges": []}"""
            )
        )
        assertEquals(FiredAlarmCheck.Rearm(movedTo), snoozed.checkFiredAlarm("task-mv-2", armedFor, "DEADLINE", now))
    }

    @Test
    fun `the re-armed alarm rings at the new time while the worker still has not run`() {
        val movedTo = System.currentTimeMillis()
        val result = parse(reschedule(1, "task-mv-1", movedTo))

        assertEquals(FiredAlarmCheck.Ring, result.checkFiredAlarm("task-mv-1", movedTo, "TASK", System.currentTimeMillis()))
    }

    @Test
    fun `an alarm whose reminder moved to a time already past rings now`() {
        // Snoozed for one minute at 10:00 while the phone's alarm is delayed to
        // 10:03: the reminder is due, so it rings late rather than not at all.
        val now = System.currentTimeMillis()
        val armedFor = now - 3 * MINUTE
        val result = parse(reschedule(1, "task-mv-3", armedFor + MINUTE))

        assertEquals(FiredAlarmCheck.Ring, result.checkFiredAlarm("task-mv-3", armedFor, "TASK", now))
    }

    @Test
    fun `undoing an unschedule keeps the alarm that fires at the restored time`() {
        // Reminder at 10:00. At 9:52 on desktop: Remove in the schedule dialog
        // (unscheduleTask), then UNDO (reScheduleTaskWithTime, same remindAt).
        // The phone's alarm fires at 10:00, never earlier, and reads both ops.
        val remindAt = System.currentTimeMillis()
        val result = parse(
            op(
                1, "[Task Shared] unscheduleTask", "UPD", "task-undo-1",
                """{"actionPayload": {"id": "task-undo-1", "isSkipToast": true}, "entityChanges": []}"""
            ),
            reschedule(2, "task-undo-1", remindAt),
        )

        assertEquals(FiredAlarmCheck.Ring, result.checkFiredAlarm("task-undo-1", remindAt, "TASK", System.currentTimeMillis()))
        // A later worker run must not cancel the slot either (that also clears its
        // notification); only the due-day alarm the unschedule cleared goes
        assertEquals(setOf("task-undo-1_dueday"), result.reminderIdsToCancel)
    }

    @Test
    fun `a reschedule this phone cannot decrypt yet decides over the unschedule before it`() = runBlocking {
        // Same UNDO, in a desktop session this phone has no key for yet: the
        // unschedule cancels by its plaintext envelope, the schedule after it
        // (the encrypted scheduleTaskWithTime fixture) is unreadable.
        val schedule = JSONObject(ENCRYPTED_DOWNLOAD_RESPONSE).getJSONArray("ops").getJSONObject(1).put("serverSeq", 2)
        val unschedule = op(
            1, "[Task Shared] unscheduleTask", "UPD", "task-sched-1",
            """{"actionPayload": {"id": "task-sched-1"}, "entityChanges": []}"""
        )
        val cache = InMemoryKeyCache()
        val cold = parse(SuperSyncBackgroundProvider(OpPayloadDecryptor(PASSWORD, cache, deriveOnMiss = false)), unschedule, schedule)
        val derived = parse(SuperSyncBackgroundProvider(OpPayloadDecryptor(PASSWORD, cache)), unschedule, schedule)
        val remindAt = 4102444200000L // SCHEDULE_PLAINTEXT

        assertEquals(setOf("task-sched-1"), cold.unreadableTaskIds)
        assertEquals(FiredAlarmCheck.Drop, cold.checkFiredAlarm("task-sched-1", remindAt, "TASK", remindAt))
        assertEquals(FiredAlarmCheck.Ring, resolveFiredAlarm(cold, "task-sched-1", remindAt, "TASK", remindAt) { derived })
        // No derived key in time (or no password): the cancel it could read stands
        assertEquals(FiredAlarmCheck.Drop, resolveFiredAlarm(cold, "task-sched-1", remindAt, "TASK", remindAt) { null })
    }

    companion object {
        private const val MINUTE = 60_000L

        private val ENCRYPTED_DOWNLOAD_RESPONSE = """
            {
              "ops": [
                {
                  "serverSeq": 101,
                  "receivedAt": 1755700001000,
                  "op": {
                    "id": "op-1",
                    "clientId": "client_desktop_1",
                    "actionType": "[Task] Add task",
                    "opType": "CRT",
                    "entityType": "TASK",
                    "entityId": "task-crt-1",
                    "payload": "$CRT_CIPHERTEXT",
                    "isPayloadEncrypted": true,
                    "vectorClock": { "client_desktop_1": 7 },
                    "timestamp": 1755700000000,
                    "schemaVersion": 6
                  }
                },
                {
                  "serverSeq": 102,
                  "receivedAt": 1755700002000,
                  "op": {
                    "id": "op-2",
                    "clientId": "client_desktop_1",
                    "actionType": "[Task Shared] scheduleTaskWithTime",
                    "opType": "UPD",
                    "entityType": "TASK",
                    "entityId": "task-sched-1",
                    "payload": "$SCHEDULE_CIPHERTEXT",
                    "isPayloadEncrypted": true,
                    "vectorClock": { "client_desktop_1": 7 },
                    "timestamp": 1755700000000,
                    "schemaVersion": 6
                  }
                },
                {
                  "serverSeq": 103,
                  "receivedAt": 1755700003000,
                  "op": {
                    "id": "op-3",
                    "clientId": "client_desktop_1",
                    "actionType": "[Task Shared] dismissReminderOnly",
                    "opType": "UPD",
                    "entityType": "TASK",
                    "entityId": "task-dismiss-1",
                    "payload": "$DISMISS_CIPHERTEXT",
                    "isPayloadEncrypted": true,
                    "vectorClock": { "client_desktop_1": 7 },
                    "timestamp": 1755700000000,
                    "schemaVersion": 6
                  }
                }
              ],
              "hasMore": false,
              "latestSeq": 103
            }
        """.trimIndent()
    }
}
