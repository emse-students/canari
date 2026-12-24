## P2 - the same answer read again and again: what one production day measured and what is left

target: 1.12.3

One day of production logs (GET, per client, 2026-12-16) showed reads that repeat. Built in the pull
request that opened this entry: the `key-package` loop (an `expired` device is asked once per sweep,
not once per group; [key-package-pool](../protocols/key-package-pool.md#how-a-client-reads-a-key-package-404-and-which-answers-retire-an-invitation-floor-127)). Left, each with the reason it was not
touched blind (the avatars item and `/api/version` are built, the latter in [auth](../frontend/modules/auth.md#how-many-get-apiversion-a-boot-and-a-return-cost-2026-12-20): one read per return, readers reuse the held answer, an unchanged body is a 304; the avatars item: the photo version rides on the presence answer, [core-service](../services/core-service-avatars.md#the-version-in-the-address-2026-12-17)):

1. **`/api/mls/users/:id/groups` built in part (2026-12-22): `processPendingInvitations` read the whole list once per ABSENT GROUP, serially, so `joinInFlight` never merged them; one reader per pass now ([group lifecycle](../frontend/modules/chat-group-lifecycle.md)). Reading owed: the same count after the next alpha.** `/api/mls/groups/:id` 2 056 for 730 distinct, `/api/mls/users/:id/groups` 1 722 for 271 (9 MB),
   `.../user-members` 929 for 220, `.../revoked-leaves` 629 for 344 (2.8 MB).** All are per-group reads
   of a discovery or membership sweep; each already joins a request in flight (`joinInFlight`). The
   remaining repeats are sweeps of the same groups at different times, whose callers decide security
   (membership guards, stray sweeps) on the answer, so none may be served stale. The cheap route is an
   ETag/304 on the delivery service's JSON (Express emits a weak one, nothing disables it) and
   `groups/:id` is read `no-store` only because its `Date` stands for the server clock. Reading owed:
   a dev HAR of one boot to count how many of these are already 304s before deciding.
   **Read on dev, 2026-12-24 (1.12.2, web, one test account in 33 groups, request log of CDP `Network` events, HAR not kept; one cold
   boot, then the same page left 5 min):** ZERO 304 in 239 requests: the answers carry a weak `ETag`
   (`W/"..."`) but NO `Cache-Control`, and Chrome never sent `If-None-Match` (two identical `fetch` calls in a
   row both answered 200 with no conditional header). So the "already 304s" premise is false: the validator
   exists and nothing uses it. The lever is `Cache-Control: no-cache` on these routes (what `/api/version` and
   the avatars carry, [auth](../frontend/modules/auth.md#how-many-get-apiversion-a-boot-and-a-return-cost-2026-12-20)), not a new ETag.

   | Route family (one boot) | Requests | Distinct URLs | 200 / 304 | Identical-body repeats | Wire bytes (gzip, with headers) | Body bytes |
   | --- | --- | --- | --- | --- | --- | --- |
   | `GET groups/:id/revoked-leaves` | 33 | 33 | 33 / 0 | 0 | 42 331 | 442 832 |
   | `GET users/:id/groups` | 3 | 1 | 3 / 0 | 2 (same ETag) | 2 908 | 57 480 |
   | `GET groups/:id/exclusions` (second boot only, another rig session was active) | 8 | 6 | 8 / 0 | 2 | 8 310 | 992 |
   | `GET groups/:id`, `.../user-members`, `GET .../key-package` | 0 | 0 | none | none | 0 | 0 |
   | `POST group-rows` (one) / `POST group-rosters` (one) | 1 / 1 | | 201 | | 16 453 / 722 806 | |

   Five minutes idle after the boot added no read of any of these families (only `messages/ack` and `send`,
   from a second rig session on the same account). VERDICTS: **`revoked-leaves`** - one read per group per boot, no
   repeat within a boot, so the production 629-for-344 is repeats ACROSS boots and sweeps: keep as the
   `no-cache` candidate (a boot that changed nothing would be 33 small 304s instead of 443 KB of bodies, 42 KB
   on the wire). **`users/:id/groups`** - three identical reads in ONE boot after the 2026-12-22 fix: still
   one too many; find the second and third caller before any HTTP work. **`groups/:id`, `user-members`,
   `key-package`**: not exercised, a fully joined account has nothing to discover or admit; they need an
   account with absent groups or pending rows, so the item stays for them and the numbers above say nothing
   about them. `group-rows` is one POST per boot: not a repeat, delete from the list.
2. **The `key-package` 200s (code read 2026-12-22).** The 200 half of the 344 is one claim per group, which is
   correct (a one-time package is spent per Add). WHAT THE CODE PROVES: `processPendingInvitations`
   (`utils/chat/actions.ts`) claims the device's package (`fetchDeviceKeyPackage`, a claim, not a peek)
   BEFORE the Add is staged, after the leaf check and the add lock. Any Add that then fails and leaves the row
   `pending` - `admit_refused`, a lost race with no progress (`Epoch moved under the Add`), `AddAbortedError`,
   a generic `Add error` - has spent that package, and the next sweep claims another. A rebuild inside one
   attempt reuses its package, so only a failure that ends the attempt spends one. WHAT CODE CANNOT SAY: how
   often a row stays in one of those states across sweeps (the cost is per failing row per sweep, and nothing
   here shows a chronic one). **Reading owed (device logs of one day, any bench or owner phone):** count, per
   group and device, the `[PENDING] Add of <device> to <group> refused: the server does not admit`, `[PENDING]
   Epoch moved under the Add for <device>` and `[PENDING] Add error for <device>` lines against the `key-package`
   200s of that device in the delivery log. The same (device, group) repeating across sweeps names the leak; the
   fix is then to keep the claimed package for the session (it is unused: no commit merged) and reuse it on the
   next attempt, a design to write with that reading, not before. The premise (still a member, row still
   pending) is also checked only after the claim; moving it earlier saves a package only on a race, so it is
   not worth a second `getPendingInvitations` read per row.

**The `unread-counts` item is BUILT (2026-12-22):** [chat-unread-counts](../frontend/modules/chat-unread-counts.md#a-salons-badge-the-server-counts-this-device-merges). A live event that names a
salon re-reads that salon alone (`GET /api/channels/:channelId/unread-count`); the batch stays for a cold
start, a stream-back, a refused clear and a clear naming several salons. Cross-device staleness is unchanged
(a clear from another device is an event too), so no TTL. **Read on dev, 2026-12-24 (web, two accounts): the
premise of the reading was wrong in both halves.** A cold boot makes TWO `unread-counts` (the community load,
then the stream coming back once the socket is up, 1 to 2.5 s apart, 2 018 bytes each), not one; a message
from the peer into an unopened salon made NO `unread-count` and no batch in the 20 s after, because a frame
that opens is counted locally (+1) and the per-salon read exists only for an arrival that cannot be opened
and for a one-salon clear from another device. That second case (open the salon on a second device of the same account, W1 idle)
was not read: the second owner device did not list the community. Owed: that one gesture, and a look at
whether the stream-back batch right after the community load can join it.

**Readings owed (`/api/version`, built):** on the bench phones, a return from the identity provider's
browser (Custom Tab on Android, ASWebAuthenticationSession on iOS) fires exactly one `/api/version`; and
on the Mi 9T, leaving the app and coming back fires exactly one.
