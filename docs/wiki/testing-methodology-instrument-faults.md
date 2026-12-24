# Testing methodology: instrument faults that read as product defects

Part of [testing-methodology](testing-methodology.md). Each section is a harness defect (2026-08 to
2026-10) whose symptom pointed at the product, kept for the rule it left.

## An instrument that touches the subject must say what it touches (COMM-18)

COMM-18 (force-stop, follow `fr.emse.canari://chat/channel_<uuid>`, land in the salon) recorded FAIL or VACUOUS
all of 2026-09-05; driven by hand the same APK read the launch URL on attempt 1, 38 ms after the bundle ran.
Three rig defects: `unlockClient` could never spawn `pin.mjs` (bare name with `archive/` as cwd: `Module not
found`; masked by an early return for an already-unlocked client and a `said` string callers dropped;
`requireScript` exists for this); `resolveDevice` computed `isPhone` from the SPELT device name, so `--port 9333`
was A1 for everything except re-deriving the adb forward (after a force-stop the devtools socket is named after
the new pid); and `phone.ensure` foregrounded with `am start -n <pkg>/.MainActivity`, "a no-op on an app already
in front" - not so: `MainActivity` is `launchMode="singleTask"`, the MAIN intent reaches `onNewIntent` ->
`setIntent(it)`, and the deep-link plugin reads `activity.intent` in `load(webView)`, so it REPLACED the intent
under test. Ask of any arming step what it CHANGES; a step changing the subject needs a row opt-out
(`ensure({ keepIntent: true })`), not a comment. All three were swallowed into strings: the row records
`a1GateSaid` and `pingate` PRINTS a non-zero exit (`LOCKED` has three causes that read alike: PIN refused,
modal never mounted, tool never reached the phone).

## A derived build stamp names a commit that may not contain the measured code

