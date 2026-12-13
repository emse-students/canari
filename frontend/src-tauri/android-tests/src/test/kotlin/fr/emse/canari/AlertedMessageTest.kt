package fr.emse.canari

import fr.emse.canari.push.AlertedMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which message a banner announced: the sender is part of it, an unknown sender is not a different one. */
class AlertedMessageTest {

    private val group = "g1"
    private val instant = 1_758_499_191_859L
    private val serverAt = 1_758_499_192_400L

    @Test
    fun `two senders in one millisecond are two messages`() {
        val first = AlertedMessage.key(group, "alice", instant)
        val second = AlertedMessage.key(group, "bob", instant)
        assertFalse(AlertedMessage.matches(first, second))
        assertFalse(AlertedMessage.sameSender("alice", "bob"))
    }

    @Test
    fun `one sender, one instant is one message whatever the case of the id`() {
        assertTrue(AlertedMessage.matches(AlertedMessage.key(group, "ABC", instant), AlertedMessage.key(group, "abc", instant)))
    }

    @Test
    fun `a trigger that did not know the sender still matches the one that did`() {
        val blind = AlertedMessage.key(group, "", instant)
        val named = AlertedMessage.key(group, "alice", instant)
        assertTrue(AlertedMessage.matches(blind, named))
        assertTrue(AlertedMessage.matches(named, blind))
        assertTrue(AlertedMessage.sameSender("", "alice"))
    }

    @Test
    fun `another instant or another conversation is another message`() {
        val key = AlertedMessage.key(group, "alice", instant)
        assertFalse(AlertedMessage.matches(key, AlertedMessage.key(group, "alice", instant + 1)))
        assertFalse(AlertedMessage.matches(key, AlertedMessage.key("g2", "alice", instant)))
    }

    @Test
    fun `a key of the oldest format never matches - it ages out, at worst one message is announced again`() {
        assertFalse(AlertedMessage.matches("$group:$instant", AlertedMessage.key(group, "alice", instant)))
        assertFalse(AlertedMessage.matches(AlertedMessage.key(group, "alice", instant), "$group:$instant"))
    }

    @Test
    fun `a key written before the server instant still reads, by the sender instant`() {
        val stored = "$group:alice:$instant"
        assertTrue(AlertedMessage.matches(stored, AlertedMessage.key(group, "alice", instant, serverAt)))
        assertFalse(AlertedMessage.matches(stored, AlertedMessage.key(group, "alice", instant + 1, serverAt)))
        // A reaction's key carries a `:` in its conversation and still reads whole.
        assertTrue(AlertedMessage.matches("reaction:$group:alice:$instant", AlertedMessage.key("reaction:$group", "alice", instant)))
    }

    @Test
    fun `the key carries its four parts in order, under its format marker`() {
        assertEquals("2|g1|alice|$instant|$serverAt", AlertedMessage.key(group, "Alice", instant, serverAt))
        assertEquals("2|g1|alice|$instant|0", AlertedMessage.key(group, "Alice", instant))
    }

    // THE DEFECT OF 2026-12-01: the push that could not decrypt posted "nouveau message" with no
    // sender instant, recorded nothing, and the drain announced the same message again in the morning.

    @Test
    fun `a line the push could not read is the message the drain reads, by the server instant`() {
        val generic = AlertedMessage.key(group, "alice", 0L, serverAt)
        val drained = AlertedMessage.key(group, "alice", instant, serverAt)
        assertTrue(AlertedMessage.matches(generic, drained))
        assertTrue(AlertedMessage.matches(drained, generic))
    }

    @Test
    fun `the sender instant decides whenever both sides know it`() {
        // One server millisecond, two messages of one sender: told apart by their own instants.
        assertFalse(AlertedMessage.matches(
            AlertedMessage.key(group, "alice", instant, serverAt),
            AlertedMessage.key(group, "alice", instant + 5, serverAt),
        ))
    }

