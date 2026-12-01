## Reading owed - on the Mi 9T, the native mail socket completes TLS with Partage and a SOAP call answers

target: 1.8.5

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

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


**2026-11-30 night, `1.8.4-alpha.8` ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)) - supported, not closed as worded.** The remembered mailbox's own session (no credential typed by the lane) opened a thread on the Mi 9T through the native socket: logcat `[MAIL-SOCKET] open <host>:443` then `2 open`, a SOAP answer drew the thread, no `a write refused`, no warning in the page. The `[MAIL-TLS] handshake complete` and `[MAIL-HTTP] ... answered` lines are page-side debug lines that logcat does not carry, and no `AUTH_REQUIRED` probe was sent; the lead may close the entry on the thread opened.
