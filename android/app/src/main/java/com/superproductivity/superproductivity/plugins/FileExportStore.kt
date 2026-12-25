package com.superproductivity.superproductivity.plugins

import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Private cache for exports while Android's document picker is open. */
internal class FileExportStore(cacheDir: File) {
    private val directory = File(cacheDir, "pending-file-exports")

    fun stage(write: (OutputStream) -> Unit): String {
        if (!directory.mkdirs() && !directory.isDirectory) {
            throw IOException("Could not create the file export cache")
        }
        val id = UUID.randomUUID().toString()
        val file = fileFor(id)
        if (!file.createNewFile()) {
            throw IOException("Could not create the staged export")
        }
        try {
            file.outputStream().use(write)
        } catch (error: Exception) {
            file.delete()
            throw error
        }
        return id
    }

    fun copyTo(id: String, openDestination: () -> OutputStream) {
        // Open the source first: a missing cache file must not truncate the destination.
        fileFor(id).inputStream().use { input ->
            openDestination().use { output -> input.copyTo(output) }
        }
    }

    fun remove(id: String): Boolean {
        val file = fileFor(id)
        return !file.exists() || file.delete()
    }

    /** Reclaim files from exports abandoned by process death, at the next export. */
    fun removeStale(now: Long = System.currentTimeMillis()) {
        val cutoff = now - TimeUnit.DAYS.toMillis(1)
        directory.listFiles()?.forEach { file ->
            if (file.isFile && file.name.endsWith(".tmp") &&
                isValidId(file.name.removeSuffix(".tmp")) && file.lastModified() < cutoff
            ) {
                file.delete()
            }
        }
    }

    private fun fileFor(id: String): File {
        require(isValidId(id)) { "Invalid staged export id" }
        return File(directory, "$id.tmp")
    }

    companion object {
        fun isValidId(id: String): Boolean =
            runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false)
    }
}
