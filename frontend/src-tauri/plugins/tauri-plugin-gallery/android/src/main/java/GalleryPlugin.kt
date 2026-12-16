package app.tauri.gallery

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Log
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import androidx.core.content.FileProvider
import java.io.File
import java.util.concurrent.Executors

private const val TAG = "GalleryPlugin"
private const val ALBUM = "Canari"
private const val STORAGE_ALIAS = "storage"
private const val CAMERA_ALIAS = "camera"

/**
 * The phone's gallery for CanaReels (C6): a saved reel lands in `Movies/Canari`, where the system
 * gallery and Google Photos list it.
 *
 * ANDROID 10+ NEEDS NO PERMISSION to ADD a file to the shared collection: `MediaStore` takes it
 * through the app's own content resolver, marked pending until its bytes are in. ANDROID 9 (the
 * app's `minSdk` 28) has no `RELATIVE_PATH`, so the file is copied into the public Movies directory
 * and scanned - which needs `WRITE_EXTERNAL_STORAGE`, declared for API 28 only and asked for at the
 * moment of the save. A refusal there is an outcome (`denied`), never a failure.
 */
@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.WRITE_EXTERNAL_STORAGE], alias = STORAGE_ALIAS),
        Permission(strings = [Manifest.permission.CAMERA], alias = CAMERA_ALIAS)
    ]
)
class GalleryPlugin(private val activity: Activity) : Plugin(activity) {
    @InvokeArg
    class SaveVideoArgs {
        lateinit var path: String
        lateinit var name: String
        // The container of the video: a reel is an MP4, a feed video may be a mov or a webm.
        var mime: String? = null
    }

