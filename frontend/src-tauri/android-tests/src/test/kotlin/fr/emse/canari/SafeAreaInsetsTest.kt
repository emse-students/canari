package fr.emse.canari

import fr.emse.canari.keyboard.SafeAreaPx
import fr.emse.canari.keyboard.safeAreaScript
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The safe area the shell publishes to the page (mobile.md, edge-to-edge): window insets in CSS px. */
class SafeAreaInsetsTest {
    // Pixel emulator, Android 15: 24 dp status bar and 24 dp gesture bar at 2.625 density.
    private val px = SafeAreaPx(top = 63, bottom = 63, left = 0, right = 0)

    @Test
    fun theInsetsAreDividedByTheDensityIntoCssPx() {
        val js = safeAreaScript(px, 2.625f)
        assertTrue(js, js.contains("'--safe-area-inset-top','24.00px'"))
        assertTrue(js, js.contains("'--safe-area-inset-left','0.00px'"))
        assertTrue(js, js.contains("'--safe-area-inset-right','0.00px'"))
    }

    @Test
    fun theBottomIsPublishedUnderTheUnpinnedNameSoTheKeyboardPinKeepsItsOwnVariable() {
        val js = safeAreaScript(px, 2.625f)
        assertTrue(js, js.contains("'--safe-area-inset-bottom-unpinned','24.00px'"))
        assertFalse(js, js.contains("'--safe-area-inset-bottom',"))
    }

    @Test
    fun aCutoutOnTheSideIsPublished() {
        val js = safeAreaScript(SafeAreaPx(top = 0, bottom = 0, left = 132, right = 0), 2.75f)
        assertEquals(1, Regex("'--safe-area-inset-left','48.00px'").findAll(js).count())
    }
}
