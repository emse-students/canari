## Reading owed - a request cut by the suspension is not a server failure

target: 1.8.4

Built and unit-tested, never run on a device ([offline-and-weak-network](../frontend/offline-and-weak-network.md#a-request-the-suspension-cut-is-not-a-server-failure)).

**On the Mi 9T, with a busy account** (the 1.6.8 log was read on one): open the app, let a sweep or a pending pull start, put the app in the background for 30 s, come back, export the in-app log. **Passes when**, around the `[FOREGROUND] app in the background` edge, the log has NO `[CONNECTIVITY] server unreachable`, `[PENDING] ... UNDRAINED`, `[SYNC] ... got no answer`, `[ROSTER] ... could not be sent` or `[KP] Publication failed` caused by work the pause cut, and instead ONE `[SUSPENSION] a request was cut by the app's suspension` (plus the sum line at the first answer after the return when several were cut) and the info lines of the sites (`cut by the app's suspension`). **And does not hide an outage:** with the app on screen, switch to airplane mode and send a message: `server unreachable` is still said once, as before; and after a return with no answer yet, a NEW request that fails is accused as before.
