package app.tauri.gallery

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/** What copying the pending bytes into the picked document came to. */
data class CopyStats(val written: Long, val recorded: Long?, val onDisk: Long?)

/** Copies `source` into the document `uri`; throws when it cannot. Android's is a `ContentResolver` stream. */
fun interface DocumentCopy {
    fun copy(source: File, uri: String): CopyStats
}

/** What this class may do to a document the picker handed over; Android's is a `ContentResolver`. */
interface DocumentGuard {
    /** The document's current size in bytes, or null when the provider cannot say. */
    fun sizeOf(uri: String): Long?

    /** Removes the document; throws when the provider refuses. */
    fun delete(uri: String)
}

/** A second save was started while one is still pending: refused, never a silent replacement. */
class SaveBusyException(message: String) : IOException(message)

/**
 * How a save picker's life ended. [Cancelled] is the member's choice; the rest are for the page to
 * say. [Failed.lostPrevious] is true when the member picked a document that already held data and
 * the overwrite failed half-way: the old content is gone and the new one is not whole.
 */
sealed class SaveEnd {
    data class Saved(val id: String, val name: String, val stats: CopyStats) : SaveEnd()
    object Cancelled : SaveEnd()
    data class Failed(val id: String?, val name: String?, val reason: String, val lostPrevious: Boolean = false) : SaveEnd()
    data class Abandoned(val id: String?, val name: String?) : SaveEnd()
}

/** What the page must say after a restart: `status` is saved, failed, overwrite_lost or abandoned. */
data class SavedOutcome(val status: String, val name: String, val id: String)

private const val PICKING = "picking"
private const val COPYING = "copying"
private val ID_SHAPE = Regex("[A-Za-z0-9_-]{1,64}")

