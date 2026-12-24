# Testing methodology: the check itself, over time

Part of [testing-methodology](testing-methodology.md). Rules 18 to 34, 38, 39, 40 and 44.

## Rule 18. A check is a claim about a mechanism, and it rots when the mechanism moves

- **A check softened to survive a defect carries a debt that comes due with the fix.** MUT-19 was demoted
  from "the peer never painted the original" (a scheduling race: `false` then `true` within an hour) to the
  settled state; once the queued entry is withdrawn there is no race, so a single sighting is a defect and
  the assertion goes back. **MUT-21 returned `true` unconditionally** (a row reporting FAIL and tallying ok
  is a check switched off in one place and alive in another).
- **A simulation is only faithful to the mechanism it rewinds; name what it cannot reach.** MUT-15 wiped one
  `localStorage` key to simulate a fresh device, which stopped being a simulation once pin state had another
  source (the cursor stayed at the head: no frame re-read). **MLS gives a device no echo of its own frames**,
  so a device can never recover from the log a pin it placed ITSELF: the peer pins, the device under test
  receives. The working rewind is a snapshot of the stream cursor and seen-ciphertext set before the frame
  (one frame back, not ninety days). What it cannot reach is written in the row (`doesNotCover`: the
  `history_bundle` half needs a genuine fresh enrolment, [device-verification](device-verification.md)). A
  check naming its blind spot is worth more than one implying none.

## Rule 18b. A verdict is evidence only for the assertions that produced it

COMM-5 was recorded PASS with `liveWithoutReload: false` in its own row (the then-check let a reload
deliver the capability); `capabilityIsLive` was added later and never re-run, and that recorded `false` WAS
the defect found fifteen hours later (four `workspace.*` events dropped by both socket clients). A row names
its check (`check`, `checkSha` in `results.mjs`, the sha256 of the ENTRY script; a shared gesture in
`comm.mjs` is not covered, and the code says so). Before believing a green row compare `checkSha` with the
runner on disk: a changed check is a verdict about a different question.

## Rule 19. A script owns a few checks, and every check is independent

Owner directive: scripts for a limited number of tests, and a test is independent so it can run in any
order. A file owning a whole phase fails as one unit (one throw in check three silences four to twelve). The
test of independence is **does the check pass ALONE and in any position** (MSG-8b passing alone while
failing in its phase is only attributable because of it). A check leaving an overlay, backgrounded page or
extra tab breaks every later one (rules 7, 8); one passing on the previous check's litter is worse than one
failing honestly. Sequence is a convenience, never a requirement.

## Rule 20. Residue is a claim about the app before it is a claim about the check

