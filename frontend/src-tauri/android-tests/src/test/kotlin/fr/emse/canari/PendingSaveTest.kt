package fr.emse.canari

import app.tauri.gallery.CopyStats
import app.tauri.gallery.DocumentCopy
import app.tauri.gallery.DocumentGuard
import app.tauri.gallery.DocumentSize
import app.tauri.gallery.PendingSave
import app.tauri.gallery.SaveBusyException
import app.tauri.gallery.SaveEnd
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/**
 * The save the system picker is holding survives the process (1.11.1-alpha.1, Mi 9T: a one-time
 * microphone grant killed the app behind the picker, the document stayed 0 bytes and nothing was said),
 * is never mixed up with another save, and never damages a document the member already had.
 */
class PendingSaveTest {
    private lateinit var root: File
    private lateinit var dir: File
    private lateinit var pending: PendingSave
    private val deleted = mutableListOf<String>()

    /** Documents by address: the size each had BEFORE the copy. A missing key is a provider that cannot say. */
    private val sizes = mutableMapOf<String, Long>()
    private val documents = object : DocumentGuard {
        override fun sizeOf(uri: String): Long? = sizes[uri]
        override fun delete(uri: String) {
            deleted += uri
        }
    }

    @Before
    fun setUp() {
        root = File.createTempFile("pendingsave", "").apply { delete(); mkdirs() }
        dir = File(root, "pending_save")
        pending = PendingSave(dir)
    }

    @After
    fun tearDown() {
        root.deleteRecursively()
    }

    private fun staged(bytes: ByteArray = byteArrayOf(1, 2, 3, 4)): File =
        File(root, "gallery-${System.nanoTime()}.mp4").apply { writeBytes(bytes) }

    private val goodCopy = DocumentCopy { source, _ -> CopyStats(source.length(), source.length(), source.length()) }
    private val brokenCopy = DocumentCopy { _, _ -> throw IOException("provider closed") }

    private fun pendingFiles(): List<String> = dir.list()?.sorted() ?: emptyList()

    @Test
    fun `a save is moved out of the staged name and kept under its id until the picker answers`() {
        val file = staged()
        pending.begin("s1", file, "rapport.pdf", "application/pdf")
        assertFalse("the staged name is free for the launch sweep", file.exists())
        assertEquals("rapport.pdf", pending.pendingName())
        assertEquals("s1", pending.pendingId())
        assertEquals(listOf("pending-s1.bin", "pending.txt"), pendingFiles())
    }

