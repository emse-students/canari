## Reading owed - on the Mi 9T, the native mail socket completes TLS with Partage and a SOAP call answers

target: 1.8.4

Built (2026-11-30): `mail_socket_write` takes `{ id, data }` with `data` in base64 on every platform,
instead of a raw invoke body Android's IPC never delivers
([mail-client-transport](../mail-client-transport.md#the-native-socket-tauri)). The IPC path is tested
through Tauri's mock runtime with a JSON body (Linux CI); nothing has read it on an Android phone.

What closes it, on the first pre-release that carries it, on the Mi 9T with the mail switched on, and
WITHOUT CREDENTIALS - no address or password of anyone is typed or sent for this reading: one SOAP
request with no auth token (a `GetInfoRequest`, say), sent through the app's own native transport -
`mail_socket_open`, the `mail-tls` handshake, `http1` - from the app's WebView over CDP
(`chrome://inspect`, the rig's `tools/cross-client-harness/a1.py`). Logcat shows
`[MAIL-SOCKET] <id> open`, then `[MAIL-TLS] handshake complete`, then `[MAIL-HTTP] POST ... answered
<status>`, and the SOAP fault reads `service.AUTH_REQUIRED` - an answer from Partage, which only a
working write can produce. Any `[MAIL-SOCKET] <id>: a write refused` line, or a mail log line ending
`(transport, closed)`, means it is not fixed. If the installed build exposes no WebView to CDP, the
reading is taken on a build that does - never with a real account's credentials.
