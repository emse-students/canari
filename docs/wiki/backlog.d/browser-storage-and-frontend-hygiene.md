## Frontend hygiene: storage failures, silent catches, noise, residuals and SvelteKit 3

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area. Readings that carry the `Reading owed - ` title stay separate entries._

### The 1.5.1 Pixel log - what the catch-up fix left (2026-10-30)

Svelte 5 warns `derived_inert` when a derived whose owner block is `INERT` (outro running) or destroyed is read from OUTSIDE that block (an async continuation, a callback, a parent reading a child's derived). It is not a read inside a teardown. Seen on the Pixel after salon sends (48 lines) and on web Firefox on opening a conversation or a profile (7 lines); not reproduced on desktop Chrome (2026-11-12). The in-app log keeps no stack, so the component is not named; the audit (`utils/svelteWarningAudit.ts`) now observes the in-app log wrapper, so the NEXT log carries the reading frames.

**Build:** name the component from the first log that carries the frames, then fix where it reads (most likely a value captured before an `await` and read after its block went). **Check:** a test that opens the view / sends and unmounts, with no `derived_inert` line.

### P3 - A browser whose storage is broken is told the connection failed (KILL-2, 2026-10-25)

When the browser serves no storage (`indexedDB` and `navigator.storage.estimate()` throw `Internal error`, `localStorage` is an empty in-memory store) the page boots to the PIN gate and says the connection failed, with the pill on offline. Retrying never helps and the user cannot tell the browser's storage is the fault. Still real: no storage-failure type exists in `frontend/src/lib`.

**Build:** classify a storage failure at boot as its own type where it is thrown, so the gate can name it (a distinct message is decided with the fix). **Check:** a boot test with `indexedDB` throwing shows the storage message and not the connection one.

### P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary

Each is the visible end of something upstream ("NOISE IS NEVER ACCEPTABLE"). Open:

1. **`[PENDING] pull ... on a DESTROYED MLS client`** (`BaseMlsService.ts:4342`): a caller holds a destroyed client; the caller is not yet found. Name it (stack at the line) and stop it pulling.
2. **`[MLS] revocation check not answered - treated as NOT revoked: SessionExpiredError`** (`mlsDeliveryApi.ts:1668`, at `warn`): a fallback taken on the device a `device_revoked` frame just revoked; the check uses a token that died with the session, so the answer was already known. Needs a design pass: do not ask on an ended session.
3. **`[RESET] CanariDBLog is still open elsewhere - delete deferred`** (`utils/indexedDbDelete.ts:35`): the wipe races its own log database. Needs a design pass: close the log DB before the delete.

**Check:** a web reading of sign-out and a device revocation shows none of the three lines.

### P3 - the small residuals the 1.8.3 and 1.8.4 reviews left, each with the test that closes it

Each line is deleted when it ships.

1. **Android banner instants.** `SupersededLines.actionInstants` (`SupersededLines.kt:59`) uses the replayed message's instants when the newest line is a placeholder, so "Marquer comme lu" can name an older instant than the newest shown line. Use the max instants across the shown lines; extend `SupersededLinesTest`. Also check that a `notify` throw from the system server (`RemoteException`, `DeadSystemException`) is classified as kept, not FAILED.
2. **The minesweeper page.** Escape on `/games/play` should follow the Back link (it closed the old modal) and the page needs a visually hidden `h1` (`routes/games/play/+page.svelte` has neither). A component test for each.
3. **The post composer.** `CreatePostForm.svelte:354`: the doc comment "The events a post as an association may link to" sits above `eventNotOfAuthorSentence` and describes something else. `unlinkableSelection` (`lib/posts/postEventLink.ts:57`) logs inside a `$derived`, so the line repeats at every recompute: log at the change. `LinkPreviewCard.svelte`: the wide-cover probe duplicates the Open Graph picture's probe (one helper), and the square-to-wide swap flashes.
5. **A landing counted as a gesture.** `notifNav.navigate` calls `advanceSelectionTurn`, so a completed landing counts as a reader gesture; give landings their own cause. `followPendingChatOpening.svelte.test.ts` asserts by reading the source of `MainChatPage.svelte`, a weak test: replace it with a behavioural one.
6. **The background worker's notice streak.** `MlsBackgroundWorker.kt` reads, increments and writes its failure streak (`KEY_CONSECUTIVE_FAILURES`) without a lock: two workers can both show the notice (harmless, a double notice).
7. **A chunk-count cap in `scanPng`** (`utils/imageFormat.ts`): the walk to the first `IDAT` is bounded by the file size, not by a counter; refuse a PNG with more than a few hundred chunks before `IDAT`, with a test on a crafted file.
8. **A `set-caches` run killed between its `.env` write and the recreate.** The `.env` then holds `AUTHENTIK_CACHE__TIMEOUT_*=0` lines no running container carries, and a rerun is REFUSED by the "nothing staged by hand rides along" check (fail-safe). Fix: `set-caches` treats those exact lines at `0` as the value it is about to write; `authentik-release.test.sh` plants a killed run and asserts the rerun recreates and passes.

### P3 - about a hundred promise rejections in the frontend end in an empty handler: triage owed, no fix yet

`silentCatchRatchet.test.ts` holds the count of the remaining shapes per file and fails on a new one (`git grep -nE '\.catch\(\(\) => (\{\}|undefined|null)\)' -- frontend/src`, tests excluded: 76 on 2026-12-16). The rule: ask of each handler whether it is the ONLY reader of the rejection. Another reader has it: leave it, with a comment naming that reader when not on the next line. A value the caller branches on: the branch logs. Nobody else reads it: `swallowed(tag, what)` (`utils/swallowed.ts`).

**Left:** `BaseMlsService.ts` (11), `mlsDeliveryApi.ts` (8), `progressDeadline.ts` (4), `initializeConnection.ts`, `setupMessageHandler.ts` (MLS worker area), the mail files, `callGroupCurrent.ts` and the `.catch(() => null)` values of the calendar and forms routes. Each row becomes a one-line comment naming the other reader, or `swallowed`; lower the ratchet count with each pass.

### P3 - SvelteKit 3: what the audit of #2613 left open (2026-10-28)

1. **`version.pollInterval: 0` does not stop Kit 3's version check** (a `visibilitychange` to visible and every window `focus` call `updated.check()`), so every resume fetches `/_app/version.json` once: a second owner of the stale-build question `staleBuild.ts` answers. **Closes** when `staleBuild` reads `updated.current` (one owner) or the fetch is measured and accepted here.
2. **The history-state format changed** (`sveltekit:metadata`): one Back after a deploy onto an entry written by the OLD build changes the URL and not the page (read, not reproduced). **Closes** with one reproduction on dev across a pre-release, then nothing or a reload on an entry without the new metadata.
3. **`reset: false` replaced `noScroll`/`keepFocus`** and changes where Back leaves focus and scroll on the `/posts` tabs; moot today, the feed scrolls in its own container. **Closes** if a page ever scrolls the document.
4. **adapter-node 6 derives the origin from `https` + `Host`**; no SSR code reads `url.origin` today ([architecture](../frontend/architecture.md#sveltekit-3-and-adapter-node-6-2026-10-27)). **Closes** the day something does: verify the derived origin behind nginx first.
5. **Kit 3.1.0 names no route for a crash before the first client navigation**, worked around in #2656 by matching `event.url`; **closes** when an upstream fix lands (report to sveltejs/kit). Kit also leaves `page.status` at 500 after a crashed page recovers through a same-address navigation; only `+error.svelte` reads it.
6. **A shallow `goto` replaced `replaceState`**, is async, runs `beforeNavigate` / `onNavigate` / `afterNavigate` and can abort a navigation in flight. NOT guarded: `reels/ReelCapture.svelte`'s `afterNavigate` (a shallow update resets `leaving`), `routes/calendar/+page.svelte`'s `afterNavigate` (re-reads `?association=` on a shallow update), and the shop's `onMount` shallow `goto`. **Closes** with each guarded on `nav.shallow` or shown harmless by a test.

### P3 - the mention list fed from a conversation's roster tells no homonyms apart and shows a merging duplicate

The pickers that search carry each row's earliest promo and formation, and `distinguishHomonyms` adds them where two shown rows share a name. The MENTION list (`components/shared/MentionDropdown.svelte`), fed from the roster, has neither: two same-name members read identical, the `[PICKER] homonyms with nothing to tell apart` warning repeats at every keystroke (noise), and an account mid Alumni merge that is already a member is offered.

**Build:** the roster rows reach `MentionDropdown` with the same `UserSearchRow` fields (promo, formation, merging flag), and the warning is computed once per list. **Test:** two roster members share a name and show their promos; the merging duplicate is absent.

### P3 - WebKit's `UnknownError` "Connection to Indexed Database server lost" is not classified as a closed connection (review of #4488, 2026-12-06)

`IdbConnection` classifies a closed connection from the DOMException NAME `InvalidStateError` (`isClosedConnectionThrow`). WebKit has a second shape, an `UnknownError` with that message, raised by `db.transaction()` or a request; unclassified, every later call meets the same dead handle until a cold start. NEVER seen in a log of ours, so the name must not be widened on a guess. **Signal that reopens it:** a failure line from an `IndexedDbStorage` method on iOS Safari or the home-screen web app whose cause is an `UnknownError` DOMException, after a long suspension (bench iPhone, web app in the background overnight, then a send).

### P3 - Envoyer mon journal a l'equipe: read one log sent from a phone, as an admin

Built (Settings > About, `POST /api/users/me/app-log`, `/admin/app-logs`, 30-day sweep; [app-log-submission](../app-log-submission.md)). Reading: on the bench phone, send a log, read it as an admin, confirm no message text appears in it.
