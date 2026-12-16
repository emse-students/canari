package app.tauri.gallery

import java.io.File
import java.io.IOException

/** What copying the pending bytes into the picked document came to. */
data class CopyStats(val written: Long, val recorded: Long?, val onDisk: Long?)

/** Copies `source` into the document `uri`; throws when it cannot. Android's is a `ContentResolver` stream. */
fun interface DocumentCopy {
    fun copy(source: File, uri: String): CopyStats
}

/** How a save picker's life ended. [Cancelled] is the member's choice; the rest are for the page to say. */
sealed class SaveEnd {
    data class Saved(val name: String, val stats: CopyStats) : SaveEnd()
    object Cancelled : SaveEnd()
    data class Failed(val name: String?, val reason: String) : SaveEnd()
    data class Abandoned(val name: String?) : SaveEnd()
}

/**
 * THE SAVE THE SYSTEM PICKER IS HOLDING, KEPT ON DISK SO IT SURVIVES THE PROCESS THAT STARTED IT -
 * pure (no Android import allowed here), so a JVM test pins every ending (`PendingSaveTest`).
 *
 * WHY: the picker is another activity. Android may kill the app behind it (a microphone grant given
 * "only this time" is revoked and the process ended, Mi 9T 1.11.1-alpha.1: the file was created with
 * 0 bytes, the app restarted on the feed and nothing was said). The result still comes back, to the
 * RECREATED activity, with only the document's address - so what to write into it must already be on
 * disk: the bytes in [dir] (app-private cache, which no other app reads and which the launch sweep of
 * `gallery-*` files does not touch) and the name beside them.
 *
 * ONE SAVE AT A TIME: a picker is modal. A second [begin] replaces whatever was pending (its result
 * can no longer be told apart), and said.
 *
 * EVERY ENDING LEAVES NOTHING BEHIND: the pending bytes (they may be a decrypted file) are deleted on
 * saved, cancelled, failed and abandoned, and a document the picker created but whose copy failed is
 * deleted too, so a 0-byte file is never left to look like a save. What the page must still say after
 * a restart is [recordOutcome]d and [takeOutcome]n once.
 */
class PendingSave(private val dir: File, private val log: (String) -> Unit = {}) {
    private val record = File(dir, "pending.txt")
    private val data = File(dir, "pending.bin")
    private val outcome = File(dir, "outcome.txt")

    /** The name of the save in flight, or null when none is. */
    fun pendingName(): String? = readRecord()?.first

    /**
     * Moves the staged file under `staged` into [dir] and records `name` and `mime` beside it. A save
     * already pending is discarded first. Throws [IOException] when the bytes cannot be taken, with
     * nothing pending left behind.
     */
    fun begin(staged: File, name: String, mime: String) {
        log("begin: ${staged.length()} bytes")
        if (readRecord() != null || data.exists()) {
            log("begin: replacing a save that was still pending")
            discard()
        }
        if (!dir.isDirectory && !dir.mkdirs()) throw IOException("the pending directory cannot be created")
        if (!staged.renameTo(data)) {
            // A different file system is not expected (same cache), but a copy keeps the contract.
            try {
                staged.copyTo(data, overwrite = true)
                staged.delete()
            } catch (e: IOException) {
                discard()
                throw e
            }
        }
        val tmp = File(dir, "pending.txt.tmp")
        try {
            tmp.writeText("$name\n$mime\n")
            if (!tmp.renameTo(record)) throw IOException("the pending record cannot be written")
        } catch (e: IOException) {
            tmp.delete()
            discard()
            throw e
        }
    }

