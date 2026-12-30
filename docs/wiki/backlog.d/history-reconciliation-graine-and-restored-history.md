## P2 - History reconciliation, Graine repair and restored history

target: 1.12.6

### History withheld from a member device that let itself in (built 2026-10-27): what is still owed

Background: [the trade-off](../protocols/mls-availability-no-holder.md#the-security-trade-off-honestly),
[mls-protocol](../protocols/mls-protocol.md#a-device-of-a-member-is-added-never-asked-about-2026-10-31).
Owner, 2026-11-19: a seal is lifted ONLY once seals are counted and honest users are shown to reach them
([decisions](../decisions/owner-decisions-of-2026-11-19.md)); the user guide does not mention seals.

- The hourly stranded report cannot tell a further device waiting for a member's device to come online from
  a stranded one (both are a `pending` seat with no Welcome, no add in flight, no admission). Record the
  `further_device` fact the device already knows (e.g. on the `welcome_request`, per seat) so the count can
  be read as defects again.
- A seal is for good and an honest user can reach one (native device-event queue of 512 overflowing while the
  app stays closed; an ordinary sign-out or account switch can seal too). Owed: a weekly count of the seal
  ERROR lines by cause. Design option NOT built: lift once every leaf added at or after the overflow epoch
  has left the tree or been vouched for.
- An honest device flagged during the rollout withholds the devices of people it later adds, until another
  member's Add lifts it (no tap lifts one since 2026-10-31).
- The native background engine and the Android background welcome keep no record of withheld devices
  (`added_by_unvouched` is set by the app alone): a notice is lost, never a message.
- Past the departed bound (`MAX_RECORDED_DEPARTURES`, 8192 per device) a conversation is sealed and the
  notice of a withheld device that returns is lost; history stays closed.

### P2 - the history digest differs while the stores are identical, and 162 history requests arrive in two minutes

Owner web log `1.8.3`: `[HISTORY_STATE] Keys differ for <group> - asked <device> to describe`
(`groupActions.ts:2051`) 96 times, 62 of them ending `[HISTORY_REQ] ... 0 to send, 0 to pull (identical
stores)`; and 162 `history_request` frames in two minutes. A state key that differs for identical stores is
a digest over something the diff does not compare, and each costs a describe round trip.

**Built 2026-12-29:** both sides log the inputs of their key (counts) on the exchange, and the mutation-state
hypothesis is written up ([history-reconciliation](../protocols/history-reconciliation.md#a-keys-differ-line-now-carries-the-inputs-of-both-keys-2026-12-29)).
**Owed:** the dev reading of an idle account naming the differing count; then the owner's choice, recommended
the diff carrying mutation state (narrowing the key would stop repairing deletions). The 162-frame burst is
unexplained.

Waiting for that dev log, so not decided: the key-versus-diff choice above, and the join epoch kept in the group state
(`messaging.rs:339`, WARN to INFO for a frame older than the joiner's own Welcome; native and WASM, with Rust tests).

### P2 - inbound drains and checkpoints stall while the web tab is hidden, and notifications come late

Owner web log `1.8.3` (Firefox): drains of a HIDDEN leading tab took 50-100 s, checkpoints 27-116 s, the
notifications those drains raise came 23-50 s late, and `[ROWS_OWED] A decrypt waits for 1 checkpoint(s)`
appeared 5 times. The STUCK alarm no longer counts hidden time (`visibleClock.ts`), which removed a false
line but did not make hidden work faster.

**Owed:** name the awaits a hidden tab throttles (a `setTimeout` yield, the encrypt worker round trip, an
IndexedDB transaction; the drain summary carries its time, a STUCK line carries `(+Ns hidden)`), then take
them off the hidden path. A notification is the essential (charter principle 2) and must not wait for a
checkpoint.

### P2 - A new device's restore is paced by one member device adding it group by group

Measured 2026-11-24 (new web device, 153 conversations): the Adds are the critical path (~75 s, one commit
per hold of the answering device's MLS mutex), 360 whole-state checkpoints cost ~30 s, 266
`GET /api/users/batch` and 190 `avatar-presence` calls in 2 min 20 s.

Built: lever (1), the Adds share holds (`commitBatch.ts`, at most 16 groups per hold,
[mls-protocol](../protocols/mls-protocol.md#adds-waiting-for-the-mutex-share-one-hold-2026-11-29)); and the
instruments for (2) and (3): the `[COMMIT] ... accepted ... shared by a batch of K commits` lines, the
checkpoint line's `Asked by:` clause (`mlsStatePersister.ts`), `[USER] profile batch: N id(s), R asked again`
(`stores/user.ts`). Not touched: (2) one checkpoint per drained burst (sound only with the Welcome-ack hold
`DrainAckHold` and the replay markers `withMlsBulkIngest` argued again), (3) profile lookups coalesced across
the restore (a window bound to the restore, or a longer-lived answer: the `R` clause decides).

**The reading that closes it** (the lead's, on dev): a new browser W3 on an account of 150+ conversations,
`bun logs.mjs --device W1 --raw` on the answering device. PASS: on W1 `[COMMIT] a batch of K commits shares
one hold` with K > 1 and `waited` not growing to tens of seconds; on W3 every Welcome within 30 s of sign-in,
no `epoch_mismatch` / `SEAT_CLAIM_OVERTAKEN` from the batch, every conversation readable with history;
checkpoint time under 10 % of the restore; fewer `users/batch` calls than conversations; no
`[MLS_LOCK] refused to lend` and no `left a batch with no outcome`. The test account was at the device cap
(15/15) on the first attempt: purge the abandoned mints by hand first.

### P2 - A repair ask is absorbed by another exchange: built, the reading is owed

Built 2026-12-27: the coalescing window is keyed by what this device lacks (an ask for an unreadable frame
is not covered by a plain ask's window), [history-reconciliation](../protocols/history-reconciliation.md#the-coalescing-window-is-keyed-by-what-this-device-lacks-built-2026-12-27).
**Owed:** a harness `HEAL-repair` batch of ten on the pre-release: ten of ten HEALED, and where the first
election missed the holder the asker logs `holds nothing ... electing another` then `a repair landed`. A run
ending on `every reachable member (n) holds nothing` while the holder is online is a FAIL.

### P2 - a missing seed minted by our own other device: the presence waiter is still owed

Built 2026-12-27: ourselves are elected only when presence names a device of ours (`ownDeviceReachable`,
[channel-encryption 4.5](../protocols/channel-encryption.md#45-a-missing-seed-is-requested-and-said-out-loud)),
with the test in `repair.test.ts`. **Still owed:** a presence waiter that wakes on OUR OTHER device coming
back (`whenAnyComesOnline` keys on user ids and our own user is always online through this device, so it
needs per-device presence); until then the row waits for the next start.

### P2 - Graine rotates on every key-group epoch, so a growing community mints a seed per message (measured 2026-10-21)

Production measure 2026-10-21: 845 sessions for 1 698 messages, 458 seeds in the largest community's first
8 days. Merged: rotate on a REMOVAL or a NEW USER only (#2263, `graineOutboundVerdict`,
[graine-removal-tracker](../protocols/graine-removal-tracker.md)); the bundle bounded in bytes and paged
(#2255); a key-group frame stored once per group (#2260, migration 034).

Owed:
- the rig rows and the production ratio named on the graine-removal-tracker page, and one read-only pass
  proving every stored external commit's path leaf names its committer (the server now refuses one that does
  not);
- one rig run of a paged history answer ([channel-encryption §4.4](../protocols/channel-encryption.md#44-joining-and-what-a-share-link-is-worth));
- turn the shared-payload writer on: `QUEUED_PAYLOAD_SHARED_WRITES` is still `false` in every compose file
  (`infrastructure/docker-compose.prod.yml:296`), a pull request flipping it in a later release, then one
  re-measure of the queue's bytes ([chat-delivery](../services/chat-delivery.md#a-key-group-frame-is-stored-once-migration-034-2026-10-22)).

### P3 - Device-local rows written as `system` are relayed into other members' timelines

Rows only THIS device should hold are written with the `system` sender and a random id - the outbox's
edge-blocked and send-failure lines (`outbox.ts`), the eviction notice (`eviction.ts`) - so they enter this
device's digest, the diff pushes them to every peer lacking them, and they land in other members' timelines
marked unverified. The device-notice contact line (`writeContactLines`, `deviceNotices.svelte.ts`, a
deterministic `contactLineId`) is the same class: its owner never writes it, so the diff can push it to the
owner's other devices. The rule wanted is a property of the row ("device-local": never described, never
relayed, kept out of digest, diff and bundle) carried at the write, not guessed from the sender. Still real
(no such property exists; re-read 2026-12-11); the field relay count is unmeasured. Test: a device-local row
is absent from the digest and from a bundle.

### P3 - what the 1.4.1 dev campaign left unexplained or noisy

- **A past-epoch frame older than the joiner's own Welcome is logged at WARN as an unreadable loss**
  (`frontend/mls-core/src/messaging.rs:339`, `log::warn!`). The frame predates the membership, so under the
  no-past-for-new-members decision it is not a loss: log at INFO with its reason, once, when the frame epoch
  is below the epoch this member joined at. Needs the join epoch kept in the group state (native and WASM,
  with Rust tests).
- **Restored notices carry no proof and no mark** (`[AUTHORSHIP] ... carry no author proof`): every one is a
  `sender 'system'` row. Device-local rows are the entry above; shared notices a new device legitimately
  restores (member added/removed, rename, picture, Join cards, `channel_invitation`) need the event frame's
  verified authorship stored on the row and a notice verdict in `restoredAuthorship.ts` that verifies the
  signed system frame and redraws the text locally (`visibleNoticeContent`). Decide whether the unverified
  mark shows on system rows (`ChatMessageGroups.svelte`). Do not lower the log level; split the count into
  notices and messages.
- **The rig's own probe lines** (JOIN_*, WELCOME_REQ, DISCOVERY, 409/400/403 probes, DEVICE_KEY, refresh
  lines of a minted device) are not declared as expected by the ADM and DEV rows: one harness allowlist PR.
