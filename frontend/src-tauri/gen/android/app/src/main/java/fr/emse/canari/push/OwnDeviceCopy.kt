package fr.emse.canari.push

/**
 * WHETHER A SILENT PUSH IS THIS ACCOUNT'S OWN MESSAGE, WRITTEN ON ANOTHER DEVICE, AND OWES THE
 * FCM CACHE A ROW (chat catch-up, 2026-12-24).
 *
 * The server sends a member's copy of their own message to their other devices SILENT
 * (`recipientId === senderId`), and the service returned on `silent` before `writeFcmCache`: unlike
 * every other message of the conversation, the member's OWN messages never reached the cache, so
 * after hours in the background the app showed everybody else's newest messages at once (pre-injected
 * from the cache) and the member's own only when the whole drain closed - about 38 s on a 875-frame
 * return (owner's Android log, 1.12.2).
 *
 * THE ROW IS CACHED, NEVER ANNOUNCED. The cache consumer builds an own row (`senderId` is the
 * account), which never counts unread, and no banner is drawn: the silent return after the write is
 * unchanged. The row is a preview, replaced by the real envelope when the drain reaches the frame
 * (`shouldUpgradeMessage`), like every other pre-injected row.
 *
 * ONLY A MESSAGE ROW: a silent reaction, receipt, system event, call signal or key material is not a
 * bubble, and the consumer would draw it as one. Allow-listed by [ROW_TYPES] rather than denied by
 * what is known today, so a type added later is silent here until someone decides it is a row.
 * Others' silent messages (a muted conversation, a disabled category) are NOT cached by this rule:
 * what the member silenced stays out of their unread badge until the drain reads it.
 *
 * Compiled by the JVM test project too, so nothing here may import Android.
 */
object OwnDeviceCopy {

    /** The `type`s of a decrypted frame that are a message bubble. */
    val ROW_TYPES: Set<String> = setOf("text", "reply", "media", "poll")

    /**
     * Whether the decrypted silent frame is this account's own message to cache.
     *
     * @param silent the push's own flag
     * @param senderId the sender the push (and MLS) vouched for
     * @param myUserId this device's account, null when the push context is unreadable
     * @param type the decrypted frame's type
     * @param messageId the decrypted frame's id; an empty one cannot be a cache key
     */
    fun cachesRow(silent: Boolean, senderId: String, myUserId: String?, type: String?, messageId: String?): Boolean =
        silent &&
            !myUserId.isNullOrEmpty() &&
            senderId.equals(myUserId, ignoreCase = true) &&
            type in ROW_TYPES &&
            !messageId.isNullOrEmpty()
}
