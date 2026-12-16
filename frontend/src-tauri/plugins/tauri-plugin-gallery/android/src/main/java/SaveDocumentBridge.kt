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
    @Volatile private var waiting: Invoke? = null
    @Volatile private var onOutcome: (() -> Unit)? = null
    @Volatile private var owner: ComponentActivity? = null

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

    /**
     * Registers the launcher under its fixed key; call it from EVERY `onCreate`, after
     * `super.onCreate` (the saved state is restored there). `freshStart` is `savedInstanceState ==
     * null`: no picker can answer a task that was removed, so a save still pending is abandoned and
     * said. `onOutcome` tells the page an ending was recorded for it.
     */
    fun register(activity: ComponentActivity, freshStart: Boolean, onOutcome: () -> Unit) {
        val context = activity.applicationContext
        owner = activity
        this.onOutcome = onOutcome
        if (freshStart) {
            pending(context).abandonLeftover()?.let {
                Log.w(TAG, "a save was left pending by a task that no longer exists, it is reported to the page")
                onOutcome()
            }
        }
        launcher?.unregister()
        launcher = activity.activityResultRegistry.register(REGISTRY_KEY, Contract()) { uri ->
            Log.i(TAG, "the picker answered (document=${uri != null})")
            val invoke = waiting
            waiting = null
            io.execute { finish(context, uri?.toString(), invoke) }
        }
    }

    /** Releases the launcher with its activity; the registry keeps the pending result for the next one. */
    fun unregister(activity: ComponentActivity) {
        // A newer activity may already own the key (it registers before the old one is destroyed).
        if (owner !== activity) return
        owner = null
        launcher?.unregister()
        launcher = null
    }

    /**
     * Opens the picker for the staged file `path`: the bytes and the name are kept first
     * ([PendingSave.begin]), then the launcher is started on the main thread. The answer to `invoke`
     * comes from [finish].
     */
    fun launch(activity: Activity, invoke: Invoke, path: String, name: String, mime: String) {
        val context = activity.applicationContext
        val started = launcher
        if (started == null) {
            Log.e(TAG, "launch: no launcher is registered (no MainActivity)")
            invoke.reject("saveDocumentAs failed: the activity has no save launcher")
            return
        }
        val safe = DownloadFile.safeName(name)
        try {
            pending(context).begin(File(path), safe, typeFor(safe, mime))
        } catch (e: Exception) {
            Log.e(TAG, "launch: the pending copy was not kept: ${e.javaClass.simpleName}")
            invoke.reject("saveDocumentAs failed: ${e.javaClass.simpleName}")
            return
        }
        waiting?.let {
            Log.w(TAG, "launch: replacing a picker whose page is still waiting")
            it.reject("saveDocumentAs failed: superseded by another save")
        }
        waiting = invoke
        activity.runOnUiThread {
            try {
                Log.i(TAG, "launch: opening the picker")
                started.launch(Request(safe, typeFor(safe, mime)))
            } catch (e: Exception) {
                Log.e(TAG, "launch: the picker did not open: ${e.javaClass.simpleName}")
                waiting = null
                io.execute { pending(context).clear() }
                invoke.reject("saveDocumentAs failed: ${e.javaClass.simpleName}")
            }
        }
    }

    /** What the member must be told about a save whose page was gone: `{status, name}`, once, or `{status: "none"}`. */
    fun takeOutcome(context: Context): JSObject {
        val taken = pending(context).takeOutcome()
        Log.d(TAG, "takeOutcome: ${taken?.first ?: "none"}") // log-safe: a status word (saved, failed, abandoned) or none
        return JSObject().put("status", taken?.first ?: "none").also { answer ->
            if (taken != null && taken.second.isNotEmpty()) answer.put("name", taken.second)
        }
    }

    /** The type the picker is asked for: the name's extension decides (see `DownloadFile.mimeFor`), the system's table next. */
    private fun typeFor(name: String, hint: String): String {
        val known = DownloadFile.mimeFor(name, hint)
        if (known != DownloadFile.FALLBACK_MIME) return known
        val extension = name.substringAfterLast('.', "").lowercase()
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: DownloadFile.FALLBACK_MIME
    }

    private fun finish(context: Context, uri: String?, invoke: Invoke?) {
        val resolver = context.contentResolver
        val end = try {
            pending(context).finish(
                uri,
                DocumentCopy { source, target -> copyInto(context, source, Uri.parse(target)) }
            ) { document ->
                if (!DocumentsContract.deleteDocument(resolver, Uri.parse(document))) {
                    Log.w(TAG, "finish: the provider refused to delete the empty document")
                }
            }
        } catch (e: Throwable) {
            Log.e(TAG, "finish: ${e.javaClass.simpleName}")
            SaveEnd.Failed(null, "unexpected ${e.javaClass.simpleName}")
        }
        deliver(context, end, invoke)
    }

    /** Tells the waiting page, or records the ending for the page that will take it. */
    private fun deliver(context: Context, end: SaveEnd, invoke: Invoke?) {
        Log.i(TAG, "deliver: ${end.javaClass.simpleName}, page waiting=${invoke != null}")
        if (invoke != null) {
            when (end) {
                is SaveEnd.Saved -> invoke.resolve(
                    JSObject().put("status", "saved").put("name", end.name).put("written", end.stats.written)
                        .also { answer ->
                            end.stats.recorded?.let { answer.put("recorded", it) }
                            end.stats.onDisk?.let { answer.put("onDisk", it) }
                        }
                )
                SaveEnd.Cancelled -> invoke.resolve(JSObject().put("status", "cancelled"))
                is SaveEnd.Failed -> invoke.reject("saveDocumentAs failed: ${end.reason}")
                is SaveEnd.Abandoned -> invoke.reject("saveDocumentAs failed: abandoned")
            }
            return
        }
        pending(context).recordOutcome(end)
        if (end !== SaveEnd.Cancelled) onOutcome?.invoke()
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
