# MLS routing rules: eviction, joining and who is sent what

A conversation is an MLS group. Two different facts describe a device's place in it: the ratchet tree (who can decrypt) and the server's routing rows, `DeviceGroupMembership` (who frames are sent to). Most bugs here come from reading one of the two as if it were the other, or from a recovery loop that has no way to stop. Read this page before touching group creation, the Welcome and external-join paths, eviction handling, or frame addressing.

## Where the code is

- `frontend/src/lib/services/BaseMlsService.ts` - join, external join, `isGroupActive`, `knownDistributionGroups`.
- `frontend/src/lib/utils/chat/actions.ts`, `dropGroupState.ts`, `recovery.ts`, `groupLifecycle.ts` - recovery and group lifecycle.
- `frontend/src/lib/composables/session/sessionWatchdogs.ts` - the `SYNC_WATCHDOG` recovery cadence.
- `frontend/src/lib/utils/chat/outbox.ts`, `frontend/src/lib/mls-client/mlsRecoveryMetrics.ts` - outbox death reasons and metrics.
- `frontend/mls-core/src/` - the Rust core (`MlsError`, `group.rs`); `apps/chat-delivery-service/src/` - routing rows, `invitations.controller.ts`, `messaging.service.ts`.

## Rules

### Data loss and eviction

- **A repair that destroys state must never be reachable from another caller's half-finished work.** Two callers of `ensureDistributionGroupFor` fired on one gesture; the second saw a held group with no roster row, read it as an eviction, forgot the tree the first had just built and re-joined. Share ONE in-flight promise per scope (keyed on the scope, never on a done-flag, deleted in `finally`), because every caller wants the same postcondition.
- **When a device has two ways into a group, the population each path serves is read from data, never inferred.** An invited device (a member owes it a Welcome) that serves itself an external commit adds the same leaf the member adds; the duplicate-leaf repair then removes the joiner's live leaf. Read `pending`/`active` from `getDeviceMemberships`; a status that cannot be read is a third answer that waits a cycle, never "not pending". Because guessing sends the invited population down the racing path exactly when it loses.
- **Held is not usable: an idempotence guard must ask `isGroupActive`, not "is the group in the local store".** The store stays true for a group this device was evicted from, so every re-admitting Welcome would be dropped as a redelivery. Forget the evicted state before the new Welcome installs; `null` (unreadable membership) keeps the idempotent path, because forgetting on an unreadable answer would spend a KeyPackage consumed at the original join.
- **A local group is a memory of having joined, never evidence of membership.** The leaver can never learn it was removed (the routing rows go at once, the MLS Remove is committed later and published to a group it is no longer routed to), so its belief is permanent. Ask the side that holds the fact (`memberDevices`), and forget before re-joining, because the join returns early on a group it already holds.
- **A group where the device is a member of the tree but unrouted is repaired by reading the tree, not the routing table.** A fresh-started device clears its routing rows while the tree stays full, so `getGroupMembers` says "not a member" of a leaf that is right there. Use `getGroupMemberIdentities`, compare the whole `userId:deviceId` (device ids are client-generated, so two users can share one), and treat an unreadable tree as a third answer ("fall through and say which fact was missing"), never as "no".
- **A device that was evicted must read it as a fact, not learn it as a refusal.** Type the refusal (`MlsError::Evicted`) on every path that reaches an evicted device (commit, send, frame still routed, same frame from a later epoch), before any generic error arm and before the epoch-gap fast-fail. Because a group keeps committing after it drops a member, "ahead of us" is the normal shape of every frame reaching a removed device. Enforced by: `frontend/mls-core/tests/eviction.rs`, `frontend/src/lib/utils/chat/eviction.test.ts`.
- **A notice that a later fact disproves is withdrawn by that fact, hung on the proof (the installed group) and not on state the posting path deletes.** "You were removed" is written by several evidences, and the author's own announcement drops the group state before recording, so a retraction gated on `holdsGroupState && !isGroupActive` is false exactly when it is owed. Enumerate which evidences can reach the retraction.

### Recovery loops must terminate

- **A recovery terminates on an answer, and "not a member" is one.** Enumerate the states a repair loop can be in, not the exits it has: `requestReAdd` handled absent, gone, tombstoned and success, but not "the group exists and we are not in it", so it chased a left group every minute for ever. `group-info/:id` 403s without a membership row; type that AT THE THROW, propagate it (no `.catch(() => null)` in a middle hop), and share one termination seam with the tombstone branch. A throttle is not a terminator. And a 503 must never read as "not a member", or a bad deploy retires live conversations.
- **A recovery's marker dies with the conversation it serves, and "no row" is not an `active` row.** Dropping a declined ask's row must also drop the persisted not-ready marker that `SYNC_WATCHDOG` enumerates (`purgeLocalConversationRecord`); otherwise the next pass recreates a placeholder and is refused an external join. Answer "no device row" from the account's seat on the groups list before any row is built or leaf published. Enforced by: `frontend/src/lib/composables/session/sessionWatchdogs.declinedAsk.test.ts`.
- **A row published before the fact that makes it legitimate will be judged by a concurrent reader on the missing fact.** `startNewConversation` must write `lifecycle: active` in a single write, after `createRemoteGroup` and `registerMember`; a field written once cannot lose a race. The watchdog reads the same map and would otherwise retire the new group on the creator's 403. Test both the DM and the group path.
- **A permanent failure must name what was lost.** An outbox entry dying with its group is either a receipt losing a race to a deletion or a message the user wrote never sent. Put the discriminator in the log line and on the metric (`entryKind`, `cause`), keep causes apart when they mean different things (`evicted` from a fact, `evicted-late` from a refused send), and let the classifier split on that boundary. Enforced by: `frontend/src/lib/utils/chat/outbox.test.ts`.

