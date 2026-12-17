# Chat outbox: the leader-tab model

## What this is / where the code is

Purpose: how several browser tabs of one account share one outbox and one MLS state, so that exactly one tab (the leader) encrypts, flushes and commits while the others (followers) queue and hand work over. It is not the sending side of the outbox (lanes, resume, failures, files), which is [chat-outbox-sending.md](chat-outbox-sending.md).

## Where it lives

| Thing | File |
| --- | --- |
| The election, the lock, hand-over, freeze, departure, eligibility | `frontend/src/lib/mls-client/tabLeader.ts` |
| The flusher and its leader gate (`runFlush`) | `frontend/src/lib/utils/chat/outbox.ts` |
| The cross-tab channel `canari-tab-messages` (conversation and outbox events) | `frontend/src/lib/mls-client/tabMessageSync.ts` |
| Page departure (maybe leaving, left, stayed) | `frontend/src/lib/utils/pageUnload.ts` |
| Work that must keep the lead while it runs | `frontend/src/lib/mls-client/leadHolds.ts`, `leadPublisher.ts` |
| Which document owns the MLS state | `frontend/src/lib/mls-client/stateAuthority.ts` (`refusesCommitsHere`, `servesFollowerCommits`, `answersFollowerCommits`, `promotedSinceLoad`) |
| The one seam a gesture asks "do I run here" | `frontend/src/lib/mls-client/mlsGestureHost.ts` |
| A follower's gestures run by the leader | `frontend/src/lib/utils/chat/tabCommitDelegation.ts`, `tabCommitStore.ts` |
| A follower's connection pill (reads the leader's socket) | `frontend/src/lib/mls-client/tabLeaderLink.svelte.ts` |
| Ended-session persister | `frontend/src/lib/composables/session/sessionStatePersisterEnd.ts` |

## How it works today

### Leadership has three states

`getTabLeadership()` answers `undecided`, `leader` or `follower`. `getIsTabLeader()` is true only for `leader`. A caller that must not act before the answer awaits `whenTabLeadershipDecided()`. The lead is the exclusive Web Lock `canari-tab-leader` (election channel `canari-mls-tab`). Without Web Locks the election falls back to a `localStorage` heartbeat, which delegates nothing (`not-delegable`). A Tauri WebView is always the leader.

### Only the leader flushes

The queue is shared (IndexedDB); encryption belongs to the leader. In `runFlush`, a document that does not run gestures (`mlsGestureHost().runsHere()` false) does not flush. It posts `outbox_flush_request` on `canari-tab-messages` through `requestLeaderOutboxFlush()` and returns. The leader answers by draining the shared queue and posts `outbox_entry_sent` (and `outbox_entry_failed`, `outbox_entry_retired`), which the follower uses to settle the echo it shows as `pending`. Only the instruction crosses the channel, never the message, so a lost nudge costs a retry at most.

A flush that arrives while leadership is `undecided` awaits the election through one shared promise (`theElection`): one deferral line and one decision line however many flushes wait.

A leader promoted in place (its MLS state was loaded as a follower) does not send either: the reloaded page drains the queue.

Before flushing, the leader waits for the incoming queue to drain (`waitForMessageQueueIdle`).

### What crosses the channel

