# The cross-client campaign - its shape, its ladder and its standing rules

**Purpose.** What the cross-client campaign IS: the ladder of checks, how a check is written, the
rules every run obeys and the contract for handing one row to another session. It is not the state
of any check (that is [cross-client-testing](cross-client-testing.md), state only), not the live
`1.4.1` matrix ([cross-client-campaign-1-4-1](cross-client-campaign-1-4-1.md)), not why a result may
be believed ([testing-methodology](testing-methodology.md)) and not how to drive the rig
([harness README](../../tools/cross-client-harness/README.md)). Sibling of
[device-verification](device-verification.md), which asks whether a native path works on hardware
at all; the campaign asks whether the system stays correct when several clients, several lifecycles
and a damaged store meet. The iPhone version of the ladder is [cross-client-ios](cross-client-ios.md).

## Where it lives

- The rig: `tools/cross-client-harness/` (the scripts). Its STATE (account file, the two Chrome
  profiles that ARE W1 and W2, the verdict ledger `results.ndjson`, the APK, the phone baseline) is
  deliberately OUTSIDE the work tree, bridged by one constant `STATE_DIR` in the machine-local
  `names.mjs`; credentials outside the tree cannot be committed, which is a structure where a
  `.gitignore` rule would only be a policy.
- The target: the `1.4.1` campaign runs on dev, see its page. `SITE` in `names.mjs` is the one
  constant that points the rig, with `ORIGIN[device]` beside it for the phone (the APK serves its own
  frontend from `tauri.localhost`); `bundle.mjs` derives the web/phone split from it.
- The two accounts are **owner** (W1, A1) and **peer** (W2) in every document.

## How a check is written

1. **A script covers a FEW checks, never a whole phase**, because a file that owns twelve verdicts
   fails as one unit and one throw takes eleven unrelated ones with it.
2. **A check is INDEPENDENT**: it establishes its own precondition and leaves the clients in a state
   the next check can start from, because the sequence is then a convenience, never a requirement.
3. **The board carries state, never commentary**: a `PASS` cell says `PASS X/X` and a time; prose
   stays only for a non-clean verdict or an unresolved item. Prose belongs on a topical page, a story
   in `CHANGELOG.md`, a rule in [testing-methodology](testing-methodology.md).
4. **A row names a mechanism that can be pointed at in the code or a log line**; a row that cannot be
   is rewritten before it runs, never automated as written and never "checked by hand", because a
   `PASS` on a check measuring nothing is the one outcome the campaign has no defence against.
5. Mechanisms confirmed absent in the code (2026-12-24) get no row: delete-for-me, an edit window or history, disappearing messages, drafts, global search, a per-recipient delivered ACK, a read-receipt toggle, screen share, camera flip, busy signal, ICE restart, Android ConnectionService (the call service is a microphone foreground service), a call-history screen (the system bubbles are the history), join requests, bans, a community rename or description, a channel description, a community-level mute (only per-salon). Re-check the code before adding a row for a feature that "should" exist: a channel message edit, channel reorder, call participant cap and invite revocation now exist.

## The ladder

| Token | Meaning |
| --- | --- |
| `W1 W2` | the two browsers, both online, nothing else |
| `+A1` | the phone as a third client |
| `+push` | FCM, so the phone and a background, doze or killed state |
| `+snapshot` | an MLS or app-data snapshot taken before the check, because it breaks something |
| `+user` | a step no tool here can perform (2FA, lock-screen pattern, biometric prompt) |

| Tier | What it establishes | Rungs |
| --- | --- | --- |
| A - the floor | re-proved in the SAME session, never cited from a previous one | 0 SETUP, 1 MSG, 2 TYPE |
| B - a message that already arrived | each rung adds one mechanism to a path rung 1 proved | 3 READ, 4 MUT, 5 SEARCH, 6 MENTION, 7 FWD |
| C - the container changes | members, epochs, existence; each can break a path tier B proved | 8 GRP, 9 COMM, 10 DEL |
| D - several clients and lifecycles | a failure is attributable because A-C fixed what one online client can get wrong | 11 TAB, 12 MULTI, 13 LIFE, 14 NOTIF, 15 CALL |
| E - deliberate damage | ordered by the cost of the way back; nothing after is trusted until teardown restored the invariant | 16 HEAL, 17 PIN, 18 CORRUPT |

