# Weak-network audit, second pass: every screen's round trips, measured on dev - 2026-11-10

> **Request (owner, 2026-11-10, `1.6.9`):** *"les performances de l'app sont toujours nulles avec une
> connexion mauvaise. Pas que les messages lents, mais lenteur dans toute l'app. Peut-etre du
> parallelisme manquant."* The weak-network audit was closed on 2026-10-14; **the owner reopened it
> on this date.** The first pass is [offline-and-weak-network](offline-and-weak-network.md) (the send
> path, the cold start, the outbox); this page is the SCREENS: what each one waits for on a slow
> link, which waits are serial without needing to be, and what was fixed.

**The rule this page applies.** On a weak link the cost of a screen is *latency x the number of
SERIAL round trips*, not bytes: at 500 ms RTT every `await` that does not need the previous answer
costs half a second. So each screen below is counted in round trips (RTT) to its first usable paint
and to quiet, and each serial chain is named by its cause (file:line).

## 1. Method, and what it cannot see

- **Estate:** `dev.canari-emse.fr` (`1.6.9-alpha.8`), never production. One harness Chrome profile
  already signed in on dev with a sandbox account (4 communities, ~15 conversation rows, small
  histories), driven over raw CDP by a throw-away probe: `Network.emulateNetworkConditions`
  (**500 ms latency, 50 kB/s each way**, a bad-3G link) and `Debugger.setAsyncCallStackDepth` so
  each request carries its async initiator stack. Unthrottled runs give the shape at zero latency.
- **Navigation is client-side** (a link click, as a tap would), the HTTP cache warm (the native app
  embeds its frontend, so a cold HTTP cache is a web-only cost, covered by the first pass).
- **"Depth" is inferred:** a request is one level below another when it starts within 80 ms of that
  one's end. A coincidence can inflate it, so every chain this page calls serial was confirmed from
  its initiator stack and then from the code.
- **Blind spots:** CDP does not shape the gateway WebSocket; the sandbox account has 4 communities
  where the owner's has ~10 and ~45 conversations, so the per-community and per-group costs below
  are measured per unit and multiplied, never assumed; Android's `plugin-http` is invisible to CDP
  (the owner's in-app log of `1.6.9`, read by the lead, stands in for it - section 4).

## 2. Per screen, measured (500 ms RTT, 50 kB/s, warm cache)

| Screen | API requests | First usable paint | Serial RTTs to paint | Quiet after | Serial RTTs to quiet |
| --- | ---: | --- | ---: | --- | ---: |
| **Cold start** (reload `/chat`) | 72 (+ presence) | list at **3.1 s** (shell 1.6 s) | 3 (document, `auth/refresh`, first reads) | **11.6 s** | **15** |
| Feed - Associations | 12 | 0.35 s (stored page) | 0 | 1.3 s | 2 |
| Feed - Pour toi | 9 | 0.6 s skeleton, cards 1.4 s | 1 | 1.7 s | **3** |
| Feed - Campus | 3 | 1.5 s | 1 | 1.0 s | 1 |
| Notifications | 3 | 0.3 s (stored) | 0 | 0.9 s | 1 |
| Associations directory | 1-2 | 0.8 s | 1 | 0.6 s | 1 |
| **An association's page** | 7 | 3.3 s | **2** | 3.8 s | **3** |
| Bookings | 3 | 0.6 s (spinner before) | 1 | 1.1 s | **2** |
| Agenda | 2 (+3 media) | 1.5 s | 1 | 1.4 s | 2 |
| Communities rail | 0 | 0.2 s | 0 | - | 0 |
| Open a DM / group | 2 | 0.2 s (local) | 0 | 0.65 s | 1 |
| Open a salon (not yet loaded this session) | 5 | 0.65 s (messages) | 1 | 2.3 s | **4** (background key-group chain) |
| **A person's profile** | 8 | 2.0 s header | 1 | **4.2 s** | **5** |
| Own profile | 7 | 1.4 s | 2 | 2.0 s | 2 |

Asset weight on the FIRST web visit of a screen (route chunks, unthrottled run): Feed 121 kB in 32
files, Bookings 61 kB, Notifications 15 kB, a profile 21 kB - 1-2.5 s at 50 kB/s, once per session,
web only. A first DM open also fetches `emoji-data-fr.json` (68 kB, 1.4 s at 50 kB/s), off the
critical path. The feed's first visit pulled a **1.16 MB** `GET /api/media/<id>` (a post's full
image), 23 s of the whole pipe at 50 kB/s - R11 of the first pass (no thumbnail variant of an
encrypted image), still the largest single cost on a thin link.

**What the table says.** Every screen whose data is stored on the device (feed, notifications,
conversations, communities) paints in 0-1 RTT: the local-first work holds. The slowness the owner
feels is (a) **the boot**, 15 serial round trips that keep the link busy for ~12 s after the list is
drawn, and everything tapped during that window queues behind it; (b) **the screens that still
chain reads that need nothing from each other**: a profile (5), an association (3), Pour toi (3),
bookings (2).

## 3. The serial chains, and their causes

### 3.1 The boot (cold start, 15 levels)