`a1Build` is DERIVED (`resolveStamp`: newest commit at or before the bundle's timestamp). `a1apk.mjs` builds
from the WORKING tree (write fix, build, install, measure, commit), so the newest commit is the one BEFORE the
change: NOTIF-16's ledger says `1fd7cecd7`, the commit before the fix that makes it pass; a reader re-running
that commit gets FAIL and calls the row flaky. **It records, it does not refuse** (a gate would forbid the only
way a fix can be measured before committing): `apkbuild.mjs` writes HEAD, dirty, and a hash of `git diff HEAD`
plus the untracked list; `run.mjs`'s preflight joins it back **on `builtAt`**, the only value both ends know as
fact (joining on the commit would join two guesses). **Absence is "not recorded", never "clean"**; `rows.mjs`
prints the rows it KNOWS were measured dirty. A derived value inherits every assumption of its derivation.
(Superseded for new builds by the self-naming stamp, [watching-time-and-builds](testing-methodology-watching-time-and-builds.md).)

## A runner overwrote the field that says which runner took the verdict

`rows.mjs` tells a current verdict from a stale one with three ledger-written fields (`check` the runner FILE,
`checkSha`, `instrumentSha`). `record()` wrote `check: CHECK.file` then spread the caller's `detail` over it,
and six runners set `out.check = '<the row id>'` (`'NOTIF-14'`, `'NOTIF-7 (bg)'`, ...), so four live rows
(NOTIF-7, 7b, 14, 16) read "its runner no longer exists" (a sentence TRUE for FWD-3/4/5, which hid the false
ones). **The fix is an ordering**: the three provenance fields sit AFTER `...detail`; `a1Build` stays BEFORE it
(an observation a runner may read better at its own arming moment). A field the LEDGER owns and one a RUNNER
contributes are different kinds of value; where it is the ledger's, the runner must not be able to name it.

## A status with no request is evidence for nothing

HEAL-NEW-15 was demoted on `Failed to load resource: the server responded with a status of 415` with no
`badHttp`/`knownBadHttp` entry naming the request. An unreadable line is neither explained nor a finding, and
**adding it to a needle list weakens the test while looking exactly like explaining it**: make it identifiable.
`Log.entryAdded` carries the resource `url` and a `networkRequestId` joining the request (method too); the
report renders `<sentence> <- METHOD /path` in every console bucket and the timeline; classification still
matches the sentence alone. **Chrome writes ONE sentence per failing resource**, so de-duplicating
`Log.entryAdded` against `Runtime.consoleAPICalled` collapsed ten failures into one line with the FIRST url,
which `isBenignUrl` judged for all ten (a benign avatar 404 first forgave a 404 anywhere). Two network lines are
the same event only when about the same resource. The fix over-reached (a worker's own `console.log` reaches
`Log.entryAdded` with the WORKER FILE as url: `<- ??? /_app/immutable/workers/mlsCrypto.worker-*.js`; the `???`
gave it away, the argument for rendering the method). `entry.source === 'network'` is required by both the
renderer and the de-dup key; the negative control is a self-test case.

## A zero that could mean "silent" or "unread" is an instrument defect

HEAL-REVOKE-5 spent 25 minutes recording two invented defects. (1) `classifyWipe((await report(obs)).lines ??
[])`: `report()` has no `lines` (`consoleLines()` was exported to prevent it), so the classifier ran over `[]`
(`theDeviceWipedItself: false`; the server logs and an independent disk sample said the opposite). Reading
`rep.timeline` still gave `linesRead: 0` because **`report()` DRAINS**: the poll (4 s apart, up to 30) ate each
previous window (and emptied the gated `wipeWindow` observer). `consoleLines(cx)` is the cumulative archive,
safe in a loop. (2) The settle predicate `rows > 0 && syncing === 0` accepted a sidebar with 3 of 11 groups: the
returning device was "settled" at 2 292 ms and compared with a reference of eleven (a phantom gap of 8). **A
measurement whose zero is indistinguishable from "not measured" must FAIL rather than pick one**:
`classifyWipe` returns `linesRead` and `theWipeWindowWasActuallyRead` asserts it above zero; the predicate is
anchored to a count the rig can READ (the server's active-group count for the user, less groups dismissed while a
member); when unreadable `expected` is `null`, never satisfied, and `theSettlePredicateKnewWhatToWaitFor` names
it. **No fallback to the weaker predicate** (a fallback is a signal, never a path). Both failures were invisible
from the verdict: a FAIL with five unmet expectations reads as a product in trouble.

## The heal-revoke rung waited for a proof this account cannot reach

Two of twelve rows stay amber for the full 600 s on EVERY device in the world (ids `3ca20e77`, `6e7c9ab1`), so
`syncing === 0` burnt three deadlines a run (30 of 35 minutes). `servable.mjs` already solved it for HEAL-NEW
(responder = the PEER, so `activeGroupIds`, a per-USER question, narrows); here the responder is the owner's own
other device and the per-user set narrows nothing. **A device can only answer a re-admission for a group whose
MLS state it HOLDS**, and a READY sidebar row says which: the subset is the union of ready rows of every client
that is up (stronger than membership). `subsetSettled` refuses a vacuous subset, so HEAL-REVOKE-7 `--order
first` (return with nobody online) reports a device that could not heal; `theSettlePredicateKnewWhatToWaitFor`
demands a non-empty world only where `returnTopology` put someone there. `itEndedWhereAFreshDeviceEnds` still
compares the whole fingerprint (13 rows, 11 ready, 2 syncing, same `serverActive`, same two amber ids on the
returned device and the reference): rows that cannot heal are equal too.

## A cadence read off a HEAL-NEW log measures the rig unless it is scoped to one document

HEAL-NEW-2 and -12 each logged 19 `welcome_request`s for 10 groups (ten, then nine again 34 s and 60 s later
against an app cadence of `(cadence 60s)`). Both ledger lines carry `documentsReplaced: 1`: `confirmEnrolment`
drives the abandoned-device purge through the device panel, which replaces the document, and the re-add
throttle is an in-memory `Map`, so the second round follows the reload by 6-8 s (row 12's agreement with 60 s
was a coincidence). Inside one document the throttle held exactly (`[READD] <id>... throttled (17s ago)` at each
5 s poll). **A rate, interval or count from a HEAL-NEW log is about ONE document or about the harness.**

## The precondition that repairs the link also refills the shade

NOTIF-7b FAILed against a notification it never sent (shade in 132 ms was NOTIF-17b's group-add from hours
earlier). `requireFreshFcmLink` revives a dead link precisely because the backlog (`ttl: 24h`) is then
DELIVERED, so every push row starts by dropping up to a day of old pushes into the shade. A row waits for its
OWN notification: `awaitNotification` takes a `sinceMs` floor read from `phone.deviceNowMs()` (the DEVICE clock;
the two are minutes apart on this bench) compared with the record's `mUpdateTimeMs`, not `when` (a stable-id
repost updates in place). Where the floor cannot follow (the tap matches TEXT in a UI dump), the row refuses:
with the marker in the body the needle names one row; without it the needle is the peer's name, which a backlog
item carries too, so a stale notification for its own peer and no decrypted body records `SETUP-FAILED` naming
the ambiguity.

