## The Alumni duplicate admin notice, owed on both phones (a reading for 1.8.3; owner, 2026-11-26)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

Built: the Alumni duplicates are the fourth admin queue
([admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)): a push
("Doublon Alumni à rattacher", no name) and a bell row to every global admin ONCE when an account an
Alumni sign-in created has an existing account an admin can attach it to (a search by its name finds an eligible one, homonyms included: the lead's reading of D55, [decisions](../decisions/owner-decisions-of-2026-11-27.md)), a live count on the Administration entry and on the
`/admin/alumni-duplicates` row, the item staying counted (as an open merge) until the merge closes, however long the duplicate takes to sign in again ([decision](../decisions/2026-12-09/alumni-admin-page-shows-only-duplicates.md)).
The native side (`social_admin_alumni_duplicate` on Android and iOS, the `admin-alumni-duplicates`
deep-link host) is NOT compiled by the gates that ran here: a `1.8.3` pre-release is what compiles it.

The reading that closes it is a LEAD reading, on dev, on a pre-release that carries the native side, the Mi 9T and the iPhone 12 each signed in as a test admin account: seed ONE `alumni_duplicate_flags` row on dev (a reversible dev write), then:

1. Each admin phone rings ONE push reading "Doublon Alumni à rattacher", no name, on the `social_admin_alumni_duplicate` channel; its tap opens `/admin/alumni-duplicates` (the `admin-alumni-duplicates` deep link); the bell shows the row; the dashboard tab, the Administration row and the queue row show the count.
2. One admin marks it for a merge: the other phone's count does not move (the open merge counts), the bell row is gone at its next load, and the page lists it under the open merges. Cancelling the mark drops it back to a waiting duplicate (same count) and rings NO new push.
3. Opening the page again never rings a second push for the same duplicate.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT taken.** The signed-in account is not an admin (`mayOpenAdmin:false`), so it cannot receive the duplicate admin notice; it needs a test admin account on the phone and one seeded flag row on dev.