Levels as measured, with the code behind each:

```
 1.7 s  L1  POST auth/refresh ................................ the session
 2.2 s  L2  workspaces/user/me, users/batch, announcement, help-seen, birthday, avatar-presence,
            devices/<self> (isDeviceRevoked)
 3.1 s  L3  per community: workspace/:id/user/me (salons) || workspaces/:id/distribution-group
            notification-preferences, sibling-status, sessions/current/device, birthdays/today
 3.9 s  L4  per community: workspaces/:id/members (key-group roster, needs the group id)
            avatar-presence x4 (SAME ids)  <- cause 3.3
 4.5 s  L5  per key group: POST groups/:id/revoked-leaves
 5.1 s  L6  devices/<self> again (fetchPrekeyCount), members?presence=1, unread-counts (2nd)
 5.9 s  L7  POST register-device
 6.4 s  L8  devices/<self> a third time (listOwnPrekeys), users/<id>/groups
 7.2 s  L9  POST group-rosters (stray-leaf sweep, one batched read)
 7.8 s  L10-L13  GET groups/:id  x4, ONE AFTER ANOTHER  <- cause 3.2
10.4 s  L14 invitations/pending, users/<id>/groups (discovery), POST graine/live-sessions
11.0 s  L15 users/<id>/dismissed-groups  <- cause 3.4
```

The list is drawn at L2-L3 (3.1 s); L4-L15 are background, but at 50 kB/s and with requests
queued behind each other they are what a tap during the first ten seconds waits behind.

### 3.2 FIXED - every key group's server row was read one at a time, at every connection

`forgetGroupsAbsentFromServer` (`utils/chat/groupSweep.ts`) walks the local MLS groups the server's
`getUserGroups` did not name and asks `reconcileAbsentLocalGroup` -> `GET /api/mls/groups/:id` for
each, **awaiting each before the next**. Every community's and private salon's key-distribution
group is excluded from `getUserGroups` by construction, so this list is one entry per community at
EVERY connection: 4 reads = 2.6 s here, and **N x RTT** in general - ~10 communities = 5 s at
500 ms. The sibling loop in `discoverMissingGroups` (`utils/chat/actions.ts`, one status read per
absent conversation row) had the same shape.

**Fix:** the reads are independent questions (no MLS state touched), so they are now asked
together, at most `NETWORK_READ_CONCURRENCY` (6) at once - `forEachBounded` and the constant in
`utils/boundedConcurrency.ts`, ONE bound shared by the history elections, this sweep and discovery -
and the answers are ACTED on one by one in the original order: every forget, purge and retirement
stays sequential. **Saving: N - ceil(N/6) RTT per connection** (3 RTT = 1.9 s on the bench account,
~8 RTT = 4 s on a ten-community account).

**Every item runs.** `forEachBounded` catches per item, logs it with the item's id and returns the
failures once every item has settled - so one read that throws never stops the others, and nothing
is still running after the pass resolves. Each caller decides what a failure costs: the sweep KEEPS
a group whose read threw (forgetting is destructive and is done only on an answer), the history pass
leaves the group owed for the next connection, and discovery rethrows at that conversation's turn,
where its sequential loop threw. Discovery does not ask about a dismissed conversation (it is purged
unasked), and a row that arrives during the reads is asked at its turn in the loop.

Tests: `boundedConcurrency.test.ts` (the bound after every release, item 2 of 5 throwing while 3-5
still run, nothing settles early), `groupSweep.test.ts` (all four on the wire before the first
answer, forgets in snapshot order when answered in reverse, the bound after every release, a thrown
read keeping its group), `actions.discovery.test.ts` (concurrent status reads, a dismissed row never
asked, a late row asked once).

### 3.3 FIXED - `avatar-presence` asked five times for the same faces

`avatarPhotoPresence` (`utils/avatarPresence.ts`) coalesces the ids asked in ONE turn of the event
loop and remembers ANSWERS, but had no memory of a request in flight: the conversation tiles, the
members list and the salon rows mount in separate turns, so each turn opened its own request for the
same ids. Measured: 5 identical requests in 30 ms, answered at 4.3, 4.8, 5.4, 6.0 and 6.6 s on the
thin link. The owner's log counted **568** `avatar-presence` in 4 days.

**Fix:** an in-flight map per id: a face asked while its answer is on the wire joins that request.
The entry lives exactly as long as the request (no clock); a reader change drops it and an answer
asked for the previous reader is never remembered for the next. **Saving: 4 requests per boot, and
the 2.3 s their serial answers occupied.** Tests: `avatarPresence.test.ts`.

### 3.4 FIXED - the dismissed-groups read waited for the group list

`discoverMissingGroups` read `users/:id/groups` and only then `users/:id/dismissed-groups`, though
the second needs nothing from the first. It now leaves beside it, and is consulted only when the list
may be believed, as before. **Saving: 1 RTT at the end of every discovery.**

