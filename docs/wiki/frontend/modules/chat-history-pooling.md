# Pooling conversation history between a user's devices

Purpose: how a device finds out that its stored history differs from a peer's and repairs it,
with no user gesture: the ask, the diff, the bundle that answers it, and what stops the device
asking forever. This page is the client-side view; the protocol, its decisions and its
proofs live in [history-reconciliation](../../protocols/history-reconciliation.md) and
[history-answer-addressing](../../protocols/history-answer-addressing.md) and are not repeated.

## What this is / where the code is

Client-side history pooling: a device compares its history with one elected peer and repairs the difference, silently. Code: `frontend/src/lib/utils/chat/history*.ts` (ask, digest, state key), `mls-client/messagePipeline/systemMessageHandler.ts` (receiving), `mls-client/initializeConnection.ts` (connection sweep). Full map below.

## Where it lives

| Concern | File (under `frontend/src/lib/`) |
|---|---|
| When to ask, coalescing, deferral, peer wait, coverage and cannot-repair walks | `utils/chat/historyReconcile.ts` |
| Probe rendezvous (asker's probe meets the elected responder's request) | `utils/chat/historyDigestRendezvous.ts` |
| Digest arithmetic (ids mode, range mode, diff) | `utils/chat/historyManifest.ts`, `utils/hash32.ts` |
| State key (the cheap first comparison) | `utils/chat/historyStateKey.ts` |
| Responder side: diff answer, bundle send, `to` addressing | `utils/chat/groupActions.ts`, `utils/chat/historyDiffAnswer.ts`, `utils/chat/actions.ts` |
| Receiving a bundle, probe, pull, coverage | `mls-client/messagePipeline/systemMessageHandler.ts` |
| Connection sweep and audit | `mls-client/initializeConnection.ts` |
| Live-loss and replay-loss triggers | `mls-client/messagePipeline/setupMessageHandler.ts`, `utils/chat/history.ts` |
| Session wiring (probe sender, peer wait, welcome edge) | `composables/session/sessionAuth.ts` |
| Replay-side filter | `utils/chat/historySystemEvents.ts` |
| System-row derivation | `utils/chat/messageOrder.ts`, `composables/useMessaging.svelte.ts` |

## How it works today

**Scope.** Direct messages and groups only. A distribution group (a channel) is skipped
(`reconcileGroupOutcome` returns `skipped` for `isDistributionGroup`), because channel rows are
re-fetched from the server at every load and pooling would fight that refresh.

**The exchange.** Every leg is an MLS application message inside the group, so the server learns
nothing about what a device holds.

1. The asker sends `sendHistoryRequest` over HTTP; the server elects ONE online member (random on
   purpose, so retries rotate past a frozen phone) or answers `no_peer_online`.
