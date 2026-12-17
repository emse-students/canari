# chat-delivery-service

**Stack**: NestJS  
**Port**: 3010  
**Source**: `apps/chat-delivery-service/`

## Responsibilities

The chat-delivery-service is the MLS API layer. It:

- Manages device registration and key packages (static + one-time prekeys).
- Stores and routes MLS messages for offline devices (message queue in PostgreSQL).
- Publishes each queued message to Redis `chat:messages` for real-time delivery via the gateway.
- Maintains group and membership state (DeviceGroupMembership state machine).
- Handles the sync engine for cross-device conversation history (QR-code-based transfer).
- Dispatches push notifications via Firebase Cloud Messaging.
- Maintains a Redis Stream history per group (`history:{groupId}`) for replay.
- Performs background cleanup (cron jobs) for stale devices, expired messages, orphaned data.

## Databases

| Store | Purpose |
|---|---|
| PostgreSQL | Entities: KeyPackage, OneTimeKeyPackage, Group, GroupMember, DeviceGroupMembership, QueuedMessage, PinVerifier, PushToken, NotificationPreference, RevokedDevice, RevokedDeviceGroup (the key groups a revoked device held, [mls-protocol](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)), SentFrameReceipt (one row per application frame a sender named by its `messageId`, [below](#a-message-sent-twice-under-one-id-is-stored-once-migration-048-2026-11-13)) |
| Redis | `chat:messages` pub/sub, `history:{groupId}` Streams, `group:members:{groupId}` sets, `mls:addlock:{groupId}` and `mls:commitlock:{groupId}` locks, `pending_welcome:{groupId}` sets and their per-member `pending_welcome_notify:{userId}` fan-out (drained by the gateway) |
| Firebase | Push notifications (FCM) |

## Background jobs (cron)

| Interval | Task |
|---|---|
| 1h | Detect stale devices -> reset to pending |
| 1h | Clean expired queued messages, and the sent-frame receipts of the same age |
| 1h | Full GC of stale device entries |
| 1h | Report queue depth (observation only, deletes nothing) |
| 1h | Report stranded pending device memberships (observation only, deletes nothing) |
| 6h | Purge orphan groups: everything owned by a group with no row in `dm_groups` |
| 24h | Purge soft-deleted groups (> 90 days old), with everything they own |
| 24h | Purge stale push tokens (> 90 days) |
| 24h | Purge stale pending invitations (> 30 days) |
| 24h | Report orphan devices (observation only, deletes nothing) |
| 24h | Count what the hourly health reports already accused, one LOG line per report ([each item is accused once](#each-item-is-accused-once-report_accusations-migration-049-2026-11-13)) |

### One way a frame is delivered

Two routes put a frame in the queue - `POST mls/send` and `POST mls/welcome` - and both then hand
the row to a device. `deliverQueuedFrame` is the only thing that does so: publish the envelope on
`chat:messages` for the gateway to route if the device is online, push over FCM if it is not, and
arm the deferred fallback either way.

**The envelope is built from the ROW, not from the request that produced it**, because the row is
what is being delivered. The two routes each built their own from their own body until 2026-09-13,
and diverged exactly where a body differs from a row: the Welcome's envelope carried no `isCommit`,
no `createdAt`, and a `senderDeviceId` written as an empty literal.

**And `sendWelcome` never armed the deferred fallback.** That fallback answers a frozen Android app:
the kernel keeps the TCP connection and the presence key alive, so the server believes the device is
reachable and publishes into a socket no process is reading. For a message that costs one
notification. For a Welcome it costs the join - the device stays outside the group, and the next
message push then fails to decrypt with "Groupe introuvable", which is the consequence `sendWelcome`
already spelled out in the branch three lines below.

`pushable` is false for exactly one class: a TRANSPORT frame, whose rendezvous expires in 60 s
(`DIGEST_TTL_MS`). Waking a device to hand it an expired exchange is worse than not waking it.
`silent` is true for every handshake frame, so the background receiver acts without ringing.

`queuedDelivery.onePolicy.spec.ts` drives both ROUTES over one table - a route that publishes its
own envelope is what a test of the shared function would walk past - and asserts the same envelope
key set from both, the fallback armed from both, and the FCM visibility each owes.

### What a group owns, and the one list that says so

A group's rows live in **eleven** tables, and `GROUP_OWNED_TABLES`
([`utils/group-purge.ts`](../../../apps/chat-delivery-service/src/utils/group-purge.ts)) is the only
definition of that set: `dm_group_members`, `queued_message`, `queued_payload`,
`dm_device_group_memberships`, `mls_commit_log`, `mls_group_info`, `group_invites`,
`dm_group_membership_intervals`, `dm_seat_evictions`, `dm_revoked_device_groups` - plus `dm_user_dismissed_groups`, which
`deleteGroupOwnedRows` takes only on a HARD delete. Plus three Redis key shapes in
`GROUP_REDIS_KEY_PREFIXES`: `history:`, `group:members:`, `pending_welcome:`. The MLS locks
(`mls:addlock:`, `mls:commitlock:`) are **not** in it, and deliberately: both are written with an
`EX` TTL, so they collect themselves.

**AND ONE FUNCTION IS THE WAY A GROUP ENDS: `tombstoneGroups`.** The allowlist settled WHAT a group
owns; the sequence around it - tombstone, sweep, Redis keys, in that order, and the soft-delete flag
that keeps the dismissal markers - was still written out by each of the three routes that end a
group, which is how two of them came to write a tombstone and sweep nothing. They now pass a group
id and, for the one route that owns a scope, a flag releasing it. `groupEnds.onePolicy.spec.ts`
drives all three ROUTES over one table rather than the function, because a route that keeps its own
pair of statements is exactly what the function cannot see.

**REMOVING THE RESIDUE AND FINDING IT ARE THE SAME TWO LISTS, READ TWICE.** `deleteGroupOwnedRows`
and `deleteGroupRedisKeys` walk them to delete; `findOrphanGroupIds` and `scanGroupRedisKeyOwners`
walk them to ask which groups still own something with no `dm_groups` row left. Those were four
hand-written lists until 2026-09-13 and two of them were short - see the orphan sweep below.

**Five call sites, and until 2026-08-21 only the two collectors were among them.** This page used to
say "both ways a group ends call it" and name the 90-day tombstone reaper
(`cleanupSoftDeletedGroups`) and the orphan sweep (`purgeOrphanGroups`, reached from
`cleanupOrphanGroups`) - which are the two things that COLLECT a group, not the ways one ends.
The three routes that actually end a group each still carried a hand-written shorter list, or none at
all:

| Where a group ends (all three now call `tombstoneGroups`) | What it swept before | Missing |
|---|---|---|
| `DELETE /api/mls/groups/:id` (`groups.controller`) | 4 tables, 2 Redis keys | `mls_commit_log`, `mls_group_info`, `group_invites`, `dm_user_dismissed_groups`, `pending_welcome:` |
| `DELETE /api/internal/users/:id`, DM branch | 3 tables, 2 Redis keys | the same five |
| `DELETE /api/internal/distribution-groups/...` | **nothing at all** | everything |

And what a soft-delete leaks is **permanent**, which is what made this worse than the 2026-08-18
case: the orphan sweep only finds groups with NO row in `dm_groups`, so it can never see the residue
of a group whose tombstone survives on purpose. Nothing collects it before the 90-day reaper.
**Measured on prod 2026-08-21**, four community distribution groups deleted during the COMM campaign
runs the same day: 71 `queued_message`, 28 `mls_commit_log`, 10 `dm_device_group_memberships` and 4
`mls_group_info` rows, all four groups tombstoned between 00:08 and 05:50 that morning. All three
routes now go through the shared list, in one transaction with the tombstone.

It exists because each caller used to carry its own shorter list. **Measured on prod 2026-08-18**,
before the fix: `mls_group_info` 21 orphan rows of 69 (30%), `mls_commit_log` 293 of 452 (65%),
`queued_message` 220, `group_invites` 3 of 4 - each naming a `groupId` absent from `dm_groups`.
`mls_commit_log` at least ages out through `pruneExpiredCommitLog`; **`mls_group_info` had no
collector of any kind**, so those rows were permanent.

### The orphan sweep: two discoveries, one repair

A group with no row in `dm_groups` that still owns rows or Redis keys is a deletion that did not
finish. **One function repairs it - `purgeOrphanGroups` - and three paths reach it**: a frame fetch
and a history read repair the ids in front of them, and `cleanupOrphanGroups` (6 h) goes looking.

Until 2026-09-13 there were two sweeps and two answers, and both halves were short:

| The sweep | How it looked | What it did |
|---|---|---|
| `cleanupOrphanedMemberRows` (24h) | a hand-written UNION over **2** of the 6 owned tables | `purgeOrphanGroups` - the full repair |
| `cleanupOrphanedRedisGroups` (6h) | `SCAN group:members:*`, **1** of the 3 key shapes | `DEL` on that key, and nothing else |

The second is the one that bites, and it is worse than an incomplete repair: `group:members:<id>`
was the only key through which an orphan could still be reached in Redis, so deleting it stranded
the `history:` stream **for ever**. No tombstone for the 90-day reaper, no membership row for the
other sweep, no key left for this one - the repair destroyed the evidence of the residue it left.
A group whose members were already gone but whose commit log, stored base or invites were not was
invisible to both.

Now both halves only FIND, from the two lists above, and hand every candidate to the one repair.
The Redis half returns **owners, not orphans** - live groups included - because deciding presence
there would be a second copy of the read `purgeOrphanGroups` already does; candidates go over in
chunks so one `IN (...)` never carries the estate. `dm_user_dismissed_groups` is swept but is
deliberately **not** a discovery source: a dismissal is a fact about a PERSON that may outlive the
group. `queued_message.groupId` is nullable, so the join excludes nulls explicitly - a system frame
belongs to no group and would otherwise be reported as an orphan with a null id.

`orphanGroups.onePolicy.spec.ts` drives all three PATHS over one table rather than asserting on
`purgeOrphanGroups`: a path that deletes a key or a row itself is exactly what a test of the shared
function walks past, and that is how these came apart.

What made it invisible for so long is worth keeping: `dm_group_members` and
`dm_device_group_memberships` measured **zero** orphans. That is not health, it is the diagnosis.
`cleanupOrphanedMemberRows` finds orphans by joining FROM those two tables - the ones the reaper
deletes one step before it deletes the group - so the sweep was looking in the only two places where
nothing can ever survive, and was structurally blind to every group that died normally. The fix is
therefore the shared list, **not** a wider sweep predicate: asking "which rows have no group" on a
recurring job would race the reaper that is mid-way through the same deletes.

The reaper deletes the owned rows and the `dm_groups` row in **one transaction**, so no window
exists in which the group is gone and its rows are not. Redis comes after the commit, because it
cannot join the transaction: a crash between the two leaves keys that
`cleanupOrphanedRedisGroups` collects, whereas the reverse order would strip a live group's history
if the transaction then rolled back.

**No foreign key enforces this, and for `dm_user_dismissed_groups` no foreign key MAY.** That row is
not a fact about the group - it is a fact about a PERSON, recording that they asked for a
conversation to be gone from all their devices, and it is BUILT to outlive the group row: its entity
stores `groupId` as text rather than a relation, saying so in as many words ("so it outlives the
group row", "independent of the group's own lifecycle"). A `ON DELETE CASCADE` there would delete the
answer to a question still being asked - discovery reads the marker to tell "I dismissed this" from
"somebody else deleted it", and only the first may be purged silently. The `character varying` type
is the CONSEQUENCE of that design, not an obstacle to a cascade somebody would otherwise want.

**Both endpoints that touch it are idempotent, and their logs say how much of that was needed.**
`POST dismissed-groups` upserts (`ON CONFLICT DO NOTHING` on `(userId, groupId)`) and the `DELETE`
means *ensure this group is not dismissed* - so every Welcome calls it, almost always with nothing to
lift. The marker is per USER and the call is per DEVICE, which makes one re-add on a two-device
account exactly two requests and at most one lift. `[DISMISS] ... recorded=N` and
`[UNDISMISS] ... lifted=N` therefore print the affected row count, not the endpoint's intention: the
harness classifies a non-zero count as notable and a zero as benign, and before the counts existed a
single re-add printed two notable lines for zero events.

Which is why `deleteGroupOwnedRows` takes `groupRowSurvives`: a soft delete keeps the tombstone,
so it keeps the marker; a hard delete may take it, because nothing will ever ask again. The three
routes that end a group softly all pass it. **This was learnt by breaking it** - the day the three
were unified onto the shared list, all three began dropping the marker, and a by-hand repair of
tombstoned residue took 25 rows with it before anybody noticed. Those 25 conversations now show a
"deleted" banner to the one person who had asked for silence.

The one-shot that collected the rows already there is
[`016_group_owned_orphans.sql`](../../../apps/chat-delivery-service/src/migrations/016_group_owned_orphans.sql).

### A row in `dm_groups` is not a place a frame can go

`purgeOrphanGroups` is asked, by both its callers, which of a set of groups may still be handed
data. It used to answer **presence** while its own doc named the other question - "the set still
present in `dm_groups` (deliverable)". The two differ by exactly the tombstones, and a tombstone is
not a destination: its members, its keys and its history went with it, so a frame addressed to one
can never be decrypted and never be ACKed. `deletedAt` is a plain `@Column` rather than a
`@DeleteDateColumn`, so `find` returns tombstones and only naming them excludes them.

**The loop that follows has no termination.** The client is handed a frame for a group it does not
hold, asks for a Welcome (`welcome_request`) that no peer will answer, keeps the frame unACKed, and
meets it again on the next connection - for ever, because nothing in the loop consumes the frame.
Measured on prod 2026-08-21: 7 `queued_message` rows for W1's own device, addressed to a distribution
group tombstoned five hours earlier, redelivered on every connection since, and visible from the
client as `[BUFFER] welcome_request sent for unknown group b0192801` (worded `recovery started for
unknown group` since 2026-10-01: the old sentence announced a send that had not happened).

The call now returns two named sets, and the distinction is not cosmetic - the two causes accuse
different code:

| Group state | Frame | Residue | Log |
|---|---|---|---|
| present, active | delivered | - | - |
| **absent** from `dm_groups` | dropped | purged here, through the shared list | `[ORPHAN_PURGE]` WARN, with per-table counts |
| **tombstoned** | dropped | **left alone** | `[MSG_FETCH] ... undeliverable` WARN naming the group |

**The accusation is made once per group per process, and that was learned the hard way.** Written per
fetch it became the loudest line on the server within minutes of shipping: 134 warnings in one
three-minute window, the same four group ids over and over, because the residue is a STANDING FACT
rather than an event - every client asks on every reconnection and the rows do not go away when they
are read. Once is enough to be found, which is the line's whole job, and a restart re-announces
whatever is still there. The in-process set answers "have I already said this here", which differs
from "is this still broken" only in lifetime - so it is deliberately not durable, or it would silence
the trigger the day somebody wanted it again.

A tombstoned group's residue is deliberately **not** swept from the fetch path. It exists because a
delete route failed to take it, the fix belongs at that route, and a second collector here would hide
that route's failure - the tombstone is already counting down to the reaper. So the line accuses
instead: a queued row for a tombstoned group means a delete path leaked, and it names which group.

History follows the same rule and says so once: `deleteGroupOwnedRows` drops the `history:` stream
with the rest, so a tombstone can only ever answer an empty page. `getHistory` therefore returns
`{ rows: [] }` without a Redis round-trip - and at LOG, not WARN: a client that still holds the
conversation locally and asks for it is the most ordinary request there is. That line used to say
`orphaned - purged` for both causes, which is the wrong accusation for one of them.

### Dead devices are reaped, but only after 90 days

`detectStaleDevices` (hourly) keys liveness on `KeyPackage.createdAt`, which every WebSocket
reconnect refreshes. Past `RETENTION_WINDOW_MS` it `srem`s the device from the Redis routing set
and resets its row to `pending`; `cleanupStaleDevices` then purges the whole footprint.

Until that window elapses, a churned device id keeps receiving fan-out. That is the designed
offline window - a device that is merely off for a fortnight must still get its messages - not a
leak. Anything that needs a device to stop receiving *immediately* (a revocation) must act on the
Redis set directly rather than wait for the reaper.

### Orphan devices: the GC's blind spot, counted daily, cleaned by hand

The 90-day GC above covers SILENT devices: one whose key package is older than
`RETENTION_WINDOW_MS`. It does not cover an **orphan**: a device holding queued rows with no
`auth_sessions` row, no `push_token`, no ban and no life in the last 7 days, which still connected
(or kept its seats) inside those 90 days. Nothing can drain its queue, and while it holds active
seats every fan-out adds to it - four hand passes found 43, 118, 109 and 285 of them
([audit](../infrastructure/prod-queue-and-epoch-audit-2026-10-12.md#fourth-pass---2026-11-01-and-the-procedure-to-run-it-again)).

A scheduled reaper for them was built and closed unmerged (#2880, owner, 2026-11-01): at the GC's 90
days it is pre-empted by the GC, and inside them no durable fact proves a device was replaced rather
than closed. So:

- **the GC keeps the silent devices**, unchanged;
- **`reportOrphanDevices` counts the orphans daily** (`src/utils/orphan-devices.ts`, read-only), one
  plain line `[ORPHAN_DEVICES] devices= rows= insideGcWindow= web= ownerLiveElsewhere=`; `insideGcWindow` is the part the GC
  will never collect. **It has no threshold**: no regrowth rate has been measured, and these lines are
  that measurement. Every replica runs it (and once at boot), so one line per replica a day is
  expected - the same as the other reports here;
- **the hand procedure revokes them** when the owner decides
  ([the procedure](../infrastructure/prod-queue-and-epoch-audit-2026-10-12.md#the-procedure-re-runnable)),
  through the revoke route - the rule of [the answer was a revocation](#the-answer-was-a-revocation-not-a-sweep-2026-08-11).
  Its allowlist and its re-check are built from the same predicate as the count, so the report counts
  exactly what a pass would revoke.

**What mints them - settled by a `GROUP BY` over production, 2026-12-03** (read-only; the count had grown
to 233 devices, 27,409 queued rows, 152 accounts). The population is **browsers**: 216 `web-`, 17 native.
It is **not** the candidates that would be fixed in the client:

- *not a re-login minting a new device after a storage loss*: only 71 of the 216 browser orphans have a
  later browser device of the same account on the same OS, and the split by OS shows no Safari-eviction
  signature (ios 26 of 73, android 16 of 37, windows 24 of 84). A successor within an hour: 1;
- *not a rotation whose retirement failed*: that leaves a successor, and 127 of the 216 have none;
- **a browser visit that is never repeated**: 198 of the 216 belong to an account that published a key
  package from another device in the last 7 days (182 have a live native device), 76 lived under an hour
  between the key package the server first saw and its last one, 127 have no later browser at all. The
  account is alive; this browser install is not coming back. A browser sign-in enrolls a full device
  (seats in every group) and **nothing ends it**: a sign-out the person chose keeps the local state on
  purpose (`endSessionImpl`), so the device is neither revoked nor drained.

So the cause is the enrolment, not a bug in a path, and **no durable fact the server holds proves such a
device is closed rather than returning** - the 2026-11-01 finding still stands, and a reaper (or a
revocation on sign-out, which would wipe the local history of a browser the person may reopen) was NOT
built: it would break the second principle, the essential is never lost
([charter](../../principes.md)). `reportOrphanDevices` therefore also prints `web=` (the `web-` prefix) and
`ownerLiveElsewhere=` (the account published a key package from another device inside the life window),
from the same predicate, so the next reading shows whether the browser share moves. What would lift the
decision is a measured regrowth rate per week and a way for a browser to say it is a visitor (a
sign-in the person marks as temporary), which is a design question for the owner, parked in
[the closure decision](../decisions/2026-12-13/backlog-closures-of-2026-12-13.md).

**Measured regrowth, kept from the closed backlog entry (owner closed it as decided, 2026-12-13: no reaper).** Read-only on production: the fourth pass (2026-11-01) left none; 13 days later 84 had appeared, about six devices a day, 79 of them web (35 iOS browsers, 12 Android browsers, 32 desktops) on 66 accounts. On 2026-12-03: 233 orphans (27,409 rows, 152 accounts), 216 browsers, 198 of them on an account live elsewhere, 76 lived under an hour. First production line of `[ORPHAN_DEVICES]` (2026-11-13): `devices=86 rows=8122 insideGcWindow=86`. The line has no threshold on purpose: a threshold of 43 was dropped in review (tied to a looser predicate, no regrowth rate to derive it from) and a daily WARN above one would be a line people learn to skip. The 90-day GC and the hand pass stay the only collectors.

**The query shape.** `queued_message` is grouped first, in its own CTE, and each other table is tested
against the grouped rows with `WHERE NOT EXISTS`, which PostgreSQL plans as hash anti-joins: one scan
per table. `auth_sessions."deviceId"` has no index and `push_token`'s is `(userId, deviceId)`, so a
correlated `NOT EXISTS` inside `HAVING` would scan both once per group. No index is added for a daily
report.

### The device cap counts LIVE devices, because leaves are what it bounds

`MAX_DEVICES_PER_USER = 15` refuses `POST /api/mls/register-device`. What it protects is the
**ratchet tree**: every device is a leaf in every group it belongs to, so devices MULTIPLY rather
than add, and Welcome size, ratchet-tree export and push fan-out are all per-leaf. That resource is
consumed by a device that JOINED something, and by nothing else.

Until 2026-09-12 the number compared against the limit was `key_package` rows inside
`RETENTION_WINDOW_MS`, which is an account's **enrolment attempts over 90 days** - a different
quantity that happens to be larger. Measured on production the same day:

| | |
| --- | --- |
| `key_package` rows | 667 across 361 accounts |
| of those, devices with an active membership or a push token | **213** |
| of those, enrolled within 7 days and not yet proved | 87 |
| **dead weight the old rule counted** | **367 (55%)** |
| busiest account, under the old rule / under the new one | 15 / **6** |

The single account the old rule ever refused held fifteen enrolments, **zero** group memberships and
**zero** push tokens: a user refused a device because he had failed to get one working fifteen times,
each failure making the next likelier to be refused. Raising the limit would have bought thirty
failures. Its dead rows were purged (2026-09-12, user-authorised) with the same footprint the product
deletes itself, and the account is free.

`countLiveDevices` is the predicate now: **an active `dm_device_group_memberships` row, or a
`push_token` row, or an enrolment newer than `DEVICE_ENROLMENT_GRACE_MS` (7 d)**. The two halves
bound two different resources and are deliberately not merged - membership and push token bound TREE
LEAVES, the grace window bounds ROWS, since a device that joined nothing still costs one key package
and fifty prekeys. The device being registered is excluded from its own count, so re-registering an
id the account already holds can no longer refuse it.

`updatedAt` on either table is **not** consulted: a liveness clock must be written by the thing whose
liveness it measures, and both of those are written by whatever last touched the row, the server
included.

### A registration writes its row in one statement, and the client sends one (2026-11-07)

**Measured on production, `1.6.6`:** a web device re-enrolling at sign-in (an older id of it retired
just before, `[DELETE_DEVICE] ... reason=retired`, then `[PURGE_PREKEYS] deleted=0`) sent two
`POST /api/mls/register-device` for the same user and device that started in the same millisecond.
`registerDevice` read the `key_package` row, found none in both, inserted twice, and the second insert
answered **500** on `UNIQUE ("userId", "deviceId")`. Two halves, both fixed.

**Server: the read-then-insert is ONE statement.** `upsertDeviceKeyPackage`
(`src/utils/device-key-package.ts`) is an `INSERT ... ON CONFLICT ("userId", "deviceId") DO UPDATE`,
the shape `upsertRevocation` already had: the conflict arm takes the existing row under its lock, so
two registrations of one device serialise in the database, both succeed, one row remains, and the
later package is the one kept - what two sequential calls left. It keeps, column by column, what the
two old branches wrote:

| column | on a re-registration |
| --- | --- |
| `keyPackage`, `notAfter` | overwritten, `notAfter` even with `null` (the date belongs to the package) |
| `deviceName`, `deviceOs`, `deviceAppVersion` | overwritten only when the call carries them (`COALESCE`) |
| `createdAt` | reset to now - the enrolment's date the device list and `lastResortDeadline` read |
| `id` | kept; a new id is used only when the row is created |

`isNew` in the `DONE` line comes from `RETURNING (xmax = 0)`. The other writes of the request were
already atomic: the signature-key history is `ON CONFLICT DO NOTHING` (`DeviceSignatureKeysService.record`)
and the pending seats are `ON CONFLICT DO NOTHING` under the group's seat lock (`writePendingSeats`).
**Two checks remain reads before the write, and are NOT this defect:** the cross-account
`device_id_taken` read and the live-device cap. Both compare DIFFERENT rows (another account's id,
the account's other devices), which no `ON CONFLICT` on the pair can see; they race only between two
different devices or two accounts in the same instant, and the second is a forged registration
(0 shared ids on production, 2026-10-22). Closing them needs a lock or a unique index on `deviceId`
alone, not this change. Proven against PostgreSQL by `device-key-package.integration.spec.ts`: two
registrations held behind a second session's uncommitted insert of the same pair both succeed and
leave one row. Run against the code before the fix, the same spec fails with production's exact
`duplicate key value violates unique constraint` - the control.

**Client: one key package round at a time.** Two rounds had started side by side - two callers of
`generateKeyPackage` each finding nothing to wait on: the login's connection sync
(`sessionAuth` -> `syncConnectionAfterWsOpen`) and the reconnect's (`sessionConnection` -> the same),
or two external joins each reading "absent, no round running" and starting one
(`awaitOwnKeyPackagePublished`). Both minted, both awaited the ONE coalesced checkpoint
(`persistMlsStructuralCheckpoint` -> `flushEncrypted`), and both resumed on the same tick to publish.
`generateKeyPackage` now hands a caller the round in flight (`keyPackageRoundInFlight`) instead of
starting a second; the field is cleared when the round settles, no timer involved.
Two callers must not join, and ask for a `fresh` round, queued BEHIND the one in flight, never
beside it: `republishKeyMaterial`, whose purge happened after a running round may have counted the
pool, and the connection sync (`syncConnectionAfterWsOpen`, login, reconnect and offline promotion),
whose round must run on the link its socket just proved - joining, a reconnect inherited the failure of
the login round dying on the dead link and deferred its welcome_requests to a next connection that
may never come. The external join's round (`awaitOwnKeyPackagePublished`) joins: any publication
satisfies it. **A fresh round's deadline bounds its OWN work**: `KEY_PACKAGE_ROUND_DEADLINE_MS` starts
when its predecessor settles, not when it was asked for (counted from the call, a predecessor taking
178 s left it 2 s, it was abandoned while still minting, the slot emptied and a third round started
beside it). The wait needs no clock of its own: the predecessor is itself bounded. Proven in order,
never in wall time, by `BaseMlsService.keyPackageRoundOrder.test.ts`. The slot is per client instance;
an account switch builds a new client (`mlsHolder.reset` / `retire`), so no round crosses accounts or
device keys. **What is left of overlap is only the abandonment policy that predates this:** a round
past its deadline is abandoned, not cancelled (a native `invoke` cannot be), and the round after it -
the queued fresh one or the next caller's - starts while the abandoned work may still publish under
the same id; the server half above makes even that harmless.

### The shared log keeps mutations, and records what may notify

`history:{groupId}` is the only **shared** copy of a conversation: the per-device queue is deleted on
ACK, and MLS forward secrecy means the server can never re-derive a frame it did not keep. What is
not written here is recoverable only from a peer that still holds it, and only while that peer is
online.

Until 2026-08-12 the write was gated on `!body.silent`. `silent` is a UI property - do not notify -
and **every** control frame is silent by construction, so that one condition excluded every reaction,
edit, deletion and read receipt from the only shared copy that exists. The client now declares the
two independently (`silent`, `durable`); the server classifies nothing, because it holds ciphertext.
Reconciliation traffic stays out: it restates state held elsewhere, and a 200-message bundle chunk
would evict the messages the log exists to carry.

Nothing notifies from the stream. Until 2026-09-28 one consumer did - a replay at activation
(DF2) re-sent a reactivated device what a five-minute window still held, filtered on a per-entry
`silent` field so it did not ring for every reaction. It is deleted with that field: a device a
commit admits is a recipient from that commit's epoch on, at SEND time
([channel-encryption section 20](../protocols/channel-encryption.md)).

Each entry also records the DEVICE that wrote it (`sender_device_id`, since 2026-08-15), and that
field exists for one reason: the stream is shared, so it necessarily holds the reader's own frames,
and MLS refuses every one of them by construction (`CannotDecryptOwnMessage`). `sender_id` cannot
filter them - the same account's OTHER device wrote frames that are both decryptable and wanted - so
without the device the replay learnt which rows were its own only by handing each one to MLS to be
refused. Measured before the fix: 5 certain-to-fail decrypts per MSG capture, in every capture, and
thousands per full replay of a 4 282-message DM. **Never learn by failing what a fact could have
told you** - the server holds the discriminator in the request body and now writes it down. Rows
predating the deploy still reach MLS and are still recognised by their refusal; that arm is the shim
and its removal date is in [legacy-compatibility](../legacy-compatibility.md).

Sizing is `HISTORY_STREAM_MAXLEN` (`retention.constants.ts`), raised 1000 → 8000 the same day. The
order matters and is not cosmetic: the store must be durable, then `maxmemory` must have headroom,
then the per-group cap may rise. Raising the per-group cap first lets eviction choose which
conversations keep a shared copy. Full reasoning in
[history-reconciliation](../protocols/history-reconciliation.md).

### The SENDER is checked before any recipient is resolved (2026-09-02)

**`status = 'active'` gated recipient resolution twice, and nothing gated the sender.** A device
whose membership row is not `active` holds NO LEAF in the ratchet tree, so whatever it encrypts is
undecryptable by construction for every member: accepting the frame does not deliver a message, it
manufactures one that will fail to open on every recipient, for ever. Measured on production
2026-09-02, DM `7da231f8`: the peer's web device, `pending` since 2026-08-27 and still
holding two undelivered Welcomes, sent six messages in 24 seconds that were fanned to five devices -
**thirty rows of ciphertext nobody in the group can ever open**. The sender saw them sent.

`sendMessage` now reads the sender's own `dm_device_group_memberships` row before resolving anybody
and answers **`403 sender_not_active`**, carrying the status so the client learns the fact rather
than inferring it. Two things the gate must not do, both asserted in `messaging.durability.spec.ts`:

- **Handshake frames are exempt.** A Welcome and a Commit carry no application payload and are
  precisely the path OUT of `pending`; refusing them makes the gate a deadlock.
- **A MISSING row is logged, not refused.** The row is written by the commit that admits the device,
  so a send racing just ahead of it is normal - though the same shape is also what a ghost looks
  like, which is why it is logged at all.

The discriminator was in the row the server already reads to address the recipients: this is the
rule about never learning by failing what a fact could have told you, applied to a seam that held
the fact and forwarded the frame anyway.

### A message sent twice under one id is stored once (migration 048, 2026-11-13)

**The defect.** A native background send - the notification quick reply, an outbox drain while the
app is shut (`sendQueuedMessagePush` in `CanariFirebaseMessagingService.kt`, its twin in
`canari_push.mm`) - POSTs `mls/push/send` with a 10 s `readTimeout`. An answer that arrives later
is read as a failure, the entry stays in `outbox_pending.ndjson`, and the next drain sends the SAME
`messageId` again. Each send re-encrypts, so the second copy is a fresh MLS ciphertext: until this
change the server queued it like a new message, every receiver decrypted it, deduplicated it on the
id inside, and kept one of two server times - which one decided where the message was drawn
([chat](../frontend/modules/chat.md#conversations-are-ordered-by-the-servers-clock-decided-by-the-owner-2026-10-31)).

**What the server knew and did not use.** The 2026-11-12 triage wrote that the server never sees a
`messageId`. True of the foreground route (`POST mls/send` carries none), false of the native one:
both native senders have always put `messageId` in the clear JSON beside the ciphertext, and the
route logged it and dropped it.

**The mechanism.** `sendMessage` takes an optional `messageId` (validated by `readSentMessageId`:
1-128 of `[A-Za-z0-9_-]`, anything else is a typed `400 message_id_invalid`, never read as absent).
For an application frame naming one, `enqueueForLiveGroup` inserts
`(groupId, senderId, senderDeviceId, messageId, receivedAt, protoSha256)` into `dm_sent_frame_receipt` in the
SAME transaction that queues the copies, after the group's liveness check and before any row
(`claimSentFrameReceipt`, `utils/sent-frame-receipt.ts`). `ON CONFLICT DO NOTHING` on the primary
key is the whole mechanism:

- a repeat finds the row: the transaction throws `FrameAlreadyReceived` (a type, caught by type),
  writes nothing, and `sendMessage` answers `queued: 0` with the FIRST copy's `receivedAt`. The
  native sender marks the entry sent with the receive time every receiver already holds. What else
  it does depends on whether the first send FINISHED (below);
- two concurrent sends of one id serialise on the key: the second waits for the first transaction,
  then finds its committed row, or inserts its own if the first rolled back;
- a first send REFUSED inside the transaction (a deleted group, an evicted seat) leaves no receipt,
  so its retry is queued.

Keyed on the device as well as the author: the same id from another device of the same person is
not a repeat. The authenticated caller is the `senderId` when there is one. Logged at warn as
`REPEATED_MESSAGE_ID`, with the first receive time and the gap: a repeat is the visible end of an
answer the sender lost upstream, and that line is the count the triage asked for.

**A first send that died between its commit and its delivery is finished by its repeat.** The
receipt and the queued copies commit together, but the history append, the live delivery and the push
come after that commit; a process killed in between leaves the copies queued and nothing else done.
So the receipt carries `settled`, set once those steps ran (`markSentFrameSettled`), and
`protoSha256`, the SHA-256 of the first copy's ciphertext. A repeat of a SETTLED receipt is answered
alone - no row, no append, no push.

**`settled = false` means "not finished yet", never "the first send died"** - a repeat arriving
while a slow first send is still in its delivery steps sees the same row. The proof that the first send
is GONE is a PostgreSQL session advisory lock (`takeSentFrameLock`), keyed on the first 8 bytes of a
SHA-256 over `group|sender|device|messageId` and held by every named send from before its claim until
after its settlement, on ONE dedicated connection (a query runner held for the phase: a session lock
taken through the pool could be released on another connection). A repeat tries the same lock:

- it CANNOT take it - the first send is alive. It finishes nothing: a committed receipt is answered as
  a plain repeat (`REPEATED_MESSAGE_ID`); none committed yet is `503 send_in_flight`
  (`SEND_IN_FLIGHT` at warn), and the sender keeps the message and retries;
- it TAKES it and the receipt is unsettled - the session that wrote it ended, and PostgreSQL ended its
  lock with it. No clock: the process death IS the release. That repeat finishes the first copy
  (`finishFirstCopy`).

The lock is released in a `finally`; an unlock that fails destroys the connection instead of handing
it back to the pool (`SENT_FRAME_UNLOCK_FAILED` at error), which ends the session and its lock. The
finish:

- TAKES the settlement atomically (`UPDATE ... WHERE settled = false`, by its row count). A crash
  after that take and before the steps loses the push and the history entry; the queued copies
  survive it and go out on each device's next pull;
- delivers and pushes the copies STILL QUEUED: the group's rows from that device dated at the first
  copy's instant whose ciphertext hashes to `protoSha256` (another frame received at the same instant
  is not touched); a copy already pulled and acknowledged is gone, and nothing is done for it;
- appends to `history:{groupId}` only when no entry from that device carries the first copy's
  `timestamp` and a `content` hashing to `protoSha256` (`historyHoldsFirstCopy`, an `XRANGE` from the
  first copy's instant - an append comes after its receive time), with the first copy's own
  ciphertext when a queued row still holds it.

It logs `REPEAT_FINISHED_FIRST_COPY` at warn with what it found. A crash in the MIDDLE of a fan-out
(some devices pushed, the rest not) is finished the same way, so the devices pushed before the crash
are pushed once more - the queued row, the only copy a device decrypts, stays one.

**Two consequences, written down.** A frame sealed beyond the past-epoch window is REPORTED
(`STALE_EPOCH_FRAME`), not refused, so it still claims its receipt: a repeat that re-sealed the same
message at the group's current epoch is then answered as a repeat, and the members at that epoch keep
only the stale copy they cannot open. That is the stale-epoch report's measurement to settle, not
this one's. And `RECEIPT_VANISHED` (below) can let ONE duplicate through: its 503 makes the sender
insert afresh, behind a receipt deleted by the retention sweep or an erasure.

**Bounded.** Rows older than the retention window go with the hourly queue sweep
(`cleanupExpiredQueuedMessages`) - past it there is no queued copy left to duplicate. The table is in
`GROUP_OWNED_TABLES` (it goes with the group) and the account erasure deletes the sender's rows. A
`RECEIPT_VANISHED` error (a conflict whose row a sweep deleted before it was read back) answers 503,
so the sender keeps the frame and inserts afresh.

**What is not covered yet.** The foreground route accepts `messageId` (`CLIENT_SEND_FIELDS`), but no
foreground client sends it: a store build reaches phones before production's server deploys, and an
older server refuses an unknown field (`send_field_refused`). So an orphan the app ADOPTS from the
native mirror (`adoptOrphanedMirrorEntries`) and resends through the foreground flusher can still be
queued a second time - [backlog](../backlog.d/mls-commits-settlement-refusals-and-audit.md#p3---the-foreground-send-does-not-name-its-messageid-so-an-adopted-orphan-can-still-be-queued-twice).

### Who a frame is queued for, and who owns the gateway's routing set

Two different questions that a single `sadd` used to blur together.

**The recipient set is resolved from `dm_device_group_memberships`, and that is the only way it has
ever been resolved.** `SendMessageBody.recipients` exists, `libs/proto/canari.proto` carries it, and
the branch that reads it was written first with the membership query behind
`if (ops.length === 0 && body.groupId)` under a comment reading *"Fallback: recipients not provided
(Redis cache miss). Resolve from DB and repopulate `group:members` so subsequent messages no longer
need this round-trip."*

No caller has ever populated the field. Not `postApplicationMessage`, which posts six keys and none
is `recipients`; not the gateway, where the word does not occur in the source at all; not
`POST mls/push/send` or the background-Welcome route; not the commit fan-out in `validateCommit`.
The proto file says as much itself - *"leave empty = derive from group members"*. So the guard was
true on every send, the fallback was the design, and `FALLBACK_MEMBERS_CACHE` announced a Redis
cache miss on **279 of 279 sends in a 23-minute window** for a cache `sendMessage` never reads. The
branch is now unconditional and named for what it does. **A fallback is a signal, never a path**: it
went unexamined for as long as it had a name that excused it.

That also had a second victim: five assertions in `messaging.durability.spec.ts` supplied their
recipients through `body.recipients`, so the suite was green while measuring the branch production
never takes and leaving the branch it always takes unasserted. They now declare membership rows and
KeyPackages, the way a real send finds them.

**The routing set is owned by `activateDeviceMembership`**, which writes `group:members:{groupId}`
at the pending→active transition - the moment membership is decided. What is left on the send path
is a reconciliation, and it exists for one historical reason: Redis ran without a volume until
2026-08-12, so the sets that died with the container have no other writer until each device happens
to re-activate.

Measured on prod 2026-08-15, which is what settled the design: of the 23 groups holding active
memberships, the 15 that **have** a set are complete to the row - **0 missing, 0 stale** - and all
11 missing rows live in the 8 groups that have no set at all. The reconciliation therefore adds
nothing on any group it has ever run against, so it reports only when it **changes** something, and
it accuses when it does: `MEMBERS_CACHE_REPAIRED` is a `warn`, matched by no rule in `srvlog.mjs`,
so a campaign run stops on it. An active device absent from that set is one
`broadcast_to_group_members` silently fails to reach (it proceeds with an empty member list and
sends to nobody) and one `forward_to_one_peer` can never elect to answer a `welcome_request` or a
`history_request`.

It reconciles against every **live** member, sender included. Reconciling against the delivery set
instead left the sender - and any `excludeDeviceIds` entry - out for ever, which made the repair
incomplete by construction.

**A frame may narrow the recipient set, never widen it: `recipientDevices` (2026-10-12).** A Graine seed
answer names the one device that asked, as `userId:deviceId`. `readAddressedDevices` refuses it on
a commit or a Welcome, as an empty list, above 16 keys or as a malformed key. `sendMessage` also refuses it (`addressed_not_key_group`, 400) on any group that is
not a key-distribution group: on a conversation group it would let a member show different
ciphertexts to different members, each kept out of the history stream. `sendMessage` keeps only
the resolved live members that match (user id compared lower-case) and logs `[SEND][trace]
ADDRESSED matched=N of M`, or warns `ADDRESSED_NOBODY` when nobody matches. **An addressed frame is
never appended to the history stream**: that stream is replayed to every member, and the frame
belongs to one device's queue only. Why and what it costs:
[channel-encryption §23](../protocols/channel-encryption.md#23-a-seed-answer-goes-only-to-the-device-that-asked---fixed-2026-10-12).

**An application frame sealed before a seat's admission is withheld from that seat (2026-11-04).**
A device admitted by a commit built on base epoch B (an Add, or its own external join) holds the
group from B + 1, and neither a Welcome nor an external join carries the secrets of an earlier
epoch. A member that has not applied the join yet still seals at B after the join is accepted -
a send crossing a join - and that frame was queued and pushed to the newcomer, which acknowledged
it as `past-epoch-application`, counted it as a lost key-group frame and asked its peers for a seed
it was never owed (rig log, 2026-10-25: `msg_epoch=5 group_epoch=6` in the same second as
`externalJoin ... base epoch 5`, two per community joined, each followed by three seed requests).
`sendMessage` now drops, for an application frame, every seat for which `sealedBeforeAdmission`
(`utils/mls-frame-epoch.ts`) holds - `frameEpoch <= admittedByBaseEpoch` - and logs one line,
`[SEND][trace] SEALED_BEFORE_ADMISSION group= frameEpoch= withheld=N devices=`. It is the rule a
pending seat already had (`admittedAtEpoch`), read from the admission every seat records. Commits
are never withheld. An inferred floor (`admissionInferred`) or a seat with no recorded admission is
never withheld from, because only a recorded admission proves the device cannot hold the epoch. A
key group's PUBLISHER is recorded at the base leading to the epoch E it publishes, `E - 1`
(`publisherAdmissionBase`): the publish writes an admission on ANY active seat that has none - a
member whose seat carries no admission, not only the creator - and recording E itself would
withhold the frames peers seal at E, which that device reads. Past the creation's publish (E = 0,
recorded as an admission) the value is written as an INFERRED floor (`admissionInferred`): such a
member may have been in the tree long before it published, so the floor dates the commit times it
is answered and never withholds a frame from it. A conversation's creator is recorded
at 0, the epoch it holds: one epoch too strict, which withholds nothing, because no other device can
seal at the epoch a group was created at. The history stream (`GET mls/history/:groupId`, the batch)
is not a second road to the key-group loss: the client replays it only for conversations
(`utils/chat/conversations.ts`, the conversation metas minus salons), never a key group, and a key
group's peer reconcile is closed (`historyReconcile.ts`, `isDistributionGroup`), so no seed request
comes from it. A CONVERSATION joiner can still be handed the crossing frame by its stream (rows are
filtered by arrival time, not epoch): the replay marks the row seen (`utils/chat/history.ts`, no
queue ack) and escalates a peer reconcile, whose answer is sealed at the current epoch - the one
road by which a message sent after the arrival still reaches the newcomer, so the stream is
deliberately NOT filtered by this rule. Asserted in
`messaging.durability.spec.ts` (an active device admitted after the frame),
`mls-frame-epoch.spec.ts` and `internal.distribution-group.spec.ts` (the publisher's record).

### The queue is bounded on ONE axis, and observed on the other

`cleanupExpiredQueuedMessages` bounds the queue by AGE, and that is the only axis on which
dropping a frame is defensible: past the retention window the recipient could not have used it.
There is deliberately **no size cap**. Capping a device's queue would convert a disk problem into
silent message loss, which is the failure class the whole delivery path exists to prevent.

So the answer to "one device is running away" is to NAME it. `reportQueueDepth` (hourly, added
2026-08-11) logs the total depth plus the five deepest per-device queues, and WARNs above
`QUEUE_DEPTH_WARN_PER_DEVICE`. It deletes nothing.

It exists because of a measurement, not a theory. The retransmission storm of 2026-08-10
(WP-RETRANSMIT-1) put **28 124 frames on a single web device in five hours** - 39 MB of ciphertext,
thirty times the rest of the platform combined, addressed to a browser generation that had already
been replaced and would therefore never drain it. The table reached 70 MB. Every mechanism behaved
as designed: the frames were inside the 90-day window, and the device held a valid `KeyPackage`, so
**no ghost predicate applied to it** - which is the correction to make if you are reading an older
note: "reap frames addressed to devices with no key package" would have matched ZERO of these rows,
and on the day it was checked every one of the 52 devices with a queue had a key package. Nothing
logged, nothing warned; it was found by a manual `GROUP BY "deviceId"` a day later.

The threshold is set from those two measurements rather than from taste: healthy per-device
backlogs were <= 84 frames, one storm hour was 21 597. 2000 is ~24x the former and ~1/10 of the
latter, so ordinary traffic and a genuinely offline weekend never trip it while a runaway sender is
named within minutes.

The WARN carries the device's **last `KeyPackage` upload** because that is the evidence separating
the two causes, which call for opposite responses: a recent upload means a live device that cannot
keep up ([WP-PENDING-1](../../../CLAUDE.md), a client bug to chase), a stale one means debris
awaiting the GC. A line reporting only the depth cannot tell them apart and sends the reader to the
wrong fix.

`app.controller.queue-depth.spec.ts` pins the decision - the threshold boundary and the evidence in
the line. It cannot pin the SQL: a mocked repository never parses a query, so the builder's output
is verified only by the prod deploy log.

#### The report worked, and its discriminator earned its keep (2026-08-11)

First real use, hours after it shipped. The hourly line named
`web-d82cd226…-msi13yl3-ytaa=1419`, and a follow-up `GROUP BY` showed it climbing to 1 513 with its
oldest row timestamped **02:00:46 that same morning** - i.e. the queue had reconstituted itself from
zero since the storm rows were purged overnight, at roughly 2.4 frames a minute of ordinary traffic.

It reads exactly like WP-PENDING-1's symptom: a device receiving and never draining. It is not, and
the thing that settled it in one query was the evidence the WARN carries - a **last `KeyPackage` of
2026-08-10 19:47**, against a live browser on that same account whose device id is
`…msgm5z5j-136y`. Different generation, so nobody will ever drain it: debris, not a client bug.

Two things follow, and both are the point of building the report rather than a cap:

- **The device id is the identity, and it must be read from the client under test, never recalled.**
  The whole distinction between "a bug to chase" and "rows to sweep" rested on comparing two strings
  that differ in eight characters.
- **The reaper still cannot touch it.** A valid key package is what disqualifies it from every ghost
  predicate, so the frames accumulate until the 90-day `RETENTION_WINDOW_MS` takes them. That is the
  open half, and it is the one a future GC has to answer - with a predicate re-measured on the
  population it will actually run against, not the one that named the last incident.

#### The answer was a REVOCATION, not a sweep (2026-08-11)

The debris was closed the same day, and by the mechanism the product already has rather than by the
new predicate the report seemed to be asking for. `web-d82cd226…-msi13yl3-ytaa` was revoked from
Settings > Appareils connectés; measured immediately after, on prod:

| | before | after |
| --- | --- | --- |
| `queued_message` for that device | 2 073 | **0** |
| `dm_device_group_memberships` for it | 6 | **0** |
| `revoked_device` rows for it | 0 | **1** |
| platform-wide `queued_message` | 2 916 | **847** |

**A DELETE WOULD HAVE BEEN THE WRONG SHAPE, AND IT WOULD HAVE LOOKED RIGHT FOR A DAY.** The rows were
the symptom; the cause is that the device is still a valid fan-out target. Emptying the table leaves
the six routing memberships in place, so the next message re-queues to it and the count starts over -
which is precisely what the report had already caught happening once, the queue reconstituting itself
from zero at ~2.4 frames a minute after the overnight purge. The revoke removes the membership, the
key packages and the queue together, and records the fact in `revoked_device` so nothing re-adds it.

The generalisation, and the reason this is filed as a rule rather than an incident: **when a resource
keeps refilling, the disposal is not the fix - find the mechanism that keeps naming it as a
destination, and use the product's own control over that mechanism.** A GC predicate written for this
would have had to distinguish "a generation the user replaced" from "a device that is merely offline",
which is a judgement the server cannot make and the user already made by replacing it.

What the remaining 847 rows say is that there was nothing else of this shape: the deepest per-device
queue is **84**, on a real user's phone whose key package predates it - the ordinary profile the
threshold was set against, not a second runaway.

#### The placeholder that took a conversation's first seat, cleaned by hand (2026-08-30)

The `(userId='unknown', deviceId='pending')` member - cause, guards and story in `CHANGELOG.md` - had
no product control that could revoke it: the revoke path above needs a real device to revoke, and this
was not one. It was removed by hand on prod with the owner's go-ahead, in the order the rule above
gives, and the counts are here because the frames are gone and this is the only record of what they
were.

| | before | after |
| --- | --- | --- |
| `dm_device_group_memberships` | 1 (`active`) | **0** |
| `key_package` | 1 | **0** |
| `one_time_key_package` | 50 | **0** |
| `queued_message` | 194 | **0** |
| real device rows in that DM | 8 | **8** |

**The allowlist is an IDENTITY, and that is what made it safe** - the mistake the defect itself was:
a shape allowlist is not an identity allowlist. `unknown` and `pending` are two literals no client can
produce, since a real `userId` is 64 hex characters and a real `deviceId` is `web-<64 hex>-…` or
`tauri-<64 hex>-…`. The post-check used `OR` where the delete used `AND`, a deliberately WIDER
predicate, so it proves no row of that shape survives anywhere rather than merely that the delete ran.

**What the frames were**, read before deletion: 194 in a single group from two senders - 117 commits
and 77 application frames, **no Welcome at all**, spanning 2026-08-27 22:04 to 2026-08-30 15:28.
Bodies are ciphertext no device could ever open, so the shape is the entire evidence.

**A CLOCK NEARLY SAID THE BLEEDING HAD STOPPED.** The newest frame was 2 h 47 old at measurement,
which reads like the guards had closed it. Bucketed by hour against ALL traffic to the same group,
the ghost took 2 frames where real members took 6, then 5 against 15, then 1 against 3 - about one in
four, **unchanged across the deploy that shipped the guards**. The quiet was nobody writing in the
conversation. The guards stop a NEW placeholder; only removing the membership row stopped this one.

**What this did NOT do.** The server row is not the MLS tree. If the placeholder ever took a leaf,
only a Remove commit from a member drops it, and no server query can tell - the group sat at epoch
118 and the placeholder held a `key_package`, so an Add is likely to have happened. That question is
answered from a member's own client, not from here.

#### WP-PENDING-1 verified on hardware, and what the run could not establish

The defect: a single `AbortController(10_000)` wrapped the **whole** paginated pull, and nothing was
ingested or ACKed until the pull returned, so a backlog bigger than 10 s of transfer aborted on every
reconnect, ACKed nothing, and only grew (measured at 5 526 rows = 12 pages). The fix moves the
deadline onto one PAGE and hands each page to `onPage` as it lands
(`mlsDeliveryApi.pullPendingMessagesJson`, `BaseMlsService.fetchPendingMessages`).

Verified on A1 by parking the phone (`am force-stop`), sending 1 100 messages from the peer browser
into the two-test-account DM, and unparking it under continuous logcat with the server-side queue
polled every 4 s. Both halves agree:

| Evidence | Reading |
| --- | --- |
| `[PENDING] Fetched 500 … (500 so far)` then `Fetched 287 … (787 so far)` | the pull really paginates |
| a `[QUEUE] Drain start` **between** those two lines | page 1 was ingested before page 2 was fetched |
| depth series `795 → 305` at 54 s, then `417 → 6` at 100 s | two distinct ACK steps, ~490 then ~411 |
| final depth `0`; 0 ACK failures, 0 transport failures, 0 SQLite errors | the backlog is discharged |

The depth *rises* through the first 48 s (`693 → 795`) because the fan-out lags the last send by
minutes at this volume - which is also why the harness now polls until the depth stops growing
instead of reading it once after a fixed pause. A single read 8 s after the last send reported 615
of the ~1 100 on their way; it cost nothing here, but it is the number a verdict quotes.

**What this run does NOT establish, stated because the tempting claim is the wrong one:** 1 100 rows
is two pages and a few seconds of transfer, so the *old* code would very likely have finished inside
its 10 s budget too. The original timeout is not reproduced. What is established is the structural
property the fix is made of, which is independent of link speed - partial progress, page by page -
and reproducing the timeout would need a backlog no composer can build in under an hour.

#### A page is a unit of transfer, so it is bounded in BYTES (2026-08-13)

WP-PENDING-1 bounded the DEADLINE per page and left the page itself bounded in ROWS, which is the
wrong unit and only moved the failure. Measured on production: one phone was asked for 500 rows,
which for its queue meant **12 MB**, because a quarter of its frames carried media at up to 89 kB
each. It aborted on its own 10 s per-page deadline having received nothing, ACKed nothing, and met
the same 12 MB on every later attempt. The backlog went **959 -> 965 -> 976** over three consecutive
hourly reports and never once fell, for weeks.

Nobody was told, and that half matters as much: `QUEUE_DEPTH_WARN_PER_DEVICE` is **2000 rows**,
calibrated on the retransmission storm of 2026-08-10, and 976 rows weighing 36 MB never came near
it - a predicate that named the last incident does not name the next one. The report now warns on
`QUEUE_BYTES_WARN_PER_DEVICE` as well and orders the top-N by size.

Three mechanisms, each independently sufficient for a different failure:

| Where | What | Why it is not the others |
| --- | --- | --- |
| `fetchMessages` | fills a page to `PENDING_PAGE_MAX_BYTES` (1 MB), reading `PENDING_FETCH_CHUNK_ROWS` (50) at a time | bounds the SERVICE's memory too: reading 500 rows before trimming would load 44 MB to return 1 MB |
| `pullPendingMessagesJson` | halves `limit` when a page does not arrive, down to 1 | survives an OLD server, and a link too slow for any fixed budget; terminates on a proof (nine steps), never a clock. What counts as "does not arrive" is the progress deadline below; a request nobody answered is rethrown at once, never halved, while a body cut after the head (`BodyInterruptedError`) still halves (2026-10-15) |
| both | a page always carries **at least one row**, whatever its size | an oversized frame must stay deliverable, or it blocks its own queue for ever |

**Verified on production the same evening.** The server logged
`page capped by bytes at 53 row(s), 1 039 524 byte(s)` for that device and the queue fell **976 ->
923** - the first downward movement ever recorded on it. Total fleet queue 2266 rows / 38 MB across
55 devices, largest frame 89 600 bytes, **0 frames above 1 MB**, so a one-row page is at most 87 kB
and the halving ladder really does terminate.

**Two faults that only running it revealed**, both now fixed and both worth keeping in the head:

- **Termination was an inference.** The client stopped when `batch.length < pageLimit`, which was
  true only while rows were the sole bound. With the byte cap it read 53 < 500 as "queue empty" and
  stopped with 870 frames waiting - one reconnection per page. **Only an empty page proves there is
  nothing left**, and that is now the terminator; it costs one extra request per drain.
- **The cursor is not a total order.** The client resumes at `createdAt > last`, strict, and
  `@CreateDateColumn` writes milliseconds from the application - so two rows can share an instant
  (one such pair was in the live queue that day). A page split inside such a group drops its tail
  from every later page: queued for ever, delivered never. Byte-capping makes truncation the normal
  case, so this went from theoretical to likely. **A page never ends inside a group sharing one
  `createdAt`**, even when finishing the group takes it past its budget or its row limit. Fixed
  server-side on purpose: it covers clients too old to send a better cursor.

#### The per-page deadline measures SILENCE, not elapsed time (2026-08-17)

The residual imperfection the section above recorded rather than hid: 10 s was a TOTAL, so it could
not tell a transfer arriving slowly from one that had stopped arriving at all. That is the wrong
question. A total deadline has to be large enough for the biggest plausible answer on the slowest
plausible link - a product nobody can bound, hence a number nobody could justify. Ten seconds was
that number.

**`fetchJsonUnderProgressDeadline` asks the question that has an answer: is anything still coming.**
The timer is armed once before the request and RE-ARMED on every arrival - the response head, then
each body chunk - so it fires only on `PENDING_PAGE_STALL_MS` of complete silence. The constant did
not change and its justification did: it no longer has to cover a transfer, only the longest quiet
stretch the design permits, and there is exactly one - the server assembling a page it already
bounds at 1 MB reading 50 rows at a time. Ten seconds of total silence against that is pathological,
which is what a hang-guard should be.

Both halves are real on both platforms: the browser streams `res.body`, and Tauri's `plugin-http`
builds its `Response` over a `ReadableStream` pulling chunks across the IPC boundary, so a chunk
arriving there is a chunk arriving here. **The reader is raced against the abort rather than trusted
to honour it** - aborting the signal stops the REQUEST, not a `read()` already awaiting a chunk from
a stream that was never handed the signal, and a hang-guard that can itself hang is not one.

**The halving ladder stays, and the question of whether it still earns its place is settled: it
does.** The deadline decides when to stop waiting, the ladder decides what to ask next - a detector
and a response, not two answers to one question. Neither can do the other's job: without the
deadline the ladder never fires, and without the ladder the deadline only ever reports.

What the deadline now adds is EVIDENCE. `StalledRequestError` carries whether the response head had
arrived, so the log separates the two causes halving treats alike - a server that never started
answering (the size question, the one asking less can fix) from a transfer that started and stopped
(the link). Nine identical `page did not arrive` lines said neither. Pinned by
`progressDeadline.test.ts` (the mechanism, both outcomes) and
`mlsDeliveryApi.pending.test.ts` (a body taking six times the window and never halved).

#### A drain that acknowledges nothing now says so

WP-PENDING-1 fixed the pull. What it did not fix is that **a row nothing acknowledges is invisible
from either end**. Only what reaches `enqueueMessage` can ever be ACKed, and two places drop a row
before that without a word:

- `BaseMlsService.enqueuePendingRows` skips a row whose `proto` is absent or decodes to zero bytes
  (and used to swallow a decode failure into a single `console.error` with no tally);
- the inbound handler returns `false` for an unknown group (buffered pending a Welcome) or an absent
  conversation (waiting on the store restore) - correct in both cases, and silent in aggregate.

A device in either state re-fetches the same rows on every reconnect for the 90 days of the
retention window, and the only external symptom is a backlog that grows and never shrinks. That
reads identically to "the pull never runs", to "the pull runs and everything fails", and to a device
with nothing to do - three causes, three opposite fixes, and no server-side count separates them.
This is exactly the rule about a report having to carry the evidence that separates the causes it
cannot itself distinguish.

So both are counted and named. `enqueuePendingRows` emits one line per page splitting **empty
payload** from **undecodable payload** with a sample of ids; `unackedFrames.ts` tallies the handler's
refusals by reason with a sample of group ids, and `fetchPendingMessages` reports it **after
`waitForMessageQueueIdle`** - the rows are enqueued, not handled, so what was refused is only known
once the queue has drained. Silent when there is nothing to say.

### The background Welcome answers what happened, and the stage is merged only on an acceptance (2026-10-22)

A killed Android phone answers a `welcome_request_pending` push from its `mls.bin`
(`processWelcomeRequestBackground` in `CanariFirebaseMessagingService.kt`, Rust
`prepare_welcome_background_with_key` / `settle_background_welcome` in `mobile/background.rs`). Read on the Mi 9T on 2026-10-22: the phone had been shut while its group moved
from epoch 1 to 3, built its add on base 1, the gate refused it (`epoch_mismatch`), the route answered
`201`, and the phone logged "Welcome sent". Worse, it had merged the add into `mls.bin` before the
answer, so it held an epoch nobody else had and could not read the group's next message.

- **The route's answer is typed.** `201 {status: 'accepted', newEpoch}` after the gate accepted;
  `409 {status: 'rejected', reason, currentEpoch?}` otherwise. The phone classifies
  the body's `status` token (`push/BackgroundWelcomeAnswer.kt`), so it reads a pre-2026-10-22 server
  (`201 {status: 'rejected'}`, `201 {status: 'done'}`) correctly too.
- **The phone stages the Add IN `mls.bin`, and merges it only on an acceptance** - the foreground's
  order since C7, and its recorded stage (`add_members_recorded`, `mls-core/src/pending_submission.rs`):
  the pending commit and its submission record are written by compare-and-swap over the bytes the Add
  was built from, BEFORE the commit leaves. `accepted` merges it, a refusal clears it, each written by
  compare-and-swap over the `mls.bin` loaded at that moment. A transport failure or a 5xx is
  `unknown`: nothing is settled, because guessing either way is the fork this exists to prevent.
  So is every untyped 4xx but a WHITELIST - 400 and 413 (`BYTES_REFUSALS`), which refuse the bytes
  and so every wire copy alike: Android's `HttpURLConnection` silently retries a POST on a reused
  connection, so the request read may be a copy of one the server accepted, and a 401/403/408/429 from
  the guards or a 404/405/409 from an edge says nothing of it. The stage is left for the foreground's
  resubmission. A typed
  `concurrent_commit` is left too: the lock it reports may be this commit's own first copy, as the
  client's resubmission rule reads it (`resubmissionVerdict`), and the group answers `commit-pending`
  until the foreground settles it. A 400, a 413 and every other typed `rejected` body still clear. The
  route's two refusals taken BEFORE the gate (the membership guard, `not_a_member`, and the link
  ask, `awaiting_admission`) ask the commit log for these bytes first (`answerIfAlreadyAccepted`,
  since 2026-11-11, hoisted above both the same day): a retry of an accepted commit whose target was
  removed in between - or removed and asked back by link - is answered `accepted`, never a refusal,
  and every new re-add of a removed user and every push answer to a link's ask is still refused
  there (`push.controller.welcome-commit.spec.ts`).
- **Only a COLD process stages or settles** (`background_write_mls_bin_if_unchanged_and_cold`, the
  key-group join's writer). In a process whose foreground manager is loaded
  (`live_manager_in_process`), that manager persists over `mls.bin` at its next resume or checkpoint
  and would erase the stage while the server holds the commit. The prepare refuses `warm-process`
  and sends nothing - the app's own load answers the request, and the newcomer re-asks every 60 s; a
  settle in a process warmed inside the round trip is `left-to-foreground`, whose loaded state holds
  the stage. The stage's ledger entry is written under the same hold of the `mls.bin` write lock as
  the stage, and the state reset's sweep (`end_native_session`, through `remove_mls_state_held`)
  holds that lock, so it removes both or neither. The entry names its commit's digest, so a settle
  forgets its own stage and never a later one of the same group. The warm mark is STICKY for a
  signed-in session (set by the foreground load, cleared only when the native session ends -
  `end_native_session`, 2026-10-27), so a process Android keeps alive refuses every background
  Welcome, and the refusal is read BEFORE the add lock and the KeyPackage fetch
  (`welcome_request_refused_before_the_lock`, from two flags, #4297), so a warm push costs no round
  trip and holds no lock. By construction the warm refusal rate is 100 %, so it needs no measure;
  the share of pushes reaching a warm process is a field number no log carries. The old-PIN
  recovery installing bytes it read before a cold stage write is the backlog entry
  `mls-state-ownership-native-checkpoint-and-resume` (its old-pin-recovery section).
- **What the background cannot settle, the foreground does - and nothing waits.** No answer read, a
  busy state lock, a foreground that started or wrote inside the round trip: the stage stays in
  `mls.bin`, and whoever loads it next holds it. The foreground settles it as it settles its own
  commits (`settleUnresolvedCommits`, at connect, before a send in that group, and after a resume
  reload that installed a new state): it resubmits the recorded commit, the gate answers an accepted
  one `duplicate`, and it merges - then sends the Welcome its record owes (`excludeDeviceIds` and
  `keyPackageDevices` name the admitted device; the intent is pinned on both sides by
  `src/lib/mls-client/test/fixtures/background-welcome-intent.json`). The joiner refuses the second
  copy of a Welcome it already took. A group holding an unsettled stage is not answered again
  (`commit-pending`), and the background outbox seals nothing in it (the entry stays queued).
- **The KeyPackage is bound to the requester, as the foreground's Add binds it.** The phone hands
  Rust the `userId:deviceId` the push named (`WelcomeRequest.requester`). A package whose credential
  names another device, or that device under a key the phone never pinned for it, is refused BEFORE
  anything is staged (`MlsManager::key_package_verdict`, the check the Add re-runs). The answer's
  reason is the skip's wire name: `identity-mismatch` or `signature-key-changed`, logged at ERROR.
  Pinned by `a_substituted_key_package_is_refused_on_the_background_path` and
  `a_key_package_under_an_unpinned_key_is_refused_on_the_background_path`.
- **No catch-up and no retry.** The background never applies the group's commits to `mls.bin` (the
  foreground's replay owns that, and what it does around a commit); a stale phone is refused, and the
  request is left to the foreground or another member. An `epoch_mismatch` whose server epoch is
  AHEAD of the base (never a base at or past a lagging counter) is recorded in
  `welcome_request_stale.json` against the digest of `mls.bin`, so the newcomer's re-ask every 60 s is
  not answered again from the same bytes; any write to `mls.bin` lifts it. A refused TARGET
  (`welcome_target_unknown` / `welcome_target_not_member`) is remembered the same way, for that target
  alone (`{group}|{userId:deviceId}`), so a holder does not commit and get refused on every ask; a
  target admitted later is answered from the next bytes, or by another holder or the foreground. The memo of a refusal is written
  against the bytes the clear WROTE, which are the bytes the next request is answered from. Deleting
  the MLS state (`remove_mls_state_held`, under the teardown's hold) sweeps the memo and its `.tmp` with it - and deletes
  `mls.bin` after them, so a sweep that fails part-way leaves the state intact for the next reset to
  finish; the owner record
  (`mls.owner` and its `.tmp`) goes after `mls.bin`, so a failed removal never leaves a state nobody
  is named for.
- **The newcomer heals on its own cadence**: `requestReAdd` re-asks every 60 s while its app is open
  (external join first, then `welcome_request`), so it joins as soon as a base is published again or a
  member with a current state answers. A shut, stale phone alone never serves it.
- **The base of the new epoch travels with the commit** (COMM-22), as the foreground's does: the
  prepare exports it (`add_members_bulk_with_base`), the phone sends it as `groupInfo`, and
  `validateCommit` publishes it in the advance's own transaction. So an accepted background add never
  leaves the published base one epoch behind, whether or not the phone's install then succeeds.
- **An accepted commit always has its Welcome.** The route hands the Welcome to `validateCommit`
  (`ValidateCommitBody.welcome`), which holds its target to `sendWelcome`'s bar (a registered device,
  on the roster or entitled by social-service) BEFORE the epoch moves - a refusal is a typed
  `welcome_target_unknown` / `welcome_target_not_member` 409 - and writes the Welcome row in the
  advance's own transaction, then delivers it from that row. The Welcome used to be queued by a second
  call after the advance; when that failed, the newcomer sat in the tree with no Welcome, every holder
  then answered it `already-member`, and nothing durable recovered it. A failed realtime delivery now
  costs nothing: the row is the delivery, and the device takes it on its next pull.
  `welcome` is the background route's alone: `POST /mls/commit` hands the gate an allowlist of the
  fields `submitCommit` sends (`foregroundCommitBody` in `messaging.controller.ts`), so a foreground
  body carrying one stores nothing. And **every path that ends a device's membership deletes the
  Welcomes still queued for it, in the transaction that ends it**, through one helper,
  `endDeviceMemberships` (`utils/group-membership.ts`): a device pulls its queue whatever the roster
  says, so a Welcome left behind would let it enter the epoch it was built for. The paths: a removal
  or self-leave (`removeGroupMember`), a key-group eviction - community kick, leave, salon removal -
  (`evictFromDistributionGroup`, whole queue), account erasure (`deleteUserData`, whole queue), a
  deleted, revoked or collected device (`purgeDeviceFootprintRows`, whole queue), and the three device
  routes `DELETE device-memberships/...` and `force_leave`. Deliberately NOT: a kick back to
  `pending` and the cron's purge of a stale pending seat, where the person stays on the roster and a
  queued Welcome is the Add the device is owed. The helper refuses an empty or missing `userId`, and
  an empty `deviceId` or `groupId` when the scope names one, because a criterion left out of a delete
  widens it to every row.
- **A removal and a Welcome store serialise on the target's roster row.** `addGroupMember` and
  `removeGroupMember` take the group's seat lock, then `dm_group_members`, then (on a removal the
  membership interval and the queued Welcomes, then) the device rows - the add, since ADM-3, only
  re-reads an ADMITTED seat there and writes device rows, enrolling nobody but the group's CREATOR, into an
  empty roster ([the creation bootstrap](#the-creation-bootstrap-admits-the-creator-alone-migration-042-2026-10-29)) -
  and "empty" and "creator" are decided by a re-read under the seat lock taken EXCLUSIVE for that one
  case, so anyone else is answered `409 MEMBER_NOT_ADMITTED` with nothing written
  (`add-enrolment.integration.spec.ts`)
  ([mls-protocol](../protocols/mls-protocol.md#the-commit-is-the-one-writer-of-a-new-person-adm-3-2026-10-25)). Two transactions that take the same rows in the same
  order wait for each other instead of deadlocking (`members.controller.lock-order.spec.ts` reads
  that order off the SQL the real TypeORM builder generates, via `testing/recordingDataSource.ts`;
  it cannot run two live sessions, so it proves the order and not the wait). Both Welcome stores -
  `validateCommit`'s transaction and `sendWelcome`'s `enqueueForLiveGroup` - re-read the target's
  `dm_group_members` row `FOR SHARE` after the group row and before writing (`lockWelcomeSeat`).
  If the removal committed first, the row is gone and the store is refused `welcome_target_not_member`
  with nothing written. If the store got there first, the removal waits on that lock, then deletes
  the Welcome it just stored. A key-distribution group has no roster row on this side (social-service
  holds its roster), so its target is checked by the entitlement read instead.
- **The commit is fanned out once.** `validateCommit` fans an accepted commit out itself; the route used
  to broadcast it a second time.
- **What the phone does with the answer is decided in `BackgroundWelcomeAnswer.apply`**, behind a
  `StagedWelcome` seam the JVM tests drive: a merge or a clear that finds the MLS state lock busy never
  ran, and the stage is left to the foreground (`stage left in mls.bin (lock busy)`).
- **The state refuses what its index allows.** The WebView keeps an index of the groups holding a
  staged commit, and a resume reload swaps the state under it. So the index is dropped BEFORE the
  swap, and the native send (`envoyer_message_bytes`) refuses, typed, a group whose state holds a
  staged commit (`Scellement::CommitPending`, `StagedCommitPendingError`): `sendMessage` settles it
  and seals once more, or answers `CommitOutcomeUnknownError`. The background outbox holds such a
  group without spending a slot of its batch (`maxAttempts` counts only the entries attempted).
- **Every stage is traced to its end.** The prepare names the stage in `background_stages.json`; a
  settlement by the background forgets it; the foreground's next load reports each one left
  (`report_background_stages`): `found in the loaded state` (settled by resubmission), `already
  merged`, or `is ABSENT from the state this foreground keeps` at ERROR.
- **What is left open:** the foreground's checkpoint is a BLIND write (`write_mls_state_blob`). A live
  manager that never loaded the stage - a resume reload refused as `live-ahead` (which then persists
  the live state) or as an epoch regression - writes over it, and an accepted Add is then held by the
  server and not by this device. Staging only in a cold process closes that for a process warmed
  BEFORE the prepare; what is left is a process warmed inside the round trip, whose load read the
  stage, and a manager that then never re-reads the file. It is SAID, not prevented: before the
  persist - whether or not a stage is noted, since a Welcome received in the background joins a group
  with nothing in the ledger - `... ERASES` at ERROR
  with the counts and group prefixes of the stages and later epochs the file holds; at the
  background's answer, `ACCEPTED AND NOT HELD`; at the next load, `is ABSENT`. The device recovers
  through the usual ladder. The same write loses any background advance, not only this one; it is its
  own work package
  ([backlog](../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---wp-checkpoint-cas-one-owner-of-the-mls-state-per-process-handed-over-by-the-platform-nothing-built)).
  iOS has no background re-add (its branch was unreachable and is deleted).

### A key-group frame is stored once (migration 034, 2026-10-22)

**Measured on production 2026-10-21:** each key-group payload sat in 31 `queued_message` rows on
average, and the key groups held **883 MB of a 1.5 GB queue**
([dm-vs-community-encryption](../protocols/dm-vs-community-encryption.md#where-each-system-can-improve)).
The ciphertext of one fan-out is the same for every seat, so it is now stored once.

**The per-device row is still the DELIVERY RECORD, and nothing a device sees changed.** Its `id` is
what the device ACKs, what a push names (`queuedMessageId`, `fetch-proto`), what the deferred push
checks, and what the client deduplicates on. Its `createdAt` is what the pull pages on. So the
record keeps every column. On a key-group fan-out its `proto` is NULL and `payloadId` points at one
`queued_payload` row (`groupId`, `proto`, `createdAt`). All the code is in
[`utils/queued-payload.ts`](../../../apps/chat-delivery-service/src/utils/queued-payload.ts):

| Step | Function | What it guarantees |
| --- | --- | --- |
| Decide | `sharesPayload` | A key-distribution group (community or salon), at least 2 records, the same `proto` on all of them, no Welcome. A DM, a group conversation and a single addressed seat stay inline |
| Write | `saveWithSharedPayload`, from `enqueueForLiveGroup`, **only while `QUEUED_PAYLOAD_SHARED_WRITES=true`** (OFF as shipped, see below) | The payload and all its records in ONE transaction, under the `dm_groups` row lock the send already takes. The records come back with `proto` set in memory, because the realtime envelope is built from them. OFF, the fan-out is the inline per-seat write every release has made |
| Read | `materializeDeliveries`, from `fetchMessages` (per chunk, before the byte budget) and `fetch-proto` | The payload is JOINED in the statement that reads the record (`q.payload`, a many-to-one with no foreign key), so the pair is one snapshot and cannot race the collector. The function puts `proto` back and REMOVES `payloadId` and `payload`, so the pull's JSON keeps the shape every shipped client parses. The pull pages with SQL `OFFSET`/`LIMIT`: TypeORM's `skip`/`take` would turn the join into a second query. A record whose payload is missing is logged as a `[PAYLOAD] MISSING` error and WITHHELD - never served as an empty frame, which the device would ACK, deleting the only evidence of the loss; `fetch-proto` answers it as absent |
| Collect | `collectUnreferencedPayloads`, hourly after the 90-day retention delete | `DELETE ... WHERE NOT EXISTS` a record pointing at it, in one statement. This is an allowlist based on durable state, never on age |
| End a group | `deleteGroupOwnedRows` | `queued_payload` is in `GROUP_OWNED_TABLES`, right after `queued_message`, so a group's payloads go with its records in the same transaction, and orphan discovery sees them |

**Why one collector is enough, and what would break it.** A payload's reference set only shrinks:
all its records are inserted in the transaction that inserts it, and nothing ever adds a record to
an existing payload. So "no record references it now" means no record ever will. Every path that
deletes RECORDS (an ACK, `purgeDeviceFootprintRows`, the retention, an account erasure, the internal
deletes) never touches a payload. Whichever of them removes the last record, the next hourly pass
takes the payload. The cost is that a payload can outlive its last record by up to an hour. **A
future writer that points a new record at an existing payload breaks this argument** and must take
the payload row `FOR SHARE` to restore it.

**No backfill, no transition logic.** Rows written before migration 034 carry their `proto` inline
and `payloadId` NULL. That is exactly what every reader already serves, so they stay correct untouched
and leave the queue by ACK or retention as before. There is no foreign key, like every other column
that joins this service's tables.

**THE READERS SHIP FIRST, AND THE WRITER IS A SWITCH THAT SHIPS OFF.** Once a shared record
exists, its `proto` column is NULL. An image older than the readers does not join `queued_payload`,
so it would serve that record as an empty frame, and the device would ACK it away: the message is
lost, silently - and re-running an older release IS the documented rollback. So the release that
carries migration 034 carries the join, `materializeDeliveries` and the collector, and writes NOTHING
shared: `enqueueForLiveGroup` calls the writer only while `QUEUED_PAYLOAD_SHARED_WRITES` is `true`
(`readSharedPayloadWrites` in `utils/queued-payload.ts`, read once at boot; unset or `false` is OFF,
anything else stops the boot). The key is a `literal:false` row of
`infrastructure/deploy/env-manifest.tsv`, passed by both estate compose files.

**Turning the writer on is a code change in a LATER release, never an operator flip.** Once the
release carrying the readers is the STABLE in production (so every image a rollback can land on reads
the join), a pull request changes that manifest row to `literal:true` and the matching expectation
of `.github/scripts/tests/deploy-env.test.sh`; it ships in the next pre-release, then the next stable.
From then on a rollback may go back as far as the readers' release and no further.

**The migration sets `lock_timeout = '5s'`** (`migrations.lock-timeout.spec.ts` asserts it for 034
and 035). `ADD COLUMN` takes ACCESS EXCLUSIVE on `queued_message`, the service's busiest table, and
every send would queue behind it while it waits. A timeout fails the deploy instead, and a re-run is
safe because every statement is idempotent. The `payloadId` index is PARTIAL (`WHERE "payloadId" IS
NOT NULL`) and built `CONCURRENTLY`, which the runner allows: `infrastructure/lib/migrations.sh`
feeds the file to psql on stdin with no `--single-transaction`. A concurrent build that fails leaves
an INVALID index under its name that `IF NOT EXISTS` would keep for ever, so a `DO` block drops an
invalid leftover first (a plain `DROP INDEX`, an instant under the same timeout).

**Where it is tested.** `queued-payload.integration.spec.ts` runs against the production Postgres
digest in CI's `test-chat-delivery-integration` job, which fails if any integration spec of the
service did not run or was skipped; it applies the migration statement by statement over one
session, as psql does, over an INVALID leftover, twice. The pull also orders by `q.id` after
`createdAt`, so records sharing a timestamp page in a total order: `messaging.pending-page.spec.ts`
fails without it (a fake that orders by nothing it was not told), because a quiet PostgreSQL happens
to repeat its tie order and passes either way.

**What the reports count.** `reportQueueDepth` sizes a shared record by its payload
(`LEFT JOIN queued_payload`), because draining it costs the device the whole payload. The admin
storage panel lists `queued_payload` beside `queued_message`.

**Scope is the key groups only, deliberately.** That is where the bytes are. A group conversation
of 109 seats has the same shape, and widening `sharesPayload` to it is a one-line change once its
queue is measured. A DM (2 to 5 rows) would pay a second row and a join for almost nothing.

Pinned by `queued-payload.spec.ts` (the switch, the decision, the write shape, the read shape),
`messaging.send-race.spec.ts` (the same fan-out OFF, ON, and a bad value refusing the boot) and
`queued-payload.integration.spec.ts`. The integration spec runs against PostgreSQL through the
service's own `sendMessage` (booted ON, and once OFF), `fetchMessages`, `acknowledgeMessages`,
`purgeDeviceFootprintRows`, the retention cron and `reportQueueDepth`, and it is gated on
`CHAT_DELIVERY_IT_DATABASE_URL`.

### A roster seat is not a key, and only a Welcome tells the two apart

`addGroupMember` writes a `dm_device_group_memberships` row with `status: 'pending'` for **every**
device of the invited user that holds a `KeyPackage` in the retention window. The Welcome, on the
other hand, only reaches the devices the inviter's `addMembersBulk` actually managed to add - a
device whose KeyPackage the WASM layer rejects lands in `skipped` (device + typed reason) and is dropped there. The
two counts are written by different actors and nothing compared them, so a device could hold a seat
on a group's roster it had never been given the keys for: present in the roster, receiving nothing,
notifying nothing. `warnSkippedKeyPackages` logged it in the **inviter's** console and nowhere else,
which is the one place nobody reads - a correct mechanism with no report.

It was found by hand, a day late, exactly as the rule predicts. A member created a new DM on
2026-09-01; the peer's phone got its pending row at `20:45:47.420` and **no `queued_message` with
`isWelcome = true` was ever written for it**, while the account's four other devices each got one.
It sat stranded for **3 h 41**, until the phone healed itself by external join at `00:26:54` and
republished its key package at `00:53` with 39 one-time key packages. The peer read the message on a
web session and got no notification on his phone, which is how the defect surfaced at all.

`reportStrandedDeviceMemberships` (hourly, added 2026-09-01) closes the gap on the server, where
both facts are known. It selects the `pending` rows older than `STRANDED_PENDING_MEMBERSHIP_MS`
(1 h - long enough that an ordinary invitation in flight is never counted) and partitions them with
ONE grouped query against `queued_message` on the pair the row cannot carry by itself: **is a
Welcome actually queued for this device AND this group**.

- **awaiting a queued Welcome** - healthy. The Welcome exists, the device is simply offline. Logged,
  never warned; this half is the population the WARN would otherwise drown in.
- **no Welcome ever queued** - the defect, and since 2026-09-04 it is **split again**, because that
  footprint has two opposite causes wanting opposite fixes:
  - **never added** (`kickedAt IS NULL`) - the device was registered onto the roster and its
    KeyPackage was skipped, so it was never in the MLS tree. WARNed. The reader's next stop is the
    inviter's KeyPackage handling, and the line now carries it: **the inviter's typed reason**
    (2026-12-07). After an accepted Add, `BaseMlsService.addMembersBulk` posts the `skipped` list to
    `POST mls/invitations/skipped` (`MlsDeliveryApi.reportSkippedKeyPackages`, best effort, logs and
    never throws). The server validates each reason against the closed allowlist
    (`utils/skipped-key-package-reason.ts`, refused 400 and logged otherwise - never read out of a
    message), requires an admitted member, and writes `dm_device_group_memberships."skippedReason"`
    (migration 063, additive and nullable) on the PENDING seat only. Every writer that moves the seat past
    that Add clears it (promotion, the commit's admit and its Welcome seat, activation, demotion): a reason
    answers the Add that refused the package. THE ROW RECORDS NO INVITER, so any admitted member may write
    a reason on any pending seat of the group, and the worst case is a mislabelled hourly breakdown (an
    accepted limit: closing it needs a column, a migration this change does not carry). The report prints `By the inviter's reason:
    expired=2 invalid-signature=1 unreported=3` (`skippedReasonBreakdown`); `unreported` is a seat no
    inviter reported (an older client, a failed report), itself a measurement. The client cannot say
    last-resort vs one-time (the extension is unreadable on a refused package), so that split stays
    out of the column.
  - **kicked with no re-add** (`kickedAt IS NOT NULL`) - a member REMOVED this device's stale leaf
    and undertook to Add it back, and the Add threw. The device WAS in the tree. Logged at **ERROR**,
    because this is a failure rather than a state, and it is the ONLY place it is ever reported: the
    `addMember` fails on the answering device, which is a phone, and the failure is swallowed there.
    Dated by the KICK rather than by `updatedAt` - the age that matters is how long the promise has
    been outstanding.

  Both halves name the oldest `STRANDED_MEMBERSHIP_REPORT_TOP_N` as `deviceId@groupId(ISO)`, because
  a count cannot be chased and a device id can. Since 2026-11-13 they name only the devices no
  earlier run accused with the same set of seats ([each item is accused once](#each-item-is-accused-once-report_accusations-migration-049-2026-11-13));
  the partition LOG line above is still printed every run, because it is a measurement.

**THE SKIP NOW NAMES ITS OWN CAUSE, IN THE INVITER'S LOG (2026-10-04).** `add_members_bulk` returns
`skipped: { index, reason }[]` and `reason` is `SkippedKeyPackageReason` (`mls-core/src/lib.rs`),
classified at the throw from the openmls `KeyPackageVerifyError` variant by an EXHAUSTIVE match -
never from a message: `undecodable`, `expired`, `not-yet-valid` (the minter's clock is ahead),
`missing-lifetime`, `invalid-signature`, `unsupported-protocol-version`, `malformed`, `internal`
(openmls or THIS device's clock). It crosses the WASM boundary as `{ index, reason }` objects and
Tauri serialises the same struct; `addMembersBulk` maps it to `skipped: { deviceId, reason }[]`
(the old `skippedDeviceIds` is gone, every consumer migrated: `groupCreation.ts` x3 through
`warnSkippedKeyPackages`, and `admitNewcomer.ts`), and both print ONE line per reason.
**Last-resort vs one-time is NOT knowable on the client**: the `LastResort` extension sits in the
payload `KeyPackageIn` keeps private until `validate` succeeds, and a refused package never does -
and the server hands over a bare `keyPackage` string. The server's own `[KP] one-time pool EMPTY`
line (it chose the row) is the witness for that half. **What is still missing is the SERVER half**:
the hourly report partitions on the queue, not on the reason, because nothing sends the reason
there - that is a new write path and a table, so it stays in the [backlog](../backlog.md).

`kickedAt` is what makes that split possible, and it is a column written to answer exactly that one
question - never a second `updatedAt`, which moves for every write and would read an invitation, a
Welcome queue and a demotion as the same event. It is **set** by `kickStaleDevice` and
`kickStaleUser`, the only endpoints that reset a live membership (one instant for a whole batch,
because one Remove commit reset all of them), and **cleared** by the three writes that answer the
question the other way: `queueWelcome` (a Welcome exists, so the re-add landed),
`activateDeviceMembership` and `updateInvitationStatus('active')` (the device is in). A demotion to
`pending` does NOT clear it - that is a step towards cleanup and promises no Add. Left uncleared,
every successful kick-and-re-add would be reported as a failed one; never set, the ERROR half counts
zero for ever and reads as health, which is why the write sites have their own spec
(`invitations.controller.kick-marker.spec.ts`) rather than being covered only through the report.

**It cannot be backfilled**, and is not: null is the honest reading of "no kick is recorded" for
every row that predates the column, so the first passes after the deploy report the standing backlog
as *never added* and the split becomes exact as the population turns over.

It deletes nothing - `purgeOrphanedMemberRows` and the fourteen-day queue retention still own that -
and the point of the hour-scale threshold is that the report names these rows about thirteen days
before the purge erases the evidence that would explain them. `app.controller.stranded-memberships.spec.ts`
pins the partition, the threshold boundary and the shape of the WARN; as with `reportQueueDepth`, a
mocked repository never parses SQL, so the builder's output is verified only by the deploy log.

### The commit log is observed hourly: a re-key RATE and any HOLE (`reportCommitLogHealth`, 2026-10-04)

The fifth hourly report, purely a report (deletes and repairs nothing, and could not: a missing
commit is ciphertext only its author held). It exists because DM `7da231f8` took **129 epochs in six
days** - 16 commits in 48 minutes from one web session - and lost epoch 121 for good, while nothing
counted commits per group and nothing looked for a gap; a user's impression found it four days late
(the four defects behind it are fixed, story in `CHANGELOG.md`). Scheduled hourly, in
`runInitialSweep` after `pruneExpiredCommitLog`, cleared in `onModuleDestroy`; pinned by
`app.controller.commit-log-report.spec.ts` (what it says, the threshold boundary, the SQL's span
and that it is one grouped query - a mocked repository cannot execute the SQL itself).

- **Rate.** One query over the last hour of `mls_commit_log`, grouped by `(groupId, senderDeviceId)`
  then by group. Every hour it LOGs the whole distribution - `per group p50/p90/max` and `busiest
  single committer per group p50/p90/max` - so the predicate can be re-measured from the log alone.
  It WARNs, one line, only for groups where **one device** made `COMMIT_RATE_WARN_PER_DEVICE_HOUR`
  (8) or more commits, naming the committer, how many devices committed and the epoch. **Per
  committer, not per group**: a community taking ten newcomers records ten commits by ten devices
  (growth); the churn this watches is one device re-keying repeatedly (the incident ran ~20/h).
  **8 is set from the mechanism and the incident, NOT from a measured population** (no production
  access from the session that wrote it): the first hourly distribution lines are the measurement,
  and the constant's doc says what to compare it against. The 12-commits-in-2h14 phone of the same
  incident stays under it on purpose.
- **Hole.** ONE query (window `LEAD` over the log, `GROUP BY` group, `HAVING BOOL_OR(gap)`) for any
  epoch in `[min(baseEpoch), activeEpoch - 1]` with no row, ERROR, one line, newest hole first, and
  only for the holes no earlier run accused in the same state ([each item is accused once](#each-item-is-accused-once-report_accusations-migration-049-2026-11-13)) -
  before 2026-11-13 the eleven permanent holes of 2026-08-29..31 were re-printed at ERROR every hour. The floor is the oldest RETAINED commit,
  because `pruneExpiredCommitLog` trims from the bottom and a trimmed floor is not a hole (the same
  distinction `getCommitsSince` makes with `belowFloor`/`gapAt`). Unlike `getCommitsSince`, which only
  names a hole when a lagging device asks across it, this names it the hour it exists.
- **Not a counter on the fanout, and why that is covered.** The backlog also asked for a counter of
  sends undecryptable by construction. Today the one such class the server can see - an application
  frame from a device whose membership is not `active` - is **refused** (`403 sender_not_active`, in
  `sendMessage`) and the refusal already logs at ERROR, `[SEND][trace] REJECT sender_not_active
  group= device= status=`, once per refused send. A refused send writes **no row**, so its count
  cannot be derived from durable state, and a new in-process counter would reset on every deploy -
  a clock-and-memory stand-in for a log line that already accuses. The other half of the original
  incident class, frames emitted between a device's own commit and its acceptance, is the client's
  `epochSendBarrier` and the server has no fact distinguishing those frames. So the evidence for
  both is the ERROR line plus this report's rate line (the churn that makes them fire).

### Each item is accused once (`report_accusations`, migration 049, 2026-11-13)

**Why.** The hourly reports name PERMANENT states. The production sweep of 2026-11-13 found
`reportCommitLogHealth` printing `11 group(s) have a HOLE` at ERROR every hour (every hole dated
2026-08-29..31), `reportSingleHolderGroups` `2 conversation(s) have NO holder` at ERROR (both closed
since 2026-10-14, at epoch 1) and 12-13 single-holder conversations at WARN, and
`reportStrandedDeviceMemberships` 11 devices at WARN - 24 identical lines a day each. An ERROR
repeated hourly about a state that cannot change is the line a reader learns to skip, so the NEXT
real hole would have been the twelfth name in it.

**What a report prints now.** Each of the four reports below hands every item it found to
`settleAccusations` (`utils/report-accusations.ts`) with a FINGERPRINT of the state that makes it
accusable, and prints at its level (ERROR or WARN, unchanged) only the items no earlier run accused in
that exact state, with the evidence the line always carried plus `(not accused before in this state;
N ... accused earlier, unchanged)`. An item that changes state is accused again; an item the report
stops naming leaves the ledger and is logged ONCE at LOG (`... no longer reported (healed, or gone with
their group) and leave the ledger: <id>(<state>, accused <ISO>)`). Every LOG line that is a measurement
(the stranded partition, the commit-rate distribution, the all-clear lines) is unchanged.

| Report (`report` column) | Item | State accused - and what is deliberately NOT in it |
|---|---|---|
| `reportCommitLogHealth` holes (`commit_log_hole`) | group | `first hole <epoch>, <n> missing` - not the head or the floor, which move with every commit and prune while the hole stands still; a hole that grows is accused again |
| `reportSingleHolderGroups` (`holders`) | group | `holders 0` or `holders 1` - not the epoch; a conversation that loses its last holder goes 1 -> 0 and is accused again, at ERROR |
| `reportStrandedDeviceMemberships` (`stranded_device`) | device | its stranded seats, sorted, each `groupId:never` or `groupId:kicked` - a device whose seats change (one more, one fewer, never-added turned kicked) is accused again with every seat |
| `reportStaleExternalJoinBases` (`stale_base`) | group | `base <base>/<head>, head commit recorded` (or `absent`) - not the age, which grows by itself |

**The daily line.** `reportKnownAccusations` (24 h, and once in `runInitialSweep` after the reports)
prints ONE LOG line per report, zero included: `<report>: daily summary - N <items> already accused,
unchanged since <newest accusation> (first accused <oldest>)`. It reads the table, so it is correct
whenever it runs; a missing line means the summary did not run, never that nothing is known.

**The ledger answers ONE question.** A `report_accusations` row (`report`, `itemId`, `state`,
`accusedAt`; primary key `(report, itemId)`) says "this item was accused in this state" and nothing
else - never "this item is broken": the report's own query answers that every hour, from the tables
that hold the fact. Reading the ledger to decide what is broken would silence the trigger it
de-duplicates (CLAUDE.md, "durable state answers only THE QUESTION IT WAS WRITTEN FOR"). No clock
decides anything: a state is re-accused when its fingerprint changes, never because time passed, and
`accusedAt` is printed, never compared.

**Two replicas, one accusation.** The claim is ONE statement - `INSERT ... ON CONFLICT (report,
"itemId") DO UPDATE SET state = EXCLUDED.state ... WHERE report_accusations.state IS DISTINCT FROM
EXCLUDED.state RETURNING "itemId"` - so of two replicas running the same report, only the statement
that wrote the row gets it back and accuses; the release is one `DELETE ... RETURNING`, so an item
that left is logged by the one replica whose delete took it.

**The first run after the deploy** finds the table empty and accuses every current item once - the
last time the known ones appear at ERROR or WARN. Rows are bounded by what the reports name: a group
purged or a device erased with its account leaves the report, and so the table, the next hour.
Migration 049 is additive (a new table, not held); a rollback is safe because no earlier release reads
it, and `DROP TABLE report_accusations` undoes it (the reports then accuse every item once more).

Pinned by the four report specs (`app.controller.{commit-log-report,holder-report,stranded-memberships,stale-bases}.spec.ts`:
first sighting accused, same state not re-accused, changed state accused again, an item that left
logged once) on `testing/memoryAccusationLedger.ts`, and by `utils/report-accusations.integration.spec.ts`
against PostgreSQL (the migration and its replay, the claim and release semantics, two replicas
claiming at once, the daily summary, and `reportCommitLogHealth` end to end over a real hole).

### A silent reader learns its seat from the groups list (additive, 2026-10-04)

`reportStrandedDeviceMemberships` names the population; `recoverRosterDisagreement` repairs the
device that tries to SEND (the refusal is its proof). A device that holds the tree and never sends
produces no evidence, so the fact travels on the read every device already makes on every connection:
`GET /api/mls/users/:userId/groups` carries `deviceMembership` on each row - `{ status, welcomeQueued,
addInFlight, admitted }` for the device named by the `X-Canari-Device` header (the same self-asserted
header the other device-scoped reads use), or `null` when the header is absent (an older client) or
the device has no row. `welcomeQueued` / `addInFlight` are the two facts of
`GET /device-memberships/...`, read by ONE helper (`utils/pending-membership-facts.ts`, two queries
for the whole set); `admitted` is `admittedAtEpoch IS NOT NULL` - a commit admitted the device and its
Welcome is owed, a window the add lock does not cover on every path. The row is `[USER_GROUPS] ...
stranded=N` on the log when any seat is pending with all three false. Client side:
[mls-recovery-ladder](../protocols/mls-recovery-ladder.md#a-silent-reader-is-handed-to-the-roster-repair-by-the-groups-list).

### An invitation-link ask is announced to every online member, and so is its outcome (2026-10-25)

`utils/join-ask-announce.ts` is the one place both frames are built. The audience is every `active`
device row of every ADMITTED seat (`ADMITTED_SEAT`, so an awaiting seat never hears another's ask),
minus the asker. Each device gets ONE Redis script (`publishIfAddressable` with `JOIN_ASK_CAPABILITY`,
`services/addressing.ts`) that checks the presence key (`devicePresenceKey`, the one implementation,
shared with `messaging.service.ts`) and that every live session declared `join-ask-1` - read from the
gateway's twin hash `addressing:join-ask:*` (`JOIN_ASK_PUBLISH_LUA`), never from the history value,
which stays what every shipped chat-delivery compares whole - and publishes in the same call; all
devices go concurrently. A retired replica finishes the join-ask work in flight when its drain reaches
`beforeExit` (`finishJoinAskWorkInFlight`, a fixed set read once - never work started later), and the
stale-pending cron is ONE tracked unit from its first read (`trackJoinAskWork`), so a SIGTERM during
it cannot leave an ask expired unannounced. A publish that never returns is bounded by the release's
own drain (`ROLLING_DRAIN_SECONDS`), not by a timer here. The commit door takes the asks it admitted
as soon as its transaction commits, so a later step that throws cannot lose their announcement. A device with a session that did not declare it - a build
older than these frames - gets nothing, so it never logs a frame no handler took. Each frame goes out
on the generic control path (`chat:messages`, `isWelcomeRequest: true`, `proto` = the JSON frame,
`requiresCapability: 'join-ask-1'`), which the gateway delivers only to sessions holding it.

Every frame carries `askId`, the awaiting seat's row id - the ask's identity, which the client settles
by ([mls-protocol](../protocols/mls-protocol.md#who-admits-a-new-person-2026-10-23)); the pending sweep
rows and the roster rows of an awaiting seat carry it too.

- `group.join_ask` from `acceptGroupInvite`, after the seat is written, beside the existing
  `welcome_request` to ONE elected device (that election now only answers a member's own devices);
- `group.join_ask.settled` with `outcome: 'declined'` from `declineJoinRequest` on `withdrawn`, and on
  `removed` (a seat that is not an ask, removed on the member's tree epoch - `askId` is then the seat's
  id, which clears the entries that hold no identity;
  [mls-protocol](../protocols/mls-protocol.md#who-admits-a-new-person-2026-10-23)), and from `removeGroupMember` on an awaiting seat removed by someone else; `withdrawn` when the asker
  removes their own awaiting seat; `expired` for each seat `expireUnansweredAsks` deletes; and
  `admitted` after the transaction in which `liftAwaitingAdmission` cleared a flag commits - the
  commit door and the Welcome door, which return the asks they lifted, so a second Add announces
  nothing.

Announcing is fire-and-forget (`dispatch`, tracked so `joinAskAnnouncementsSettled()` can await it in
tests): no caller awaits it, so no HTTP answer waits on Redis, and the commit door announces in its
`finally`, after the commit lock is released.

An offline member gets nothing and learns it at its next sweep (`GET mls/invitations/pending`); a
failed publish is logged `[JOIN_ASK]` at WARN and changes no outcome. The log is
`[JOIN_ASK] ANNOUNCED|SETTLED ... devices=N`. Client side and the race it settles:
[mls-protocol](../protocols/mls-protocol.md#who-admits-a-new-person-2026-10-23).

### A fulfilled invitation is retired by whoever can PROVE it, and a vouch does not replay

`getPendingInvitations` serves every `pending` row in the caller's groups, and the caller's first
question about each is whether the Add is already done. It answers that from its own MLS tree
(`leafIsInLocalTree`, in `frontend/src/lib/utils/chat/actions.ts`), because the routing table
answers a different question and a fresh-started device clears its routing rows while its leaf sits
in the ratchet tree.

**Until 2026-09-15 that answer was thrown away.** A leaf found in the tree was skipped - correctly,
since re-Adding it inflates the epoch, invalidates the queued Welcome and starts a kick/re-add
churn - and the `pending` row was left exactly as found. So every member of the group re-derived
the same answer on every sync, for ever. Production on 2026-09-15 held **104 pending rows across 47
groups and 55 devices, 98 of them older than a day and 19 of them thirteen days old**, and one
client's startup trace spent 25 of its 31 invitations printing `already in tree - skip`.

The endpoint that retires a row had authorised this since it was written - *"any active member of
the group vouches that another user's device is already in the shared MLS tree ... it only stops
`getPendingInvitations` from re-serving a device provably already in the tree every sync"* - and no
caller was ever written for it. The authority argument holds precisely: the same local tree read is
**already** trusted for the more dangerous decision, which is not to Add. Vouching risks nothing
the skip does not. It is best-effort and re-driven; a refusal leaves the row pending and the next
sync says it again, which is what every sync did before.

The two callers of `status: 'active'` - a device reporting on ITSELF, a member VOUCHING that the
leaf is in the tree - used to differ on one flag: only the self-report replayed the pending window
(DF2), because only it fixes a moment the device could decrypt from. DF2 is deleted (2026-09-28),
so both now make the same call through the one writer; `invitations.controller.vouch.spec.ts` pins
that, and that a non-member may do neither.

### A revoked device id does not come back for ten years

`DELETE /mls/devices/:userId/:deviceId` purges the device footprint **and** writes a
`revoked_device` row. The client deliberately restores the *same* device id after a reinstall
(`resolveDeviceId` reads `localStorage`, then `push_context.json`) - so the denylist and
re-registration meet on every reinstall of a deleted device.

The ban lapses after `DEVICE_REVOCATION_TTL_MS` (10 years, 2026-08-13). That is hygiene, not a
security parameter: a table that only ever grows is one nobody can reason about, and an identifier
retired a decade ago has no hardware left to come back on. **The bound is applied at the QUESTION,
not by the purge** - `activeRevocationWhere` at all six sites that ask "is this device banned" - so
a lapsed row stops banning whether or not `cleanupExpiredRevocations` has run; the daily job only
reclaims space. If the purge were what enforced it, a service that failed to run it would go on
banning devices it had promised to release and nothing would say so.

The write-side lookup in `deleteDevice` is deliberately NOT filtered by the window: it asks "have I
already got a row for this device", which has no age, and filtering there would insert a duplicate
the unique constraint rejects. Re-revoking refreshes `revokedAt`, so a device banned, un-banned and
banned again is banned from today - a second, deliberate revocation must never be born expired.

### A deleted device is told at once, and erases itself

The denylist is the DURABLE half of a revocation and would be met at the device's next login anyway.
It is not the immediate half, and a device its owner has just declared lost keeping a live session
until then is the wrong answer to what they asked. So `deleteDevice` also calls
`notifyDeviceRevoked`, which publishes a `device_revoked` control frame on `chat:messages` addressed
to that `userId:deviceId`. **No gateway change was needed**: `isWelcomeRequest` is that path's
generic "relay this base64 JSON to the device" flag and the inner `type` is what drives the client.

On the client, `onDeviceRevoked` fires and **confirms the revocation against the server before
destroying anything** - `GET /mls/devices/:userId/:deviceId/revoked`, over the authenticated
channel. A frame is a message, not an authority, and a total wipe is a destructive control. That
check answers `false` when it cannot reach the server, so a transport failure can never erase a
device: a status code is an answer, a transport failure is not.

Confirmed, the device is returned to a fresh install by `wipeDeviceToFactory` - MLS state, local
databases, cached responses, every stored preference, and the biometric key - then signed out. Three
steps in a fixed order: tear the session down, revoke the refresh cookie while the network context
still exists, then delete everything local, so nothing still running can write a key back after the
wipe. `IStorage.close()` exists for this: `deleteDatabase` does not fail on an open connection, it
BLOCKS, and a wipe that completes at some later moment nobody controls is not one you can assert on.

This is the immediate half only. A device that is offline when it is deleted learns at its next
login, from the denylist, exactly as before.

`registerDevice` (and the prekey upload, through the same `refuseRevokedDevice`) therefore refuses a
banned id with a 403 that says WHO banned it, read from `revoked_device.reason` (migration 040):

| `reason` | refusal | the client's answer |
| --- | --- | --- |
| `retired` - the install's own rotation abandoned the id (`DELETE ...?reason=retired`) | `{ code: 'DEVICE_REVOKED', reason: 'retired' }` | a fresh id (`DeviceRevokedError`, below) |
| `owner` - the owner revoked it from another device (a `DELETE` without a reason) | `{ code: 'DEVICE_REVOKED_BY_OWNER', reason: 'owner' }` | sign out and wipe (`DeviceRevokedByOwnerError` -> `onDeviceRevoked` -> `wipeRevokedDevice`), never a new id |
| NULL - a row written before the column | read as `owner` (`revocationReasonOf`) | the same wipe |

**The owner's cause is never downgraded, and the merge is ONE statement** (`upsertRevocation`: an
`INSERT ... ON CONFLICT ("userId", "deviceId") DO UPDATE SET reason = CASE ...`, which reads the
existing row under the conflict's row lock, so two deletes racing on one id cannot both read "no
owner" and the retired one win): a later `?reason=retired` on an id whose active ban is the owner's
keeps `owner`, and says so at `warn`; a lapsed ban starts over with the new cause. Any other `reason`
value is a 400 - a cause written wrong decides whether a device is wiped. **A distinct code for the owner, not a
field of `DEVICE_REVOKED`**, so a client older than it reads an unknown 403 and does not re-enrol; and
a client reads `DEVICE_REVOKED` WITHOUT `reason: 'retired'` (a server older than the reason) as the
owner's, said at `error` (`classifyRevokedDeviceRefusal`). The compatibility of both directions is in
[legacy-compatibility](../legacy-compatibility.md). An ended session cannot reach any of this: its
access token is answered anonymous at `/api/auth/verify`
([sessions](../sessions.md#an-access-token-is-only-as-alive-as-its-session-2026-10-25)).

**An owner's ban ends the device's sessions before the delete answers.** Once the recorded cause is
`owner`, the delete asks core-service to end every session bound to that device except the caller's
own (`endDeviceSessions` in `src/internal/device-sessions.ts`; the caller's `sid` comes from
`X-Session-Id`). Every way that call can fail is the typed `DeviceSessionsNotEndedError`, answered
503 and logged at `error` - never swallowed, never a success. The ban is already written and the
device already signalled (the signal is sent BEFORE this step, so its failure skips neither); the
panel still signs out the logins it shows for the row (`removeDeviceRow`), and whatever survives
stays listed - a login whose device is gone gets its own row - for the user's retry. A retirement
ends none. What a device-bound
ending does not reach is stated in
[sessions](../sessions.md#an-access-token-is-only-as-alive-as-its-session-2026-10-25).

Before
that check existed, registration succeeded and the device was then filtered out of `getUserDevices`
and resolved to a `null` KeyPackage by `resolveKeyPackagePayloadForDevice` - registered, absent from
its own device list, never invitable to a group, with no error surfaced anywhere. That silent state
was [WP-DEV-PANEL-1](../../../CLAUDE.md).

The client answers a RETIRED id by becoming a new device: `BaseMlsService.generateKeyPackage` catches
the typed `DeviceRevokedError` and calls `rotateDeviceIdentity`, which mints a fresh id, reloads
empty MLS state, persists it, and deregisters the abandoned id. Retried exactly once - a second
refusal is a server bug, not a state to keep rotating through. The MLS credential is
`userId:deviceId`, so a new id *is* a new device: local history is gone and every group must
re-invite it. That is the intended cost of a revocation being real.


### The creation bootstrap admits the creator alone (migration 042, 2026-10-29)

`POST mls/groups/:id/members` enrols ONE person itself: a group's creator, registering into the
still-empty roster right after `POST mls/groups` (`groupCreation.ts` calls `registerMember` for
itself before it creates the local MLS group, so the server names the group first). **The creation
bootstrap enrols the group's recorded creator (`createdBy`) and nobody else; a group with no recorded
creator is bootstrapped by nobody.**

- **The creation route records its AUTHENTICATED caller** in `dm_groups."createdBy"` (the HMAC-bound
  `x-user-id`, never a body field), in canonical form (`canonicalUserId`: trimmed, lower-cased, the
  form the guard verifies), and every comparison with it uses that form. A body `createdBy` naming
  another account is refused `403 MEMBERSHIP_NOT_ALLOWED` before any row is written.
- **It is INTERNAL**: `GET mls/groups/:id` strips it, and no other route returns a group row whole.
- **The bootstrap admits that account and nobody else.** `isCreationBootstrap` routes on it
  (unlocked), and `writePendingSeats(..., 'creator')` re-reads `createdBy` beside the roster under the
  seat lock taken exclusive, answering `not_creator` (the route's `409 MEMBER_NOT_ADMITTED`). Any
  other account is refused earlier, at the route's guard: `403 MEMBERSHIP_NOT_ALLOWED`, nothing written,
  and `[ADD_MEMBER] bootstrap REFUSED ... creator=<id|none>` at WARN.
- **A NULL creator is bootstrapped by nobody**, never admitted: every row written before migration
  042 (additive, nullable, no backfill, no default - nothing rewritten, nothing deleted), every
  key-distribution group (also refused earlier by `KEY_DISTRIBUTION_GROUP`). A group that already has
  members never takes the bootstrap.
- **An account erasure anonymises it** to `[deleted]` (`ACCOUNT_ERASURE_COVERAGE`), which matches no
  caller; the group lives on for its members.

Pinned by `add-enrolment.integration.spec.ts` against PostgreSQL (another account, the creator after
it, the legacy row, the locked `roster_taken` and the race at the writer), and by
`members.controller.blocks.spec.ts` / `messaging.one-active-writer.spec.ts` at the route.

## Refusal codes - one stable name per refusal a member can act on (2026-10-19)

A refusal's `message` is dev-facing English and a client never shows or branches on it. What it keys
on is the body's `code`, from ONE registry per service (`src/utils/refusal-codes.ts` here,
`src/common/refusal-codes.ts` in core-service; `refusalBody(code, message, extra)` builds the body),
and it words the code through Paraglide in `frontend/src/lib/utils/refusalCodes.ts`
(`describeRefusalCode(refusalCode(error))`). `refusalCodes.test.ts` reads both registries and fails
when a code is neither worded nor declared `TYPED_ELSEWHERE_CODES`. Codes are additive: the old
`message` text stays beside the code, so an older client reads what it always read and no shim exists.
A code is a contract - a rename is a new code plus the old one kept until `minClientVersion` drops
every client that reads it. Social-service keeps its own table ([social-service](social-service.md)).

| Service | Code | Status | Raised when | Worded on |
| --- | --- | --- | --- | --- |
| delivery | `DEVICE_REVOKED`, `DEVICE_LIMIT_REACHED`, `KEY_PACKAGE_IDENTITY_INVALID`, `KEY_DISTRIBUTION_GROUP` | 403/400 | already coded before this pass | typed flows, never a sentence |
| delivery | `USER_BLOCKED` | 403 | a block stands between two people (add, call) | call and add-member screens, neutral |
| delivery | `NOT_A_MEMBER` | 403 | invite link, roster read or notification setting on a conversation the caller is not in | share link, panel |
| delivery | `MEMBERSHIP_NOT_ALLOWED` | 403 | a non-member changes a roster | add-member |
| delivery | `INVITE_INVALID` | 404 | unknown, expired or revoked invitation | `/g/join/[token]` |
| delivery | `INVITE_NOT_A_GROUP` | 400 | invite link requested for a 1-to-1 | share link |
| delivery | `NO_ACTIVE_DEVICE` | 400 | the joiner has no usable key package | `/g/join/[token]` |
| delivery | `PIN_INCORRECT` | 403 | wrong current PIN, or the lost compare-and-swap | PIN change |
| delivery | `PIN_NOT_SET` | 400 | PIN change on an account with no PIN | PIN change |
| core | `BLOCK_SELF`, `BLOCK_TARGET_NOT_FOUND`, `BLOCK_LIMIT_REACHED` (+`max`), `NOT_BLOCKED` | 400/404/422/404 | the block list | settings, blocked people |
| core | `ADMIN_SELF_DEMOTE`, `ADMIN_SELF_CHANGE` | 403 | an administrator removes, or otherwise writes, their own right | no screen calls it yet |
| core | `USER_SEARCH_FILTER_REQUIRED`, `USER_SEARCH_TOO_LONG` (+`max`) | 400 | the directory with no filter, a search past 200 characters | `/directory` |

`MAINTENANCE`, `ACCOUNT_ERASURE_PENDING` and `ACCOUNT_ERASURE_BLOCKED` were coded in
`auth.controller.ts` earlier and are worded by the sign-in screen. **Not coded, on purpose:** header
and shape validation (`Missing X-User-Id`, `ids must be ...`: a client bug, not a member's), shared-secret
guards, push-token and link-preview failures (no screen words them), calls (held off, dev builds only),
Lydia payment errors ([WP-LYDIA-1](../frontend/modules/payments.md)), and anything in social-service, account
erasure, lives or reels.

## No platform-admin bypass on conversation data (owner, 2026-11-02)

**A platform global admin (`X-Global-Admin: true`) is a user like any other on a person's
conversations.** It cannot list someone's groups, read a roster it is not on, add or remove roster
rows, mint or settle invitations on a group it is not in, read a group's history, fetch or
acknowledge someone's queued messages, register a device or publish KeyPackages under someone
else's account, administer someone else's devices, or touch someone else's PIN. An admin who is not a member gets exactly the refusal any non-member gets.

**Why.** Each bypass was a door around the membership checks that protect the MLS tree. The sharpest
one: the roster-mutation check exempted an admin, so an admin could insert itself into a populated
group's roster, then pass the GroupInfo read and external-join - the self-join the check exists to
block. A device registered under another account is fanned out into every one of that person's
groups, and a KeyPackage published under it is the key that person's next Add uses. None of this
needs an admin to operate the platform.

**Nor another person's devices or PIN** (owner, the same day): each person manages their own
devices - metadata, the revoked flag, the one-time KeyPackage pool, the deletion - and their own
PIN - check, salt, status, change, reset - and an admin who is not that person is refused like
anyone else.

**The one handler that still reads the header** is `GET mls/admin/storage`, which answers aggregates
alone (disk, table sizes, row counts, Redis, the media bucket), never a person.
`src/controllers/no-admin-bypass.spec.ts` asserts it twice, against one allowlist: from the route
metadata of every controller `AppModule` registers (walked from the module, never a hand-kept list;
header names compared in any letter case), and from the SOURCE - the header named anywhere under
`src/` outside `admin-storage.controller.ts` and the specs fails the suite, which also catches a
`@Req()` read, a guard or a whole `@Headers()` object. A new reader fails until someone decides its
side.

**A missing caller is refused, never a pass** (review of #2950). `assertCallerOwnsUserId` and the
roster checks `assertCallerIsGroupMember` / `assertCallerMayMutateMembership` used to return when
`x-user-id` was absent - a leftover from deployments without the internal token. They now answer
401. Nothing relied on that path: every route that calls them is behind `HeaderAuthGuard`, which
refuses a missing `x-user-id` first, and no service code calls the handlers directly.

Everything else reads no admin header: the owner check `assertCallerOwnsUserId(headerUserId, target,
message)` has no admin parameter at all, nor do the member checks of `members.controller.ts`,
`invitations.controller.ts`, `authorizeHistoryGroups`, or the PIN routes' `assertSelf`. No frontend
page used a removed path - every client call names its own account. The gateway's
`GET /api/admin/presence` is outside this service and not covered here.

Pinned by `no-admin-bypass.spec.ts` (the allowlist, both readings; an admin who is not the owner
refused on the five device routes and the five PIN routes before any dependency is reached; a
request naming no caller refused 401),
`members.controller.group-rosters.spec.ts` and `invitations.controller.vouch.spec.ts` (an admin
non-member refused like a stranger), and `messaging.history-requester.spec.ts` (history refused,
single and batch, the stream never read).

## Path parameters are declared (2026-11-15)

The mechanism is social-service's ([there](social-service.md#path-parameters-are-declared-and-one-global-guard-reads-the-declaration-2026-11-14), with the reasons): each
controller says what its path parameters are with `@RouteParams`, a global guard answers `400`
naming the parameter when a `uuid` is not one, before any other guard, and
`src/route-params.coverage.spec.ts` fails on a parameter no declaration names. That spec imports
`AppModule` inside `beforeAll`, after setting a placeholder `POSTGRES_URL`: the module reads the
variable when its decorator is evaluated, and only its metadata is read.

**What is a uuid here, and what is not.**

| Name | Kind | Why |
| --- | --- | --- |
| `groupId` | `uuid` | `dm_groups.id`, minted by this service. A salon's `channel_<id>` travels in bodies and push data, never in a path |
| `scopeId` | `uuid` | the community or salon a key-distribution group belongs to, a uuid column |
| `sessionId` | `uuid` | the session of the internal sign-out route; its handler still lower-cases it |
| `dismissedGroupId` | `opaque` | `user_dismissed_groups.groupId` is text, and the un-dismiss route is a "make sure it is not there" a Welcome calls for any id |
| `userId`, `targetUserId` | `opaque` | the identity provider's subject, not a uuid |
| `deviceId` | `opaque` | built by the client from its platform, the user id and a suffix (`libs/contracts/device-id.json` is its contract), not a uuid |
| `token`, `scope`, `departure`, `mediaId` | `opaque` | an invitation token, an enum, a positive integer and a media id, each judged by its handler |

**A name means one thing in the whole service**, which the coverage spec holds: the un-dismiss
route's parameter is `dismissedGroupId`, not `groupId` (the URL does not change), because `groupId`
is a uuid everywhere else.

**No hand-written check was removed.** This service's own checks do more than judge a shape:
`isGroupUuid` narrows to the `GroupUuid` type its writers ask for, `sanitizeQueryValue` trims, and
`assertCallerActsOnGroup` is also reached with ids that arrive in a body. They stay, behind the
guard.

**What changed for a caller**, all of it on ids no client of ours builds:

- a `groupId` or `scopeId` that is not a uuid is answered `400` before the handler, where most
  routes handed it to a uuid column and answered the database's refusal as a `500`
  (`groups.route-params.http.spec.ts` shows it over HTTP: no lookup is built, and the session guard
  has not run);
- the routes that go through `assertCallerActsOnGroup` before any query (photo,
  `revoked-leaves`, ending another user's device membership) answered such an id `403
  NOT_A_MEMBER`; they answer `400` now. The two exits a client replays (`DELETE mls/groups/:groupId`
  and `DELETE mls/groups/:groupId/members/:userId`) did NOT answer `403` to a malformed id - their
  first read is a uuid column - so the client's reading of an exit (`pendingGroupExits`: only a
  `403` of this service means "already done") is unchanged;
- the `400` comes before `HeaderAuthGuard`, the internal-secret checks and the per-user throttle: a
  malformed path is refused whoever asks.

## Routes

All routes are under `/api/mls/*` or `/api/calls/*` and require `X-User-Id` (injected by Nginx) unless noted.

### Device management

| Method | Path | Description |
|---|---|---|
| POST | `/api/mls/register-device` | Register static key package for a device |
| POST | `/api/mls/register-device/prekeys` | Bulk-upload one-time prekeys |
| PATCH | `/api/mls/devices/:userId/:deviceId/metadata` | Update device name/OS/version |
| GET | `/api/mls/devices/:userId/:deviceId/key-package` | Get a consumable key package; `?peek=1` reads whether the device is published and claims none ([key-package-pool](../protocols/key-package-pool.md#a-read-is-not-a-claim---the-empty-pool-storm-of-2026-11-06)) |
| GET | `/api/mls/devices/:userId/:deviceId/signature-keys` | Every MLS signature key the device ever published (Graine v2 endorsements) |
| GET | `/api/mls/devices/:userId` | List all registered devices for a user |
| GET | `/api/mls/devices/:userId/:deviceId/revoked` | Is this device denylisted (gates the wipe) |
| GET | `/api/mls/devices/:userId/:deviceId/prekeys/count` | Count remaining OTKPs |
| GET | `/api/mls/devices/:userId/:deviceId/prekeys/list` | List published prekey IDs |
| POST | `/api/mls/devices/:userId/:deviceId/prekeys/prune` | Delete targeted orphaned prekeys |
| DELETE | `/api/mls/devices/:userId/:deviceId/prekeys` | Purge all prekeys for a device |
| DELETE | `/api/mls/devices/:userId/:deviceId` | Delete device and all its data |

**WHAT A 400 MEANS HERE, AND WHY TWO OF THESE ROUTES STOPPED USING ONE (2026-09-15).** The device
cap makes 400 a load-bearing code in this controller: `POST /api/mls/register-device` refuses an
account over `MAX_DEVICES_PER_USER` with a 400 carrying `code: DEVICE_LIMIT_REACHED`, and that 400
is **terminal** - no retry lifts it, the account has to lose a device first - where every 5xx and
every other 400 is retryable. A client must be able to tell those apart without reading prose, so
each extra meaning folded into 400 costs that classification something.

Two routes were folding "the row is not there" into it. `GET .../key-package` did so against its own
docblock, which promises *"only revoked / missing devices 404"*; `PATCH .../metadata` answered
`Device not found` the same way. Both are `NotFoundException` now, which is the same rule the link
preview cache states below for a different reason - **only an answer may be a 400** - applied to a
request that was never malformed. The statuses are pinned by
`devices.controller.not-found.spec.ts`, which carries the empty-metadata-body case as its control:
that one IS the caller's fault and keeps its 400.

**A KEY PACKAGE MUST NAME THE DEVICE UPLOADING IT, AND ITS SIGNATURE KEY IS KEPT FOR EVER
(2026-09-29, Graine v2).** Both upload routes read every package's clear leaf
(`utils/key-package-leaf.ts`, on `utils/mls-tls.ts`, the one RFC 9420 varint reader
`mls-frame-epoch.ts` also uses). The batch is refused whole, with a 400 carrying
`code: KEY_PACKAGE_IDENTITY_INVALID` and a `[DEVICE_KEY] REFUSED` line at ERROR, if any package does
not parse or if its BasicCredential identity is not `userId:deviceId`. Such a package would be added
to a group as someone else, and until then nothing looked. **It was measured before it was refused**:
every stored package on both estates, 38 525 in production over 870 devices and 38 177 in dev over
857, parsed, named its uploader, and carried the one key of its device. So no shipped client can hit
this 400, and like the others it is not classified.

Each key read is appended to `device_signature_key` (migration 027, unique on
`(userId, deviceId, signatureKey)`, never updated) BEFORE the packages are stored, so a failure
fails the upload and the client's retry re-sends it. `GET .../signature-keys` serves that history
plus the key in the device's CURRENT static package, so no backfill is needed. It answers `{keys}`,
oldest first, and an empty list rather than a 404. It is for a member checking a relayed Graine v2
seed's endorsement once the minter's device has left the tree
([channel-encryption §21.3](../protocols/channel-encryption.md#213-the-data-model-carries-the-minter-and-its-key-wp-g2-3)).
Any authenticated caller may read it, like `key-package`, which already serves the same bytes.


### Group management

**THE SERVER KNOWS NO GROUP'S NAME** (sealed names slice C, 2026-12-06,
[sealed-names](../protocols/sealed-names.md#slice-c---built-2026-12-06-the-server-knows-no-groups-name)):
there is no rename route, and every reader answers a group's `name` as `''`
(`servedConversationName`, `utils/sealed-group-name.ts`) - the members carry it in their frames.

| Method | Path | Description |
|---|---|---|
| POST | `/api/mls/groups` | Create group record (a group's `name` is refused 400 `GROUP_NAME_REFUSED`; a DM keeps its `self::peer` key) |
| GET | `/api/mls/groups/:groupId` | Get group metadata (`name` is `''` for a group) |
| PATCH | `/api/mls/groups/:groupId/image` | Set/clear group avatar (admitted member; never a key-distribution group) |
| DELETE | `/api/mls/groups/:groupId` | Soft-delete group (admitted member, or its creator while nobody holds a seat; never a key-distribution group) |

**A ROUTE KEYED BY A GROUP ID ASKS THE GROUP, NOT ONLY THE LOGIN (2026-10-25).** `HeaderAuthGuard`
says who is asking; `assertCallerActsOnGroup` (`utils/group-membership.ts`) says whether that person
may act on THIS group, and is the one check the group's metadata and lifecycle routes, the add-lock's
two doors and the device-membership deletions share. An admitted member passes - any member, as the
conversation panel offers photo and delete to every member; a caller with no seat (never a
member, removed, or the group absent or tombstoned) gets the 403 `NOT_A_MEMBER`, the same for an
unknown and a known id; a seat awaiting admission gets the 409 `awaiting_admission`. A key group
answers from its active device rows (`standingOnGroupOfKind`, which `memberOfGroupKind` also reads).
A tombstoned group is read as absent by its `deletedAt`, never inferred from the purge of its seats,
so a replayed delete is the 403 the client's owed-exit drain reads as done. Two narrower rules sit on
top: photo and delete-for-everyone refuse a key-distribution group to EVERY caller (403
`KEY_DISTRIBUTION_GROUP`, after the membership check, so a stranger still reads `NOT_A_MEMBER`) -
its lifecycle is the internal `mls/distribution-groups` routes'; and a member ending ANOTHER user's
device row may end only a row that is not `active` (the pending invitation the group cannot honour),
and never one in a key-distribution group. The condition rides the delete itself (`status <> 'active'`),
after the queue's delete, so the statements keep the one delete order of `utils/seat-eviction.ts` -
locking the device row first would invert it and can deadlock; a row left behind is active and is the
403 `MEMBERSHIP_NOT_ALLOWED`, whose rollback restores the Welcomes. The pending list a member's client
sweeps (`GET mls/invitations/pending`) names conversations only, never a key-distribution group. One
exception lets a delete through without a seat (2026-11-12): the group's recorded creator
(`createdBy`) may end a live conversation that has NO seat at all and no device of another account -
the row a creation leaves when it fails between `POST mls/groups` and the creator's `registerMember`,
whose cleanup delete used to meet the 403 and leave the row for ever. A seat of ANY account counts,
one awaiting admission included. The condition is read twice: once to choose the path, then again
under the group's seat lock inside the transaction that tombstones it (`tombstoneGroupsIf` in
`utils/group-purge.ts`), and a seat or a device written in between turns it into the 403 - an
unlocked check followed by a tombstone would end a conversation someone had just entered (review of
#3383). Pinned by `groups.controller.authz.spec.ts` and `addLock.onePolicy.spec.ts`.

### Membership

| Method | Path | Description |
|---|---|---|
| GET | `/api/mls/users/:userId/groups` | List user's groups |
| GET | `/api/mls/users/:userId/dismissed-groups` | List dismissed group IDs |
| POST | `/api/mls/users/:userId/dismissed-groups` | Mark group as dismissed |
| DELETE | `/api/mls/users/:userId/dismissed-groups/:dismissedGroupId` | Un-dismiss group |
| POST | `/api/mls/groups/:groupId/members` | Write an ADMITTED person's device rows (`409 MEMBER_NOT_ADMITTED` otherwise); enrols only the group's recorded creator (`createdBy`), into an empty roster |
| GET | `/api/mls/groups/:groupId/user-members` | Get user-level members (`?withSeatGeneration=1`: `{ seatGeneration, members }`, the generation read first) |
| GET | `/api/mls/groups/:groupId/exclusions` | Exclusion windows of every current member, for history answers ([history-reconciliation](../protocols/history-reconciliation.md#a-remove-holds-against-a-later-re-add---the-answering-peer-withholds-the-window-decided-by-the-user-2026-10-14)); current members only |
| POST | `/api/mls/group-rosters` | User-level rosters of up to 200 groups in one read (`{ rosters, refused, revoked }`) |
| GET | `/api/mls/groups/:groupId/revoked-leaves` | `{ revoked: [{ userId, deviceId }], held: ["userId:deviceId"] }` - `held` is the canonical key (user half ASCII-lowercased) of every ACTIVE `dm_device_group_memberships` row of the group (a pending device id is never disclosed to the members; its leaf goes to the `POST`); `revoked` the devices under an active revocation among `held` and among the exact devices `dm_revoked_device_groups` recorded. Discloses nothing wider than the group's own device rows (no whole-user or seat binding). A leaf in neither (a pending row, or one cleaned up, Welcome never delivered, purge that recorded nothing, pre-041 revocation, old client's commit) is asked by the `POST` - only those, usually none - so GET plus POST of the remainder equals the `POST` of the whole tree. Revocations read through the `(userId, deviceId)` unique index (stored spelling + ASCII-lowercased, never `LOWER(column)`); more than `REVOKED_LEAVES_LIST_MAX` (5000) rows (each read takes one past the bound) is `413`, said at log level, and the client posts the whole tree; admitted members only (`403 NOT_A_MEMBER`), throttled per user (audit 4.3) |
| POST | `/api/mls/groups/:groupId/revoked-leaves` | Which of up to 1000 sent leaf identities belong to a revoked device - key groups included; admitted members only, about users bound to the group, throttled per user; each identity is validated as `userId` + `deviceId`, never against the 128 bound as a whole (a real one is 147-149 characters); one outside the rule (`libs/contracts/leaf-identity.cases.json`) is skipped and counted, never a refusal of the batch ([mls-protocol](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)) |
| GET | `/api/mls/groups/:groupId/members` | Get active device members |
| DELETE | `/api/mls/groups/:groupId/members/:userId` | Remove user from group |

#### Many rosters in one read - `POST /api/mls/group-rosters` (2026-10-13)

**Why.** Every connection compares each held conversation's tree with its roster (`removeStrayLeaves`,
the collection of a leaver's leaf) and read the rosters one `GET user-members` at a time: 81 in
series, 5.0 s, on the 2026-10-12 production console
([startup-load-audit](../frontend/startup-load-audit-2026-10-12.md), finding 5).

**What.** Body `{ groupIds: string[] }`, at most `GROUP_ROSTERS_MAX_GROUPS` = 200 (mirrored in
`mlsDeliveryApi.ts`, which chunks by it). Answer `{ rosters: { [groupId]: userId[] }, refused:
groupId[] }`, from ONE `dm_group_members ... WHERE groupId IN (...)` query. **The authorization is
the single read's, per group**: a group the caller holds no roster row in - or that does not exist -
is listed in `refused` instead of failing the request, so a refusal and a nonexistent group read
alike; a global admin is answered like anyone ([no admin bypass](#no-platform-admin-bypass-on-conversation-data-owner-2026-11-02)). **An absent `x-user-id` is NOT a wildcard here**,
unlike `assertCallerIsGroupMember`: `HeaderAuthGuard` refuses it first anyway, and a route reading
many rosters at once does not carry a branch that would hand every one of them to a caller nobody
identified. No display names: nobody reading rosters in bulk asks for them.

**Compatibility, and no second path.** The single `GET .../user-members` is unchanged and is still
what every other caller reads (membership guards, peer resolution). A client meeting a server
without the route (a store build ahead of the production deploy) gets a 404, logs one `[ROSTER]
batch ... not answered` warning per connection, and **removes nobody** in those groups until the
server deploys - the direction the sweep already fails in. It deliberately does NOT read each roster
on its own instead: that would be a fallback silent the day the batch broke, and on a failing
network the very storm the batch removed. So nothing is registered on
[legacy-compatibility](../legacy-compatibility.md): there is no shim to retire. **Deploy the server
before the client** (a pre-release does both in one run).

**What keeps the batch sound** (client, `strayLeaves.ts`): every TREE is read before the rosters,
so a leaf joining after the read is in no tree this pass compares and is never a candidate. The
batch roster is as old as the start of the pass, and a removal by user id takes EVERY leaf of that
user - so a member who left before the batch read and rejoined after it would lose the fresh leaf
with the stale one. **The batch therefore only says which groups need no work**: a group it names a
stray in is decided again - its tree, then its single `GET user-members`, then the diff - right
before the commit, which puts the roster-to-commit window back at the one round trip the per-group
read had. That extra read is paid only by a group holding a stray.

**Measured.** Same server build, same scratch database (81 groups of 9 members among 18 729 rows),
loopback, 7 rounds: 81 serial `GET` **182 ms** median [168-240] against one `POST` **4 ms** [3-5]
(first round 164 ms, cold), identical rosters. That is the server and database half only; the
production cost is the round trips (81 x ~62 ms on the console above), which the batch replaces by
one. Pinned by `members.controller.group-rosters.spec.ts` (one query, refusal per group) and
`strayLeaves.test.ts` (one roster read for every held group, after every tree; a leaver who
rejoined after the batch read is spared).

**And the revoked devices of each roster (2026-10-22).** The answer carries `revoked`: per ANSWERED
group, the `userId:deviceId` of every active revocation (`activeRevocationWhere`) among that group's
roster users, read in ONE `revoked_device` query over every answered user. A refused or unanswered
group names nobody. The client removes exactly those leaves
([mls-protocol](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)).

### Messaging

| Method | Path | Description |
|---|---|---|
| POST | `/api/mls/send` | Send MLS message/commit (publishes to Redis, queues for offline devices); answers `receivedAt`, the `Date` written into every queued copy's `createdAt` ([history-reconciliation](../protocols/history-reconciliation.md#a-remove-holds-against-a-later-re-add---the-answering-peer-withholds-the-window-decided-by-the-user-2026-10-14)) |
| POST | `/api/mls/commit` | Validate commit epoch + store in commit-log + fan out (one atomic call). An optional `groupInfo` carries the external-join base for the epoch the commit CREATES; it is written with the epoch advance in one transaction, so a joiner can never leave the base behind (COMM-22). A RESUBMISSION of the exact bytes the log already holds at that base epoch from the same device is answered `{ accepted: true, duplicate: true }` with nothing advanced or fanned out again - how a committer whose first answer was lost learns the outcome ([mls-protocol](../protocols/mls-protocol.md#the-periodic-leaf-refresh)). A device under an active revocation is refused `403 DEVICE_REVOKED` before the lock and before that duplicate answer, read by the pair on the denylist's `(userId, deviceId)` unique index ([mls-protocol](../protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)). An ACCEPT names every declared admit it dropped in `refusedAdmits` (`{ userId, deviceId, reason }`, absent when none), so the committer sends no Welcome a refusal already decided ([mls-protocol](../protocols/mls-protocol.md#a-device-the-gate-did-not-admit-is-owed-no-welcome---the-commits-answer-says-so-2026-10-25)) |
| GET | `/api/mls/commits/:groupId?sinceEpoch=N` | Rung-1 replay: ordered commits to catch up a lagging device |
| GET | `/api/mls/commits/:groupId/accepted-at?baseEpoch=N` | Members only, 403 before the requesting device's admitting commit (`admittedByBaseEpoch`, recorded on its seat by the commit gate, or the group epoch inferred once where none was recorded; a 400 without `X-Canari-Device`): the log row `createdAt` of the commit built on epoch N, `null` without a row - dates a device notice |
| GET | `/api/mls/groups/:groupId/own-removal` | The requester's own removal instant (`leftAt`, or the device's `kickedAt`), `null` without one - not membership-gated |
| GET | `/api/mls/group-info/:groupId` | Latest GroupInfo for external-join (membership-gated) |
| POST | `/api/mls/group-info/:groupId` | Refresh stored GroupInfo (membership-gated, monotonic) |
| POST | `/api/mls/welcome` | Deliver Welcome message to a device. A target device no key package names (revoked, or never registered) is `404 WELCOME_TARGET_UNKNOWN` (`error: 'welcome_target_unknown'`), one `warn` decision line; a target off the roster is `403 WELCOME_TARGET_NOT_MEMBER`. Until 2026-10-25 the first was a bare `Error`, a 500 with a stack (DEV-3) |
| POST | `/api/mls/welcome-request` | Broadcast welcome_request signal; any roster seat, a waiting one included, never a key-distribution group ([the relay gate](#the-relay-routes-ask-the-group-2026-11-01)) |
| POST | `/api/mls/history-request` | Elect one online member to answer a history request; admitted member only ([the relay gate](#the-relay-routes-ask-the-group-2026-11-01)) |
| POST | `/api/mls/base-refresh-request` | Elect one online member to republish the external-join base; admitted member only ([the relay gate](#the-relay-routes-ask-the-group-2026-11-01)) |
| POST | `/api/mls/sender-mismatch` | A client reporting that a frame's envelope named another sender than the one MLS verified - logs `[SENDER_MISMATCH]`, stores nothing ([channel-encryption §21](../protocols/channel-encryption.md#21-graine-v2-an-author-that-is-proven-a-ciphertext-bound-to-its-place---decided-by-the-user-2026-09-28)) |
| POST | `/api/mls/history/batch` | Get message history batch, **at most 50 groups** (response carries `heads`, one stream head per group) |
| GET | `/api/mls/history/:groupId?after=&until=&limit=` | Incremental Redis Stream history; head in `X-History-Head`. Both history routes drop every row inside the READER's `withheld` windows - the gaps, and in a group conversation the span before their arrival ([history-reconciliation](../protocols/history-reconciliation.md#a-new-member-receives-nothing-from-before-their-arrival-decided-by-the-user-2026-10-21)) |
| GET | `/api/mls/messages/:userId/:deviceId` | Fetch queued messages for the device, paged by a KEYSET cursor: `?cursor=start`, then the `X-Pull-Cursor` token of each page; `X-Pull-End: 1` ends the pull. The installed apps' `?after=<date>` still works ([the cursor](../frontend/modules/chat.md#the-pull-cursor-is-a-keyset-2026-12-17)) |
| POST | `/api/mls/messages/ack` | Acknowledge received messages |
| POST | `/api/mls/notify-reaction` | Fire-and-forget reaction push to the message's author; a member of the conversation only ([the relay gate](#the-relay-routes-ask-the-group-2026-11-01); [what the author sees, per state](../frontend/mobile.md#how-a-reaction-notifies-its-author---the-one-account)) |

#### The relay routes ask the group (2026-11-01)

`history-request`, `base-refresh-request`, `welcome-request` and `notify-reaction` make another
member's device act, or ring its owner, on their caller's word. Until 2026-11-01 they asked only who
the caller was, never whether that person sat in the group named (re-review of #2358).

**History and base refresh** go through the gate every route keyed by a group id shares,
[`assertCallerActsOnGroup`](#group-management), before anything is read from the routing set: an
admitted member passes; no seat (never a member, removed, an absent or tombstoned group, or an id that
is not a uuid - refused before any query, never the 500 a uuid column answers) is the 403
`NOT_A_MEMBER`; a seat awaiting a member's admission is the 409 `awaiting_admission`. Their callers
are members by construction - a device asks for history or a base refresh only for a conversation it
holds a seat in (`historyReconcile.ts`, `recovery.ts`, which skip key-distribution groups), and a
waiting seat cannot read a base to find it stale.

**The welcome request** is the one route a WAITING seat legitimately calls - it is how a link joiner
asks a member to let it in - so it does not use that gate. `assertCallerHoldsSeat`
(`utils/group-membership.ts`) passes ANY roster seat, admitted or awaiting (`callerSeatStanding !==
null`), after the uuid check, and refuses with the same 403 a caller with no seat and a
key-distribution group (`isKeyDistributionGroup`: its roster is social-service's, and it is never
entered by a Welcome a member is asked for). The standing it returns is what the route logs the ask
as. **The stored asks are re-asked at the drain**: when an online member is found, every entry of
`pending_welcome:{groupId}` is checked again with `callerSeatStanding` before it is replayed, so an
entry stored before the gate, or by someone whose seat has gone since, is dropped and counted in one
`[WELCOME_REQ] DROPPED` warn. The gateway's own per-member list (`pending_welcome_notify:{userId}`,
24 h) is replayed without a check; the member's client refuses any requester who is not on the
roster before it acts (`handleWelcomeRequest`).

**The client reads these refusals as answers.** `deliveryKeepalivePost` (`mlsDeliveryHttp.ts`) logs
every non-2xx with its status and code, and returns a `DeliveryRefusal` (`not_a_member` /
`awaiting_admission`), read from the status and the body's code and never from its message. Any other
non-2xx is still "no answer". `sendBaseRefreshRequest`, `sendHistoryRequest` and `sendWelcomeRequest`
carry it as `refused`, and no caller reads a refusal as an election: `recovery.ts` keeps its
no-repairer record and logs `REFUSED` (it used to read a 403 as `noPeerOnline: false`, "the server
elected one", and discharged the record), and a first refusal of a stale-base ask is RECORDED in that
same map against the join's epoch pair, so the watchdog re-asks only the election rather than the
whole four-call pass until a commit moves the pair; `historyReconcile.ts` sends no probe and defers
nothing, and the scrollback (`requestOlderFromPeers`) answers `unavailable` without a range frame.

**The gateway's WebSocket copies of these asks are gone or gated** - the retired `welcome_request`
frame and the seat-checked `typing` frame are in [chat-gateway](chat-gateway.md#inbound-frames-typing-is-seat-checked-welcome_request-is-retired-2026-11-01).

**A reaction has a second kind of conversation**: a SALON's push names `groupId = channel_<id>`,
which is no group of this service. Its roster is social-service's, so `assertCallerReactsIn` asks
`POST /api/internal/channels/:channelId/reader` (`isSalonReader`, `internal/distribution-entitlement.ts`)
- a public salon's community member or a private salon's reader - and turns `false` into the same
403. Any other id goes to `assertCallerActsOnGroup`. An unanswered question is the retryable 503
`salon_reader_unavailable`, never a refusal - **so a salon reaction's push is lost while
social-service is down**: it is best effort, the client does not retry it, and the loss is logged on
both sides (`[SALON_READER] UNANSWERED` here, `[notifyReaction] HTTP error 503` in the client).
Pinned per route by `messaging.controller.relay-membership.spec.ts`.

**A history walk is bounded by the head it was given.** `until` is an INCLUSIVE upper bound used as
the `XRANGE` end in place of `+`; the head is read (one `XREVRANGE ... COUNT 1`) only when the caller
supplies none, so a walk pays for it once and never per page. It exists because the stream holds every
frame *including the ones still queued for live delivery*, so an unbounded walk reads the rows the
queue is about to hand over and both paths present the same ciphertext to MLS - see
[history-reconciliation](../protocols/history-reconciliation.md#the-exchange). A malformed `after` or
`until` is dropped rather than rejected: a client that has lost its place gets the unbounded read it
would have had with no cursor, not a 500 it cannot act on.

**The batch cap is a contract with the client, and it is not on the wire.** `history/batch` refuses
more than `HISTORY_BATCH_MAX_GROUPS` (50) with a 400, and the client chunks at a constant of the same
name in `frontend/src/lib/mls-client/mlsDeliveryApi.ts`. Neither side asks the other what the number
is, so the two are pinned by `messaging.history-bound.spec.ts` on this side and by
`mlsDeliveryApi.history.test.ts` on the other, each naming the file that has to change with it.
Until 2026-08-24 the client sent its whole conversation list in one request and *learned the cap by
being refused*: measured on production with 110 conversations, that was one 400 followed by a
sequential re-fetch of all 110 - exactly the cost the route exists to remove, paid by every client
past fifty conversations, and reported only as a `console.warn` carrying the bare status. A chunk
refused now leaves its groups unprimed and says so with the server's own words; the replay reads
those groups' first pages itself, which is the path every group took before the route existed.

### Invitations / device sync

| Method | Path | Description |
|---|---|---|
| POST | `/api/mls/groups/:groupId/invites` | Create shareable invite link |
| GET | `/api/mls/group-invites/:token` | Preview group invite |
| POST | `/api/mls/group-invites/:token/accept` | Accept group invite |
| GET | `/api/mls/invitations/pending/:userId/:deviceId` | Get pending invitations |
| GET | `/api/mls/device-memberships/:userId/:deviceId` | Get device memberships |
| POST | `/api/mls/invitations/status` | Report a device's seat `active` or `pending`: promotes or demotes an existing row, never creates one |
| POST | `/api/mls/kick-stale-user` | Reset all devices for a user to pending |
| POST | `/api/mls/kick-stale-device` | Reset single device to pending |
| DELETE | `/api/mls/device-memberships/:userId/:deviceId/:groupId` | Delete specific membership (own device; an admitted member of the group may end another user's row only while it is not `active`) |
| DELETE | `/api/mls/device-memberships/:userId/:deviceId` | Delete all device memberships (own device) |
| POST | `/api/mls/groups/:groupId/force_leave` | Force device exit from group |

### Push notifications

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/mls/push/register` | JWT, 10/min per user (`UserThrottlerGuard`; the stock guard keyed on nginx's address, one bucket for the estate, until 2026-11-10: [audit](../frontend/weak-network-audit-2026-11-10.md)) | Register/refresh FCM push token (+ iOS `voipToken`: a token, or `null` from a build without the native ring, which clears it; + the wake it understands: `wakeVersion` (0, 1 MLS frames, 2 envelopes; capped at 2) or the step-1 `wake: true` (= 1) - `push_token.wakeVersion`, written 0 when absent, `wakeCapable` beside it for a rollback). Then deletes every `push_envelope` of the device: the app is open ([content-free-push](../protocols/content-free-push.md#32-everything-sent-through-sendpushtouser---no-durable-row-exists-so-one-is-written)). Answers `{status, pushSecret, mailCheck}`: `mailCheck` is what the row holds after the upsert, so an iPhone states its mail-check want only when the row does not hold it ([lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)) |
| POST | `/api/mls/push/mail-check` | JWT, `UserThrottlerGuard` | `{deviceId, subscribed}`: the caller's own iOS registration row takes `mailCheck` (`update` on `userId, deviceId, platform='ios'`); a non-boolean is 400 `MAIL_CHECK_UNREADABLE`, no such row 404 `MAIL_CHECK_NOT_REGISTERED`. Read by `MailCheckPushService`'s slots ([lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)) |
| GET / PUT | `/api/mls/notification-preferences` | JWT | The account's switched-off notification categories (`{ disabled: string[] }`); PUT replaces the set and refuses an unknown id |
| GET | `/api/mls/push/fetch-proto` | PushSecret | Fetch proto for background push service |
| GET | `/api/mls/push/wake` | PushSecret (`PushSecretGuard` on the query, then `PushSecretThrottlerGuard`, 600/min) | What a content-free wake-up push left here. `?messageId=&silent=` (an MLS frame): `{status: 'frame', fields, presentation}` (the full push's data map, `describeQueuedFrame`, ciphertext inline) or `{status: 'gone'}`; `silent` is the bit the wake carried. `?envelopeId=` (a `sendPushToUser` push, migration 046): `{status: 'push', fields, presentation}` (exactly what the full push handed this platform, inline group always in) or `gone`; serving never deletes (`served again times=n`), another registration's id is `foreign` and answered `gone`. `presentation` is what iOS's `aps` would have said (title, body, thread, sound). One `[PUSH_WAKE] served|gone` line per fetch ([design](../protocols/content-free-push.md)) |
| GET | `/api/mls/push/avatar/:targetUserId` | PushSecret | Get avatar URL for notification display |
| GET | `/api/mls/push/media/:mediaId` | PushSecret | Proxy encrypted media ciphertext (2 MB cap) for a notification thumbnail |
| POST | `/api/mls/push/channel-read` | PushSecret, 10/min per user once the secret is proven (`PushSecretGuard`, then `PushSecretThrottlerGuard`) | A shut phone's "Mark as read" on a SALON notification: forwarded to social-service's internal read-mark route ([social-service](social-service.md)); 403 when the user cannot read the salon, 502/503 when social-service refuses or is down |
| POST | `/api/mls/push/refresh-token` | PushSecret | Refresh FCM token and/or PushKit `voipToken` |
| POST | `/api/mls/push/membership-active` | PushSecret | Mark membership active after push-triggered add |
| POST | `/api/mls/push/acquire-add-lock` | PushSecret | Acquire add-lock from background service |
| DELETE | `/api/mls/push/release-add-lock` | PushSecret | Release add-lock |
| GET | `/api/mls/push/key-package` | PushSecret | Get key package for background service |
| POST | `/api/mls/push/commits` | PushSecret | Replayable commits since `sinceEpoch`, for the in-memory catch-up of a device whose app is killed |
| POST | `/api/mls/push/send-welcome-and-commit` | PushSecret | Send Welcome + commit from background service. **`baseEpoch` and `commitPayload` are both REQUIRED**, and both reach `validateCommit`, which records the commit, stores its Welcome in the same transaction, fans the commit out and delivers the Welcome from its row. **The answer is typed** ([background Welcome](#the-background-welcome-answers-what-happened-and-the-stage-is-merged-only-on-an-acceptance-2026-10-22)): `201 {status: 'accepted', newEpoch}`, or `409 {status: 'rejected', reason, currentEpoch?}` with `reason` one of `epoch_mismatch`, `concurrent_commit`, `not_a_member`, `welcome_target_unknown`, `welcome_target_not_member` |
| POST | `/api/mls/push/key-group-base` | PushSecret, then 64 per user per minute (`PushSecretGuard` -> `PushSecretThrottlerGuard`, 429) | A shut phone's read of a KEY GROUP's scope and external-join base, for the join from a salon push ([channel-encryption section 26](../protocols/channel-encryption.md#26-a-shut-phone-joins-a-salons-key-group-from-the-push---decided-by-the-user-2026-10-22)). 403 not a key group or not entitled, 503 entitlement unanswered; `welcomeOwed` instead of a base when a Welcome is queued or the add lock is held |
| POST | `/api/mls/push/key-group-join` | PushSecret, then 64 per user per minute (429, its own bucket) | That phone's external commit into the key group. External commits into key groups only (400 / 403 otherwise), then `validateCommit` unchanged; admits, removes and excludes are not taken here |
| POST | `/api/mls/push/send` | PushSecret | Send message from background service |
| POST | `/api/mls/push/broadcast-test` | JWT | Test push to all devices of caller |
| POST | `/api/mls/push/unavailable` | JWT, 10/min per user (`UserThrottlerGuard`) | A device reporting that it CANNOT obtain a push token (writes nothing - see below) |

#### A device that cannot get a push token at all

**`POST /api/mls/push/unavailable`, and it deliberately stores nothing.** A client that exhausts its
registration retries without ever holding a token POSTs `{deviceId, platform, reason}`; the
controller sanitises the three, logs
`[PUSH_UNAVAILABLE] user=<uuid> device=<id> platform=<android|ios> reason=<reason>` at WARN, and
returns `{recorded: true}`.

**Why a report and not a row.** `push_token` already owns the state of a device's push chain, one row
per `(userId, deviceId)`; a second table saying "this one has no row" would be a second source of
truth for a fact the first table already carries, and would go stale the moment the device recovers.
What was missing was never storage - it was that **the absence of a row is indistinguishable from a
device nobody opened.** Measured 2026-08-27: 49 `android` rows, zero `ios` rows ever, no message
alert or CallKit ring deliverable to an iPhone for the platform's entire life, and nothing anywhere
said so, because the client's only witness was a `console.warn` in a WebView console that cannot be
opened on iOS from a Windows machine. The healthy platform's rows stood in for both.

**The reason is the client's classification and the server never rewrites it.** `no-token` (the OS
never produced one) and `rejected` (the token existed and the backend refused the registration) are
different defects with different owners, and a server that normalised an unrecognised value into a
known one would delete the only evidence that a client had learnt something the server has not been
taught. Unknown reasons are printed verbatim, capped at 120 characters; a missing reason prints
`unstated`, never an empty field.

**It is reported ONCE, at the end.** An early attempt can fail for a reason the next one fixes -
which is what the retry ladder exists for on slow Android token generation - so reporting one of
those would file a defect against a device that goes on to work. `PushNotificationService` therefore
returns a typed `PushRegistrationOutcome` rather than a boolean, and only the exhausted ladder
reports. Tests: `push.controller.unavailable.spec.ts` (server, including that it writes nothing) and
`PushNotificationService.unavailable.test.ts` (client - in its own file, because `pushAttempted` is
module state that latches).

**A status the registration gets is an answer, and the ladder obeys it** (2026-11-13). Each attempt
reads the session's CURRENT token (`PushAuth`, built once as `sessionPushAuth`), never one captured
when the service started - the ladder lasts minutes and outlives an access token. A `401` is renewed
once and sent again through the one 401 rule (`renewOn401.ts`); a `401` on the renewed token, or a
session with no token left to renew, ends the ladder as `unauthorized` and sends NO report (it would
be refused with the same bearer). Any other `4xx` ends it as `refused`, reported. Only a `5xx`, a
transport failure or a renewal that got no verdict is retried. Tests:
`PushNotificationService.refusal.test.ts`.

#### The server's row decides whether a registration is owed (2026-11-15)

**Measured on production, read-only, 2026-11-15.** 25 of the 65 `1.6.12` phones that used a session
that day held no `push_token` row (Android 14 of 43, iOS 11 of 22); every one of 209 phones on an
older build held one. **That comparison was unsound, and is re-measured here.** A row is sticky - it
says "this device registered once and nothing deleted it since" - so the older builds' zero proved
only that their rows were written before. The predicate written for the question "did this build
register after it ran" is the key package: `register-device` resets `key_package.createdAt` at every
unlock and every renewal, and the registration follows it within the ladder. By that predicate
(`utils/push-coverage.ts`, the same SQL the daily report runs) every older build read **0**, and
`1.6.12` read **14 of 38 Android, 10 of 20 iOS**. And by the server's own lines over the same day:
21 of the 24 tokenless phones launched (one to more than five `[REGISTER_DEVICE]`) and sent **no**
`[PUSH_REGISTER]`, no `[PUSH_UNAVAILABLE]` and met no `[AUTH_GUARD]` denial; nothing deleted their rows
in the window (no `[PUSH_SESSION_END]`, no invalid-token deletion, no purge naming them), and 16 of
them were signed in before `1.6.12` existed. On every older build, each phone that launched sent a
registration. So the loss is real (no row, no push of any kind to that phone) and on the CLIENT, and
the only change on that path in `1.6.12` is `#3464` above, whose `unauthorized` branch ends the
ladder **without a request and without a report**. Which of its sub-branches fired could not be read
from the server - and that is the defect this section closes.

**What was missing, twice.** The client trusted its own copy of a server fact - the skip key
(`canari_fcm_token` in `sessionStorage`) says "this token was registered once in this WebView" - and
a ladder that ended in silence was never re-driven for as long as the WebView lived. And nothing on
the server could say a phone was silent, which is how a third of a build went unseen.

**The fix: the fact travels on a call the phone already makes.**

- `POST /api/mls/register-device` (every unlock, every key-package renewal) answers
  `{status, push: {registered}}` - whether a `push_token` row exists for `(userId, deviceId)`. On
  `false` the client drops the skip key and runs the registration again
  (`reconcilePushRegistration`, called from `TauriMlsService.publishKeyPackage`). Deterministic,
  from durable state, never a timer; a server that does not say (an older one, or a row lookup that
  failed - the registration is still answered, the lookup failure logged as an error) answers
  `null` and changes nothing, said at info. **Not re-driven**: a registration already running
  (`in-progress`), and the two outcomes another attempt cannot change - `refused` (the server's own
  4xx) and `no-token` (the OS gave none; each process start asks it again). A first registration
  (`none`) is said at info, any other lost one at warn.
- The phone states what its last registration came to, `pushOutcome`, kept in `localStorage`
  (`canari_push_outcome`) across processes: the last FINAL one - `registered`, a
  `PushRegistrationFailure`, `deferred` (an owed sign-out deletion), `no-user`. **A final outcome is
  never overwritten by a ladder that starts**: the login starts the ladder before the socket opens and
  a `no-token` ladder lasts four minutes, so a marker written over it would put an unknown state on
  the server for a known one at every short session, and the daily report would WARN for a phone with
  no Play services. With no final outcome since the sign-out (which clears both keys), the phone
  states `in-progress` while THIS process registers, `started` when an earlier process began a ladder
  and died inside it (a marker kept apart, `canari_push_started`), else `none`. **Accepted, stated so
  it is not reopened**: a phone whose last final outcome was a failure states that failure on the
  first `register-device` of a new process, and gets one `[PUSH_MISSING]` WARN before its ladder
  succeeds - an accusation about a real past state, not noise. An
  allowlist on the server; anything else prints `invalid`, an older build `unstated`. The server
  keeps the last stated one on the device's key package (`key_package."pushOutcome"`, migration
  `052`, additive). **`051` is reserved by the held #3518** (`051_departed_seats_removed.sql`,
  decided with the owner); the ledger is keyed by filename, so whichever lands second is still
  applied on its deploy.
- **A sign-out supersedes the ladder of the account that left.** `endPushRegistration` bumps a
  session generation; a ladder whose generation is gone records nothing, stops between attempts and
  sends nothing - it would otherwise write account A's outcome into account B's state, and send A's
  `x-user-id` with B's bearer. The next account runs its own ladder (`pushAttempted` is reset), and
  never joins a registration still in flight for the account that left. An answer that comes back for it
  after the sign-out is dropped before its push secret is stored, so the native secret is always
  the one the server holds for the signed-in account's row.
- When a phone holds no row, `register-device` prints `[PUSH_MISSING] user device os build last=<outcome>`:
  at `log` for the expected states (`none`, a fresh sign-in; `in-progress`; `no-token`, a phone its
  OS gives no token, already reported by `[PUSH_UNAVAILABLE]`), at WARN otherwise, naming the side -
  `registered` accuses a server-side deletion, any failure the client's attempt.
- `[PUSH_COVERAGE]` (daily, and in the initial sweep): one line for the fleet, and one WARN per
  `(os, build)` whose phones ran and hold no row ten minutes after - zero is the steady state. **Only
  INSTALLED-app devices are counted** (id prefix `tauri-`, `INSTALLED_APP_DEVICE_PREFIX`, the
  `BaseMlsService.platform` that mints the id): a mobile browser reports `android` or `ios` as its OS
  and can never hold a push token, and about 93 `web-` devices had made the alarm mostly false
  (2026-11-21). The members reachable only through a mobile browser are one INFORMATION line, never a
  WARN, and no install prompt exists. A
  phone whose stated outcome is `no-token` is **counted apart** (`noOsToken`, on the log line, never
  a WARN): its state is known and no fix of ours changes it. A live session counts only when it is
  the device's OWN account's (`s."userId" = k."userId"`). Each WARN carries `last:`, the tally of
  what its unregistered phones last stated (`key_package."pushOutcome"`), so the branch is read from
  the report itself, with no access to the per-device lines.

#### Registered is not permitted (2026-11-21)

A production read of 2026-11-21 found two members with missing notifications: both phones registered,
sessions live, nothing pruned, no provider failure. The cause was on the phone - the OS permission,
or a maker's autostart and battery rules - and the row could not say so: the client went on
registering after a denial, and `registered` only means a token was stored.

**The phone now states what the OS lets its notifications do, to the server only** (owner,
2026-11-21: no banner, no prompt). `register-device` carries `notificationState`
(`{ permission, enabled, alerts?, channels? }`, built by `notificationReport.ts` from the one command
below); `parseNotificationState` allowlists it into ONE category - `on`, `off` (permission denied or
the app switched off), `not-asked` (iOS dialog never shown), `channel-off` (the messages or posts
channel at importance `none`), `alerts-off` (iOS alerts disabled) - plus the Android channel
importances. Both are written with the key package on every call (`key_package."notificationState"`,
`"notificationChannels"`, migration 055, additive, nullable). **An old client states nothing: NULL,
UNKNOWN, never granted**; an out-of-allowlist value is stored NULL with a WARN
(`NOTIFICATION_STATE_INVALID`). It lives on `key_package` beside `pushOutcome`, not on `push_token`:
the one write that carries it is `register-device`, and a device with no push row has no
`push_token` row to hold it. The daily count adds `permissionOff` - devices that HOLD a row and state
the OS will not show it - as its own figure and its own WARN, `[PUSH_PERMISSION_OFF]`, apart from
`withoutPush`: the server delivered and the phone is silent.

**The page reads it through ONE typed command, `notification_delivery_state`** (read-only, no prompt;
`commands/notification_delivery_state.rs` pins the shape). The native side writes a snapshot
(`notification_delivery_state.json`, app data directory) at every launch and return to the
foreground - `NotificationDeliveryState.kt` on Android, `CanariWriteNotificationDeliveryState` in
`canari_ios.mm` - and the command reads it; no snapshot is `None`, unknown. The answer is tagged by
`platform`:

- `android`: `notificationsEnabled`, `postNotificationsGranted`, `shouldShowRationale`, `channels: { messages, posts }`
  (`none|min|low|default|high|unspecified|absent`), `isIgnoringBatteryOptimizations`, `manufacturer`.
- `ios`: `authorization` (`not-determined|denied|granted|provisional|ephemeral`), `alert`, `sound`,
  `badge`, `timeSensitive` (`enabled|disabled|not-supported`).

**Stale state, and how it is kept fresh without a clock.** `register-device` runs at unlock and at
renewal, so a state the user changes in between (first launch `not-asked`, then granted) would stay
wrong until the next unlock. The native writer therefore runs OFF the main thread and, once the fresh
snapshot is on disk, dispatches the page event `canari:notification-state` (a permission dialog closing,
a switch flipped in the settings and the app coming back, a cold start). The page re-reads, and when the
report differs from the last one sent it `PATCH`es `mls/devices/:userId/:deviceId/metadata` with
`notificationState` (owner-bound, a state it cannot read is a 400; the row's other columns and
`createdAt` are untouched). A failed send is logged and the next event retries. On a cold start the
first read may find no snapshot yet: that is EXPECTED, logged at info by the Rust command, and
the writer's event re-reads it - no register is ordered after a write by a clock.

**Android `permission`.** `checkSelfPermission` answers DENIED before the first prompt too, so
`granted` -> `granted`; else `denied` when the OS dialog was shown on this install (a durable page
flag set when `requestPermission` answers) or the system offers a rationale (`shouldShowRationale`,
only after a refusal); else `not-determined` (the server's `not-asked`). A phone refused before the
flag existed and out of rationales reads `not-asked` - counted off all the same.

The maker and battery fields are for the page's own use (the banner owed next) and are NOT reported
to the server ([register](../compliance/register-of-processing.md)).

**Re-measured 2026-11-17 (production read-only, still on `1.6.12`).** Same shape: of the phones that
ran in 24 h, every older build holds a row (0 of 117), `1.6.12` does not on 15 of 75 Android and 12
of 59 iOS. Three facts the earlier reads did not have. **No request leaves these phones**: 26 of the
27 called `register-device` (204 lines since the last restart) and not one `[PUSH_REGISTER]`,
`[PUSH_UNAVAILABLE]` or row deletion names them; the edge's access log shows 4 `401` on
`POST /api/mls/push/register` against 224 `201` over the same hours - so the ladder ends before the
request, or waits forever before it. **Mostly one launch each**: 13 of them made one
`register-device`, 6 two. **Not only new enrolments**: over the phones that ran in 72 h, grouped by
the device's earliest session row,
`1.6.12` phones whose first session predates the `1.6.12` deploy are tokenless too (15 of 100 since
before 2026-11-07, 18 of 34 from the week before), while the phones of the same enrolment weeks still
on an older build hold their row (0 of 145) - so the build, not the enrolment, carries it.

**Why `last=` was not enough, and what it now says.** The client-side branches that end without a
request are an `unauthorized` ladder (the session's token source threw, or a renewed token was
refused) and a ladder parked on an await (the permission rationale or dialog, the OS token, the
session token, the request itself). The bare terms merged them:
`unauthorized` covered six causes and `in-progress` / `started` named no await. They are now
QUALIFIED - `unauthorized:<session-expired|device-revoked|signing-out|identity-split|renewed-refused|other>`
(the token source's verdict, a `tokenVerdict` field each of its error types sets at the throw -
`utils/tokenVerdict.ts` - since the auth store cannot be imported by the push service, and a class
name would turn into `other` on a rename) and `in-progress:<stage>` / `started:<stage>` with
`permission`, `os-token`, `session-token`, `sending` (the durable `started` marker carries the
stage, so a process that died parked leaves where). No stage names the pause between two attempts:
each failed attempt records its final outcome first, which the report states over any stage. The server allowlists the qualifier per term (`parsePushOutcome`); an older
build's bare term is still accepted.

Tests: `PushNotificationService.reconcile.test.ts`, `mlsDeliveryApi.pushRegistered.test.ts`,
`TauriMlsService.pushReconcile.test.ts` (client); `devices.controller.push-presence.spec.ts`,
`utils/push-coverage.spec.ts`, `utils/push-coverage.integration.spec.ts` (the predicate against
PostgreSQL) (server). **What closes the incident** is the `[PUSH_COVERAGE]` WARN
lines reading zero for the build that ships this, and their `last:` tally naming the branch and
the await if they do not (the backlog entry deleted 2026-11-22, read).

**A phone BROWSER is not a phone, and the predicate counted it as one (production read-only,
2026-11-22).** The daily line of 2026-11-21 read `android build=1.7.2 without=18/29` and
`ios build=1.7.2 without=25/26`, all `last: unstated`, and looked like an 80 % regression of `1.7.2`.
It was not: grouped by the device id's prefix, **all 43 were `web-` ids** - a browser on a phone,
running the `1.7.2` web bundle - and every one of the 13 native `1.7.2` devices held its row (one
stated `no-token`, counted apart). `deviceOs` answers "which OS": the web client fills it from the user
agent (`detectRuntimeDeviceOs`), so a phone browser writes `android`/`ios`, and states no `pushOutcome`
because the web registers no push - hence `unstated`. Across the whole table, no `web-` device has
ever held a `push_token` row (365 phone-browser key packages; every one of the 366 rows is a `tauri-`
id). The device id's prefix is the fact for "is this the app": a client mints its id once as
`<platform>-<userId>-...` with its MLS runtime, `tauri` or `web` (`BaseMlsService.generateDeviceId`),
and never changes it. The classifier is `INSTALLED_APP_DEVICE_PREFIX` / `isInstalledAppDevice`
(migration-055 work landed the same filter first; browser-only members are its information line).
**Nothing is dropped in silence**: ids of NEITHER prefix are counted by `PUSH_UNKNOWN_ID_SQL` and
accused at WARN, since such an id is a native build whose coverage the count no longer measures
(production, 2026-11-22: 0 of 757 phone-OS key packages). The client's half of the contract is
pinned by `frontend/src/lib/services/deviceIdPrefix.test.ts`. **The earlier
readings carry the same error and are not re-measured here**: the `unstated` devices of the `1.7.0`
line (2026-11-20) and the `1.6.12` populations above were very likely phone browsers too - the web
bundle reports the version production serves - and `key_package` keeps only each device's latest row,
so that cannot be checked any more. The `in-progress:*` and other STATED outcomes are native by
construction (only the app states one).

#### Push delivery records - daily totals and the last delivery per device (2026-11-21)

**Why.** A read-only production diagnosis on 2026-11-21 could not answer "was member X's
notification sent, and did it arrive?". The batch path printed only a total
(`[PUSH_SEND] FCM sent batch pushed=N of M`), and every counter lived in container logs that reset
at each deploy. The owner decided "totals + last delivery" the same day: two records, no content,
kept in the database (migration `054`, additive; `utils/push-delivery-records.ts`).

**What is stored.**

- `push_delivery_daily` - one counter per (UTC `day`, `kind`, `platform`, `outcome`, `code`). `kind`
  is the send path: `message` (an MLS frame to an offline device, `sendFcmForQueued`), `social`
  (`sendPushToUser`: posts, comments, reactions, salons, reminders), `ring` (FCM or the iOS VoIP
  push), `ring_end`, `welcome_request`, `mail_check` (the iPhone's periodic silent mail check,
  `MailCheckPushService` - counted, but never stamping `lastPushSentAt`, [lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)). `outcome` is `attempted`, `accepted`, `failed` (under the
  provider's `code`: the FCM `messaging/*` code, `none` when the throw carried none, `apns-voip/gone`
  or `apns-voip/refused` for a VoIP ring - its HTTP status stays on the `[apns-voip]` line) or
  `pruned` (the failure proved the token gone and it was removed, counted ON TOP of its `failed`).
  On every row group `attempted = accepted + failed`. A device with no token, a muted category, a
  wake withheld because its envelope could not be stored: nothing was asked of a provider, nothing
  is counted. No account, no device: not personal data.
- **The content-free wake, on both ends (2026-11-30)**: an accepted push that was a WAKE is also
  counted `woken`, ON TOP of its `accepted`, under the code `message/visible`, `message/silent` (an
  MLS frame, by the `silent` bit the wake carried) or `envelope`; and every answer of
  `GET /mls/push/wake` is counted under the kind `wake_fetch`, outcome `served`, `served_again` (an
  envelope served before - a lost response asked again, not a new wake acted on) or `gone`, the same
  code, and the platform of the fetching registration (`unknown` when it has none left). A refused
  request is not counted: a `400`, a PushSecret `403`, and a `429` from `PushSecretThrottlerGuard`
  (the device then draws "could not be loaded"; that wake lands in `unfetched`). **`served_again`
  exists for envelopes only** (their row keeps `servedCount`); an MLS frame keeps no serve count, so a
  second fetch of one frame counts `served` twice. The Android handler's immediate fetch is one request;
  one that got no answer is HELD and replayed once a network is back (since 2026-12-03,
  [HeldFrameWorker](../frontend/mobile.md)), and a replay is a second fetch, so a wake whose first
  attempt was lost and whose replay was served counts `served` ONCE, later; a repeat is otherwise a
  wake the provider delivered twice - rare - and it reads `unfetched` LOW by that much. So `woken` minus `wake_fetch` is, per day and
  platform, the wakes no device acted on - [reading 4](../backlog.d/push-payloads-content-free-push.md#p1---push-payloads-carry-nothing-for-google-and-apple-owner-recorded-2026-11-01-decided-and-built-2026-11-02-switch-off-raised-from-p2-on-2026-11-10-by-principle-1-of-the-charter)
  of the production switch, which the `[PUSH_WAKE]` log lines could not answer across a deploy.
- `push_token."lastPushSentAt"` - the last time a provider ACCEPTED a push for that registration.
- `push_token."lastPushFetchedAt"` - the last time its native handler fetched what a push pointed at,
  `GET /mls/push/fetch-proto` or `GET /mls/push/wake` (frame or envelope) - the server's own sight of
  a push ARRIVING, which the diagnosis had to read from the edge access log. Stamped on every fetch
  the PushSecret admitted, a `gone` answer included (the push still reached the handler). **Not
  evidence for every push**: a full push whose ciphertext rode inline is never fetched, so the date
  speaks for wakes and for frames carried by reference.
- Both dates live on the registration row, so every deletion of it takes them: a session end, a
  revocation, an invalid-token prune, the account's erasure. The registration's upsert names its
  columns, so a re-registration keeps them.

**What the device reports, so `unfetched` has causes (2026-12-15, G6).** `woken` minus `wake_fetch`
is the sum of three different things the server cannot tell apart, and the production week of
2026-12-14 read 3.2 % against a 1 % threshold with no 403 and no 429 in the edge log (so no request
that reached the server was refused). The Android handler therefore keeps COUNTS of the VISIBLE wakes
it received and reports them in the header `X-Canari-Wake-Report` of its next `GET /mls/push/wake`
(`received=3,held=1`; the contract is `libs/contracts/wake-device-report.json`, asserted by
`wake-device-report.spec.ts` and `WakeReportTest`). The server adds them to `push_delivery_daily` under
the kind `wake_device`, platform of the registration, code `message/visible`, outcome:

| outcome | the device counted |
| --- | --- |
| `received` | a visible wake reached its handler (counted first, before any drop) |
| `foreground` | the app was in front: nothing fetched on purpose, the WebSocket delivers |
| `held` | the fetch got no answer (transport, 5xx/408/429, or the window closed): held for a replay |
| `failed` | a failure a network cannot change (a fault, a 4xx, a body naming no frame): not held |
| `recovered` | a held wake's replay was answered by the server and settled |

No migration: `kind` and `outcome` are free varchar (11 and 9 characters). Counts only: no id, no
conversation, no timestamp; the day is the day the report ARRIVES. The counts live on the device
(`WakeReportStore`) until a fetch the server answered 200 took them; the request's own counts are
subtracted, so a wake counted meanwhile stays. **A response lost after the server counted resends the
same counts: a small over-count, accepted.** A silent wake (a Welcome, a receipt) is not reported.

**How G6 reads the three causes** (all of them BOUNDS, over the same 7 days and platform `android`):

1. `woken(message/visible) - received(wake_device)` bounds causes 1 and 2 together: a push the
   provider never delivered (not delivered within the TTL, phone offline) and a push the OS never ran
   the handler for. The device cannot tell these apart, so they stay lumped. It is a lower bound while
   reports are in flight (a device reports on its NEXT fetch) and counts only devices that fetched again.
2. `foreground` = received on purpose and not fetched: NOT a defect, and to be subtracted from the
   `unfetched` the 1 % is judged on (the handler never fetches a wake with the app in front).
3. `held - recovered` = cause 3 still unresolved; `failed` = a defect, accused at ERROR on the device.

The residual `received - foreground - held - failed - served(wake_fetch)` is a handler that started
and died before its request was made or answered.

**Read on a device, 2026-12-15** (Mi 9T, `1.11.0-alpha.1`, dev): with the app closed and airplane
mode on, a message sent, then airplane mode off, the wake arrived about 6 s after the network came
back and the real notification showed once, with no duplicate. A second wake after HOME did the same.
A message received with the conversation in front came over the socket with no wake. Dev's
`push_delivery_daily` then held `wake_device / received / message/visible = 2`, one per wake. That
proves the device-to-server chain. `held` and `recovered` cannot be produced on the bench: in airplane
mode the provider delivers nothing, so the handler never meets a failed fetch, and no bench tool blocks
the server alone. Those branches stay pinned by `WakeReportTest` and the held-wake JVM tests, and
production's own counts are their reading.

**Who does not fetch: the wake counters by app version band and notification state (2026-12-16, G6,
migration `065`).** The owner asked whether the ~2.7 % of Android wakes never fetched are old devices.
`push_delivery_daily` cannot say, and an envelope is deleted once served, so nothing per message
survives. `push_wake_daily` repeats the `woken` sends and the `wake_fetch` answers (and only those)
with two more keys: `app_version` (major.minor of `key_package."deviceAppVersion"`, `unknown` when
none or unreadable) and `notification_state` (`key_package."notificationState"`, `unknown` when
none). A second table and not two more primary-key columns, so a release without it still upserts
`push_delivery_daily` during a deploy or a rollback; the old table is unchanged. Both sides resolve
the dimensions THE SAME WAY, at flush, from the same device's `key_package` row (one `LEFT JOIN`, no
lookup on the send path; the tally keeps the device per count and the writer joins), so `woken` and
`served`/`gone` of one device always land under identical keys. A fetch by a device with no
`key_package` row counts `unknown/unknown`. Aggregate only: no account, no device, no content, a few
dozen rows a day; the version is a band and the state one of five words. Counted from the day the
migration is deployed (nothing before it is attributable). A failed write logs a WARN that names it.
The platform stays in the key, so the query below filters `android`.

```sql
-- Unfetched rate of visible wakes per app version band and notification state, last 7 days (UTC).
-- unfetched = woken - (served + gone): a gone wake reached the server, so it counts as answered.
SELECT app_version, notification_state,
       SUM(count) FILTER (WHERE outcome = 'woken')                       AS woken,
       SUM(count) FILTER (WHERE outcome IN ('served', 'gone'))          AS answered,
       SUM(count) FILTER (WHERE outcome = 'woken')
         - SUM(count) FILTER (WHERE outcome IN ('served', 'gone'))      AS unfetched,
       ROUND(100.0 * (SUM(count) FILTER (WHERE outcome = 'woken')
         - SUM(count) FILTER (WHERE outcome IN ('served', 'gone')))
         / NULLIF(SUM(count) FILTER (WHERE outcome = 'woken'), 0), 2)   AS unfetched_pct
  FROM push_wake_daily
 WHERE platform IN ('android') AND code = 'message/visible'
   AND day >= (now() AT TIME ZONE 'UTC')::date - 6
 GROUP BY 1, 2
 ORDER BY woken DESC;
```

Read it with its limits: a device reports its version and state at `register-device`, so a device
that updated since reads its older band until it next registers; `unknown` fetch rows with no `woken`
twin are wakes whose device deleted its `key_package`; a per-band sample under about 30 wakes is
noise, and the sum over all bands still equals the `push_delivery_daily` figures (check it once).

**How a count rides exactly one request.** The device CLAIMS what it owes into an in-flight slot
under one lock when it builds a request, so a concurrent fetch (a burst, a live wake and a replay)
carries none of it. A 200 drops the slot; any other end (4xx/5xx, transport) restores the counts. A
slot left by a dead process is folded back at the next claim. A response lost after the server
counted still resends: a small over-count. So does a death in the tiny window of `finish()` between
the in-memory `LIVE.remove` and the save: an ANSWERED slot is then folded back as an orphan and sent
once more, the accepted over-count. A count the cap cuts when folding is logged at WARN (token and
count), never silent. Each token is capped at 1000 per request (the device
clamps, the server drops a larger claim): a day's visible wakes per device are far below it.

**Where they are written, and what it costs a send.** Each send path fills a `PushDeliveryTally` in
memory while it sends (`attempted` before the provider call, then `accepted` or `failed` /
`pruned`) - no I/O. Once the batch has settled, the ONE hook (`recordDeliveries` in
`MessagingService` and `CallsService`) hands it to the process's one writer, `PUSH_DELIVERY_RECORDER`,
and returns. It is called from a `finally`, so a token prune that throws (the provider said the token
is gone, the DELETE failed) still records the batch - as `failed`, never `pruned`. A message fan-out
hands over once, when its last push settled (beside the `FCM sent batch` line); a lone deferred push
hands over its own. The fetch routes hand over the device the same way and answer at once: the
handler's answer never waits on its registration row, which an envelope store, a send's stamp or an
erasure may hold while the OS counts the handler's background budget.

**What it costs the database.** The recorder writes ONE thing at a time per process and folds
everything handed over meanwhile into the next write: the tallies of one kind into one tally, the
fetched devices into one set. So each write is at most one counter upsert per kind (a handful of
rows), one UPDATE stamping `lastPushSentAt` on the accepted registrations and one UPDATE stamping
`lastPushFetchedAt` on the devices that fetched - on ONE pool connection, however many batches
arrived. Without it, every batch was its own un-awaited autocommit upsert on the same few hot
counter rows of the day, each holding a pool connection while it queued on the row lock. The bound
is per process: N replicas write N at a time, which is what the deadlock rule below is for. **A write
that fails logs `[PUSH_RECORD] ... NOT recorded|stamped` at WARN, naming what was lost, and never
fails a send or a fetch.** No timer, no retry: the next write starts when the previous one ends. A
throw out of the writer itself (a defect, every write's failure is caught inside it) is an ERROR
naming what it dropped (`[PUSH_RECORD] the writer failed - DROPPED trace=... kinds=... fetched=N`).

**What it does not survive, said rather than hidden.** A write that NEVER settles - a database that
holds the connection and never answers - stalls the writer with no line at all: everything handed
over after it piles up in memory, folded, unwritten, and the sends it counts are not affected. No
timer bounds it; a deadline here would be a guess about the database. At a release's SIGTERM,
`drainOnSigterm` finishes the join-ask work, then waits for the message fan-out batches still
sending (each is TRACKED with `trackBatch`, since the fan-out returns before its pushes settle;
`finishBatchesInFlight` logs `[PUSH_RECORD] exit - N send batch(es) still waiting on their pushes`),
and only then calls `PUSH_DELIVERY_RECORDER.drainForExit()`, which FIRST logs, synchronously, what is not yet written (`[PUSH_RECORD] exit - not yet written:
attempted message:N social:M, K fetched device(s); write in flight: ...`) and only then waits for the
writer - so a stalled write killed by the SIGKILL after the grace period still leaves that line. A
process killed without a SIGTERM loses what was pending, unlogged.

**Why it cannot deadlock.** The counter rows are inserted in one order (platform, outcome, code,
`WITH ORDINALITY ... ORDER BY`), so two replicas' writes over the same rows wait for each other.
Both stamps lock their registrations in `("userId", "deviceId")` order with `FOR NO KEY UPDATE` (the
strength the UPDATE itself takes, so it blocks no foreign-key check). Every other statement that
locks SEVERAL `push_token` rows takes them in that order too: `deleteAccountPushTokens` and
`storeEnvelopes` (one account, `deviceId` order) and the 90-day sweep `deleteStalePushTokens`, which
locked in scan order until this change. The rest touch one row each, and a statement holding one
lock cannot close a cycle. `GREATEST` keeps a date from going back when two writes commit out of
order; the day and the dates are the DATABASE's clock (UTC), one for every replica.

**The lead's queries** (read-only; production access is in the private operations notes). Member X,
per device - the account id is the core-service user id:

```sql
SELECT "deviceId", platform, "createdAt" AS registered,
       "lastPushSentAt"    AS last_sent,
       "lastPushFetchedAt" AS last_fetched,
       "wakeVersion"
  FROM push_token
 WHERE "userId" = :'user_id'
 ORDER BY "lastPushSentAt" DESC NULLS LAST;
```

No row: the device holds no registration (see the coverage section above, and `[PUSH_MISSING]`).
`last_sent` recent and `last_fetched` older than it on a wake-capable device: the provider took the
push and the handler did not fetch it - the phone, the OS or the provider's delivery, not this server.

The last seven days, per path and platform, failures by code:

```sql
SELECT "day", kind, platform,
       sum(count) FILTER (WHERE outcome = 'attempted') AS attempted,
       sum(count) FILTER (WHERE outcome = 'accepted')  AS accepted,
       sum(count) FILTER (WHERE outcome = 'failed')    AS failed,
       sum(count) FILTER (WHERE outcome = 'pruned')    AS pruned,
       string_agg(code || '=' || count, ' ' ORDER BY count DESC)
         FILTER (WHERE outcome = 'failed')             AS failures_by_code
  FROM push_delivery_daily
 WHERE "day" > (now() AT TIME ZONE 'UTC')::date - 7
 GROUP BY "day", kind, platform
 ORDER BY "day" DESC, kind, platform;
```

The content-free wake, per day and platform - [reading 4](../backlog.d/push-payloads-content-free-push.md#p1---push-payloads-carry-nothing-for-google-and-apple-owner-recorded-2026-11-01-decided-and-built-2026-11-02-switch-off-raised-from-p2-on-2026-11-10-by-principle-1-of-the-charter)
(`unfetched` is the wakes no device acted on: a phone offline past the TTL, a fetch that failed on
the device, or one the OS never ran; its share of the VISIBLE wakes bounds the "could not be loaded"
notification from above, the design's Q7 threshold of 1 %):

```sql
WITH w AS (
  SELECT "day", platform, code,
         sum(count) FILTER (WHERE kind <> 'wake_fetch' AND outcome = 'woken') AS woken,
         sum(count) FILTER (WHERE kind = 'wake_fetch' AND outcome = 'served') AS served,
         sum(count) FILTER (WHERE kind = 'wake_fetch' AND outcome = 'gone')   AS gone,
         sum(count) FILTER (WHERE kind = 'wake_fetch' AND outcome = 'served_again') AS served_again
    FROM push_delivery_daily
   WHERE "day" > (now() AT TIME ZONE 'UTC')::date - 7
     AND (outcome = 'woken' OR kind = 'wake_fetch')
   GROUP BY "day", platform, code)
SELECT "day", platform, code, woken, served, gone, served_again,
       woken - coalesce(served, 0) - coalesce(gone, 0) AS unfetched,
       round(100.0 * (woken - coalesce(served, 0) - coalesce(gone, 0)) / nullif(woken, 0), 2) AS unfetched_pct
  FROM w ORDER BY "day" DESC, platform, code;
```

A fetch can land on the UTC day after its send, so a day's `unfetched` may dip below zero around
midnight; read the week's sum, not one day.

A measurement taken from these names roles and counts, never people, when it is written into this
repository ([durable-rules](../durable-rules.md#a-measurement-taken-from-production-names-roles-and-counts-never-people---this-repository-is-public)).

Tests: `utils/push-delivery-records.spec.ts` (the tally, the statements, the WARNs, the recorder
folding a burst into one write), `services/messaging.push-delivery-records.spec.ts` (`sendPushToUser`
and a fan-out hand over once per batch, a failed write changes no answer, a prune that throws still
records), `services/calls.service.spec.ts` (a ring with a gone VoIP token, and its clear throwing),
`controllers/push.controller.wake.spec.ts` (the fetch stamp on both routes, the answer not waiting
for it), `migrations/054_push_delivery_records.integration.spec.ts` (the SQL against PostgreSQL:
counts add, concurrent writes lose nothing, the recorder's burst lands whole, the stamp never goes
back, the 90-day sweep, the erasure takes the dates).

#### Transport - single gateway (FCM)

Both platforms are delivered through **Firebase Cloud Messaging**; there is no direct
APNs provider in the backend. For each `PushToken`, `MessagingService` issues one
`getMessaging().send()` carrying **only the half that token's platform reads**:

- an Android token gets the `data` map - read by `onMessageReceived` (fires foreground **and**
  background) - plus an `android` block (`priority: high`, 24 h TTL);
- an iOS token gets the `apns` block alone, shaped by `buildApnsRequest` in `push-payload.ts`,
  which spreads the same fields into a self-contained APNs payload.

**Why it is split, and it was not until 2026-08-30.** Every message used to carry both blocks, so
the ciphertext travelled **twice** in one message - and FCM sizes the MESSAGE, not the half the
device will read. On the shape that failed: `data` 3 789 B + `apns` 4 005 B = **7 794 B against a
4 096 B limit**, for a proto the guard had passed. That refused ten pushes in one run, to one
Android device, twice over (2026-08-29 and 2026-08-30, `Message is too large. The maximum is 4K`).
FCM ignores the `apns` block for an Android token and the `data` map is redundant for an iOS one,
so nothing was gained by sending both. `push-payload.spec.ts` pins the arithmetic, including the
case where each representation alone fits and their sum does not.

**The inline-ciphertext budget is computed from the fields, never chosen ahead of them.** The guard
was `Buffer.byteLength(protoB64) <= 3_500` applied to the ciphertext ALONE, under a comment
correctly stating the 4 KB budget belongs to the payload - so it bounded a quantity strictly
smaller than the one the limit is about. `inlineProtoBudget` now builds the payload with an empty
proto, measures **both** representations and leaves what the tighter one allows: the APNs framing
plus its `aps` block costs about 216 B more than the raw data map, and one payload is built for all
of a user's devices. What it protects against is `senderName` and `groupName`, which are unbounded
user text that nothing upstream caps. A proto that does not fit is not an error - the client fetches
the ciphertext instead - but it is logged, because a budget routinely too small is the fixed fields
growing and nothing else watches them.

A size refusal now logs `[PUSH_SIZE]` naming what was actually sent, both representations and the
largest single field: FCM's own error names no quantity at all, which is why ten identical refusals
said only "too large".

##### WHAT THE PAYLOAD TELLS GOOGLE, AND THE HALF THAT STOPPED (2026-09-22)

The MLS ciphertext protects what was SAID. Everything around it is cleartext to FCM, and to APNs for
an iOS token: `groupId` and `queuedMessageId`, `senderId`, the `silent` / `isWelcome` /
`isGroup` / `isKeyDistribution` flags, `createdAt` - and, until this date, `senderName` and
`groupName` on every frame. **Those last two are the only unbounded USER TEXT in the payload**: a
real student's display name and a conversation's title.

**A silent frame draws nothing, so nothing read them there**, measured on both clients:

- the Android service returns out of `onMessageReceived` before any notification is built. The one
  decision it does take on a silent frame - the cross-device dismissal - reads `groupId`, `senderId`
  and `silent` and nothing else. The only other reader was a `Log.d` line;
- the iOS NSE is **not woken at all**. It runs on `mutable-content: 1` ALERT pushes, and every
  silent frame is sent `content-available: 1` / `apns-push-type: background`.

At least **28% of queued frames are commits** (4 082 of 14 493 rows on production, 2026-09-22),
before counting read receipts, own-device copies and Graine seeds, which are silent too. So the two
keys are now **absent** - not empty, because FCM counts key names as well as values - on any frame
with `silent: true`, and the bytes they freed go to the inline ciphertext. `push-payload.spec.ts`
pins both directions, and the one consumer that will want them back is listed with the switches that
revive calls ([calls](../frontend/modules/calls.md)).

**What still travels, and is not a defect to be fixed quietly.** A VISIBLE message still carries both
names, because they are what the banner draws before anything is decrypted, and the APNs
`alert.title` is `senderName || groupName` - what an iPhone shows when the extension cannot run. That
is a genuine trade: removing it costs a user the ability to tell who a notification is from when
decryption fails. It is recorded here rather than left implicit, so the next reader knows the
remaining disclosure is a decision and not an oversight.

#### The one sentence this server still composes, and the column that tells it the language

Every other sentence on the push path is written BY the device: `push-content.ts` sends
`contentKey` + `actorName` + `contentArg` and the native tables build the wording, precisely because
the server cannot know who is reading. **One sentence cannot follow that rule** - `APNS_FALLBACK_BODY`,
the `alert.body` of a visible MLS message push. It is what an iPhone shows when the Notification
Service Extension does not run or cannot decrypt, and in that state the device has composed nothing.
It was `'Nouveau message'`, hard-coded, for every user in every language.

**So the language is CARRIED to the decision rather than guessed at it.** `push_token.locale`
(migration `020`) is written by `POST /mls/push/register` from `getLocale()`, the app's own choice -
the same fact `push_context.json` already mirrors natively for the NSE. `buildApnsRequest` takes it
and picks from a two-entry table; null reads as the base locale, and so does a tag the table does not
know, because refusing a registration over a language would cost the device every notification to
spare it one word.

**Two things this cost, and neither was visible from the column alone.**

- **The client's skip predicate had to be re-visited.** `registerPushToken` skipped the POST when the
  FCM token was unchanged - and `changeLocale` reloads the document while `sessionStorage` survives a
  reload, so the one registration that exists to record a language change is exactly the one that
  would have been skipped. The stored value is now `<token>|<locale>`: a skip key, not a token, and
  the sign-out's native end reads it for presence only. Adding a second discriminator means re-visiting every
  predicate that tested the first.
- **The inline-ciphertext budget is one number for devices that may read different languages.** It is
  computed once per message, the ciphertext it admits is chosen once, and only then is the payload
  built per device - so a per-device body must never be able to make a payload larger than the one
  the budget measured. `inlineProtoBudget` sizes on `LONGEST_FALLBACK_LOCALE`, derived from the table
  rather than typed, so adding a language can only ever make the budget tighter. `push-payload.spec.ts`
  pins it by filling a payload to the budget and asserting every language still fits; sizing on the
  short language instead fails three of its tests.

**Why not an APNs `loc-key`, which looks cleaner.** It would need no column at all: iOS resolves it
against the app's own `Localizable.strings`, in the device's language. It is a REGRESSION today. iOS
shows the RAW KEY when a `loc-key` does not resolve - it does not fall back to `body`, so sending
both does not help - and `notif.message.encrypted` entered `canari_iOS/*.lproj` only on 2026-08-15
(`e3593d4e`) while the NSE has existed since 2026-07-21. A build from that window would show the
literal text `notif.message.encrypted` on precisely the path this is meant to fix. It also reads the
DEVICE's language, where everything else here reads the in-app Canari locale.


FCM applies the `android` block to Android tokens and **relays the `apns` block to Apple's
APNs** for iOS tokens, using the APNs `.p8` auth key uploaded in the Firebase console
(Project Settings → Cloud Messaging → APNs Authentication Key). Visible iOS pushes carry
`mutable-content: 1` so a Notification Service Extension can decrypt and rewrite the alert
(until that extension ships, the generic fallback title/body is shown); silent frames carry
`content-available: 1`, mirroring the Android data-only push. iOS clients register their
**FCM** token (not a raw APNs device token) via `/api/mls/push/register` with `platform: "ios"`.

**One send, two payload builders.** Every push leaving this service goes through
`MessagingService` and carries an `apns` block: `buildApnsRequest` shapes the MLS one,
`buildInternalApnsRequest` the non-MLS one (community channel messages and their silent
`channel_read` frames, posts, form reminders - everything arriving from social-service on
`POST /api/internal/push/notify`). That endpoint **delegates to `sendPushToUser` and sends nothing
itself**: it used to hold a second copy of the send loop, identical minus the `apns` block, and FCM
turns a message with no `apns` block into a data-only push - never surfaced by iOS, never handed to
the NSE. Every salon message, post, form reminder and cross-device read frame was therefore dropped
by every iPhone while the endpoint answered `sent` (fixed 2026-08-16; `internal.controller.push.spec.ts`
asserts the block on the message that actually reaches FCM, because `push-payload.spec.ts` had
covered the builder field by field and none of it applied to a caller that never called it).

**Which iOS process a push reaches is decided here.** `mutable-content: 1` (alert) runs the
Notification Service Extension; `content-available: 1` (background) is meant for the app
(`canari_push.mm` `CanariHandleBackgroundFrame`, an allowlist of dismissals since 2026-10-17 -
before that the hook taking it was never installed, see
[mobile](../frontend/mobile.md#silent-frames-reach-the-app-through-a-method-canari-adds-2026-10-17))
and never goes to the extension. So a silent type such as `channel_read` is acted on by the app
alone, and listing one in the NSE's switch is a branch that cannot execute.

**The alert's `sound` names a palette-A trill** (`IOS_NOTIFICATION_SOUND`, bundled in the app and
the extension, [sounds](../frontend/sounds.md)): the "message" trill on an MLS alert (a `mentions`
frame stays soundless and the extension sets the "mention" trill once it reads a mention); on an
internal alert, the trill of the Android channel the same push lands on - a salon message "mention"
or "message" by the per-recipient `mentioned`, a message reaction "reaction", and comments "comment", forms "confirm", and every other social kind (posts, likes, followers, the agenda, a live, a win) NO sound: the key is omitted, as Android's silent `canari_social` (owner, 2026-12-09). `frontend/src/lib/mobile/channelPushFields.test.ts` pins both directions across the
seam.

**Client config & build:** the Firebase client config files are gitignored and injected by CI
from secrets - `GOOGLE_SERVICES_JSON` (Android → `google-services.json`) and
`GOOGLE_SERVICE_INFO_PLIST` (iOS → `canari_iOS/GoogleService-Info.plist`). The iOS Firebase
SDK is pulled via **Swift Package Manager** (not CocoaPods). The APNs↔FCM token bridge relies
on Firebase's App Delegate Proxy (`FirebaseAppDelegateProxyEnabled`, which must stay enabled).
The iOS `aps-environment` entitlement is `production` for TestFlight/App Store builds.

#### iOS background execution

Android prunes the pending MLS database from an expedited `MlsBackgroundWorker` (WorkManager). The
iOS peer is a **`BGProcessingTask`** (`fr.emse.canari.cleanup`, listed in
`BGTaskSchedulerPermittedIdentifiers`): its launch handler is registered in `canari_ios_bootstrap`
(before `UIApplicationMain`, as `BGTaskScheduler` demands) and runs
`canari_native_cleanup_pending_db` to clear `mls_pending.db`. A request is re-submitted on every
background entry (`willResignActive`) and after each run, but iOS decides when - there is no
guaranteed cadence.

**Force-quit is terminal on iOS:** once the user swipes the app away, iOS delivers **no** silent
`content-available` data pushes and runs **no** `BGTask` until the app is manually relaunched. This
is a platform constraint with no workaround; visible (`mutable-content`) alert pushes still arrive
and wake the (future) Notification Service Extension, so the user is never fully silenced, but
background state-sync only resumes on next open. Android has no equivalent restriction.

#### Notification quick actions (reply / mark as read)

Both platforms attach two inline actions to an MLS message notification (never on a `channel_`
conversation - channels are server-authoritative, no MLS outbox to route through): "Repondre"
(text input) and "Marquer comme lu". Both fire while the app is fully killed - Android via a
`BroadcastReceiver`, iOS via a brief OS relaunch to deliver `didReceiveNotificationResponse`.

Since the TS runtime that normally builds an `AppMessage` proto isn't running, a minimal
dependency-free protobuf encoder (`mobile::proto_fields::build_text_app_message` /
`build_read_receipt_app_message` in `frontend/src-tauri/src/mobile/proto_fields.rs`) is exposed
identically to Android JNI (`nativeBuildTextMessageProto`/`nativeBuildReadReceiptProto` on
`CanariFirebaseMessagingService`) and iOS FFI (`canari_native_build_text_message_proto`/
`canari_native_build_read_receipt_proto`). Both actions reuse the existing outbox-drain path
unchanged: the built proto is appended to the `outbox_pending.ndjson` mirror and drained
immediately via the same `drainOutboxBackground`/JNI-or-FFI encrypt + `/api/mls/push/send` call
the background welcome-join/decrypt flows already use.

- **Reply** queues a plaintext `TextMsg` entry (`silent: false`) and only clears the notification
  once the drain actually delivers it (0 remaining) - a queued-but-undelivered reply keeps the
  notification so the user can retry from the app.
- **Mark as read** clears the notification immediately (visible feedback), then best-effort sends
  a silent `SystemMsg{event:"read_receipt"}` (`silent: true`) covering every messageId cached for
  that conversation in `fcm_message_cache.ndjson`. This is cross-device sync only - a peer/sibling
  device receiving that silent push cancels its own notification (existing read-state-sync path);
  this device's local unread-badge/readBy state is not reconciled and self-corrects next time the
  conversation is opened in-app.
- Android: `CanariNotificationActionReceiver.kt` (`ACTION_QUICK_REPLY`/`ACTION_MARK_READ`
  broadcasts). The outbox/notification helpers it shares with `CanariFirebaseMessagingService` live
  in that service's companion object, taking an explicit `Context` param (a bare
  `CanariFirebaseMessagingService()` instance is Context-unsafe - `Service` extends
  `ContextWrapper`, and `attachBaseContext` is never called on a manually-instantiated one).
- iOS: `CanariRegisterNotificationCategories`/`CanariHandleQuickReplyAction`/
  `CanariHandleMarkReadAction` in `canari_push.mm`, wired into `CanariNotificationDelegate`'s
  `didReceiveNotificationResponse`.
- iOS gotcha: the action buttons only appear when the delivered notification carries
  `categoryIdentifier == "canari_message_category"`. The app-alive path stamps it in
  `CanariShowLocalNotification`, but when the app is fully killed the NSE
  (`canari_NSE/NotificationService.swift` `applyMessageContent`) is the ONLY path that builds the
  visible alert, so it must stamp the same id too (MLS DM/group only) - the backend APNs payload
  does not send `aps.category`. iOS retains the category the app registered across termination, so
  the stamp is enough.
- Gotcha: the outbox mirror rewrite (both platforms) must persist the `silent` flag on every
  write, or a control event that survives one failed drain attempt loses its silent flag on retry
  and resends as a visible push.

#### The outbox mirror has two writers

`outbox_pending.ndjson` is written by the page (its outbox queue, `syncOutboxMirror` -> Rust
`store_outbox_mirror`, `commands/outbox_mirror.rs`) and by the native side (a quick reply or a read
watermark queued from the shade, the drain's rewrite of what it left). Until 1.7.3 the page rewrote
the file WHOLE from its queue, under no lock the native writers take, and adopted the lines it did
not know only at a login - so a line the native side wrote while the page was warm in the background
was erased by the page's next outbox mutation, an `unsendable` one included (principle 2,
[principes](../../principes.md): the essential is never lost). Now:

- **Each line says whose it is.** The page's lines carry `owner: "page"`, stamped by the Rust
  command. A line with no owner - native, or written before the stamp existed - is native. Every
  native rewrite carries the stamp through: Kotlin's `OutboxMirrorEntry.owner`, and iOS rewrites a
  line from the dictionary it read (`CanariOutboxEntry.fields`), which keeps `unsendable` there too.
- **The page writes only its own lines** (`merge_outbox_mirror`): every native line kept, then its
  mirrored entries - unless the page HOLDS a native line's id. `held` is the id of every entry its
  queue holds, the parked and failed ones it does not mirror included, so an adopted entry the page
  shows failed is never handed back to the native drain. A page line it no longer queues is dropped
  (sent, withdrawn, discarded). A native VERDICT on the current line of a page id (`NATIVE_VERDICTS`, an
  allowlist: `unsendable`) is carried onto the page's copy, so a drain's "never from here" is not
  erased by the page's next write. An empty result deletes the file.
- **The file is read lossily, never wedges the page's writes, and what it holds is read back.**
  Bytes that are not UTF-8 spoil only their line. A file that cannot be read at all is moved aside
  to the FIRST FREE `outbox_pending.unreadable.<n>.ndjson` - never over an earlier one - logged at
  ERROR, and the write starts from an empty mirror; only a file that can be neither read nor moved
  fails the write, and nothing is written over it. Every holder of the lock folds the asides back
  (`fold_into_mirror`): each is read lossily, each line that is an entry is taken in (by id, the
  mirror's own line first), and the file is deleted only once the mirror holding its lines is
  written. **What still cannot be read is shown to the member**, not only logged, and ONCE PER
  FACT: both page commands return what was lost IN THAT CALL - the lines a fold or a write dropped
  as no entry, the side files a fold found unopenable, which it renames `.reported` so no later fold
  counts them again (every later fold still READS a `.reported` file, and folds it once it reads: a
  transient read error is never a permanent loss) - and the page shows a toast (`chat_outbox_lines_unreadable`) asking the member
  to check their latest messages. A read skips a mirror line that is no entry without counting it:
  the write that drops it reports it. The side files are removed with the account's files
  (`mirror_side_files`).
- **Every write of the mirror survives a power loss.** A temp file, synced, renamed over the mirror,
  then the directory synced where the platform allows (Unix): `write_durably` in Rust (the page's
  writes, the fold, iOS through `canari_outbox_write_mirror` and Kotlin's `rewriteOutboxMirror`
  through `nativeWriteOutboxMirror`) - ONE implementation, since a JVM directory sync is refused on
  Android (`FileChannel.open` on a directory is `EISDIR` there). A truncate-then-write lost the whole queue to a power loss between the
  two.
- **No folded source stays readable as new.** The fold first renames the journal to
  `outbox_journal.folding.<n>.ndjson`, reads it and the asides, writes the mirror durably, and only
  then deletes them. A folding file a crash left is folded again by the next holder, by id - safe,
  since the mirror was written before any delete and no holder sends before its fold. **A source
  that cannot be deleted fails the fold** (an ERROR): the page's command fails, and a native drain
  sends and drops nothing on it, so a line sent and dropped from the mirror can never come back from
  that source as native. The next fold tries the delete again. A drain whose fold failed answers
  how many lines still wait from mirror plus journal (`readOutboxQueuedOrNull` on Android, Rust's
  `queued_count` through `canari_outbox_queued_count` on iOS): none truly left is 0, and only a
  queue it cannot read at all counts as one, so its retry never chases a phantom entry.
- **Under the native writers' lock (Android).** Kotlin's `OUTBOX_LOCK` is a JVM monitor, so the
  Rust command takes THAT monitor over JNI (`outboxLock()`, `JNIEnv::lock_obj`); a file lock could
  not serialise with it, `FileChannel.lock` being per process and the page and the service one
  process. Rust takes it holding no lock and takes nothing under it, so the order stays Kotlin's:
  `OUTBOX_LOCK` first, `AwaitedReplies` and `RingSequencer.lock` under it, `READ_ELSEWHERE.lock`
  never under it. A drain holds it through its POSTs, so both page commands run on a blocking
  thread, and the page sends its writes one at a time, in order (`syncOutboxMirror`'s chain) - two in
  flight could otherwise land older-last. No monitor, no write: the command fails, logged, and the
  next write retries; it never touches the file unlocked.
- **A native append never waits behind a drain: it goes to a journal.** A drain holds the lock
  through its POSTs (a 35 s budget on iOS, plus the 10 s `tryLock`), and a reply typed in the shade
  that waited for it existed only in memory - inside `goAsync`'s window on Android, in an app iOS
  may suspend. No background-task assertion covered that wait, and a longer one would only be a
  bigger timer. So the quick reply and the read watermark append to `outbox_journal.ndjson` under
  `JOURNAL_LOCK`, a leaf that covers one synced file write (`append_journal`; Kotlin
  `nativeAppendOutboxJournal`, iOS `canari_outbox_journal_append`), and every holder of the mirror
  lock folds the journal into the mirror first: the drain at its start (`nativeFoldOutboxMirror`,
  `canari_outbox_fold`), the page's write and read inside their lock. The order: the mirror lock,
  then `JOURNAL_LOCK`; an appender takes the leaf alone. A drain reads the mirror ALONE after its
  fold - a line appended during its POSTs waits in the journal for the next holder, never sent twice;
  the read-only checkers (the reply's `mirrorPresence`, the nudge, the boot receiver, the retry
  worker) read mirror plus journal (`readOutboxQueuedOrNull`, the journal read through Rust under
  `JOURNAL_LOCK`, `nativeReadOutboxJournal`). An append that fails is reported:
  the shade reply is drawn "not sent, type it again" on both phones.
- **A send never waits for the mirror.** The enqueue reads the queue, raises the flusher, and
  writes the mirror WITHOUT awaiting it: the write may wait for a background drain's POSTs, and a
  message typed right after a return to the front must not. The order costs nothing: the writes
  land in the order asked, and the native drain cannot encrypt while the page holds the MLS state.
- **iOS: the same ONE lock, in the app process.** The file lives in the app's own Application
  Support, which the notification extension cannot reach and never names, so every writer is in the
  app process and one process-local lock covers them: `OUTBOX_MIRROR_LOCK` in
  `commands/outbox_mirror.rs`, which the page's commands take and `canari_push.mm` takes through
  `canari_with_outbox_mirror_lock` (`CanariWithOutboxMirrorLock`) around each whole drain - fold,
  read, encrypt, POST, rewrite, as on Android. The order: this lock first, the drain's
  `g_mlsStateLock` under it with `tryLock` (never waits), `JOURNAL_LOCK` under it for the fold.
  Not reentrant. The ObjC block runs inside `@try`/`@catch` in the trampoline Rust calls, so no ObjC
  exception unwinds through the Rust frame that holds the lock (its name is logged).
- **Adoption at login AND on every return to the front.** The resume sequence
  (`ChatBackgroundService`), after `reconcileOutboxSent` and while the page holds the MLS state (the
  native drain can no longer encrypt), runs `adoptNativeOutboxEntries` ->
  `OutboxController.adoptNativeEntries`: every native line the queue does not hold is saved to it
  (`adoptOrphanedMirrorEntries`) and put on screen (`applyPendingStatuses` - pending, or failed with
  its Retry for an `unsendable` one), and the mirror is rewritten so those lines become the page's.
  **The flusher sends an adopted entry only once that claim lands** (`unclaimed`): until then the
  line is still native in the file and a background drain may send it. The entry is HELD BEFORE it
  is written to the queue (`MirrorClaims.hold`), so no flush can read it unheld. A failed claim (an
  ERROR) holds it, with its successors, and **draws it failed with its Retry** - the server-failure
  view - never a silent "pending": the Retry tries the claim again, and the write that lands draws it
  pending and raises the flush. A line the page wrote is never adopted: absent from the queue, the
  page settled it. The server's `messageId` dedup stays a witness, never the mechanism.
- **`unclaimed` is rebuilt from the file, at every page life's start.** It is memory; the durable
  record is the mirror, where a claim that never landed leaves the line NATIVE under an id the
  queue holds. The controller's START PASS (`claimAtStart`, before its first flush) reads the mirror
  back, holds every such line, adopts what the queue lacks, writes the mirror and draws the statuses.
  A mirror or queue it cannot read is a FAILURE (`MirrorAdoptionError`), never "nothing to adopt".
  **A pass that fails holds only what could still be native** - the entries carrying the durable
  `adoptedFromMirror` mark, set when an entry is adopted from the mirror (and by a pass that finds a
  queued entry still native with no mark, adopted before the mark existed) and cleared by the first
  mirror write that lands (from then the line is the page's) - draws them failed with their Retry,
  tells the member once per run of failures in the words of the side that failed, read from the
  error's TYPE (`MirrorAdoptionError.side`: `chat_outbox_native_queue_unreachable` for the mirror,
  `chat_outbox_queue_unreadable` for the queue), logs ERROR once per run and debug after, and
  the flush goes on with the page's own entries: one broken non-essential file never decides whether
  any message leaves. NO TIMER reruns the pass - the next real trigger does (an enqueue, a resume or
  `canari:foreground`, a reconnect, a mirror write that lands, a Retry tap). The login's adoption goes through
  the same controller (`adoptNativeOutboxEntries`). The cost, accepted: a page life's FIRST flush
  waits for a background drain in progress, since what it holds could otherwise be sent twice.
- **Upgrade, and a send that outran the last write.** A line a page wrote before 1.7.3 carries no
  owner and reads as native; so does a page line whose send landed after the page's last mirror
  write (a kill between the two). One the page still queues is claimed by its first write. One it
  does not is checked against its STORED ROW before adoption: a row the send dated
  (`serverTimestamp`, `authorship`) proves it sent, so it is not adopted and the next write holds it
  and drops it (`sentNativeLines`). Only a control frame, which has no row, can be adopted again
  this way - a reaction or a read mark its receiver applies idempotently.
- Tests: `outbox_mirror.rs` (the merge: a native-only line survives a page write, an empty queue
  keeps it, an unsendable one keeps its mark, a held one is the page's, a verdict on a page line is
  carried; a lossy read; an unreadable file moved aside, never over an earlier one, folded back and
  the rest counted; a journal line folded once; repeated writes over one stuck file report it once;
  a sent line never resurrected when a delete fails; a folding file a crash left folded once; the
  durable write; a reported file read again and folded once it reads; the queued count of a failed
  fold; the C doors; the ObjC door runs under the page's lock), `outboxMirror.ownership.test.ts` (the whole queue held, writes in order, a page line never
  adopted, held before queued, the return to the front adopts, shows and flushes, an unsendable one
  failed, an unclaimed one failed and not sent until its claim lands, its Retry claims again, a new
  page life holds what the mirror still names native, the start pass writes before the first flush,
  a send not waiting for the mirror, an already-sent line dropped, an unreadable line told to the
  member, a read failure never "nothing to adopt", a failed start pass run again by the next trigger,
  a fold that keeps failing holding only the adopted entries - told once, accused once, the rest
  sent - the queue side told as the queue, an unmarked native entry marked by the pass, and a
  landed claim clearing the adopted mark), `outboxMirrorOwnership.test.ts` (the lock, the stamp, the journal doors and the `@try` in
  Kotlin, iOS and Rust).

**An unsendable line, adopted (pinned 2026-11-22, `1.7.3-alpha.6`).** A banner from a conversation the device was
removed from cannot be produced on a bench without a dev write, so the line the native drain marked `unsendable` is
staged in `outboxMirror.ownership.test.ts`: adopted FAILED (`error` on screen, terminal in the queue), still failed
after another message is queued and flushed and the statuses re-applied, and its Retry sends it.

#### App-icon unread badge

The launcher/home-screen badge mirrors the number of **distinct unread conversations** (not
messages). It is driven entirely off the currently displayed message notifications, so it moves up
on push receipt and down on read-state cancel with no separate counter to keep in sync.

- **Android** (`CanariFirebaseMessagingService`): `countUnreadConversations` counts the active
  message notifications (excluding the group summary and the pending-sync nudge), and
  `refreshBadgeSummary` rebuilds the group summary carrying that count via `setNumber(count)` (or
  cancels the summary when it hits 0). It is the single source of truth for both the summary and the
  badge, called after every message notification post (`showNotification`) and every cancel
  (`cancelConversationNotification`); the app's coming to the front no longer clears conversation
  banners (owner, 2026-11-21), so the summary and badge follow the conversations that remain. **THE COUNT IS CORRECTED BY THE CALLER, AND THAT IS NOT AN OPTIMISATION** -
  see [the banner its own badge refresh cancelled](#the-banner-its-own-badge-refresh-cancelled---fixed-2026-09-21). Numeric badges are honored by stock Android / Pixel / recent OEM launchers;
  some older launchers only show a dot (no third-party ShortcutBadger dependency).
- **iOS** has two writers because the badge owner depends on process state:
  - App alive (`canari_push.mm`): `CanariUpdateAppBadge` recomputes from the delivered chat
    notifications and calls `setBadgeCount` (iOS 16+) / `applicationIconBadgeNumber`, after
    `CanariShowLocalNotification` (message threads only) and both cancel paths
    (`CanariCancelConversationNotification`, `CanariPushCancelMessageNotifications`).
  - App killed (`canari_NSE/NotificationService.swift`): the extension writes `content.badge`
    directly (no `UIApplication` in an extension) via `applyBadgeCount`, counting the delivered chat
    conversations plus the incoming one.
  - Both count a conversation by its per-conversation `threadIdentifier` (NSE deliveries, WP-iOS-7)
    or the stable request id (app-alive deliveries, both now use per-conversation `groupId` as
    `threadIdentifier` since WP-XP-7) - both are unique per conversation - and gate on a
    `fr.emse.canari://chat` deep link so social/form notifications never count.

#### Rich media notifications (image/GIF thumbnail)

An image or GIF message shows its decrypted thumbnail inside the notification, on both platforms and
while the app is fully killed (WP-XP-3). Scope is **images + GIF only**: video/audio keep the existing
text preview (`📷 Photo` / `🎥 Vidéo` ...). This is the MLS DM/group path only - community channels
keep their text preview.

Because media is end-to-end encrypted (the media service stores only opaque AES-256-GCM ciphertext,
the CEK/IV live inside the MLS message), the native notification builder must fetch and decrypt the
blob itself:

1. **Decrypt metadata**: the shared Rust parser `extract_full_message_info` (`proto_fields.rs`) now
   emits `mediaId` + base64 `mediaKey`/`mediaIv` + `mimeType` alongside `mediaKind` for a `MediaMsg`.
   These ride the same decrypt JSON both platforms already parse.
2. **Fetch ciphertext**: a killed app has no user JWT, so the blob is pulled through a new
   PushSecret-authed proxy `GET /api/mls/push/media/:mediaId` (chat-delivery), which relays it from
   media-service's server-to-server `GET /api/media/internal/:id` (X-Internal-Secret gate). A **2 MB
   cap** (matching client-side send compression) keeps videos and oversized blobs out - above it the
   proxy returns 413 and the native side shows the text-only notification.
3. **Decrypt blob**: a new leaf FFI decrypts the ciphertext with the CEK, reusing the channel AES-GCM
   path (`background::decrypt_media_blob`). Android JNI `nativeDecryptMedia(keyB64, ivB64, ciphertext)`
   returns the plaintext bytes; iOS C-ABI `canari_native_decrypt_media(..., out_len)` returns a heap
   buffer freed with `canari_free_bytes`. The plaintext (original image bytes) never transits the
   server or FCM.
4. **Attach**:
   - **Android** (`CanariFirebaseMessagingService.fetchAndDecryptMedia`): writes the decrypted image
     under the FileProvider-mapped cache dir (`cacheDir/tauri/notif_media/`, 24 h sweep) and attaches
     it inline via `MessagingStyle.Message.setData(mime, contentUri)` - preserving conversation
     stacking + quick actions. NotificationManager grants SystemUI read access to the content URI.
   - **iOS** attaches a `UNNotificationAttachment` from a decrypted temp file. Since iOS shows only the
     first image attachment as the banner preview, the **media thumbnail outranks the sender avatar**
     (avatar is used only for text/non-image). App alive: `canari_push.mm`
     `CanariFetchAndDecryptMedia` → `CanariShowLocalNotification`. App killed:
     `canari_NSE/NotificationService.swift` `fetchAndDecryptMedia` → `attachImage`.

Gotcha: only `mediaKind == "image"` (which also covers GIF, mime `image/gif`) is rendered; the
extension budget (~30 s) and the 2 MB cap bound the background download + decrypt.

#### Boot/relaunch re-registration (WP-XP-4)

An FCM token can rotate while the phone is off; `onNewToken` only fires on **change events the
process observes**, so a rotation missed during downtime leaves the backend pushing to a dead
token until the app is manually opened. Outbox messages queued before a reboot wait just as long.

- **Android** - `CanariBootReceiver` (manifest receiver, `BOOT_COMPLETED` +
  `MY_PACKAGE_REPLACED`, `exported="false"` - both are protected system broadcasts; requires
  `RECEIVE_BOOT_COMPLETED`). On fire (`goAsync` + wake lock + worker thread, like
  `CanariNotificationActionReceiver`):
  1. Force-reads the current FCM token (`Tasks.await(FirebaseMessaging.getInstance().token)`),
     persists it (`fcm_token.txt` + prefs) and re-registers it on the backend via the PushSecret
     endpoint `POST /api/mls/push/refresh-token`
     (`CanariFirebaseMessagingService.refreshTokenOnBackend`, now a companion function). The
     backend refresh is unconditional - even an unchanged token heals a server-side entry that
     expired while the device was off.
  2. Drains the outbox mirror through the shared `drainOutboxBackground` path (which also warms
     the MLS state via the JNI). Skipped silently when the device is not enrolled
     (`push_context.json` / pushSecret absent).
  `BOOT_COMPLETED` is delivered post-unlock, so credential-encrypted storage is available.
- **iOS** - no OS boot hook exists, and the equivalent CANNOT be a launch-time fetch. Until
  2026-08-28 `canari_push.mm` `CanariPushSetup` called `tokenWithCompletion` at the bottom of
  `canari_ios_bootstrap()`, as the declared mirror of Android's step 1 - but FIRMessaging cannot mint
  an FCM token before an APNs token exists, and that only arrives after
  `registerForRemoteNotifications`, which the same bootstrap schedules for `DidFinishLaunching`. That
  call could only ever fail. The equivalent is now `CanariSyncFcmTokenIfApnsReady()`, called from
  `CanariOnDidBecomeActive`: it returns with a line if `[FIRMessaging messaging].APNSToken` is nil,
  otherwise it fetches, persists and refreshes on the backend. `didBecomeActive` fires after launch
  completes and on every foreground, so first-open-after-reboot is still covered - see
  [mobile](../frontend/mobile.md#the-fcm-token-an-iphone-could-never-obtain-and-the-silence-that-hid-it-for-the-platforms-life).

CI guard: `src/lib/mobile/androidFcmManifest.test.ts` fails if the receiver, its actions, or the
`RECEIVE_BOOT_COMPLETED` permission are dropped from the manifest (e.g. by `tauri android init`).

#### Priority notifications - calls & @mentions (WP-XP-5)

Incoming calls ring like real phone calls and @mentions break through the normal notification
tier, on both platforms, app killed included.

**Ring signal - why an explicit endpoint.** The server cannot read MLS ciphertexts, so it cannot
tell a call invite apart from a text message. Instead the **caller's client** POSTs
`/api/calls/ring` (JWT) right after sending the MLS `CallMsg` invite - which is now sent
**silent**, like all call signaling (invite/answered/hangup), killing the old generic
"Nouveau message de X" push for call traffic. The backend verifies membership and fans out
per member token:

- **Android** → high-priority FCM data `{type: "call_ring", groupId, callId, callerId,
  callerName, senderName, groupName, hasVideo}`. `senderName` is a legacy alias so old builds
  show a normal "message" notification instead of nothing.
- **iOS with a `voipToken`** → **direct APNs VoIP push** (`ApnsVoipService`) - the single
  deliberate exception to the all-FCM rule, because FCM cannot carry `apns-push-type: voip`
  and only a VoIP push may wake CallKit from a killed state. ES256 provider JWT (cached 40 min)
  over node:http2, topic `<bundle>.voip`, `apns-expiration` = the ring's answer deadline; a 410
  response clears the stored `voipToken`. The payload carries ids and the deadline, never a name,
  and is sent only while the ring is live; without the APNs key such a device is not rung (ERROR,
  no FCM alert instead) - [calls](../frontend/modules/calls.md#the-native-ring-on-the-iphone---pushkit-and-callkit-wp-c6-owner-2026-10-22).
- **iOS without `voipToken`** (legacy builds) → FCM alert banner ("📞 Appel entrant").

**A dead FCM token is told by its CODE, never by its prose** (2026-11-17). A ring or ring-end send
that FCM refuses deletes the `push_token` row only when `isTerminalPushTokenError`
(`src/utils/fcm-errors.ts`, the ONE classifier, shared with the message pushes of
`MessagingService`) reads `messaging/registration-token-not-registered` or
`messaging/invalid-registration-token` from the error's structured `code`. The ring path used to
read `String(e)`, and a real `FirebaseMessagingError` stringifies to `Error: Requested entity was
not found.` - so a ring never removed a dead token; it also deleted on a bare `invalid-argument`,
which the v1 endpoint returns for a malformed PAYLOAD as well, an allowlist it did not have. Every
other failure is a WARN naming the code, and the row stays.

**A token FCM calls malformed (`invalid-argument`) is kept, and that is measured, not assumed.**
FCM v1 answers `INVALID_ARGUMENT` -> `messaging/invalid-argument` both for a garbage token and for a
bad payload, and nothing structured tells the two apart, so no path deletes on it: a ring would
retry such a token, with one WARN per ring. Measured read-only on production chat-delivery
2026-11-17: the reachable log is the running container's (32 h - a deploy replaces the container and
its log, so seven days do not exist anywhere), holding 1195 sends and ONE failure, a social push to
a token FCM called not registered; **zero** `invalid-argument`, on zero tokens; the dev container,
zero failures. A discriminator (the same ring payload accepted for another token, or a durable
per-token strike cleared by a success) would be machinery for a case that has not happened.
**What reveals it later:** every FCM failure line, on every path (`[ring]`, `[ring-end]`,
`[PUSH_SEND]`, `[WELCOME_REQ]`, `[SOCIAL_PUSH]`), now carries `code=` (`describeFcmFailure`, the
same file); before, the message paths printed only the prose, so this very count could not be
taken from them. `grep 'FCM failed' | grep -c 'code=messaging/invalid-argument'` over a window, and
the distinct `device=` values, answer it; a non-zero count with a recurring device is the trigger.

**A refused credential is OUR misconfiguration, logged at ERROR** (2026-11-17).
`messaging/mismatched-credential`, `third-party-auth-error` (the APNs key Firebase holds for us) and
`authentication-error` (our service account) blame the project, not the device: every device fails
the same way until a human fixes the configuration. They were a WARN reading `FCM failed ... err=`
like any token's failure; `describeFcmFailure` now logs them at ERROR, saying `OUR credentials were
refused ... not this device's token`, and none of them deletes a row.

`/api/calls/ring-end` (reason `answered`/`cancelled`/`ended`) is sent to **all** members
including the caller's own devices and stops the ring everywhere; both platforms also arm a
local 60 s timeout as a safety net. Ordering gotcha: `call_ring_end` must be processed **before**
the foreground guard on both platforms - a stale ring must clear even if the user has since
opened the app.

- **Android** (`CanariFirebaseMessagingService`): channel `canari_calls` (IMPORTANCE_HIGH,
  ringtone audio attributes, `setBypassDnd`). `showIncomingCallNotification` builds a
  `NotificationCompat.CallStyle.forIncomingCall` (API 31+; two-action fallback below) with
  full-screen intent (`USE_FULL_SCREEN_INTENT`), `FLAG_INSISTENT` looping ringtone,
  `CATEGORY_CALL`, 60 s `setTimeoutAfter`. Answer = a private intent
  (`CallRingAnswer`: the plain `fr.emse.canari://chat/<groupId>` link plus a per-ring nonce in the
  extras, [calls](../frontend/modules/calls.md#an-answer-from-the-ring-joins-on-the-rings-facts-2026-10-30));
  decline = the `ACTION_CALL_DECLINE` broadcast, which also tells the caller.
  `RingSequencer.claimNative` dedupes the explicit `call_ring` against the MLS invite push
  (`call_invite` typed extraction is the fallback ring for pre-WP-XP-5 callers).
- **iOS** (`canari_push.mm`): PushKit `PKPushRegistry` delivers the VoIP push;
  `CanariReportIncomingCall` **must** report a CallKit call immediately (Apple contract -
  missing it terminates the app). Answer cannot start audio directly (MLS/WebRTC live in the
  webview behind the PIN): `performAnswerCallAction` writes `pending_call_accept.json` + fires
  the accept deep link; the TS store `pendingCallAccept` drains it
  (`read_and_clear_pending_call_accept`) and `CallService` auto-accepts when the matching MLS
  invite arrives over WS post-unlock. The CallKit session is ended (`AnsweredElsewhere`) on
  `didBecomeActive` - handover to the in-app call UI. The PushKit token is persisted to
  `voip_token.txt` and registered via `/api/mls/push/register` (`voipToken` field) and rotations
  via `/api/mls/push/refresh-token`.
- **@mentions**: for an MLS message, native detection = decrypted text contains `@[<myUserId>]`
  (case-insensitive; userId from `push_context.json`) - the server cannot read the message, so the
  device has to look. **A CHANNEL MESSAGE IS TOLD INSTEAD**: it carries the sender's cleartext
  `mentionedUserIds`, so the social-service computes `mentioned` per recipient (the same fact that
  honours the `mentions` level) and all three handlers read it since 2026-08-16 - the only answer
  that still works when the ciphertext was too large to inline and there is no text to scan. Both
  paths then land in the same place: Android posts on `canari_mentions` (IMPORTANCE_HIGH,
  `setBypassDnd`; posted-notification channel switches require cancel-then-notify). iOS sets
  `interruptionLevel = .timeSensitive` (app-alive path and NSE), which needs the
  `com.apple.developer.usernotifications.time-sensitive` entitlement - without it iOS silently
  downgrades to `.active`.
- **NSE** (`NotificationService.swift`): a decrypted `call_invite` → blank passive content, never a
  ring (since 2026-10-30: the ring is the server's `call_ring` alone, [calls](../frontend/modules/calls.md));
  `call_control` with `callEnded` → blank passive content + removes any delivered notification
  whose `userInfo["canariCallId"]` matches.

#### Unified rich notification grouping (WP-XP-7)

One conceptual notification model shared across both platforms: per-conversation stacking, a
group summary, avatar/initials fallback, and sender-name subtitles inside group chats.

**Per-conversation stacking**

- **Android** - `NotificationCompat.MessagingStyle` already stacks successive messages of the same
  conversation into a single notification since the initial implementation. Each conversation gets a
  stable `notifId` (`getStableNotifId(groupId)`); rebuilding from the active notification (bounded to
  `MAX_NOTIF_MESSAGES = 6`) preserves history across pushes. All conversation notifications carry
  `.setGroup(GROUP_KEY_MESSAGES)` so Android bundles them under one expandable group.
- **iOS** - two paths, unified under the same `threadIdentifier = groupId` model:
  - **App killed** (`NotificationService.swift`): the NSE already set per-conversation
    `threadIdentifier` (WP-iOS-7), so successive pushes from the same groupId stack naturally.
  - **App alive** (`canari_push.mm`): `CanariShowMessageNotification` previously passed the flat
    `@"canari_messages"` thread for every chat notification - successive messages overwrote each
    other regardless of conversation. Now it passes `groupId` as `threadIdentifier` (fallback
    `@"canari_messages"` when empty), mirroring the NSE. Social/form notifications keep their own
    threads (`canari_social`/`canari_forms`).

**Comments and reactions on your own post** (2026-11-14): ONE notification per post on both
platforms, decided by the server ([one per post](../engagement.md#the-owners-decision-of-2026-11-14---what-concerns-you-directly-is-never-dropped-one-live-notification-per-post)). The push carries `collapseId`
(`post_activity_<postId>`) and `quiet`; `buildInternalApnsRequest` sets the `apns-collapse-id`
header and the `thread-id` from it, and a quiet one gets `interruption-level: passive` and no sound.
Client detail: [mobile](../frontend/mobile.md#the-face-on-a-notification-and-what-happens-when-there-is-none).

**Group summary**

- **Android** - `refreshBadgeSummary` builds a group-summary notification (`.setGroupSummary(true)`)
  on `GROUP_KEY_MESSAGES` every time a message notification is posted or cancelled. The summary
  carries the unread-conversation count via `.setNumber(count)` which also serves as the launcher
  badge (WP-XP-2). When the count hits 0 the summary is cancelled.

##### The banner its own badge refresh cancelled - FIXED 2026-09-21

**A SALON NOTIFICATION WAS BUILT AND THE SHADE STAYED EMPTY FOR 120 SECONDS**, on a phone that had
decrypted the push correctly. Measured on hardware by `NOTIF-18`
([board](../cross-client-testing.md)).

`NotificationManager.notify` and `cancel` hand the record to `system_server` over a binder queue
and return; `activeNotifications` is a SECOND binder call, answered from whatever has already been
processed. `countUnreadConversations` read it microseconds after the post and answered 0 about the
notification that had just been posted. `refreshBadgeSummary` then took its `count == 0` branch and
cancelled the group summary - **and cancelling a group summary cancels that group's children, the
ones still ENQUEUED included**. The banner died between being built and being posted.

Nothing in the app could see it. It logged a successful `showNotification: notifId=N` and finished;
only the OS said otherwise, with `NotificationService: Cannot find enqueued record for key:
0|fr.emse.canari|N|...`. *A correct mechanism with no report is found by hand, a day late* - this
one had no report at all, and the row that found it had to be taught to read the other process's log.

It is ONE defect in two directions, and the second arms the first. On a CANCEL the same stale read
runs the other way: `activeNotifications` still holds the conversation that was just cancelled, the
count is one too high, and the summary survives its own last child. That leftover summary is
exactly what the post-side branch then cancels - with a child of its own attached.

The fix is that neither caller asks a layer that has not caught up about a record it moved itself:
`refreshBadgeSummary(context, justPosted, justCancelled)` carries the id forward, and
`countUnreadConversations` adds or removes it from the set it counts. A reaction passes nothing -
it is deliberately not part of the messages bundle. *Never learn by failing what a fact could have
told you.*
- **iOS 15+** - `UNMutableNotificationContent.summaryArgument` is set to the conversation title
  (group name for groups, sender name for DMs, `"Canari"` fallback). The system shows this text in
  the stacked-notification group summary line. Set by both paths:
  - App alive: `CanariShowLocalNotification` (new `summaryArgument` parameter).
  - App killed: `NotificationService.swift` `applyMessageContent`.

**Subtitle (group chats)**

- **Android** - `MessagingStyle.Message` already carries the sender `Person` object, so the sender
  name is shown inline with each stacked message.
- **iOS** - `UNMutableNotificationContent.subtitle` is set to the sender name inside group
  conversations (when `isGroup && senderName` is non-empty). Both the app-alive path
  (`CanariShowLocalNotification` new `subtitle` parameter) and the NSE path
  (`applyMessageContent`) set it. Flat DMs already have the sender as the title, so no subtitle is
  set.

**App-open cancel**

(Superseded 2026-11-21, owner: *"N'effacer que les lues"*.) When the app opens,
`CanariPushCancelMessageNotifications` no longer clears chat notifications: it removes only a call's
ring alert (`canariCallId` in `userInfo`) and the pending-sync notice. A conversation's banners go
with the conversation - read here, read elsewhere, answered, ended.

#### Shared deferred-retry engine (WP-XP-8)

When the opportunistic outbox drain (FCM push, Welcome join, boot receiver) leaves messages unsent
(network down, server unreachable), a shared deferred-retry engine automatically retries with
exponential backoff on both platforms.

- **Android** - `OutboxRetryWorker` (WorkManager): expedited one-shot work request with exponential
  backoff (30s → 60s → 120s …), constrained to `NetworkType.CONNECTED` like the iOS twin. It is
  enqueued as ONE unique work (`canari_outbox_retry`, `APPEND_OR_REPLACE`, so each enqueue is owed a
  drain after it). The plain requests of earlier builds were unconstrained; they are cancelled once
  by their class tag (#3912). **It ends on durable state, never on a count (1.7.3):** the drain says
  why each entry it left remains, and a drain that left one that can still go is a `Result.retry()`
  with no cap; one refused for good (a 4xx, a group not held) is marked in the mirror, skipped, told
  by the nudge and adopted failed by the page at its next login or return to the front, without
  holding the others back (the page's own mirror write keeps it - [below](#the-outbox-mirror-has-two-writers));
  no push secret, one the server refused (401, or 403 `push_secret_rejected`), no MLS state, a key
  that does not open it or an unreadable push context enters a persistent failure
  state and shows the "open the app" nudge (`showPendingSyncNotification`) - [mobile](../frontend/mobile.md#the-retry-ends-on-durable-state-never-on-a-count-173).
  The flag resets when the user opens the app (`MainActivity.onResume`). A run that finds the app in
  front ENDS its request (the outbox is the page's), and the app's move to the background enqueues a
  fresh one when the mirror still holds an entry.
- **iOS** - `BGTaskScheduler` handler `fr.emse.canari.outboxRetry`: `BGProcessingTaskRequest` with
  `requiresNetworkConnectivity = YES`. The handler drains the outbox mirror and re-submits the
  request on failure so a window always stays queued. Unlike Android WorkManager, iOS
  BGTaskScheduler offers no guaranteed cadence - the "open the app" nudge (`CanariShowPendingSyncNotification`)
  remains the safety net. The existing cleanup handler (`fr.emse.canari.cleanup`) is unchanged.

Both platforms trigger the retry from the same seam: `maybeNotifyPendingSync` /
`CanariMaybeNotifyPendingSync` - when the opportunistic drain leaves `remaining > 0`, it shows the
nudge AND schedules the next automatic retry. This closes the "Foreground/background service"
parity row.

### Security / PIN

| Method | Path | Description |
|---|---|---|
| POST | `/api/mls/security/pin-check` | Check/register PIN verifier (PBKDF2) |
| GET | `/api/mls/security/pin-status/:userId` | Check if PIN is registered |
| POST | `/api/mls/security/pin-change` | Change PIN verifier |
| POST | `/api/mls/security/pin-reset` | Reset PIN (purge devices, keep memberships) |
| GET | `/api/mls/link-preview` | Fetch safe external URL preview |
| GET | `/api/mls/link-preview/image?url=` | Proxy a preview's `og:image` or favicon |
| GET | `/api/mls/link-safety?url=` | Google Safe Browsing verdict for a URL (WP-SAFELINK-1) |
| GET | `/api/mls/gifs?q=&page=` | The GIF picker's search/trending, asked of KLIPY by the server with `KLIPY_API_KEY`; per-user throttled; the query reaches no log line, nginx's access line included ([chat](../frontend/modules/chat.md#the-gif-search-goes-through-canari-2026-10-16)) |
| GET | `/api/mls/gifs/media?url=&t=` | The GIF relay: one GIF from KLIPY's CDN only (no query), streamed, 12 MiB, byte-cached 24 h, single-flight, 16 in flight (`busy` 503 beyond), 600/min per address; gated by the day-long `gifTicket` the ticket route also returns; query dropped from this repo's nginx log, NOT from the host nginx's or the edge's ([chat](../frontend/modules/chat.md#the-gif-relay-no-readers-browser-asks-klipy-for-a-gif-2026-10-18)) |

#### Who carries the MiGallery key, and who does not

One rule, decided on 2026-08-17: **an image is public and needs no key, a metadata read does.**

`fetchMiGalleryPreview` calls MiGallery's `GET /api/albums/:id/preview` with `MIGALLERY_PREVIEW_API_KEY` (a
`preview`-scoped key, one per purpose since 2026-12-06; the shared legacy `MIGALLERY_API_KEY` is read only while it is unset, WARN once, [legacy-compatibility](../legacy-compatibility.md#the-shared-migallery-key-2026-12-06)) - the only credentialed call to MiGallery in this service. That route answers the four
fields a card needs (name, date, location, visibility) for EVERY visibility, private included, and never
an album's grant lists. Cover images are not credentialed: MiGallery serves `/cover` (square) and
`/og-cover` (wide) publicly for every visibility, since an external site embeds one from an `<img>` tag,
which carries no key. They go through the ordinary `/api/mls/link-preview/image` proxy like any other
preview image - which is also the only path with the SSRF guard and the content-type check.

**Why not `/info` (2026-11-27).** It used to read `/api/albums/:id/info`. MiGallery v2.23.1 (2026-11-12)
made that route the staff's because it also returns the grant lists, so the read key got
`403 Write or Admin scope required`, the function returned `null` WITHOUT A LOG LINE, and every album link
fell to the HTML of a page that sends an anonymous reader to sign in: the generic MiGallery card, for
every album, for two weeks, until the owner saw it (*"la dernière mise à jour de MiGallery a supprimé les
aperçus ! Il faut que les albums privés puissent aussi afficher leurs aperçus"*). Reading the page is still
what happens when MiGallery does not give the card - it is a FALLBACK, so every branch reaching it now
accuses, at a level and with the status:

| MiGallery answered | Logged |
| --- | --- |
| `401`/`403` | ERROR, `refused the album preview (<status>): MIGALLERY_PREVIEW_API_KEY must hold the preview scope` |
| `404` carrying `code: album_not_found` | WARN, `MiGallery knows no such album` - never the id: for an unlisted album the id IS the link |
| `404` without that code | WARN, `MiGallery has no preview route yet` - a MiGallery older than the route (it 404s the ROUTE, not the album; the code is the discriminator, never the message) |
| any other status, a body with no name, or nothing at all | WARN, with the status or the transport cause |
| no `MIGALLERY_PREVIEW_API_KEY` (and no legacy key) in the environment | WARN, once per process |
| only the legacy `MIGALLERY_API_KEY` set | WARN once per process, then it is used |

**Which cover a card draws (2026-11-26, widened 2026-11-27).** The tile takes the square (400x400, built from
the URL alone). The hero banner, about 640 CSS px wide, takes the wide one (1200x630) from the payload's
`image`: it used to stretch the square about three times, which is what made the card look pixelated.
`galleryWideCoverFor` returned `''` for a private album until 2026-11-27, to keep its reach unchanged - but
both covers were ALREADY public for every album at MiGallery, so it protected nothing and left exactly the
cards the owner asked for pixelated. It now names the wide cover for every album. The client still proves
the wide cover decodes before drawing it and falls back to the square otherwise (a payload read from the
page may carry none). MiGallery's own `og:image` stays off for a private album - that one is read by any
crawler the link reaches, which is MiGallery's decision ([its seo page](https://github.com/emse-students/MiGallery/blob/main/docs/wiki/seo.md)).

**After a deploy that fixes a card.** The preview cache is per process (`TtlCache`, 6 h), so the
container a deploy recreates starts empty: no stale card is served by the server. The reader's own
HTTP cache keeps an answer it already holds for at most `max-age` = 6 h - the endpoint cannot recall it,
and a cache-busting parameter would reach the native apps only with a store update, later than the 6 h
expire. Deploying MiGallery's route BEFORE this service means no degraded card is produced at all; the
other order logs `no preview route yet` per album, and the page-read card it then caches lasts up to
12 h past MiGallery's deploy (6 h here, then up to 6 h more in a browser that read it last).

A second, key-carrying `/api/mls/gallery-cover/:albumId` proxy existed until then, from when covers
were gated. Deleting it is what makes the rule true rather than aspirational: with two doors to one
site, which credential applied depended on which field of the payload the client happened to read.

#### Link preview is a user-controlled server-side fetch (SSRF)

Text fields (title, description, site name) pass through `decodeHtmlEntity` once: the full HTML5 named set plus numeric references (the `html-entities` library), unknown entities left as written, never decoded twice. The card renders them as text. The 6 h preview cache holds decoded payloads, so an older escaped title expires on its own.

`/api/mls/link-preview` takes a URL from a chat message and fetches it from inside the cluster, so
`utils/url-guard.ts` is what stands between a pasted link and the internal network. Two barriers,
because one is not enough:

- **`assertSafeExternalUrl`** rejects non-http(s) schemes, embedded credentials, `localhost`, and
  any host that DNS-resolves to a non-public address. Redirects are handled manually
  (`redirect: 'manual'`) and each hop is re-validated before anything is sent to it - an allowed
  host that answers `302 http://127.0.0.1/` is the obvious bypass otherwise. ONE walk does it for
  every preview fetch, `fetchThroughCheckedHops` in the controller: 3 redirects for a page, 5 for
  an image.
- **`ssrfSafeDispatcher`** re-checks at connect time through undici's `lookup`, so the IP the
  socket reaches is the IP that was validated. This closes the DNS-rebinding window: the two
  resolutions are separate events and an attacker-controlled zone can answer differently.

**The dispatcher and the `fetch` that carries it must come from the same undici copy**, which is
why every call site goes through `ssrfSafeFetch` rather than passing `dispatcher:` to the global
`fetch`. Node bundles its own undici behind the global `fetch`; handed an `Agent` built from the
`undici` package, it throws `InvalidArgumentError: invalid onRequestStart method` before opening a
socket - the two copies disagree on the dispatch handler interface. That mismatch broke *every*
non-YouTube preview in production after the undici major bump, and it was invisible because `fetch`
reports it as a bare `TypeError: fetch failed` and the handler answered a generic
`Link preview failed`. The failure is now logged (`[LINK_PREVIEW] <host> failed: <cause>`), and
`url-guard.spec.ts` pins the pairing offline: a fetch to `localhost` must fail with `ESSRFBLOCKED`
(our lookup ran) and nothing else.

#### Canva serves a bot User-Agent a shell page (2026-11-30)

Canva answered `CanariLinkPreview/1.0` with a 200 "Unsupported client" page (`og:title=""`, a non-empty `<title>` and description both reading "Unsupported client - Canva", a generic image) after `canva.link` 301ed to `canva.com`. The same link gave the real tags to browsers, `facebookexternalhit`, `Twitterbot`, `Discordbot`, and to any UA carrying a `Safari/537.36` token. Only Canva was measured. `LINK_PREVIEW_USER_AGENT` (`utils/url-guard.ts`) is now the one UA of every outbound preview call: `Mozilla/5.0 (compatible; CanariLinkPreview/1.0; +https://canari-emse.fr) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36` - a browser-shaped frame (AppleWebKit/Safari tokens) carrying our bot name and contact URL. Impersonating another unfurler or Chrome was refused.

**No shell detector, decided.** A detector was written (blank `og:title`) and dropped after review: the shell's `<title>`, description and image are all non-empty, so a rule narrow enough to avoid false positives (a blank `og:title` beside a good `<title>`, image or oEmbed link still gives a good card through the existing fallback) cannot catch it structurally, and only its wording would. A defence with false positives is worse than none. If another site ships such a shell, the fix is that site's UA, found by measuring it. The success cache is in memory (`TtlCache`), so cards cached before this fix expire within six hours or at the next deploy; nothing in the database or redis to purge.

#### One fetch per page per six hours, not one per reader per render

`TtlCache` (`utils/ttl-cache.ts`) is a bounded map with a per-entry TTL and LRU eviction, and
`SecurityController` holds two static instances of it: 500 previews and 200 proxied images.

| | TTL | why |
|---|---|---|
| preview, success | 6 h | Open Graph tags change on the scale of an edit, not of a render |
| preview, refused (400) | 10 min | the site ANSWERED something unusable - a 404, a non-HTML body, a page over 1 MB, a redirect to a private address. A fact about this URL, and re-downloading the page to rediscover it is what the cache exists to stop |
| preview, **unreachable (502)** | **never** | not a fact about the URL at all |
| proxied image | 6 h | and only when the body is <= 256 KB - a favicon is asked for constantly and costs a kilobyte, a full-size `og:image` would evict a hundred of them to save one request |

**ONLY AN ANSWER MAY BE CACHED, AND ONLY AN ANSWER MAY BE A 400.** Both halves were wrong until
2026-08-16 and they compounded: a Wikipedia connect timeout was stored as a refusal and replayed as
`400` - *your request was malformed* - to every reader for ten minutes, for a page that answered
normally six minutes later (`cache hit ... ok=true`, same log). The distinction is carried by a TYPE,
`UpstreamUnreachableError`, thrown where the failure happens rather than recovered from a message at
the top: every outbound call inside `resolveLinkPreview` goes through its `reachOr` wrapper, so
"the site said something unusable" and "the site said nothing" cannot be confused by the handler.
An unexpected error - a parser fault, a bug in this file - is neither cached nor blamed on the
caller: it is a `500`, logged at `error`.

**The guard's own DNS lookup is classified at the throw too** (2026-11-17). `assertSafeExternalUrl`
resolves the host before anything is fetched, and that lookup used to fail RAW: measured in
production on 2026-11-16, a one-minute outbound degradation (image fetches timing out to other
hosts in the same seconds - the only outbound failures of that container's first day) made it
throw Bun's `DNSException: getaddrinfo EAI_AGAIN` on `link-preview` and `link-safety`, and Nest's
`ExceptionsHandler` printed an ERROR stack and answered `500` for each. It was a passing resolver
hiccup, not a URL that can never resolve (that is `ENOTFOUND`, of which there were none), so the fix
is code, not container DNS. The guard now answers `ENOTFOUND`/`ENODATA` (the name has no address)
as the caller's `400`, and every other resolver failure - an error carrying a `code` and
`syscall: 'getaddrinfo'`, as node and bun both throw it - as an `UpstreamUnreachableError` carrying
the host and the resolver code; anything else thrown by the lookup is a bug of ours and is rethrown
untouched, never dressed as an outage (each route's last `throw error` is that path, tested); `link-preview` and `link-safety` turn it into a `502`, `no-store`,
with one WARN (`... unreachable (dns EAI_AGAIN)`), the image proxy into a `502` instead of the `400`
of a refused URL, and the GIF relay types it rather than inferring it by elimination.

**The oEmbed follow-up never fails silently either** (2026-11-17). `fetchOEmbedData` used to catch
everything into `null`, so a page pointing at a private address, an endpoint that said nothing and a
site answering HTML read the same: as nothing. It now returns an `OEmbedUnavailable` typed where the
failure happens - `refused` (the guard refused the declared endpoint), `unreachable` (DNS, connect,
abort, a body that died), `status` / `not-json` / `malformed` (it answered, unusably). The preview is
served either way; `resolveLinkPreview` logs one line per resolution (the preview is then cached):
WARN for `refused` and `unreachable`, debug for a third party's unusable answer, which nobody here
can act on.

**One budget, and every mechanism that can enforce it agrees.** `OUTBOUND_BUDGET_MS` (4 000 ms) arms
the endpoint's `AbortController` for the whole operation - redirect chain and oEmbed follow-up - AND
the dispatcher's `connect.timeout`, `headersTimeout` and `bodyTimeout` for each individual leg.
There used to be two: the stated 4 s abort, and undici's untouched 10 s defaults, which is the one
that actually fired (`ConnectTimeoutError ... timeout: 10000ms`). A stated budget that is not the one
that fires is a comment, not a rule. `fetchYouTubeOEmbed` was outside both - no signal reached it at
all, on the FIRST outbound request the preview path makes - and it now takes the same signal.

The endpoint answers cached entries with a matching `Cache-Control: private, max-age=`, which is the
only way to stop the browser asking at all. PRIVATE since 2026-11-27, public before: the request is
authenticated and a MiGallery card names a private album's title and place, so only the reader's own
browser may keep it, never a shared cache on the way. Before this, every render of every message re-downloaded
the remote page: a conversation scrolled back through hammered a site that never agreed to any of
it, and each of those requests announced that somebody was reading.

The cache is per-process, and deliberately so - chat-delivery runs as a single instance, so a shared
store would be infrastructure bought for nothing. Replicating the service costs hit rate, never
correctness, which is what makes the choice reversible.

#### Link safety is its own endpoint, deliberately not a field on the preview (WP-SAFELINK-1)

`/api/mls/link-safety?url=` answers `{ unsafe: boolean }` from Google Safe Browsing's Lookup API
(`utils/safe-browsing.ts`), gating navigation client-side through `confirmUnsafeLinkIfNeeded`
(`frontend/src/lib/utils/checkLinkSafety.ts`), which only shows a confirmation (`showConfirm`,
danger-styled) at the point of an actual click on a flagged link - never a badge decorating every
rendered link, which would be alert fatigue for a check that is almost always going to say "fine".

**The gate lives in `openExternal()` (`frontend/src/lib/utils/openExternal.ts`), not in the two
components that render a link.** It shipped there first (`AppLink`/`LinkPreviewCard` each gating
their own bubble-phase `onclick`), which worked on the web and was silently dead on every Tauri
build: a document-level CAPTURE-phase listener installed by `hooks.client.ts`, pre-existing since
April for unrelated in-app-link routing, already intercepts and `stopPropagation()`s the same click
before it reaches the anchor, and opens the URL through `openExternal` directly. Moving the check
into `openExternal` itself - the one function every path to an actually-opened URL calls, including
that interceptor and the conversation's shared-links tab (which had no check on any platform) -
means no future caller can bypass it by forgetting to call `confirmUnsafeLinkIfNeeded` first. See
[durable-rules](../durable-rules.md#mobile-and-native---frontendmobile).

- **A separate endpoint from `getLinkPreview` on purpose.** The two checks have unrelated failure
  modes: a page with a broken `<title>` or a redirect loop makes `getLinkPreview` throw and return
  nothing at all. Folding the safety verdict into that response would have taken it down with the
  metadata fetch, and `AppLink` cares only about the verdict, never about whether the site also has
  good Open Graph tags.
- **No SSRF guard needed for the Safe Browsing call itself** - unlike the preview fetch, the target
  of this request is always Google's own fixed endpoint; the caller-supplied URL only ever appears
  as a JSON string in the POST body, never as something this service connects to. `assertSafeExternalUrl`
  is still run first, same as the preview endpoint, since the URL has to be validated before being
  used as a cache key either way.
- **Fails OPEN at every layer** - no `GOOGLE_SAFE_BROWSING_API_KEY` configured, a network error, a
  timeout, or a non-2xx response from Google all resolve to "not flagged". A safety check that
  cannot answer must never become an outage for every link in the app; the config-side warning
  (`::warning::GOOGLE_SAFE_BROWSING_API_KEY is not set...` in `serve-prod.yml`) is the only trace of a
  missing key.
- **A `401` or `403` is a refusal, not a transient failure** (2026-11-06). `checkSafeBrowsing`
  returns a verdict with a `kind` (`answered`, `refused`, `unavailable`, `unconfigured`) decided at the
  return, never read from a message. A refusal means Google answered and rejected OUR configuration
  (API not enabled, key restricted), so the check is dead until someone fixes it: it is still
  "not flagged" for the caller, but it logs at ERROR with Google's JSON `error.status` and
  `error.message` (never the key or the request URL), is cached for an hour (`REFUSAL_TTL_MS`), and is
  counted. The daily `reportSafeBrowsing` job (`app.controller.ts`, with the other daily reports)
  prints `[SAFE_BROWSING] refusals=N` per replica, at ERROR when `N > 0`. The count is in-process, per
  replica, since this process started or last reported, and the job is NOT in the boot sweep (it would
  always read 0). A restart loses the count, so the per-refusal ERROR line is the real signal.
  A network error or a `5xx` stays `unavailable`: warn, 5 minutes. A `429` (`RESOURCE_EXHAUSTED`) stays
  `unavailable` too, so an exhausted quota does not show in the daily count. A `400`
  (`INVALID_ARGUMENT`) is ambiguous - the backlog said "403 or 400", but measuring shows it can be a
  malformed URL rather than a bad key - so it logs at ERROR with Google's status but is `unavailable`:
  transient TTL, not counted. The one-hour refusal TTL means a fixed key takes up to an hour to take
  effect, and the link-safety route sends `Cache-Control: public, max-age=3600` with that verdict.
  Why it exists: production answered `403` to every lookup (6 of 6 over 72 hours to 2026-11-05) and it
  read as a passing warning. The key was fixed on the Google side; on 2026-11-06 a lookup with
  production's own key on Google's malware test URL answered `200` with 1 match, and no `403` was
  logged after 2026-11-05 16:57 UTC.
- **Cached in its own `TtlCache<boolean>`**, independent of `previewCache` for the reason above.
  Google gives no cache guidance for a clean verdict (only a flagged match carries its own
  `cacheDuration`, e.g. `"300s"` - the longest one wins when several matches disagree), so a clean
  result gets a conservative 30-minute TTL chosen here; a transient failure gets 5 minutes, short enough
  that an outage self-heals on the next request rather than silently
  disabling the check for as long as a real answer would be trusted.
- **Client-side dedup, not a client-side TTL**: `checkLinkSafety` keeps a `Map<string, Promise<boolean>>`
  for the page's lifetime so `AppLink` and `LinkPreviewCard` asking about the same URL around the
  same time produce one request, not two - freshness across page loads is entirely the server
  cache's job.

#### Preview images are proxied, so the site never sees the reader

`/api/mls/link-preview/image?url=` fetches an image server-side and relays it. The card used to
point an `<img src>` straight at the remote host, so every reader of a message opened a connection
to a third party **from inside an end-to-end encrypted conversation**: the site learned each
reader's IP, their user agent, and the moment they scrolled to the message. Encrypting the body and
then fetching its illustration in clear gives a good part of that back.

- Same SSRF guard as the page fetch - the URL is caller-supplied, so it is exactly as
  attacker-controlled as the pasted link - and the same redirect walk, each hop judged by
  `assertSafeExternalUrl` before it is fetched. The allowance is 5 rather than 3 because a CDN
  answers an image request with two or three redirects; a hop that is refused, or a chain that is
  longer, is a 502 with no body.
- `image/*` only, **SVG excluded**: an SVG is a document that can carry script, and it would be
  served from our own origin. `X-Content-Type-Options: nosniff` on the way out.
- 3 MB ceiling, checked on `content-length` *and* on the received body, because the header can be
  absent or wrong.
- **Gated by a ticket rather than a guard, since 2026-09-10** - the URL goes into an `<img src>`, so
  the browser carries no `Authorization` header and `HeaderAuthGuard` would refuse every mobile
  reader. `utils/previewTicket.ts` is minted by an authenticated call and carried in `&t=`. What
  being unauthenticated bought anybody, measured, was an image proxy: 5 430 bytes of a Google
  favicon relayed on Canari's address with no session.

Client-side the rewrite is one helper, `frontend/src/lib/utils/previewImageProxy.ts`, applied to the
`og:image` and to **every** favicon candidate - the conventional paths are derived in the browser, so
nothing server-side would have rewritten them. It skips URLs already on our own origin, which is
what keeps the MiGallery cover proxy from being proxied twice.

The CSP `img-src` is deliberately **not** tightened to match: the feed renders arbitrary user-posted
images. GIFs do not come through this route: KLIPY's go through the GIF relay,
`/api/mls/gifs/media` (`gif-media.controller.ts` - its own 12 MiB ceiling, streamed, a byte cache,
single-flight, a day-long ticket kind), and a GIF from any other host still loads directly in the
reader's browser, as before (owner decision; unmeasured; routing it here is one line in
`proxiedGifUrl`). Both
share `writeRelayedImageHeaders` (`utils/gif-media.ts`) and `requireTicketSecret`
(`utils/previewTicket.ts`); the mechanism is on
[chat](../frontend/modules/chat.md#the-gif-relay-no-readers-browser-asks-klipy-for-a-gif-2026-10-18).

#### A relative reference belongs to the page that answered, not to the link that was written (2026-09-23)

`resolveLinkPreview` walks the redirect chain by hand and keeps the result in `currentUrl` - and then
built the payload from `targetUrl`, the link as the message wrote it. Every relative reference in the
markup was therefore resolved against the wrong origin. A shortened link whose destination declares
`og:image="/files/event/150/1461421.jpg"` produced

```
GET /api/mls/link-preview/image?url=https://bit.ly/files/event/150/1461421.jpg   404
```

which the image cache then remembered, so the card stayed illustration-less for six hours. **The
redirect walk was correct and its result was discarded at the last step**, which is why nothing in
the SSRF or caching work ever found it: no test in this repo redirected. It affects every shortener,
every `http` -> `https` hop and every locale redirect, not `bit.ly` in particular.

**Two URLs, and they answer different questions.** `buildLinkPreviewPayload`, `extractIconUrl`,
`extractOEmbedEndpoint` and `mergeOEmbedIntoPayload` now take a `baseUrl` beside the target:

| | what it is | what it decides |
| --- | --- | --- |
| `targetUrl` | the link the message wrote | the payload's `url`, the hostname fallbacks for title and site name, and the cache key |
| `baseUrl` | where the HTML came from | every relative reference: `og:image`, the declared icon, the `/favicon.ico` convention, the oEmbed href, an oEmbed thumbnail |

It defaults to `targetUrl`, which is what it means when nothing redirected. **The identity of the
link was never wrong and is deliberately unchanged**: the card still shows and opens what was
written, and a shortened link still reads as its shortener - making the card open the resolved
destination instead is a separate decision, not a consequence of this one.

What is NOT fixed by it: the conventional favicon paths are derived in the browser from the URL as
written (`faviconCandidates(parsed.href, ...)`), so for a shortened link they still hang off the
shortener's origin. The declared icon - candidate #1, and the one sites actually have - now resolves
correctly, and closing the rest needs the resolved URL in the payload.

Pinned by `security.controller.link-preview.spec.ts`: a `301` to another host whose page declares a
relative image and icon, asserted to resolve against the destination while `url` stays the written
link. Verified by reverting the one argument - the test then reports the production URL exactly.

#### The card's illustration is a cascade, and it has to come back down (2026-09-23)

`og:image` -> declared icon -> conventional favicon paths -> globe. The first rung used to be
decided by the payload merely CARRYING an `og:image`: `{#if previewImageUrl}` is true of a URL that
404s, so the defect above left an empty 64 px square on screen **with a usable favicon one rung
below that nothing ever asked for**. Two independent faults, and the second one is what made the
first one visible instead of invisible.

`LinkPreviewCard` now proves the image before it counts as drawn, with the same off-screen probe the
favicon chain already used - an `onerror` on the displayed element cannot be trusted here, because
that element is reused as the payload arrives and a failure queued for the previous `src` still
fires against the next one. It costs no second download: the proxy answers `max-age`, so the
displayed `<img>` reads the probe's cache entry.

**The chain is walked only when it is what the card would draw**, which is the other half of the
same change. It stays empty for a cover card (as before), while the card is still pending, and while
the Open Graph image holds - previously the conventional paths were probed on mount, against the
written URL, before the payload could say which icon the site declares, and every one of those
answers was discarded the moment it arrived. That early walk is where the `404` on
`gallery.mitv.fr/favicon.svg` came from.

Pinned by `LinkPreviewCard.cascade.svelte.test.ts`, which stubs `Image` so the verdict is supplied
rather than awaited: the image decoding means no favicon is probed at all, the image failing means
the declared icon is drawn, and nothing decoding means the globe rather than an empty square.

#### oEmbed discovery covers Spotify, Vimeo, Bandcamp and X in one path

A page that declares `<link rel="alternate" type="application/json+oembed">` is publishing metadata
*for* embedders, and usually describes itself better there than in its Open Graph tags.
`extractOEmbedEndpoint` reads the declaration out of the HTML already downloaded, so discovery is
free; only following it costs a request, through the same SSRF guard (the href is someone else's
markup, so its scheme is checked, not merely its parse - the `extractIconUrl` trap again).

`mergeOEmbedIntoPayload` is written so it can be applied blindly: **Open Graph wins wherever both
speak.** oEmbed only fills gaps - a title where the page fell back to its hostname, a
`thumbnail_url` where there was no `og:image`, a `provider_name` where the site name was just the
host - and adds the one thing Open Graph has no field for, `author_name`, which becomes the
description when the page declared none. A site with good tags is never made worse.

The YouTube short-circuit stays ahead of all of it: it needs no HTML fetch at all, so it is strictly
cheaper.

#### What counts as the app: an exact host, never a suffix

`isPublicAppUrl` (`publicAppUrl.ts`) accepts `PUBLIC_APP_HOSTS` plus the host of the origin the build
advertises (`publicAppOrigin()`, so `dev.canari-emse.fr` is the app on the dev estate only). It used
to accept every `*.canari-emse.fr` / `*.canari.emse.fr`, so a link to `archives.canari-emse.fr` (a
separate Omeka site) was treated as the app: `AppLink` replaced its text with a generic label and
navigated to the same path on the current origin. Sibling subdomains are external and keep their own
host, text and preview card.

#### Ecosystem sites are named, not spelled out

`frontend/src/lib/utils/ecosystemHosts.ts` maps the four hosts we share users with -
`gallery.mitv.fr`, `sky.mitv.fr`, `cercle.canari-emse.fr`, `portail-etu.emse.fr` - to the name the
reader knows them by. The badge rule below is unchanged; `sky.mitv.fr` simply names the destination
to nobody but whoever deployed it. The registry also carries the paths worth a cover-first card (a
MiGallery album today: its square cover is the tile, and the hero's banner, of the one card family,
`AttachmentCard`), which is what the hostname compared in place used to decide. Adding a fifth site is one entry there. It carries no bundled logos on
purpose: the card already resolves each site's own favicon, which survives a rebrand.

#### Favicons come from the site, never from an icon service

`extractIconUrl` reads the page's own `<link rel="icon">` - the page is already downloaded for its
Open Graph tags, so the icon is free, and the site is the only authority on it. A third-party icon
service answers a generic placeholder for any host it has not crawled, indistinguishable from a
real icon, which is what made every self-hosted site look iconless; it would also leak every
browsed hostname out of an end-to-end encrypted conversation. The largest declared `sizes` wins,
then an `apple-touch-icon`, then anything else. The `href` reaches an `<img src>`, so its scheme is
checked explicitly - `new URL('javascript:...', base)` resolves rather than throws.

Client-side, `faviconCandidates` (frontend) turns that into an ordered list: the declared icon
first, then `/favicon.ico`, `/favicon.svg`, `/favicon.png`, `/apple-touch-icon.png`. Only the globe
is left once every candidate has failed - a site whose SPA answers `index.html` on `/favicon.ico`
(a 200 that is not an image) still gets its real icon, because the probe decides on the bytes.

**The list is walked with off-screen `Image` probes, never by cascading the displayed `<img>`
through its own `onerror`.** That `<img>` is one element reused across every candidate: assigning a
new `src` aborts the previous load but does not unqueue an error already fired for it, so a stale
event advances the pointer past the candidate now on screen. The chain is rebuilt exactly when the
preview payload arrives with the declared icon - i.e. while a conventional path is in flight - so
the race is the normal case, not an edge one: the icon appeared and was then replaced by the globe.
A probe owns its element, so an answer can only be about the URL that was asked.

#### The badge says where the link goes; the title says what is there

`LinkPreviewCard.svelte` draws two text lines, and the rule that keeps them from colliding is the
same on both branches: **the badge must carry what the title does not already say.**

| | badge | title |
|---|---|---|
| external | the HOST (`parsed.host`) | `og:title` |
| external, ecosystem | the site's NAME (`ecosystemSiteFor`) | `og:title` |
| in-app, typed | the KIND (Publication, Association, Formulaire, Profil) | the entity's name |
| in-app, plain route | `CANARI_BADGE_LABEL` | `publicAppLinkLabel()` (Accueil, Agenda...) |

Never `og:site_name` on the external branch: a great many sites set it to the page title, so the
card printed the same sentence twice. The in-app branch had the mirror-image bug - a plain route
has no entity, and both fields were fed the same `publicAppLinkLabel()`, giving "ACCUEIL CANARI"
over "Accueil Canari". The badge now falls back to the brand (the in-app counterpart of the host
chip) and the label is the title alone; correspondingly, `publicAppLinkLabel` names the
destination and never the app, since every surface that shows it already says Canari beside it.

**Deciding "is this address reachable" is the whole guard, and the address space is wider than
RFC 1918.** `isPrivateIpAddress` also rejects `0.0.0.0/8` (on Linux a connection to `0.0.0.0`
lands on loopback), CGNAT, the benchmark/protocol blocks, multicast and reserved space; on IPv6
the unspecified address, the full `fe80::/10` (not just the `fe80:` hextet) and multicast. Any
form embedding an IPv4 - `::ffff:127.0.0.1`, its hex spelling `::ffff:7f00:1`, `::127.0.0.1`,
NAT64 - is judged on the **embedded** address, because that is where the socket lands. A host that
cannot be parsed counts as private.

One parsing trap: `URL.hostname` keeps the brackets around an IPv6 literal, so `isIP('[::1]')`
answers "not an address" and skips the literal check entirely. `unbracketHost` strips them first.

### Distributed locks

| Method | Path | Description |
|---|---|---|
| POST | `/api/mls/add-lock` | Acquire distributed add-lock (admitted member; so does the PushSecret door) |
| DELETE | `/api/mls/add-lock` | Release add-lock |

### Calls

| Method | Path | Description |
|---|---|---|
| POST | `/api/calls/initiate` | Verify membership, bind the room ID to the group and its caller (Redis `call:room:<id>`, TTL = 60 s ring window + 4 h), return a room token + room ID + `ringTimeoutMs` for the in-repo `call-service`. The answer window is NOT open yet: `/api/calls/ring` opens it. 403 `USER_BLOCKED` when a block stands between the caller and the other member - no room is bound ([calls](../frontend/modules/calls.md#the-switches-agree-and-a-silent-frame-stays-unread)) |
| GET | `/api/calls/room-token` | Get room token for recipient: 403 for a room bound to another group, 403 `USER_BLOCKED` for a block set while it rang, 410 for an unknown/expired room or after the ring window ([calls lot 1](../frontend/modules/calls.md#lot-1-2026-10-17---11-audio-peer-to-peer-dev-builds-only)) |
| GET | `/api/calls/ice-servers` | Get ICE server configuration. STUN only, typed `turn: { status: 'unavailable', code }`, once the month's egress METERED by Cloudflare (GraphQL analytics, account-wide, `TurnUsageMeter`) reaches `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` (`TURN_BUDGET_REACHED`), or when that meter is unconfigured or unreadable (`TURN_METER_UNAVAILABLE`, error log, failure cached 30 s; every readable day re-asked and stored in `turn:metered:days:<YYYY-MM>` for the days past retention, meter readings single-flight (credentials never shared), 5 s timeouts, an hourly `[TURN-METER]` report while calls are open) - no TURN credential without a budget, and no refused call that needs no relay ([calls](../frontend/modules/calls.md#the-servers-kill-switch-and-the-metered-turn-budget-b12-b7-2026-10-21)) |
| POST | `/api/calls/presence` | Report device presence in call (`call:user_active:<user>`): one claim at call start recording its device id, one clear at call end (a retired service ATTEMPTS it with the device it claimed with: after an account switch it leaves with the new session's credentials and clears the new account's key, not the old one's, and after a sign-out it gets a 401; both are bounded by the gateway proof below, the old account's socket having left). The claim carries only a BACKSTOP lease of 4 h (`USER_CALL_PRESENCE_BACKSTOP_SEC` = the longest call, so it never cuts a live call; it only bounds a device that stays online and never cleared) |
| GET | `/api/calls/sibling-status` | Check sibling device call status; its ONLY consumer is the sibling toast (`warnIfSiblingDeviceInCall`), asked at a session start and when TOLD: setting or clearing a device's presence publishes one `calls.sibling.changed` frame (`{ deviceId }`, `chat:channel_events`, to the account's sessions; `tellSiblingsCallChanged`, never failing the write) that the siblings answer with one ask, the socket reopening asks too, and a bare web focus asks nothing (`siblingCallSignal.ts`, owner web log `1.8.3`: 118 asks in two days). A claim is believed only while (1) its CLAIMANT device's gateway presence key `user:online:<user>:<device>` exists - chat-gateway deletes it when the device's last session leaves and detects a dead socket within about 75 s, so a killed app is disbelieved deterministically with no clock of ours - and (2) the call it names still has its room binding (`call:room:<id>`). Otherwise the answer is "not active"; a claim whose device is offline is KEPT (a chat socket gap or a background call must not lose the warning once the device is back; the 4 h backstop bounds the key), and one whose room binding is gone is deleted. NOT used: call-service's seat disposition (`apps/call-service/src/main.rs`, the seat leaves with the room socket): it is also a proof of life (the seat leaves with the room socket, after the 60 s p2p seat grace on a network failure, `DEFAULT_P2P_SEAT_GRACE`, `apps/call-service/src/main.rs:237`; a Close frame frees it at once), but it lives in another process's memory, a claim made before the room is joined has no seat yet, and the gateway key is already a Redis read this service owns |
| POST | `/api/calls/ring` | Open the room's 60 s answer window (`call:room:<id>:answer_by`, one `SET NX` expiring with the binding; once, from its caller only; 403 otherwise, 410 for an unknown or expired room), then fan out an incoming-call ring to all group members (WP-XP-5) |
| POST | `/api/calls/ring-end` | Stop the ring everywhere (reason: answered/cancelled/ended) |
| GET | `/api/calls/ongoing` | The group call of `groupId` this member may join now, or `{ ongoing: null }` (2026-12-17) |
| POST | `/api/internal/calls/:roomId/room-empty` | call-service only (bearer signed with `CALL_ROOM_SECRET`): a group room emptied, end every member's ring (2026-12-17) |
| POST, PUT, GET | `/api/calls/sfu/session`, `/tracks`, `/renegotiate`, `/tracks/close`, `/roster`, `/leave` | The Cloudflare Realtime proxy of a group call whose room says `mode: cloudflare` (`call_relay = cloudflare`): a seat per user claimed with the room token, the sessions/tracks API driven with the app secret this service alone holds, every pull checked against the room's seats; 503/502 `GROUP_CALL_RELAY_UNAVAILABLE`, 409 `GROUP_CALL_ROOM_FULL` ([calls](../frontend/modules/calls.md#the-cloudflare-relay-wp-gc3-server-half-2026-11-16)) |

**The kill switch.** `initiate`, `room-token`, `ring` and `ice-servers` first read
`platform_config.calls_mode` (core-service's row, plain SQL, every request): `off` answers 403
`CALLS_DISABLED`, `audio` answers a video ring 403 `CALLS_VIDEO_DISABLED`. `ring-end`, `presence`
and `sibling-status` are never gated ([calls](../frontend/modules/calls.md#the-servers-kill-switch-and-the-metered-turn-budget-b12-b7-2026-10-21)).

The room id returned by `/api/calls/initiate` **is** the `callId` used by every other call route and
by the SFU, so this service's `[call] invite` / `[ring] call=` lines and call-service's
`[call] session ...` records join on that one value. The whole record, its disposition tokens and
how to read it are on [`call-service`](call-service.md#the-call-record) - keep no second copy here.

### Internal / health

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/internal/push/notify` | InternalSecret | Send push via internal secret |
| DELETE | `/api/internal/users/:userId` | InternalSecret | Idempotent account erasure, every column in `ACCOUNT_ERASURE_COVERAGE` ([account-erasure](../account-erasure.md)) |
| GET | `/api/health` | none | Liveness probe |

## Notification categories - one switch per kind, decided before the send

Settings holds one switch per category (default: all ON), **per account** so it follows the user
across devices. The server decides: **a muted category is never sent**, and no client has to filter
what was never delivered. Storage is `notification_preference` (migration 028, one row per account
that ever changed it, holding the DISABLED set - so an account with no row and a category added later
are both ON with no backfill). It lives in THIS service because every push is sent from here.

| Category | Pushes filed under it | Decided in |
|---|---|---|
| `messages` | MLS 1-to-1 and group messages (`type: 'message'`) | `sendFcmForQueued`: delivered **silent**, not dropped |
| `messages` (join ask) | `chat_join_ask`: "X veut rejoindre", one per member Decline to the admitted members ([mls-protocol](../protocols/mls-protocol.md)) | `sendPushToUser`: not sent |
| `channels` | community salon messages (`type: 'channel'`) | `sendPushToUser`: not sent |
| `posts` | `social_association_post`, `social_followed_post` | `sendPushToUser` |
| `comments` | `social_comment`, `social_reply` | `sendPushToUser` |
| `mentions` | `social_mention` (post or comment) | `sendPushToUser` |
| `reactions` | `social_reaction`, and the DM reaction (`reaction: 'true'`) | `sendPushToUser` |
| `events` | the six `event_*` keys | `sendPushToUser` |
| `forms` | `form_opening_soon`, `form_open`, `form_paid_over_capacity` (the organiser alert, [forms](../frontend/modules/forms.md#the-organiser-is-told-when-a-payment-lands-over-capacity-d3-built-2026-10-22-switched-off): filed under the EXISTING id, since a new id is a switch older clients cannot draw), `type: 'form_reminder'` | `sendPushToUser` |
| `follows` | `social_follow_request`, `social_follow_accepted` (WP-F4). A NEW id on purpose: a follow request is no other category's kind. An older build cannot draw its switch, but the choice is per ACCOUNT and decided here, so a switch flipped on any newer device silences every device. Off, the request still waits in the inbox | `sendPushToUser` |
| `bookings` | `social_booking_cancelled`, `social_booking_withdrawn`, `social_booking_added`, `social_booking_reminder` (WP-N, [bookings-chantier](../bookings-chantier.md#wp-n-as-built---the-bookings-notices-and-the-reminder-d53-2026-10-29)). A NEW id, decided by the user's delegate (Q-R15: "a Reservations category in the notification settings"): an older build cannot draw its switch, as for `follows`. Off, the bell still lists them | `sendPushToUser` |

The id list and the push-to-category map are ONE file, `services/push-category.ts`; the frontend
mirrors the ids (`frontend/src/lib/notifications/categories.ts`) and `categories.contract.test.ts`
reads the server file so the two cannot drift.

- **A MESSAGE IS SILENCED, NEVER DROPPED.** An MLS ciphertext is state the account needs to stay
  decryptable, so a muted `messages` category sends the same frame with `silent: 'true'` - the flag
  own-device copies and receipts already use, honoured by Android and the iOS path - and the device
  draws nothing. The recipient's own sends and already-silent frames never cost a read.
- **Filed under no category, on purpose**: `channel_read`, `call_ring` / `call_ring_end` and every MLS
  control frame (welcome, history, device revoked). Filtering one would break a conversation or a
  ring rather than quiet it. Calls are held off anyway (`CALLS_ENABLED = false`).
- **A read that fails delivers, and logs `[NOTIF_PREF]`** - dropping a push because a preference could
  not be read loses a message the user wanted. The settings GET reads strictly and fails loudly.
- **The per-salon level is a different question and is not replaced.** `channel_members.notifLevels`
  (`all` / `mentions` / `none`, social-service) says how loud ONE salon is and is applied there
  before a push is handed here; the category switch sits below it, at the single send. A PRIVATE
  conversation's level is applied here, after the category - see the next section.
- **The client half.** A frame received over the WebSocket raises its notification on the device
  with no push involved, so `useMessaging.notifyInbound` consults `notificationPreferences` (the
  store mirroring the server set, loaded at sign-in and by the settings section) with the same
  `channel_` split. The in-app notifications LIST (bell, `/notifications`) is an inbox, not an
  alert, and is unchanged.
- **Unverified on hardware**: native delivery with a category off is covered by unit tests on what
  reaches FCM, not by a phone.

## A conversation's notification level - the server applies `none` and counts at `mentions`, the device decides the banner

Decided 2026-10-14 (user: the salon's three levels for private groups, DMs included). A member sets
`all` / `mentions` / `none` on ONE private conversation, with the same control a salon uses
(`NotificationLevelControl.svelte`, shared by `ChannelSettingsPanel` and `ChatGroupPanel`).

**Where it is stored.** `dm_group_members.notifLevel` (migration 029, default `all`, CHECK on the
three values) - the salon's `channel_members.notifLevels` pattern: on the member's own membership
row, so it is per ACCOUNT (every device, survives a reinstall) and it ends with the membership
(leaving hard-deletes the row; a member who comes back starts at `all`). Read by
`PATCH /mls/groups/:groupId/notification-level` (403 for a non-member) and listed, non-`all` only,
in `GET /mls/notification-preferences` as `groupLevels` - the read the client already makes at
sign-in, so no second request.

**Why the server cannot decide `mentions`, and what it does instead.** In a salon the sender attaches
a cleartext `mentionedUserIds` list and social-service filters before pushing. A private MLS
conversation carries no such list - who is mentioned is inside the ciphertext - and adding one would
hand the server a social graph the encryption exists to hide. So:

| Level | Server (`sendFcmForQueued`) | Device |
|---|---|---|
| `all` | visible frame, as before | draws it |
| `none` | the frame is sent `silent` - delivered (it is MLS state), never drawn, exactly like the `messages` category switch | nothing to decide |
| `mentions` | visible frame carrying `notifLevel=mentions`; on APNs the alert is `interruption-level: passive` with NO sound | decrypts, then draws only if the WHOLE plaintext holds `@[<own user id>]` or `@[everyone]`, a picked `@tous` ([below](#tous---a-call-to-every-member-and-who-may-make-it-decided-2026-11-26)) |

A DM or group REACTION (`sendPushToUser`, `reaction: 'true'`) is refused at `mentions` and `none`: a
reaction is never a mention, and the server knows the group. The level is read only for a group id
that IS a uuid (`isGroupUuid`, a type guard): a SALON reaction carries `groupId = channel_<id>`,
names no private conversation, and would be refused by the uuid column (22P02) - asked first, never
learnt from a failed query.

**ONE decision per platform, fed by that field, no timer, no fallback:**

- Android push: `push/NotificationLevelGate.decide` (pure, tested in `android-tests`), called once in
  `handleMlsFrame` before the fallback text is computed. A withheld message is still written to
  `fcm_message_cache` and a refused one still enqueues its worker - state is owed whatever is drawn.
- iOS extension: `levelDecision` in `NotificationService.swift`. An extension cannot WITHHOLD an alert
  without Apple's filtering entitlement, which the app does not hold, so iOS's "withhold" is
  `passive` (filed in the notification centre, no sound, no banner, screen stays dark); a proven
  mention is raised to `timeSensitive` with the default sound.
- A frame received over the socket (web, desktop, a backgrounded Android app that ACKed it):
  `conversationLevelRefusal` in `notifyInbound`, reading the store `notificationPreferences` by the
  GROUP id (`convo.id`, never a `me::peer` conversation key). Here the plaintext is always in hand.
  **A SALON takes the same decision** (`channel_<id>` key, category `channels`) with its own level
  from `channel_members.notifLevels`: `notificationPreferences.channelLevel`, read ONCE per salon
  (`GET /api/channels/:id/notification-level`, one shared request) when its first frame arrives, the
  frame waiting for the answer, then cached for the session - never a read per message. A failed
  read is logged and the frame raised as `all` (the account default), nothing cached, so the next
  frame reads again.
  A catch-up flush raises ONE banner (its last message) but counts as a mention if ANY of its
  inbound messages names the reader - "@me look", "ok", "lol" is a mention.

The three decisions are asserted against ONE contract, `libs/contracts/mention-decision.cases.json`:
`conversationLevel.contract.test.ts` (client), `NotificationLevelGateTest` (Android, JVM) and
`canari_NSETests/MentionDecisionContractTests.swift` (iOS - written, NOT compiled and not wired to a
target yet: there is no Xcode on the workstation that wrote it).

**What a decision reads before the server has answered (2026-11-27).** Read on the iPhone 12
(`1.8.3-alpha.1`): the server sent the frames of a group at `none` silent (`[PUSH_SEND] level=none
... sent silent`), iOS woke the terminated app in the background for that silent push, the app
pulled and decrypted the frame and `notifyInbound` raised it 140 ms BEFORE the sign-in
`GET /mls/notification-preferences` answered - under the all-on default. "Aucune" rang. Decided
with the fix (coordinator's review of #4207):

- **The device keeps the last answered set, per account** (`ACCOUNT_KEY.notificationPreferences`,
  in the read's wire shape and validated by the same parser, `preferencesSnapshot.ts`), written at
  each answer and each successful save of the session that is still signed in. EVERY sign-out erases
  every account's copy BY PREFIX (`eraseNotificationPreferenceCopies` in `clearUserLocally`), so a
  sign-out during a sign-in, or behind the PIN gate after a cold start, where nothing was bound,
  still leaves none; a change of account (`saveUserLocally`) erases all but the new account's. Every
  branch of `endSessionImpl` also unbinds the store. The sign-in applies the copy
  (`notificationPreferences.bind`, before the first frame can be handled) - `source` is `answered`,
  `persisted` or `default`, and only an account with no copy is ever decided on the default, said
  at WARN.
- **A frame decision waits for the answer, not for the network.** `settingsReadyFor` (one rule for
  messages and reactions) decides at once on an answered set; otherwise it parks behind
  `notificationPreferences.answered()` - one shared read, the sign-in one when it is in flight - and
  re-enters. The answer is TYPED where it is known: `answered`, `unanswered` (then the copy or the
  default decides, and the line says which), or `superseded`.
- **Superseded means another account's set, or none.** A parked decision is keyed on the ACCOUNT it
  was parked under: another account signed in, or none, and it is DROPPED with one line naming the
  sign-out, never taken on the next account's settings (charter principle 1). The same account
  signed out and in again is still the frame's recipient: it is answered by the new session's read.
  With no account bound nothing is read at all (`load` and `answered` refuse at once). A salon frame
  waits twice (the sign-in set, then the salon's own level) and captures the account BEFORE the
  second read; a salon read SUPERSEDED by a sign-in or sign-out (`loadChannelLevel` resolves
  `superseded`, never a bare false) re-enters the frame as it first came, so the same account reads
  the level again under its new session instead of raising as "all". A revoked-device wipe unbinds
  the store too, and every sign-in starts with no salon level cached. Separately, every sign-in (`bind`) and sign-out (`reset`) moves the store's
  GENERATION, and a read (the sign-in set, a salon level) or a save answering under an older one
  writes nothing - not into the set, not into a copy, and a refused save reverts nothing of the
  next session's.
- **A failed read is latched.** No new read per frame: the next one waits for connectivity to return
  (`connectivity.onReconnect`), the app coming back on screen (`onAppScreenChange` - an HTTP 5xx is
  an answer, not a disconnection, so connectivity alone would hold it until the next sign-in), the
  next sign-in, or an explicit load (the settings screen). Events, never a clock. An OFFLINE session
  starts no read at all until `promoteOfflineSession` loads.
- **A call ring never waits on the network.** `CallService`'s in-app ring and the call record of
  `handleCallSignalForChat` read the set in memory synchronously - the answer, else the copy, else
  the default, which rings: a missed call is worse than an unwanted ring, and the two reads stay one
  predicate.

**When this device's copy of the levels refreshes, and why that is enough.** The store is read at
sign-in, at every visit to the notification settings, and at every opening of a conversation's
panel (a salon's: its settings panel, which also writes the cache on save). No socket event announces a level changed on ANOTHER device, so until one of those three, a
session that was already open keeps the old level for the notifications it raises ITSELF from socket
frames. That is safe: pushes are always current (the server reads the column at each send), the
error is at most one banner too many or too few on an open session, never a lost message, and the
device where the level was changed holds it at once.

Mentions are read from the whole plaintext before the 200-character preview cut, on both native
paths (`mentionedUserIds`) - a mention past the cut used to miss the mentions channel too.

**THE RULE FOR WHAT CANNOT BE DECIDED.** At `mentions`, a message the device cannot read (no state,
refused, extension timed out, push context missing) proves no mention, so it does NOT alert: Android
draws nothing, iOS leaves the server's passive alert, which is also exactly what iOS shows when the
extension never runs. The message is not lost - it is in the conversation, unread, at the next open.
The member chose to be interrupted only by a mention; a false alarm breaks that choice on every
undecryptable frame, whereas a missed mention costs one unread line they will see.

**What travels in clear.** `notifLevel=mentions` in the FCM data map and `interruption-level:
passive` in the APNs payload are cleartext to Google and Apple, like `silent` and `isGroup` already
are: they say how loud this member keeps this conversation, never what was said or who was named.

**The iOS target gap - closed 2026-11-01.** The extension's deployment target was 18.2 while the app
installs from 16.0, so on an iPhone older than 18.2 the extension never ran: every `mentions` frame
stayed the server's passive alert, and every message the server's generic banner. Every target is
16.0 now ([mobile](../frontend/mobile.md#what-the-extension-did-in-the-apps-log-2026-11-01)).
Check on a device before relying on the iOS half of `mentions`.

**Older builds.** A client predating the field ignores `notifLevel` and draws a `mentions` frame as
`all` (on iOS, passive - the server's alert). `none` works on every build, because it is the server's.

**Unverified on hardware**: the Android and iOS halves are covered by unit tests on the decision and
on what reaches FCM/APNs; the iOS extension was not compiled here (no Xcode on the workstation), and
neither phone has run it.

**A conversation's CALL PERMISSION sits beside the level, on the same row (2026-10-18).**
`dm_group_members.callsAllowed` (migration 032, NULL = never chose = rings unless the level is
`none`), written by `PATCH /mls/groups/:groupId/calls`, listed as `groupCalls` in the same
`GET /mls/notification-preferences`, and applied by `CallsService.ringGroup` to the ring push. The
rule, the default and the client half:
[calls](../frontend/modules/calls.md#the-call-permission---its-own-setting-per-conversation-decided-2026-10-18).


**A salon at `mentions` stays quiet for a message naming nobody (2026-12-08).** The owner set a salon
to Mentions and still got the tone, the community dot and the "1" badge for a message that did not
mention them. Three causes, one rule: the level decides the SOUND and the COUNT, not only the banner.
(1) `playArrivalTone` (`useMessaging.svelte.ts`) played the tone before any level was read; it now
reads the salon or group level and applies `conversationLevelRefusal` first (a failed read plays as
`all`; it is warned ONCE per failure episode and not re-asked on every frame - `loadChannelLevel` remembers the failure until the next unread-counts answer or a level change). (2) The live tally (`salonArrivalCounts`, `salonUnread.ts`) counted every row; a
salon at `mentions` now counts only a row whose plaintext names the member. (3) The server count
(`listUnreadCounts`) could not tell which rows mention the member, so it counted all. The sender's
cleartext `mentionedUserIds` (already used by the push filter) is NOT kept on the message (principle 1,
data minimisation: a list on the row would keep "who named whom" for the life of the message). At
send time, inside the send transaction, each named member who is in the salon's audience (the author
excluded) gets one row in `channel_unread_mentions(messageId, userId, channelId, createdAt)`
(migration 203, `ON DELETE CASCADE` on the message and the salon); the message only carries the flag
`metadata.mentionsTracked`. For the salons at `mentions` (returned as `mentionsOnly`) the count keeps a
row if the member has an entry for it, or `metadata.mentionsEveryone` is true (a vouched @tous, no ids),
or the row has no `mentionsTracked` flag. **A row without the flag predates this change and is
counted** (principle 2, the essential is never lost). An edit carries no mention list (like the push), so it adds no entry. Entries are written for
the named members **at every level**, not only those at `mentions` now: a member who switches a salon to
Mentions later must be counted correctly for what already arrived. **An entry lives until read, with no clock**: it is deleted when the member's read mark
passes it (`advanceChannelReadMark`, `clearWorkspaceUnread`: `sweepReadMentions`, best-effort and
logged), when the message is deleted or the salon goes (cascade), when the member leaves the community
or loses the salon (`dropMentionsOfLeaver`, `stripFromChannels`), and at account erasure
(`ERASURE_STATEMENTS`, by `userId`). The primary key serves the count (one message, one member); the index `(userId, channelId, createdAt)` serves the sweep and the departure delete, and one on `channelId` the cascade of a salon's deletion. A save that narrows a private salon's roster drops the removed members' entries in the same transaction (`updateChannelAccess`). The roster is read inside the send transaction: the salon row first, share-locked (the row an access edit locks first, so the two cannot deadlock and readability is judged on the fresh row), then the named members' rows in id order, share-locked, so neither a departure nor an access edit can slip between the read and the insert. The
dot and the row badge derive from the count, so they follow with no change. Register row C4. Tests: `channel-unread-counts.spec.ts`, `channel-unread-mentions.integration.spec.ts` (real PostgreSQL, CI), `salonUnread.test.ts`,
`useMessaging.salonLevelTone.svelte.test.ts`.

## @tous - a call to every member, and who may make it (decided 2026-11-26)

Asked by the owner on 2026-11-25 (groups AND salons; in a salon admins and moderators only; it counts
as a mention, so "Mentions" members are notified and "Aucune" members never are), and pulled into
`1.8.2` on 2026-11-26.

**It is a mention like any other, so it rings only when PICKED** (owner, 2026-11-26: *"Comme les
autres mentions"*). A member is mentioned only by picking them from the list, which writes the
`@[<id>]` token and draws a chip; a name typed out by hand stays text and rings nobody - nothing
resolves a typed name into a token (`useMentionAutocomplete.select` is the only writer of one).
`@tous` follows the same rule: picking its row writes the token `@[everyone]`
(`MENTION_EVERYONE_TOKEN`, `frontend/src/lib/utils/mentions.ts`), drawn as a chip in the editor and
the bubble; the word `@tous` or `@everyone` typed by hand is text. That also keeps the French
shorthand "merci @tous" (`@` for "a") from waking a whole group. The id `everyone` is no account id
(those are 64 hex), so it can never name a member. The token is read by Android's
`NotificationLevelGate.EVERYONE_TOKEN`, the iOS extension's `everyoneToken` and the in-app iOS path's
`CanariCallsEveryone` (on the decrypted text only, never the fallback line), and pinned for all three
by `libs/contracts/mention-decision.cases.json`. Every banner renderer draws it in the reader's
language (`notif_mention_everyone` / `notif.mention.everyone`: "tous" / "everyone"), as the client
does (`splitTextWithMentions` part `everyone`, Paraglide `mention_everyone_word`). The picker offers
the row (`withEveryoneRow`, `mention_everyone_hint`).

**What an older app shows.** An app predating the token draws it raw, `@[everyone]`, and rings
nobody for it - the same as it never rang for the typed word. It is text, never a wrong ring.

**Where the right to use it is enforced - and why that differs between the two venues.**

| Venue | Who may | Who enforces it | How a receiver knows |
|---|---|---|---|
| Private conversation (MLS group or DM) | every member - everyone in a group is equal | nobody needs to: there is no role to check | the device reads the decrypted text: a picked `@tous` (`@[everyone]`) counts as a mention of the reader (`mentionsUser(..., 'honoured')`, `NotificationLevelGate.EVERYONE`, `everyoneMention`) |
| Community salon | holders of the moderation grant (`channel.moderate`: admins and moderators by default) | **the server**, `ChannelService.sendMessage` (`vouchedEveryoneMention`) | the server says so: the row's `metadata.mentionsEveryone`, the live frame's `mentionsEveryone`, and the push's per-recipient `mentioned` |

**The bubble follows the same word (2026-11-27).** The salon history row (`listMessages`) carries `mentionsEveryone`, the decode keeps it as `ChatMessage.everyoneVouched`, and `ChatMessageGroups` hands each bubble `everyoneHonoured` (`everyoneMentionOf`): an unvouched `@tous` is drawn as the plain word, never as the accent chip.

A private conversation needs no authority, so a device decides from the plaintext alone, exactly as
it does for `@[<own id>]`. A SALON is different, and that is what makes this sound: a salon message
already carries its mentions IN CLEAR beside the ciphertext (`mentionedUserIds`) and the server
already decides the `mentions` push from them. So the sender's client DECLARES the call
(`mentionsEveryone: true`, from the text it sealed), and the server, which holds the roles,
VOUCHES for it only when the sender holds the moderation grant. A vouched call is written on the
row, rings every member at `mentions` (never one at `none`) and is told to every device as
`mentioned=true`; an unvouched one is logged (`[MENTION_EVERYONE] not vouched`) and stays text -
the message is never refused, because a member calling everyone has still written a message.
The native salon paths never read the text for it (they were already TOLD `mentioned`), and the
client's socket path honours a salon's `@tous` only on a vouched row (`everyoneMentionOf`). So
neither a modified client nor a ciphertext that merely contains the token can ring a salon: the only
thing that rings it is the server's word, given from the server's own roster. Nothing about the
receivers has to trust the sender, and no device needs the community roster.

The composer offers the row where the server would vouch: in a group always, in a salon when
`ChatArea`'s `canModerate` (the same `channel.moderate` grant) holds. An offer the server would not
honour is never shown.

**What it reveals in clear.** In a salon, the one bit "this message calls everyone" - of the same
nature as `mentionedUserIds`, which already says who is named. In a private conversation, nothing:
the call is inside the ciphertext.

**How it is bounded (charter, principle 3, "Votre attention n'est pas a vendre").** A call that
wakes a whole year group is the shape a notification takes when it is used against its readers, so
it is bounded where the damage would be:
- in a salon, only the people the community made responsible for it may make one, and the server,
  not the sender's app, decides that;
- it is ONE mention, never more: it raises a member at `mentions` exactly as a personal mention
  would, and a member at `Aucune` is never reached (the server sends that frame silent, and the
  salon fan-out drops it before looking at mentions);
- every reader keeps the one-gesture control the charter promises: the conversation's own level;
- no counter, no streak, no "X called everyone" surface exists to reward using it.
No rate limit was added: a moderator who abuses it is a community's governance question (they can be
demoted), and a group is a handful of equals who can each set the group to `Aucune`. A rate would
also be a clock deciding a notification, which this file refuses elsewhere. Reversible: the grant
checked by `vouchedEveryoneMention` and the offer in `ChatArea` are one line each.

## Two lines that report a rate, not an event

`[DEVICE_MEMBERSHIPS]` used to print on every membership poll (several per second while a device
settles) and `[PUSH_SEND] No push token` on every send to a device with no token (every web and
desktop device, for ever): together they were most of a run window's unexplained lines, and both
printed the full 64-character user id and the whole device id. Since 2026-10-05 the first prints
when a device's answer CHANGES (a row stranding or clearing always does), the second once per device
and then at its 10th, 100th... send (`utils/log-repeat.ts`), and both cut ids to 8 (user) and 12
(device, so the `web-`/`ios-` prefix the rig's classifier keys on survives). How many devices cannot
be pushed is a population question, answered by `tools/cross-client-harness/devices.mjs
--unpushable`, never by counting this line.

## One live 1:1 per creator and peer (2026-12-09)

**The defect.** Owner's Mi 9T, 1.9.2: a profile's "Message" produced TWO fully built 1:1s with one person. The first start stalled behind a 6.4 s `block-status` and the app's hand-off to the background engines; a second start for the same peer ran its lookup (`getUserGroups`: nothing yet), then both called `createRemoteGroup`. `startNewConversation` was "look, then create" with an `await` between, reachable from five doors (profile, people tap, picker, pending-open landing, a salon's silent DM) and from a follower tab's delegation - nothing serialised them.

**Client.** `startNewConversation` (`groupCreation.ts`) is single-flight per (account, peer): a second start joins the first's promise (a non-silent joiner of a silent first still opens the result), and the entry leaves the map when the promise settles - no timer. The lookup and the creation are one critical section. `groupCreation.singleFlight.test.ts` fails without the map.

**Server.** `POST mls/groups` for a 1:1 (`name` = the caller's own `creator::peer` key) runs under `pg_advisory_xact_lock` keyed by the UNORDERED pair, reads the caller's live 1:1 with that peer (one the caller CREATED and HOLDS A SEAT in), and answers `409 DIRECT_CONVERSATION_EXISTS` with its `groupId` instead of writing (`utils/direct-pair.ts`). The client types it (`DirectConversationExistsError`) and re-runs the server-group lookup ONCE, which finds and opens the group. **Invariant: a group the caller is seated in is a group the client lookup finds** (`GET mls/users/:userId/groups` is seat-based), so a 409 always names a group the client can open. If the re-run's lookup does NOT find the named group, it is an unseated orphan (app killed between `createRemoteGroup` and `registerMember`): the client asks `DELETE mls/groups/:id?only=unseated`, which the server honours ONLY through the creator's unseated shortcut (`isCreatorsUnseatedGroup`) and refuses (403 `NOT_A_MEMBER`) for any group a seat exists in, the peer's included, then creates once more. That refusal is final (logged, no retry, no loop); a 409 after the repair is a refusal too. Counting an unseated row would lock the person out of that peer for good, which is why the predicate is seat-based. Measured on production, 2026-12-09: 228 of 479 live 1:1 groups have an unseated creator, 0 have no member. Price: a creation racing another one inside the window before the first is seated is not caught by the server (the single-flight covers one device). Older clients read the 409 as a plain failure and run neither the open nor the repair: no duplicate is written, but the start does not open the existing group (it stays reachable from the conversation list) until they update. Scope: the caller's own groups only; a peer-created group is not handed back (the caller holds no seat in it), so the cross-creator race stays a client-lookup matter (backlog entry).

**The MLS hand-off.** `holdForHandOff` takes the MLS mutex and closes the catch-up gate, so sends, decrypts and commits park until `releaseHandOff`. `createGroup` was in none of those: it called the native `creer_groupe` directly (`BaseMlsService.createGroup`), so the log shows `Local MLS group created` at 12:40:23 and 12:40:29 inside the hand-off while the Adds (`COMMIT ... admits`) only ran after the resume. A group created after the export is absent from the checkpoint the native engines start from, and the resume reload read the page as diverged (`epoch-regression`, "live state kept"); that this is the sole cause is likely, not proven. `createGroup` now parks behind the take-back like `createDecryptSession`; `BaseMlsService.handOff.test.ts` fails without it. No key handling changed. `createRemoteGroup` parks behind the same take-back, BEFORE the server row is written, so a kill while parked leaves nothing seated without local state; `registerMember` still runs during the hand-off (it touches no MLS state). The pair key is parsed, matched and locked lower-cased, so `Alice::Bob` and `alice::bob` are one pair (`direct-pair.spec.ts`). The expected race outcome is logged at `log`, not `warn`. Known limit: single-flight joins later taps to a start that is hung until reload; a request timeout is out of scope here.

## Mes notes - the self conversation

**What it is** (owner, 2026-11-22, [decisions](../decisions/owner-decisions-of-2026-11-22.md)): an
ordinary MLS group whose only members are the devices of ONE account. It carries text, photos,
files and voice notes through the same encrypted paths as any conversation; the server stores
ciphertexts and never a key. Charter principle 1 (*vos messages sont a vous*) decides the shape:
end-to-end, so the server holds nothing it can read.

**The row.** `dm_groups.kind` (migration `056_dm_groups_self_kind.sql`) is `'conversation'` for
every existing row and `'self'` for this one. A CHECK pins the shape of a self row: `isGroup = false`
and no workspace or channel. A unique partial index,
`idx_dm_groups_one_live_self_per_account ON ("createdBy") WHERE kind = 'self' AND "deletedAt" IS
NULL`, makes "one live self conversation per account" a fact of the database. The `Group` entity
declares both under the same names (`@Index`, `@Check`), so a `TYPEORM_SYNCHRONIZE` stack carries the
same constraints (`group.entity.spec.ts`).

**Creation is idempotent from that index, not from a read-then-write.** `POST /groups` with
`kind: 'self'` inserts with `ON CONFLICT DO NOTHING RETURNING id`. If no row comes back, the answer is
`409 SELF_CONVERSATION_EXISTS` with the facts the asking device decides on, never a dead end: the live
`groupId` (never null - a row that ended between the insert and the read freed the slot, and the
insert runs again) and `otherHolders`, the account's OTHER devices with an `active` seat and a key
package (`countOtherSelfHolders`). The client then:

- **holds that group itself** (its row was typed otherwise, or never written): opens it, re-typed;
- **sees another holder**: says it is arriving - that device's Welcome brings it;
- **sees none**: asks once more with `replaceUnheld: true`. Nothing can ever bring that group here and
  no device that is left can read it, so the server ENDS it (`tombstoneGroupsIf`, the no-holder fact
  re-read under the group's seat lock, so a device admitted meanwhile keeps it) and writes a new one.
  A holder that appeared answers the 409 again, read as arriving - two requests at most.

The creating device must itself state the capability below (`403 SELF_CONVERSATION_DEVICE_UNAWARE`).
No error message is parsed.

**What it refuses**, each typed at the throw ([refusal codes](../../../apps/chat-delivery-service/src/utils/refusal-codes.ts)):

- **Another person.** `enrolAdmittedPeople`, the one writer that admits a person to a roster,
  refuses every candidate of a self group (`admit_refused`); the account's own new devices are not
  admissions and still join.
- **Calls.** `CallsService.assertMembership` answers `403 SELF_CONVERSATION` for initiate,
  room token, ICE, ring and ring end.
- **Block and report.** Blocking oneself was already `BLOCK_SELF` (core-service); a report naming
  the reporter's own account is now `400 REPORT_SELF` (social-service).

**Push.** An own-device frame draws nothing (`recipientId === senderId` in `describeQueuedFrame`),
so a note never rings the other devices of its author.

**Erasure.** A roster of one with `isGroup = false` is tombstoned like a 1:1. The index skips
tombstones, so an erased account's `[deleted]` rows never collide.

**Which device may hold it: a capability each device states.** A build before "Mes notes" Welcomed
into a self group builds an ordinary `group` row named after the account and offers rename, invite and
DELETE; its delete would end the notes on every device. So each `register-device` states
`selfConversationVersion` (`key_package`, migration 056; written as stated on every call, 0 when
absent), and ONE predicate, `selfConversationUnawareDevices` (`utils/self-conversation.ts`), keeps a
device below it out at every door: no pending seat (`writePendingSeats`), no Admit, inline Welcome
target or external join in a commit (refused whole, `403 SELF_CONVERSATION_DEVICE_UNAWARE`), no stored
Welcome (`lockWelcomeSeat`), no relayed welcome request. A `DELETE mls/groups/:id` of a self group is
refused unless the request says `?kind=self` (`403 SELF_CONVERSATION_KIND_UNSTATED`) - asked only
AFTER the caller is known to be allowed to end the group (its admitted member, or its creator while
nobody holds a seat), so a stranger meets the same `NOT_A_MEMBER` as for any id and learns nothing of
its kind (`groups.controller.authz.spec.ts`), as the calls gate does. The device list
carries each device's capability, so a current creator never builds the Add the server would refuse.
An older build still sees the group in its listing; with no `kind` it reads a 1:1 whose peer it cannot
resolve and builds nothing from it, though it asks a re-add for it on every connection (refused, a
few reads per connection). It joins once it updates and re-registers. The shim and its
removal: [legacy-compatibility](../legacy-compatibility.md).

Tests: `056_dm_groups_self_kind.integration.spec.ts` (PostgreSQL: the CHECK, the concurrent creation
on two connections, `otherHolders`, the creator's capability, the tombstone, the 400s; and on the full
schema the unaware device left unseated, the delete without the kind refused, `replaceUnheld` ending
only an unheld group), `admission.integration.spec.ts` (nobody else is
admitted, the owner's own commit is), `calls.service.spec.ts`, `moderation.service.spec.ts`.

## The production log of 2026-12-06: which lines are expected, which were repeats

Seven recurring lines were read against "noise is never acceptable". Each is either expected and
necessary (one line, at the level its cause deserves) or was a repeat of one fact, now said once.

- **`[CRON] reportQueueDepth` WARN, hourly for the same device.** A repeat: the state ("this device holds
  a runaway queue") does not change while the depth grows. It now goes through the `report_accusations`
  ledger ([ledger](../../../apps/chat-delivery-service/src/utils/report-accusations.ts), kind
  `deep_queue`): ONE WARN when a device crosses the threshold, ONE LOG line when it leaves the report,
  and the daily summary counts the standing ones. Durable state, no clock. The WARN still carries
  `oldest` and `lastKeyPackage`, the evidence separating a live device that cannot keep up from debris;
  the cause of a given deep queue is read from those two fields on the line, which is why it is not
  guessed here.
- **`[PUSH_SECRET] rejected ... reason=no_stored_secret`.** Two causes wore one line. A device whose
  SESSION ended (replay, revocation, idle expiry, sign-out elsewhere) has its push row deleted by the
  session end (`endSessionPushRegistration`) while its background workers still hold the secret: the
  typed 403 is the expected answer and the device registers afresh at its next sign-in. A device whose
  session is LIVE and whose row is missing lost it to something else (a gone token, an eviction, the
  90-day sweep). The guard now reads the session row and the build the device last stated
  (`readMissingRowEvidence`): `session=ended` is ONE INFO line per device and episode (ledger kind
  `push_secret_refused`, released by the device's next `/register`), however often a caller asks again;
  `session=live` (or `unread`) stays a WARN on every call, carrying `build=`. The iOS callers are not shown
  to stop on the typed 403 ([entry](../backlog.d/ios-native-push-extension-and-share.md#p3---the-ios-callers-of-a-pushsecret-route-are-not-shown-to-stop-or-drop-the-secret-on-the-typed-403-push_secret_rejected)). `reason=mismatch` is the iOS launch race already filed
  ([entry](../backlog.d/ios-native-push-extension-and-share.md#p3---on-ios-the-launchs-native-push-refresh-races-register-which-mints-a-new-secret-every-call-13-push_secret-rejected-reasonmismatch-a-day-production-sweep-2026-11-13)), unchanged.
- **FCM `registration-token-not-registered`.** The purge existed at every send site (message, welcome
  request, social, ring, mail-check; an allowlist of two codes, by id AND token). What was noisy was two
  WARNs for one event (the deletion, then `FCM failed`). It is now ONE INFO line carrying the code; any
  other failure is still the WARN. The harness classifier's `deleted invalid token user=` wording is kept.
- **`[PUSH_PERMISSION_OFF]`.** A person switching notifications off is their right (charter, principle 3),
  not a defect: the per-build breakdown is a LOG line. The total stays in the daily `[PUSH_COVERAGE]` line.
- **`reclaimExpiredKeyPackages: N device(s) hold an EXPIRED last-resort package`.** A standing state that
  only the owner's reconnect repairs, repeated at every boot and every hour. Now the ledger's kind
  `expired_last_resort`: a device is named once, released with one LOG line when it republishes.

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `REDIS_URL` | yes | Redis connection string |
| `JWT_SECRET` | yes | HS256 secret (shared with core-service) |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | no | Firebase Admin SDK credentials (push notifications) |
| `PUSH_SECRET` | yes | Shared secret for background push service routes |
| `INTERNAL_SECRET` | yes | Shared secret for internal service-to-service routes |
| `CALL_ROOM_SECRET` | yes, for calls | HS256 secret signing the 5-minute room token. Unset, `/api/calls/initiate` answers 503 |
| `MEDIA_SERVICE_URL` | no | media-service base URL (rich media notification proxy) |
| `KLIPY_API_KEY` | no | KLIPY key for `GET /api/mls/gifs`; unset, that route answers 503 and the picker says GIF search is not configured |
| `APNS_VOIP_KEY_P8` | no | APNs auth key (.p8, raw PEM or base64) for direct VoIP pushes (CallKit) |
| `APNS_VOIP_KEY_ID` | no | Key ID of the APNs auth key |
| `APNS_VOIP_TEAM_ID` | no | Apple Developer Team ID (`4CLNB8SR6L`) |
| `APNS_VOIP_TOPIC` | no | VoIP topic, default `fr.emse.canari.voip` |
| `APNS_VOIP_SANDBOX` | no | `true` to target the APNs sandbox - Xcode debug builds only; a TestFlight build (dev estate included) is `aps-environment production` |

### The push avatar log line

The `GET /api/mls/push/avatar/:targetUserId` route writes ONE `[PUSH_AVATAR]` line per request
(`outcome=<o> status=<http> ms=<n> device=<bool> target=<first 8 chars>`, plus `detail=` when core is
unreachable), and core-service `GET /users/:id/avatar` writes the matching `[AVATAR]` line (no `device=`:
core never sees the requester device). Outcome vocabulary: `served` and `absent` log at info;
`unavailable`, `unreachable`, `rejected` (push secret or query refused) and, in core only, `disabled` (no
gallery key on the estate) log at warn. The full id, the secret and the image never appear. A failed
fetch is found with `grep -E "PUSH_AVATAR|\[AVATAR\]" | grep -v -E "outcome=(served|absent) "`; see also
[core-service](core-service.md#the-avatar-proxy).

### A Welcome is carried by reference, never inlined (2026-10-08)

**Measured**: a first-contact Welcome is 4608 B against a 3716 B inline budget. The FCM limit (4096 B)
applies to the whole data map, keys included, so the budget is what `inlineProtoBudget` leaves after
the fixed fields. The push was never dropped - it went out with `proto` empty - but the outcome was
an implicit `if` plus a log silenced for Welcomes (`uninlinedProtoIsWorthReporting`).

**Why by reference is the design, not a degradation**: the Android reader
(`processReceivedWelcomeBackground`) fetches the whole bundle, ciphertext AND ratchet tree, through
`/api/mls/push/fetch-proto` by `queuedMessageId`, whatever it inlined, because the tree never rides in
the push; the iOS NSE processes no Welcome at all. So inlining a Welcome could not save a request.

**The decision** is `decideProtoCarriage` in `push-payload.ts`, a typed `ProtoCarriage`: `inlined`
(a message that fits), `by-reference` (every Welcome, whatever its size; debug line, expected),
`long-frame` (a MESSAGE too long to fit even beside empty names - a long text, carried by reference,
debug; every frame is about 360 B raw longer since it carries its author's signature and a signed
epoch claim, measured in `mls-core/tests/authored_frames.rs`), `over-budget` (a MESSAGE that would
have fit beside empty names: the fixed fields grew; `warn`), `empty`. No client change
and no native work was needed. `push-payload.spec.ts` pins the 4608 B case.

**Key material over the budget is carried by reference too (2026-10-22).** A Graine seed bundle is
routinely kilobytes, and since a history answer is paged at up to 255 KiB
([channel-encryption §4.4](../protocols/channel-encryption.md#44-joining-and-what-a-share-link-is-worth)),
every multi-seed answer to an offline device was logged `over-budget` at warn, once per page.
`isKeyDistribution` (the `dm_groups` distribution columns the push already reads) now makes such a
frame `by-reference` with `reason: 'key-material'`, at debug. Key material that fits is still inlined,
because the native mirror reads seeds from it. A frame whose group row could not be read
(`isKeyDistribution` undefined) still reports `over-budget`. The device behaviour is unchanged: a push
with an empty `proto` was already fetched by `queuedMessageId`.
