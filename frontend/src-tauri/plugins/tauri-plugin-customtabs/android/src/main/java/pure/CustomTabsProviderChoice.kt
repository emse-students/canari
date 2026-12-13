package app.tauri.customtabs

/**
 * WHICH INSTALLED BROWSER HOSTS A CUSTOM TAB - pure, so a JVM test can pin it
 * (`CustomTabsProviderChoiceTest`; no Android import allowed in this directory).
 *
 * `CustomTabsIntent.launchUrl` sends its intent to whatever the OS default browser is. When that
 * browser has no Custom Tabs service (LineageOS Jelly on the Mi 9T, 1.10.2-alpha.1) the page opens
 * in the external browser, even with Chrome installed. The fix names the package explicitly.
 *
 * The order: the default browser when it is a provider (the member's own choice), else the first
 * of [PREFERRED_PROVIDERS] that is installed (stable Chrome before its channels), else the first
 * provider the OS listed, else null - the caller then keeps the external browser and logs it.
 */
internal val PREFERRED_PROVIDERS =
    listOf(
        "com.android.chrome",
        "com.chrome.beta",
        "com.chrome.dev",
        "com.google.android.apps.chrome",
        "org.mozilla.firefox",
        "com.microsoft.emmx",
        "com.brave.browser",
    )

/**
 * The package a Custom Tab must be pinned to, or null when no installed package provides the
 * service. [defaultPackage] is the OS default https handler (null when there is none),
 * [providers] every package that answers the Custom Tabs service action.
 */
internal fun chooseCustomTabsProvider(defaultPackage: String?, providers: List<String>): String? {
    if (providers.isEmpty()) return null
    if (defaultPackage != null && defaultPackage in providers) return defaultPackage
    return PREFERRED_PROVIDERS.firstOrNull { it in providers } ?: providers.first()
}

/** The package the OS answers for "the system chooser": no default browser is set. */
private const val SYSTEM_CHOOSER = "android"

/**
 * The default https handler, or null when there is none: the system chooser (package `android`) is
 * what the OS answers when the member never picked a default, and it is not a browser.
 */
internal fun defaultBrowserPackage(resolved: String?): String? =
    resolved?.takeUnless { it == SYSTEM_CHOOSER }
