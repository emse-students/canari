# Testing methodology: what a verdict may rest on

Part of [testing-methodology](testing-methodology.md). Rules 1-4, 37, 38, 39, 40 and 44, plus the harness faults of
the manifest and the runner that belong with them. The rig itself is
[the harness README](../../tools/cross-client-harness/README.md); this page is the epistemics.

## The harness's own declarations

- **A phase that does not declare a device cannot arm it, and the skip names the wrong thing.** MUT-18
  drives the phone but `checks.mjs` said MUT needs `W1 W2`; the preflight never touched A1 and the
  check recorded `SKIPPED - second client not reachable`, pointing at the cable instead of the
  declaration. Read a skip's reason against the phase's `needs` before believing it. `checks-selftest.mjs`
  asserts the declaration against the source of every script a phase names.
- **A door spelled at runtime is invisible to that gate.** The gate reads source for the LITERAL
  spellings by which a runner reaches a device (`PORTS.W3`, `becomeANewDevice`, `PORTS.A1`,
  `sameAccountAs`, `tauri.localhost`). A computed `PORTS[name]` together with the device NAME as a string
  literal in the same file now counts as a door: it can only over-report (a preflight), while the
  direction it closes cost a verdict (NOTIF-15 graded FAIL on a product question because a scratch
  browser was not running). A door is code, not prose: a `tauri.localhost` in a COMMENT must not count.
  The gate believes whatever source LOOKS like, so an unknown spelling reads as an absence.
- **A self-test invoked by nothing is documentation.** The two log classifiers and the phase
  declarations are `make test-harness`, inside `make test`, and CI runs them on any change under
  `tools/cross-client-harness/`. None touches a browser, a phone or production, so the gate costs
  seconds and cannot be skipped for being expensive.
- **Two branches of one helper owe the same precondition, or the weaker is the floor.** `openDM`
  reloaded on desktop (which showed the conversation list as a side effect) and navigated on the phone
  (list hidden). Where two paths claim to establish a state, name it and assert it on both.

## Rule 1. A verdict is never computed over a projection of its own evidence

A capture filter is presentation: the verdict reads everything the run produced and only the report is
abridged. If the two must share a regex, the verdict's is the superset (`heal-web.mjs` ran its matchers
over a display-filtered console and reported `escalated=false` on a run whose repair ran).

**A change log is a projection too.** `synboot.mjs` records a mark only when the banner or layout offset
CHANGES; a verdict counting marks as samples scored a fix's perfect evidence as FAIL. When the record is
transitions, state the verdict in transitions ("zero changes after ready"), never "one distinct value".
The mark fires on a change in the WHOLE probe, so compare only the field being judged.

## Rule 2. Every action asserts its own post-condition, and it is the RIGHT state

An action that cannot prove it took effect still yields a verdict, and the verdict is fiction. Seen five
times: `am kill` on a foreground process is a silent no-op (go HOME first, then assert `pidof`); a
"relaunch" that opened a new tab; a `pidof` that exits 1 exactly when the thing it measures happens; a
swallowed failed navigation that left the check counting rows on the previous screen; a zoom button never
clicked because the guessed `aria-label` did not exist (the check still asserted "something changed").

"Did the state change" is almost never the assertion; "did it change into the RIGHT state" is (a pinch
check saw the scroll move while the page had zoomed about the wrong point). **Validate every check as a
NEGATIVE CONTROL against the unfixed build** and set its tolerance from those two measurements. A check
never seen to fail is not a check.

## Rule 3. A green is wrong until its evidence says otherwise, and a FAIL too

A FAIL is not evidence about the app until the fixture and selector are ruled out: a media check passed
against a PNG with invalid CRCs (never rendered); `check-feed-retry` failed against a visibly rendering
feed because it counted `article` / `data-post-id`, which the feed does not emit. A locator failure does
not bias the verdict in a predictable direction, so it cannot be discounted as "conservative".

## Rule 4. The absence of a failure is not evidence of success: prove the path EXERCISED

Every check asserting the absence of something needs a second, POSITIVE assertion that the mechanism
fired, reported next to the verdict so a VOID is never read as green (WP-DIRECTBOOT-1: zero 403s counted
while the avatars were cached and no request was made).