| Event | Who publishes |
| --- | --- |
| `message_added`, `messages_batch` | the leader only (it alone receives inbound frames) |
| `own_message_composed` | a follower only (the leader's own copy goes as `message_added` from the same call site) |
| `conversation_read` | either role (reading happens in the tab showing the conversation) |
| `read_state`, `unread_counts` | the leader only (it alone receives them) |
| `outbox_entry_cancelled` | either role (the user may delete anywhere) |
| `outbox_flush_request`, reel-take hand-offs | a follower, to the leader |
| `leader_link`, `leader_link_query` | the leader publishes its socket state, a follower asks; nothing is sent before the account is known |

Every event is stamped with the account, and a receiver drops another account's. `own_message_composed` carries no `unreadCount` and is taken before the receiver reads its own role, deduplicated by message id. A post never throws into its caller (a failure logs at error).

### The lead is released at the departure

`pageUnload.ts` classifies a leaving page: `beforeunload` is "maybe leaving", a non-persisted `pagehide` after it "left", any `pageshow` lifts it. The election follows (`leaveTheElection`, `rejoinAfterDeparture`):

| Event | What the election does |
| --- | --- |
| `beforeunload`, then input or `visible` (prompt answered "Stay", a `mailto:`) | nothing: the lead and locks stay |
| `pagehide` (not `persisted`) | a leader decides `follower` first, then releases the lock; a follower withdraws its queued request; a lead handed over and not taken is released. The `localStorage` leader says `leader_closing` and clears its keys |
| `pageshow` after leaving | a released lead is handed over as a lost one (the session reloads or queues again); a withdrawn request is queued again |

Any non-persisted `pagehide` releases, even when the model did not read it as left (a click during a slow navigation lifts that reading, and the page leaves all the same). A Tauri WebView keeps the lead instead (a WebView `pagehide` on backgrounding would reload every return to the app).

A reload whose new page logs in before the old document's `pagehide` finds the lock held by its own predecessor. A serving leader therefore writes its Web Locks `clientId` to `sessionStorage` (`canari_tab_leader_predecessor`) at `beforeunload` and removes it when it stops leading; the next document reads and removes it at module import. If the lock's holder is that client and the navigation is a `reload`, the page waits in the queue (`waitForTheLead`) rather than following a leaver.

### The lead goes to a tab that can serve

Two paths move the lead off a hidden tab, both from facts.

- **Hand-over (every engine).**
  1. A visible follower whose shared queue holds a due entry posts `leader_handover_request` on `canari-mls-tab` (`requestLeaderHandover`, from `runFlush`). Once per visible stretch; never while offline; never for a reel-take or a text waiting on the member's Retry.
  2. A visible leader ignores the ask. A hidden leader decides `follower`, posts `leader_handover_granted` naming the asker, pauses its socket and reloads. With a lead hold in flight it answers once the holds settle (`onLeadHoldsReleased`).
  3. The asker, and only it, steals the lock (`steal: true`), and only while holding the serving lock `canari-tab-serving` with `ifAvailable`.
- **Freeze (Chromium).** At `freeze`, or `pagehide` into the back/forward cache, a leader decides `follower` and releases the lock to the queue. A frozen follower withdraws its queued request and queues again at `resume`. A lead handed over and not yet stolen is released at `freeze`.

Every promotion reloads the promoted tab, because it loaded its MLS state as a follower and the old leader has advanced it. Not covered: a wedged leader, and an engine that suspends a page without `freeze`.

### The single writer holds across a hand-over

Every path decides `follower` synchronously before the lock moves.

- A send that began while leading and resumes after the lead left is refused at its last step before the ratchet moves: `BaseMlsService.sealPastOwedBurns` throws `FollowerTabSendError` (`lead-lost`), and the outbox leaves the entry queued without counting an attempt.
- A commit is refused at entry (`FollowerTabCommitError`); one already past it is held by its stage checkpoint.
- A checkpoint being sealed when the lead leaves stores nothing: the write latch reads `refusesCommitsHere()` again inside the IndexedDB transaction (`MlsStateWriteLatch.holdsNoLead`, outcome `follower-tab`). The new leader writes nothing before its reload reads the disk.
- An acknowledgement never runs ahead of the disk where the disk is the only copy (`DrainAckHold`, `inboundApplied`, `durableApplied`): a commit or Welcome is acknowledged only once a landed checkpoint holds it. A withheld id is remembered (`heldForDisk`) and its repeat is re-acknowledged only behind a covering checkpoint (`reAckHold`).
- The old leader reloads only after the ingest windows open at its demotion closed (`whenBulkIngestsClosed`), so a drain's rows are stored first.

### A leader whose session ended gives the lead up

The lead belongs to a tab whose session can serve it (`setTabLeadEligibility`). The session's two flags have one writer (`publishDelegationReadiness` in `useChatSession`), giving the readiness `ready`, `starting` or `unavailable`.

- When eligibility falls (a failed login back at the keypad, a sign-out, an expired session): a leader decides `follower` first, then releases the lock to the queue; a follower withdraws its request. The demotion handler gets `session-cannot-serve` and does not reload.
- When it returns (a login starts): the document runs the election again, safe only because it holds nothing.
- Eligibility is published before the readiness, so the drain the readiness change starts runs in a document that no longer leads.

**Lead holds.** Giving up at the instant the flag falls would refuse writes the session still owes, so work that needs the lead is counted (`takeLeadHold`, `holdLeadWhile`) where state changes:

- the MLS mutex, from its grant to its release (`MlsPerGroupScheduler.grantMain`);
- an external join, until its checkpoint settled;
- a key-package mint and the identity rotation in it;
- a distribution group created here, until a checkpoint covers its base;
- a checkpoint, from export to put;
- an ended session's final checkpoint.

The lead is given up when the count reaches zero (`createLeadPublisher`), each hold settling on success and on failure. A session ending with holds in flight says so once, at warn. A freeze is the exception: it releases whatever the holds, so work in flight there has its checkpoint refused.

**The ended persister.** `endSessionStatePersister` runs on both in-place ends (sign-out, expiry) before the flag falls; its final checkpoint is a hold. A later sign-out waits only for the last ended session's write (`whenEndedSessionStateWritten`), so one hung put cannot stall every sign-out.

**A promotion reload waits for the lead, it never steals it.** A second lock, `canari-tab-serving`, is held by a document exactly while it leads on a copy it loaded as the leader (taken before the lead is decided, announced as `leader_serving`, dropped by `decide('follower')`). The reloaded page reads it with `navigator.locks.query()`:

- a tab serves: the page follows it;
- none serves: it queues and its login waits (`waitForTheLead`); a `leader_serving` heard meanwhile ends the wait.

The one steal left is the hand-over's, under the serving lock.

### A follower's commits are run by the leader

A follower never commits: it hands the gesture to the leader and the leader answers by value. The role is read before anything is asked (`mlsGestureHost().handsOver()`), never learnt from a refusal; `FollowerTabCommitError` stays as the guard for a tab demoted in between.

| Kind of request (`DelegatedCommitOp`) | Run by the leader as |
| --- | --- |
| `create-group`, `create-self`, `start-direct` | `createNewGroup`, `createSelfConversation`, `startNewConversation` |
| `invite`, `remove` | `inviteMembersToGroup`, `removeMemberAndBroadcast` (a thrown type becomes data) |
| `enter-community-key-group`, `enter-salon-group` | `ensureCommunityDistributionGroup`, `enterPrivateSalonGroup` |
| `emit-frame`, `seal-salon-message`, `note-missing-seeds` | one MLS frame sent, one salon message sealed, the missing Graine seeds asked for |

**Transport**, in order:

1. The follower takes the record's requester lock and writes the record `pending` to its account's IndexedDB (`CanariDBTabCommit_<userId>`).
2. Once that write has committed, it posts `tab_commit_requested`.
3. The leader drains every record, decides each under its run lock and marks it `running`.
4. It runs the executor, writes `done` and posts `tab_commit_settled`.
5. The follower reads the outcome and deletes the record.

Every state change is a read-check-write in one IndexedDB transaction, re-read under the run lock. A lost signal costs the next drain. The records are per account (listed in `accountIndexedDbNames`, deleted by the account wipe; a wiped account's store refuses to reopen with `TabCommitAccountWipedError`). Only an `emit-frame` or salon payload is sealed under the device key.

**Only a state loaded as the leader runs a request** (`stateAuthority.ts`). `noteMlsStateLoaded` records the role the state was loaded with. A document runs a request only if it leads and loaded as the leader (`servesFollowerCommits`). A leader whose login has not loaded a state may only answer a refusal (`answersFollowerCommits`). A promoted-in-place document does neither, and also refuses its own commits and key packages (`FollowerTabKeyPackageError`) until its reload. A promotion during a login throws `LoginStoppedForPromotionError` and reloads (`reloadForPromotion`).

**Readiness decides the answer.**

| Leader readiness | A pending request |
| --- | --- |
| `ready` | run |
| `starting` | kept `pending` until the login ends |
| `unavailable` | kept `pending`: that leader gives the lead up as soon as its holds settle and the next leader runs it |

Readiness, load fact and account are read again after the claim, right before the executor runs. A session that ended or a lead that left in between hands the claim back to `pending`. A `pending` record whose requester lock is free (its tab closed or signed out) is deleted unrun. A kind with no executor is `not-delegable`.

**A leader that dies mid-request cannot double-commit.** A record found `running` whose run lock is free was claimed by a document that ended without settling it: the free lock is the proof, no heartbeat. It is answered `leader-gone` and never run again, since the dead leader may have reached the server. A record whose run lock is held is waited for.

**Adoption across a promotion reload.** When the asker is the tab the lead goes to, its reload frees its requester locks. The tab carries its requester identity across that one reload (`carryTabCommitRequesterAcrossReload`, `sessionStorage`, honoured only by a page whose navigation is a reload) and the new page adopts its own earlier requests (`onAdoption`):

- run: group, invite, remove, key-group entries and frames with durable effect;
- dropped: a call's transport frame, and a salon seal its caller's queue resends (`resentByQueue`);
- any other salon seal carries its post (`postIfAdopted`); the adopting leader seals and posts it (`postSealedChannelMessage`).

**Refusals, typed and shown with Paraglide** (`chat_error_follower_tab`, `chat_error_main_tab_unavailable`, `chat_error_main_tab_gone`, `chat_error_main_tab_failed`):

- `not-delegable`: no Web Locks, or the leader is signed in to another account (the lock is per browser).
- `leader-unavailable`: exactly four branches of `tabCommitDelegation.ts`: the asking tab is signed out; its session ended; the record's account differs while the leader has no account yet reads as serving; the leader's account changed between claim and run.
- `leader-gone`: above.
- `failed`: an executor threw instead of answering by value, logged once at error in the leader.


### The flusher resolves its token and does not run while offline

The access token is resolved at the fetch through `getToken()` (`frontend/src/lib/stores/auth.ts`), not captured at mount. The flusher does not run offline: `runFlush` returns on `connectivity.isOffline`, and `canFlush` (`sessionAuth.ts`, `makeOutboxDeps`) is `!isOfflineSession() && !isIdentitySplit()`. After an offline unlock, `promoteOfflineSession` calls `flushOutbox()` as step 4, after the token is refreshed and the socket re-established. Binding a flush to the gate opening would fire it before the socket exists: a gate answers "may I send", a trigger "now".

## Rules in force

- **Only the leader encrypts or flushes**, because two MLS clients loaded from one snapshot send at a ratchet generation the peer has already consumed and the message is silently dropped. Owner: `runFlush` in `outbox.ts`. Tests: `outbox.test.ts`, `tabLeadership.test.ts`.
- **A flush waits for `waitForMessageQueueIdle` first**, because a send at a stale epoch is undecryptable by up-to-date peers while the sender sees it delivered.
- **Never read `getIsTabLeader()` as "another tab will do it" while `undecided`**, because on a single-tab client that is a broadcast to nobody.
- **Release the lead at `pagehide`, never at `beforeunload`**, because `beforeunload` can be cancelled and the page that stays would lead nothing. Tests: `tabLeader.departure.test.ts`, `tabLeader.freeze.test.ts`, `pageUnload.test.ts`.
- **No clock decides who leads**, because a timeout would be a guess about a live document.
- **A follower never asks for a hand-over while offline**, because the entry waits on the link, and the reloads would find no network to load the app.
- **Decide `follower` synchronously before the lock moves**, because the write latch's verdict, read inside the IndexedDB transaction, is what makes it one writer rather than a race that heals afterwards. Tests: `tabLeader.freeze.test.ts`, `BaseMlsService.sendSeam.test.ts`.
- **Acknowledge a commit or Welcome only after a landed checkpoint holds it**, because an acknowledgement deletes the row on the server and a lead change must not leave the disk behind a frame the server no longer has. Test: `BaseMlsService.leadLostAck.test.ts`.
- **Give the lead up only when no lead hold is in flight**, because a commit on the wire whose checkpoint the latch refuses forks the group. Tests: `leadPublisher.test.ts`, `mlsPerGroupScheduler.leadHold.test.ts`.
- **A promotion reload waits for the lead and never steals from a loaded leader**, because a steal could take the lock mid external join and the latch would refuse its checkpoint. Test: `tabLeader.reclaim.test.ts`.
- **Run a follower's request only in a state loaded as the leader**, because a promoted-in-place copy is behind the old leader's commits until it reloads. Tests: `stateAuthority.test.ts`, `signOutDuringLogin.test.ts`.
- **Never run a `running` record again after its leader died** (`leader-gone`), because the dead leader may have reached the server and a repeat would commit a removal or an Add twice.
- **Ask `mlsGestureHost()`, never read the role at a call site**, because the host behind the seam is to change. Test: `mlsGestureHost.test.ts`.
- **Resolve the token at the fetch, never pass a copy down**, because a value captured at mount is stale when a queued entry flushes later.
- **Do not flush while offline**, because each failed attempt raises the backoff.

## How to verify

- Unit tests: `tabLeader.{test,departure.test,freeze.test,cannotServe.test,reclaim.test}.ts` (two documents share one fake lock manager, `tabLeaderDocuments.test-helper.ts`), `tabCommitDelegation.test.ts`, `tabCommitDelegation.carry.test.ts`, `tabCommitStore.test.ts`, `tabMessageSync.test.ts`, `leadPublisher.test.ts`, `sessionStatePersisterEnd.test.ts`, `outbox.test.ts`.
- Two tabs, by logs: the follower says `Queued <id>` and, once, `Follower tab - every flush is asked of the leader tab`; the leader says `Flush requested by a follower tab` then `<id>... sent`. A green send proves nothing about who encrypted.
- Hand-over logs: `[TAB] Hidden leader asked for the lead by a visible tab`, then `Leadership released - reloading as follower`; in the asker, `Lead handed over by the hidden leader tab - promoted (Web Locks)`. Eligibility: `This tab's session cannot serve`. Delegation lines carry `[TAB-COMMIT]`; `waits:` lines are the designed hand-back.

## See also

- [chat-outbox-sending.md](chat-outbox-sending.md): lanes, resume, failures, files.
- [chat-inbound-pipeline.md](chat-inbound-pipeline.md), [chat-rows-before-ratchet.md](chat-rows-before-ratchet.md): the acknowledgement order.
- [chat-read-state.md](chat-read-state.md), [chat-unread-counts.md](chat-unread-counts.md): read events.
- [mls-protocol](../../protocols/mls-protocol.md): MLS state and multi-tab leadership.
- [mls-shared-worker](../mls-shared-worker.md): the worker meant to replace the leader tab (`mlsGestureHost` is its seam).
- [auth](auth.md), [offline-and-weak-network](../offline-and-weak-network.md): reconnect and offline unlock.
- [chat.md](chat.md): the index.
