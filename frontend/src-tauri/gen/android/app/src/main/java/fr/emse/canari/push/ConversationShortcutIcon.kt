package fr.emse.canari.push

/**
 * WHICH PICTURE AND WHICH PERSON A CONVERSATION SHORTCUT CARRIES (2026-12-15).
 *
 * On API 30+ the long-lived shortcut's icon is the notification's HEADER circle: the conversation's
 * identity. The message line keeps the sender's own face (the MessagingStyle Person), so the two
 * must never be the same fact. A group's shortcut used to be handed the SENDER's face and the
 * sender as its Person, and since it is re-published on every post the last speaker became the
 * group's picture (owner, 2026-12-15).
 *
 * A direct message is the one case where the peer's face IS the conversation's. A group takes its
 * own picture when the device already holds it, else a placeholder drawn from its title - never the
 * sender - and has no single Person. [plan] is the ONE place that decision is made, and
 * `CanariFirebaseMessagingService` hands the shortcut nothing but what it returns.
 *
 * Generic over the bitmap and person types so the JVM tests need no Android class.
 * Compiled by the JVM test project too, so nothing here may import Android.
 */
object ConversationShortcutIcon {
    /** What the shortcut is published with. */
    class Plan<I, P>(val icon: I, val person: P?)

    /**
     * @param sender the sender's face (a photo or initials): the right icon for a direct message only.
     * @param senderPerson the sender's MessagingStyle Person: the shortcut's person for a direct message only.
     * @param groupPicture the group's own picture when the local cache holds it, else null; asked
     *        only for a group.
     * @param groupPlaceholder the deterministic placeholder (initials of the group title), drawn
     *        only when [groupPicture] answers null.
     */
    fun <I, P> plan(
        isGroup: Boolean,
        sender: I,
        senderPerson: P,
        groupPicture: () -> I?,
        groupPlaceholder: () -> I,
    ): Plan<I, P> =
        if (!isGroup) Plan(sender, senderPerson) else Plan(groupPicture() ?: groupPlaceholder(), null)

    /**
     * The group's picture from what the page stated and the local cache: null when the page stated
     * none (the placeholder is drawn), and null - said through [onUnreadable] - when the statement
     * or the cache could not be read. No network: [cached] answers from files only.
     */
    fun <I> groupPicture(
        statedMediaId: () -> String?,
        cached: (String) -> I?,
        onUnreadable: (Exception) -> Unit,
    ): I? = try {
        statedMediaId()?.let { cached(it) }
    } catch (e: Exception) {
        onUnreadable(e)
        null
    }
}
