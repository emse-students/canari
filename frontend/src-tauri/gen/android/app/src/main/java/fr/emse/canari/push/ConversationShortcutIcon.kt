package fr.emse.canari.push

/**
 * WHICH PICTURE A CONVERSATION SHORTCUT CARRIES (2026-12-15).
 *
 * On API 30+ the long-lived shortcut's icon is the notification's HEADER circle: the conversation's
 * identity. The message line keeps the sender's own face (the MessagingStyle Person), so the two
 * must never be the same fact. A group's shortcut used to be handed the SENDER's face, and since it
 * is re-published on every post the last speaker's photo became the group's picture (owner, 2026-12-15).
 *
 * A direct message is the one case where the peer's face IS the conversation's. A group takes its
 * own picture when the device already holds it, else a placeholder drawn from its title - never the
 * sender. Generic over the bitmap type so the JVM tests need no Android class.
 *
 * Compiled by the JVM test project too, so nothing here may import Android.
 */
object ConversationShortcutIcon {
    /**
     * @param sender the sender's face (a photo or initials), the right icon for a direct message only.
     * @param groupPicture the group's own picture when the local cache holds it, else null.
     * @param groupPlaceholder the deterministic placeholder (initials of the group title), drawn
     *        only when [groupPicture] is absent.
     */
    fun <T> choose(isGroup: Boolean, sender: T, groupPicture: T?, groupPlaceholder: () -> T): T =
        if (!isGroup) sender else groupPicture ?: groupPlaceholder()
}
