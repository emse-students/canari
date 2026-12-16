## P2 - MLS joins, Welcomes and the add lock

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - A foreground Add stores its Welcome in the same transaction as its commit

**Wrong:** a foreground Add (`addMember`, `replaceMember`, `addMembersBulk`) stores its Welcome by a second call (`sendWelcome`) after the commit is accepted. For that round trip the admitted `pending` seat has no Welcome queued and reads as a genuine lost one (`admit_redundant` lets it through,
[no-holder availability](../protocols/mls-availability-no-holder.md#2-who-answers-a-further-devices-ask)). A stale stored ask drained to a member in that round trip and answered with `replaceMember` replaces the leaf the first Add just wrote. The background Add (`POST mls/push/send-welcome-and-commit`) has no window: its Welcome is written in the advance's own transaction. The pending sweep (`processPendingInvitations`) is safe (epoch mismatch, then `alreadyALeaf`); only `handleWelcomeRequest` is exposed.

**Build** (still true on main: `foregroundCommitBody` in `messaging.controller.ts` strips `welcome`):

- The WASM stage (`stageAddMembers`, `stageReplaceDevice`) returns the post-commit ratchet tree beside the commit, Welcome and GroupInfo (today `exportTree` runs after the merge, `BaseMlsService.ts`). Opus-reviewed engine change.
- The foreground route takes one Welcome, as the background route does; a bulk Add's single Welcome for several devices stays two calls unless given a shape per target.
- `findQueuedWelcome` matches on payload alone: a later `sendWelcome` (older build, owed-Welcome resend) must find the inline row and get the same answer, and an inline row must never lack the tree a later copy carries.
- No migration (lead, 2026-12-02): closed by ordering, not a new seat column.

**Check:** a spec where a stored ask is answered between the commit and the Welcome and the gate refuses the replace.

### P2 - A cut holder's add lock ends only by its TTL, and a refused waiter sleeps to it (design after the stable, OFF-3, 2026-10-25)

**Wrong:** a CUT holder cannot release the add lock (`ADD_LOCK_TTL_SEC = 30`, `apps/chat-delivery-service/src/utils/add-lock.ts`, `SET NX EX`; its owed release goes only before its own next acquire, `addLockMarkers.ts`), so the lock ends by the TTL alone. The waiter (`wakeAtAddLockExpiry`, `BaseMlsService.ts`) re-plans at the server `PTTL` (bounded by `ADD_LOCK_WAIT_BOUND_MS`, `mlsDeliveryApi.ts`) and sleeps to about 30 s even if the holder released after 2 s. Measured OFF-3 on dev: lock taken and holder cut at t0, key gone at t0+30 s, next member took it at t0+45 s. The commit lock (`mls:commitlock`, 5 s) is a crash backstop only.

**Build:** a release (explicit, or by the gateway when the holder's socket closes) PUBLISHES an event to waiters, who re-plan on it; the `PTTL` wake stays as the dead-holder backstop. The design must keep the H1 hazard fenced (a socket blip mid-Add must not free the lock under a commit in flight; the fence is the commit path's epoch check, `epoch_mismatch` / `concurrent_commit`) and show it covers every race of a socket-close release with an in-flight Add, the Welcome loop after the accept included. Needs an Opus design and security review.

### P2 - a device that accuses frames falsely walks the whole online membership at every cold start (#3762)

**Wrong (conditional):** since #3762 an ask raised by a frame the device cannot read carries `incomplete: true`; every member holding nothing the asker lacks answers `history_cannot_repair` and the asker elects the next, until `no_peer_online`
([the fix](../protocols/history-reconciliation.md#the-fix-the-walk-advances-on-an-answer-built-2026-11-17)). A device that accuses frames it has already read (the TAB-3b shape, [its entry](../device-readings-1-10-1-web-b3.md)) makes EVERY member agree, so the walk costs about 2·N_online·M decrypts per cold start instead of about M (a 100-device salon: about 20 000 vs 100).

**State:** 17 hard-killed cold starts on builds carrying #3762 (dev, `1.7.0-alpha.9` and `alpha.11`, M = 38) raised 0 false accusations, so the cost is theoretical on the bench. **What reopens it:** one `frame never read here and unreadable for good` line on a revived seat (`BaseMlsService.ts`, the KILL rows assert it).

**Build, if reopened** (a walk cap or a timer is NOT an answer: it would stop a really incomplete device too): (1) make the ratchet advance and its seen-mark one atomic write, the source fix, [TAB-3b](../device-readings-1-10-1-web-b3.md); (2) record a finished walk durably against the accused fingerprints and the roster that answered (shape of [WP-HOLD-NOTHING](../protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18)); (3) prefer the frame sender in the election; (4) address `history_state` / `history_cannot_repair` instead of broadcasting.

### P2 - A forked holder's republished base can send honest members to rung 2 (review of #2269, 2026-10-24, not built)

**Wrong:** commits no person asks for (leaf refresh, revoked-leaf removal) are staged only on the published branch (`assertOnPublishedBranch`, `publishedBranch.ts`), and `diverged` (same epoch, other group context) is read as a FORK of THIS device: the group goes to rung 2 (forget + re-Welcome). That trusts the base. The holder republish (`putGroupInfo`, `republishStaleBase`, `staleBase.ts`) checks only that the epoch RISES, not that the GroupInfo is on the commit log's branch. If the published base is stale and a device forked at epoch E republishes ITS GroupInfo for E, every honest member at E reads `diverged`, forgets the group, while the forked device matches the base and keeps going. Widened 2026-10-27: key groups too (the departed-member removal of a roster diff, #2580, base read from social-service).

**Owed, in order:** the count of `[FORK]` lines per group on production (more than one member per group at one epoch accuses the base, not the members; key groups included); then either the server checks a republished base against the commit log's confirmed transcript hash for that epoch, or `diverged` reads as `unproven` (nothing staged, nothing escalated) unless the gate minted the base. Unchanged in code on main.

### P2 - before D1 opens: a further device's self-join and a member's Add of it are not exclusive on the server

Precondition of lifting `FURTHER_DEVICE_SELF_JOIN_OPEN` (still `false`, `device-seat.ts`;
[the gate](../protocols/mls-availability-no-holder.md#the-gate-d1-waits-for-d2-and-d3-on-every-member-client)). Not reachable while the door is shut.

**Wrong:** when a `welcome_request` with `selfJoinIfNobody` is answered `no_peer_online`, the server withdraws the stored ask (`withdrawStoredWelcomeRequest`, `messaging.service.ts`) but leaves the device's `pending` row in `dm_device_group_memberships`, which `GET mls/invitations/pending` keeps serving. A member connecting in that window builds an Add while the device builds its own external commit on the same epoch; the strict epoch gate takes one and the loser rebuilds (`mls-core/tests/further_device_door.rs`). It converges, but a race that heals is a defect.

**Build**, one of: a durable state on the row set when the ask is answered `no_peer_online` with the door open (a third `status` value or a column, so a migration), left out of `getPendingInvitations`, cleared by the accepted external commit or the next plain ask; or the commit gate refuses an Add whose target is in that state.

**Check:** both orders over the real gate: self-join answered first, then a member's pending read (nothing served) and its Add (refused or never built); and a member's Add accepted first, then the device's join (`welcome_owed` served with the base, never built).

### P3 - A commit that has its answer waits for a history bundle applied under its loan (DEV-6, `1.4.1-alpha.6`, 2026-10-26)

**Wrong:** a commit that holds the MLS mutex LENDS it to the drain across its network round trip (`lendMlsLockWhile`, `mlsPerGroupScheduler.ts`). When the borrower is a `history_bundle` system event (store, authorship check, encrypted checkpoint: longer than the commit's round trip), the commit's own merge waits for it (`[MLS_LOCK] the commit of ... has its answer - waiting for the frame applied under its loan`; seen 95 ms and 59 ms on a minted device, and on a kick commit on `1.5.1-alpha.7`). That wait counts against the commit's lock-hold budget (`mayStartCommitRequest`), so on a slow device or a large bundle a commit's outcome could become "unknown". Still unchanged on main (no `history_bundle` rule in the scheduler).

**Build (recommended):** a frame lends nothing while its application persists an encrypted checkpoint: return the loan before a `history_bundle` system event is APPLIED, not bound it by a clock. Test: a bundle under a loan never delays the lender's merge. MLS locking, adversarial review.

### P3 - A re-fetch after a late Welcome re-reads frames the live socket already delivered (DUP-2, 2026-10-25)

**Wrong:** after a late Welcome
([mls-protocol](../protocols/mls-protocol.md#a-joiner-whose-first-frame-beats-its-welcome-waits-for-it-dup-2-2026-10-25)) the client re-fetches the `unknown-group` frames, including an epoch-4 frame live delivery read a moment earlier and had not acknowledged. MLS refuses the second read (`SecretReuseError`) and the ledger ACKs it silently. Nothing is lost; the client spends a decrypt to learn what it knew. The background FCM decrypt meets the same refusal (`CanariFCM: decryptProto ... kind=SecretReuse`, shown as a suppressed fallback notification), logged WARN with "no catch-up or retry can read it", which over-states a duplicate.

**Build:** the re-fetch skips, or does not hand to MLS, a row the live socket delivered this session; first read whether re-fetch and live drain share a per-row identity (`queuedMessageId`). Also soften the FCM line for a spent generation.

### P3 - A refused Welcome's leaf stays in a private salon's tree, and the next Add reads it as "already holds a leaf" (RM-5, `1.4.1-alpha.6`, 2026-10-26)

**State:** the P2 shape (a grant standing after a refused Welcome, the subject never able to read the salon) was REFUTED on `1.5.0-alpha.2` (2026-10-27): the closing grant seated both devices, a message reached the subject, no duplicate leaf. What remains is the cause: the granter's Add of a device whose Welcome was refused (`not_entitled`) leaves its leaf, and the next ADMIT logs `[GRAINE] ADMIT ... all N device(s) already hold a leaf - no commit` (silent for the granter; the subject's client shows the salon then a 403 on its distribution group).

**Build:** (1) write down where the stray sweep runs for a salon's distribution group (`graine/`) beside the seat rule in [channel-encryption](../protocols/channel-encryption.md); (2) proposed: that ADMIT decides from the device's seat (`active`), not the leaf (`commitRace.ts` "already hold a leaf"), so a leaf no seat holds is re-added and the stale one removed in the same commit.

### P3 - The add lock is not renewed through a long rebuild chain (review of #2416, 2026-10-25)

**Wrong:** an Add takes the add lock once (`ADD_LOCK_TTL_SEC`, 30 s) and nothing renews it while `rebuildOnRace` rebuilds; each rebuild adds round trips, so a long chain can outlive the TTL and a second Add can take the lock while the first still stages. Still true on main; the server does not check the lock at commit time.

**Build:** a renew route per rebuild attempt (plus its push-controller twin), or the server answering `add-lock-busy` on the commit itself. A client-side bound by the TTL needs a clock and is refused by the no-timer rule.

### P3 - The edges of the lost-invitation re-plan and its add lock (reviews of #2426, 2026-10-25)

None built ([mls-protocol](../protocols/mls-protocol.md#an-invitation-whose-kept-commit-did-not-land-is-re-planned-or-the-member-is-told-2026-10-25)):

- **A kept commit is settled only by a connection.** If the socket stayed open through a lost HTTP answer, nothing settles it until the next reconnect, yet the `outcome-unknown` toast promises "once it is back". Candidate: settle on the next commit or send in that group.
- **A 1:1 creation and a group's own-device Add carry no invitation**; a kept-then-lost one is cleared silently (read from the code, not measured). Own devices recover through their own `welcome_request`; the 1:1 contact does NOT (registered only after the merge, `performDirectAdd`), leaving the creator alone in the conversation.
- **One add-lock marker per group; a put-back overwrites** (`markAddLock`, `addLockMarkers.ts`): an unanswered release's put-back of `t1` can land after a concurrent acquire marked `t2`, losing `t2`'s marker; bounded 30 s delay, no safety impact. Candidate: one marker per token.
- **Markers live in the per-account store the tabs share; on the heartbeat fallback (no Web Locks, WebKitGTK) two tabs can lead at once**, and one tab's release could name the other's token and free its LIVE lock mid-Add (H1 class; never observed). Candidate: key each marker by page as well as group.
- **A re-plan that dies between its merge and its Welcomes sends no Welcome**: the next re-plan finds every device `already-in-tree` and sends none; the invitee depends on its own `welcome_request`. `owed_welcome.rs` covers only a settled merge.
- A pre-existing remainder of the group-route authorization audit on the add-lock door is tracked privately.

### P3 - Three Welcome paths still end in a conversation row or skip a key-group step (2026-10-25)

None built (the fixed part: [channel-encryption](../protocols/channel-encryption.md#a-key-groups-welcome-wrote-a-conversation-row-and-discovery-asked-its-roster---fixed-2026-10-25)):

- **A key-group Welcome whose row is unreadable AND whose group this session does not name.** `handleWelcome` (`setupMessageHandler.ts`) classifies from `getGroupMeta`, then `isDistributionGroup`; with neither (typically a first Welcome before any community load) it takes the CONVERSATION path (placeholder row, `upsertConversation`), a seed carrier in the sidebar until discovery purges it at the next boot. Policy choice: hold the Welcome unacknowledged until the row is readable, or install without a row and classify afterwards. Unmeasured: how often the meta read fails.
- **A Welcome owed while `ensureDistributionGroupFor` (`utils/graine/distributionGroup.ts`) answered `false`** leaves `askForHistory` / `reconcileRoster` unrun once it installs (`handleDistributionWelcome`). The install, not the ensure, should own those steps.
- **A Welcome for a group deleted server-side, or refused `CannotDecryptOwnMessage`, is still announced**: `handleWelcome` returns `true` (ACK) and `processQueue` fires `onWelcomeProcessed` on any non-throwing Welcome, whose listener writes an `active` row for a group that has none. The drain needs the handler's verdict ("installed a conversation").

### P3 - Two devices of one account joining a community at once: one exhausts its external-join attempts and loses a frame (LIST-RACE-1-W, 2026-10-27)

**Wrong:** two devices of ONE account external-joining a community's key group in the same second (dev `1.5.0-alpha.1`): W8 was refused `concurrent_commit` twice then joined; W4 was refused `epoch_mismatch` three times, hit `EXTERNAL_JOIN_MAX_ATTEMPTS` and logged `[GRAINE] could not join the distribution group of community ... (refused)`; another path then joined it 0.9 s later at base 4, and an epoch-4 frame reached it at epoch 5 (`past-epoch-application`, recovered by a history request). The row passed, but a bounded retry losing to its own sibling's commits is a heal after a race on the normal path. Stays dirt until fixed.

**Build:** first write down in the wiki what serialises two external joins of one account into one key group (read `ensureJoined` in `graine/distributionGroup.ts`, the native `mobile/key_group_join.rs`, the social-service WP-KEYGROUP-JOIN-GATE). Expected fix: the second device does not external-join while a sibling's join of the same group is in flight (it waits for that commit and joins from its base, or the sibling adds it), decided from a fact the server already holds, never a larger retry bound. **Check:** the rig row LIST-RACE-1-W reproduces the pair; no give-up line and no past-epoch application frame. MLS and native: opus, adversarial review, every PR `--draft`.

### P3 - an accepted but unannounced Add: audit the adder paths, then one rig row

**Wrong (to verify):** an Add the server ACCEPTED whose answer the adder lost leaves the seat with `admittedAtEpoch` and the joiner's leaf in the tree, the Welcome owed on the adder (`owed_welcome.rs`). If the adder no longer holds the add lock before it settles and no Welcome is queued, the joiner reads `unhonoured-seat` (`readWelcomeOwedFromRow`) and joins by external commit. That is NOT the GRP-4 duplicate-leaf shape (the external commit carries the same signature key and OpenMLS removes the Add's leaf; pinned by `mls-core/tests/external_join.rs` and `recovery.test.ts`).

**Build:** (1) read every adder path (`groupCreation.ts`, `actions.ts`, the Android background answer) for a release of the add lock before settlement; any found is a fix of its own; (2) one rig row: an Add accepted with its answer dropped, the lock expired, the joiner in by its own external commit, then the adder's late Welcome - expected refused as a spent KeyPackage, read as a redelivery, one leaf for the key.
