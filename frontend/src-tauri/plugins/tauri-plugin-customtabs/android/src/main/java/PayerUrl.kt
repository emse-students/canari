package app.tauri.customtabs

/// The Kotlin copy of the list of hosts a payer page may be on (https only), the same as
/// `LYDIA_PAYER_HOSTS` in `src/payer_url.rs` and the Swift `PayerUrl`:
/// `paymentPageAllowlist.test.ts` fails when the sources drift. The webview is granted the command
/// that reaches this, so an injected script must not open an arbitrary page in a Canari in-app browser.
internal val LYDIA_PAYER_HOSTS = listOf("lydia-app.com", "homologation.lydia-app.com")

/// Why `url` is not a payer page we may open, or null when it is one. Parsed by hand: `Uri.parse` is
/// lenient (a backslash or an `@` can make its host differ from the host a browser reaches).
internal fun payerUrlRefusal(url: String): String? {
    val prefix = "https://"
    if (!url.startsWith(prefix)) return "not https"
    if (url.any { it.isISOControl() || it == '\\' || it.isWhitespace() }) {
        return "control character, space or backslash"
    }
    val authority = url.substring(prefix.length).split('/', '?', '#').first()
    if (authority.contains('@')) return "credentials in the address"
    if (authority.contains(':')) return "a port or an unusual host form"
    if (authority.lowercase() !in LYDIA_PAYER_HOSTS) return "host is not a Lydia payer host"
    return null
}