The order is this numbered ladder and **there is no second copy of it** (a second copy drifted once
and sent a run to FWD right after READ). HEAL precedes MULTI and PIN because it rewinds W1's ratchet in
every group, PIN follows HEAL because PIN-3 probes the lockout, CORRUPT is last because it destroys
state. The ladder covers the whole feature surface, absurd crossings included (owner: a matrix of
everything the messaging and communities can do, calls included), so a hole is an empty cell, not the
absence of a memory. `bun archive/run.mjs --list` is the authority for runner coverage; a count
written in prose goes false unnoticed.

`+user` is a cost, not a blocker: while a human is at the keyboard a row is not `SKIPPED` for the
price of a 2FA, re-login or reboot, ASK for it. It only means the row cannot run unattended, so it is
batched to the end and never scheduled into a background sweep.

## Rules in force for every run

**Before believing a measurement**, run `bun rows.mjs` (the board matches the ledger), `bun
cleanup.mjs` (no debris that would reattribute the run; it prints what it does not sweep) and `bun
identity.mjs` (which account each client SHOWS and ACTS AS); a push row adds `fcmlink.mjs`.

- **The bar is `PASS`, never `PASS-DIRTY`.** A P1 met on the way is fixed in the same session; P2/P3
  go to [backlog](backlog.md). Because a heal that works is not a heal that was observed, **read the
  logs on every pass**, and **read the other end before filing a client defect** (one P1 died to
  three `docker logs`).
- **`PASS-DIRTY` stops a rung only by its class.** It stops when the dirt shows the app taking a
  repair it should not have needed (a fallback line, heal, recovery, re-add, reconciliation), when it
  is unclassified, or when it touches the assertion; it is recorded and the ladder moves when the
  class is read and named and the assertions held. The cell stays `PASS-DIRTY`, never promoted, and no
  assertion is weakened, because "a fallback is a signal, never a path".
- **A defect is fixed when found and verified RUNNING**, then every check the fix could touch "however
  remotely" is re-run, err wide, because a narrow re-run is a guess about a blast radius nobody
  measured. A fix also makes the next check cheaper (an `aria-label`, a `role`, a stable `id` serve
  a screen reader and a harness alike).
- **One pass everywhere first, five passes (`--repeat 5`) where a race is the subject** (a
  reconnect, an outbox drain, a merge, a rewind) or where the first pass was unstable, because a
  phase with no verdict is a bigger hole than a phase with one. The all-`PASS` x5 sweep comes after
  the ladder.
- **Rebuild the APK after every fix that touches the mobile path**, because the phone cannot receive
  a deploy and is where a Tauri capability, a Kotlin path or a native store fails alone. The phone
  runs the assets bundled in its APK: state which build each A1 row read (`a1Build`).
- **Reconcile after every phase** with `recon.mjs`, the only instrument that sees the loss class; a
  diff taken only at the end cannot say which phase opened it. A
  verdict is `PASS` only if the assertions hold AND the run is clean on every client and the server.
- **The destructive phases (PIN, CORRUPT) proceed unattended**, because the floor under them is SETUP-8's archive and a full re-enrolment is always possible (it costs the 2FA). **The bench phone is otherwise free**: reboots, radio cycles, forced doze and `install -r` need no warning.
- **A killed run can destroy a measurement seconds from being recorded**, and losing a
  `chrome-w1`/`chrome-w2` profile costs a DEVICE (the profiles are the devices).
- **Nothing navigates the phone.** `goto` refuses A1 unless the caller passes `{ relaunch: 'why' }`,
  because replacing the document re-locks the PIN and breaks Tauri's in-flight IPC callbacks. Reach
  `/communities` through `reachCommunities` in `chat.mjs`, which needs a parked conversation (the
  bottom nav is not mounted inside one) and prefers a match clickable at its own centre.
- **Cookie reservation.** Where the refresh cookie is `SameSite=Lax` without `Secure`
  (`ALLOW_INSECURE_COOKIES`), a row about cross-site cookie behaviour or the `X-Canari-Refresh` header
  measures something else: it carries the reservation in its own cell, never `SKIPPED` and never
  silently believed ("a column is only evidence for the question it was written to answer").
- **Test messages go in the owner-peer DM**; a channel needs the
  `Canari Test Venue` community, never a real association's.
- **No PIN, login, display name, device id or group id in a committed file** (this repository is
  public); `idcheck.mjs` reads the staged index and refuses the commit, run it before every commit
  touching the rig. No credential on a command line (`accounts.mjs` is the only reader); ids cut
  to 8 characters.
