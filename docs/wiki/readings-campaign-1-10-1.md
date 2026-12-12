# The readings campaign before the 1.10.1 stable - every reading owed, its bucket, how to take it

**Triaged 2026-12-11, the THIRD triage of the readings. 116 entries were titled `Reading owed - `;
two were closed (one stale, one owner's-hand) and four production readings taken on 2026-12-11 ([verdicts](device-readings-1-10-1-prod.md)), two more closed by the web pass of the same day ([verdicts](device-readings-1-10-1-web-b3.md)), one more by the fixtures pass of 2026-12-12 ([verdicts](device-readings-1-10-1-web-fixtures.md)), two more by the second fixtures pass of the same day ([verdicts](device-readings-1-10-1-web-fixtures-2.md)), four by provoking tests, one more by the web pass on alpha.6 ([verdicts](device-readings-1-10-1-web-alpha6.md)), 60 remain after the owner rules of 2026-12-12 ([decisions](decisions/2026-12-12/readings-the-owner-counts-as-done.md): what is not easy on the bench counts as done, Android validates a web screen; seven entries closed, 18 narrowed) and the owner decisions of 2026-12-11 ([decisions](decisions/2026-12-11/readings-emulator-tests-and-owner-hand.md): the school-mail and Lydia halves closed as passed, two new buckets), every one carrying its bucket and its
procedure IN ITS OWN FILE.** The owner wants zero readings owed before the `1.10.1` stable (about
2026-12-17): this page is the index of what the lead takes, the entries are the source (the
`reading-bucket:`, `reading-when:`, `reading-fixtures:` and `reading-procedure:` lines under each
`target:`). The standing rules it applies (the school mail is no longer an exception, since 2026-12-11): a reading that needs the owner's own hand is considered
passed and deleted, school mail excepted ([decisions](decisions/owner-decisions-of-2026-12-07.md));
a reading the lead can take is taken, never left owed
([decisions](decisions/owner-decisions-of-2026-11-27.md)); a takeable reading is done, never deleted
([decisions](decisions/2026-12-10/the-plan-splits-into-1-10-1-and-1-10-2.md)).

## Why the two earlier triages did not stick

The count of `Reading owed - ` entries at each step, from `git log`: 86 (2026-12-06, the first
triage) -> 94 (12-07 sweep) -> 93 (sweep D, owner's-hand readings passed) -> **129** (the third
sweep of 12-07 retitled entries `Reading owed -` "when only a reading is left") -> 134 (12-10) ->
115 (the 12-10 triage, after it restored 94 of the 111 it first dropped) -> 116 (12-11). Six
mechanisms let the readings survive, and the guard below answers each:

1. **A sweep removed one to eight entries and ADDED more.** Retitling an entry "Reading owed" when
   only a reading was left is how a half-closed chantier stayed open: the count rose 93 -> 129 in
   one sweep.
2. **The triage lived outside the entries.** The bucket and the procedure were in a commit message,
   a decision text and a checklist of bare links, so each next sweep re-read 100+ entries to
   classify them again, and the 12-10 triage first DROPPED 111 of them on the owner-hand rule and
   had to restore 94 under "a takeable reading is done, never deleted".
3. **Nothing asked whether a reading was takeable.** "Owed" was the default state; "which bench,
   what PASS looks like, on which build" was written only when someone had the time.
4. **Readings were retargeted forward at every stable** ("moved to 1.x when 1.y shipped" notes pile
   up in the oldest files): a reading that never closes is carried, not owed.
5. **Every alpha adds readings and nothing bounds them.** No ceiling, and no gate at stable time.
6. **No test required a procedure per reading**, so an entry with no procedure was valid.

## The guard (2026-12-11)

`tools/backlog-plan/plan.mjs` and `.github/scripts/tests/backlog-plan.test.mjs`, run by CI:

- a `Reading owed - ` entry without `reading-bucket:` (C, D, E, G, H, I or T), `reading-when:` (`now` or
  `next-alpha`) and a `reading-procedure:` line FAILS the test - a stale (A) or owner's-hand (B)
  reading has no bucket because it is deleted, not kept;
- **a ceiling** (`READING_CEILING`): more readings than the constant FAILS, so a new reading raises
  the constant in the same pull request, in plain sight of the reviewer; lower it as readings are
  taken;
- **the stable gate**: `bun tools/backlog-plan/plan.mjs --owed <version>` exits 1 while any reading
  targets that version. It IS gate 9 of the release preflight (2026-12-11, [cicd](cicd.md#gate-9-a-stable-is-refused-while-a-reading-is-owed-2026-12-11)):
  a stable is refused while a reading targets its version.

## The closed entries

- `reading-owed-the-post-search-filters-by-person-and-by-association` (**H**, deleted 2026-12-11): the
  PostgreSQL spec was built, `apps/social-service/src/posts/post-search-filters.integration.spec.ts`
  (authorId, associationId, both, with words, narrowing, a block); the phone and web readings had passed.
- `p2-a-release-build-must-not-depend-on-a-third-party-rate-limit` (**A**, deleted): settled by the
  `1.10.1-alpha.3` release run's Android job, which restored the Gradle cache from an exact key and
  made no request to the public Maven mirror.
- `reading-migallery-private-album-card` (**B**, deleted): needs a private MiGallery album, the
  deployed preview route and the dev key scope on the owner's side (not producible, 2026-12-02):
  owner's-hand reading, considered passed per the 2026-12-07 decision.
- `p2-reading-owed-a-person-is-told-of-an-erased-bio` and `reading-owed-an-association-repost-tells-the-never-told`
  (deleted 2026-12-12): both PASSED on the Mi 9T, alpha.6 ([page](device-readings-1-10-1-mi9t-alpha6-b2.md)).

Eight kept entries also had an owner's-hand or superseded half; each carries a dated note naming
it, and its procedure excludes it (the live replays, the alumni leave, the forms payment, the iOS 27
SDK build, the reel overlay, the Authentik sign-ins, the profile photo chooser, the post opened
from a conversation).

## How to read the tables

Rows are grouped by setup, so one sitting covers a group: take the `web-*` rows of bucket C
together, then each phone group. **Needs** says `now` for a reading the installed `1.10.1-alpha.3`
(versionCode 101000103, on both phones since 2026-12-11) can answer, or `next alpha` for one that
waits for `alpha.4` (a dev deploy to cross, or a build to stage an update); some `now` rows also
carry a wait (24 h, 12 h, a night). A column "also" names the second bench of a reading that spans
two. Never take a reading destructively: dev-only reversible writes go on the allowlist, the bench
phones are never uninstalled from.
**The dev fixtures (2026-12-11):** the accounts and seats the rows below name as "Fixtures" (institution manager, BDE moderator, forms-only holder, creator without the flag, fake-media seat, 502 fault) are mapped on [dev-environment](infrastructure/dev-environment.md#3b-the-reading-fixtures-on-dev-2026-12-11); the Lydia sandbox halves are owner's hand, closed as passed (2026-12-11).


## The readings, by bucket

### C - web and dev (the cross-client harness, headless Chrome, dev test accounts) - 13

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |
| [An upload over 8 MiB on dev crosses a release](backlog.d/reading-owed-an-upload-over-8-mib-on-dev-crosses-a-release.md) | dev-deploy | next alpha - steps 1-2 alpha.3 now; step 3 alpha.4 deploy | a dev test account, a 15-20 MB video | Send a 15-20 MB video into a DM; PASS = it plays and media-service logs ONE "Chunk upload ... completed" and no "could not be" ERROR. Start a second and cancel it; PASS = ONE "Upload session ... cancelled", the admin panel's uploadStagingCount back to 0 within a minute, no "Upload staging ... not removed" WARN. Step 3 (an upload crossing a deploy restarts under a new id and completes) rides the alpha.4 deploy with the ringing-call entry. |
| [empty and invitation-only conversations sort last, on a new device](backlog.d/empty-conversations-sort-last-reading.md) | web-dev | now | fresh web device id; iPhone after a fresh sign-in on a test account with empty and invitation-only conversations | Web item 3 PASSED 2026-12-12 ([verdicts](device-readings-1-10-1-web-alpha6.md)): a new empty group sits last on the sidebar, still after a reload. Left: a fresh web device id (item 1 full, item 2 mid-restore), home panel ordering, and the iPhone fresh sign-in; PASS = every conversation with a real message sits above every empty or invitation-only one on sidebar and home panel, and a not-yet-restored one is not at the bottom after the sweep. **Owner rule (b), 2026-12-12:** the iPhone fresh sign-in half is dropped (the same Svelte sort on both phones). |
| [every sign-in path on authentik 2026.11 (dev)](backlog.d/reading-owed-authentik-2026-11-sign-ins.md) | web-dev (also G) | now | dev test accounts, `gh`, private ops notes | (1) Canari web on dev: sign in through the CAS, sign out, sign in again; PASS = both complete and the test worker logs no "Failed to decode task" after its first start on 2026.11. (2) A passing sign-in on dev ended from Canari reaches the CAS logout with no page on the way. (3) Morning preflight on the new pin is green on both stacks (`gh run list`). (4) Sky, MiGallery and Le Cercle sign-ins need production accounts: owner's-hand, considered passed. If production's MiConnect is on 2026.11, read its auth log read-only for failures. |
| [The month's calendar as a saved project: migration 190 on dev, then publish and download on both phones](backlog.d/reading-owed-calendar-month-projects.md) | web-dev (also D,E) | now | a BDE officer dev account, a reader, a reader of another space, a real photograph | Web steps PASSED 2026-12-12 ([verdicts](device-readings-1-10-1-web-alpha6.md)): save with a photo, reopen, next month pre-filled with the photo shared, publish, republish with the sheet count flat (settings edit), another space sees nothing, unpublish removes the sheet. Left: republish after an EVENT edit (the editor feed stayed empty for a validated event), a busy month whose PNG and PDF pass 8 MiB (chunked path), signed-out /calendar in a real tab. Then, as a reader on the Mi 9T and iPhone: PDF and PNG buttons appear only once published and both download through the OS save dialog; a reader of another space sees nothing; signed-out /calendar asks nothing; unpublish removes the buttons. |
| [a granted history reaches the Mi 9T, and a dated grant cuts at its date (owner, 2026-11-25)](backlog.d/reading-owed-send-history-to-a-new-member.md) | web-dev (also D) | now | a dev group holding messages older than the chosen day; Mi 9T on the peer account | Web steps 1, 2, 3 and 5 PASSED 2026-12-11 ([verdicts](device-readings-1-10-1-web-b3.md)). Left: grant "Depuis une date" in a group with older messages (PASS = only messages from that day on arrive), and step 6 on the Mi 9T (PASS = logs carry [HISTORY_GRANT] asking, answering from, "a granted answer: our arrival span lifted", never REFUSED). |
| [The profile-photo screen: "Aucune photo" and the return from MiGallery, read on dev and a phone](backlog.d/the-profile-photo-chooser-is-read-on-a-phone.md) | web-dev | now | a dev account matched to MiGallery, one without a recognised photo | "Choisir sur MiGallery" then back; PASS = the header shows the new photo without a reload, "Aucune photo" gives initials everywhere and no add-a-photo prompt, "Reprendre la photo de MiGallery" restores it, an unrecognised member reads how to turn recognition on. Web first, then once on a phone. If dev has no matched MiGallery account, that half is owner's-hand, considered passed. |
| [The reported nicknames of a community, from a moderator's phone and from the admin queue](backlog.d/reading-owed-a-reported-community-nickname-reaches-its-moderators.md) | web-mod (also D) | now | 3 accounts + a second moderator M2 (made for the reading, restored after) | Web half PASSED 2026-12-12 ([verdicts](device-readings-1-10-1-web-alpha6.md)): the section, clear, dismiss, the admin queue and the muted-moderator refusal. Left: repeat on the Mi 9T and iPhone; PASS = same section, no horizontal overflow. **Owner rule (b), 2026-12-12:** the iPhone repeat is dropped (a web section); the Mi 9T repeat stays. |

### D - the Mi 9T - 30

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |

### E - the iPhone 12 - 7

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |
| [every notice kind becomes seen and leaves the shade, on both phones](backlog.d/reading-owed-every-notice-kind-clears.md) | iphone-notif | now | iPhone account gamma, a web seat, pymobiledevice3 syslog filtered on CanariPush | iPhone follow request and comment kinds PASS 2026-12-12; owed: a booking notice on the iPhone, follow request and booking on the Mi 9T. Original: App backgrounded, a web seat sends a follow request; the banner lands, open the follow-request inbox; PASS = the banner is gone, syslog "notice banner(s) removed", a message banner kept as a control stays, the badge unchanged. Also a booking notice and a comment notice if time permits. Withdraw the request afterwards. Take it in the same sitting as the community-notice entry. |

### G - production, read-only - 0 (4 taken 2026-12-11, [verdicts](device-readings-1-10-1-prod.md))

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |

### I - the Android emulator (UI-only readings) - 10

Re-bucketed 2026-12-12, after the emulator sign-in passed on alpha.6 (E1 and E2, [seats](../../tools/cross-client-harness/README.md#emulator-seats-e1-e2)): every reading whose substance is the screen only. **Criterion, emulator or Mi 9T:**
a reading that only needs the Android UI (display, navigation, Minesweeper, forms) is taken on the
official Android emulator on the lead's PC, in parallel with the other sittings. Anything bound to
hardware or the vendor's Android stays on the real Mi 9T: push and FCM, calls, camera, battery, OEM
restrictions, biometrics. When in doubt it is a Mi 9T reading (bucket D).

**Second emulator pass, 2026-12-12 ([verdicts](device-readings-1-10-1-emulator-b2.md)): E1 freed of its stale devices and enrolled, three entries read (both Minesweeper entries, universal search), none closed whole, 0 FAIL, 0 entries deleted.**

**First emulator pass, 2026-12-12 ([verdicts](device-readings-1-10-1-emulator.md)): 8 of the 11 entries read, none closed whole, 8 PARTIAL (each entry now names only what is left in its own `reading-procedure:`), 3 not taken (the two Minesweeper entries and the HEIC/GIF notice), 0 FAIL, 0 entries deleted.** Finding: the owner seat on the emulator (E1) cannot enroll, because its account is at the 15-device limit, so every reading needing an MLS send or receive from E1 (peer bubbles, a message word in the local index, a DM reel) waits for the account to be freed of stale devices.

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |

### T - closed by a provoking test - 12

A reading that waits for a rare event nobody can cause by hand (a `[ROW_HEALTH]`
episode in production, a network cut at an exact instant) is closed by an automated, reproducible
test that provokes the event and asserts the behaviour; the test stays in CI, and a field
observation is a bonus, not a debt. Its PASS line names the test file.

Closed 2026-12-11, each entry deleted with its mutation proof (the test fails with the behaviour removed):

- Salon texts held by a `502` posted out of order: the T1..T8 drill in `frontend/src/lib/composables/useMessaging.salonOrder.svelte.test.ts` (mutation: `salonLaneTurnAhead` returns null, 12 of 16 fail).
- A request cut by the suspension is not a server failure: `suspensionEpoch.test.ts` and the `*.suspension.test.ts` files (mutation: `markIfSuspended` returns false).
- The in-app log reports a line lost at a record seam: the many-Home-trips soak in `frontend/src/lib/utils/appLog.test.ts` (mutation: `requeue()` drops the cut batch, 5 fail).
- KeyPackage pool topped up while connected: the `key_packages_low` refill test in `frontend/src/lib/services/WebMlsService.keyPackageRound.test.ts` (mutation: the generate call removed). Not observed: the production `key_package` row ages, a read-only measurement covered by `frontend/mls-core/tests/last_resort_rotation.rs`.
- Rows before ratchet, withheld-ack metric: the `row-health` wiring test in `frontend/src/lib/services/BaseMlsService.leadLostAck.test.ts` (mutation: the post replaced by a no-op). Server format: `messaging.controller.row-health.spec.ts`. Not observed: a production `[ROW_HEALTH]` count.
- Rows before ratchet, Tauri resume live-ahead persist: `TauriMlsService.resumeReload.test.ts` (mutation: `persistCheckpoint()` no-op, 3 fail).
- Rows before ratchet, `changeDeviceKey`: `BaseMlsService.rowsBeforeRatchet.test.ts` (mutation: the re-seal checkpoint bypassed, 4 fail).
- A Welcome sent again is published once: the "same Welcome sent again" tests in `apps/chat-delivery-service/src/services/messaging.welcome-membership.spec.ts` (mutation: the `already_ran` branch disabled, 2 fail). Not observed: a production `DELIVERY_ALREADY_RAN` count.

Closed 2026-12-12 (second pass), each entry deleted with its mutation proof:

- The FCM cache take runs on the native signal, the five-second timer is gone: `frontend/src/lib/utils/chat/fcmCacheSignal.test.ts` now asserts the refusal line a reading looks for, the take owed to the drain's end, and a source guard on `ChatBackgroundService.svelte` (mutations: `catchupEnded` returns early, 3 fail; the refusal line reworded, 1 fails; the gate forced open, 4 fail; a `setInterval` calling `take_fcm_cache` added, the guard fails). Not observed: the native `tellPage` hop at the PIN gate on a device (the Kotlin and Swift sources are only guarded statically).
- Signing out logs no push deregistration 401: `frontend/src/lib/composables/session/signOutEndsLiveSession.test.ts` (client sends no unregister; mutation: the call reintroduced, 1 fails) and `apps/chat-delivery-service/src/controllers/internal.controller.session-end.spec.ts` (the server deletes the ended session's push row; mutation: the by-session delete removed, 2 fail).
- A phone with notifications off is counted under `[PUSH_PERMISSION_OFF]`: `apps/chat-delivery-service/src/utils/push-coverage.spec.ts` (mutation: the count forced to 0, 1 fails). Not observed: the SQL against a real Postgres (its text is asserted) and a daily line on dev.
- The native socket's typed connect failure and the media bubble's reconnect: `frontend/src/lib/mls-client/initializeConnection.test.ts` (mutation: the transport branch disabled, 1 fails), `nativeSocketConnect.test.ts` (`kind: 'connect'` no longer typed, 1 fails), `mediaErrors.test.ts` (unreachable logged at error, 2 fail) and `useMediaReconnectRetry.svelte.test.ts` with `MessageBubble.mediaReconnect.svelte.test.ts` (the reconnect subscription removed, 3 fail). Not observed: the real Wi-Fi cut on the phones.

### H - not a reading: a build - 1

| Entry | Setup group | Needs | Fixtures | What to do, and what PASS looks like |
| --- | --- | --- | --- | --- |

## Closing a reading

Take it, then delete the entry (or, when part of the chantier remains, retitle it to name what is
LEFT). **Four ways to close one:** take it on the bench (the Mi 9T, the iPhone, the web, dev), take
it on the Android emulator when it is bucket I, write the test that provokes the event and assert the
behaviour when it is bucket T (the entry is deleted when that test is merged and green in CI), or
count it passed when it needs the owner's own hand (the school mailbox and the Lydia console
included, since 2026-12-11). Lower `READING_CEILING` in `tools/backlog-plan/plan.mjs` by the number closed. A reading that
fails is not closed: it becomes a P1 or P2 fix entry. Before the stable is cut, `bun
tools/backlog-plan/plan.mjs --owed 1.10.1` must pass. The rule behind it is in
[durable-rules](durable-rules.md#release-and-ci---cicd) (a reading carries its triage; the count has
a ceiling; a stable is gated on its readings).
