import Foundation

/// The Swift copy of the list of hosts a payer page may be on (https only), the same as
/// `LYDIA_PAYER_HOSTS` in `src/payer_url.rs` and the Kotlin `PayerUrl.kt`:
/// `paymentPageAllowlist.test.ts` fails when the sources drift. The webview is granted the command
/// that reaches this, so an injected script must not open an arbitrary page in a Canari in-app browser.
let lydiaPayerHosts = ["lydia-app.com", "homologation.lydia-app.com"]

/// Why `url` is not a payer page we may open, or nil when it is one. Parsed by hand, like the Rust
/// and Kotlin sides: `URL(string:)` is lenient about what a browser reads as the host.
func payerUrlRefusal(_ url: String) -> String? {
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
  if !lydiaPayerHosts.contains(authority.lowercased()) { return "host is not a Lydia payer host" }
  return nil
}
