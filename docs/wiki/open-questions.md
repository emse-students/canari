# Open questions

**No code until they are answered.** Every item here is a QUESTION, not a defect: it has no severity,
and its first task is to produce an answer. That is why they are not in
[backlog](backlog.md) - that file is the scheduled queue behind `CLAUDE.md`, and a question mixed into
it reads like work somebody forgot to do.

**What happens to an answer.** It either becomes an entry in [backlog](backlog.md) with a severity, or
it closes the question and the section is deleted from here - with the reasoning going to the wiki page
that owns the subject, never left only on this page. A question that has been answered and still sits
here is the same defect this split was made to fix.

**These are owed to the user, not to the code.** Several can only be answered by a decision that is
theirs (what a Remove is meant to guarantee, whether an app is worth building), and the rest need a
measurement or a device nobody here has. None of them is waiting on an implementation.

---


### DECIDED 2026-11-07 (lead, owner's delegation): build with K=100 behind checkpoint_skip_mode, OFF; flip after the dev readings below

> **2026-12-26: the switch is REMOVED** (it was `on` in production from 2026-12-14, four stables ago): K = 100 is now
> unconditional on native mobile, `checkpointSkip.mode` is published as the constant `on` for old clients, and the
> column is a dead column until its held drop. Native builds therefore defer from the FIRST drain (before: offline cold
> starts and the window before the first `/api/version` answer checkpointed every drain). The text below is the measured reasoning and the protocol; where it
> speaks of the switch or a LIVE answer, read "always on, native mobile".

*The question, asked 2026-10-13: may a drain that only RECEIVED application frames skip its full checkpoint?*

