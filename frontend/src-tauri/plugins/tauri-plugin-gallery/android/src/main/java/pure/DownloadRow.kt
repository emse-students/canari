package app.tauri.gallery

/**
 * Which addresses `openDownload` may open - pure, so a JVM test pins it (`DownloadRowTest`; no
 * Android import allowed in this directory).
 *
 * The Open action of the "saved into Downloads" notice belongs to rows THIS app inserted into
 * `MediaStore.Downloads`. Anything else (another app's row, a document, a file path, a link) is
 * refused: a command that opens whatever address the page hands it is a way to launch a viewer on an
 * arbitrary content URI. The shape is checked here and in Rust; that the row is OURS is read from the
 * row itself (`OWNER_PACKAGE_NAME`) in `GalleryPlugin.openDownload`.
 */
object DownloadRow {
    /** The volumes MediaStore names its Downloads collection under. */
    private val VOLUMES = setOf("external_primary", "external")

    /** Whether `uri` is `content://media/<volume>/downloads/<numeric id>`, nothing more. */
    fun isDownloadsRowShape(uri: String): Boolean {
        val rest = uri.removePrefix("content://media/")
        if (rest == uri || uri.length > 256 || uri.any { it.isISOControl() }) return false
        val parts = rest.split('/')
        if (parts.size != 3) return false
        return parts[0] in VOLUMES && parts[1] == "downloads" &&
            parts[2].isNotEmpty() && parts[2].length <= 19 && parts[2].all { it in '0'..'9' }
    }
}
