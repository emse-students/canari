# Testing methodology: the ledger, the board and the sequencer

Part of [testing-methodology](testing-methodology.md). Where a result goes, how it is recorded, and the
primitives and predicates whose faults produced false rows (2026-08-26 to 2026-09-08).

## Where a result goes

- PASS: one row in the [dashboard](cross-client-testing.md), with the build it ran against.
- FAIL: a Work Package with the captured log inline (a durable marker without its evidence is legacy).
- The campaign is done when every FAIL is a Work Package or a fixed commit and the dashboard says which build
  produced each verdict.
- **A killed run can destroy a measurement seconds from being recorded** (COMM-22 stopped 2026-08-26: its own
  teardown `[WORKSPACE] delete ... reason=admin_deleted` had fired, the stop landed before `results.ndjson`
  was written). A verdict exists only once written: let a run finish or accept that the push waits.
- **A board cell is a verdict.** A `PASS` cell says `PASS X/X` and a time if it means anything, nothing else.
  Words are kept only when the verdict is not a clean pass (`PASS-DIRTY`, `FAIL`, `SKIPPED`, a partial like
  `4/5`) or the row has an unresolved item (missing `a1Build`, owed re-run). A fact in two files diverges; the
  build goes on the PHASE row once, not on twelve check rows.

## The board reads the ledger's NEWEST verdict, and `rows.mjs` says whether it does

