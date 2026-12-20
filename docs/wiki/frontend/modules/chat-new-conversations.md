# Chat: new conversations, naming, nicknames and Mes notes

Purpose: how a person starts a conversation, how groups and communities are named (including groups with no stored name), how per-conversation nicknames work, how "Mes notes" (the conversation with oneself) works, and what the home "Discussions" card lists. It is not the group's MLS lifecycle ([chat-group-lifecycle.md](chat-group-lifecycle.md)) nor the list's ordering ([chat-conversation-list.md](chat-conversation-list.md)).

What this is: the front-end side of creating and titling conversations. Code: the table below.

## Where it lives

Paths are under `frontend/src/lib/` unless stated.

| Area | Files |
| --- | --- |
| New discussion panel | `components/sidebar/SidebarNewChatModal.svelte`, `composables/useConversations.svelte.ts` (`startNewConversation`, `createGroupWithMembers`), `utils/chat/groupCreation.ts` (`createGroup`, `createOwnedGroup`, `processBulkAddition`, `performDirectAdd`, `createSelfConversation`) |
| Unnamed label, add lock, re-typing | `utils/chat/{unnamedGroupLabel,groupTreeMembers,conversations,actions,serverGroupConversation}.ts`, `mls-client/owedInvitations.ts`; native `frontend/src-tauri/src/mobile/unnamed_group_label.rs`, contract `libs/contracts/unnamed-group-label.cases.json` |
| Nicknames | `components/chat/NicknamesPanel.svelte`, `utils/chat/nickname{Permission,Actions,Frame}.ts`, `utils/users/conversationNicknames.svelte.ts`, `utils/users/nicknameMirror.ts`, `utils/chat/joinPush.ts`; server `CommunityNicknamesService` (social-service); contract `libs/contracts/conversation-nickname.json` |
| Mes notes | `mls-client/mlsDeliveryApi.ts`, `components/chat/SelfConversationLossNotice.svelte`, `utils/chat/notepadMigration.ts`, `apps/core-service/src/users/notepad.ts` |
| Home card | `components/posts/ConversationsMiniPanel.svelte`, `utils/chat/{recentSalonRows,salonUnread,salonTailPreview}.ts` |

## How it works today

### Group and community: two entry points, two names

"Nouvelle discussion" (`SidebarNewChatModal`, `onCreateGroup`) creates an MLS group (below `md`, `phoneViewport()`, its first panel is drawn in the shared `CommentsDrawer` bottom sheet, from `md` up in the centred dialog; the name step stays a `Modal`; test `SidebarNewChatModal.sheet.svelte.test.ts`); the rail's dashed "+"
(`SidebarNewCommunityModal`, `onCreateWorkspace`) creates a community (workspace with channels). The words never overlap in
either language: English never says "club" for a community; "club" stays only where it names an association (the `asso_*`,
`admin_*`, `posts_*`, `payout_*`, `dependency_*` message families). Communities are not offered in the discussion panel.

### One new discussion panel

People are chosen first and the count decides the footer action:

- nobody: the button is disabled;
- one person: opens or creates the 1:1 (`startNewConversation`);
- two or more: "create a group with N people" (N excludes the creator), which opens the name step.

Chosen people are removable chips above the search; recent 1:1 peers are toggles (tapping one chooses them, never opens their 1:1).

The name step has an EMPTY field whose greyed placeholder is the label the group will carry if left empty (`composeUnnamedGroupLabel`, the function every device uses). Then:

1. Keeping the placeholder creates an **unnamed group**; typing creates a named one (with the duplicate-name refusal).
2. `createGroupWithMembers` creates the group, adding this account's own devices.
3. It then invites the chosen people by the key the creation answered: a second commit.
4. A partial invitation is told by `reportBulkAdditionOutcome`; one that added nobody names everyone invited (`chat_invite_not_added`); one that met another device's add lock is owed, not refused.

### The add lock

The lock is taken only when an Add is about to be committed, by:

- `processPendingInvitations` (the sweep): at its first row that needs an Add (`takeLockForAnAdd`), before the package is claimed; vouching and cleanup take none;
- `handleWelcomeRequest`: once the Add is decided, after cooldown, refused-device check and anti-livelock limit;
- `processWelcomeRequestBackground` (Android FCM): once (`BackgroundWelcomeAnswer.acquireLockOnce`); a refusal is left to the foreground;
- `createGroup`, `processBulkAddition`, `performDirectAdd`, `admitNewcomer`.

A refused lock ends the sweep's pass for that group; its rows stay `pending` (`onGroupNotSwept`). A real Add by a sibling can still hold the lock, so a member's first invitation that meets it is **OWED** (`add-lock-owed`):

1. `processBulkAddition` gives `acquireAddLockAnswer` an `oweIfHeld` (with its roster baseline).
2. On `held` the service records it (`oweInvitationOnHeldLock`, at the current epoch) before the refusal arms its wake. The record merges; a conclusion settles only the people it re-planned (`owedInvitations.ts`). An unreadable roster records nothing.
3. It is re-planned at the server-stated end of the lock (`wakeAtAddLockExpiry`), after a commit applied in the group, after this device's own release, or at the next connection.
4. Every ending that does not complete is told by `reportLostInvitation` ([mls-protocol](../../protocols/mls-protocol.md)).

### Unnamed groups: no name stored, members' first names drawn

The client sends `createRemoteGroup(null)` (no `name` key, `dm_groups.name` NULL), the local row stores `''`, and no MLS
statement names the group. Every device draws the label from the current members ([sealed-names](../../protocols/sealed-names.md)).

- **Who**: user ids of the ratchet tree (`getGroupMemberIdentities`), never the server roster. `groupTreeMembers.ts` keeps
  them reactive and re-reads after every inbound commit, Welcome and own commit (`BaseMlsService.mergeAccepted`), only for a
  group a label was drawn for; the newest read wins; a group this device does not hold keeps the generic word. The first read
  is queued by `ensureGroupTreeMembers` (a microtask later), because Svelte refuses a `SvelteMap.delete` in a derivation.
- **Names**: first names (`getUserFirstNameSync`); a group nickname replaces one.
- **Order**: one fixed collation, not an engine's ICU table: NFD with combining marks removed, lower-cased
  (`labelCollationKey`), by code point, then names, then ids. Names are trimmed by a listed set (`trimLabelName`,
  `is_label_space` in Rust), never a language's own `trim`. Up to three names (`UNNAMED_GROUP_SHOWN_NAMES`); past three, two
  are named and the rest counted. The viewer is never named; alone, the group reads "Groupe".
- **Avatar**: with no image of its own, two member faces (`UNNAMED_GROUP_FACES`, `unnamedGroupFaceIds`, the first two of the list the label spells) through `GroupAvatar` (`unnamed`); a search message row shows the group's faces, never the sender's (`SearchHit.unnamedGroupId`).
- **Everywhere a name shows** reads `resolveConversationListPresentation`, whose last resort is the members' label before
  "Groupe" (list, search, header, panel, share sheet, call peers, `notificationGroupName`).
- **Naming it later** is the ordinary rename; an empty-name frame is refused (`empty-name`).

**A push while the app is dead** is titled by the one native copy of the rule, `mobile/unnamed_group_label.rs`, called by Android (`nativeUnnamedGroupTitle`) and iOS (`groupTitle`, `CanariGroupTitle`):

- the device copy of the name (`group_names.json`) wins, then a name the push carries, then the members (`treeMembers` of the push decrypt, `with_tree_members`);
- with no label it shows the generic group string, never an id (`[GROUP_LABEL]`).

### A stored member name from an old row

A stored name counts only when a frame dated it (`nameAt`, a required resolver input so an omitting caller fails `bun run check`).