2. Only once a responder is elected, the asker sends a **probe** inside MLS. Three kinds ride the
   same rendezvous: `history_state` (a 64-bit state key over the asker's window), `history_digest`
   (the manifest, sent only after two keys differed) and `history_range` (scrollback below the
   window, see [history-reconciliation](../../protocols/history-reconciliation.md)).
3. The responder compares and answers with a `history_bundle` for what the asker lacks, and sends
   `history_pull {to, ids | prefixes+depth, since}` for what it lacks itself. A pull is answered by
   a bundle and a bundle asks for nothing, so the exchange cannot re-enter itself.
4. Equal state keys send nothing at all; the common case costs one small frame.

The requester states what it wants and the responder diffs, so the responder's reply already
carries data instead of asking for it. This direction is deliberate.

**The window is stated by the asker.** `since` rides on every probe kind and on the pull, and the
answer is clipped to it (in `sendHistoryBundleForIds` alone). The digest is NOT clipped, because it
says what a device HAS, not what it wants. Each leg states its own window.

**The digest.** Below `DIGEST_ID_MODE_MAX` (1000) messages it is the sorted id list (`ids`); above
it, `range`: the id space is cut into `16^depth` slices, each with a count and a SHA-256 truncated
to 64 bits (`hashIdList`). Depth comes from the store size (`rangeDepthFor`, about 64 messages a
slice, `MAX_RANGE_DEPTH` 3, so at most 4 096 slices). Past the cap slices get fatter; the
exchange stays one round trip. A pull carries at most `MAX_IDS_PER_PULL` (500) ids.

**What a device compares is identities, never counts.** Two devices that each lost a different
message agree on the total. The sorted ids (small stores) or the per-slice count plus content hash
(large stores) catch "same count, different messages".

**Reading a bundle.** A `history_bundle` carries `to`, the requester's `digestIdentity(userId,
deviceId)`, set by `bundleFrame` on every send path.

- An ADDRESSED bundle (delivered to one device) is believed only as the answer to an ask this
  device made: it must name that ask, may carry only messages inside what the ask wanted, and may
  only add them. Answers to a keyed ask are sealed to the ask's key and opened with the secret kept
  beside the ask. The whole rule set is in
  [history-answer-addressing](../../protocols/history-answer-addressing.md).
- A BROADCAST bundle (no `to`, or a peer or server that cannot address) is ingested by everyone and
  answers nothing: the merge dedupes by id, so over-delivery costs bandwidth only. The invite push
  and old clients send these.
- A tombstone wins over a body on merge, so a peer that missed a deletion cannot undo it. Imports
  are non-destructive (`INSERT OR IGNORE` / IDB `add`).

**System rows.** A bundle row carries no `isSystem` flag, because `isSystem` and `senderId === 'system'` are the same fact.

- `isSystemSender` (`messageOrder.ts`) is the one place that derives it.
- The bundle merge derives it in both writers (`addMessageToChat`, `batchAddMessages` in `useMessaging.svelte.ts`); the replay does it in `history.ts`. It widens the writer's flag, never replaces it.
- The flag also gates the unread badge, the arrival tone and the OS notification, so a restored notice must not ring a phone.
- `StoredMessage` has no `isSystem` column; it is derived on every read, so nothing is owed to rows already shown.

## When a device compares, and what stops a repeat ask

There is no periodic comparison and no durable "this group is broken" marker. A device asks on
state EDGES:

| Trigger | Where |
|---|---|
| A connection that needs a sweep, or a group owing the one-shot audit | `initializeConnection.ts` -> `reconcileAllGroups` |
| A frame proved lost during a replay | `history.ts` -> `escalateReconciliation` |
| A frame proved lost live | `setupMessageHandler.ts` -> `raiseReconcile` |
| A fresh Welcome that installed a group | `sessionAuth.ts` (`onWelcomeProcessed`) -> `reconcileGroup` |
| A re-add recovery completing | `recovery.ts` -> `reconcileGroup` |
| A member of a waiting group coming back online | `waitForAMember` (see below) |
| The probe sender being installed at session start | `retryDeferredReconciliations` |
| An answer saying "my history starts later than you asked" | `noteCoverageShortfall` |

**A connection is not an unconditional sweep.** `connectionSweepDecision` sweeps every group only when the server could have dropped something for this device:

- no record of an earlier connection (new or restored store);
- a record written against another message-store incarnation;
- a clock that moved back;
- an absence longer than `SERVER_RETENTION_MS` (90 days; it must never exceed the server's `RETENTION_WINDOW_MS`).

Otherwise the connection only audits the groups that owe `HISTORY_AUDIT_GENERATION` (a per-group one-shot; bumping it re-runs once on the whole fleet).

- A sweep cut short (app backgrounded, link down) is recorded as open; the next sweep asks only the groups it had not reached.
- A group unreachable `OPEN_SWEEP_UNREACHABLE_ATTEMPTS` (3) passes in a row stops holding the sweep open.
- Nothing here is a timer: the connection record answers "could I have missed something", never "is my store whole".

**What stops asking twice.**

- `PROBE_COALESCE_MS` (30 s, in memory) collapses a burst of identical triggers into one ask. It
  schedules nothing; it only decides whether the next edge is a duplicate, and it re-opens at once
  if the election went out but the probe did not (the responder would wait for a key that never
  comes).
- `raiseReconcile` absorbs every unreadable-frame trigger that arrives while the first is still
  being evaluated, so a replay failing on forty frames of one group evaluates once and logs one
  line.
- The mailbox barrier: no ask leaves, and no answer is composed, while this device still has
  inbound frames to apply (`waitForMessageQueueIdle` in `reconcileGroupOutcome`;
  `answerAfterMailboxDrained` on the responder, which defers rather than awaits because every
  responder leg runs inside the drain).
- The asker asks BEFORE it describes itself: the election goes out first and the probe only once a
  responder is elected, because a probe is an MLS frame every member decrypts. `historyReconcile.test.ts`
  pins the order.
- The responder WAITS for the probe, bounded by `DIGEST_TTL_MS` (60 s). Reaching the bound means
  the MLS frame never arrived; a responder told nothing answers nothing. A stored probe is consumed
  on take, so a later ask compares against a fresh snapshot.
- State is dropped per conversation by `forgetGroupReconciliation` (leave, purge, orphan) and
  wholesale by `resetHistoryReconciliation` at logout.

**Termination is a proof, not a budget.** Each exchange strictly reduces the difference between the
two stores, so the sequence converges on matching state keys, and matching keys send nothing. Two
walks need their own proof, both elect again while excluding members that cannot help:

- `history_coverage {from, to, since, coveredFrom}` is sent only when the responder's own history
  begins later than the `since` asked (a phone keeping five years asking a browser keeping ninety
  days). The asker excludes that member and re-elects, and stops when the server reports
  `no_peer_online` with a positive `excludedOnline`: every reachable member has answered.
- `history_cannot_repair {from, to, since}` answers an asker whose probe carried `incomplete: true`
  (it holds frames it cannot read) when the responder holds nothing the asker lacks. The asker
  excludes that member until a repair lands (`noteRepairLanded`: a bundle that added messages).
  A newly lost frame makes those members eligible again (`reopenWalkOnNewLoss`).

An unreadable frame from a replay may escalate (`escalateReconciliation`) because that device knows
its store is incomplete without asking anyone; every other trigger treats silence as agreement.

## What happens when nobody is online

The election answers `no_peer_online`; nothing is sent. The group is noted as deferred
(`no-peer-online`) and `waitForAMember` arms a presence wait on THAT group's own tree (the other
users through `whenAnyComesOnline`, this account's other devices through their live frames,
`noteOwnDeviceLive`). Retrying every group on a global presence edge only re-ran elections the
server could answer `no_peer_online` again for. Nothing retries on a schedule: the next relevant
edge is the retry.

Deferral rules:

- It is written ONLY on an explicit `noPeerOnline` from the server. An election that never left the device (offline, DNS, a 502) writes nothing and counts as `unreachable`, because none of those is an answer about anybody else.
- `sendHistoryRequest` returns the parsed body or `null`; `null` means "no answer", never "no".
- The other deferral is `no-probe-sender`: the session installs the sender after inbound frames already drain, so `retryDeferredReconciliations` retries those groups right after installation.
- A group this device no longer holds is dropped from the deferred set instead of re-elected.

## Rules in force

- **Never address a history frame through the `recipients` field of `POST /send`**, because MLS
  re-encrypts per recipient set and narrowing an application message burns the sender ratchet budget
  (`sender_ratchet_config()` is `(2000, 2000)`, mirrored in `mls-client/sendRatchetLedger.ts`) into a
  generation gap the others cannot close. `to` is addressing, not secrecy, and must never be read as
  secrecy. Owner: `bundleFrame` and `addressedHistoryAnswer`.
- **Never let the answerer recompute `since`**, because the window slides and two devices deriving it
  a second apart disagree by whatever was sent between. The clip lives in `sendHistoryBundleForIds`
  alone, on the answer and never on the comparison.
- **Never slice the digest by timestamp**, because two devices disagree on a message's timestamp
  (sender clock vs server), so a month boundary puts it on different sides and the diff never
  empties. The unit is a slice of the id space, identical on every device. Owner: `historyRangeOf`;
  test: `historyManifest.test.ts` (skewed timestamps give a byte-identical digest).
- **Never use the partition hash as the content hash.** `historyRangeOf` (`mixedHash32`: FNV-1a plus
  the MurmurHash3 finaliser, synchronous) only picks a slice, so a collision costs bandwidth;
  `hashIdList` (SHA-256, 64 bits kept) decides "identical", so a collision would lose messages.
  Without the finaliser, 64 ids differing in a trailing counter landed in 5 of 16 slices. The
  constants are frozen because they are part of the protocol.
- **Never sort ids with `localeCompare`**, because the sort feeds the hash and a locale-dependent
  order makes every slice disagree between devices (`compareIds`, code-unit order).
- **The depth travels on the wire and the reader re-slices at the SENDER's depth**, because two
  stores have different sizes and a reader using its own depth compares different regions. The pull
  carries it too.
- **A differing slice is requested in BOTH directions**, because a fingerprint proves the slice
  differs, never which side is short; the receiver already dedupes by id.
- **Prefer a bigger slice over a second round trip past the depth cap**, because recursive
  refinement would put multi-round-trip state back into the one mechanism.
- **A failed store read is not an empty store.** `readHistoryEntries` returns `null` on error and
  the responder then says nothing, because an empty store is a fact worth telling a peer and a
  failed read is a claim it is not entitled to make. A responder holding nothing of a SUBSET it was
  asked about also stays silent.
- **Never trust a claimed `from`.** `probeSender` cross-checks the user half of `from` against the
  authenticated MLS sender for every probe and pull; the device half is unverifiable and harmless (a
  member can only misreport one of its own devices). An unusable `from` is dropped, never answered.
- **A pull names its target device**, because every leg is a group broadcast and a user's other
  devices must not answer a pull addressed to the first; non-targets ignore it.
- **An ask without a `requestId`, a window, or a key is malformed and answered with nothing**
  (`historyAskId`, `historyAskKey`, `parseHistorySince`), because an answer to it could not be
  accepted by the asker.
- **The replay ignores `history_digest` and `history_pull`** (`REPLAY_IGNORED_EVENTS`), because they
  are transient negotiation meaningless when re-read days later; the explicit set means a new branch
  must be a decision. Tests: `historySystemEvents.test.ts`.
- **Never reintroduce a durable "awaiting history" marker or a periodic sweep**, because the marker
  answered "is this group short" when the question was "have I already asked", survived the outage
  that wrote it, and could never discharge on a two-device DM whose stores were equal. Idempotence
  comes from the 30 s in-memory note and the edge list above. Test:
  `setupMessageHandler.lostFrame.test.ts` (a standing state must not suppress the live-loss ask).
- **A piece of durable state is evidence only for the question it was written for**: the connection
  and audit records answer "when did I last ask", never "is this store whole", so each is keyed by
  the message-store incarnation and a record from another store is no record
  ([local-store-rebuild](../local-store-rebuild.md)).
- **A pass that outlives its connection is stopped on a fact** (`stopReason`: the app left the
  screen, or the server is unreachable), never on a clock; a group not asked stays owed and
  `noteGroupsAudited` records only groups a probe actually left for.
- **A system notice never counts as conversation activity**, but a call record does
  (`isNoticeRow`, `advanceLastMessageAt`, `conversationRecency`); the ordering side is in
  [chat-conversation-list](chat-conversation-list.md). Test: `useMessaging.noticeRecency.svelte.test.ts`.
- **`checkPresenceNow` coalesces concurrent callers onto the running request** rather than turning
  them away, so awaiting it still means "presence is fresh" (`presenceStore.ts`).

## How to verify

- `bunx vitest run <file>` in `frontend/` for: `historyManifest.test.ts` (digest, skewed timestamps, same count
  different ids), `historyReconcile.test.ts` (triggers, coalescing, the ask-before-probe order,
  deferral), `historyDigestRendezvous.test.ts`, `systemMessageHandler.coverage.test.ts`,
  `systemMessageHandler.cannotRepair.test.ts`, `systemMessageHandler.askId.test.ts`,
  `setupMessageHandler.lostFrame.test.ts`, `useMessaging.systemSender.svelte.test.ts`,
  `history.systemRow.test.ts`.
- Log tags: `[HISTORY_RECONCILE]` (one pass line: `reconciliation pass complete` or `stopped`, with
  groups asked, coalesced, with no member online), `[HISTORY_STATE]`, `[HISTORY_DIGEST]`,
  `[HISTORY_PULL]`, `[HISTORY_COVERAGE]`, `[HISTORY_BUNDLE]`, `[HISTORY_ADDRESSED]` (a refusal names its
  cause). Refusals log at error; a late extra answer or a page-restart loss is named at debug or
  info, never error.
- A healthy conversation after a reconnect shows `no sweep - away N d, inside what the server keeps`
  and then silence: matching state keys send nothing.

## See also

- [history-reconciliation](../../protocols/history-reconciliation.md) and
  [history-answer-addressing](../../protocols/history-answer-addressing.md): the specification
- [chat-inbound-pipeline](chat-inbound-pipeline.md): the drain the barrier waits for
- [chat-rows-before-ratchet](chat-rows-before-ratchet.md): why an unreadable frame is acked
- [chat-group-lifecycle](chat-group-lifecycle.md): welcome_request, exits, orphan purge
- [chat-read-state](chat-read-state.md): read points restated by a bundle
- [chat-conversation-list](chat-conversation-list.md) and [chat](chat.md)
