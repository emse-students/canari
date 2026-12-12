## Reading owed - Audiences of associations, lists and institutions - built, in production since `v1.2.0`

target: 1.10.1
reading-bucket: C
reading-also: D,E
reading-when: now
reading-fixtures: platform-admin web seat, both phones on dev, a gardanne account and the epsilon test account
reading-procedure: Only what is left of the 2026-12-11 procedure: both phones (Association Audience tab, profile campus prompt), the web Audience tab, and check 2 (needs the epsilon test account credentials).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built and in production since `v1.2.0` (WP-A #1582, WP-B #1584, #1593, WP-C #1606, #1608); decisions and as-built on [profiles-and-access](../profiles-and-access.md#the-audiences-chantier---the-decisions-user-2026-10-07-moved-from-the-backlog-2026-10-08). Owed:

- The on-device look at the Audience tab, the profile campus prompt and the `/admin/read-access` grid.
- Check 2 of the dev read-grants checks (no personal post) end to end: it needs a personal post by a gardanne account, and `canari-test-epsilon`'s credentials are not in the rig's `test-accounts.json` (the lead adds them there, never on a command line).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the Mi 9T and the iPhone 12 (dev build), open the Audience tab of an association page, the profile campus prompt and, as a platform admin on the web, `/admin/read-access`; PASS: each renders, no console error, and the grid lists the named read grants.
2. Add the credentials of `canari-test-epsilon` to the rig's `test-accounts.json` (a test account is the lead's) and run check 2 of the dev read-grants checks ([profiles-and-access](../profiles-and-access.md#nominative-read-grants-as-built-wp-c-2026-10-08)): a personal post by a gardanne account. PASS: the granted reader never sees a student's personal post.
3. Record each in a sitting of [device-verification](../device-verification.md) and delete this entry on PASS.

**Taken on dev, 2026-12-12.** Taken on dev: /admin/read-access as a platform admin renders and the grid lists named read grants; the only console error is the documented Cloudflare inline-script CSP report. Verdicts: [device-readings-1-10-1-web-fixtures-2](../device-readings-1-10-1-web-fixtures-2.md).

**Taken on the Mi 9T, 2026-12-12 (1.10.1-alpha.6, dev).** The "Qui voit cette page" block of the association Profil section renders as a platform admin (both campus choices, the campus picker, the save control and the grid link), nothing cut off ([verdicts](../device-readings-1-10-1-mi9t-alpha6.md)). Still owed: the profile campus prompt (it only shows for an account whose profile holds no campus, and no test account is left in that state), the iPhone 12 look, and check 2 (needs `canari-test-epsilon` in the rig).
