## Reading owed - a signed-out iPhone sends no refresh at launch: who still sends one without a credential (2026-12-02)

target: 1.10.1
reading-bucket: G
reading-when: now
reading-fixtures: read-only dev and production core-service logs
reading-procedure: Count `x-canari-refresh=absent` lines on dev (alpha.3 has served it over a day) and on production (the fix is in 1.10.0), naming each caller from client=, origin=, ua=; PASS = no line from an iOS build that carries the fix and every other line named. Optional: cold-start the signed-out iPhone, no refresh request in the syslog.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

Built 2026-12-02 ([sessions](../sessions.md#the-credential-a-client-carries-itself), `recoverSessionWithoutSavedUser`):
the root `load` of a cold start with no saved user no longer sends a refresh where only a carried
credential can exist and none is held. Before, 54 of the 62 `Refresh refused for the NATIVE app ...
x-canari-refresh=absent` lines of 48 h of production `1.8.4` came from iPhones and iPads. Unit tests
prove the decision; the reading is what the server still logs.

**What to read**, once the alpha that carries it has served dev for a day, and again on production
48 h after the stable:

1. Count `x-canari-refresh=absent` in core-service's log over the window (dev, then production).
2. For each remaining line, name its caller from the line's `client=`, `origin=` and `ua=` fields: an
   iPhone or iPad on a build that carries the fix, an older iOS build (expected until it updates), or
   a platform where a cookie can exist (not this fix's population).

**What closes it**: no line from an iOS build that carries the fix, and every other line named. A
line from a fixed iOS build names the caller that still sends it - a new entry, not a closure.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Read-only: on dev, once the alpha carrying `recoverSessionWithoutSavedUser` has served a day, count `x-canari-refresh=absent` in core-service's log over the window; then the same on production 48 h after the stable.
2. For each remaining line, name its caller from `client=`, `origin=` and `ua=`: an iOS build carrying the fix, an older iOS build (expected), or a platform where a cookie can exist.
3. PASS: no line from an iOS build that carries the fix and every other line named. A line from a fixed iOS build is a new entry, not a closure.
4. Cold-start the bench iPhone 12 signed out and read the syslog and dev log for that one launch: expect no refresh request from it.
