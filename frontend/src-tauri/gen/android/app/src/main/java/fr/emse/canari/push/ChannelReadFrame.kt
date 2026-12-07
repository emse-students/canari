package fr.emse.canari.push

/**
 * WHAT A SALON'S SILENT `channel_read` PUSH SAYS ABOUT HOW FAR THE ACCOUNT READ (2026-12-06).
 *
 * The frame used to carry only the salon, so the phone cancelled the whole banner and RECORDED
 * nothing. A salon message read on arrival on another device makes the frame beat the banner's own
 * post (a push at .069, the `channel_read` at .103, the banner posted at .147 on a Pixel 6a): the
 * cancel found nothing, the post that followed was not refused, and the banner of a message already
 * read stayed until a newer one was read or the owner wrote. With `readAt` the cancel is a READ: it
 * records the mark ([ReadElsewhereMarks.recordThenCancel]), so a post at or below it is refused, and
 * a banner holding a newer line keeps it.
 *
 * `readAt` is the server `createdAt` in ms of the newest message the reader saw, which for a salon
 * line IS its stamp (`sentAt = createdAt` in the banner builder), hence the STAMPED clock - the one
 * the socket's own `channel.read` records on. A frame with no usable `readAt` (an older web client,
 * "mark all as read", which clears the whole salon) is a plain withdrawal: null here.
 */
object ChannelReadFrame {
    /** The read the frame states, or null when it states none (a whole-salon withdrawal). */
    fun readOf(data: Map<String, String>): ReadElsewhereMarks.Read? {
        val at = data["readAt"]?.toLongOrNull() ?: return null
        if (at <= 0L) return null
        return ReadElsewhereMarks.Read(at, serverClock = false)
    }

    /**
     * The whole decision of a `channel_read` push, with the platform's cancel handed in so the
     * service's wiring is JVM-testable: the salon's conversation id and the read the frame states
     * go to [cancel] together, or nothing happens for a frame naming no salon.
     *
     * @return the conversation id that was handed to [cancel], or null when the frame names none.
     */
    fun dispatch(data: Map<String, String>, cancel: (conversationId: String, read: ReadElsewhereMarks.Read?) -> Unit): String? {
        val channelId = data["channelId"] ?: ""
        if (channelId.isEmpty()) return null
        val conversationId = "channel_$channelId"
        cancel(conversationId, readOf(data))
        return conversationId
    }
}