    @Test
    fun `another server instant, another sender or no instant at all is never the same message`() {
        val generic = AlertedMessage.key(group, "alice", 0L, serverAt)
        assertFalse(AlertedMessage.matches(generic, AlertedMessage.key(group, "alice", instant, serverAt + 1)))
        assertFalse(AlertedMessage.matches(generic, AlertedMessage.key(group, "bob", instant, serverAt)))
        assertFalse(AlertedMessage.matches(AlertedMessage.key(group, "alice", 0L, 0L), AlertedMessage.key(group, "alice", 0L, 0L)))
        assertFalse(AlertedMessage.Identity("alice", 0L, 0L).known)
    }

    // REVIEW OF #4340 (2026-12-01): a catch-up banner draws the last of N messages; it must alert when
    // ANY of the N is unannounced, as the iOS ledger asks (`page_claim_in`).

    @Test
    fun `a catch-up banner names the messages of it nobody announced`() {
        val stored = listOf(AlertedMessage.key(group, "alice", instant, serverAt))
        val first = AlertedMessage.key(group, "bob", instant - 60_000, 0L)
        val last = AlertedMessage.key(group, "alice", instant, 0L)
        assertEquals(listOf(first), AlertedMessage.unannounced(stored, listOf(first, last)))
        assertEquals(emptyList<String>(), AlertedMessage.unannounced(stored + first, listOf(first, last)))
    }

    @Test
    fun `reads the wire form Rust writes, and drops what identifies nothing`() {
        // `encode_announced`'s own test writes this very string.
        assertEquals(
            listOf(AlertedMessage.Identity("u-1", 1_000L, 1_100L), AlertedMessage.Identity("u-2", 2_000L, 0L)),
            AlertedMessage.parseAnnounced("1000:1100:u-1;2000:0:u-2"),
        )
        // With the queue row id after the sender (empty when no queued frame produced the message).
        assertEquals(
            listOf(AlertedMessage.Identity("u-1", 1_000L, 1_100L, "q-1"), AlertedMessage.Identity("u-2", 2_000L, 0L)),
            AlertedMessage.parseAnnounced("1000:1100:u-1:q-1;2000:0:u-2:"),
        )
        assertEquals(emptyList<AlertedMessage.Identity>(), AlertedMessage.parseAnnounced(""))
        assertEquals(emptyList<AlertedMessage.Identity>(), AlertedMessage.parseAnnounced("0:0:u-1;x:1:u-2;5:u-3;nosep"))
    }

    // Opus re-review of #4340: three pushes it could not read left three BLIND keys (no sender, no
    // sentAt, the server instant alone). A catch-up of the same three must find them announced.
    @Test
    fun `a catch-up of messages whose pushes could not be read finds their blind keys`() {
        val stored = listOf(
            AlertedMessage.key(group, "", 0L, 5_000L),
            AlertedMessage.key(group, "", 0L, 6_000L),
        )
        val probes = AlertedMessage.parseAnnounced("4990:5000:alice;5990:6000:alice").map {
            AlertedMessage.key(group, it.sender, it.sentAt, it.serverAt)
        }
        assertEquals(emptyList<String>(), AlertedMessage.unannounced(stored, probes))
        // Without the server instant (the wire before this fix) neither matched: a second alert.
        val blindless = probes.map { it.substringBeforeLast('|') + "|0" }
        assertEquals(blindless, AlertedMessage.unannounced(stored, blindless))
    }

    // 2026-12-07, Mi 9T, 1.9.0-alpha.7: a wake's "could not be loaded" notice alerted, then the app's
    // post of the same message rang again. The notice knows only the queue row id.

    private val drawn = AlertedMessage.Identity("alice", instant, serverAt, "Q-1")

    @Test
    fun `a message a wake notice announced is recognised by its queue row id`() {
        val covered = AlertedMessage.coveredByNotice(listOf("q-1"), drawn, listOf(drawn))
        assertTrue(covered.drawnNoticed)
        assertEquals(listOf("q-1"), covered.noticedIds)
        assertEquals(emptyList<AlertedMessage.Identity>(), covered.others)
    }

