## P2 - Encrypted groups: joining several devices at once and the lock that stalls a waiter

target: 1.12.6

_Lead decisions of 2027-01-02 ([record](../decisions/2027-01-02/the-leads-decisions-of-2027-01-02.md)), reversible, on the items below: bulk Add inline Welcome as one `welcome` with a target list and one payload behind a second client switch; the add-lock release event gets an Opus design and security review before any code; the RM-5 stale leaf is left (the user-facing shape was refuted); an unnamed key-group Welcome is held unacknowledged until its row is readable; two sibling devices joining a community at once get a server join claim like D1 (design first); a 1:1 creation records an owed invitation for the contact._

### P3 - A bulk Add of several devices still sends its Welcome in a second request

**Wrong:** the inline Welcome of `POST mls/commit` (built, client switch-off: [switch-on entry](mls-inline-welcome-client-switch-on.md)) covers an Add of ONE device. A bulk Add shares ONE Welcome among several, so it still makes the second request, and a lost answer or a kill between the two leaves the Welcome owed.

**Needs a decision on the wire shape** (not built). Recommended: the commit takes one `welcome` with a list of targets (`targets`, each held to `admits`) and one payload, the gate storing one row per target in the advance's transaction; a second client switch, flipped one stable after the server accepts the list. The other option, a Welcome per target, changes the MLS engine.

### P2 - A cut holder's add lock ends only by its TTL, and a refused waiter sleeps to it (design after the stable, OFF-3, 2026-10-25)

**Wrong:** a CUT holder cannot release the add lock (`ADD_LOCK_TTL_SEC = 30`, `apps/chat-delivery-service/src/utils/add-lock.ts`, `SET NX EX`; its owed release goes only before its own next acquire, `addLockMarkers.ts`), so the lock ends by the TTL alone. The waiter (`wakeAtAddLockExpiry`, `BaseMlsService.ts`) re-plans at the server `PTTL` (bounded by `ADD_LOCK_WAIT_BOUND_MS`, `mlsDeliveryApi.ts`) and sleeps to about 30 s even if the holder released after 2 s. Measured OFF-3 on dev: lock taken and holder cut at t0, key gone at t0+30 s, next member took it at t0+45 s. The commit lock (`mls:commitlock`, 5 s) is a crash backstop only.

**State (2026-12-24):** the add lock is now RENEWED at each rebuild of a lost race (`PATCH mls/add-lock`, [channel-encryption](../protocols/channel-encryption.md)); what is left is the release event below.

**Build:** a release (explicit, or by the gateway when the holder's socket closes) PUBLISHES an event to waiters, who re-plan on it; the `PTTL` wake stays as the dead-holder backstop. The design must keep the H1 hazard fenced (a socket blip mid-Add must not free the lock under a commit in flight; the fence is the commit path's epoch check, `epoch_mismatch` / `concurrent_commit`) and show it covers every race of a socket-close release with an in-flight Add, the Welcome loop after the accept included. Needs an Opus design and security review.

### P2 - a device that accuses frames falsely walks the whole online membership at every cold start (#3762)

