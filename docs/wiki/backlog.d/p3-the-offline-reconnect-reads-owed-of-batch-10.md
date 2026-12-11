## P3 - Reading owed - the native chat socket's typed connect failure and the media bubble's redraw on reconnection (batch 10, 2026-11-25)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: Mi 9T + iPhone 12 with dev accounts
reading-procedure: (1) Mi 9T app open, airplane mode, let the ladder run; PASS = ONE "[WS] Gateway connection failed - the link is down" line per rung and no console.error stack; a refused handshake (bad token) still logs as error. (2) Send a large file, cut Wi-Fi once sent, restore; PASS = the bubble draws the file without a tap and the log has "media not shown (unreachable)" at warn, not "(other)" at error. Item 2 also on the iPhone.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Two fixes shipped compile- and unit-verified only; each is closed by one reading on a phone.

1. **Native socket, offline** (`tauri-plugin-websocket` patch, `nativeSocketConnect.ts`). The patched
   plugin rejects a failed TCP connect as `{ kind: 'connect', message }`, and the page types it as a
   `TransportFailureError`. Reading, on the Mi 9T: cut the network (airplane mode) with the app open
   and let the reconnect ladder run; the log carries ONE `[WS] Gateway connection failed - the link is
   down` line per rung and NO `console.error` with a stack. A handshake a server refuses (a bad token)
   must still log as an error.
2. **A file bubble after an outage** (`MessageBubble.svelte`, `readMediaBody`). Send a large file, cut
   the Wi-Fi once it is sent, restore it: the bubble draws the file without a tap, and the failure is
   logged as `media not shown (unreachable)` at `warn`, not `(other)` at `error`. iPhone 12 and Mi 9T.
