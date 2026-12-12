package fr.emse.canari.keyboard

/**
 * The window's own safe area, in the CSS px the page measures in: the system bars and the display
 * cutout, from `WindowInsetsCompat`. THE ONE SOURCE OF THE INSETS ON ANDROID: an older System WebView
 * (Chrome 124 measured, Android 15) reports `env(safe-area-inset-*)` as 0 on an edge-to-edge window,
 * so the header drew under the status bar. The window knows the answer; the page is told it.
 *
 * Pure: compiled by the plain-JVM `android-tests` project, which has no Android classpath (an Android
 * import here breaks that build, which is the guard).
 */
data class SafeAreaPx(val top: Int, val bottom: Int, val left: Int, val right: Int)

/**
 * The script that publishes [px] to the page as `--safe-area-inset-top`, `-left`, `-right` and
 * `--safe-area-inset-bottom-unpinned`, inline on `<html>` (outranking `app.css`'s `env()` defaults).
 * The bottom goes under the `-unpinned` name because the keyboard store owns `--safe-area-inset-bottom`
 * itself: it pins it to 0 while the keyboard covers the navigation bar and puts the unpinned value
 * back after (`keyboardViewport.svelte.ts`). The insets listener passes the insets on untouched, so
 * this never races the keyboard's ride. [density] is the display's, px per CSS px.
 */
fun safeAreaScript(px: SafeAreaPx, density: Float): String {
    fun css(v: Int) = imeCssPx(v, density) + "px"
    return "(function(s){" +
        "s.setProperty('--safe-area-inset-top','${css(px.top)}');" +
        "s.setProperty('--safe-area-inset-left','${css(px.left)}');" +
        "s.setProperty('--safe-area-inset-right','${css(px.right)}');" +
        "s.setProperty('--safe-area-inset-bottom-unpinned','${css(px.bottom)}');" +
        "})(document.documentElement.style)"
}
