package fr.emse.canari.push

/**
 * WHICH LINES OF A CONVERSATION NOTIFICATION A NEW POST REPLACES, AND WHERE IT GOES, as pure functions.
 *
 * A generic "Nouveau message" line is not a message the reader should keep beside the real one: it
 * is the same message written twice. A post that knows which line it stands for names that line's
 * instant - the one `showMessageNotification` handed back when it posted it - and the line is
 * dropped from the history re-injected under the new one. The match is an IDENTITY, never a guess
 * about the text. Three callers name such instants: the WebView's real post for a push refused for
 * good ([GenericBannerLedger]), the salon banner redrawn once its seed landed, and the replay of a
 * frame held for the network ([HeldFrames]). Only the replay takes the replaced line's PLACE
 * ([insertionIndex]): it runs once the network is back, behind every line that arrived meanwhile.
 * The other two are live posts, made as their message arrives, and keep appending as they always
 * did - their caller does not ask for the place.
 *
 * Compiled by the JVM test project too, so nothing here may import Android - see
 * [PushRecoveryLadder] for why that is the guard.
 */
object SupersededLines {

    /**
     * Whether a line of instant [timestamp] stays under a post replacing [supersedes] (0: nothing)
     * and every instant of [alsoSupersedes].
     */
    fun kept(timestamp: Long, supersedes: Long, alsoSupersedes: Set<Long>): Boolean =
        (supersedes == 0L || timestamp != supersedes) && timestamp !in alsoSupersedes

    /**
     * WHERE A REPLAYED LINE GOES (2026-11-25), for the replay only: at the place of the first line it replaces, so a
     * replayed message keeps its order among the lines that arrived after its generic stand-in -
     * appended, it read as the newest message of the conversation. Null when it replaces nothing,
     * and the line is appended as every other post is.
     *
     * @param stamps the instants of the history, oldest first, BEFORE the filter
     * @param bound how many kept lines are re-injected: the newest [bound] of them
     * @return the index in the re-injected (kept, then bounded) list
     */
    fun insertionIndex(stamps: List<Long>, supersedes: Long, alsoSupersedes: Set<Long>, bound: Int): Int? {
        val first = stamps.indexOfFirst { !kept(it, supersedes, alsoSupersedes) }
        if (first < 0) return null
        val keptBefore = stamps.take(first).count { kept(it, supersedes, alsoSupersedes) }
        val keptTotal = stamps.count { kept(it, supersedes, alsoSupersedes) }
        val droppedByBound = maxOf(keptTotal - bound, 0)
        return maxOf(keptBefore - droppedByBound, 0)
    }

    /**
     * THE INSTANTS A POST'S QUICK ACTIONS CARRY (2026-11-25): "Marquer comme lu" marks the
     * conversation read up to them, and the reply answers them. A line inserted at its place is not
     * the newest - lines that arrived after its generic stand-in are below it - so its own instants
     * would leave those newer messages unread. The actions then carry the LARGEST instants across
     * every shown line, as the silent re-post does; an appended line is the newest and carries its own.
     *
     * THE MAXIMUM ACROSS THE LINES, never the last line's pair: a placeholder is the newest line with
     * no sent instant (it knows only the server's), and reading the last line alone fell back to the
     * posted, OLDER, pair - "Marquer comme lu" then named an older instant than a line on screen. Each
     * instant is maximised on its own, so a line carrying only one of them still counts for it.
     *
     * @param posted the posted line's (sentAt, serverAt)
     * @param shown every shown line's (sentAt, serverAt); a line carrying none is (0, 0)
     * @param insertedInPlace whether the posted line went in above the newest one
     */
    fun actionInstants(posted: Pair<Long, Long>, shown: List<Pair<Long, Long>>, insertedInPlace: Boolean): Pair<Long, Long> =
        if (!insertedInPlace) posted
        else maxOf(posted.first, shown.maxOfOrNull { it.first } ?: 0L) to
            maxOf(posted.second, shown.maxOfOrNull { it.second } ?: 0L)

    /** One line of the shade as the builder re-reads it: its instant, who and when it names, and whether it is a stand-in. */
    data class ShadeLine(val timestamp: Long, val identity: AlertedMessage.Identity, val placeholder: Boolean)

    /**
     * THE GENERIC LINE THAT ALREADY ANNOUNCED THIS MESSAGE (2026-12-01): the instant of a
     * placeholder line in [lines] naming the same message as [probe] ([AlertedMessage.same], which
     * falls back to the server's instant - all a line that could not be read knows), or null.
     *
     * The fourth caller of the replacement, and the only one that needs no memory: the push that
     * could not decrypt posted "nouveau message" in the evening; the app reads the message in the
     * morning and its post is the SAME message, spelt properly. It used to be a new line beside the
     * stand-in, and it alerted - the reader was told twice. Naming the stand-in makes it a silent
     * replacement at its place, like the replay of a held frame. Only a post that SHOWS the message
     * replaces one: a second generic line for it would replace nothing with nothing.
     */
    fun standInFor(lines: List<ShadeLine>, probe: AlertedMessage.Identity, showsMessage: Boolean): Long? {
        if (!showsMessage || !probe.known) return null
        return lines.firstOrNull { it.placeholder && AlertedMessage.same(it.identity, probe) }?.timestamp
    }
}
