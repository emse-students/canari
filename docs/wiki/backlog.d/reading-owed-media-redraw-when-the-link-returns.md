## Reading owed - media that failed offline redraw by themselves when the link returns

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: bench account with pictures in a DM, a reel, a commented post
reading-procedure: Mi 9T, airplane mode on, open the shared-media panel, a reel and a comment thread whose pictures were never loaded (a picture already seen is served from the cache and never fails); airplane off, touch nothing; PASS = every failed picture draws within seconds.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built in #4548 ([sessions](../sessions.md)): the `authToken` prop chain is gone, and media that
failed `unreachable` redraw through one shared retry (`retryMediaOnReconnect`). The helper is unit
tested; no test drives a real component through offline, failure and reconnect. On the first alpha
carrying it, on the Mi 9T: (1) airplane mode, cold launch, unlock; open the feed, a conversation
with pictures and its shared-media panel, a reel and a comment thread with a picture. (2) Turn the
network back on and touch nothing: every picture that failed draws within a few seconds. (3) The
log shows one "media waiting for the link" line and one "link back" line for the episode, not one
per card.

Re-targeted for the first 1.9.0 alpha carrying the connectivity fix (#4553): the 2026-12-07 reading
on alpha.7 was taken on a build that still ran the reconnect twice, so it does not count. Add to
step (3): the log shows ONE `link back` line for the episode and NO `media waiting for the link`
line after it (no media retry spent against a dead link); the `online` hint itself emits nothing,
the first answered request does.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Mi 9T on a build carrying #4553 (the current dev alpha): enable airplane mode, force-stop and cold-launch the app, unlock.
2. Open the feed, a conversation with pictures and its shared-media panel, a reel and a comment thread with a picture (they fail as unreachable), then disable airplane mode and touch nothing.
3. PASS: every failed picture draws within a few seconds; the log shows exactly ONE `link back` line for the episode and no `media waiting for the link` line after it.

_2026-12-12: alpha.5 on the Mi 9T, [conversation half PASSED](../device-readings-1-10-1-mi9t-alpha5.md); owed: feed, shared-media panel, reel, comment thread._

_2026-12-12: alpha.6 on the Mi 9T, the feed half PASSED: a never-loaded picture showed "Connexion impossible" offline and drew by itself about 4 seconds after airplane mode went off, with no touch ([page](../device-readings-1-10-1-mi9t-alpha6-b2.md)); the release build writes no console line to logcat, so the ONE "link back" line is unreadable there; owed: shared-media panel, reel, comment thread (need never-loaded media) and the log line (needs a debug build or the in-app log)._
