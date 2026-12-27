# Calls: the group call key follows the epoch

Part of the [calls module](calls.md); the per-sender keys it rolls are in [the group mesh](calls-group-mesh.md#one-key-per-sender).

## The call key follows the group's epoch (2026-12-10)

Group call keys are the MLS exporter at ONE epoch (`mls-webrtc-media-group-v1`, context `<callId>|<user>`). Derived once at setup, they
left two holes: a member admitted at E+1 cannot derive the epoch-E keys (it joined and heard nothing), and a member REMOVED during the
call kept the key the call went on sealing under (a forward-secrecy gap). Now every participant derives again at each epoch move, same
label and context, entirely in the WASM/MLS layer (`exportSecret`); no key leaves the device and only `keyFingerprint` reaches a log.
1:1 calls are out of scope (they keep the `v2` label, per-direction keys, no key id).

- **The key id is in the frame.** `callKeyId(epoch)` is the low 16 bits of the epoch, written in the FIRST TWO BYTES OF THE 12-BYTE IV
  (`utils/callFrameAad.ts`, `writeKeyId`/`readKeyId`), leaving 80 random bits. AES-GCM authenticates the IV, so a flipped id opens
  nothing; length and layout are unchanged. A receiver picks the generation by the id and NEVER by trial decryption.
- **The trigger** (`utils/callKeyRollover.ts`, started by `CallService.startKeyEpochWatch`) ARMS `whenGroupFrameApplied`, THEN runs the
  roll's ONE-EXPORT probe on EVERY wake, never a read of `getEpoch` (a JS cache that can lag native state on Tauri: gating on it missed
  a removal the native group had processed). The export's own epoch decides, in BOTH directions (a lagging cache never HIDES a move the
  export proves, a disagreeing one never forces a roll the export denies): exactly one rollover per epoch moved, none for a plain
  message (one export). Keys at the epoch the worker already holds mean nothing is derived or posted. Said once per distinct
  `getEpoch` reading, WARN only for a real defect (no entry, i.e. 0, or a reading ABOVE the proven epoch); below the held epoch is an
  ordinary refresh in flight, debug. Never a memo of the cache's answer.
  **The epoch is PROVED, not inferred** (review of #4741): `exportSecretAtEpoch` returns `{secret, epoch}` from ONE group state (one
  WASM call, one Tauri command under one manager lock), the key id derives from THAT epoch, a set is retried only when its exports
  OBSERVABLY disagree (`deriveGroupCallKeysAt`, `deriveSenderKeyAt` read the epoch before and after their exports). The roster is read
  before and after the derivation (`deriveGroupCallKeysForRoster`) and the set is derived again if it changed.
- **A proven move withdraws the send key BEFORE the derivation**: the page posts `holdSend` (and raises `sendHeld`) as soon as the
  probe proves the move, so no frame is sealed under the old key while the N+1 set is derived; `rollGroupKeys` installs the new send
  key and releases the hold; an early return leaves `sendHeld` raised, so the next wake's same-epoch roll restores sending. This hold
  is no failure: no ERROR, no toast.
- **A failed roll never leaves sealing under a stale key.** The watch keeps looping; a failed roll is reported (`onRollFailed`),
  `CallService.holdSending` posts `holdSend` (the worker drops its send key and every outgoing frame, receive keys kept), logs ERROR,
  toasts once and rejects the legs waiting on `rollWaits`. The next wake retries (one attempt per wake, so a repeating refusal never
  spins; said at ERROR ONCE per distinct cause with the later count said when a roll lands or the call ends). A roll and its answer carry
  a `rollId`, so another command's `keyError` is never read as this roll's. A same-epoch set restoring a withdrawn send key reinstalls
  ONLY the send key (same id, no `previous` faked, no peer reported as never switched); `holdSend` keeps the send DIGEST and a same-id
  restore carrying another key is refused (`keyError`, ERROR). A worker re-keyed while held gets `holdSend` queued right behind
  `setGroupKeys`. A quiet group has no further event to retry on: after a failed roll it FAILS CLOSED (muted, with the toast), never
  open; a tap-to-retry on the toast is not built.
