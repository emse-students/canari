# Chat: channels, deep links, opening and membership

What this is / where the code is: this page, with the table below.

Purpose: how a community channel (a "salon") is reached, joined, ordered, left and lost on the client, and how another page hands the chat something to open without overriding the reader. It is not the group (MLS) lifecycle ([chat-group-lifecycle.md](chat-group-lifecycle.md)) nor the server's permission model ([social-service-communities](../../services/social-service-communities.md)).

## Where it lives

All paths are under `frontend/src/lib/` unless stated.

| Area | Files / symbols |
|---|---|
| Invitation card | `envelope.ts`, `mls-client/messagePipeline/systemMessageHandler.ts`, `utils/chat/historySystemEvents.ts`, `composables/useChannelWorkspaces.svelte.ts` |
| Landing a deep link | `components/layout/ChatBackgroundService.svelte`, `utils/chat/notificationRouting.ts`, `stores/notifNav.svelte.ts`, `utils/chat/openConversationFromId.ts`, `utils/chat/landingPreview.ts` |
| Opening from another page | `utils/chat/{pendingChatOpening,selectionAcrossReload,followPendingChatOpening.svelte,readerGesture,selectionTurn,selectionCause}.ts`, `stores/globalChatSingleton.svelte.ts` |
| Removal | `utils/chat/memberRemoval.ts`, `mls-client/messagePipeline/channelEventHandler.ts` |
| Member lists | `utils/users/{memberOrder.svelte,familyNameOrder,memberRemovalConfirm}.ts`, `utils/chat/groupActions.ts` |
| Roles, settings | `utils/chat/communityRoleLabel.ts`, `components/sidebar/CommunityRoleNames.svelte`, `components/chat/ChannelSettingsPanel.svelte` |
| Salon order | `components/sidebar/Sidebar.svelte`, `utils/chat/channelOrder.ts`, `utils/chat/channelPressGesture.ts`, `utils/dndActivationKeys.ts`, server `apps/social-service/src/channels/channel.service.ts` |

## The channel invitation card

Inviting someone to a community sends a `channel_invitation` system event into the 1:1 MLS DM, and both sides render the same `channelInvite` card in it.

| Side | Envelope | Join button |
|---|---|---|
| Invitee | `mkChannelInviteEnvelope` | yes |
| Inviter | `mkChannelInviteSentEnvelope` | no |

`channelInvite.invitedName` is the discriminator: present means the inviter's copy and suppresses the Join button. `channelInvite.workspaceImageMediaId` carries the community cover; absent, the card shows initials (`GroupAvatar`).

The card has three producers:

1. `inviteMemberToChannel`: the inviter's local copy (MLS never hands a device its own application message).
2. The live `channel_invitation` branch of `systemMessageHandler`: the invitee, and the inviter's other devices (`senderNorm === userId` branch).
3. `applyReplaySystemEvent`: an invitation read back from the stream after being offline.

All three id the bubble with `channelInviteMessageId(channelId, inviteeId)`, and `addMessageToChat` dedupes on it, so they converge on one card.

The sibling `channel_key_distribution` is not replayed: `hydrateChannelHistoryKeys` pulls every epoch key from the server when the channel opens.

The Join button calls `openInvitedChannel`, which an accepted invite link (`/c/join/[token]`) also uses. The link resolves its landing channel from the community id in the accept answer, through `getWorkspaceDetailById` (`workspaces/:id/detail`, which returns only readable channels; the by-slug read is gone), and the page prefers a public one.

## Deep links into a channel

Every deep link (the Join button, an accepted invite link, a tapped message or channel notification) publishes its target to `notifNav` and navigates. The target is held until it is DISPLAYED, not until it is selected once, because the conversations map is rebuilt wholesale by the IndexedDB restore (`loadExistingConversations`) and pruned on every community refetch.

