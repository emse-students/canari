package app.tauri.gallery

/**
 * WHAT A DOCUMENT WEIGHS, from the two answers a provider can give, so [PendingSave] never deletes a
 * document that holds data. A cloud provider may report 0 through the file descriptor for a document
 * that is not empty (it has not downloaded it), so a 0 counts ONLY when the provider's own size column
 * says 0 too; any disagreement or silence is "unknown", and unknown is never deleted.
 */
object DocumentSize {
    /**
     * `own` is the file descriptor's size (null when it could not be read), `recorded` is
     * `OpenableColumns.SIZE` (null when absent). Returns the size to trust, or null when unknown.
     */
    fun resolve(own: Long?, recorded: Long?): Long? {
        if (own != null && own > 0) return own
        if (recorded != null && recorded > 0) return recorded
        // Neither says "not empty": an empty document needs both to agree.
        return if (own == 0L && recorded == 0L) 0L else null
    }
}