**ANSWERED 2026-10-18 (user): yes, but ONLY after the Mi 9T crash measurement below.** The
measurement was read on 2026-10-22, and on 2026-11-07 the lead, under the owner's delegation, decided
to BUILD it, conservatively: **K = 100** (the measured value, a count of deferred receive
generations, never a clock), behind the server switch **`platform_config.checkpoint_skip_mode`**
(core migration 020, `off` by default on every estate, moved at `/admin/platform`, published by
`GET /api/version` as `checkpointSkip.mode`). Built in [WP-CHECKPOINT-SKIP](decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md).
**The switch is flipped by the lead on dev, then production, only after [the readings
below](#the-readings-owed-before-the-flip) pass.** This section stays as the measured reasoning and
the protocol, and is deleted when those readings are read and the switch is on in production.

**What happens today.** Every drain ends with a full encrypted checkpoint of the WHOLE MLS state,
even a drain of one application frame. `mlsStatePersister.onBulkIngestEnd` sets
`dirtyEncrypted = true` unconditionally, overriding the commit/application split
`setupMessageHandler` makes (`persistNow` vs `scheduleDeferred`).

**Measured.**

| Mi 9T, native (`heavy_state_checkpoint` cross-built for aarch64) | 0.48 MB | 1.9 MB | 3.8 MB | 7.7 MB |
| --- | ---: | ---: | ---: | ---: |
| one decrypt | 0.55 ms | 0.48 ms | 0.49 ms | 0.49 ms |
| export + seal | 2.7 ms | 11.7 ms | 25.6 ms | **49.3 ms** |

The file write and the IPC come on top. On native the manager mutex is held across the export and
the seal (performance-audit finding 12), so a send or a decrypt waits for all of it. On the bench
account's small state the app logged 5-96 ms per checkpoint. On web the cost is the seal plus
IndexedDB: 198 ms at 7.7 MB legacy, 47 ms with the v2 seal
([performance-audit](frontend/performance-audit-2026-10-12.md#finding-2-and-3-read-together---the-checkpoint-question-the-backlog-owed)).
Per frame, the checkpoint costs about 100 times the decrypt it follows.

**What a crash then costs at the MLS layer** (`mls-core/tests/deferred_receive_checkpoint.rs`). The
on-disk state is BEHIND by the frames received since the last checkpoint. The three tests show:

- every one of those frames decrypts again from the restored state: a re-read, never a loss;
- the next frame from that sender decrypts, and this device's next send is read by its peers;
- the bound is the sender ratchet window (`maximum_forward_distance` = 2000, `group.rs`): 1990
  unsaved receives still recover.

Three things are out of scope: commits, which `persistNow` checkpoints at once under any policy; this
device's own sends, which are checkpointed on the send path; and the replay marks, which are already
bound to the checkpoint (staged into the state it writes, `stagePendingHistoryMarks`).

**Why this is a decision and not a fix.** Skipping the checkpoint WEAKENS durability. A process
death leaves `mls.bin` behind by up to N received generations. The MLS layer recovers from that, but
three app-level consequences are not measured:

1. **The seen-cipher ledger is written per frame** (`noteFrameConsumed`; since KILL-2 it travels
   inside the MLS state, so this item applies to the marks staged between checkpoints). After a
   crash it can say "read" for a frame the restored state could still read. The rows for those frames
   are written at the same drain end as today's checkpoint, so nothing new is lost. The open part is
   that a replay skips the frame. This is the safe direction of TAB-3b; the defect it fixes runs the
   other way ([history-reconciliation](protocols/history-reconciliation.md#a-cold-start-re-accuses-frames-it-already-read-the-mark-must-be-one-write-with-the-advance-tab-3b-measured-2026-09-08)).
2. **The native resume reload would see `live-ahead` on most resumes instead of rarely.** It then
   refuses the reload and persists the live state (`TauriMlsService.reloadStateFromDisk`). The
   background flush (`mlsStatePersisterLifecycle`, on the native foreground edge) is not awaited.
   This item first assumed the background FCM engine writes `mls.bin` as it decrypts; it does not -
   see the correction below the list.
3. **Forward secrecy at rest.** The keys of frames already read stay on disk until the next
   checkpoint. The plaintext rows sit on the same disk under the same device key, so the exposure is
   believed to be nil. That is a judgement, not a measurement. **With the skip on, in a quiet
   foreground session, those keys stay on disk for an UNBOUNDED time but a BOUNDED count**: at most
   K - 1 receive generations, until the next send, commit, background edge or logout.

**Corrected 2026-11-07 (review of #3116): the background engine does NOT advance `mls.bin` when
it decrypts a push.** Push decrypts are read-only - an ephemeral manager catches up in memory and
never writes the file (`canari_native_decrypt_message_with_commits`, `mobile/ios_ffi.rs`;
`decrypt_push_message_with_commits_with_key`, `mobile/background.rs`) - and the one background
write, a staged Welcome, is refused while the app runs (`foreground-active`) or while a live manager
is in the process (`warm-process`, `prepare_welcome_background_with_key`, `mobile/background.rs`).
So persisting the live state over the file on `live-ahead` discards nothing a push decrypt wrote.
What a reading still targets: that a resume with deferred generations is classified `live-ahead` and
keeps every message; that a push decrypted read-only from a file behind by up to K - 1 generations
still shows its text (the ephemeral ratchet moves forward); and that a cold start from that file
re-reads nothing twice and loses nothing.

**The proposal, if the user takes it.**

- `onBulkIngestEnd` checkpoints only when the drain set `persistNow` (a commit, a Welcome, a
  structural change).
- A receive-only drain marks the state dirty and leaves it for the next trigger that already exists:
  a send, a commit, the background edge, logout.
- A COUNT bound, never a clock: a checkpoint is forced after K deferred receive generations, with K
  well under the 2000 window (for example 200).
- Lever one (the v2 seal, writer OFF) cuts the web side about four-fold with no change in
  semantics, and should be switched on first.

**Not built, deliberately.** Item 2 must be measured on the Mi 9T before any of it:

- kill the app (`am force-stop`) with deferred receives pending;
- push frames while it is dead;
- resume, and read the log for `live-ahead`, duplicates and `unreadable for good`.

**The switch (a measurement key on 2026-10-18, a server switch since 2026-11-07).** `mlsStatePersister`
takes a `receiveSkipBudget` GETTER, read at every drain end, which returns 0 (today's behaviour,
pinned by a test) unless the estate's `checkpointSkip.mode` is `on`, and then K = 100
(`RECEIVE_CHECKPOINT_SKIP_BUDGET`, `mls-client/receiveCheckpointSkip.ts`). Read at each drain end
because a cold start's first drains run before `/api/version` answers, and a switch moved at
`/admin/platform` reaches a running session on its next version refresh. Absent, unknown or not yet
answered reads as `off`, and so does a cached answer: only a LIVE `/api/version` answer obtained
by this process turns it on, so a cached `on` cannot outlive an emergency `off`. A running session
re-reads the mode only at its next version check, which focus, coming back online and visibility
trigger - there is no periodic refresh. **Native mobile only (Android and iOS Tauri), whatever the
server says**: on web and desktop the budget is 0, because only the phones were measured; they open
only after their own CKS row - a leader tab killed with deferred generations, a follower tab's
promotion to leader, and a hard reload. The development-only `canari_dev_checkpoint_skip_k` key is
gone:

- It skips ONLY a LIVE drain (`bufferUi`) that never called `persistNow` (so never a commit, a
  Welcome or a structural change) and whose window overlapped no history replay or restore, which
  save a stream cursor and seen hashes of their own and must never get ahead of the MLS state.
- The budget counts application FRAMES (ratchet generations, one `scheduleDeferred` each), not
  drains: a catch-up drain of hundreds of frames reaches it and checkpoints at once. K = 100 is a
  client constant, not a server value, so no admin can set a number the window does not allow.
- A history-replay or restore window raises the urgency whatever the budget says at that moment, so a
  switch turned on between a replay's inner close and the live drain's outer close cannot skip it.
- A failed write restores the urgency it was covering, so the retry is not skipped, and no skip is
  decided while an urgent checkpoint is still in flight.
- Frames read outside the conversation path report themselves (`noteReceivedFrame`): a key-group
  commit is structural (never skipped), a key-group seed or a frame refused for its sender spends a
  counted generation, and a partial gap replay (`applied > 0`, not healed) asks for a checkpoint.
- **The real worst case** is K-1 skipped frames plus the size of the drain that reaches the budget
  (that drain checkpoints, but a kill during it loses it): with K = 100 that stays under
  `maximum_forward_distance` (2000) while a drain stays under ~1900 frames.
- **Logging (no line per frame):** the switch's state is said once per change (`[MLS] Checkpoint skip
  ON: ...` / `OFF`, never at birth while off); each deferred drain is ONE `Log.d` debug line
  (`checkpoint deferred after a live receive-only drain (N/100 receive generations unsaved)`); the
  checkpoint that ends a run carries the count on the line it always wrote (`... persisted. Covers N
  receive generations left by M skipped drains.`). The only warn is the failure path: a write that
  covered skipped drains and failed (`... the disk is still behind by ...`). With the switch off
  every line is what it always was, pinned by a test.
- An explicit `flush` (background, logout, send) writes as before.

**MEASURED on the Mi 9T, 2026-10-22 (switch ON, local estate, bench accounts, dev debug build of
`main` at the merge of #2078): NO FRAME LOST, NO `live-ahead`, NO DUPLICATE, NO `unreadable for good`
in 6 valid switch-ON trials (plus a switch-OFF control), up to 60 skipped frames.** One DM between two bench accounts; the
peer (Chrome) sends `live` frames while the phone is open, the app is `am force-stop`ped, the peer
sends `dead` more, the app is relaunched and unlocked. Read from `adb logcat` and from the DM.

| trial | K | live | dead | on the phone after resume | live-ahead | duplicates | unreadable for good |
| --- | --- | --- | --- | --- | --- | --- | --- |
| control, switch OFF | 0 | 5 | 3 | 8 of 8 | 0 | 0 | 0 |
| ON | 20 | 5 | 3 | 8 of 8 | 0 | 0 | 0 |
| ON | 20 | 15 | 5 | 20 of 20 | 0 | 0 | 0 |
| ON (budget crossed once) | 20 | 25 | 5 | 30 of 30 | 0 | 0 | 0 |
| ON, DM open | 100 | 60 | 10 | the newest 60 of 70 (the pane renders 60) | 0 | 0 | 0 |
| ON, phone parked on the feed | 100 | 40 | 10 | 50 of 50 | 0 | 0 | 0 |
| ON, log read | 100 | 10 | 3 | 13 of 13 | 0 | 0 | 0 |

- **The skip really happened.** The log carried one `MEASUREMENT SWITCH ON: checkpoint skipped ...
  (N/100 frames unsaved)` line per frame, N counting up to 60 at the kill, and no checkpoint line in
  between. With K=20 and 25 live frames the 21st frame checkpointed (24 skips plus the init line).
- **After the resume only the frames pushed while DEAD were decrypted** (10 `Message decrypted` lines
  for 10 dead frames, none for the 40-60 live ones): the server does not redeliver what the phone had
  consumed, and the stale ratchet decrypts the later frames by moving FORWARD, which is what
  `maximum_forward_distance` (2000) allows. A lag of a few hundred frames is far from that bound.
  The disk lag itself is INFERRED from the skip lines, not read from the file.
- **A valid ON trial needs the key held after the restart.** A first "ON" run read the key back as
  `null`: the WebView had not flushed `localStorage` before `am force-stop`. Wait ~5 s after the
  `setItem` and assert the key after the relaunch, or the run is a second control.
- **What this does NOT cover:** a kill DURING a drain of more than K frames (the worst case above), a
  kill with a commit in the window (structural, never skipped by construction), K of 200-500, and a
  phone that stays killed for hours. The first and the last are [owed before the
  flip](#the-readings-owed-before-the-flip); K above 100 is not built.
- **The device:** the phone carried the RELEASE build 1.3.1 (first install 2026-10-13 23:37:42, last
  update 2026-10-21 00:25:39); it was uninstalled ON PURPOSE on 2026-10-22 to install the debug build,
  which destroyed that install's enrolment and MLS store (a bench phone, Master's yes). The debug
  install is a NEW device (2026-10-22 01:46:27) with the bench owner on the local estate.

#### The readings owed before the flip

Both on DEV (`dev.canari-emse.fr`, a pre-release carrying the switch), the switch moved to `on` at
`/admin/platform`, on BOTH bench phones (the Mi 9T and the iPhone 12). The protocol, step by step, is
[CKS in device-verification](device-checks-release.md#cks-the-checkpoint-skip-switch-on-dev).

1. **A kill DURING a drain of more than K frames.** The peer queues ~300 frames while the phone is
   dead, the phone is relaunched, and killed again while that catch-up drain runs (the drain reaches
   K and checkpoints; the kill must land before or during that write). Expect, after the next resume:
   every frame readable once, no duplicate, no `live-ahead`, no `unreadable for good`.
2. **A phone away for HOURS with traffic**, killed and then backgrounded. Skipped drains pending,
   the peer writing over several hours (the native background engine decrypting the pushes
   READ-ONLY from a `mls.bin` behind by the deferred generations), then resumed. Same expectations,
   and every notification shown matches a message in the conversation.

Either one failing keeps the switch `off` and reopens this section.

### DECIDED 2026-11-14 - a member's removal by another member cancels the device proof

Owner, 2026-11-14: *"Retiré = non prouvé"*. A commit by ANOTHER user that removes every leaf of a
user cancels that user's sighting (`member_sightings.rs`), so an entry of theirs afterwards with no
member's Add is NOT proven; a commit by the user's own device removing their own leaves cancels
nothing. Built on #3519, with real-MLS tests both ways
([mls-protocol](protocols/mls-protocol.md#who-admits-a-new-person-2026-10-23)).

### QUESTION - can an identity provider that stops answering exhaust anything in core-service? (2026-11-12)

The OIDC callback (`auth.controller.ts`, `oidcCallback`) makes two calls to the identity provider,
the token exchange and the userinfo read, and neither carries a bound of its own. **What is known:**

- nginx's proxy timeout already bounds the request the CLIENT sees: a callback whose provider
  never answers ends for the browser whatever the service does;
- a bound inside the service would therefore only free the service-side socket and its pending
  promise sooner - it changes what core-service HOLDS, not what the user waits;
- chat-delivery-service already bounds its outbound calls with `AbortSignal.timeout` (the push
  senders, the device-session read, the GIF provider), so a bound here would not be a new kind of
  thing; what is missing is the NUMBER, and one chosen without a measurement is the kind of timer
  the standing rules refuse.

**The question is what a hung provider costs core-service**, and it is not answered: how many
callbacks can be pending at once, what each holds (a socket, a promise, nothing else?), and
whether anything - the connection pool, memory, the event loop - runs out before nginx ends them.

**What answers it: one measurement.** Point a local core-service at a provider stub that accepts
the connection and never answers, send callbacks at the rate a sign-in rush produces, and read
what grows. If nothing runs out, the section is deleted with that reading written on
[authentik](infrastructure/authentik.md). If something does, the bound is chosen from the number.

### QUESTION - does a portaled dialog keep the focus `focusTrap` gave it? (2026-11-12)

`portal` moves an overlay under `body` with `appendChild`, AFTER `focusTrap` focused the dialog's
first control (the action order the wiki states). **What is observed:** in happy-dom the move drops
the focus - `document.activeElement` is `body` once the node has moved. The web platform added
`moveBefore` precisely because `appendChild` does not keep the state of what it moves, so a real
browser may do the same; if it does, no portaled dialog holds its initial focus and Tab starts from
the page behind it.

**What answers it: one reading in a real browser.** Open any dialog that goes through `portal` and
read `document.activeElement`. Not taken yet.

**Why it is a question and not a fix.** If confirmed, the repair is in `portal` (focus again what
held the focus inside the moved node). But that makes every dialog whose first control is a text
field open the phone keyboard as it appears - a behaviour to decide, not to slip in.

### DECISION OWED - should a read receipt wait for a COUNT or an event instead of the 2 s window? (2026-10-15)

Since the sender coalescing, a DM or group watermark was sent when the 2 s window after reading ended (since 2026-11-07 the FIRST mark goes at once and the window only coalesces the marks after it),
when the reader leaves, or when the app leaves the screen. The window is the mechanism's one clock.
If it were wrong the cost would be more traffic, never a lost receipt. Under the "termination from a
proof, never from a clock" rule, that still makes it load-bearing. The alternatives change what a
peer sees:

- **events only** (leave, background, the next send): a DM peer sees "Vu" only once the reader leaves
  or replies;
- **a count K**: the frame goes after K foreign messages read, so "Vu" lags by up to K messages.

Measured gain first: the frames left after the own-send half was removed
([history-reconciliation](protocols/history-reconciliation.md#the-sender-says-only-what-is-new-and-the-outbox-keeps-one-watermark-per-conversation-2026-10-15)).
A device count of watermark frames per minute of active reading would size what is left to take.

### DECISION OWED - should the KeyPackage pile leave the blob every checkpoint rewrites?

**Measured 2026-10-13** ([store-phone-reading](frontend/store-phone-reading-2026-10-13.md#4-the-mls-state-rewritten-in-full)):
a store Pixel 6a holds 15.5 MB of MLS state, ~6 MB of it 2535 KeyPackage bundles, and every native
checkpoint re-encodes, re-seals and rewrites all of it. A bundle never changes once minted - it is
written once and only ever deleted - so that share is rewritten for nothing. On a desktop, the same
80-group state checkpoints in 16-20 ms and in 27 ms once 2535 bundles are added (4.8 MB, +60 % of
the bytes, +40-70 % of the time); a phone's number is not measured.

**Why it is a decision and not a pull request.** Splitting the pile out is a FORMAT change on a
blob every platform reads: a second file or a v3 frame whose reader must ship before any writer
(unknown versions are refused, `state_blob.rs`), a backup envelope that must carry both halves, and
the reload guards that read KeyPackage identity across the whole store (`key_package_keys`,
`recharger_mls_au_resume`) must agree on where a bundle lives. The cheaper alternative was to SHRINK
the pile - the unclaimed-but-handed-out bundles that only the 84-day expiry reclaims
([key-package-pool](protocols/key-package-pool.md)) - which a server claimed-at column was thought to
allow; it does not (a ledger reclaims nothing past the expiry, refuted 2026-12-20, see option (a)). **Options**: (a) shrink first, measure again (REFUTED 2026-12-20 for any rule built on what the server lists or on a claim ledger: [key-package-pool](protocols/key-package-pool.md#shrinking-the-pile-by-what-the-server-no-longer-lists-is-refuted-a-claim-ledger-adds-nothing-and-a-device-join-at-the-limit-mints-nothing-2026-12-20); the census on current builds comes first); (b) a v3 frame with a
KeyPackage segment sealed separately and cached; (c) per-group storage, the structural lever the
[performance audit](frontend/performance-audit-2026-10-12.md) names third. Nothing is built.

**IS IT SAFE? ANSWERED YES, 2026-10-14, BY TWO ASSERTIONS** (`mls-core/tests/key_packages_are_separable.rs`).

1. **A joined group needs no `KeyPackage` row.** openmls 0.9 `StagedWelcome::into_group` copies the
   bundle's leaf key into the group's own `EpochKeyPairs`. Every bundle can be deleted and the state
   reloaded, and the joined group still applies a commit whose path is encrypted to that leaf, then
   sends and receives. This holds even for a last-resort package, whose row `into_group` keeps. Every
   bundle lives in one row under the `KeyPackage` label, so a split by label is exact.
2. **A bundle missing when its Welcome arrives costs that join and nothing else.** The Welcome
   cannot be opened, and the device's other groups are untouched. The device recovers by the
   existing rejoin path.

**What this fixes in a two-file design.** These two facts set the write order:

- Mint: the bundle segment must be durable BEFORE the package is published.
- Consume or prune: the core blob is written first and the segment after.

A crash between the two steps costs one of these, never a group:

- **Before the segment is written:** a bundle reappears. That loses forward secrecy on one init key
  until the 84-day prune; the server never hands the bundle out again.
- **A mint lost before publication:** nothing.

**Measured 2026-10-14** (`heavy_state_checkpoint.rs` `key_package_share_of_a_checkpoint`, workstation,
release): 80 groups are 7.70 MB and 11.1-11.6 ms; adding 2535 bundles makes 12.53 MB and
15.6-16.1 ms. **The pile is 39 % of the bytes and ~28 % of the encode-and-seal time.** That is the
ceiling of a split, and it is CPU on a desktop. What a phone checkpoint spends on writing to disk and
on IPC, against encoding, is still not measured. The Mi 9T's 1.4-2.0 s checkpoints after a sign-in
are far above anything encoding 15 MB costs here.

**Also on the table, 2026-12-20: a shorter queued-Welcome TTL** (below the 84-day bundle life) would make a claim ledger worth building, and is NOT recommended: it drops a Welcome a device was owed (principe 2, the essential is never lost).

**Recommendation (for the user's go).** Do not build the split yet. Settle the phone first with the
trace the [performance audit](frontend/performance-audit-2026-10-12.md) already owes, which splits
the export from the write:

- **If the write dominates:** build option (b) as ONE file holding a cached, separately sealed
  bundle segment. It saves the encode and the seal and keeps today's single atomic write, so none
  of the crash orderings above are needed. Two files only if the bytes on disk themselves are the
  cost.
- **If the export dominates:** the same single-file variant is the whole fix.
- **Either way, the reader ships first and the floor must reach it before any writer.** This is the
  [state blob framing](protocols/mls-protocol.md#the-state-blobs-framing---read-first-write-later) rule.

The after-sign-in storm is about the NUMBER of checkpoints (finding 2 of the
[community-open page](frontend/community-open-slowness-mi9t-2026-10-13.md)), and a split does not
change that number.

### DECISION OWED - the ceiling's `postgres` arm names a test this estate's own upgrade path can never satisfy

**Found by performing the thing the gate asks for, on 2026-09-15, and discovering the gate cannot
accept it.** This is not a defect in either file: both are internally consistent and each was written
carefully. They have simply drifted apart, and only a decision separates them.

**The standing rule that makes this a question at all** (user, 2026-08-31): *"Je prefere blinder de
test et faire les choses automatiquement qu'avoir une review humaine qui n'arrive jamais"*, for *"un
projet qui peut 'vivre tout seul'"*. So a refusal is never a routing decision to a human queue - it
is a statement that a gate is MISSING, and it must NAME the test that would lift it. **A queue
nobody drains is worse than the merge it prevented.**

**What each file says, and neither is wrong.** `.github/scripts/lib/ceiling.sh` refuses a `postgres`
major bump and names its escape: a test that starts the NEW major against a data directory written
by the OLD one. `infrastructure/dev/version-gap.yml` is where that test's result gets declared, and
its taxonomy admits exactly one value that lifts a refusal - `in_place_upgrade`, *"the new major
serves production's OWN data directory, carried across by the documented upgrade path"*. A
`logical_restore` - `pg_dump` and restore into a cluster the new major built itself - *"lifts
NOTHING"*, and that judgement was itself a correction made while writing the file, to stop a green
gate that proved nothing from re-arming the 2026-09-01 outage.

**And the estate has since decided not to build the path the lifting value describes.** On
2026-09-01, `auth_db` being small settled it: dump and restore, not `pg_upgrade`, *"which requires
both binaries live in one image"* and *"should not be built"*. The 2026-09-15 rehearsal executed
that decision end to end against production's own bytes and it is completely successful
([databases](infrastructure/databases.md#crossing-a-major-version---the-rehearsed-procedure)) - and
it is a `logical_restore`. **So the ceiling's refusal can never be lifted by any work this estate
intends to do**, and the `postgres` row stays `evidence: none` for ever.

**The question is what the refusal should NAME, and there are two honest answers.**

1. **A datastore major is an OPERATION, not a dependency update, and the arm should say so.** No
   test can make "Dependabot bumps postgres and it auto-merges into a deploy" safe, because the
   safety lives in a dump taken minutes earlier by an operator, not in the diff. On this reading the
   refusal is permanent and correct, and what it should name is not a test but a CONDITION: the
   cutover has been performed and the pin moved by hand. That is a queue of one, drained by the
   person who did the migration, which is not the unmanned queue the rule is aimed at.
2. **Or `version-gap.yml` gains a fourth value.** Something like `rehearsed_cutover`: the documented
   upgrade path for THIS estate, executed against production's own data, with the mount layout the
   new image expects and the application serving on the result - all of which is now true and
   evidenced. That keeps the gate's shape (a refusal naming a checkable thing) at the cost of
   admitting a value whose proof is a dated note rather than a CI run, which is exactly what the
   file's `proof` field already contemplates.

**What must NOT happen is the third thing**: quietly relaxing the `logical_restore` line to lift the
refusal. That line is the correction that stopped a gate which would have gone green on the very
upgrade that took production down, and re-opening it would re-arm precisely that.

**Nothing is blocked on this.** The cutover is authorized and rehearsed and proceeds either way; the
ceiling refusing a `postgres` bump in the meantime is the outcome both readings want.

---

### QUESTION - does an iOS attachment CONSUME the avatar cache file it is handed?

Found 2026-08-17 while writing the initials fallback, and it is a question rather than a defect
because settling it needs an iPhone. `CanariShowLocalNotification` hands `attachmentPath` straight to
`UNNotificationAttachment`, and for an avatar that path IS the durable cache file `avatar_<id>.jpg`
that `CanariFetchAvatar` writes and later re-reads. The NSE does the opposite on purpose: its
`attachImage` copies to a temp file first, carrying the comment *"an attachment URL is
consumed/moved by the OS, so we never hand it a shared cache file directly"*.

Both cannot be right. If the OS really moves the file, the app-process cache is emptied by its own
first hit and every subsequent notification re-fetches - a silent, permanent cache miss that no log
would name, since a re-fetch looks exactly like a first fetch. **What settles it is one device
observation**: notify twice for the same person with the app alive, then look for `avatar_<id>.jpg`
in the app container. If it is gone, the app path copies too, exactly as the extension does. The
initials disc is unaffected either way - it writes to `NSTemporaryDirectory()` on both.


MiGallery application: none - its notifications go through Canari, see [the sign-in handoff and gallery notifications note](backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md#p2---one-tap-from-canari-signs-the-user-into-its-miconnect-sites-and-migallerys-notifications-go-through-canari-owner-2026-11-07-decided-canaris-half-of-the-handoff-built-2026-11-08-migallerys-flag-on-2026-11-14-le-cercles-and-skys-2026-12-03).

---


### Server - can occupancy be monitored, and will it hold?

**The media half shipped 2026-08-18** and is documented on
[storage-forecast](infrastructure/storage-forecast.md): `/admin/storage` now separates growth (bytes
written per 7-day window) from a retention sweep that has stopped taking anything, and counts
separately the objects no sweep can EVER reach. That last one was not hypothetical -
`purgeExpiredMedia` iterates the metadata index, so an object with no entry is invisible to it for
ever, and 7 such objects (~11 MB) were already measured.

**The MLS half shipped 2026-08-19**, and this entry is closed. Postgres and Redis are no longer bare
totals: the panel lists the eight MLS tables by size with their row counts, reports the queue as four
figures (total, devices, oldest, and the DEEPEST single device queue - the one a total cannot show),
counts §5.7's WP-GHOST-1 shape continuously, and breaks Redis down by key prefix from a bounded
sample that says how much it sampled. The production baseline and the reasoning are on
[storage-forecast](infrastructure/storage-forecast.md); do not restate them here.

**Decided 2026-08-17: the panel is the whole of it, there is NO alert.** The user's call. Worth
stating what that costs rather than pretending it costs nothing - the standing rule is that a correct
mechanism with no report is found by hand a day late, and a panel is a report only for whoever opens
it. The slope is what makes it survivable: a number read once a month against a trend is enough to see
a wall coming, where a bare total is not. **§5.7's own "more than a few hundred rows" predicate is
deliberately left unarmed**: the deepest real queue is 189, so a threshold set from the last incident
would be a threshold nobody has measured against the population it would run on.

> **Already shipped, do not re-open:** _"ne garder que les messages les plus recents (dernier mois),
> et le reste recuperable en demandant l'historique a un appareil mobile"_ is exactly the device
> window plus the scrollback range request delivered in the history-reconciliation rework - web keeps
> 90 days, mobile and desktop 5 years CLAIMED (the local garbage collector prunes at 90 days everywhere today - [backlog](backlog.md)), and reaching the top of the scrollback asks a peer for the
> range below the window. See [history-reconciliation](protocols/history-reconciliation.md) and
> `historyWindow.ts`.

> **Already shipped, do not re-open:** _"pourquoi garder plus d'un accuse de lecture sur de vieux
> messages ? Si le dernier message a ete lu, le precedent aussi"_ is the read watermark that replaced
> per-message `readBy` in the same rework - read state is now ONE timestamp per (conversation, user),
> and `readersOf` derives the per-message display from it.

---


### QUESTION - iOS has the mention elevation on ONE path too, and the plugin cannot express it

NOTIF-16 fixed the Android half on 2026-09-08: a message naming the reader is filed on
`canari_mentions`, and it is now chosen by BOTH builders rather than only the push one
([story](../../CHANGELOG.md), [rule](durable-rules.md)). The obvious follow-up - "does iOS need the
same?" - is ANSWERED in the source, and the answer is half of one and half of the other.

**iOS has no notification channels, and it does not need them: it has the elevation already, on the
push path.** `canari_NSE/NotificationService.swift` scans the decrypted text for `@[uuid]` exactly as
the Kotlin service does and sets `content.interruptionLevel = .timeSensitive` for a mention, which is
what breaks through Focus. That half is done and is not owed anything.

**The other half cannot be fixed the way Android's was.** The WebSocket path on iOS is the same
`tauri-plugin-notification` call, and its `Options` type declares `channelId` and NO
`interruptionLevel` - so there is no argument to pass. The Android fix worked because the plugin
happened to expose the field that mattered there; here the field does not exist. Closing it means
patching the plugin, adding a native command beside it, or accepting that a mention delivered over
the socket on iOS arrives at the default level.

**So the QUESTION is which of those three, and it is a judgement, not a measurement.** What each path
requests is readable in the source, above; what a locked iPhone does with it is not, and that part
waits on hardware like everything else iOS. Do not "fix" this by marking every message
`.timeSensitive` - that is the always-true mutation the Android tests exist to forbid, wearing an
Apple badge, and Apple reviews it.

### DECIDED (owner, 2026-11-14) - naming the author of each line inside a salon's stacked notification

**Decided: the DEVICE names each line's author from the sender id - their nickname in that community,
else their profile name from the phone's own copy - and no push carries a name** (owner, 2026-11-14:
*"Tout pourrait etre donne par l'appareil et rien par le serveur"*). Neither shape below was taken.
The per-line attribution has existed on the device since 2026-11-01 (`ChannelBannerAuthor` on Android,
`channelBannerAuthor` in the iOS extension, `CanariSalonSpeaker` in `canari_push.mm`, each line its own
Person / subtitle, from `display_names.json`, for a PROVEN author); the nickname is added by
[chat](frontend/modules/chat-new-conversations.md)
(`conversation_nicknames.json`). The text below is the question as it was asked.

Asked for by the user on 2026-08-20: salon notifications should read like a DM's - successive
messages stacking one under another in a single banner. **The stacking already exists**;
`handleChannelMessage` goes through `showNotification`, so a salon gets the stable per-conversation
id, the `MessagingStyle` history rebuild, the badge, the clear-on-open sweep and the cross-device
dismissal. NOTIF-11 is what will say so on a current APK.

What is genuinely missing is the ATTRIBUTION. `senderName = title` and `groupName = ""`, so every
line in a salon's stack is attributed to `<Communaute> - #<salon>` and a reader cannot tell who said
what. The comment there is honest about why: the server sends only `senderId`, for the avatar.

Two shapes, and the choice is the user's:

1. **The name on the wire.** One field beside `channelName` and `workspaceName`, which already
   travel in cleartext. Cheapest, and it puts one more piece of who-talks-to-whom through Google and
   Apple - which is the exact cost the reaction push was rewritten in 2026 to stop paying.
2. **A `push/display-name/:userId` lookup, beside `push/avatar/:userId`.** The phone already
   authenticates to that route with the push secret and caches the answer for 24 h; a name would
   ride the same shape and put NOTHING new through a third party. Costs one request per unknown
   sender on a cold notification, cached thereafter.

**Recommended: (2)**, because the avatar proved the shape and it keeps the wire where it was. Not
started - it is a real work package, and NOTIF-12 records the current behaviour rather than failing
on it, so nothing here blocks the campaign.

### ~~QUESTION - a reconciler's SILENCE means both "we agree" and "nobody answered", and only one of them is safe to escalate on~~

**ANSWERED 2026-11-17, by a fourth option.** The agreeing responder acks only when the ask carries the
asker's proof of incompleteness (`incomplete: true` on the probe, answered by `history_cannot_repair`),
so the ack costs nothing on the common path and the walk past an agreeing member advances on an
answer rather than on a silence ([history-reconciliation](protocols/history-reconciliation.md#the-fix-the-walk-advances-on-an-answer-built-2026-11-17)).
The text below is kept for why the other options were not taken.

Split out of the responder P1 on 2026-09-08, when that entry closed on its measurement. **The defect
is fixed and measured; what is left is a design choice nobody has made**, which is why it belongs
here rather than in [backlog](backlog.md).

`escalateReconciliation` rotates to another member when a device can PROVE it is incomplete - it
holds a frame it can never read. That proof is what gates the escalation, and the gate exists
because the observation it would otherwise act on is ambiguous: a responder that stays quiet because
it holds the same history and a responder that is frozen produce **the identical silence**. A device
with no local proof of a gap cannot tell them apart, so it cannot escalate on silence alone.

**The obvious answer costs the saving the mechanism was built for.** Making the agreeing responder
ACK would disambiguate it immediately - one frame per group per ask - and that is exactly the traffic
the state-key comparison exists to avoid. So the question is a trade, not an oversight:

- is one ack per group per ask affordable at the population's real ask rate, measured rather than
  assumed?
- or is there a cheaper discriminator - the server already knows whether it forwarded to anybody
  (`no_peer_online`, `excludedOnline`), and that is a fact about REACHABILITY the asker currently
  never sees?

**Nothing should be written until one of those is measured.** The second looks cheaper and needs no
new frame, but it answers a different question - "was anyone reachable" is not "did the reachable one
agree" - and conflating them is the shape this repository keeps paying for.

**ONE HALF OF THE TRADE IS NOW MEASURED, 2026-09-08, AND A THIRD OPTION APPEARED WITH IT.** The
saving is not free: HEAL-repair heals three times in ten, and the arithmetic is the election's - three
online members, one of which holds the messages, twenty requests routed 10 / 7 / 3 across them
([backlog](backlog.md)). So the question is no longer *is one ack per group per ask affordable*; it
is *is it more expensive than seven failed repairs in ten*.

And the third option needs no new frame at all. The asker in that measurement DID hold local proof of
its own incompleteness - frames it has and cannot read, the same proof `escalateReconciliation` is
gated on - and the walk stopped anyway, because a responder that agrees on the state key answers with
its COVERAGE, and adequate coverage is signalled by silence. So the termination is not being taken on
an ambiguous silence at all: it is taken on a well-formed answer whose meaning, *I cover what you
asked*, is being read as *and therefore you are complete*. Refusing to terminate while the local proof
stands costs nothing and adds no traffic. Whether it is sufficient - whether the walk then reaches the
holder rather than merely re-asking the same agreeing peers - is the part still owed a measurement.

### QUESTION - why did the user's PC join Mineurchestre's key group twice on 2026-09-25?

**Raised 2026-09-29, when the defect it caused was closed.** Rejoining a key group with the same key pair removes the device's own first leaf. That is how the PC's salon went blank ([channel-encryption §22.2](protocols/channel-encryption.md#222-a-key-group-held-with-its-own-leaf-removed-is-not-held---fixed-2026-09-29)). Since `v0.18.30`, a device in that state re-joins as soon as it loads, so the consequence is repaired. The cause of the double join is not. The candidates are the "externalJoin FAILED to checkpoint - a reload before the next write would rejoin" warning, or two tabs joining before the leader lock settled. **What would settle it**: a second commit from one device on one key group within minutes, read from `mls_commit_log` (`senderDeviceId`, `baseEpoch`, `createdAt`), together with that device's console from the same load.

### `user_dismissed_group` grows one row per manual delete, for ever - DECIDED (owner, 2026-12-06)

**Raised 2026-08-27** (876 rows for one account, put there by the campaign). Nothing reads it in bulk, so it is no incident, but it is an unbounded table nobody has decided about. A row may only go once no device of that user can still hold the group: the group's own purge (`cleanupSoftDeletedGroups`) is the natural moment, and whether it should take the dismissals with it is the decision.

**DECIDED (owner, 2026-12-06): the rows go with the group's purge** (`cleanupSoftDeletedGroups`), BUILT (the purge deletes them, asserted in `app.controller.group-reaper.spec.ts`).

### Is a Remove meant to be durable against a later re-add?

**DECIDED by the user, 2026-10-14: YES, for private group conversations.** A re-added member keeps
what preceded their removal and NEVER receives what was sent while they were out (user,
2026-10-14). Built as an entitlement filter on the ANSWERING side, keyed on membership intervals the
server records (migration `030`) - design, clock and what it does not cover in
[history-reconciliation](protocols/history-reconciliation.md#a-remove-holds-against-a-later-re-add---the-answering-peer-withholds-the-window-decided-by-the-user-2026-10-14).
Communities keep their own decision (a returner may read the past); 1:1 conversations have no remove
path. What follows is the question as it was raised, kept for its reasoning.

**Raised 2026-08-26 by GRP-8**, and it is a decision rather than a defect - which is why the P2 it sits
behind ([backlog](backlog.md)) is written to change nothing until this is answered.

**What the code does today.** `sendHistoryBundleForIds` clips only on `since`, a time window the ASKER
declares (`groupActions.ts`), and performs no entitlement check of any kind: it never asks whether the
requester was a member when a message was sent. So a device removed at epoch 3 and re-added at epoch 4
that asks for the ids it is missing would be SERVED the plaintext of the messages sent while it was out,
re-encrypted under the current epoch.

**Why that is not self-evidently a bug.** `sendFullHistoryBundle` hands a NEWLY INVITED member the
group's whole backlog on purpose, so *"a member gets the history"* is the stated policy, and a re-joining
member is a member. GRP-3's assertion is about live delivery WHILE removed, and it holds - it says
nothing about a later re-add.

**Why it is not self-evidently fine either.** If a Remove is meant to be durable, then re-adding a member
is a way to hand them everything the Remove was supposed to withhold, and any admin who can re-add can
therefore un-do a removal retroactively. That is a property worth stating deliberately in either
direction rather than inheriting from whichever code path was written first.

**What was actually observed, and what it does not prove.** In the GRP-8 run the exchange went the OTHER
way: the re-admitted device SERVED two messages to the peer and received none. That is a fact about one
run, not a property - the direction was decided by which device noticed a digest difference first.

**What answering it costs.** Nothing to measure; it is a product decision. If a Remove must be durable,
the fix is an entitlement filter on the SENDING side keyed on the requester's membership history, which
the server can answer - not a client-side change, because a client asking politely is not a control. If it
must not be, the P2 behind this shrinks to what it already claims: stop calling the exclusion window a
loss, and stop reconciling for it.

## A group call holds one device per user (decided 2026-11-13, reversible)

*The question (review of #3489): group-call media keys are per USER (`deriveSenderKey`,
`<callId>|<userId>`), so two devices of one person in the same group call would seal under one key
- one nonce space, and no receiver could tell the two apart.*

**Recommended and taken (reversible): one device per user in a group call - the second device's
join REPLACES the first.** call-service already evicts a seated user's sibling device in p2p mode
(`PeerLeft` to the replaced one, a new `PeerReady` to the others), so the server half holds today;
the group client treats the replaced device as gone. The alternative - keys per DEVICE
(`<callId>|<userId>|<deviceId>`) - changes the derivation and every receiver's key map, and buys a
case (one person, two devices, one call) nobody asked for. Recorded in
[calls](frontend/modules/calls-group-mesh.md#one-key-per-sender); the check that it holds end
to end is [a reading, PASS on dev 2026-12-14](device-verification.md). Reopen only if two devices
of one user in one group call becomes a wanted case.

## Whether the three legal documents should be localized at all - DECIDED (owner, 2026-12-06)

**Parked because it is a legal question wearing a coding rule's clothes.** This repo's standing rule
is that every user-visible string goes through Paraglide, and the terms of use, the privacy policy
and the child-safety standards are **~900 lines of hardcoded French** - by far the largest violation
of it in the app. Their shell was rebuilt on 2026-09-10 and its chrome IS localized
(`legal_eyebrow`, `legal_last_updated`, the titles, the table-of-contents heading); the bodies were
deliberately left as they are, and not for effort.

**The reason is that a translated contract is a DIFFERENT CONTRACT.** These three texts name a French
association, a French address, the CNIL, article 33 of the RGPD and the courts of Saint-Etienne.
Which language version governs is a thing a lawyer decides, not a translator - and shipping an
English rendering through Paraglide would silently create a second document that a reader could
reasonably rely on. Google Play and the App Store both take the URL rather than the text, so nothing
in the store pipeline forces the question either.

**So the question is for the USER, and it has three possible answers**: leave them French-only and
carve them out of the Paraglide rule explicitly; translate them and state in the documents
themselves which version governs; or serve an English *summary* that says plainly it is not the
binding text. Only the first costs nothing.

**What must NOT happen is a session "fixing the lint" by machine-translating them.** That is the
failure mode this entry exists to prevent.

**DECIDED (owner, 2026-12-06): French only, and the French text alone governs.** In English the app shows a
short note saying so; a non-contractual summary is possible later. The bodies stay out of Paraglide, and the
note is a Paraglide string. Backlog:
the English note on the legal pages (shipped in 1.10.2).

## DECIDED 2026-11-14 by the owner ("Oui, par campus") - an institution's Personnel public reaches every staff account of its campuses

**The answer (owner, 2026-11-14): "Oui, par campus".** A "Personnel" or "Tous" POST
of an institution also opens to every staff account (a campus, no cursus) whose campus is the campus
of a ticked space the institution's rules reach - a door of its own, `institutionReachStaffCampusDoorSql`,
in `postVisibleToUserSql`, with a term in the feed gate. Reversible. Built: [as built](institution-reach.md#an-institutions-reach-per-post).

**Decided for the agenda too (owner, 2026-11-19, [decisions](decisions/owner-decisions-of-2026-11-19.md)):** an institution's calendar event with the public "Personnel" or "Tous" opens to every staff account whose campus is the campus of a TICKED space - the same door as posts, so an event for Saint-Etienne only reaches Saint-Etienne's staff only; BUILT 2026-12-13 ([as built](institution-reach.md#an-institutions-reach-per-calendar-event)). **What it replaced - the agenda.** The owner's answer is for POSTS. An institution's
calendar event with "Personnel" still reaches only the staff who already have a door
(`eventVisibleToUserSql` unchanged), although the question below said one answer would settle both:
whether the same door opens on events waits for the owner.

**Decided 2026-11-19 for the institution as a whole too** (*"Oui, par campus"*, [decisions](decisions/owner-decisions-of-2026-11-19.md)): the shop, the partnerships, the directory and an institution's lives open to the staff of the campuses its rules reach - [entry](institution-reach.md#an-institution-as-a-whole-opens-to-the-staff-of-its-campuses-owner-2026-11-19-built-2026-12-25), BUILT 2026-12-25. **What it was:** The door is per ITEM: it needs a chosen
public. The association-level readers that the audiences audit of 2026-11-14 found with the same
dead zone for staff - the shop (`ProductsService`, `associationVisibleToViewerSql`), the partnerships
(`PartnershipsService`, a claim answering 404), the association directory, an institution's lives,
and its posts and events with no reach (legacy) - ask whether the reader sees the ASSOCIATION, and
carry no public. Opening an institution to every staff account of a campus its rules reach would
widen all of them at once; it was not taken by default. (The agenda subscription link gives staff
nothing of their campus either: it serves its holder's in-app agenda,
[decided 2026-11-15](agenda-access.md).)

The question as it was asked:

Met building the owner's 2026-11-10 decision that an institution chooses the reach of each post
([profiles-and-access](institution-reach.md#an-institutions-reach-per-post)): the public "Personnel" means "only staff (no
cursus)". But a staff account has NO SPACE (a campus and an empty cursus), so an institution's
audience rules - which reach readers through their spaces - never reached one, and the read-grant
decision (6) of 2026-10-07 says "staff without a cursus see nothing more by default, the named ones
do". As built, "Personnel" therefore reaches the staff who already had a door: the institution's own
members, the named readers whose grant cell meets a ticked space, and a republisher's or a member
reposter's staff readers ([as built](institution-reach.md#an-institutions-reach-per-post)).

**The question for the owner:** should a "Personnel" (or "Tous") post of an institution ALSO open to
every staff account whose CAMPUS is one of the ticked spaces' campuses - a new door, staff by campus,
which would let the School address its staff in the app without naming each one? It widens who
reads posts, so it is not taken by default. Reversible either way: it only adds a disjunct to the
institution door and a term to the feed gate (`IN_FEED_AUDIENCE_SQL`), which today refuses a staff
account with no membership, grant or follow.

**The same question holds for an institution's calendar events (2026-11-13)**: their "Personnel" public
has exactly the posts' meaning ([as built](institution-reach.md#an-institutions-reach-per-calendar-event)),
so one answer settles both, and widening would add the same disjunct to `eventVisibleToUserSql`.

## Should the privacy policy describe named readers? - DECIDED (owner, 2026-12-06)

The privacy policy (`frontend/src/routes/legal/privacy/+page.svelte`) does not describe named readers at
all - neither the read grants of 2026-10-07 nor the comments switch that narrows them. The register row
C5 already says what they read ([register](compliance/register-of-processing.md)). Whether the public
policy should say it too is the owner's call. Moved here when its reading entry was deleted on the
owner's decision of 2026-11-15 ("Supprimer cette lecture"), so the question is not lost with it.

**DECIDED (owner, 2026-12-06): YES, one sentence, and the policy changes with register row C5** (the register
and the policy are one change, [register](compliance/register-of-processing.md)). Built in #3111: the policy and register row C5 describe named readers.

## A native line naming a conversation this device no longer stores (parked 2026-11-22)

A reply typed in the notification shade is a line of the native outbox mirror until the page adopts
it. Since #3969 the page adopts a text or a reply only together with its row, and a row needs its
conversation stored: a line naming a conversation not stored yet stays native, and the write of that
conversation's row adopts it (`conversationStored.ts`). A conversation this device **deleted** is
never written again, so its line stays native for good: not sent (the server refuses a frame for a
group the device left), not shown (the page has nowhere to draw it), and said once per page life at
WARN (`not adopted, kept native in the mirror`). The native drain's own notification is the only
place the member saw it fail.

**BUILT 2026-11-26 (draft PR): a deleted conversation is told apart by a durable mark ([mobile](frontend/mobile.md)); a conversation deleted before that build leaves no mark and its line still waits.** **DECIDED 2026-11-22 (owner): SHOW it** - the conversation is recreated locally and the reply is shown as failed, with Delete ([decisions](decisions/owner-decisions-of-2026-11-22.md), item 7; reading, taken 2026-12-11). The options below are kept as the record of what was weighed.

- **Show it** (recommended, principle 2: the essential is never lost): restore the conversation as a
  read-only "removed" row holding the failed message, with Delete. This creates a row the member
  deleted, so it needs a decision.
- **Drop it**, saying so: delete the mirror line and tell the member once ("a reply to a deleted
  conversation was not sent"). This discards a text, so it is not taken by default.

The case needs a reply typed in the shade for a conversation the member then deletes in the app
before the page ever adopts it. It was not seen on the bench. The Mi 9T case of 2026-11-22 was a
conversation stored a moment later, which the row-write adoption now covers.

## The order of a delegated held migration's conditions (decided 2026-11-22, reversible)

The 2026-11-03 delegation lets the lead merge a held migration's approval line once an Opus review has
passed AND the migration "has run on dev through a pre-release". The second cannot come first: gate 6
refuses every pre-release while a held migration on `main` lacks its line. The lead decided, in the
owner's absence: the line is merged after the review; the next pre-release runs the migration on dev
with its backup; the lead measures it there read-only before any stable; production is reached only by
a stable, which is refused unless dev served that alpha. First applied to migration 181 (#3979).
**For the owner:** confirm this order, or amend it (for example, require the owner's own merge of the
line for a backfill of user data) ([cicd](cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01),
[decisions](decisions/owner-decisions-of-2026-11-03-evening.md)).

## Should the media cache's sole copies count against its cap? - DECIDED (owner, 2026-12-06)

**The facts** ([media-service](services/media-client-download.md)):
on the owner's web device, ~730 copies the device cannot prove the server still holds weigh ~1.25 GB
against a 500 MB cap. They are never evicted (decision 8 of 2026-11-22, charter principle 2), and
they count against the cap, so every new download is evicted by the pass it triggers: the cache keeps
nothing new, and a picture viewed twice is downloaded twice.

**The options.** (a) Keep it: the cap bounds the whole cache, and a device over it by its sole copies
caches nothing new until they are confirmed by being opened again. (b) Sole copies sit outside the
budget: the cap bounds only the copies it may evict, so the cache can reach the cap PLUS the sole
copies, which only shrink. (c) Keep (a), and skip the write of a copy the cap would evict at once
(the same outcome, without the write and the delete). The member's pick means a different thing
under (b), so it is the owner's to choose; nothing is built.

**DECIDED (owner, 2026-12-06), then RE-DECIDED (owner, 2026-12-10): the local copy follows the cap.** The
90-day idle server rule stays. The re-upload before eviction of 2026-12-06 is NOT built: no sole copy stays
outside the cap, every cached copy is evictable, LRU, and the settings row shows used / cap. The server's
retention is the product rule; the device cache is a cache (charter principle 2 weighed and accepted by the
owner), and a media reopened after the server purged it is re-uploaded from the device ([re-upload](services/media-retention.md#re-upload-after-a-retention-purge)). The decision: [media-cache-follows-the-cap](decisions/2026-12-10/media-cache-follows-the-cap.md);
the research of 2026-12-06 (others' retention, the law, production measurements) stands in
[media-retention](decisions/media-retention-2026-12-06.md).


## A re-seal superseded on its retry (parked 2026-12-02, principle 2)

**The facts** ([auth](frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)):
after a PIN reset elsewhere, a live tab re-seals its history from the old key it holds in memory. If
that move is interrupted after data moved, the tab keeps the key and retries. If the RETRY then meets
another tab of the same account that moved the device key first (`KeyChangeSupersededError`), this
tab reloads to the gate. The reload drops its only copy of the old key, while some stores are still
under it. What the other tab did with those stores is not known here.

**The options.** (a) Keep the reload: two tabs moving the same device key is already refused
everywhere else, and the window needs a re-seal interrupted AND a concurrent move. (b) Do not reload
on a retry: keep the session on its held key and hand the move to whichever tab finishes. That needs
the tabs to agree on who holds what, a new cross-tab mechanism. (c) Fold this into the durable fix of
[the killed re-seal](backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---a-re-seal-killed-half-way-leaves-stores-under-a-key-nothing-derives-2026-12-02):
once the old key is persisted wrapped under the new key, the reload loses nothing. (c) is the
recommended path; nothing is built here.


## What does a formation spanning two campuses mean for its spaces? - DECIDED (owner, 2026-12-06)

**The question** (G5, WP-D1b of [spaces-and-audiences-reform](spaces-and-audiences-reform.md)): the campus and
formation admin would turn `SPACE_FORMATIONS` / `SPACE_CAMPUSES` and the CHECK constraints of migrations 071 and
078 into rows. A space is a formation x campus, so a formation attached to two campuses needs an answer before any
schema change: one space per campus with a BDE each (today's model), or one shared space. The first keeps the
model and costs rows; the second changes who validates and who is in an audience. The owner rated the whole admin
*"peu utile mais on sait jamais"*; nothing is built, and the schema change is a held migration.
Abandoned on 2026-12-13, REVERSED on 2026-12-24: the admin is built ([decisions](decisions/2026-12-24/campuses-and-formations-are-data.md)).

**DECIDED (owner, 2026-12-06): one space per campus, with a BDE each - today's model, no schema change for it.**
The admin, when built, adds rows to the lists; it does not change what a space is.

## Is a community's own moderation journaled? - DECIDED (owner, 2026-12-06)

**The question** (the lead, building the moderation journal, decision 13): a community's own
moderators clear a member's nickname or remove a message inside their community; decision 9 says each
place regulates itself, and the journal's "place" is an association, a BDE or an institution, never a
community. Today those acts are NOT journaled; the platform admin's clear of a reported nickname is.
Journaling them would need a fourth peer set (the community's moderators) and a place kind the table
does not have. Not reversible cheaply once rows exist, so it waits for the owner: should a community's
own moderation leave a trace its co-moderators read?

**DECIDED (owner, 2026-12-06): YES, a journal per community that its co-moderators read** (decision 13 of
[moderation-authority](moderation-authority.md#the-journal-and-the-notice)). Read by its current moderators, kept 90 days.
BUILT 2026-12-27: [the community moderation journal](community-moderation-journal.md).

## May a call be answered without the app lock? (RESOLVED 2026-12-05, principle 1)

Answered by the owner the day it was parked: yes, always, the messages staying behind the keypad, and
the phone's own unlock still required (option B, not B')
([decision 12](decisions/owner-decisions-of-2026-12-05.md); how it is built:
[calls](frontend/modules/calls-answer-without-app-lock.md#why-the-lock-is-not-cryptographic-on-a-phone)).

## DECIDED 2026-12-05 (the owner: "Peu importe") - a live's segments go to the object store when media-service runs two replicas

Slice 4 of [moving media-service's state to Postgres](services/media-state-postgres.md#moving-the-state-to-postgres-owner-2026-12-05):
the object store under a `live/` prefix the object backup excludes, the recommended option taken
under the standing rule for a reversible design question, which keeps D2 (replays never backed up).
Recorded in [the decisions of 2026-12-05](decisions/owner-decisions-of-2026-12-05.md), item 11.

## What does the school's mail server accept from one address, and one account? (parked 2026-12-05)

**The facts** ([lot 4c](mail-client-transport.md#spread-over-the-round-what-one-address-costs-the-schools-mail-server)):
the iPhone's periodic mail check dials the school's mail server (Partage) itself, over the app's
native socket, with no Canari relay in between. Most subscribers share ONE address, the campus NAT.
In the worst case (every wake a cold launch), a ten-second slot sends it N/30 TLS handshakes and N/60
password sign-ins from that address, and one iPhone signs in up to six times an hour. Its limits per
address and per account are not documented, and Canari never configures it or probes it by testing
(lot 5 refused, "On ne modifie pas Partage, jamais").

**What is decided meanwhile** (the lead, 2026-12-05, reversible): sixty ten-second slots per round,
the gentlest spread the ten-minute round allows; a refusal is logged by the check and never retried
by it. **What would settle it**: the server's own answers in the first days after the release
(refused sign-ins, closed connections, `account.MAINTENANCE`-like faults on the checks, read from the
devices' logs and the bench iPhone), or the school's IT department naming its limits. Until then:
how many subscribers behind one address, and how many sign-ins per account per day, does the school's
server tolerate before it throttles or locks?

### Is the MLS epoch a complete discriminator for a call's media key?

*Raised 2026-12-12, in the review of [calls](frontend/modules/calls.md) "the call key follows the group epoch".*
A group call's media key is the exporter secret at ONE epoch and its id is the epoch's low 16 bits;
the key watch rolls the keys when the export's epoch differs from the held one, and decides on
nothing else. That is complete if two secrets never share an epoch number for one group on the
devices of a call. It is an ASSUMPTION for one case: a device that merged a commit the server never
stored, then rejoined at the same epoch NUMBER with another secret, would keep the old key id and
the watch would not roll. Comparing bytes and replacing in place under the same id was tried and
reverted (it defeats the worker's stale-receive-key guard), so a fix would have to give the rejoin a
new key id, not replace under the old one. **To answer**: can the delivery service ever accept a
second commit at an epoch it already holds, or a device keep an unstored one across a rejoin? If
not, delete this entry; if so, it becomes a backlog entry.

### Broadcasting a PHONE's screen in a live (owner, 2026-11-14; no entry)

Neither phone engine exposes `getDisplayMedia`, so it is native work (Android `MediaProjection` behind a foreground service, iOS ReplayKit upload extension, both changing the store review); first a design note weighing that against the use, see [live](frontend/modules/live.md#scenes-on-a-desktop-live-owner-2026-11-14).

### FINDING - the 84-day key-package expiry is safe by measurement, not by construction

The client prunes a bundle at its `not_after` (84 days). A queued Welcome lives `RETENTION_WINDOW_MS` (90 days) and a bundle can be claimed on any day of its life, so a bundle claimed on day 80 can have its Welcome queued until day 170 while the private half is gone at day 84. The shipped horizon holds because the Welcome window was MEASURED at 46 days at worst on production (2026-09-12, [key-package-pool](protocols/key-package-pool.md)), not because anything bounds it. Recorded as a finding, not as work: a bound would be a server TTL on queued Welcomes under the bundle life, which drops a Welcome a device was owed (principe 2).

## Should a named reader see the chat of a grant-only live? (lead decision, 2026-12-23, reversible)

The owner's one rule of 2026-12-23 ("une regle pour tous") is about POSTS: a link opens a post with every right, so the read grants' switch "voit les commentaires" was retired. A LIVE has no link door and no "Entre etudiants" option, and for an association's live the read grant is the only door of a named reader. The lead decided, under the owner's standing delegation, to KEEP the live chat withheld from such a viewer, FIXED and with no switch (`liveChatWithheldFromViewerSql`: a grant, not a platform admin, visible with grants and not without): they watch the video and send floating reactions, never read, write or report a line. It is reversible in one predicate. **To answer (owner)**: should a grant-only viewer read and write the chat of such a live, like a student of its audience? If yes, delete `liveChatWithheldFromViewerSql` and its four consumers (`LivesService.assertMayWatch`, `mayChat`, `replayChat`, `ModerationService.reportableLive`) and the client's withheld branch; if no, delete this entry. See [the decision](decisions/2026-12-23/posts-open-by-link.md).

## DECISION OWED - drop `lydia_enrolled_businesses."enrolledAt"` or keep it as an audit stamp (2026-12-31)

Found by `bun tools/migration-baseline/churn.mjs`: filled by `DEFAULT now()` in social migration `168`, never read by any code (`lydia-contract-flux.ts` does not name it). It is write-only, and probably an intentional audit stamp of when a business was enrolled. The drop is irreversible (the date of an enrolment cannot be rebuilt), so the lead does not decide it. **To answer (owner)**: drop it (a one-line held social migration) or keep it as the audit stamp, in which case the churn tool's list is amended to name it as kept and this entry is deleted. Recommended: KEEP it (it costs one timestamp per business, and a payments audit may want the date). See [backlog entry](backlog.d/held-migrations-and-dead-schema.md).

## DECISION OWED - the users' notepad columns: one production row still holds a notepad (2026-12-31)

`users.notes`, `notesCiphertext` and `notesKey` were emptied by each account's own move to "Mes notes" (`1.8.2`). The production count read on 2026-12-31 is exactly 1 row still holding a notepad (an account that has not signed in on `1.8.2` or later). Dropping the columns destroys that notepad (charter principle 2: the essential is never lost), so the lead does not decide it. **To answer (owner)**: the rule for accounts that never come back. Options: (a) keep the columns until that account moves or is erased, then drop them (recommended: nothing is lost, and the single row is a matter of a release or two); (b) migrate the remaining notepad server-side into "Mes notes" is impossible for the encrypted form (the server holds no key), so for it only an export-then-drop remains; (c) drop now and accept the loss of that one notepad. Then the held core-service migration drops the three columns, and the notepad routes, `users/notepad.ts` and the [legacy-compatibility](legacy-compatibility.md) entry go with it. See [backlog entry](backlog.d/held-migrations-and-dead-schema.md).

## DECISION OWED - `READING_CEILING` = 6 blocks four finished pull requests (parked 2026-12-31, the owner's gate, the lead does not change it)

`tools/backlog-plan/plan.mjs` refuses a seventh reading, and the backlog holds six. Four finished pull requests wait
behind that ceiling, each carrying a reading: the iOS share sheet and theme (#5595), the iOS push hand-off (#5597), TinyASR as the
NATIVE engine (#5599), and group calls through CallKit (a branch, no pull request yet). Three of the four are iPhone readings, and the bench iPhone has not been
detected over USB since 2026-12-24 (the existing readings carry a `deferred: ... hardware-absent` line for that reason);
the fourth is a Mi 9T reading that can only be taken once its code ships, and the code cannot ship because its reading
would be the seventh. So the ceiling, built to stop a count growing in silence, now stops finished work on readings that
no one can take this week.

Options, recommended first:

1. **Count a `deferred: hardware-absent` reading separately from the ceiling** (recommended): the ceiling then measures
   the readings the lead CAN take, which is what it was written to keep small; the hardware-absent ones stay listed, dated
   and dropped by their own deadline. One line in `plan.mjs` and its test, the owner's file.
2. **Allow a reading whose build has not shipped yet**: the reading enters the count when its code ships, not when its pull
   request opens. Frees the Mi 9T case only.
3. **Keep the ceiling as is**: the four wait until readings are taken or dropped; the cost is four finished branches
   ageing, each conflicting with `main` in turn.

Charter principle 7 (simplicity) favours option 1: one rule, one exception, named by its own kind.