- **`recon.mjs` W1 vs W2 starts from a known baseline**: `LOSS` on that pair is expected until the
  number of message ids that exist on W1 only changes; do not clear them, the divergence is the
  evidence.
- **A merged fix is not what makes it measurable**: what invalidates the bundle under a run
  is a rebuild, a redeploy of the target or a `bun run dev` save, and `bundle.mjs` measures which
  build the clients hold. Do not edit the frontend during a run.
- **Another contributor's commit** that lands in a measured surface owes a WEB pass and a MOBILE pass
  (different code feeds each half; a Tauri v2 command missing from `capabilities/` builds, installs
  and is rejected only on a device). Assert on what the PAGE rendered, not on a probe of your own
  (the access token lives in memory, a bare `fetch` gets 403); scope `logcat` to the app pid; prove
  WHICH bundle runs with `performance.getEntriesByType('resource')`, not `script[src]`. `git fetch`
  at the start and before any measurement.

## Pre-flight (none of it is a check)

| Gate | Why |
| --- | --- |
| Target version and `minClientVersion` | a client below the floor is bounced and the run would measure the bounce |
| `git fetch` | the local tree is not the deployed truth |
| One app tab per browser (`onetab.mjs` repairs) | a second tab is a second MLS client on the profile |
| `reload.mjs` on W1 and W2 | a browser open across a deploy runs yesterday's code; it repairs and re-asserts the build id |
| `unlock.mjs` | a launch, kill, reboot, radio cycle or `install -r` re-locks the PIN, and a locked client looks healthy on every screen but the gate |
| A1 present and DEBUGGABLE | `run-as` reads every at-rest artefact; a release build refuses |
| The two profiles hold their identity | fingerprint device id, MLS blob size, conversation and message counts |
| `recon.mjs` W1 vs W2, `[HISTORY_RECONCILE]` quiet on all three | the campaign starts from a reconciled fleet or cannot attribute what it finds |

## At-rest artefacts

A corruption test written against a guessed key name passes silently. Enumerate `indexedDB.databases()`
and match, never construct a name (`indexedDB.open(name)` CREATES an empty database when absent).
Web artefacts are keyed by user id; the device id names no local artefact.

| Client | Artefact | Path or key |
| --- | --- | --- |
| Web | MLS state | IndexedDB `CanariDBMls_<userId>` store `state` |
| Web | message store | IndexedDB `CanariDB_<userId>`: `conversations`, `messages`, `outbox` |
| Web | device key vault | `sessionStorage.canari_device_key_vault:v2:<userId>` and `canari_device_key_vault_key`; persistence flag `localStorage.canari_device_key_persist` |
| Web | ids and session | `localStorage.mls_device_id_<userId>`, `canari_last_active:<userId>`, `canari_saved_user`; cookie `canari_ws_token` (the only cookie readable from JS) |
| Android | MLS state | `mls.bin` at the app data ROOT, ChaCha20-Poly1305 `[nonce 12 \|\| ct]`, no version field |
| Android | message store | `canari_<dev>.db` + `-wal` + `-shm`; the data is in the WAL, so corrupting `.db` alone tests nothing |
| Android | pending MLS, channel keys, push | `mls_pending.db`, `channel_keys.json`, `push_context.json`, `pending_push_secret.txt`, `fcm_token.txt`, `native_flags.json`, `logs/Canari.log` |
| Android | device key, jobs | `shared_prefs/keystore_aliases.xml` (`<alias>_ct` / `_iv`), `no_backup/androidx.work.workdb*` |

No access token is in any web storage on either client (access tokens in memory only).

## Debris, and the venue

- **The campaign owns its debris and clearing it is the first AND last step**, because debris breaks
  the instrument (25 salons in one community pushed "add a channel" below the fold). `cleanup.mjs`
  owns both estates, salons first.
- **The venue is a fixture, asserted not assumed.** `run.mjs`'s preflight reads `channel_workspaces`,
  `channels` and `channel_members` before every phase and `venue.mjs` rebuilds what is owed
  idempotently THROUGH THE PRODUCT, never the database (a community inserted as rows has no
  key-distribution group).
- **A destructive control takes an allowlist**, shared by `cleanup.mjs` and `dismiss.mjs`
  (`debris.mjs`): enumerated from what the runners mint (`grep -n renameGroup *.mjs`), widened by
  enumerating, never by loosening a shape; a name outside it is listed for a human. `dismiss.mjs`
  refuses a group whose server row is still alive.
