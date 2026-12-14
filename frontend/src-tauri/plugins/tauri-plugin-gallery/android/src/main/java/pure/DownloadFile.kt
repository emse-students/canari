package app.tauri.gallery

/**
 * The name and the MIME type a saved download is given in the shared Downloads collection - pure,
 * so a JVM test can pin it (`DownloadFileTest`; no Android import allowed in this directory).
 *
 * WHY THE EXTENSION DECIDES THE TYPE: MediaStore reconciles a row's MIME type with its name's
 * extension and may rewrite the name when they disagree (`a.png` stored as `image/jpeg` becomes
 * `a.png.jpg`). The page's blob type is empty for most decrypted files, so the extension is the one
 * fact that is always there; the page's hint is only read when the extension says nothing.
 *
 * A name collision is NOT resolved here: MediaStore gives a second `a.jpg` the next free name
 * (`a (1).jpg`) itself, and the name it chose is read back and shown to the member.
 */
object DownloadFile {
    const val FALLBACK_NAME = "download"
    const val FALLBACK_MIME = "application/octet-stream"

    /** Longest name kept, extension included: far under the 255 bytes a file name may take. */
    const val MAX_NAME_CHARS = 120

    private val FORBIDDEN = Regex("[\\u0000-\\u001f\\u007f:*?\"<>|]")

    private val MIME_BY_EXTENSION = mapOf(
        "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "png" to "image/png", "webp" to "image/webp",
        "gif" to "image/gif", "heic" to "image/heic", "heif" to "image/heif", "avif" to "image/avif",
        "mp4" to "video/mp4", "m4v" to "video/mp4", "mov" to "video/quicktime", "webm" to "video/webm",
        "mkv" to "video/x-matroska", "mp3" to "audio/mpeg", "m4a" to "audio/mp4", "aac" to "audio/aac",
        "ogg" to "audio/ogg", "oga" to "audio/ogg", "opus" to "audio/opus", "wav" to "audio/wav",
        "pdf" to "application/pdf", "txt" to "text/plain", "csv" to "text/csv", "ics" to "text/calendar",
        "json" to "application/json", "zip" to "application/zip",
        "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    )

    /**
     * [name] as a plain file name: only its last path segment, no control or reserved character, no
     * leading dot (a hidden file), at most [MAX_NAME_CHARS] with the extension kept, and
     * [FALLBACK_NAME] when nothing is left.
     */
    fun safeName(name: String): String {
        val last = name.substringAfterLast('/').substringAfterLast('\\')
        val cleaned = last.replace(FORBIDDEN, "_").trim().trimStart('.').trim()
        if (cleaned.isEmpty()) return FALLBACK_NAME
        if (cleaned.length <= MAX_NAME_CHARS) return cleaned
        val dot = cleaned.lastIndexOf('.')
        val extension = if (dot > 0 && cleaned.length - dot <= 16) cleaned.substring(dot) else ""
        return cleaned.substring(0, MAX_NAME_CHARS - extension.length) + extension
    }

    /**
     * The MIME type of a file called [name]: by its extension; else [hint] when it is a well-formed
     * type other than the generic one; else [FALLBACK_MIME].
     */
    fun mimeFor(name: String, hint: String?): String {
        val dot = name.lastIndexOf('.')
        val extension = if (dot >= 0) name.substring(dot + 1).lowercase() else ""
        MIME_BY_EXTENSION[extension]?.let { return it }
        val candidate = hint?.trim()?.lowercase().orEmpty()
        val wellFormed = Regex("[a-z0-9.+-]+/[a-z0-9.+-]+").matches(candidate)
        return if (wellFormed && candidate != FALLBACK_MIME) candidate else FALLBACK_MIME
    }
}
