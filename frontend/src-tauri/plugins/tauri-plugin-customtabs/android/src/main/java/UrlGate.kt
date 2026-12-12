package app.tauri.customtabs

/// The Kotlin copy of the lists of hosts the in-app browser may open (https only, exact host), the
/// same as `src/url_gate.rs` and the Swift `UrlGate.swift`: `inAppBrowserAllowlist.test.ts` fails when
/// the sources drift. The webview is granted the commands that reach this, so an injected script
/// must not open an arbitrary page in a Canari in-app browser.
internal val LYDIA_PAYER_HOSTS = listOf("lydia-app.com", "homologation.lydia-app.com")

/// The identity provider the app signs in through (MiConnect, shared by dev and production).
internal val SIGN_IN_HOSTS = listOf("miconnect.emse.fr")

/// Why `url` is not an https address on one of `hosts`, or null when it is. Parsed by hand:
/// `Uri.parse` is lenient (a backslash or an `@` can make its host differ from the host a browser
/// reaches).
private fun urlRefusal(url: String, hosts: List<String>): String? {
    val prefix = "https://"
    if (!url.startsWith(prefix)) return "not https"
    if (url.any { it.isISOControl() || it == '\\' || it.isWhitespace() }) {
        return "control character, space or backslash"
    }
    val authority = url.substring(prefix.length).split('/', '?', '#').first()
    if (authority.contains('@')) return "credentials in the address"
    if (authority.contains(':')) return "a port or an unusual host form"
    if (authority.lowercase() !in hosts) return "host is not allowed"
    return null
}

/// Why `url` is not a payer page we may open, or null when it is one.
internal fun payerUrlRefusal(url: String): String? = urlRefusal(url, LYDIA_PAYER_HOSTS)

/// Why `url` is not a sign-in or sign-out page we may open, or null when it is one.
internal fun signInUrlRefusal(url: String): String? = urlRefusal(url, SIGN_IN_HOSTS)
