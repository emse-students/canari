## P2 - the app is slow everywhere on a weak link (owner, 2026-11-10): five serial chains cut, the rest designed

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-02: C2's second half is built: the feed row carries `authorFollow`, the chips draw with the posts and a page costs no `follow-statuses` request ([audit](../frontend/weak-network-audit-2026-11-10.md#38-built-2026-11-11---c1-c2-c3-and-the-restore-stop-c4-c7-c8-and-revoked-leaves-re-read)). C8 was already built (#3958, `forms/summaries`) and the thumbnail variant lost most of its case when the chat and post presets went to 1600 px / 0.85 (2026-11-06 and 2026-11-29: a photo is ~150-250 KB, no longer 1.16 MB), so it waits for a measurement of what a feed screen weighs now._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

The owner reopened the weak-network audit closed on 2026-10-14. Measured on dev at 500 ms RTT,
screen by screen ([weak-network-audit-2026-11-10](../frontend/weak-network-audit-2026-11-10.md)):
the stored screens paint in 0-1 round trips, the boot keeps the link busy for 15 serial levels
(~12 s), and a profile, an association page, Pour toi and bookings chain reads that need nothing
from each other.

**Built (one PR):** key-group and absent-conversation status reads asked together (N -> ceil(N/6)
round trips per connection), `avatar-presence` joins the request in flight, the dismissed list
beside the group list, a person's profile extras with the profile, and `push/register`, the
shut-phone reports and the `mls/*` reports off the rate-limit bucket the whole estate shared (the cold-start
`429`).

**Built (second PR, 2026-11-11):** C1, C2 (the blocks with the feed) and C3 (the bell with the
sub-reads), one round trip each; the boot restore stopping at the conversation that finds the link
known down; the request gate checked (API reads never queue behind media, no lane needed) -
[audit 3.8-3.9](../frontend/weak-network-audit-2026-11-10.md).

**Built (third PR, 2026-11-30):** `revoked-leaves` as a `GET` (the server answers the group's device keys
and the revoked ones among them, the client intersects it with its tree and posts only the leaves no
device row covers; the whole-tree `POST` to a server with no `GET` is a dated shim -
[legacy-compatibility](../legacy-compatibility.md)). **Read again 2026-11-30, C7 not built as written:** the
audit's "`users/batch` answers `hasPhoto`" contradicts a standing decision of
[core-service](../services/core-service.md) ("Not on `users/batch`, deliberately": names would wait on
MiGallery's health, a 4 s budget per batch during an outage). It needs that decision reopened, or the
pair removed on the client alone (a presence request waiting for the profile batch has nothing to wait
FOR without the server carrying the fact).

**Owed:**
- the same probe re-run on dev after the pre-release: the boot's level count (15 -> ~11 expected),
  a profile at 2 RTT, and no repeated `avatar-presence`;
- one production read of `[THROTTLE] REFUSED` on `registerPushToken` after
  the release, and the owner's next Android log free of the push `429`;
- the designed items, in the page's ranked order (C8 and C2's follow statuses are built, 2026-12-02): C5 (one bulk read for the per-community key-group
  triplet), the encrypted thumbnail variant (WP-W7 of the first pass), C4 (the key-package path
  reads its device list once), the server halves: C3's slug-keyed sub-reads, C4
  (`register-device` answering the published count), C7 (needs the decision above reopened); and one
  phone reading of the bandwidth share between media and API reads.
