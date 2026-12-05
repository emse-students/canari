package fr.emse.canari.share

/**
 * The rules a share INTO Canari is copied under, kept apart from `IncomingShare` so the JVM suite
 * (`android-tests`) pins them. No Android import: that suite compiles this package.
 */
object ShareRules {
    /** At most this many files are kept from one share; the rest are counted as refused. */
    const val MAX_FILES = 10

    /**
     * Per-file ceiling ON DISK. Above the server's own, because a video is re-encoded on the phone
     * before upload, so its shared size is not its sent size; bounded, because the page reads a kept
     * video WHOLE into memory when it stages it, exactly as a picked one is read.
     *
     * Every other type is held to the composer's own ceiling - the SERVER's number, asked at run
     * time, which this side cannot know - by the page, BEFORE it reads the copy: the manifest
     * carries each copy's size, and `readSharedFiles` deletes one over that ceiling unread.
     */
    const val MAX_FILE_BYTES = 200L * 1024 * 1024

    /** Ceiling for the whole share, for the same reason: everything kept is read at staging. */
    const val MAX_TOTAL_BYTES = 300L * 1024 * 1024

    /**
     * Per-file ceiling for a pick of the WebView's file chooser (`PickedFiles`), or null for none.
     *
     * A VIDEO HAS NONE: the composer never reads a picked video whole - its encoder reads the source
     * by ranges and stages its own output, held to the server's ceiling by its byte budget - so a
     * camera clip of any length was always sendable from the composer, and a ceiling here would
     * refuse it as unreadable. What bounds its copy is the disk: a copy that runs out of room fails
     * and the pick is refused, said. Every other type keeps [MAX_FILE_BYTES]: the page reads it whole
     * at the pick, and the server's own ceiling is below it.
     */
    fun pickCeiling(mime: String): Long? = if (mime.startsWith("video/")) null else MAX_FILE_BYTES

    /**
     * How many bytes the next file may take, given what the share has already kept: the smaller of
     * the per-file ceiling and what is left of the total. Zero or less means it is refused unread.
     */
    fun nextFileCeiling(keptSoFar: Long): Long = minOf(MAX_FILE_BYTES, MAX_TOTAL_BYTES - keptSoFar)

    /**
     * Whether a shared `content://` authority is one of THIS app's own providers.
     *
     * A sender may name any URI, including one of ours - our FileProvider exposes parts of our
     * cache, where decrypted media is staged. Reading it back would copy our own private file into
     * a share on the sender's say-so (a confused deputy), so our own authorities are refused: the
     * package name itself, or anything under it (`<package>.fileprovider`).
     */
    fun isOwnAuthority(authority: String?, packageName: String): Boolean {
        if (authority.isNullOrEmpty()) return true
        // Case-folded: an authority spelled in capitals is still ours to refuse, never a way round.
        val own = packageName.lowercase()
        return authority.lowercase().split(';').any { it == own || it.startsWith("$own.") }
    }

    /**
     * The FileProvider root `share_out` names in `res/xml/file_paths.xml`: the ONE directory Canari
     * shares out of (tauri-plugin-gallery's `share_staged`), each share under its own
     * `<token>/` directory. Pinned equal to the XML and to `SHARE_OUT_DIR` by
     * `androidShareManifest.test.ts`.
     */
    const val SHARE_OUT_ROOT = "share_out"

    /**
     * The file in the app cache ROOT (outside every FileProvider path) holding the token of the one
     * share Canari is making - written by `share_staged` (`SHARE_OUT_TOKEN_FILE` in the gallery
     * plugin, pinned equal by the same test), consumed by the intake that takes the share back.
     */
    const val SHARE_OUT_TOKEN_FILE = "share_out.token"

    /** A share token as `share_staged` mints it: 32 lowercase hex characters, nothing else. */
    fun isShareOutToken(token: String?): Boolean =
        token != null && token.length == 32 && token.all { it in '0'..'9' || it in 'a'..'f' }