/** What `pending.txt` holds: one line per field. `fresh` is true, false or unknown (see [PendingSave.finish]). */
private data class PendingRecord(
    val id: String,
    val name: String,
    val mime: String,
    val state: String,
    val uri: String,
    val fresh: String,
)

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
 * ONE SAVE AT A TIME, AND A SECOND ONE IS REFUSED: the picker's answer carries no id, so the only
 * thing that tells two saves apart is that there is never more than one. [begin] throws
 * [SaveBusyException] while a record exists (the first draft replaced it, and a second save's bytes
 * went into the first save's document). Each save has an id, carried by its parked file
 * (`pending-<id>.bin`) and its record, and [finish] is told which save the live page was waiting for,
 * so an answer is never matched with other bytes.
 *
 * NEVER DAMAGE A DOCUMENT THE MEMBER ALREADY HAD: the picker may hand over an existing file. Its size
 * is measured BEFORE we open it; only a document proven new and empty (size 0) is ever deleted. An
 * overwrite that fails half-way cannot restore what it truncated, so it is reported as
 * [SaveEnd.Failed.lostPrevious] and said as such.
 *
 * EVERY ENDING LEAVES NOTHING BEHIND: the pending bytes (they may be a decrypted file) are deleted on
 * saved, cancelled, failed and abandoned. A process that died while copying (the record says
 * `copying`, nobody in this process is copying it) is swept by [recoverLeftover] at the next start,
 * not the next fresh one. What the page must still say is [recordOutcome]d (always, live page or not)
 * and [takeOutcome]n once, under one lock and through a temporary file, so it is neither shown twice
 * nor read half-written.
 */
class PendingSave(private val dir: File, private val log: (String) -> Unit = {}) {
    private val record = File(dir, "pending.txt")
    private val outcome = File(dir, "outcome.txt")

    private fun dataOf(id: String) = File(dir, "pending-$id.bin")

    /** The id of the save in flight, or null when none is. */
    fun pendingId(): String? = synchronized(LOCK) { readRecord()?.id }

    /** The name of the save in flight, or null when none is. */
    fun pendingName(): String? = synchronized(LOCK) { readRecord()?.name }

    /**
     * Moves the staged file into [dir] as `pending-<id>.bin` and records the save beside it. Throws
     * [SaveBusyException] when a save is already pending (nothing is touched), [IllegalArgumentException]
     * for an id that is not file-name safe, and [IOException] when the bytes cannot be taken, with
     * nothing pending left behind.
     */
    fun begin(id: String, staged: File, name: String, mime: String) = synchronized(LOCK) {
        log("begin: ${staged.length()} bytes")
        require(ID_SHAPE.matches(id)) { "the save id is not file-name safe" }
        if (readRecord() != null) {
            log("begin: refused, a save is still pending")
            throw SaveBusyException("a save is already pending")
        }
        sweepStrayData(null)
        if (!dir.isDirectory && !dir.mkdirs()) throw IOException("the pending directory cannot be created")
        val data = dataOf(id)
        if (!staged.renameTo(data)) {
            // A different file system is not expected (same cache), but a copy keeps the contract.
            try {
                staged.copyTo(data, overwrite = true)
                staged.delete()
            } catch (e: IOException) {
                discard(id)
                throw e
            }
        }
        try {
            writeRecord(PendingRecord(id, oneLine(name), oneLine(mime), PICKING, "", "unknown"))
        } catch (e: IOException) {
            discard(id)
            throw e
        }
    }

    /**
     * The picker's answer: `uri` is the document it created, or null when the member backed out.
     * `expectedId` is the save the live page was waiting for (null after a process death, when the
     * record alone says); an answer that does not match the record never touches the other save.
     * Copies the pending bytes through [copy]. A document is deleted only when it was proven new and
     * empty before the copy. The pending files are removed on EVERY path that owns them.
     */
    fun finish(expectedId: String?, uri: String?, copy: DocumentCopy, documents: DocumentGuard): SaveEnd {
        val pending = synchronized(LOCK) { readRecord() }
        log("finish: uri=${uri != null}, pending=${pending != null}")
        if (pending != null && expectedId != null && pending.id != expectedId) {
            log("finish: the answer is for another save than the one pending, leaving the pending one alone")
            if (uri != null) removeIfNewAndEmpty(uri, documents)
            return SaveEnd.Failed(expectedId, null, "the answer does not match the pending save")
        }
        if (uri == null) {
            if (pending != null) synchronized(LOCK) { discard(pending.id) }
            return SaveEnd.Cancelled
        }
        val source = pending?.let { dataOf(it.id) }
        if (pending == null || source == null || !source.isFile) {
            // A document exists and nothing says what belongs in it: never leave a new one empty.
            log("finish: a document was created with no pending bytes")
            removeIfNewAndEmpty(uri, documents)
            if (pending != null) synchronized(LOCK) { discard(pending.id) }
            return SaveEnd.Failed(pending?.id ?: expectedId, pending?.name, "nothing was pending")
        }
        val before = try {
            documents.sizeOf(uri)
        } catch (e: Exception) {
            log("finish: the document size is unknown (${e.javaClass.simpleName})")
            null
        }
        val fresh = when (before) {
            0L -> "true"
            null -> "unknown"
            else -> "false"
        }
        log("finish: the document was ${if (before == null) "of unknown size" else "$before bytes"} before the copy") // log-safe: a byte count
        val expected = source.length()
        try {
            synchronized(LOCK) { writeRecord(pending.copy(state = COPYING, uri = uri, fresh = fresh)) }
            val stats = copy.copy(source, uri)
            if (stats.written != expected) {
                log("finish: wrote ${stats.written} of $expected bytes") // log-safe: byte counts only
                return failedCopy(pending, uri, fresh, documents, "short write ${stats.written} of $expected")
            }
            return SaveEnd.Saved(pending.id, pending.name, stats)
        } catch (e: Exception) {
            log("finish: the copy failed (${e.javaClass.simpleName})")
            return failedCopy(pending, uri, fresh, documents, "copy failed: ${e.javaClass.simpleName}")
        } finally {
            synchronized(LOCK) { discard(pending.id) }
        }
    }

    /** A copy that did not complete: removes the document only when it was proven new, says if old data was lost. */
    private fun failedCopy(r: PendingRecord, uri: String, fresh: String, documents: DocumentGuard, reason: String): SaveEnd {
        if (fresh == "true") {
            removeDocument(uri, documents)
            return SaveEnd.Failed(r.id, r.name, reason)
        }
        log("failedCopy: the document was not proven new, it is left in place (previous content ${if (fresh == "false") "lost" else "unknown"})")
        return SaveEnd.Failed(r.id, r.name, reason, lostPrevious = fresh == "false")
    }

    /**
     * Sweeps what a dead process left, at EVERY start (`inFlightId` is the save THIS process is copying
     * right now, or null):
     * - a record in state `copying` nobody in this process is copying: the process died between taking
     *   the result and the end of the copy. The decrypted bytes are deleted at once, a document proven
     *   new and empty is removed, and the ending is recorded (old data possibly lost when it was not new).
     * - on a FRESH start (no saved instance state) a record still in state `picking`: the task was
     *   removed with the picker open, so no result can ever come. It is abandoned, no clock.
     * Returns the ending recorded, or null when there was nothing to say.
     */
    fun recoverLeftover(freshStart: Boolean, inFlightId: String?, documents: DocumentGuard): SaveEnd? =
        sweep(inFlightId, documents) { freshStart }

    /**
     * Called by a launch once the activity's picker results have all been delivered (Android delivers
     * a restored result before `onResume`, so no answer can still be on its way): a record in state
     * `picking` that is neither the save a live page waits for (`liveId`) nor one being answered right
     * now (`inFlightId`) can never be answered - the process died after the picker called back and
     * before the copy was recorded, or the restored activity got no result. It is abandoned, so the
     * next save is not refused as busy until the task is removed. No clock: the proof is the lifecycle
     * order plus "nobody here owns this id". An orphaned `copying` record is swept the same way.
     */
    fun recoverStale(liveId: String?, inFlightId: String?, documents: DocumentGuard): SaveEnd? =
        sweep(inFlightId, documents) { it.id != liveId && it.id != inFlightId }

    private fun sweep(inFlightId: String?, documents: DocumentGuard, pickIsDead: (PendingRecord) -> Boolean): SaveEnd? {
        val pending = synchronized(LOCK) {
            val r = readRecord()
            sweepStrayData(r?.id)
            r
        } ?: return null
        val orphanCopy = pending.state == COPYING && pending.id != inFlightId
        val abandonedPick = pending.state == PICKING && pickIsDead(pending)
        if (!orphanCopy && !abandonedPick) return null
        log("recoverLeftover: a save was pending (state ${pending.state})") // log-safe: a state word
        val end: SaveEnd = if (orphanCopy) {
            if (pending.fresh == "true" && pending.uri.isNotEmpty()) removeDocument(pending.uri, documents)
            SaveEnd.Failed(pending.id, pending.name, "the process ended while copying", lostPrevious = pending.fresh == "false")
        } else {
            SaveEnd.Abandoned(pending.id, pending.name)
        }
        synchronized(LOCK) { discard(pending.id) }
        recordOutcome(end)
        return end
    }

    /** Keeps what the page must say: a [SaveEnd.Saved], [SaveEnd.Failed] or [SaveEnd.Abandoned]. */
    fun recordOutcome(end: SaveEnd) {
        val (status, name, id) = when (end) {
            is SaveEnd.Saved -> Triple("saved", end.name, end.id)
            is SaveEnd.Failed -> Triple(if (end.lostPrevious) "overwrite_lost" else "failed", end.name.orEmpty(), end.id.orEmpty())
            is SaveEnd.Abandoned -> Triple("abandoned", end.name.orEmpty(), end.id.orEmpty())
            SaveEnd.Cancelled -> return
        }
        synchronized(LOCK) {
            try {
                if (!dir.isDirectory) dir.mkdirs()
                if (outcome.isFile) log("recordOutcome: replacing an outcome nobody took")
                val tmp = File(dir, "outcome.txt.tmp")
                tmp.writeText("$status\n${oneLine(name)}\n$id\n")
                replaceFile(tmp, outcome)
                log("recordOutcome: $status") // log-safe: the status word of the outcome
            } catch (e: IOException) {
                log("recordOutcome: not written (${e.javaClass.simpleName})")
            }
        }
    }

    /**
     * The recorded outcome, once: it is deleted. `onlyId` (a live page acknowledging its own save)
     * takes it only when it is that save's, and leaves any other untouched.
     */
    fun takeOutcome(onlyId: String? = null): SavedOutcome? = synchronized(LOCK) {
        if (!outcome.isFile) return null
        val lines = try {
            outcome.readLines()
        } catch (e: IOException) {
            log("takeOutcome: unreadable (${e.javaClass.simpleName})")
            outcome.delete()
            return null
        }
        val id = lines.getOrNull(2).orEmpty()
        if (onlyId != null && id != onlyId) {
            log("takeOutcome: the recorded outcome is another save's, left in place")
            return null
        }
        outcome.delete()
        val status = lines.getOrNull(0) ?: return null
        SavedOutcome(status, lines.getOrNull(1).orEmpty(), id)
    }

    /** Drops what is pending for `id` without an ending to report (the picker never opened). */
    fun clear(id: String) = synchronized(LOCK) { discard(id) }

    private fun removeIfNewAndEmpty(uri: String, documents: DocumentGuard) {
        val size = try {
            documents.sizeOf(uri)
        } catch (e: Exception) {
            log("removeIfNewAndEmpty: size unknown (${e.javaClass.simpleName})")
            null
        }
        if (size == 0L) removeDocument(uri, documents)
        else log("removeIfNewAndEmpty: the document is not proven new and empty, left in place")
    }

    private fun removeDocument(uri: String, documents: DocumentGuard) {
        try {
            documents.delete(uri)
        } catch (e: Exception) {
            log("removeDocument: not removed (${e.javaClass.simpleName})")
        }
    }

    private fun oneLine(text: String) = text.replace('\n', ' ').replace('\r', ' ')

    private fun readRecord(): PendingRecord? {
        if (!record.isFile) return null
        return try {
            val lines = record.readLines()
            if (lines.size < 6) null
            else PendingRecord(lines[0], lines[1], lines[2], lines[3], lines[4], lines[5])
        } catch (e: IOException) {
            log("readRecord: unreadable (${e.javaClass.simpleName})")
            null
        }
    }

    private fun writeRecord(r: PendingRecord) {
        val tmp = File(dir, "pending.txt.tmp")
        tmp.writeText("${r.id}\n${r.name}\n${r.mime}\n${r.state}\n${r.uri}\n${r.fresh}\n")
        replaceFile(tmp, record)
    }

    /** Moves `tmp` over `target` in one step (a plain `renameTo` refuses an existing target on some systems). */
    private fun replaceFile(tmp: File, target: File) {
        try {
            Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        } catch (e: IOException) {
            tmp.delete()
            throw e
        }
    }

    /** Deletes every parked file but the one of `keepId`. */
    private fun sweepStrayData(keepId: String?) {
        val keep = keepId?.let { dataOf(it).name }
        dir.listFiles { f -> f.name.startsWith("pending-") && f.name.endsWith(".bin") && f.name != keep }
            ?.forEach { if (!it.delete()) log("sweepStrayData: a parked file was not removed") }
    }

    private fun discard(id: String) {
        for (file in listOf(dataOf(id), record, File(dir, "pending.txt.tmp"))) {
            if (file.exists() && !file.delete()) log("discard: a pending file was not removed")
        }
    }

    private companion object {
        /** ONE lock for every instance: the bridge builds a [PendingSave] per call, the files are shared. */
        val LOCK = Any()
    }
}