    /**
     * The picker's answer: `uri` is the document it created, or null when the member backed out.
     * Copies the pending bytes into it through [copy]; on any failure removes the document through
     * [deleteDocument] (it would be a 0-byte file) and says why. The pending files are removed on
     * EVERY path.
     */
    fun finish(uri: String?, copy: DocumentCopy, deleteDocument: (String) -> Unit): SaveEnd {
        val pending = readRecord()
        val source = if (data.isFile) data else null
        log("finish: uri=${uri != null}, pending=${pending != null}, bytes=${source?.length()}")
        if (uri == null) {
            discard()
            return SaveEnd.Cancelled
        }
        if (pending == null || source == null) {
            // A document exists and nothing says what belongs in it: never leave it empty.
            log("finish: a document was created with no pending save, removing it")
            removeDocument(uri, deleteDocument)
            discard()
            return SaveEnd.Failed(pending?.first, "nothing was pending")
        }
        val name = pending.first
        val expected = source.length()
        try {
            val stats = copy.copy(source, uri)
            if (stats.written != expected) {
                log("finish: wrote ${stats.written} of $expected bytes, removing the document") // log-safe: byte counts only
                removeDocument(uri, deleteDocument)
                return SaveEnd.Failed(name, "short write ${stats.written} of $expected")
            }
            return SaveEnd.Saved(name, stats)
        } catch (e: Exception) {
            log("finish: the copy failed (${e.javaClass.simpleName}), removing the document")
            removeDocument(uri, deleteDocument)
            return SaveEnd.Failed(name, "copy failed: ${e.javaClass.simpleName}")
        } finally {
            discard()
        }
    }

    /**
     * A FRESH START (no saved instance state) cannot be answered by any picker: the task was removed
     * with the picker open, so the result is gone. Whatever is pending is deleted and the page is
     * told. Returns the ending recorded, or null when nothing was pending.
     */
    fun abandonLeftover(): SaveEnd.Abandoned? {
        val pending = readRecord()
        if (pending == null && !data.exists()) return null
        log("abandonLeftover: a save was pending at a fresh start")
        discard()
        val end = SaveEnd.Abandoned(pending?.first)
        recordOutcome(end)
        return end
    }

    /** Keeps what the page must say after a restart: a [SaveEnd.Saved], [SaveEnd.Failed] or [SaveEnd.Abandoned]. */
    fun recordOutcome(end: SaveEnd) {
        val line = when (end) {
            is SaveEnd.Saved -> "saved\n${end.name}\n"
            is SaveEnd.Failed -> "failed\n${end.name.orEmpty()}\n"
            is SaveEnd.Abandoned -> "abandoned\n${end.name.orEmpty()}\n"
            SaveEnd.Cancelled -> return
        }
        try {
            if (!dir.isDirectory) dir.mkdirs()
            outcome.writeText(line)
            log("recordOutcome: ${line.substringBefore('\n')}") // log-safe: the status word of the outcome, the name is on the next line and is not logged
        } catch (e: IOException) {
            log("recordOutcome: not written (${e.javaClass.simpleName})")
        }
    }

    /** The recorded outcome (`status` is saved, failed or abandoned; `name` may be empty), once: it is deleted. */
    fun takeOutcome(): Pair<String, String>? {
        if (!outcome.isFile) return null
        val lines = try {
            outcome.readLines()
        } catch (e: IOException) {
            log("takeOutcome: unreadable (${e.javaClass.simpleName})")
            emptyList()
        }
        outcome.delete()
        val status = lines.getOrNull(0) ?: return null
        return status to (lines.getOrNull(1) ?: "")
    }

    private fun removeDocument(uri: String, deleteDocument: (String) -> Unit) {
        try {
            deleteDocument(uri)
        } catch (e: Exception) {
            log("removeDocument: not removed (${e.javaClass.simpleName})")
        }
    }

    private fun readRecord(): Pair<String, String>? {
        if (!record.isFile) return null
        return try {
            val lines = record.readLines()
            if (lines.size < 2) null else lines[0] to lines[1]
        } catch (e: IOException) {
            log("readRecord: unreadable (${e.javaClass.simpleName})")
            null
        }
    }

    /** Drops whatever is pending without an ending to report (the picker never opened). */
    fun clear() = discard()

    private fun discard() {
        for (file in listOf(data, record, File(dir, "pending.txt.tmp"))) {
            if (file.exists() && !file.delete()) log("discard: ${file.name} was not removed") // log-safe: a fixed file name of our own pending directory
        }
    }
}
