package fr.emse.canari

import app.tauri.gallery.DownloadFile
import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue

class DownloadFileTest {
    @Test
    fun `a plain name is kept as it is`() {
        assertEquals("IMG 0042.jpg", DownloadFile.safeName("IMG 0042.jpg"))
        assertEquals("rapport (1).pdf", DownloadFile.safeName("rapport (1).pdf"))
    }

    @Test
    fun `a path is reduced to its last segment`() {
        assertEquals("passwd", DownloadFile.safeName("../../etc/passwd"))
        assertEquals("a.png", DownloadFile.safeName("C:\\Users\\x\\a.png"))
    }

    @Test
    fun `reserved and control characters become underscores`() {
        assertEquals("a_b_c_.txt", DownloadFile.safeName("a:b*c?.txt"))
        assertEquals("x_y.txt", DownloadFile.safeName("x\u0000y.txt"))
    }

    @Test
    fun `a hidden or empty name falls back`() {
        assertEquals("bashrc", DownloadFile.safeName(".bashrc"))
        assertEquals(DownloadFile.FALLBACK_NAME, DownloadFile.safeName(""))
        assertEquals(DownloadFile.FALLBACK_NAME, DownloadFile.safeName("   "))
        assertEquals(DownloadFile.FALLBACK_NAME, DownloadFile.safeName("..."))
    }

    @Test
    fun `a long name is cut and keeps its extension`() {
        val name = "a".repeat(300) + ".jpg"
        val safe = DownloadFile.safeName(name)
        assertEquals(DownloadFile.MAX_NAME_CHARS, safe.length)
        assertTrue(safe.endsWith(".jpg"))
    }

    @Test
    fun `the extension decides the type`() {
        assertEquals("image/jpeg", DownloadFile.mimeFor("a.JPG", null))
        assertEquals("video/mp4", DownloadFile.mimeFor("clip.mp4", "application/octet-stream"))
        // The extension wins over a disagreeing hint: MediaStore would rename the file otherwise.
        assertEquals("image/png", DownloadFile.mimeFor("a.png", "image/jpeg"))
    }

    @Test
    fun `the hint is read only when the extension says nothing`() {
        assertEquals("application/x-foo", DownloadFile.mimeFor("a.foo", "application/x-foo"))
        assertEquals(DownloadFile.FALLBACK_MIME, DownloadFile.mimeFor("a.foo", "application/octet-stream"))
        assertEquals(DownloadFile.FALLBACK_MIME, DownloadFile.mimeFor("a.foo", "not a type"))
        assertEquals(DownloadFile.FALLBACK_MIME, DownloadFile.mimeFor("Makefile", null))
    }
}