    @Command
    fun saveVideo(invoke: Invoke) {
        val args = invoke.parseArgs(SaveVideoArgs::class.java)
        Log.d(TAG, "saveVideo ${args.name} (sdk ${Build.VERSION.SDK_INT})")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            offMainThread { saveThroughMediaStore(invoke, args) }
            return
        }
        if (getPermissionState(STORAGE_ALIAS) == PermissionState.GRANTED) {
            offMainThread { saveToPublicMovies(invoke, args) }
        } else {
            requestPermissionForAlias(STORAGE_ALIAS, invoke, "storagePermissionAnswered")
        }
    }

    @PermissionCallback
    private fun storagePermissionAnswered(invoke: Invoke) {
        if (getPermissionState(STORAGE_ALIAS) != PermissionState.GRANTED) {
            Log.d(TAG, "saveVideo: storage permission refused")
            invoke.resolve(JSObject().put("status", "denied"))
            return
        }
        val args = invoke.parseArgs(SaveVideoArgs::class.java)
        offMainThread { saveToPublicMovies(invoke, args) }
    }

    /**
     * A reel is tens of MB: copying it on the thread that draws the app would freeze the screen for
     * the length of the copy. `Invoke.resolve` / `reject` may be called from any thread.
     */
    private fun offMainThread(work: () -> Unit) {
        Thread(work, "canari-gallery-save").start()
    }

    /** Android 10+: a pending MediaStore row, the bytes, then the row published. */
    private fun saveThroughMediaStore(invoke: Invoke, args: SaveVideoArgs) {
        val resolver = activity.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Video.Media.DISPLAY_NAME, args.name)
            put(MediaStore.Video.Media.MIME_TYPE, args.mime ?: "video/mp4")
            put(MediaStore.Video.Media.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/$ALBUM")
            put(MediaStore.Video.Media.IS_PENDING, 1)
        }
        val collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val uri = resolver.insert(collection, values)
        if (uri == null) {
            Log.e(TAG, "saveVideo: MediaStore refused the row")
            invoke.reject("MediaStore refused the row")
            return
        }
        try {
            val out = resolver.openOutputStream(uri) ?: throw IllegalStateException("no output stream")
            out.use { stream -> File(args.path).inputStream().use { it.copyTo(stream) } }
            values.clear()
            values.put(MediaStore.Video.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            Log.d(TAG, "saveVideo: saved as $uri")
            invoke.resolve(JSObject().put("status", "saved"))
        } catch (e: Exception) {
            // A half-written row must not stay in the gallery as a broken video.
            resolver.delete(uri, null, null)
            Log.e(TAG, "saveVideo failed: ${e.javaClass.simpleName}")
            invoke.reject("saveVideo failed: ${e.message}")
        }
    }

    /** Android 9: a copy in the public Movies directory, then a scan so the gallery lists it. */
    private fun saveToPublicMovies(invoke: Invoke, args: SaveVideoArgs) {
        try {
            @Suppress("DEPRECATION")
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
                ALBUM
            )
            if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("cannot create $dir")
            val target = File(dir, args.name)
            File(args.path).copyTo(target, overwrite = true)
            MediaScannerConnection.scanFile(activity, arrayOf(target.absolutePath), arrayOf(args.mime ?: "video/mp4"), null)
            Log.d(TAG, "saveVideo: saved to ${target.absolutePath}")
            invoke.resolve(JSObject().put("status", "saved"))
        } catch (e: Exception) {
            Log.e(TAG, "saveVideo failed: ${e.javaClass.simpleName}")
            invoke.reject("saveVideo failed: ${e.message}")
        }
    }

    @InvokeArg
    class ShareTextArgs {
        lateinit var text: String
    }

    @InvokeArg
    class ShareFileArgs {
        lateinit var path: String
        lateinit var mime: String
    }

    /** The system share sheet on a text: a message, a link. */
    @Command
    fun shareText(invoke: Invoke) {
        val args = invoke.parseArgs(ShareTextArgs::class.java)
        Log.d(TAG, "shareText: ${args.text.length} chars")
        val send = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, args.text)
        openChooser(invoke, send)
    }

    /**
     * The system share sheet on a file in the cache's `share_out/`, the one cache directory the app's
     * FileProvider exposes (`res/xml/file_paths.xml`). The receiving app gets a READ grant on that
     * one `content://` URI, carried by the intent's ClipData so the chooser passes it on.
     */
    @Command
    fun shareFile(invoke: Invoke) {
        val args = invoke.parseArgs(ShareFileArgs::class.java)
        val uri = try {
            FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", File(args.path))
        } catch (e: IllegalArgumentException) {
            Log.e(TAG, "shareFile: the file is outside the FileProvider's paths: ${e.javaClass.simpleName}")
            invoke.reject("shareFile: the file is not shareable")
            return
        }
        // Not the URI: it ends with the member's attachment name.
        Log.d(TAG, "shareFile: ${args.mime}")
        val send = Intent(Intent.ACTION_SEND)
            .setType(args.mime)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = ClipData.newRawUri(null, uri)
        openChooser(invoke, send)
    }

    @InvokeArg
    class WriteDocumentArgs {
        lateinit var path: String
        lateinit var uri: String
    }

    /**
     * Copies the staged file at `path` into the document `uri` that the save dialog's
     * `ACTION_CREATE_DOCUMENT` just created, and answers the bytes written.
     *
     * THE STREAM IS THE PROVIDER'S, AND IT IS CLOSED HERE, AFTER THE COPY. The `plugin-fs` write
     * this replaces took the descriptor out of its `ParcelFileDescriptor` (`detachFd()`), which
     * tells the provider's close listener "closed" before the first byte: the Downloads provider
     * recorded the size then - 0 - and kept it. Mode `wt`, as the `plugin-fs` write it replaces
     * (`truncate: true`): since API 29 a bare `w` is not guaranteed to truncate, and a provider may
     * hand back an existing document, so an overwrite with `w` could keep stale trailing bytes.
     */
    @Command
    fun writeDocument(invoke: Invoke) {
        val args = invoke.parseArgs(WriteDocumentArgs::class.java)
        val source = File(args.path)
        // Not the URI: it ends with the file's name.
        Log.d(TAG, "writeDocument: ${source.length()} bytes")
        offMainThread {
            try {
                val uri = Uri.parse(args.uri)
                val resolver = activity.contentResolver
                val out = resolver.openOutputStream(uri, "wt")
                    ?: throw IllegalStateException("the provider gave no output stream")
                val written = out.use { stream ->
                    val copied = source.inputStream().use { it.copyTo(stream) }
                    // Flushed BEFORE the close, so the provider's close listener measures every byte.
                    stream.flush()
                    copied
                }
                // WHAT THE PROVIDER NOW STATES, asked after the close: a picker's `File` takes its
                // length from this column, so a document recorded shorter than it is reads back
                // short (or empty) when it is picked again - in Canari's own composer included.
                val recordedBytes = recordedSize(uri)
                // WHAT THE FILE HOLDS, asked of the document itself (an fstat of a read descriptor),
                // which no provider cache stands between: the column above is the provider's record,
                // updated by its close listener on its own thread, so asked this soon after the close
                // it may still be the 0 it was created with (Mi 9T, 2026-12-08). The pair tells a
                // lagging record from a short file.
                val onDiskBytes = onDiskSize(uri)
                // ONE FACT, ONE ACCUSING LINE: this is the origin and says it at debug; the page is the
                // layer that knows what the member saved and accuses once (`fileDownload.ts`).
                Log.d(TAG, "writeDocument: $written bytes written, stream closed, provider records $recordedBytes, file holds $onDiskBytes")
                val answer = JSObject().put("written", written)
                if (recordedBytes != null) answer.put("recorded", recordedBytes)
                if (onDiskBytes != null) answer.put("onDisk", onDiskBytes)
                invoke.resolve(answer)
            } catch (e: Exception) {
                Log.e(TAG, "writeDocument failed: ${e.javaClass.simpleName}")
                invoke.reject("writeDocument failed: ${e.message}")
            }
        }
    }

    @InvokeArg
    class SaveDownloadArgs {
        lateinit var path: String
        lateinit var name: String
        /** What the page knows of the type; read only when the extension says nothing. */
        var mime: String? = null
    }

    /**
     * Saves a staged file into the shared Downloads collection through `MediaStore.Downloads`, with
     * NO picker and NO permission (Android 10+): the app owns the row it inserts.
     *
     * WHY NOT THE SAVE DIALOG: it is another activity, and Android ends the process of an app that
     * holds a microphone or camera grant "only this time" the moment it leaves the foreground
     * (Mi 9T, 2026-12-13). Nothing in this path leaves the app. The row is inserted PENDING, written,
     * then published, and deleted again on any failure so a half file never lists. Below Android 10
     * (`minSdk` 28) there is no `MediaStore.Downloads`: the answer is `unsupported` and the page keeps
     * the save dialog, whose provider path is the one that already works there.
     *
     * Answers `{status: "saved", name, written}`; `name` is the one MediaStore kept (a second file of
     * the same name becomes `name (1).ext`), read back from the row.
     */
    @Command
    fun saveDownload(invoke: Invoke) {
        val args = invoke.parseArgs(SaveDownloadArgs::class.java)
        val source = File(args.path)
        Log.d(TAG, "saveDownload: ${source.length()} bytes (sdk ${Build.VERSION.SDK_INT})")
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            Log.d(TAG, "saveDownload: no MediaStore.Downloads below Android 10, the page keeps the dialog")
            invoke.resolve(JSObject().put("status", "unsupported"))
            return
        }
        offMainThread {
            val resolver = activity.contentResolver
            var uri: Uri? = null
            try {
                val wanted = DownloadFile.safeName(args.name)
                val mime = DownloadFile.mimeFor(wanted, args.mime)
                Log.d(TAG, "saveDownload: type $mime")
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, wanted)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                uri = resolver.insert(collection, values)
                    ?: throw IllegalStateException("MediaStore refused the row")
                val written = resolver.openOutputStream(uri, "wt")?.use { stream ->
                    val copied = source.inputStream().use { it.copyTo(stream) }
                    stream.flush()
                    copied
                } ?: throw IllegalStateException("the provider gave no output stream")
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                val kept = displayNameOf(uri) ?: wanted
                if (kept != wanted) Log.d(TAG, "saveDownload: name taken, MediaStore kept a free one")
                Log.d(TAG, "saveDownload: $written bytes published")
                invoke.resolve(
                    JSObject().put("status", "saved").put("name", kept).put("written", written).put("uri", uri.toString())
                )
            } catch (e: Throwable) {
                // A half-written row must not stay in Downloads as a broken file.
                uri?.let { row ->
                    try {
                        resolver.delete(row, null, null)
                    } catch (cleanup: Exception) {
                        Log.w(TAG, "saveDownload: the half-written row was not removed: ${cleanup.javaClass.simpleName}")
                    }
                }
                Log.e(TAG, "saveDownload failed: ${e.javaClass.simpleName}")
                invoke.reject("saveDownload failed: ${e.javaClass.simpleName}")
            }
        }
    }

    @InvokeArg
    class OpenDownloadArgs {
        lateinit var uri: String
    }

    /**
     * Opens a file this app saved into Downloads with the app that handles its type: the Open action
     * of the "saved into Downloads" notice. The row is ours, so read access is granted for it alone.
     * No handler installed is a rejection the page reports, never a silent nothing.
     */
    @Command
    fun openDownload(invoke: Invoke) {
        val args = invoke.parseArgs(OpenDownloadArgs::class.java)
        try {
            val row = Uri.parse(args.uri)
            // The type MediaStore recorded for the row (set from the file name when it was saved).
            val type = activity.contentResolver.getType(row) ?: "*/*"
            Log.i(TAG, "openDownload: $type")
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(row, type)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            Log.e(TAG, "openDownload failed: ${e.javaClass.simpleName}")
            invoke.reject("openDownload failed: ${e.javaClass.simpleName}")
        }
    }

    /** The name MediaStore kept for `uri` (`DISPLAY_NAME`), or null when it cannot be read (logged). */
    private fun displayNameOf(uri: Uri): String? = try {
        activity.contentResolver.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst() && !c.isNull(0)) c.getString(0) else null
        }
    } catch (e: Exception) {
        Log.w(TAG, "saveDownload: the kept name could not be read: ${e.javaClass.simpleName}")
        null
    }

    /**
     * The size the provider of `uri` states (`OpenableColumns.SIZE`), or null when it states none or
     * the query fails (logged): what a reader that trusts the provider - a picker - will take.
     */
    private fun recordedSize(uri: Uri): Long? = try {
        activity.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst() && !c.isNull(0)) c.getLong(0) else null
        }
    } catch (e: Exception) {
        Log.w(TAG, "writeDocument: the provider's size could not be read: ${e.javaClass.simpleName}")
        null
    }

    /**
     * The bytes the document of `uri` holds, from a read descriptor's own size (not the provider's
     * column), or null when it cannot be opened (logged).
     */
    private fun onDiskSize(uri: Uri): Long? = try {
        activity.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize.takeIf { n -> n >= 0 } }
    } catch (e: Exception) {
        Log.w(TAG, "writeDocument: the document's own size could not be read: ${e.javaClass.simpleName}")
        null
    }

    /** Opens the chooser on `send`; resolved once it is shown, whatever the member then picks. */
    private fun openChooser(invoke: Invoke, send: Intent) {
        activity.runOnUiThread {
            try {
                activity.startActivity(Intent.createChooser(send, null))
                invoke.resolve()
            } catch (e: Exception) {
                Log.e(TAG, "the share sheet did not open", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
                invoke.reject("the share sheet did not open: ${e.message}")
            }
        }
    }

    /** WHICH picture a target is drawn with (`ShortcutIcons.Avatar`): a kind and an id, no bytes. */
    @InvokeArg
    class ShareTargetAvatarArg {
        lateinit var kind: String
        lateinit var id: String
        /** True only when the page knows this user has a photo (`avatar-presence`). */
        var hasPhoto: Boolean = false
    }

    @InvokeArg
    class ShareTargetArg {
        lateinit var id: String
        lateinit var label: String
        lateinit var link: String
        /** Null when the page knows no picture: the initials are drawn. */
        var avatar: ShareTargetAvatarArg? = null
    }

    @InvokeArg
    class PublishShareTargetsArgs {
        lateinit var targets: Array<ShareTargetArg>
    }

    /**
     * Share suggestions (lot S5) are binder calls into the shortcut service: off the UI thread, and
     * on ONE thread, so a clear issued after a publish is applied after it.
     */
    private val shareTargetsThread = Executors.newSingleThreadExecutor()

    /** Replaces the conversations Android's share sheet suggests (`ShareTargets.publish`). */
    @Command
    fun publishShareTargets(invoke: Invoke) {
        val args = invoke.parseArgs(PublishShareTargetsArgs::class.java)
        Log.d(TAG, "publishShareTargets: ${args.targets.size} target(s)")
        // Proves the pictures ARRIVED (a Rust struct once dropped them silently): counts only, no names.
        val avatars = args.targets.mapNotNull { it.avatar }
        Log.d(TAG, "publishShareTargets: ${avatars.count { it.kind == ShortcutIcons.AVATAR_USER }} user avatar(s), ${avatars.count { it.kind == ShortcutIcons.AVATAR_MEDIA }} media avatar(s), ${avatars.count { it.hasPhoto }} known to have a photo")
        val targets = args.targets.map { ShareTargets.Target(it.id, it.label, it.link, it.avatar?.let { a -> ShortcutIcons.Avatar(a.kind, a.id, a.hasPhoto) }) }
        shareTargetsThread.execute {
            try {
                val published = ShareTargets.publish(activity, targets)
                invoke.resolve(JSObject().put("present", published.present).put("leftover", published.leftover))
            } catch (e: Exception) {
                Log.e(TAG, "publishShareTargets failed", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
                invoke.reject("publishShareTargets failed: ${e.message}")
            }
        }
    }

    @InvokeArg
    class PublishGroupPicturesArgs {
        lateinit var pictures: Map<String, String>
    }

    /**
     * Restates the public media id of every group's picture (`GroupPictures.replace`), for the
     * notifications' header circle. Independent of the share suggestions.
     */
    @Command
    fun publishGroupPictures(invoke: Invoke) {
        val args = invoke.parseArgs(PublishGroupPicturesArgs::class.java)
        Log.d(TAG, "publishGroupPictures: ${args.pictures.size} picture(s)")
        shareTargetsThread.execute {
            try {
                if (!GroupPictures.replace(activity, args.pictures)) {
                    invoke.reject("publishGroupPictures: not written")
                    return@execute
                }
                GroupPictures.prefetch(activity, args.pictures)
                invoke.resolve(JSObject().put("held", args.pictures.size))
            } catch (e: Exception) {
                Log.e(TAG, "publishGroupPictures failed", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
                invoke.reject("publishGroupPictures failed: ${e.message}")
            }
        }
    }

    /** Removes every conversation this app suggested to the share sheet (`ShareTargets.clear`). */
    @Command
    fun clearShareTargets(invoke: Invoke) {
        Log.d(TAG, "clearShareTargets")
        shareTargetsThread.execute {
            try {
                val removed = ShareTargets.clear(activity)
                invoke.resolve(JSObject().put("removed", removed))
            } catch (e: Exception) {
                Log.e(TAG, "clearShareTargets failed", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
                invoke.reject("clearShareTargets failed: ${e.message}")
            }
        }
    }

    /**
     * Removes every `chat_<group>` conversation shortcut the message notifications published
     * (`ConversationShortcuts.clear`) - at sign-out, so no conversation name or face of this
     * account stays with the system for the next one.
     */
    @Command
    fun clearConversationShortcuts(invoke: Invoke) {
        Log.d(TAG, "clearConversationShortcuts")
        shareTargetsThread.execute {
            try {
                val removed = ConversationShortcuts.clear(activity)
                invoke.resolve(JSObject().put("removed", removed))
            } catch (e: Exception) {
                Log.e(TAG, "clearConversationShortcuts failed", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
                invoke.reject("clearConversationShortcuts failed: ${e.message}")
            }
        }
    }

    /**
     * THE CAMERA PERMISSION, as the OS holds it. The WebView reports a camera the OS refused as
     * `NotReadableError`, the same name as a camera another app holds (Mi 9T, 2026-11-16), so the
     * page asks this fact at the throw instead of guessing. Asks nothing of the member.
     */
    @Command
    fun cameraPermission(invoke: Invoke) {
        val state = CameraPermissionAnswer.of(getPermissionState(CAMERA_ALIAS)?.toString())
        Log.d(TAG, "cameraPermission: $state")
        invoke.resolve(JSObject().put("state", state))
    }

    /** This app's page in the system settings, where a refused permission is given back. */
    @Command
    fun openAppSettings(invoke: Invoke) {
        Log.d(TAG, "openAppSettings")
        try {
            val intent = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", activity.packageName, null)
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            Log.e(TAG, "openAppSettings failed", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
            invoke.reject("openAppSettings failed: ${e.message}")
        }
    }
}
