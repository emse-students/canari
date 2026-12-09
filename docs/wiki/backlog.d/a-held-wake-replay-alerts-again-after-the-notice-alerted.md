## P2 - a held wake's own replay draws the real banner and alerts again after the notice alerted

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

_Opened 2026-12-07._

#4566 makes the not-loaded notice announce its queue row, and the page's post recognises it
(`AlertedMessage.coveredByNotice`) and goes silent. The REPLAY of a held wake that later fetches
successfully draws the real banner through its own path (`wakeLineShade(mentionsOnly = true)` and the
replay's draw) and does not read the notice set, so a message whose notice alerted can alert a second
time when its replay succeeds.

**What closes it.** The replay's draw asks `coveredByNotice` for the wake's own `queuedMessageId` and
posts silently when the notice alerted, then forgets the row. Test: a JVM test on the replay's alert
decision where a remembered row yields a silent post, failing without the lookup; then a reading on
the Mi 9T (wake refused, network back, the replay draws the message: no second alert).
