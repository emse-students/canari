package app.tauri.gallery

import android.content.Context
import android.util.Log
import org.json.JSONObject

/**
 * THE PICTURE OF EACH GROUP, as this device's page states it, for the notification path
 * (2026-12-15). A group message notification's header circle must show the GROUP, and a push
 * posted with the app closed has no way to ask the WebView which public media object is the
 * group's image: the page restates it here for EVERY group row it holds (`groupPicturesNative.ts`,
 * the picture twin of the group-names mirror), independent of the share suggestions (a top-5 list
 * the member may switch off).
 *
 * WHAT IS KEPT: group id -> public media id, the whole set replaced at each statement, so a group
 * left or whose picture was removed leaves it. An id of a PUBLIC media object, never a location nor
 * bytes; the picture itself is the app's file cache. Erased at sign-out with the conversation
 * shortcuts ([ConversationShortcuts.clear]): nothing of an account stays for the next one.
 */
object GroupPictures {
    private const val TAG = "GroupPictures"
    private const val PREFS = "canari_group_pictures"
    private const val KEY = "map"

    /** The file-name prefix of a decrypted group picture (`sealedgroup_<id>.jpg`), removed at sign-out. */
    private const val SEALED_PREFIX = "sealedgroup_"

    /**
     * Replaces the whole set with [pictures]. Returns whether it was written (said when not). The
     * decrypted copy of every picture the new set no longer names (replaced, removed, a group left)
     * is deleted with it: bytes in clear stay only while they are shown.
     */
    @Synchronized
    fun replace(context: Context, pictures: Map<String, String>): Boolean {
        val before = heldMediaIds(context)
        val json = JSONObject()
        for ((group, media) in pictures) if (group.isNotEmpty() && media.isNotEmpty()) json.put(group, media)
        val ok = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, json.toString()).commit()
        if (!ok) Log.e(TAG, "replace: the group pictures (${json.length()}) were not written")
        else {
            Log.d(TAG, "replace: ${json.length()} group picture(s) held")
            val kept = pictures.values.toSet()
            for (gone in before - kept) discardDecrypted(context, gone)
        }
        return ok
    }

    /** Every media id the stored set names; empty (said) when the store is unreadable. */
    private fun heldMediaIds(context: Context): Set<String> {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return emptySet()
        return try {
            val json = JSONObject(raw)
            json.keys().asSequence().map { json.optString(it, "") }.filter { it.isNotEmpty() }.toSet()
        } catch (e: Exception) {
            Log.w(TAG, "heldMediaIds: the stored set was unreadable (${e.javaClass.simpleName})")
            emptySet()
        }
    }

    /** Deletes the decrypted copy of [mediaId], through the app's icon source. */
    private fun discardDecrypted(context: Context, mediaId: String) {
        val icons = ShortcutIcons.requireSource("groupPicturesDiscard") ?: return
        Log.d(TAG, "discardDecrypted: a group picture left the set, its decrypted copy is deleted")
        icons.discardSealed(context, ShortcutIcons.Avatar(ShortcutIcons.AVATAR_MEDIA, mediaId))
    }

    /**
     * Adds ONE group's picture to the set, keeping every other entry - for the background join, which
     * learns a single group's picture from the server and has no statement of the whole set to
     * replace it with (the page restates the whole set when it runs, and that replaces this). Returns
     * whether it was written (said when not).
     */
    @Synchronized
    fun put(context: Context, groupId: String, mediaId: String): Boolean {
        if (groupId.isEmpty() || mediaId.isEmpty()) return false
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
        val merged = HashMap<String, String>()
        try {
            if (raw != null) {
                val json = JSONObject(raw)
                for (key in json.keys()) merged[key] = json.optString(key, "")
            }
        } catch (e: Exception) {
            // An unreadable set is replaced by this one entry rather than kept unreadable: the page's
            // next statement restores the rest.
            Log.w(TAG, "put: the stored set was unreadable (${e.javaClass.simpleName}) - starting from this entry")
            merged.clear()
        }
        merged[groupId] = mediaId
        return replace(context, merged)
    }

    /**
     * The public media id stated for [groupId], or null when none is. THROWS when the store is
     * unreadable, so the caller says it (`ConversationShortcutIcon.groupPicture`).
     */
    fun mediaIdOf(context: Context, groupId: String): String? {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return null
        return JSONObject(raw).optString(groupId, "").takeIf { it.isNotEmpty() }
    }

    /** Runs the picture fetches a statement must not wait for - one at a time, in order. */
    private val fetchThread = java.util.concurrent.Executors.newSingleThreadExecutor()

    /** Media ids queued or being fetched, so a restated set never queues the same picture twice. */
    private val inFlight = java.util.Collections.synchronizedSet(HashSet<String>())

    /**
     * Fetches into the file cache each stated picture the cache does not hold, so the NEXT push for
     * that group finds it (the push path itself never waits on the network). Runs on [fetchThread],
     * never on the statement's own answer; a failed fetch is the app's to log and the group keeps
     * its initials until the next statement.
     */
    fun prefetch(context: Context, pictures: Map<String, String>) {
        val icons = ShortcutIcons.requireSource("groupPictures") ?: return
        val missing = pictures.values.toSet().filter {
            icons.cached(context, ShortcutIcons.Avatar(ShortcutIcons.AVATAR_MEDIA, it)) is ShortcutIcons.Cached.Miss
        }.filter { inFlight.add(it) }
        if (missing.isEmpty()) {
            Log.d(TAG, "prefetch: nothing new to fetch (cached or already queued)")
            return
        }
        Log.d(TAG, "prefetch: ${missing.size} group picture(s) to fetch")
        fetchThread.execute {
            var done = 0
            for (media in missing) {
                try {
                    if (icons.fetch(context, ShortcutIcons.Avatar(ShortcutIcons.AVATAR_MEDIA, media)) != null) done++
                } catch (e: Exception) {
                    Log.w(TAG, "prefetch: a group picture was not fetched: ${e.javaClass.simpleName}")
                } finally {
                    inFlight.remove(media)
                }
            }
            Log.i(TAG, "prefetch: $done of ${missing.size} group picture(s) cached")
        }
    }

    /**
     * Keeps the DECRYPTED picture of an encrypted group in the icon cache, under [mediaId], where
     * [ShortcutIcons.Source.cached] finds it exactly as a fetched public picture (owner, 2026-12-30:
     * the page holds the key, the push path never does). Returns whether it was kept (said when not).
     */
    fun store(context: Context, mediaId: String, bytes: ByteArray): Boolean {
        if (mediaId.isEmpty() || bytes.isEmpty()) {
            Log.w(TAG, "store: refused an empty picture or id (${bytes.size} bytes)")
            return false
        }
        val icons = ShortcutIcons.requireSource("groupPicturesStore") ?: return false
        val kept = icons.store(context, ShortcutIcons.Avatar(ShortcutIcons.AVATAR_MEDIA, mediaId), bytes)
        Log.d(TAG, "store: ${bytes.size} bytes, kept=$kept")
        return kept
    }

    /**
     * Forgets every group picture - at sign-out - and deletes every decrypted copy on disk: the
     * account's pictures in clear never outlive its session. (Rust's sign-out removes the same files
     * by their prefix too, from `<data dir>/files` = [Context.getFilesDir], for a sign-out this
     * process never ran: `push_registration.rs`.)
     */
    @Synchronized
    fun clear(context: Context) {
        for (media in heldMediaIds(context)) discardDecrypted(context, media)
        val ok = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().commit()
        if (!ok) Log.e(TAG, "clear: the group pictures were not erased")
        val orphans = context.filesDir.listFiles { f -> f.name.startsWith(SEALED_PREFIX) }
        orphans?.forEach { if (!it.delete()) Log.w(TAG, "clear: a decrypted group picture was not deleted") }
    }
}
