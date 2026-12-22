## P2 - the same answer read again and again: what one production day measured and what is left

target: 1.12.2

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
(a clear from another device is an event too), so no TTL. Reading owed: a dev HAR of one boot plus one message
to an unopened salon, showing one `unread-counts` and one `unread-count`.

**Readings owed (`/api/version`, built):** on the bench phones, a return from the identity provider's
browser (Custom Tab on Android, ASWebAuthenticationSession on iOS) fires exactly one `/api/version`; and
on the Mi 9T, leaving the app and coming back fires exactly one.