2026-08-26: the board claimed rung 9 COMM swept (23 PASS); the ledger's newest verdict for eleven rows was
12 PASS, 10 PASS-DIRTY, 3 FAIL (a later sweep on another build went dirty; only rows someone looked at were
carried across). **An older PASS is not evidence against a newer FAIL: it is evidence the defect is
intermittent, which is worse** (COMM-18: PASS at 19:47, FAIL at 22:02, same build and runner). The newest
verdict holds; a superseded one survives only as prose naming it superseded. `bun rows.mjs` prints every
board/ledger disagreement, every board claim the ledger cannot corroborate and every verdict from a runner that
has since changed: run it before believing a cell and before writing a phase's summary line. Since 2026-09-08
it groups records by row AND build AND `checkSha` AND `instrumentSha` AND order and reports each group holding
more than one distinct verdict (all four keys load-bearing: re-run after a fix differs by build, an edited
runner by sha, a COMPARISON row's halves differ by construction); what is left is same build, runner and
instrument with two answers: the product or the estate. It found 28 (18 deciding a cell on the board);
HEAL-repair read `2 PARTIAL, 1 PASS` and `2 PASS, 2 PARTIAL`, a cell reading PASS for two days on a good draw.
**A verdict from such a row is one draw of a distribution, not a measurement.**

**Dirt repeated across rows is ONE defect.** Ten consecutive COMM rows came back PASS-DIRTY, each arguable
alone; together one line naming one salon (`[GRAINE] could not join the distribution group of salon 0855f9f6 of
9b34e540`, created by COMM-8 whose own FAIL was `seedAfterTheGrant: false`): the stale published base COMM-22
measured. Sort the dirt across rows before triaging rows (identical lines and ids mean one cause, one re-run).
A defect leaking across row boundaries makes every LATER row suspect, including passes.

## A precondition a function cannot answer without belongs INSIDE it

READ-9 (empty conversation list, 13 rows on device, 2026-08-21), MUT-18 (`listedEntries: 0`, 10 rows) and DEL-7
(`the group never reached A1`, in 147 ms) died on one fault: at the 411 px width of A1, `.sidebar-panel` keeps its
rows in the DOM with `display: none` while a conversation is open, and every list assertion filters on
`getBoundingClientRect().width > 0`. `parkConversation` (READ-9) was added to `openDM`'s A1 branch after MUT-18
and nothing else. Parking now happens INSIDE `awaitListed`; a precondition at a call site is missing at the next
one. When the same wrong answer appears twice, find what makes it reachable at all. `awaitListed` logs
`{panel, hiddenPanel, rowsInDom}` ("not listed" and "listed but hidden" were indistinguishable for six days).

## Gating and verdict hygiene

- **A field in the detail is not a gate.** Forty-eight checks put their outcome through `gate()`; `healnew.mjs`
  and `healrevoke.mjs` computed PASS from unmet expectations and stored `clean: false` unread (HEAL-NEW-11: every
  expectation met, 39 severe lines, a PASS). `gate()` also turns a run VACUOUS when a deploy replaced the server.
  `finishObserved` takes the reports, gates on both and exits on the gated verdict; `heal-a1.mjs` and
  `heal-web.mjs` are the declared exceptions (they rewind an MLS store on purpose: loss markers are their
  stimulus and the console is the ASSERTION).
- **A runner must not fold cleanliness into its own assertion; `gate` only ever DOWNGRADES.** DEL-9 FAILed with
  four assertions holding because `rep.clean` sat in `ok` (one benign `[HISTORY_COVERAGE]` line). `gate` returns
  PASS or PASS-DIRTY and never rescues a FAIL; an AND of `clean` makes PASS-DIRTY unreachable. Cleanliness is
  the gate's job, once.
- **A build stamp naming only the frontend cannot separate two runs against different servers.** HEAL-NEW-3 (19:42,
  `GET /api/users/me/blocks -> 500`) and HEAL-NEW-11 (20:37, `badHttp: []`) both named build `ebef7f3c`; a core
  fix deployed at 19:56. Only the wall clock told them apart.
- **A phone declaration matched by whole-string equality silently unarms the phone.** `devicesFor` compared
  `del.mjs --only 7` against the real invocation `del.mjs --only 7 --destructive`; the preflight ran `W1 W2`,
  DEL-7 recorded INVALID blaming the product. **A declaration is a PREDICATE over invocations, never a string.**
- **`INVALID` carries its console.** `healnew.mjs` had six INVALID exits and none attached the observer (installed
  before the wipe; ten `welcome_request`s answered in two seconds sat in the console). One helper takes the report
  ONCE (reporting twice drains the second read) and uses `record`, never `finishObserved`: an unaskable question
  is not a product verdict `gate()` should downgrade.
- **A duration is evidence only for the interval it was measured over, and a NAME says which.** Moving the
  enrolment poll after the row's watch made `Date.now() - askedAt` mean "no later than this": renamed
  `registeredWithinMs` / `addressableWithinMs` from an explicit `liveAt`, paired with `...WasAlreadyTrue`
  (first run: `10152 ms`, `alreadyTrue: true`). **A field nothing sets is worse than a missing one**
  (`enrolledInMs` reported `null` under a measurement's name; removed).

## The ending a check owes

`results.mjs` derives the exit code through a `beforeExit` hook that fires when the event loop IDLES; a script
holding a CDP socket never idles (`client()` alone: a two-line script still ran 25 s later; `tab236.mjs` alive
25 minutes after `1/1 pass`; `tab5.mjs`, `notif.mjs`; `tab4.mjs` cost six minutes a run). **The obvious repair is
the defect**: a bare `process.exit(0)` claims a pass over a recorded FAIL (six files carry a comment saying so;
`tab236.mjs` acquired a seventh under a comment stating the code was derived). `exitOnRecorded()` is the
derivation invoked, not waited for. **Five endings are honest and closing the socket is one** (thirty checks end
`w1.close(); w2.close();`; a first gate draft condemned all thirty and a gate condemning the correct majority is
deleted). `archive/exit-selftest.mjs` asserts both halves on fixtures first (an exit-0 downstream of `record(` is
flagged, an early opt-out before any verdict is not, prose about `record(...)` is not an import).

**A spawned atom must end as deliberately on success as on failure.** DEL-7 PASS-DIRTY (`pinOnWake: "pin.mjs
failed: ...[pin] after:"`) with the phone unlocked: `pin.mjs` exits 1 (PIN refused) and 2 (no gate) but the
WORKED path fell off the file's end with the socket open, so `phone.unlockPin()`'s `execFileSync(...,
{ timeout: 120_000 })` waited 117 s and reported failure; it hid behind the already-unlocked path, so only rows
that RESTART the app paid. **A failure report built from STDOUT says nothing about why**: `unlockPin` kept 200
characters and dropped exit code and stderr, so "PIN refused", "wrong estate" and "CDP context died" read alike.
The record carries the evidence separating the causes it cannot itself distinguish. **The instrument hash
(`instrument.mjs`) walked `import` specifiers and `pin.mjs` is SPAWNED**, so the file deciding whether a phone row
can read anything was in no hash: an import graph answers what a file LOADS, never what it RUNS. The walk now
follows a bare `.mjs` name in call or array position (anchored: prose stays out; over-inclusion is safe only while
bounded; measured on `del.mjs`: 20 files to 25, exactly the spawned scripts and their imports).

## A campaign run and a push to `main` were mutually exclusive (retired 2026-09-03)

2026-08-27: COMM-12, COMM-22 and DEL-9 recorded VACUOUS with `failures: []` because CD deployed mid-run (two
triggered by docs commits: every commit to `main` deployed the frontend and prod was the test server). **Retired**:
a push to `main` deploys nothing and the rig targets the LOCAL estate; kept as incident record. What replaced it
is smaller and less visible: **a `bun run dev` reload swaps the bundle under the clients exactly as a deploy did**
(on a SAVE, with no pipeline to watch). `bundle.mjs`, derived from what a client is EXECUTING, still catches it:
derive a check from state, not from a cause. `gate` refusing the attribution is the only reason no false verdict
entered the ledger; the cost is re-runs. While a phase runs, nothing pushes to `main` where a deploy is on the
path; a row `VACUOUS` with `failures: []` and `redeployedMidRun` is a measurement to retake in a quiet window.

## Enrolment and identity primitives

- **The IdP's session survives an app-origin wipe** (2026-08-28: HEAL-NEW-0, HEAL-REVOKE-5/7/8, MULTI-8/9 all
  `login: false`). `Storage.clearDataForOrigin` clears `canari-emse.fr`; the SSO session lives on
  `auth.canari-emse.fr` and `cas.emse.fr`, so a wiped device lands signed in with no field to fill, and
  `login.mjs` treated "no `#username` after 30 s" as failure. That is the normal path (why eleven HEAL rows cost
  ONE 2FA). **Classify at the throw, as a type**: downstream both outcomes read "no credential form"; what
  separates them is where the browser ended up.
- **A predicate must not assert against a gesture the instrument itself made.** `nothingSurvivedTheWipe` required
  zero localStorage keys and found `PARAGLIDE_LOCALE`, which the deliberate reload (to read a fresh document) lets
  the app write back (clearing the origin leaves `[]`). Name the claim after what must be absent (no IDENTITY
  survived: an allowlist by name of what the boot writes), and ask what a verification's own gesture creates
  before the first run.
- **A helper's exit code is a classification.** `pin.mjs` exits `2` for "no unlock modal"; `newdevice.mjs`'s
  `run()` returned `r.status === 0`, merging "gate not there" and "gate refused". A spawned script's status is the
  only channel for a distinction it already knows (branching on an error message from the other end).
- **A click that was delivered is not a click that was acted on.** A launcher painted but not hydrated takes the
  click (`realClick`'s recorder confirms the BUTTON received it) and does nothing; the step waited for a navigation
  never started ("no credential form after 30s"). Judge a gesture by its EFFECT; a dropped click is not cured by
  waiting, so the step RETRIES; where a gesture has two outcomes, watch for both and say which.
- **A primitive asserts its own claim and nothing more.** A missing PIN gate for a brand-new device is a real
  product question answered by accident inside a primitive whose claim is narrow (a browser the server has never
  seen, same account, enrolled, no human step); a finding smuggled in arrives labelled as a broken instrument and
  stops nine rows. Record `pinGate: "answered" | "none shown" | "refused (exit N)"` and let the asking row judge.
- **A row's own teardown is the next row's inherited state; the SEQUENCER owns the baseline.** HEAL-NEW-1 kills W1
  and W2 (right for it); the preflight (which runs BEFORE the script that would start them) refused HEAL-NEW-2,
  -12, -3 in thirty seconds. Every row behaved; one's correct teardown was the next's broken precondition. A
  runner cannot restore what its condition required it to destroy (an exit hook cannot await a browser start), so
  the ladder starts both browsers and unlocks them before every row, idempotently. Second half: the phone's
  devtools forward (`phone.mjs` owns it; `healnew.mjs` restarts the app but not the forward, which reads as a dead
  cable).
- **A primitive that navigates the client owes putting it back.** `confirmEnrolment` ends by driving
  `purge-devices.mjs` through the settings panel and leaves `/settings` (no sidebar). When the mint was one call,
  callers navigated to `/chat` themselves; split at the live client (2026-08-29) the second half runs LAST and
  HEAL-NEW-15's closing `readAll` returned `{panel: false}`, failing `rowsWereEnumerated` and
  `readerMatchesMarkup` (a FAIL naming the product from the instrument's own navigation; the debris sweep
  declining W3 was the tell). Fix where the navigation happens: restore with `ensureChat`, not `goto` (a `goto`
  re-mounts the PIN gate and hands back a locked client).
- **A poll does not make a predicate true, it only proves how long it is false.** `sameAccountEnrolled` read once
  after a fixed sleep (`false` at +20.7 s, `true` at +19.8 s earlier): a race, so polled and bounded
  (`enrolledInMs`); five rows then failed `the census carries the new id: false (after 63762ms)`. The predicate
  was wrong as the column rule says: `census()` reads `key_package` UNION `dm_device_group_memberships` (addressable,
  not existing) and no device-registry table exists (`auth_sessions` is the only row a registration writes).
- **A number that looks like a regression is one `GROUP BY` away from being your own footprint.** Twelve of 22 new
  web devices that day held a session and no KeyPackage against zero on six earlier days: one query grouped by
  owner returned the harness's own account in a sixteen-minute window. Ask who is IN a population; the rig is a
  participant, and a day-over-day count hides exactly what is new today.
- **A predicate answering "no" for a whole minute may be reporting a REFUSAL: ask the server first.** The census
  fix (read `auth_sessions`) was right about the columns and wrong about the defect: `POST
  /api/mls/register-device` answered **400**, the account at the server's fifteen-device cap, filled by the rig's
  own abandoned mints (since 2026-09-12 the cap counts live devices and an abandoned enrolment ages out in seven
  days, not ninety: [cd](services/chat-delivery.md)). Reading the session made the row PASS while the device was
  addressable by nobody. `[KP] Publication failed (Error: Failed to publish KeyPackage: 400 )` was in the console
  and `[MEMBERSHIP_ACTIVE] REFUSED reason=no_key_package` in the server log. When a poll exhausts, ask "what did the
  server answer", not "is my predicate right" (a refusal has a status code and a log line); **read BOTH columns
  and report the pair** (session + KeyPackage: enrolled; session without KeyPackage: refused).
- **A predicate naming a state by page TEXT is matched by the page that documents it.** The gate was detected three
  ways, one `document.body.innerText.indexOf('PIN de chiffrement')`; `/settings` names it (`profile_pin_heading`,
  "Code PIN de chiffrement"), so an unlocked W1 read `LOCKED`, `pin.mjs` spent its 25 s, and `pingate.settle()`
  (gate tested BEFORE `mounted`) returned `LOCKED` to `comm17`, `comm18`, `comm22`, `tab3b`. **A gate is a MODAL, not
  a phrase**: `PinModal.svelte` through `shared/Modal.svelte` carries `role="dialog"` and `aria-label={title}`.
  There were THREE copies (a fourth for "gone"); one `GATE_EXPR` in `gate-probe.mjs` now, `gone` is its negation,
  and `gate-probe-selftest.mjs` classifies eleven pages (four formerly misread: `/settings`, prose anywhere, the
  device panel, a fresh phone's biometric offer).
