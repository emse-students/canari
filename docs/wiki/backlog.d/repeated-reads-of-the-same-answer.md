## P2 - the same answer read again and again: what one production day measured and what is left

target: 1.12.1

One day of production logs (GET, per client, 2026-12-16) showed reads that repeat. Built in the pull
request that opened this entry: the `key-package` loop (an `expired` device is asked once per sweep,
not once per group; [key-package-pool](../protocols/key-package-pool.md#how-a-client-reads-a-key-package-404-and-which-answers-retire-an-invitation-floor-127)). Left, each with the reason it was not
touched blind (the avatars item and `/api/version` are built, the latter in [auth](../frontend/modules/auth.md#how-many-get-apiversion-a-boot-and-a-return-cost-2026-12-20): one read per return, readers reuse the held answer, an unchanged body is a 304; the avatars item: the photo version rides on the presence answer, [core-service](../services/core-service-avatars.md#the-version-in-the-address-2026-12-17)):

1. **`/api/channels/unread-counts`: 1 318 for 270.** Every caller is an event (community load, stream
   back, a clear from another device, a live message that could not be opened). The answer carries
   `asOf`, the server clock, so an ETag can never match; one request per event is the floor. Fewer
   events needs the per-salon opening to say which salon changed, not a batch: a design question.
2. **`/api/mls/groups/:id` 2 056 for 730 distinct, `/api/mls/users/:id/groups` 1 722 for 271 (9 MB),
   `.../user-members` 929 for 220, `.../revoked-leaves` 629 for 344 (2.8 MB).** All are per-group reads
   of a discovery or membership sweep; each already joins a request in flight (`joinInFlight`). The
   remaining repeats are sweeps of the same groups at different times, whose callers decide security
   (membership guards, stray sweeps) on the answer, so none may be served stale. The cheap route is an
   ETag/304 on the delivery service's JSON (Express emits a weak one, nothing disables it) and
   `groups/:id` is read `no-store` only because its `Date` stands for the server clock. Reading owed:
   a dev HAR of one boot to count how many of these are already 304s before deciding.
3. **The `key-package` 200s.** The 200 half of the 344 is one claim per group, which is correct (a
   one-time package is spent per Add). Whether a failing Add spends a package on every sweep (the row
   stays `pending` after a refused commit) needs the device's `[PENDING]` log lines of that day.

**Decided for item 1 (unread-counts), built in a later PR (lead, reversible).** One request per event
is the floor of the batch; the cut is to make the event carry what changed. The live frame that raises
the event names the salon (it already knows it), the client re-reads ONLY that salon's count (a
per-salon read the service has to offer), and the batch stays for a cold start and a stream-back.
Cross-device staleness is unchanged (a clear from another device is an event too), so no TTL.

**Readings owed (`/api/version`, built):** on the bench phones, a return from the identity provider's
browser (Custom Tab on Android, ASWebAuthenticationSession on iOS) fires exactly one `/api/version`; and
on the Mi 9T, leaving the app and coming back fires exactly one.
