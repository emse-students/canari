## P2 - Reading owed - The system actor's picture (Canari mark, never "CA"): built, owed its reading

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T bench account, a dev admin-queue or Lydia producer, read-only dev DB
reading-procedure: (b) only: the Android shade push of a system-actor notice shows the mark as large icon, while an association with no logo and an anonymous post push show NO mark. It needs a push that carries the system icon (a form opening reminder or a waitlist promotion from an association with no logo; `form_stale_open` has NO push, it is bell only; admin-queue pushes are content-free by design, `largeIcon=false` is correct) and the two negatives, read in the log line `showSimpleNotification: ... largeIcon=`.

_2026-12-11: (a) PASS on the Mi 9T (bell rows draw the Canari mark, never "CA") and (c) PASS on dev (0 rows); see [the Mi 9T sitting](../device-readings-1-10-1-mi9t-b2.md). Only (b) remains._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**What is built** ([system-actor-avatar](../frontend/system-actor-avatar.md)): one client derivation
(`utils/systemActor.ts`) and one server module (`posts/system-actor.ts`); `Avatar` draws the Canari mark
for the `system` actor; the push carries `iconSystem` for it and Android draws the mark only on that
flag; migration 189 repairs the profile-correction rows stored with an empty actor.

**Owed, taken the day the pre-release is installed** (lead, bench phones and web):
- a `form_stale_open` bell row, a Lydia or admin-queue row and an OLD profile-correction answer show the
  mark (no "CA") on both phones and the web;
- the Android shade push of a stale-open question shows the mark as its large icon, and the push of an
  association with no logo and of an anonymous post shows NO Canari mark;
- migration 189 applied on dev (`SELECT count(*) FROM post_notifications WHERE type LIKE
  'profile_correction_%' AND "actorId" = ''` is 0).

**2026-12-01, `1.8.5-alpha.2` (web):** the Canari mark (and no "CA") on the stale-open and profile-correction bell rows of a seat's notifications list PASS. Owed: the same on both phones, the Android shade push's large icon and the migration-189 count ([readings](../device-verification.md#the-readings-of-2026-12-01-185-alpha2-build-100800502-the-minesweeper-lesson-that-fits-the-mode-picker-the-replay-viewer-the-report-notice-the-member-editor)).

**2026-12-01, `1.8.5-alpha.1`: the bell rows PASS on the web and the iPhone 12** (an admin-queue row and an old profile-correction answer draw the Canari mark, [sitting](../device-verification.md)). **Still owed:** a `form_stale_open` or Lydia row, the Android shade push (the Mi 9T was not offered the build by Play), and migration 189 read on dev.
