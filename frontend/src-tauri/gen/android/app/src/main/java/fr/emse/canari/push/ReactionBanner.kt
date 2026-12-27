package fr.emse.canari.push

/**
 * A REACTION IS A LINE OF ITS CONVERSATION'S NOTIFICATION (owner, 2026-12-27: "Toujours dans la
 * conversation"), NOT A NOTIFICATION OF ITS OWN.
 *
 * Until then a reaction to one of this account's messages was posted on a channel of its own
 * (`canari_reactions_v3`) under its own id, so it could be silenced apart from the messages and a
 * message and a reaction of one conversation reached the shade as two notifications. The owner
 * traded the separate switch away: the reaction now joins the conversation's MessagingStyle banner
 * (same id, same bundle) as a line, and these are the three decisions that follow, as pure
 * functions the JVM suite pins.
 *
 * - [alertOf]: a reaction NEVER alerts. The conversation still alerts for its messages; a reaction
 *   alone updates the banner in place without a sound, or creates it silently.
 * - [postChannel]: it is posted on the channel the banner already holds (a mention banner stays a
 *   mention banner: a switch would cancel and re-post it), else the plain messages channel.
 * - [unreadIds]: it never makes an unread CONVERSATION. A banner whose lines are all reactions is
 *   not counted by the launcher badge, and is not part of the messages bundle ([carriesMessage]):
 *   a bundle summary built from a count of 0 would be cancelled, and a cancelled summary takes its
 *   children with it.
 *
 * Compiled by the JVM test project too, so nothing here may import Android - see [PushRecoveryLadder].
 */
object ReactionBanner {

    /** The extras key marking a line as a reaction (a boolean, written on the line when it is posted). */
    const val LINE_REACTION = "canari.line.reaction"

    /**
     * The alert mode of a post. A reaction is silent whatever the banner: an UPDATE of the
     * conversation's banner ([RepostAlert.Mode.ONLY_ONCE]), or a NEW silent post when none stands
     * ([RepostAlert.Mode.SILENT], which `setOnlyAlertOnce` cannot do for a first post). A message
     * keeps the mode its own rules decided ([normal]).
     */
    fun alertOf(reaction: Boolean, hasExistingPost: Boolean, normal: RepostAlert.Mode): RepostAlert.Mode = when {
        !reaction -> normal
        hasExistingPost -> RepostAlert.Mode.ONLY_ONCE
        else -> RepostAlert.Mode.SILENT
    }

    /** The channel a post goes out on: a reaction keeps the banner's own channel, else [plain]. */
    fun postChannel(reaction: Boolean, heldChannel: String?, plain: String): String =
        if (reaction && heldChannel != null) heldChannel else plain

    /**
     * Whether a banner carries anything but reactions. [reactionFlags] is one boolean per line, true
     * for a reaction. A banner that cannot be read as a MessagingStyle (no line at all) is NOT
     * reaction-only: it is counted, as it always was.
     */
    fun carriesMessage(reactionFlags: List<Boolean>): Boolean = reactionFlags.isEmpty() || reactionFlags.any { !it }

    /**
     * The history re-injected under a size bound: REACTION lines are dropped first (oldest first) so a
     * reaction never evicts an unread message line; only when no reaction is left to drop does the
     * oldest message line go. Order is kept.
     */
    fun <T> bounded(lines: List<T>, max: Int, isReaction: (T) -> Boolean): List<T> {
        var excess = lines.size - max
        if (excess <= 0) return lines
        val dropReactions = lines.filter(isReaction).take(excess).toHashSet()
        excess -= dropReactions.size
        val rest = lines.filterNot { it in dropReactions }
        return if (excess > 0) rest.drop(excess) else rest
    }

    /** One notification of the shade as the badge sees it. */
    data class Shown(val id: Int, val channel: String?, val reactionFlags: List<Boolean>)

    /**
     * The conversations the launcher badge counts: notifications on a conversation channel
     * ([conversationChannels]), not a reserved id ([reserved]), and carrying at least one line that
     * is not a reaction.
     */
    fun unreadIds(shade: List<Shown>, conversationChannels: Set<String>, reserved: Set<Int>): MutableSet<Int> =
        shade
            .filter { it.id !in reserved && it.channel in conversationChannels && carriesMessage(it.reactionFlags) }
            .mapTo(mutableSetOf()) { it.id }
}