Starting it early must not make a dead link noisier: the read used to warn on its own failure, so a
boot whose group list failed too would warn about a list nothing reads. It now returns a typed
`DismissedGroupsRead` (`listed` / `refused` / `failed`, the last saying whether it was a transport
failure) and logs nothing; discovery says the failure on the branch that uses the list - a refusal
or an unexpected failure at warn, a dropped link at debug. Tests: `mlsDeliveryApi.dismiss.test.ts`,
`actions.discovery.test.ts` (no line on a dead link, one line for a refusal).

### 3.5 FIXED - a person's profile was five round trips deep

`routes/profile/[id]/+page.svelte` awaited the profile, then `memberships`, then `role-history`, then
`parrainage`, each after the previous: memberships at 2.5 s, role history at 3.1 s, the entourage at
3.6 s, the badges after that at 4.2 s. The three reads need only the id, so the page loads through
`readProfileWithExtras` (`lib/profile/profileExtras.ts`), which sends them BEFORE the profile read by
construction; the page applies them once the profile is in. **Saving: 3 RTT (~1.6 s) per profile
visited.** The cost, taken knowingly: a profile that turns out unreadable, or a page left before it
answers, has spent three small reads whose answers are dropped. Tests: `profileExtras.test.ts` (the
three extras on the wire while the profile read is held unanswered).

### 3.6 FIXED (server) - `POST /mls/push/register` shared ONE rate-limit bucket with the whole estate

The owner's log: `[Push] FCM token registration failed HTTP 429` three times in 5 s at a cold start.
The client does not register more than once per start in parallel (`registerPushToken` joins the
request in flight); three callers (`+layout.svelte`'s effect, `sessionAuth.ts:2084`,
`promoteOfflineSession.ts:118`) each RE-register after a failure, which is what turned one 429 into
three. The 429 itself is the server's: the route used the stock `ThrottlerGuard`, which keys on
`req.ip` - and chat-delivery is only reached through the nginx container, so `req.ip` is nginx for
EVERY request (`client-ip-throttler.guard.ts` says so). Its quota, 10 a minute (`app.module.ts`),
was therefore one bucket for every phone of the estate: a few phones starting in the same minute
were enough. Other session routes and the two shut-phone reports (`blind-banner`, `channel-read`)
sat on the same bucket.

**Fix:** a throttler counts on the key the guard BEFORE it proved. A session route counts per user
(`@UseGuards(HeaderAuthGuard, UserThrottlerGuard)`, the pair `/mls/send` already used); the two
shut-phone reports count per user after their push secret is proven (`@UseGuards(PushSecretGuard,
PushSecretThrottlerGuard)`, as `wake` and `key-group-join` do - the handlers no longer re-check the
secret); only a route that proves nobody (the GIF relay) counts per address. Every throttler guard
refuses through one `refuseThrottled` (`guards/throttle-refusal.ts`): a coded `429` and a
`[THROTTLE] REFUSED` line. `throttle-keys.spec.ts` reads every controller `AppModule` mounts and
asserts that no handler names the stock guard and that each throttler follows its prover, and drives
each of the three guards to its refusal. **Owed:** one production read of the `[THROTTLE] REFUSED`
rate after the release.

### 3.7 NOT FIXED here, described - the chains left