    @Test
    fun `a picker answered after the restart still writes the bytes and leaves nothing behind`() {
        pending.begin("s1", staged(), "rapport.pdf", "application/pdf")
        // A NEW instance, no live page (expected id null): the process that began the save is gone.
        val afterRestart = PendingSave(dir)
        var copiedInto: String? = null
        sizes["content://docs/1"] = 0
        val end = afterRestart.finish(null, "content://docs/1", { source, uri ->
            copiedInto = uri
            assertEquals(4L, source.length())
            CopyStats(4, 4, 4)
        }, documents)
        assertTrue(end is SaveEnd.Saved)
        assertEquals("rapport.pdf", (end as SaveEnd.Saved).name)
        assertEquals("content://docs/1", copiedInto)
        assertTrue(deleted.isEmpty())
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a cancelled picker deletes the pending bytes and writes nothing`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        val end = pending.finish("s1", null, { _, _ -> error("must not copy") }, documents)
        assertEquals(SaveEnd.Cancelled, end)
        assertEquals(emptyList<String>(), pendingFiles())
    }

    // ---- 1. two saves in flight ----

    @Test
    fun `a second save while one is pending is refused and the first keeps its own bytes`() {
        pending.begin("a", staged(byteArrayOf(1, 1, 1)), "a.txt", "text/plain")
        try {
            pending.begin("b", staged(byteArrayOf(2, 2, 2, 2, 2)), "b.txt", "text/plain")
            fail("a second begin must be refused, never replace the pending save")
        } catch (e: SaveBusyException) {
            // typed refusal
        }
        assertEquals("a", pending.pendingId())
        // The bytes of A go into A's document: nothing of B ever reached the disk of the pending save.
        val seen = mutableListOf<Long>()
        sizes["content://docs/a"] = 0
        val end = pending.finish("a", "content://docs/a", { source, _ ->
            seen += source.length()
            CopyStats(source.length(), source.length(), source.length())
        }, documents)
        assertTrue(end is SaveEnd.Saved)
        assertEquals(listOf(3L), seen)
        // And only now may B start.
        pending.begin("b", staged(byteArrayOf(2, 2, 2, 2, 2)), "b.txt", "text/plain")
        assertEquals("b", pending.pendingId())
    }

    @Test
    fun `two interleaved saves with different bytes each write their own bytes into their own document`() {
        val written = mutableMapOf<String, ByteArray>()
        val copy = DocumentCopy { source, uri ->
            written[uri] = source.readBytes()
            CopyStats(source.length(), source.length(), source.length())
        }
        sizes["content://docs/a"] = 0
        sizes["content://docs/b"] = 0
        pending.begin("a", staged(byteArrayOf(1, 1, 1)), "a.txt", "text/plain")
        // B is started while A's picker is open: refused, so it can wait for A to end.
        assertTrue(runCatching { pending.begin("b", staged(byteArrayOf(2, 2)), "b.txt", "text/plain") }.exceptionOrNull() is SaveBusyException)
        pending.finish("a", "content://docs/a", copy, documents)
        pending.begin("b", staged(byteArrayOf(2, 2)), "b.txt", "text/plain")
        pending.finish("b", "content://docs/b", copy, documents)
        assertEquals(listOf<Byte>(1, 1, 1), written.getValue("content://docs/a").toList())
        assertEquals(listOf<Byte>(2, 2), written.getValue("content://docs/b").toList())
    }

    @Test
    fun `an answer for another save than the pending one never copies the pending bytes`() {
        pending.begin("b", staged(byteArrayOf(2, 2)), "b.txt", "text/plain")
        sizes["content://docs/a"] = 0
        val end = pending.finish("a", "content://docs/a", { _, _ -> error("must not copy B into A's document") }, documents)
        assertTrue(end is SaveEnd.Failed)
        assertEquals("the empty document of the unmatched answer is removed", listOf("content://docs/a"), deleted)
        assertEquals("the pending save is left alone", "b", pending.pendingId())
        assertTrue(File(dir, "pending-b.bin").isFile)
    }

    @Test
    fun `an id that is not file name safe is refused`() {
        try {
            pending.begin("../x", staged(), "a.txt", "text/plain")
            fail("expected a refusal")
        } catch (e: IllegalArgumentException) {
            assertEquals(emptyList<String>(), pendingFiles())
        }
    }

    // ---- 2. never damage a document the member already had ----

    @Test
    fun `a document with no pending save is removed only when proven new and empty`() {
        sizes["content://docs/new"] = 0
        sizes["content://docs/old"] = 900
        val a = pending.finish(null, "content://docs/new", goodCopy, documents)
        val b = pending.finish(null, "content://docs/old", goodCopy, documents)
        assertTrue(a is SaveEnd.Failed && b is SaveEnd.Failed)
        assertEquals(listOf("content://docs/new"), deleted)
    }

    @Test
    fun `a document of unknown size is never deleted`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        val end = pending.finish("s1", "content://docs/unknown", brokenCopy, documents)
        assertTrue(end is SaveEnd.Failed)
        assertFalse((end as SaveEnd.Failed).lostPrevious)
        assertTrue(deleted.isEmpty())
    }

    @Test
    fun `a failed copy removes a document that was new and empty`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        sizes["content://docs/new"] = 0
        val end = pending.finish("s1", "content://docs/new", brokenCopy, documents)
        assertTrue(end is SaveEnd.Failed)
        assertFalse((end as SaveEnd.Failed).lostPrevious)
        assertEquals(listOf("content://docs/new"), deleted)
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a failed overwrite of a document that held data is not deleted and says the old content is gone`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        sizes["content://docs/old"] = 5000
        val end = pending.finish("s1", "content://docs/old", brokenCopy, documents)
        assertTrue(end is SaveEnd.Failed)
        assertTrue("the overwrite truncated the old content: the page must say so", (end as SaveEnd.Failed).lostPrevious)
        assertTrue("an existing document is never deleted", deleted.isEmpty())
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a short write into an existing document is reported as a lost overwrite and never deleted`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        sizes["content://docs/old"] = 12
        val end = pending.finish("s1", "content://docs/old", { _, _ -> CopyStats(2, 2, 2) }, documents)
        assertTrue((end as SaveEnd.Failed).lostPrevious)
        assertTrue(deleted.isEmpty())
    }

    // ---- 3 and 4. the outcome ----

    @Test
    fun `an outcome is taken once, and a live page takes only its own save`() {
        pending.recordOutcome(SaveEnd.Failed("s1", "a.txt", "x"))
        assertNull("another save's acknowledgement leaves it in place", pending.takeOutcome("other"))
        val taken = pending.takeOutcome("s1")
        assertEquals("failed", taken?.status)
        assertEquals("a.txt", taken?.name)
        assertEquals("s1", taken?.id)
        assertNull(pending.takeOutcome())
    }

    @Test
    fun `a lost overwrite is recorded under its own status`() {
        pending.recordOutcome(SaveEnd.Failed("s1", "a.txt", "x", lostPrevious = true))
        assertEquals("overwrite_lost", pending.takeOutcome()?.status)
    }

    @Test
    fun `a cancelled save records nothing`() {
        pending.recordOutcome(SaveEnd.Cancelled)
        assertNull(pending.takeOutcome())
    }

    @Test
    fun `a half-written outcome is never read`() {
        dir.mkdirs()
        // What a write that died half-way leaves: the temporary file, never the real one.
        File(dir, "outcome.txt.tmp").writeText("saved\nhalf")
        assertNull(pending.takeOutcome())
        pending.recordOutcome(SaveEnd.Saved("s1", "ok.txt", CopyStats(1, 1, 1)))
        assertEquals("ok.txt", pending.takeOutcome()?.name)
        assertFalse(File(dir, "outcome.txt.tmp").exists())
    }

    @Test
    fun `many pages taking the same outcome at once show it exactly once`() {
        repeat(200) {
            pending.recordOutcome(SaveEnd.Failed("s1", "a.txt", "x"))
            val takers = 8
            val gate = CountDownLatch(1)
            val pool = Executors.newFixedThreadPool(takers)
            val won = AtomicInteger()
            val futures = (1..takers).map {
                pool.submit {
                    gate.await()
                    // Separate instances, as the bridge builds one per call: the lock is shared.
                    if (PendingSave(dir).takeOutcome() != null) won.incrementAndGet()
                }
            }
            gate.countDown()
            futures.forEach { it.get() }
            pool.shutdown()
            assertEquals("the outcome must be shown once", 1, won.get())
        }
    }

    // ---- 5. a process that died ----

    @Test
    fun `an orphaned copy is recovered with its bytes deleted and a failure recorded`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        sizes["content://docs/new"] = 0
        // Simulate the death: the record says copying, and nothing in the new process is copying it.
        val record = File(dir, "pending.txt")
        record.writeText("s1\na.txt\ntext/plain\ncopying\ncontent://docs/new\ntrue\n")
        val end = PendingSave(dir).recoverLeftover(false, null, documents)
        assertTrue(end is SaveEnd.Failed)
        assertEquals(listOf("content://docs/new"), deleted)
        assertEquals(emptyList<String>(), pendingFiles().filter { it.startsWith("pending") })
        assertEquals("failed", pending.takeOutcome()?.status)
    }

    @Test
    fun `an orphaned overwrite of existing data is reported lost and the document stays`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        File(dir, "pending.txt").writeText("s1\na.txt\ntext/plain\ncopying\ncontent://docs/old\nfalse\n")
        PendingSave(dir).recoverLeftover(false, null, documents)
        assertTrue(deleted.isEmpty())
        assertEquals("overwrite_lost", pending.takeOutcome()?.status)
    }

    @Test
    fun `a copy this process is running is not an orphan`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        File(dir, "pending.txt").writeText("s1\na.txt\ntext/plain\ncopying\ncontent://docs/new\ntrue\n")
        assertNull(PendingSave(dir).recoverLeftover(false, "s1", documents))
        assertTrue(File(dir, "pending-s1.bin").isFile)
    }

    @Test
    fun `a pick still open is abandoned on a fresh start only`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        assertNull("a recreated activity may still receive the result", PendingSave(dir).recoverLeftover(false, null, documents))
        assertEquals("s1", pending.pendingId())
        val end = PendingSave(dir).recoverLeftover(true, null, documents)
        assertTrue(end is SaveEnd.Abandoned)
        assertEquals(emptyList<String>(), pendingFiles().filter { it.startsWith("pending") })
        assertEquals("abandoned", pending.takeOutcome()?.status)
    }

    @Test
    fun `nothing pending means nothing to recover and stray parked bytes are swept`() {
        dir.mkdirs()
        File(dir, "pending-old.bin").writeBytes(byteArrayOf(9))
        assertNull(PendingSave(dir).recoverLeftover(true, null, documents))
        assertFalse(File(dir, "pending-old.bin").exists())
    }

    @Test
    fun `a clear after a picker that did not open drops the pending save`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        pending.clear("s1")
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a pick nobody owns is abandoned at launch so the next save is not refused as busy`() {
        pending.begin("dead", staged(), "a.txt", "text/plain")
        val end = PendingSave(dir).recoverStale(null, null, documents)
        assertTrue(end is SaveEnd.Abandoned)
        assertEquals(emptyList<String>(), pendingFiles().filter { it.startsWith("pending") })
        assertEquals("abandoned", pending.takeOutcome()?.status)
        pending.begin("next", staged(), "b.txt", "text/plain")
        assertEquals("next", pending.pendingId())
    }

    @Test
    fun `a pick a live page waits for, or one being answered right now, is never abandoned`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        assertNull("the live page owns it", PendingSave(dir).recoverStale("s1", null, documents))
        assertNull("the callback is answering it", PendingSave(dir).recoverStale(null, "s1", documents))
        assertEquals("s1", pending.pendingId())
        assertTrue(File(dir, "pending-s1.bin").isFile)
    }

    @Test
    fun `an orphaned copy is swept at launch too and a copy in flight is not`() {
        pending.begin("s1", staged(), "a.txt", "text/plain")
        File(dir, "pending.txt").writeText("s1\na.txt\ntext/plain\ncopying\ncontent://x/1\ntrue\n")
        assertNull(PendingSave(dir).recoverStale(null, "s1", documents))
        assertTrue(PendingSave(dir).recoverStale(null, null, documents) is SaveEnd.Failed)
        assertEquals(listOf("content://x/1"), deleted)
    }

    @Test
    fun `a size of zero is trusted only when both provider answers say zero`() {
        assertEquals(0L, DocumentSize.resolve(0, 0))
        assertNull("a cloud provider may report 0 through the descriptor", DocumentSize.resolve(0, null))
        assertNull(DocumentSize.resolve(null, 0))
        assertEquals(1234L, DocumentSize.resolve(0, 1234))
        assertEquals(1234L, DocumentSize.resolve(1234, 0))
        assertEquals(77L, DocumentSize.resolve(77, null))
        assertEquals(88L, DocumentSize.resolve(null, 88))
        assertNull(DocumentSize.resolve(null, null))
    }
}