**Wrong (conditional):** since #3762 an ask raised by a frame the device cannot read carries `incomplete: true`; every member holding nothing the asker lacks answers `history_cannot_repair` and the asker elects the next, until `no_peer_online`
([the fix](../protocols/history-reconciliation.md#the-fix-the-walk-advances-on-an-answer-built-2026-11-17)). A device that accuses frames it has already read (the TAB-3b shape, its entry) makes EVERY member agree, so the walk costs about 2·N_online·M decrypts per cold start instead of about M (a 100-device salon: about 20 000 vs 100).

**State:** 17 hard-killed cold starts on builds carrying #3762 (dev, `1.7.0-alpha.9` and `alpha.11`, M = 38) raised 0 false accusations, so the cost is theoretical on the bench. **What reopens it:** one `frame never read here and unreadable for good` line on a revived seat (`BaseMlsService.ts`, the KILL rows assert it).

**Build, if reopened** (a walk cap or a timer is NOT an answer: it would stop a really incomplete device too): (1) make the ratchet advance and its seen-mark one atomic write, the source fix, TAB-3b; (2) record a finished walk durably against the accused fingerprints and the roster that answered (shape of [WP-HOLD-NOTHING](../protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18)); (3) prefer the frame sender in the election; (4) address `history_state` / `history_cannot_repair` instead of broadcasting.

### P2 - A forked holder's republished base can send honest members to rung 2 (review of #2269, 2026-10-24, not built)

**Wrong:** commits no person asks for (leaf refresh, revoked-leaf removal) are staged only on the published branch (`assertOnPublishedBranch`, `publishedBranch.ts`), and `diverged` (same epoch, other group context) is read as a FORK of THIS device: the group goes to rung 2 (forget + re-Welcome). That trusts the base. The holder republish (`putGroupInfo`, `republishStaleBase`, `staleBase.ts`) checks only that the epoch RISES, not that the GroupInfo is on the commit log's branch. If the published base is stale and a device forked at epoch E republishes ITS GroupInfo for E, every honest member at E reads `diverged`, forgets the group, while the forked device matches the base and keeps going. Widened 2026-10-27: key groups too (the departed-member removal of a roster diff, #2580, base read from social-service).

**Owed, in order:** the count of `[FORK]` lines per group on production (more than one member per group at one epoch accuses the base, not the members; key groups included); then either the server checks a republished base against the commit log's confirmed transcript hash for that epoch, or `diverged` reads as `unproven` (nothing staged, nothing escalated) unless the gate minted the base. Unchanged in code on main.

### P3 - A refused Welcome's leaf stays in a private salon's tree, and the next Add reads it as "already holds a leaf" (RM-5, `1.4.1-alpha.6`, 2026-10-26)

**State:** the P2 shape (a grant standing after a refused Welcome) was REFUTED on `1.5.0-alpha.2` (2026-10-27): the closing grant seated both devices, no duplicate leaf. What remains is the cause: the granter's Add of a device whose Welcome was refused (`not_entitled`) leaves its leaf, and the next ADMIT logs `[GRAINE] ADMIT ... all N device(s) already hold a leaf - no commit`. No sweep removes it ([which leaves are swept](../protocols/channel-encryption.md#20-whoever-admits-a-newcomer-welcomes-them---decided-by-the-user-2026-09-27)).

**Needs MLS design** (not built): ADMIT deciding from the device's seat (`active`) rather than its leaf re-adds a key the tree already holds, which OpenMLS accepts only with the stale leaf's Remove in the same commit - a combined Remove and Add the engine does not offer today.

### P3 - A 1:1 creation carries no invitation: a kept-then-lost Add leaves the creator alone (reviews of #2426, 2026-10-25)

Not built ([mls-protocol](../protocols/mls-protocol.md#an-invitation-whose-kept-commit-did-not-land-is-re-planned-or-the-member-is-told-2026-10-25)): a 1:1 creation carries no invitation, so a kept-then-lost Add is cleared silently (read from the code, not measured). The creator's own devices recover through their own `welcome_request`; the 1:1 contact does NOT (registered only after the merge, `performDirectAdd`), leaving the creator alone in the conversation.

### P3 - A key-group Welcome of a group nothing names gets a conversation row (2026-10-25)

**Wrong:** `handleWelcome` (`setupMessageHandler.ts`) classifies from `getGroupMeta`, then `isDistributionGroup`; with neither (an unreadable row and a group this session does not name, typically a first Welcome before any community load) it takes the CONVERSATION path: a placeholder row, a seed carrier in the sidebar until discovery purges it at the next boot. **Needs a policy choice:** hold the Welcome unacknowledged until the row is readable (recommended: nothing is shown that must be purged, and the server redelivers), or install without a row and classify afterwards. Unmeasured: how often the meta read fails.

### P3 - Two devices of one account joining a community at once: one exhausts its external-join attempts and loses a frame (LIST-RACE-1-W, 2026-10-27)

**Wrong:** two devices of ONE account external-joining a community's key group in the same second (dev `1.5.0-alpha.1`): W8 was refused `concurrent_commit` twice then joined; W4 was refused `epoch_mismatch` three times, hit `EXTERNAL_JOIN_MAX_ATTEMPTS` and logged `[GRAINE] could not join the distribution group of community ... (refused)`; another path then joined it 0.9 s later at base 4, and an epoch-4 frame reached it at epoch 5 (`past-epoch-application`, recovered by a history request). The row passed, but a bounded retry losing to its own sibling's commits is a heal after a race on the normal path. Stays dirt until fixed.

**Build:** first write down in the wiki what serialises two external joins of one account into one key group (read `ensureJoined` in `graine/distributionGroup.ts`, the native `mobile/key_group_join.rs`, the social-service WP-KEYGROUP-JOIN-GATE). Expected fix: the second device does not external-join while a sibling's join of the same group is in flight (it waits for that commit and joins from its base, or the sibling adds it), decided from a fact the server already holds, never a larger retry bound. **Check:** the rig row LIST-RACE-1-W reproduces the pair; no give-up line and no past-epoch application frame. MLS and native: opus, adversarial review, every PR `--draft`.

### P3 - an accepted but unannounced Add: one rig row

The adder paths are audited ([the add lock](../protocols/mls-protocol.md): each releases it only once its Add returned or threw). **Left, a reading:** one rig row - an Add accepted with its answer dropped, the lock expired, the joiner in by its own external commit, then the adder's late Welcome - expected refused as a spent KeyPackage, read as a redelivery, one leaf for the key.
