package app.tauri.gallery

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.MimeTypeMap
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContract
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import java.io.File
import java.util.concurrent.Executors

private const val TAG = "SaveDocument"
private const val REGISTRY_KEY = "canari_save_document"

/**
 * THE SAVE PICKER, OWNED BY THE ACTIVITY AND NOT BY A LIVE `Invoke`, SO ITS RESULT SURVIVES A DEAD
 * PROCESS (Mi 9T 1.11.1-alpha.1: a microphone grant given "only this time" ended the app behind the
 * open picker; pressing Save created a 0-byte file and the app restarted on the feed, saying nothing).
 *
 * WHY NOT `plugin-dialog`'s `save`: Tauri keeps the callback of `startActivityForResult` in memory
 * (`WryActivity.activityListener`), so after a process death the result reaches a null listener and is
 * dropped - the document the picker created stays empty. Here the launcher is registered in the
 * ACTIVITY's registry under a FIXED KEY ([register], from `MainActivity.onCreate`): the registry saves
 * its keys in the activity's saved state, so the recreated activity gets the result delivered to the
 * same key as soon as it registers it. The callback then finishes the copy from the bytes that
 * [PendingSave] kept in the app-private cache, with or without a live page.
 *
 * With a live page the answer goes to its waiting [Invoke]. Without one (the process died, or the
 * page reloaded) the ending is recorded, the page is told ([register]'s `onOutcome`) and takes it with
 * `takeSaveOutcome`: the member is always told what became of the save.
 */
object SaveDocumentBridge {
    private val io = Executors.newSingleThreadExecutor()

    @Volatile private var launcher: ActivityResultLauncher<Request>? = null
    @Volatile private var waiting: Waiting? = null
    @Volatile private var onOutcome: (() -> Unit)? = null
    @Volatile private var owner: ComponentActivity? = null

    /**
     * The save the picker just answered, from the callback until its copy ends (an orphan sweep must
     * not touch it). Set on the main thread BEFORE `waiting` is cleared, so a launch that sees no
     * waiting page and then reads this cannot miss it.
     */
    @Volatile private var answeringId: String? = null

    /**
     * True once the current activity has resumed since [register]. Android delivers a restored
     * picker result before `onResume`, so after this a pick record nobody owns is dead for good.
     */
    @Volatile private var settled = false

    /** Makes the stale-record check, the `begin` and the `waiting` hand-over one step across threads. */
    private val launchLock = Any()

    /** The page call waiting for the picker, and the save it is for. */
    private class Waiting(val id: String, val invoke: Invoke)

    private class Request(val name: String, val mime: String)

    private class Contract : ActivityResultContract<Request, Uri?>() {
        override fun createIntent(context: Context, input: Request): Intent =
            Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(input.mime)
                .putExtra(Intent.EXTRA_TITLE, input.name)

        override fun parseResult(resultCode: Int, intent: Intent?): Uri? =
            if (resultCode == Activity.RESULT_OK) intent?.data else null
    }

    private fun pending(context: Context) =
        PendingSave(File(context.cacheDir, "pending_save")) { line -> Log.d(TAG, line) } // log-safe: forwards the pure class log lines, which carry counts, states and fixed file names (never the user file name)

    /** What [PendingSave] may do to a document, through the provider. */
    private fun guard(context: Context) = object : DocumentGuard {
        override fun sizeOf(uri: String): Long? {
            val resolver = context.contentResolver
            val target = Uri.parse(uri)
            val own = resolver.openFileDescriptor(target, "r")?.use { it.statSize.takeIf { n -> n >= 0 } }
            val recorded = resolver.query(target, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst() && !c.isNull(0)) c.getLong(0) else null
            }
            // A 0 from one source alone is not trusted (a cloud provider may report 0 for a full document).
            return DocumentSize.resolve(own, recorded)
        }

