package fr.emse.canari

import app.tauri.customtabs.ProviderChoice
import app.tauri.customtabs.chooseCustomTabsProvider as choose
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
    private fun pkg(d: String?, p: List<String>, v: List<String> = p): String? = choose(d, p, v)?.packageName

    @Test
    fun `the default browser wins when it is a provider`() {
        val chosen = pkg("org.mozilla.firefox", listOf("com.android.chrome", "org.mozilla.firefox"))
        assertEquals("org.mozilla.firefox", chosen)
    }

    @Test
    fun `a default without the service yields to Chrome`() {
        val chosen = pkg("org.lineageos.jelly", listOf("org.mozilla.firefox", "com.android.chrome"))
        assertEquals("com.android.chrome", chosen)
    }

    @Test
    fun `an unknown provider is taken when no preferred one is installed`() {
        assertEquals("org.example.browser", pkg(null, listOf("org.example.browser")))
    }

    @Test
    fun `no provider answers null so the caller logs and opens the external browser`() {
        assertNull(pkg("org.lineageos.jelly", emptyList()))
    }

    @Test
    fun `Chrome channels are tried in order stable then beta then dev`() {
        assertEquals("com.chrome.beta", pkg(null, listOf("com.chrome.dev", "com.chrome.beta")))
        assertEquals("com.android.chrome", pkg("org.lineageos.jelly", listOf("com.chrome.dev", "com.chrome.beta", "com.android.chrome")))
    }

    @Test
    fun `a null default with Chrome present still gets Chrome`() {
        assertEquals("com.android.chrome", pkg(null, listOf("org.mozilla.firefox", "com.android.chrome")))
    }

    @Test
    fun `a default that is not a provider is never chosen`() {
        assertEquals("org.example.browser", pkg("org.lineageos.jelly", listOf("org.example.browser")))
    }

    @Test
    fun `the system chooser is no default browser`() {
        assertNull(defaultBrowserPackage("android"))
        assertNull(defaultBrowserPackage(null))
        assertEquals("org.lineageos.jelly", defaultBrowserPackage("org.lineageos.jelly"))
    }

    @Test
    fun `no https VIEW handler resolves yet a provider is still chosen`() {
        // The Mi 9T: Chrome lists its service, only Jelly resolves an https VIEW.
        val choice: ProviderChoice? = choose("org.lineageos.jelly", listOf("com.android.chrome"), listOf("org.lineageos.jelly"))
        assertEquals("com.android.chrome", choice?.packageName)
        assertEquals("com.android.chrome", pkg("org.lineageos.jelly", listOf("com.android.chrome"), emptyList()))
    }

    @Test
    fun `the providers that also resolve an https VIEW are preferred when there are any`() {
        // Chrome would win the preferred list, but only Firefox resolves the VIEW.
        val providers = listOf("com.android.chrome", "org.mozilla.firefox")
        assertEquals("org.mozilla.firefox", pkg(null, providers, listOf("org.mozilla.firefox")))
    }

    @Test
    fun `the rule that chose the package is named`() {
        val choice = choose(null, listOf("com.android.chrome"), emptyList())
        assertEquals("preferred list, any provider (none resolves https VIEW)", choice?.rule)
    }
}