`recon.mjs` found four messages one device held and no other did; the dates (90 minutes against MUT-19's
30) could neither convict nor acquit. One `mut.mjs --only 19` and one re-measure turned four into five:
attribution by a causal test, not by reasoning about timelines. **And the residue was the defect**: a
tombstone for a message no peer ever received, the app's own durable answer to what a user does. A teardown
is correct only for state the check creates that the app would never have created itself; find WHY the
state exists first. A check that can leave state another instrument reads as a defect must ASSERT it
(MUT-19 reads the sender's store: on screen a dropped row and a tombstone are identical).

## Rule 21. A rule the harness writes in prose is a rule the harness will break

`goto()` carried "DO NOT USE ON A1" in its doc comment for weeks; three callers did it. MUT-18 went
PASS-DIRTY on A1 with `Uncaught TypeError: Cannot read properties of undefined (reading 'runCallback')` at
`(no url):1:28`: Tauri delivers command errors by evaluating `window.__TAURI_INTERNALS__.runCallback(...)`
into the page (`format_raw_js`), char 28 is where it is read, so the document had been replaced under an
in-flight IPC call by the harness's own `Page.navigate`. `goto` now REFUSES A1 unless given `{ relaunch:
'why' }`; `openDM` takes the click path. A rule enforceable at a seam belongs at the seam.

## Rule 22. A test file nobody executes reads as coverage

Sky's `tests/api.test.ts` was never found by vitest's `include` (only `src/`) and had rotted (a mock missing
an export, an env assignment after a hoisted import: every case would have answered 500). A green suite
says only that the files it FOUND passed. When a suite lives outside a pattern's roots or an `include` /
`testMatch` is edited, compare the reported file and case COUNT with what is on disk.

## Rule 44. A test copied beside a pinned copy of its subject adds a case, not a catch

The converse: ten byte-identical specs beside byte-identical NestJS modules (an `exact` group in
`declared-duplicates.mjs`) re-ran the same assertions (deleted 2026-10-21, -81 cases). **The test of a copy
is whether anything it reads differs per copy**: `http-error-log.spec.ts` builds its `AxiosError` from the
`axios` its own service resolved (kept, `keepEachCopy`), likewise `framework-boot.spec.ts` in all four
services. See [test-suite-reform](test-suite-reform.md#72-the-declared-copies-deleted-2026-10-21).

## Rule 23. Code that leaves this process is data while it is here

Every browser expression is a template literal handed to CDP as a string; Node reads the escapes first:
`\r` leaves as a carriage return, `\s` as the letter `s`. `chat.mjs`'s `HEADER_NAME` `/[\r\n]+/` reached the
page cut in half by a real newline (`SyntaxError` on every call, so `ensureConversation` never ran); `nav.mjs`,
`synopen.mjs`, `comm8.mjs` carried `/\s+/` arriving as `/s+/`: valid, silent, asking a different question
(`comm8` could not say yes). `String.raw` makes the shape immune by construction; `rawcheck.mjs` (exit
non-zero, validated as a negative control on all four sites) reports only page-side expressions and
`RegExp` inputs, so its reader does not learn to skip it. General: when a string authored in one language is
parsed by another (page-side expression, regex from a template, shell assembled in Node, SQL assembled in a
shell), name the LAST parser and confirm the escapes survive by RUNNING it (four reviews read all four sites
as correct).

## Rule 24. A search that walks outward finds a container

COMM-4 found a card by walking up to the nearest ancestor carrying THIS run's community name; for cards
previous runs left, that ancestor was the container holding all six, counted as a second card (two cards
reported where the store held one row, on every run). Bound what the search may land on: an ancestor is a
card only if it holds exactly ONE description. Second fault: the invitee's card counted zero because the
expected wording was rebuilt from `names.mjs` (the sidebar search key, a first name) while the card shows the
resolved profile name; `saysMessage` matches the LITERAL parts with anything at placeholders and spells no
display name. The two faults hid each other. A count disagreeing with the store is a question about the
instrument first.

## Rule 25. A predicate that samples a moving value reports a frame, not a state

`clearOverlays` skipped anything at computed `opacity: 0`, but a dialog renders at 0 for the first frames of
its entry transition, so a runner arriving then was told the screen was clean under a 894x631 modal; the
death came gestures later as `no stable element`. The repair is not a wait (a sleep is the same race with
better odds): an element at opacity 0 counts as present while its OWN transition is running (narrower than
`IS_MOVING_FN`, which walks ancestors for "can this be clicked", so motion above a truly hidden element is not
presented as debris). Armed both ways: six opens caught mid-fade, an idle page reads clean.

## Rule 26. A panel's lifetime belongs to whoever opened it

A settings panel is a `position: fixed` backdrop. Gestures acting INSIDE one (`revokeChannelAccess`,
`setMemberRole`, `cyclePermissionCell`) leave it up. Since #1171 every control writes itself, the Save went,
and `saveChannelAccess` was deleted (2026-10-26); five of twelve call sites dropped the close. **Enumerate
the class, not the instance.** `inPanel(cx, open, body)` opens, runs and closes in a `finally`. `whyNotStable`
names the covering dialog by its label and separately the dialogs open anywhere (two claims).

## Rule 27. A click is not a selection

`realClick` proves a mousedown reached the centre of an element that was there, still and on top; whether the
app then acted is separate. COMM-12's community click did not take, `step()` recorded it and carried on, and
every later gesture (scoped to "the open community", naming none) ran against whatever was still selected:
two unrelated production communities were left with `historyVisibility = joined`, while the check read back
its own untouched community.

- The wait must be expressed in the selector the next gesture uses (`text=<name>` is satisfied by the
  creation log line; the click used `[aria-label="<name>"]`).
- The proof of a selection is the app's own statement: the panel header names the open community
  (`provesOpen`).
- **A gesture scoped to a subject refuses to run when nobody named it**: every community-scoped write goes
  through `openCommunitySettings`, where a ledger of the community each client was PROVEN to have open must
  match the header; it is emptied by navigation (the app re-selects the first community after a reload),
  a failed open, a deletion.
- **The step establishing the subject of every later step is fatal.** A swallowed failure is safe only when
  nothing after it depends on it.
- **Coordinates too:** MENTION-1 called `scrollIntoView` and read `getBoundingClientRect()` on the next line,
  so the rect was where the chip HAD been. The point is SETTLED (same rect twice) and CHECKED
  (`document.elementFromPoint` resolves to the button); both flags are on the row; a point that never settles
  is `VACUOUS`.

## Rule 28. A device's build is part of its answer, and a classifier must not eat its evidence

- COMM-25 FAILed because the phone's APK (`a232c070`) predates `b9ed05f7`, which gave a private salon its own
  distribution group: a statement about an APK in the costume of one about the product. `clientBuild(cx)`
  reads the phone's own `/_app/version.json`; COMM-25 arms only when the phone clears the threshold, and
  `a1Build` is on EVERY row. **The threshold is a COMMIT, not a date** (the date is derived from the repo).
  It is read while arming, before the salon exists.
- `report()` cleared `cx.events`, destroying the raw log with the classified one (`consoleLines` answered
  `0 console lines` after four navigations). **A classifier may not consume its input**: `report` archives
  what it drains, so `consoleLines` is every line since `watch()`.

## Rule 40. A log classifier's key belongs to the log site, not to one of its callers

The line at `messaging.service.ts:490` is reached by four entry points (`send`, its deferred retry
`send-...-def`, `welcome-send`, `reactivate`); the rule named `send-`, so the same successful push was known
from one and `unexplained` from three (GRP stopped at pass 1 on 13 lines). A trace prefix is a fact about the
CALLER, the line about the SITE: enumerate the site's callers (grep the private method, not the tag). A live
window cannot show the gap (an unexercised entry point appears as nothing); `srvclassify-selftest.mjs` pins
all four callers. A fix keyed on a shared cause is applied to every rule sharing it in the same edit. The
counter-half: `PUSH_DEFERRED` stays keyed on `send-` because `scheduleDeferredPush` has exactly one caller;
widening it would move a real signal into a bucket that does not break `clean`. Count the callers.

## Rule 29. A blocker is proven against the harness, never inferred from a log line

COMM-25 left `[PIN] No device key in vault - auto-login impossible`; it was written into the board as "a human
action no tool can answer". `pin.mjs` has always entered the phone PIN (a mobile branch for the keypad; rule 7
lists `install -r` among the re-lock transitions; `state.mjs`: `unknown` means run `pin.mjs`, idempotent). The
log line named the AUTO-login path and said nothing about the interactive one on offer: a fact stated for one
purpose, spent on a question it was not written for. **Before recording that something cannot be automated,
name the tool that would do it and show it missing** (one `ls`). `bun pin.mjs --device A1 --stay` unlocked the
phone in 4.2 s the same evening.

## Rule 30. A gate that refuses without a reason teaches its operator the flag that disarms it

COMM-22 was started as `bun comm22.mjs` past the preflight (the phone unauthorised, `run.mjs --file`
refusing) and collided with a deploy (502/503): recorded VACUOUS with `redeployedMidRun` naming the CD run,
which saved the verdict but nothing had to be saved, since `deploy.mjs`'s wait lives in the preflight. The
refusal was unfounded: `--file` read the phase's `needs` (the UNION over its scripts) though COMM-22 is a
two-browser check; the only way past was `--no-preflight`, which also disables the LOCKED-client guard. Fixed
in the declaration: `PHONE_SCRIPTS` in `checks.mjs`, `--file` narrows to them. **When a check refuses, ask
whether it refused about the thing it guards**; a false positive is spent by removing the gate; and a bypass
is the finding: name what the gate would have checked and check it by hand in the same breath.

## Rule 31. A constant in a check's payload is a comment wearing a data field's clothes

A clean x5 carried three literals asserting stale things: MUT-10's `architecturalGapFound: true` (closed
2026-08-12 by `mutationIsAuthorised`, seven cases; reported for ten days), MUT-18's `note` explaining its
verdict by that missing guard (both edits are admitted because the two devices share the ACCOUNT), MUT-21's
`filedAs` naming a deleted `backlog.md` entry. A green tally is read for colour, not accuracy, and a value
with no mechanism behind it cannot be wrong at the moment it runs. **A field in a payload is a measurement,
or it is not a field**: what a check says without measuring goes in the comment above, `CHANGELOG.md`, or the
owning wiki page; a finding a check reports is re-derived by the check or deleted the day it is fixed.

## Rule 32. Put only the thing you are comparing inside the concurrency window

MUT-18 started a whole desktop edit (hover, click) and a whole mobile edit (700 ms press, sliding sheet, tap)
together: W1 committed while A1 walked its sheet, the sheet closed under A1's tap; 5 passes then 1 fail
(**the passes were the same defect**). Arm both devices first (form open, replacement typed, nothing sent),
then release the two COMMITS together; convergence moved from 4-76 ms to 232-467 ms because the old figure
measured a crossing that had largely happened. A device that could not be armed has not disagreed with
anything: `VACUOUS`, not FAIL (a FAIL looks like the check working). Name the two things claimed to happen at
once and check that setup for neither is in the window.

## Rule 33. A run is invalidated by a change to anything it consults, not only the file whose sha it records

`checkSha` covers one file; a verdict also depends on `chat.mjs`, `watch.mjs`'s classifier, `checks.mjs`.
`mut.mjs`'s sha did not move when `openDM` was fixed; and a `NOTABLE` rule added to `watch.mjs` DURING an x5
meant passes 1-2 were judged by the old rules and 3-5 by the new (killed and restarted). **While a repeated
run is in flight, the rig is frozen** (not the product: prod is the test server and a mid-run deploy is a
detected condition); a classification owed to a line the run produced is written down and applied to the NEXT
run. Open: hashing the import graph is the honest fix and nothing does it, so a runner sha is necessary,
never sufficient, and a board row whose phase was touched anywhere is re-run, not reasoned about.

## Rule 34. The rig's own host is part of the system under test

Two Chrome profiles, a phone over adb, the driver, greps, ssh and a 2-3 minute pre-commit sweep share ONE
laptop. MUT-12's channel leg missed three times looking like a product defect (the server had the message 2 s
before the check gave up; the sender's client made no server call for 21 s after the optimistic bubble); eight
consecutive passes with the box quiet cleared it of the cheapest explanation first. Update 2026-08-22: SEARCH-2
produced the same signature, four sightings across two checks, all on the CHANNEL transport and none on DM
(host contention is transport-agnostic), so the transport pattern is the stronger lead.

- Reproduce an intermittent under a QUIET host before believing it.
- Carry the discriminator in the evidence: `longestSilence` (computed per client on every check) is attached
  by MUT's `finish()` to any non-PASS verdict. **A hole in EVERY client at once is the host freezing; a hole
  in one client's timeline is that client.** Open: the discriminator exists only in MUT (shared helper owed,
  [backlog](backlog.md)).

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
