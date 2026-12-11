## Reading owed - a request cut by the suspension is not a server failure

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T on a busy account
reading-procedure: Natural cut: let a sweep or pending pull start, background 30 s or more, return, export the log; PASS = none of "[CONNECTIVITY] server unreachable", "[PENDING] ... UNDRAINED", "[SYNC] ... got no answer", "[ROSTER] ... could not be sent", "[KP] Publication failed" from the pause, and ONE "[SUSPENSION] a request was cut by the app's suspension"; airplane mode with the app on screen still says "server unreachable" once. If the OS cuts no request in many leaves, the synthetic reading stands (record the attempts).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built and unit-tested, never run on a device ([offline-and-weak-network](../frontend/offline-and-weak-network.md#a-request-the-suspension-cut-is-not-a-server-failure)).

**On the Mi 9T, with a busy account** (the 1.6.8 log was read on one): open the app, let a sweep or a pending pull start, put the app in the background for 30 s, come back, export the in-app log. **Passes when**, around the `[FOREGROUND] app in the background` edge, the log has NO `[CONNECTIVITY] server unreachable`, `[PENDING] ... UNDRAINED`, `[SYNC] ... got no answer`, `[ROSTER] ... could not be sent` or `[KP] Publication failed` caused by work the pause cut, and instead ONE `[SUSPENSION] a request was cut by the app's suspension` (plus the sum line at the first answer after the return when several were cut) and the info lines of the sites (`cut by the app's suspension`). **And does not hide an outage:** with the app on screen, switch to airplane mode and send a message: `server unreachable` is still said once, as before; and after a return with no answer yet, a NEW request that fails is accused as before.


**2026-11-30 night, `1.8.4-alpha.8` ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** PASS for the classification, with a SYNTHETIC cut. Four leaves of 10 to 30 s showed no `server unreachable` / `UNDRAINED` / `[SYNC] ... no answer`, but the OS cut no request in any of them (the link died after about 30 s), so no `[SUSPENSION]` line was produced by itself. With 8 requests held by the DevTools Fetch domain and failed (`ConnectionReset`) while the app was off screen: ONE `[SUSPENSION] a request was cut ... (edge 12)`, then `8 request(s) were cut across this suspension` at the first answer, and no `server unreachable`. The same failure injected 1 s after the return, and airplane mode on screen, kept `server unreachable`. **Not closed:** a cut the OS itself makes (a busy account, a longer leave) is still unseen, and two sites still say WARN for a cut: `[LIVE] feed card: no limits` and `[MAIL-SOCKET] ended {"kind":"failed"}`.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the Mi 9T with a busy account, open the app, let a sweep or pending pull start, put the app in the background for 30 s or longer, return, and export the in-app log.
2. PASS: around the `[FOREGROUND] app in the background` edge there is no `[CONNECTIVITY] server unreachable`, `[PENDING] ... UNDRAINED`, `[SYNC] ... got no answer`, `[ROSTER] ... could not be sent` or `[KP] Publication failed` caused by the pause, and ONE `[SUSPENSION] a request was cut by the app's suspension`.
3. With the app on screen switch to airplane mode and send. PASS: `server unreachable` is said once as before.
4. Also check the two sites still at WARN for a cut (`[LIVE] feed card: no limits`, `[MAIL-SOCKET] ended`) and note whether they appear.