    @Test
    fun `without a notice for its row the message is news`() {
        val covered = AlertedMessage.coveredByNotice(listOf("q-9"), drawn, listOf(drawn))
        assertFalse(covered.drawnNoticed)
        assertEquals(emptyList<String>(), covered.noticedIds)
    }

    @Test
    fun `a message with no queue row id is never taken for a noticed one`() {
        val blind = AlertedMessage.Identity("alice", instant, serverAt)
        assertFalse(AlertedMessage.coveredByNotice(listOf(""), blind, listOf(blind)).drawnNoticed)
        assertFalse(AlertedMessage.coveredByNotice(listOf("q-1"), blind, listOf(blind)).drawnNoticed)
    }

    @Test
    fun `a catch-up counts only the earlier messages no notice announced`() {
        val noticed = AlertedMessage.Identity("bob", instant - 2_000, 0L, "q-0")
        val fresh = AlertedMessage.Identity("bob", instant - 1_000, 0L, "q-2")
        val covered = AlertedMessage.coveredByNotice(listOf("q-0", "q-1"), drawn, listOf(noticed, fresh, drawn))
        assertTrue(covered.drawnNoticed)
        assertEquals(listOf(fresh), covered.others)
        assertEquals(listOf("q-0", "q-1"), covered.noticedIds)
    }

    @Test
    fun `a held wake's own replay, which names only its drawn row, is covered by the notice that alerted`() {
        // The replay carries no catch-up list: the drawn identity alone holds the row id.
        val covered = AlertedMessage.coveredByNotice(listOf("q-1"), drawn, emptyList())
        assertTrue(covered.drawnNoticed)
        assertEquals(listOf("q-1"), covered.noticedIds)
        assertEquals(emptyList<AlertedMessage.Identity>(), covered.others)
    }

    @Test
    fun `a replay whose row no notice alerted for is news, and spends nothing`() {
        val covered = AlertedMessage.coveredByNotice(listOf("q-9"), drawn, emptyList())
        assertFalse(covered.drawnNoticed)
        assertEquals(emptyList<String>(), covered.noticedIds)
    }

    @Test
    fun `the notice set keeps one entry per row and the newest of the cap`() {
        assertEquals(listOf("a", "b"), AlertedMessage.rememberedWake(listOf("b", "a"), "B", 5))
        assertEquals(listOf("b", "c"), AlertedMessage.rememberedWake(listOf("a", "b"), "c", 2))
        assertEquals(listOf("a", "b"), AlertedMessage.rememberedWake(listOf("a", "b"), " ", 5))
    }

    @Test
    fun `a notice is remembered, recognises its row, and is gone once forgotten`() {
        // The set's whole life without SharedPreferences (which cannot run off-device): the I/O only
        // reads and writes the list these three functions compute.
        val stored = AlertedMessage.rememberedWake(emptyList(), "Q-7", 128)
        val row = AlertedMessage.Identity("u-1", 1000, 1100, "q-7")
        assertTrue(AlertedMessage.coveredByNotice(stored, row, listOf(row)).drawnNoticed)
        val after = AlertedMessage.forgottenWakes(stored, listOf(" q-7 "))
        assertEquals(emptyList<String>(), after)
        assertFalse(AlertedMessage.coveredByNotice(after, row, listOf(row)).drawnNoticed)
    }

    @Test
    fun `a row id is compared trimmed and lower case everywhere`() {
        assertEquals("q-7", AlertedMessage.queueKey(" Q-7 "))
    }

    @Test
    fun `a sender id holding a colon is not cut, the row id is read from the last colon`() {
        val parsed = AlertedMessage.parseAnnounced("1000:1100:u:1:q-1;2000:0:u-2:")
        assertEquals("u:1", parsed[0].sender)
        assertEquals("q-1", parsed[0].queuedId)
        assertEquals("", parsed[1].queuedId)
    }
}
