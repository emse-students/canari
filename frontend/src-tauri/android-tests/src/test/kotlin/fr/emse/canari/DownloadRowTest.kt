package fr.emse.canari

import app.tauri.gallery.DownloadRow
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DownloadRowTest {
    @Test
    fun `a MediaStore Downloads row is accepted`() {
        assertTrue(DownloadRow.isDownloadsRowShape("content://media/external_primary/downloads/1234"))
        assertTrue(DownloadRow.isDownloadsRowShape("content://media/external/downloads/7"))
    }

    @Test
    fun `any other address is refused`() {
        assertFalse(DownloadRow.isDownloadsRowShape("content://media/external_primary/images/media/1234"))
        assertFalse(DownloadRow.isDownloadsRowShape("content://com.android.providers.downloads.documents/document/msf%3A1"))
        assertFalse(DownloadRow.isDownloadsRowShape("content://media/external_primary/downloads/"))
        assertFalse(DownloadRow.isDownloadsRowShape("content://media/external_primary/downloads/12a"))
        assertFalse(DownloadRow.isDownloadsRowShape("content://media/external_primary/downloads/1/2"))
        assertFalse(DownloadRow.isDownloadsRowShape("content://media/internal/downloads/1"))
        assertFalse(DownloadRow.isDownloadsRowShape("file:///sdcard/Download/a.pdf"))
        assertFalse(DownloadRow.isDownloadsRowShape("https://example.org/downloads/1"))
        assertFalse(DownloadRow.isDownloadsRowShape(""))
    }

    @Test
    fun `a control character or an overlong address is refused`() {
        assertFalse(DownloadRow.isDownloadsRowShape("content://media/external_primary/downloads/1\n2"))
        assertFalse(DownloadRow.isDownloadsRowShape("content://media/external_primary/downloads/" + "1".repeat(300)))
    }
}
