## Reading owed - Audiences of associations, lists and institutions - built, in production since `v1.2.0`

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built and in production since `v1.2.0` (WP-A #1582, WP-B #1584, #1593, WP-C #1606, #1608); decisions and as-built on [profiles-and-access](../profiles-and-access.md#the-audiences-chantier---the-decisions-user-2026-10-07-moved-from-the-backlog-2026-10-08). Owed:

- The on-device look at the Audience tab, the profile campus prompt and the `/admin/read-access` grid.
- Check 2 of the dev read-grants checks (no personal post) end to end: it needs a personal post by a gardanne account, and `canari-test-epsilon`'s credentials are not in the rig's `test-accounts.json` (user: add them there, never on a command line).