- **A deleted group is two estates**: server-side deletion clears the creator only; every member's
  device keeps a tombstoned conversation until its owner dismisses it, so a member-only client (W2)
  accumulates them.
- **Delete test groups through the UI, never by SQL**: the notice is an E2EE `groupDeleted` message the
  CLIENT sends before the server call, and a raw `UPDATE` leaves the peer a live MLS group for a
  conversation that no longer exists. Revoke a dead client generation, do not delete its rows
  ([chat-delivery](services/chat-delivery.md)).
- **Name the target, never infer it** (the device dialog's "Appareil N" has no id; the id is in a
  `title`, match on it and fail unless exactly one matches), and **assert the post-condition, not the
  click** (poll until the entry leaves the sidebar).
- **The venue's messages are NOT debris**: they are the one large realistic corpus (SEARCH-4 times a
  search over it, SEARCH-2's 2000-row cap becomes reachable), so a channel timing is comparable only
  at the same corpus size and a row quoting one states it.

## A row handed to another session - the delegation contract

A delegated session has this repository and nothing else, so the prompt that hands it a row IS the
interface, and a prompt missing any point below buys a verdict nobody may believe.

0. **One prompt, one row, except an ORDER PAIR** (rows 3 and 11, rows 2 and 12): the pair asserts an
   equality between a responder present from the start and one arriving late, legible only if both ran
   under the same fleet. It goes in one prompt, runs adjacently, and names the closing comparison.
1. **The row id, its question and what its `expect` ENTAILS**: `PASS` is never "it went green"; a row
   whose condition makes healing impossible must FAIL if it heals. State the entailment.
2. **The exact invocation and devices**, through `run.mjs` so the preflight runs (its flags, then
   `--file <script>`, then the script's arguments).
3. **The preconditions the runner does not establish itself**, as steps, not hopes.
4. **What to read in the LOG beyond the verdict, named precisely.** A reconciliation that defers
   (`no member online - will ask when one returns`) is readable only against the instant the responder
   arrived: if the window does not cover it, the question is UNDECIDABLE and the report says so.
5. **Security**: no credential on a command line; output in ACCOUNTS never names; ids cut to 8; a
   destructive control takes `--only <ids> --expect N`, never a denylist.
6. **Mutual exclusion**: on dev a pre-release deploy replaces the estate under a run, so the
   exclusion is back and `deploy.mjs` enforces it
   ([the rig's gain R4](cross-client-campaign-1-4-1.md#3-what-the-rig-must-gain-before-a-row-on-dev-means-anything));
   a frontend save during a run swaps the bundle the same way.
7. **Where the verdict is written**: the board cell and the ledger, then `bun rows.mjs`.
8. **A branch carries its row to green and FIXES the product; weakening the TEST is the one forbidden
   move.** Asserting less, widening a deadline, adding a fallback or narrowing a population is out of
   bounds whatever it does to the colour. Three things return to the trunk before they are written, as
   decisions about what the campaign MEASURES: the scope of a row, a new or retired row, and a fix
   whose blast radius leaves the row's own subject. The rest (diagnosis, code, test, CHANGELOG entry,
   [durable-rules](durable-rules.md) rule) belongs to the branch.

The trunk keeps the campaign's state and not the runs' logs: a returned verdict updates the board and
whatever it closes is deleted.

## Not covered yet

A second campaign for everything that is not chat (posts, forms, community management,
profiles, calendar, payments) is its own dashboard and manifest, not more sections
here. Three things come first: a venue whose test post notifies no real member (no social check runs
on a shared estate until then), an observer that classifies the posts and forms services' log lines,
and absence assertions (the people who should NOT get a notification did not) over a window sized from
a measured latency ([testing-methodology](testing-methodology.md), rule 13). The twelve emoji rows
belong to it: [emoji](frontend/emoji.md#what-a-future-campaign-owes---the-twelve-rows-moved-from-the-backlog-2026-10-08).
`CALL`, `CORRUPT` and `PIN` have no runner; LIFE-5 is a human check by design and
belongs to [device-verification](device-verification.md).

## How to verify

`bun archive/run.mjs --list` (coverage), `bun rows.mjs` (board against ledger), `make test-harness`
(the rig's selftests), and the harness README for operation.

## See also

[cross-client-testing](cross-client-testing.md), [cross-client-campaign-1-4-1](cross-client-campaign-1-4-1.md),
[cross-client-ios](cross-client-ios.md), [testing-methodology](testing-methodology.md),
[device-verification](device-verification.md).
