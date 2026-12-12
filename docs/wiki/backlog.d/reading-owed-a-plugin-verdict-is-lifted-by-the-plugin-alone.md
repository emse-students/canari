## Reading owed - a verdict the plugin earned is lifted by the plugin alone, and a salon of the history flap is counted once

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: Mi 9T, iPhone 12, dev account
reading-procedure: Row 1, Mi 9T: block DNS for the app only (adb private DNS to an unresolvable host, Wi-Fi up), send a message; PASS = ONE "server unreachable (transport failure: string, plugin stack)", no "server reachable again" while blocked, then ONE "server reachable again (N answer(s) from the webview stack did not lift it)" and one outbox flush after unblocking. Row 3, iPhone: switch language and count "[TAURI] Couldn't find callback id" over 90 s in the syslog; PASS = 0.

_2026-12-12: Mi 9T row 1 counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): blocking DNS for the app alone is not possible without changing the device's private DNS setting, which is outside the Canari-only sandbox. Left: row 3, the iPhone._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

Built and unit-tested, never run on a device ([offline-and-weak-network](../frontend/offline-and-weak-network.md#two-stacks-one-verdict-183)).

1. **The DNS hiccup, on the Mi 9T.** Block the resolver for the app process only (a firewall rule on the app's uid, or a private-DNS name that fails) while the Wi-Fi stays up, send a message, and count `[CONNECTIVITY]` lines in the in-app log. **Passes when** there is ONE `server unreachable (transport failure: string, plugin stack)`, no `server reachable again` while the resolver stays blocked (reads the WebView answers do not lift it), and ONE `server reachable again (N answer(s) from the webview stack did not lift it)` followed by one outbox flush once the block is removed.
2. **The history load, on the iPhone 12 and the web** (the half of the former P3 "opening a salon loads the history page four times within 50 ms" that is still owed): open one salon and count the history requests of that ONE open, with the `[CHANNEL] history load ... joins the one in flight` lines. The stale counter is per salon since 2026-11-25 (`staleDeclarationsOf`); if one open still shows more than one request, the log names the opener that declared the salon stale, and that opener is the next fix. The code reading could not decide it ([history-reconciliation](../protocols/history-reconciliation.md)).
3. **The reload noise, on the iPhone 12.** Switch the language (a reload) and count `[TAURI] Couldn't find callback id` over ninety seconds: expected 0 (the release of the native socket on `pagehide` now sends the disconnect frame and the native release together, never after an awaited frame). **Read 2026-11-27 on `1.8.3-alpha.1`: ONE id remained** - the server's answer to our own close, forwarded by the plugin's reader into the dead page. The close is now coded 1001 and the plugin forwards nothing after it ([mobile](../frontend/mobile.md)); this row stays owed on the next alpha, expected 0.

Row 2 (the history load) was read on the same build and PASSED on the iPhone 12 (one salon of 110 rows: one request, no stale declaration); the web half stays owed.

**2026-12-02, `1.8.5-alpha.3`, web ([sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha3-seats-on-dev-and-read-only-production)): row 2, the web half, PASSES.** Opening three community salons in a tab that had not opened them since its load, with a counter on the page's fetch: ONE `GET /api/channels/<id>/messages?limit=200` per salon open (three requests for three opens). Rows 1 and 3 (the Mi 9T resolver block, the iPhone language switch) are phone readings and stay owed.
