# Chat: a follower tab's commits run in the leader tab

Purpose: how a browser tab that is not the leader gets MLS group changes (create, invite, remove, send a frame) done, by handing them to the leader tab. It is the second half of [the outbox leader model](chat-outbox-leader.md); it is not the outbox flusher itself.

## What this is / where the code is

- Code: `frontend/src/lib/utils/chat/tabCommitDelegation.ts` and the executors it names, `frontend/src/lib/mls-client/stateAuthority.ts` (which document may run a request).
- Leadership and the channel between tabs: [chat-outbox-leader.md](chat-outbox-leader.md). Background on the groups being changed: [MLS protocol](../../protocols/mls-protocol.md).

## How it works today

### A follower's commits are run by the leader

In plain words:

1. Only one browser tab (the leader) may change the MLS group state, because two tabs changing it would fork the keys.
2. A follower tab that needs a change (create a group, invite, remove, send a frame) writes a request into a shared IndexedDB store.
3. The leader reads the request, runs it, and writes the answer back.
4. The follower reads the answer and deletes the request.
5. If the leader dies half-way, the request is answered `leader-gone` and never run twice.

```mermaid
sequenceDiagram
  participant F as Follower tab
  participant S as IndexedDB (tab commit store)
  participant L as Leader tab
  F->>S: write record "pending" (under its requester lock)
  F->>L: tab_commit_requested
  L->>S: claim: mark "running" (under its run lock)
  L->>L: run the executor
  L->>S: write "done" (the outcome, by value)
  L->>F: tab_commit_settled
  F->>S: read the outcome, delete the record
```

The details follow.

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

## See also

[Outbox leader model](chat-outbox-leader.md), [outbox sending](chat-outbox-sending.md), [chat index](chat.md).
