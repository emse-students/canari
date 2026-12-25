# Chat group lifecycle - creation, retirement, sweeps, welcome requests, exits

Purpose: how a group or direct conversation is born, retired and left on one device, and the
invariants that keep the connection sweeps from destroying or resurrecting it. It is not the
membership/roles page ([chat-channels-and-membership.md](chat-channels-and-membership.md)) nor the
new-discussion panel ([chat-new-conversations.md](chat-new-conversations.md)).

## What this is / where the code is

- Group and DM lifecycle on one device: create, retire, sweep, re-add, leave, delete.
- Code: `frontend/src/lib/utils/chat/` (`groupCreation.ts`, `conversations.ts`, `groupSweep.ts`, `recovery.ts`, `pendingGroupExits.ts`, `welcomeRequestQueue.ts`), `mls-client/initializeConnection.ts`, `composables/useConversations.svelte.ts`.

## Where it lives

All paths are under `frontend/src/lib/`.

| Concern | File / symbol |
| --- | --- |
| Creation (group, direct, own notes) | `utils/chat/groupCreation.ts`: `createNewGroup`, `startNewConversation`, `ConversationOutcome`, `ConversationRefusal` |
| Refusal to sentence | `utils/chat/conversationRefusalMessage.ts` (`Record<ConversationRefusal, () => string>`) |
| The creating-group mark | `utils/chat/groupsInCreation.ts`: `markGroupInCreation`, `isGroupInCreation` |
| Retirement, the row lookups | `utils/chat/conversations.ts`: `retireConversation`, `purgeConversation`, `findDirectConversationByPeer`, `canRepresentThePeer`, `mergeDirectConversationDuplicates` |
| The two reads a sweep compares | `utils/chat/groupSweep.ts`: `readGroupSweepSnapshot`, `GroupSweepSnapshot` |
| The sweeps | `mls-client/initializeConnection.ts` (connection pass), `utils/chat/actions.ts`: `discoverMissingGroups`, `processPendingInvitations`, `handleWelcomeRequest` |
| Absent-group verdict | `utils/chat/groupLifecycle.ts`: `decideAbsentGroupFate`, `reconcileAbsentLocalGroup` |
| Recovery ladder | `utils/chat/recovery.ts`: `requestReAdd`, `stopRecovering`; watchdog in `composables/session/sessionWatchdogs.ts` |
| Deferred welcome requests | `utils/chat/welcomeRequestQueue.ts`: `serveWelcomeRequest`, `drainDeferredWelcomeRequests` |
| Post-Welcome record | `utils/chat/welcomeSent.ts`, written by `BaseMlsService.sendWelcome` |
| Owed exits | `utils/chat/pendingGroupExits.ts`; `composables/useConversations.svelte.ts`: `exitGroupAndCleanup`; `utils/chat/groupActions.ts`: `deleteGroupAndBroadcast`, `leaveGroupAndBroadcast`; `utils/chat/outbox.ts`: `drainForExit` |

## How it works today

### Creation order

`createNewGroup` and `startNewConversation` (group, direct, own-notes) run the same sequence:

1. `createRemoteGroup` (the server is never told the group's name; names travel as sealed
   statements, see the new-conversations page).
2. `markGroupInCreation(groupId)`, synchronously, before the next call.
3. `registerMember` - this writes `dm_group_members`, the table `GET /api/mls/users/:id/groups`
   answers from.
4. `mlsService.createGroup` (the local MLS group).
5. The bulk Add of the creator's other devices and the invitees, Welcomes.
6. The conversation row is written ONCE, already `active`, and selected.
7. `noteGroupsAudited` (success only), then the mark is released in the `finally`.

A failed creation deletes the server group it made: no group is better than an unusable one. Both
paths assert that the local MLS group still exists before announcing success (`[OK] ... created`),
and throw into the outer catch when it does not. A tolerated per-device Welcome failure does not
abort the creation; the missed device asks again with `welcome_request`.

A follower tab delegates the creation to the leader tab, so the mark lives in the leader's module,
where the sweeps that read it also run.

### Creation refusals

