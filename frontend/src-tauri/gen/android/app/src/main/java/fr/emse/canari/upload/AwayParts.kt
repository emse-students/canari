package fr.emse.canari.upload

import java.io.File
import java.io.IOException
import java.util.concurrent.Future

/**
 * THE PARTS AN UPLOAD LEFT WITH THE PHONE (docs/wiki/services/media-streaming-upload.md): where they
 * are on disk, what the server's answer to one means, and the order they are sent in. The page seals
 * them (ciphertext only, no key) when the app leaves the screen; `AwayUploadWorker` sends them.
 *
 * NO ANDROID IMPORT: `android-tests` compiles this package.
 */

private val UPLOAD_ID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
private const val SUFFIX = ".part"

/** Whether [id] is a session id: it names a directory, so nothing else is accepted. */
fun isUploadId(id: String): Boolean = UPLOAD_ID.matches(id)

/** The file one part is written to, in its session's directory. */
fun partFileName(index: Int): String = "$index$SUFFIX"

/** The part index a file of [partFileName] names, or null for any other file (a half-written one). */
fun partIndexOf(name: String): Int? =
    if (name.endsWith(SUFFIX)) name.removeSuffix(SUFFIX).toIntOrNull()?.takeIf { it >= 0 } else null

/** Whether the page's address may be sent a ticket: https, or anything in a debug build. */
fun awayUrlAccepted(url: String, debug: Boolean): Boolean =
    url.startsWith("https://") || (debug && url.startsWith("http://"))

/** What the server's answer to one part means for it. */
enum class PartVerdict {
    /** Held: the file goes. */
    SENT,

    /** This upload is over for the phone (gone, completed, refused): every file goes. */
    DROP,

    /** Not answered by the API, or answered "later": the file stays. */
    RETRY,
}

/**
 * The verdict of one PUT. The BODY says who answered: a captive portal's 200 holds nothing and its
 * 403 refuses nothing, so a success needs the API's `receivedCount` and a refusal its `statusCode`.
 */
fun partVerdict(status: Int, body: String): PartVerdict = when {
    status in 200..299 -> if (body.contains("\"receivedCount\"")) PartVerdict.SENT else PartVerdict.RETRY
    status == 408 || status == 429 -> PartVerdict.RETRY
    status in 400..499 -> if (body.contains("\"statusCode\"")) PartVerdict.DROP else PartVerdict.RETRY
    else -> PartVerdict.RETRY
}

/** What one run over a session's directory came to. */
enum class AwayRun {
    /** Nothing left to send here. */
    DONE,

    /** A part stays owed: ask again later. */
    LATER,
}

/**
 * Sends every part file of [dir], lowest index first, through [put] (which returns the status and
 * body, or throws when no answer came). [stopped] is asked between two parts: a cancelled run
 * touches nothing more. A missing directory is a finished or cancelled upload.
 */
fun sendAwayParts(dir: File, stopped: () -> Boolean, put: (Int, ByteArray) -> Pair<Int, String>): AwayRun {
    val parts = dir.listFiles().orEmpty()
        .mapNotNull { file -> partIndexOf(file.name)?.let { it to file } }
        .sortedBy { it.first }
    for ((index, file) in parts) {
        if (stopped()) return AwayRun.DONE
        if (!file.exists()) continue
        val (status, body) = try {
            put(index, file.readBytes())
        } catch (e: IOException) {
            return AwayRun.LATER
        }
        when (partVerdict(status, body)) {
            PartVerdict.SENT -> file.delete()
            PartVerdict.RETRY -> return AwayRun.LATER
            PartVerdict.DROP -> {
                dir.deleteRecursively()
                return AwayRun.DONE
            }
        }
    }
    return AwayRun.DONE
}

/**
 * Where one run of a session's unique work stands: WorkManager's `WorkInfo.State`, name for name, so
 * the worker maps by name and what each one means is decided here, where it is tested.
 */
enum class AwayRunState(
    /** Not started: it has yet to list the directory. A running one may be past its listing. */
    val waiting: Boolean,
) {
    ENQUEUED(true),

    /** Behind another run of the session. */
    BLOCKED(true),
    RUNNING(false),
    SUCCEEDED(false),
    FAILED(false),
    CANCELLED(false),
}

/**
 * Whether a part JUST WRITTEN needs a new run queued, given the session's [runs]. A waiting run lists
 * the directory when it starts, so it will find the part: at most one run waits behind the running
 * one, whatever the number of parts. Only sound when [runs] is read AFTER the part file is in place.
 */
fun needsAwayRun(runs: List<AwayRunState>): Boolean = runs.none { it.waiting }

/**
 * Writes part [index] into [dir] and sees that a run will send it, IN THIS ORDER: the file takes its
 * part name, THEN [runs] is read (a run counted as waiting can therefore list it), then [enqueue] is
 * called if none is waiting, and awaited so that the next part's read sees that run.
 *
 * Returns whether a run was queued. Throws [IOException] when the part is not written, and whatever
 * [runs] or the awaited [enqueue] throw.
 */
fun keepAwayPart(
    dir: File,
    index: Int,
    bytes: ByteArray,
    runs: () -> List<AwayRunState>,
    enqueue: () -> Future<*>,
): Boolean {
    dir.mkdirs()
    val partial = File(dir, "${partFileName(index)}.tmp")
    partial.writeBytes(bytes)
    if (!partial.renameTo(File(dir, partFileName(index)))) throw IOException("rename refused")
    if (!needsAwayRun(runs())) return false
    enqueue().get()
    return true
}
