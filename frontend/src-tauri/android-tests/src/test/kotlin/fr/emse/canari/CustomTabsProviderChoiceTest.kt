package fr.emse.canari

import app.tauri.customtabs.chooseCustomTabsProvider
import app.tauri.customtabs.defaultBrowserPackage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * A CUSTOM TAB IS PINNED TO A PROVIDER (Mi 9T, `1.10.2-alpha.1`): the default browser was Jelly,
 * which has no Custom Tabs service, so sign-in and the payer page opened outside the app although
 * Chrome was installed.
 */
class CustomTabsProviderChoiceTest {
    @Test
    fun `the default browser wins when it is a provider`() {
        val chosen = chooseCustomTabsProvider("org.mozilla.firefox", listOf("com.android.chrome", "org.mozilla.firefox"))
        assertEquals("org.mozilla.firefox", chosen)
    }

    @Test
    fun `a default without the service yields to Chrome`() {
        val chosen = chooseCustomTabsProvider("org.lineageos.jelly", listOf("org.mozilla.firefox", "com.android.chrome"))
        assertEquals("com.android.chrome", chosen)
    }

    @Test
    fun `an unknown provider is taken when no preferred one is installed`() {
        assertEquals("org.example.browser", chooseCustomTabsProvider(null, listOf("org.example.browser")))
    }

    @Test
    fun `no provider answers null so the caller logs and opens the external browser`() {
        assertNull(chooseCustomTabsProvider("org.lineageos.jelly", emptyList()))
    }

    @Test
    fun `Chrome channels are tried in order stable then beta then dev`() {
        assertEquals("com.chrome.beta", chooseCustomTabsProvider(null, listOf("com.chrome.dev", "com.chrome.beta")))
        assertEquals("com.android.chrome", chooseCustomTabsProvider("org.lineageos.jelly", listOf("com.chrome.dev", "com.chrome.beta", "com.android.chrome")))
    }

    @Test
    fun `a null default with Chrome present still gets Chrome`() {
        assertEquals("com.android.chrome", chooseCustomTabsProvider(null, listOf("org.mozilla.firefox", "com.android.chrome")))
    }

    @Test
    fun `a default that is not a provider is never chosen`() {
        assertEquals("org.example.browser", chooseCustomTabsProvider("org.lineageos.jelly", listOf("org.example.browser")))
    }

    @Test
    fun `the system chooser is no default browser`() {
        assertNull(defaultBrowserPackage("android"))
        assertNull(defaultBrowserPackage(null))
        assertEquals("org.lineageos.jelly", defaultBrowserPackage("org.lineageos.jelly"))
    }
}