Both functions return `ConversationOutcome`: `{ ok: true; key }` or `{ ok: false; reason }`.
`key: null` is a success meaning nothing to do (empty name, or the caller's own id).

| Reason | Meaning |
| --- | --- |
| `duplicate-group-name` | a group of that name is already open on this device |
| `blocked` | a block stands between the two accounts, either direction |
| `block-check-unavailable` | the block check could not be asked, so nothing is concluded |
| `peer-has-no-device` | the peer never signed in and published no KeyPackage |
| `follower-tab`, `leader-gone`, `leader-unavailable` | the delegation to the leader tab could not run |
| `self-conversation-arriving`, `self-conversation-unsupported` | own-notes conversation cases |
| `creation-failed` | anything the creation threw; the log has the detail |

`Sidebar` decides and the new-chat modal renders:

- on a refusal the panel stays open, keeps the typed text and shows the sentence from `conversationRefusalMessage.ts`;
- it closes only on success (the new sidebar row is the signal);
- a `busy` flag locks the submit while a creation runs;
- background key distribution (`useChannelWorkspaces`) types the same call as `Promise<unknown>` on purpose: it has no screen, and a failure only means a member's next request fetches the key.

### The two reads of a sweep

`readGroupSweepSnapshot` is called by both the connection pass (`syncConnectionAfterWsOpen`) and `discoverMissingGroups`, so a caller cannot take the reads in the wrong order.

1. Take the local set (`getLocalGroups()`) FIRST.
2. Await `getUserGroups`; de-duplicate rows by `groupId` (first wins).
3. Compute `absenceIsEvidence`.

- `absenceIsEvidence` is false when the fetch failed, or when the list is empty while this device holds conversation trees (key-distribution trees do not count: the list never names them).
- Capturing early can only spare a group; one that truly vanished during the fetch is swept on the next pass.
- Absence is a reason to ask, never to destroy. A transport failure logs once at `[SYNC]` and purges nothing.

### The creating group versus the sweeps

From `registerMember` on, the server lists the group for its creator and holds a `pending`
invitation row per other device of the creator, while the conversation row does not exist until step
6. Three readers would take that shape for a group this device lost, and each consults the mark:

- `ensureConversationForServerGroup` answers `in-creation` and writes no placeholder; discovery
  leaves the group out of its "missing locally" count.
- `processPendingInvitations` removes the group's rows before counting them and reports the group
  through `onGroupNotSwept`. The creation's own Add serves those rows; any row it does not answer
  (the Add is best-effort) waits for the next sweep.
- `processPendingInvitations` asks "is this absent group still on the server" through ONE
  `makeGroupActivityReader` per pass: the user's group list is read once, however many groups are absent
  (it was read once per group, 6 reads per client a day). The reader dies with the pass; no TTL. Its answer is as old as the first absent group, so a `false` that leads to a delete is confirmed by one fresh read.
- `initializeConnection` filters `getLocalGroups()` through `isGroupInCreation` in the same turn,
  before choosing between a full sweep and the history audit (`groupsOwingAudit`).

After a SUCCESSFUL creation, `noteGroupsAudited` records the group as audited (a group this device
created has no past anyone else could hold), after the row is written and before the mark is
released. A failed creation records nothing, so its group stays owed.

### Retirement

`retireConversation` is the only writer of `lifecycle: 'removed'`. In order, it:

1. marks the row `removed`;
2. forgets the group's history reconciliation (`forgetGroupReconciliation`, which clears the awaiting-history marker) and clears control refusals;
3. announces `conversationRetiredEvents`;
4. awaits the save.

- Callers: a `groupDeleted` system message, exclusion from the group, discovery finding the group gone server-side, `stopRecovering`, `markConversationDeletedRemotely`, and the local exit.
- `confirmed` is set only with positive evidence (a Remove commit, an announced exclusion, a server-reported deletion) and takes the row's notifications down; a miss, which a Welcome may undo, leaves it unset.
- `purgeConversation` removes a row outright and `deletedConversationStub` builds a stub, both in the same file.

### The recovery ladder and the early row

`startSyncWatchdogImpl` reads the conversation map every 5 s and treats every key as a group that must hold local WASM state; one that does not goes to `requestReAdd`.

- `requestReAdd` ends in `stopRecovering` -> `retireConversation` when the server answers `NotAGroupMemberError`, says the group is deleted, or lists no seat.
- So a row published before the group is reachable arms the ladder on a group the creator is still building: `group-info/:id` answers 403 to its own creator until `registerMember` lands, and the creator would see the deleted-conversation banner.
- This is why step 6 of the creation sequence is last, in both paths.

### `welcome_request` outcomes

A device that lost its MLS state asks the members to re-add it. `handleWelcomeRequest` has three
outcomes: served, refused, and not yet (it holds no READY conversation for the group, so it signals
`onNotReady`). Both entrances (the socket message and `onGroupReady`) call `serveWelcomeRequest`, which
owns the deferral, the log and the failure report:

- not yet: the asker goes on `ctx.deferredWelcomeRequests`, deduplicated on `(userId, deviceId)`;
- `drainDeferredWelcomeRequests` empties the queue first and serves each asker through the same
  function, so an asker who still meets a not-ready group is re-deferred, never dropped;
- a failure at either entrance is logged with a line that accuses (`[WELCOME_REQ] ... FAILED`).

### The post-Welcome cooldown

An ask for a device whose leaf is already in the tree is answered by kick + re-add, unless the cooldown applies.

- If this tab sent a Welcome for that `(groupId, deviceId)` less than `WELCOME_COOLDOWN_MS` (30 s) ago, the device is still joining and the ask is skipped.
- `BaseMlsService.sendWelcome` records every Welcome once delivery succeeded (`recordWelcomeSent`), so the cooldown covers the `welcome_request` handler, a creation fan-out, a pending invitation and a Graine admission alike.
- The record is in memory and reset at logout: a Welcome sent before a reload is one the requester had time to lose.

### One key per conversation

The `conversations` map key is the row's `id` (the MLS group id, or `channel_<id>`), for every row.

- Parameters still spelled `contactName` / `selectedContact` in `useConversations` and `history.ts` are that key; `deriveConversationIdentity` returns the peer as a FIELD (`contactName`) of the row, never as its key.
- Writers: boot restore (`meta.id`), the three creation paths, the Welcome's early placeholder and `upsertConversation` (`setupMessageHandler.ts`), `onWelcomeProcessed`, the FCM merge, channel builders, tab sync, and every read-modify-write of an existing key.
- The one writer that computes a key is `upsertConversation`: a LIVE DM matched by peer under another group is deleted and re-keyed onto `joinedGroupId`, and only when the joined tree is this account plus ONE peer (`directTreeVerdict`); the peer is the tree's, never the server's name. Discovery of a held group, the boot repair and merge ask it too, and a Welcome re-keys another row only if that row's own tree confirms the peer; a foreign tree re-types a drawn DM as a group.
- Readers use `get(groupId)`; `recovery.ts` keeps a private `findByGroupId` that reads by `id`.

### A deleted DM is not carried into the next one

When a peer deletes a DM, this device keeps a RETIRED row (`removed`, with its deletion line). A
later DM with that peer is a new group. `findDirectConversationByPeer` skips tombstones through
`canRepresentThePeer`, so every caller agrees:

| Caller | Behaviour |
| --- | --- |
| `upsertConversation` (the Welcome) | skips another group's tombstone; the retired DM keeps its own rows, the new group starts empty (`[WELCOME] ... starts empty`). The joined group's OWN row is revived whatever its lifecycle (a re-Welcome is a re-add) |
| media send after a re-key (`useMessaging.svelte.ts`) | skips; a file is never sent into a retired DM |
| discovery's local de-dup (`serverGroupConversation.ts`) | skips |
| `startNewConversation` | skips |
| community invitation DM (`useChannelWorkspaces.svelte.ts`) | skips |
| startup merge `mergeDirectConversationDuplicates` | skips; a tombstone never competes on `updatedAt` |

A peer deletion is told from a false "deleted" by the server's `dm_groups.deletedAt` plus a
dismissal row of the other member; a dismissal by this user purges the row at discovery
(`dismissed by user - removing`) before the tombstone branch is reached.

### An exit is owed to the server

`exitGroupAndCleanup` (leave and delete) runs, in this order:

1. `forgetDmReadMark` synchronously, before any await: the open conversation's read debounce would
   otherwise hand the owed mark to the outbox after the membership ends.
2. `retireConversation`, local UI state cleared.
3. `recordPendingGroupExit` - a durable row in the `pendingGroupExits` store (key = `groupId`, so
   deciding twice queues one call and the newer `kind` wins), written BEFORE the call.
4. `drainOutboxForExit` -> `OutboxController.drainForExit`: a lane running for the group is awaited,
   the exit claims the lane (`exiting`) and drains it in queue order, each entry skipping its backoff
   once, so a text typed just before leaving is sent. What cannot go (offline, held, an upload
   running) is withdrawn under the same claim and logged by kind
   (`[OUTBOX] leave of <id>...: N of M queued entries sent ... K lost`).
5. The server action (`serverAction`), `dismissGroup`, then `clearPendingGroupExit` on an ANSWER.
6. The local purge, unconditionally.

`classifyExitFailure` is the only reading of a failure: `already-gone` for the delivery service's own
403 (origin `gateway`, never an edge page, never a 404), `refused` for any other status (and for a
programming error), `unreachable` only when `isTransportFailure` says so. `already-gone` clears the
row; `refused` and `unreachable` keep it and log at a level that accuses.

The drain (`drainPendingGroupExits`) replays owed rows on `connectivity.onReconnect` and once at
startup (an app killed offline never sees an `online` edge). It is registered at login beside the
outbox and unregistered in `logoutImpl`. A `KEY_DISTRIBUTION_GROUP` refusal clears the row (such a
group ends with its community). Discovery skips a server group whose exit this device owes (`exit-owed`
verdict, logged) so no placeholder reappears.

`deleteGroupAndBroadcast` and `leaveGroupAndBroadcast` HOLD a step-2 server failure, finish every
local step and rethrow it last, so the classifier in `exitGroupAndCleanup` sees it.

### An exit takes the group's queue with it

The owed exit also gates the outbox:

- every enqueue reads `pendingGroupExits` and refuses the group before its write and again after it (a refused read mark also leaves the owed-mark ledger; a refused text or file is logged at `warn`);
- every ordinary flush reads it once per lane pass and withdraws the group's rows instead of sending them (`[OUTBOX] lane <id>...: this device owes the leave of the group`), except the exit's own drain; this covers a kill between steps 3 and 4;
- a withdrawn entry whose send fails is dropped, and the line says who withdrew it.

The `memberLeft` / `groupDeleted` notice is a direct send awaited to its delivery.

- If it fails it is LOST, not queued, and the exit proceeds (`[GROUP] memberLeft notice ... NOT delivered`, `[DELETE] groupDeleted notice ... NOT delivered`).
- A frame needs the membership the exit removes, and holding the exit would keep a user in a group they asked to leave.
- An eviction is a different seam: its queued entries stay, since a re-add can reverse it.

## Rules in force

- **Write `lifecycle: 'removed'` only inside `retireConversation`**, because a state written inline in
  a sixth place skips the awaiting-history cleanup and orphans the marker. Grep for the STATE, not
  for the helper. Test: `utils/chat/conversations.retire.test.ts` reads the source.
- **A group sweep takes the local set before it awaits the server list**, through
  `readGroupSweepSnapshot`, because a group created during the fetch is absent from a later snapshot
  and its MLS tree (not re-fetchable) would be forgotten. Test: `utils/chat/groupSweep.test.ts`.
- **Never read absence from a list you may not believe**: `absenceIsEvidence` false means no purge,
  because a failed or transiently empty list reads every group as dead.
- **Register the membership before the local group exists** (`registerMember` before `createGroup`,
  both creation paths), because then `getLocalGroups().includes(id)` implies the server names the
  group; a second read racing the same write is not a discriminator. Test:
  `utils/chat/groupCreation.order.test.ts` (asserts both paths).
- **Publish the conversation row once, already `active`, after every prerequisite**, because the
  5 s watchdog treats every row as a recovery candidate and a 403 to the creator retires it. Same
  test.
- **A creating group is marked from before `registerMember` until the row is written or the server
  group deleted**, because the connection sweeps would otherwise placeholder it or request its
  re-add; no delay is involved. Tests: `groupCreation.sweepOverlap.test.ts`,
  `initializeConnection.test.ts`.
- **`noteGroupsAudited` only after a creation succeeded**, because a tab that died mid-creation comes
  back under a discovery placeholder that skips the post-Welcome history ask, and an early record
  would leave other devices' messages never asked for (charter principle 2,
  [principes](../../../principes.md)).