        override fun delete(uri: String) {
            if (!DocumentsContract.deleteDocument(context.contentResolver, Uri.parse(uri))) {
                throw IllegalStateException("the provider refused to delete the document")
            }
        }
    }

    /**
     * Registers the launcher under its fixed key; call it from EVERY `onCreate`, after
     * `super.onCreate` (the saved state is restored there). `freshStart` is `savedInstanceState ==
     * null`: no picker can answer a task that was removed, so a save still pending is abandoned and
     * said. `onOutcome` tells the page an ending was recorded for it.
     */
    fun register(activity: ComponentActivity, freshStart: Boolean, onOutcome: () -> Unit) {
        val context = activity.applicationContext
        owner = activity
        settled = false
        activity.lifecycle.addObserver(LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME && owner === activity) {
                Log.d(TAG, "the activity resumed: restored picker results have been delivered")
                settled = true
            }
        })
        this.onOutcome = onOutcome
        // Every start, fresh or not: a copy a dead process left is swept at once, a pick only on a fresh one.
        pending(context).recoverLeftover(freshStart, answeringId, guard(context))?.let {
            Log.w(TAG, "a save was left pending by a process that no longer exists, it is reported to the page")
            onOutcome()
        }
        launcher?.unregister()
        launcher = activity.activityResultRegistry.register(REGISTRY_KEY, Contract()) { uri ->
            Log.i(TAG, "the picker answered (document=${uri != null})")
            val answered = waiting
            answeringId = answered?.id ?: pending(context).pendingId()
            waiting = null
            io.execute { finish(context, answered, uri?.toString()) }
        }
    }

    /** Releases the launcher with its activity; the registry keeps the pending result for the next one. */
    fun unregister(activity: ComponentActivity) {
        // A newer activity may already own the key (it registers before the old one is destroyed).
        if (owner !== activity) return
        owner = null
        // The page of a destroyed activity is dead: its call can no longer be answered, the recorded
        // outcome reaches the next page instead.
        waiting?.let { Log.w(TAG, "unregister: the page waiting for the picker is gone, the outcome will be recorded") }
        waiting = null
        launcher?.unregister()
        launcher = null
    }

    /**
     * Opens the picker for the staged file `path`: the bytes and the name are kept first
     * ([PendingSave.begin]), then the launcher is started on the main thread. The answer to `invoke`
     * comes from [finish].
     */
    fun launch(activity: Activity, invoke: Invoke, id: String, path: String, name: String, mime: String) {
        val context = activity.applicationContext
        val started = launcher
        if (started == null) {
            Log.e(TAG, "launch: no launcher is registered (no MainActivity)")
            invoke.reject("saveDocumentAs failed: the activity has no save launcher")
            return
        }
        val safe = DownloadFile.safeName(name)
        synchronized(launchLock) {
            try {
                if (!settled) {
                    // A restored picker result may still be on its way: never match it with a new save.
                    Log.w(TAG, "launch: refused, the activity has not resumed yet (a picker result may be pending)")
                    throw SaveBusyException("the activity has not resumed yet")
                }
                // Read `waiting` first, then `answeringId`: the callback sets them in the opposite order.
                val live = waiting?.id
                pending(context).recoverStale(live, answeringId, guard(context))?.let {
                    Log.w(TAG, "launch: a pick nobody can answer any more was abandoned, it is reported to the page")
                    onOutcome?.invoke()
                }
                pending(context).begin(id, File(path), safe, typeFor(safe, mime))
            } catch (e: SaveBusyException) {
                // A typed answer, never a replacement: the page queues its saves and must not get here.
                Log.e(TAG, "launch: refused, a save is still pending")
                invoke.resolve(JSObject().put("status", "busy"))
                return
            } catch (e: Exception) {
                Log.e(TAG, "launch: the pending copy was not kept: ${e.javaClass.simpleName}")
                invoke.reject("saveDocumentAs failed: ${e.javaClass.simpleName}")
                return
            }
            waiting = Waiting(id, invoke)
        }
        activity.runOnUiThread {
            try {
                Log.i(TAG, "launch: opening the picker")
                started.launch(Request(safe, typeFor(safe, mime)))
            } catch (e: Exception) {
                Log.e(TAG, "launch: the picker did not open: ${e.javaClass.simpleName}")
                waiting = null
                io.execute { pending(context).clear(id) }
                invoke.reject("saveDocumentAs failed: ${e.javaClass.simpleName}")
            }
        }
    }

    /**
     * What the member must be told about a save, once: `{status, name, id}` or `{status: "none"}`.
     * `onlyId` is a live page acknowledging its own save: it takes that outcome and no other.
     */
    fun takeOutcome(context: Context, onlyId: String?): JSObject {
        val taken = pending(context).takeOutcome(onlyId)
        Log.d(TAG, "takeOutcome: ${taken?.status ?: "none"}") // log-safe: a status word (saved, failed, abandoned) or none
        return JSObject().put("status", taken?.status ?: "none").also { answer ->
            if (taken != null && taken.name.isNotEmpty()) answer.put("name", taken.name)
            if (taken != null && taken.id.isNotEmpty()) answer.put("id", taken.id)
        }
    }

    /** The type the picker is asked for: the name's extension decides (see `DownloadFile.mimeFor`), the system's table next. */
    private fun typeFor(name: String, hint: String): String {
        val known = DownloadFile.mimeFor(name, hint)
        if (known != DownloadFile.FALLBACK_MIME) return known
        val extension = name.substringAfterLast('.', "").lowercase()
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: DownloadFile.FALLBACK_MIME
    }

    private fun finish(context: Context, answered: Waiting?, uri: String?) {
        val id = answered?.id
        val end = try {
            pending(context).finish(
                id,
                uri,
                DocumentCopy { source, target -> copyInto(context, source, Uri.parse(target)) },
                guard(context)
            )
        } catch (e: Throwable) {
            Log.e(TAG, "finish: ${e.javaClass.simpleName}")
            SaveEnd.Failed(id, null, "unexpected ${e.javaClass.simpleName}")
        } finally {
            answeringId = null
        }
        deliver(context, end, answered?.invoke)
    }

    /**
     * ALWAYS records the ending (a dead page cannot be told, and a live one acknowledges it), then
     * answers the waiting call and tells the page there is an outcome. Whoever takes it first says it,
     * so the member sees exactly one notice.
     */
    private fun deliver(context: Context, end: SaveEnd, invoke: Invoke?) {
        Log.i(TAG, "deliver: ${end.javaClass.simpleName}, page waiting=${invoke != null}")
        if (end === SaveEnd.Cancelled) {
            invoke?.resolve(JSObject().put("status", "cancelled"))
            return
        }
        pending(context).recordOutcome(end)
        invoke?.resolve(
            when (end) {
                is SaveEnd.Saved ->
                    JSObject().put("status", "saved").put("name", end.name).put("written", end.stats.written)
                        .also { answer ->
                            end.stats.recorded?.let { answer.put("recorded", it) }
                            end.stats.onDisk?.let { answer.put("onDisk", it) }
                        }
                is SaveEnd.Failed ->
                    JSObject().put("status", if (end.lostPrevious) "overwrite_lost" else "failed").put("id", end.id)
                is SaveEnd.Abandoned -> JSObject().put("status", "failed").put("id", end.id)
                SaveEnd.Cancelled -> JSObject().put("status", "cancelled")
            }
        )
        onOutcome?.invoke()
    }

    /**
     * Copies `source` into the document through the provider's own stream, closed after the copy.
     * Mode `wt`: since API 29 a bare `w` is not guaranteed to truncate, and a provider may hand back an
     * existing document. The stream is the provider's, NOT a detached descriptor: `plugin-fs` detaches
     * it, which tells the Downloads provider "closed" before a byte is written and records a size of 0
     * (Mi 9T, 2026-11-04). The provider's recorded size and the document's own size are read back, so
     * the page can tell a lagging record from a short file.
     */
    private fun copyInto(context: Context, source: File, uri: Uri): CopyStats {
        val resolver = context.contentResolver
        val out = resolver.openOutputStream(uri, "wt")
            ?: throw IllegalStateException("the provider gave no output stream")
        val written = out.use { stream ->
            val copied = source.inputStream().use { it.copyTo(stream) }
            // Flushed BEFORE the close, so the provider's close listener measures every byte.
            stream.flush()
            copied
        }
        val recorded = try {
            resolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst() && !c.isNull(0)) c.getLong(0) else null
            }
        } catch (e: Exception) {
            Log.w(TAG, "the provider's size could not be read: ${e.javaClass.simpleName}")
            null
        }
        val onDisk = try {
            resolver.openFileDescriptor(uri, "r")?.use { it.statSize.takeIf { n -> n >= 0 } }
        } catch (e: Exception) {
            Log.w(TAG, "the document's own size could not be read: ${e.javaClass.simpleName}")
            null
        }
        Log.d(TAG, "copyInto: $written bytes written, stream closed, provider records $recorded, file holds $onDisk") // log-safe: byte counts only
        return CopyStats(written, recorded, onDisk)
    }
}
