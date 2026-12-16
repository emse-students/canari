## P2 - History reconciliation, Graine repair and restored history

target: 1.11.1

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

### The MLS guide link in Settings

Owed: a "Comprendre le chiffrement" link in Settings ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).
No in-app page exists (only [chiffrement-et-historique](../../user-guide/chiffrement-et-historique.md), French);
render it in French and English through Paraglide, following `settings/principes`.

### P2 - the history digest differs while the stores are identical, and 162 history requests arrive in two minutes

Owner web log `1.8.3`: `[HISTORY_STATE] Keys differ for <group> - asked <device> to describe`
(`groupActions.ts:1947`) 96 times, 62 of them ending `[HISTORY_REQ] ... 0 to send, 0 to pull (identical
stores)`; and 162 `history_request` frames in two minutes. A state key that differs for identical stores is
a digest over something the diff does not compare, and each costs a describe round trip.

**Owed:** log one pair of keys with their inputs to name the differing input, make the key a function of
exactly what the diff compares, say what drove the burst. See
[history-reconciliation](../protocols/history-reconciliation.md). Check: the `Keys differ` line is not
followed by an identical-stores result in a dev log of an idle account.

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

### P2 - A repair ask is absorbed by another device's exchange, and the walk never reaches the holder (reading of 2026-11-17; built as "the repair walks to the member that holds the messages")

Built: an ask raised by a frame this device cannot read carries `incomplete: true`; a member holding nothing
the asker lacks answers `history_cannot_repair` and is excluded until a repair lands
([history-reconciliation](../protocols/history-reconciliation.md#the-fix-the-walk-advances-on-an-answer-built-2026-11-17)).

**Still wrong** (read FAIL on `1.7.0-alpha.10`, 4 runs, none HEALED): `recentlyAsked(groupId, now)`
(`historyReconcile.ts:692`, used at `:891`) is keyed by the group alone, so an exchange about ANOTHER
device's gap (the same account's other device asking at the same moment) answers "have I already asked" and
every later lost frame logs `was asked 30s ago at most - not asking again` while the holder is never asked.
**Fix:** key the "already asked" state by what THIS device lacks. **Check:** a unit test in
`historyReconcile.test.ts` (an exchange for another device's gap does not coalesce this device's ask), then a
harness `HEAL-repair` batch of ten on the pre-release: ten of ten HEALED, and where the first election missed
the holder the asker logs `holds nothing ... electing another` then `a repair landed`. A run ending on `every
reachable member (n) holds nothing` while the holder is online is a FAIL.

### P2 - a missing seed minted by our own other device is asked of it whether or not it is online

`resolveAnswerer` (`frontend/src/lib/utils/graine/repair.ts`) elects the session's sender first; for
ourselves "reachable" is `ownDevicesOnTheGroup` (`:861`, the server's delivery rows: a device of ours JOINED,
never that it is online), whereas for other members it is presence. With the other device closed, the phone
elects itself, names no device, sends a request nobody receives, marks the session `asked`, and never falls
back to the other members (who hold the same seed) nor parks on presence. The row stays unreadable until the
next start finds that device online.

**Fix:** ourselves reachable only when `answering` names a device of ours; a presence waiter that wakes on OUR
OTHER device coming back (`whenAnyComesOnline` keys on user ids, and our own user is always "online" through
this device). **Test** in `repair.test.ts`: own other device on the group but offline, a second member online:
the request goes to that member, not to us. See
[channel-encryption 4.5](../protocols/channel-encryption.md#45-a-missing-seed-is-requested-and-said-out-loud).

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
  (`infrastructure/docker-compose.prod.yml:293`), a pull request flipping it in a later release, then one
  re-measure of the queue's bytes ([chat-delivery](../services/chat-delivery.md#a-key-group-frame-is-stored-once-migration-034-2026-10-22)).

### P3 - an unsigned restored message is only marked, and a history bundle has no byte cap per chunk

- **The floor:** unsigned messages are only MARKED. No admitted client sends one any more, so refusing them
  waits only on the oldest unsigned message a device may still hold (native retention 5 years, owner
  2026-11-11, [history-reconciliation](../protocols/history-reconciliation.md#two-boundaries-not-one)).
- **A history bundle has no byte cap per chunk, only a message count**, and each message now carries body and
  proof beside its content (about 2.5x). A byte cap is owed before bundles of long messages are common.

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