- **A refusal is a typed `reason`, never prose**, and the mapping to text is a total `Record`, because
  a `default` would let a new refusal ship as the fallback and a distinction in a sentence is read by
  one call site. Tests: `groupCreation.refusal.test.ts`, `Sidebar.creationRefusal.svelte.test.ts`.
- **A welcome_request answered "not yet" is queued, and the drain re-queues by the same path**, because
  a dropped asker only returns on its own 60 s retry. One waiter per `(userId, deviceId)`. Test:
  `utils/chat/welcomeRequestQueue.test.ts` (a source check refuses a third entrance).
- **The cooldown reads the record written by `sendWelcome`, never a per-handler one**, because
  Welcomes from creation, invitations and admissions would otherwise be kicked as lost.
- **A row is keyed by its `id`, always**; a new writer keying otherwise breaks every `get(groupId)`
  at once, so it goes in the writer list above and in the pin
  `setupMessageHandler.test.ts` ("a Welcome into a DM keys the row by the joined group id").
- **A tombstone never represents a peer** (`canRepresentThePeer`), because adopting a retired row moves
  rows carrying author proofs of the OLD group onto the new one and they verify as "not verified".
  Tests: `conversations.directPeer.test.ts`, `setupMessageHandler.test.ts` ("the stored rows of the
  previous DM with that peer"). See
  [history-reconciliation](../../protocols/history-reconciliation.md).
- **Record an exit before attempting it, clear it only on an answer, never on a count or a clock**,
  because a delete made offline would otherwise return as a discovery placeholder. Tests:
  `utils/chat/pendingGroupExits.test.ts`, `db/pendingGroupExitsStore.test.ts`.
- **One classifier for an exit failure** (`classifyExitFailure`), because two readings of a 403 keep
  a row one side would clear.
- **An exit helper holds the failure, finishes the local steps and rethrows last**, because any
  `catch` between the throw and the classifier makes the classifier unreachable while its tests pass.
  Enumerate the frames between throw and reader. Test: `useConversations.exitGroup.svelte.test.ts`.
- **The exit settles the group's outbox before its server step, and every enqueue/flush refuses a
  group whose exit is owed**, because a frame sent after the membership ends is refused 403 and
  parked. Test: `utils/chat/outbox.test.ts` (`drainForExit`).
- **The local purge never depends on the network**, because a conversation the user cannot leave
  offline is worse than a delayed server call.

## How to verify

- `cd frontend && bun run test -- groupCreation conversations.retire groupSweep welcomeRequestQueue
  pendingGroupExits conversations.directPeer`.
- Log tags: `[DISCOVERY]`, `[PENDING]`, `[READD]`, `[WELCOME_REQ]` (`not ready yet - deferred`,
  `Welcome sent Ns ago - still joining, skip`), `[EXIT]`, `[OUTBOX]`, `[GROUP]`, `[DELETE]`,
  `[SYNC]`. A `forgetGroup ... (absent from server)` line seconds after a `create_group` is the
  signature of the sweep/creation overlap.
- Group creation on the web rig, then a reload during the creation: no `[DISCOVERY] Placeholder` and
  no `absent locally -> recovery requested` for the group.

## See also

- [chat.md](chat.md) (index), [chat-channels-and-membership.md](chat-channels-and-membership.md),
  [chat-new-conversations.md](chat-new-conversations.md), [chat-outbox-sending.md](chat-outbox-sending.md),
  [chat-history-pooling.md](chat-history-pooling.md), [chat-inbound-pipeline.md](chat-inbound-pipeline.md)
- [durable-rules](../../durable-rules.md), [principes](../../../principes.md)
