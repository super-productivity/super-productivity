package com.superproductivity.superproductivity.service

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import okio.GzipSink
import okio.buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * The HTTP half of the SuperSync background reminder check, through the real
 * OkHttp client. [SuperSyncBackgroundProviderTest] only covers parsing, which
 * is how a fetch that could not read compressed responses went unnoticed
 * (#12141): the shipped reverse proxy compresses them
 * (packages/super-sync-server/Caddyfile, `encode gzip zstd`).
 */
class SuperSyncBackgroundFetchTest {

    private val server = MockWebServer()

    @Before
    fun setUp() = server.start()

    @After
    fun tearDown() = server.shutdown()

    private fun fetch(): ReminderChangeResult? = runBlocking {
        SuperSyncBackgroundProvider(null).fetchReminderChanges(
            server.url("/").toString(),
            "token-1",
            lastSeq = 6L,
        )
    }

    private fun assertReminderFromOps(result: ReminderChangeResult?) {
        assertEquals(
            listOf(ReminderToSchedule("task-plain-1", "Plain task", 4102444200000L, false)),
            result?.remindersToSchedule,
        )
        assertEquals(7L, result?.latestSeq)
    }

    @Test
    fun `reads ops from an uncompressed response`() {
        server.enqueue(MockResponse().setBody(OPS_RESPONSE))

        assertReminderFromOps(fetch())
        val request = server.takeRequest()
        assertEquals("/api/sync/ops?sinceSeq=6&limit=100", request.path)
        assertEquals("Bearer token-1", request.getHeader("Authorization"))
    }

    @Test
    fun `reads ops from a gzip-compressed response`() {
        val gzipped = Buffer()
        GzipSink(gzipped).buffer().use { it.writeUtf8(OPS_RESPONSE) }
        server.enqueue(MockResponse().setBody(gzipped).setHeader("Content-Encoding", "gzip"))

        assertReminderFromOps(fetch())
        // A proxy only compresses for a client that asks, so the fetch must keep asking
        assertEquals("gzip", server.takeRequest().getHeader("Accept-Encoding"))
    }

    companion object {
        // Mirrors GET /api/sync/ops; a plaintext payload needs no decryptor
        private val OPS_RESPONSE = """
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
    }
}
