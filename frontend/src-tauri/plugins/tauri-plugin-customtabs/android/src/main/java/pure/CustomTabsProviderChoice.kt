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

/** The package a Custom Tab is pinned to, and the rule that chose it (logged by the caller). */
internal data class ProviderChoice(val packageName: String, val rule: String)

/**
 * The package a Custom Tab must be pinned to, or null when no installed package provides the
 * service. [defaultPackage] is the OS default https handler (null when there is none),
 * [providers] every package that answers the Custom Tabs service action, [viewHandlers] every
 * package that resolves an https VIEW.
 *
 * The VIEW resolution is a PREFERENCE, never a filter that can empty the list: on the Mi 9T
 * (`1.10.2-alpha.2`) Chrome listed its service but no https VIEW activity resolved to the query, so
 * the intersection was empty and the tab fell back to Jelly. With an empty intersection the choice
 * is made among ALL the providers, in the same order.
 */
internal fun chooseCustomTabsProvider(
    defaultPackage: String?,
    providers: List<String>,
    viewHandlers: List<String> = providers,
): ProviderChoice? {
    if (providers.isEmpty()) return null
    val both = providers.filter { it in viewHandlers }
    return if (both.isNotEmpty()) {
        pick(defaultPackage, both, "provider that also resolves https VIEW")
    } else {
        pick(defaultPackage, providers, "any provider (none resolves https VIEW)")
    }
}

private fun pick(defaultPackage: String?, candidates: List<String>, pool: String): ProviderChoice {
    if (defaultPackage != null && defaultPackage in candidates) {
        return ProviderChoice(defaultPackage, "default browser, $pool")
    }
    PREFERRED_PROVIDERS.firstOrNull { it in candidates }?.let {
        return ProviderChoice(it, "preferred list, $pool")
    }
    return ProviderChoice(candidates.first(), "first listed, $pool")
}

/** The package the OS answers for "the system chooser": no default browser is set. */
private const val SYSTEM_CHOOSER = "android"

/**
 * The default https handler, or null when there is none: the system chooser (package `android`) is
 * what the OS answers when the member never picked a default, and it is not a browser.
 */
internal fun defaultBrowserPackage(resolved: String?): String? =
    resolved?.takeUnless { it == SYSTEM_CHOOSER }
