# Testing methodology: criteria, the HEAL rung, identity and production repro

Part of [testing-methodology](testing-methodology.md). Footprint criteria, settle predicates, the P1 that was
evidence, the production-repro rule and the load-flaky tests.

## A criterion must be shown to FAIL on a dirty device before a green from it is worth anything

`footprint.mjs` (`[RESET] done - nothing of this device remains` is a claim about the steps that ran, not the
disk) judged `canariDatabases === 0`, sound on a browser but on A1 it said "nothing of the account remains" while
the phone displayed eleven conversations (a Tauri client keeps messages in native SQLite: 0 on an enrolled phone
and on a wiped one). It was read as evidence three times. Before believing a criterion's green, **run it on a
device known to be loaded and require a red.**

- A total is not a criterion: the native byte total read 19 MB with the account gone and 31 MB with it present
  (the running WebView's cache moves it more than the account). `nativeResidue()` answers WHICH paths survived;
  also count `mls_device_id_<userId>` and `canari_device_key_vault`, which only an enrolment writes.
  `logs/Canari.log` is reported separately (the running app rewrites it in milliseconds, the argument that keeps
  `PARAGLIDE_LOCALE` out of the web criterion).
- A device with two stores needs a verdict over BOTH, computed in one place (web half clean, native half held 29
  paths; the clean one was quoted). A native half it cannot read VOIDS the verdict.
- **A CLI entry point is a caller, never a home.** The AND was written inside `footprint.mjs`'s
  `import.meta.url === ...` guard, so the terminal was right while `healrevoke.mjs` imported
  `nothingOfTheAccountRemains` and asserted the web half alone. `deviceResidue(label, cx)` is exported with the pure
  combiner `residueVerdict` beside `classifyNativePaths` in `native-residue.mjs`; `residue-selftest.mjs` pins it
  with no device and no `names.mjs` (nine cases, one the exact reading that cost three sessions).
- Standing gap: no cell asserts an empty store after a revocation on BOTH halves (A1 and a web device). A
  HEAL-REVOKE pass means the product recovered, never that the device is clean. (A missing class in a LAYOUT
  inside a dependency reached a user because nothing compiled the Android app; since 2026-10-30
  `compile-android-app` compiles the Kotlin on a pull request, which would still not inflate the layout.)

## A green sidebar tile does not prove the group is not epoch-forked

Production 2026-08-29: conversations `3ca20e77` and `6e7c9ab1` were forked one epoch behind for 24 hours (every
commit W1 staged refused, 191 and 172 times, no message in or out) while both tiles read `data-ready="true"` and
every `readAll` reported `syncing: 0`, `amber: []`. `data-ready` says the conversation has a local MLS group and
finished its initial load; a fork unloads nothing. `watchRows`'s settle predicate counts ready tiles, so it bounds
"the list finished loading", never "this device is in step with the group". A row wanting the second asks by epoch
or a round trip through the group; no row on the board asks. The fork was found only in the SERVER's refusal count.
(Cited by `frontend/src/lib/mls-client/epochDevTools.ts`.)

## Settle predicates: a termination proof must be about the unknown ITS row is aimed at

`subsetSettled` (HEAL-NEW) says: of the rows this device HAS, those some responder could serve are ready. On
HEAL-NEW the server lists the fresh device into its groups before the watch opens, so only the COLOUR is unknown.
After a revocation wipe the sidebar starts EMPTY and rows arrive one at a time, so PRESENCE is the unknown: the
returning device read `+0ms rows=0` then `+6022ms rows=1 ready=1` and was declared settled (`96bdd1bb`,
HEAL-REVOKE-5: `rows: 1 vs 12` against a reference judged after a minute: the interval rule through a predicate).
A SECOND predicate, `subsetArrivedAndSettled`; making the first strict would demand the peer responder's own groups
of a non-member and stall HEAL-NEW. The self-test carries the pair, including the case that states the defect (the
loose predicate calls the same sidebar settled). The owed set is an INTERSECTION: what a responder can serve
(without membership: the peer's rows, a 600 s stall demanded of a device that will never see them) AND membership
(without serving: a row nothing online could hand over). Membership is read from the actor, the subject's own
other device; a set it could not narrow stays EMPTY so `theSettlePredicateKnewWhatToWaitFor` calls the row
unobservable: **never a silent widening back to the loose rule, which is a fallback and would turn a stall into a
PASS.**

## A premise a row never lifts is not a premise: HEAL-REVOKE-7

`--order first` returns the revoked device before the account's other clients are online; the runner set the
topology to nothing and left it for the whole row. The subset = what the world can SERVE intersected with what the
subject is OWED, servers read from the account's online clients, so with none online it is empty and
`subsetArrivedAndSettled` refuses an empty subset by construction: the watch could not terminate whatever the app
did (2026-08-30: `25 rows, 0 ready, 25 syncing` to the 600 s deadline; `bothSettled`, `theNewGroupArrived`,
`theSettlePredicateKnewWhatToWaitFor` unsatisfiable). **A guard that excuses the symptom hides the design error**:
the exemption (demand a non-empty world only where the row's topology put someone there) let the one row that
could never settle stop reporting it; it was deleted, not widened. Isolation is a PHASE: (1) the device returns
with nobody of its account online; (2) it is watched for an interval and the state reached is RECORDED; (3) the
actor comes up and only then does the settle watch open, so the pair compares two devices in the same populated
world.

- **Step 2's assertion was retracted.** It claimed a row going ready with no client of the account online could
  only come from a store the revocation should have taken (HEAL-REVOKE-1's P1 by a second door); one row of 26 went
  ready. Three causes the rig cannot separate: `externalJoin` on a community key-distribution group (self-service,
  no server; the 2/12 ORDER PAIR recorded it); a Welcome owed by A MEMBER, not by another device of yours
  (`sendWelcomeRequest... (invited, Welcome owed by a member)`), so killing the account's clients does not isolate
  the device; and the defect. **An assertion resting on a premise its row never established was never valid**; for
  inseparable causes, record and assert nothing (naming the self-servable rows would make a claim possible: work,
  not a line).
- **The one timer, and why it may exist.** Step 2 needs a window: three times the SEED device's settle time,
  measured minutes earlier in the same world and account. It is wrong LENIENTLY in both directions (too short makes
  the negative trivially true and asserts less; too long costs time), so no setting manufactures a failure. A window
  that can only under-claim differs from a deadline that decides a verdict; the real claim is the final-state
  equality. The phase records why it ended beside what it reached (a window that ran versus one that broke): a
  number two causes produce is evidence for neither.

## What the HEAL rung taught the instrument

- Launcher click judged by effect (above, [ledger](testing-methodology-ledger-and-sequencing.md)).
- **Dirt every fresh device carries**: `[History] frame never read here and unreadable for good
  (past-epoch-application); will reconcile` once per frame older than the device's own epoch (hundreds of lines on
  an account with history); the condition is expected, the open question is whether `severe` is the right level,
  and until answered every row on this rung is `PASS-DIRTY` at best.

### A fix that PREVENTS a state does not repair the instances it already made

HEAL-REVOKE-7 half B, three runs on 2026-08-30 with one product change: FAIL on `0f06a4b3` (the row's own P1: a
group forgotten 291 ms after creation); FAIL on `edb8d7ab` (the fix; `equalityGap: ["rows: 12 vs 13", "syncing: 0 vs
1"]`, the one group `8868be1c`, the very group the P1 destroyed the night before); PASS-DIRTY on the same build
after `cleanup.mjs` swept it (`unmet: []`, 11 rows, the same eleven ids). The corpse was a live group whose
`dm_device_group_memberships` said `active` for a device holding no MLS state, offered to every later device (each
landing `pending` for ever; a fresh reference built a thirteenth row and left it amber, the returning device built
none: both defensible, and they DIFFER, which the rung asserts must not happen). Recorded as its own P2 with the
population (22 of 24 pending invitations on live groups older than an hour, five groups, three of them real
conversations). **After fixing a defect that WRITES bad state, sweep the state before the re-run and say in the cell
that you did.** The sweep is an ALLOWLIST every time (`debris.mjs`'s `HGRP` matched three throwaway groups; the
three real conversations in the same shape were left alone). The converse trap is the P1 itself: a destructive path
that decides a group is dead from an incomplete read; sweeping the world and pruning inside the product are not the
same act, and only one may guess.

## A display name was used as an identity (2026-09-09)

A P1 said a clean login with one account's credentials returned another's token ("every two-client measurement on
this rig is void"). Refuted the same day by five one-minute measurements; **the defect was in the evidence**:
(1) the IdP holds two distinct active users with two subjects, its event log shows each authenticating as itself, and
no owner authentication in the eight hours measured; (2) `users.id` IS the OIDC subject (`findOrCreateFromOidc` by
primary key; the token is signed `{ sub: user.id }` from that object); (3) live: W1 shows and sends the owner (34
bearer requests), W2 the peer (40), A1 the owner; (4) the cookie seam (nginx `auth_request` resolves `X-User-Id`):
no refresh cookie on either origin, a cookie-only call answers `x-logged-in: false` and 401s; (5) re-run keyed on the
SUBJECT, granting the owner a membership left the peer's `me/list` at `[]` before, during, after. The original
coupling aimed its grant at a user resolved **by display name**, which landed on another row (an earlier
`association_members` grant matched by `displayName` hit five rows of an unrelated real person: those were the five
"memberships" the peer "never had").

The rig held three strings for one human (login, display name, subject) and only the first two were reachable from
code (`accounts.mjs` documents that a login is not a display name). `identity.mjs` and `subject.mjs` were written with
the refutation; `subjectFor(key)` sits beside `usernames()`; `identity-selftest.mjs` (CI gate) pins the claimed case
(shows one account, acts as another, both halves visible); `bun identity.mjs` answers for every client at once, no
traffic, no reload, non-zero when a client is not its owner. Rules:

- **A coupling proves causation only if the thing you moved is the thing you named.**
- **A claim that invalidates a whole body of work earns MORE scrutiny, not less** (filed on a single decode with six
  causes eliminated around it: eliminating six is not establishing the seventh; the entry named the cheap probe and
  did not run it).
- **When a mistake is repaired, the rule goes in the same commit as the repair** (a lesson living only in a repair is
  available to be repeated).

## A defect from production is reproduced on the local estate, never verified by asking the user (2026-09-29)

Owner: *"Ne peux tu pas tester localement plutôt que de me faire tester sur la prod ??"* A fix is proven on the local
estate (or dev) by reproducing the production STATE first, with `main` as the control; production is then read from
the server side (logs, database), never from the user's screen. First run
([channel-encryption](protocols/channel-encryption.md#222-a-key-group-held-with-its-own-leaf-removed-is-not-held---fixed-2026-09-29)):
the held-but-evicted key group was rebuilt on W2 by snapshotting the MLS blob from a static page of the same origin
(`/robots.txt`, no app writes meanwhile), making the device re-join, and restoring the blob. The first control failed
for an unrelated reason: a WASM copied from another worktree lacked an export `main` calls (`is not a function` on
every key-group frame). **Every measured build generates its own WASM** (`bun run generate`): a copy is a different
client. With the right WASM `main` read the evicting commit as `healed=true` and the fix re-joined in the same load;
that gap between control and fix is the verdict.

## Four tests that passed alone and failed under load (2026-11-16)

The pre-push `frontend-test` run (1814 files, several runs parallel on one box) refused pushes on files passing alone;
none waited on a clock.

- **A cold dynamic import inside the test body** (`navigationNeverWaits`, `mp4Duration`): `await import('./+layout')`
  charges a large module graph's first evaluation to the 5 s test timeout (reproduced 6/6 with 32 busy loops, each run
  a fresh process: `--repeats` reuses the warm module cache and hides it). Fix: a static import (evaluated at
  collection, no test timeout).
- **A lazily imported mocked stub** (`SharedPostCard`, the reel viewer; later `ReelViewer.rail`, whose share sheet is
  a lazy mocked stub): the mock factory compiles a `.svelte` stub on FIRST import, exceeding the 1 s `vi.waitFor`. Fix:
  a `beforeAll` importing the lazy modules once, outside any waiter. `appVersionCheck.presencePost` calls
  `vi.resetModules()` per test on purpose: the first transform is warmed in a `beforeAll`.
- **Real render work against a 5 s budget** (`ChatArea.scrollAnchor`, a real 61-row `ChatArea` per test): NOT fixed
  (fake timers already remove the clock, no cold import exists, CPU cost scales with load); a raised timeout was
  refused (it synchronises nothing); the file stays open in its backlog entry and is measured in CI only (the light
  pre-push no longer runs the suite).
- `useMessaging.unreadWatermark` showed in one log, did not reproduce under four CPU workers and has no fix: read its
  error before touching it.

Reproduce a cold-import defect with a loop of separate `vitest run` processes under CPU load, never `--repeats`.
