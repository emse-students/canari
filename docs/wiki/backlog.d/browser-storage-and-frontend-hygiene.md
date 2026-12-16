## Frontend hygiene: storage failures, silent catches, noise, residuals and SvelteKit 3

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The 1.5.1 Pixel log - what the catch-up fix left (2026-10-30)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

One production log of the owner's Pixel on `1.5.1` (cold start, network loss, backgrounding). Of the
lines the catch-up fix did not cover, three are settled since (batch 17, 2026-11-12, read in the
code): `playWhileVisible play() refused AbortError` is classified by `name` and the page's own facts
(`playWhileVisible.ts`, 2026-11-10); `pauseSocket: native disconnect failed` is answered by the frame
accepted before the refusal (`TauriMlsService.ts`, `pausePlatformSocket`, the Mi 9T sign-out reading
of 2026-11-08); `[QUEUE] delivery ... arrived twice` had one cause fixed (single-flight pulls,
2026-11-04, [chat](../frontend/modules/chat.md#one-pull-at-a-time-and-the-one-asked-meanwhile-is-owed-2026-11-04))
and its re-read is a row of the verification table. The boot restore's refusals are gone, read on both phones and the web,
[the last reading](../device-verification.md#the-web-readings-of-2026-12-07-190-alpha7-the-chain-lesson-under-the-gesture-chooser-tab-4-on-one-account).

**What is left: P2 - `derived_inert` after salon sends, 48 lines.** The Svelte 5 teardown race
([architecture](../frontend/architecture.md)) reached from the salon send path: a `$derived` read
after its owner was destroyed. Owed: name the component whose effect outlives the send - the stack
of the first `derived_inert` read on a build with the console kept - then fix that effect's
teardown, with a test that sends and unmounts. **1.10.1 logs (2026-12-14): 9 lines and the audit line never appeared; the audit now observes the in-app log wrapper itself (#4691 wrapped a second time), so the NEXT log carries the reading frames.**
**Not reproduced on the web (2026-11-12, dev `1.6.11-alpha.1`):** the W1 rig profile sent three
messages in a community salon on desktop Chrome, and three more under mobile emulation (412x915,
touch, after a reload) before going back to the list, the console kept with stack traces: no
`derived_inert`, no other warning or error. The Pixel's lines came from the Android WebView, so
the next reading is on the Mi 9T, at `alpha.2`.

**Seen again on the web, and it is NOT the teardown race (owner web log `1.8.3`, Firefox,
2026-11-27).** Seven `derived_inert` lines, in pairs, each on OPENING a view: a conversation
(13:08:47, after its stored page was drawn; 15:23:26, "Mes notes"), a profile (14:28:55, with its
parrainage and follow-status reads) and once after a read mark (16:18:44). Svelte 5.59.1 says it in
`execute_derived` (`reactivity/deriveds.js`) only when `is_destroying_effect` is FALSE and the
derived's parent effect is `DESTROYED` or `INERT` - so it is not a read inside a teardown, which the
[architecture](../frontend/architecture.md) pattern (a teardown reads only locals) closes and which
Svelte does not warn about. It is a derived owned by a block that is going out (`INERT`: an outro
transition still running) or gone, read from OUTSIDE that block afterwards - an async continuation, a
callback or a parent reading a child's derived. The in-app log keeps no stack, so the component is
not named. **Owed:** one reading in a browser with the console's stack (open a conversation, then a
profile, on a build with the dev warnings), then the fix where it reads - most likely a value
captured before an `await` and read after the block it belongs to has gone.

### P3 - A browser whose storage is broken is told the connection failed (KILL-2, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

When the browser serves no storage at all - `indexedDB` and `navigator.storage.estimate()` both
throw `Internal error`, `localStorage` an empty in-memory store - the page boots to the PIN gate
and says *"La connexion n'a pas abouti. Réessayez dans un instant."*, with the status pill on
*Hors-ligne*. Nothing is wrong with the connection, and retrying never helps: the user cannot tell
that their browser's storage is the fault, nor that a browser restart is the cure. Seen on
`1.4.1-alpha.3` after a test rig's whole-browser kill left a Chrome profile without its quota
database (the data was intact on disk and came back on a clean restart, so the product wiped
nothing). The fix is to classify a storage failure at boot as its own type where it is thrown, so
the gate can name it; whether it earns a distinct message is decided with the fix.
Re-read 2026-11-11: still real - no storage-failure type exists in `frontend/src/lib`. Re-read again 2026-12-11.

### P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Met on dev, `1.8.7-alpha.1`, desktop Chrome, during the passing-computer, refresh-receipt, Notifications
and back-link readings ([reading](../device-readings-1-10-1-web-b2.md)): four browser
sessions of two test accounts, every console line recorded over CDP and counted. Each line below is the
visible end of something upstream (the rule: [CLAUDE.md](../../../CLAUDE.md), "NOISE IS NEVER
ACCEPTABLE"). Three items of the first pass are closed and gone (the edge-injected CSP inline script was forgiven by owner decision 2026-12-07; it is the owner's and Cloudflare's side): the `Group not found` replay lines (fixed
2026-12-05, [history-reconciliation](../protocols/history-reconciliation.md#a-group-this-device-does-not-hold-is-not-walked-2026-12-05))
and the passing sign-in refusal logged as an error (fixed, now `info`).

1. **`GET /api/users/me/notes` answered 410 on every fresh device**: fixed 2026-12-10, the move asks
   `GET /users/me/notepad-held` (always 200) first ([legacy-compatibility](../legacy-compatibility.md)).
2. **Still open: `[PENDING] pull asked on a DESTROYED MLS client`** (1, a caller holding a destroyed client;
   the caller is not yet found). The other lines of the first pass (the presence poll, the post page's token
   read and the attached form's read on a dead session) are fixed: `isSessionEnded` turns them into one `log` line.
3. **`[MLS] revocation check not answered - treated as NOT revoked: SessionExpiredError`** (2, at `warn`):
   a fallback taken on the device a `device_revoked` frame had just revoked - the check is asked with
   an access token that died with the session, so its answer was already known. Needs a design pass.
4. **`[RESET] CanariDBLog is still open elsewhere - delete deferred`** (2): the wipe races its own log
   database. Needs a design pass.

_2026-12-05, `1.9.0-alpha.1`: item 1 met again, once (`GET /api/users/me/notes -> 410`), on a device freshly minted on W3 ([sitting](../device-verification.md#the-readings-of-2026-12-05-190-alpha1-on-the-mi-9t-the-iphone-12-and-dev))._

### P3 - the small residuals the 1.8.3 and 1.8.4 reviews left, each with the test that closes it


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Non-blocking findings of the adversarial reviews, gathered so none lives only in a chat. Each line is
deleted when it ships; a line that grows becomes its own entry.

1. **Android banner instants (review of #4110).** `SupersededLines.actionInstants` falls back to the
   REPLAYED message's instants when the newest line is a placeholder (`sentAt` 0), so "Marquer comme
   lu" can name an older instant than the newest shown line. Use the max instants across the shown
   lines, or the server instant; extend `SupersededLinesTest`. Also check that a `notify` throw caused
   by the system server (`RemoteException`, `DeadSystemException`) is classified as kept, not FAILED,
   as the shade reads already are.
2. **The minesweeper page (after #4106).** Escape on `/games/play` should follow the Back link (it
   closed the old modal; a desktop keyboard user has lost it), and the page needs a visually hidden
   `h1`. A component test for each.
3. **The post composer and the link preview (review of #4150-#4152).** `CreatePostForm.svelte`: the
   doc comment "The events a post as an association may link to" sits above `eventNotOfAuthorSentence`,
   which needs its own. `unlinkableSelection` (`lib/posts/postEventLink.ts`) logs inside a `$derived`,
   so the line repeats at every recompute (noise rule): log at the change, not in the derivation.
   `LinkPreviewCard.svelte`: the wide-cover probe duplicates the Open Graph picture's probe (one
   helper), and the square-to-wide swap flashes.
4. **The background worker's notice streak (same review).** `MlsBackgroundWorker.kt` reads, increments
   and writes its streak without a lock: two workers can both show the notice (harmless, a double
   notice).
5. **Connectivity (residual of #4171).** The pending pull and the history batch of `mlsDeliveryApi`
   call `notifyServerReachable()` from a raw fetch with no stack, so a WebView answer can still lift a
   verdict the plugin earned ([offline-and-weak-network](../frontend/offline-and-weak-network.md)):
   thread the `Response` through so its stack is known; extend `connectivity.test.ts`.
6. **A size refusal remembered by file name (#4167).** It is never consumed, so a later unrelated
   empty pick of a file with the same name reads "too large". Key it on the pick, consume it once.
7. **A landing counted as a gesture (review of #4224).** A `notifNav` landing that completes selects
   with the tap's cause (`openNotificationTarget` passes `notifNav.from`) and so counts as a reader
   gesture; give landings their own cause, or pass `gesture = false`. A salon press is counted twice
   (harmless). `followPendingChatOpening.svelte.test.ts` asserts by reading the source of
   `MainChatPage.svelte`, a weak test: replace it with a behavioural one.
8. **A chunk-count cap in `scanPng` (review of #4226).** The walk to the first `IDAT` goes "however
   far"; refuse a PNG with more than a few hundred chunks before `IDAT`, with a test on a crafted file.
9. **A `set-caches` run killed between its `.env` write and the recreate (1.8.4).** The `.env` then
   holds `AUTHENTIK_CACHE__TIMEOUT_*=0` lines that no running container carries, and a rerun is REFUSED
   by the "nothing staged by hand rides along" check (fail-safe, the hand step shown;
   [authentik](../infrastructure/authentik.md)). The fix: `set-caches` treats those exact lines at `0`
   as the value it is about to write, not as a staged change, so the rerun completes by itself;
   `authentik-release.test.sh` plants a killed run and asserts the rerun recreates and passes.

### P3 - about a hundred promise rejections in the frontend end in an empty handler: triage owed, no fix yet


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

**Counted on `main`, 2026-11-12 (81 shapes remain in 48 files after (the ratchet reads wrapped, parameterised and `async` shapes too, after review); the three remaining `preload` handlers and the `hooks.client.ts` native-fetch import are tails or reload races still to be named the sweep of 2026-12-16)** (`frontend/src`, tests and comment lines excluded): **101**
handlers that take a rejection and return nothing - 72 `.catch(() => {})`, 18
`.catch(() => undefined)`, 11 `.catch(() => null)`. The backend services hold none of these three
shapes. The count is of SHAPES, not of defects: a good part of them are correct. The rule every
task carries is *every swallowed branch logs*; what is owed is to sort the 101 by it, not to
rewrite them in one pass.

```sh
git grep -nE '\.catch\(\(\) => (\{\}|undefined|null)\)' -- frontend/src
```

#### The rule that tells one from the other

Ask of each handler: **is it the ONLY reader of this rejection?**

- **A legitimate tail - another reader has the rejection.** The same promise is awaited, returned
  or handled somewhere else, and the empty handler exists only so that a second reference to it
  does not raise an unhandled rejection or break a chain. The shapes: a serialization tail
  (`tail = run.catch(() => undefined)` while the caller awaits `run`), a wait for something
  another path owns (`await inFlight?.catch(() => {})`), a handle kept beside the one that is
  returned. Nothing is lost: leave it, and say so in a comment where the other reader is not on
  the next line.
- **A value, not a silence - the caller reads the answer.** `.catch(() => null)` followed by a
  branch on `null` that logs or reports is a conversion, and the log belongs to that branch. It
  is correct only if the branch exists and says something; and a `null` that means both "absent"
  and "the read failed" is the defect the rule *a status code is an answer, a transport failure
  is not* names.
- **A swallowed failure - nobody else reads it.** The handler is the last place the rejection
  exists: a save, a delete, a lock release, a native call, a navigation. In a best-effort path
  the line is all a loss leaves, so it logs at the level its consequence deserves; and where the
  failure changes what the user should see, it is not best-effort at all.

#### Passes done

- **`utils/chat/actions.ts` (2026-12-15):** of its 7 shapes, 4 were swallowed failures (2 membership
  cleanups, 2 add-lock releases) plus 1 queue-idle wait, now `.catch(logSwallowed(log, ...))`; 1 was a
  value that conflated "meta read failed" with "group not found" (`handleWelcomeRequest`); 1 stays
  (`getGroupUserMembers(...).catch(() => null)`, a value whose branch logs). The conflation was in
  the SOURCE: `MlsDeliveryApi.getGroupMeta` swallowed every failure into `null`, so removing the
  caller's `.catch` alone changed nothing. It now answers `null` only for the server's `{ found:
  false }` (a 404 is doubt: the handler never sends one) and THROWS otherwise (`ApiRefusalError` for a non-2xx, the fetch layer's
  `TransportFailureError` for no answer, `NotFromApiError` for a 2xx that is not the API's, `UnexpectedApiShapeError` for API JSON of an unknown shape). Its
  consumers: `handleWelcomeRequest` (propagates to the entrance, which reports `FAILED:`),
  `setupMessageHandler` Welcome (was a silent `.catch(() => null)`, now logs and falls back to
  memory), `outbox` pre-send and `recovery` re-add (already caught and logged; recovery then asks
  `getGroupServerStatus`), `BaseMlsService`/`mlsHost` (plain pass-through). Tests:
  `actions.swallowedRejections.test.ts`, `mlsDeliveryApi.groupStatus.test.ts`,
  `setupMessageHandler.test.ts`. The other files are untouched.

- **The sweep of 2026-12-16 (28 sites, MLS, mail, calendar and minesweeper areas left alone):** the swallowed failures outside those areas (local store saves and deletes in `conversations.ts`, `recovery.ts`, `outbox.ts`, `useChannelWorkspaces`; add-lock releases in `groupCreation.ts`; native flags in `biometric.ts`; the pinned-messages read and the forms token pre-fetch, which stay quiet (debug, with the reason) for the routine failures of a background read - no connection, a session that ended, a 401/403 - through `routineFailure`, decided by type; `notifyReaction` never rejects, so its two dead `.catch` were removed; the boot and expired-session redirects; the private-browsing probe; the Tauri last-active store write; the export fonts; the legacy-state purge) now end in `swallowed(tag, what)` (`utils/swallowed.ts`, a warning in the in-app log, `d` for two cosmetic ones). `silentCatchRatchet.test.ts` is the gate this entry asked for: it holds the count of the remaining shapes per file, found by `test/silentCatches.ts` (comments and strings blanked, wrapped calls counted) and fails on a new one. **Left:** the same triage of `BaseMlsService.ts` (11), `mlsDeliveryApi.ts` (8), `progressDeadline.ts` (4), `initializeConnection.ts`, `setupMessageHandler.ts` (MLS worker area, open PR), the mail files, `callGroupCurrent.ts` and the `.catch(() => null)` values of the calendar and forms routes; each remaining table row either becomes a one-line comment naming the other reader, or `swallowed`.

#### How to take it

By file, largest first (`BaseMlsService.ts`, `utils/chat/actions.ts`, `setupMessageHandler.ts`,
`sessionAuth.ts`, `useChannelWorkspaces.svelte.ts` hold about a third). Each pass ends with a
number: how many were tails, how many values, how many now log. A source guard that holds the
count per file from rising is the gate to add with the first pass - written then, when the
legitimate shapes it must allow are known from the code and not guessed here.

### P3 - SvelteKit 3: what the audit of #2613 left open (2026-10-28)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

An audit of the SvelteKit 3 upgrade (#2613) read kit 3.1.0 against 2.70.3. Its two P2s are fixed (a page crash: #2656; a `goto` to a path with no route: [architecture](../frontend/architecture.md#a-path-no-route-matches---apppath-for-code-gotoapppath-for-the-rest)). What it found and nothing has fixed, each with what would close it:

1. **`version.pollInterval: 0` does not stop Kit 3's version check** (read in `client.js`: a `visibilitychange` to visible and every window `focus` call `updated.check()`, outside the poll). So every resume of a tab or of the app fetches `/_app/version.json` once; the comment in `kit.config.js` claimed the opposite and was corrected. Not a defect while the fetch is cheap - but it IS a second owner of the stale-build question `staleBuild.ts` answers. **Closes** when `staleBuild` reads `updated.current` (one owner) or the fetch is measured and accepted here.
2. **The history-state format changed** (`sveltekit:metadata`): one Back after a deploy onto an entry written by the OLD build changes the URL and not the page (read, not reproduced). **Closes** with one reproduction on dev across a pre-release, then either nothing (it heals on the next navigation) or a reload on an entry without the new metadata.
3. **`reset: false` replaced `noScroll`/`keepFocus`** and changes where Back leaves focus and scroll on the `/posts` tabs - moot today, the feed scrolls in its own container. **Closes** if a page ever scrolls the document.
4. **adapter-node 6 derives the origin from `https` + `Host`**; no SSR code reads `url.origin` today ([architecture](../frontend/architecture.md#sveltekit-3-and-adapter-node-6-2026-10-27)). **Closes** the day something does: verify the derived origin behind nginx first.
6. **A shallow `goto` replaced `replaceState`**, and it is async, runs `beforeNavigate` / `onNavigate` / `afterNavigate`, and can abort a navigation in flight. Guarded: the root layout (x3), `AppSidebar`, `CameraScreen`, `ChatBackgroundService`, `unsavedChanges`. NOT guarded: `reels/ReelCapture.svelte`'s `afterNavigate` (a shallow update resets `leaving`), `calendar/+page.svelte`'s `afterNavigate` (re-reads `?association=` on a shallow update), and the shop's `onMount` shallow `goto` (can abort the navigation that is landing). **Closes** with each guarded on `nav.shallow` or shown harmless by a test.
7. **The checkout return still learns from failure** (`navigate` in `hooks.client.ts` assigns `window.location.href` when `goto` fails). Its targets are `AppPath` now, so a missing route is not what it catches; what is left is a navigation failing for another reason on the payment return, never observed. **Closes** with one payment return read on a device, then `gotoAppPath` without the catch.
8. **Kit 3.1.0 names no route for a crash before the first client navigation** (`initialize` builds the event from the state before assigning it), worked around in #2656 by matching `event.url`. **Closes** when an upstream fix lands - worth reporting to sveltejs/kit. Kit also leaves `page.status` at 500 after a crashed page recovers through a same-address navigation; only `+error.svelte` reads it.

### P3 - the mention list fed from a conversation's roster tells no homonyms apart and shows a merging duplicate


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found after #4170 (2026-11-26). The pickers that search (`UserAutocomplete`, `MultiUserSelector`, the
directory) carry each row's earliest promo and formation, and `distinguishHomonyms` adds them where two
shown rows share a name ([profiles-and-access](../profiles-and-access.md)). The MENTION list, when it is
fed from the conversation's roster instead of the search, has neither: two members of the same name
read identical, the `[PICKER] homonyms with nothing to tell apart` warning repeats at every keystroke
(noise), and an account in the middle of an Alumni merge that is already a member is offered, where
every searched picker hides it.

**What closes it:** the roster rows reach `MentionDropdown` with the same `UserSearchRow` fields (promo,
formation, the merging flag) the search gives - one shape for every picker (owner, 2026-11-26: one
homogeneous app) - and the warning is computed once per list, not per keystroke. **Tests:** a component
test where two roster members share a name and show their promos, and the merging duplicate is absent.

### P3 - WebKit's `UnknownError` "Connection to Indexed Database server lost" is not classified as a closed connection (review of #4488, 2026-12-06)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

`IdbConnection` classifies a closed connection at the throw from the DOMException NAME `InvalidStateError` (`isClosedConnectionThrow`). WebKit has a second shape for a database process that died under a page: an `UnknownError` whose message is "Connection to Indexed Database server lost. Refer to the Safari Web Inspector for more information", raised by `db.transaction()` or by a request. It is NOT classified, so it is neither dropped from the cache nor retried: every later call meets the same dead handle until a cold start.

**It was never seen in a log of ours.** The 1.8.3 iPhone log showed only `InvalidStateError`. So nothing here is confirmed, and the name must not be widened to `UnknownError` on a guess (it also covers unrelated storage failures). What would show it: an `IdbConnectionClosedError`-less failure line from an `IndexedDbStorage` method, on iOS Safari or an iOS home-screen web app, whose cause is an `UnknownError` DOMException, in the in-app log after a long suspension. A reading on the bench iPhone in the web app (background overnight, then a send) would catch it; until one does, nothing changes.

### P3 - Envoyer mon journal a l'equipe: read one log sent from a phone, as an admin


Built: Settings > About button with confirmation, `POST /api/users/me/app-log`, admin list and download at `/admin/app-logs`, 30-day retention sweep ([app-log-submission](../app-log-submission.md)). Reading: on the bench phone, send a log, read it as an admin, and confirm no message text appears in it.