## The last notification in the dump was the rest of the dump

`phone.notifications()` split `dumpsys notification` on `NotificationRecord(`; `dumpsys` prints the live list
then about 900 lines of unrelated state (preferences, channels, listener stats, Zen rules), so the final block
held all of it (2026-09-08: the last record 905 lines, naming `fr.emse.canari` twice with nothing of ours in
the shade). Every row matches on `full`, so a needle anywhere in the tail read as a posted notification. The
list is bounded by INDENT (`  Notification List:` introduces it, records at four spaces, ends at the next
two-space key) and a dump without that header THROWS (silently parsing the whole file is the defect in a
fallback's clothes). A parser given a delimiter and no TERMINATOR over-reads into a superset satisfying every
`includes`, so it produces PASSES, the direction nobody audits.

## Three provenance reports could not fire

`rows.mjs` reduces the ledger by an EXPLICIT PROJECTION naming fields; `a1Build`, `a1BuildDirty`,
`a1BuildUnstamped` were never in it, so three reports printed nothing on a ledger of 54 stamped verdicts (one
added that morning, believed working because silent). With the fields: measured a phone with no `a1Build`: 30
verdicts; built from a DIRTY tree: 0 among the newest (provably silent); names an unreachable commit: 38.
**A report that cannot fire is worse than no report** (a missing report is a known gap; a silent one reads as
an all-clear): a projection is where a field goes missing without a compiler noticing and `undefined` reads as
"false", the reassuring answer for a provenance flag.

## The squash merge orphans every device verdict

`a1Build` is a BRANCH commit (the fix loop measures before the PR exists); GitHub SQUASHES and deletes the
branch, so the named commit leaves `main`, surviving only in the clone that made it and `refs/pull/<n>/head`.
Measured 2026-09-08: 9 of 13 distinct `a1Build` values (38 verdicts) already orphaned. `rows.mjs` reports and
cannot repair (the durable name is the PR number, unknown at build time); it refuses to print a commit as
resolvable and says how to recover: `gh api repos/:owner/:repo/commits/<sha>/pulls`, then `git fetch origin
refs/pull/<n>/head`. This weakens a reader's ability to reproduce a verdict, not the verdict. With the
dirty-tree check: one says the commit does not describe the code, the other that it cannot be found.

## A precondition cannot produce a product verdict (NOTIF-1b, NOTIF-6c)

NOTIF-1b FAILed twice on 2026-09-08 with the product answering perfectly (2206 ms and 2203 ms, body drawn): the
unmet clause was `warmUpInMs: null`, labelled "A RIG CLAUSE, NOT A PRODUCT ONE" yet in the same array as
product clauses. **A clause is a PRECONDITION when its failure relocates the run onto a different subject**
(a dead process measures the KILLED path; an app HOME never hid, the FOREGROUND path; an OS that cut the
network, no path; a never-arriving warm-up, a booting app). Preconditions yield `SETUP-FAILED` with a
`notMeasured` field naming them; only product clauses yield `FAIL`. It does not generalise to the ungradeable
discriminator: `baselineTooSlow` still lets a product failure win (a slow-but-arriving warm-up proves the app
IS routing). The question is whether the run reached the subject. Same conflation in `k.mjs` (NOTIF-6c):
`thePreconditionWasArmed`, labelled not-a-product-clause, graded FAIL (`theShadeWasAnswered` already returns
`SKIPPED`).

**And the precondition under it failed in silence**: the phone's `ensureChat` and `openConversation` ended in
`.catch(() => null)` (W1/W2 equivalents throw), so "the DM never opened" and "the DM was open and the message
never came" were the same run. A swallowed setup failure makes a run mean something else without saying so:
recorded in `a1SetupFaults`, announced, asserted as `theDmWasOpenOnThePhone`.

## The field that named the builder could only ever name one

NOTIF-14 recorded which path drew the notification (`/CanariFCM: showNotification/` ? push : WebSocket plugin).
Since 2026-09-18 the WebSocket frame is a second TRIGGER for the same Kotlin builder
(`commands/notifications.rs`), so the predicate held whatever happened (the 2026-09-23 DM half was recorded
`CanariFirebaseMessagingService (push)` with no push line in logcat, only `notifyMessageFromWebSocket: queued`).
Replacement: ask about the TRIGGERS and record the ORDER (the second post lands on the first's notification id
and the first's wording survives). **When what a field discriminates on is unified, it does not start failing,
it starts agreeing with itself**; a predicate is a measurement only while both branches are reachable, and
nothing in the code says which are.

## A park that never parked anything

`notif.mjs` parked its second owner browser with `history.pushState({}, '', '/chat')` plus a synthetic
`popstate`: the URL changes, the conversation pane stays mounted on the two-pane layout, and a read from ANY
owner device raises `FCM silent from self -> cancelling notification for group=` on the phone, withdrawing the
notification the row waits for. Symptom: a DIFFERENT failure each run (`shade holds 0`; no notification in 60 s;
through the helper `shade holds 1`, `W1 holds 1`, clean PASS). Fix: both owner browsers leave through
`leaveConversation` (routes away, verifies `PANE_STATE === 'nothing'`, answers `routed away` / `left` / `already
outside a conversation`), the answer recorded (`parkedW1`, `parkedW3`; W3 is the owner too, `identity.mjs`);
every reopening of W1 goes through `ensureChat` first (a verified park lands on `/dashboard`, where no
conversation row is listed and `openConversation` threw a true sentence naming the wrong cause); the classifier
learnt the lines of the fixed path, including both halves of the socket trigger's handoff (NOTIF-1b's success
path). NOTIF-1b, 4, 4b (whose premise is W1 deliberately left reading), 9, 11 PASS clean. **A precondition a row
states in a log line is not a precondition**: park through something that answers, and record the answer.

## Read the server's logs before filing a client defect

A P1 candidate filed from NOTIF-1b's console ("a zombie socket in a FOREGROUNDED app") was refuted in under a
minute per log: the gateway log showed `Message directly routed to ...tauri-...`; the delivery log `QUEUED
count=6`, `online=false`, `FCM sent ... bytes=659`, then the phone's ACK; 
`docker inspect --format '{{.State.StartedAt}}'` showed the gateway up since 2026-09-04 (nginx up 13:28:36Z against runs at 13:41 and
13:52, so `make local-frontend` did not kill it); `REGISTER_DEVICE`, `REGISTER_PREKEYS`, `USER_GROUPS groups=7`
at 13:50:45 were 13 s AFTER the warm-up (the app was not ready). `docker logs --since/--until` with a bare
timestamp misparses and returns nothing here: strip ANSI codes and grep embedded ISO timestamps. **A client
console describes what the client believes: evidence about the client, never about the peer.**

## One driver per bench phone at a time (BENCH-SHARED-2, 2026-10-21)

Two agents drove one bench phone at once (CDP swipes and `location.href` recoveries while the other read; a
system back finished the activity; three reloads spoiled the other's logs). **One driver per bench phone, assigned
by the lead.** Before a reading look for other CDP or adb clients of the serial; before believing a reload in a
log, check nobody else was driving. The rig owes a device lock; until then the lead's assignment is the lock.
