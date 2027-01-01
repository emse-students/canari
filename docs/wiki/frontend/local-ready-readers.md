# Every `isLoggedIn` reader, classified for the `localReady` boot (WP-W3 step a)

Filled when step (a) of [the design](local-ready-boot-design.md#23-loadexistingconversations-split-into-loadlocalconversations-and-loadnetworkconversations)
started, as section 2.3 requires. `isLoggedIn` is `bootPhase === 'mlsReady'` and keeps that meaning
([bootPhase.ts](../../../frontend/src/lib/composables/session/bootPhase.ts)); `isLocalReady` is
`bootPhase !== 'signed-out'`. **The default is `needs MLS`: a reader stays on `isLoggedIn` unless it
appears in the first table.** Columns: the reader, its kind, whether its BODY (cleanups included) reads
`mlsService` directly or through `ensureMls()`, and the decision.

## Moved to `isLocalReady` (three gates, one page)

| Reader | Kind | Body reads `mlsService` | Decision |
| --- | --- | --- | --- |
| `MainChatPage.svelte` `isMessagingBlocked` (no sign-in overlay at `localReady`) | needs only local | no | moved |
| `MainChatPage.svelte` the page block `{#if isLocalReady \|\| isLocalPreview \|\| isWorkspacePreview}` | needs only local | no | moved |
| `MainChatPage.svelte` the `Sidebar` mount | needs only local | no (the sidebar subtree calls neither `ensureMls` nor the client) | moved; every handler that creates, renames, reorders, leaves or deletes is ABSENT before `mlsReady` (`writesUp`), and the sidebar hides the "+" and the empty-state button without them |

Subtrees under the moved gates, read one by one: `Sidebar` (no MLS read; its group-draft effect now also
waits for the create handlers), `ChatArea` (no MLS read; at `localReady` header and thread are inert
through `localPreview`, and the composer band is inert through `composerLocked`, except on the landing's
thread), `MessagingSyncOverlay` (draws nothing at `localReady`: blocked is false). A tile tap at
`localReady` runs `openConversationThread(..., false)`: the stored page only.

## Stay on `isLoggedIn` (needs MLS or the account)

| Reader | Kind | Body reads `mlsService` | Decision |
| --- | --- | --- | --- |
| `MainChatPage.svelte` sends (`whenSessionUp`), held-send release, typing, read marks, `onOpenSelfConversation`, `onMarkCommunityRead`, `onRefresh`, `leadGroupId` | needs MLS | yes (`ensureMls`, the send path) | stays |
| `ChatBackgroundService.svelte` (46 sites: login triggers 2602 and 3735, service starts 749-1020, socket and heartbeat 2280-2403 and 3049-3315, the restore seam 1816, `sessionUp` 420) | needs MLS / the account | yes, in the effects that start services and in their cleanups | stays: a cleanup that reads the client after `resetMls()` is a permanent throw, so none moves |
| `sessionAuth.ts`, `sessionConnection.ts`, `promoteOfflineSession.ts`, `tabCommitDelegation.ts`, `mlsReadiness.ts`, `useChatSession` | needs MLS | yes | stays: they ARE the writers and the waiters |
| `routes/+layout.svelte` (badge total 426, notification prompts 450-527) and `routes/+layout.ts` 60 | needs the account | no | stays: a badge counted before the replay would be a wrong number |
| `AppSidebar`, `Navbar`, `MobileHeader`, `SettingsSecuritySection`, `SettingsBackupSection` | needs the account / a device id | no | stays: settings and device actions are not read-only |
| `ConversationsMiniPanel`, `search/wiring.ts` (`live` and `liveAuthoritative`) | needs the restored map | no | stays: `liveAuthoritative` also reads `conversationsRestored`, which is the network half's mark |
| `GuideOverlay`, `guideQuiet`, `IncomingShareHost`, `OwedWritesService`, `BootGate`, `placeBadge`, `screenLifecycle`, `followPendingChatOpening`, `slowLink`, `vss/identity`, `onlineSessionUser`, `posts/+page`, `feedStore` | needs the account | no | stays |
| `routes/shop`, `associations`, `institutions`, `lists`, `account/purchases` | a LOCAL `isLoggedIn` derived from `currentUserId()`, not the session flag | no | unrelated |

**What `localReady` keeps out of reach on purpose:** `sendChatMessage`, `enqueueOutboxMessage` (no
controller before `mlsReady`), `queueSalonSend`, "Mes notes", `startNewConversation`,
`createGroupWithMembers`, the community writes and every history fetch.

## Built behaviour added by the review of the build (2027-01-01)

- A sign-out is a GLOBAL exit of `localReady` whoever owns the phase: the newest login in flight may not be the one that reached it.
- The generation's local load is keyed by the login's store, so a second login never reuses another account's result.
- A text held on the landing thread that a tile tap orphans comes back to ITS conversation's draft, never dropped.
- A thread opened at `localReady` zeroes no badge and publishes no read; the session coming up acknowledges the open one.
- The empty state waits for the local half's answer; the network half re-reads a seeded page when the replay is skipped.
- **Only TEXT is held at `localReady`** (lead's decision, 2027-01-01, reversible). Attach, camera, drop, paste, poll and voice note on the landing composer are disabled until `mlsReady` with the hint "Available in a moment"; an incoming share waits in its store. A GIF is a URL in a text and stays. Reason: holding files beside texts made what a text carried depend on disk and network speed, and could leave a staged photo unseen (determinism), and a text waiting behind a preparation lived in memory only (principle 2: the essential is never lost).
- Held texts run in typed order, one release at a time, each up to its durable enqueue, never delivery, which may not settle on a salon gate. A held text takes no staged file.
- A held send stays counted until it has settled. A text the salon ledger refused to write stays counted while it is sent, and goes back to its draft only if the send is refused or throws: the drafts live in memory only, so an early give-back would only risk posting twice.
- A held text refused at release (no conversation, a refusal) goes back to its draft and is said by a toast. Leaving the page with the session up releases what has not started.
- A held send belongs to the session it was held in: after a sign-out an unstarted one is dropped, NOT given back (the late draft writer refuses the next account); the toast counts it.

**Known limit:** a second notification tapped before `mlsReady` replaces the preview and drops what is
held on the first one. It is said (toast) and the texts return to their draft.

