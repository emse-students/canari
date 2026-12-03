package fr.emse.canari

import fr.emse.canari.push.HeldFrame
import fr.emse.canari.push.HeldFrames
import fr.emse.canari.push.HeldFrames.Replay
import fr.emse.canari.push.WakeAnswer
import fr.emse.canari.push.WakeLineShade
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * The "could not be loaded" line, posted and withdrawn under the store's ONE lock ([WakeLineShade]) -
 * raced on real threads, because the defect it closes is an interleaving: a failure never held posting
 * its line between a replay reading the shade and cancelling it.
 */
class WakeLineShadeTest {

    /**
     * A shade that YIELDS between every read and write, so an unlocked read-then-cancel loses the race
     * within a few iterations. It records every cancel together with the line it took down.
     */
    private class FakeShade : WakeLineShade.Shade {
        @Volatile var shown: Long? = null
        val cancelledLines = java.util.Collections.synchronizedList(mutableListOf<Long?>())

        override fun post(lineId: Long) {
            Thread.yield()
            shown = lineId
        }

        override fun shownLineId(): Long? {
            val read = shown
            Thread.yield()
            return read
        }

        override fun cancel() {
            Thread.yield()
            cancelledLines += shown
            shown = null
        }
    }

    private fun wake(queued: String, lineId: Long?) = HeldFrames.wake(
        mapOf("type" to WakeAnswer.WAKE_TYPE, "queuedMessageId" to queued, "silent" to (lineId == null).toString()),
        lineId,
        "u1",
    )

    @Test
    fun `an unheld post racing the withdrawal never has its line taken down`() {
        repeat(200) {
            val fake = FakeShade()
            val shade = WakeLineShade(fake)
            // A held wake drew the line the shade shows.
            val heldId = AtomicReference<Long>()
            val held = shade.postAndHold(drawn = true) { id -> heldId.set(id); wake("qa", id) }
            val store = listOf(held)
            val unheld = AtomicReference<Long>()
            val start = CountDownLatch(1)
            // A failure the network did not cause posts its line - never held - while the replay withdraws.
            val poster = thread { start.await(); unheld.set(shade.post()) }
            val replay = thread { start.await(); shade.withdrawIf(Replay.UPGRADED, { store }, held) }
            start.countDown()
            poster.join()
            replay.join()

            // Whatever the order, a cancel only ever took down the held wake's own line...
            fake.cancelledLines.forEach { assertEquals("only the held wake's line is withdrawn", heldId.get(), it) }
            // ...and the unheld line, still true, is the one the shade shows at the end.
            assertEquals(unheld.get(), fake.shown)
        }
    }

    @Test
    fun `a post and its hold appear together, and a silent wake posts nothing`() {
        val fake = FakeShade()
        val shade = WakeLineShade(fake)
        val drawn = shade.postAndHold(drawn = true) { id -> wake("qa", id) }
        assertEquals(fake.shown, drawn.placeholderStamps.single())

        val before = fake.shown
        val silent = shade.postAndHold(drawn = false) { id -> wake("qs", id) }
        assertTrue(silent.placeholderStamps.isEmpty())
        assertEquals("nothing posted for a silent wake", before, fake.shown)
    }

    @Test
    fun `each line carries its own identity`() {
        val shade = WakeLineShade(FakeShade())
        val ids = (1..1000).map { shade.post() }.toSet()
        assertEquals("no two lines share an identity, whatever the clock", 1000, ids.size)
    }

    @Test
    fun `a line standing for another held wake survives the replay of the first`() {
        val fake = FakeShade()
        val shade = WakeLineShade(fake)
        val a = shade.postAndHold(drawn = true) { id -> wake("qa", id) }
        val b = shade.postAndHold(drawn = true) { id -> wake("qb", id) }
        val store: List<HeldFrame> = listOf(a, b)

        assertFalse(shade.withdrawIf(Replay.UPGRADED, { store }, a))
        assertNotEquals(null, fake.shown)
        assertTrue(shade.withdrawIf(Replay.UPGRADED, { listOf(b) }, b))
        assertEquals(null, fake.shown)
    }
}