- **Wake sources** (`whenGroupMayHaveMoved`): a frame applied, a drain (skipped when already drained) and a catch-up pass, the things
  `callGroupCurrent.ts` races.
- **The switch is one worker command**, `rollGroupKeys {keyId, send, receive[]}`, applied in post order: the sender seals under the new
  key from that command on (key and id read together before the first await, so a frame never mixes generations). The whole set is
  imported before any is applied, all or nothing; a roll to the key id already current is refused with `keyError`.
- **The overlap ends by an event, no timer.** Per sender the worker holds the current key and at most one previous. The FIRST frame of
  that sender opening under its current key retires the previous (`previousKeyRetired`); a straggler under the retired id is counted
  (`lateRetired`) and dropped; a peer that never switched (a second roll while its previous was held) is logged `peerNeverSwitched` and
  counted apart (`neverSwitched`). Were it wrong: a sender that never switches keeps being heard under the previous key, one whose first
  new frame is lost keeps the previous key a frame longer. An unknown id is refused loudly (`unknownKeyId`, ids only, WARN); a peer whose
  frames only ever carry unknown ids surfaces as `undecryptable` after the usual threshold.
- **The EPOCH is the discriminator, an ASSUMPTION, [open](../../open-questions.md#is-the-mls-epoch-a-complete-discriminator-for-a-calls-media-key).**
  A same-epoch-different-secret state was never shown reachable (an external rejoin or re-add Welcome is a NEW commit, so a new epoch
  and key id; the 16-bit id wraps only after 65 536 epochs inside one call). NOT proven: a device that merged a commit the server never
  stored could rejoin at the same epoch NUMBER with another secret. Comparing secret bytes and replacing in place under the same id was
  tried and REVERTED: it defeats the worker's stale-receive-key guard (a late `ensureReceiveKey` exported under the old secret would be
  accepted under the SAME id and overwrite the peer's current key, never rolled again); under distinct ids that late key is the typed
  `staleKeyId`.
- **A failed export is typed at the throw, from a fact, and a removal is read from the conversation row first** (`whyLeftGroup`, never
  the error message), in this order: (1) the row is retired as removed (`isConversationRemoved`), WHATEVER the MLS state (a retirement
  on a server refusal, an outbound refusal, discovery's `markRemoved` or a self-leave is the removal even while the state is still
  held); (2) `isGroupActive` false; (3) a throwing read with the row NOT retired is a repair in flight (fork recovery, a re-admission
  awaiting its Welcome): `CallKeyExportError`, sending withdrawn, rejoined by the next group event. Two wakes cover what the other
  cannot (both start at `setupGroupEncryption`, BEFORE the first roll, stop at cleanup): `conversationRetiredEvents.ts` (only a WAKE: the
  call re-reads the row, never trusts the announcement) and the group follower `removed` (`groupFollowers.ts`: the purge paths delete the
  row and write no `removed`; decisive by itself). A missing row alone stays non-decisive (a distribution group, a cold start). A row
  retired BEFORE the setup began wakes nothing, so the setup reads the row once. A removal ends the call locally (`leaveRemovedCall`:
  ERROR, toast `call_group_membership_lost`, no hangup notice, no call record written into the conversation the device left; nothing for
  a call already showing its ended summary; the toast reads slightly off for a self-leave). Anything else is `CallKeyExportError`:
  sending stays withdrawn (fail-closed), the ERROR line names `clearedBy` = the next group event, never a clock; a repair drop is
  rejoined (`noteGroupCommitSettled` or the Welcome frame wakes the watch).
- **A stale receive key is typed, not a failure**: `addReceiveKey` for a key id other than the current one is answered `staleKeyId`
  (never a prose `keyError`); the leg joins `rollWaits`, derives again after the roll, and the stale key is never stored (the page
  records a late key in `keys.receive` only once the worker answered `peerKeyReady`). `addReceiveKey` works during a send hold.
- **The one remaining window** is commit-delivery skew: a sender that already processed the commit seals under E+1 before a receiver has,
  and the receiver refuses those frames as an unknown id until its own rollover installs the key. Bounded by the commit's delivery, not
  a clock; nothing is retried.
- **A member admitted at E+1** is keyed at E+1 on its first derivation (after its Welcome) with the same key as the others
  (`callKeys.test.ts`); a late participant keyed across a rollover waits on the next one (`rollWaits`). **Forward secrecy**: a removed
  member is absent from the new set, the worker drops its keys at the roll, no new frame is sealed under a key it holds.
- **Compatibility: v1.10.0 and alpha.2 builds are REFUSED, not shimmed** (random 12-byte IV and one fixed key cannot share a call with
  this wire). `GROUP_CALL_VERSION` is 2 (mesh with epoch-keyed media), the server's `GROUP_CALL_MESH_VERSION` is 2: a version-1 build is
  refused a room token and never rung (`GROUP_CALL_CLIENT_TOO_OLD`); the SFU version moved from 2 to 3 (0 none, 2 mesh, 3 SFU; 1
  retired).
- **Deploy order gate (the switch `group_calls_mode` is removed since 2026-12-27; production held `mesh` from 2026-12-14)**: the mesh
  opens ONLY on a server carrying mesh version 2, and now that group calls have no switch, THAT SERVER IS THE GATE: a new estate
  must run it before any client of this wire reaches it. A version-2 client meeting an OLD server is read there as SFU version 2:
  with `call_relay` set it would be signed a relay token and fail loudly with `RoomTokenModeUnsupportedError`. The fleet's
  declared versions are countable at any time: `SELECT "groupCallVersion", count(*) FROM push_token GROUP BY 1;` (a `1` is a retired
  build, refused a room token).
- **Pinned by** `encryption.worker.test.ts` (roll switches the sender id, old and new open, unknown id refused, retire on first current
  frame, removed peer dropped, flipped id refused), `callKeyRollover.test.ts` (one roll per epoch move), `callKeys.test.ts`.

## A call is not sealed behind its own membership commit (2026-12-10)

A call dialled by the same client that is adding a member could seal its invite at the epoch BEFORE the add, where the invitee is not a
member: `epochSendBarrier` orders a send against a commit only once the commit holds the MLS mutex, and an invitation spends seconds
before that (device reads, KeyPackages, premise checks) (`CallService.p2p.test.ts` shows it). The reproduced "re-added member does not
ring" (8 of 16 runs) was mostly dialled by the PEER, the member-admitted-during-a-call case ([the call can be joined from the
conversation](calls-group-rings-and-rooms.md)), which this does NOT fix.

- **The dialog does not lie about the state**: the invitee is shown joining (`pendingInvites`, `joiningRows`) until the invitation ends.
- **An ordering, not a delay.** `utils/chat/ownMembershipCommit.ts`: the invitation gesture (`processBulkAddition`, lowered once the
  Welcomes are delivered and in a `finally`; and a follower tab's delegated invite) raises a per-group hold; `CallService.startCall`
  awaits it BEFORE the server initiate, so the ring and the invite both see the new roster and epoch. A hangup during the wait abandons
  the setup (`assertSetupLive`); a decline or an ordinary message never waits. No key material, nothing inside `BaseMlsService`.
- **An add whose outcome is unknown** (`CommitOutcomeUnknownError`) lowers the hold when the gesture returns; the group then takes no
  send until the kept commit is resolved (the unresolved-commit gate of `runCommitTransaction`), which a call signal meets like any
  send. Not separately tested.
- **Still open**: a REMOVE is not held (a call during this client's own Remove seals at the old epoch, harmless for the removed member);
  a dialler genuinely behind the commit; a dial from another tab than the one holding the invitation; a FOLLOWER tab's wait is as long
  as the leader's answer, unbounded while the leader sits at the PIN gate (the hangup still works).
