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
        return authority.split(';').any { it == packageName || it.startsWith("$packageName.") }
    }

    /**
     * The FileProvider root `share_out` names in `res/xml/file_paths.xml`: the ONE directory Canari
     * shares out of (tauri-plugin-gallery's `share_staged`), holding at most the one file the member
     * just chose to share. Pinned equal to the XML by `androidShareManifest.test.ts`.
     */
    const val SHARE_OUT_ROOT = "share_out"

    /**
     * Whether an own-authority URI is the file Canari itself just shared OUT - the member's
     * "Partager" on a message, sent back into Canari through the system sheet - and so the one own
     * URI the capture may read: an ALLOWLIST of exactly `content://<package>.fileprovider/share_out/<name>`,
     * one plain name, nothing that could climb out of that root.
     *
     * Not a confused deputy: what sits there is a copy the member already handed to the system
     * sheet, which any app the member picked may read, and Canari only stages it in a composer -
     * the member still sends it. Every other own URI (the cache, the picker's inbox) stays refused
     * by [isOwnAuthority].
     */
    fun isOwnSharedOutFile(authority: String?, pathSegments: List<String>, packageName: String): Boolean {
        if (authority != "$packageName.fileprovider") return false
        if (pathSegments.size != 2 || pathSegments[0] != SHARE_OUT_ROOT) return false
        val name = pathSegments[1]
        return name.isNotEmpty() && name != "." && name != ".." && !name.contains('/') && !name.contains('\\')
    }

    /**
     * Whether `uri` falls under a grant this app HOLDS (a persisted URI permission): the sender would
     * otherwise read, through us, a document the member gave to Canari and not to it. Compared as
     * strings, a granted tree covering everything beneath it.
     */
    fun coveredByHeldGrant(uri: String, heldGrants: List<String>): Boolean =
        heldGrants.any { granted -> uri == granted || uri.startsWith("$granted/") || uri.startsWith("$granted%2F") }
}