- An UNDATED name that is the id, full name or first name of someone in the tree (`isStaleMemberName`) is ignored and the title is drawn from the tree; one that is nobody's is kept.
- A group the user creates is dated at creation (`createOwnedGroup`, rank 0), replaced by the statement's server time when it lands; renames outrank the mint whatever the clocks (`groupNameSupersedes`).
- `eraseStaleStoredName` repairs the live row, else calls `IStorage.clearStaleConversationName`, one atomic conditional write (SQLite UPDATE, IndexedDB transaction).

### A group held as a 1:1 is re-typed from `isGroup`

The client stores no type column; a row's type is re-derived from its stored name at boot (`deriveConversationIdentity`, `restoredConversationRow`) and a `direct` row's name is `self::peer`.

- Discovery (`ensureConversationForServerGroup`, every listed group on every connection) re-types a `direct` row whose server row says `isGroup: true` (not `kind: 'self'`): `isGroupHeldAsDirect`, `retypedAsGroup`; peer dropped, name set to the group id.
- The boot merge of crossed 1:1 pairs (`mergeDirectConversationDuplicates`) is gated by an ALLOWLIST: it reads the list once (`serverKindsOf`) and only a row listed `isGroup: false` (not Mes notes) may fold; a listed group, an unnamed row or no answer folds nothing.
- `placeholderIdentityForPushEntry` types a push placeholder `direct` only on `isGroup: false`; an empty `groupName` without `isGroup` stays untyped, labelled by its id.

### Per-conversation nicknames

`NicknamesPanel` lists every member, the name shown, and a pencil; opened from `ChatGroupPanel` (DMs included) and a salon's `ChannelMembersList`. `mayNameMember` says what is offered; `saveNickname` routes the change and returns one typed outcome per sentence.

The register (`conversationNicknames.svelte.ts`) holds per scope, per member `{ nickname | null, setBy, at, verified }`:

- merged by date: later wins; on a tie a reset wins, then the larger `setBy + nickname`;
- a `verified` entry (MLS frame, own change, server answer) always beats an unverified one;
- capped at `MAX_NICKNAME_ENTRIES` (500), evicting an absent member, then an unverified entry, then the oldest;
- a reset is dated like a set.

| | DM / group (MLS room) | Community |
| --- | --- | --- |
| Who may set | any member | a moderator (`viewerCanModerate`); a target may only clear their own |
| Carried by | silent `nickname` system frame `{ userId, nickname, at }`, `DELIVERY.mutation` | `channel_members.nickname`, `nicknameSetBy`, `nicknameSetAt`, `PUT /api/channels/workspaces/:id/nicknames/:userId` |
| Checked by | every reader: the setter is the MLS-authenticated sender, never a payload field; the TARGET must be in the tree, an unreadable tree refuses (`applyNicknameFrame`); the setter is not checked against today's tree | the server on every write (`CommunityNicknamesService.set`) |

**The late joiner** never receives an earlier frame, so the inviter's join push restates the register (`nicknames`, beside `pins`), with no message:

- It hangs on a Welcome's delivery, not a caller: `BaseMlsService.sendWelcomeConsuming` announces each delivery once (`onWelcomeDelivered`) and `joinPush.ts` answers it.
- Once per Welcome, from a durable per-account ledger (`mls_join_pushes_sent:v1:<account>`, `JOIN_PUSH_LEDGER_SIZE` 512); queued off the gesture, one at a time, logged `[JOIN_PUSH]`.
- Never into a key group (`isDistributionGroup`); dropped if its session ended (`isCurrent`).
- Online only: `DeliveredWelcome.addressability` ([history-answer-addressing](../../protocols/history-answer-addressing.md)) says whether the device can be addressed. The newcomer's own digest ask (`register: true`, `registerOwed.ts`) gets the register in the sealed answer.
- A bundle is the relayer's word, so `mergeBundleNicknames` takes every entry unverified, requires the target to be a current tree member, takes at most as many entries as the group has members and bounds each date by the bundle's server time. The screen reads `chat_nicknames_set_before_you` for it.
- This does not breach "a new member receives nothing from before their arrival" ([history-reconciliation](../../protocols/history-reconciliation.md)): a nickname is today's name, not a past message.