### Placeholders, maps and best-effort reports

- **A placeholder must be able to say it is one.** A push writes a conversation row before anything else can; labelling it with the sender is permanent because no Welcome ever overwrites it for a group the device is already in. Carry the group's name from the push, and carry the kind (DM or group) as its own key, omitted when unknown: `groupName` empty means three states (DM, unnamed group, unreadable), so one field is not one fact. For every provisional value, name the mechanism meant to replace it and check that it RUNS in the case that produced the value.
- **A map key is an id only while every writer keys by it, so audit the writers, not the readers.** Before calling a map heterogeneous, list its writers; pin with a test any writer whose key is computed (the Welcome's peer-match re-key). The conversation store keys every row by its `id`; `contactName` is only a misnamed parameter.
- **A best-effort function may not claim an outcome it did not verify.** Best-effort means do not throw, not do not speak. Report each half separately when halves fail independently (tree decides who may read, routing row decides who is shipped to), and emit the success line only when both succeeded. The server's kick endpoints (`kickStaleDevice`, `kickStaleUser`) log `[KICK] Reset ... to pending`.
- **One map answering two questions makes the cheap one wait on the expensive one.** "Is this a distribution group" needs the server's row; "whose roster is it" needs a community. Split the store, not the call sites.
- **A warning that names a cause is a claim about that cause.** An unclassified line is the visible end of something, not noise to filter.
- **A roster written only by the actors of a change has no row for whoever created the thing.** `DeviceGroupMembership` is written by the commit fan-out, and a group's creator sends no commit. For every derived set, ask which act writes it, then name the act it cannot see.
- **A join is not evidence of a gap.** The message store and the seen-frame ledger are keyed by user, not device.
- **An absent answer is not a negative answer.** `undefined` (server not asked, fetch threw) leaves behaviour exactly as it was; only a present, empty list means "this group would deliver you nothing". And say it was absent in the log, or "the roster agreed" and "nobody asked" look the same.

### Distribution groups and their carriers

- **A predicate that answers "what is this" is not evidence of "does it still exist".** `isDistributionGroup` holds for the session; the group can die inside it. Whenever a shortcut spares something, ask what else could ever collect it.
- **Forgetting a thing must forget what classified it.** An entry left in `knownDistributionGroups` keeps answering "seed carrier" after the state is gone, and the sweep spares it for ever. One helper drops the pair; every site that drops a group uses it.
- **A check gated on a second copy of the fact is skipped exactly where it is needed.** The scope-to-group registration and the held tree are two records of one membership. Take both sides of the comparison from the answer that names the thing (`ref.groupId`) and repair through the same name.

### Addressing and compatibility

- **A permission check where the action is offered is not a check.** Where the server cannot read content, the receiver enforces it, against the identity MLS authenticated.
- **An answer broadcast to a group must name the one it answers, at the device (`digestIdentity`), never the user.** Every member reads it; data is for everyone, the answer is for the addressee.
- **A legacy frame with no addressee resolves towards the marker staying up.** An extra diff is free; a marker wrongly cleared is permanent.
- **Do not narrow an MLS application message with `recipients`, except a Graine seed answer and a history answer.** Every non-recipient skips the sender's generation and `sender_ratchet_config()` is (2000, 2000), so only a bounded run of consecutive addressed frames is affordable. On a conversation the server addresses only a transport frame to a device that declared it refuses anything addressed but a solicited, bounded `history_bundle`; everything else goes in the payload.
- **A timer that compensates for two transports being unordered is a guess; make the frame say which case it is** (`withDigest`). What is left is a bound, and reaching a legitimate bound is not a tuning question.
- **Every compatibility shim goes in `legacy-compatibility.md` with the condition that retires it.** The gate is `minClientVersion` raised past it, never "the release is out".
- **MLS membership says who can decrypt; `DeviceGroupMembership` says who is actually sent to.** Never substitute one for the other.

## See also

- [chat](frontend/modules/chat.md), [chat-group-lifecycle](frontend/modules/chat-group-lifecycle.md), [mobile](frontend/mobile.md)
- [mls-protocol](protocols/mls-protocol.md#who-admits-a-new-person-2026-10-23), [history-answer-addressing](protocols/history-answer-addressing.md)
- [channel-encryption](protocols/channel-encryption.md#the-asymmetry-has-a-third-half-coming-back---fixed-2026-08-21-wp-regrant-1), [legacy-compatibility](legacy-compatibility.md)