- **Two success logs one word apart:** `fetchAvatar: from cache for X` (cache hit, nothing under test
  ran) versus `fetchAvatar: avatar cached for X` (an HTTP fetch ran). A matcher alternating both reports
  success for the one outcome proving nothing. Read the source at the log site; force the path by removing
  what makes it skippable (`adb shell run-as fr.emse.canari rm files/avatar_*.jpg`, possible because the
  build is debuggable, rule 17).
- **The cheapest positive control is a client still on the old build.** `synboot.mjs` read zero banners on
  both web clients; A1's APK bundle predates the fix, and the SAME probe caught the banner there, so the
  zeros mean something. (It also showed the 29 px displacement is a desktop-layout consequence.)
- **A whole phase can be the path that never ran.** A script selecting ONE check from `argv[2]` with a
  default (`|| '4'`) and a bare manifest entry ran two of five NOTIF checks and reported the phase;
  `tab236.mjs` implements checks 2, 3, 6 and ran 2. The manifest spells every argument out. A default is
  indistinguishable from a choice, so **a coverage omission belongs in the manifest as a sentence, never
  as an absence** (LIFE-5 reboots the phone and needs the pattern: a named human check).
- **A runner buffering its child's output until exit cannot report the failure that never exits.** Two
  `notif.mjs` processes sat four hours. `run.mjs` now has a heartbeat and a watchdog bounding SILENCE (well
  past NOTIF-10's deliberate 600 s of quiet) that kills and ACCUSES rather than retrying, and reports
  `STALLED` as itself.
- **Where the defect can be re-created, the check re-creates it.** WP-RELOAD-DL-1 asserts a reload does not
  navigate, which a build with deep links broken also passes; deleting
  `sessionStorage['canari:deeplink:handled']` and reloading brought the replay back, turning "nothing
  happened" into "the guard held".
- **When the re-creation is a race, assert that it was won.** `burn.mjs` sends, reloads, asserts delivery;
  a run that misses the checkpoint window (narrowed from 300 ms to under 60 ms) delivers identically. The
  premise is reported separately and a run that failed to reproduce is `INCONCLUSIVE`, never `PASS`.
- **The witness must not depend on listening at the right millisecond.** The repair's log line was missed
  on the passing run (`burnedLine: null`); the durable counters (deficit before, deficit after) can be read
  at leisure. Where a mechanism leaves both a log and a state, the state is the witness.

### A run that printed PASS while the branch never ran

WP-ECHO-1 v2 printed PASS on seven real sends, but they were at 13:20:23-39 and the first drain opened at
13:20:42: nothing was sent during a drain, the correct verdict was VOID. A delay cannot aim at a duration
the app chooses (the bulk-ingest window measured 15 ms to 1.4 s). Two general fixes:

- **Trigger on the system's own signal, not a delay:** arm the composer, wait for the phone's log to show a
  new window, fire into it (`armComposer`/`fireComposer`; `send` is their composition).
- **Report the exercise count next to the verdict, from an exact discriminator.** `[ADD_MSG] ✓ Message
  added` is logged only by `addMessageToChat`; inside a window an inbound message buffers without logging
  and the flush goes through `batchAddMessages`, which never logs it, so the line there can only be an own
  message on the live path. `inside a window: N`, and **N = 0 is VOID**. To act inside a window you do not
  control, find the line that opens it and a line only the branch under test can emit.

### The corollary for a performance verdict

Fast and skipped look identical on a clock. WP-ANR-1 measured 2 331 ms (defect 58.6 s) from `onReceive` to
`drainPendingOutbox: done` against the 60 s `goAsync()` budget, but a drain that saw the radios off and
gave up would finish as fast. A duration is a lower bound on work done, never proof it happened. The
exercise assertion is a COUNT of the expensive operation from a line only it emits: 100
`PrivateMessage::try_from_authenticated_content`, 100 DISTINCT ratchet generations, and ONE
`MlsDeviceKeyStore.retrieve` for the process (the `O(|mls.bin| + N)` shape observed; the load count is what
catches a regression to the per-message entry point, which is fast per call).

## Rule 37. A request sent is not a request answered

DEL-10 counted `Network.requestWillBeSent` for the group `DELETE`; with the radios cut the event fires and
the request goes nowhere. Keep each matching `requestId` and count only `Network.responseReceived` with a
requestId in that set, recording the STATUS: attempt and answer are separate numbers ("sent once offline,
answered zero times"). And the client's answer is still not the state of the world: `del10` reads
`dm_groups."deletedAt"` over `psql` after the run (`onServerAfter`), because the defect WAS a group
surviving server-side.

## A measurement on a dirty estate cannot separate the mechanism from the debris

Sweep, then re-measure (2026-09-06, one defect read three times, two wrong). A client's `needed=N` is a
subtraction over a fetched number: it reports the pool's LEVEL and says nothing about the flow, so ask the
side that holds the ledger. But the server's numbers (148 prekeys inserted, 49 pruned, 98 "claimed") were
true and the conclusion wrong, because 42 throwaway groups left by a crashed check were claiming them; swept
by `cleanup.mjs`, the same run showed every publish followed by a purge of the whole batch. **Where a
quantity is attributed between two mechanisms, remove one and measure again** - reasoning about shares is
how a correct measurement yields a wrong finding. This is why `PASS-DIRTY` rows and debris warnings are not
hygiene: the preflight had listed the 42 groups (`server-side delete owed, run cleanup.mjs`) on the misread
run.

## Rule 38. A throw is not a verdict

`grp3`/`grp8` threw when no removable id outside the owner's existed. `removableIds` comes from the panel's
`Retirer <id>` controls, so none means the Add did not land or the roster has not rendered it: both product
findings, and a throw skips `recordObserved`, the only thing that drains the consoles into the row (GRP-8 left
a five-line log).

- A failed precondition is recorded, not raised: `identifyPeer` returns null, prints the roster count, the
  caller records a FAIL through `recordObserved`.
- Capture the discriminator while readable (`invitationPending` only with the panel open: read at the seam).
- An early exit is visible in the assertion: GRP-8's loop `break`s, so `rounds.length === 2` joins the
  conjunction (else `rounds.every(...)` is vacuously true).
- **Member rows are never printed** (display names of real production accounts, public repo): the count and
  the pending flag carry the diagnosis.

A check raises only for what makes the QUESTION unaskable (a client that will not attach, a selector the
product no longer has); anything the product could plausibly have done is a verdict carrying its evidence.

## Rule 39. Look at the client before reading the rig; a stuck web client is reloaded, not diagnosed

A preflight refusal (`W1: still LOCKED+overlay on /settings after 4 repair(s)`) was a device-management modal
a human left open; one `innerText` and one screenshot settle it, but the diagnosis went through seven files.
Order: (1) look (`bun state.mjs` four-field health, `bun shot.mjs <port>`); (2) reload (idempotent: erases a
leftover modal, wrong route and stale bundle at once; the preflight should do this by default,
[backlog](backlog.md)); (3) only then read the rig. **The phone is excluded from the reload**: `goto` on A1
reloads the Tauri webview, re-locks the PIN and breaks IPC callbacks into the old document (`chat.mjs`
throws). **A reload says what it erased** (read the state, log it, then reload). Speculating about a live
system is usually slower than looking.

## Rule 40. A log classifier's key belongs to the log site, not to one of its callers

The line at `messaging.service.ts:490` is reached by four entry points (`send`, its deferred retry
`send-...-def`, `welcome-send`, `reactivate`); the rule named `send-`, so the same successful push was known
from one and `unexplained` from three (GRP stopped at pass 1 on 13 lines). A trace prefix is a fact about the
CALLER, the line about the SITE: enumerate the site's callers (grep the private method, not the tag). A live
window cannot show the gap (an unexercised entry point appears as nothing); `srvclassify-selftest.mjs` pins
all four callers. A fix keyed on a shared cause is applied to every rule sharing it in the same edit. The
counter-half: `PUSH_DEFERRED` stays keyed on `send-` because `scheduleDeferredPush` has exactly one caller;
widening it would move a real signal into a bucket that does not break `clean`. Count the callers.

## Rule 44. A test copied beside a pinned copy of its subject adds a case, not a catch

The converse: ten byte-identical specs beside byte-identical NestJS modules (an `exact` group in
`declared-duplicates.mjs`) re-ran the same assertions (deleted 2026-10-21, -81 cases). **The test of a copy
is whether anything it reads differs per copy**: `http-error-log.spec.ts` builds its `AxiosError` from the
`axios` its own service resolved (kept, `keepEachCopy`), likewise `framework-boot.spec.ts` in all four
services. See [test-suite-reform](test-suite-reform.md#72-the-declared-copies-deleted-2026-10-21).