    /**
     * The decoded path segments of an ENCODED URI path, the way `android.net.Uri.getPathSegments`
     * makes them (split on `/`, empty segments dropped, each percent-decoded as UTF-8) - so the rule
     * below is tested on what the intake passes (`uri.encodedPath`), on the JVM. Null when a
     * percent escape is malformed.
     */
    fun pathSegmentsOf(encodedPath: String?): List<String>? {
        if (encodedPath == null) return emptyList()
        return encodedPath.split('/').filter { it.isNotEmpty() }.map { percentDecode(it) ?: return null }
    }

    private fun percentDecode(segment: String): String? {
        val bytes = java.io.ByteArrayOutputStream()
        var i = 0
        while (i < segment.length) {
            val c = segment[i]
            if (c == '%') {
                if (i + 2 >= segment.length) return null
                val hi = Character.digit(segment[i + 1], 16)
                val lo = Character.digit(segment[i + 2], 16)
                if (hi < 0 || lo < 0) return null
                bytes.write(hi * 16 + lo)
                i += 3
            } else {
                bytes.write(c.toString().toByteArray(Charsets.UTF_8))
                i++
            }
        }
        return bytes.toString(Charsets.UTF_8.name())
    }

    /**
     * The token of an own-authority URI shaped as a file Canari itself shared OUT - exactly
     * `content://<package>.fileprovider/share_out/<token>/<name>`, one plain name - or null.
     *
     * The SHAPE is not the permission: any app can send Canari such a URI, and Canari, owning the
     * provider, needs no grant to read it. What makes it the member's own round trip is the token
     * matching the one `share_staged` recorded ([takesBack]), consumed on use.
     */
    fun sharedOutToken(authority: String?, encodedPath: String?, packageName: String): String? {
        if (authority != "$packageName.fileprovider") return null
        val segments = pathSegmentsOf(encodedPath) ?: return null
        if (segments.size != 3 || segments[0] != SHARE_OUT_ROOT) return null
        val token = segments[1]
        val name = segments[2]
        if (!isShareOutToken(token)) return null
        if (name.isEmpty() || name == "." || name == "..") return null
        if (name.any { it == '/' || it == '\\' || Character.isISOControl(it) }) return null
        return token
    }

    /**
     * Empties what the last share out left under the app cache root [cacheDir]: the token record,
     * the `.tmp` an interrupted write may have left, and every `share_out/<token>/` directory.
     * Answers how many entries could not be removed (names are the member's attachment names, so
     * the caller logs the count alone).
     *
     * Android's LAUNCH sweep of `share_out/` lives here, not in the gallery plugin's `sweep_staged`:
     * that one runs on tao's `main` thread, unordered against the capture a cold start BY a share
     * intent begins, and could revoke the very share being taken back. `IncomingShare.sweepSharedOutOnce`
     * calls this at the process's FIRST `onResume` (after both share doors, `onCreate` and
     * `onNewIntent`), and skips it when a capture began in that process ([SharedOutGate]).
     */
    fun emptySharedOut(cacheDir: java.io.File): Int {
        var kept = 0
        for (name in listOf(SHARE_OUT_TOKEN_FILE, "$SHARE_OUT_TOKEN_FILE.tmp")) {
            val file = java.io.File(cacheDir, name)
            if (file.exists() && !file.delete()) kept++
        }
        for (entry in java.io.File(cacheDir, SHARE_OUT_ROOT).listFiles().orEmpty()) {
            if (!entry.deleteRecursively()) kept++
        }
        return kept
    }

    /**
     * Whether the token a URI presents is the one the current share recorded. A missing or
     * malformed record takes nothing back. The caller deletes the record on a match, so a token is
     * never taken twice, and leaves it on a mismatch, so a forged URI cannot revoke the member's own.
     */
    fun takesBack(presented: String, recorded: String?): Boolean =
        isShareOutToken(recorded) &&
            java.security.MessageDigest.isEqual(
                recorded!!.toByteArray(Charsets.US_ASCII),
                presented.toByteArray(Charsets.US_ASCII),
            )

    /**
     * Whether `uri` falls under a grant this app HOLDS (a persisted URI permission): the sender would
     * otherwise read, through us, a document the member gave to Canari and not to it. Compared as
     * strings, a granted tree covering everything beneath it.
     */
    fun coveredByHeldGrant(uri: String, heldGrants: List<String>): Boolean =
        heldGrants.any { granted -> uri == granted || uri.startsWith("$granted/") || uri.startsWith("$granted%2F") }
}