- `ChatBackgroundService` owns the landing and is the only place that runs it. It is mounted on every route and reads the global singletons.
- Its effect re-runs on every mutation of the map and re-asserts a lost selection, then stays idle once the target is on screen (otherwise a plain incoming message would re-select it and refetch its history).
- The selection watchdog in `useConversations` keeps a selection that is the landing: absent from the map means "not yet" while a landing is in progress.
- A target is a group id; a selection is a map key. A community channel is keyed by its own id, but a DM or group is keyed by its display name and carries the group id in `conversation.id`. Comparisons go through `resolveConversationKey`.
- Stopping rules are pure functions in `notificationRouting.ts`. `landingRecovery` answers `refresh | wait | abandon`: a channel refetches the communities once (waiting when a load is already in flight or the refetch already ran), a DM or group is abandoned only once `conversationSourcesSettled` and it is still absent. `landingAfterRefresh` answers `retry | wait | abandon`: a refetch that never ran, or ran and failed (`refreshFailed`), is retried; one that ran and still lacks the target abandons. Abandoning releases the target, which is what lets the watchdog clear a channel whose access was revoked.
- `loadChannelWorkspacesFromBackend` retries transient failures 3 times (`WORKSPACE_LOAD_RETRY_DELAYS`: 1 s, 3 s, 7 s), keeps the existing sidebar list on failure, exposes the final error in `globalChannels.workspacesLoadError`, and does not retry 401/403. `ChatBackgroundService` retries on `online` and `visibilitychange` while that error is set.
- Before the session is up the landing still routes (it needs a pending target and a signed-in user on the device, not `isLoggedIn`) and selects only the local preview (`previewLandingTarget`, `previewSelect`); then `openNotificationTarget` runs once over the same row. See [notification-to-conversation-latency](../notification-to-conversation-latency.md).
- `/chat` and `/communities` are separate route components, each rendering its own `MainChatPage`, so switching remounts it. Its route-mode switch clears the selection except when `selectionBelongsToRoute` says it came from a deep link (its `chatDeepLinkRoute` already matches the incoming mode). Entering the other mode ends the landing.
- `addChannelToWorkspace` is for a salon this device created or heard of live; the listing's own rows go through `upsertChannelRow`, which MERGES fetched fields over the existing entry in place (keeps `unreadCount`, which the live event path owns,).

## Opening from another page

Another page hands the chat page something to open through `sessionStorage`, two kinds, two keys (`pendingChatOpening.ts`):

