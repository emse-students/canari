package app.tauri.gallery

/**
 * A conversation shortcut is published FOR the account that was signed in when the message arrived,
 * and the sign-out erases every shortcut of that account (`ConversationShortcuts.clear`). A message
 * being handled while the user signs out could publish ONE shortcut after the erase, and the next
 * account would see it in the share sheet until its own sign-out.
 *
 * The publish therefore reads the signed-in account BEFORE and AFTER the platform took the shortcut,
 * under the same lock the erase takes: a shortcut whose account is gone (or changed) by then is
 * withdrawn at once. No clock: the two reads bracket the one step that could be overtaken.
 *
 * Pure, so a JVM test can interleave a sign-out inside the publish (`ShortcutPublishGuardTest`; no
 * Android import allowed here). The caller logs from the returned outcome.
 */
object ShortcutPublishGuard {
    enum class Outcome {
        /** The account was signed in before and after: the shortcut stands. */
        PUBLISHED,

        /** Nobody was signed in before the publish: nothing was published. */
        REFUSED_SIGNED_OUT,

        /** The platform refused the shortcut itself. */
        REFUSED_BY_PLATFORM,

        /** The account changed or signed out during the publish: the shortcut was withdrawn. */
        WITHDRAWN,

        /** The account changed during the publish and the withdrawal failed: the caller must say so. */
        WITHDRAWAL_FAILED,
    }

    /**
     * @param owner the signed-in account's id, or null when nobody is signed in; read twice.
     * @param publish takes the shortcut; true when the platform did.
     * @param withdraw removes what [publish] took; true when it did.
     */
    fun publish(owner: () -> String?, publish: () -> Boolean, withdraw: () -> Boolean): Outcome {
        val before = owner() ?: return Outcome.REFUSED_SIGNED_OUT
        if (!publish()) return Outcome.REFUSED_BY_PLATFORM
        if (owner() == before) return Outcome.PUBLISHED
        return if (withdraw()) Outcome.WITHDRAWN else Outcome.WITHDRAWAL_FAILED
    }
}
