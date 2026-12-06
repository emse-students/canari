package fr.emse.canari

import fr.emse.canari.push.ChannelReadFrame
import fr.emse.canari.push.ReadElsewhereMarks
import fr.emse.canari.push.ReadElsewhereMarks.Banner
import fr.emse.canari.push.ReadElsewhereMarks.Line
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A salon's `channel_read` push, weighed the way the service weighs it: read of the last message on
 * another device removes the banner AND refuses a post still in flight; read of a middle message
 * keeps the newer line; a frame with no `readAt` stays a plain withdrawal.
 */
class ChannelReadFrameTest {
    private data class Msg(val at: Long)

    private fun marks() = ReadElsewhereMarks<Msg>(warn = {}) { Line.of(false, it.at, null, null, false) }

    @Test fun `a readAt is a stamped-clock read`() {
        val read = ChannelReadFrame.readOf(mapOf("type" to "channel_read", "readAt" to "5000"))
        assertEquals(ReadElsewhereMarks.Read(5000L, serverClock = false), read)
    }

    @Test fun `no usable readAt is a plain withdrawal`() {
        assertNull(ChannelReadFrame.readOf(mapOf("type" to "channel_read")))
        assertNull(ChannelReadFrame.readOf(mapOf("readAt" to "0")))
        assertNull(ChannelReadFrame.readOf(mapOf("readAt" to "-3")))
        assertNull(ChannelReadFrame.readOf(mapOf("readAt" to "soon")))
    }

    @Test fun `the read of the last message refuses a post still in flight`() {
        val m = marks()
        val read = ChannelReadFrame.readOf(mapOf("readAt" to "5000"))!!
        // The frame lands first: nothing is posted yet, so nothing to cancel, but the mark is kept.
        m.recordThenCancel("channel_c1", read, { null }, { false }, { _, _ -> null }, {})
        assertTrue(m.covers("channel_c1", 5000L, 0L))
        // A message newer than the read is NOT covered: its banner is rightly shown.
        assertFalse(m.covers("channel_c1", 5001L, 0L))
        assertNotNull(m.of("channel_c1"))
    }

    @Test fun `the read of a middle message keeps the banner holding a newer line`() {
        val m = marks()
        val banner = Banner(7, "msgs", listOf(Msg(4000L), Msg(6000L)), Unit)
        val cancelled = mutableListOf<Int>()
        val read = ChannelReadFrame.readOf(mapOf("readAt" to "4000"))!!
        val outcome = m.recordThenCancel("channel_c1", read, { banner }, { false }, { _, _ -> null }, { cancelled += it })
        assertEquals(ReadElsewhereMarks.ReadOutcome.UNREAD, outcome)
        assertTrue(cancelled.isEmpty())
    }

    @Test fun `dispatch hands the salon id and the frame's read to the cancel`() {
        var seen: Pair<String, ReadElsewhereMarks.Read?>? = null
        val id = ChannelReadFrame.dispatch(mapOf("channelId" to "c1", "readAt" to "4000")) { conv, read -> seen = conv to read }
        assertEquals("channel_c1", id)
        assertEquals("channel_c1" to ReadElsewhereMarks.Read(4000L, serverClock = false), seen)
    }

    @Test fun `dispatch with no readAt cancels the whole salon, and with no channel does nothing`() {
        var seen: Pair<String, ReadElsewhereMarks.Read?>? = null
        ChannelReadFrame.dispatch(mapOf("channelId" to "c1")) { conv, read -> seen = conv to read }
        assertEquals("channel_c1" to null, seen)
        seen = null
        assertNull(ChannelReadFrame.dispatch(mapOf("readAt" to "4000")) { conv, read -> seen = conv to read })
        assertNull(seen)
    }
}