| Key | Names | Answered by |
|---|---|---|
| `canari_pending_contact` (`{ kind, key }`, written by the posts mini panel as `open`, and by the reload as `restore`) | a conversation's map key (its group id) | `handleSelectConversation`, as soon as the map holds the row |
| `canari_pending_direct_peer` (`{ owner, peer }`, a profile's "Message" button) | a person (user id) and the account that asked | `startNewConversation`: the DM in the map, else the server's, else a new one; a refusal reaches the reader as a toast (`conversationRefusalMessage`) |

- A person is applied only when the map is authoritative (`conversationSourcesSettled`), because finding the DM with a peer needs every row. A conversation is applied as soon as its row exists, and dropped with a warning only once the settled map still lacks it. `followPendingChatOpening.svelte.ts` re-runs it on the map's size and settling.
- A DM ask names its owner and is dropped (warning) for any other account, because sessionStorage outlives a sign-out in the same tab. A conversation ask pending beside a DM ask is dropped; the DM ask wins.

## A carried selection never overrides the reader's own

A leader-tab promotion or release reloads the tab and writes the open conversation to `canari_pending_contact` first (`rememberSelectionForReload`, called from `useChatSession`). The mechanism that keeps it from overriding a later pick has no timer:

- `noteReaderGesture` (`readerGesture.ts`) is called at the press of every reader gesture: a tap on a conversation, a salon row, a creation (DM, group, "Mes notes", community, salon), a posts mini panel press, a profile "Message". It drops what was carried to the chat page and the DM asked from a profile, makes every earlier flow give up its closing selection, and (except for a tap, which leaves it to `endLandingUnlessTarget`) releases an older landing that has not reached its row. A landing published through `notifNav.navigate` is a gesture too and drops the carried value.
- A selection that only completes something is no gesture: a flow's own closing selection, a landing reaching its row, the restore after a reload. None drops anything or advances the counter.
- The two writers are typed (`CarriedConversationKind`): `open` is an explicit ask applied as written; `restore` only puts back the reader's view and is not applied when something is already selected (`selectedKey`). A bare key from an older build is dropped, never guessed at.
- One load, never later: the value names the page load allowed to apply it (`load`, the page's `TAB_ID`). A restore is written unclaimed and claimed at boot by `claimCarriedConversationForThisLoad` (`globalChatSingleton`). A value from another load is dropped with a line.
- A flow that awaits does not select over a newer gesture (`selectionTurn.ts`): creations handed to the leader tab (`createThroughLeader`), groups, DMs, "Mes notes", a community and its first salon, a salon. Each captures its turn at its own gesture; only a newer gesture advances the counter, and the closing selection is then skipped (`[SELECT] ... not selected (from=...)`, debug). A counter, never a clock.

Every selection logs `[SELECT] <key> from=<cause>`, where the cause is the typed union `SelectionCause` (`selectionCause.ts`: `tap`, `notif-click`, `deep-link`, `share`, `pending-open`, `reload-restore`, `history-back`, `group-create`, `channel-autoselect`). A carried value dropped by a gesture logs `[SELECT] carried restore of ... dropped - ... picked first`; a released landing logs `[SELECT] landing for ... released`. In a browser tab every log line carries the tab's short id (`[tab ab12]`, `utils/tabIdentity.ts`); a Tauri WebView has none.

## Being removed from a channel or a community

The server sends `channel.member.kicked` (a channel kick, a community kick, someone leaving) and `channel.member.removed` (the channel settings panel) to everyone still in the community as well as the target, so the payload decides what happens locally. `channelEventHandler` normalises both onto one callback and `removalOutcome` answers:

| Outcome | When | Local effect |
|---|---|---|
| `ignore` | `kickedUserId` is not the local user | none |
| `community` | no `channelId` (community-wide) | purge the workspace + toast |
| `channel` | private channel | drop that channel + toast |
| `public-channel` | public channel | none, every member still reads it |

A purged community goes through `dropCommunityLocally` in `ChatBackgroundService` (shared with `workspace.deleted`); it reads the doomed channel ids before the purge. A removal and a re-grant can arrive in either order: both broadcasts carry the salon's `accessRevision`, and `salonGrants` (`SalonGrantLedger`) supersedes a removal older than a grant already seen for the same person and salon.

## A community's role names

The "Roles" tab of the community settings (`SidebarCommunityAdminPanel`) opens with `CommunityRoleNames`: one field per role (admin, moderator, member), mounted only when the server said `viewerCanManage`.

- A blank field resets to the default.
- These are labels only: the stored role `name` stays the identity the client folds through `canonicalRoleOf`, and a label is never read for a decision.
- Every drawn role name goes through `resolveRoleLabel` (`communityRoleLabel.ts`), fed by `globalChannels.roleLabels` (by role id), which the listing fills and the `workspace.role.permissions` event (it carries `label`) keeps current. Server side: [social-service-communities](../../services/social-service-communities.md#roles-and-permissions).

## Leaving

`ChannelSettingsPanel` offers leaving a salon only for a private one (`selectedChannel?.isPrivate`, then `onLeaveChannel`). A public channel is readable by every member and keeps no per-member access, so the server answers 400 and leaving is a community action (`SidebarCommunityAdminPanel` -> `leaveCurrentWorkspace`). `leaveCurrentChannel` awaits the server first and mutates nothing local until it answers; a refusal leaves the sidebar as it was and surfaces as a toast. See [social-service-communities](../../services/social-service-communities.md#salon-access).

## Channel message identity and notification level

- A channel bubble is keyed by the server row id, live (`channelEventHandler`) and in history (`decodeChannelMessageRow`), because delete, pin, poll vote and reaction address a message by that id. The AppMessage id inside the ciphertext never names a live bubble. The author's own device may show an echo under the client UUID (`awaitingServerId`); `applySalonEchoChange` re-keys it to the server id, and only the author's sender id may trigger that.
- `ChannelSettingsPanel` holds `notifLevel: ChannelNotificationLevel | null` and the control mounts only once the server has stated it. It is never seeded `all`: a stored `mentions` shown as `all` made a click on `all` a no-op, and an unset channel genuinely defaults to `all` on the server, so a failed read (logged `[CHANNEL] notification level unreadable`) must stay distinguishable from an answer.

## Member lists

Three lists render through `membersByFamilyName` (`memberOrder.svelte.ts`): `SidebarCommunityAdminPanel`, `ChatGroupPanel`, and `ChannelMembersList` (inside each of its two sections).

- The order is one pure helper, `sortByFamilyName` (`familyNameOrder.ts`, shared with the poster directory, [carte-vie-asso](../../carte-vie-asso.md)): `lastName`, else the printed name, then `firstName`, under `Intl.Collator('fr', { sensitivity: 'base' })` (accents and case never reorder; hyphens and particles compare as written), then the id as locale-free tie-break. A member nothing names sorts last, in id order.
- The name columns come from the profile (`fetchUserProfile`), never from splitting "Prenom NOM", which guesses wrong on a compound surname.
- No reshuffle: an id is listed only once its lookup has settled and its key is then frozen. Until the first settles the panel shows its loading line; a failed lookup sorts last and stays there when the name later repaints; a joiner appears at their place; the community panel stays mounted while closed, so it empties its list on close.
- A newcomer is never absent: `joiningRows` keeps the "Inviting" row until the member row replaces it, deciding by what the list RENDERS, not by roster membership (the roster holds the id before its lookup lands).
- The group's list is its ROSTER, not its active devices: `fetchGroupRoster` (`groupActions.ts`) reads `dm_group_members` less the seats awaiting admission, which the adder writes itself (`registerMember`, awaited before the Add returns) and every Remove or departure cuts first. The panel, its count, the mention picker and a call's avatars all read `convs.groupMembers`. `fetchUniqueGroupMembers` stays for a different question: who is routed to.
- Association rosters (`EditMembersTab`, `AssociationDetailView`) are not sorted: the bureau's drag order (`sortOrder`) applies.

## Removal controls name their member

A tap aimed at one row must never remove another, because rows move when a late lookup settles.

- Each row's control closes over its own member's id in the four removal paths (`ChatGroupPanel` -> `useConversations.handleRemoveMember`, `SidebarCommunityAdminPanel`, salon access in `ChannelSettingsPanel`, `EditMembersTab`).
- `removeControlDisabled` (`memberOrder.svelte.ts`, used by the two name-ordered lists) disables every remove control while a lookup is pending. It narrows the window and does not close it (a leave or another admin's removal still moves rows).
- The guarantee: every removal dialog names the member (`confirmMemberRemoval`, `memberRemovalConfirm.ts`, `{member}` in the four messages, both locales): the group nickname in a group, the profile name elsewhere, else the id (at warn). It uses the name the row already drew, so a stalled link never blocks the dialog.
- The community remove control has a named `aria-label` (`chat_community_remove_member_label`).
- The rig's `removeCommunityMember` (`tools/cross-client-harness/comm.mjs`) refuses to confirm a dialog that does not name the requested member.

## The shared order of a community's salons

`channels."sortOrder"` is written by `PATCH /channels/workspaces/:id/channels/reorder` (`ChannelService.reorderChannels`); both listings sort through `sortChannels` (position, age, id: a total order). A new salon goes last (`nextChannelSortOrder`). This is not the community rail's order, which is personal (`reorderWorkspacesForUser`).

- Permission is `memberCanManageChannels`, the grant that already gates creating, renaming and deleting a salon, because arranging the list is governance of the same object (weaker lets any member rearrange everyone's sidebar; `workspace.manage` alone would lock out a role that may delete salons).
- `orderedIds` is the actor's visible list; a private salon they cannot see keeps its slot, and any id that is not a visible salon refuses the whole request.
- Live update: `workspace.updated { channelsReordered: true }` with no ids, because a private salon's existence must not leak; each device re-reads its own `listChannels` and only reorders what it holds (`refreshChannelOrder`, `orderByIds`).
- Client: `Sidebar.svelte` puts `svelte-dnd-action` on the list, only when `viewerCanManageChannels` (`canReorderChannels`); touch needs a 350 ms long press (`delayTouchStart`). Keyboard: Alt + ArrowUp/ArrowDown on a focused row (`moveById`), announced in a live region. Optimistic, rolled back on refusal.
- A press held past the long-press delay is still a tap: the library then starts a drag with no movement and the browser's `click` never fires. The verdict is read from where the placeholder went, never from a clock (`channelPressGesture.ts`): a drag whose shadow never left its starting index is delivered as the row's tap (`activateChannelRow` in `handleChannelDndFinalize`) and persists no order; a drag that moved, even back home, stays a reorder.
- Enter and Space on a focused row open it: the zone carries `keepRowActivationKeys` (`dndActivationKeys.ts`), a capture listener that stops those keys, with or without a modifier, before the library turns them into a keyboard drag. The library's keyboard drag is deliberately unreachable; reorder is Alt + arrows.

A salon name is a display string stored as typed. Server `validateChannelName` refuses only: empty after trim, over `MAX_CHANNEL_NAME_LENGTH` (80 code points), a control character. Nothing lowercases it, and identity is the channel id everywhere (routes, `channel_<id>` conversations).  `DEFAULT_CHANNEL_NAME` is the accented default; existing default salons keep their old name.

## Channel access is a choice

Channel settings, "Acces", draws visibility as a two-option `SegmentedControl` (Public: every community member; Restreint: only the allowed members) because a switch that was ON for private read as "public is disabled". A member without `channel.manage` sees the explanations only. Picking the current option writes nothing; picking the other asks the same confirmation as before.

## Rules in force
- **A landing is identified by its counter, never by its target**: `notifNav.navigate` bumps `notifNav.landing` and `ChatBackgroundService` routes once per value (`lastRoutedLanding`), because a second tap on the SAME conversation is a new landing that must route again.

- **Never set `channelInvite.invitedName` on the invitee's copy**, because its presence is what hides the Join button.
- **Never route an invitation target to `/chat`**, because a channel cannot be displayed there and the button looks inert; `openInvitedChannel` goes to `/communities`.
- **Never compare a landing target to a selection on raw strings**, because a DM's key is its display name; use `resolveConversationKey` (`openConversationFromId.test.ts`).
- **Never act on a removal broadcast without comparing `kickedUserId` to the local user, and never start a handler with `if (!event.channelId) return`**, because a community kick carries no `channelId` and the event fans out to everyone (`memberRemoval.ts`).
- **Never let a carried selection or a profile DM ask land over a newer reader gesture**, because it replaces the thing the reader just chose; `noteReaderGesture` and `selectionTurn` enforce it, with counters and never a clock.
- **Never reorder a member list on a late lookup**, because rows move under a pointer.
- **Never show a notification level the server has not stated**, because a default shown as an answer hides a failed read.

## How to verify

Tests sit beside their sources under `frontend/src/lib/`: `systemMessageHandler.channelInvite`, `openConversationFromId`, `notificationRouting`, `pendingChatOpening`, `selectionAcrossReload`, `followPendingChatOpening.svelte`, `selectionTurn`, `useConversations.carriedSelection.svelte`, `memberOrder.svelte`, `familyNameOrder`, `ChannelMembersList.order.svelte`, `ChatGroupPanel.removeMember.svelte`, `memberRemovalConfirm`, `ChannelSettingsPanel.access.svelte`, and server-side `channel-order.spec.ts`. Log lines: `[SELECT]`, `[OPEN]`, `[NOTIF]`, `[WORKSPACE-LOAD]`, `[CHANNEL]`. Run `cd frontend && bunx vitest run <file>`.

## See also

[chat.md](chat.md), [chat-group-lifecycle.md](chat-group-lifecycle.md), [chat-conversation-list.md](chat-conversation-list.md), [chat-envelope-and-events.md](chat-envelope-and-events.md), [chat-new-conversations.md](chat-new-conversations.md), [social-service-communities](../../services/social-service-communities.md), [notification-to-conversation-latency](../notification-to-conversation-latency.md).
