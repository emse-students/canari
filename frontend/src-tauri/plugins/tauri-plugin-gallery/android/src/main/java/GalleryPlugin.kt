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
import android.os.Process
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
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import java.util.concurrent.Executors

private const val TAG = "GalleryPlugin"
private const val ALBUM = "Canari"
private const val STORAGE_ALIAS = "storage"
private const val CAMERA_ALIAS = "camera"

/** The permissions whose one-time grant ends the process at the save dialog, by the name the page reads. */
private val ONE_TIME_WATCHED = mapOf(
    "camera" to Manifest.permission.CAMERA,
    "microphone" to Manifest.permission.RECORD_AUDIO
)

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

    /**
     * WHICH MICROPHONE OR CAMERA GRANT IS A ONE-TIME ONE. A permission granted "only this time" is
     * revoked, and the process ended, when the app leaves the foreground - which the system save
     * dialog makes it do (Mi 9T, 2026-11-30). The page asks this BEFORE it opens that dialog. The fact
     * is the grant's own `FLAG_PERMISSION_ONE_TIME` bit (`OneTimeGrant`); the flag word is a system
     * API (`PackageManager.getPermissionFlags`), so a platform that refuses it answers `unreadable`
     * for that permission, logged here and again by the page, never a silent "clean". Asks nothing.
     */
    @Command
    fun oneTimePermissions(invoke: Invoke) {
        Log.d(TAG, "oneTimePermissions")
        val verdicts = ONE_TIME_WATCHED.mapValues { (_, permission) ->
            val granted = ContextCompat.checkSelfPermission(activity, permission) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED
            OneTimeGrant.verdict(granted, if (granted) permissionFlags(permission) else null)
        }
        val held = OneTimeGrant.heldOneTime(verdicts)
        val unreadable = OneTimeGrant.unreadable(verdicts)
        Log.d(TAG, "oneTimePermissions: held=${held.size} unreadable=${unreadable.size}")
        invoke.resolve(
            JSObject()
                .put("held", org.json.JSONArray(held))
                .put("unreadable", org.json.JSONArray(unreadable))
        )
    }

    /**
     * This app's flag word for [permission], or null when the platform refuses it (the call is a
     * system API: a refusal is a `SecurityException` or a missing method, logged at warn level).
     */
    private fun permissionFlags(permission: String): Int? =
        try {
            val method = activity.packageManager.javaClass.getMethod(
                "getPermissionFlags",
                String::class.java,
                String::class.java,
                android.os.UserHandle::class.java
            )
            method.invoke(
                activity.packageManager,
                permission,
                activity.packageName,
                Process.myUserHandle()
            ) as Int
        } catch (e: Exception) {
            Log.w(TAG, "permission flags of $permission not readable", e) // log-safe: reflection failure on a system call; no user input
            null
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
