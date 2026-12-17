## P2 - the same answer read again and again: what one production day measured and what is left

target: 1.12.0

One day of production logs (GET, per client, 2026-12-16) showed reads that repeat. Built in the pull
request that opened this entry: the `key-package` loop (an `expired` device is asked once per sweep,
not once per group; [key-package-pool](../protocols/key-package-pool.md#how-a-client-reads-a-key-package-404-and-which-answers-retire-an-invitation-floor-127)). Left, each with the reason it was not
touched blind:

1. **Avatars: 7 774 requests, 3 651 answered 304.** NOT BUILT - nothing the server holds can version
   the URL. The presence answer (`avatar-presence`) is MiGallery's `{ withPhoto: string[] }`: ids only.
   core-service holds an upstream ETag only for a face it has already fetched (500 entries, 1 h), and
   `avatar_choices` carries an `updatedAt` only for "no photo". A URL version built from either would
   be missing for most faces and would change when the cache entry is evicted, i.e. a clock, and a
   missing version cannot be told from "unchanged": the defect of `userAvatarCache.ts`'s header (an old
   photo shown for ever) in another shape. Options, in the order recommended:
   a. **MiGallery's presence answer carries each face's version** (its `photos_id`, the fact its avatar
      route already keys its ETag on): `{ withPhoto: [{ id, v }] }` beside the bare list for older
      cores. Canari core forwards it, the client puts `?v=` in the URL, a versioned URL is `immutable`
      and `private` stays for the answer that depends on the reader (the 403 for a reader with no
      session). Needs a MiGallery change first (another repository), then ~half a day here.
   b. Keep the revalidation and make it cheaper: nothing left to gain, a 304 is already empty.
   c. Accept the 3 minute warm window and the 304s (what is built).
   Note the avatar token in the URL changes every UTC day, so the browser's HTTP cache is per day
   whatever is done here: a version must be added WITH the token, and the cached URL is per day.
2. **`/api/version`: 2 906 requests for 491 clients (~6 each).** Raised by the root layout on mount,
   `focus`, `online` and `visibilitychange`, by the login page, by the settings About page and by the
   publish queue. It is deliberately `no-store` (minimum version and maintenance are decided on it).
   A legitimate reread; making it cheap means a 304 on an unchanged body, which the maintenance
   switch's clock fields may prevent. Measure the body's stability before touching.
3. **`/api/channels/unread-counts`: 1 318 for 270.** Every caller is an event (community load, stream
   back, a clear from another device, a live message that could not be opened). The answer carries
   `asOf`, the server clock, so an ETag can never match; one request per event is the floor. Fewer
   events needs the per-salon opening to say which salon changed, not a batch: a design question.
4. **`/api/mls/groups/:id` 2 056 for 730 distinct, `/api/mls/users/:id/groups` 1 722 for 271 (9 MB),
   `.../user-members` 929 for 220, `.../revoked-leaves` 629 for 344 (2.8 MB).** All are per-group reads
   of a discovery or membership sweep; each already joins a request in flight (`joinInFlight`). The
   remaining repeats are sweeps of the same groups at different times, whose callers decide security
   (membership guards, stray sweeps) on the answer, so none may be served stale. The cheap route is an
   ETag/304 on the delivery service's JSON (Express emits a weak one, nothing disables it) and
   `groups/:id` is read `no-store` only because its `Date` stands for the server clock. Reading owed:
   a dev HAR of one boot to count how many of these are already 304s before deciding.
5. **The `key-package` 200s.** The 200 half of the 344 is one claim per group, which is correct (a
   one-time package is spent per Add). Whether a failing Add spends a package on every sweep (the row
   stays `pending` after a refused commit) needs the device's `[PENDING]` log lines of that day.