**Clock bound**:

- every path clamps a frame's `at` to server time plus 5 minutes (`boundedNicknameAt`, `NICKNAME_CLOCK_SKEW_MS`); a frame with no server time is refused at error level;
- `saveNickname` dates a change `max(now, held.at + 1)`; when a held statement outranks it the outcome is `superseded` (`chat_nicknames_error_superseded`), never "saved".

**One resolver.** `getUserDisplayNameSync` / `getUserFirstNameSync` (`displayName.ts`) and `userDisplayName(s)` take an optional `scope`; with it `visibleNickname` overrides the profile name.

- Every name drawn inside a conversation passes its scope (`MainChatPage` `nicknameScope`; a salon reads its community's `community:<id>`); admin lists and the OS media session stay unscoped.
- Reactivity is ONE module-level revision every write bumps (a register created inside a `$derived` is not tracked).

**Notifications name a member by their nickname in that conversation, composed by the device**; no server puts a nickname in a push.

- One rule, `libs/contracts/notification-nickname.cases.json`, is asserted by the WebView path (`resolveNotificationSenderName`), the native copy (`nicknameMirror.ts` -> `conversation_nicknames.json`, only nicknames the account may SEE: `mirroredNickname`), Android (`push/ConversationNicknames.kt`) and iOS.
- The copy is read only for the account of `push_context.json`, restated whole once per session (`mirrorStoredNicknames`), removed at sign-out and account deletion.
- Caps: `CONVERSATION_NICKNAMES_MAX` 5000, `CONVERSATION_CHANNELS_MAX` 2000.

**Blocks.** A blocked person cannot rename the blocker.

- A community server refuses (`403 USER_BLOCKED`).
- In a group no server reads the frame and a block is private, so the setter's screen asks `block-status` before sending.
- The target's devices show a nickname of themselves set by another only once `block-status` for that setter answered "clear" (a failed ask is `unknown`, reset by `connectivity.onReconnect`, no timer).
- A hidden nickname still shows `chat_nicknames_hidden_for_you` with its reset, only once the block is known (`nicknameHiddenByBlock`).

**Limits** (`libs/contracts/conversation-nickname.json`, walked by `nicknameRules.contract.test.ts` and `community-nicknames.spec.ts`):

- NFKC; invisible characters dropped (`stripInvisible`) except joiners inside writing; trimmed; empty means reset; at most 100 code points.
- `loadCommunityNicknames` runs once per connection; a per-community sequence number drops an older answer.
- A community nickname is reportable (`contentType: 'nickname'`, [moderation-and-blocking](../../moderation-and-blocking.md)); MLS group nicknames have no report.

### Mes notes: the conversation with oneself

A conversation whose only members are the account's own devices, end-to-end (charter principles 1 then 2,
[principes](../../../principes.md)); server side: [chat-delivery](../../services/chat-delivery-conversations.md#mes-notes-the-self-conversation).

- **Row**: `conversationType: 'self'` from `selfConversationIdentity()`, never a `directPeerId`. Name and roster cannot say what
  it is, so the server's `kind` is stored (`ConversationMeta.kind = 'self'`, a SQLite column, the IndexedDB field) and read
  by `restoredConversationRow` before name parsing; a self row built unread is re-typed by the next listing (`retaggedAsSelf`).
- **Name**: the own avatar and "<name> (Notes)" (`selfConversationTitle`, `conversation_self_named`) in row, header, pickers and
  notification; search also matches `conversation_self_search_aliases`. The row's avatar id is the account's (`contactId: userId`).
- **List**: not pinned; it sits in the recency-sorted list. A device with no Notes conversation draws one placeholder AFTER the
  list; the first tap creates it (`openSelfConversation`).
- **Creation**: `createSelfConversation` adds only the account's other devices whose build stated the capability (`devicesKnowingSelf`, `SELF_CONVERSATION_VERSION`); a follower tab delegates to the leader. If the server holds one it answers `SELF_CONVERSATION_EXISTS` (`SelfConversationExistsError`, typed at the throw):
  - a group this device holds is opened and re-typed;
  - another holder means `self-conversation-arriving`;
  - none means one more request with `replaceUnheld`.

  **A group is the account's own only when its MLS tree says so**: every leaf is this account's (`treeIsOnlyUser`, `selfTreeIsMine` in `utils/chat/selfThreadTree.ts`), checked where a self row is installed from a Welcome, where a held row is opened (`openSelfConversation`), at creation (a held group, the already-exists answer and a fresh group: `selfTreeState`), at discovery of a listed group (`ensureConversationForServerGroup` never re-types a known row, nor makes a placeholder, unless the tree is mine; an unheld group is `not_held`, silent, and is "arriving") and before any self-only frame is sent (the Calendrier's personal layer, [timetable](../../timetable.md#the-personal-layer-2026-12-19)). A group typed self whose tree holds anyone else is not used as Mes notes (logged).

  The notes are believed only from the answer's own `kind: 'self'` (`SelfConversationUnsupportedError`, [legacy-compatibility](../../legacy-compatibility.md)).
- **Loss notice** (`SelfConversationLossNotice.svelte`): while a single device holds the notes, the top says losing it loses
  them and links the `.canari` backup. A holder is an active device with `selfConversationVersion >= SELF_CONVERSATION_VERSION`
  AND seated in the group; a failing read says nothing (`readSelfConversationDeviceCover`). Below it, always, the retention
  line (`conversation_self_retention`).
- **Delete**: "Supprimer mes notes" (`onDeleteSelfConversation`) asks first, then the ordinary exit (`exitGroupAndCleanup`) with
  `deleteGroupAndBroadcast({ kind: 'self' })`; the owed row is the verb `delete-self`, replayed by `drainPendingGroupExits`;
  stores narrow verbs through `isPendingGroupExitKind`, so an older build keeps the row unrun ([chat-group-lifecycle](chat-group-lifecycle.md)).
- **The notepad moves in** (`notepadMigration.ts`, run by `ChatBackgroundService` once per signed-in account, leader tab):
  1. read the old profile notepad (`GET /users/me/notes`, key `GET /users/me/notes-key`);
  2. create or find Mes notes without selecting it;
  3. post it under `notepad_moved_heading` with a derived id (`notepadMessageId`, SHA-256 of account and digest), so a replay or a second device posts the same id;
  4. only once the outbox says SENT, `POST /users/me/notes/moved { digest }` deletes notepad, plaintext and key in one conditional statement (`notepad.ts`); a changed digest answers `409 NOTEPAD_CHANGED` and the next run moves the newer notepad.

  Once moved, old routes answer `410 NOTEPAD_MOVED`, which lets the device keep a local mark (`notepadDoneMark`).

### The home "Discussions" card

`ConversationsMiniPanel.svelte` draws ONE list of 20 rows ordered by `compareConversationRecency`, conversations and salons together.

- A salon row (`recentSalonRows.ts`) is a `channel_<uuid>` row, active, with activity (`conversationHasActivity`), not muted (`isSalonMuted`; a muted community is all its salons muted; `mutedSalons` is a reactive `SvelteSet`).
- It shows the community avatar, `post_conversations_salon_title`, time, badge and a preview line; a tap opens it via `requestConversationOpening` to `/communities`.

**Time and proof.** `GET /api/channels/unread-counts` answers `lastAt: { [channelId]: ms }` (newest non-silent row per salon), applied by `reconcileSalonUnreadFromServer` (`applySalonLastActivity`) to `serverLastMessageAt`, raised only. It also answers `lastId: { [channelId]: messageId }`: **a stored preview is drawn only while its id is PROVEN the salon's current last message.**

- `applySalonLastMessageIds` sets `Conversation.serverLastMessageId` (memory only); the proof is evaluated live where the row is built.
- It is withdrawn on a live delete, a live edit of that row (`withdrawSalonLastMessageProof`, with a session ledger), and for EVERY salon when the stream drops (`noteLiveStreamTransition(false)` -> `withdrawAllSalonLastMessageProofs`); the answer asked on return proves again, no timer.
- Trust belongs to the request: the stream state is recorded when it is SENT (`noteSalonStreamState`), so an answer asked before the stream was up proves nothing.

**Preview precedence:**

1. a row decrypted in memory (`previewContentOf`);
2. the stored copy of the last page, when proven (`storedSalonPreview.ts`);
3. the **fetched tail** (`salonTailPreview.ts`: `listMessages(id, 1)`, read-only, Graine-sealed so no group is needed, edits applied in `editedAt` order);
4. no line.

The tail is proven only when the request was sent with the stream up, no drop or live frame of that salon (a per-salon revision ticket) landed before the answer, every tail row decrypted and the newest row is a real message.

## Rules in force

- **A group and a community never share a name**, because a user wanting a group created a community when the words overlapped.
- **An unnamed group stores no name anywhere**, because the server must never learn a name members did not choose.
- **The label is drawn from the ratchet tree in one fixed collation and trim, in TypeScript and Rust alike**, because every
  device and push must spell the same title (`unnamedGroupLabel.contract.test.ts`).
- **Nothing takes the add lock before it needs an Add**, because a lock taken only to vouch refused the creator's own invitation.
- **A first invitation that meets another device's lock is owed, never refused, and re-planned on events, never a clock**
  (`owedInvitations.ts`), because a refusal silently loses people the member chose.
- **An undated stored name equal to a member's id or name is ignored** (`isStaleMemberName`), because older Welcomes wrote the
  inviter's id as the group name.
- **A fold of crossed 1:1 pairs needs the server's `isGroup: false` as an allowlist**, because a fold deletes the other group on
  the server (`serverGroupConversation.groupHeldAsDirect.test.ts`).
- **A nickname's setter is the MLS sender and its target must be in the tree**, because a payload field could forge a setter.
- **Bundle nicknames are unverified, member-bounded and server-time-bounded** (`mergeBundleNicknames`), because a bundle is the
  relayer's word.
- **A join push is sent once per Welcome from a durable ledger, never inside the Add gesture**, because a duplicate is refused
  by the joiner and the Add must show at once.
- **A salon preview line needs a proven id**, because a deleted message must never stay in a preview
  (`ConversationsMiniPanel.salonTail.svelte.test.ts`); a muted salon never appears on the card (charter principle 3).
- **Mes notes is never pinned, and the notepad is deleted server-side only after SENT**, because idempotence comes from durable
  state and nothing may be lost (`notepadMigration.test.ts`).

## How to verify

- Frontend tests: `unnamedGroupLabel.contract.test.ts`, `groupTreeMembers.test.ts`, `actions.pendingInvitations.test.ts`, `lostInvitation.test.ts`, `serverGroupConversation.groupHeldAsDirect.test.ts`, `nicknameFrame.test.ts`, `selfConversation.test.ts`, `notepadMigration.test.ts`, `recentSalonRows.test.ts`, `salonTailPreview.test.ts`.
- Rust: `mobile::unnamed_group_label`. Server: `community-nicknames.spec.ts`.
- Log tags `[GROUP_LABEL]`, `[JOIN_PUSH]`, `[NOTEPAD]`; native titles are read on a device ([device-verification](../../device-verification.md)).

## See also

[chat.md](chat.md), [chat-group-lifecycle.md](chat-group-lifecycle.md), [chat-conversation-list.md](chat-conversation-list.md),
[chat-channels-and-membership.md](chat-channels-and-membership.md), [sealed-names](../../protocols/sealed-names.md),
[history-answer-addressing](../../protocols/history-answer-addressing.md),
[moderation-and-blocking](../../moderation-and-blocking.md).
