# The cross-client rig - open findings about the instrument itself

What is still true and still open about the rig (not the app). Each item states the fact, the rule it
implies and what would close it. How a result earns belief is
[testing-methodology](testing-methodology.md); how to operate the rig is the
[harness README](../../tools/cross-client-harness/README.md); the open work is
[backlog.d/cross-client-rig-and-test-tooling](backlog.d/cross-client-rig-and-test-tooling.md). Rule numbers
below are testing-methodology's.

## The phone's local debris cannot be swept

`sweepDismissed` (`archive/dismiss.mjs`) clears the client-side half of a deleted throwaway group (the
conversation a device keeps after the server row is tombstoned). It cannot reach a Tauri client: its
reader enumerates `indexedDB.databases()` for `CanariDB_<userId>`, and on `http://tauri.localhost` the
only database is `emoji-picker-element-fr`. Every pass ends with `A1 debris NOT swept: [dismiss] NO
Canari conversation store at http://tauri.localhost`, which is correct. The filter is
`isGroupDebris(row.name)` and the phone's DOM shows the PEER's name for such a row, so a leftover group
makes `openConversation` ambiguous (it cost NOTIF-1b three verdicts). What would close it: the name from
somewhere that still has it (the server's tombstoned rows joined to what the phone shows), or dismissing
the group through the app's UI on A1 as a user would; failing the ROW when it created something on A1 is
the least. P3: nothing has cost a verdict since the wording changed.

## No row can tell a healthy conversation from an epoch-forked one

A conversation forked one epoch behind refuses every commit while every reading the rig takes stays
green (`data-ready="true"`, `syncing: 0`, `amber: []`); only the server's refusal count shows it
([testing-methodology](testing-methodology-heal-and-identity.md#a-green-sidebar-tile-does-not-prove-the-group-is-not-epoch-forked)).
The predicate: `epochfork.mjs` compares, `archive/syncrows.mjs` `readEpochForks` reads both halves, the
client half is `window.__canariMlsEpochs()` (`mls-client/epochDevTools.ts`, installed by
`createMlsService`). The row: MULTI-11 (`archive/multi.mjs`) asks `readEpochForks` of every group each
device holds, so of conversations it is NOT using. A build without the hook answers `unobservable`,
never clean. Owed: one run on a build carrying the hook.

## A live socket may die in the middle of GRP-3 (not reproduced)

Dirt whose CLASS has been read and named may pass as `PASS-DIRTY`; unclassified dirt or dirt touching an
assertion may not (owner: *"on peut se contenter des pass dirty et passer a la suite"*). One earlier
`GRP --repeat 5` pass showed GRP-3 `PASS-DIRTY` on a single `Network.webSocketClosed` on the remover
about 18 s after `removeMember`, every product assertion holding.

- Rule 14: a `goto` is a `Page.navigate` and a document replacement closes its own socket (`1006`), so
  `ignoringNavigation` forgives at most `documentsReplaced` closes. GRP-3 navigates nowhere
  (`navigate: false`; `ensureChat` is a client-side route change), so its budget is 0 and such a close
  is a live socket dying. `wsidle.mjs` ruled out idle drops.
- Not reproduced: three GRP-3 runs and two `archive/ws1.mjs` holds against dev showed no close. The
  remaining `PASS-DIRTY` causes are the documented `addressed_unsupported` `400`s of a history bundle
  addressed to stale devices
  ([history-answer-addressing](protocols/history-answer-addressing.md)) and classifier-unknown
  debug/info lines. The cause stays unknown and is not guessed.
- The instrument stays: `report()` in `watch.mjs` records every completed handshake as `wsOpened`
  (dated, outside `clean`) and on the `timeline`, so the next GRP run that closes a socket places it on
  its own. THAT is the day to file a defect. A close at a fixed offset from `removeMember` belongs to the
  Remove path; at a fixed offset from the socket's age it is a lifetime. Rule 39: never read a missing
  `webSocketCreated` as a failure to reconnect.

## One named starting point at every granularity

Owner requirement: *"Le preflight doit permettre d'executer chaque phase, voire meme chaque etape de
phase ou groupe d'etape en ayant le meme point de depart, independamment de ce qui a pu se passer
avant"*; *"Si le modal de pin s'affiche, tape le pin, s'il ne s'affiche pas, ne le tape pas, si on est
sur la mauvaise page, on peut recharger la page"*.

`client()` guarantees nothing about the application (route, lock, modal); most runners assert nothing at
their start and the preflight does its work ONCE per run, so the guarantee decays with every script. The
contract to build is one exported, idempotent entry point with an ASSERTED postcondition:

- The target state is named: on `/chat`, unlocked, no overlay, chat mounted, on the deployed bundle (the
  five facts `state.mjs` already reads).
- Cheap when already satisfied: read first, act only on what diverges.
- The PIN is typed only if the gate is really up, detected structurally (`#encryption-pin`, or a button
  whose text is the `U+232B` glyph), never by searching page text.
- A wrong route on a web client is repaired by RELOADING, a logged REPAIR and not a fallback path. A1 is
  excluded by construction (`goto` re-locks the PIN and breaks Tauri's IPC into the old document;
  `chat.mjs` throws rather than let a caller do it).
- It says what it erased before erasing it; silent tidying would delete the only evidence of a defect
  in the previous check.
- Every runner calls it and `run.mjs`'s preflight becomes that contract per device plus the run-wide
  checks: one definition, not two.

Rule 33 (changing what a check READS invalidates its green rows) does not bite as usual: the contract
makes the state BEFORE the assertion known without changing what any assertion measures.

**Built 2026-12-31 (entry point only):** `startpoint.mjs` exports `startAt` (the contract above, A1 and I1 never
reloaded) and a CLI, pinned by `archive/startpoint-selftest.mjs`; see the harness README. Still open: every
runner calling it and `run.mjs`'s preflight becoming that contract per device. That changes what each
row's start reads, so by rule 33 it is taken as one campaign session with the re-runs (WP-T7).

## Shared helpers live in one runner, and eight runners open IndexedDB by hand

- `archive/mut.mjs` carries `clickBubbleIcon` / `deleteBubble` (a message's controls by lucide icon
  class, the click proven RECEIVED), and `finish()` attaches `longestSilence` to every non-PASS
  verdict; no other phase does either, and `search.mjs` hand-rolled a confirm click that pressed the
  wrong button. The shared home is `chat.mjs`.
- `archive/idb.mjs` is the one reader that ITERATES a profile's databases, filters `CanariDB_` while
  excluding `CanariDBMls*` and never decrypts. Eight callers carry their own preamble (`del1`,
  `dismiss`, `grainestore`, `grp`, `identity`, `mlsdb`, `mut`, `recon`); `recon.mjs` takes the FIRST
  database (a coin toss on a two-account profile) and a `CanariDBMls*` prefix read returns an empty
  result that reads like "nothing queued".
- Moving either invalidates the green rows of every phase that consults it (rule 33), so both wait for
  a moment when the rig is changed wholesale and the affected phases re-run together. Until then, fix a
  copy and its siblings in the same change.

## Re-registering the PIN verifier strands every other client silently

`pin_verifier` holds ONE row per user (verifier, salt, `registeredAt`) and minting a fresh device
re-registers it. Nothing tells the other clients: an unlocked one keeps its derived key in memory and
passes checks for hours, then a killed tab refuses the correct PIN with *"Votre PIN a ete change sur un
autre appareil. Recuperez vos messages avec votre ancien PIN."* An unlocked session keeping its key is
the design and the message is accurate; the SILENCE is the problem (the `registeredAt` signal exists on
the server and reaches no one).

- `newdevice.mjs` (the HEAL-NEW runner) re-mints by design, so every HEAL-NEW row strands W1 and W2 at
  their next unlock, hours later in another rung, reading as a broken client. Its `WIPEABLE` allowlist
  protects the profile it wipes and says nothing of the account-wide effect.
- The repair is to WIPE the stranded client: `bun newdevice.mjs --device W1` removes the stale
  material, logs back in with no human step, answers the current PIN, mints a new device and rejoins
  its conversations by external commit within a second. It does not touch `pin_verifier`; it costs the
  local history, which is already unreadable by then.
- Owed: whether the same digits re-registered give a verifier the other clients accept (they did not,
  so the refusal is about material, not value); whether the "ancien PIN" recovery restores a stranded
  client's MLS state or resets it; whether production has ever put a real member in this state
  (`registeredAt` beside each device's `lastSeen` answers it from the table).

## A check that dies mid-gesture leaves a file staged in the composer

MSG-4 stages a file, types a caption and sends; when it died between those steps the composer kept the
attachment and the next runner's send carried it (MSG-6 recorded `PASS-DIRTY` on `Erreur envoi media: A
requested file or directory could not be found`). The staging tray survives navigation and nothing
asserts it empty. What would close it: a staged-tray assertion in the shared entry point (like
`clearOverlays` at the top of `ensureChat`). P3 because the dirt is LOUD; the danger is the quiet
version, a valid file staged by a check that then passes.

## Two out-of-tree directories are both called `canari-harness`

| Reader | Specifier | Resolves to | Holds |
| --- | --- | --- | --- |
| `tools/cross-client-harness/names.mjs` | `../../../../canari-harness/` | `<parent-of-EMSE>/canari-harness/` | `names.mjs`, the three Chrome profiles, `results.ndjson`, `logs`, `test-accounts.json` |
| `tools/play-vitals/lib.mjs` | `../../../canari-harness/` | `<EMSE>/canari-harness/` | `play-console-sa.json`, `google-services.json`, `dumps`, AND a stale `names.mjs` |

Both are live and neither is wrong alone; the trap is the shared NAME and that the directory the harness
does NOT read holds a decoy `names.mjs`, so an edit there changes nothing and says nothing. The
preflight prints `rig state: <STATE_DIR>` on its first line; read it before editing a rig setting. The
fix (merge the directories or delete the decoy) is a one-off on the workstation, since both hold
credentials and Chrome profiles.

## Do not change the instrument that found the abort

A URL `http::Uri` cannot parse used to SIGABRT the process from inside wry's Android JNI frame. It is
closed in the app: `mobile::navigation::webview_may_load` (wired to `on_navigation`) refuses it before
the WebView starts ([mobile](frontend/mobile.md#the-app-owns-which-urls-its-own-webview-may-load)), and
wry 0.56.1 and later replace the `unwrap()` with a logging `match`. **`sweep.mjs` found the line that
aborts the process on bad input; changing how it navigates would hide the next one.** Run `MSYS_NO_PATHCONV=1
bun sweep.mjs --route /posts`, because Git Bash rewrites a leading-slash argument into a Windows path,
which is how the killer URL was produced.

## One suspended measurement

The "Nouvelle discussion" dialog rendered NO result list on A1 for an empty query, `a` and `e` (three
runs). Not yet a defect: the build pointed at `dev`, where the directory the harness populates does not
exist. One re-run against the LOCAL estate, where a directory with people exists, settles it. What the
session established about reading a device is in [device-verification](device-verification.md).
