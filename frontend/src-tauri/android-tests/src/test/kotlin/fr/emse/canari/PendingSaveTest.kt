package fr.emse.canari

import app.tauri.gallery.CopyStats
import app.tauri.gallery.DocumentCopy
import app.tauri.gallery.PendingSave
import app.tauri.gallery.SaveEnd
import java.io.File
import java.io.IOException
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The save the system picker is holding survives the process (1.11.1-alpha.1, Mi 9T: a one-time
 * microphone grant killed the app behind the picker, the document stayed 0 bytes and nothing was said).
 * Every ending is pinned: what is written, what is deleted, and what the page is told afterwards.
 */
class PendingSaveTest {
    private lateinit var root: File
    private lateinit var dir: File
    private lateinit var pending: PendingSave
    private val deleted = mutableListOf<String>()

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
        File(root, "gallery-x.mp4").apply { writeBytes(bytes) }

    /** A copy that writes what the source holds, as the provider's stream would. */
    private val goodCopy = DocumentCopy { source, _ -> CopyStats(source.length(), source.length(), source.length()) }

    private fun pendingFiles(): List<String> = dir.list()?.sorted() ?: emptyList()

    @Test
    fun `a save is moved out of the staged name and kept until the picker answers`() {
        val file = staged()
        pending.begin(file, "rapport.pdf", "application/pdf")
        assertFalse("the staged name is free for the launch sweep", file.exists())
        assertEquals("rapport.pdf", pending.pendingName())
        assertEquals(listOf("pending.bin", "pending.txt"), pendingFiles())
    }

    @Test
    fun `a picker answered after the restart still writes the bytes and leaves nothing behind`() {
        pending.begin(staged(), "rapport.pdf", "application/pdf")
        // A NEW instance: the process that began the save is gone, only the disk remains.
        val afterRestart = PendingSave(dir)
        var copiedInto: String? = null
        val end = afterRestart.finish("content://docs/1", { source, uri ->
            copiedInto = uri
            assertEquals(4L, source.length())
            CopyStats(4, 4, 4)
        }, { deleted += it })
        assertTrue(end is SaveEnd.Saved)
        assertEquals("rapport.pdf", (end as SaveEnd.Saved).name)
        assertEquals("content://docs/1", copiedInto)
        assertTrue(deleted.isEmpty())
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a cancelled picker deletes the pending bytes and writes nothing`() {
        pending.begin(staged(), "a.txt", "text/plain")
        val end = pending.finish(null, { _, _ -> error("must not copy") }, { deleted += it })
        assertEquals(SaveEnd.Cancelled, end)
        assertEquals(emptyList<String>(), pendingFiles())
        assertTrue(deleted.isEmpty())
    }

    @Test
    fun `a copy that throws removes the empty document, the pending bytes, and says it failed`() {
        pending.begin(staged(), "a.txt", "text/plain")
        val end = pending.finish("content://docs/9", { _, _ -> throw IOException("provider gone") }, { deleted += it })
        assertTrue(end is SaveEnd.Failed)
        assertEquals("a.txt", (end as SaveEnd.Failed).name)
        assertEquals(listOf("content://docs/9"), deleted)
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a short write removes the document instead of leaving a truncated file`() {
        pending.begin(staged(), "a.txt", "text/plain")
        val end = pending.finish("content://docs/2", { _, _ -> CopyStats(2, 2, 2) }, { deleted += it })
        assertTrue(end is SaveEnd.Failed)
        assertEquals(listOf("content://docs/2"), deleted)
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a document with nothing pending is removed, never left empty`() {
        val end = pending.finish("content://docs/3", { _, _ -> error("must not copy") }, { deleted += it })
        assertTrue(end is SaveEnd.Failed)
        assertEquals(listOf("content://docs/3"), deleted)
    }

    @Test
    fun `a document whose pending bytes were cleared is removed, never left empty`() {
        pending.begin(staged(), "a.txt", "text/plain")
        File(dir, "pending.bin").delete() // the OS cleared the cache while the picker was open
        val end = pending.finish("content://docs/4", { _, _ -> error("must not copy") }, { deleted += it })
        assertTrue(end is SaveEnd.Failed)
        assertEquals(listOf("content://docs/4"), deleted)
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a failing document delete is survived and the pending files still go`() {
        pending.begin(staged(), "a.txt", "text/plain")
        val end = pending.finish("content://docs/5", { _, _ -> throw IOException("x") }, { throw IOException("cannot delete") })
        assertTrue(end is SaveEnd.Failed)
        assertEquals(emptyList<String>(), pendingFiles())
    }

    @Test
    fun `a fresh start finds a pending save abandoned, deletes its bytes and records it for the page`() {
        pending.begin(staged(), "rapport.pdf", "application/pdf")
        val end = PendingSave(dir).abandonLeftover()
        assertEquals(SaveEnd.Abandoned("rapport.pdf"), end)
        assertEquals(listOf("outcome.txt"), pendingFiles())
        assertEquals("abandoned" to "rapport.pdf", PendingSave(dir).takeOutcome())
    }

    @Test
    fun `a fresh start with nothing pending records nothing`() {
        assertNull(pending.abandonLeftover())
        assertNull(pending.takeOutcome())
    }

    @Test
    fun `an outcome is told once`() {
        pending.recordOutcome(SaveEnd.Saved("a.txt", CopyStats(1, 1, 1)))
        assertEquals("saved" to "a.txt", pending.takeOutcome())
        assertNull(pending.takeOutcome())
    }

    @Test
    fun `a cancel is never recorded as an outcome`() {
        pending.recordOutcome(SaveEnd.Cancelled)
        assertNull(pending.takeOutcome())
    }

    @Test
    fun `a failure is recorded with its name`() {
        pending.recordOutcome(SaveEnd.Failed("b.txt", "copy failed"))
        assertEquals("failed" to "b.txt", pending.takeOutcome())
    }

    @Test
    fun `a new save replaces one still pending`() {
        pending.begin(staged(byteArrayOf(1)), "old.txt", "text/plain")
        pending.begin(File(root, "gallery-y.mp4").apply { writeBytes(byteArrayOf(9, 9)) }, "new.txt", "text/plain")
        assertEquals("new.txt", pending.pendingName())
        var size = -1L
        pending.finish("content://docs/6", { source, _ -> size = source.length(); CopyStats(2, 2, 2) }, { deleted += it })
        assertEquals(2L, size)
    }

    @Test
    fun `a staged file that is missing leaves nothing pending`() {
        try {
            pending.begin(File(root, "absent.mp4"), "a.txt", "text/plain")
            assertTrue("begin must throw", false)
        } catch (e: IOException) {
            // expected
        }
        assertNull(pending.pendingName())
        assertEquals(emptyList<String>(), pendingFiles())
    }
}
