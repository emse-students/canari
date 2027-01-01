# MiGallery notices: "you have new photos" (N1, Canari's side)

MiGallery tells Canari that a person has new photos of them; Canari sends that person ONE neutral push, only if they turned it on. This page is the contract from Canari's side. The plan, the decisions and the MiGallery half (N2) are in the [backlog entry](backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md); the sign-in handoff that the tap will use is in [sessions](sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08).

Charter: principle 1 (the messages and photos are the person's own: the push says nothing of them), principle 3 (opt-in, off by default, never "announce this album").

**BUILT, SWITCHED OFF.** The route answers 404 until `MIGALLERY_NOTICE_KEY` is set. **C1 is DONE on Canari's side (2026-12-21, delegated by the owner to the lead):** register row C43 and section 4 (MiGallery), the privacy policy (sections 2, 3, 4 and 6), and the DPIA rows. Bases: 6.1.f for the transmission and the validation of the counts, 6.1.a for the push (the `gallery` opt-in). **MiGallery's half is merged (N2, its `/cgu` and the ledger of announced pairs: MiGallery #548, #549, #555, [its page](https://github.com/emse-students/MiGallery/blob/main/docs/wiki/canari-notices.md)); what is left is the switch, dev first (lead, 2026-12-31, reversible, see below).**

## The route

`POST /api/external/gallery/notices`, served by social-service (`src/gallery-notices/`) through ONE exact-path nginx location in `Dockerfile.frontend` (the rest of `/api/external` goes to core-service). No session, only `x-api-key: <MIGALLERY_NOTICE_KEY>`, compared in constant time (both sides hashed first). Its own key, never the shared `EXTERNAL_API_KEY`. Throttled per client address (60 a minute; a 429 is retried by MiGallery).

Body, nothing else anywhere (an extra field is refused, the global whitelist pipe is bypassed on purpose):

```json
{ "idempotencyKey": "<uuid v4, same on every retry>", "kind": "gallery_new_photos",
  "recipients": [ { "sub": "<MiGallery id_user>", "newPhotos": 3, "toConfirm": 0 } ] }
```

`sub` is the MiConnect OIDC subject, which IS the Canari user id (`findOrCreateFromOidc` uses `userinfo.sub` as the primary key; it is also the `sub` of the handoff token), so it maps straight onto `users.id` with no table in between. A sub Canari does not know is counted (a total in the log, never the value) and gets nothing.

**Size.** The contract is 200 recipients per request (MiGallery splits a larger batch, one key each). The ceiling is 300: 300 x 3 fields + the envelope is 903 JSON leaves, under the 1000 the shared host's WAF refuses ([request-body-ceiling](infrastructure/request-body-ceiling.md)); above it the route answers 413 and nginx caps the body at 256 KB.

## Answers, and what MiGallery does with each

| Answer | When | MiGallery |
| --- | --- | --- |
| 200 `{status:"accepted"}` | first time the key is seen | deletes the batch |
| 200 `{status:"duplicate"}` | the key was already seen; nothing sent | deletes the batch |
| 404 | **no key configured here** (switched off): the route is absent | blocked, no loss |
| 401 | a key is configured and the caller's is missing or wrong | blocked, no loss |
| 400 | invalid body (below) | dropped for good |
| 413 | more than 300 recipients | dropped for good |
| 429 / 5xx | throttled, or the receipt could not be written | retried with the same key |

An unconfigured key answers **404**, not 401: an estate that has not switched the notice on looks exactly like an estate without the route, and a prober learns nothing. The key is checked BEFORE the body, so a wrong key with a bad body is 401.

**Invalid (400):** not an object; a field beyond `idempotencyKey`, `kind`, `recipients` (or beyond `sub`, `newPhotos`, `toConfirm` in a recipient); a key that is not a uuid v4; a `kind` other than `gallery_new_photos`; no recipient; an empty or over-255 `sub`; a duplicate `sub` in the batch; `newPhotos` not an integer >= 1; `toConfirm` not an integer >= 0. **Not refused: an unsorted list.** "Sorted by sub" is MiGallery's own determinism and its collation is not in the contract; dropping a batch for good over an order this side does not need would lose notices for nothing. 422 is not used.

## Idempotence and retention

Table `external_notice_receipts (source, "idempotencyKey")`, primary key on the pair (migration 240, additive). One statement, `INSERT ... ON CONFLICT DO NOTHING RETURNING`, decides the send BEFORE any push: no row back means "already seen" (200, nothing sent). Idempotence comes from this row, never a clock. The receipt and the outbox commit together, so nothing is lost between them (below).

**The 200 is truthful (one transaction).** The receipt, the users read, the opt-in read and one `external_notice_outbox` row per person to notify are written in ONE transaction. Any failure rolls the receipt back and answers 5xx, so MiGallery retries on a clean slate; a 200 means every push is durably owed. Crash or deploy after the commit: nothing is lost, the outbox is drained at boot and every minute. **The worker is single-flight per process** (a kick during a drain only asks for one more pass), **claims in one short statement** (`FOR UPDATE SKIP LOCKED`, `attempts + 1` and a 120 s lease written before the push), **pushes outside any transaction** (no pooled connection or row lock is held across the network), then settles in a second short transaction: rows chat-delivery answered for are deleted, a failed row waits for its lease (one retry a minute at most; a second drain or replica burns no attempt before that). A row is eligible only when its lease has expired, so a crash mid-push repeats at most one courtesy push after the lease: delivery is at-least-once per row (the push layer has no dedup key).

**Give-up is by AGE, not by a count of passes:** a row is exhausted only when it is older than 1 hour AND has been attempted at least 3 times, so a deploy or a chat-delivery outage of minutes or tens of minutes never kills it. It is then ACCUSED at error ("GIVEN UP") and kept until the 90-day purge. A notice hours late is worse than none.

**Erasure.** An outbox row holds an account id, so it is erased WITH the account: `external_notice_outbox.userId` is classified `delete` in `account-erasure.ts` and its statement runs in the social erasure (`account-erasure.coverage.spec.ts` gates it; the integration spec runs the statement on a real row). A receipt holds no person (source, batch key, count) and is classified as such. Register row C43 names the outbox and its erasure.

Receipts are kept 90 days (daily purge in `GalleryNoticesService`), three times MiGallery's 30-day horizon for a parked batch. A row holds the source, the key and the recipient count: no person.

## The push

New opt-in category `gallery` (chat-delivery `push-category.ts` and its frontend mirror, pinned by `categories.contract.test.ts`): OFF until the account turns the push on in Settings, notifications; push only, nothing in the bell. Content key `social_gallery_new_photos`, floored at 1.12.1.

- **Content-free.** The sentence is FIXED, composed on the device from the key ("Nouvelles photos de toi" / "Open Canari to find them on MiGallery."): no count, no album, no photo, no name. The counts MiGallery sends are validated and then dropped, never stored or logged per person; a lock screen, FCM and APNs see nothing of them. (The brief asked for counts as an example; the fixed sentence is the stricter reading of principle 1 and 3, and a count can be added later without a contract change.)
- **Wake only.** The push carries `wakeOnly: true`; chat-delivery (`utils/wake-only-push.ts`) sends it only as the content-free envelope wake, and SKIPS (logged) a device that would be sent the full push: estate not in `push_mode = wake`, or a binary that cannot fetch an envelope. Never the content in its place.
- **Off the request path.** The answer returns once the transaction commits; the worker sends from the outbox, ten at a time, each in its own try. The log says what chat-delivery really did: `N woken a device, M had no device to wake (wake-only skip or no token), K failed and kept for retry`, so the skip rate is visible at the source. A SIGTERM waits for the running drain (`settle`).
- **Who receives it.** Only an Android or iOS device whose binary declares `wakeVersion >= 2` (every estate is in wake mode since 2026-12-24, [content-free-push](protocols/content-free-push.md)). Push tokens exist for Android and iOS only: the web app and the desktop build have none and never receive it, and an older binary is skipped, logged, never sent the full push. The Settings text says plainly that only phones on content-free notifications get it. The switch is drawn for everyone because the account choice is shared by all its devices.
- **Tap.** The push's `target` is `ecosystem`, which `socialDeepLink` turns into the FIXED link `fr.emse.canari://ecosystem/migallery?dest=%2Fmes-photos` (see [the tap route](#the-tap-route-2026-12-27)). A build that predates the host lands on the notification list (unknown-host branch).

## The tap route (2026-12-27)

`/ecosystem/<site>?dest=<path>` (`frontend/src/routes/ecosystem/[site]/+page.svelte`) is where an ecosystem push lands. `appRouteForDeepLink` (host `ecosystem`) and the page both read the site and the path through `ecosystemTapTarget` (`navigation/ecosystemTap.ts`): the site must be in the registry and the path on its `dests` allowlist, so `/mes-photos/confirmer` or another site is no route and the tap lands on the notifications list (logged at info). The opening is `openEcosystemSite`, the one opener, so the mint, the refusals and the plain-open fallbacks are those of [the handoff](sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08). **A native build opens the site the moment the page mounts** (the tap is the gesture); **on the web the page shows one button**, because a tab opened outside a click is dropped by a popup blocker (a reversible choice, taken 2026-12-27). The host `ecosystem` is declared in `tauri.conf.json` and the Android manifest (`deepLinkHostsDeclared.test.ts` pins both). Not yet read on a phone: it needs the switch on (dev first).

## The invitation: offered ONCE (owner, 2026-12-22; charter principles 1 and 3)

On the day the receiver went live, every known recipient was opted out ("category=gallery: 0 of 5 opted in"), so nobody could be told. The category stays OFF by default (principle 3), but an account that has photos waiting is OFFERED the switch once.

- **The trigger.** The receiver, in the SAME transaction as the receipt, writes ONE row in `gallery_notice_invitations` (migration 243) for every KNOWN account the batch named while it was opted out (`recipientsOptedIn` is the one definition of "opted in"). The row is `("userId", "answeredAt")`: no count, no album, no photo, no batch key. `INSERT ... ON CONFLICT DO NOTHING`, so a replayed batch (the receipt already answers `duplicate`) and a later batch change nothing, and an ANSWERED row is never reopened. An unknown sub is flagged for nobody.
- **Where it shows: a card at the top of the notifications page** (`GalleryInvitationCard`, the slot of the follow-request banner). The least intrusive surface that is still seen: a person who opens the bell is looking for what happened, and "photos wait on MiGallery" is that. No push (it would be the unsolicited notice the person has not accepted), no badge, no modal, no feed card (the feed is content, not an offer), and the permanent home stays Settings > Notifications. The card is the banner geometry of [design-reference](frontend/design-reference.md) (8px-scale card, hairline edge, one primary and one soft button), the same family as the request banners.
- **The status** `GET /api/posts/notifications/gallery-invitation` answers `{ invite }`: flagged, not answered, and the category still off (an account that switched it on by itself in Settings is never invited to what it has). It rides the bell's existing nginx location: no new public route.
- **"Activer"** turns the `gallery` push on through the account's stored set (the same write as Settings), asks the OS permission in the app when it is not granted (the Settings flow), then `POST .../answer`. If the preference did not save, nothing is recorded and the card stays with an error. **"Non merci"** records the answer and touches no preference. Either way `answeredAt` is set and the card never comes back: the state is on the server, so a new device does not ask again.
- **What the server keeps:** the flag (account id, answer date), until the account's erasure (`gallery_notice_invitations.userId` is classified `delete`). Register row C43 and the privacy policy (sections 2, 3 and 6) say so; basis 6.1.f.

## Switch

`MIGALLERY_NOTICE_KEY` (GitHub secret `MIGALLERY_NOTICE_KEY`, dev `DEV_MIGALLERY_NOTICE_KEY`; [MIGRATION](../../infrastructure/MIGRATION.md)). Unset is OFF on both estates and locally. There is no second flag: the opt-in category is the per-person switch.

## Checks

The invitation: `gallery-invitation.spec.ts` (the status rules, the answer only updates an open row, the flag insert never touches an existing row), the integration spec (flag only for opted-out KNOWN accounts, a replayed or later batch sets nothing new and never reopens an answered flag, shown once, the category on ends it, rollback with the receipt, erasure) and the frontend `GalleryInvitationCard.svelte.test.ts` (accept turns the category on and records once, decline touches no preference, a failed save keeps the card).

`gallery-notices.spec.ts` (key, body, controller: every answer class, no sub in a log line) and `gallery-notices.integration.spec.ts` against real PostgreSQL (a failing outbox insert rolls the receipt back, concurrent claims are disjoint, the claim and insert SQL with empty and non-empty lists, the lease, single-flight, a ten-minute outage survived, give-up only past the age bound, boot drain, purge); chat-delivery `messaging.push-envelope.spec.ts` (wake-only never sent full, flag never stored); `push-category.spec.ts` and the frontend contract test (the category). Phone reading, owed once switched on: a batch gives ONE push per phone, none with the category off.

## The switch-on order (taken by the lead during the owner's absence, 2026-12-31, reversible)

MiGallery's half (N2, `/cgu`) is merged, so the only gate left is the switch. **Switch it on dev first**, where the two
phone readings of the [entry](backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md) (ONE push per phone for a
batch spanning two ticks, the tap landing signed in on `/mes-photos`) are taken on the Mi 9T; **production follows only
after a stable that carries them**. Charter principle 3 (your attention is not for sale): the category stays opt-in
whatever the estate.
