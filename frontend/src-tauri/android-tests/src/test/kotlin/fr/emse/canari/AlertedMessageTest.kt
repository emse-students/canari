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
}
