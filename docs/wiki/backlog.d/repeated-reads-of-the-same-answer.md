## P2 - the same answer read again and again: what one production day measured and what is left

target: 1.12.0

One day of production logs (GET, per client, 2026-12-16) showed reads that repeat. Built in the pull
request that opened this entry: the `key-package` loop (an `expired` device is asked once per sweep,
not once per group; [key-package-pool](../protocols/key-package-pool.md#how-a-client-reads-a-key-package-404-and-which-answers-retire-an-invitation-floor-127)). Left, each with the reason it was not
touched blind (the avatars item is built: the photo version rides on the presence answer, [core-service](../services/core-service.md#which-faces-exist-asked-once-per-list-2026-10-14)):

1. **`/api/version`: 2 906 requests for 491 clients (~6 each).** Raised by the root layout on mount,
   `focus`, `online` and `visibilitychange`, by the login page, by the settings About page and by the
   publish queue. It is deliberately `no-store` (minimum version and maintenance are decided on it).
   A legitimate reread; making it cheap means a 304 on an unchanged body, which the maintenance
   switch's clock fields may prevent. Measure the body's stability before touching.
2. **`/api/channels/unread-counts`: 1 318 for 270.** Every caller is an event (community load, stream
   back, a clear from another device, a live message that could not be opened). The answer carries
   `asOf`, the server clock, so an ETag can never match; one request per event is the floor. Fewer
   events needs the per-salon opening to say which salon changed, not a batch: a design question.
3. **`/api/mls/groups/:id` 2 056 for 730 distinct, `/api/mls/users/:id/groups` 1 722 for 271 (9 MB),
   `.../user-members` 929 for 220, `.../revoked-leaves` 629 for 344 (2.8 MB).** All are per-group reads
   of a discovery or membership sweep; each already joins a request in flight (`joinInFlight`). The
   remaining repeats are sweeps of the same groups at different times, whose callers decide security
   (membership guards, stray sweeps) on the answer, so none may be served stale. The cheap route is an
   ETag/304 on the delivery service's JSON (Express emits a weak one, nothing disables it) and
   `groups/:id` is read `no-store` only because its `Date` stands for the server clock. Reading owed:
   a dev HAR of one boot to count how many of these are already 304s before deciding.
4. **The `key-package` 200s.** The 200 half of the 344 is one claim per group, which is correct (a
   one-time package is spent per Add). Whether a failing Add spends a package on every sweep (the row
   stays `pending` after a refused commit) needs the device's `[PENDING]` log lines of that day.
