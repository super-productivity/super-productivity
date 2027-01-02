package com.superproductivity.superproductivity.plugins

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FileExportStoreTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun largeBinaryFileCanBeRecoveredAndCopiedById() {
        val bytes = ByteArray(2 * 1024 * 1024 + 17) { (it * 31).toByte() }
        val id = FileExportStore(temporary.root).stage { it.write(bytes) }
        val restored = FileExportStore(temporary.root)
        val output = ByteArrayOutputStream()

        restored.copyTo(id) { output }
        assertArrayEquals(bytes, output.toByteArray())
        assertTrue(restored.remove(id))
        assertTrue(FileExportStore(temporary.root).remove(id))
    }

    @Test
    fun preparationFailureDeletesPartialFile() {
        val store = FileExportStore(temporary.root)
        try {
            store.stage { output ->
                output.write(byteArrayOf(1, 2, 3))
                throw IOException("Failed to prepare")
            }
            fail("Expected staging to fail")
        } catch (_: IOException) {
            assertEquals(0, File(temporary.root, "pending-file-exports").listFiles()?.size)
        }
    }

    @Test
    fun missingSourceDoesNotOpenDestinationAndRetryCanSucceed() {
        val store = FileExportStore(temporary.root)
        val id = store.stage { it.write(42) }
        assertTrue(store.remove(id))
        var opened = false
        try {
            store.copyTo(id) {
                opened = true
                ByteArrayOutputStream()
            }
            fail("Expected the missing staged file to fail")
        } catch (_: IOException) {
            assertFalse(opened)
        }
        val retry = store.stage { it.write(7) }
        val destination = ByteArrayOutputStream()
        store.copyTo(retry) { destination }
        assertArrayEquals(byteArrayOf(7), destination.toByteArray())
        assertTrue(store.remove(retry))
    }

    @Test
    fun onlyStaleExportFilesAreRemoved() {
        val store = FileExportStore(temporary.root)
        val stale = store.stage { it.write(1) }
        val fresh = store.stage { it.write(2) }
        val directory = File(temporary.root, "pending-file-exports")
        val oldFile = File(directory, "$stale.tmp")
        val freshFile = File(directory, "$fresh.tmp")
        val unrelated = File(directory, "unrelated.tmp").apply { writeText("keep") }
        val now = System.currentTimeMillis()
        val oldTime = now - TimeUnit.DAYS.toMillis(2)
        assertTrue(oldFile.setLastModified(oldTime))
        assertTrue(unrelated.setLastModified(oldTime))

        store.removeStale(now)
        assertFalse(oldFile.exists())
        assertTrue(freshFile.exists())
        assertTrue(unrelated.exists())
    }

    @Test
    fun invalidIdentifierCannotAccessFilesOutsideTheExportDirectory() {
        val store = FileExportStore(temporary.root)
        val outside = File(temporary.root, "outside.tmp").apply { writeText("keep") }
        try {
            store.remove("../outside")
            fail("Expected invalid identifier to be rejected")
        } catch (_: IllegalArgumentException) {
            assertEquals("keep", outside.readText())
        }
    }
}
