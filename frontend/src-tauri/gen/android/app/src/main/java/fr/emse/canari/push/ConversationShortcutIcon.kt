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
    /**
     * WHICH PICTURE A POST CARRIED, as the recorded `[PUSH_SHOW]` line states it (`icon=<token>`): the
     * in-app log could not say which icon a banner got, only a `Log.d` in logcat did, so a group
     * drawn with initials where a picture was expected (2026-12-24) could not be told from a missing
     * picture. [LARGE_ICON] is a post with no shortcut (a salon, a reaction, a refused shortcut): the
     * sender's face or initials in the large-icon slot, which this plan does not decide.
     */
    enum class Source(val token: String) {
        GROUP_PICTURE("group-picture"),
        INITIALS("initials"),
        SENDER_FACE("sender-face"),
        LARGE_ICON("large-icon"),
    }

    /** What the shortcut is published with, and which [Source] its picture came from. */
    class Plan<I, P>(val icon: I, val person: P?, val source: Source)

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
    ): Plan<I, P> {
        if (!isGroup) return Plan(sender, senderPerson, Source.SENDER_FACE)
        val picture = groupPicture()
        return if (picture != null) Plan(picture, null, Source.GROUP_PICTURE)
        else Plan(groupPlaceholder(), null, Source.INITIALS)
    }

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
