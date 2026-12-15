## P2 - History reconciliation, Graine repair and restored history

target: 1.11.0

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### History withheld from a member device that let itself in (built 2026-10-27): what is still owed


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

**Owner, 2026-11-19:** the lift of a seal is built ONLY once the seals are counted and honest users are
shown to reach them (the weekly rate below); the user guide does not mention seals (*"trop technique"*) ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

The device ask of the 2026-10-27 interim is DELETED (owner, 2026-10-31: the gate is on the user,
never the device - [the decision](../protocols/mls-protocol.md#a-device-of-a-member-is-added-never-asked-about-2026-10-31)).
What stays from it, NARROWED on 2026-11-01 (review of #2832): a further device of a member asks
first and lets itself in when no member device can answer (D1, held shut on the server until
`minClientVersion` carries D2/D3), and is then an ordinary added device. Only a KNOWN device id
entering by its own commit under a key other than the one known for it is still said, reported and
withheld history until a member's Add of it
([the trade-off](../protocols/mls-availability-no-holder.md#the-security-trade-off-honestly),
[mls-protocol](../protocols/mls-protocol.md#a-device-of-a-member-is-added-never-asked-about-2026-10-31)).
Owed:

- **the hourly stranded report cannot tell a further device waiting for a member's device to come
  online from a stranded one**: both are a `pending` seat with no Welcome, no add in flight and no
  admission. The device knows which it is (its join answers `further_device`); the report needs that
  fact on the seat - e.g. the `welcome_request` the waiting device sends, recorded per seat - before
  its count can be read as defects again;
- **who can still be flagged honestly**: a device on a client older than the tree-based door still
  joins by itself beside its user's other devices, and is flagged wherever it was never in the group
  - the rollout's cost, until `minClientVersion` carries the door. The departure record's cap
  (`MAX_RECORDED_DEPARTURES`, 8192 per device, oldest evicted) and an observer that joined after a
  device left only widen what reads as `firstInGroup`, so they matter for those older clients alone;
- **an honest device flagged during the rollout** that then adds a new person makes that person's
  device withheld too, by this member, until another member's Add lifts it - and since 2026-10-31 no
  tap lifts a withheld device any more;
- the native background engine keeps no record of withheld devices, so it never marks a device added
  by one (`added_by_unvouched` is set by the app alone); history is answered only by the app, so
  this costs a notice, not a message;
- **a seal is for good, and an honest user can reach one**: a conversation is sealed (no history
  answered there by this member) when the native queue of device events overflowed for it. The
  queue holds 512 events and is emptied only by the app, so a phone whose background engine merges
  for a long time while the app stays closed, in busy communities, can pass it. No path unseals.
  Owed: the seals counted (each is an ERROR line naming its cause; a report of their rate per week);
  and, as a design option NOT built, a lift once every leaf added at or after the overflow's epoch
  has left the tree or been vouched for. **An ordinary sign-out or account switch can seal too**:
  device events taken from an account's state while it is being unbound seal their conversations in
  that account's record, for good, by the same rule - the option above would lift those as well;
- **two tabs of one account merge their records and err towards withholding**: a tab that loaded
  before another tab lifted a device can write that device back - a cost in availability only, never
  an answer to a device that should not have one;
- **the departed bound costs detection**: past it, a conversation is sealed and the records of its
  departed withheld devices dropped, so one of them that later comes back by itself is no longer
  known as withheld there - what it then adds gets no line. History stays closed (the seal); only
  the notice is lost;
- the Android background welcome adds a member's device since 2026-10-31 and keeps no record of
  withheld devices, so a device added from a push by a member's phone is never marked as added by
  an unvouched one; the app reads the commit when it next opens.

### The MLS guide link in Settings, and one MLS client in a SharedWorker


The owner's read of the guide is dropped (owner-hand readings are considered passed, 2026-12-07, see
[the closures](../decisions/2026-12-13/backlog-closures-of-2026-12-13.md)). Two items remain:

- **Owed: the link** "Comprendre le chiffrement" in Settings
  ([decisions](../decisions/owner-decisions-of-2026-11-19.md)). Not small: no in-app page for the guide
  exists, only [chiffrement-et-historique](../../user-guide/chiffrement-et-historique.md) (173 lines of
  French); the page must be rendered in French and English through Paraglide, following the pattern of
  `settings/principes`.
- **One MLS client in a SharedWorker** - decided 2026-08-17: [mls-wasm](../frontend/mls-wasm.md#one-mls-client-in-a-sharedworker---decided-2026-08-17-not-scheduled).

### P2 - the history digest differs while the stores are identical, and 162 history requests arrive in two minutes (owner web log `1.8.3`, 2026-11-27/28)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3`: `[HISTORY_STATE] Keys differ for <group> - asked <device> to describe`
appears 96 times, and the exchange it opens ends `[HISTORY_REQ] ... 0 to send, 0 to pull (identical
stores)` 62 times (the first at 2026-11-27 08:28:57, group `59a2d4dc`, with the account's own Tauri
device). Two stores holding the same rows must have the same key. A key that differs for identical
stores is a digest computed over something the diff does not compare (a field, a window bound, an
order), and each one costs a full describe round trip. In the same log, 162 `history_request` frames
arrived in two minutes (2026-11-28 10:05-10:06: 64, then 98).

**Owed:** name the input of the state key that differs while the diff finds nothing (one pair of keys
logged with their inputs settles it), make the key a function of exactly what the diff compares, and
say what drove the 162-frame burst. See
[history-reconciliation](../protocols/history-reconciliation.md).

### P2 - inbound drains and checkpoints stall while the web tab is hidden, and notifications come late (owner web log `1.8.3`, 2026-11-27/28)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

In the owner's web log `1.8.3` (Firefox), the inbound drains of a HIDDEN leading tab took 50-100 s
(`[QUEUE] Drain complete: ... in 49902 / 51245 / 65934 / 81719 / 101249 ms`) and its encrypted
checkpoints 27-116 s (`Encrypted state checkpoint persisted. (26946 / 51951 / 85471 / 87503 /
116186 ms)`). The notifications those drains raise came 23-50 s after the frame, and
`[ROWS_OWED] A decrypt waits for 1 checkpoint(s) to take their export first` appears 5 times: a
decrypt queued behind one of those checkpoints.

**What was fixed beside it, and what was not.** The `[QUEUE] STUCK` alarm no longer counts hidden
time (`mlsPerGroupScheduler.ts`, `guarded`, on `utils/visibleClock.ts`), so a hidden tab no longer
accuses a phase of being stuck for the time it was away. That removed a false E line. It did not make
hidden work any faster, and that is this entry.

**Owed:** name the awaits a hidden tab throttles (a `setTimeout` yield, the encrypt worker's round
trip, an IndexedDB transaction). The drain's summary already carries its time, and a STUCK line now
carries `(+Ns hidden)`. Then take those awaits off the hidden path. A notification is the essential
(charter principle 2) and must not wait for a checkpoint. Related, older:
the STUCK line of the 2026-11-28 web log, now counted on screen (`startVisibleStopwatch`).

### P2 - A new device's restore is paced by one member device adding it group by group


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-11-29: lever (1) built - the answerer's Adds share holds ([below](#built-2026-11-29---lever-1-the-adds-share-holds-of-the-mls-mutex)); the entry stays open for the reading, in 1.8.5. 2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped. 2026-11-26: moved to 1.8.3 - the instruments below are built, the levers wait on the log they produce._

**Measured 2026-11-24** (a new web device, prod `1.7.3`, 153 conversations, log of 13:44:11 to
13:46:34 local): history was still arriving when the log was exported.

- **The critical path is the Adds.** The device asked a member's Add for 153 groups within 44 s
  (13:44:21 to 13:45:05, `[READD] ... sendWelcomeRequest`), and the Welcomes came back at a steady
  ~2 per second until 13:46:06 (151 Welcomes; median 23.7 s, max 87.8 s from ask to Welcome). Every
  Add is a commit plus a Welcome built by the ONE online device of the account, one group at a time,
  and each conversation's history is asked only once its Welcome is processed. That alone is ~75 s.
- **The receiver is not the bottleneck, but it is not free.** 381 `history_bundle` frames, 5,082
  messages: 27.7 s of handler time in all (median 41 ms, p90 191 ms, max 1.0 s per frame). 360
  encrypted state checkpoints totalling 29.9 s - about 3 s in every 10 s of the restore - each one
  rewriting the WHOLE state, which grew from 0.12 MB to 5.4 MB (153 trees), so the cost per
  checkpoint grows as the restore goes on.
- **Chatter around it:** 266 `GET /api/users/batch` and 190 `GET /api/users/avatar-presence` in
  2 min 20 s.

**What to build, in order of gain.** (1) The answering device batches the Adds of one new device: one
pass committing into every group the device asks for, instead of one welcome request per group at a
60 s cadence - measured against this log's 75 s. (2) One checkpoint per drained burst rather than per
drain during a restore (the state is O(groups), and writing it per Welcome is O(groups^2) over a
restore). (3) The profile lookups coalesced across the restore.

**Read 2026-11-25, nothing built - each lever needs the dev measurement first** (a worker's pass,
from the code, not from a log):

- (2) is not a cadence knob. The persister already coalesces (one checkpoint in flight, ONE queued
  and shared by every caller, `mlsStatePersister.ts`), so 360 checkpoints means the Welcomes arrive
  slower than one checkpoint lasts. Each applied Welcome asks `persistNow` and its ack is WITHHELD
  until a covering checkpoint lands (`DrainAckHold`), and each conversation's history replay
  commits its markers only after a checkpoint (`withMlsBulkIngest`). Deferring checkpoints "while
  Welcomes are owed" therefore delays every Welcome's ack and every replay's markers; it is sound
  only with that ordering argued again, and its gain is unknown until the log separates the Welcome
  checkpoints from the replay ones.
- (3) has two possible causes the 2026-11-24 log does not separate: the profile coalescer's window
  is ONE event-loop turn (`stores/user.ts`, `enqueueProfileFetch`) and its cache lives 30 s, so 266
  calls over a 140 s restore are either one-turn windows of one or two ids (tiles mounting as each
  Welcome lands) or the same ids re-asked after the TTL. The first wants a window bound to the
  restore's own lifecycle, the second a longer-lived answer; the dev log's ids per call decide.
- (1) changes the answering device's Add lane (`serveWelcomeRequest`, one group at a time) and the
  KeyPackage claims of the new device - the riskiest of the three, and the largest gain.

**The reading that closes it:** the same restore (a new browser on an account of 150+ conversations)
on dev, logged: Welcomes for all groups within 30 s of sign-in, checkpoint time under 10 % of the
restore, and fewer `users/batch` calls than conversations.

**Built 2026-11-26 - the three lines that decide the three levers** (nothing changes behaviour; each
line is what the dev log was missing):

- **(1) The answering device's Adds.** Every accepted commit now writes
  `[COMMIT] <group>... accepted at epoch N - waited W ms for the MLS mutex, held H ms (checkpoint C ms,
  request R ms, A attempts)` (`commitHoldTiming.ts`, wired in `BaseMlsService.runCommitTransaction`).
  **What the code already says, read 2026-11-26:** each Add runs ALONE under the global MLS mutex -
  the stage, a checkpoint of the device's WHOLE state before the first request
  (`checkpointStageBeforeSend`, O(groups)), the request (the mutex is lent only to other groups'
  FRAMES, never to another commit - [mls-protocol](../protocols/mls-protocol.md#a-commit-waiting-on-the-network-lends-the-mls-lock-to-other-groups-frames)),
  the merge. So 153 asks are 153 holds in a row, and ~2 Welcomes a second is one hold of ~0.5 s.
  The line splits that hold: W growing down the restore is the queue, C the part that grows with the
  number of groups, R the network. **The lever it points at** is ONE transaction for the Adds of one
  device into K groups: K stages, ONE checkpoint covering every stage before any request leaves, the K
  requests, K merges - each group keeping its own settle, unknown and rebuild semantics exactly as
  one commit has them today, and a group refused or unknown leaving the others untouched. That
  changes the "one commit per hold" invariant of the mutex, so it is built only once C (and not R)
  is shown to dominate H, and it is reviewed adversarially as an MLS-core change.
- **(2) The checkpoints.** The checkpoint line now names who asked for it:
  `[MLS] Encrypted state checkpoint persisted. (83 ms) Asked by: applied x3, replay x1.` - `applied`
  is `persistNow` (a Welcome or commit applied), `replay` a history replay or restore window closing,
  `drain` a live drain closing, `flush` an explicit flush (`mlsStatePersister.ts`). The Welcome
  checkpoints and the replay ones are separated by reading that clause over the restore.
- **(3) The profile lookups.** Each `GET /api/users/batch` writes
  `[USER] profile batch: N id(s), R asked again after the cache expired` (`stores/user.ts`): N of 1-2
  with R = 0 is the one-turn window (the fix is a window bound to the restore), R close to N is the
  30 s TTL (the fix is a longer-lived answer).

**The dev measurement was attempted the same day and did not run:** the owner test account on dev is at
the per-user device cap (15/15), and the rig's purge (`purge-devices.mjs`) stopped on the scratch
profile's locked security card. Purge the abandoned mints by hand on that profile first, then
`bun newdevice.mjs --device W3 --keep-open` with a watcher on W1 (`bun logs.mjs --device W1 --raw`;
W1 has several tabs open, so close the extra ones first or the watcher refuses).


#### Built 2026-11-29 - lever (1): the Adds share holds of the MLS mutex

**The cause, read from the code.** Groups do not compete: each has its own epoch, gate and add lock.
What paced the 153 Adds was the answering device's global MLS mutex, held by each Add alone - stage,
a checkpoint of the whole state, the round trip, the merge - so the restore's critical path was
the sum of 153 holds.

**Why it was built before the dev log, against the gate written on 2026-11-26** ("only once C, and
not R, is shown to dominate H"). That gate was written for a batch whose K requests went one after
another, where only C was saved. The batch built sends its K FIRST REQUESTS TOGETHER, so it removes
K-1 checkpoints AND K-1 round trips from the critical path whichever of the two dominates - the log
still decides how much, no longer whether. Reversible (no wire, schema or state change; the flag is
`batchable` on two call sites), so taken as the recommended option.

**What was decided, and where it is written** ([mls-protocol](../protocols/mls-protocol.md#adds-waiting-for-the-mutex-share-one-hold-2026-11-29)):

- **Who adds** is unchanged: the server still elects one online member per `welcome_request`. The
  answer is parallelism INSIDE that device, not across devices: spreading the asks across members
  helps only where several are online, and a new device's restore usually has one (the account's
  other device).
- **What a batch is**: the batchable commits that waited for the mutex, read at the grant, at most
  16 groups, never two of one group (`commitBatch.ts`). No window, no timer: a lone Add is a batch
  of one granted at once.
- **Conflict rules**: one commit per group per hold, so no two commits of a batch meet on an epoch;
  each member's answer is read by the lone commit's own code; one checkpoint covers every stage
  before any request; a seat-claim rebuild is the member's attempt 2 inside the same hold, as a lone commit's; each
  member's send barrier falls as soon as that member is resolved.
- **Only one-device Adds are batchable** (`addMember`, `replaceMember`): both answers to a
  `welcome_request` and the pending-invitation sweep's one-device Add. Every other commit is
  unchanged.

**Expected, to be read:** 153 Adds become ~10 holds of (16 stages + 1 checkpoint + 1 parallel round
trip + 16 merges); the 2026-11-24 log's ~75 s of Adds should fall under the 30 s the closing reading
asks for. The `[COMMIT] ... accepted` lines now end `shared by a batch of K commits`, and a batch
says `[COMMIT] a batch of K commits shares one hold of the MLS mutex: ...` when it starts.

**Levers (2) and (3) are not touched** and still wait on the dev log's askers clause and
`[USER] profile batch` lines.

**What the two-device reading must show** (dev, a new browser W3 on an account of 150+
conversations, `bun logs.mjs --device W1 --raw` on the answering device):

- on W1, `[COMMIT] a batch of K commits shares one hold` with K > 1 during the restore, and the
  `accepted ... shared by a batch of K commits` lines - the `waited` clause no longer growing to
  tens of seconds down the restore;
- on W3, every group's Welcome within 30 s of sign-in (`[READD] ... sendWelcomeRequest` to the last
  Welcome processed), no `epoch_mismatch` or `SEAT_CLAIM_OVERTAKEN` caused by the batch, and every
  conversation readable with its history;
- no `[MLS_LOCK] refused to lend` and no `left a batch with no outcome` line anywhere.

### P2 - A repair ask is absorbed by another device's exchange, and the walk never reaches the holder (reading of 2026-11-17; built as "the repair walks to the member that holds the messages")


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

**What is built:** an ask raised by a frame this device cannot read carries `incomplete: true`; a
member that holds nothing the asker lacks answers `history_cannot_repair` instead of staying silent,
and that answer excludes it from every later ask until a repair lands
([history-reconciliation](../protocols/history-reconciliation.md#the-fix-the-walk-advances-on-an-answer-built-2026-11-17)).
Proven by unit tests only (`historyReconcile.test.ts`, `actions.historyRequest.test.ts`,
`systemMessageHandler.cannotRepair.test.ts`); the coin flip was measured on the rig, not in a test.

**The reading that closes it:** a harness `HEAL-repair` batch of ten runs on the pre-release, the
asker's trail beside the server's `[HISTORY_REQ]` lines. PASS: ten of ten HEALED, and on every run
where the first election reached a member other than the holder, the asker logs `holds nothing ...
lacks ... electing another` followed by `a repair landed`. A run ending on `every reachable member
(n) holds nothing` while the holder was online is a FAIL; if the holder itself sent
`history_cannot_repair`, the state key agreed falsely and the place to look is
`historyRangeStartFor` (the 01:07 anomaly of 2026-09-08).

**Read on `1.7.0-alpha.10`, 2026-11-17 ([readings](../device-verification.md#the-phone-readings-of-2026-11-17-170-alpha10-both-phones-and-the-rig)): FAIL, moved to `1.7.1`.** Four runs, none
HEALED: the asker (W2, `beta`) ended holding 5, 6, 7 and 7 of the 14 frames the rewound sender (W1)
sent, and no run logged the walk (`holds nothing ... electing another`, `a repair landed`). The ask
was absorbed by a concurrent exchange: `alpha`'s other device (the Mi 9T, as unable to read those
frames) asked W2 at the same moment, W2 answered it holds nothing it lacks, and then logged `was asked
30s ago at most - not asking again, that exchange is still the one that repairs this` at every later
lost frame - the holder, W1, was never asked for what W2 lacked. So "have I already asked" is
answered by an exchange that was about ANOTHER device's gap (the durable-state rule: state answers
only the question it was written for). Not a regression since `v1.6.12` (the walk is new, the
outcome is the old coin flip), hence `1.7.1` under the scope cut. The fix must key the
"already asked" state by what THIS device lacks, then the ten-run batch above closes it.

### P2 - a missing seed minted by our own other device is asked of it whether or not it is online


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Found reading an Android `1.6.10` log (2026-11-11): the phone asked the owner's own browser for the
seed of a row that browser had minted - the designed choice, `resolveAnswerer` in
`frontend/src/lib/utils/graine/repair.ts` elects the session's sender first, and the sender here is
this very user. The defect is in what "reachable" means for us: for every other member it is
presence (`online`, filtered to devices on the key group's tree), but for ourselves it is
`ownDevicesOnTheGroup` - the server's delivery rows, which say a device of ours JOINED the group,
never that it is online. So with the browser closed the phone still elects itself, names no device
("every device"), sends a transport request nobody receives, marks the session `asked` for the whole
app session, and never falls back to the other members, who all hold the same seed (it was
distributed to the whole key group), nor parks on presence (`parkUntilOnline` is reached only by a
`wait`, which never names ourselves). The row stays unreadable until the next start finds the
browser online.

It did not bite on 2026-11-11: the browser was online and named, and the seed came anyway with the
phone's own backlog ([channel-encryption 4.5](../protocols/channel-encryption.md#45-a-missing-seed-is-requested-and-said-out-loud)).
What the fix needs: ourselves reachable only when `answering` names a device of ours (as `online`
already does for the others), and a presence waiter that can wake on OUR OTHER device coming back -
`whenAnyComesOnline` keys on user ids, and our own user is always "online" through this device, so
it cannot say that today. A test in `repair.test.ts`: own other device on the group but offline, a
second member online - the request goes to that member, not to us.

### P2 - Graine rotates on every key-group epoch, so a growing community mints a seed per message (measured 2026-10-21)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Every device joining a community's key group commits, and the outbound rotation rotated on any
epoch change. Production: 845 sessions for 1 698 messages, and 458 seeds in the largest community's
first 8 days. The history bundle carries every seed, about 330 bytes each in v2, so its 8 000-seed cap
is about 2.6 MB in one MLS message. Owed, in order:
(1) rotate on a REMOVAL or a NEW USER only - MERGED (#2263): a clean run per
key group kept in the MLS state by `mls-core` and judged by `graineOutboundVerdict`
([graine-removal-tracker](../protocols/graine-removal-tracker.md)). Owed: the rig rows and the
production ratio named on that page, and one read-only pass proving every stored external commit's
path leaf names its committer (the server now refuses one that does not). A new USER still rotates
(D5, decided 2026-10-22); a new device of a present user continues, by an Add or an external
commit alike; (2) the bundle bounded in bytes and paged is MERGED (#2255), owed one rig run of a
paged history answer ([channel-encryption §4.4](../protocols/channel-encryption.md#44-joining-and-what-a-share-link-is-worth));
(3) a key-group frame stored once per group, not once per seat (31 copies per
payload, 883 MB of the 1.5 GB queue): MERGED (#2260), for the next stable (user). It
ships the READERS with migration 034 and the writer OFF (`QUEUED_PAYLOAD_SHARED_WRITES=false`).
Migration 034 is applied in production; owed: a pull
request turning the writer on (`QUEUED_PAYLOAD_SHARED_WRITES`, still false) in a later release; then one re-measure of the queue's bytes
([chat-delivery](../services/chat-delivery.md#a-key-group-frame-is-stored-once-migration-034-2026-10-22)).
Reasoning and numbers:
[dm-vs-community-encryption](../protocols/dm-vs-community-encryption.md#where-each-system-can-improve).

### P3 - an unsigned restored message is only marked, and a history bundle has no byte cap per chunk


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

Restored history carries each message's author signature, and frames carry a signed epoch fingerprint ([history-reconciliation](../protocols/history-reconciliation.md#restored-history-carries-its-authors-signature-2026-10-22), [mls-protocol](../protocols/mls-protocol.md#fork-detection-a-signed-epoch-fingerprint-in-every-application-frame-2026-10-22)).

**The rig rows were closed on 2026-11-14 without a run, on named tests.** Neither can be provoked on the rig: every client the estate admits signs (`minClientVersion` `1.6.6`), so a fresh seat holds no unsigned message to restore, and the server orders commits, so no client gesture forks an epoch. Pinned instead by `systemMessageHandler.bundleAuthorship.test.ts` (a relayed unsigned message kept and MARKED, a verifying copy upgrading it), `messageAuthorship.test.ts` (a proof verifies under the author's device key), `MessageMetadata.unverified.svelte.test.ts` (the "non verifie" marker) and `integrityFindings.test.ts` (a same-epoch refusal reported as one fork finding per session).

- **The floor:** unsigned messages are only MARKED today. Re-read 2026-11-11: no client allowed to connect sends an unsigned message any more (#2276 is in every stable since `1.5.0`). Refusing them outright waits only on the oldest unsigned message a device may still hold: with native retention at 5 years (owner, 2026-11-11, [history-reconciliation](../protocols/history-reconciliation.md#two-boundaries-not-one)), that is any unsigned message less than 5 years old.
- **A history bundle has no byte cap per chunk, only a message count** (re-read 2026-11-11: still none), and each message now carries its body and proof beside its content (about 2.5x per message). A cap in bytes is owed before bundles of long messages are common.

### P3 - Device-local rows written as `system` are relayed into other members' timelines (review of #2412, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

The acting device now writes its own visible notice under the frame's id
([history-reconciliation](../protocols/history-reconciliation.md#the-acting-device-writes-its-own-notice)).
Left, not built: rows that only THIS device should ever hold are written with the same sentinel
sender and a random id - the outbox's edge-blocked and send-failure lines (`outbox.ts`), the eviction
notice (`eviction.ts`) - so they enter this device's digest, the diff pushes them to every peer that
lacks them, and they land in other members' timelines marked unverified. The rule wanted is a
property of the row ("device-local": never described, never relayed), carried at the write rather
than guessed from the sender. Found by reading; the relay count in the field is unmeasured.

**The device notice's contact line is the same class, with one difference (DEV-1, `1.4.1-alpha.3`,
2026-10-25).** `writeContactLines` (`deviceNotices.svelte.ts`) writes the "X added a device" line with
the same `system` sender, under a DETERMINISTIC id (`contactLineId(group, event)`), so two contacts
that both wrote it never trade it. But the device's OWNER never writes it (`owner-alert`, no line),
nor does a device minted after the event - so the digest diff can push a contact's line to exactly
those devices, unverified. The DEV-1 judge reads the owner's pane at 0 lines within the row, which
bounds the window, not the relay. **The fresh device RECEIVED them.** On DEV-1, W3's `[AUTHORSHIP] N
restored message(s) ... relayed by <user> carry no author proof` lines name W2's account as the relayer
of exactly 1 unverified row in the group the row had just created. That is the one line DEV-1's judge
counts there, the line about W3 itself. Each contact relays 3 to 5 such rows per standing conversation,
in step with the owner devices minted before. This was read from relay counts by relayer, not row by
row. The same "device-local" property closes both.

Re-read 2026-11-11 (batch 12): still real - no "device-local" property exists on a row; the outbox, eviction and contact lines still use the `system` sender. Re-read again 2026-12-11.

### P3 - what the 1.4.1 dev campaign left unexplained or noisy (2026-10-25, alpha.4)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Each is a log or console line the campaign met and no row asserts on. NOISE IS NEVER ACCEPTABLE
([CLAUDE.md](../../../CLAUDE.md)): explain it or fix it, never demote it.

- **A past-epoch frame older than the joiner's own Welcome is logged at WARN as an unreadable loss.**
  Seen on ADM-1/3/4 (`[RUST::WARN] Past-epoch application frame, unreadable for good: msg_epoch=2
  group_epoch=3 ... TooDistantInThePast`), emitted while a new `WasmMlsClient` loads its state, right
  after "Welcome complete: re-queued 1 buffered message(s)" and before "[HISTORY] ... holds 1 frame(s)
  it can never read - reconciling". The frame predates the membership, so under the no-past-for-new-
  members decision it is not a loss: drop it at INFO with its reason, once.
- **Restored notices carry no proof and no mark (the `[AUTHORSHIP] ... carry no author proof` lines of
  DEV-1).** Every one checked is a system notice row (`sender 'system'`), never a user message: the
  count equals the system rows of each batch. Two classes. (a) Device-local rows relayed into other
  members' timelines (contact lines, outbox failure lines): P3, already filed above, fix = a
  "device-local" property set where the row is written and kept out of digest, diff and bundle.
  (b) Shared notices (member added/removed, rename, picture, Join cards) a new device legitimately
  restores: P2 under the Graine v2 authorship item, NOT a regression (v1.4.0 takes every restored row
  on the relayer's word with no mark; `#2276` makes it visible in the pre-releases). Fix at the
  source: store the event frame's verified authorship on the notice row, add a notice verdict in
  `restoredAuthorship.ts` that verifies the signed system frame and redraws the text locally
  (`visibleNoticeContent`) instead of taking the relayer's text; same for `channel_invitation`.
  Interim decision owed after the stable: show the unverified mark on system rows
  (`ChatMessageGroups.svelte` system branch) or not. Do not lower the log level; split the count
  into notices and messages.
- **The rig's volume lines and its own probes** (JOIN_*, WELCOME_REQ, DISCOVERY, 409/400/403 probes,
  DEVICE_KEY/DEVICE_MEMBERSHIPS, the refresh lines of a minted device) are not declared as expected by
  the ADM and DEV rows; a rig allowlist PR follows the chain.

**Plan (batch 13, 2026-11-11) - four separate pieces, none a one-line fix.** (a) The past-epoch WARN (`mls-core/src/messaging.rs`): log at INFO, once, when the frame's epoch is below the epoch this member joined at - needs that join epoch kept in the group state, so native and WASM work with its Rust tests. (b) The unverified restored notices belong to the Graine v2 authorship item (P2) and the device-local rows entry; nothing to do here beyond those. (c) The two flaky tests: done (`outbox.reelResume` on 2026-11-02, `ChatArea.entryWindow` on 2026-11-26, both the load class of [test-suite-reform](../test-suite-reform.md)). (d) The rig allowlist of its own probe lines: one harness PR. (d) can be done in the queue; (a) needs an agent.
