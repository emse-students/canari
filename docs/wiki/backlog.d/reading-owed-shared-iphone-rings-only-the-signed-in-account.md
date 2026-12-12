## Reading owed - a shared iPhone rings only the account signed in on it

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: 2 bench test accounts, a web seat caller
reading-procedure: Sign in A on the iPhone, network off, sign A out, network on, sign in B; a web seat calls A; PASS = the iPhone does not ring and the dev chat-delivery log holds "[PUSH_REGISTER] ... took over a destination still listed for user=<A>" at B's registration; a call to B rings.

_2026-12-12: owner rule (c) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): read on production, read-only ([production evidence](../device-readings-1-10-1-prod-evidence.md)): 481 push registrations in the window (about 27 h), 0 errors, but the one takeover is the same-user branch, not the different-user takeover read here; the entry stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-11-29 ([sessions](../sessions.md)). The reading, on dev with the iPhone 12 and two test accounts: sign A in, kill the network, sign A out (the server session stays), restore the network, sign B in; then call A from another device. The iPhone must not ring, and the dev log must carry `[PUSH_REGISTER] ... took over a destination still listed for user=<A>` at B's registration.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. iPhone 12 on the current dev TestFlight build: sign in test account A and confirm its push registered.
2. Network off, sign A out in Settings (the server session stays), network back on, sign in test account B.
3. From a web seat call A. PASS: the iPhone does not ring, and the dev chat-delivery log holds `[PUSH_REGISTER] ... took over a destination` at B's registration; a call to B does ring.

_2026-12-11: read on the iPhone 12 (1.10.1-alpha.3, dev), PARTIAL ([readings](../device-readings-1-10-1-iphone-b2.md)). The takeover half PASSES: after A signed out offline and B signed in, the dev chat-delivery log held the `[PUSH_REGISTER] ... took over a destination still listed for user=<A>` line, and a web-seat call to A did not ring the iPhone. What is LEFT is the control: a call to B (the signed-in account) from the web seat did not ring either in this sitting (1:1 and group, nothing in the syslog and no push line to B in the dev log), so "does not ring" cannot be told from "never rings". Next: place the call to B from a seat that shares a DM with B and read why no push was sent for it._
