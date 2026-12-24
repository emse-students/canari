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

**BUILT (2026-12-24): `Cache-Control: private, no-cache` on four per-group reads.** `users/:id/groups`,
`groups/:id/user-members`, `groups/:id/revoked-leaves` and `groups/:id/exclusions` carry it
(`utils/revalidate.ts`, asserted by `members.controller.revalidate.spec.ts`; the test fails without the decorators).
Why a 304 is safe: `no-cache` is "store, then ask before every reuse", never `max-age`; the handler (auth guard,
membership check, DB read) still runs on every request, so a refusal still wins and a caller never decides on an
answer older than its request; Express's weak ETag is computed on the exact serialized body, and a body that differs
by user or by `?for=` is a different URL or a different body, so it cannot be a 304 across them. Nginx cannot hide it:
the `/api/mls/` location in `Dockerfile.frontend` sets no `add_header` and no `proxy_hide_header`. What a 304 saves is
wire bytes (a boot of 33 groups: 443 KB of `revoked-leaves` bodies), not the server's reads. **Left alone, on
purpose:** `groups/:id` (its caller reads it `no-store` because the answer's `Date` is the server's clock NOW, which
a 304 would not carry as a fresh fact; no header is added there) and the pull (`no-store`, paging headers).
`users/:id/groups` is read for its `Date` too (`noteServerTime`): a browser merges the 304's own `Date` into the
stored answer, which is still a time after every name the unchanged body returns. **Read 2026-12-24 on dev `1.12.3-alpha.3` (`dev.90caf2c`), W1, two reloads in a row, wire status from `Network.responseReceivedExtraInfo`:** `users/:id/groups` 3 of 3 requests per boot answered 304 with `If-None-Match` sent and an ETag; `groups/:id/revoked-leaves` 33 per boot, 26 answered 304 (INM sent) and 7 answered 200 (no INM sent, see the cause below); `groups/:id/user-members` 16 of 16 304s over two passes of opening 8 conversations; `groups/:id/exclusions` fired once (first boot, 200 with INM sent) and not again, so its 304 is NOT yet observed. Every response of the four families carried `Cache-Control: private, no-cache` and an ETag. `groups/:id` was never requested in a boot or a conversation open, so its unchanged state is read from code only (no decorator on it). **The 7 without `If-None-Match` are the groups whose tree sends the chunked POST, and that is the cause (read 2026-12-24, 3 boots, same 7 every time).** Exactly the 7 groups that also show `GET>POST` in a boot (`postRevokedLeaves`, `mlsDeliveryApi.ts`, "a leaf in neither list is asked through the chunked POST") answer their GET without a validator; the other 26 are `GET` only and 304. Both go to the SAME URL `/api/mls/groups/:id/revoked-leaves`, and an unsafe method on a URL invalidates the stored GET entry of that URL (RFC 9111 section 4.4), so the browser discards the copy the previous boot stored and the next GET carries nothing to revalidate. Their ETag is stable between boots (checked on two reloads), so the body is the same: the 7 are a full 200 per boot only because of the POST, a bandwidth cost of 7 of 33 bodies (about 16 KB on the wire per boot, 1.5 to 2.8 KB each). The request shape of the 7 is identical to the 26 (same headers, no `cache:` option, `initiator: script`), so it is not a code path bypassing the cache and not a different URL. **Not fixed:** a fix is to POST a different path or to stop re-asking leaves the server has no row for on every boot (the POST answers the same thing each time for a leaf with no device row); it is a client change for this entry.

**`exclusions` and `groups/:id`, which gesture (2026-12-24).** Neither fired on a plain boot or on opening eight conversations twice. `exclusions` is read only from `utils/chat/historyEntitlement.ts` (the history exchange: a device answering or asking for history), so its second fetch needs a history exchange in the same group twice, for instance a new device joining a group while a member is online; it fired once on W1's first reload after the HEAL-REVOKE-5 run, 200 with `If-None-Match` sent. `groups/:id` is `getGroupMeta` / `getGroupServerStatus`, fired by the recovery seam (`[READD] ... getGroupMeta -> ok`, every 5 minutes per group that is not ready); no screen of a healthy session reads it, and the group a new device never joins (see the HEAL-REVOKE-5 entry) is the reproducible way to get one. Neither is observed as 304 yet; `groups/:id` stays unchanged by construction (no decorator).

**Same header on four social-service reads (2026-12-24):** the key group's `distribution-group` and `members`, community and salon (see the boot entry in [boot-render-and-load-performance](boot-render-and-load-performance.md)); same reasoning, same safety.

**The three `users/:id/groups` reads of one boot are NOT merged (decided 2026-12-24).** The callers, read from code
(not observed, no HAR kept): the catch-up classification (`loadExistingConversations`, `conversations.ts`), the
connection sweep (`initializeConnection` through `readGroupSweepSnapshot`) and group discovery
(`discoverMissingGroups`, the same seam), plus the DM-merge reader (`serverKindsOf`) when a crossed pair is held.
They run one after another, never at once, so `joinInFlight` cannot merge them, and sharing one answer between them
would hand a snapshot older than the pass to the sweeps whose branches PURGE on absence ("no answer may be served
stale", above). A boot-wide snapshot is exactly the cache this entry refuses; the revalidation above makes the two
repeats a 304 each while every sweep still reads a current list. Revisit only if the 304s do not show on dev.

**The stream-back `unread-counts` cannot join the community load (decided 2026-12-24).** Both already go through
one `countsRequest` and join while one is in flight; the two are 1 to 2.5 s apart, not overlapping. The second is
not redundant: the first was SENT with the stream down, so its answer may not prove last-message ids
(`streamUpAtSend`); only a request sent with the stream up establishes that proof. Skipping either would trade the
proof or the count for 2 KB, and a timer to "wait for the other" is refused by the rule that termination comes from a
proof. Closed as not worth doing.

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