| # | Chain | Cause | Fix designed | Saving |
| --- | --- | --- | --- | --- |
| C1 | Bookings: `managed` after `mine` + `spaces` | `EditBookingsTab.svelte:50` reads `listManagedSpaces` in its own mount, and the tab is mounted only when the page's two reads ended (`routes/bookings/+page.svelte`, `{#if loading}`) | start `listManagedSpaces` in the page's `load()` beside the other two and hand the rows to the tab. **The booking planner is being edited in parallel; left to that work** | 1 RTT |
| C2 | Pour toi: `posts` -> `follow-statuses` + `blocks` + `users/batch` + `avatar-presence` -> avatar | the cards decide who to resolve from the page's answer; `blocks` needs nothing from it | read `users/me/blocks` once per session with the feed request (it is the reader's own list), and have `GET /api/posts?feed=foryou` carry the follow status of its authors. **Feed cards are being edited in parallel** | 1 RTT |
| C3 | An association's page: `slug/:slug` -> {members, products, partnerships, follow-status} -> `bells/association/:id` | every sub-read is keyed by the id the slug read returns; the bell mounts after the follow status | sub-routes that accept the slug, or one `GET associations/slug/:slug?include=...`; mount the bell beside the follow status | 1-2 RTT |
| C4 | Boot: `devices/<self>` read three times in series (`isDeviceRevoked`, `fetchPrekeyCount`, `listOwnPrekeys`), `register-device` between the 2nd and 3rd | the key-package publication path asks the server what it just learnt; MLS code, not touched in this pass | one read whose answer the publication path carries to its two later questions; or `register-device` answering the published count | 2 RTT |
| C5 | Boot: per community `distribution-group` -> `members` -> `revoked-leaves` (3 levels, ~10 communities at once) | the key-group roster pass needs the group id, then the roster, then asks which leaves are revoked (`rosterReconcile.ts`) | a server bulk read, "my communities with their key-group refs and rosters", in ONE request; the salon rows already do not wait for it (F3, [community-open-budget](community-open-budget.md)) | 2 RTT and ~30 requests per boot |
| C6 | Salon open: `members?presence=1` -> `distribution-group` -> `mls/send` x2 after the messages | the departure committer / seed path after the page | background, not on the paint path: left | - |
| C7 | `users/batch` and `avatar-presence` fired in pairs for the same ids (271 and 568 in the owner's log) | two questions about one face, two endpoints | REFUSED (owner, 2026-12-28: names never wait on MiGallery, the separate request stays): `users/batch` would answer `hasPhoto` in each profile; `avatar-presence` remains for the faces with no profile read | 1 request per face batch |
| C8 | Feed form cards: `GET /api/forms/:id` + `/check` per card (~127 each in the owner's log) | one card, two reads, per form (`forms/api.ts:526`) | the post's feed row carries the form summary and the reader's answer state | 2 requests per card |

### 3.8 BUILT (2026-11-11) - C1, C2, C3 and the restore stop; C4, C7, C8 and `revoked-leaves` re-read

**2026-12-02 update.** C2's second half is built (below, "Built 2026-12-02"). **C8 was built before this
page was last read** (`GET /api/forms/summaries`, one batched request for every attached form of a page,
`forms/formSummaries.ts`, #3958): the 127 + 127 per-card reads are gone, and the "not built" bullet on
C8 below is history.

Counted on a fake network (vitest, no clock), the unit being the serial level a read leaves at.

| Chain | Before | After | Test |
| --- | --- | --- | --- |
| C1 bookings: `managed` read by the tab | level 2 (after `mine` + `spaces`) | level 1, beside them: **-1 RTT** | `routes/bookings/page.reads.svelte.test.ts` |
| C2 Pour toi: `users/me/blocks` | level 2 (when the first chip mounts, after the posts) | level 1, issued by the route `load` beside `listPosts`: **-1 RTT**; the cached read is shared with every later chip | `routes/posts/page.load.test.ts` |
| C3 association: `bells/association/:id` | level 3 (the bell mounts when the page leaves its spinner) | level 2, beside members, products, partnerships and the follow status: **-1 RTT** | `AccountBell.svelte.test.ts` |
| Restore, link drops mid-pass | N dead history reads + N warns after the drop | the first conversation that finds `connectivity.isOffline` stops the pass, owes it and the rest to the reconnect, ONE `[CATCHUP]` line | `restoreUnreachable.test.ts` |

How: the page starts the read and hands the PROMISE to the component that draws it (`managed` on
`EditBookingsTab`, `takeInitial` on `AccountBell`, a taker the page empties once used), which awaits it instead of asking again; a refusal
surfaces where the component already handled it, and the page attaches a no-op `catch` so it is never
an unhandled rejection before the component mounts. Nothing is a timer.

**Not built, and why (read again 2026-11-11).**

- **C2's second half** (`follow-statuses` carried by `GET /api/posts?feed=foryou`) needs a
  social-service change: the author ids exist only in the answer. Designed, owed. (**C3's slug-keyed
  reads are built since 2026-12-27**, below.)
- **C4** is smaller than written: `reconcilePublishedKeyPackages` (the `prekeys/list` read) is already
  `void` in the background, beside the group sweep, so the serial chain is `prekeys/count` ->
  `register-device` (the count decides whether to mint, the register carries the package). Cutting
  that pair needs `register-device` to answer the published count, a chat-delivery change to MLS
  key-package code; `isDeviceRevoked` is a third, independent question already at level 2.
- **C7, C8** need the server to carry `hasPhoto` in `users/batch` and the form summary in the feed
  row.
- **`revoked-leaves` as `GET`:** equivalence checked against `getRevokedLeaves` - the answer is the
  banned devices of the group's bound users (device rows, seats, `revoked_device_groups`), which the
  client intersects with its tree by `lower(user):device`. It needs the route, a client falling back
  to the `POST` for an older server (a shim with a removal date in
  [legacy-compatibility](../legacy-compatibility.md)) and a spec: a server change of its own.

**Built 2026-12-02 - C2's second half: the feed row carries where the reader stands with its author.**
`GET /api/posts` adds `authorFollow` (`accepted` / `pending` / `none`) to each row serving a person
author, read at serve time with ONE `userFollowStatuses` call (cached pages included, never stored with
them), and `listPosts`' live answer hands it to the follow ledger (`follows/servedFollows.ts`) so the
"Suivre" chips draw with the posts. Counted on a fake network (vitest, requests not a clock):
`followState.served.svelte.test.ts` - a page of three authors costs **0** `follow-statuses` requests
(before: 1, one level behind the posts, ~1 RTT: ~500 ms at this audit's 500 ms RTT), and an author the
page did not state (an older server) is asked as before. Server: `posts.service.author-follow.spec.ts`.
A chip also waits for the reader's blocks, read beside the page since C2's first half, so both now
leave at level 1. Owed: the dev reading under DevTools throttling (the chip appearing with the first
cards on Pour toi), with the next pre-release.

**Built 2026-11-30 - `revoked-leaves` as a `GET`.** `GET mls/groups/:groupId/revoked-leaves` answers
`{ revoked, held }`: `held` the canonical key of every ACTIVE device row of THIS group (a pending one is not disclosed; its leaf goes to the `POST`),
`revoked` the devices under an active revocation among them and among the exact devices a
revocation recorded as having held it. The client (`fetchRevokedLeaves`) intersects it with its tree
under `canonicalIdentity` (user half ASCII-folded, as `mls-core` and the server's
`canonicalDeviceKey`), and asks the `POST` about the leaves outside `held` only - usually none, so
the ordinary pass uploads nothing.

**Why `held`, and why the `POST` stays (review of 2026-11-30).** The second draft named only the
revoked devices the group held and dropped the `POST`; review showed revoked leaves that really are
in a tree with no row and no held record - a lost phone gone pending, its row deleted after 14 days
by `runStalePendingCleanup`, then revoked; an Add whose Welcome never arrived; a device GC or PIN
reset that purged without `recordKeyGroupsHeld`; revocations before migration 041; an old client's
commit with no `admits`. The `POST` binds the whole user and named them; the `GET` cannot without
listing every revocation of every member (the first draft, which also measured LARGER than the
`POST`). So the server says which device keys its answer covers, and only the leaves outside that
set travel. GET plus POST of the remainder equals the `POST` of the whole tree, leaf for leaf
(`members.controller.revoked-leaves.spec.ts`, case `bob:b-old`); disclosure stays the group's own
device rows (charter principle 1). Over 5000 rows the `GET` answers `413` and the client posts the
whole tree; a server without the route answers `404` and the client posts the whole tree for the
session (a dated shim). Pinned also by `mlsDeliveryApi.revokedLeaves.test.ts`.

**Measured on dev (read-only `GROUP BY`, 2026-11-30)**, largest key group (39 device rows, 4 users):
the `POST` body is about 5.9 kB (39 identities x ~150 B); the first-draft `GET` named 61 revoked
devices, about 10.7 kB; the exact-device `revoked` names 2 devices, about 0.35 kB. The `held` list
now added is the size of the old body (~5.9 kB there, ~150 B per device row) but travels DOWN,
gzipped by nginx (`gzip_types application/json`; a device id embeds its user's hex, so it
compresses), instead of being uploaded and buffered to a temp file before the server can answer. Not
re-measured after `held`, and not measured on a phone: owed, with the rig's boot probe below.

### 3.9 The request gate, investigated (owner's question, 2026-11-11)

*Can a slow media request hold a slot that a screen's small API read waits behind?* **No, in the app.**
`mediaRequestGate` (3 slots) is entered by media bytes only (`mediaBlobCache`, `segmentedMediaReader`);
every API read goes `apiFetch` -> `trackedFetch` -> `fetch` and touches no gate, so an API read has no
queue to wait in. A slot is held from the request's start to its RESPONSE HEAD (the gated task returns
the live `Response`; the body is read after the slot is freed), so a slow body holds none; a media
request whose head never arrives (media has no head deadline) holds one of three slots and delays other
MEDIA only. What remains is the wire: three media transfers share the link's bandwidth with the API
reads, which no app queue decides and the cap of three bounds. So no API lane was added and no deadline
shortened; `requestGate.apiLane.test.ts` pins the property (a real `trackedFetch` read leaves at once while the real gate is saturated; a
saturated gate queues only its own kind; the slot is freed at the head). Not measured on a phone: the
bandwidth share on a real 3G link is owed (a feed with sixty thumbnails, an API read timed beside it).
Also fixed in `requestGate.ts`: a needless spread (`unicorn/no-useless-spread`) the lint printed.

### 3.10 BUILT (2026-12-29) - C5: the key-group reads of a cold boot are one request

(Decision, lead, reversible, [2026-12-29](../decisions/2026-12-29/slow-links-c5-bulk-key-group-read.md).)
`GET /api/channels/workspaces/key-group-reads?ids=` answers, per community, `{ groupRef, members,
revokedLeaves, revokedLeavesTooLarge, refusal }`: the key group's id and epochs (never its GroupInfo, which
is the capability to external-join), the roster exactly as `workspaces/:id/members` serves it, and the
revocation listing exactly as `GET mls/groups/:id/revoked-leaves` serves it (social-service asks chat-delivery's
internal `POST mls/revoked-leaves-lists` once per slice; one reader, `readRevokedLeavesListing`, sits behind the
member route and the internal one). Each item is its own verdict, as in `boot-reads`.

**What it replaces, and what it does not.** A roster pass read `members` then `revoked-leaves` (two serial
levels, per community). It does NOT replace the join's read of the reference (it carries this device's seat and
stays after MLS is ready, the GRP-4 order) or `key-group-versions` (a converged resume still skips the pass and so
asks nothing). **It is asked by the first pass that runs**, never when the load starts: a resume whose
communities all skip sends none, and one request then covers every community of the load
(`CommunityBootReads.takeKeyGroupRead`: the plan lives in the load's own handle, cleared by its release).
**NO SERVICE-WIDE SLOT** (deep review of #5528): the walk hands the handle's reader to ITS OWN roster pass
(`ensureCommunityDistributionGroup` -> `reconcileDistributionGroupRosterReported(..., takeBulk)`) and nowhere
else, so a removal (`commitRemoval`) or a departure (`departureCommitter`) pass has no bulk source and always
reads live - a member who left during the load walk is read from the live roster, never from the t0 answer. The
roster lane never lets a caller without a source share a waiting pass that carries one. A 404 is remembered for
the session (`keyGroupReadsUnsupported`): an old server costs one round trip, not one per load. The route is
throttled per user (`KEY_GROUP_READS_PER_MINUTE`), and chat-delivery gates each group like the member route
(`userId` admitted by an active device row; a group it is not admitted to carries no `held`).

**A bulk answer settles only "nothing to do".** It is read before the pass's own tree read, so it can be older
than a live read: a member admitted since would read as a stray. `reconcileOnce` therefore confirms every
destructive outcome (a stray user or a revoked leaf) by running the pass again on the live routes, past the
session's revocation-answer cache, and those decide exactly as before the route existed. A stale answer can only
MISS a removal, and only in the load's own walk: the departure committer's live pass catches it. A key group whose id is not the one this device holds, a refused
item, a failed request (a 404 included) and a listing past the server's row bound all leave the pass on its own
routes. The client parses a carried listing with the GET's own parser (`parseRevokedLeavesListing`); one that does
not parse is warned and the GET is asked, never read as "none revoked".

Legacy: [legacy-compatibility](../legacy-compatibility.md#2027-02-15---the-three-per-community-key-group-reads-for-a-server-without-key-group-reads-2026-12-29).
Tests: `key-group-reads.spec.ts` and `internal.controller.revoked-leaves-lists.spec.ts` (server; the listing equals the
member route's), `ChannelService.bootReads.test.ts` (one request on demand, once per entry, null on every refusal),
`rosterReconcile.test.ts` (confirmation on the live routes, with the mutation that removes it failing two tests),
`mlsDeliveryApi.revokedLeaves.test.ts`. **C4** is closed, not built: it would save 2 RTT per boot inside MLS
key-package code, and the examination of 2026-12-27 found it does not fit (the count is needed before the mint).

## 4. The lead's field evidence (owner's Android `1.6.9` log, production nginx), read against the code

1. **Fan-out at boot** (`avatar-presence` 568, `users/batch` 271, per-community triplet ~210 each,
   `sibling-status` 171, `unread-counts` 185, forms ~127 x 2). On the critical path to the first
   paint: none of them - the list is drawn from the device before the per-community calls answer
   (F3). They compete for the pipe the taps use. Fixed here: the `avatar-presence` duplicates (3.3).
   Designed: C5 (one bulk read for the per-community triplet), C7, C8. `unread-counts` was measured
   TWICE per boot on dev (L3 and L6): the second caller asked after the first had ANSWERED, which
   the in-flight join of [section 19](offline-and-weak-network.md#19-wp-w4-second-part-unread-counts-is-one-request-per-boot-ordered-after-the-read-mark-flush-2026-10-19)
   does not cover by design (an answer older than the caller's own read-mark flush may re-raise a
   badge); a count stamped with the read-mark tick it was computed after would let the second
   caller reuse it - designed, not built. `sibling-status` is one per start: expected.
2. **`[HISTORY] no answer for group X - empty page`, one line per group (45 and 36 in a minute) when
   the link drops.** `MlsDeliveryApi.fetchHistory` logs each transport failure per group; when the
   link drops with a restore pass in flight, every per-group read fails at once. The pass already
   stops on a link KNOWN down ([section 20](offline-and-weak-network.md#20-a-catch-up-that-gets-no-answer-stops-and-the-mailbox-is-owed-to-the-reconnect-2026-10-30)),
   and its residual is exactly this: it does not stop MID-LOOP. Designed: the per-group reads of a
   restore go through `forEachBounded` and the first transport failure stops the queue (the rest
   owed to the reconnect, the way the batch already does), one line per pass. Not built here: it
   changes the history restore.
3. **`POST groups/:id/revoked-leaves` bodies buffered to a temp file by nginx, and one address
   posting it 3 times per group in a minute for ~24 groups.** From the code: ONE device asks once
   per key group per session - the roster pass is serialised per scope and `askRevokedLeaves`
   (`rosterReconcile.ts`) reuses the answer while the tree's leaves are unchanged; on dev each of
   the 4 key groups was asked exactly once per boot. So three per group per minute is **three
   sessions behind one address** (devices on the campus network share it, and every cold start is
   a new session: the reuse is memory only), not a client loop. **The body is large by design:**
   it lists every leaf identity of the key group (`userId:deviceId`, up to 1000 per request,
   `REVOKED_LEAVES_MAX_IDENTITIES`) - a community of a few hundred devices is tens of kB, over
   nginx's client body buffer. Designed: the server answers `GET groups/:id/revoked-leaves` with the
   revoked devices it knows among that group's members (a short list, usually empty) and the client
   intersects it with its tree locally - same allowlist semantics, a body of bytes instead of the
   tree. Its reuse could then be keyed durably by a server revocation cursor rather than by the
   session. `POST graine/live-sessions` is buffered for the same reason (it lists the sessions the
   device holds).
4. **FCM registration 429 x3 in 5 s** - fixed server-side, 3.6.
5. **The per-community triplet and the duplicate reads (slow-link chantier, gaps 4 and 5,
   2026-11-11).** Counted on a fake network (vitest, no clock: `ChannelService.bootReads.test.ts`,
   `followState.requests.svelte.test.ts`), the unit being the request.

   | Read | Before | After |
   | --- | ---: | ---: |
   | Per-community triplet, 9 communities (salon listing, key-group reference, roster) | **27** | **19** (1 batch of listings + 9 references + 9 rosters) |
   | `follow-statuses`, 8 cards mounting in 8 separate turns | **8** | **2** |
   | `users/batch` | no identical request to remove (below) | unchanged |
   | `devices/<self>` x3 | three different URLs (below) | unchanged |

   **The triplet** is, per community, `GET workspace/:id/user/me` (the salons),
   `GET workspaces/:id/distribution-group` (the key-group reference) and `GET workspaces/:id/members`
   (the roster the key-group pass compares with the tree). **Only the first is batched**: new
   `GET /api/channels/workspaces/boot-reads?ids=` (social-service, at most 50 ids, 10 read at a time,
   database reads only) answers the salon listing of every community in one request, **through the
   very method the single route calls**, each item carrying its own `{ status, code, message }`
   refusal so a community just left never fails the others (an unclassified failure is a generic
   500 item, its detail logged server-side); the client rethrows it as the `ChannelApiError` the
   single route gives. The first version also batched the key-group reference and was refused in
   review: that answer carries a roster of the user's devices (`memberDevices`) that
   `joinDistributionGroup` uses to decide `serverForgotThisDevice` - forget the local tree and
   external-join - and a batch read before `whenMlsReady()` and the startup drain can forget a tree
   against a roster that predates an owed Welcome (the GRP-4 duplicate-leaf pattern), and feeds
   `verifyDistributionEpoch` / `republishStaleBase` an older epoch. It is read where it always was,
   after MLS is ready. **The roster is not batched either:** `reconcileOnce` reads the device's own
   tree first and the roster second, so a member who joined in between is never read as absent and
   stripped of a leaf. So the honest saving is 27 -> 19 requests, and the salon rows no longer wait
   for anything but the database (rule F3). **The hold belongs to the load:** the batch returns a
   `CommunityBootReads` handle (`startCommunityBootReads`: the request starts and the handle returns
   at once, its `listChannels` awaits the pending batch, so the key-group joins and the other chains
   start no later than before) that the walk passes down (`loadCommunitySalons` reads its listings
   through it), each listing handed out once, `release()` dropping only that handle's ids when every
   chain has settled. It is a value, not a state of the shared `ChannelService`, so no other caller
   (in-session gestures, leader-tab executors, creation, `refreshChannelOrder`) can take a boot-time
   answer, and a second load's hold cannot be wiped by the first one's release. Old routes stay,
   for old clients; a failed batch (an older server, the link) holds nothing and says
   `[BOOT_READS] warn` in the load's own log, and each community then reads its route. The client's
   bound of 50 is asserted equal to the server's by a test. The revoked-leaves read stays per key
   group (chat-delivery, keyed by the tree), section 4.3.

   **`follow-statuses`** was already one request per id per epoch, flushed by a microtask; the eight
   calls are eight DIFFERENT id sets, one per turn in which cards mounted. A microtask cannot join
   turns and a timer is refused, so the flush is now **one round in flight**: ids queued while a call
   is out leave together the moment its answer lands (the 100-id chunks of a round go together, the
   next round waits for all of them). A chip waits at most one extra round trip. What bounds a round
   is a fact, not a timer: every call rejects at `apiFetch`'s response-head deadline, and the gate is
   emptied by a reader or block change, by a reconnect and by a navigation (one `Log.i` line when it
   releases a round still out; an abandoned call keeps only its own token); a response BODY stalling
   after its head arrived is the transport's to bound, and costs the chips hidden - the safe side -
   only until the next of those events.
   **`users/batch`** already joins an identical id in flight (`profileCache`), so the 271 are
   different id sets across turns, as above; it is NOT given the same wait, because a name on a
   conversation tile is content and not a hint - left open (the answer is a store that owns the
   peers' names locally, [local-first-ui](local-first-ui.md)). **`devices/<self>` x3** are three
   different questions about one device (`/revoked`, `/prekeys/count`, `/prekeys/list`) at three
   different moments around `register-device`, not identical requests: there is nothing to
   coalesce, and merging them is C4 (MLS key-package path), still designed.

## 5. Ranked fixes

| Rank | Fix | State | Expected saving at 500 ms RTT |
| --- | --- | --- | --- |
| 1 | Key-group and absent-conversation status reads together (3.2) | **built** | N - ceil(N/6) RTT per connection: 1.9 s (4 communities), ~4 s (10) |
| 2 | Push register and the reports off the estate-wide rate bucket (3.6) | **built** | removes the 429 at cold start |
| 3 | Profile extras with the profile (3.5) | **built** | 3 RTT, ~1.6 s per profile |
| 4 | `avatar-presence` joins the request in flight (3.3) | **built** | 4 requests / ~2.3 s of queued answers per boot |
| 5 | Dismissed list beside the group list (3.4) | **built** | 1 RTT per discovery |
| 6 | C5: one bulk read for the per-community key-group triplet | **built 2026-12-29** (3.10) | 2 RTT and ~3 requests per community per boot |
| 7 | R11 (first pass): an encrypted thumbnail variant for post and chat images | designed (WP-W7) | MBs per feed screen on a thin link |
| 8 | C4: the key-package path reads its own device list once | **closed, not built** (2026-12-29: 2 RTT per boot, MLS code) | 2 RTT per boot |
| 9 | C1, C2, C3 (bookings, Pour toi, association page) | **built** (1 RTT each, 3.8); C2's follow statuses **built 2026-12-02**; C3's slug read **built 2026-12-27** (section 3.9) | 1 RTT each |
| 10 | History restore stops on the first transport failure mid-loop (section 4.2) | **built** (3.8) | N warn lines and N dead requests per drop |
| 11 | `revoked-leaves` as a short server answer (section 4.3) | **built 2026-11-30** (`GET`, [legacy-compatibility](../legacy-compatibility.md)) | a tree-sized body per key group per session |
| 12 | C7 (REFUSED 2026-12-28, see 3.8); C8 (form summary) is **built** (`forms/summaries`, #3958) | C7 designed | 1-2 requests per face batch / per form card |

**Expected boot after the built fixes, same bench:** 15 -> 11 serial levels (-3 for the status
reads, -1 for the dismissed list), settle ~11.6 s -> ~9 s; on a ten-community account the status
chain alone was 10 levels and is now 2.

## 6. How to reproduce

A CDP client (no Playwright): attach to a dev page of a signed-in harness profile, `Network.enable`,
`Debugger.enable` + `Debugger.setAsyncCallStackDepth {maxDepth:16}` (the initiator stack names the
caller), `Network.emulateNetworkConditions {latency:500, downloadThroughput:51200,
uploadThroughput:51200}`; for each screen, click a link (`a.href = path; a.click()` - SvelteKit
routes it like a tap), record `requestWillBeSent` / `responseReceived` / `loadingFinished`, and stop
when no request but `POST /api/presence` (a 10 s heartbeat) has been in flight for 3.5 s. Depth =
the longest chain of requests each starting within 80 ms of the previous one's end, confirmed from
the stacks. A reading after a release is the same run: the boot's level count and the four tables
rows marked fixed are the numbers to compare.

## 7. Related

- [offline-and-weak-network](offline-and-weak-network.md) - the first pass: sends, the outbox, the
  cold start, deadlines.
- [community-open-budget](community-open-budget.md) - the community open, measured on the Mi 9T.
- [local-first-ui](local-first-ui.md) - why the stored screens paint in 0 RTT.
- Backlog: [weak-network-audit-2-what-is-left](../backlog.d/slow-and-weak-links.md#p2---the-app-is-slow-everywhere-on-a-weak-link-owner-2026-11-10-five-serial-chains-cut-the-rest-designed).
- The chantier it opened (owner, 2026-11-10, after `1.6.10`):
  [slow-link-local-first-chantier](../backlog.d/slow-and-weak-links.md#p2---the-slow-link-chantier-no-screen-waits-for-the-network-to-draw-owner-2026-11-10-starts-right-after-1610).

### 3.9 BUILT (2026-12-27) - C3: the association page is one read

`GET /api/associations/slug/:slug/page` answers `{ association, members, products, partnerships, following }`
(`AssociationsController.pageBySlug`, social-service). The page used to read the slug, then wait for
the id to ask four things keyed by it: two serial levels, now one (**-1 RTT**; the bell starts once the page bundle
arrives, so it gains no overlap with the roster). Each part is produced by the very handler that serves its own route, so the
rules cannot drift: roster permissions only for `MANAGE_MEMBERS`, the review-cohort filter, the buyer's
own product view. A shop, partnership or follow read that fails is an empty answer (`[]`, `false`; logged at error with
the stack, as the page always treated it); the association and the roster failing fail the read. A caller with no session gets
`following: false` and the follow table is not asked. The client (`getAssociationPageBySlug`) teaches
the follow ledger the answer under the epoch captured before the await.

No fallback to the four old reads. A client calling an estate that predates the route gets a 404 shaped
like an unknown slug, so `getAssociationPageBySlug` logs an accusing `[LEGACY]` line on a 404 before it
surfaces as "not found"; the shim is dated in [legacy-compatibility](../legacy-compatibility.md#the-association-page-in-one-read-2026-12-27).
The client wrappers that only the old page used (`listAssociationProducts`, `listAssociationPartnerships`,
`readAssociationFollowed`, `getAssociationFollowStatus`) are deleted; the server routes stay for other callers.
Tests: `associations.controller.page-by-slug.spec.ts`, `AssociationDetailView.onePageRead.svelte.test.ts` (including a follow epoch that moves during the request), `associationPage.legacy404.test.ts`.
