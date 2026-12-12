import Foundation

/// The Swift copy of the lists of hosts the in-app browser may open (https only, exact host), the
/// same as `src/url_gate.rs` and the Kotlin `UrlGate.kt`: `inAppBrowserAllowlist.test.ts` fails when
/// the sources drift. The webview is granted the commands that reach this, so an injected script
/// must not open an arbitrary page in a Canari in-app browser.
let lydiaPayerHosts = ["lydia-app.com", "homologation.lydia-app.com"]

/// The identity provider the app signs in through (MiConnect, shared by dev and production).
let signInHosts = ["miconnect.emse.fr"]

/// Why `url` is not an https address on one of `hosts`, or nil when it is. Parsed by hand, like the
/// Rust and Kotlin sides: `URL(string:)` is lenient about what a browser reads as the host.
private func urlRefusal(_ url: String, _ hosts: [String]) -> String? {
  let prefix = "https://"
  guard url.hasPrefix(prefix) else { return "not https" }
  let forbidden = CharacterSet.controlCharacters.union(.whitespacesAndNewlines)
  if url.unicodeScalars.contains(where: { forbidden.contains($0) || $0 == "\\" }) {
    return "control character, space or backslash"
  }
  let authority = url.dropFirst(prefix.count).split(
    maxSplits: 1, omittingEmptySubsequences: false,
    whereSeparator: { $0 == "/" || $0 == "?" || $0 == "#" }
  ).first.map { String($0) } ?? ""
  if authority.contains("@") { return "credentials in the address" }
  if authority.contains(":") { return "a port or an unusual host form" }
  if !hosts.contains(authority.lowercased()) { return "host is not allowed" }
  return nil
}

/// Why `url` is not a payer page we may open, or nil when it is one.
func payerUrlRefusal(_ url: String) -> String? { urlRefusal(url, lydiaPayerHosts) }

/// Why `url` is not a sign-in or sign-out page we may open, or nil when it is one.
func signInUrlRefusal(_ url: String) -> String? { urlRefusal(url, signInHosts) }
